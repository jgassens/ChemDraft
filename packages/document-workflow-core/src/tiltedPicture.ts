// What a tilt did to the way a molecule's picture reads. The canvas, the CLI and the MCP server ask the same function and
// hand it the readers they have loaded, so this file loads none.

import { chemicalMolecule, type MoleculeObject } from "@chemdraft/chem-core";
import type { ExportWarning } from "@chemdraft/export-engine";
import { molfileCoordinateScale } from "@chemdraft/layout-engine";
import { expandNativeMoleculeLabelGroups } from "./atoms";
import { drawsStereo } from "./drawnStereo";
import { isTilted, moleculeBeforeTilt } from "./flatDrawing";
import { liveStereoPerceptionMolfile } from "./liveStereoPerception";
import { nativeBondLengthPx } from "./molecule";
import { smilesMolfile } from "./moleculeSmiles";

type RdkitIdentifiers = typeof import("@chemdraft/rdkit-adapter/identifiers");
export type RdkitStereoReading = NonNullable<ReturnType<RdkitIdentifiers["drawnStereoReading"]>>;

/** The part of the OpenChemLib adapter this comparison reads. */
export interface OpenChemLibStereoReader {
  assertConstrainedLayoutIdentity?(before: string, after: string): void;
  perceiveStereoCentersFromMolfile(molfile: string): readonly { descriptor: "R" | "S" | "unspecified" }[];
  perceiveDoubleBondStereoFromMolfile(molfile: string): readonly { from: number; to: number; descriptor: "E" | "Z" | "unspecified" }[];
  perceiveUnrepresentableStereo?(molfile: string): { alleneAtoms: readonly number[]; atropisomerBonds: readonly number[] };
}

/** The readers a caller has. One that is not loaded is left out; one that fails counts as left out. */
export interface TiltedPictureReaders {
  rdkit?: RdkitIdentifiers["computeDrawnStereoReading"];
  openChemLib?: OpenChemLibStereoReader;
}

/** One place where the picture no longer reads as the molecule that was drawn. */
export type TiltedPictureMark = ({ readonly atomId: string } | { readonly bondId: string }) & {
  /** The letter of the flat drawing: R, S (r, s), E or Z. Absent when no reader has one, as for an allene. */
  readonly meant?: string;
  /** The letter the picture shows now, "unreadable" when it shows none, "readers differ" when the readers do not agree. */
  readonly now: string;
  /** What to tell the user. */
  readonly message: string;
};

export interface TiltedPictureReading {
  /** Atoms first, then bonds, each in drawing order. Empty: the picture reads as the flat drawing does. */
  readonly marks: readonly TiltedPictureMark[];
  /** Which readers answered. With neither, no marks means that nothing was read. */
  readonly readers: { readonly rdkit: boolean; readonly openChemLib: boolean };
}

const NOT_ASKED: TiltedPictureReading = { marks: [], readers: { rdkit: false, openChemLib: false } };

/** RDKit's tolerances are absolute and its own file readers work near this bond length, the drawing at a multiple of it. */
const RDKIT_BOND_LENGTH = 1.5;
/** Two atoms closer than this part of a bond are drawn on one spot. */
const SAME_SPOT = 0.02;

type Letter = string | undefined;
/** What one reader found at a place where it reads the picture differently. */
interface Change { meant: Letter; now: Letter; lost: boolean }
/** One reader's answer: whether the picture reads as another molecule, where, and whether it can speak for a place at all. */
interface Answer { differs: boolean; changes: Map<string, Change>; reads: (place: string) => boolean }

const atomPlace = (index: number): string => `a${index}`;
const bondPlace = (a: number, b: number): string => `b${Math.min(a, b)}-${Math.max(a, b)}`;

function changedPlaces(flat: ReadonlyMap<string, readonly [string, Letter]>, picture: ReadonlyMap<string, readonly [string, Letter]>): Answer["changes"] {
  const changes: Answer["changes"] = new Map();
  for (const place of new Set([...flat.keys(), ...picture.keys()])) {
    const before = flat.get(place), after = picture.get(place);
    if (before?.[0] !== after?.[0]) changes.set(place, { meant: before?.[1], now: after?.[1], lost: after === undefined });
  }
  return changes;
}

function rdkitPlaces(reading: RdkitStereoReading): Map<string, readonly [string, Letter]> {
  const letters = new Map([
    ...(reading.letters?.centers ?? []).map(([atom, letter]) => [atomPlace(atom), letter] as const),
    ...(reading.letters?.doubleBonds ?? []).map(([from, to, letter]) => [bondPlace(from, to), letter] as const)
  ]);
  return new Map([
    ...reading.centers.map(([atom, hand]) => [atomPlace(atom), hand] as const),
    ...reading.doubleBonds.map(([from, to, side]) => [bondPlace(from, to), side] as const)
  ].map(([place, value]) => [place, [value, letters.get(place)]]));
}

async function askRdkit(read: NonNullable<TiltedPictureReaders["rdkit"]>, flat: string, picture: string): Promise<Answer | undefined> {
  let [before, after] = [await read(flat), await read(picture)];
  if (!before || !after) return undefined;
  const places = rdkitPlaces(before), reads = (place: string): boolean => places.has(place);
  if (before.smiles === after.smiles) return { differs: false, changes: new Map(), reads };
  try {
    // Letters cost a CIP ranking, so they are asked for only where there is something to say.
    const [meant, now] = [await read(flat, { letters: true }), await read(picture, { letters: true })];
    if (meant && now) [before, after] = [meant, now];
  } catch {
    // The places are known without their letters.
  }
  const changes = changedPlaces(rdkitPlaces(before), rdkitPlaces(after));
  // In a symmetric part both hands can turn over together and mean the same. Their letters say so; another place differs.
  const telling = [...changes].filter(([, { meant, now }]) => meant === undefined || meant !== now);
  return { differs: true, changes: telling.length > 0 ? new Map(telling) : changes, reads };
}

function askOpenChemLib(engine: OpenChemLibStereoReader, flat: string, picture: string): Answer | undefined {
  if (!engine.assertConstrainedLayoutIdentity) return undefined;
  const places = (molfile: string) => new Map<string, readonly [string, Letter]>([
    ...engine.perceiveStereoCentersFromMolfile(molfile).flatMap(({ descriptor }, atom) =>
      descriptor === "unspecified" ? [] : [[atomPlace(atom), [descriptor, descriptor]] as const]),
    ...engine.perceiveDoubleBondStereoFromMolfile(molfile).flatMap(({ from, to, descriptor }) =>
      descriptor === "unspecified" ? [] : [[bondPlace(from, to), [descriptor, descriptor]] as const])
  ]);
  const before = places(flat);
  try {
    engine.assertConstrainedLayoutIdentity(flat, picture);
    // The canonical code covers every center and double bond, with or without a letter.
    return { differs: false, changes: new Map(), reads: () => true };
  } catch (error) {
    if (!/would change stereochemistry/.test(error instanceof Error ? error.message : String(error))) throw error;
  }
  const changes = changedPlaces(before, places(picture));
  if (changes.size === 0) {
    // An axis has no letter here. The canonical code says only that some axis of the molecule reads differently.
    const axes = engine.perceiveUnrepresentableStereo?.(flat);
    for (const atom of axes?.alleneAtoms ?? []) changes.set(atomPlace(atom), { meant: undefined, now: undefined, lost: true });
    const lines = flat.split("\n"), atomCount = Number.parseInt(lines[3]!.slice(0, 3), 10);
    for (const bond of axes?.atropisomerBonds ?? []) {
      const line = lines[4 + atomCount + bond]!;
      changes.set(bondPlace(Number.parseInt(line.slice(0, 3), 10) - 1, Number.parseInt(line.slice(3, 6), 10) - 1),
        { meant: undefined, now: undefined, lost: true });
    }
  }
  return { differs: true, changes, reads: (place) => before.has(place) };
}

/**
 * Allenes drawn exactly edge-on: two substituents of one end on one spot, or an end on top of the middle. No program can
 * read a hand there, but OpenChemLib answers with the one of the flat drawing, and RDKit reads no allene at all.
 */
function edgeOnAllenes(flat: MoleculeObject, picture: MoleculeObject, bondLength: number): string[] {
  const neighbors = new Map<string, { id: string; double: boolean; marked: boolean }[]>();
  for (const bond of flat.bonds) {
    if (bond.order === "hydrogen") continue;
    const marked = bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed";
    for (const [from, to] of [[bond.fromAtomId, bond.toAtomId], [bond.toAtomId, bond.fromAtomId]] as const) {
      neighbors.set(from, [...neighbors.get(from) ?? [], { id: to, double: bond.order === "double", marked }]);
    }
  }
  const at = new Map(picture.atoms.map((atom) => [atom.id, atom]));
  const oneSpot = (a: string, b: string): boolean =>
    Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y) < SAME_SPOT * bondLength;
  return flat.atoms.flatMap(({ id }) => {
    const ends = neighbors.get(id) ?? [];
    if (ends.length !== 2 || !ends.every((end) => end.double)) return [];
    const substituents = ends.map((end) => (neighbors.get(end.id) ?? []).filter((neighbor) => neighbor.id !== id));
    if (substituents.some((group) => group.length === 0) || !substituents.flat().some((neighbor) => neighbor.marked)) return [];
    return ends.some((end) => oneSpot(id, end.id)) || substituents.some((group) => group.length === 2 && oneSpot(group[0]!.id, group[1]!.id))
      ? [id] : [];
  });
}

function sentence(isBond: boolean, meant: Letter, now: Letter, readersAgree: boolean): string {
  if (!readersAgree || meant === undefined) return "Tilted: programs read this picture differently here.";
  const here = isBond ? "this double bond as" : "";
  const shows = now === undefined ? `no longer shows ${isBond ? `${here} E or Z` : "R or S here"}` : `now shows ${isBond ? `${here} ${now}` : `${now} here`}`;
  // Not "as drawn before the tilt": a centre can be made, or given a new ligand, after it.
  return `Tilted: the picture ${shows}. The molecule is ${meant}.`;
}

/**
 * Where the picture of a tilted molecule reads as another molecule than its flat drawing does, for RDKit (at three sizes),
 * for OpenChemLib, or for nobody at all. A molecule that is not tilted, or that states no stereochemistry, has no marks,
 * and no reader is asked. The answer depends on nothing but the molecule object and the readers, so callers can keep it.
 */
export async function readTiltedPicture(molecule: MoleculeObject, readers: TiltedPictureReaders): Promise<TiltedPictureReading> {
  if (!isTilted(molecule)) return NOT_ASKED;
  // Readers get no hydrogen bonds, and bonds are found again by their ends.
  const picture = chemicalMolecule(molecule) as MoleculeObject, flat = chemicalMolecule(moleculeBeforeTilt(molecule)) as MoleculeObject;
  if (!drawsStereo(flat)) return NOT_ASKED;

  const [flatGraph, pictureGraph] = [expandNativeMoleculeLabelGroups(flat), expandNativeMoleculeLabelGroups(picture)];
  const { atoms, bonds } = flatGraph.molecule;
  const { medianBondLength, scale } = molfileCoordinateScale(atoms, bonds, RDKIT_BOND_LENGTH, nativeBondLengthPx);
  let rdkit: Answer[] = [];
  if (readers.rdkit) {
    try {
      const answers = [];
      // RDKit's limits are lengths, so near edge-on the answer can turn on the size: as drawn, scaled by the drawn bonds (a
      // MOL file), and by the bond length the style states (a CDXML file).
      const { bondLengthPx } = molecule.style;
      const stated = typeof bondLengthPx === "number" && bondLengthPx > 0 ? bondLengthPx : nativeBondLengthPx;
      for (const coordinateScale of new Set([1, scale, RDKIT_BOND_LENGTH / stated])) {
        answers.push(await askRdkit(readers.rdkit, smilesMolfile(flatGraph, { coordinateScale }), smilesMolfile(pictureGraph, { coordinateScale })));
      }
      if (answers.every((answer) => answer !== undefined)) rdkit = answers;
    } catch {
      // Not loaded, stopped, or it cannot read this molecule: the other reader's answer stands alone.
    }
  }
  let openChemLib: Answer | undefined;
  if (readers.openChemLib) {
    try {
      openChemLib = askOpenChemLib(readers.openChemLib, liveStereoPerceptionMolfile(flat).molfile, liveStereoPerceptionMolfile(picture).molfile);
    } catch {
      // As above.
    }
  }

  const answers = [...rdkit, ...(openChemLib ? [openChemLib] : [])];
  // The label expansion appends the atoms of a group, so a place inside one is shown on the atom that carries the label.
  const owners = new Map(flatGraph.expansions.flatMap(({ atomId, atomIds }) => atomIds.map((id) => [id, atomId] as const)));
  const marks = new Map<string, TiltedPictureMark>();
  const mark = (place: string, meant: Letter, now: Letter, agreed: boolean): void => {
    const ends = place.slice(1).split("-").map((index) => {
      const id = atoms[Number(index)]!.id;
      return owners.get(id) ?? id;
    });
    const bond = ends.length === 2 && flat.bonds.find(({ fromAtomId, toAtomId }) => ends.includes(fromAtomId) && ends.includes(toAtomId));
    const key = bond ? `bond ${bond.id}` : `atom ${ends[0]}`;
    const shown = agreed && meant !== undefined && meant !== now;
    if (marks.has(key)) return;
    marks.set(key, { ...(bond ? { bondId: bond.id } : { atomId: ends[0]! }), ...(meant === undefined ? {} : { meant }),
      now: shown ? now ?? "unreadable" : "readers differ", message: sentence(Boolean(bond), meant, now, shown) });
  };

  for (const place of new Set(answers.flatMap(({ changes }) => [...changes.keys()]))) {
    // A reader that sees nothing here in the flat drawing either has no say.
    const asked = answers.filter(({ changes, reads }) => changes.has(place) || reads(place));
    const found = answers.flatMap(({ changes }) => changes.get(place) ?? []);
    const spoken = found.find(({ meant, now, lost }) => meant !== undefined && (lost || now !== undefined));
    const agreed = asked.length === found.length && spoken !== undefined && found.every(({ lost }) => lost === spoken.lost);
    mark(place, spoken?.meant ?? found.find(({ meant }) => meant !== undefined)?.meant, spoken?.now, agreed);
  }
  if (marks.size === 0 && answers.some(({ differs }) => differs)) {
    // Read as another molecule, with no place named: every place the drawing marks is in doubt.
    const index = new Map(atoms.map(({ id }, position) => [id, position]));
    for (const { display, order, fromAtomId, toAtomId } of bonds) {
      const from = index.get(fromAtomId)!, to = index.get(toAtomId)!;
      if (display?.bondStyle === "wedge" || display?.bondStyle === "hashed") mark(atomPlace(from), undefined, undefined, false);
      else if (order === "double") mark(bondPlace(from, to), undefined, undefined, false);
    }
  }
  if (marks.size === 0) {
    const stereogenic = readers.openChemLib?.perceiveUnrepresentableStereo && openChemLib
      ? new Set(readers.openChemLib.perceiveUnrepresentableStereo(liveStereoPerceptionMolfile(flat).molfile).alleneAtoms) : undefined;
    for (const id of edgeOnAllenes(flatGraph.molecule, pictureGraph.molecule, medianBondLength ?? nativeBondLengthPx)) {
      const index = atoms.findIndex((atom) => atom.id === id);
      if (!stereogenic || stereogenic.has(index)) mark(atomPlace(index), undefined, undefined, false);
    }
  }
  const order = new Map([...molecule.atoms, ...molecule.bonds].map(({ id }, position) => [id, position]));
  const position = (entry: TiltedPictureMark): number => order.get("atomId" in entry ? entry.atomId : entry.bondId)!;
  return { marks: [...marks.values()].sort((a, b) => position(a) - position(b)), readers: { rdkit: rdkit.length > 0, openChemLib: openChemLib !== undefined } };
}

export const TILTED_PICTURE_CODE = "export.tilted_picture";

/**
 * What to say of `molecules` (in the order of the export, numbered from 1) in a file that holds only their picture: CDXML,
 * CDX, MOL or SDF without the ChemDraft document in it. A molecule for which `keepsDepth` answers true is left out: the
 * file holds its xyz, which other programs read instead of the picture. One warning for each molecule whose picture another program can
 * read differently, and one for each whose picture RDKit could not check. The readers are loaded only for a tilted
 * molecule that states stereochemistry.
 */
export async function tiltedPictureExportWarnings(
  molecules: readonly MoleculeObject[], loadReaders: () => Promise<TiltedPictureReaders>,
  keepsDepth: (molecule: MoleculeObject) => boolean = () => false
): Promise<ExportWarning[]> {
  const warnings: ExportWarning[] = [];
  let readers: TiltedPictureReaders | undefined;
  for (const [index, molecule] of molecules.entries()) {
    if (!isTilted(molecule) || keepsDepth(molecule) || !drawsStereo(molecule)) continue;
    readers ??= await loadReaders().catch(() => ({}));
    const { marks, readers: answered } = await readTiltedPicture(molecule, readers);
    const tilted = `Molecule ${index + 1} is tilted, and this format keeps only the picture.`;
    if (marks.length > 0) {
      warnings.push({ code: TILTED_PICTURE_CODE, severity: "warning", objectId: molecule.id,
        message: `${tilted} Other programs may read R/S or E/Z differently at ${marks.length === 1 ? "1 place" : `${marks.length} places`}.` });
    } else if (!answered.rdkit) {
      warnings.push({ code: TILTED_PICTURE_CODE, severity: "warning", objectId: molecule.id,
        message: `${tilted} ChemDraft could not check how other programs read its R/S and E/Z.` });
    }
  }
  return warnings;
}

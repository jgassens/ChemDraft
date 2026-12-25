import {
  chemicalBonds, isDativeBond, isHydrogenBond, type ChemDraftDocument, type DocumentObject, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import type { ExportWarning } from "@chemdraft/export-engine";
import { reflectPointAcrossLine } from "@chemdraft/layout-engine";
import { drawsStereo } from "./drawnStereo";
import { normalizeNativeMoleculeGeometry } from "./molecule";

/**
 * The flat drawing: where the atoms of a tilted molecule stood before its first tilt.
 *
 * A tilt squeezes the picture, and a squeezed picture can read as another isomer, or as none. The molecule keeps
 * meaning what was drawn, so that drawing is stored beside the picture, in `compatibility.unknown.flatDrawing`. The bag
 * is open in the file format, so releases that do not know the record keep it as it is.
 *
 * What counts as the molecule is read from `moleculeBeforeTilt`; what the page shows is the molecule itself. An edit of
 * the chemistry is made in both: atoms and bonds are the molecule's own, and what the edit added is given a place in the
 * flat drawing (`carriedPositions`). So the record ends only where a new drawing replaces the old one (`withoutFlatDrawing`).
 */
export const flatDrawingKey = "flatDrawing";

export interface FlatDrawing {
  readonly v: 1;
  /** Where each atom stood, by atom id, in page units. Only the shape counts, not the place. */
  readonly atoms: Readonly<Record<string, readonly [number, number]>>;
  /** Flat drawings of molecules joined to this one, each with a place of its own. Gone with the next commit. */
  readonly joined?: readonly FlatDrawing["atoms"][];
  /** Key of the graph the record was written for (`graphKey`). */
  readonly graph: string;
  /** Key of the picture as it was last committed (`pictureKey`), read only when a file is opened. */
  readonly seen: string;
}

/** Farther out than any page reaches. A coordinate a file cannot hold is a broken record. */
const COORDINATE_LIMIT = 100_000;
/** Closer than this, two drawings differ only by how a tilt rounds coordinates (to 0.001). */
const SAME_PLACE_PX = 0.005;
/** Closer than this, two atoms stand on one spot. */
const SAME_SPOT_PX = 0.5;

const byText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/** 53 bits of a text, so that the file holds a short key and not the text. */
function shortKey(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The narrow end of these marks says which atom they describe, so their direction is chemistry. */
const isStereoMark = (style: string | undefined): style is "wedge" | "hashed" | "wavy" =>
  style === "wedge" || style === "hashed" || style === "wavy";

/**
 * The one spelling of a molecule's graph: each atom by the fields the caller compares, each bond by its ends, order, mark
 * and E/Z. Positions and looks are left out, and so is a hydrogen bond: it is no chemical bond, so it may come and go.
 * `marked` says on which bonds a wedge, hash or wavy mark states something.
 */
export function moleculeGraphText(molecule: MoleculeObject, atomFields: (atom: MoleculeAtom) => readonly unknown[],
  marked: (bond: MoleculeBond) => boolean = () => true): string {
  const bondKey = (bond: MoleculeBond): string => {
    const style = bond.display?.bondStyle;
    const mark = isStereoMark(style) && marked(bond) ? style : isDativeBond(bond) ? "dative" : "";
    const ends = [bond.fromAtomId, bond.toAtomId];
    return JSON.stringify([mark ? ends : ends.sort(byText), bond.order, mark, bond.stereo ?? ""]);
  };
  const atoms = molecule.atoms.map((atom) => JSON.stringify(atomFields(atom)));
  return JSON.stringify([atoms.sort(byText), chemicalBonds(molecule.bonds).map(bondKey).sort(byText)]);
}

/** Atoms and bonds without positions or looks. */
const graphKey = (molecule: MoleculeObject): string => shortKey(moleculeGraphText(molecule,
  (atom) => [atom.id, atom.element, atom.formalCharge, atom.isotope ?? 0, atom.hydrogenCount ?? -1]));

function pictureKey(molecule: MoleculeObject): string {
  return shortKey(JSON.stringify(molecule.atoms.map(({ id, x, y }) => [id, x, y]).sort((a, b) => byText(String(a[0]), String(b[0])))));
}

type Positions = ReadonlyMap<string, readonly [number, number]>;

interface StoredRecord { positions: Positions; joined: readonly Positions[]; graph: string; seen: string }

/** The record as stored when its form is right: nothing in a file is trusted. */
function storedRecord(molecule: MoleculeObject): StoredRecord | undefined {
  const record = molecule.compatibility?.unknown[flatDrawingKey] as Partial<FlatDrawing> | null | undefined;
  if (typeof record !== "object" || record === null || record.v !== 1 || typeof record.graph !== "string" || typeof record.seen !== "string" ||
      !Array.isArray(record.joined ?? [])) return undefined;
  const [positions, ...joined] = [record.atoms, ...(record.joined ?? [])].map(readPlaces);
  return positions && joined.every((piece) => piece !== undefined) ? { positions, joined: joined as Positions[], graph: record.graph, seen: record.seen } : undefined;
}

function readPlaces(atoms: unknown): Positions | undefined {
  if (typeof atoms !== "object" || atoms === null || Array.isArray(atoms)) return undefined;
  const places = Object.entries(atoms as Record<string, unknown>);
  return places.every(([, point]) => Array.isArray(point) && point.length === 2 &&
    point.every((value) => typeof value === "number" && Math.abs(value) <= COORDINATE_LIMIT)) ? new Map(places as [string, [number, number]][]) : undefined;
}

/** Whether the record was written for this very graph, atom by atom. */
const isWrittenFor = (record: StoredRecord, molecule: MoleculeObject): boolean => record.joined.length === 0 && molecule.atoms.length > 0 &&
  record.positions.size === molecule.atoms.length && molecule.atoms.every(({ id }) => record.positions.has(id)) && record.graph === graphKey(molecule);

type Point = readonly [number, number];
const plus = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];

/**
 * Where the atoms of `molecule` stand in the flat drawing of `record`, which may have been written before an edit. An atom
 * it knows stays where it is. What an edit added is placed from its bonded neighbor with the offset it has in the picture,
 * new atoms that are bonded together as one rigid piece, and so is a molecule that was joined, with its own flat drawing.
 * A part with no bond to the rest keeps its offset to the middle of the picture. None when no atom is known.
 */
function carriedPositions({ positions, joined }: StoredRecord, molecule: MoleculeObject): Positions | undefined {
  const known = molecule.atoms.map(({ id }) => id).filter((id) => positions.has(id));
  if (known.length === 0) return undefined;
  const shown = positionsOf(molecule.atoms), placed = new Map(known.map((id) => [id, positions.get(id)!]));
  const chemical = chemicalBonds(molecule.bonds), bonds = [...chemical, ...molecule.bonds.filter(isHydrogenBond)];
  const added = new Set(molecule.atoms.map(({ id }) => id).filter((id) => !placed.has(id)));
  const middleOf = (points: Positions, ids: readonly string[]) => middle(ids.map((id) => points.get(id)!));

  /**
   * The offset of the picture. Of two ligands at one end of a double bond, a tilt can bring the new one to the side of the
   * other, where the drawing says no E or Z. It is mirrored to the free side then, unless the picture has both on one side.
   */
  const besideNeighbor = (id: string, near: string): Point => {
    const at = placed.get(near)!, spot = plus(at, minus(shown.get(id)!, shown.get(near)!));
    const ends = chemical.flatMap(({ fromAtomId, toAtomId, order }) => {
      const end = fromAtomId === near ? toAtomId : toAtomId === near ? fromAtomId : undefined;
      return end !== undefined && placed.has(end) ? [{ end, order }] : [];
    });
    const axis = ends.find(({ order }) => order === "double")?.end, ligand = ends.find(({ end }) => end !== axis)?.end;
    if (axis === undefined || ligand === undefined || ends.length !== 2) return spot;
    const onOneSide = (points: Positions, point: Point): boolean => {
      const [ax, ay] = minus(points.get(axis)!, points.get(near)!);
      const [one, other] = [point, points.get(ligand)!].map((to) => minus(to, points.get(near)!)).map(([x, y]) => ax * y - ay * x);
      return one! * other! > 1;
    };
    if (!onOneSide(placed, spot) || onOneSide(shown, shown.get(id)!)) return spot;
    const [from, to] = [at, placed.get(axis)!].map(([x, y]) => ({ x, y })), mirrored = reflectPointAcrossLine({ x: spot[0], y: spot[1] }, from!, to!);
    return [mirrored.x, mirrored.y];
  };

  const place = (first: string, near?: string) => {
    const piece = joined.find((atoms) => atoms.has(first)), shape = piece ?? shown;
    const ids = piece ? [...added].filter((id) => piece.has(id)) : [first];
    // The list grows while it is walked: every added atom that bonds lead to belongs to the piece.
    if (!piece) for (const id of ids) for (const { fromAtomId, toAtomId } of bonds) {
      const next = fromAtomId === id ? toAtomId : toAtomId === id ? fromAtomId : id;
      if (added.has(next) && !ids.includes(next) && !joined.some((atoms) => atoms.has(next))) ids.push(next);
    }
    const move = near !== undefined ? minus(besideNeighbor(first, near), shape.get(first)!)
      : minus(plus(middleOf(positions, known), minus(middleOf(shown, ids), middleOf(shown, known))), middleOf(shape, ids));
    for (const id of ids) {
      placed.set(id, plus(shape.get(id)!, move));
      added.delete(id);
    }
  };
  while (added.size > 0) {
    const bond = bonds.find(({ fromAtomId, toAtomId }) => added.has(fromAtomId) !== added.has(toAtomId));
    if (!bond) place([...added][0]!);
    else if (added.has(bond.fromAtomId)) place(bond.fromAtomId, bond.toAtomId);
    else place(bond.toAtomId, bond.fromAtomId);
  }

  // Two bonded atoms on one spot would leave the bond without a direction, so one of them takes the picture's offset.
  for (const { fromAtomId, toAtomId } of chemical) {
    if (Math.hypot(...minus(placed.get(toAtomId)!, placed.get(fromAtomId)!)) >= SAME_SPOT_PX) continue;
    const [moved, fixed] = positions.has(toAtomId) ? [fromAtomId, toAtomId] : [toAtomId, fromAtomId];
    const offset = minus(shown.get(moved)!, shown.get(fixed)!);
    placed.set(moved, plus(placed.get(fixed)!, Math.hypot(...offset) < SAME_SPOT_PX ? [0, 10 * SAME_SPOT_PX] : offset));
  }
  return placed;
}

const readPositions = new WeakMap<MoleculeObject, { compatibility: unknown; atoms: unknown; bonds: unknown; positions: Positions | undefined }>();

/** The flat drawing's positions when the molecule has a record, carried over any edit made since it was written. */
function flatPositions(molecule: MoleculeObject): Positions | undefined {
  if (molecule.compatibility?.unknown[flatDrawingKey] === undefined) return undefined;
  const { compatibility, atoms, bonds } = molecule;
  const known = readPositions.get(molecule);
  if (known && known.compatibility === compatibility && known.atoms === atoms && known.bonds === bonds) return known.positions;
  const record = storedRecord(molecule);
  const positions = record && (isWrittenFor(record, molecule) ? record.positions : carriedPositions(record, molecule));
  readPositions.set(molecule, { compatibility, atoms, bonds, positions });
  return positions;
}

/** Whether the molecule is tilted: it has a flat drawing. */
export function isTilted(molecule: MoleculeObject): boolean {
  return flatPositions(molecule) !== undefined;
}

function withRecord(molecule: MoleculeObject, positions: Positions, joined: readonly Positions[] = []): MoleculeObject {
  const record: FlatDrawing = { v: 1, atoms: Object.fromEntries(positions), ...(joined.length > 0 ? { joined: joined.map((piece) => Object.fromEntries(piece)) } : {}),
    graph: graphKey(molecule), seen: pictureKey(molecule) };
  return { ...molecule, compatibility: { warnings: [], ...molecule.compatibility,
    unknown: { ...molecule.compatibility?.unknown, [flatDrawingKey]: record } } };
}

/** `molecule` with its record written for the atoms, bonds and picture it has now, or without one that is broken. */
export function withSettledFlatDrawing(molecule: MoleculeObject): MoleculeObject {
  const record = storedRecord(molecule), positions = flatPositions(molecule);
  if (!record || !positions) return withoutFlatDrawing(molecule);
  return isWrittenFor(record, molecule) && record.seen === pictureKey(molecule) ? molecule : withRecord(molecule, positions);
}

/** The molecule without the record: the picture is what it means. The same object when it has none. */
export function withoutFlatDrawing(molecule: MoleculeObject): MoleculeObject {
  if (molecule.compatibility?.unknown[flatDrawingKey] === undefined) return molecule;
  const { [flatDrawingKey]: _record, ...unknown } = molecule.compatibility.unknown;
  return { ...molecule, compatibility: { ...molecule.compatibility, unknown } };
}

const positionsOf = (atoms: readonly MoleculeAtom[]): Positions => new Map(atoms.map(({ id, x, y }) => [id, [x, y]]));

function middle(points: Iterable<readonly [number, number]>): [number, number] {
  let x = 0, y = 0, count = 0;
  for (const point of points) { x += point[0]; y += point[1]; count++; }
  return count === 0 ? [0, 0] : [x / count, y / count];
}

/** From the middle of the flat drawing to the middle of the picture: the record does not follow a move across the page. */
function offsetToPicture(atoms: readonly MoleculeAtom[], positions: Positions): [number, number] {
  const flat = middle(atoms.map((atom) => positions.get(atom.id)!)), shown = middle(atoms.map(({ x, y }) => [x, y] as const));
  const dx = shown[0] - flat[0], dy = shown[1] - flat[1];
  // Rounding alone must not shift a drawing that never moved.
  return Math.hypot(dx, dy) < SAME_PLACE_PX ? [0, 0] : [dx, dy];
}

const flatMolecules = new WeakMap<MoleculeObject, { atoms: unknown; positions: Positions; flat: MoleculeObject }>();

/**
 * The molecule as it was drawn before it was tilted, about the middle of its present picture, with no depth and no
 * record: what every reading of its stereochemistry reads, and what Clean Up starts from. A molecule that is not
 * tilted is returned as it is.
 */
export function moleculeBeforeTilt(molecule: MoleculeObject): MoleculeObject {
  const positions = flatPositions(molecule);
  if (!positions) return molecule;
  const known = flatMolecules.get(molecule);
  if (known && known.atoms === molecule.atoms && known.positions === positions) return known.flat;
  const [dx, dy] = offsetToPicture(molecule.atoms, positions);
  const { transform, ...rest } = withoutFlatDrawing(molecule);
  const { tiltXDegrees: _x, tiltYDegrees: _y, ...untilted } = transform ?? {};
  const flat = normalizeNativeMoleculeGeometry({ ...rest, ...(transform ? { transform: untilted as MoleculeObject["transform"] } : {}),
    atoms: molecule.atoms.map(({ z: _z, ...atom }) => {
      const [x, y] = positions.get(atom.id)!;
      return { ...atom, x: x + dx, y: y + dy };
    }) } as MoleculeObject);
  flatMolecules.set(molecule, { atoms: molecule.atoms, positions, flat });
  return flat;
}

/**
 * `tilted`, a tilt of `before`, with the drawing from before the first tilt. A later tilt keeps the first record. A tilt
 * that ends on that drawing again needs none: later edits then read what is drawn, as in any flat molecule. It gets the
 * exact positions, so that rounding is no change to anybody. While there is depth from the tilt the record stays, however
 * small the tilt. Depth a file brought (`fileDepth`) is not from the tilt once the angles are back at 0.
 */
export function withFlatDrawingOfTilt(before: MoleculeObject, tilted: MoleculeObject, turnDegrees = 0, fileDepth = false): MoleculeObject {
  const earlier = flatPositions(before);
  let positions = earlier ?? positionsOf(before.atoms);
  if (turnDegrees !== 0) positions = mapped(positions, turnBy(turnDegrees));
  const [dx, dy] = offsetToPicture(tilted.atoms, positions);
  const depth = tilted.atoms.reduce((sum, { z }) => sum + (z ?? 0), 0) / tilted.atoms.length;
  const { tiltXDegrees = 0, tiltYDegrees = 0 } = tilted.transform ?? {};
  const depthIsTheFiles = fileDepth && tiltXDegrees === 0 && tiltYDegrees === 0 && before.transform !== tilted.transform;
  const flatAgain = tilted.atoms.every(({ id, x, y, z }) => {
    const [flatX, flatY] = positions.get(id)!;
    return [flatX + dx - x, flatY + dy - y, depthIsTheFiles ? 0 : (z ?? 0) - depth].every((distance) => Math.abs(distance) < SAME_PLACE_PX);
  });
  if (!flatAgain) return withRecord(tilted, positions);
  const untouched = new Map(before.atoms.map((atom) => [atom.id, atom.z]));
  return normalizeNativeMoleculeGeometry({ ...withoutFlatDrawing(tilted), atoms: tilted.atoms.map(({ z, ...atom }) => {
    const [x, y] = positions.get(atom.id)!, own = earlier ? z : untouched.get(atom.id);
    return { ...atom, x: x + dx, y: y + dy, ...(own === undefined ? {} : { z: own }) };
  }) });
}

/** Whether an edit left the flat drawing where it was: `after` has one if `before` had, and no atom of both moved in it. */
export function keepsFlatDrawing(before: MoleculeObject, after: MoleculeObject): boolean {
  const start = flatPositions(before), end = flatPositions(after);
  return !start || !end ? start === end : [...end].every(([id, [x, y]]) => !start.has(id) || (start.get(id)![0] === x && start.get(id)![1] === y));
}

type PointMap = (x: number, y: number) => [number, number];
const mapped = (positions: Positions, map: PointMap): Positions => new Map([...positions].map(([id, [x, y]]) => [id, map(x, y)]));
const turnBy = (degrees: number): PointMap => {
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  return (x, y) => [x * cos - y * sin, x * sin + y * cos];
};

/** What an operation on the whole molecule did to the page: a turn, a mirror, or a change of size. */
export type WholeMoleculeMotion =
  | { readonly turnDegrees: number }
  | { readonly mirror: "horizontal" | "vertical" }
  | { readonly scaleX: number; readonly scaleY: number };

/**
 * `moved`, the whole of `before` after `motion`, with its flat drawing taken along. A mirror must reach the record, or
 * the molecule would still mean the hand from before the flip. A turn and a change of size only keep the way back at the
 * same angle and size. A stretch in one direction squeezes the picture, as a tilt does, so the record takes the mean size.
 */
export function withFlatDrawingMoved(before: MoleculeObject, moved: MoleculeObject, motion: WholeMoleculeMotion): MoleculeObject {
  const positions = flatPositions(before);
  if (!positions) return moved;
  const size = "scaleX" in motion ? Math.sqrt(motion.scaleX * motion.scaleY) : 1;
  const map: PointMap = "turnDegrees" in motion ? turnBy(motion.turnDegrees)
    : "mirror" in motion ? (x, y) => motion.mirror === "horizontal" ? [-x, y] : [x, -y]
      : (x, y) => [x * size, y * size];
  const next = mapped(positions, map);
  return [...next.values()].every((point) => point.every((value) => Math.abs(value) <= COORDINATE_LIMIT))
    ? withRecord(moved, next) : moved;
}

/**
 * `joined`, holding every atom of `host` and of `absorbed` (on the new ids of `atomIds`), with both flat drawings. The one
 * of `absorbed` gets its place from the bond that joins the two. A part that was never tilted is its own flat drawing.
 */
export function withJoinedFlatDrawings(host: MoleculeObject, absorbed: MoleculeObject, atomIds: ReadonlyMap<string, string>,
  joined: MoleculeObject): MoleculeObject {
  if (!isTilted(host) && !isTilted(absorbed)) return joined;
  const own = isTilted(host) ? storedRecord(host)! : { positions: positionsOf(host.atoms), joined: [] };
  const piece = new Map(moleculeBeforeTilt(absorbed).atoms.map(({ id, x, y }) => [atomIds.get(id) ?? id, [x, y] as const]));
  return withRecord(joined, own.positions, [...own.joined, piece]);
}

const mapMolecules = (document: ChemDraftDocument, map: (molecule: MoleculeObject) => MoleculeObject): ChemDraftDocument => {
  const pages = document.pages.map((page) => {
    const objects = page.objects.map((object): DocumentObject =>
      object.type === "molecule" && object.compatibility?.unknown[flatDrawingKey] !== undefined ? map(object) : object);
    return objects.some((object, index) => object !== page.objects[index]) ? { ...page, objects } : page;
  });
  return pages.some((page, index) => page !== document.pages[index]) ? { ...document, pages } : document;
};

/** What a commit does to the records: each is written for the molecule as it is now (`withSettledFlatDrawing`). */
export const withCommittedFlatDrawings = (document: ChemDraftDocument): ChemDraftDocument => mapMolecules(document, withSettledFlatDrawing);

export const FLAT_DRAWING_DROPPED_CODE = "document.flat_drawing_dropped";

/**
 * A document as read from a file, without the records that do not describe it: broken ones, and those of a molecule that
 * a release without the record edited, moved or flipped. Only then can the picture have changed unseen, so `seen` is
 * asked here and nowhere else. One warning tells the user that these molecules now mean what their picture shows;
 * `source` names the document it is about when an open offers two.
 */
export function openedFlatDrawings(document: ChemDraftDocument, source?: string):
  { document: ChemDraftDocument; warnings: { code: string; message: string; sourceObjectId?: string }[] } {
  const dropped: MoleculeObject[] = [];
  const opened = mapMolecules(document, (molecule) => {
    const record = storedRecord(molecule);
    if (record && isWrittenFor(record, molecule) && record.seen === pictureKey(molecule)) return molecule;
    dropped.push(molecule);
    return withoutFlatDrawing(molecule);
  });
  const named = dropped.filter(drawsStereo);
  if (named.length === 0) return { document: opened, warnings: [] };
  return { document: opened, warnings: [{ code: FLAT_DRAWING_DROPPED_CODE,
    message: `${source ? `${source}: ` : ""}${named.length === 1
      ? "A tilted structure no longer matches its stored flat drawing. It is now read as it is drawn."
      : `${named.length} tilted structures no longer match their stored flat drawings. They are now read as they are drawn.`}`,
    ...(named.length === 1 ? { sourceObjectId: named[0]!.id } : {}) }] };
}

export const WRITTEN_BEFORE_TILT_CODE = "export.written_from_flat_drawing";

/**
 * The line that goes with a text (SMILES, InChI, a name) written from the flat drawing, or none: a molecule that is not
 * tilted, or that has no stereochemistry, reads the same from its picture. `number`: its place in the export, from 1.
 */
export function writtenBeforeTiltWarnings(molecule: MoleculeObject, number: number): ExportWarning[] {
  return isTilted(molecule) && drawsStereo(molecule) ? [{ code: WRITTEN_BEFORE_TILT_CODE, severity: "info", objectId: molecule.id,
    message: `Molecule ${number} is tilted; written from the drawing before the tilt.` }] : [];
}

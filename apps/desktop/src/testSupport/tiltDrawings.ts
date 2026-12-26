// Flat drawings as CDXML, the tilts the X/Y handle and the angle boxes make of them, and what RDKit reads of the CDXML that
// is exported afterwards. Shared by the tests of tilted molecules.
import { exportDocumentToCdxml, openChemDraftPayload } from "@chemdraft/cdx-compat";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import {
  nativeMoleculeCenter, nativeMoleculePartBounds, nativeMoleculeTransformState, normalizeCommittedDocument, tiltNativeMoleculePartsProjectedPlane,
  tiltNativeMoleculeProjectedPlane
} from "../documentWorkflow";

export const node = (id: number, x: number, y: number, element = 6, extra = "") =>
  `<n id="${id}" p="${x.toFixed(2)} ${y.toFixed(2)}"${element === 6 ? "" : ` Element="${element}"`} ${extra}/>`;
export const line = (id: number, from: number, to: number, extra = "") => `<b id="${id}" B="${from}" E="${to}" ${extra}/>`;
export const cdxmlPage = (...bodies: string[]) => `<?xml version="1.0"?><CDXML BondLength="16.5"><page id="1" BoundingBox="0 0 540 720">${
  bodies.map((body, index) => `<fragment id="${2000 + index}">${body}</fragment>`).join("")}</page></CDXML>`;
export const WEDGE = 'Display="WedgeBegin"', HASH = 'Display="WedgedHashBegin"', DOUBLE = 'Order="2"';
const [F, CL, BR, I, H] = [9, 17, 35, 53, 1];

const methineAt = (mark: string) => node(3, 100, 100) + node(4, 108, 86, F) + node(5, 108, 114, CL) + node(6, 84, 100) + line(10, 3, 4) + line(11, 3, 5) + line(12, 3, 6, mark);
const turnedAt = (mark: string) => node(3, 100, 100) + node(4, 114, 108, F) + node(5, 86, 108, CL) + node(6, 100, 84) + line(10, 3, 4) + line(11, 3, 5) + line(12, 3, 6, mark);
const ringAtom = (k: number, radius = 16) => [100 + radius * Math.cos((90 - 60 * k) * Math.PI / 180), 100 - radius * Math.sin((90 - 60 * k) * Math.PI / 180)] as const;
const dimethylcyclohexane = (first: string, second: string) => [0, 1, 2, 3, 4, 5].map((k) => node(20 + k, ...ringAtom(k))).join("") + node(30, ...ringAtom(0, 32)) +
  node(31, ...ringAtom(3, 32)) + [0, 1, 2, 3, 4, 5].map((k) => line(40 + k, 20 + k, 20 + (k + 1) % 6)).join("") + line(50, 20, 30, first) + line(51, 23, 31, second);

/** The drawings of the measurements the rule was built on, by name. */
export const DRAWINGS = {
  wedge: methineAt(WEDGE), hash: methineAt(HASH), turned: turnedAt(WEDGE), "no stereo": turnedAt(""),
  "E-but-2-ene": node(3, 86, 108) + node(4, 100, 100) + node(5, 114, 108) + node(6, 128, 100) + line(10, 3, 4) + line(11, 4, 5, DOUBLE) + line(12, 5, 6),
  "Z-but-2-ene": node(3, 86, 108) + node(4, 100, 100) + node(5, 116, 100) + node(6, 130, 108) + line(10, 3, 4) + line(11, 4, 5, DOUBLE) + line(12, 5, 6),
  "trans-1,4-dimethylcyclohexane": dimethylcyclohexane(WEDGE, HASH), "cis-1,4-dimethylcyclohexane": dimethylcyclohexane(WEDGE, WEDGE),
  "four bonds": node(3, 100, 100) + node(4, 116, 100) + node(5, 100, 116, CL) + node(6, 84, 100, F) + node(7, 100, 84, BR) + line(10, 3, 4, WEDGE) + line(11, 3, 5) +
    line(12, 3, 6) + line(13, 3, 7),
  "T-shape": node(3, 100, 100) + node(4, 84, 100, F) + node(5, 116, 100, CL) + node(6, 100, 116) + line(10, 3, 4) + line(11, 3, 5) + line(12, 3, 6, WEDGE),
  "four-substituent alkene": node(3, 100, 100) + node(4, 116, 100) + node(5, 92, 86, F) + node(6, 92, 114, CL) + node(7, 124, 86, BR) + node(8, 124, 114, I) +
    line(10, 3, 4, DOUBLE) + line(11, 3, 5) + line(12, 3, 6) + line(13, 4, 7) + line(14, 4, 8),
  allene: node(3, 289, 281) + node(4, 300, 300) + node(5, 322, 300) + node(6, 344, 300) + node(7, 355, 281) + node(8, 289, 319, H) + node(9, 355, 319, H) + line(10, 3, 4) +
    line(11, 4, 5, DOUBLE) + line(12, 5, 6, DOUBLE) + line(13, 6, 7, WEDGE) + line(14, 4, 8) + line(15, 6, 9, HASH)
} as const;
export type DrawingName = keyof typeof DRAWINGS;

export const opened = (cdxml: string): ChemDraftDocument => normalizeCommittedDocument(openChemDraftPayload(cdxml).document!);
export const drawing = (name: DrawingName): ChemDraftDocument => opened(cdxmlPage(DRAWINGS[name]));
export const moleculesOf = (document: ChemDraftDocument) => document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
export const moleculeOf = (document: ChemDraftDocument) => moleculesOf(document)[0]!;

/** 500 atoms: the wedged center on a long folded chain. */
export function wedgeOnChain(): ChemDraftDocument {
  const perRow = 23, spacing = 22;
  const nodes = [node(1, 100, 100), node(2, 108, 86, F), node(3, 108, 114, CL), node(4, 84, 100)];
  const lines = [line(2001, 1, 2), line(2002, 1, 3), line(2003, 1, 4, WEDGE)];
  for (let index = 0; index < 496; index += 1) {
    const row = Math.floor(index / perRow), column = row % 2 ? perRow - 1 - index % perRow : index % perRow;
    nodes.push(node(10 + index, 84 - column * spacing, 140 + row * spacing));
    lines.push(line(3000 + index, index === 0 ? 4 : 9 + index, 10 + index));
  }
  return opened(cdxmlPage(nodes.join("") + lines.join("")));
}

const rad = (degrees: number) => degrees * Math.PI / 180;
/** The whole molecule tilted to X and Y from the angles it has, before the commit normalizes it. */
export function tiltedTo(document: ChemDraftDocument, x: number, y: number, which = 0): ChemDraftDocument {
  const molecule = moleculesOf(document)[which]!, from = nativeMoleculeTransformState(molecule);
  return tiltNativeMoleculeProjectedPlane(document, molecule.id, nativeMoleculeCenter(molecule), 0, rad(x), { tiltYRad: rad(y),
    fromTiltRad: rad(from.tiltXDegrees ?? 0), fromTiltYRad: rad(from.tiltYDegrees ?? 0), fromRotationDegrees: from.rotationDegrees,
    rotationDegrees: from.rotationDegrees, persistTransform: true }).document;
}
/** Some atoms (by index) tilted about the middle of their box, as the handle of a part selection does. */
export function tiltedPart(document: ChemDraftDocument, atomIndices: readonly number[], x: number, y: number): ChemDraftDocument {
  const molecule = moleculeOf(document), atomIds = atomIndices.map((index) => molecule.atoms[index]!.id);
  const target = { objectId: molecule.id, kind: "parts" as const, atomIds,
    bondIds: molecule.bonds.filter((bond) => atomIds.includes(bond.fromAtomId) && atomIds.includes(bond.toAtomId)).map(({ id }) => id) };
  const box = nativeMoleculePartBounds(molecule, target)!;
  return tiltNativeMoleculePartsProjectedPlane(document, target, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 0, rad(x), { tiltYRad: rad(y) }).document;
}

/**
 * The first molecule of the exported CDXML (no ChemDraft document in it) as a molfile, at the bond length RDKit's own CDXML
 * reader scales to. Written here from the text of the file, so that no code of the app decides what the picture says.
 */
export function exportedPicture(document: ChemDraftDocument): string {
  const text = exportDocumentToCdxml(document, { embedNativePayload: false }).contents;
  const scale = 1.5 / Number(/<CDXML\b[^>]*\bBondLength="([^"]+)"/.exec(text)![1]);
  const fragment = /<fragment\b[\s\S]*?<\/fragment>/.exec(text)![0];
  const attributes = (tag: string) => [...fragment.matchAll(new RegExp(`<${tag} ([^>]*)>`, "g"))].map(([, all]) =>
    Object.fromEntries([...all!.matchAll(/([\w]+)="([^"]*)"/g)].map(([, name, value]) => [name, value!])) as Record<string, string>);
  const atoms = attributes("n"), bonds = attributes("b"), index = new Map(atoms.map(({ id }, position) => [id, position + 1]));
  const field = (value: number, width = 3) => String(value).padStart(width);
  const charged = atoms.flatMap(({ Charge }, position) => Charge ? [[position + 1, Number(Charge)] as const] : []);
  return ["", "", "", `${field(atoms.length)}${field(bonds.length)}  0  0  0  0  0  0  0  0999 V2000`,
    ...atoms.map(({ p, Element }) => {
      const [x, y] = p!.split(" ").map(Number);
      return `${[x! * scale, -y! * scale, 0].map((value) => value.toFixed(4).padStart(10)).join("")} ${SYMBOLS[Number(Element ?? 6)]!.padEnd(3)} 0  0  0  0  0  0`;
    }),
    ...bonds.map(({ B: from, E: to, Order, Display }) => {
      const ends = Display?.endsWith("End") ? [to, from] : [from, to];
      const mark = /^WedgedHash/.test(Display ?? "") ? 6 : /^Wedge/.test(Display ?? "") ? 1 : 0;
      return [index.get(ends[0]!)!, index.get(ends[1]!)!, Number(Order ?? 1), mark].map((value) => field(value)).join("");
    }),
    ...charged.map(([atom, charge]) => `M  CHG  1 ${field(atom)} ${field(charge)}`), "M  END", ""].join("\n");
}
export const SYMBOLS: Record<number, string> = { 1: "H", 6: "C", 7: "N", 8: "O", 9: "F", 15: "P", 16: "S", 17: "Cl", 35: "Br", 53: "I" };

/** What RDKit reads of the exported picture. */
export async function pictureSmiles(document: ChemDraftDocument): Promise<string> {
  const smiles = (await computeStructureIdentifiers(exportedPicture(document)))?.smiles;
  if (!smiles) throw new Error("RDKit could not read the exported picture");
  return smiles;
}

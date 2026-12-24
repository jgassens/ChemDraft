// Sixty drawings as the version before the moved H saved them (2026-12-23): five molecules with an N-H, each drawn at
// (300, 300) and turned by twelve angles about it, with a circled + put on the N by that version's charge tool. The label
// was then centered on its atom, and the + was clear of it in all sixty. The signs are data, read out of that version's
// documents: today's tool puts them elsewhere.
import { createEmptyDocument, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { refreshNativeSingleBondGraph } from "../src/index";

type Pair = readonly [number, number];
interface OldMolecule {
  /** The index of the N the sign belongs to. */
  nitrogen: number;
  atoms: readonly (readonly [string, number, number])[];
  /** From, to and order (1 or 2). */
  bonds: readonly (readonly [number, number, 1 | 2])[];
  /** The sign's center from its N, at 0, 30, ... 330 degrees. */
  signs: readonly Pair[];
}

const MOLECULES = {
  pyrrole: {
    nitrogen: 3,
    atoms: [["C", 283.07274, 289], ["C", 283.07274, 311], ["C", 303.99598, 317.79837], ["N", 316.92726, 300], ["C", 303.99598, 282.20163]],
    bonds: [[0, 1, 1], [1, 2, 2], [2, 3, 1], [3, 4, 1], [0, 4, 2]],
    signs: [[24, 0], [16.9706, 16.9706], [11, 19.0526], [0, 22], [-11, 19.0526], [-19.0526, 11],
      [-22, 0], [-19.0526, -11], [-11, -19.0526], [0, -22], [11, -19.0526], [19.0526, -11]]
  },
  indole: {
    nitrogen: 4,
    atoms: [["C", 300.39545, 264.08157], ["C", 279.4722, 270.87994], ["C", 274.89815, 292.39919], ["C", 291.24733, 307.12006], ["N", 291.24733, 329.12006],
      ["C", 312.17058, 335.91843], ["C", 325.10185, 318.12006], ["C", 312.17058, 300.32169], ["C", 316.74463, 278.80244]],
    bonds: [[0, 1, 2], [1, 2, 1], [2, 3, 2], [3, 4, 1], [4, 5, 1], [5, 6, 2], [6, 7, 1], [3, 7, 1], [7, 8, 2], [0, 8, 1]],
    signs: [[-17.7984, 12.9313], [-21.8795, 2.2996], [-20.098, -8.9482], [-12.9313, -17.7984], [-2.2996, -21.8795], [8.9482, -20.098],
      [17.7984, -12.9313], [21.8795, -2.2996], [16.9706, 16.9706], [12.9313, 17.7984], [2.2996, 21.8795], [-8.9482, 20.098]]
  },
  imidazole: {
    nitrogen: 4,
    atoms: [["C", 283.07274, 289], ["C", 283.07274, 311], ["N", 303.99598, 317.79837], ["C", 316.92726, 300], ["N", 303.99598, 282.20163]],
    bonds: [[0, 1, 2], [1, 2, 1], [2, 3, 2], [3, 4, 1], [0, 4, 1]],
    signs: [[6.7984, -20.9232], [16.3492, -14.7209], [21.5192, -4.5741], [24, 0], [16.0591, 17.8355], [4.5741, 21.5192],
      [-6.7984, 20.9232], [-16.3492, 14.7209], [-21.5192, 4.5741], [-20.9232, -6.7984], [-14.7209, -16.3492], [-4.5741, -21.5192]]
  },
  piperidine: {
    nitrogen: 3,
    atoms: [["C", 280.94744, 289], ["C", 280.94744, 311], ["C", 300, 322], ["N", 319.05256, 311], ["C", 319.05256, 289],
      ["C", 300, 278]],
    bonds: [[0, 1, 1], [1, 2, 1], [2, 3, 1], [3, 4, 1], [4, 5, 1], [0, 5, 1]],
    signs: [[16.9706, 16.9706], [11, 19.0526], [0, 22], [-11, 19.0526], [-19.0526, 11], [-22, 0],
      [-19.0526, -11], [-11, -19.0526], [0, -22], [11, -19.0526], [19.0526, -11], [24, 0]]
  },
  diethylamine: {
    nitrogen: 2,
    atoms: [["C", 338.10512, 305.5], ["C", 319.05256, 294.5], ["N", 300, 305.5], ["C", 280.94744, 294.5], ["C", 261.89488, 305.5]],
    bonds: [[0, 1, 1], [1, 2, 1], [2, 3, 1], [3, 4, 1]],
    signs: [[0, 22], [-11, 19.0526], [-19.0526, 11], [-22, 0], [-19.0526, -11], [-11, -19.0526],
      [0, -22], [11, -19.0526], [19.0526, -11], [24, 0], [16.9706, 16.9706], [11, 19.0526]]
  }
} satisfies Record<string, OldMolecule>;

export type OldNhMolecule = keyof typeof MOLECULES;
export const OLD_NH_MOLECULES = Object.keys(MOLECULES) as OldNhMolecule[];
export const OLD_NH_TURNS = Array.from({ length: 12 }, (_, index) => index * 30);

/** One old drawing's two objects, moved by `at`: the molecule turned by `turn` degrees, and the sign where the old version had it. */
export function oldNhObjects(name: OldNhMolecule, turn: number, id = "m", at: Pair = [0, 0]): [MoleculeObject, ElectronMarkObject] {
  const { nitrogen, atoms, bonds, signs }: OldMolecule = MOLECULES[name];
  const radians = turn * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const drawn = atoms.map(([element, x, y], index) => ({
    id: `a${index}`, element, x: 300 + (x - 300) * cos - (y - 300) * sin + at[0], y: 300 + (x - 300) * sin + (y - 300) * cos + at[1],
    formalCharge: index === nitrogen ? 1 : 0, ...(index === nitrogen ? { markCharge: 1 } : {})
  }));
  const xs = drawn.map(atom => atom.x), ys = drawn.map(atom => atom.y), left = Math.min(...xs), top = Math.min(...ys);
  const molecule = refreshNativeSingleBondGraph({
    id, type: "molecule", x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms: [], bonds: []
  }, drawn, bonds.map(([from, to, order], index) => ({
    id: `b${index}`, fromAtomId: `a${from}`, toAtomId: `a${to}`, order: order === 2 ? "double" as const : "single" as const })));
  const [dx, dy] = signs[turn / 30]!, atom = drawn[nitrogen]!;
  return [molecule, {
    id: `${id}_sign`, type: "electron-mark", markKind: "charge", charge: 1, x: atom.x + dx - 9, y: atom.y + dy - 9, width: 18, height: 18,
    rotation: 0, style: { source: "chemdraft-native-charge" }, anchor: { kind: "atom", objectId: id, atomId: atom.id }
  }];
}

export function documentOf(...objects: DocumentObject[]): ChemDraftDocument {
  const document = createEmptyDocument({ now: new Date("2026-12-23T00:00:00.000Z") });
  return { ...document, pages: [{ ...document.pages[0]!, objects }] };
}

export const oldNhDrawing = (name: OldNhMolecule, turn: number) => documentOf(...oldNhObjects(name, turn));

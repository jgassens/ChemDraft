import type { MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { nativeFigureDrawingStyle, planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import type { PluginPanelReport } from "@chemdraft/plugin-api";

import type { HydrogenCounts } from "./nmrDocumentHydrogens";
import { pluginFacingStructure, pluginHandedDrawing } from "./selectionSnapshot";

/** One atom of a document molecule, as a user draws it (document frame, y down). */
export interface DrawnAtom {
  element: string;
  x: number;
  y: number;
  charge?: number;
  isotope?: number;
  /** Radical marks on the atom. */
  radicals?: number;
  /** The atom's text is typed, so it means exactly what it spells. */
  literal?: boolean;
  /** Draw the letter of a carbon too. */
  visible?: boolean;
}

export type DrawnBond = readonly [from: number, to: number, order?: "single" | "double" | "triple"];

/** A document molecule from atoms and bonds; atom `n` has id `a<n>`. */
export function drawnMolecule(atoms: readonly DrawnAtom[], bonds: readonly DrawnBond[]): MoleculeObject {
  const nativeAtoms: MoleculeAtom[] = atoms.map((atom, index) => ({
    id: `a${index}`, element: atom.element, x: atom.x, y: atom.y, formalCharge: atom.charge ?? 0,
    ...(atom.isotope !== undefined ? { isotope: atom.isotope } : {}),
    ...(atom.radicals ? { markRadicals: atom.radicals } : {}),
    ...(atom.literal ? { labelLiteral: true } : {}),
    ...(atom.visible ? { labelVisible: true } : {})
  } as MoleculeAtom));
  const nativeBonds: MoleculeBond[] = bonds.map(([from, to, order], index) => ({
    id: `b${index}`, fromAtomId: `a${from}`, toAtomId: `a${to}`, order: order ?? "single"
  }) as MoleculeBond);
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 400, height: 400, rotation: 0, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [], atoms: nativeAtoms, bonds: nativeBonds, style: {}
  } as unknown as MoleculeObject;
}

/** The label the NMR predictor writes for an atom it read from the molfile: `[mass]Symbol[•][n](+|−)`. */
function reportedLabel(atom: { symbol: string; isotope?: number; charge: number; radical: number }): string {
  const charge = atom.charge === 0 ? "" : `${Math.abs(atom.charge) === 1 ? "" : Math.abs(atom.charge)}${atom.charge > 0 ? "+" : "\u2212"}`;
  return `${atom.isotope ?? ""}${atom.symbol}${"\u2022".repeat(atom.radical)}${charge}`;
}

/** The report the plugin writes for a drawn molecule: its atoms as the molfile handed over, labelled as the plugin does. */
export function reportOfMolecule(molecule: MoleculeObject): PluginPanelReport {
  const drawing = pluginHandedDrawing(molecule, pluginFacingStructure(molecule).structure);
  if (!drawing) throw new Error("the molecule was not handed over as a drawing");
  return {
    title: "NMR Prediction",
    sections: [{
      kind: "linkedFigure",
      spectrum: { nucleus: "1H", domain: { min: 0, max: 12 }, peaks: [] },
      structure: {
        atoms: drawing.atoms.map((atom, index) => ({ index, element: reportedLabel(atom), x: atom.x, y: atom.y })),
        bonds: drawing.bonds.map((bond) => ({ from: bond.from, to: bond.to, order: bond.order }))
      }
    }]
  } as unknown as PluginPanelReport;
}

/** What the page itself writes at each atom of the molecule: the text of the runs of its label, undefined where it draws none. */
export function pageLabelTexts(molecule: MoleculeObject, fontSize: number): (string | undefined)[] {
  const plans = planMoleculeAtomLabels(molecule, undefined, undefined, nativeFigureDrawingStyle(45, fontSize));
  return molecule.atoms.map((atom) => {
    const plan = plans.find((candidate) => candidate.atom.id === atom.id);
    return plan ? plan.layout.runs.map((run) => run.text).join("") : undefined;
  });
}

/** A drawn molecule that the window and the page must write alike, with the hydrogens ChemDraft counts at its atoms. */
export interface LetterCase {
  name: string;
  molecule: MoleculeObject;
  /** Hydrogens at each atom the page writes, `[atom number, count]`; atoms not listed write none. */
  hydrogens: HydrogenCounts;
}

const at = (index: number, count: number) => [index, count] as const;
/** A typed label hands on its text too. */
const typedAt = (index: number, count: number, text: string) => [index, count, text] as const;
const C = (x: number, y: number, more: Partial<DrawnAtom> = {}): DrawnAtom => ({ element: "C", x, y, ...more });

/** Every case has its first carbon at (100, 100) and bonds 45 px long. */
export const LETTER_CASES: LetterCase[] = [
  { name: "an ammonium N+ to the right of one carbon", molecule: drawnMolecule([C(100, 100), { element: "N", x: 145, y: 100, charge: 1 }], [[0, 1]]), hydrogens: [at(1, 3)] },
  { name: "an ammonium N+ to the left of one carbon", molecule: drawnMolecule([C(100, 100), { element: "N", x: 55, y: 100, charge: 1 }], [[0, 1]]), hydrogens: [at(1, 3)] },
  { name: "an ammonium typed as NH3 with charge +1", molecule: drawnMolecule([C(100, 100), { element: "NH3", x: 145, y: 100, charge: 1, literal: true }], [[0, 1]]), hydrogens: [typedAt(1, 3, "NH3")] },
  { name: "an ammonium typed as NH3 with charge +1, bonded from the right", molecule: drawnMolecule([C(100, 100), { element: "NH3", x: 55, y: 100, charge: 1, literal: true }], [[0, 1]]), hydrogens: [typedAt(1, 3, "NH3")] },
  {
    name: "N+ with four carbons",
    molecule: drawnMolecule([{ element: "N", x: 100, y: 100, charge: 1 }, C(145, 100), C(55, 100), C(100, 55), C(100, 145)], [[0, 1], [0, 2], [0, 3], [0, 4]]),
    hydrogens: []
  },
  { name: "a terminal 13C", molecule: drawnMolecule([C(100, 100), C(145, 100, { isotope: 13 })], [[0, 1]]), hydrogens: [at(1, 3)] },
  {
    name: "a 13C between two carbons",
    molecule: drawnMolecule([C(55, 100), C(100, 125, { isotope: 13 }), C(145, 100)], [[0, 1], [1, 2]]), hydrogens: [at(1, 2)]
  },
  { name: "15NH2 on a carbon", molecule: drawnMolecule([C(100, 100), { element: "N", x: 145, y: 100, isotope: 15 }], [[0, 1]]), hydrogens: [at(1, 2)] },
  { name: "O- on a carbon", molecule: drawnMolecule([C(100, 100), { element: "O", x: 145, y: 100, charge: -1 }], [[0, 1]]), hydrogens: [] },
  { name: "a lone hydroxide", molecule: drawnMolecule([{ element: "O", x: 100, y: 100, charge: -1 }], []), hydrogens: [at(0, 1)] },
  { name: "a methyl radical", molecule: drawnMolecule([C(100, 100, { radicals: 1 })], []), hydrogens: [at(0, 3)] },
  { name: "a boron on a carbon", molecule: drawnMolecule([C(100, 100), { element: "B", x: 145, y: 100 }], [[0, 1]]), hydrogens: [at(1, 2)] },
  { name: "a silicon on a carbon", molecule: drawnMolecule([C(100, 100), { element: "Si", x: 145, y: 100 }], [[0, 1]]), hydrogens: [at(1, 3)] },
  { name: "a deuterium on a carbon", molecule: drawnMolecule([C(100, 100), { element: "D", x: 145, y: 100 }], [[0, 1]]), hydrogens: [] },
  { name: "a bare carbon chain", molecule: drawnMolecule([C(55, 100), C(100, 125), C(145, 100)], [[0, 1], [1, 2]]), hydrogens: [] },
  {
    name: "an ammonium whose hydrogens are atoms of their own",
    molecule: drawnMolecule(
      [C(100, 100), { element: "N", x: 145, y: 100, charge: 1 }, { element: "H", x: 170, y: 60 }, { element: "H", x: 190, y: 100 }, { element: "H", x: 170, y: 140 }],
      [[0, 1], [1, 2], [1, 3], [1, 4]]
    ),
    hydrogens: []
  },
  {
    name: "an ordinary OH and NH2",
    molecule: drawnMolecule([{ element: "O", x: 55, y: 100 }, C(100, 100), { element: "N", x: 145, y: 100 }], [[0, 1], [1, 2]]),
    hydrogens: [at(0, 1), at(2, 2)]
  }
];

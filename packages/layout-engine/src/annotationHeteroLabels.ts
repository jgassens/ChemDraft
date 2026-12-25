import { DocumentStylePreset, stylePresetToObjectStyle, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";

import { estimateAnnotationTextWidth, type AnnotationLabelBox } from "./atomAnnotationLabels";
import { atomLabelRunFontSize, planMoleculeAtomLabels } from "./index";

/**
 * The atom letters of an annotation figure that carry hydrogens: "OH", "NH₂", or "HO" and "H₂N" where
 * the bond comes from the right. The side of the hydrogens is decided by ChemDraft's own atom labels
 * (`planMoleculeAtomLabels`), so a figure and a drawing agree on where the H stands; nothing here
 * decides a side itself.
 *
 * A hydrogen count is never derived: the caller passes the count it is certain of, and an atom without
 * one is laid out as the bare element letter (a typed literal label, which draws no hydrogens).
 */

export interface AnnotationHeteroAtom {
  index: number;
  x: number;
  y: number;
  element: string;
  /** The hydrogens this atom carries, when the report states them with certainty; otherwise left out. */
  hydrogens?: number;
}

export interface AnnotationHeteroRun {
  text: string;
  script: "normal" | "subscript" | "superscript";
  /** Offsets from the atom's position. */
  x: number;
  y: number;
  textAnchor: "middle" | "start" | "end";
  fontSize: number;
}

export interface AnnotationHeteroLabel {
  index: number;
  /** The label on one line, as ChemDraft writes it: "OH", "HO", "NH2". */
  label: string;
  runs: AnnotationHeteroRun[];
  /** Left and right ends of the label's text, as offsets from the atom's position. */
  left: number;
  right: number;
}

/** The elements whose hydrogens are written out; a carbon's hydrogens are never drawn here. */
const ELEMENTS_WITH_DRAWN_HYDROGENS: ReadonlySet<string> = new Set(["O", "N", "S", "P"]);

export function annotationHeteroLabelElement(element: string): boolean {
  return ELEMENTS_WITH_DRAWN_HYDROGENS.has(element);
}

/** The label of every O, N, S or P atom that has a stated hydrogen count of one or more. */
export function annotationHeteroLabels(input: {
  atoms: readonly AnnotationHeteroAtom[];
  bonds: readonly { from: number; to: number; order: number }[];
  fontSize: number;
}): Map<number, AnnotationHeteroLabel> {
  const result = new Map<number, AnnotationHeteroLabel>();
  const wanted = input.atoms.filter((atom) => ELEMENTS_WITH_DRAWN_HYDROGENS.has(atom.element) &&
    Number.isInteger(atom.hydrogens) && atom.hydrogens! >= 1 && [atom.x, atom.y].every(Number.isFinite));
  if (wanted.length === 0 || !(input.fontSize > 0)) return result;
  const known = new Set(input.atoms.filter((atom) => [atom.x, atom.y].every(Number.isFinite)).map((atom) => atom.index));
  const hydrogens = new Map(wanted.map((atom) => [atom.index, atom.hydrogens!]));
  const atoms: MoleculeAtom[] = input.atoms.filter((atom) => known.has(atom.index)).map((atom) => ({
    id: `a${atom.index}`, element: atom.element, x: atom.x, y: atom.y, formalCharge: 0, labelVisible: true,
    // Where the count is not known, the atom is a typed letter: no hydrogens are drawn or counted.
    ...(hydrogens.has(atom.index) ? { hydrogenCount: hydrogens.get(atom.index)! } : { labelLiteral: true })
  }));
  const orders = ["single", "double", "triple"] as const;
  const bonds: MoleculeBond[] = input.bonds.flatMap((bond, position) => known.has(bond.from) && known.has(bond.to) && bond.from !== bond.to
    ? [{ id: `b${position}`, fromAtomId: `a${bond.from}`, toAtomId: `a${bond.to}`, order: orders[Math.min(3, Math.max(1, bond.order)) - 1]! } as MoleculeBond]
    : []);
  const molecule: MoleculeObject = {
    id: "annotation", type: "molecule", x: 0, y: 0, width: 400, height: 400, rotation: 0, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [], atoms, bonds,
    style: { ...stylePresetToObjectStyle(DocumentStylePreset), atomLabelFontSizePx: input.fontSize }
  } as MoleculeObject;
  const ids = new Set(wanted.map((atom) => `a${atom.index}`));
  for (const plan of planMoleculeAtomLabels(molecule, undefined, ids)) {
    const index = Number(plan.atom.id.slice(1));
    const runs = plan.layout.runs.map((run): AnnotationHeteroRun => ({
      text: run.text, script: run.script, x: plan.anchor.x - plan.atom.x + run.x, y: plan.anchor.y - plan.atom.y + run.y,
      textAnchor: run.textAnchor, fontSize: atomLabelRunFontSize(run, plan.drawingStyle) ?? plan.drawingStyle.atomLabelFontSizePx
    }));
    const bounds = plan.layout.bounds;
    result.set(index, {
      index, label: plan.label, runs,
      left: plan.anchor.x - plan.atom.x + bounds.x, right: plan.anchor.x - plan.atom.x + bounds.x + bounds.width
    });
  }
  return result;
}

/** Height of capitals and digits, in text sizes. */
const CAP_HEIGHT_EM = 0.73;

/** The ink of what is written at an atom, in the drawing's coordinates: its letter, or the letter and its hydrogens;
 * nothing for a bare carbon vertex. */
export function annotationLetterInk(
  atom: { x: number; y: number; element: string }, label: Pick<AnnotationHeteroLabel, "runs"> | undefined, fontSize: number
): AnnotationLabelBox[] {
  if (atom.element === "C") return [];
  const runs = label?.runs ?? [{ text: atom.element, x: 0, y: 0, textAnchor: "middle" as const, fontSize }];
  return runs.map((run) => {
    const width = estimateAnnotationTextWidth(run.text, run.fontSize);
    const start = run.textAnchor === "middle" ? run.x - width / 2 : run.textAnchor === "end" ? run.x - width : run.x;
    const height = run.fontSize * CAP_HEIGHT_EM;
    return { x: atom.x + start, y: atom.y + run.y - height / 2, width, height };
  });
}

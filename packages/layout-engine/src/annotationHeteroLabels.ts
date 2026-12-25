import { estimateAnnotationTextWidth, type AnnotationLabelBox } from "./atomAnnotationLabels";
import type { NativeFigureLabelRun } from "./index";

export interface AnnotationHeteroLabel {
  index: number;
  /** The label on one line, as ChemDraft writes it: "OH", "HO", "NH2". */
  label: string;
  runs: NativeFigureLabelRun[];
  /** Left and right ends of the label's text, as offsets from the atom's position. */
  left: number;
  right: number;
}

/** The elements whose hydrogens are written out; a carbon's hydrogens are never drawn here. */
const ELEMENTS_WITH_DRAWN_HYDROGENS: ReadonlySet<string> = new Set(["O", "N", "S", "P"]);

export function annotationHeteroLabelElement(element: string): boolean {
  return ELEMENTS_WITH_DRAWN_HYDROGENS.has(element);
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

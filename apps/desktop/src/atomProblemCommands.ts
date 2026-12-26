import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { atomProblem, type AtomProblemAction, type TiltedPictureMark } from "@chemdraft/document-workflow-core";
import type { CommandSpec } from "./commands";
import { boundedAtomProblemSnapshot, type AtomProblemSnapshot } from "./dialogs/dialogProtocol";
export interface AtomProblemTarget { objectId: string; atomId: string }
/** A place with a (!): an atom, or a double bond that a tilt made unreadable. */
export type ProblemTarget = AtomProblemTarget | { objectId: string; bondId: string };
/** The marks of a tilted molecule (`tiltMarks.ts`). */
export type TiltMarksOf = (molecule: MoleculeObject) => readonly TiltedPictureMark[];
const noMarks: TiltMarksOf = () => [];

export const SHOW_FLAT_DRAWING_LABEL = "Show the flat drawing again";
/**
 * The window's name for `SHOW_FLAT_DRAWING_LABEL`. The native host passes on only the four actions of an atom problem, so
 * at a place with a tilt mark this one stands for the flat drawing; "Restore warning" stays in the atom's right-click menu.
 */
const FLAT_DRAWING_ACTION: AtomProblemAction = "restore";

export const tiltMarkAt = (molecule: MoleculeObject, target: ProblemTarget, marksOf: TiltMarksOf): TiltedPictureMark | undefined =>
  marksOf(molecule).find((mark) => "atomId" in mark ? "atomId" in target && mark.atomId === target.atomId
    : "bondId" in target && mark.bondId === target.bondId);

const moleculeOf = (document: ChemDraftDocument, objectId: string): MoleculeObject | undefined => {
  const object = document.pages.flatMap(page => page.objects).find(candidate => candidate.id === objectId);
  return object?.type === "molecule" ? object : undefined;
};

/** Whether `action`, chosen in the window opened at `target`, asks for the flat drawing. */
export function asksForFlatDrawing(document: ChemDraftDocument, target: ProblemTarget, action: AtomProblemAction, marksOf: TiltMarksOf): boolean {
  const molecule = moleculeOf(document, target.objectId);
  return action === FLAT_DRAWING_ACTION && molecule !== undefined && tiltMarkAt(molecule, target, marksOf) !== undefined;
}

export function atomProblemSnapshot(document: ChemDraftDocument, target: ProblemTarget, targetVersion: number, marksOf = noMarks): AtomProblemSnapshot {
  const molecule = moleculeOf(document, target.objectId);
  const problem = molecule && "atomId" in target ? atomProblem(molecule, target.atomId) : undefined;
  const mark = molecule && tiltMarkAt(molecule, target, marksOf);
  const fixes = problem?.fixes.map(({ action, label }) => ({ action, label })) ?? [];
  return boundedAtomProblemSnapshot({ title: document.title || "Untitled", targetVersion,
    explanation: [mark?.message, problem?.explanation].filter(Boolean).join(" ") || "No problem. This atom is valid or has been deleted.",
    fixes: mark ? [{ action: FLAT_DRAWING_ACTION, label: SHOW_FLAT_DRAWING_LABEL }, ...fixes.filter(fix => fix.action !== FLAT_DRAWING_ACTION)] : fixes });
}
const encode = (id: string) => encodeURIComponent(id).replaceAll(".", "%2E");
export function atomProblemCommandId(target: ProblemTarget, action: "open" | AtomProblemAction = "open"): string {
  return "atomId" in target ? `atom.problem.${action}.${encode(target.objectId)}.${encode(target.atomId)}`
    : `bond.problem.${action}.${encode(target.objectId)}.${encode(target.bondId)}`;
}
export const showFlatDrawingCommandId = (objectId: string): string => `molecule.showFlatDrawing.${encode(objectId)}`;

export type AtomProblemCommand = { spec: CommandSpec } & (
  | { target: ProblemTarget; action: "open" }
  | { target: AtomProblemTarget; action: AtomProblemAction }
  | { target: { objectId: string }; action: "showFlatDrawing" });
export function atomProblemCommands(document: ChemDraftDocument, marksOf = noMarks): AtomProblemCommand[] {
  const spec = (id: string, title: string): CommandSpec => ({ id, title, source: "core", icon: "select", enabled: true });
  return document.pages.flatMap(page => page.objects.flatMap((object): AtomProblemCommand[] => {
    if (object.type !== "molecule") return [];
    const marks = marksOf(object);
    const markedAtoms = new Set(marks.flatMap(mark => "atomId" in mark ? [mark.atomId] : []));
    const open = (target: ProblemTarget, title: string): AtomProblemCommand => ({ target, action: "open", spec: spec(atomProblemCommandId(target), title) });
    return [
      ...object.atoms.flatMap((atom): AtomProblemCommand[] => {
        const problem = atomProblem(object, atom.id), target = { objectId: object.id, atomId: atom.id };
        if (!problem) return markedAtoms.has(atom.id) ? [open(target, "Atom problem…")] : [];
        return [open(target, "Atom problem…"), ...problem.fixes.map(({ action, label }) => ({ target, action, spec: spec(atomProblemCommandId(target, action), label) }))];
      }),
      ...marks.flatMap(mark => "bondId" in mark ? [open({ objectId: object.id, bondId: mark.bondId }, "Double bond problem…")] : []),
      ...(marks.length > 0 ? [{ target: { objectId: object.id }, action: "showFlatDrawing" as const,
        spec: spec(showFlatDrawingCommandId(object.id), SHOW_FLAT_DRAWING_LABEL) }] : [])
    ];
  }));
}

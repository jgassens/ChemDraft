import type { ChemDraftDocument, DocumentHistory } from "@chemdraft/chem-core";
import type { AtomProblemAction } from "@chemdraft/document-workflow-core";
import {
  asksForFlatDrawing, atomProblemCommands, atomProblemSnapshot, SHOW_FLAT_DRAWING_LABEL, tiltMarkAt, type AtomProblemTarget, type ProblemTarget, type TiltMarksOf
} from "../../atomProblemCommands";
import { chemistryEditOf, preserveChemistry, type CommitChemistryPolicy } from "../../commitChemistryGuard";
import type { DialogCoordinator } from "../../dialogs/DialogCoordinator";
import type { NativeMoleculeSelectionPart } from "../../documentWindow/types/selectionTypes";
import { applyNativeAtomProblemFix, selectDocumentObject, showFlatDrawing } from "../../documentWorkflow";
import type { RegisterCoreCommand } from "./types";

export interface AtomProblemCommandContext {
  document: ChemDraftDocument;
  activeDocumentTabIdRef: { current: string };
  dialogCoordinatorRef: { current: DialogCoordinator | undefined };
  setStatus: (message: string) => void;
  atomProblemTargetRef: {
    current: { tabId: string; target: ProblemTarget; source: ChemDraftDocument; version: number; mark?: string } | undefined;
  };
  tiltMarksOf: TiltMarksOf;
  documentHistoryRef: { current: DocumentHistory };
  atomProblemVersionRef: { current: number };
  isSnapshotSessionActive: () => boolean;
  commitDocumentChange: (
    nextDocumentOrUpdate: ChemDraftDocument | ((current: ChemDraftDocument) => ChemDraftDocument),
    undoLabel?: string | ((before: ChemDraftDocument, after: ChemDraftDocument) => string),
    textCheckpointed?: boolean,
    assertFinalDocument?: (document: ChemDraftDocument) => ChemDraftDocument | void,
    chemistry?: CommitChemistryPolicy,
    write?: boolean
  ) => boolean;
  setSelectedNativeMoleculePart: (
    next: NativeMoleculeSelectionPart | undefined |
      ((current: NativeMoleculeSelectionPart | undefined) => NativeMoleculeSelectionPart | undefined)
  ) => void;
}

/** What an action of the problem window, or its command, does to the drawing, for the tab in front and for a parked one. */
export interface ProblemFixResult {
  document: ChemDraftDocument;
  label: string;
  status: string;
  /** Scoped to the molecule of the problem: a fix changes no other. */
  chemistry: CommitChemistryPolicy;
  /** What is selected afterwards; the whole molecule when absent. */
  part?: NativeMoleculeSelectionPart;
}

/** One undo step back to the drawing from before the tilt. It means the same molecule, so the commit guard checks it as any layout. */
export function flatDrawingShown(document: ChemDraftDocument, objectId: string): ProblemFixResult | undefined {
  const shown = showFlatDrawing(document, objectId);
  return shown === document ? undefined : { document: selectDocumentObject(shown, objectId), label: SHOW_FLAT_DRAWING_LABEL,
    status: "The flat drawing from before the tilt is shown again", chemistry: preserveChemistry("show the flat drawing") };
}

function fixedAtom(document: ChemDraftDocument, target: AtomProblemTarget, action: AtomProblemAction): ProblemFixResult | undefined {
  const result = applyNativeAtomProblemFix(document, target.objectId, target.atomId, action);
  return result && { ...result, chemistry: chemistryEditOf([target.objectId]), part: { kind: "atom", ...target } };
}

/** An action chosen in the window opened at `target`. */
export function problemFixed(
  document: ChemDraftDocument, target: ProblemTarget, action: AtomProblemAction, tiltMarksOf: TiltMarksOf
): ProblemFixResult | undefined {
  if (asksForFlatDrawing(document, target, action, tiltMarksOf)) return flatDrawingShown(document, target.objectId);
  return "atomId" in target ? fixedAtom(document, target, action) : undefined;
}

export function registerAtomProblemCommands(
  register: RegisterCoreCommand,
  context: AtomProblemCommandContext
): void {
  const {
    document, activeDocumentTabIdRef, dialogCoordinatorRef, setStatus, atomProblemTargetRef, documentHistoryRef,
    atomProblemVersionRef, isSnapshotSessionActive, commitDocumentChange, setSelectedNativeMoleculePart, tiltMarksOf
  } = context;
  atomProblemCommands(document, tiltMarksOf).forEach((command) => register(command.spec, async () => {
    if (command.action === "open") {
      const tabId = activeDocumentTabIdRef.current;
      const coordinator = dialogCoordinatorRef.current;
      if (!coordinator) { setStatus("Atom problem could not open: the native dialog host is unavailable."); return; }
      const source = documentHistoryRef.current.present;
      const molecule = source.pages.flatMap(page => page.objects).find(object => object.id === command.target.objectId);
      const mark = molecule?.type === "molecule" ? tiltMarkAt(molecule, command.target, tiltMarksOf)?.message : undefined;
      const opened = { tabId, target: command.target, source, version: ++atomProblemVersionRef.current, mark };
      atomProblemTargetRef.current = opened;
      const data = atomProblemSnapshot(opened.source, opened.target, opened.version, tiltMarksOf);
      await coordinator.openAtomProblem(tabId, data);
      return;
    }
    const present = documentHistoryRef.current.present;
    const result = command.action === "showFlatDrawing" ? flatDrawingShown(present, command.target.objectId)
      : fixedAtom(present, command.target, command.action);
    if (!result) return;
    if (isSnapshotSessionActive()) throw new Error("Finish the current drawing gesture before fixing the atom.");
    commitDocumentChange(result.document, result.label, false, undefined, result.chemistry);
    setSelectedNativeMoleculePart(result.part);
    setStatus(result.status);
  }));
}

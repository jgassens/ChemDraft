import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import type { MoleculeInspectorTargets } from "./moleculeInspectorModel";
import { paletteOrderDiagnostic } from "./paletteFocusDiagnostic";
import { isToolsetCommandForOtherDocument } from "./window-manager";

/** A value a palette sends to the drawing. */
export interface PaletteCommit {
  commandId: string;
  /** The document it was set for; without one, the document in front when it arrives. */
  documentKey?: string;
  /** For a typed number, the molecules, bonds and atoms it was typed for; without them, the current selection. */
  targets?: MoleculeInspectorTargets;
}

export interface PaletteCommitHoldOptions {
  /** The key of the document in front. */
  activeDocumentKey: () => string;
  apply: (commit: PaletteCommit) => void;
  /** Whether a held press refuses every write now (a placement press). Nothing that waits is applied until it ends. */
  refusesWrites: () => boolean;
  /** Whether the question about saving the tab being closed is open. */
  closeQuestionOpen: () => boolean;
}

export interface PaletteCommitHold {
  /** A primary press or a value still waiting for its release. */
  isHolding: () => boolean;
  /** A palette value arrived: it is applied now, waits for the press to end, or is dropped. */
  commit: (commit: PaletteCommit) => void;
  /** A click in the tab strip leaves the document in front: its unconfirmed values are thrown away. */
  leaveDocument: () => void;
  /** Watches the presses in this window. The returned function stops and drops what still waits. */
  install: () => () => void;
}

/** A touch or pen click can follow its pointerup this much later; a mouse click comes in the same task. */
export const TAP_CLICK_WAIT_MS = 500;
/** A value sent before a click in the tab strip can arrive this much after it, while the tab is still in front. */
export const LATE_COMMIT_MS = 500;

/**
 * Ends the edit of a number typed in a toolbar drawn in this window (the web build). The canvas prevents the default
 * action of a press, so the browser would leave the focus, and the unsent number, in the box. No other field loses the
 * focus here. The box of a palette window is in another document and loses the keyboard with its window.
 */
function endTypedNumberEdit(): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLInputElement && focused.matches('[type="number"][data-palette-number-draft="true"]')) focused.blur();
}

/**
 * Orders palette values and presses in the document window. A typed number is sent when its box loses the keyboard, so
 * the press that takes the keyboard away and the value reach this window separately, in either order. While the primary
 * button is down on the tab strip or the canvas, values wait, and they are applied after the release and its click. By
 * then it is known whether the click left the tab, which throws them away, and no drag or placement is under way.
 *
 * On the canvas only values that name their targets wait. One without targets applies to the selection, and the release
 * of this press may clear it: waiting would lose the value.
 */
export function createPaletteCommitHold(options: PaletteCommitHoldOptions): PaletteCommitHold {
  let press: { pointerId: number; place: "tab-strip" | "canvas"; released: boolean } | undefined;
  const waiting: PaletteCommit[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let left: { documentKey: string; at: number } | undefined;

  const report = (outcome: string, commit: PaletteCommit, detail = "") => paletteOrderDiagnostic(() =>
    `main commit ${outcome} command=${commit.commandId} document=${commit.documentKey ?? "none"} typedFor=${JSON.stringify(commit.targets?.moleculeObjectIds ?? "selection")}${detail}`);

  const dropReason = (documentKey: string | undefined): string | undefined => {
    if (isToolsetCommandForOtherDocument(documentKey, options.activeDocumentKey())) return "another document is in front";
    if (left && performance.now() - left.at > LATE_COMMIT_MS && !options.closeQuestionOpen()) left = undefined;
    return left && left.documentKey === documentKey ? "a click leaves its tab" : undefined;
  };

  /** Ends the press and applies what waits, in order. */
  const settle = () => {
    clearTimeout(timer);
    timer = undefined;
    press = undefined;
    while (waiting.length > 0) {
      // Reached when the release of a placement press was lost. The next pointer event tries again.
      if (options.refusesWrites()) return report("still held", waiting[0]!, " reason=a placement press is held");
      const commit = waiting.shift()!;
      const reason = dropReason(commit.documentKey);
      if (reason) {
        report("dropped", commit, ` reason=${reason}`);
        continue;
      }
      report("applied", commit);
      try {
        options.apply(commit);
      } catch (error) {
        if (waiting.length > 0) settleAfter(0); // One failed value does not take the others with it.
        throw error;
      }
    }
  };
  const settleAfter = (delay: number) => {
    clearTimeout(timer);
    timer = setTimeout(settle, delay);
  };

  return {
    isHolding: () => !!press || waiting.length > 0,
    commit: (received) => {
      const commit = { ...received, documentKey: received.documentKey ?? options.activeDocumentKey() };
      const reason = dropReason(commit.documentKey);
      if (reason) return report("dropped", commit, ` reason=${reason}`);
      if (press?.place === "canvas" && !commit.targets) {
        report("applied", commit, " during=canvas press");
        return options.apply(commit);
      }
      waiting.push(commit);
      if (press) report("held", commit, ` press=${press.place}`);
      else settle();
    },
    leaveDocument: () => {
      left = { documentKey: options.activeDocumentKey(), at: performance.now() };
      for (const commit of waiting.splice(0)) report("dropped", commit, " reason=a click leaves its tab");
    },
    install: () => {
      /** Whether this pointer's event can end the hold: its own press, or any pointer once the press is over. */
      const canEnd = (event: PointerEvent) => press ? press.pointerId === event.pointerId : waiting.length > 0;
      const onDown = (event: PointerEvent) => {
        if (event.isPrimary === false) return;
        // Another pointer may hold a drag on the canvas, which then refuses this press. A number sent now would stop the drag.
        const otherHeld = press?.place === "canvas" && !press.released && press.pointerId !== event.pointerId;
        // A new press while one is still open: the release of the earlier one was lost.
        if (press || waiting.length > 0) settle();
        const target = event.target instanceof Element ? event.target : undefined;
        const place = target?.closest(".document-tab-strip") ? "tab-strip" : target?.closest(".canvas-region") ? "canvas" : undefined;
        if (event.button !== 0 || !place) return;
        press = { pointerId: event.pointerId, place, released: false };
        if (!otherHeld) endTypedNumberEdit(); // After the press is recorded, so the number waits for its release.
      };
      // A timer, so the handlers of the release and of its click run first.
      const onUp = (event: PointerEvent) => {
        if (!canEnd(event)) return;
        if (press) press.released = true;
        settleAfter(event.pointerType === "touch" || event.pointerType === "pen" ? TAP_CLICK_WAIT_MS : 0);
      };
      const onClick = () => { if (press?.released) settleAfter(0); };
      const onCancel = (event: PointerEvent) => { if (canEnd(event)) settleAfter(0); };
      // The primary button is up although no release arrived.
      const onMove = (event: PointerEvent) => { if (canEnd(event) && !press?.released && !(event.buttons & 1)) settleAfter(0); };
      const onBlur = () => { if (press || waiting.length > 0) settleAfter(0); };
      const listeners = [["pointerdown", onDown], ["pointerup", onUp], ["pointercancel", onCancel], ["pointermove", onMove],
        ["click", onClick]] as const;
      for (const [type, listener] of listeners) window.addEventListener(type, listener as EventListener, { capture: true, passive: true });
      window.addEventListener("blur", onBlur); // Not captured: only the window's own blur, not an element's.
      return () => {
        for (const [type, listener] of listeners) window.removeEventListener(type, listener as EventListener, true);
        window.removeEventListener("blur", onBlur);
        clearTimeout(timer);
        press = undefined;
        left = undefined;
        for (const commit of waiting.splice(0)) report("dropped", commit, " reason=the window closed");
      };
    }
  };
}

/** Whether two palette snapshots, each its own copy, name the same molecules, bonds and atoms. */
export function samePaletteTargets(a: MoleculeInspectorTargets | undefined, b: MoleculeInspectorTargets | undefined): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Whether every molecule, bond and atom a number was typed for is still in the drawing. */
export function paletteTargetsExist(document: ChemDraftDocument, targets: MoleculeInspectorTargets): boolean {
  const molecules = new Map(document.pages.flatMap((page) => page.objects)
    .filter((object): object is MoleculeObject => object.type === "molecule")
    .map((object) => [object.id, object]));
  return targets.moleculeObjectIds.every((id) => molecules.has(id)) &&
    targets.bondTargets.every(({ objectId, bondId }) => molecules.get(objectId)?.bonds.some((bond) => bond.id === bondId)) &&
    [...targets.atomTargets, ...targets.atomLabelTargets].every(({ objectId, atomId }) =>
      molecules.get(objectId)?.atoms.some((atom) => atom.id === atomId));
}

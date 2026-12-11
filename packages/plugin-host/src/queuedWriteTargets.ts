import type { ChemDraftDocument, DocumentObject, DocumentPatch } from "@chemdraft/chem-core";
import { sameDocumentValue } from "./documentValue";

/**
 * A plugin write that arrives while a canvas gesture is held waits in the host's write gate and runs
 * after the gesture commits. Its patch was built from a document the plugin read before that commit,
 * and an update carries whole replacement fields (an arrow's `controlPoints`, a molecule's `atoms`), so
 * landing it over the commit would silently undo what the user just did. The host records the held
 * gesture as the write is queued and refuses the write when an object it acts on is one the gesture
 * changed. Writes whose targets the gesture left alone still land.
 */

/** The existing objects `patch` acts on: every update, move, reorder and removal. Insertions are not targets. */
export function queuedWriteTargetIds(patch: DocumentPatch): string[] {
  const ids = new Set<string>();
  const visit = (op: DocumentPatch): void => {
    if (op.op === "batch") {
      if (Array.isArray(op.patches)) for (const leaf of op.patches) visit(leaf);
      return;
    }
    if ("objectId" in op && typeof op.objectId === "string") ids.add(op.objectId);
    else if (op.op === "removeAnnotation" && typeof op.annotationId === "string") ids.add(op.annotationId);
  };
  visit(patch);
  return [...ids];
}

/**
 * The existing objects a commit from `before` to `after` acts on: every object of `before` that `after`
 * changes, moves to another page or removes. For a write whose patch the host does not see (a request or
 * shared-assistant commit), this is its target set; insertions are not targets.
 */
export function queuedWriteChangedTargetIds(before: ChemDraftDocument, after: ChemDraftDocument): string[] {
  const ids: string[] = [];
  for (const page of before.pages) {
    for (const object of page.objects) {
      const now = locate(after, object.id);
      if (now?.pageId !== page.id || (now.object !== object && !sameDocumentValue(now.object, object))) ids.push(object.id);
    }
  }
  return ids;
}

function locate(document: ChemDraftDocument | undefined, objectId: string): { pageId: string; object: DocumentObject } | undefined {
  for (const page of document?.pages ?? []) {
    const object = page.objects.find(candidate => candidate.id === objectId);
    if (object) return { pageId: page.id, object };
  }
  return undefined;
}

/**
 * A held gesture that writes waited behind or were prepared during. `bases` are the documents such a
 * write may have been built from: each held gesture's start document (the last committed state; during a
 * gesture that previews into the live document, the live document is already the preview), or the live
 * document when no gesture keeps one. `ended` is the document the gesture left, recorded as it ended and
 * before any write queued behind it lands.
 */
export interface HeldGestureRecord {
  readonly bases: ChemDraftDocument[];
  ended?: { readonly document: ChemDraftDocument | undefined };
}

/**
 * Tracks the held gesture. A write refused over a gesture is one that targets an object THE GESTURE
 * changed: the object differs between the gesture's start and the document the gesture left. A drag
 * cancelled back to its start changes nothing, and a write that landed earlier through the queue is not
 * the gesture's change, so neither refuses a later write.
 */
export interface HeldGestureLedger {
  /** While a gesture is held: the record of this hold, with `bases` added. Every write recorded during one
   *  hold shares its record, so all of them compare against the same end. */
  hold(bases: readonly ChemDraftDocument[]): HeldGestureRecord;
  /** The hold ended; `current` is the document the gesture left. Nothing happens when nothing is held. */
  release(current: ChemDraftDocument | undefined): void;
  /** The first of `objectIds` the gesture of `record` changed (by content or page), or `undefined`. A
   *  record whose end was not seen ends now, at `current`. */
  changedTarget(record: HeldGestureRecord, current: ChemDraftDocument | undefined, objectIds: readonly string[]): string | undefined;
}

export function createHeldGestureLedger(): HeldGestureLedger {
  let open: HeldGestureRecord | undefined;
  const release = (current: ChemDraftDocument | undefined) => {
    if (!open) return;
    open.ended = { document: current };
    open = undefined;
  };
  return {
    hold(bases) {
      open ??= { bases: [] };
      for (const base of bases) if (!open.bases.includes(base)) open.bases.push(base);
      return open;
    },
    release,
    changedTarget(record, current, objectIds) {
      if (!record.ended) {
        if (record === open) release(current);
        else record.ended = { document: current };
      }
      const after = record.ended!.document;
      return objectIds.find(objectId => record.bases.some(base => {
        const before = locate(base, objectId);
        const now = locate(after, objectId);
        return before?.pageId !== now?.pageId ||
          (before !== undefined && now !== undefined && before.object !== now.object && !sameDocumentValue(before.object, now.object));
      }));
    }
  };
}

/** The refusal a queued write gets when an object it targets changed while it waited. Names the object. */
export function queuedWriteTargetChangedMessage(objectId: string, current?: ChemDraftDocument): string {
  const type = locate(current, objectId)?.object.type;
  const subject = type ? `The ${type} object "${objectId}"` : `The object "${objectId}"`;
  return `${subject} changed while this write waited for the current edit to finish; nothing was written. Run the command again.`;
}

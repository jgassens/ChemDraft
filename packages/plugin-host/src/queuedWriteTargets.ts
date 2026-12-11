import type { ChemDraftDocument, DocumentObject, DocumentPatch } from "@chemdraft/chem-core";
import { sameDocumentValue } from "./documentValue";

/**
 * The objects a write that may wait in the host's write gate acts on. A write waits while a drag or an
 * atom-label edit is open, and it was built from the document as its author read it, before that
 * edit committed: an update carries whole replacement fields (a molecule's `atoms`), so landing it on
 * the committed document would undo the edit. The host reads these objects as the write is queued
 * and again when it runs, and refuses the write if any of them changed in between.
 */
export interface QueuedWriteTargets {
  /** The write's document: read as the write is queued and again when the gate runs it. */
  read(): ChemDraftDocument | undefined;
  /** The existing objects the write updates, moves, reorders or removes. Insertions are not targets. */
  objectIds: readonly string[];
}

/** The existing objects `patch` acts on: every update, move, reorder and removal. */
export function queuedWriteTargetIds(patch: DocumentPatch): string[] {
  const leaves = patch.op === "batch" && Array.isArray(patch.patches) ? patch.patches : [patch];
  const ids = new Set<string>();
  for (const op of leaves) {
    if ("objectId" in op && typeof op.objectId === "string") ids.add(op.objectId);
    else if (op.op === "removeAnnotation" && typeof op.annotationId === "string") ids.add(op.annotationId);
  }
  return [...ids];
}

function locate(document: ChemDraftDocument | undefined, objectId: string) {
  for (const page of document?.pages ?? []) {
    const object = page.objects.find(candidate => candidate.id === objectId);
    if (object) return { pageId: page.id, object };
  }
  return undefined;
}

/**
 * Records `objectIds` as `document` has them now (the write's queue time), plus `earlier` versions of
 * any of them the host knows the write may have been built from (the molecule as an atom-label edit
 * that is still open began). The returned check reports whether any target in `current` differs, by
 * content or page, from any recorded version: a target that changed is never written over.
 */
export function snapshotQueuedWriteTargets(document: ChemDraftDocument | undefined, objectIds: readonly string[],
  earlier: readonly DocumentObject[] = []): (current: ChemDraftDocument | undefined) => boolean {
  const views = objectIds.map(objectId => ({
    objectId,
    queued: locate(document, objectId),
    earlier: earlier.filter(object => object.id === objectId)
  }));
  return current => views.some(view => {
    const now = locate(current, view.objectId);
    if (now?.pageId !== view.queued?.pageId) return true;
    const same = (object: DocumentObject | undefined) => object === now?.object || sameDocumentValue(object, now?.object);
    return !same(view.queued?.object) || view.earlier.some(object => !same(object));
  });
}

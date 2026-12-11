import type { ChemDraftDocument, DocumentObject, DocumentPatch } from "@chemdraft/chem-core";
import { sameDocumentValue } from "./documentValue";

/**
 * A plugin write that arrives while a canvas gesture is held waits in the host's write gate and runs
 * after the gesture commits. Its patch was built from a document the plugin read before that commit,
 * and an update carries whole replacement fields (an arrow's `controlPoints`, a molecule's `atoms`), so
 * landing it over the commit would silently undo what the user just did. The host records the objects
 * the write acts on as the write is queued and refuses the write when any of them changed by the time
 * it runs. Writes whose targets the gesture left alone still land.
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
 * Records `objectIds` as each of `documents` has them. Pass every document the write may have been
 * built from: the document at queue time and, while a gesture previews into the live document, the
 * gesture's start document (the last state the plugin could have read as committed; the queue-time
 * document is then already the preview). The returned check gives the id of the first target that, in
 * `current`, differs by content or page from any recorded version, or `undefined` when none does.
 */
export function snapshotQueuedWriteTargets(documents: readonly (ChemDraftDocument | undefined)[],
  objectIds: readonly string[]): (current: ChemDraftDocument | undefined) => string | undefined {
  // An absent document (an idle gesture slot) records nothing; it never means "the object was absent".
  const distinct = [...new Set(documents)].filter((document): document is ChemDraftDocument => document !== undefined);
  const views = objectIds.map(objectId => ({ objectId, versions: distinct.map(document => locate(document, objectId)) }));
  return current => views.find(view => {
    const now = locate(current, view.objectId);
    return view.versions.some(version => version?.pageId !== now?.pageId ||
      (version !== undefined && now !== undefined && version.object !== now.object && !sameDocumentValue(version.object, now.object)));
  })?.objectId;
}

/** The refusal a queued write gets when an object it targets changed while it waited. Names the object. */
export function queuedWriteTargetChangedMessage(objectId: string, current?: ChemDraftDocument): string {
  const type = locate(current, objectId)?.object.type;
  const subject = type ? `The ${type} object "${objectId}"` : `The object "${objectId}"`;
  return `${subject} changed while this write waited for the current edit to finish; nothing was written. Run the command again.`;
}

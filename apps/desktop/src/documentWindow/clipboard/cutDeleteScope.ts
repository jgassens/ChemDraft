import { applyPatches, type ChemDraftDocument, type DocumentObject } from "@chemdraft/chem-core";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";
import {
  committedNormalForm, deleteDocumentSelection, type DocumentSelectionDeleteResult, type DocumentSelectionDeleteTargets
} from "../../documentWorkflow";

/**
 * What a delete does to a drawing: every object it removes or changes, keyed by page and id, how many it adds
 * per page, and the data outside the object lists it removes or changes (each page's crossing overrides, the
 * document's object-scoped native extensions), as the entries before and after the delete that the other side lacks.
 */
interface DeleteEffect {
  removed: Map<string, DocumentObject>;
  changed: Map<string, DocumentObject>;
  addedByPage: Map<string, number>;
  outsideObjects: string[];
}

const objectKey = (pageId: string, objectId: string) => `${pageId}\u0000${objectId}`;

function objectsByKey(document: ChemDraftDocument): Map<string, DocumentObject> {
  const byKey = new Map<string, DocumentObject>();
  for (const page of document.pages) {
    for (const object of page.objects) {
      const key = objectKey(page.id, object.id);
      if (!byKey.has(key)) byKey.set(key, object);
    }
  }
  return byKey;
}

/** Page-level data the delete prunes or rewrites: each page's crossing overrides, and the document's native extensions. */
function outsideObjectEntries(document: ChemDraftDocument): string[] {
  return [
    ...document.pages.flatMap(page => page.crossings.map(crossing => `crossing\u0000${page.id}\u0000${JSON.stringify(crossing)}`)),
    ...(document.compatibility.nativeExtensions ?? []).map(extension => `extension\u0000${JSON.stringify(extension)}`)
  ];
}

/** Entries of `from` that `to` lacks, counted as a multiset, in sorted order. */
function entriesMissingFrom(from: readonly string[], to: readonly string[]): string[] {
  const remaining = new Map<string, number>();
  for (const entry of to) remaining.set(entry, (remaining.get(entry) ?? 0) + 1);
  const missing: string[] = [];
  for (const entry of from) {
    const count = remaining.get(entry) ?? 0;
    if (count > 0) remaining.set(entry, count - 1);
    else missing.push(entry);
  }
  return missing.sort();
}

function sameObject(a: DocumentObject | undefined, b: DocumentObject | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));
}

/** `before` and `after` in committed normal form, so what commit normalization would remove or change is counted too. */
function deleteEffect(before: ChemDraftDocument, after: ChemDraftDocument): DeleteEffect {
  const beforeObjects = objectsByKey(before);
  const afterObjects = objectsByKey(after);
  const removed = new Map<string, DocumentObject>();
  const changed = new Map<string, DocumentObject>();
  for (const [key, object] of beforeObjects) {
    const next = afterObjects.get(key);
    if (!next) removed.set(key, object);
    else if (!sameObject(object, next)) changed.set(key, object);
  }
  const addedByPage = new Map<string, number>();
  for (const page of after.pages) {
    const added = page.objects.filter(object => !beforeObjects.has(objectKey(page.id, object.id))).length;
    if (added) addedByPage.set(page.id, added);
  }
  const beforeOutside = outsideObjectEntries(before);
  const afterOutside = outsideObjectEntries(after);
  const outsideObjects = [
    ...entriesMissingFrom(beforeOutside, afterOutside).map(entry => `removed\u0000${entry}`),
    ...entriesMissingFrom(afterOutside, beforeOutside).map(entry => `added\u0000${entry}`)
  ];
  return { removed, changed, addedByPage, outsideObjects };
}

function deleteEffectOf(
  document: ChemDraftDocument, targets: DocumentSelectionDeleteTargets
): { next: DocumentSelectionDeleteResult; effect: DeleteEffect } {
  const next = deleteDocumentSelection(document, targets);
  if (next.document === document) return { next, effect: { removed: new Map(), changed: new Map(), addedByPage: new Map(), outsideObjects: [] } };
  return { next, effect: deleteEffect(committedNormalForm(document), committedNormalForm(next.document)) };
}

/** The page a delete resolves its targets on: the selection's page, or the first page without one. */
function selectionPageId(document: ChemDraftDocument): string | undefined {
  return (document.pages.find(page => page.id === document.selection.pageId) ?? document.pages[0])?.id;
}

function sameEntries(copied: Map<string, DocumentObject>, live: Map<string, DocumentObject>): boolean {
  if (copied.size !== live.size) return false;
  for (const [key, object] of copied) {
    if (!live.has(key) || !sameObject(object, live.get(key))) return false;
  }
  return true;
}

/**
 * The delete half of a Cut, judged against the drawing its clipboard write copied (`copied`). The delete is the selection
 * delete (`deleteDocumentSelection`) of the targets the Cut captured when it copied (`targets`), so Cut changes the page
 * exactly as Delete does for the same selection; what was copied never decides what is removed. The delete expands its
 * targets (an arrow's attached labels, groups, the electron marks of removed atoms; commit normalization's own removals and
 * changes) on `live`, the drawing it would commit to; it may go ahead only when that expansion removes and changes exactly
 * the objects, each exactly as it was copied, that the same delete would remove and change on `copied`. A dependent attached
 * or detached during the write, or a group or mark the delete would dissolve or change that is not as it was copied, refuses
 * it (`undefined`). Otherwise returns the delete's result on `live` (`live` itself, kind `"none"`, when it changes nothing).
 * The delete on `live` resolves its targets on the page the copy was taken from (`copied`'s selection page), whichever page
 * `live`'s selection has moved to since, and keeps `live`'s selection; a page that is gone refuses.
 */
export function cutDeleteFromCopiedDrawing(
  copied: ChemDraftDocument,
  live: ChemDraftDocument,
  targets: DocumentSelectionDeleteTargets
): DocumentSelectionDeleteResult | undefined {
  if (copied === live) return deleteEffectOf(live, targets).next;
  const copiedPageId = selectionPageId(copied);
  if (copiedPageId === undefined || !live.pages.some(page => page.id === copiedPageId)) return undefined;
  const livePageId = selectionPageId(live);
  const onCopiedPage = livePageId === copiedPageId ? live
    : applyPatches(live, [{ op: "setSelection", pageId: copiedPageId, objectIds: [] }], { now: phase4Timestamp });
  const liveDelete = deleteEffectOf(onCopiedPage, targets);
  const copiedEffect = deleteEffectOf(copied, targets).effect;
  const liveEffect = liveDelete.effect;
  if (!sameEntries(copiedEffect.removed, liveEffect.removed) || !sameEntries(copiedEffect.changed, liveEffect.changed)) return undefined;
  if (copiedEffect.addedByPage.size !== liveEffect.addedByPage.size) return undefined;
  for (const [pageId, count] of copiedEffect.addedByPage) {
    if (liveEffect.addedByPage.get(pageId) !== count) return undefined;
  }
  if (copiedEffect.outsideObjects.length !== liveEffect.outsideObjects.length
    || copiedEffect.outsideObjects.some((entry, index) => entry !== liveEffect.outsideObjects[index])) return undefined;
  const { kind } = liveDelete.next;
  if (liveDelete.next.document === onCopiedPage) return { document: live, kind };
  if (onCopiedPage === live) return liveDelete.next;
  // Put back the selection the user moved to: its objects, on its page, that the delete left in place.
  const selectedPage = liveDelete.next.document.pages.find(page => page.id === livePageId);
  const surviving = new Set(selectedPage?.objects.map(object => object.id));
  return { kind, document: applyPatches(liveDelete.next.document, [{
    op: "setSelection", pageId: livePageId, objectIds: live.selection.objectIds.filter(id => surviving.has(id))
  }], { now: phase4Timestamp }) };
}

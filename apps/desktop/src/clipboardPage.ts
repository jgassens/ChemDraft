import { applyPatches, type ChemDraftDocument, type DocumentObject } from "@chemdraft/chem-core";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";

// Which page Copy, Paste and Duplicate act on in a multipage document. They used to read the first
// page, so a selection on page 2 copied and duplicated nothing, and every paste landed on page 1.
// Kept free of `./documentWorkflow` imports so that module can call it without an import cycle.

type DocumentPage = ChemDraftDocument["pages"][number];

/**
 * The page the user is on: the page the selection names (every `setSelection` records one, even
 * when it selects nothing), else the first page. Pastes and insertions land here.
 */
export function currentDocumentPage(document: ChemDraftDocument): DocumentPage {
  return document.pages.find((page) => page.id === document.selection.pageId) ?? document.pages[0]!;
}

/** Add one pasted object to the current page and select it there. */
export function addPastedObjectToCurrentPage(document: ChemDraftDocument, object: DocumentObject): ChemDraftDocument {
  const page = currentDocumentPage(document);
  return applyPatches(document, [
    { op: "addObject", pageId: page.id, object },
    { op: "setSelection", pageId: page.id, objectIds: [object.id] }
  ], { now: phase4Timestamp });
}

/**
 * The page a paste inserted onto, as it was before the paste, and the ids it added there. Every
 * paste selects what it inserted on the page it inserted it on, so `next.selection.pageId` names it.
 */
export function pastedObjectsOnPage(
  before: ChemDraftDocument,
  next: ChemDraftDocument
): { page: DocumentPage; insertedIds: string[] } {
  const page = before.pages.find((candidate) => candidate.id === next.selection.pageId) ?? before.pages[0]!;
  const nextPage = next.pages.find((candidate) => candidate.id === page.id) ?? next.pages[0]!;
  const existingIds = new Set(page.objects.map((object) => object.id));
  return { page, insertedIds: nextPage.objects.filter((object) => !existingIds.has(object.id)).map((object) => object.id) };
}

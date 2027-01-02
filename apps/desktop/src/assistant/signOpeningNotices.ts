import type { ChemDraftDocument } from "@chemdraft/chem-core";
import type { SignOpeningReportWarning } from "@chemdraft/document-workflow-core";

/**
 * What the sign opening rule did for the signs an assistant write brought in (`withIncomingSignsDecided`): a sign left
 * unresolved, a sign drawn for a saved share, a share kept without one. The host verifies the write on a document it keeps
 * only for that, so the lines travel with it, by identity, to the commit, which shows them in the warnings list
 * (`AssistantHistoryPort.keepSignNotices`). Nothing here is stored in the document or the file.
 */
const noticesByDocument = new WeakMap<ChemDraftDocument, readonly SignOpeningReportWarning[]>();

/** Records `notices` for `document` (nothing when there are none). */
export function attachSignOpeningNotices(document: ChemDraftDocument, notices: readonly SignOpeningReportWarning[]): ChemDraftDocument {
  if (notices.length) noticesByDocument.set(document, notices);
  return document;
}

/** The lines `attachSignOpeningNotices` recorded for `document`, or none. */
export function signOpeningNoticesOf(document: ChemDraftDocument): readonly SignOpeningReportWarning[] {
  return noticesByDocument.get(document) ?? [];
}

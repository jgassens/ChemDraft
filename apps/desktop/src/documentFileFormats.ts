import type { ChemDraftDocument } from "@chemdraft/chem-core";
import { exportDocumentToCdx } from "@chemdraft/cdx-compat";
import type { BinaryExportResult } from "@chemdraft/export-engine";
import { createNativeSavePayload, withoutEmbeddedPictureWarnings } from "./documentWorkflow";
import { MAX_OPEN_DOCUMENT_BYTES } from "./documentText";
import { documentSaveTooLargeMessage, type DocumentSaveResult } from "./documentSaveSize";

/** Both destinations share the codec; only a document save includes native state. */
export function exportDocumentCdx(document: ChemDraftDocument, embedNativePayload: boolean): BinaryExportResult {
  return {
    ...exportDocumentToCdx(document, { embedNativePayload }),
    format: "cdx",
    kind: "binary",
    mimeType: "chemical/x-cdx",
    extension: "cdx"
  };
}

/**
 * A document save. Without a path (the web build's download, the payload made before the save
 * panel) the destination is a `.chemdraft` file. Picture notes are dropped only for a `.chemdraft`
 * destination, which keeps the picture; a `.cdxml` or `.cdx` save keeps them, as another program
 * opening that file will not show the picture.
 *
 * The result carries `reopenLimitBytes`, so the writer (`writeNativeExportResult`,
 * `downloadExportResult`) refuses a file File ▸ Open could not reopen, before writing anything.
 * This function never throws for its size: MainWindow makes the pathless payload outside its save
 * try. Only the CDX writer, reached with a `.cdx` path inside that try, stops at its own 64 MB limit,
 * and that refusal is reported in the same words.
 */
export function createDocumentFileSave(document: ChemDraftDocument, path?: string): DocumentSaveResult {
  if (path && /\.cdx$/i.test(path)) {
    let cdx: BinaryExportResult;
    try {
      cdx = exportDocumentCdx(document, true);
    } catch (error) {
      if (error instanceof Error && /^CDX export failed: file exceeds the 64 MB size limit/.test(error.message)) {
        throw new Error(documentSaveTooLargeMessage(undefined), { cause: error });
      }
      throw error;
    }
    return { ...cdx, filename: path.split(/[\\/]/).pop()!, reopenLimitBytes: MAX_OPEN_DOCUMENT_BYTES };
  }
  const payload = createNativeSavePayload(document);
  const native = path === undefined || /\.chemdraft$/i.test(path);
  return { ...payload, warnings: native ? withoutEmbeddedPictureWarnings(document, payload.warnings) : payload.warnings,
    format: "cdxml", kind: "text", extension: "chemdraft", reopenLimitBytes: MAX_OPEN_DOCUMENT_BYTES };
}

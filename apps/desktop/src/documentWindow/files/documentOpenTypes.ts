/**
 * The document types ChemDraft opens, one table for the browser Open picker and for a drop. The
 * opener itself reads a file by its contents, so a name outside this table (drawing.cdxml.bak) still
 * opens when its contents are a document; the table only decides what a failed open says.
 */
export const DOCUMENT_OPEN_EXTENSIONS: readonly string[] = [
  "chemdraft", "cdx", "cdxml",
  // Legacy ChemDraft XML and JSON: still opened, never offered for saving.
  "xml", "json"
];

/** The browser Open picker's `accept`: the extensions above, then the same types by MIME type. */
export const DOCUMENT_OPEN_PICKER_ACCEPT = [
  ...DOCUMENT_OPEN_EXTENSIONS.map(extension => `.${extension}`),
  "chemical/x-cdx", "chemical/x-cdxml", "application/xml", "text/xml", "application/json", "application/vnd.chemdraft+json"
].join(",");

/**
 * An open whose file was read and parsed, and whose contents are no format ChemDraft opens: the only
 * failure a drop may word plainly ("notes.txt can't be opened: …"). The size limit, a failed read, a
 * refusal or a declined conflict prompt throw other errors and keep their own words.
 */
export class DocumentNotRecognizedError extends Error {
  override name = "DocumentNotRecognizedError";
}

import { nativePrompt } from "../../nativePrompt";
import { warningCountLabel } from "../../openWarnings";
import type { openNativeDocument } from "../../documentWorkflow";
import type { ResolvedOpenDocument } from "./nativeFiles";

// The opener's types live apart from this module (which asks native prompts), so a drop can read them.
import { DocumentNotRecognizedError } from "./documentOpenTypes";
export { DOCUMENT_OPEN_EXTENSIONS, DOCUMENT_OPEN_PICKER_ACCEPT } from "./documentOpenTypes";

export async function resolveOpenResultDocument(result: ReturnType<typeof openNativeDocument>): Promise<ResolvedOpenDocument | undefined> {
  if (result.document) {
    return { document: result.document, source: result.source };
  }
  if (!result.conflict) {
    return undefined;
  }

  if (result.conflict.visibleDocument) {
    const importVisible = await nativePrompt({
      title: "Modified visible CDXML",
      message: "This file's visible CDXML was modified outside ChemDraft. Import the edited visible CDXML subset, or restore the embedded ChemDraft document instead?",
      kind: "warning",
      // Cancel keeps the outcome a dismissal always had: the embedded document.
      choices: [
        { id: "visible", label: "Import Visible CDXML" },
        { id: "embedded", label: "Restore Embedded" },
        { id: "cancel", label: "Cancel", cancel: true }
      ]
    }) === "visible";
    return importVisible
      ? {
          document: result.conflict.visibleDocument,
          source: "external-cdxml",
          statusSourceLabel: "edited visible CDXML subset"
        }
      : {
          document: result.conflict.embeddedDocument,
          source: "native-payload",
          statusSourceLabel: "embedded ChemDraft document"
        };
  }

  const restoreEmbedded = await nativePrompt({
    title: "Restore embedded document?",
    message: "This file's visible CDXML was modified outside ChemDraft, but ChemDraft could not import a visible subset. Restore the embedded ChemDraft document?",
    kind: "warning",
    choices: [{ id: "restore", label: "Restore Embedded" }, { id: "cancel", label: "Cancel", cancel: true }]
  }) === "restore";
  return restoreEmbedded
    ? {
        document: result.conflict.embeddedDocument,
        source: "native-payload",
        statusSourceLabel: "embedded ChemDraft document"
      }
    : undefined;
}

export function formatSaveStatus(filename: string, warnings: readonly { code: string; message: string }[]): string {
  return warnings.length > 0
    ? `Saved ${filename} with ${warnings.length} compatibility warning(s)`
    : `Saved ${filename}`;
}

export function openSourceLabel(source: ReturnType<typeof openNativeDocument>["source"], statusSourceLabel?: string): string {
  return statusSourceLabel ?? (
    source === "legacy-json"
      ? "legacy ChemDraft JSON"
      : source === "external-cdxml"
        ? "external CDXML subset"
        : "ChemDraft CDXML envelope"
  );
}

export function formatOpenStatus(filename: string, sourceLabel: string, warnings: readonly { code: string; message: string }[]): string {
  return warnings.length > 0
    ? `Opened ${filename} as ${sourceLabel} with ${warningCountLabel(warnings.length)}`
    : `Opened ${filename} as ${sourceLabel}`;
}

export function formatOpenFailure(warnings: readonly { code: string; message: string }[]): string {
  if (warnings.length === 0) {
    return "Open failed without a compatibility warning.";
  }
  return warnings.map((warning) => warning.message).join(" ");
}

/**
 * The error for an open that installed nothing: `DocumentNotRecognizedError` when the parser found
 * no document in the contents (no conflict either), a plain `Error` when a conflict prompt was declined.
 */
export function openFailureError(opened: Pick<ReturnType<typeof openNativeDocument>, "document" | "conflict" | "warnings">): Error {
  const message = formatOpenFailure(opened.warnings);
  return !opened.document && !opened.conflict ? new DocumentNotRecognizedError(message) : new Error(message);
}

/**
 * An open of a file that is already open in a tab: the open switches to that tab instead of adding
 * another, and says so, by the file's name only.
 */
export function formatAlreadyOpenStatus(displayName: string): string {
  return `${displayName.split(/[\\/]/).at(-1) || displayName} is already open`;
}

/**
 * Which files the Assistant can be given, the limits on them, and the shape a prepared file takes.
 * The extension only picks how a file is read; its bytes decide whether it is what it says.
 */

import { droppedFileBaseName, droppedFileExtension, formatDropBytes } from "../imageDrop/dropFiles";

export type AssistantFileKind = "image" | "pdf" | "document" | "text" | "structure";

const KIB = 1024;
const MIB = 1024 * 1024;

export const ASSISTANT_FILE_EXTENSIONS: Readonly<Record<AssistantFileKind, readonly string[]>> = {
  image: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"],
  pdf: ["pdf"],
  document: ["docx"],
  text: ["txt", "md", "csv", "tsv"],
  structure: ["cdxml", "mol"]
};

/** Files in one request. */
export const MAX_ASSISTANT_FILES = 10;
/** One PDF, as it is. */
export const MAX_ASSISTANT_PDF_BYTES = 20 * MIB;
/** All text in one request (text, structure and Word files), as UTF-8. */
export const MAX_ASSISTANT_TEXT_BYTES = 400 * KIB;
/** Everything one request carries: encoded pictures, PDFs and text as UTF-8. */
export const MAX_ASSISTANT_REQUEST_BYTES = 20 * MIB;
/** A picture or Word file as read from disk, before it is converted. */
export const MAX_ASSISTANT_SOURCE_BYTES = 20 * MIB;
/** A converted picture. */
export const MAX_ASSISTANT_IMAGE_BYTES = 5 * MIB;
/** The longest side a converted picture keeps; a smaller one is never enlarged. */
export const ASSISTANT_IMAGE_MAX_SIDE = 2000;
/** The longest side of a thumbnail. */
export const ASSISTANT_THUMBNAIL_MAX_SIDE = 128;

export type AssistantFilePayload =
  | { kind: "image"; mediaType: "image/png" | "image/jpeg"; data: string }
  | { kind: "pdf"; data: string }
  | { kind: "text"; text: string };

export interface AssistantFile {
  name: string;
  kind: AssistantFileKind;
  /** Bytes the AI is given: the encoded picture, the PDF, or the text as UTF-8. */
  byteSize: number;
  /** A small `data:` URI, for pictures only. */
  thumbnail?: string;
  payload: AssistantFilePayload;
}

export type PrepareAssistantFileResult =
  | { ok: true; file: AssistantFile }
  | { ok: false; message: string };

const KIND_BY_EXTENSION = new Map<string, AssistantFileKind>(
  (Object.entries(ASSISTANT_FILE_EXTENSIONS) as [AssistantFileKind, readonly string[]][])
    .flatMap(([kind, extensions]) => extensions.map(extension => [extension, kind] as const))
);

/** The kind a file name asks for, case-insensitive; undefined for anything else. */
export function assistantFileKind(name: string): AssistantFileKind | undefined {
  return KIND_BY_EXTENSION.get(droppedFileExtension(name));
}

export function assistantFileName(name: string): string {
  return droppedFileBaseName(name);
}

/** "400 KB", "1.5 MB"; binary units, as every limit here. */
export function formatAssistantBytes(bytes: number): string {
  if (bytes >= MIB) return formatDropBytes(bytes);
  const kib = bytes / KIB;
  return `${kib < 10 ? Number(kib.toFixed(1)) : Math.round(kib)} KB`;
}

/** The size against its limit, "just over" when both round to the same text. */
export function formatOverLimit(size: number, limit: number): string {
  const actual = formatAssistantBytes(size);
  return actual === formatAssistantBytes(limit) ? `just over ${actual}` : actual;
}

/** Bytes `text` takes as UTF-8, without encoding it. */
export function utf8Length(text: string): number {
  let length = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) length += 1;
    else if (code < 0x800) length += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        length += 4;
        index += 1;
      } else length += 3;
    } else length += 3;
  }
  return length;
}

/**
 * The per-request limits, over files in the order they were added: the message names the first file
 * that breaks one, or undefined when all of them fit.
 */
export function checkAssistantFileTotals(files: readonly Pick<AssistantFile, "name" | "byteSize" | "payload">[]): string | undefined {
  let text = 0;
  let total = 0;
  for (const [index, file] of files.entries()) {
    const name = assistantFileName(file.name);
    if (index >= MAX_ASSISTANT_FILES) {
      return `${name} can't be added. One request can include at most ${MAX_ASSISTANT_FILES} files.`;
    }
    if (file.payload.kind === "text") {
      text += file.byteSize;
      if (text > MAX_ASSISTANT_TEXT_BYTES) {
        return `${name} can't be added: the text in this request would be ${formatOverLimit(text, MAX_ASSISTANT_TEXT_BYTES)}, ` +
          `and one request can include at most ${formatAssistantBytes(MAX_ASSISTANT_TEXT_BYTES)}. Remove a file or use a shorter one.`;
      }
    }
    total += file.byteSize;
    if (total > MAX_ASSISTANT_REQUEST_BYTES) {
      return `${name} can't be added: this request would be ${formatOverLimit(total, MAX_ASSISTANT_REQUEST_BYTES)}, ` +
        `and one request can include at most ${formatAssistantBytes(MAX_ASSISTANT_REQUEST_BYTES)}. Remove a file or use a smaller one.`;
    }
  }
  return undefined;
}

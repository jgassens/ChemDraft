/**
 * One chosen or dropped file turned into something the Assistant can be given, or a plain refusal
 * that names the file and says what to do. The name picks how a file is read; its bytes must match.
 * Nothing is cut, repaired or converted silently: a file is taken whole or refused. When the signal
 * aborts, the returned promise rejects with its reason; nothing else rejects.
 */

import type { DroppedImageSource } from "../imageDrop/dropHandler";
import { droppedFileExtension } from "../imageDrop/dropFiles";
import { bytesToBase64 } from "../imageDrop/prepareDroppedImage";
import { abortReason, untilAborted, type DecodeOptions } from "../imageDrop/rasterDecode";
import { sniffBinaryImageFormat, type SniffedImageFormat } from "@chemdraft/export-engine";
import type { AssistantImageDecoders } from "./assistantImageDecoders";
import {
  MAX_ASSISTANT_PDF_BYTES, MAX_ASSISTANT_SOURCE_BYTES, MAX_ASSISTANT_TEXT_BYTES, assistantFileKind, assistantFileName,
  formatAssistantBytes, formatOverLimit, utf8Length, type AssistantFileKind, type PrepareAssistantFileResult
} from "./assistantFileTypes";
import { BoundedZip, ZipError, type ZipFailure } from "./boundedZip";
import { MAX_DOCX_ENTRIES, MAX_DOCX_UNPACKED_BYTES, extractDocxText } from "./docxText";
import { prepareAssistantImage } from "./prepareAssistantImage";
import { decodeTextFile, looksLikeCdxml, looksLikeMolfile } from "./textFiles";

export interface PrepareAssistantFileOptions extends DecodeOptions {
  decoders: AssistantImageDecoders;
}

const refuse = (message: string): PrepareAssistantFileResult => ({ ok: false, message });

/** A UTF-16 file needs two bytes for every character, so past this it is too long as any text. */
const MAX_TEXT_SOURCE_BYTES = 2 * MAX_ASSISTANT_TEXT_BYTES + 2;

const READ_LIMIT: Readonly<Record<AssistantFileKind, number>> = {
  image: MAX_ASSISTANT_SOURCE_BYTES,
  pdf: MAX_ASSISTANT_PDF_BYTES,
  document: MAX_ASSISTANT_SOURCE_BYTES,
  text: MAX_TEXT_SOURCE_BYTES,
  structure: MAX_TEXT_SOURCE_BYTES
};

const KIND_LABEL: Readonly<Record<AssistantFileKind, string>> = {
  image: "a picture", pdf: "a PDF", document: "a Word document", text: "a text file", structure: "a structure file"
};

const IMAGE_EXTENSION: Partial<Record<SniffedImageFormat, string>> = {
  png: "png", jpeg: "jpg", gif: "gif", webp: "webp", bmp: "bmp", tiff: "tif"
};
const PICTURE_FORMATS = new Set<SniffedImageFormat>(["png", "jpeg", "gif", "webp", "bmp", "tiff", "heic", "avif", "ico", "svgz"]);

const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

const startsWith = (bytes: Uint8Array, prefix: readonly number[]) => prefix.every((value, index) => bytes[index] === value);

/** Whether `bytes` contains `text` as ASCII, or as UTF-16LE when `wide`. */
function containsAscii(bytes: Uint8Array, text: string, wide = false): boolean {
  const pattern = Array.from(text, char => wide ? [char.charCodeAt(0), 0] : [char.charCodeAt(0)]).flat();
  const first = pattern[0]!;
  for (let at = bytes.indexOf(first); at >= 0 && at + pattern.length <= bytes.length; at = bytes.indexOf(first, at + 1)) {
    if (pattern.every((value, index) => bytes[at + index] === value)) return true;
  }
  return false;
}

interface ContentKind {
  label: string;
  /** The extension that would read it, when it is a kind that can be added. */
  extension?: string;
  advice?: string;
}

/** Sizes a BMP's info header can state. */
const BMP_HEADER_SIZES = new Set([12, 40, 52, 56, 64, 108, 124]);

/** Past its two letters "BM": the reserved bytes are zero and the info header's size is a known one. */
function hasBmpHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 26 && bytes.subarray(6, 10).every(byte => byte === 0) &&
    bytes[15] === 0 && bytes[16] === 0 && bytes[17] === 0 && BMP_HEADER_SIZES.has(bytes[14]!);
}

/** What the bytes are, when they are recognisably a binary format. */
function recognise(bytes: Uint8Array): ContentKind | undefined {
  const format = sniffBinaryImageFormat(bytes);
  if (format === "pdf") return { label: "a PDF", extension: "pdf" };
  // Ordinary text can start with "BM".
  if (format && PICTURE_FORMATS.has(format) && (format !== "bmp" || hasBmpHeader(bytes))) {
    const extension = IMAGE_EXTENSION[format];
    return extension ? { label: "a picture", extension } : { label: "a picture", advice: "Save it as PNG or JPEG and add it again." };
  }
  if (startsWith(bytes, ZIP_SIGNATURE)) {
    return containsAscii(bytes, "word/document.xml")
      ? { label: "a Word document", extension: "docx" }
      : { label: "a zip archive", advice: "Unzip it and add the file you need." };
  }
  if (startsWith(bytes, CFB_SIGNATURE)) return { label: "an older Office file", advice: "Save it as .docx or PDF and add it again." };
  return undefined;
}

function mismatch(name: string, kind: AssistantFileKind, content: ContentKind): PrepareAssistantFileResult {
  const advice = content.extension ? `Rename it to end in .${content.extension} and add it again.` : content.advice;
  return refuse(`${name} is ${content.label}, not ${KIND_LABEL[kind]}. ${advice}`);
}

function tooLarge(name: string, kind: AssistantFileKind, size: number): PrepareAssistantFileResult {
  switch (kind) {
    case "image":
      return refuse(`${name} is ${formatOverLimit(size, MAX_ASSISTANT_SOURCE_BYTES)}, and a picture can be at most ${formatAssistantBytes(MAX_ASSISTANT_SOURCE_BYTES)}. Save a smaller copy and add it again.`);
    case "pdf":
      return refuse(`${name} is ${formatOverLimit(size, MAX_ASSISTANT_PDF_BYTES)}, and a PDF can be at most ${formatAssistantBytes(MAX_ASSISTANT_PDF_BYTES)}. Save the pages you need as a smaller PDF and add that.`);
    case "document":
      return refuse(`${name} is ${formatOverLimit(size, MAX_ASSISTANT_SOURCE_BYTES)}, and a Word file can be at most ${formatAssistantBytes(MAX_ASSISTANT_SOURCE_BYTES)}. Save a copy without its pictures and add that.`);
    default:
      return refuse(`${name} is ${formatOverLimit(size, MAX_ASSISTANT_TEXT_BYTES)}, and one request can include at most ${formatAssistantBytes(MAX_ASSISTANT_TEXT_BYTES)} of text. Use a shorter file.`);
  }
}

function unsupported(name: string): PrepareAssistantFileResult {
  if (droppedFileExtension(name) === "doc") return refuse(`${name} is an older Word file. Save it as .docx or PDF and add it again.`);
  return refuse(`${name} can't be added. Use an image, PDF, Word, text or structure file.`);
}

function zipRefusal(name: string, failure: ZipFailure): PrepareAssistantFileResult {
  switch (failure.kind) {
    case "encrypted":
      return refuse(`${name} is password-protected. Save a copy without a password as .docx or PDF and add it again.`);
    case "tooManyEntries":
      return refuse(`${name} holds more than ${failure.limit} parts, so it can't be read safely. Save it as PDF and add it again.`);
    case "tooLarge":
      return refuse(`${name} unpacks to more than ${formatAssistantBytes(failure.limit)}, so it can't be read safely. Save it as PDF and add it again.`);
    case "sizeMismatch":
      return refuse(`${name} unpacks to more than it says it holds, so it can't be read safely. Save it as PDF and add it again.`);
    default:
      return refuse(`${name} is damaged and can't be read. Open it in Word, save it again, and add it again.`);
  }
}

async function prepareDocument(name: string, bytes: Uint8Array, signal?: AbortSignal): Promise<PrepareAssistantFileResult> {
  if (startsWith(bytes, CFB_SIGNATURE)) {
    // An encrypted .docx is an OLE container holding the encrypted package; otherwise it is a .doc.
    return containsAscii(bytes, "EncryptedPackage", true)
      ? zipRefusal(name, { kind: "encrypted" })
      : refuse(`${name} is an older Word file. Save it as .docx or PDF and add it again.`);
  }
  if (!startsWith(bytes, ZIP_SIGNATURE)) {
    const content = recognise(bytes);
    return content ? mismatch(name, "document", content)
      : refuse(`${name} isn't a Word document; it may be damaged. Open it in Word and save it again as .docx.`);
  }
  let result;
  try {
    const zip = BoundedZip.open(bytes, { maxEntries: MAX_DOCX_ENTRIES, maxUnpackedBytes: MAX_DOCX_UNPACKED_BYTES });
    result = await extractDocxText(zip, signal);
  } catch (error) {
    if (error instanceof ZipError && !signal?.aborted) return zipRefusal(name, error.failure);
    throw error;
  }
  if (!result.ok) {
    switch (result.failure) {
      case "notWord": return refuse(`${name} isn't a Word document. Save it as .docx or PDF and add it again.`);
      case "tooLong": return refuse(`${name} has more than ${formatAssistantBytes(MAX_ASSISTANT_TEXT_BYTES)} of text, which is all one request can include. Use a shorter document, or save it as PDF.`);
      case "tooComplex": return refuse(`${name} is too deeply nested to read safely. Save it as PDF and add it again.`);
      default: return zipRefusal(name, { kind: "damaged" });
    }
  }
  if (!result.hasText) {
    return refuse(result.pictures > 0
      ? `${name} has no text, only pictures. Save it as PDF to include them, and add that.`
      : `${name} has no text to read. Choose another file.`);
  }
  const byteSize = utf8Length(result.text);
  if (byteSize > MAX_ASSISTANT_TEXT_BYTES) {
    return refuse(`${name} has ${formatOverLimit(byteSize, MAX_ASSISTANT_TEXT_BYTES)} of text, and one request can include at most ${formatAssistantBytes(MAX_ASSISTANT_TEXT_BYTES)}. Use a shorter document, or save it as PDF.`);
  }
  return { ok: true, file: { name, kind: "document", byteSize, payload: { kind: "text", text: result.text } } };
}

function prepareText(name: string, kind: "text" | "structure", bytes: Uint8Array): PrepareAssistantFileResult {
  const content = recognise(bytes);
  if (content) return mismatch(name, kind, content);
  const decoded = decodeTextFile(bytes);
  if (!decoded.ok) {
    return refuse(decoded.failure === "encoding"
      ? `${name} isn't UTF-8 or UTF-16 text. Save it as UTF-8 text and add it again.`
      : `${name} isn't a text file. Choose a text file instead.`);
  }
  const { text } = decoded;
  if (kind === "structure") {
    const extension = droppedFileExtension(name);
    if (extension === "cdxml" && !looksLikeCdxml(text)) {
      return refuse(`${name} doesn't contain a CDXML drawing. Open it in ChemDraft and save it again as CDXML.`);
    }
    if (extension === "mol" && !looksLikeMolfile(text)) {
      return refuse(`${name} doesn't contain a MOL structure. Save the structure again as a MOL file and add that.`);
    }
  }
  const byteSize = utf8Length(text);
  if (byteSize > MAX_ASSISTANT_TEXT_BYTES) return tooLarge(name, kind, byteSize);
  if (text.trim() === "") return refuse(`${name} has no text in it. Choose another file.`);
  return { ok: true, file: { name, kind, byteSize, payload: { kind: "text", text } } };
}

export async function prepareAssistantFile(
  source: DroppedImageSource, options: PrepareAssistantFileOptions
): Promise<PrepareAssistantFileResult> {
  const { signal } = options;
  const name = assistantFileName(source.name);
  const kind = assistantFileKind(name);
  if (!kind) return unsupported(name);
  try {
    if (signal?.aborted) throw abortReason(signal);
    const limit = READ_LIMIT[kind];
    const size = await untilAborted(source.size({ signal }), signal);
    if (size > limit) return tooLarge(name, kind, size);
    const bytes = await untilAborted(source.read(limit, { signal }), signal);
    if (bytes.length === 0) return refuse(`${name} is empty. Choose another file.`);
    switch (kind) {
      case "image": {
        const format = sniffBinaryImageFormat(bytes);
        if (!format || !PICTURE_FORMATS.has(format)) {
          const content = recognise(bytes);
          if (content) return mismatch(name, kind, content);
        }
        return await prepareAssistantImage(name, bytes, options.decoders, { signal });
      }
      case "pdf": {
        if (sniffBinaryImageFormat(bytes) === "pdf") {
          return { ok: true, file: { name, kind, byteSize: bytes.length, payload: { kind: "pdf", data: bytesToBase64(bytes) } } };
        }
        const content = recognise(bytes);
        return content ? mismatch(name, kind, content) : refuse(`${name} isn't a PDF; it may be damaged. Open it and save it again as PDF.`);
      }
      case "document":
        return await prepareDocument(name, bytes, signal);
      default:
        return prepareText(name, kind, bytes);
    }
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal);
    // A file that grew past its limit while it was read, or that the filesystem would not give up.
    if (error instanceof ZipError) return zipRefusal(name, error.failure);
    return refuse(`${name} couldn't be read. Check that it is still there and add it again.`);
  }
}

/**
 * PNG and JPEG pictures in CDX and CDXML embedded objects (`embeddedobject`, CDX 0x8009). The file
 * holds a picture in one hex property per format (PNG 0x0A70, JPEG 0x0A71; the binary reader writes a
 * CDX property as the same hex text) and its frame in BoundingBox.
 *
 * Import only. An embedded object whose PNG or JPEG data passes the checks below is shown as a
 * ChemDraft picture at its BoundingBox; the importer keeps the source element beside it, as it keeps
 * any unknown object (`importEmbeddedPicture` in index.ts), but without its picture text: the picture's
 * bytes are stored once, as the picture, and the text is rebuilt from them byte for byte
 * (`embeddedPictureSourceText`, from an `EmbeddedPictureSource`: hex case, white space, a JPEG's removed
 * segments). Text that would not rebuild exactly (hex digits of both cases, white space too irregular
 * to record) is kept in the element as it is, for that object only, and the picture is still shown
 * (`EmbeddedPictureSource.textKept`). Nothing is written back on export,
 * and every other embedded object stays the placeholder box it always was. Nothing but PNG and JPEG
 * data is read; no other format, compressed form or child is decoded or inspected. The image data
 * itself is checked (`embeddedPictureChecks.ts`): a PNG is inflated and its size, filter bytes and
 * checksums checked; a JPEG's tables, frame and scan headers must fit together and its first scan hold
 * at least the data its blocks take. JPEG scan data is not decoded: a JPEG whose compressed data is
 * damaged may display partly.
 *
 * This reads files from outside, so every check runs before anything is drawn, and every failure is a
 * reason (the object stays a placeholder box with a warning), never a throw. The only sizes checked are
 * the ones a single picture must meet to be a valid picture at all: the document's own picture limits
 * (`MAX_IMAGE_OBJECT_BYTES`, `MAX_IMAGE_SIDE`, `MAX_IMAGE_DECODED_BYTES`) and, for a JPEG, the most
 * SVG text export reads. There is no budget across pictures.
 */

import {
  MAX_IMAGE_OBJECT_BYTES, decodeBase64Bytes, imageBase64Error, imagePixelLimitError, jpegPictureSvg, jpegPictureSvgLength,
  pdfEmbeddableJpegFrame, readKeepableJpegSource, validatePngImage, validateSvgImage, type ImageObjectData
} from "@chemdraft/chem-core";
import { cdxmlToCssPx } from "./coordinates";
import { jpegFirstScanReason, jpegTablesReason, pngImageDataReason } from "./embeddedPictureChecks";
import { sha256Hex } from "./sha256";

/**
 * The most characters the SVG a shown embedded JPEG is stored as may take: the most SVG text export
 * reads (export-engine's `MAX_SVG_SOURCE_CHARS`, the limit a dropped JPEG is kept within too). Held
 * here because cdx-compat may not import export-engine (AGENTS.md section 6); export-engine's
 * `embeddedPictureLimits.test.ts` pins the two equal.
 */
export const MAX_EMBEDDED_JPEG_PICTURE_CHARS = 20 * 1024 * 1024;

/**
 * The smallest width and height, in page units (CSS px), a BoundingBox must have for its picture to be
 * shown: a placeholder box is never drawn smaller (the importer's frame takes at least 1 on each side),
 * so a picture in a thinner box would be drawn at a size its file does not give it.
 */
const MIN_PICTURE_SIDE = 1;

/**
 * What a shown picture's source element holds in place of its picture text: the text itself is not
 * kept a second time beside the picture, but rebuilt from the picture's own bytes and its
 * `EmbeddedPictureSource` (`embeddedPictureSourceText`).
 */
export const EMBEDDED_PICTURE_DATA_MARKER = "org.chemdraft/embedded-picture-data: the bytes of this object's picture";

/**
 * The white space of the source's hex text, which reading it removed: either a run before the first
 * digit (`lead`), one after the last (`trail`) and the same `separator` after every `every` digits
 * (`every` 0 when there is none), the form a file broken into lines of one length takes; or each run
 * with the count of digits before it.
 */
export type EmbeddedPictureWhitespace =
  | { lead: string; every: number; separator: string; trail: string }
  | Array<[number, string]>;

/**
 * Everything beyond the picture's bytes needed to rebuild its source text exactly: which attribute
 * held it, the source bytes' length and SHA-256 (the picture must still be the one the file held),
 * the case of its hex digits, its white space, and, for a JPEG, the source bytes the picture leaves
 * out (`readKeepableJpegSource`'s removed ranges) at their offset in the source, as base64.
 *
 * Or, when the text would not rebuild exactly from those (`textKept`), the same minus `hexCase` and
 * `whitespace`: the kept element then holds the text itself, as the file had it, and nothing is
 * rebuilt; the length and SHA-256 still say whether the picture is the one the file held.
 */
export interface EmbeddedPictureSource {
  attribute: "PNG" | "JPEG";
  byteLength: number;
  sha256: string;
  /** Absent exactly when `textKept`. */
  hexCase?: "upper" | "lower";
  whitespace?: EmbeddedPictureWhitespace;
  omitted?: Array<[number, string]>;
  /**
   * The source's hex text mixes upper- and lower-case digits, or its white space is too irregular to
   * record (`MAX_WHITESPACE_RUNS`), so the kept element holds the text as it is in its picture
   * attribute (the text is stored a second time, beside the picture, for this object only).
   */
  textKept?: true;
}

/** A picture ready to become a ChemDraft image object. */
export interface EmbeddedPicture {
  format: "PNG" | "JPEG";
  /** As the document stores it: the PNG itself, or the JPEG (`readKeepableJpeg`) inside its SVG form. */
  image: ImageObjectData;
  /** How to rebuild the source's picture text from `image`, byte for byte. */
  source: EmbeddedPictureSource;
}

/**
 * What an embedded object's attributes give: a picture; `{ reason }` when it holds PNG or JPEG data that
 * cannot be shown (the reason completes "… is kept as a placeholder box: <reason>."); or undefined when
 * it holds neither, so the object stays the placeholder box it always was, with no new warning.
 */
export type EmbeddedPictureResult = { picture: EmbeddedPicture } | { reason: string } | undefined;

/**
 * Reads the PNG (or, when there is none, the JPEG) of an embedded object. Checks, in order: a
 * BoundingBox of four finite numbers at least `MIN_PICTURE_SIDE` wide and high; no RotationAngle
 * other than 0; the hex text, white
 * space removed, no longer than `MAX_IMAGE_OBJECT_BYTES` bytes (checked before decoding); valid hex;
 * then the format's own checks (`pngPicture`, `jpegPicture`). Never throws.
 */
export function readEmbeddedPicture(attributes: Readonly<Record<string, string>>): EmbeddedPictureResult {
  const format = attributes.PNG !== undefined ? "PNG" : attributes.JPEG !== undefined ? "JPEG" : undefined;
  if (!format) return undefined;
  try {
    const boxReason = boundingBoxReason(attributes.BoundingBox);
    if (boxReason) return { reason: boxReason };
    // What RotationAngle measures is not known here; a picture drawn unrotated would be drawn wrong.
    const rotation = attributes.RotationAngle;
    if (rotation !== undefined && Number(rotation.trim()) !== 0) {
      return { reason: `it is rotated (RotationAngle "${rotation.slice(0, 40)}"), which ChemDraft cannot read` };
    }
    const original = attributes[format]!;
    const text = original.replace(/\s+/g, "");
    if (text.length > 2 * MAX_IMAGE_OBJECT_BYTES) {
      return { reason: `its ${format} data is over the ${MAX_IMAGE_OBJECT_BYTES / (1024 * 1024)} MB picture size limit` };
    }
    const bytes = unhexPicture(text);
    if (!bytes) return { reason: `its ${format} data is not valid hexadecimal text` };
    const read = format === "PNG" ? pngPicture(bytes) : jpegPicture(bytes);
    if ("reason" in read) return read;
    const kept: EmbeddedPictureSource = {
      attribute: format, byteLength: bytes.length, sha256: sha256Hex(bytes), ...(read.omitted ? { omitted: read.omitted } : {})
    };
    // The picture's own data must give back the file's bytes (`sha256` was just taken of them), whatever
    // happens to the text: that is how a later reader knows the picture is still the one the file held.
    const rebuilt = sourceBytes(read.image, kept);
    if (!rebuilt || !sameBytes(rebuilt, bytes)) {
      return { reason: `its ${format} data cannot be given back exactly from the picture, so it is not shown` };
    }
    const hexCase = /[a-f]/.test(text) ? /[A-F]/.test(text) ? undefined : "lower" : "upper";
    const whitespace = hexCase ? whitespaceOf(original, text.length) : UNKEPT;
    if (hexCase && whitespace !== UNKEPT) {
      const source: EmbeddedPictureSource = { ...kept, hexCase, ...(whitespace ? { whitespace } : {}) };
      // The text is kept only as what it is rebuilt from, so it must rebuild to exactly what the file held.
      if (textOf(bytes, source) === original) return { picture: { format, image: read.image, source } };
    }
    // Text that would not rebuild exactly stays in the element as it is: shown, and nothing lost.
    return { picture: { format, image: read.image, source: { ...kept, textKept: true } } };
  } catch (error) {
    // Nothing above is expected to throw; a picture that makes it throw stays a placeholder box.
    return { reason: `its ${format} data could not be read (${error instanceof Error ? error.message : String(error)})` };
  }
}

/** Why a BoundingBox cannot frame a picture, or undefined when it can. */
function boundingBoxReason(box: string | undefined): string | undefined {
  if (box === undefined) return "it has no BoundingBox";
  const values = box.trim().split(/\s+/).map(Number);
  if (values.length !== 4 || !values.every(Number.isFinite)) return `its BoundingBox "${box.slice(0, 80)}" is not four numbers`;
  const [x1, y1, x2, y2] = values as [number, number, number, number];
  const width = cdxmlToCssPx(Math.abs(x2 - x1));
  const height = cdxmlToCssPx(Math.abs(y2 - y1));
  if (!Number.isFinite(width) || !Number.isFinite(height)) return `its BoundingBox "${box.slice(0, 80)}" is too large`;
  if (width < MIN_PICTURE_SIDE || height < MIN_PICTURE_SIDE) {
    return `its BoundingBox is too small to show a picture in (${formatSide(width)} × ${formatSide(height)} page units; `
      + `a picture needs at least ${MIN_PICTURE_SIDE} on each side)`;
  }
  return undefined;
}

/** The PNG as it is, when `validatePngImage` passes it (chunk structure, MAX_IMAGE_SIDE, MAX_IMAGE_DECODED_BYTES). */
function pngPicture(bytes: Uint8Array): ReadPicture | { reason: string } {
  const result = validatePngImage(bytes);
  if (result.error || !result.info) return { reason: `its PNG data cannot be shown (${pictureErrorText(result.error ?? "it is not a PNG")})` };
  // Only after the picture limits: the image data is inflated, up to the size its header gives.
  const damage = pngImageDataReason(bytes);
  if (damage) return { reason: `its PNG data cannot be shown (${damage})` };
  const info = result.info;
  return {
    image: {
      mimeType: "image/png", dataBase64: base64(bytes), pixelWidth: info.pixelWidth, pixelHeight: info.pixelHeight,
      ...(info.pixelsPerMeter ? { pixelsPerMeter: info.pixelsPerMeter } : {})
    }
  };
}

/** A picture as the document stores it, and the source bytes it leaves out (a JPEG's removed segments). */
interface ReadPicture {
  image: ImageObjectData;
  omitted?: Array<[number, string]>;
}

/**
 * The JPEG kept as a dropped JPEG is kept (`readKeepableJpeg`, chem-core: the same reader, so the same
 * segments are removed and the same EXIF orientation applied), inside the same SVG form
 * (`jpegPictureSvg`). A dropped JPEG is also decoded by the webview first, which an import cannot do,
 * so instead a JPEG is shown only when, besides being complete to its end-of-image marker and passing
 * `jpegTablesReason`: its first scan holds at least the image data its blocks take
 * (`jpegFirstScanReason`); its frame is one every export embeds as it is (`pdfEmbeddableJpegFrame`, the
 * check a dropped JPEG passes to be kept rather than converted to PNG); its size is within the
 * document's picture limits; and the SVG it becomes is within what the document and export store.
 * JPEG scan data is not decoded: a JPEG whose compressed data is damaged may display partly.
 */
function jpegPicture(bytes: Uint8Array): ReadPicture | { reason: string } {
  const read = readKeepableJpegSource(bytes);
  if (!read) return { reason: "its JPEG data cannot be shown (it is damaged, cut short or not a complete JPEG)" };
  const tables = jpegTablesReason(bytes, read.segments);
  if (tables) return { reason: `its JPEG data cannot be shown (${tables})` };
  const scan = jpegFirstScanReason(bytes, read.segments);
  if (scan) return { reason: `its JPEG data cannot be shown (${scan})` };
  const jpeg = read.jpeg;
  // A CMYK (or YCCK) JPEG is drawn right only once the webview converts it, as a dropped one is; an import cannot.
  if (read.segments.some(segment => SOF_MARKERS.has(segment.marker) && bytes[segment.start + 5] === 4)) {
    return { reason: "CMYK JPEG pictures are kept but not shown" };
  }
  const frame = pdfEmbeddableJpegFrame(jpeg.bytes);
  if (!frame) {
    return { reason: "its JPEG data cannot be shown (it is not an 8-bit greyscale or colour baseline or progressive JPEG, "
      + "the kind ChemDraft keeps as it is)" };
  }
  const limitError = imagePixelLimitError(frame.width, frame.height);
  if (limitError) return { reason: `its JPEG data cannot be shown (${pictureErrorText(limitError)})` };
  const svgLength = jpegPictureSvgLength(jpeg.bytes.length, frame.width, frame.height, jpeg.orientation);
  const maxChars = Math.min(MAX_EMBEDDED_JPEG_PICTURE_CHARS, MAX_IMAGE_OBJECT_BYTES);
  if (svgLength > maxChars) {
    return { reason: `its JPEG data is over the ${maxChars / (1024 * 1024)} MiB picture-source limit `
      + `(ChemDraft stores a JPEG picture as SVG text of at most ${maxChars / (1024 * 1024)} MiB; this one would take ${(svgLength / (1024 * 1024)).toFixed(1)} MiB)` };
  }
  const svg = jpegPictureSvg(base64(jpeg.bytes), frame.width, frame.height, jpeg.orientation);
  const validated = validateSvgImage(svg);
  if (validated.error || !validated.info) return { reason: `its JPEG data cannot be shown (${pictureErrorText(validated.error ?? "its picture is incomplete")})` };
  const info = validated.info;
  return {
    image: {
      // The SVG is ASCII (markup and base64), so it is its own UTF-8 and btoa takes it whole.
      mimeType: "image/svg+xml", dataBase64: btoa(svg), pixelWidth: info.pixelWidth, pixelHeight: info.pixelHeight,
      ...(info.pixelsPerMeter ? { pixelsPerMeter: info.pixelsPerMeter } : {})
    },
    ...(read.removed.length ? { omitted: read.removed.map(([start, end]): [number, string] => [start, base64(bytes.subarray(start, end))]) } : {})
  };
}

const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** A JPEG picture's own JPEG bytes: the base64 in its SVG form's `href`. */
const JPEG_HREF = /href="data:image\/jpeg;base64,([A-Za-z0-9+/]*={0,2})"/;

/**
 * The source's picture text, rebuilt from the picture's bytes and `source`: exactly the attribute
 * value the file held (hex digits in its case, its white space, a JPEG's removed segments back in
 * place). Undefined when the picture is no longer the one the file held (its bytes do not match the
 * recorded length and SHA-256), when the text was kept as it is instead (`textKept`), or when `source`
 * is not one `readEmbeddedPicture` writes. Never throws.
 */
export function embeddedPictureSourceText(image: ImageObjectData, source: EmbeddedPictureSource): string | undefined {
  try {
    if (source.textKept !== undefined || (source.hexCase !== "upper" && source.hexCase !== "lower")) return undefined;
    const bytes = matchingSourceBytes(image, source);
    return bytes ? textOf(bytes, source) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the picture is still the one the file held: the source bytes it gives back (a JPEG's removed
 * segments put back) have the recorded length and SHA-256. What a `textKept` source is checked by
 * before its kept text is given out. Never throws.
 */
export function embeddedPictureMatchesSource(image: ImageObjectData, source: EmbeddedPictureSource): boolean {
  try {
    return matchingSourceBytes(image, source) !== undefined;
  } catch {
    return false;
  }
}

function matchingSourceBytes(image: ImageObjectData, source: EmbeddedPictureSource): Uint8Array | undefined {
  const bytes = sourceBytes(image, source);
  return bytes && bytes.length === source.byteLength && sha256Hex(bytes) === source.sha256 ? bytes : undefined;
}

function textOf(bytes: Uint8Array, source: EmbeddedPictureSource): string {
  return withWhitespace(hexText(bytes, source.hexCase === "lower"), source.whitespace);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

function sourceBytes(image: ImageObjectData, source: EmbeddedPictureSource): Uint8Array | undefined {
  if (imageBase64Error(image.dataBase64, "embedded picture")) return undefined;
  const stored = decodeBase64Bytes(image.dataBase64);
  if (source.attribute === "PNG") return image.mimeType === "image/png" && !source.omitted ? stored : undefined;
  if (source.attribute !== "JPEG" || image.mimeType !== "image/svg+xml") return undefined;
  // The SVG is ASCII, so its bytes are its characters.
  const href = JPEG_HREF.exec(latin1(stored));
  if (!href || imageBase64Error(href[1]!, "embedded picture")) return undefined;
  const kept = decodeBase64Bytes(href[1]!);
  const omitted = source.omitted ?? [];
  if (!Array.isArray(omitted) || !Number.isSafeInteger(source.byteLength) || source.byteLength < kept.length) return undefined;
  const out = new Uint8Array(source.byteLength);
  let written = 0;
  let from = 0;
  for (const entry of omitted) {
    if (!Array.isArray(entry) || !Number.isSafeInteger(entry[0]) || typeof entry[1] !== "string") return undefined;
    const [at, data] = entry as [number, string];
    if (at < written || imageBase64Error(data, "embedded picture")) return undefined;
    const run = at - written;
    if (from + run > kept.length) return undefined;
    out.set(kept.subarray(from, from + run), written);
    from += run;
    written = at;
    const removed = decodeBase64Bytes(data);
    if (written + removed.length > out.length) return undefined;
    out.set(removed, written);
    written += removed.length;
  }
  if (written + kept.length - from !== out.length) return undefined;
  out.set(kept.subarray(from), written);
  return out;
}

function latin1(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  return chunks.join("");
}

/** Each byte's two hex digits as ASCII codes, high digit first: upper case, then lower case. */
const HEX_CODES = [false, true].map(lower => Uint8Array.from({ length: 512 }, (_, index) => {
  const digit = (index & 1 ? index >> 1 & 15 : index >> 5) as number;
  return (digit < 10 ? 48 : lower ? 87 : 55) + digit;
}));

/** Bytes as hex text. Written into a byte array and decoded once: joining millions of short strings took seconds. */
function hexText(bytes: Uint8Array, lower: boolean): string {
  const codes = HEX_CODES[lower ? 1 : 0]!;
  const out = new Uint8Array(bytes.length * 2);
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]! << 1;
    out[2 * index] = codes[byte]!;
    out[2 * index + 1] = codes[byte + 1]!;
  }
  return new TextDecoder().decode(out);
}

/** `whitespaceOf`'s answer for white space that cannot be recorded compactly: the text is then kept as it is. */
const UNKEPT = "unkept";
/** The most white space runs kept one by one, when they do not fall every so many digits. */
const MAX_WHITESPACE_RUNS = 4096;

/**
 * The white space of `original` (whose digits number `digits`), in the compact form when it is one,
 * undefined when there is none, or `UNKEPT` when it would take more than `MAX_WHITESPACE_RUNS` runs.
 */
function whitespaceOf(original: string, digits: number): EmbeddedPictureWhitespace | undefined | typeof UNKEPT {
  if (original.length === digits) return undefined;
  const runs: Array<[number, string]> = [];
  let lead = "";
  let trail = "";
  let every = 0;
  let separator = "";
  let periodic = true;
  let interior = 0;
  let removed = 0;
  for (const match of original.matchAll(/\s+/g)) {
    const at = match.index! - removed;
    removed += match[0].length;
    if (runs.length <= MAX_WHITESPACE_RUNS) runs.push([at, match[0]]);
    if (at === 0) lead = match[0];
    else if (at === digits) trail = match[0];
    else {
      interior += 1;
      if (interior === 1) {
        every = at;
        separator = match[0];
      }
      if (at !== every * interior || match[0] !== separator) periodic = false;
    }
    if (!periodic && runs.length > MAX_WHITESPACE_RUNS) return UNKEPT;
  }
  if (periodic && (every === 0 || interior === Math.ceil(digits / every) - 1)) return { lead, every, separator, trail };
  return runs.length > MAX_WHITESPACE_RUNS ? UNKEPT : runs;
}

function withWhitespace(digits: string, whitespace: EmbeddedPictureWhitespace | undefined): string {
  if (!whitespace) return digits;
  if (Array.isArray(whitespace)) {
    const pieces: string[] = [];
    let from = 0;
    for (const [at, run] of whitespace) {
      if (!Number.isSafeInteger(at) || at < from || at > digits.length || typeof run !== "string" || !/^\s+$/.test(run)) throw new Error("invalid white space");
      pieces.push(digits.slice(from, at), run);
      from = at;
    }
    pieces.push(digits.slice(from));
    return pieces.join("");
  }
  const { lead, every, separator, trail } = whitespace;
  if (![lead, separator, trail].every(run => typeof run === "string" && /^\s*$/.test(run)) || !Number.isSafeInteger(every) || every < 0) {
    throw new Error("invalid white space");
  }
  if (every === 0) return lead + digits + trail;
  const lines: string[] = [];
  for (let at = 0; at < digits.length; at += every) lines.push(digits.slice(at, at + every));
  return lead + lines.join(separator) + trail;
}

const nibble = (code: number) => (code >= 48 && code <= 57 ? code - 48 : code >= 65 && code <= 70 ? code - 55 : code >= 97 && code <= 102 ? code - 87 : -1);

/** Hex text (either case, no white space) as bytes, or undefined when it is not whole bytes of hex. */
function unhexPicture(text: string): Uint8Array | undefined {
  if (text.length === 0 || text.length % 2) return undefined;
  const bytes = new Uint8Array(text.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    const high = nibble(text.charCodeAt(2 * index));
    const low = nibble(text.charCodeAt(2 * index + 1));
    if (high < 0 || low < 0) return undefined;
    bytes[index] = (high << 4) | low;
  }
  return bytes;
}

const BASE64_CODES = Uint8Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", character => character.charCodeAt(0));

/**
 * Padded standard base64 (what `ImageObjectData.dataBase64` holds), written into a byte array and
 * decoded once: btoa over a string built from spread chunks took about a second for 17 MB.
 */
function base64(bytes: Uint8Array): string {
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4);
  let at = 0;
  let index = 0;
  for (; index + 2 < bytes.length; index += 3) {
    const triple = (bytes[index]! << 16) | (bytes[index + 1]! << 8) | bytes[index + 2]!;
    out[at++] = BASE64_CODES[triple >> 18]!;
    out[at++] = BASE64_CODES[triple >> 12 & 63]!;
    out[at++] = BASE64_CODES[triple >> 6 & 63]!;
    out[at++] = BASE64_CODES[triple & 63]!;
  }
  if (index < bytes.length) {
    const second = index + 1 < bytes.length;
    const triple = (bytes[index]! << 16) | (second ? bytes[index + 1]! << 8 : 0);
    out[at++] = BASE64_CODES[triple >> 18]!;
    out[at++] = BASE64_CODES[triple >> 12 & 63]!;
    out[at++] = second ? BASE64_CODES[triple >> 6 & 63]! : 61;
    out[at++] = 61;
  }
  return new TextDecoder().decode(out);
}

/** A chem-core picture error without its "Couldn't paste the picture: " lead and its final period. */
function pictureErrorText(error: string): string {
  return error.replace(/^Couldn't paste the picture: /, "").replace(/\.$/, "");
}

function formatSide(value: number): string {
  return Number(value.toPrecision(3)).toString();
}

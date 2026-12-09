/**
 * PNG and JPEG pictures in CDX and CDXML embedded objects (`embeddedobject`, CDX 0x8009). The file
 * holds a picture in one hex property per format (PNG 0x0A70, JPEG 0x0A71; the binary reader writes a
 * CDX property as the same hex text) and its frame in BoundingBox.
 *
 * Import only. An embedded object whose PNG or JPEG data passes the checks below is shown as a
 * ChemDraft picture at its BoundingBox; the importer keeps the whole source element beside it, as it
 * keeps any unknown object (`importEmbeddedPicture` in index.ts). Nothing is written back on export,
 * and every other embedded object stays the placeholder box it always was. Nothing but PNG and JPEG
 * data is read; no other format, compressed form or child is decoded or inspected.
 *
 * This reads files from outside, so every check runs before anything is drawn, and every failure is a
 * reason (the object stays a placeholder box with a warning), never a throw. The only sizes checked are
 * the ones a single picture must meet to be a valid picture at all: the document's own picture limits
 * (`MAX_IMAGE_OBJECT_BYTES`, `MAX_IMAGE_SIDE`, `MAX_IMAGE_DECODED_BYTES`) and, for a JPEG, the most
 * SVG text export reads. There is no budget across pictures.
 */

import {
  MAX_IMAGE_OBJECT_BYTES, imagePixelLimitError, jpegPictureSvg, jpegPictureSvgLength, pdfEmbeddableJpegFrame, readKeepableJpeg,
  validatePngImage, validateSvgImage, type ImageObjectData
} from "@chemdraft/chem-core";
import { cdxmlToCssPx } from "./coordinates";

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

/** A picture ready to become a ChemDraft image object. */
export interface EmbeddedPicture {
  format: "PNG" | "JPEG";
  /** As the document stores it: the PNG itself, or the JPEG (`readKeepableJpeg`) inside its SVG form. */
  image: ImageObjectData;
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
    const text = attributes[format]!.replace(/\s+/g, "");
    if (text.length > 2 * MAX_IMAGE_OBJECT_BYTES) {
      return { reason: `its ${format} data is over the ${MAX_IMAGE_OBJECT_BYTES / (1024 * 1024)} MB picture size limit` };
    }
    const bytes = unhexPicture(text);
    if (!bytes) return { reason: `its ${format} data is not valid hexadecimal text` };
    const image = format === "PNG" ? pngPicture(bytes) : jpegPicture(bytes);
    return "reason" in image ? image : { picture: { format, image } };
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
function pngPicture(bytes: Uint8Array): ImageObjectData | { reason: string } {
  const result = validatePngImage(bytes);
  if (result.error || !result.info) return { reason: `its PNG data cannot be shown (${pictureErrorText(result.error ?? "it is not a PNG")})` };
  const info = result.info;
  return {
    mimeType: "image/png", dataBase64: base64(bytes), pixelWidth: info.pixelWidth, pixelHeight: info.pixelHeight,
    ...(info.pixelsPerMeter ? { pixelsPerMeter: info.pixelsPerMeter } : {})
  };
}

/**
 * The JPEG kept as a dropped JPEG is kept (`readKeepableJpeg`, chem-core: the same reader, so the same
 * segments are removed and the same EXIF orientation applied), inside the same SVG form
 * (`jpegPictureSvg`). A dropped JPEG is also decoded by the webview first, which an import cannot do,
 * so instead a JPEG is shown only when, besides being complete to its end-of-image marker: its first
 * scan holds image data; its frame is one every export embeds as it is (`pdfEmbeddableJpegFrame`, the
 * check a dropped JPEG passes to be kept rather than converted to PNG); its size is within the
 * document's picture limits; and the SVG it becomes is within what the document and export store.
 */
function jpegPicture(bytes: Uint8Array): ImageObjectData | { reason: string } {
  const jpeg = readKeepableJpeg(bytes);
  if (!jpeg) return { reason: "its JPEG data cannot be shown (it is damaged, cut short or not a complete JPEG)" };
  if (!firstScanHasData(jpeg.bytes)) return { reason: "its JPEG data cannot be shown (its first scan holds no image data)" };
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
    return { reason: `its JPEG data is over the ${maxChars / (1024 * 1024)} MB limit for a JPEG picture as ChemDraft stores it` };
  }
  const svg = jpegPictureSvg(base64(jpeg.bytes), frame.width, frame.height, jpeg.orientation);
  const validated = validateSvgImage(svg);
  if (validated.error || !validated.info) return { reason: `its JPEG data cannot be shown (${pictureErrorText(validated.error ?? "its picture is incomplete")})` };
  const info = validated.info;
  return {
    // The SVG is ASCII (markup and base64), so it is its own UTF-8 and btoa takes it whole.
    mimeType: "image/svg+xml", dataBase64: btoa(svg), pixelWidth: info.pixelWidth, pixelHeight: info.pixelHeight,
    ...(info.pixelsPerMeter ? { pixelsPerMeter: info.pixelsPerMeter } : {})
  };
}

/**
 * Whether the entropy-coded data after the first scan header is not empty: the byte after the header
 * is data, not the marker that ends the scan (an end-of-image marker straight after it, say). Runs on
 * a JPEG `readKeepableJpeg` accepted, so every segment before the first scan lies inside it.
 */
function firstScanHasData(bytes: Uint8Array): boolean {
  let offset = 2;
  while (offset + 1 < bytes.length) {
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset + 2 >= bytes.length) return false;
    const marker = bytes[offset]!;
    // TEM and restart markers have no length (the reader passes over them before the first scan too).
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 1;
      continue;
    }
    const end = offset + 1 + ((bytes[offset + 1]! << 8) | bytes[offset + 2]!);
    if (marker === 0xda) {
      if (end >= bytes.length) return false;
      return bytes[end] !== 0xff || bytes[end + 1] === 0x00;
    }
    offset = end;
  }
  return false;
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

/** Padded standard base64 (what `ImageObjectData.dataBase64` holds), in chunks: btoa over spread bytes hits argument limits. */
function base64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  }
  return btoa(chunks.join(""));
}

/** A chem-core picture error without its "Couldn't paste the picture: " lead and its final period. */
function pictureErrorText(error: string): string {
  return error.replace(/^Couldn't paste the picture: /, "").replace(/\.$/, "");
}

function formatSide(value: number): string {
  return Number(value.toPrecision(3)).toString();
}

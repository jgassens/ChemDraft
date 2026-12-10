/**
 * The pixels a picture's own data decodes to, read from the data's headers without decoding pixels.
 *
 * A picture's stored `pixelWidth` × `pixelHeight` can understate what the webview decodes: the stored
 * size and the data's header are checked apart when a document is read, and the picture builder takes
 * size overrides. The webview decodes the data at its header's size whatever the stored size says, so
 * the display memory limit (`pictureDisplayBudget.ts`) charges the larger of the two.
 *
 * - A PNG: its IHDR chunk. A JPEG (or GIF, WebP) found in the data: its frame header.
 * - An SVG picture: the larger of its drawing area and the rasters it embeds. The drawing area is the
 *   root's width × height in CSS pixels, read as the importer reads it (`readSvgInfo`: px, unitless,
 *   pt, in, cm, mm; a percentage or missing value from the viewBox). The rasters are the base64
 *   bitmaps its rendered `<image>` elements draw, found as the SVG picture sanitizer finds them
 *   (`svgPictureEmbeddedRasters`), a kept JPEG's included; each use is counted, as each may be decoded.
 *
 * Each picture's data is read once. The answer is kept against the data's content (its type, length
 * and a hash of its text), not against the object holding it, so an edit that rebuilds the picture
 * object without changing its data (a nudge, a resize) reads nothing again. The hash is itself kept
 * against the object holding the data, so planning on every render costs a lookup. Undefined when
 * nothing can be read (damaged or unknown data): such a picture is charged by its stored size alone.
 */
import { decodeBase64Bytes } from "./imageBytes";
import { readGifHeaderSize, readPngHeaderSize, readSvgInfo, readWebpHeaderSize, type RasterHeaderSize } from "./imageInfo";
import { readJpegFrameSize } from "./jpegStructure";
import type { ImageObjectData } from "./schemas";
import { svgPictureEmbeddedRasters } from "./svgPictureEmbeddedRasters";

/** Bytes decoded first when looking for a header; a JPEG frame after large metadata reads the whole file. */
const HEADER_PREFIX_BYTES = 64 * 1024;
/** Content answers kept; the oldest goes first past this. Each entry is a short key and a number. */
const MAX_CACHED_CONTENTS = 4096;

type PictureData = Pick<ImageObjectData, "mimeType" | "dataBase64">;

/** Per object holding picture data: the data it was read with, its content key and the answer. */
const byHolder = new WeakMap<object, { mimeType: string; dataBase64: string; key: string; pixels: number | undefined }>();
/** Per data content (`contentKey`): the answer. Insertion order is age; a hit is moved to the end. */
const byContent = new Map<string, number | undefined>();

/** The pixel count the picture's data decodes to (width × height; for an SVG, see above), cached by the data's content. */
export function pictureIntrinsicPixelCount(image: PictureData): number | undefined {
  const held = byHolder.get(image);
  if (held && held.dataBase64 === image.dataBase64 && held.mimeType === image.mimeType) return held.pixels;
  if (typeof image.dataBase64 !== "string") return readIntrinsicPixelCount(image);
  const key = contentKey(image.mimeType, image.dataBase64);
  let pixels: number | undefined;
  if (byContent.has(key)) {
    pixels = byContent.get(key);
    byContent.delete(key);
  } else {
    pixels = readIntrinsicPixelCount(image);
    if (byContent.size >= MAX_CACHED_CONTENTS) byContent.delete(byContent.keys().next().value!);
  }
  byContent.set(key, pixels);
  byHolder.set(image, { mimeType: image.mimeType, dataBase64: image.dataBase64, key, pixels });
  return pixels;
}

/** The data's type, length and two independent 32-bit hashes of its text: equal only for equal data, in practice. */
function contentKey(mimeType: string, data: string): string {
  let first = 0x811c9dc5;
  let second = 0x9747b28c;
  for (let index = 0; index < data.length; index += 1) {
    const code = data.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x5bd1e995);
    second ^= second >>> 15;
  }
  return `${mimeType}:${data.length}:${(first >>> 0).toString(36)}:${(second >>> 0).toString(36)}`;
}

function readIntrinsicPixelCount(image: PictureData): number | undefined {
  if (typeof image.dataBase64 !== "string") return undefined;
  const raster = rasterSizeFromBase64(image.dataBase64);
  if (raster) return raster.width * raster.height;
  if (image.mimeType !== "image/svg+xml") return undefined;
  const bytes = decodeBase64OrUndefined(image.dataBase64);
  if (!bytes) return undefined;
  return svgPixelCount(new TextDecoder().decode(bytes));
}

/**
 * An SVG source's decoded size: the larger of its root's drawing area and the sum of the pixel counts
 * of the rasters its rendered `<image>` elements embed. Undefined when neither can be read.
 */
function svgPixelCount(source: string): number | undefined {
  const root = readSvgInfo(source);
  const area = root ? root.pixelWidth * root.pixelHeight : undefined;
  let rasters: number | undefined;
  for (const raster of svgPictureEmbeddedRasters(source)) {
    const size = rasterSizeFromBase64(raster.base64.replace(/[\t\n\f\r ]+/g, ""));
    if (size) rasters = (rasters ?? 0) + size.width * size.height;
  }
  if (area === undefined) return rasters;
  return rasters === undefined ? area : Math.max(area, rasters);
}

/** A PNG, JPEG, GIF or WebP size from base64 data, decoding only a prefix where the header lies in it. */
function rasterSizeFromBase64(base64: string): RasterHeaderSize | undefined {
  const prefixLength = Math.ceil(HEADER_PREFIX_BYTES / 3) * 4;
  const prefix = decodeBase64OrUndefined(base64.length > prefixLength ? base64.slice(0, prefixLength) : base64);
  if (!prefix) return undefined;
  const size = rasterHeaderSize(prefix);
  if (size || base64.length <= prefixLength) return size;
  // A JPEG's frame or a GIF's first image can lie past large metadata: read the whole file.
  const isJpeg = prefix[0] === 0xff && prefix[1] === 0xd8;
  const isGif = prefix[0] === 0x47 && prefix[1] === 0x49 && prefix[2] === 0x46;
  if (!isJpeg && !isGif) return undefined;
  const whole = decodeBase64OrUndefined(base64);
  return whole ? rasterHeaderSize(whole) : undefined;
}

function rasterHeaderSize(bytes: Uint8Array): RasterHeaderSize | undefined {
  return readPngHeaderSize(bytes) ?? readJpegFrameSize(bytes) ?? readGifHeaderSize(bytes) ?? readWebpHeaderSize(bytes);
}

function decodeBase64OrUndefined(base64: string): Uint8Array | undefined {
  try {
    return decodeBase64Bytes(base64);
  } catch {
    return undefined;
  }
}

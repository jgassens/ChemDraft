/**
 * The pixels a picture's own data decodes to, read from the data's headers without decoding pixels.
 *
 * A picture's stored `pixelWidth` × `pixelHeight` can understate what the webview decodes: the stored
 * size and the data's header are checked apart when a document is read, and the picture builder takes
 * size overrides. The webview decodes the data at its header's size whatever the stored size says, so
 * the display memory limit (`pictureDisplayBudget.ts`) charges the larger of the two.
 *
 * - A PNG: its IHDR chunk. A JPEG (or GIF, WebP) found in the data: its frame header.
 * - An SVG picture: the rasters embedded in it (`data:image/…;base64,` URLs, a kept JPEG's included),
 *   each one counted, as every use may be decoded. The SVG's own vector drawing is rasterised at the
 *   size it is shown at and is charged by the stored size, as before.
 *
 * Each picture data object is read once: the answer is kept in a `WeakMap` against the
 * `ImageObjectData` object (and checked against its `dataBase64`), so planning on every render costs
 * a lookup. Undefined when no header can be read (damaged or unknown data, an SVG with no embedded
 * raster): such a picture is charged by its stored size alone.
 */
import { decodeBase64Bytes } from "./imageBytes";
import { readGifHeaderSize, readPngHeaderSize, readWebpHeaderSize, type RasterHeaderSize } from "./imageInfo";
import { readJpegFrameSize } from "./jpegStructure";
import type { ImageObjectData } from "./schemas";

/** Bytes decoded first when looking for a header; a JPEG frame after large metadata reads the whole file. */
const HEADER_PREFIX_BYTES = 64 * 1024;

const cache = new WeakMap<object, { dataBase64: string; pixels: number | undefined }>();

/** The pixel count the picture's data decodes to (width × height, summed over an SVG's rasters), cached per picture data. */
export function pictureIntrinsicPixelCount(image: Pick<ImageObjectData, "mimeType" | "dataBase64">): number | undefined {
  const known = cache.get(image);
  if (known && known.dataBase64 === image.dataBase64) return known.pixels;
  const pixels = readIntrinsicPixelCount(image);
  cache.set(image, { dataBase64: image.dataBase64, pixels });
  return pixels;
}

function readIntrinsicPixelCount(image: Pick<ImageObjectData, "mimeType" | "dataBase64">): number | undefined {
  if (typeof image.dataBase64 !== "string") return undefined;
  const raster = rasterSizeFromBase64(image.dataBase64);
  if (raster) return raster.width * raster.height;
  if (image.mimeType !== "image/svg+xml") return undefined;
  const bytes = decodeBase64OrUndefined(image.dataBase64);
  if (!bytes) return undefined;
  return embeddedRasterPixelCount(new TextDecoder().decode(bytes));
}

/** The sum of the pixel counts of the rasters an SVG source embeds as base64 data URLs, or undefined when it embeds none whose size can be read. */
function embeddedRasterPixelCount(source: string): number | undefined {
  let total: number | undefined;
  for (const match of source.matchAll(/data:image\/[A-Za-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)/g)) {
    const size = rasterSizeFromBase64(match[1]!.replace(/\s+/g, ""));
    if (size) total = (total ?? 0) + size.width * size.height;
  }
  return total;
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

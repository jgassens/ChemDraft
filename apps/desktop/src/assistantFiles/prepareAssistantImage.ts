/**
 * A picture for the Assistant: decoded, turned upright, scaled so its longest side is at most
 * `ASSISTANT_IMAGE_MAX_SIDE` (never enlarged) and encoded again, which also drops location and camera
 * data. Line art and anything with transparency become PNG; photographs become JPEG. Scaling a
 * drawing keeps lines one pixel wide visible (`downscalePixels`).
 */

import { readJpegStructure } from "@chemdraft/chem-core";
import { pictureSizeLimitError, readRasterHeaderSize, sniffBinaryImageFormat, type SniffedImageFormat } from "@chemdraft/export-engine";
import { EventLoopTurns, pngImageDataError } from "../imageDrop/pngIntegrity";
import { bytesToBase64 } from "../imageDrop/prepareDroppedImage";
import { encodeWithDownscale, scaledToSide, untilAborted, type DecodeOptions } from "../imageDrop/rasterDecode";
import type { AssistantDecodableType, AssistantImageDecoders, AssistantImageEncoding } from "./assistantImageDecoders";
import {
  ASSISTANT_IMAGE_MAX_SIDE, ASSISTANT_THUMBNAIL_MAX_SIDE, MAX_ASSISTANT_IMAGE_BYTES, type PrepareAssistantFileResult
} from "./assistantFileTypes";
import {
  classifyLineArt, downscalePixels, hasTransparency, orientPixels, type DownscaleOptions, type ImageOrientation, type RgbaPixels
} from "./pixels";
import { decodeTiff } from "./tiffDecode";

export const ASSISTANT_JPEG_QUALITY = 0.9;
const THUMBNAIL_JPEG_QUALITY = 0.8;

const DECODABLE: Partial<Record<SniffedImageFormat, AssistantDecodableType>> = {
  png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp"
};

const UNREADABLE_LABEL: Partial<Record<SniffedImageFormat, string>> = {
  heic: "a HEIC picture", avif: "an AVIF picture", ico: "an icon file", svgz: "a compressed SVG file"
};

const refuse = (message: string): PrepareAssistantFileResult => ({ ok: false, message });

/** BMP width and height from its info header; height is negative for a top-down picture. */
function bmpHeaderSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 26) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = view.getUint32(14, true);
  if (headerSize === 12) return { width: view.getUint16(18, true), height: view.getUint16(20, true) };
  const width = view.getInt32(18, true);
  const height = Math.abs(view.getInt32(22, true));
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function sizeRefusal(name: string, limit: string): PrepareAssistantFileResult {
  return refuse(`${name} can't be added: ${limit.replace(/\.$/, "")}. Save a smaller copy and add it again.`);
}

/** Bytes the encoder returned, checked to be the format asked for. */
async function encodeChecked(
  decoders: AssistantImageDecoders, pixels: RgbaPixels, encoding: AssistantImageEncoding, options: DecodeOptions
): Promise<Uint8Array | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await untilAborted(decoders.encode(pixels, encoding, options), options.signal);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return undefined;
  }
  const format = sniffBinaryImageFormat(bytes);
  return format === (encoding.type === "image/png" ? "png" : "jpeg") ? bytes : undefined;
}

/** Decoded pixels, upright; or the refusal. */
async function decodePicture(
  name: string, bytes: Uint8Array, decoders: AssistantImageDecoders, options: DecodeOptions, turns: EventLoopTurns
): Promise<RgbaPixels | PrepareAssistantFileResult> {
  const format = sniffBinaryImageFormat(bytes);
  const damaged = refuse(`${name} couldn't be read as a picture; it may be damaged. Open it and save it again as PNG or JPEG.`);
  if (format === "tiff") {
    const tiff = await decodeTiff(bytes, options.signal);
    if (tiff.ok) return orientPixels(tiff.pixels, tiff.orientation, turns);
    switch (tiff.failure) {
      case "pages": return refuse(`${name} has ${tiff.detail} pages, and only single pictures can be added. Save the page you need as PNG, or the whole file as PDF.`);
      case "unsupported": return refuse(`${name} is a kind of TIFF that can't be read (${tiff.detail}). Save it as PNG or JPEG and add it again.`);
      case "size": return sizeRefusal(name, tiff.detail ?? "it is too large");
      default: return damaged;
    }
  }
  const mediaType = format && DECODABLE[format];
  if (!format || !mediaType) {
    const label = format && UNREADABLE_LABEL[format];
    return refuse(label
      ? `${name} is ${label}, which can't be added. Save it as PNG or JPEG and add it again.`
      : `${name} isn't a picture that can be read. Save it as PNG or JPEG and add it again.`);
  }
  const header = format === "bmp" ? bmpHeaderSize(bytes) : readRasterHeaderSize(format as "png" | "jpeg" | "gif" | "webp", bytes);
  if (!header) return damaged;
  const headerLimit = pictureSizeLimitError(header.width, header.height);
  if (headerLimit) return sizeRefusal(name, headerLimit);
  let source = bytes;
  let orientation: ImageOrientation = 1;
  // A webview draws a damaged picture blank, black or grey in part rather than refusing it.
  if (format === "png" && await pngImageDataError(bytes, options)) return damaged;
  if (format === "jpeg") {
    // Without its metadata, so the decoder cannot turn it; the orientation is applied below.
    const jpeg = readJpegStructure(bytes);
    if (!jpeg?.complete) return damaged;
    source = jpeg.bytes;
    orientation = jpeg.orientation;
  }
  let pixels: RgbaPixels;
  try {
    pixels = await untilAborted(decoders.decode(source, mediaType, options), options.signal);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return damaged;
  }
  if (!(pixels.width > 0 && pixels.height > 0) || pixels.data.length !== pixels.width * pixels.height * 4) return damaged;
  const decodedLimit = pictureSizeLimitError(pixels.width, pixels.height);
  if (decodedLimit) return sizeRefusal(name, decodedLimit);
  return orientPixels(pixels, orientation, turns);
}

/** The encoder gave nothing, or not the format asked for. */
class ConversionError extends Error {}

export async function prepareAssistantImage(
  name: string, bytes: Uint8Array, decoders: AssistantImageDecoders, options: DecodeOptions = {}
): Promise<PrepareAssistantFileResult> {
  const turns = new EventLoopTurns(options.signal);
  try {
    return await convert(name, bytes, decoders, options, turns);
  } finally {
    turns.close();
  }
}

async function convert(
  name: string, bytes: Uint8Array, decoders: AssistantImageDecoders, options: DecodeOptions, turns: EventLoopTurns
): Promise<PrepareAssistantFileResult> {
  const decoded = await decodePicture(name, bytes, decoders, options, turns);
  if ("ok" in decoded) return decoded;
  const { signal } = options;
  const transparent = await hasTransparency(decoded, turns);
  const art = classifyLineArt(decoded);
  const scaling: DownscaleOptions = { turns, ...(art.lineArt ? { keepThinLines: { lightBackground: art.lightBackground } } : {}) };
  const encodings: AssistantImageEncoding[] = [
    ...(transparent || art.lineArt ? [{ type: "image/png" } as const] : []),
    // A drawing whose PNG is too large is kept at its size as JPEG before it is made smaller.
    ...(transparent ? [] : [{ type: "image/jpeg", quality: ASSISTANT_JPEG_QUALITY } as const])
  ];
  // The picture and encoding of the last attempt, which is the one that fits.
  let chosen: { pixels: RgbaPixels; encoding: AssistantImageEncoding } | undefined;
  let encoded: Uint8Array;
  try {
    ({ png: encoded } = await encodeWithDownscale(decoded, MAX_ASSISTANT_IMAGE_BYTES, async (width, height) => {
      const pixels = await downscalePixels(decoded, width, height, scaling);
      let attempt: Uint8Array | undefined;
      for (const encoding of encodings) {
        attempt = await encodeChecked(decoders, pixels, encoding, options);
        if (attempt === undefined) throw new ConversionError();
        chosen = { pixels, encoding };
        if (attempt.length <= MAX_ASSISTANT_IMAGE_BYTES) break;
      }
      return attempt;
    }, signal, ASSISTANT_IMAGE_MAX_SIDE));
  } catch (error) {
    if (signal?.aborted) throw error;
    return refuse(error instanceof ConversionError
      ? `${name} couldn't be converted for the assistant. Save it as PNG or JPEG and add it again.`
      : `${name} couldn't be made small enough to send. Save a smaller copy and add it again.`);
  }
  const { pixels, encoding } = chosen!;
  const thumbnail = await thumbnailOf(pixels, encoding, scaling, decoders, options);
  return {
    ok: true,
    file: {
      name, kind: "image", byteSize: encoded.length,
      ...(thumbnail ? { thumbnail } : {}),
      payload: { kind: "image", mediaType: encoding.type, data: bytesToBase64(encoded) }
    }
  };
}

async function thumbnailOf(
  pixels: RgbaPixels, encoding: AssistantImageEncoding, scaling: DownscaleOptions, decoders: AssistantImageDecoders, options: DecodeOptions
): Promise<string | undefined> {
  const size = scaledToSide(pixels, ASSISTANT_THUMBNAIL_MAX_SIDE);
  const small = await downscalePixels(pixels, size.width, size.height, scaling);
  const thumbnailEncoding: AssistantImageEncoding = encoding.type === "image/png" ? encoding : { type: "image/jpeg", quality: THUMBNAIL_JPEG_QUALITY };
  const bytes = await encodeChecked(decoders, small, thumbnailEncoding, options);
  return bytes ? `data:${thumbnailEncoding.type};base64,${bytesToBase64(bytes)}` : undefined;
}

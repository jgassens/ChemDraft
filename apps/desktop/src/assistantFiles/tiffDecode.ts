/**
 * Baseline TIFF read here rather than by the webview, which cannot decode TIFF on Windows or Linux.
 * One page; strips or tiles; uncompressed, PackBits, LZW or Deflate, with or without the horizontal
 * predictor; bilevel, greyscale, palette and RGB, 1 to 16 bits, with an alpha channel. Anything else
 * (fax or JPEG compression, CMYK, floating point, separate planes) is refused by name. Every offset
 * and length is checked against the file before it is used. Only the tags used here are read, and the
 * entries, values, samples per pixel and segment sizes are capped. Segments are unpacked one at a
 * time through one buffer into the picture, with turns for the event loop.
 */

import { MAX_IMAGE_DECODED_BYTES } from "@chemdraft/chem-core";
import { pictureSizeLimitError } from "@chemdraft/export-engine";
import { EventLoopTurns } from "../imageDrop/pngIntegrity";
import { inflateChunks, ZipError } from "./boundedZip";
import type { ImageOrientation, RgbaPixels } from "./pixels";

export type TiffResult =
  | { ok: true; pixels: RgbaPixels; orientation: ImageOrientation }
  | { ok: false; failure: "damaged" | "pages" | "unsupported" | "size"; detail?: string };

class TiffError extends Error {
  constructor(readonly result: Extract<TiffResult, { ok: false }>) {
    super(result.failure);
  }
}

const damaged = (): never => { throw new TiffError({ ok: false, failure: "damaged" }); };
const unsupported = (detail: string): never => { throw new TiffError({ ok: false, failure: "unsupported", detail }); };

/** IFDs followed, at most, while counting pages. */
const MAX_IFDS = 64;
/** Entries one IFD may list; scanners and editors write a few dozen. */
const MAX_IFD_ENTRIES = 512;
/** Values one tag may hold (strip or tile lists, a colour map), and all the tags read from an IFD. */
const MAX_TAG_VALUES = 1 << 16;
const MAX_IFD_VALUES = 1 << 18;
const MAX_SAMPLES_PER_PIXEL = 8;
/** One strip or tile, unpacked; all of them together, padding included, may take twice this. */
const MAX_SEGMENT_BYTES = MAX_IMAGE_DECODED_BYTES;
/** Unpacked bytes between looks at the clock. */
const BYTES_PER_CLOCK = 1 << 18;

/** The tags this reader uses; no other tag's values are read. */
const USED_TAGS = new Set([254, 256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 284, 317, 320, 322, 323, 324, 325, 338, 339]);
/** What counting pages needs from the other IFDs. */
const PAGE_TAGS = new Set([254]);

interface Ifd {
  values: Map<number, number[]>;
  next: number;
}

class TiffReader {
  readonly little: boolean;

  constructor(readonly bytes: Uint8Array) {
    if (bytes.length < 8) damaged();
    this.little = bytes[0] === 0x49;
    if (this.u16(2) === 43) unsupported("BigTIFF");
    if (this.u16(2) !== 42) damaged();
  }

  u16(at: number): number {
    if (at + 2 > this.bytes.length) damaged();
    const [a, b] = [this.bytes[at]!, this.bytes[at + 1]!];
    return this.little ? a | (b << 8) : (a << 8) | b;
  }

  u32(at: number): number {
    return this.little ? this.u16(at) + this.u16(at + 2) * 0x10000 : this.u16(at) * 0x10000 + this.u16(at + 2);
  }

  ifd(at: number, wanted: ReadonlySet<number>): Ifd {
    const count = this.u16(at);
    if (count > MAX_IFD_ENTRIES) unsupported(`more than ${MAX_IFD_ENTRIES} tags`);
    const values = new Map<number, number[]>();
    let total = 0;
    for (let entry = 0; entry < count; entry += 1) {
      const base = at + 2 + entry * 12;
      const tag = this.u16(base);
      if (!wanted.has(tag) || values.has(tag)) continue;
      const type = this.u16(base + 2);
      const n = this.u32(base + 4);
      const size = type === 3 ? 2 : type === 4 ? 4 : type === 1 || type === 2 || type === 7 ? 1 : 0;
      if (size === 0) continue;
      total += n;
      if (n > MAX_TAG_VALUES || total > MAX_IFD_VALUES) unsupported("too many strips or tag values");
      const inline = size * n <= 4;
      const start = inline ? base + 8 : this.u32(base + 8);
      if (start + size * n > this.bytes.length) damaged();
      const list: number[] = [];
      for (let index = 0; index < n; index += 1) {
        const at2 = start + index * size;
        list.push(size === 1 ? this.bytes[at2]! : size === 2 ? this.u16(at2) : this.u32(at2));
      }
      values.set(tag, list);
    }
    return { values, next: this.u32(at + 2 + count * 12) };
  }
}

/** The number of full-resolution pages: reduced-resolution images (thumbnails) are not pages. */
function pageCount(reader: TiffReader, first: Ifd): number {
  let pages = 0;
  const seen = new Set<number>();
  let ifd: Ifd | undefined = first;
  for (let step = 0; ifd && step < MAX_IFDS; step += 1) {
    if (((ifd.values.get(254)?.[0] ?? 0) & 1) === 0) pages += 1;
    if (ifd.next === 0 || seen.has(ifd.next)) break;
    seen.add(ifd.next);
    ifd = reader.ifd(ifd.next, PAGE_TAGS);
  }
  return pages;
}

/** Fills `out` from PackBits `input`. */
async function packBits(input: Uint8Array, out: Uint8Array, turns: EventLoopTurns): Promise<void> {
  const size = out.length;
  let at = 0;
  let o = 0;
  for (let mark = BYTES_PER_CLOCK; o < size && at < input.length;) {
    if (at + o >= mark) {
      mark = at + o + BYTES_PER_CLOCK;
      if (turns.due()) await turns.pause();
    }
    const n = (input[at++]! << 24) >> 24;
    if (n >= 0) {
      const count = Math.min(n + 1, size - o, input.length - at);
      out.set(input.subarray(at, at + count), o);
      at += n + 1;
      o += count;
    } else if (n !== -128) {
      const count = Math.min(1 - n, size - o);
      out.fill(input[at++] ?? 0, o, o + count);
      o += count;
    }
  }
  if (o < size) damaged();
}

/** TIFF LZW: MSB-first codes of 9 to 12 bits, widening one code early. */
async function lzw(input: Uint8Array, out: Uint8Array, turns: EventLoopTurns): Promise<void> {
  const size = out.length;
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const lengths = new Int32Array(4096);
  for (let code = 0; code < 256; code += 1) {
    suffix[code] = code;
    lengths[code] = 1;
    prefix[code] = -1;
  }
  let next = 258;
  let width = 9;
  let previous = -1;
  let bitPos = 0;
  let o = 0;
  const totalBits = input.length * 8;
  const write = (code: number): number => {
    const length = lengths[code]!;
    let at = o + length - 1;
    let first = 0;
    for (let walk = code; walk >= 0; walk = prefix[walk]!) {
      if (at < size) out[at] = suffix[walk]!;
      first = suffix[walk]!;
      at -= 1;
    }
    o += length;
    return first;
  };
  for (let mark = BYTES_PER_CLOCK; o < size && bitPos + width <= totalBits;) {
    if ((bitPos >> 3) + o >= mark) {
      mark = (bitPos >> 3) + o + BYTES_PER_CLOCK;
      if (turns.due()) await turns.pause();
    }
    let code = 0;
    for (let bit = 0; bit < width; bit += 1, bitPos += 1) {
      code = (code << 1) | ((input[bitPos >> 3]! >> (7 - (bitPos & 7))) & 1);
    }
    if (code === 257) break;
    if (code === 256) {
      next = 258;
      width = 9;
      previous = -1;
      continue;
    }
    if (previous < 0) {
      if (code > 255) damaged();
      write(code);
      previous = code;
      continue;
    }
    let first: number;
    if (code < next) {
      first = write(code);
      if (next < 4096) {
        prefix[next] = previous;
        suffix[next] = first;
        lengths[next] = lengths[previous]! + 1;
        next += 1;
      }
    } else if (code === next && next < 4096) {
      // The code being defined: the previous string plus its own first byte.
      let walk = previous;
      while (prefix[walk]! >= 0) walk = prefix[walk]!;
      first = suffix[walk]!;
      prefix[next] = previous;
      suffix[next] = first;
      lengths[next] = lengths[previous]! + 1;
      next += 1;
      write(code);
    } else {
      damaged();
    }
    previous = code;
    if (next + 1 >= 1 << width && width < 12) width += 1;
  }
  if (o < size) damaged();
}

/** Fills `out` from zlib `input`, which may unpack to a little more than `most` bytes, not far more. */
async function deflate(input: Uint8Array, out: Uint8Array, most: number, turns: EventLoopTurns): Promise<void> {
  let at = 0;
  let total = 0;
  try {
    await inflateChunks(input, "zlib", chunk => {
      total += chunk.length;
      if (total > most + 65536) damaged();
      const part = chunk.subarray(0, out.length - at);
      out.set(part, at);
      at += part.length;
    }, turns);
  } catch (error) {
    if (error instanceof ZipError) damaged();
    throw error;
  }
  if (at < out.length) damaged();
}

export async function decodeTiff(bytes: Uint8Array, signal?: AbortSignal): Promise<TiffResult> {
  const turns = new EventLoopTurns(signal);
  try {
    await turns.pause();
    return await decode(bytes, turns);
  } catch (error) {
    if (error instanceof TiffError) return error.result;
    throw error;
  } finally {
    turns.close();
  }
}

async function decode(bytes: Uint8Array, turns: EventLoopTurns): Promise<TiffResult> {
  const reader = new TiffReader(bytes);
  const ifd = reader.ifd(reader.u32(4), USED_TAGS);
  const pages = pageCount(reader, ifd);
  if (pages > 1) return { ok: false, failure: "pages", detail: String(pages) };
  const tag = (id: number, fallback?: number) => ifd.values.get(id)?.[0] ?? fallback;
  const width = tag(256) ?? damaged();
  const height = tag(257) ?? damaged();
  if (!(width > 0 && height > 0)) damaged();
  const limit = pictureSizeLimitError(width, height);
  if (limit) return { ok: false, failure: "size", detail: limit };
  const compression = tag(259, 1)!;
  const photometric = tag(262) ?? damaged();
  const spp = tag(277, 1)!;
  const bitsList = ifd.values.get(258) ?? [1];
  const bps = bitsList[0]!;
  const predictor = tag(317, 1)!;
  if (![1, 5, 8, 32946, 32773].includes(compression)) unsupported(`compression ${compression}`);
  if ((tag(284, 1)) !== 1 && spp > 1) unsupported("separate planes");
  if ((tag(339, 1)) !== 1) unsupported("floating-point or signed samples");
  if (tag(266, 1) !== 1) unsupported("reversed bit order");
  if (spp > MAX_SAMPLES_PER_PIXEL) unsupported(`${spp} samples per pixel`);
  if (bitsList.some(bits => bits !== bps) || ![1, 2, 4, 8, 16].includes(bps)) unsupported(`${bps}-bit samples`);
  if (predictor !== 1 && !(predictor === 2 && bps >= 8)) unsupported(`predictor ${predictor}`);
  const colour = photometric === 2;
  if (![0, 1, 2, 3].includes(photometric)) unsupported(`photometric ${photometric}`);
  if (colour ? spp < 3 || bps < 8 : spp < 1) unsupported("its colour layout");
  const colourSamples = colour ? 3 : 1;
  const extra = ifd.values.get(338) ?? [];
  const alphaKind = spp > colourSamples ? extra[0] ?? 0 : 0;
  const hasAlpha = alphaKind === 1 || alphaKind === 2;
  const map = ifd.values.get(320);
  if (photometric === 3 && (!map || map.length < 3 * (1 << bps) || bps > 8)) damaged();

  const tiled = ifd.values.has(322);
  const segmentWidth = tiled ? tag(322) ?? damaged() : width;
  const segmentHeight = tiled ? tag(323) ?? damaged() : Math.min(height, tag(278, height)!);
  if (!(segmentWidth > 0 && segmentHeight > 0)) damaged();
  const segmentLimit = pictureSizeLimitError(segmentWidth, segmentHeight);
  if (segmentLimit) return { ok: false, failure: "size", detail: segmentLimit };
  const offsets = ifd.values.get(tiled ? 324 : 273) ?? damaged();
  const counts = ifd.values.get(tiled ? 325 : 279) ?? damaged();
  const across = Math.ceil(width / segmentWidth);
  const down = Math.ceil(height / segmentHeight);
  if (offsets.length < across * down || counts.length < offsets.length) damaged();

  const rowBytes = Math.ceil((segmentWidth * spp * bps) / 8);
  const segmentBytes = rowBytes * segmentHeight;
  if (segmentBytes > MAX_SEGMENT_BYTES || segmentBytes * across * down > 2 * MAX_SEGMENT_BYTES) {
    return { ok: false, failure: "size", detail: "its strips or tiles are too large" };
  }
  // Strips that point at the same data would be unpacked over and over.
  let packed = 0;
  for (let segment = 0; segment < across * down; segment += 1) packed += counts[segment]!;
  if (packed > bytes.length) unsupported("strips that share data");
  // One buffer for every segment that has to be unpacked or changed.
  const buffer = compression !== 1 || predictor === 2 ? new Uint8Array(segmentBytes) : undefined;
  const out = new Uint8ClampedArray(width * height * 4);
  const max = (1 << bps) - 1;
  const bytesPerSample = bps / 8;
  for (let segment = 0; segment < across * down; segment += 1) {
    const start = offsets[segment]!;
    const length = counts[segment]!;
    if (start + length > bytes.length) damaged();
    const input = bytes.subarray(start, start + length);
    const x0 = (segment % across) * segmentWidth;
    const y0 = Math.floor(segment / across) * segmentHeight;
    // A tile is whole; the last strip holds only the rows the picture has left.
    const rows = tiled ? segmentHeight : Math.min(segmentHeight, height - y0);
    const need = rowBytes * rows;
    let raw: Uint8Array;
    if (compression === 1) {
      if (input.length < need) damaged();
      if (buffer) buffer.set(input.subarray(0, need));
      raw = buffer ?? input;
    } else {
      raw = buffer!;
      const part = buffer!.subarray(0, need);
      if (compression === 32773) await packBits(input, part, turns);
      else if (compression === 5) await lzw(input, part, turns);
      else await deflate(input, part, segmentBytes, turns);
    }
    if (predictor === 2) {
      for (let row = 0; row < rows; row += 1) {
        if (turns.due()) await turns.pause();
        const base = row * rowBytes;
        if (bps === 8) {
          for (let index = spp; index < segmentWidth * spp; index += 1) raw[base + index] = (raw[base + index]! + raw[base + index - spp]!) & 255;
        } else {
          for (let index = spp; index < segmentWidth * spp; index += 1) {
            const at = base + index * 2;
            const before = at - spp * 2;
            const value = (reader.little ? raw[at]! | (raw[at + 1]! << 8) : (raw[at]! << 8) | raw[at + 1]!) +
              (reader.little ? raw[before]! | (raw[before + 1]! << 8) : (raw[before]! << 8) | raw[before + 1]!);
            raw[at] = reader.little ? value & 255 : (value >> 8) & 255;
            raw[at + 1] = reader.little ? (value >> 8) & 255 : value & 255;
          }
        }
      }
    }
    const sample = (row: number, index: number): number => {
      if (bps === 8) return raw[row * rowBytes + index]!;
      if (bps === 16) {
        const at = row * rowBytes + index * bytesPerSample;
        return reader.little ? raw[at + 1]! : raw[at]!;
      }
      const bit = index * bps;
      const byte = raw[row * rowBytes + (bit >> 3)]!;
      return (byte >> (8 - bps - (bit & 7))) & max;
    };
    for (let row = 0; row < rows && y0 + row < height; row += 1) {
      if (turns.due()) await turns.pause();
      for (let column = 0; column < segmentWidth && x0 + column < width; column += 1) {
        const to = ((y0 + row) * width + x0 + column) * 4;
        const first = column * spp;
        let r: number;
        let g: number;
        let b: number;
        if (photometric === 3) {
          const index = sample(row, first);
          const size = 1 << bps;
          r = map![index]! >> 8;
          g = map![size + index]! >> 8;
          b = map![2 * size + index]! >> 8;
        } else if (colour) {
          r = sample(row, first);
          g = sample(row, first + 1);
          b = sample(row, first + 2);
        } else {
          const value = sample(row, first);
          const scaled = bps >= 8 ? value : Math.round((value * 255) / max);
          r = g = b = photometric === 0 ? 255 - scaled : scaled;
        }
        let a = 255;
        if (hasAlpha) {
          a = sample(row, first + colourSamples);
          if (bps < 8) a = Math.round((a * 255) / max);
          if (alphaKind === 1 && a > 0 && a < 255) {
            r = Math.min(255, Math.round((r * 255) / a));
            g = Math.min(255, Math.round((g * 255) / a));
            b = Math.min(255, Math.round((b * 255) / a));
          }
        }
        out[to] = r;
        out[to + 1] = g;
        out[to + 2] = b;
        out[to + 3] = a;
      }
    }
  }
  const orientation = tag(274, 1)!;
  return {
    ok: true,
    pixels: { width, height, data: out },
    orientation: (orientation >= 1 && orientation <= 8 ? orientation : 1) as ImageOrientation
  };
}

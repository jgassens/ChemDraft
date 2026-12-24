/** Builders for the Assistant file tests: sources, stand-in decoders, small Word, zip and TIFF files. Tests only. */

import { strToU8, zipSync, zlibSync, type Zippable } from "fflate";
import type { DroppedImageSource } from "../imageDrop/dropHandler";
import { writeTestPng } from "../imageDrop/pngTestImages";
import { browserDroppedImageSource } from "../imageDrop/readDroppedFile";
import type { AssistantImageDecoders, AssistantImageEncoding } from "./assistantImageDecoders";
import type { RgbaPixels } from "./pixels";

export function fileSource(name: string, bytes: Uint8Array | string): DroppedImageSource {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return browserDroppedImageSource(new File([data as Uint8Array<ArrayBuffer>], name));
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export interface EncodeCall {
  width: number;
  height: number;
  encoding: AssistantImageEncoding;
  pixels: RgbaPixels;
}

export interface FakeDecoders extends AssistantImageDecoders {
  decoded: { bytes: Uint8Array; mediaType: string }[];
  encoded: EncodeCall[];
}

/** Decoding returns `pixels`; encoding returns the right signature padded to `encodedSize` bytes. */
export function fakeDecoders(
  pixels: RgbaPixels | ((bytes: Uint8Array) => RgbaPixels),
  encodedSize: (call: EncodeCall) => number = () => 100
): FakeDecoders {
  const decoders: FakeDecoders = {
    decoded: [],
    encoded: [],
    decode: async (bytes, mediaType) => {
      decoders.decoded.push({ bytes, mediaType });
      return typeof pixels === "function" ? pixels(bytes) : pixels;
    },
    encode: async (input, encoding) => {
      const call = { width: input.width, height: input.height, encoding, pixels: input };
      decoders.encoded.push(call);
      const out = new Uint8Array(Math.max(8, encodedSize(call)));
      out.set(encoding.type === "image/png" ? PNG_SIGNATURE : [0xff, 0xd8, 0xff]);
      return out;
    }
  };
  return decoders;
}

export function solidPixels(width: number, height: number, rgba: readonly [number, number, number, number]): RgbaPixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) data.set(rgba, index);
  return { width, height, data };
}

/** White, with a black line one pixel wide every `spacing` columns: a drawing. */
export function lineArtPixels(width: number, height: number, spacing = 10): RgbaPixels {
  const pixels = solidPixels(width, height, [255, 255, 255, 255]);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += spacing) pixels.data.set([0, 0, 0, 255], (y * width + x) * 4);
  }
  return pixels;
}

/** Seeded noise over every colour: a photograph, as far as the classifier can tell. */
export function photoPixels(width: number, height: number, alpha = 255): RgbaPixels {
  const data = new Uint8ClampedArray(width * height * 4);
  let state = 0x9e3779b9;
  for (let index = 0; index < data.length; index += 4) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    data[index] = state & 255;
    data[index + 1] = (state >>> 8) & 255;
    data[index + 2] = (state >>> 16) & 255;
    data[index + 3] = alpha;
  }
  return { width, height, data };
}

/** A whole PNG of one transparent colour. */
export function pngFile(width: number, height: number): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  return writeTestPng([
    { type: "IHDR", data: header },
    { type: "IDAT", data: zlibSync(new Uint8Array((width * 4 + 1) * height), { level: 1 }) },
    { type: "IEND", data: new Uint8Array() }
  ]);
}

/** A GIF's screen descriptor and its first image descriptor. */
export function gifHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set(strToU8("GIF89a"));
  bytes.set([width & 255, width >> 8, height & 255, height >> 8], 6);
  bytes.set([0x2c, 0, 0, 0, 0, width & 255, width >> 8, height & 255, height >> 8, 0], 13);
  return bytes;
}

export function bmpHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(64);
  const view = new DataView(bytes.buffer);
  bytes.set(strToU8("BM"));
  view.setUint32(2, 64, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, -height, true);
  return bytes;
}

export const W_NS = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"";

export function wordDocumentXml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<w:document ${W_NS}><w:body>${body}<w:sectPr><w:pgSz w:w="12240"/></w:sectPr></w:body></w:document>`;
}

const PACKAGE_RELS = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

/** A .docx: the main part, and footnotes, endnotes and styles when given. */
export function buildDocx(
  body: string, notes: { footnotes?: string; endnotes?: string; styles?: string } = {}, extra: Zippable = {}
): Uint8Array {
  const rels = [
    ...(notes.styles ? [`<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`] : []),
    ...(notes.footnotes ? [`<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>`] : []),
    ...(notes.endnotes ? [`<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="/word/endnotes.xml"/>`] : [])
  ];
  const files: Zippable = {
    "[Content_Types].xml": strToU8("<Types/>"),
    "_rels/.rels": strToU8(PACKAGE_RELS),
    "word/document.xml": strToU8(wordDocumentXml(body)),
    "word/_rels/document.xml.rels": strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`),
    ...(notes.footnotes ? { "word/footnotes.xml": strToU8(`<w:footnotes ${W_NS}>${notes.footnotes}</w:footnotes>`) } : {}),
    ...(notes.endnotes ? { "word/endnotes.xml": strToU8(`<w:endnotes ${W_NS}>${notes.endnotes}</w:endnotes>`) } : {}),
    ...(notes.styles ? { "word/styles.xml": strToU8(`<w:styles ${W_NS}>${notes.styles}</w:styles>`) } : {}),
    ...extra
  };
  return zipSync(files);
}

/** Every central-directory entry of a zip: its offset, for patching fields. */
export function centralEntries(zip: Uint8Array): { offset: number; name: string }[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (view.getUint32(end, true) !== 0x06054b50) end -= 1;
  const entries: { offset: number; name: string }[] = [];
  let offset = view.getUint32(end + 16, true);
  for (let index = 0; index < view.getUint16(end + 10, true); index += 1) {
    const nameLength = view.getUint16(offset + 28, true);
    entries.push({ offset, name: new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLength)) });
    offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }
  return entries;
}

/** A copy of `zip` with one entry's stated size, or flags, rewritten in the central directory. */
export function patchZipEntry(zip: Uint8Array, name: string, patch: { statedSize?: number; flags?: number }): Uint8Array {
  const copy = zip.slice();
  const view = new DataView(copy.buffer);
  const entry = centralEntries(copy).find(candidate => candidate.name === name);
  if (!entry) throw new Error(`no ${name}`);
  if (patch.statedSize !== undefined) view.setUint32(entry.offset + 24, patch.statedSize, true);
  if (patch.flags !== undefined) view.setUint16(entry.offset + 8, patch.flags, true);
  return copy;
}

/** An OLE compound file header, holding `streamName` as UTF-16 the way a directory entry does. */
export function compoundFile(streamName?: string): Uint8Array {
  const bytes = new Uint8Array(1024);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  if (streamName) Array.from(streamName).forEach((char, index) => { bytes[512 + index * 2] = char.charCodeAt(0); });
  return bytes;
}

export interface TiffOptions {
  width: number;
  height: number;
  /** Strip data, already compressed; one strip per entry. */
  strips: Uint8Array[];
  rowsPerStrip?: number;
  bitsPerSample?: number[];
  samplesPerPixel?: number;
  photometric: number;
  compression?: number;
  predictor?: number;
  orientation?: number;
  extraSamples?: number[];
  colorMap?: number[];
  /** Another page after this one. */
  secondPage?: boolean;
  bigEndian?: boolean;
}

/** A TIFF with one IFD (two with `secondPage`), its strips after the IFD. */
export function buildTiff(options: TiffOptions): Uint8Array {
  const little = !options.bigEndian;
  const entries: [number, number, number[]][] = [
    [256, 4, [options.width]], [257, 4, [options.height]],
    [258, 3, options.bitsPerSample ?? [8]], [259, 3, [options.compression ?? 1]], [262, 3, [options.photometric]],
    [273, 4, options.strips.map(() => 0)], [277, 3, [options.samplesPerPixel ?? 1]],
    [278, 4, [options.rowsPerStrip ?? options.height]], [279, 4, options.strips.map(strip => strip.length)],
    ...(options.orientation ? [[274, 3, [options.orientation]] as [number, number, number[]]] : []),
    ...(options.predictor ? [[317, 3, [options.predictor]] as [number, number, number[]]] : []),
    ...(options.colorMap ? [[320, 3, options.colorMap] as [number, number, number[]]] : []),
    ...(options.extraSamples ? [[338, 3, options.extraSamples] as [number, number, number[]]] : [])
  ];
  entries.sort((a, b) => a[0] - b[0]);
  const ifdSize = 2 + entries.length * 12 + 4;
  const valueSize = entries.reduce((sum, [, type, values]) => sum + ((type === 3 ? 2 : 4) * values.length > 4 ? (type === 3 ? 2 : 4) * values.length : 0), 0);
  const stripTotal = options.strips.reduce((sum, strip) => sum + strip.length, 0);
  const second = options.secondPage ? 2 + 12 + 4 : 0;
  const bytes = new Uint8Array(8 + ifdSize + valueSize + stripTotal + second + 16);
  const view = new DataView(bytes.buffer);
  bytes.set(little ? [0x49, 0x49] : [0x4d, 0x4d]);
  view.setUint16(2, 42, little);
  view.setUint32(4, 8, little);
  let valueAt = 8 + ifdSize;
  let stripAt = valueAt + valueSize;
  const stripOffsets = options.strips.map(strip => {
    const at = stripAt;
    bytes.set(strip, at);
    stripAt += strip.length;
    return at;
  });
  view.setUint16(8, entries.length, little);
  entries.forEach(([tag, type, values], index) => {
    const base = 10 + index * 12;
    const list = tag === 273 ? stripOffsets : values;
    view.setUint16(base, tag, little);
    view.setUint16(base + 2, type, little);
    view.setUint32(base + 4, list.length, little);
    const size = type === 3 ? 2 : 4;
    const write = (at: number, value: number) => size === 2 ? view.setUint16(at, value, little) : view.setUint32(at, value, little);
    if (size * list.length <= 4) list.forEach((value, i) => write(base + 8 + i * size, value));
    else {
      view.setUint32(base + 8, valueAt, little);
      list.forEach((value, i) => write(valueAt + i * size, value));
      valueAt += size * list.length;
    }
  });
  const nextAt = 10 + entries.length * 12;
  if (options.secondPage) {
    view.setUint32(nextAt, stripAt, little);
    view.setUint16(stripAt, 1, little);
    view.setUint16(stripAt + 2, 256, little);
    view.setUint16(stripAt + 4, 4, little);
    view.setUint32(stripAt + 6, 1, little);
    view.setUint32(stripAt + 10, 1, little);
  }
  return bytes;
}

/**
 * A little-endian TIFF from raw IFD entries `[tag, type, count, value or offset]`, followed by `data`,
 * which starts at offset 8. For layouts `buildTiff` does not write.
 */
export function rawTiff(entries: [number, number, number, number][], data: Uint8Array): Uint8Array {
  const ifdAt = 8 + data.length + (data.length % 2);
  const bytes = new Uint8Array(ifdAt + 2 + entries.length * 12 + 4);
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 42, 0]);
  view.setUint32(4, ifdAt, true);
  bytes.set(data, 8);
  view.setUint16(ifdAt, entries.length, true);
  entries.forEach(([tag, type, count, value], index) => {
    const base = ifdAt + 2 + index * 12;
    view.setUint16(base, tag, true);
    view.setUint16(base + 2, type, true);
    view.setUint32(base + 4, count, true);
    if (type === 3 && count === 1) view.setUint16(base + 8, value, true);
    else view.setUint32(base + 8, value, true);
  });
  return bytes;
}

/** TIFF LZW, as an encoder writes it: a clear code first, codes widening one entry early. */
export function lzwEncode(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  let width = 9;
  const emit = (code: number) => {
    buffer = (buffer << width) | code;
    bits += width;
    while (bits >= 8) {
      out.push((buffer >> (bits - 8)) & 255);
      bits -= 8;
    }
    buffer &= (1 << bits) - 1;
  };
  const table = new Map<string, number>();
  let next = 258;
  emit(256);
  let current = "";
  for (const byte of input) {
    const candidate = current ? `${current},${byte}` : String(byte);
    if (current === "" || table.has(candidate)) {
      current = candidate;
      continue;
    }
    emit(current.includes(",") ? table.get(current)! : Number(current));
    table.set(candidate, next);
    next += 1;
    if (next > (1 << width) - 1 && width < 12) width += 1;
    current = String(byte);
  }
  if (current) emit(current.includes(",") ? table.get(current)! : Number(current));
  emit(257);
  if (bits > 0) out.push((buffer << (8 - bits)) & 255);
  return new Uint8Array(out);
}

export function packBitsEncode(input: Uint8Array): Uint8Array {
  // Literal runs of at most 128 bytes: valid PackBits, if not the smallest.
  const out: number[] = [];
  for (let at = 0; at < input.length; at += 128) {
    const run = input.subarray(at, at + 128);
    out.push(run.length - 1, ...run);
  }
  return new Uint8Array(out);
}

export { zlibSync };

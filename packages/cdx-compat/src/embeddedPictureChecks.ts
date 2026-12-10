/**
 * Checks that the image data of a PNG or JPEG embedded in a CDX or CDXML file is whole before it is
 * shown as a picture (`embeddedPictures.ts`). An import cannot ask the webview's decoder, and a
 * decoder draws damaged data rather than refuse it (an invisible picture, or black rows), so these
 * read the data themselves. Pure: no DOM, nothing from apps/. Each returns why the data cannot be
 * shown (a clause that completes "its PNG/JPEG data cannot be shown (…)"), or undefined when it can.
 *
 * PNG: the same rules as the drop path's `apps/desktop/src/imageDrop/pngIntegrity.ts` — the chunk
 * order, the critical chunks' CRCs, an IHDR whose bit depth the colour type allows — and more: every
 * chunk type is four ASCII letters, no critical chunk (a type whose first letter is upper case) is
 * one PNG does not define, since a decoder must refuse what it cannot read there, and a PLTE chunk is
 * one the colour type allows (`paletteReason`). Then the image data is inflated once
 * (`inflateDeflateData`), without keeping it, to check that it is a whole zlib stream (header, deflate
 * data to its final block, then an Adler-32 that matches what it inflated to), that every row starts
 * with a filter byte of 0-4, and that it is the size IHDR implies (width, height, bit depth, colour
 * type and interlace), with no more than the 64 KiB of surplus some encoders write and the drop path
 * accepts. Inflating stops before it would produce more than that (`MAX_INFLATE_OVERSHOOT_BYTES`).
 * The stream's end is found by inflating it, not taken from the last four bytes of the data; bytes
 * after the Adler-32 are accepted, as libpng accepts them. `pngExpectedImageDataBytes` gives that size
 * from the header alone, so a caller can bound the work before any inflating, and an
 * `InflateAllowance` stops inflating at a given number of bytes. Pixel data is not decoded: an indexed
 * PNG whose pixels name a palette entry the PLTE chunk does not have is not detected.
 *
 * JPEG: over the segments release's reader walks (`readKeepableJpegSource`): one frame header whose
 * length matches its component count; quantization and Huffman table segments that parse whole, each
 * Huffman table's code counts ones a decoder can build (the codes fit their lengths, leaving the
 * all-ones code of each length unused, as JPEG requires) with DC values no larger than 15; every
 * scan header with a length that matches its component count, using only components the frame has,
 * each with its quantization table and (unless the frame is arithmetic-coded) the Huffman tables the
 * scan reads already defined; in a progressive frame, a DC scan (spectral selection starting at 0)
 * that ends there too, and an AC scan of exactly one component; and every frame component in some scan. The first scan's entropy-coded
 * data must hold at least as many bytes as its blocks need at the very least (`jpegFirstScanReason`).
 * JPEG scan data is not decoded: a JPEG whose compressed data is damaged may display partly.
 */

import type { JpegSegment } from "@chemdraft/chem-core";
import { inflateDeflateData, type InflateOutcome } from "./deflateData";

/** Some encoders write a little more image data than the picture uses; decoders, and the drop path, accept it. */
export const PNG_SURPLUS_IMAGE_DATA_BYTES = 64 * 1024;
/**
 * The most bytes inflating a PNG's image data may produce past its allowance (the size its IHDR gives
 * plus `PNG_SURPLUS_IMAGE_DATA_BYTES`, or what an `InflateAllowance` leaves, whichever is less): none.
 * `inflateDeflateData` checks the allowance before it writes each literal, each match (at most 258
 * bytes) and each stored block, and stops before the one that would pass it, so however the data is
 * split into IDAT chunks and however far it would inflate, it never produces more than the allowance.
 */
export const MAX_INFLATE_OVERSHOOT_BYTES = 0;

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
/** Bit depths each colour type allows (PNG specification, table 11.1). */
const BIT_DEPTHS: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Adam7: x start, y start, x step, y step. */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;

const TYPE_IHDR = 0x49484452;
const TYPE_PLTE = 0x504c5445;
const TYPE_IDAT = 0x49444154;
const TYPE_IEND = 0x49454e44;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

class BadFilter extends Error {}

/**
 * Why a PNG's image data cannot be drawn as it stands, or undefined when it is whole. Never throws.
 * With an `allowance`, inflating stops before it would pass `allowance.limit` bytes.
 */
export function pngImageDataReason(bytes: Uint8Array, allowance?: InflateAllowance): string | undefined {
  if (bytes.length < 8 || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return "it is not a PNG";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let header: { width: number; height: number; colourType: number; bitDepth: number; interlaced: boolean } | undefined;
  let palette = false;
  let inData = false;
  let afterData = false;
  const data: Uint8Array[] = [];
  for (let offset = 8; ;) {
    if (offset + 12 > bytes.length) return "its chunks are cut short before IEND";
    const length = view.getUint32(offset);
    if (length > bytes.length - offset - 12) return "a chunk runs past the end of the file";
    const type = view.getUint32(offset + 4);
    const body = offset + 8;
    const end = body + length;
    if (!bytes.subarray(offset + 4, offset + 8).every(isAsciiLetter)) return "a chunk's type is not four ASCII letters";
    const name = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const known = type === TYPE_IHDR || type === TYPE_PLTE || type === TYPE_IDAT || type === TYPE_IEND;
    // A critical chunk (bit 5 of its first letter clear: upper case) must be understood to draw the
    // picture, so a decoder refuses one it does not know; an unknown ancillary chunk is skipped.
    if (!known && !(bytes[offset + 4]! & 0x20)) return `its ${name} chunk is critical (its type starts with an upper-case letter) and PNG does not define it`;
    // Decoders ignore a bad CRC on an ancillary chunk, so only the critical ones are checked.
    if (known && crc32(bytes.subarray(offset + 4, end)) !== view.getUint32(end)) return `its ${name} chunk's CRC does not match its contents`;
    if ((offset === 8) !== (type === TYPE_IHDR)) return "IHDR is not its first chunk, or not its only one";
    if (type !== TYPE_IDAT && inData) { inData = false; afterData = true; }
    if (type === TYPE_IHDR) {
      if (length !== 13) return "its IHDR chunk is not 13 bytes long";
      const read = readIhdr(bytes, body);
      if (typeof read === "string") return read;
      header = read;
    } else if (type === TYPE_PLTE) {
      if (palette || inData || afterData) return "its PLTE chunk is repeated or comes after the image data";
      const paletteProblem = paletteReason(header!, length);
      if (paletteProblem) return paletteProblem;
      palette = true;
    } else if (type === TYPE_IDAT) {
      if (afterData) return "its IDAT chunks are not consecutive";
      inData = true;
      if (length) data.push(bytes.subarray(body, end));
    } else if (type === TYPE_IEND) {
      break;
    }
    offset = end + 4;
  }
  if (!header) return "it has no IHDR chunk";
  if (header.colourType === 3 && !palette) return "it is a palette PNG without a PLTE chunk";
  if (!data.length) return "it has no image data";
  const passes = imagePasses(header);
  return imageDataReason(data, passes, passesBytes(passes), allowance);
}

/**
 * Why a PLTE chunk of `length` bytes does not suit the colour type, or undefined (PNG specification,
 * section 11.2.3): a palette is 1 to 256 entries of 3 bytes; an indexed PNG's (colour type 3) has no
 * more entries than its bit depth can index; a greyscale PNG (0, 4) may have none; a truecolour PNG's
 * (2, 6) is optional, a suggested palette, but must still be whole.
 */
function paletteReason(header: PngHeader, length: number): string | undefined {
  const { colourType, bitDepth } = header;
  if (colourType === 0 || colourType === 4) return `its PLTE chunk is in a greyscale PNG (colour type ${colourType}), which has no palette`;
  if (length === 0 || length % 3 !== 0 || length > 3 * 256) return "its PLTE chunk is not a whole palette";
  if (colourType === 3 && length / 3 > 2 ** bitDepth) {
    return `its PLTE chunk has ${length / 3} entries, more than its ${bitDepth}-bit pixels can index (${2 ** bitDepth})`;
  }
  return undefined;
}

/** What a PNG's IHDR gives: the facts the size of its image data follows from. */
interface PngHeader {
  width: number;
  height: number;
  colourType: number;
  bitDepth: number;
  interlaced: boolean;
}

/** The 13-byte IHDR body at `body`, or why PNG does not allow it. */
function readIhdr(bytes: Uint8Array, body: number): PngHeader | string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(body);
  const height = view.getUint32(body + 4);
  const bitDepth = bytes[body + 8]!;
  const colourType = bytes[body + 9]!;
  if (!width || !height || width > 0x7fffffff || height > 0x7fffffff) return "its IHDR gives no valid width and height";
  if (!BIT_DEPTHS[colourType]) return `its IHDR gives colour type ${colourType}, which PNG does not have`;
  if (!BIT_DEPTHS[colourType]!.includes(bitDepth)) return `its IHDR gives bit depth ${bitDepth}, which colour type ${colourType} does not allow`;
  if (bytes[body + 10] !== 0 || bytes[body + 11] !== 0) return "its IHDR gives a compression or filter method PNG does not have";
  if (bytes[body + 12]! > 1) return "its IHDR gives an interlace method PNG does not have";
  return { width, height, colourType, bitDepth, interlaced: bytes[body + 12] === 1 };
}

/** The rows of each pass of the image data (one pass, or Adam7's seven) and their length, filter byte included. */
function imagePasses(header: PngHeader): Array<{ rows: number; stride: number }> {
  const bitsPerPixel = CHANNELS[header.colourType]! * header.bitDepth;
  const stride = (columns: number) => 1 + Math.ceil(columns * bitsPerPixel / 8);
  return header.interlaced
    ? ADAM7.map(([x, y, stepX, stepY]) => ({ columns: Math.ceil((header.width - x) / stepX), rows: Math.ceil((header.height - y) / stepY) }))
      // A pass with no pixels has no rows at all, not even filter bytes.
      .filter(pass => pass.columns > 0 && pass.rows > 0)
      .map(pass => ({ rows: pass.rows, stride: stride(pass.columns) }))
    : [{ rows: header.height, stride: stride(header.width) }];
}

const passesBytes = (passes: ReadonlyArray<{ rows: number; stride: number }>) => passes.reduce((total, pass) => total + pass.rows * pass.stride, 0);

/**
 * How many bytes a PNG's image data inflates to, as its IHDR gives it (width, height, bit depth, colour
 * type and interlace: the size `pngImageDataReason` checks the data against), read from the header
 * alone, without inflating anything. Undefined when the bytes do not start with the PNG signature and an
 * IHDR PNG allows: `pngImageDataReason` refuses those before it inflates anything.
 */
export function pngExpectedImageDataBytes(bytes: Uint8Array): number | undefined {
  if (bytes.length < 33 || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== TYPE_IHDR) return undefined;
  const header = readIhdr(bytes, 16);
  return typeof header === "string" ? undefined : passesBytes(imagePasses(header));
}

/**
 * The most a PNG's image data may inflate to while it is checked, and what checking it did: `inflated`
 * is set to the bytes it inflated, and `stopped` to true when inflating stopped because it would have
 * passed `limit` (the reason then says so).
 */
export interface InflateAllowance {
  limit: number;
  inflated: number;
  stopped: boolean;
}

const isAsciiLetter = (code: number) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

/**
 * Inflates the IDAT data once, keeping none of it, and checks its zlib header, its size, its filter
 * bytes and the Adler-32 that follows the deflate stream. The stream's end is where inflating it ends
 * (its final block), wherever that falls in the data; the Adler-32 is the four bytes after it, and
 * any bytes after those are accepted (libpng reads past them too). The IDAT chunks' data is inflated
 * as one run of bytes, however many chunks it is split into.
 */
function imageDataReason(
  data: readonly Uint8Array[], passes: ReadonlyArray<{ rows: number; stride: number }>, expected: number, allowance: InflateAllowance | undefined
): string | undefined {
  const joined = data.length === 1 ? data[0]! : joinBytes(data);
  if (joined.length < 2) return "its image data is cut short (it has no zlib header)";
  const cmf = joined[0]!;
  const flg = joined[1]!;
  // Deflate with a window of at most 32 KiB, a valid header check, and no preset dictionary (PNG has none).
  if ((cmf & 15) !== 8 || cmf >> 4 > 7 || ((cmf << 8) | flg) % 31 !== 0 || flg & 0x20) {
    return "its image data is damaged (it does not start with a zlib header PNG allows)";
  }
  const maxOutput = expected + PNG_SURPLUS_IMAGE_DATA_BYTES;
  let adlerA = 1;
  let adlerB = 0;
  let pass = 0;
  let rowsLeft = passes[0]?.rows ?? 0;
  let rowStart = 0;
  let total = 0;
  const check = (piece: Uint8Array) => {
    const offset = total;
    total += piece.length;
    while (pass < passes.length && rowStart < total) {
      if (piece[rowStart - offset]! > 4) throw new BadFilter();
      rowStart += passes[pass]!.stride;
      if (--rowsLeft === 0) {
        pass += 1;
        rowsLeft = passes[pass]?.rows ?? 0;
      }
    }
    for (let index = 0; index < piece.length;) {
      const blockEnd = Math.min(piece.length, index + 3800);
      for (; index < blockEnd; index += 1) {
        adlerA += piece[index]!;
        adlerB += adlerA;
      }
      adlerA %= 65521;
      adlerB %= 65521;
    }
  };
  // The two header bytes, read above, are not deflate data.
  const deflate = joined.subarray(2);
  let outcome: InflateOutcome;
  try {
    outcome = inflateDeflateData(deflate, Math.min(maxOutput, allowance?.limit ?? Infinity), check);
  } catch (error) {
    if (allowance) allowance.inflated = total;
    if (error instanceof BadFilter) return "its image data is damaged (a row has no valid filter byte)";
    throw error;
  }
  if (allowance) allowance.inflated = outcome.produced;
  switch (outcome.status) {
    case "limit":
      if (outcome.wanted > maxOutput) return `its image data inflates to more than the ${expected} bytes its header gives`;
      allowance!.stopped = true;
      return `its image data inflates to more than the ${allowance!.limit} bytes left to check it with`;
    case "damaged":
      return `its image data is damaged (its deflate data has ${outcome.detail})`;
    case "cut-short":
      return "its image data is damaged (its deflate data ends inside a block)";
    case "no-final-block":
      return outcome.produced < expected
        ? `its image data inflates to ${outcome.produced} bytes, not the ${expected} its header gives`
        : "its image data is cut short (its deflate stream has no final block)";
    case "end":
      break;
  }
  if (outcome.produced < expected) return `its image data inflates to ${outcome.produced} bytes, not the ${expected} its header gives`;
  const trailer = deflate.subarray(outcome.end, outcome.end + 4);
  if (trailer.length < 4) return "its image data is cut short (its zlib stream has no Adler-32 checksum)";
  const stored = ((trailer[0]! << 24) | (trailer[1]! << 16) | (trailer[2]! << 8) | trailer[3]!) >>> 0;
  if ((((adlerB << 16) | adlerA) >>> 0) !== stored) return "its image data is damaged (its Adler-32 checksum does not match)";
  return undefined;
}

function joinBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const ARITHMETIC = new Set([0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const PROGRESSIVE = new Set([0xc2, 0xc6, 0xca, 0xce]);
const LOSSLESS = new Set([0xc3, 0xc7, 0xcb, 0xcf]);
const DQT = 0xdb;
const DHT = 0xc4;
const SOS = 0xda;

/**
 * Why a JPEG's tables, frame and scan headers do not fit together, or undefined when they do.
 * `segments` are the ones `readKeepableJpegSource` walked in `bytes`, in order.
 */
export function jpegTablesReason(bytes: Uint8Array, segments: readonly JpegSegment[]): string | undefined {
  let frame: { marker: number; components: Map<number, number> } | undefined;
  const quantization = new Set<number>();
  /** Each DC table defined so far, by id, with the largest value its current definition holds. */
  const dcTables = new Map<number, number>();
  const acTables = new Set<number>();
  const scanned = new Set<number>();
  for (const segment of segments) {
    const payload = bytes.subarray(segment.start, segment.end);
    const { marker } = segment;
    if (SOF.has(marker)) {
      if (frame) return "it has more than one frame header";
      if (payload.length < 6) return "its frame header is cut short";
      const count = payload[5]!;
      if (count < 1 || count > 4) return `its frame header gives ${count} components`;
      if (payload.length !== 6 + 3 * count) return `its frame header's length does not match its ${count} components`;
      const components = new Map<number, number>();
      for (let index = 0; index < count; index += 1) {
        const at = 6 + 3 * index;
        const id = payload[at]!;
        const sampling = payload[at + 1]!;
        const table = payload[at + 2]!;
        if (components.has(id)) return `its frame header lists component ${id} twice`;
        if (sampling >> 4 < 1 || sampling >> 4 > 4 || (sampling & 15) < 1 || (sampling & 15) > 4) return `its frame header gives component ${id} invalid sampling factors`;
        if (table > 3) return `its frame header gives component ${id} quantization table ${table}, which JPEG does not have`;
        components.set(id, table);
      }
      frame = { marker, components };
    } else if (marker === DQT) {
      if (!payload.length) return "it has an empty quantization table segment";
      for (let at = 0; at < payload.length;) {
        const precision = payload[at]! >> 4;
        const table = payload[at]! & 15;
        if (precision > 1 || table > 3) return "its quantization table segment is damaged";
        const size = 1 + 64 * (precision + 1);
        if (at + size > payload.length) return "its quantization table segment is cut short";
        quantization.add(table);
        at += size;
      }
    } else if (marker === DHT) {
      if (!payload.length) return "it has an empty Huffman table segment";
      for (let at = 0; at < payload.length;) {
        const tableClass = payload[at]! >> 4;
        const table = payload[at]! & 15;
        if (tableClass > 1 || table > 3) return "its Huffman table segment is damaged";
        if (at + 17 > payload.length) return "its Huffman table segment is cut short";
        const counts = payload.subarray(at + 1, at + 17);
        const codes = counts.reduce((total, count) => total + count, 0);
        if (codes > 256 || at + 17 + codes > payload.length) return "its Huffman table segment is damaged";
        if (!huffmanCountsFit(counts)) {
          return `its Huffman ${tableClass === 0 ? "DC" : "AC"} table ${table} has more codes than its code lengths hold`;
        }
        // A DC value is the bit length of a difference: at most 16 in a lossless frame, 15 in any other
        // (libjpeg refuses more), checked once a scan uses the table and the frame is known.
        const largest = payload.subarray(at + 17, at + 17 + codes).reduce((most, value) => Math.max(most, value), 0);
        if (tableClass === 0 && largest > 16) return `its Huffman DC table ${table} has a value above 16`;
        if (tableClass === 0) dcTables.set(table, largest);
        else acTables.add(table);
        at += 17 + codes;
      }
    } else if (marker === SOS) {
      if (!frame) return "it has a scan before its frame header";
      const count = payload[0] ?? 0;
      if (count < 1 || count > 4 || count > frame.components.size) {
        return `its scan header gives ${count} components for a frame of ${frame.components.size}`;
      }
      if (payload.length !== 4 + 2 * count) return `its scan header's length does not match its ${count} components`;
      const start = payload[1 + 2 * count]!;
      const end = payload[2 + 2 * count]!;
      const high = payload[3 + 2 * count]! >> 4;
      // A progressive scan codes either the DC coefficients (and only them) or a band of one component's
      // AC coefficients (JPEG annex G.1.1.1.1); decoders refuse any other.
      if (PROGRESSIVE.has(frame.marker) && start === 0 && end !== 0) return "its progressive scan codes DC and AC coefficients together";
      if (PROGRESSIVE.has(frame.marker) && start > 0 && count !== 1) return `its progressive AC scan has ${count} components, not one`;
      const inScan = new Set<number>();
      for (let index = 0; index < count; index += 1) {
        const id = payload[1 + 2 * index]!;
        const dc = payload[2 + 2 * index]! >> 4;
        const ac = payload[2 + 2 * index]! & 15;
        if (!frame.components.has(id)) return `its scan uses component ${id}, which its frame does not have`;
        if (inScan.has(id)) return `its scan lists component ${id} twice`;
        inScan.add(id);
        scanned.add(id);
        if (!LOSSLESS.has(frame.marker)) {
          if (!quantization.size) return "it has no quantization table (DQT)";
          const table = frame.components.get(id)!;
          if (!quantization.has(table)) return `it has no quantization table ${table} for component ${id}`;
        }
        if (ARITHMETIC.has(frame.marker)) continue;
        const needsDc = PROGRESSIVE.has(frame.marker) ? start === 0 && high === 0 : true;
        const needsAc = PROGRESSIVE.has(frame.marker) ? start > 0 : !LOSSLESS.has(frame.marker);
        if ((needsDc || needsAc) && !dcTables.size && !acTables.size) return "it has no Huffman table (DHT)";
        if (needsDc && !dcTables.has(dc)) return `it has no Huffman DC table ${dc} for component ${id}`;
        if (needsDc && !LOSSLESS.has(frame.marker) && dcTables.get(dc)! > 15) return `its Huffman DC table ${dc} has a value above 15`;
        if (needsAc && !acTables.has(ac)) return `it has no Huffman AC table ${ac} for component ${id}`;
      }
      if (!LOSSLESS.has(frame.marker) && (end > 63 || start > end)) return "its scan header gives an invalid spectral selection";
    }
  }
  if (!frame) return "it has no frame header";
  for (const id of frame.components.keys()) {
    if (!scanned.has(id)) return `its component ${id} is in no scan`;
  }
  return undefined;
}

/**
 * Whether Huffman code counts by length (1 to 16 bits) give a table a decoder can build: assigning the
 * codes in order (JPEG annex C), the codes of each length fit in that many bits without the code of all
 * one bits, which JPEG reserves (libjpeg's `jpeg_make_d_derived_tbl` refuses a table that uses it). So
 * one 1-bit code at most, and the Kraft sum of the lengths stays below 1.
 */
function huffmanCountsFit(counts: Uint8Array): boolean {
  let code = 0;
  for (let length = 1; length <= 16; length += 1) {
    code = (code << 1) + counts[length - 1]!;
    if (code >= 1 << length) return false;
  }
  return true;
}

/**
 * Why the first scan's entropy-coded data is too short to be the picture's, or undefined. The data
 * runs from the end of the first scan header to the first marker that is not a restart marker; a
 * stuffed 0xFF00 counts as one byte, restart markers as none. It must hold at least one byte, and at
 * least the bits the scan's blocks take at the very least (`minimumFirstScanBits`). This is a lower
 * bound on what any valid file holds, never more: the data itself is not decoded, so this catches data
 * cut away or never written, not damaged data. `segments` are the ones `readKeepableJpegSource` walked
 * in `bytes`, so the first scan header lies inside it, and `jpegTablesReason` has passed them.
 */
export function jpegFirstScanReason(bytes: Uint8Array, segments: readonly JpegSegment[]): string | undefined {
  const scanIndex = segments.findIndex(segment => segment.marker === SOS);
  const scan = segments[scanIndex];
  const frameSegment = segments.find(segment => SOF.has(segment.marker));
  if (!scan || !frameSegment) return "it has no scan";
  let dataBytes = 0;
  for (let at = scan.end; at < bytes.length; at += 1) {
    if (bytes[at] !== 0xff) {
      dataBytes += 1;
      continue;
    }
    let next = at + 1;
    while (next < bytes.length && bytes[next] === 0xff) next += 1;
    const code = bytes[next];
    if (code === 0x00) dataBytes += 1;
    else if (code === undefined || code < 0xd0 || code > 0xd7) break;
    at = next;
  }
  if (!dataBytes) return "its first scan holds no image data";
  const needed = Math.ceil(minimumFirstScanBits(bytes, frameSegment, scan, segments.slice(0, scanIndex)) / 8);
  if (dataBytes < needed) {
    return `its first scan holds ${dataBytes} byte${dataBytes === 1 ? "" : "s"} of image data, fewer than the ${needed} its blocks take at the least, so it has been cut short`;
  }
  return undefined;
}

/**
 * The fewest bits a Huffman-coded first scan of this frame can take; 0 when there is no such bound.
 * Every block of a sequential scan carries one DC code and its extra bits (as many as the code's value)
 * and at least one AC code and its extra bits (the value's low four bits): an end-of-block code, or the
 * last coefficient's. A progressive DC-first scan carries the DC part of every block; a DC refinement,
 * one bit a block. So each block takes at least, of each table it uses, the fewest bits any of its codes
 * take with their extra bits (`shortestCodeBits`), from the tables the segments before the scan
 * (`beforeScan`) define, as they stand when the scan starts. A progressive AC scan has no bound (one
 * end-of-band code can stand for thousands of blocks), nor has an arithmetic-coded one (it can take less
 * than a bit a block) or a lossless one (no blocks). Blocks are counted as JPEG counts them (annex A.2):
 * a scan of one component covers its own blocks; an interleaved scan covers whole MCUs, each holding
 * every component's horizontal times vertical sampling blocks.
 */
function minimumFirstScanBits(bytes: Uint8Array, frameSegment: JpegSegment, scan: JpegSegment, beforeScan: readonly JpegSegment[]): number {
  const marker = frameSegment.marker;
  if (ARITHMETIC.has(marker) || LOSSLESS.has(marker)) return 0;
  const frame = bytes.subarray(frameSegment.start, frameSegment.end);
  const header = bytes.subarray(scan.start, scan.end);
  const height = (frame[1]! << 8) | frame[2]!;
  const width = (frame[3]! << 8) | frame[4]!;
  const count = frame[5]!;
  const sampling = new Map<number, [number, number]>();
  for (let index = 0; index < count; index += 1) {
    const factors = frame[7 + 3 * index]!;
    sampling.set(frame[6 + 3 * index]!, [factors >> 4, factors & 15]);
  }
  const maxH = Math.max(...[...sampling.values()].map(([h]) => h));
  const maxV = Math.max(...[...sampling.values()].map(([, v]) => v));
  const scanCount = header[0]!;
  const spectralStart = header[1 + 2 * scanCount]!;
  const refining = header[3 + 2 * scanCount]! >> 4 !== 0;
  const progressive = PROGRESSIVE.has(marker);
  if (progressive && spectralStart !== 0) return 0;
  const tables = activeHuffmanTables(bytes, beforeScan);
  // The fewest bits one block of a component takes: its DC part, and in a sequential scan its AC part.
  const perBlock = (selectors: number): number => {
    if (progressive && refining) return 1;
    const dc = tables.get(selectors >> 4) ?? 1;
    return progressive ? dc : dc + (tables.get(0x10 | (selectors & 15)) ?? 1);
  };
  const components = Array.from({ length: scanCount }, (_, index) => ({
    factors: sampling.get(header[1 + 2 * index]!)!, bits: perBlock(header[2 + 2 * index]!)
  }));
  if (components.length === 1) {
    const { factors: [h, v], bits } = components[0]!;
    return Math.ceil(Math.ceil(width * h / maxH) / 8) * Math.ceil(Math.ceil(height * v / maxV) / 8) * bits;
  }
  const mcus = Math.ceil(width / (8 * maxH)) * Math.ceil(height / (8 * maxV));
  return mcus * components.reduce((total, { factors: [h, v], bits }) => total + h * v * bits, 0);
}

/**
 * The Huffman tables `segments` leave defined, each as the fewest bits one of its codes takes with its
 * extra bits, keyed by class and id (0x00 to 0x03 DC, 0x10 to 0x13 AC). A later definition of a table
 * replaces the earlier one, as it does for a decoder.
 */
function activeHuffmanTables(bytes: Uint8Array, segments: readonly JpegSegment[]): Map<number, number> {
  const tables = new Map<number, number>();
  for (const segment of segments) {
    if (segment.marker !== DHT) continue;
    const payload = bytes.subarray(segment.start, segment.end);
    for (let at = 0; at + 17 <= payload.length;) {
      const key = payload[at]!;
      const counts = payload.subarray(at + 1, at + 17);
      const values = payload.subarray(at + 17, at + 17 + counts.reduce((total, count) => total + count, 0));
      const fewest = shortestCodeBits(counts, values, key >> 4 === 0);
      if (fewest !== undefined) tables.set(key, fewest);
      at += 17 + values.length;
    }
  }
  return tables;
}

/**
 * The fewest bits any code of a Huffman table takes with the extra bits that follow it: a DC value is
 * that many extra bits (16 in a lossless frame takes none, but a lossless frame has no bound here), an
 * AC value its low four bits. Undefined for a table with no codes.
 */
function shortestCodeBits(counts: Uint8Array, values: Uint8Array, dc: boolean): number | undefined {
  let fewest: number | undefined;
  let index = 0;
  for (let length = 1; length <= 16; length += 1) {
    for (let code = 0; code < counts[length - 1]! && index < values.length; code += 1, index += 1) {
      const bits = length + (dc ? values[index]! : values[index]! & 15);
      if (fewest === undefined || bits < fewest) fewest = bits;
    }
  }
  return fewest;
}

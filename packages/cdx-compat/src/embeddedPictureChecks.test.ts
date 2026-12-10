import { readFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readKeepableJpegSource } from "@chemdraft/chem-core";
import { jpegFirstScanReason, jpegTablesReason, pngImageDataReason } from "./embeddedPictureChecks";
import { readEmbeddedPicture } from "./embeddedPictures";
import { DQT, EOI, JFIF, SOF0, SOS, hexUpper, pngChunk, segment } from "./testSupport/embeddedPictureCases";

const u32 = (value: number) => [value >>> 24 & 255, value >>> 16 & 255, value >>> 8 & 255, value & 255];
const concat = (parts: ReadonlyArray<Uint8Array | readonly number[]>) => Uint8Array.from(parts.flatMap(part => [...part]));
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

interface PngSpec {
  width: number;
  height: number;
  colourType: number;
  bitDepth: number;
  interlaced?: boolean;
  /** Entries of the PLTE chunk (written before the image data). */
  palette?: number;
  /** zlib compression level; 0 writes stored blocks. */
  level?: number;
  /** Lengths of the IDAT chunks the zlib stream (and `trailing`) is split into, the last taking the rest. */
  idatSplits?: number[];
  /** Bytes written after the zlib stream's Adler-32, in the IDAT data. */
  trailing?: number[];
  /** Changes the zlib stream (each chunk's CRC is still correct). */
  damage?: (zlib: Uint8Array) => Uint8Array;
  /** Chunks written just before IEND. */
  extra?: Uint8Array[];
}

/**
 * A PNG of any colour type, bit depth and interlace, its rows filtered with each filter type in turn
 * over patterned bytes (a decoder unfilters any bytes, so the picture is a valid one).
 */
function pngOf(spec: PngSpec): Uint8Array {
  const bitsPerPixel = CHANNELS[spec.colourType]! * spec.bitDepth;
  const passes = spec.interlaced
    ? ADAM7.map(([x, y, stepX, stepY]) => [Math.ceil((spec.width - x) / stepX), Math.ceil((spec.height - y) / stepY)] as const)
      .filter(([columns, rows]) => columns > 0 && rows > 0)
    : [[spec.width, spec.height] as const];
  const rows: number[] = [];
  let row = 0;
  for (const [columns, count] of passes) {
    for (let y = 0; y < count; y += 1, row += 1) {
      rows.push(row % 5);
      const length = Math.ceil(columns * bitsPerPixel / 8);
      // Palette indices stay below the palette's size.
      for (let x = 0; x < length; x += 1) rows.push(spec.colourType === 3 ? (x + row) % 2 : (x * 37 + row * 11) & 0xff);
    }
  }
  let zlib: Uint8Array = Uint8Array.from(deflateSync(Uint8Array.from(rows), { level: spec.level ?? 6 }));
  if (spec.damage) zlib = spec.damage(zlib);
  const data = concat([zlib, spec.trailing ?? []]);
  const idats: Uint8Array[] = [];
  let at = 0;
  for (const length of spec.idatSplits ?? []) {
    idats.push(pngChunk("IDAT", data.subarray(at, at + length)));
    at += length;
  }
  idats.push(pngChunk("IDAT", data.subarray(at)));
  return concat([
    [137, 80, 78, 71, 13, 10, 26, 10],
    pngChunk("IHDR", [...u32(spec.width), ...u32(spec.height), spec.bitDepth, spec.colourType, 0, 0, spec.interlaced ? 1 : 0]),
    ...(spec.palette ? [pngChunk("PLTE", Array.from({ length: 3 * spec.palette }, (_, index) => (index * 53) & 0xff))] : []),
    ...idats,
    ...(spec.extra ?? []),
    pngChunk("IEND", [])
  ]);
}

const shown = (attribute: "PNG" | "JPEG", bytes: Uint8Array) => readEmbeddedPicture({ BoundingBox: "0 0 20 10", [attribute]: hexUpper(bytes) });
const reasonOf = (attribute: "PNG" | "JPEG", bytes: Uint8Array) => {
  const result = shown(attribute, bytes);
  return result && "reason" in result ? result.reason : undefined;
};

describe("PNG image data checks accept every valid layout", () => {
  const valid: Array<[string, PngSpec]> = [
    ["Adam7-interlaced RGB", { width: 13, height: 11, colourType: 2, bitDepth: 8, interlaced: true }],
    ["Adam7-interlaced, so small some passes are empty", { width: 3, height: 2, colourType: 6, bitDepth: 8, interlaced: true }],
    ["Adam7-interlaced 2-bit grey", { width: 9, height: 9, colourType: 0, bitDepth: 2, interlaced: true }],
    ["16-bit RGB", { width: 7, height: 5, colourType: 2, bitDepth: 16 }],
    ["16-bit grey and alpha", { width: 7, height: 5, colourType: 4, bitDepth: 16 }],
    ["16-bit RGBA, interlaced", { width: 10, height: 6, colourType: 6, bitDepth: 16, interlaced: true }],
    ["8-bit palette with PLTE", { width: 6, height: 4, colourType: 3, bitDepth: 8, palette: 2 }],
    ["4-bit palette with PLTE", { width: 7, height: 4, colourType: 3, bitDepth: 4, palette: 2 }],
    ["1-bit palette with PLTE, interlaced", { width: 11, height: 7, colourType: 3, bitDepth: 1, palette: 2, interlaced: true }],
    ["1-bit grey", { width: 13, height: 3, colourType: 0, bitDepth: 1 }],
    ["2-bit grey", { width: 13, height: 3, colourType: 0, bitDepth: 2 }],
    ["4-bit grey", { width: 13, height: 3, colourType: 0, bitDepth: 4 }],
    ["image data in many IDAT chunks, the first holding one byte of the zlib header", { width: 40, height: 30, colourType: 2, bitDepth: 8, idatSplits: [1, 1, 7, 0, 100] }],
    ["stored (uncompressed) deflate blocks over several IDAT chunks", { width: 300, height: 200, colourType: 2, bitDepth: 8, level: 0, idatSplits: [2, 70_000, 5] }],
    ["bytes after the zlib stream (libpng reads past them)", { width: 8, height: 8, colourType: 2, bitDepth: 8, trailing: [1, 2, 3, 4, 5, 6, 7] }],
    ["many kilobytes after the zlib stream, over later IDAT chunks", { width: 8, height: 8, colourType: 2, bitDepth: 8, idatSplits: [60, 100_000], trailing: Array(300_000).fill(9) }],
    ["an unknown ancillary chunk (lower-case first letter)", { width: 4, height: 4, colourType: 2, bitDepth: 8, extra: [pngChunk("prVt", [1, 2, 3])] }]
  ];

  it.each(valid)("%s", (_name, spec) => {
    const bytes = pngOf(spec);
    expect(pngImageDataReason(bytes)).toBeUndefined();
    expect(shown("PNG", bytes)).toHaveProperty("picture");
  });

  it("splits the Adler-32 itself across IDAT chunks", () => {
    const whole = pngOf({ width: 8, height: 8, colourType: 2, bitDepth: 8 });
    const zlibLength = whole.length - 8 - 25 - 12 - 12;
    const bytes = pngOf({ width: 8, height: 8, colourType: 2, bitDepth: 8, idatSplits: [zlibLength - 2] });
    expect(pngImageDataReason(bytes)).toBeUndefined();
  });
});

describe("PNG image data checks refuse what a decoder cannot draw whole", () => {
  const base = { width: 8, height: 8, colourType: 2, bitDepth: 8 };
  const refused: Array<[string, PngSpec, RegExp]> = [
    ["an unknown critical chunk (upper-case first letter)", { ...base, extra: [pngChunk("CHRM", [1, 2, 3])] },
      /^its CHRM chunk is critical \(its type starts with an upper-case letter\) and PNG does not define it$/],
    ["a chunk type that is not four letters", { ...base, extra: [pngChunk("a1b2", [1])] }, /^a chunk's type is not four ASCII letters$/],
    ["a zlib stream that ends without its Adler-32", { ...base, damage: zlib => zlib.subarray(0, zlib.length - 4) },
      /^its image data is cut short \(its zlib stream has no Adler-32 checksum\)$/],
    ["a zlib stream whose Adler-32 is cut to two bytes", { ...base, damage: zlib => zlib.subarray(0, zlib.length - 2) },
      /^its image data is cut short \(its zlib stream has no Adler-32 checksum\)$/],
    ["a wrong Adler-32 followed by more bytes (the last four bytes are not read as the checksum)",
      { ...base, damage: zlib => Uint8Array.from(zlib.map((byte, index) => index === zlib.length - 1 ? byte ^ 1 : byte)), trailing: [0, 0, 0, 0] },
      /^its image data is damaged \(its Adler-32 checksum does not match\)$/],
    ["a deflate stream cut before its final block ends", { ...base, level: 0, damage: zlib => zlib.subarray(0, 40) }, /^its image data is damaged \(/],
    ["a zlib header asking for a preset dictionary", { ...base, damage: zlib => Uint8Array.from([0x78, 0xbb, ...zlib.subarray(2)]) },
      /^its image data is damaged \(it does not start with a zlib header PNG allows\)$/],
    ["a zlib header of another compression method", { ...base, damage: zlib => Uint8Array.from([0x79, zlib[1]!, ...zlib.subarray(2)]) },
      /^its image data is damaged \(it does not start with a zlib header PNG allows\)$/]
  ];

  it.each(refused)("%s", (_name, spec, reason) => {
    const bytes = pngOf(spec);
    expect(pngImageDataReason(bytes)).toMatch(reason);
    expect(reasonOf("PNG", bytes)).toBe(`its PNG data cannot be shown (${pngImageDataReason(bytes)})`);
  });

  it("a deflate stream whose blocks hold every row but none of which is the final block", () => {
    // One stored block, BFINAL clear, holding all the rows, and then nothing: no final block, no Adler-32.
    const notFinal = (zlib: Uint8Array) => {
      const rows = inflateSync(zlib);
      return Uint8Array.from([0x78, 0x01, 0x00, rows.length & 255, rows.length >> 8, ~rows.length & 255, ~rows.length >> 8 & 255, ...rows]);
    };
    expect(pngImageDataReason(pngOf({ ...base, damage: notFinal }))).toBe("its image data is cut short (its deflate stream has no final block)");
  });

  it("finds the Adler-32 where the stream ends, so trailing bytes that happen to end in the right checksum do not hide a wrong one", () => {
    const good = pngOf(base);
    const zlibEnd = good.length - 12 - 4;
    const adler = [...good.subarray(zlibEnd - 4, zlibEnd)];
    const bytes = pngOf({ ...base, damage: zlib => Uint8Array.from(zlib.map((byte, index) => index === zlib.length - 2 ? byte ^ 1 : byte)), trailing: adler });
    expect(pngImageDataReason(bytes)).toBe("its image data is damaged (its Adler-32 checksum does not match)");
  });
});

// A real JPEG written by a camera-style encoder (libjpeg through Pillow 10.1): 24 x 16 RGB, 4:2:0,
// progressive, standard tables.
const PROGRESSIVE_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wgARCAAQABgDASIAAhEBAxEB/8QAFwAAAwEAAAAAAAAAAAAAAAAAAAUGB//EABYBAQEBAAAAAAAAAAAAAAAAAAQCBv/aAAwDAQACEAMQAAABz5xSuaBMl6M2X//EABgQAAMBAQAAAAAAAAAAAAAAAAADBAER/9oACAEBAAEFAlSCpBUgqQVILl5n/8QAGREAAwADAAAAAAAAAAAAAAAAAAEFAgRh/9oACAEDAQE/AZ9npr128D//xAAaEQACAgMAAAAAAAAAAAAAAAABAwACBSFx/9oACAECAQE/AUtlsghOmXA6Z//EABcQAQEBAQAAAAAAAAAAAAAAAAAxARH/2gAIAQEABj8CiIiO6//EABcQAAMBAAAAAAAAAAAAAAAAAAABESD/2gAIAQEAAT8hzJJFQIkf/9oADAMBAAIAAwAAABBnP//EABcRAAMBAAAAAAAAAAAAAAAAAAABETH/2gAIAQMBAT8QwCBHT//EABgRAQEBAQEAAAAAAAAAAAAAAAERACGB/9oACAECAQE/ENyX72AM9d//xAAYEAADAQEAAAAAAAAAAAAAAAAAATHBEf/aAAgBAQABPxCWSWSWSWSWThih1to//9k=",
  "base64");
/** A real baseline JPEG (the drop path's fixture). */
const BASELINE_JPEG = readFileSync(new URL("../../../apps/desktop/src/imageDrop/fixtures/quadrants-64x32.jpg", import.meta.url));

const zeros = (count: number) => Array.from({ length: count }, () => 0);
/** A Huffman table segment's body for one table: class and id, the 16 counts, then the values. */
const huffman = (classAndId: number, counts: readonly number[], values: readonly number[]) => [classAndId, ...counts, ...zeros(16 - counts.length), ...values];
const GOOD_DHT = segment(0xc4, [...huffman(0x00, [0, 1], [0]), ...huffman(0x10, [0, 1], [0])]);
/** A synthetic 3 x 2 JPEG (nothing here decodes it) with the given segments before its scan, and scan data. */
const jpegWith = (before: number[][], scan: readonly number[]) => Uint8Array.from([0xff, 0xd8, ...JFIF, ...DQT, ...SOF0, ...before.flat(), ...SOS, ...scan, ...EOI]);
const checksOf = (bytes: Uint8Array) => {
  const read = readKeepableJpegSource(bytes);
  expect(read, "the release reader accepts its structure").toBeDefined();
  return jpegTablesReason(bytes, read!.segments) ?? jpegFirstScanReason(bytes, read!.segments);
};

describe("JPEG checks accept valid files", () => {
  it("a real progressive JPEG and a real baseline JPEG", () => {
    for (const bytes of [PROGRESSIVE_JPEG, BASELINE_JPEG]) {
      expect(checksOf(bytes)).toBeUndefined();
      expect(shown("JPEG", bytes)).toHaveProperty("picture");
    }
  });

  it("restart markers: a DRI segment and RSTn markers in order through the scan data", () => {
    const dri = segment(0xdd, [0, 1]);
    const scan = [0x12, 0x34, 0xff, 0xd0, 0x56, 0xff, 0x00, 0xff, 0xd1, 0x78, 0x9a, 0xff, 0xd2, 0xbc];
    const bytes = jpegWith([GOOD_DHT, dri], scan);
    expect(checksOf(bytes)).toBeUndefined();
    expect(shown("JPEG", bytes)).toHaveProperty("picture");
  });

  it("a Huffman table that fills its lengths up to, not including, the all-ones code; and 1-bit codes", () => {
    // One 1-bit code (0), then codes 10 and 110: 111 is left unused.
    const bytes = jpegWith([segment(0xc4, [...huffman(0x00, [1, 1, 1], [0, 1, 2]), ...huffman(0x10, [1, 1, 1], [0, 1, 0x11])])], [0x12, 0x34]);
    expect(checksOf(bytes)).toBeUndefined();
  });
});

describe("JPEG checks refuse tables a decoder cannot build and a first scan too short for its blocks", () => {
  const refused: Array<[string, Uint8Array, string]> = [
    ["two 1-bit codes (the second is the all-ones code)", jpegWith([segment(0xc4, [...huffman(0x00, [2], [0, 1]), ...huffman(0x10, [0, 1], [0])])], [1, 2]),
      "its Huffman DC table 0 has more codes than its code lengths hold"],
    ["codes filling every 2-bit code after a 1-bit one (11 is all ones)", jpegWith([segment(0xc4, [...huffman(0x00, [0, 1], [0]), ...huffman(0x10, [1, 2], [0, 1, 2])])], [1, 2]),
      "its Huffman AC table 0 has more codes than its code lengths hold"],
    ["more codes than the lengths hold (Kraft sum above 1)", jpegWith([segment(0xc4, [...huffman(0x00, [0, 5], [0, 1, 2, 3, 4]), ...huffman(0x10, [0, 1], [0])])], [1, 2]),
      "its Huffman DC table 0 has more codes than its code lengths hold"],
    ["a DC value above 15", jpegWith([segment(0xc4, [...huffman(0x00, [0, 1], [16]), ...huffman(0x10, [0, 1], [0])])], [1, 2]),
      "its Huffman DC table 0 has a value above 15"]
  ];

  it.each(refused)("%s", (_name, bytes, reason) => {
    expect(checksOf(bytes)).toBe(reason);
    expect(reasonOf("JPEG", bytes)).toBe(`its JPEG data cannot be shown (${reason})`);
  });

  it("a first scan with no data, or fewer bytes than its blocks take at the least", () => {
    expect(checksOf(jpegWith([GOOD_DHT], []))).toBe("its first scan holds no image data");
    // 64 x 64, three components, no subsampling: 3 x 64 blocks, each at least a DC and an AC code: 48 bytes.
    const sof = segment(0xc0, [8, 0, 64, 0, 64, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
    const large = (scan: readonly number[]) => Uint8Array.from([0xff, 0xd8, ...JFIF, ...DQT, ...sof, ...GOOD_DHT, ...SOS, ...scan, ...EOI]);
    expect(checksOf(large(Array(47).fill(0x55)))).toBe("its first scan holds 47 bytes of image data, fewer than the 48 its blocks take at the least, so it has been cut short");
    expect(reasonOf("JPEG", large(Array(47).fill(0x55)))).toMatch(/^its JPEG data cannot be shown \(its first scan holds 47 bytes/);
    expect(checksOf(large(Array(48).fill(0x55)))).toBeUndefined();
    // Restart markers are not data; a stuffed 0xFF00 is one byte.
    expect(checksOf(large([...Array(46).fill(0x55), 0xff, 0xd0]))).toMatch(/holds 46 bytes/);
    expect(checksOf(large([...Array(47).fill(0x55), 0xff, 0x00]))).toBeUndefined();
    // A progressive first scan (DC only) takes a bit a block: 24 bytes.
    const progressiveSof = segment(0xc2, [8, 0, 64, 0, 64, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
    const dcScan = segment(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 0, 0]);
    const progressive = (scan: readonly number[]) => Uint8Array.from([0xff, 0xd8, ...JFIF, ...DQT, ...progressiveSof, ...GOOD_DHT, ...dcScan, ...scan, ...EOI]);
    expect(checksOf(progressive(Array(23).fill(0x55)))).toMatch(/holds 23 bytes of image data, fewer than the 24/);
    expect(checksOf(progressive(Array(24).fill(0x55)))).toBeUndefined();
  });
});

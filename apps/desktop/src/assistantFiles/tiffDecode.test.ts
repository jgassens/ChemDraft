import { describe, expect, it } from "vitest";
import { buildTiff, lzwEncode, packBitsEncode, zlibSync } from "./assistantFileTestHelpers";
import { decodeTiff } from "./tiffDecode";

const rgb = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
const rgbaOf = (result: Awaited<ReturnType<typeof decodeTiff>>) => {
  if (!result.ok) throw new Error(result.failure);
  return Array.from(result.pixels.data);
};
const rgbExpected = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 255];

describe("decodeTiff", () => {
  it("reads uncompressed RGB, little- and big-endian", async () => {
    for (const bigEndian of [false, true]) {
      const tiff = buildTiff({ width: 2, height: 2, strips: [rgb], bitsPerSample: [8, 8, 8], samplesPerPixel: 3, photometric: 2, bigEndian });
      expect(rgbaOf(await decodeTiff(tiff))).toEqual(rgbExpected);
    }
  });

  it("reads several strips", async () => {
    const tiff = buildTiff({
      width: 2, height: 2, strips: [rgb.subarray(0, 6), rgb.subarray(6)], rowsPerStrip: 1,
      bitsPerSample: [8, 8, 8], samplesPerPixel: 3, photometric: 2
    });
    expect(rgbaOf(await decodeTiff(tiff))).toEqual(rgbExpected);
  });

  it("reads PackBits, Deflate and LZW", async () => {
    const base = { width: 2, height: 2, bitsPerSample: [8, 8, 8], samplesPerPixel: 3, photometric: 2 };
    expect(rgbaOf(await decodeTiff(buildTiff({ ...base, strips: [packBitsEncode(rgb)], compression: 32773 })))).toEqual(rgbExpected);
    // A repeat run: -3 means the next byte four times.
    const repeat = buildTiff({ width: 4, height: 1, strips: [new Uint8Array([0xfd, 200])], compression: 32773, photometric: 1 });
    expect(rgbaOf(await decodeTiff(repeat))).toEqual(Array(4).fill([200, 200, 200, 255]).flat());
    expect(rgbaOf(await decodeTiff(buildTiff({ ...base, strips: [zlibSync(rgb)], compression: 8 })))).toEqual(rgbExpected);
    expect(rgbaOf(await decodeTiff(buildTiff({ ...base, strips: [lzwEncode(rgb)], compression: 5 })))).toEqual(rgbExpected);
  });

  it("reads LZW long enough to widen its codes", async () => {
    // A small alphabet in a long run: thousands of table entries, past 511, 1023 and 2047.
    const grey = new Uint8Array(64 * 64);
    let state = 7;
    for (let index = 0; index < grey.length; index += 1) {
      state = (state * 1103515245 + 12345) >>> 0;
      grey[index] = [0, 64, 128, 255][(state >>> 16) & 3]!;
    }
    const tiff = buildTiff({ width: 64, height: 64, strips: [lzwEncode(grey)], compression: 5, photometric: 1 });
    const result = await decodeTiff(tiff);
    expect(result.ok && Array.from(result.pixels.data.filter((_, index) => index % 4 === 0))).toEqual(Array.from(grey));
  });

  it("undoes the horizontal predictor", async () => {
    const differenced = new Uint8Array([10, 5, 5, 250]);
    const tiff = buildTiff({ width: 4, height: 1, strips: [differenced], photometric: 1, predictor: 2 });
    expect(rgbaOf(await decodeTiff(tiff)).filter((_, index) => index % 4 === 0)).toEqual([10, 15, 20, 14]);
  });

  it("reads bilevel, white-is-zero, palette, 16-bit and alpha", async () => {
    const bilevel = buildTiff({ width: 3, height: 1, strips: [new Uint8Array([0b10100000])], bitsPerSample: [1], photometric: 0 });
    expect(rgbaOf(await decodeTiff(bilevel)).filter((_, index) => index % 4 === 0)).toEqual([0, 255, 0]);
    const map = [...[0, 65535], ...[0, 32768], ...[65535, 0]];
    const palette = buildTiff({ width: 2, height: 1, strips: [new Uint8Array([0b01000000])], bitsPerSample: [1], photometric: 3, colorMap: map });
    expect(rgbaOf(await decodeTiff(palette))).toEqual([0, 0, 255, 255, 255, 128, 0, 255]);
    const sixteen = buildTiff({ width: 1, height: 1, strips: [new Uint8Array([0x34, 0x12])], bitsPerSample: [16], photometric: 1 });
    expect(rgbaOf(await decodeTiff(sixteen))).toEqual([0x12, 0x12, 0x12, 255]);
    const premultiplied = buildTiff({
      width: 1, height: 1, strips: [new Uint8Array([50, 0, 0, 100])], bitsPerSample: [8, 8, 8, 8], samplesPerPixel: 4,
      photometric: 2, extraSamples: [1]
    });
    expect(rgbaOf(await decodeTiff(premultiplied))).toEqual([128, 0, 0, 100]);
  });

  it("returns the orientation tag", async () => {
    const result = await decodeTiff(buildTiff({ width: 1, height: 1, strips: [new Uint8Array([1])], photometric: 1, orientation: 6 }));
    expect(result.ok && result.orientation).toBe(6);
  });

  it("refuses more than one page, unsupported compression, and damage", async () => {
    const page = { width: 1, height: 1, strips: [new Uint8Array([1])], photometric: 1 };
    expect(await decodeTiff(buildTiff({ ...page, secondPage: true }))).toEqual({ ok: false, failure: "pages", detail: "2" });
    expect(await decodeTiff(buildTiff({ ...page, compression: 4 }))).toEqual({ ok: false, failure: "unsupported", detail: "compression 4" });
    expect(await decodeTiff(buildTiff({ ...page, photometric: 5 }))).toEqual({ ok: false, failure: "unsupported", detail: "photometric 5" });
    const cut = buildTiff({ width: 2, height: 2, strips: [rgb], bitsPerSample: [8, 8, 8], samplesPerPixel: 3, photometric: 2 });
    expect((await decodeTiff(cut.subarray(0, cut.length - 30))).ok).toBe(false);
    expect((await decodeTiff(buildTiff({ ...page, strips: [lzwEncode(new Uint8Array([1])).subarray(0, 1)], compression: 5 }))).ok).toBe(false);
  });

  it("refuses a picture past the pixel limit before decoding it", async () => {
    const result = await decodeTiff(buildTiff({ width: 20000, height: 1, strips: [new Uint8Array(1)], photometric: 1 }));
    expect(result).toMatchObject({ ok: false, failure: "size" });
  });
});

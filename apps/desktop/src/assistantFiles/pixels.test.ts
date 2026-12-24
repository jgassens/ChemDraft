import { describe, expect, it } from "vitest";
import { lineArtPixels, photoPixels, solidPixels } from "./assistantFileTestHelpers";
import { classifyLineArt, downscalePixels, hasTransparency, orientPixels, type ImageOrientation, type RgbaPixels } from "./pixels";

/** 3 × 2 pixels whose red channel is a letter: a b c / d e f. */
const letters: RgbaPixels = {
  width: 3, height: 2,
  data: new Uint8ClampedArray(Array.from("abcdef", char => [char.charCodeAt(0), 0, 0, 255]).flat())
};
const rows = (pixels: RgbaPixels) => Array.from({ length: pixels.height }, (_, y) =>
  Array.from({ length: pixels.width }, (_, x) => String.fromCharCode(pixels.data[(y * pixels.width + x) * 4]!)).join(""));

describe("orientPixels", () => {
  it.each<[ImageOrientation, string[]]>([
    [1, ["abc", "def"]],
    [2, ["cba", "fed"]],
    [3, ["fed", "cba"]],
    [4, ["def", "abc"]],
    [5, ["ad", "be", "cf"]],
    [6, ["da", "eb", "fc"]],
    [7, ["fc", "eb", "da"]],
    [8, ["cf", "be", "ad"]]
  ])("turns orientation %i upright", async (orientation, expected) => {
    expect(rows(await orientPixels(letters, orientation))).toEqual(expected);
  });
});

describe("downscalePixels", () => {
  it("never enlarges", async () => {
    const pixels = solidPixels(10, 10, [1, 2, 3, 255]);
    expect(await downscalePixels(pixels, 20, 20)).toBe(pixels);
  });

  it("averages areas, and keeps a line one pixel wide visible in a drawing", async () => {
    const drawing = lineArtPixels(400, 40, 4);
    const plain = await downscalePixels(drawing, 100, 10);
    const kept = await downscalePixels(drawing, 100, 10, { keepThinLines: { lightBackground: true } });
    // Each result pixel covers four columns, one of them black.
    expect(plain.data[0]).toBe(191);
    expect(kept.data[0]).toBeLessThan(100);
    expect(kept.data[3]).toBe(255);
  });

  it("weights colour by alpha, so transparent pixels add no dark fringe", async () => {
    const pixels = solidPixels(2, 1, [255, 0, 0, 255]);
    pixels.data.set([0, 0, 0, 0], 4);
    const scaled = await downscalePixels(pixels, 1, 1);
    expect(Array.from(scaled.data)).toEqual([255, 0, 0, 128]);
  });

  it("handles sizes that do not divide", async () => {
    const scaled = await downscalePixels(solidPixels(7, 5, [10, 20, 30, 255]), 3, 2);
    expect(scaled.width).toBe(3);
    expect(Array.from(scaled.data.subarray(-4))).toEqual([10, 20, 30, 255]);
  });
});

describe("classification", () => {
  it("tells a drawing from a photograph", () => {
    expect(classifyLineArt(lineArtPixels(300, 200))).toEqual({ lineArt: true, lightBackground: true });
    expect(classifyLineArt(photoPixels(300, 200)).lineArt).toBe(false);
    expect(classifyLineArt(solidPixels(10, 10, [0, 0, 0, 255])).lightBackground).toBe(false);
  });

  it("finds transparency", async () => {
    expect(await hasTransparency(solidPixels(4, 4, [0, 0, 0, 255]))).toBe(false);
    expect(await hasTransparency(solidPixels(4, 4, [0, 0, 0, 254]))).toBe(true);
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  forgetOwnPictureCopy, onOwnPictureCopy, ownPictureCopyFor, rememberOwnPictureCopy, type PictureDecoder
} from "./ownPictureCopy";
import { testPng } from "./imageDrop/pngTestImages";

const file = testPng({ width: 4, height: 2 });
const sameSize = testPng({ width: 4, height: 2, colourType: 0 });
const writtenAnew = testPng({ width: 4, height: 2, colourType: 6 });
const otherSize = testPng({ width: 2, height: 4 });

const pixels = (first: number, width = 4, height = 2) => ({ width, height, data: Uint8Array.of(first, 2, 3, 4) });
/** `writtenAnew` is another file holding the very pixels of `file`; `sameSize` holds others. */
const decode = vi.fn<PictureDecoder>(async png =>
  png === sameSize ? pixels(9) : png === otherSize ? pixels(1, 2, 4) : pixels(1));

const density = { pixelsPerInch: 288 };

describe("the tab's own picture copy", () => {
  it("is given back for the very same pixels, in another file", async () => {
    rememberOwnPictureCopy(file, density, decode);
    await expect(ownPictureCopyFor(writtenAnew, decode)).resolves.toEqual(density);
  });

  it("is not given to other pixels, of the same size or another", async () => {
    rememberOwnPictureCopy(file, density, decode);
    await expect(ownPictureCopyFor(sameSize, decode)).resolves.toBeUndefined();
    await expect(ownPictureCopyFor(otherSize, decode)).resolves.toBeUndefined();
  });

  it("is forgotten, and decodes nothing afterwards", async () => {
    rememberOwnPictureCopy(file, density, decode);
    forgetOwnPictureCopy();
    decode.mockClear();
    await expect(ownPictureCopyFor(file, decode)).resolves.toBeUndefined();
    expect(decode).not.toHaveBeenCalled();
  });

  it("says whether anything else was copied since", () => {
    const stillNewest = forgetOwnPictureCopy();
    expect(stillNewest()).toBe(true);
    forgetOwnPictureCopy();
    expect(stillNewest()).toBe(false);
  });

  it("is not given when a picture cannot be decoded", async () => {
    rememberOwnPictureCopy(file, density, async () => { throw new Error("cannot decode"); });
    await expect(ownPictureCopyFor(file, decode)).resolves.toBeUndefined();
  });

  it("tells a subscriber about each picture copy until it leaves", () => {
    const listener = vi.fn();
    const leave = onOwnPictureCopy(listener);
    rememberOwnPictureCopy(file, density, decode);
    leave();
    rememberOwnPictureCopy(file, density, decode);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("decodes a pasted picture only when it has the size of the copied one", async () => {
    rememberOwnPictureCopy(file, density, decode);
    await ownPictureCopyFor(file, decode);
    decode.mockClear();
    await expect(ownPictureCopyFor(otherSize, decode)).resolves.toBeUndefined();
    expect(decode).not.toHaveBeenCalled();
    await expect(ownPictureCopyFor(Uint8Array.of(1, 2, 3), decode)).resolves.toBeUndefined();
    expect(decode).not.toHaveBeenCalled();
    await expect(ownPictureCopyFor(sameSize, decode)).resolves.toBeUndefined();
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it("never unpacks a foreign picture of the largest size", async () => {
    const huge = testPng({ width: 16384, height: 16384, colourType: 0, bitDepth: 1 });
    rememberOwnPictureCopy(file, density, decode);
    await ownPictureCopyFor(file, decode);
    decode.mockClear();
    await expect(ownPictureCopyFor(huge, decode)).resolves.toBeUndefined();
    expect(decode).not.toHaveBeenCalled();
  });

  it("gives the objects of the copy with the picture, and forgets them with it", async () => {
    const copy = { pixelsPerInch: 288, selection: '{"kind":"chemdraft-selection"}' };
    rememberOwnPictureCopy(file, copy, decode);
    await expect(ownPictureCopyFor(writtenAnew, decode)).resolves.toEqual(copy);
    forgetOwnPictureCopy();
    await expect(ownPictureCopyFor(writtenAnew, decode)).resolves.toBeUndefined();
  });
});

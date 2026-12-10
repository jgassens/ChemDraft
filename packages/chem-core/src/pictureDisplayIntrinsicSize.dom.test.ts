// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";
import * as imageBytes from "./imageBytes";
import * as imageInfo from "./imageInfo";
import { createImageGraphicObject, pictureIntrinsicPixelCount, planDocumentPictureDisplay, type DocumentObject, type GraphicObject } from "./index";
import * as jpegStructure from "./jpegStructure";

// Every header reader and the base64 decoder (the one call that reads the whole data) are counted.
vi.mock("./imageInfo", async importOriginal => {
  const actual = await importOriginal<typeof import("./imageInfo")>();
  return { ...actual, readPngHeaderSize: vi.fn(actual.readPngHeaderSize), readGifHeaderSize: vi.fn(actual.readGifHeaderSize),
    readWebpHeaderSize: vi.fn(actual.readWebpHeaderSize), readSvgInfo: vi.fn(actual.readSvgInfo), svgRootPixelInfo: vi.fn(actual.svgRootPixelInfo) };
});
vi.mock("./jpegStructure", async importOriginal => {
  const actual = await importOriginal<typeof import("./jpegStructure")>();
  return { ...actual, readJpegFrameSize: vi.fn(actual.readJpegFrameSize) };
});
vi.mock("./imageBytes", async importOriginal => {
  const actual = await importOriginal<typeof import("./imageBytes")>();
  return { ...actual, decodeBase64Bytes: vi.fn(actual.decodeBase64Bytes) };
});

const svgData = (source: string) => ({ mimeType: "image/svg+xml" as const, dataBase64: Buffer.from(source, "utf8").toString("base64") });
const SVG = 'xmlns="http://www.w3.org/2000/svg"';

let parse: MockInstance<DOMParser["parseFromString"]> | undefined;
afterEach(() => {
  parse?.mockRestore();
  parse = undefined;
});

describe("an SVG picture's drawing size, read with the importer's XML parser", () => {
  it("has a DOMParser here", () => {
    expect(typeof globalThis.DOMParser).toBe("function");
  });

  it("charges a root whose width and height are written with character references their real size", () => {
    parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    // "8192" as &#56;192 and &#x38;192: the importer's parser reads both as 8192.
    expect(pictureIntrinsicPixelCount(svgData(`<svg ${SVG} width="&#56;192" height="&#x38;&#x31;92"/>`))).toBe(8192 * 8192);
    expect(pictureIntrinsicPixelCount(svgData(`<svg ${SVG} width="&#49;0&#48;px" height="5&#x30;" viewBox="&#48; 0 4 3"/>`))).toBe(100 * 50);
    expect(parse).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['width="300" height="200"', 300 * 200],
    ['width="72pt" height="36pt"', 96 * 48],
    ['width="1in" height="2in"', 96 * 192],
    ['width="2.54cm" height="25.4mm"', 96 * 96],
    ['width="100%" height="100%" viewBox="0 0 640 480"', 640 * 480],
    ['viewBox="0 0 640 480"', 640 * 480],
    ['width="320" viewBox="0 0 640 480"', 320 * 240],
    ["", 300 * 150]
  ])("reads the root size %s in CSS pixels, as readSvgInfo does", (attributes, pixels) => {
    const source = `<svg ${SVG} ${attributes}/>`;
    expect(pictureIntrinsicPixelCount(svgData(source))).toBe(pixels);
    const info = imageInfo.readSvgInfo(source)!;
    expect(info.pixelWidth * info.pixelHeight).toBe(pixels);
  });

  it("charges an SVG that is not well-formed, or whose root is not svg, by its stored size", () => {
    expect(pictureIntrinsicPixelCount(svgData(`<svg ${SVG} width="9000" height="9000"><g></svg>`))).toBeUndefined();
    expect(pictureIntrinsicPixelCount(svgData(`<html width="9000" height="9000"/>`))).toBeUndefined();
  });
});

describe("the intrinsic size cache", () => {
  it("parses and reads nothing again after a nudge rebuilds the picture objects around the same data", () => {
    const objects: DocumentObject[] = [
      createImageGraphicObject({ id: "vector", center: { x: 300, y: 100 }, ...svgData(`<svg ${SVG} width="&#50;10" height="40"/>`) })
    ];
    const first = planDocumentPictureDisplay([{ id: "p", objects }]);
    parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    const counted = () => [imageInfo.readPngHeaderSize, imageInfo.readGifHeaderSize, imageInfo.readWebpHeaderSize, imageInfo.readSvgInfo,
      imageInfo.svgRootPixelInfo, jpegStructure.readJpegFrameSize, imageBytes.decodeBase64Bytes]
      .map(reader => vi.mocked(reader).mock.calls.length);
    const before = counted();
    const nudged = objects.map(object => {
      const graphic = object as GraphicObject;
      return { ...graphic, x: graphic.x + 1, data: { ...graphic.data, image: { ...graphic.data.image! } } };
    });
    expect(planDocumentPictureDisplay([{ id: "p", objects: nudged }])).toEqual(first);
    expect(counted()).toEqual(before);
    expect(parse).not.toHaveBeenCalled();
    expect(pictureIntrinsicPixelCount((nudged[0] as GraphicObject).data.image!)).toBe(210 * 40);
  });
});

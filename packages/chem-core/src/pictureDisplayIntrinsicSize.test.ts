import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createImageGraphicObject, pictureDisplayCandidates, pictureDisplayCostBytes, pictureIntrinsicPixelCount, planDocumentPictureDisplay,
  type DocumentObject, type GraphicObject
} from "./index";

/** A PNG of `width` × `height` whose chunk framing passes the picture checks; its pixels are never decoded. */
function png(width: number, height: number): string {
  const u32 = (value: number) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  const bytes = [137, 80, 78, 71, 13, 10, 26, 10];
  for (const [type, data] of [["IHDR", [...u32(width), ...u32(height), 8, 6, 0, 0, 0]], ["IDAT", [1, 2, 3]], ["IEND", []]] as const) {
    bytes.push(...u32(data.length), ...[...type].map(character => character.charCodeAt(0)), ...data, 0, 0, 0, 0);
  }
  return Buffer.from(bytes).toString("base64");
}

const svgData = (source: string) => ({ mimeType: "image/svg+xml" as const, dataBase64: Buffer.from(source, "utf8").toString("base64") });
const SVG = 'xmlns="http://www.w3.org/2000/svg"';
/** A 1 × 1 vector SVG: its own drawing area is one pixel, so any larger charge comes from what it embeds. */
const tiny = (body: string, attributes = "") => svgData(`<svg ${SVG} ${attributes} width="1" height="1">${body}</svg>`);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("an SVG picture's drawing area", () => {
  it("charges a vector SVG stored as 1 × 1 by its 8192 × 8192 root", () => {
    const object = createImageGraphicObject({ id: "vector", center: { x: 0, y: 0 }, pixelWidth: 1, pixelHeight: 1,
      ...svgData(`<svg ${SVG} width="8192" height="8192"><rect width="8192" height="8192"/></svg>`) });
    expect([object.data.image!.pixelWidth, object.data.image!.pixelHeight]).toEqual([1, 1]);
    const [candidate] = pictureDisplayCandidates([{ id: "p", objects: [object] }]);
    expect(candidate!.intrinsicPixels).toBe(8192 * 8192);
    expect(pictureDisplayCostBytes(candidate!)).toBe(8192 * 8192 * 4);
    // Seven of them pass the 1.5 GiB limit, as seven 8192 × 8192 rasters do.
    const objects = Array.from({ length: 7 }, (_, index) => ({ ...object, id: `vector-${index}` }));
    expect(planDocumentPictureDisplay([{ id: "p", objects }]).skippedCount).toBe(1);
  });

  it.each([
    ['width="300" height="200"', 300 * 200],
    ['width="300px" height="200px"', 300 * 200],
    ['width="72pt" height="36pt"', 96 * 48],
    ['width="1in" height="2in"', 96 * 192],
    ['width="2.54cm" height="25.4mm"', 96 * 96],
    ['width="100%" height="100%" viewBox="0 0 640 480"', 640 * 480],
    ['viewBox="0 0 640 480"', 640 * 480]
  ])("reads the root size %s in CSS pixels", (attributes, pixels) => {
    expect(pictureIntrinsicPixelCount(svgData(`<svg ${SVG} ${attributes}/>`))).toBe(pixels);
  });

  it("charges the larger of the drawing area and the rasters it embeds", () => {
    const image = `<image href="data:image/png;base64,${png(400, 300)}"/>`;
    expect(pictureIntrinsicPixelCount(svgData(`<svg ${SVG} width="100" height="100">${image}</svg>`))).toBe(400 * 300);
    expect(pictureIntrinsicPixelCount(svgData(`<svg ${SVG} width="1000" height="1000">${image}</svg>`))).toBe(1000 * 1000);
  });
});

describe("an SVG picture's embedded rasters", () => {
  it("charges a data URL written in mixed case, as the importer accepts it", () => {
    expect(pictureIntrinsicPixelCount(tiny(`<image href="DATA:Image/PNG;BASE64,${png(500, 400)}"/>`))).toBe(500 * 400);
    expect(pictureIntrinsicPixelCount(tiny(`<image href="  data:image/JPG;base64,${png(10, 10)}"/>`))).toBe(100);
    expect(pictureIntrinsicPixelCount(tiny(`<svg:image xmlns:svg="http://www.w3.org/2000/svg" x:href="data:image/png;base64,${png(50, 40)}"`
      + ` xmlns:x="http://www.w3.org/1999/xlink"/>`))).toBe(50 * 40);
    expect(pictureIntrinsicPixelCount(tiny(`<filter id="f"><feImage href="data:image/png;base64,${png(60, 50)}"/></filter>`))).toBe(60 * 50);
  });

  it("does not charge a data URL that no rendered <image> draws", () => {
    const data = `data:image/png;base64,${png(4000, 4000)}`;
    for (const body of [
      `<metadata>${data}</metadata>`,
      `<metadata><image href="${data}"/></metadata>`,
      `<desc><image href="${data}"/></desc>`,
      `<title>${data}</title>`,
      `<!-- <image href="${data}"/> -->`,
      `<![CDATA[<image href="${data}"/>]]>`,
      `<text>${data}</text>`,
      `<rect data-source="${data}"/>`,
      `<a href="${data}"/>`,
      `<image src="${data}"/>`,
      `<image other:href="${data}" xmlns:other="https://example.com/ns"/>`,
      `<html:image xmlns:html="http://www.w3.org/1999/xhtml" href="${data}"/>`,
      `<foreign xmlns="https://example.com/ns"><image href="${data}"/></foreign>`,
      `<image href="data:image/svg+xml;base64,${png(4000, 4000)}"/>`,
      `<image href="data:image/png,${png(4000, 4000)}"/>`
    ]) {
      expect(pictureIntrinsicPixelCount(tiny(body)), body.slice(0, 40)).toBe(1);
    }
  });
});

describe("the intrinsic size cache", () => {
  /** Calls that decode base64 (`atob`, or `Uint8Array.fromBase64` where the engine has it). */
  function countBase64Decodes(): () => number {
    const atob = vi.spyOn(globalThis, "atob");
    const engine = Uint8Array as unknown as { fromBase64?: (value: string) => Uint8Array };
    const fromBase64 = engine.fromBase64 ? vi.spyOn(engine as { fromBase64: (value: string) => Uint8Array }, "fromBase64") : undefined;
    return () => atob.mock.calls.length + (fromBase64?.mock.calls.length ?? 0);
  }

  it("reads nothing again after a nudge rebuilds the picture objects around the same data", () => {
    const svg = `<svg ${SVG} width="20" height="20"><image href="data:image/png;base64,${png(321, 123)}"/></svg>`;
    const objects: DocumentObject[] = [
      createImageGraphicObject({ id: "raster", center: { x: 100, y: 100 }, mimeType: "image/png", dataBase64: png(777, 555) }),
      createImageGraphicObject({ id: "vector", center: { x: 300, y: 100 }, ...svgData(svg) })
    ];
    const pages = [{ id: "p", objects }];
    const first = planDocumentPictureDisplay(pages);
    const decodes = countBase64Decodes();
    // A geometry-only patch: every wrapper (object, data, image) is new, the data text is the same.
    const nudged = objects.map(object => {
      const graphic = object as GraphicObject;
      return { ...graphic, x: graphic.x + 1, data: { ...graphic.data, image: { ...graphic.data.image! } } };
    });
    const again = planDocumentPictureDisplay([{ id: "p", objects: nudged }]);
    // Equal data in a fresh string (as a clone or a reload gives) is the same content too.
    const cloned = planDocumentPictureDisplay([{ id: "p", objects: structuredClone(nudged) }]);
    expect(decodes()).toBe(0);
    expect(again).toEqual(first);
    expect(cloned).toEqual(first);
    expect(pictureDisplayCandidates([{ id: "p", objects: nudged }]).map(candidate => candidate.intrinsicPixels)).toEqual([777 * 555, 321 * 123]);
  });

  it("reads again when the data changes", () => {
    const decodes = countBase64Decodes();
    const image = { mimeType: "image/png" as const, dataBase64: png(91, 19) };
    expect(pictureIntrinsicPixelCount(image)).toBe(91 * 19);
    const after = decodes();
    expect(after).toBeGreaterThan(0);
    expect(pictureIntrinsicPixelCount({ ...image, dataBase64: png(92, 19) })).toBe(92 * 19);
    expect(decodes()).toBeGreaterThan(after);
  });
});

import { describe, expect, it } from "vitest";
import {
  applyPatches, createEmptyDocument, createImageGraphicObject, jpegPictureSvg, type ChemDraftDocument, type DocumentObject, type JpegOrientation
} from "@chemdraft/chem-core";
import { copyAsScopedDocument, insertNativeSingleBondMolecule } from "./documentWorkflow";
import { testPng } from "./imageDrop/pngTestImages";
import {
  SELECTION_CLIPBOARD_MAX_SCALE, SELECTION_CLIPBOARD_MIN_SCALE, selectionClipboardRasterScale
} from "./selectionClipboardScale";

interface Frame { x?: number; y?: number; width: number; height: number; rotation?: number }

const pngBase64 = (width: number, height: number) => Buffer.from(testPng({ width, height })).toString("base64");

/** A PNG picture of `pixels` drawn in `frame` (page units). */
function pngPicture(id: string, pixels: { width: number; height: number }, frame: Frame): DocumentObject {
  const picture = createImageGraphicObject({ id, mimeType: "image/png", dataBase64: pngBase64(pixels.width, pixels.height), center: { x: 0, y: 0 } });
  return { ...picture, x: frame.x ?? 50, y: frame.y ?? 60, width: frame.width, height: frame.height, rotation: frame.rotation ?? 0 };
}

/** A kept JPEG (the SVG form `readJpegPicture` reads) of stored size `pixels`, drawn in `frame`. */
function jpegPicture(id: string, pixels: { width: number; height: number }, orientation: JpegOrientation, frame: Frame): DocumentObject {
  const svg = jpegPictureSvg("/9j/4AAQSkZJRgABAQ", pixels.width, pixels.height, orientation);
  const picture = createImageGraphicObject({ id, mimeType: "image/svg+xml", dataBase64: Buffer.from(svg).toString("base64"), center: { x: 0, y: 0 } });
  return { ...picture, x: frame.x ?? 50, y: frame.y ?? 60, width: frame.width, height: frame.height, rotation: frame.rotation ?? 0 };
}

function svgPicture(id: string, frame: Frame): DocumentObject {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="red"/></svg>';
  const picture = createImageGraphicObject({ id, mimeType: "image/svg+xml", dataBase64: Buffer.from(svg).toString("base64"), center: { x: 0, y: 0 } });
  return { ...picture, x: frame.x ?? 50, y: frame.y ?? 60, width: frame.width, height: frame.height, rotation: 0 };
}

function documentWith(...objects: DocumentObject[]): ChemDraftDocument {
  const document = createEmptyDocument({ title: "Pictures" });
  return applyPatches(document, objects.map(object => ({ op: "addObject" as const, pageId: document.pages[0]!.id, object })));
}

/** The scale for a copy of `objects`, on the page `copyAsScopedDocument` makes for them. */
const scaleOf = (...objects: DocumentObject[]) => selectionClipboardRasterScale(copyAsScopedDocument(documentWith(...objects)).pages[0]!);

describe("selection copy raster scale", () => {
  it("keeps the limits in named constants", () => {
    expect(SELECTION_CLIPBOARD_MIN_SCALE).toBe(1);
    expect(SELECTION_CLIPBOARD_MAX_SCALE).toBe(4);
  });

  it("copies a picture of one pixel per page unit at scale 1", () => {
    expect(scaleOf(pngPicture("p", { width: 200, height: 100 }, { width: 200, height: 100 }))).toBe(1);
  });

  it("copies a 144 dpi picture at 1.5 and a 300 dpi one at its own 3.125", () => {
    expect(scaleOf(pngPicture("p", { width: 960, height: 480 }, { width: 640, height: 320 }))).toBe(1.5);
    expect(scaleOf(pngPicture("p", { width: 1000, height: 500 }, { width: 320, height: 160 }))).toBe(3.125);
  });

  it("never goes above 4, however fine the picture", () => {
    expect(scaleOf(pngPicture("p", { width: 1000, height: 500 }, { width: 160, height: 80 }))).toBe(4);
    expect(scaleOf(pngPicture("p", { width: 4000, height: 2000 }, { width: 100, height: 50 }))).toBe(4);
  });

  it("doubles the scale when a frame would fall inside an output pixel, at most 4", () => {
    // 1080 × 1920 at 300 dpi: the frame is 345.6 × 614.4 units, and the rounded-up page breaks the 3.125 grid.
    expect(scaleOf(pngPicture("p", { width: 1080, height: 1920 }, { width: 345.6, height: 614.4 }))).toBe(4);
    // 100 × 50 pixels drawn 100.5 units wide: the right edge is half a pixel off at scale 1.
    expect(scaleOf(pngPicture("p", { width: 100, height: 50 }, { width: 100.5, height: 50.25 }))).toBe(2);
  });

  it("copies an enlarged picture at the floor of 1", () => {
    expect(scaleOf(pngPicture("p", { width: 100, height: 50 }, { width: 200, height: 100 }))).toBe(1);
  });

  it("copies a flipped picture like the original", () => {
    // A flip stores the angle mirrored: 180 degrees for a picture that was upright.
    expect(scaleOf(pngPicture("p", { width: 200, height: 100 }, { width: 200, height: 100, rotation: 180 }))).toBe(1);
    expect(scaleOf(pngPicture("p", { width: 960, height: 480 }, { width: 640, height: 320, rotation: 180 }))).toBe(1.5);
  });

  it("doubles the scale for a picture turned by an angle that is not a quarter turn", () => {
    expect(scaleOf(pngPicture("p", { width: 200, height: 100 }, { width: 200, height: 100, rotation: 30 }))).toBe(2);
    expect(scaleOf(pngPicture("p", { width: 960, height: 480 }, { width: 640, height: 320, rotation: 30 }))).toBe(3);
  });

  it("keeps the picture's own scale when it is turned by a quarter turn", () => {
    expect(scaleOf(pngPicture("p", { width: 200, height: 100 }, { width: 200, height: 100, rotation: 90 }))).toBe(1);
    expect(scaleOf(pngPicture("p", { width: 200, height: 100 }, { width: 200, height: 100, rotation: -90 }))).toBe(1);
  });

  it("doubles the scale for a picture stretched one way", () => {
    // 200 × 100 pixels in a 200 × 200 frame: 1 and 0.5 pixels per unit.
    expect(scaleOf(pngPicture("p", { width: 200, height: 100 }, { width: 200, height: 200 }))).toBe(2);
    expect(scaleOf(pngPicture("p", { width: 200, height: 100 }, { width: 100, height: 100 }))).toBe(4);
  });

  it("reads a wrapped JPEG by its own pixels, with its orientation", () => {
    expect(scaleOf(jpegPicture("j", { width: 400, height: 200 }, 1, { width: 400, height: 200 }))).toBe(1);
    // Stored 200 × 400 and turned upright by orientation 6: 400 × 200 on the page.
    expect(scaleOf(jpegPicture("j", { width: 200, height: 400 }, 6, { width: 400, height: 200 }))).toBe(1);
    expect(scaleOf(jpegPicture("j", { width: 800, height: 400 }, 6, { width: 400, height: 800 }))).toBe(1);
    expect(scaleOf(jpegPicture("j", { width: 400, height: 800 }, 6, { width: 400, height: 200 }))).toBe(2);
  });

  it("keeps 4 for a picture that is a real SVG", () => {
    expect(scaleOf(svgPicture("s", { width: 200, height: 100 }))).toBe(4);
  });

  it("keeps 4 for a molecule, and for a picture beside one", () => {
    const molecule = insertNativeSingleBondMolecule(createEmptyDocument({ title: "M" }), { x: 300, y: 300 }).pages[0]!.objects[0]!;
    expect(molecule.type).toBe("molecule");
    expect(scaleOf(molecule)).toBe(4);
    expect(scaleOf(pngPicture("p", { width: 200, height: 100 }, { width: 200, height: 100 }), molecule)).toBe(4);
  });

  it("keeps 4 for a picture beside another drawn object", () => {
    const line = { ...pngPicture("l", { width: 20, height: 20 }, { width: 20, height: 20 }), graphicKind: "line" as const, data: {} };
    expect(scaleOf(pngPicture("p", { width: 200, height: 100 }, { width: 200, height: 100 }), line)).toBe(4);
  });

  it("keeps 4 when there is nothing to read", () => {
    expect(selectionClipboardRasterScale({ width: 100, height: 100, objects: [] })).toBe(4);
  });

  it("copies two pictures of one ratio at that ratio when both land on whole pixels", () => {
    expect(scaleOf(
      pngPicture("a", { width: 200, height: 100 }, { x: 50, y: 60, width: 200, height: 100 }),
      pngPicture("b", { width: 100, height: 50 }, { x: 300, y: 200, width: 100, height: 50 })
    )).toBe(1);
    // The second picture sits half a unit off the grid of the first.
    expect(scaleOf(
      pngPicture("a", { width: 200, height: 100 }, { x: 50, y: 60, width: 200, height: 100 }),
      pngPicture("b", { width: 100, height: 50 }, { x: 300.5, y: 200, width: 100, height: 50 })
    )).toBe(2);
  });

  it("doubles the scale for pictures of two ratios, the finer one setting it", () => {
    expect(scaleOf(
      pngPicture("a", { width: 200, height: 100 }, { x: 50, y: 60, width: 200, height: 100 }),
      pngPicture("b", { width: 400, height: 200 }, { x: 300, y: 200, width: 200, height: 100 })
    )).toBe(4);
    expect(scaleOf(
      pngPicture("a", { width: 200, height: 100 }, { x: 50, y: 60, width: 200, height: 100 }),
      pngPicture("b", { width: 300, height: 150 }, { x: 300, y: 200, width: 200, height: 100 })
    )).toBe(3);
  });
});

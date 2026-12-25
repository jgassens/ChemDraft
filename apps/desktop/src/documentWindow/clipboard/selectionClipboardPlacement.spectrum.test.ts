import { describe, expect, it } from "vitest";
import {
  applyPatch, applyPatches, createCustomPageLayout, type ChemDraftDocument, type DocumentObject, type DocumentPage, type GraphicObject
} from "@chemdraft/chem-core";
import { createNativeArtGraphicObject, createPhase4Document, documentObjectInteractionBounds, type SelectionBounds } from "../../documentWorkflow";
import { clearSelectionClipboardPastePoint, freeSpectrumPastePoint } from "./selectionClipboardPlacement";

type Box = { x: number; y: number; width: number; height: number };

const base = createPhase4Document("Spectrum placement");
const sized = (width: number, height: number): ChemDraftDocument =>
  applyPatch(base, { op: "updatePageLayout", pageId: base.pages[0]!.id, layout: createCustomPageLayout(width, height, "css-px") });

function rect(id: string, { x, y, width, height }: Box): GraphicObject {
  return { ...createNativeArtGraphicObject(base, { x, y }, "tool.art.rect")!, id, x, y, width, height };
}

function withObjects(document: ChemDraftDocument, objects: DocumentObject[]): DocumentPage {
  const pageId = document.pages[0]!.id;
  return applyPatches(document, objects.map(object => ({ op: "addObject" as const, pageId, object }))).pages[0]!;
}

/** The pasted spectrum: one frame, with the page point of its centre as its own. */
function pasted(width: number, height: number) {
  const object = rect("pasted", { x: 0, y: 0, width, height });
  const frame = documentObjectInteractionBounds(object, [object]);
  const bounds: SelectionBounds = { ...frame, centerX: frame.x + frame.width / 2, centerY: frame.y + frame.height / 2 };
  return { objects: [object], bounds };
}

/** The pasted frame with its centre at `point`. */
const frameAt = (paste: ReturnType<typeof pasted>, point: { x: number; y: number }): Box => ({
  x: paste.bounds.x + point.x - paste.bounds.centerX, y: paste.bounds.y + point.y - paste.bounds.centerY,
  width: paste.bounds.width, height: paste.bounds.height
});
const frameOf = (object: DocumentObject): Box => documentObjectInteractionBounds(object, [object]);
const overlaps = (a: Box, b: Box) =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1e-6;
/** The gap between two frames that do not overlap, along the axis they are apart on. */
const verticalGap = (a: Box, b: Box) => Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height));

describe("freeSpectrumPastePoint", () => {
  const page = (objects: DocumentObject[]) => withObjects(sized(1200, 900), objects);
  const middle = { x: 600, y: 450 };

  it("keeps the usual spot on an empty page and where nothing lies under the frame", () => {
    const paste = pasted(600, 300);
    expect(freeSpectrumPastePoint(paste, page([]), middle)).toBe(middle);
    const far = rect("far", { x: 10, y: 10, width: 100, height: 100 });
    expect(freeSpectrumPastePoint(paste, page([far]), middle)).toBe(middle);
  });

  it("moves to the nearest space straight above or below, 24 px from what is in the way", () => {
    const paste = pasted(600, 300);
    const block = rect("block", { x: 500, y: 420, width: 200, height: 100 });
    const point = freeSpectrumPastePoint(paste, page([block]), middle);
    const frame = frameAt(paste, point);
    expect(point.x).toBe(middle.x);
    expect(overlaps(frame, frameOf(block))).toBe(false);
    // Above is nearer than below here, and it sits 24 px off the block.
    expect(frame.y + frame.height).toBeLessThan(frameOf(block).y);
    expect(verticalGap(frame, frameOf(block))).toBeCloseTo(24, 6);
  });

  it("puts a second spectrum in the free half, touching nothing", () => {
    const paste = pasted(600, 300);
    const block = rect("block", { x: 500, y: 420, width: 200, height: 100 });
    const first = freeSpectrumPastePoint(paste, page([block]), middle);
    const firstDrawn = { ...rect("first", frameAt(paste, first)) };
    const second = freeSpectrumPastePoint(paste, page([block, firstDrawn]), middle);
    const frame = frameAt(paste, second);
    expect(frame.y).toBeGreaterThan(frameOf(block).y + frameOf(block).height);
    for (const other of [block, firstDrawn]) expect(overlaps(frame, frameOf(other))).toBe(false);
    expect(frame.y + frame.height).toBeLessThanOrEqual(900);
  });

  it("takes a free spot in view before a nearer one out of view", () => {
    const paste = pasted(600, 300);
    const block = rect("block", { x: 500, y: 420, width: 200, height: 100 });
    const lowerHalf = { x: 0, y: 450, width: 1200, height: 450 };
    const point = freeSpectrumPastePoint(paste, page([block]), middle, { view: lowerHalf });
    const frame = frameAt(paste, point);
    expect(frame.y).toBeGreaterThan(frameOf(block).y + frameOf(block).height);
    expect(overlaps(frame, frameOf(block))).toBe(false);
  });

  it("takes a free spot out of view rather than one that covers something", () => {
    const paste = pasted(600, 300);
    // The upper part is free but out of view; the lower part is taken.
    const lower = rect("lower", { x: 0, y: 400, width: 1200, height: 500 });
    const point = freeSpectrumPastePoint(paste, page([lower]), middle, { view: { x: 0, y: 450, width: 1200, height: 450 } });
    expect(overlaps(frameAt(paste, point), frameOf(lower))).toBe(false);
  });

  it("falls back to the helper's result when no spot on the page is free", () => {
    const paste = pasted(600, 300);
    const full = page([rect("full", { x: 0, y: 0, width: 1200, height: 900 })]);
    expect(freeSpectrumPastePoint(paste, full, middle)).toEqual(clearSelectionClipboardPastePoint(paste, full, middle));
  });

  it("leaves a small thing inside a large frame to the ordinary helper, which rates it clear", () => {
    const paste = pasted(200, 100);
    const large = page([rect("large", { x: 250, y: 100, width: 700, height: 700 })]);
    expect(clearSelectionClipboardPastePoint(paste, large, middle)).toBe(middle);
    const point = freeSpectrumPastePoint(paste, large, middle);
    expect(overlaps(frameAt(paste, point), frameOf(large.objects[0]!))).toBe(false);
  });

  describe("narrowed to the margins", () => {
    const letter = sized(816, 1056);
    const { left, right } = letter.pages[0]!.margin;
    const between = 816 - left - right;
    const margins = { left, right };

    it("keeps its left edge on the margin straight above or below", () => {
      const paste = pasted(between, 300);
      const usual = { x: left + between / 2, y: 528 };
      const block = rect("block", { x: 300, y: 500, width: 200, height: 100 });
      const point = freeSpectrumPastePoint(paste, withObjects(letter, [block]), usual, { margins });
      expect(frameAt(paste, point).x).toBeCloseTo(left, 6);
      expect(overlaps(frameAt(paste, point), frameOf(block))).toBe(false);
    });

    it("stays between the margins when it must step sideways", () => {
      const paste = pasted(300, 200);
      const usual = { x: left + 150, y: 528 };
      const tall = rect("tall", { x: left, y: 0, width: 300, height: 1056 });
      const point = freeSpectrumPastePoint(paste, withObjects(letter, [tall]), usual, { margins });
      const frame = frameAt(paste, point);
      expect(overlaps(frame, frameOf(tall))).toBe(false);
      expect(frame.x).toBeGreaterThanOrEqual(left - 1e-6);
      expect(frame.x + frame.width).toBeLessThanOrEqual(816 - right + 1e-6);
    });

    it("only moves up and down when the page between the margins is exactly its width", () => {
      const paste = pasted(between, 300);
      const usual = { x: left + between / 2, y: 528 };
      const side = rect("side", { x: 0, y: 0, width: 100, height: 1056 });
      const full = withObjects(letter, [rect("full", { x: 0, y: 0, width: 816, height: 1056 })]);
      expect(freeSpectrumPastePoint(paste, full, usual, { margins }).x).toBeCloseTo(usual.x, 6);
      const beside = withObjects(letter, [side]);
      expect(freeSpectrumPastePoint(paste, beside, usual, { margins }).x).toBeCloseTo(usual.x, 6);
    });
  });
});

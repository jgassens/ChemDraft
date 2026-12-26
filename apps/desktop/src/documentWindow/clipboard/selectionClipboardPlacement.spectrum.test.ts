// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  applyPatch, applyPatches, createCustomPageLayout, type ChemDraftDocument, type DocumentObject, type DocumentPage, type GraphicObject
} from "@chemdraft/chem-core";
import {
  createNativeArtGraphicObject, createPhase4Document, documentObjectInteractionBounds, parseSelectionClipboardPayload, type SelectionBounds
} from "../../documentWorkflow";
import { copyOf, manySignalsSpectrum } from "../../plugins/nmrSpectrumCopy.testUtils";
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

  describe("straight above or below", () => {
    const paste = () => pasted(600, 300);
    const frameOfPoint = (point: { x: number; y: number }) => frameAt(paste(), point);

    it("fits a gap that is tall enough only without the full 24 px, equally far from both sides", () => {
      // The gap between the two blocks is 320 px, the frame is 300 px: 10 px are left on each side.
      const upper = rect("upper", { x: 0, y: 0, width: 1200, height: 250 });
      const lower = rect("lower", { x: 0, y: 570, width: 1200, height: 330 });
      const point = freeSpectrumPastePoint(paste(), page([upper, lower]), middle);
      const frame = frameOfPoint(point);
      expect(frame.y).toBeCloseTo(frameOf(upper).y + frameOf(upper).height + 10, 6);
      expect(verticalGap(frame, frameOf(upper))).toBeCloseTo(10, 6);
      expect(verticalGap(frame, frameOf(lower))).toBeCloseTo(10, 6);
    });

    it("fits a gap that is exactly as tall as the frame, touching both sides", () => {
      const upper = rect("upper", { x: 0, y: 0, width: 1200, height: 300 });
      const lower = rect("lower", { x: 0, y: 600, width: 1200, height: 300 });
      const point = freeSpectrumPastePoint(paste(), page([upper, lower]), middle);
      const frame = frameOfPoint(point);
      expect(frame.y).toBeCloseTo(frameOf(upper).y + frameOf(upper).height, 6);
      expect(overlaps(frame, frameOf(upper))).toBe(false);
      expect(overlaps(frame, frameOf(lower))).toBe(false);
    });

    it("keeps the usual y inside a roomy gap, 24 px from what bounds it", () => {
      // Free from 50 down; the usual spot is crossed by a thin bar in its column, 40 px above that is free to move in.
      const bar = rect("bar", { x: 500, y: 440, width: 200, height: 20 });
      const top = rect("top", { x: 0, y: 0, width: 1200, height: 50 });
      const point = freeSpectrumPastePoint(paste(), page([top, bar]), middle);
      const frame = frameOfPoint(point);
      expect(verticalGap(frame, frameOf(bar))).toBeCloseTo(24, 6);
      expect(overlaps(frame, frameOf(bar))).toBe(false);
      expect(overlaps(frame, frameOf(top))).toBe(false);
    });

    it("sees through objects that overlap or nest in the column", () => {
      const outer = rect("outer", { x: 400, y: 300, width: 400, height: 300 });
      const inner = rect("inner", { x: 450, y: 350, width: 100, height: 100 });
      const crossing = rect("crossing", { x: 700, y: 550, width: 200, height: 200 });
      const beside = rect("beside", { x: 0, y: 0, width: 100, height: 900 });
      const objects = [outer, inner, crossing, beside];
      const point = freeSpectrumPastePoint(paste(), page(objects), middle);
      const frame = frameOfPoint(point);
      expect(point.x).toBe(middle.x);
      for (const object of objects) expect(overlaps(frame, frameOf(object))).toBe(false);
      // The merged stretch is 300 to 750: above has 300 px, which fits exactly; below has 150 px, which does not.
      expect(frame.y + frame.height).toBeLessThanOrEqual(300 + 1e-6);
    });

    it("looks past a gap that is too small for the next one", () => {
      const rows = [0, 330, 660].map((y, index) => rect(`row${index}`, { x: 0, y, width: 1200, height: 280 }));
      const point = freeSpectrumPastePoint(paste(), page(rows), middle);
      // The gaps of 50 px between the rows are too small; the 40 px left at the bottom is too. Nothing is free.
      expect(point).toEqual(clearSelectionClipboardPastePoint(paste(), page(rows), middle));
    });

    it("keeps to the page: no frame hangs over its edge", () => {
      const block = rect("block", { x: 500, y: 100, width: 200, height: 700 });
      const point = freeSpectrumPastePoint(pasted(600, 100), page([block]), { x: 600, y: 450 });
      const frame = frameAt(pasted(600, 100), point);
      expect(overlaps(frame, frameOf(block))).toBe(false);
      expect(frame.y).toBeGreaterThanOrEqual(-1e-6);
      expect(frame.y + frame.height).toBeLessThanOrEqual(900 + 1e-6);
    });

    it("counts a group's frame as taken", () => {
      const a = rect("a", { x: 500, y: 100, width: 50, height: 50 });
      const b = rect("b", { x: 650, y: 650, width: 50, height: 50 });
      // Without the group the gap between the two squares would take the frame; the group's frame covers it.
      const group: DocumentObject = { id: "group", type: "group", x: 500, y: 100, width: 200, height: 600, rotation: 0, style: {},
        childObjectIds: ["a", "b"] };
      const tall = (objects: DocumentObject[]) => withObjects(sized(1200, 1400), objects);
      const grouped = tall([a, b, group]);
      const point = freeSpectrumPastePoint(paste(), grouped, middle);
      const frame = frameOfPoint(point);
      const groupFrame = documentObjectInteractionBounds(grouped.objects.find(object => object.id === "group")!, grouped.objects);
      expect(overlaps(frame, groupFrame)).toBe(false);
      expect(groupFrame.height).toBeGreaterThan(500);
      expect(freeSpectrumPastePoint(paste(), tall([a, b]), middle)).toBe(middle);
    });
  });

  describe("a full page", () => {
    it("is the helper's result, and every other spot is refused too", () => {
      const paste = pasted(600, 300);
      const tiles = [0, 1, 2].flatMap(row => [0, 1].map(column =>
        rect(`tile${row}${column}`, { x: column * 600, y: row * 300, width: 600, height: 300 })));
      const full = page(tiles);
      expect(freeSpectrumPastePoint(paste, full, middle, { view: { x: 0, y: 0, width: 1200, height: 450 } }))
        .toEqual(clearSelectionClipboardPastePoint(paste, full, middle, { view: { x: 0, y: 0, width: 1200, height: 450 } }));
    });
  });

  describe("a spectrum of 200 signals on a crowded page", () => {
    const spectrum = (() => {
      const copy = copyOf(manySignalsSpectrum(200));
      const payload = parseSelectionClipboardPayload(copy.selectionText!)!;
      return { payload, paste: { objects: payload.objects as DocumentObject[], bounds: payload.bounds } };
    })();
    const big = sized(1400, 2400);
    const usual = { x: 700, y: 1200 };
    /** A small molecule-sized block per cell, at a seeded pseudo-random spot. */
    const scattered = (count: number) => {
      let seed = 7;
      const next = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
      return Array.from({ length: count }, (_, index) =>
        rect(`s${index}`, { x: next() * 1380, y: next() * 2380, width: 20, height: 20 }));
    };

    it("returns the fallback point within 2 seconds when 2000 scattered objects leave no free spot", () => {
      const crowded = withObjects(big, scattered(2000));
      const start = performance.now();
      const point = freeSpectrumPastePoint(spectrum.paste, crowded, usual);
      expect(performance.now() - start).toBeLessThan(2000);
      expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    });

    it("covers nothing when a spot straight above or below exists", () => {
      // Scattered objects stay beside the column; a block across the usual spot and a bar at the top take the rest.
      const beside = scattered(2000).map(object => ({ ...object, x: object.x % 300 }) as GraphicObject);
      const block = rect("block", { x: 300, y: 1000, width: 800, height: 400 });
      const bar = rect("bar", { x: 0, y: 0, width: 1400, height: 200 });
      const crowded = withObjects(big, [...beside, block, bar]);
      const point = freeSpectrumPastePoint(spectrum.paste, crowded, usual);
      const { bounds } = spectrum.payload;
      const frame = { x: bounds.x + point.x - bounds.centerX, y: bounds.y + point.y - bounds.centerY, width: bounds.width, height: bounds.height };
      expect(point.x).toBe(usual.x);
      for (const object of [block, bar]) expect(overlaps(frame, frameOf(object))).toBe(false);
      expect(frame.y).toBeGreaterThanOrEqual(-1e-6);
      expect(frame.y + frame.height).toBeLessThanOrEqual(2400 + 1e-6);
    });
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

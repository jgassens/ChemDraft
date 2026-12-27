import { describe, expect, it, vi } from "vitest";
import { withoutModel3d, type ChemDraftDocument, type DocumentObject, type MoleculeObject } from "@chemdraft/chem-core";
import { storedModel3dOnPage } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import type { AssistantRect, AssistantToolContext } from "./AssistantToolContext";
import { callAssistantTool } from "./assistantTools";
import { ASSISTANT_GAP, RELATIVE_GAP, objectRect, overlaps, unionRects } from "./placement";
import { moleculeFixture, testContext } from "./tools/testContext";
import { COVERED_READING_LIMIT_MS, readCoveredRects, translateObject } from "./writeBuilder";

// A US Letter page with 36 px margins: content is 36..576 by 36..756. The whole page is in view
// unless a test scrolls or zooms it.
const PAGE = { width: 612, height: 792 };
const FULL_VIEW: AssistantRect = { x: 0, y: 0, width: 612, height: 792 };

function setup(options: { viewport?: AssistantRect; windows?: AssistantToolContext["getCoveredRects"] | readonly AssistantRect[];
  objects?: (document: ChemDraftDocument) => DocumentObject[] } = {}) {
  const fixture = testContext(false);
  const { context } = fixture;
  const document = structuredClone(context.getDocument()!);
  const page = document.pages[0]!;
  Object.assign(page, { ...PAGE, margin: { top: 36, right: 36, bottom: 36, left: 36 } });
  Object.assign(page.layout, { presetId: "custom", widthPx: 612, heightPx: 792,
    marginTopPx: 36, marginRightPx: 36, marginBottomPx: 36, marginLeftPx: 36 });
  page.objects = options.objects?.(document) ?? [];
  fixture.replace(document);
  context.getViewportRect = vi.fn(() => options.viewport ?? FULL_VIEW);
  const windows = options.windows;
  if (windows) context.getCoveredRects = vi.fn(typeof windows === "function" ? windows : async () => windows);
  return { ...fixture, context, getCoveredRects: context.getCoveredRects as ReturnType<typeof vi.fn> | undefined };
}

const objectsOf = (context: AssistantToolContext) => context.getDocument()!.pages[0]!.objects;
const newObjects = (context: AssistantToolContext, before: readonly string[]) =>
  objectsOf(context).filter(object => !before.includes(object.id));

async function insert(context: AssistantToolContext, name: string, input: unknown) {
  const before = objectsOf(context).map(object => object.id);
  const result = await callAssistantTool(context, name, input);
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const added = newObjects(context, before);
  return { result, added, bounds: unionRects(added.map(objectRect)) };
}

/** Where the same call lands with no window reading at all: the spot of today. */
async function spotOfToday(name: string, input: unknown, options: Parameters<typeof setup>[0] = {}) {
  const { context } = setup({ ...options, windows: undefined });
  return (await insert(context, name, input)).bounds;
}

function expectInside(rect: AssistantRect, area: AssistantRect) {
  expect(rect.x).toBeGreaterThanOrEqual(area.x - 1e-6);
  expect(rect.y).toBeGreaterThanOrEqual(area.y - 1e-6);
  expect(rect.x + rect.width).toBeLessThanOrEqual(area.x + area.width + 1e-6);
  expect(rect.y + rect.height).toBeLessThanOrEqual(area.y + area.height + 1e-6);
}

const caption = { text: "Assistant caption" };
const MIDDLE: AssistantRect = { x: 206, y: 296, width: 200, height: 200 };

describe("assistant drawings keep clear of floating windows", () => {
  it("lands beside a window over the middle of the visible page, in view and on the page", async () => {
    const today = await spotOfToday("insert_text", caption);
    expect(overlaps(today, MIDDLE)).toBe(true);
    const { context, getCoveredRects } = setup({ windows: [MIDDLE] });
    const { bounds } = await insert(context, "insert_text", caption);
    expect(overlaps(bounds, MIDDLE)).toBe(false);
    expectInside(bounds, { x: 36, y: 36, width: 540, height: 720 });
    expect(getCoveredRects).toHaveBeenCalledTimes(1);
    expect(getCoveredRects).toHaveBeenCalledWith("tab_pinned");
    expect(context.confirmPageGrowth).not.toHaveBeenCalled();
    expect(context.getDocument()!.pages[0]!).toMatchObject(PAGE);
    // One write, so one undo entry, as without a window.
    expect(context.write).toHaveBeenCalledTimes(1);
  });

  it("lands right of a window over the left part", async () => {
    const left = { x: 0, y: 0, width: 330, height: 792 };
    const { context } = setup({ windows: [left] });
    const { bounds } = await insert(context, "insert_text", caption);
    expect(bounds.x).toBeGreaterThanOrEqual(330);
    expectInside(bounds, FULL_VIEW);
  });

  it("lands left of a window over the right part", async () => {
    const right = { x: 280, y: 0, width: 332, height: 792 };
    const { context } = setup({ windows: [right] });
    const { bounds } = await insert(context, "insert_text", caption);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(280);
    expectInside(bounds, FULL_VIEW);
  });

  it("keeps clear of two windows at once", async () => {
    const second = { x: 406, y: 0, width: 206, height: 792 };
    const { context } = setup({ windows: [MIDDLE, second] });
    const { bounds } = await insert(context, "insert_text", caption);
    expect(overlaps(bounds, MIDDLE)).toBe(false);
    expect(overlaps(bounds, second)).toBe(false);
    expectInside(bounds, FULL_VIEW);
  });

  it("keeps the spot of today when windows cover everything", async () => {
    const today = await spotOfToday("insert_text", caption);
    const { context } = setup({ windows: [FULL_VIEW] });
    const { bounds } = await insert(context, "insert_text", caption);
    expect(bounds).toEqual(today);
    expect(context.confirmPageGrowth).not.toHaveBeenCalled();
    expect(context.getDocument()!.pages[0]!).toMatchObject(PAGE);
  });

  it("keeps the spot of today when the only clear room is outside the view", async () => {
    const viewport = { x: 100, y: 100, width: 300, height: 300 };
    const today = await spotOfToday("insert_text", caption, { viewport });
    // The window covers the whole view; the page has room outside it.
    const covering = setup({ viewport, windows: [viewport] });
    expect((await insert(covering.context, "insert_text", caption)).bounds).toEqual(today);
    // A sliver of 20 px is left in view: too small, so the spot of today again.
    const sliver = setup({ viewport, windows: [{ x: 100, y: 100, width: 280, height: 300 }] });
    expect((await insert(sliver.context, "insert_text", caption)).bounds).toEqual(today);
    expect(sliver.context.confirmPageGrowth).not.toHaveBeenCalled();
  });

  it("keeps the spot of today when the only clear room in view is closer than 56 px to another drawing", async () => {
    const plain = await spotOfToday("insert_text", caption);
    const { width, height } = plain;
    // Windows leave one hole; inside it the caption fits 12 px from the windows, but only 55 px or less from the
    // neighbour on its right. Closer spacing to a drawing is never used to get clear of a window.
    const hole = { x: 43, y: 43, width: width + 40, height: height + 40 };
    const windows = [
      { x: 0, y: 0, width: 612, height: hole.y },
      { x: 0, y: hole.y + hole.height, width: 612, height: 792 - hole.y - hole.height },
      { x: 0, y: hole.y, width: hole.x, height: hole.height },
      { x: hole.x + hole.width, y: hole.y, width: 612 - hole.x - hole.width, height: hole.height }
    ];
    const neighbourAt = { x: 110 + width, y: 100 };
    const objects = (document: ChemDraftDocument) => {
      const molecule = moleculeFixture(document);
      const rect = objectRect(molecule);
      return [translateObject(molecule, neighbourAt.x - rect.x, neighbourAt.y - rect.y)];
    };
    const today = await spotOfToday("insert_text", caption, { objects });
    expect(windows.some(window => overlaps(today, window))).toBe(true);
    const { context, getCoveredRects } = setup({ objects, windows });
    expect((await insert(context, "insert_text", caption)).bounds).toEqual(today);
    expect(getCoveredRects).toHaveBeenCalledTimes(1);
  });

  it("moves 56 px clear of another drawing but may stand 12 px from a window", async () => {
    const left = { x: 0, y: 0, width: 330, height: 792 };
    const objects = (document: ChemDraftDocument) => {
      const molecule = moleculeFixture(document);
      const rect = objectRect(molecule);
      return [translateObject(molecule, 400 - rect.x, 36 - rect.y)];
    };
    const { context } = setup({ objects, windows: [left] });
    const neighbour = objectRect(objectsOf(context)[0]!);
    const { bounds } = await insert(context, "insert_text", caption);
    expect(overlaps(bounds, left)).toBe(false);
    expect(bounds.x).toBeCloseTo(330 + RELATIVE_GAP, 6);
    expect(overlaps(bounds, neighbour, ASSISTANT_GAP - 1e-6)).toBe(false);
  });

  it("keeps a drawing that is not under a window where it is today", async () => {
    const today = await spotOfToday("insert_text", caption);
    const aside = { x: 0, y: 0, width: 60, height: 60 };
    const { context } = setup({ windows: [aside] });
    expect((await insert(context, "insert_text", caption)).bounds).toEqual(today);
  });

  it.each([
    ["no reading", undefined],
    ["unknown positions", async () => undefined],
    ["a refused reading", async () => { throw new Error("Only the document window can read canvas occlusion geometry"); }],
    ["a reading that throws at once", () => { throw new Error("no native side"); }],
    ["a reading of nothing", async () => []]
  ] as [string, AssistantToolContext["getCoveredRects"] | undefined][])("places as today with %s", async (_label, windows) => {
    const today = await spotOfToday("insert_text", caption);
    const { context } = setup({ windows });
    expect((await insert(context, "insert_text", caption)).bounds).toEqual(today);
  });

  it("does not wait for a late reading, and places as today", async () => {
    const today = await spotOfToday("insert_text", caption);
    let answer: ((rects: AssistantRect[]) => void) | undefined;
    const { context } = setup({ windows: () => new Promise<AssistantRect[]>(resolve => { answer = resolve; }) });
    const started = performance.now();
    const { bounds } = await insert(context, "insert_text", caption);
    expect(performance.now() - started).toBeLessThan(COVERED_READING_LIMIT_MS + 700);
    expect(bounds).toEqual(today);
    answer?.([MIDDLE]);
  });

  it("stays where it is asked for next to an object, also under a window", async () => {
    const objects = (document: ChemDraftDocument) => [moleculeFixture(document)];
    const document = setup({ objects }).context.getDocument()!;
    const anchor = document.pages[0]!.objects[0]!;
    const windowOverAll = [{ x: 0, y: 0, width: 612, height: 792 }];
    const besideWindow = [MIDDLE, { x: 0, y: 0, width: 612, height: 296 }];
    for (const [name, input] of [
      ["insert_text", { text: "Note", relativeTo: { objectId: anchor.id, side: "right" } }],
      ["insert_table", { columns: [{ header: "A" }], rows: [["1"]], besideObjectId: anchor.id }]
    ] as const) {
      const today = await spotOfToday(name, input, { objects });
      for (const windows of [windowOverAll, besideWindow]) {
        const { context, getCoveredRects } = setup({ objects, windows });
        expect((await insert(context, name, input)).bounds).toEqual(today);
        expect(getCoveredRects).not.toHaveBeenCalled();
      }
    }
  });

  it.each([
    ["beside an object", { relativeTo: "second", side: "below" }],
    ["by given coordinates", { by: { dx: 60, dy: -40 } }]
  ] as const)("moves %s exactly as asked, without reading the windows", async (_label, to) => {
    const objects = (document: ChemDraftDocument) => {
      const first = moleculeFixture(document);
      return "by" in to ? [first] : [first, { ...translateObject(first, 120, 0), id: "second" }];
    };
    const run = async (windows?: readonly AssistantRect[]) => {
      const fixture = setup({ objects, windows });
      // `by` is a layout tool of API 0.1.33.
      fixture.context.plugin.apiVersion = "^0.1.33";
      const id = objectsOf(fixture.context)[0]!.id;
      fixture.context.getSelectionAtSend = () => [id];
      const result = await callAssistantTool(fixture.context, "move_objects", { objectIds: [id], to });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      return { ...fixture, rect: objectRect(objectsOf(fixture.context)[0]!) };
    };
    const expected = await run();
    const { rect, getCoveredRects } = await run([FULL_VIEW]);
    expect(rect).toEqual(expected.rect);
    expect(getCoveredRects).not.toHaveBeenCalled();
  });

  it("arranges moved objects clear of a window when they are free to go anywhere", async () => {
    const objects = (document: ChemDraftDocument) => {
      const first = moleculeFixture(document);
      return [first, { ...translateObject(first, 40, 300), id: "second" }];
    };
    const ids = setup({ objects }).context.getDocument()!.pages[0]!.objects.map(object => object.id);
    const { context, getCoveredRects } = setup({ objects, windows: [MIDDLE] });
    context.getSelectionAtSend = () => ids;
    const result = await callAssistantTool(context, "move_objects", { objectIds: ids, to: { arrange: "row" } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    for (const object of objectsOf(context)) expect(overlaps(objectRect(object), MIDDLE)).toBe(false);
    expect(getCoveredRects).toHaveBeenCalledTimes(1);
  });

  it("moves one call's cells together, keeping their arrangement, and reads the windows once", async () => {
    const items = [{ kind: "molecule", smiles: "CC" }, { kind: "molecule", smiles: "CC" }, { kind: "molecule", smiles: "CC" }];
    // Several cells are packed from the top left of the visible page; the window sits there.
    const topLeft = { x: 0, y: 0, width: 300, height: 200 };
    const plain = setup();
    const today = (await insert(plain.context, "insert_structures", { items, arrangement: "row" })).added;
    expect(today.some(object => overlaps(objectRect(object), topLeft))).toBe(true);
    const { context, getCoveredRects } = setup({ windows: [topLeft] });
    const { added } = await insert(context, "insert_structures", { items, arrangement: "row" });
    expect(added).toHaveLength(3);
    const offsets = added.map((object, index) => ({ dx: objectRect(object).x - objectRect(today[index]!).x,
      dy: objectRect(object).y - objectRect(today[index]!).y }));
    for (const offset of offsets) {
      expect(offset.dx).toBeCloseTo(offsets[0]!.dx, 6);
      expect(offset.dy).toBeCloseTo(offsets[0]!.dy, 6);
    }
    for (const object of added) {
      expect(overlaps(objectRect(object), topLeft)).toBe(false);
      expectInside(objectRect(object), FULL_VIEW);
    }
    expect(getCoveredRects).toHaveBeenCalledTimes(1);
    expect(context.write).toHaveBeenCalledTimes(1);
  });

  it("finds the first drawing of an answer where it really is, and reports the ids of the final place", async () => {
    const { context, getCoveredRects } = setup({ windows: [MIDDLE] });
    const first = await insert(context, "insert_text", { text: "First" });
    const second = await insert(context, "insert_text", { text: "Second" });
    expect(getCoveredRects).toHaveBeenCalledTimes(2);
    for (const call of [first, second]) {
      expect(call.result.structuredContent?.objectIds).toEqual(call.added.map(object => object.id));
      expect(overlaps(call.bounds, MIDDLE)).toBe(false);
    }
    // The second is placed against the first's place in the document, not against the spot of today.
    expect(overlaps(second.bounds, first.bounds)).toBe(false);
    expect(objectRect(objectsOf(context).find(object => object.id === first.added[0]!.id)!)).toEqual(first.bounds);
  });

  it("places a replaced structure clear of a window unless it keeps its position", async () => {
    const objects = (document: ChemDraftDocument) => [translateObject(moleculeFixture(document), 56, 146)];
    const id = setup({ objects }).context.getDocument()!.pages[0]!.objects[0]!.id;
    const free = setup({ objects, windows: [MIDDLE] });
    free.context.getSelectionAtSend = () => [id];
    expect((await callAssistantTool(free.context, "edit_structure", { objectId: id, smiles: "CC", keepPosition: false })).isError).not.toBe(true);
    expect(overlaps(objectRect(objectsOf(free.context)[0]!), MIDDLE)).toBe(false);
    expect(free.getCoveredRects).toHaveBeenCalledTimes(1);
    const kept = setup({ objects, windows: [MIDDLE] });
    kept.context.getSelectionAtSend = () => [id];
    expect((await callAssistantTool(kept.context, "edit_structure", { objectId: id, smiles: "CC" })).isError).not.toBe(true);
    expect(kept.getCoveredRects).not.toHaveBeenCalled();
  });

  it("keeps clear within a scrolled view", async () => {
    const viewport = { x: 300, y: 400, width: 250, height: 250 };
    const window = { x: 375, y: 475, width: 100, height: 100 };
    const today = await spotOfToday("insert_text", caption, { viewport });
    expect(overlaps(today, window)).toBe(true);
    const { context } = setup({ viewport, windows: [window] });
    const { bounds } = await insert(context, "insert_text", caption);
    expect(overlaps(bounds, window)).toBe(false);
    expectInside(bounds, viewport);
  });

  it("keeps clear within a zoomed view, where the window takes more of the page", async () => {
    // At 300 % the canvas shows about a third of the page in each direction.
    const viewport = { x: 200, y: 260, width: 204, height: 264 };
    const window = { x: 200, y: 260, width: 90, height: 264 };
    const { context } = setup({ viewport, windows: [window] });
    const { bounds } = await insert(context, "insert_text", { text: "Zoomed" });
    expect(overlaps(bounds, window)).toBe(false);
    expectInside(bounds, viewport);
  });
});

// A stored 3D model can be moved away from its drawing; the page draws it there, so new drawings keep off it.
// Every caffeine drawing below sits at the bottom right of the page content, its model moved elsewhere.
const AT_BOTTOM_RIGHT = { x: 450, y: 650 };
const modelBounds = (molecule: MoleculeObject) => storedModel3dOnPage(storedModel3dPage([molecule]))!.models.get(molecule)!.bounds;
const items = [{ kind: "molecule", smiles: "CC" }, { kind: "molecule", smiles: "CC" }, { kind: "molecule", smiles: "CC" }];
// One structure goes first to the middle of the view, the cells of a grid from its top left: the model is moved
// there, or (with a window covering that first spot) just past the window, where the move clear of it goes first.
const writes = [
  { name: "one structure", input: { items: items.slice(0, 1) }, model: { x: -140, y: -225 },
    window: { x: 0, y: 0, width: 330, height: 792 }, modelPastWindow: { x: -40, y: -225 } },
  { name: "a grid of several", input: { items, arrangement: "grid" }, model: { x: -345, y: -529 },
    window: { x: 0, y: 0, width: 180, height: 220 }, modelPastWindow: { x: -185, y: -529 } }
] as const;

describe("assistant drawings keep clear of stored 3D models", () => {
  for (const write of writes) {
    it(`places ${write.name} off a model moved beside its drawing`, async () => {
      const molecule = stored("caffeine", { ...AT_BOTTOM_RIGHT, view: { offset: write.model }, show: "both" });
      const model = modelBounds(molecule);
      expectInside(model, { x: 36, y: 36, width: 540, height: 720 });
      // Measured by its drawing alone (as before), the first spot is on the model.
      const before = (await insert(setup({ objects: () => [withoutModel3d(molecule)] }).context, "insert_structures", write.input)).added;
      expect(before.some(object => overlaps(objectRect(object), model))).toBe(true);
      const { context } = setup({ objects: () => [molecule] });
      const { added } = await insert(context, "insert_structures", write.input);
      expect(added.length).toBe(write.input.items.length);
      for (const object of added) {
        expect(overlaps(objectRect(object), model)).toBe(false);
        expect(overlaps(objectRect(object), objectRect(molecule))).toBe(false);
      }
    });

    it(`moves ${write.name} clear of a window and off a model beside its drawing`, async () => {
      const molecule = stored("caffeine", { ...AT_BOTTOM_RIGHT, view: { offset: write.modelPastWindow }, show: "both" });
      const model = modelBounds(molecule);
      const corner = write.window;
      expect(overlaps(model, corner)).toBe(false);
      // The first spot is under the window, and measured by its drawing alone the move clear of it lands on the model.
      const today = (await insert(setup({ objects: () => [molecule] }).context, "insert_structures", write.input)).added;
      expect(today.some(object => overlaps(objectRect(object), corner))).toBe(true);
      const before = (await insert(setup({ objects: () => [withoutModel3d(molecule)], windows: [corner] }).context,
        "insert_structures", write.input)).added;
      expect(before.some(object => overlaps(objectRect(object), model))).toBe(true);
      const { context, getCoveredRects } = setup({ objects: () => [molecule], windows: [corner] });
      const { added } = await insert(context, "insert_structures", write.input);
      expect(getCoveredRects).toHaveBeenCalledTimes(1);
      for (const object of added) {
        expect(overlaps(objectRect(object), corner)).toBe(false);
        expect(overlaps(objectRect(object), model)).toBe(false);
        expect(overlaps(objectRect(object), objectRect(molecule))).toBe(false);
      }
    });
  }

  it("counts a model that stands in for its drawing by the model's place", async () => {
    // The model is drawn in the middle of the view and its drawing, at the bottom right, is hidden.
    const atModel = stored("caffeine", { ...AT_BOTTOM_RIGHT, view: { offset: writes[0].model } });
    expect(storedModel3dOnPage(storedModel3dPage([atModel]))!.models.get(atModel)!.hidesDrawing).toBe(true);
    const { context } = setup({ objects: () => [atModel] });
    const { added } = await insert(context, "insert_structures", { items: items.slice(0, 1) });
    expect(overlaps(objectRect(added[0]!), modelBounds(atModel))).toBe(false);
    // The model's place counts: measured by its hidden drawing, the write would have landed on the model.
    const before = (await insert(setup({ objects: () => [withoutModel3d(atModel)] }).context, "insert_structures",
      { items: items.slice(0, 1) })).bounds;
    expect(overlaps(before, modelBounds(atModel))).toBe(true);
    // A hidden drawing in the middle of the view takes no room: the write lands where it lands on an empty page.
    const hidden = stored("caffeine", { x: 306, y: 400, view: { offset: { x: 159, y: 281 } } });
    expect(overlaps(modelBounds(hidden), objectRect(hidden))).toBe(false);
    const empty = (await insert(setup().context, "insert_structures", { items: items.slice(0, 1) })).bounds;
    expect(overlaps(empty, objectRect(hidden))).toBe(true);
    expect((await insert(setup({ objects: () => [hidden] }).context, "insert_structures", { items: items.slice(0, 1) })).bounds)
      .toEqual(empty);
  });

  it("places as before on a page with no model drawn", async () => {
    // A molecule without a model, or with one not drawn, takes exactly its objectRect, as a plain box of that size does.
    const plain = withoutModel3d(stored("caffeine", { x: 150, y: 120 }));
    const flat = stored("caffeine", { x: 150, y: 120, view: { offset: { x: 200, y: 300 } }, show: "2d" });
    const rect = objectRect(plain);
    const box: DocumentObject = { id: "box", type: "graphic", graphicKind: "rect", ...rect, rotation: 0, style: {}, data: {} };
    expect(objectRect(box)).toEqual(rect);
    for (const windows of [undefined, [MIDDLE]]) {
      for (const write of writes) {
        const expected = (await insert(setup({ objects: () => [box], windows }).context, "insert_structures", write.input)).added
          .map(objectRect);
        for (const molecule of [plain, flat]) {
          const { added } = await insert(setup({ objects: () => [molecule], windows }).context, "insert_structures", write.input);
          expect(added.map(objectRect)).toEqual(expected);
        }
      }
    }
  });
});

describe("readCoveredRects", () => {
  it("reads once for the tool's tab and drops rectangles that are not real", async () => {
    const { context } = setup({ windows: [MIDDLE, { x: Number.NaN, y: 0, width: 10, height: 10 },
      { x: 0, y: 0, width: 0, height: 10 }, { x: 0, y: 0, width: 10, height: -1 }] });
    expect(await readCoveredRects(context)).toEqual([MIDDLE]);
    expect(context.getCoveredRects).toHaveBeenCalledWith("tab_pinned");
  });

  it("gives up after its limit and takes over a late failure", async () => {
    vi.useFakeTimers();
    try {
      let fail: ((error: Error) => void) | undefined;
      const { context } = setup({ windows: () => new Promise<AssistantRect[]>((_, reject) => { fail = reject; }) });
      const reading = readCoveredRects(context);
      await vi.advanceTimersByTimeAsync(COVERED_READING_LIMIT_MS);
      expect(await reading).toBeUndefined();
      fail?.(new Error("late"));
      await vi.advanceTimersByTimeAsync(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays well under a second", () => {
    expect(COVERED_READING_LIMIT_MS).toBeLessThanOrEqual(500);
  });
});

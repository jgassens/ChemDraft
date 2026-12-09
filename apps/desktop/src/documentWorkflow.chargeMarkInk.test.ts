import { describe, expect, it } from "vitest";
import { objectFrameBoundsForPageFit } from "@chemdraft/layout-engine";
import { applyPatches, type ElectronMarkObject } from "@chemdraft/chem-core";
import { copyAsScopedDocument, createPhase4Document, moveDocumentObject } from "./documentWorkflow";

function radicalMark(size: number, strokeWidth: number | undefined, x: number, y: number): ElectronMarkObject {
  return { id: "mark", type: "electron-mark", x, y, width: size, height: size, rotation: 0,
    style: strokeWidth === undefined ? {} : { strokeWidth }, markKind: "charge", charge: 2, radical: true,
    anchor: { kind: "point", point: { x: x + size / 2, y: y + size / 2 } } };
}

function documentWith(mark: ElectronMarkObject) {
  const document = createPhase4Document("Charge mark ink");
  const page = document.pages[0]!;
  return { page, document: applyPatches(document, [
    { op: "addObject", pageId: page.id, object: mark },
    { op: "setSelection", pageId: page.id, objectIds: [] }
  ]) };
}

describe("a charge mark's ink in Copy As and keep-on-page", () => {
  it("crops an unrotated 72 px 2+ radical mark to its whole ink box (frame joined with ink)", () => {
    const mark = radicalMark(72, 5.5, 300, 300);
    const ink = objectFrameBoundsForPageFit(mark);
    // The dot is drawn left of the stored frame, so a frame crop would cut it off.
    expect(ink.x).toBeLessThan(mark.x);
    const scoped = copyAsScopedDocument(documentWith(mark).document).pages[0]!;
    const copied = scoped.objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
    const copiedInk = objectFrameBoundsForPageFit(copied);
    expect(copiedInk.x).toBeGreaterThanOrEqual(16 - 1e-6);
    expect(copiedInk.y).toBeGreaterThanOrEqual(16 - 1e-6);
    expect(copiedInk.x + copiedInk.width).toBeLessThanOrEqual(scoped.width - 16 + 1e-6);
    expect(copiedInk.y + copiedInk.height).toBeLessThanOrEqual(scoped.height - 16 + 1e-6);
    expect(scoped.width).toBeCloseTo(ink.width + 32, 6);
    expect(scoped.height).toBeCloseTo(ink.height + 32, 6);
  });

  it("keeps a default 18 px 2+ radical mark's dot on the page at every page edge", () => {
    const { page, document } = documentWith(radicalMark(18, undefined, 300, 300));
    const targets = [
      { x: page.width + 500, y: 300 }, { x: -500, y: 300 },
      { x: 300, y: page.height + 500 }, { x: 300, y: -500 }
    ];
    for (const target of targets) {
      const moved = moveDocumentObject(document, "mark", target);
      const mark = moved.pages[0]!.objects.find((object): object is ElectronMarkObject => object.id === "mark")!;
      const ink = objectFrameBoundsForPageFit(mark);
      expect(ink.x).toBeGreaterThanOrEqual(-1e-6);
      expect(ink.y).toBeGreaterThanOrEqual(-1e-6);
      expect(ink.x + ink.width).toBeLessThanOrEqual(page.width + 1e-6);
      expect(ink.y + ink.height).toBeLessThanOrEqual(page.height + 1e-6);
    }
    // The dot is drawn left of the frame, so at the left edge the ink box reaches it, not the frame.
    const left = moveDocumentObject(document, "mark", { x: -500, y: 300 });
    const leftMark = left.pages[0]!.objects.find((object): object is ElectronMarkObject => object.id === "mark")!;
    expect(objectFrameBoundsForPageFit(leftMark).x).toBeCloseTo(0, 6);
    expect(leftMark.x).toBeGreaterThan(0);
  });
});

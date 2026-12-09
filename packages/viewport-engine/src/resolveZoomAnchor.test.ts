import { describe, expect, it } from "vitest";
import { createViewportState, resolveZoomAnchor, resolveZoomAnchorAxis, restingViewport } from "./index";

describe("resolveZoomAnchorAxis", () => {
  it("scrolls by the whole shift when the scroll range allows it, leaving no translate", () => {
    expect(resolveZoomAnchorAxis({ focal: 700, target: 640, scroll: 100, maxScroll: 1000, translate: 0 }))
      .toEqual({ scroll: 160, translate: 0 });
  });
  it("puts what the scroll range cannot take into the translate", () => {
    // A centred page that cannot scroll at all: the translate carries the shift.
    expect(resolveZoomAnchorAxis({ focal: 568, target: 640, scroll: 0, maxScroll: 0, translate: 0 }))
      .toEqual({ scroll: 0, translate: 72 });
    expect(resolveZoomAnchorAxis({ focal: 700, target: 640, scroll: 0, maxScroll: 0, translate: 0 }))
      .toEqual({ scroll: 0, translate: -60 });
    // Part scroll, part translate at the far end of the range.
    expect(resolveZoomAnchorAxis({ focal: 900, target: 640, scroll: 50, maxScroll: 200, translate: 0 }))
      .toEqual({ scroll: 200, translate: -110 });
  });
  it("trades an earlier translate back for scroll once the range can take it", () => {
    expect(resolveZoomAnchorAxis({ focal: 640, target: 640, scroll: 0, maxScroll: 500, translate: -120 }))
      .toEqual({ scroll: 120, translate: 0 });
    expect(resolveZoomAnchorAxis({ focal: 640, target: 640, scroll: 0, maxScroll: 50, translate: -120 }))
      .toEqual({ scroll: 50, translate: -70 });
  });
  it("keeps the anchored point's client position exact: translate minus scroll moves by the shift", () => {
    for (const input of [
      { focal: 10, target: 990, scroll: 30, maxScroll: 40, translate: 12 },
      { focal: 990, target: 10, scroll: 30, maxScroll: 40, translate: -12 },
      { focal: 500, target: 500, scroll: 0, maxScroll: -20, translate: 0 }
    ]) {
      const next = resolveZoomAnchorAxis(input);
      expect(next.scroll).toBeGreaterThanOrEqual(0);
      expect(next.scroll).toBeLessThanOrEqual(Math.max(0, input.maxScroll));
      expect(next.translate - next.scroll - (input.translate - input.scroll)).toBeCloseTo(input.target - input.focal, 9);
    }
  });
  it("resolves both axes independently", () => {
    expect(resolveZoomAnchor({
      focal: { x: 568, y: 300 }, target: { x: 640, y: 250 }, scroll: { x: 0, y: 10 },
      maxScroll: { x: 0, y: 400 }, translate: { x: 0, y: 0 }
    })).toEqual({ scroll: { x: 0, y: 60 }, translate: { x: 72, y: 0 } });
  });
});

describe("restingViewport", () => {
  it("puts the page translate back at 0 and keeps everything else", () => {
    const viewport = { ...createViewportState({ scale: 2.4, scrollOriginX: 7 }), translateX: -310, translateY: 42 };
    expect(restingViewport(viewport)).toEqual({ ...viewport, translateX: 0, translateY: 0 });
    expect(viewport.translateX).toBe(-310);
  });
  it("returns the viewport itself when the translate is already 0", () => {
    const viewport = createViewportState({ scale: 3 });
    expect(restingViewport(viewport)).toBe(viewport);
  });
  it("survives the session file's JSON round trip at translate 0", () => {
    const saved = JSON.parse(JSON.stringify({ viewport: restingViewport({ ...createViewportState(), translateX: 55, translateY: -9 }) }));
    expect(saved.viewport).toMatchObject({ translateX: 0, translateY: 0 });
  });
});

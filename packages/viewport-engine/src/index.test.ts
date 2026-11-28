import { describe, expect, it } from "vitest";
import {
  buildCrosshairTicks,
  buildRulerTicks,
  centimeterRulerUnit,
  centredPageLeft,
  createRulerRenderState,
  createViewportState,
  pageToScreen,
  screenToPage,
  scrollToPlacePage,
  unoccludedHorizontalSpan,
  viewportCssVars,
  wheelDeltaToZoomFactor,
  zoomViewportAtPoint,
  zoomViewportBy
} from "./index";

describe("viewport engine", () => {
  it("converts screen and page coordinates through the same transform", () => {
    const viewport = createViewportState({
      scale: 1.5,
      translateX: 20,
      translateY: -10,
      scrollOriginX: 5,
      scrollOriginY: 7,
      pageOriginX: 100,
      pageOriginY: 50
    });

    const pagePoint = screenToPage({ x: 265, y: 183 }, viewport);
    expect(pagePoint).toEqual({ x: 100, y: 100 });
    expect(pageToScreen(pagePoint, viewport)).toEqual({ x: 265, y: 183 });
  });

  it("keeps the focal point stable when zooming", () => {
    const viewport = createViewportState({ scale: 1, pageOriginX: 40, pageOriginY: 60 });
    const focal = { x: 200, y: 240 };
    const before = screenToPage(focal, viewport);
    const zoomed = zoomViewportAtPoint(viewport, 1.5, focal);

    expect(screenToPage(focal, zoomed)).toEqual(before);
    expect(zoomed.scale).toBe(1.5);
  });

  it("clamps zoom deltas to the configured bounds", () => {
    const viewport = createViewportState({ scale: 1, minZoom: 0.5, maxZoom: 2 });

    expect(zoomViewportBy(viewport, 100, { x: 0, y: 0 }).scale).toBe(2);
    expect(zoomViewportBy(viewport, 0.01, { x: 0, y: 0 }).scale).toBe(0.5);
  });

  it("allows high default zoom for close structure inspection", () => {
    const viewport = createViewportState({ scale: 8.33 });

    expect(viewport.scale).toBe(8.33);
    expect(viewport.maxZoom).toBe(8.5);
    expect(zoomViewportBy(viewport, 2, { x: 0, y: 0 }).scale).toBe(8.5);
  });

  it("exposes ruler CSS variables from viewport state", () => {
    const viewport = createViewportState({ scale: 1.25 });

    expect(viewportCssVars(viewport)).toMatchObject({
      "--page-scale": 1.25,
      "--ruler-unit-px": "120px",
      "--ruler-minor-px": "15px"
    });
  });

  it("converts trackpad wheel deltas into smooth zoom factors", () => {
    expect(wheelDeltaToZoomFactor(-120)).toBeGreaterThan(1);
    expect(wheelDeltaToZoomFactor(120)).toBeLessThan(1);
    expect(wheelDeltaToZoomFactor(0)).toBe(1);
  });

  it("creates ruler renderer settings from the same viewport scale", () => {
    const viewport = createViewportState({ scale: 1.5 });

    expect(createRulerRenderState(viewport, 816, 96)).toEqual({
      scrollPos: 1,
      zoom: 144,
      unit: 1,
      segment: 8,
      range: [0, 8.5]
    });
  });

  it("builds measurement ticks that move and zoom with page coordinates", () => {
    const normalTicks = buildRulerTicks({
      visibleLengthPx: 220,
      scrollOffsetPx: 0,
      pageLengthPx: 816,
      scale: 1
    });
    const zoomedTicks = buildRulerTicks({
      visibleLengthPx: 220,
      scrollOffsetPx: 0,
      pageLengthPx: 816,
      scale: 2
    });
    const scrolledTicks = buildRulerTicks({
      visibleLengthPx: 220,
      scrollOffsetPx: 48,
      pageLengthPx: 816,
      scale: 1
    });

    expect(normalTicks.find((tick) => tick.label === "1")?.position).toBe(96);
    expect(zoomedTicks.find((tick) => tick.label === "1")?.position).toBe(192);
    expect(scrolledTicks.find((tick) => tick.label === "1")?.position).toBe(48);
    expect(normalTicks.some((tick) => tick.kind === "minor")).toBe(true);
    expect(normalTicks.some((tick) => tick.kind === "mid")).toBe(true);
  });

  it("builds crosshair ticks from exact eighth-inch ruler subdivisions", () => {
    const ticks = buildCrosshairTicks(96);

    expect(ticks.slice(0, 9).map((tick) => tick.position)).toEqual([0, 12, 24, 36, 48, 60, 72, 84, 96]);
    expect(ticks.slice(0, 9).map((tick) => tick.kind)).toEqual([
      "half",
      "minor",
      "quarter",
      "minor",
      "half",
      "minor",
      "quarter",
      "minor",
      "half"
    ]);
  });

  it("builds metric ruler and crosshair ticks from centimeter subdivisions", () => {
    const viewport = createViewportState({ rulerUnit: centimeterRulerUnit });
    const ticks = buildCrosshairTicks(centimeterRulerUnit.pixelsPerUnit, centimeterRulerUnit);

    expect(createRulerRenderState(viewport, centimeterRulerUnit.pixelsPerUnit * 21, 0)).toMatchObject({
      scrollPos: 0,
      zoom: centimeterRulerUnit.pixelsPerUnit,
      segment: 10,
      range: [0, 21]
    });
    expect(ticks.slice(0, 11).map((tick) => tick.position)).toEqual(
      Array.from({ length: 11 }, (_, index) => index * (centimeterRulerUnit.pixelsPerUnit / 10))
    );
    expect(ticks.slice(0, 11).map((tick) => tick.kind)).toEqual([
      "half",
      "minor",
      "minor",
      "minor",
      "minor",
      "half",
      "minor",
      "minor",
      "minor",
      "minor",
      "half"
    ]);
  });

  it("trims a viewport's visible span by the occluders docked over it", () => {
    const viewport = { x: 0, y: 40, width: 1440, height: 860 };
    // A right-docked panel, as the browser build's plugin surface (right 8px, width 430px).
    expect(unoccludedHorizontalSpan(viewport, [{ x: 1002, y: 96, width: 430, height: 600 }]))
      .toEqual({ left: 0, right: 1002 });
    // A left-docked card trims the left edge; one outside the viewport, or empty, is ignored.
    expect(unoccludedHorizontalSpan(viewport, [
      { x: 0, y: 100, width: 200, height: 100 },
      { x: 1500, y: 100, width: 200, height: 100 },
      { x: 700, y: 100, width: 0, height: 100 },
      { x: 700, y: 0, width: 100, height: 30 }
    ])).toEqual({ left: 200, right: 1440 });
    expect(unoccludedHorizontalSpan(viewport, [])).toEqual({ left: 0, right: 1440 });
    // An occluder covering everything leaves an empty span, never an inverted one.
    const covered = unoccludedHorizontalSpan(viewport, [{ x: -10, y: 0, width: 2000, height: 2000 }]);
    expect(covered.right - covered.left).toBe(0);
  });

  it("centres a page in a span, or aligns its left edge when the span is narrower", () => {
    expect(centredPageLeft({ left: 0, right: 1002 }, 816 * 1.2)).toBeCloseTo(11.4, 10);
    expect(centredPageLeft({ left: 32, right: 1002 }, 816 * 1.2)).toBe(32);
    expect(centredPageLeft({ left: 100, right: 500 }, 200)).toBe(200);
  });

  it("computes the scroll that moves a page edge to a target", () => {
    const scroll = scrollToPlacePage({ x: 0, y: 0 }, { x: 68, y: 84 }, { x: 11.4, y: 84 });
    expect(scroll.x).toBeCloseTo(56.6, 10);
    expect(scroll.y).toBe(0);
    expect(scrollToPlacePage({ x: 30, y: 10 }, { x: 50, y: 20 }, { x: 60, y: 30 })).toEqual({ x: 20, y: 0 });
  });
});

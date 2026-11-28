import { createViewportState } from "@chemdraft/viewport-engine";
import { describe, expect, it } from "vitest";
import {
  createInitialPageViewProgress,
  initialPageScroll,
  initialPageViewForProfile,
  initialViewportOptions,
  measureInitialPageView,
  pageStageInsetCssVars,
  recordInitialPageViewCentred,
  settleInitialPageView,
  shouldCentreInitialPageView
} from "./initialPageView";

// A 1440x900 browser window: the canvas spans the full width below a 40px tab strip, with overlay
// scrollbars; the plugin surface is docked at top 96px, right 8px, 430px wide (App.css .plugin-surface).
const LETTER_WIDTH = 816;
function box(left: number, top: number, width: number, height: number) {
  return { getBoundingClientRect: () => ({ left, top, width, height }) };
}
function canvas(width: number, height = 860, top = 40) {
  return { ...box(0, top, width, height), clientLeft: 0, clientTop: 0, clientWidth: width, clientHeight: height };
}
function panel(windowWidth: number) {
  return box(windowWidth - 8 - 430, 96, 430, 620);
}

/** The page stage's CSS (App.css .page-stage), so the test can lay the page out as the browser would. */
function pageLeftInStage(canvasWidth: number, pageWidth: number, inset: { left: number; right: number }, padLeft = 68) {
  const stageWidth = Math.max(canvasWidth, 900, pageWidth + 136 + inset.left + inset.right);
  const content = stageWidth - (padLeft + inset.left) - (68 + inset.right);
  return { left: padLeft + inset.left + (content - pageWidth) / 2, scrollRange: stageWidth - canvasWidth };
}

describe("game build initial page view", () => {
  it("is the molecule-drawing profile's only, and leaves every other build's viewport untouched", () => {
    const view = initialPageViewForProfile("molecule-drawing");
    expect(view?.scale).toBe(1.2);
    expect(createViewportState(initialViewportOptions(view)).scale).toBe(1.2);
    expect(Math.round(createViewportState(initialViewportOptions(view)).scale * 100)).toBe(120);

    expect(initialPageViewForProfile(undefined)).toBeUndefined();
    expect(initialViewportOptions(undefined)).toEqual({});
    expect(createViewportState(initialViewportOptions(undefined))).toEqual(createViewportState());
    expect(pageStageInsetCssVars(undefined)).toEqual({});
  });

  it("centres the page at 120% in the canvas left of the docked panel (1440x900)", () => {
    const measurement = measureInitialPageView(canvas(1440), [panel(1440)], 0);
    expect(measurement.visible).toEqual({ left: 0, right: 1002 });
    expect(measurement.inset).toEqual({ left: 0, right: 438 });
    expect(measurement.occluderPresent).toBe(true);
    expect(pageStageInsetCssVars(measurement.inset)).toEqual({
      "--page-stage-inset-left": "0px", "--page-stage-inset-right": "438px"
    });

    const pageWidth = LETTER_WIDTH * 1.2; // 979.2
    const stage = pageLeftInStage(1440, pageWidth, measurement.inset);
    // The inset widens the stage past the window, so CSS alone puts the page at the 68px padding...
    expect(stage.left).toBeCloseTo(68, 10);
    const scroll = initialPageScroll({ scrollLeft: 0, scrollTop: 0 },
      { left: stage.left, top: 40 + 44, width: pageWidth }, measurement);
    // ...and the scroll moves it to (1002 - 979.2) / 2 = 11.4px, inside the scroll range.
    expect(scroll.scrollLeft).toBeCloseTo(56.6, 10);
    expect(scroll.scrollLeft).toBeLessThanOrEqual(stage.scrollRange);
    expect(stage.left - scroll.scrollLeft).toBeCloseTo(11.4, 10);
    expect(scroll.scrollTop).toBe(0);
  });

  it("centres through the stage inset alone when the window is wide enough", () => {
    const measurement = measureInitialPageView(canvas(1920), [panel(1920)], 0);
    expect(measurement.visible).toEqual({ left: 0, right: 1482 });
    const pageWidth = LETTER_WIDTH * 1.2;
    const stage = pageLeftInStage(1920, pageWidth, measurement.inset);
    expect(stage.left).toBeCloseTo((1482 - pageWidth) / 2, 10);
    const scroll = initialPageScroll({ scrollLeft: 0, scrollTop: 0 }, { left: stage.left, top: 84, width: pageWidth }, measurement);
    expect(scroll.scrollLeft).toBeCloseTo(0, 10);
  });

  it("aligns the page's left edge with the visible area's when that is narrower than the page", () => {
    const measurement = measureInitialPageView(canvas(1200), [panel(1200)], 0);
    expect(measurement.visible).toEqual({ left: 0, right: 762 });
    const pageWidth = LETTER_WIDTH * 1.2;
    const stage = pageLeftInStage(1200, pageWidth, measurement.inset);
    const scroll = initialPageScroll({ scrollLeft: 0, scrollTop: 0 }, { left: stage.left, top: 84, width: pageWidth }, measurement);
    expect(stage.left - scroll.scrollLeft).toBeCloseTo(0, 10);
    expect(scroll.scrollLeft).toBeLessThanOrEqual(stage.scrollRange);
  });

  it("starts the visible area after a shown ruler", () => {
    const measurement = measureInitialPageView(canvas(1200), [panel(1200)], 32);
    expect(measurement.visible).toEqual({ left: 32, right: 762 });
    expect(measurement.inset).toEqual({ left: 0, right: 438 });
    const stage = pageLeftInStage(1200, LETTER_WIDTH * 1.2, measurement.inset, 100);
    const scroll = initialPageScroll({ scrollLeft: 0, scrollTop: 0 },
      { left: stage.left, top: 116, width: LETTER_WIDTH * 1.2 }, measurement);
    expect(stage.left - scroll.scrollLeft).toBeCloseTo(32, 10);
  });

  it("without a panel, keeps the page centred in the whole canvas and the scroll where it is", () => {
    const measurement = measureInitialPageView(canvas(1440), [], 0);
    expect(measurement.occluderPresent).toBe(false);
    expect(measurement.inset).toEqual({ left: 0, right: 0 });
    const pageWidth = LETTER_WIDTH * 1.2;
    const stage = pageLeftInStage(1440, pageWidth, measurement.inset);
    expect(initialPageScroll({ scrollLeft: 0, scrollTop: 0 }, { left: stage.left, top: 84, width: pageWidth }, measurement))
      .toEqual({ scrollLeft: 0, scrollTop: 0 });
  });

  it("brings a scrolled canvas back to the top of the page", () => {
    const measurement = measureInitialPageView(canvas(1440), [], 0);
    expect(initialPageScroll({ scrollLeft: 0, scrollTop: 300 }, { left: 230.4, top: -216, width: 979.2 }, measurement).scrollTop)
      .toBe(0);
  });

  it("centres at first layout, once more when the panel first appears, and never after the user acts", () => {
    const progress = createInitialPageViewProgress();
    expect(shouldCentreInitialPageView(progress, false)).toBe(true);
    recordInitialPageViewCentred(progress, false);
    expect(shouldCentreInitialPageView(progress, false)).toBe(false);
    expect(shouldCentreInitialPageView(progress, true)).toBe(true);
    recordInitialPageViewCentred(progress, true);
    expect(shouldCentreInitialPageView(progress, true)).toBe(false);

    const interrupted = createInitialPageViewProgress();
    recordInitialPageViewCentred(interrupted, false);
    settleInitialPageView(interrupted); // the user zoomed, panned or scrolled before the panel opened
    expect(shouldCentreInitialPageView(interrupted, true)).toBe(false);

    const early = createInitialPageViewProgress();
    settleInitialPageView(early);
    expect(shouldCentreInitialPageView(early, false)).toBe(false);
  });
});

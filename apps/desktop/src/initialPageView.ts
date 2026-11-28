import {
  centredPageLeft,
  scrollToPlacePage,
  unoccludedHorizontalSpan,
  type HorizontalSpan,
  type ViewportOptions,
  type ViewportRect
} from "@chemdraft/viewport-engine";
import type { ToolbarProfileName } from "./toolbars/toolbarProfileName";

/**
 * A build's starting view of the page. Only the game build (`molecule-drawing` toolbar profile,
 * `dev:web:game` / `build:web:game`) has one; every other build, desktop included (a Tauri build
 * refuses any toolbar profile), keeps the ordinary 100%, CSS-centred start.
 */
export interface InitialPageView {
  /** Starting zoom: 1.2 shows as 120% in the zoom widget. */
  scale: number;
}

export const GAME_INITIAL_PAGE_VIEW: InitialPageView = { scale: 1.2 };

export function initialPageViewForProfile(profile: ToolbarProfileName | undefined): InitialPageView | undefined {
  return profile === "molecule-drawing" ? GAME_INITIAL_PAGE_VIEW : undefined;
}

/** Options for the first tab's `createViewportState`: empty (today's defaults) without a view. */
export function initialViewportOptions(view: InitialPageView | undefined): Pick<ViewportOptions, "scale"> {
  return view ? { scale: view.scale } : {};
}

/** Marks in-window surfaces that dock over the canvas (the browser build's plugin panel). */
export const CANVAS_OCCLUDER_ATTRIBUTE = "data-canvas-occluder";

/**
 * When the initial view may (re)centre the page. It centres at first layout, and once more when an
 * occluder first appears (the game's panel opens after its plugin loads), but never after the user
 * has zoomed, panned or scrolled.
 */
export interface InitialPageViewProgress {
  centred: boolean;
  centredWithOccluder: boolean;
  settled: boolean;
}

export function createInitialPageViewProgress(): InitialPageViewProgress {
  return { centred: false, centredWithOccluder: false, settled: false };
}

export function shouldCentreInitialPageView(progress: InitialPageViewProgress, occluderPresent: boolean): boolean {
  if (progress.settled) return false;
  if (!progress.centred) return true;
  return occluderPresent && !progress.centredWithOccluder;
}

export function recordInitialPageViewCentred(progress: InitialPageViewProgress, occluderPresent: boolean): void {
  progress.centred = true;
  if (occluderPresent) progress.centredWithOccluder = true;
}

export function settleInitialPageView(progress: InitialPageViewProgress): void {
  progress.settled = true;
}

/** Room the page stage leaves on each side for occluders, as CSS variables on `.page-stage`. */
export interface PageStageInset {
  left: number;
  right: number;
}

export function pageStageInsetCssVars(inset: PageStageInset | undefined): Record<string, string> {
  if (!inset) return {};
  return {
    "--page-stage-inset-left": `${inset.left}px`,
    "--page-stage-inset-right": `${inset.right}px`
  };
}

export interface InitialPageViewMeasurement {
  /** The canvas's client area in screen coordinates, scrollbars and a visible ruler excluded. */
  canvas: ViewportRect;
  /** Horizontal stretch of the canvas left visible by the occluders. */
  visible: HorizontalSpan;
  /** Room to reserve on each side of the page stage so CSS centring lands in `visible`. */
  inset: PageStageInset;
  occluderPresent: boolean;
}

interface ClientBox {
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
}

interface CanvasBox extends ClientBox {
  clientLeft: number;
  clientTop: number;
  clientWidth: number;
  clientHeight: number;
}

/** Measure the visible part of the canvas, excluding the rulers (when shown) and docked occluders. */
export function measureInitialPageView(
  canvas: CanvasBox,
  occluders: readonly ClientBox[],
  rulerInset: number
): InitialPageViewMeasurement {
  const rect = canvas.getBoundingClientRect();
  const insetX = Math.min(rulerInset, canvas.clientWidth);
  const insetY = Math.min(rulerInset, canvas.clientHeight);
  const area: ViewportRect = {
    x: rect.left + canvas.clientLeft + insetX,
    y: rect.top + canvas.clientTop + insetY,
    width: canvas.clientWidth - insetX,
    height: canvas.clientHeight - insetY
  };
  const occluderRects = occluders.map(box => {
    const r = box.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
  const visible = unoccludedHorizontalSpan(area, occluderRects);
  return {
    canvas: area,
    visible,
    inset: { left: visible.left - area.x, right: area.x + area.width - visible.right },
    occluderPresent: visible.left > area.x || visible.right < area.x + area.width
  };
}

export interface ScrollBox {
  scrollLeft: number;
  scrollTop: number;
}

/**
 * The scroll offsets that put the page's left edge where `centredPageLeft` says (centred in the
 * visible span, or on its left edge when narrower). Vertically the canvas scrolls to its top, where
 * the page stage's top padding keeps the top of the page in view.
 */
export function initialPageScroll(
  canvas: ScrollBox,
  page: { left: number; top: number; width: number },
  measurement: InitialPageViewMeasurement
): { scrollLeft: number; scrollTop: number } {
  const next = scrollToPlacePage(
    { x: canvas.scrollLeft, y: canvas.scrollTop },
    { x: page.left, y: page.top },
    // Target the page's top at its scroll-origin position, i.e. scroll the canvas back to the top.
    { x: centredPageLeft(measurement.visible, page.width), y: page.top + canvas.scrollTop }
  );
  return { scrollLeft: Math.max(0, next.x), scrollTop: Math.max(0, next.y) };
}

import { createViewportState, nativeScreenRectToPage, type ViewportRect } from "@chemdraft/viewport-engine";
import { isDesktopRuntime } from "./index";

export interface CanvasOcclusion {
  documentFrame: ViewportRect;
  webviewOffset: [number, number];
  screenUnitsPerCssPixel: number;
  /**
   * The document window's client area (width, height) in the same desktop units as `documentFrame`.
   * A number box measures the page against it (`measurePage`); inserts do not use it. Missing in a
   * reading from an older native side.
   */
  clientSize?: [number, number];
  coveringRects: ViewportRect[];
  /** False when the rectangles cannot be trusted (native Wayland gives no window positions). */
  positionsKnown?: boolean;
}

/** Sample at insertion time, so moving/resizing retained dialogs is reflected on every insert. */
export async function readCanvasOcclusion(): Promise<CanvasOcclusion | undefined> {
  if (!isDesktopRuntime()) return undefined;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<CanvasOcclusion>("document_canvas_occlusion");
}

/**
 * Every visible floating window the utility suspension would hide (toolbars, flyouts, the tooltip,
 * dialogs, panels), for the rotate and stretch boxes. Inserts keep `readCanvasOcclusion`, which
 * leaves the toolbars out because an insert may go under one. The caller checks that a native side
 * exists; this rejects when the native side fails.
 */
export async function readFloatingWindowCoverage(): Promise<CanvasOcclusion> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<CanvasOcclusion>("document_canvas_occlusion", { includeToolbars: true });
}

/** One CSS pixel of rounding between the client area and the viewport, either way. */
const MEASURE_ROUNDING_CSS_PX = 1;
/** A menu bar drawn inside the client area is never taller than this share of it. */
const MAX_IN_CLIENT_MENU_SHARE = 0.25;
/** A measured ratio of native units per CSS pixel outside this range is not a real display scale. */
const PLAUSIBLE_UNITS_PER_CSS_PIXEL = [0.5, 8] as const;

/** Where the page is on the desktop and how many native units a CSS pixel takes there. */
export interface MeasuredPage {
  /** The page's top-left corner, in the reading's desktop units. */
  origin: { x: number; y: number };
  unitsPerCssPixel: number;
}

/**
 * Finds the page (the webview's content) inside the document window by measurement, for every
 * system alike. Neither the window scale nor the client origin is trusted: GTK draws the menu bar
 * inside the client area (the page starts below the origin), WebKitGTK at a fractional KDE scale
 * and WebView2 under Windows Text size draw other pixel counts per CSS pixel than the window scale
 * says. So the scale is the client width over `viewport.width` (the page's `innerWidth`), and the
 * page is attached to the bottom and spans the full width, so its top is the client's bottom edge
 * minus `viewport.height` of CSS pixels: the menu bar's height where there is one in the client,
 * 0 elsewhere. Undefined when the reading lacks a client size or the numbers are not believable
 * (a ratio outside 0.5 to 8, a menu height below 0 by more than one CSS pixel or above a quarter of
 * the client): the caller then treats the page as covered.
 */
export function measurePage(reading: CanvasOcclusion,
  viewport: { width: number; height: number } | undefined): MeasuredPage | undefined {
  const { documentFrame, webviewOffset, clientSize } = reading;
  if (!viewport || !Array.isArray(clientSize) || !Array.isArray(webviewOffset)) return undefined;
  const numbers = [viewport.width, viewport.height, clientSize[0], clientSize[1], webviewOffset[0], webviewOffset[1],
    documentFrame?.x, documentFrame?.y];
  if (!numbers.every((value): value is number => typeof value === "number" && Number.isFinite(value))) return undefined;
  if (viewport.width <= 0 || viewport.height <= 0 || clientSize[0] <= 0 || clientSize[1] <= 0) return undefined;
  const unitsPerCssPixel = clientSize[0] / viewport.width;
  if (!(unitsPerCssPixel >= PLAUSIBLE_UNITS_PER_CSS_PIXEL[0] && unitsPerCssPixel <= PLAUSIBLE_UNITS_PER_CSS_PIXEL[1])) return undefined;
  const menu = clientSize[1] - viewport.height * unitsPerCssPixel;
  if (menu < -MEASURE_ROUNDING_CSS_PX * unitsPerCssPixel || menu > MAX_IN_CLIENT_MENU_SHARE * clientSize[1]) return undefined;
  return {
    origin: { x: documentFrame.x + webviewOffset[0], y: documentFrame.y + webviewOffset[1] + Math.max(menu, 0) },
    unitsPerCssPixel
  };
}

export function pageOcclusionRects(geometry: CanvasOcclusion | undefined,
  pageClientOrigin: { x: number; y: number }, zoom: number): ViewportRect[] {
  if (!geometry) return [];
  // getBoundingClientRect already includes document scrolling, pan and the page's CSS offset.
  // Supplying its current origin avoids applying scroll a second time.
  const viewport = createViewportState({ scale: zoom, pageOriginX: pageClientOrigin.x, pageOriginY: pageClientOrigin.y });
  return geometry.coveringRects.flatMap(rect => {
    const converted = nativeScreenRectToPage(rect, { documentOrigin: geometry.documentFrame,
      webviewOffset: { x: geometry.webviewOffset[0], y: geometry.webviewOffset[1] },
      screenUnitsPerCssPixel: geometry.screenUnitsPerCssPixel, viewport });
    return converted ? [converted] : [];
  });
}

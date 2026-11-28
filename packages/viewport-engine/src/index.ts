export interface Point {
  x: number;
  y: number;
}

export interface RulerUnitState {
  kind: "inch" | "centimeter" | "pixel";
  label: string;
  pixelsPerUnit: number;
  subdivisions: number;
}

export interface ViewportState {
  scale: number;
  translateX: number;
  translateY: number;
  scrollOriginX: number;
  scrollOriginY: number;
  pageOriginX: number;
  pageOriginY: number;
  rulerUnit: RulerUnitState;
  minZoom: number;
  maxZoom: number;
}

export interface ViewportOptions {
  scale?: number;
  translateX?: number;
  translateY?: number;
  scrollOriginX?: number;
  scrollOriginY?: number;
  pageOriginX?: number;
  pageOriginY?: number;
  rulerUnit?: RulerUnitState;
  minZoom?: number;
  maxZoom?: number;
}

export interface RulerRenderState {
  scrollPos: number;
  zoom: number;
  unit: number;
  segment: number;
  range: [number, number];
}

export type RulerTickKind = "major" | "mid" | "minor";
export type CrosshairTickKind = "half" | "quarter" | "minor";

export interface RulerTick {
  value: number;
  position: number;
  label: string;
  kind: RulerTickKind;
}

export interface CrosshairTick {
  index: number;
  position: number;
  kind: CrosshairTickKind;
}

export interface RulerTickOptions {
  visibleLengthPx: number;
  scrollOffsetPx: number;
  pageLengthPx: number;
  rulerUnit?: RulerUnitState;
  scale?: number;
}

export const inchRulerUnit: RulerUnitState = {
  kind: "inch",
  label: "in",
  pixelsPerUnit: 96,
  subdivisions: 8
};

export const centimeterRulerUnit: RulerUnitState = {
  kind: "centimeter",
  label: "cm",
  pixelsPerUnit: 96 / 2.54,
  subdivisions: 10
};

export function createViewportState(options: ViewportOptions = {}): ViewportState {
  const minZoom = options.minZoom ?? 0.25;
  const maxZoom = options.maxZoom ?? 8.5;

  return {
    scale: clamp(options.scale ?? 1, minZoom, maxZoom),
    translateX: options.translateX ?? 0,
    translateY: options.translateY ?? 0,
    scrollOriginX: options.scrollOriginX ?? 0,
    scrollOriginY: options.scrollOriginY ?? 0,
    pageOriginX: options.pageOriginX ?? 0,
    pageOriginY: options.pageOriginY ?? 0,
    rulerUnit: options.rulerUnit ?? inchRulerUnit,
    minZoom,
    maxZoom
  };
}

export function screenToPage(point: Point, viewport: ViewportState): Point {
  return {
    x: (point.x - viewport.pageOriginX - viewport.translateX + viewport.scrollOriginX) / viewport.scale,
    y: (point.y - viewport.pageOriginY - viewport.translateY + viewport.scrollOriginY) / viewport.scale
  };
}

export interface ViewportRect extends Point {
  width: number;
  height: number;
}

/** Convert a native desktop frame into page space. All native coordinates must use ONE
 * desktop unit (physical pixels on Windows, desktop points on macOS). Never divide each
 * Windows window's global position by its own DPI. The document scale converts the delta
 * to CSS pixels; the viewport then accounts for page offset, zoom, pan and scroll. */
export function nativeScreenRectToPage(rect: ViewportRect, options: {
  documentOrigin: Point;
  webviewOffset: Point;
  screenUnitsPerCssPixel: number;
  viewport: ViewportState;
}): ViewportRect | undefined {
  const { documentOrigin, webviewOffset, screenUnitsPerCssPixel, viewport } = options;
  if (![rect.x, rect.y, rect.width, rect.height, documentOrigin.x, documentOrigin.y,
    webviewOffset.x, webviewOffset.y, screenUnitsPerCssPixel, viewport.scale,
    viewport.pageOriginX, viewport.pageOriginY, viewport.translateX, viewport.translateY,
    viewport.scrollOriginX, viewport.scrollOriginY].every(Number.isFinite) ||
    rect.width <= 0 || rect.height <= 0 || screenUnitsPerCssPixel <= 0 || viewport.scale <= 0) return undefined;
  const point = screenToPage({
    x: (rect.x - documentOrigin.x - webviewOffset.x) / screenUnitsPerCssPixel,
    y: (rect.y - documentOrigin.y - webviewOffset.y) / screenUnitsPerCssPixel
  }, viewport);
  return { ...point, width: rect.width / screenUnitsPerCssPixel / viewport.scale,
    height: rect.height / screenUnitsPerCssPixel / viewport.scale };
}

export function pageToScreen(point: Point, viewport: ViewportState): Point {
  return {
    x: point.x * viewport.scale + viewport.pageOriginX + viewport.translateX - viewport.scrollOriginX,
    y: point.y * viewport.scale + viewport.pageOriginY + viewport.translateY - viewport.scrollOriginY
  };
}

export function setViewportScale(viewport: ViewportState, scale: number): ViewportState {
  return {
    ...viewport,
    scale: clamp(scale, viewport.minZoom, viewport.maxZoom)
  };
}

export function zoomViewportAtPoint(viewport: ViewportState, nextScale: number, focalScreenPoint: Point): ViewportState {
  const scale = clamp(nextScale, viewport.minZoom, viewport.maxZoom);
  const focalPagePoint = screenToPage(focalScreenPoint, viewport);

  return {
    ...viewport,
    scale,
    translateX: focalScreenPoint.x - viewport.pageOriginX + viewport.scrollOriginX - focalPagePoint.x * scale,
    translateY: focalScreenPoint.y - viewport.pageOriginY + viewport.scrollOriginY - focalPagePoint.y * scale
  };
}

export function zoomViewportBy(viewport: ViewportState, scaleDelta: number, focalScreenPoint: Point): ViewportState {
  return zoomViewportAtPoint(viewport, viewport.scale * scaleDelta, focalScreenPoint);
}

/** A horizontal stretch of screen, left inclusive, right exclusive. */
export interface HorizontalSpan {
  left: number;
  right: number;
}

/**
 * The part of a viewport's width that rectangles docked over it leave visible. An occluder that
 * overlaps the viewport trims the edge it sits nearer to: one whose centre lies right of the
 * viewport's centre moves the right edge in to its left side, one left of it moves the left edge in
 * to its right side. Occluders that miss the viewport, or have no area, are ignored.
 */
export function unoccludedHorizontalSpan(viewport: ViewportRect, occluders: readonly ViewportRect[]): HorizontalSpan {
  const viewportRight = viewport.x + viewport.width;
  const viewportBottom = viewport.y + viewport.height;
  const centre = viewport.x + viewport.width / 2;
  let left = viewport.x;
  let right = viewportRight;
  for (const rect of occluders) {
    if (!(rect.width > 0 && rect.height > 0)) continue;
    const overlaps = rect.x < viewportRight && rect.x + rect.width > viewport.x
      && rect.y < viewportBottom && rect.y + rect.height > viewport.y;
    if (!overlaps) continue;
    if (rect.x + rect.width / 2 >= centre) right = Math.min(right, Math.max(rect.x, viewport.x));
    else left = Math.max(left, Math.min(rect.x + rect.width, viewportRight));
  }
  return { left, right: Math.max(left, right) };
}

/**
 * Screen x of a page's left edge that centres a page `pageWidth` wide in `span`; when the span is
 * narrower than the page, the page's left edge sits on the span's left edge instead.
 */
export function centredPageLeft(span: HorizontalSpan, pageWidth: number): number {
  const width = span.right - span.left;
  return width > pageWidth ? span.left + (width - pageWidth) / 2 : span.left;
}

/**
 * The scroll position that moves a page whose left/top edge is currently at `pageScreen` (screen
 * coordinates, at the current scroll) to `targetScreen`. Pass the current scroll offsets; the result
 * is not clamped to the scroll range, which the scroll container does itself.
 */
export function scrollToPlacePage(
  scroll: Point,
  pageScreen: Point,
  targetScreen: Point
): Point {
  return {
    x: scroll.x + pageScreen.x - targetScreen.x,
    y: scroll.y + pageScreen.y - targetScreen.y
  };
}

export function wheelDeltaToZoomFactor(deltaY: number, sensitivity = 0.002): number {
  return Math.exp(-deltaY * sensitivity);
}

export function createRulerRenderState(
  viewport: ViewportState,
  pageLengthPx: number,
  scrollOffsetPx: number
): RulerRenderState {
  const zoom = viewport.rulerUnit.pixelsPerUnit * viewport.scale;
  const pageLengthInUnits = pageLengthPx / viewport.rulerUnit.pixelsPerUnit;

  return {
    scrollPos: scrollOffsetPx / viewport.rulerUnit.pixelsPerUnit,
    zoom,
    unit: 1,
    segment: viewport.rulerUnit.subdivisions,
    range: [0, pageLengthInUnits]
  };
}

export function buildRulerTicks(options: RulerTickOptions): RulerTick[] {
  const rulerUnit = options.rulerUnit ?? inchRulerUnit;
  const scale = options.scale ?? 1;
  const unitPx = rulerUnit.pixelsPerUnit * scale;
  const subdivisionPx = unitPx / rulerUnit.subdivisions;
  const pageLengthPx = Math.max(0, options.pageLengthPx * scale);
  const visibleLengthPx = Math.max(0, options.visibleLengthPx);
  const scrollOffsetPx = options.scrollOffsetPx * scale;
  const firstTick = Math.floor(scrollOffsetPx / subdivisionPx) - 1;
  const lastTick = Math.ceil((scrollOffsetPx + visibleLengthPx) / subdivisionPx) + 1;
  const ticks: RulerTick[] = [];

  for (let index = firstTick; index <= lastTick; index += 1) {
    const pagePosition = index * subdivisionPx;
    if (pagePosition < 0 || pagePosition > pageLengthPx) {
      continue;
    }

    const subdivisionIndex = positiveModulo(index, rulerUnit.subdivisions);
    const value = index / rulerUnit.subdivisions;
    ticks.push({
      value,
      position: pagePosition - scrollOffsetPx,
      label: subdivisionIndex === 0 ? formatRulerLabel(value, rulerUnit) : "",
      kind: rulerTickKind(subdivisionIndex, rulerUnit.subdivisions)
    });
  }

  return ticks;
}

export function buildCrosshairTicks(pageLengthPx: number, rulerUnit: RulerUnitState = inchRulerUnit): CrosshairTick[] {
  const subdivisionPx = rulerUnit.pixelsPerUnit / rulerUnit.subdivisions;
  const halfSubdivision = rulerUnit.subdivisions / 2;
  const quarterSubdivision = rulerUnit.subdivisions / 4;
  const tickCount = Math.floor(Math.max(0, pageLengthPx) / subdivisionPx);
  const ticks: CrosshairTick[] = [];

  for (let index = 0; index <= tickCount; index += 1) {
    const position = index * subdivisionPx;
    const subdivisionIndex = positiveModulo(index, rulerUnit.subdivisions);

    ticks.push({
      index,
      position,
      kind: crosshairTickKind(subdivisionIndex, halfSubdivision, quarterSubdivision)
    });
  }

  return ticks;
}

export function viewportCssVars(viewport: ViewportState): Record<string, string | number> {
  return {
    "--page-scale": viewport.scale,
    "--page-translate-x": `${viewport.translateX}px`,
    "--page-translate-y": `${viewport.translateY}px`,
    "--ruler-unit-px": `${viewport.rulerUnit.pixelsPerUnit * viewport.scale}px`,
    "--ruler-minor-px": `${(viewport.rulerUnit.pixelsPerUnit / viewport.rulerUnit.subdivisions) * viewport.scale}px`
  };
}

function crosshairTickKind(
  subdivisionIndex: number,
  halfSubdivision: number,
  quarterSubdivision: number
): CrosshairTickKind {
  if (subdivisionIndex === 0 || subdivisionIndex === halfSubdivision) {
    return "half";
  }

  if (subdivisionIndex === quarterSubdivision || subdivisionIndex === halfSubdivision + quarterSubdivision) {
    return "quarter";
  }

  return "minor";
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function rulerTickKind(subdivisionIndex: number, subdivisions: number): RulerTickKind {
  if (subdivisionIndex === 0) {
    return "major";
  }

  if (subdivisionIndex === subdivisions / 2) {
    return "mid";
  }

  return "minor";
}

function formatRulerLabel(value: number, rulerUnit: RulerUnitState): string {
  if (rulerUnit.kind === "pixel") {
    return String(Math.round(value));
  }

  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

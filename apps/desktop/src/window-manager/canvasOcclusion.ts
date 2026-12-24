import { createViewportState, nativeScreenRectToPage, type ViewportRect } from "@chemdraft/viewport-engine";
import { isDesktopRuntime } from "./index";

export interface CanvasOcclusion {
  documentFrame: ViewportRect;
  webviewOffset: [number, number];
  screenUnitsPerCssPixel: number;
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

import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";

/**
 * One placement rule for every palette popover (toolbar flyouts, color pickers, the E/Z menu) and
 * the palette tooltip: the VISIBLE frame of the final, content-fit window must lie completely inside
 * the work area of the monitor its anchor is on (taskbar, menu bar and Dock excluded). On Windows
 * that frame is not the window's outer rectangle (`PopoverFrameInsets`).
 *
 * Everything here is in ChemDraft's global logical space, the one `window_logical_position`,
 * `monitor_logical_bounds_at` and `set_current_window_global_position` use: on each monitor its
 * physical pixels divided by that monitor's own scale. Anchors arrive in that space already (the
 * opener adds its CSS offsets times `cssToNativeLogicalFactor`), and the work area comes from the
 * destination monitor (`monitorPlacementAreaAt`). Only the window's own extent has to be converted
 * here, from its CSS measurement (`popoverLogicalSize`).
 */

export interface PlacementBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PlacementSize {
  width: number;
  height: number;
}

/**
 * Where a window's VISIBLE frame sits relative to the position it is placed at and the content size
 * it is given, in the same logical units: placed at (x, y) with content size (w, h), the visible
 * frame spans `x + left .. x + left + w + right` and `y + top .. y + top + h + bottom`. The native
 * side measures it (`window_logical_position`'s `frame`). A Windows window's position is its OUTER
 * rectangle, invisible resize border included (11 px at 200%), and its visible border adds a few
 * pixels to the content; borderless macOS and Linux windows have none. Missing means all zero.
 */
export interface PopoverFrameInsets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Where a popover goes. `x`/`y` is its preferred top-left (under, or beside, its anchor). */
export interface PopoverPlacementAnchor {
  x: number;
  y: number;
  /** Where the popover's RIGHT edge goes when it flips to the other side of its anchor. Only a
   *  side-opening popover has one; one that opens below shifts left instead. */
  flipX?: number;
  /** Where the popover's BOTTOM edge goes when it flips above its anchor. */
  flipY?: number;
}

/** How one axis was resolved, for diagnostics and tests. */
export type AxisPlacement = "preferred" | "flipped" | "clamped" | "pinned";

export interface PopoverPlacement {
  x: number;
  y: number;
  horizontal: AxisPlacement;
  vertical: AxisPlacement;
}

const finitePositive = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value > 0;

/** Convert a page measurement to whole device pixels that cover it. */
export function contentPhysicalSize(size: PlacementSize, pixelRatio: number): PlacementSize {
  const ratio = finitePositive(pixelRatio) ? pixelRatio : 1;
  const coveringExtent = (length: number) => Math.max(length > 0 ? 1 : 0, Math.ceil(length * ratio));
  return { width: coveringExtent(size.width), height: coveringExtent(size.height) };
}

/**
 * The extent, in global logical units of the destination monitor, of a popover window sized to a
 * CSS measurement the way the popover sizes itself. Windows fits the window in device pixels with
 * the page's own CSS-to-device ratio (`contentPhysicalSize`; Text size above 100% makes that ratio
 * larger than the monitor scale), and the window then spans those pixels divided by the scale of
 * the monitor it is on. macOS and Linux size in logical units, whole CSS pixels.
 */
export function popoverLogicalSize(
  cssSize: PlacementSize,
  { platform, pageRatio, monitorScale }: { platform: ShortcutPlatform; pageRatio: number; monitorScale?: number }
): PlacementSize {
  if (platform === "windows") {
    const physical = contentPhysicalSize(cssSize, pageRatio);
    // Without the monitor's scale (an older native side), assume no Text scaling.
    const scale = finitePositive(monitorScale) ? monitorScale : finitePositive(pageRatio) ? pageRatio : 1;
    return { width: physical.width / scale, height: physical.height / scale };
  }
  return { width: Math.ceil(cssSize.width), height: Math.ceil(cssSize.height) };
}

/**
 * One axis: keep the preferred start when the whole visible extent fits; past the far edge, flip to
 * the other side of the anchor when that fits; otherwise clamp into the area. A visible extent at
 * least as large as the area is pinned to its start edge (the content keeps its own scrolling),
 * never shrunk. `margin` is a gap kept from both edges while it fits.
 *
 * `preferred`, `flipEnd` and the result are window positions; the visible frame starts `insetStart`
 * after the position and ends `insetEnd` past the content (`PopoverFrameInsets`), and it is the
 * visible frame that must lie inside the area. A flip still puts the content's far edge at
 * `flipEnd`, the way the anchor's own position is the window's.
 */
function placeAxis(
  preferred: number, extent: number, flipEnd: number | undefined, start: number, end: number, margin: number,
  insetStart = 0, insetEnd = 0
): { at: number; placement: AxisPlacement } {
  const room = end - start;
  const visibleExtent = extent + insetEnd;
  if (visibleExtent >= room) return { at: start - insetStart, placement: "pinned" };
  const gap = Math.max(0, Math.min(margin, (room - visibleExtent) / 2));
  const min = start + gap - insetStart;
  const max = end - gap - insetStart - visibleExtent;
  if (preferred >= min && preferred <= max) return { at: preferred, placement: "preferred" };
  if (preferred > max && flipEnd !== undefined && Number.isFinite(flipEnd)) {
    const flipped = flipEnd - extent;
    if (flipped >= min && flipped <= max) return { at: flipped, placement: "flipped" };
  }
  return { at: Math.min(Math.max(preferred, min), max), placement: "clamped" };
}

/** Frame insets as given when every side is a finite number, else none (all zero). */
function usableFrame(frame: PopoverFrameInsets | undefined): PopoverFrameInsets {
  const sides = frame ? [frame.left, frame.top, frame.right, frame.bottom] : [];
  return frame && sides.every(Number.isFinite) ? frame : { left: 0, top: 0, right: 0, bottom: 0 };
}

/**
 * Place a window of content `size` (global logical) for `anchor` with its visible frame (`frame`,
 * see `PopoverFrameInsets`) fully inside `workArea`. With no work area (the anchor is on no known
 * monitor), the preferred position stands: a popover at its anchor beats one on the wrong screen.
 */
export function placePopoverInWorkArea(input: {
  anchor: PopoverPlacementAnchor;
  size: PlacementSize;
  workArea?: PlacementBounds;
  margin?: number;
  frame?: PopoverFrameInsets;
}): PopoverPlacement {
  const { anchor, size, workArea, margin = 0 } = input;
  if (!workArea) return { x: anchor.x, y: anchor.y, horizontal: "preferred", vertical: "preferred" };
  const frame = usableFrame(input.frame);
  const horizontal = placeAxis(
    anchor.x, size.width, anchor.flipX, workArea.left, workArea.right, margin, frame.left, frame.right
  );
  const vertical = placeAxis(
    anchor.y, size.height, anchor.flipY, workArea.top, workArea.bottom, margin, frame.top, frame.bottom
  );
  return { x: horizontal.at, y: vertical.at, horizontal: horizontal.placement, vertical: vertical.placement };
}

/** The point to find the anchor's monitor by: inside the anchor itself when its far edge is known
 *  (the preferred top-left may sit just past a monitor edge when the anchor is at that edge). */
export function popoverAnchorProbe(anchor: PopoverPlacementAnchor): { x: number; y: number } {
  const finite = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);
  return {
    x: finite(anchor.flipX) ? (anchor.x + anchor.flipX) / 2 : anchor.x,
    y: finite(anchor.flipY) ? (anchor.y + anchor.flipY) / 2 : anchor.y
  };
}

/**
 * Where the popover window goes, from its CSS measurement, the page ratio that measurement was
 * taken at, the platform, the anchor monitor's work area and scale, and the window's own visible
 * frame insets (`frame`, from the native side). Every popover path (the reveal and the refit after
 * a scale or page-ratio change) calls this one function.
 */
export function placePopoverWindow(input: {
  anchor: PopoverPlacementAnchor;
  cssSize: PlacementSize;
  platform: ShortcutPlatform;
  pageRatio: number;
  area?: { workArea: PlacementBounds; scale?: number };
  frame?: PopoverFrameInsets;
}): PopoverPlacement {
  const { anchor, cssSize, platform, pageRatio, area, frame } = input;
  const size = popoverLogicalSize(cssSize, { platform, pageRatio, monitorScale: area?.scale });
  return placePopoverInWorkArea({ anchor, size, workArea: area?.workArea, frame });
}

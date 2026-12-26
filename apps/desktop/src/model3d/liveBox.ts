// The box around a live model: its size on the page, its parts under the pointer, and the resize arithmetic.
// `px` is page units per screen pixel, so sizes given in pixels stay the same on the screen at every zoom.
import type { LivePoint } from "./liveGeometry";

export interface LiveRect { x: number; y: number; width: number; height: number }
export type LiveCorner = "nw" | "ne" | "sw" | "se";
export const LIVE_CORNERS: readonly LiveCorner[] = ["nw", "ne", "sw", "se"];

/** Pixels around the drawn model, and the shortest side. */
const PAD = 8, LEAST = 48;
/** Pixels to either side of the outline that still take it. */
export const LIVE_EDGE = 4;
/** Pixels: a handle's side, smaller in a small box so that its middle stays free to turn. */
const HANDLE = 14, SMALL_HANDLE = 9;
/** Sizes, as parts of the drawing's own size. */
export const LIVE_SMALLEST = 0.25, LIVE_LARGEST = 8;

/** The box that hugs a model drawn in `bounds`. */
export function liveModelBox(bounds: LiveRect, px: number): LiveRect {
  const width = Math.max(bounds.width + 2 * PAD * px, LEAST * px), height = Math.max(bounds.height + 2 * PAD * px, LEAST * px);
  return { x: bounds.x + (bounds.width - width) / 2, y: bounds.y + (bounds.height - height) / 2, width, height };
}

/** Which way a corner lies from the middle: -1 is left or up. */
export const cornerSide = (corner: LiveCorner) => ({ x: corner.endsWith("w") ? -1 : 1, y: corner.startsWith("n") ? -1 : 1 });
export const cornerPoint = (r: LiveRect, corner: LiveCorner): LivePoint =>
  ({ x: cornerSide(corner).x < 0 ? r.x : r.x + r.width, y: cornerSide(corner).y < 0 ? r.y : r.y + r.height });
export const oppositeCorner = (corner: LiveCorner) => ((corner[0] === "n" ? "s" : "n") + (corner[1] === "w" ? "e" : "w")) as LiveCorner;
export const grownRect = (r: LiveRect, by: number): LiveRect => ({ x: r.x - by, y: r.y - by, width: r.width + 2 * by, height: r.height + 2 * by });

export function rectsMeet(a: LiveRect, b: LiveRect): LiveRect | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

/**
 * The part of the box the user can reach: where it is larger than the page or partly off it, the outline and
 * the handles run along the reachable edge, so a model can always be taken back.
 */
export function reachableBox(box: LiveRect, reachable: LiveRect | undefined): LiveRect {
  return (reachable && rectsMeet(box, reachable)) ?? box;
}

export function handleSize(box: LiveRect, px: number): number {
  return (Math.min(box.width, box.height) < 54 * px ? SMALL_HANDLE : HANDLE) * px;
}

export type LiveBoxPart = LiveCorner | "outline" | "inside";

/** What of the box (as `reachableBox` gives it) is at `p`, or undefined outside; handles only when `handles`. */
export function liveBoxPartAt(box: LiveRect, p: LivePoint, px: number, handles: boolean): LiveBoxPart | undefined {
  const edge = LIVE_EDGE * px;
  if (p.x < box.x - edge || p.x > box.x + box.width + edge || p.y < box.y - edge || p.y > box.y + box.height + edge) return undefined;
  if (handles) {
    const size = handleSize(box, px);
    for (const corner of LIVE_CORNERS) {
      const at = cornerPoint(box, corner), side = cornerSide(corner);
      // A handle reaches into the box from its corner, and an edge's width past it.
      const dx = (p.x - at.x) * -side.x, dy = (p.y - at.y) * -side.y;
      if (dx >= -edge && dx <= size && dy >= -edge && dy <= size) return corner;
    }
  }
  const away = Math.min(Math.abs(p.x - box.x), Math.abs(box.x + box.width - p.x), Math.abs(p.y - box.y), Math.abs(box.y + box.height - p.y));
  return handles && away <= edge ? "outline" : "inside";
}

export interface LiveResizeStart {
  corner: LiveCorner;
  /** Page units per ångström at the press. */
  units: number;
  /** The model's middle on the page, and its drawn bounds then, in page units. */
  center: LivePoint;
  bounds: LiveRect;
}

/**
 * The scale and the middle after the corner was dragged `by`: in proportion, with the opposite corner of the box
 * where it was. Everything the model draws grows with its scale about its middle, so the bounds do too.
 */
export function resizedFrom(start: LiveResizeStart, by: LivePoint, px: number, least: number, most: number):
  { units: number; center: LivePoint } {
  const { corner, units, bounds } = start;
  const w = bounds.width, h = bounds.height, side = cornerSide(corner);
  const span = w * w + h * h;
  const grown = span > 0 ? units * (1 + (by.x * side.x * w + by.y * side.y * h) / span) : units;
  const next = Math.min(most, Math.max(least, grown));
  return { units: next, center: centerKeeping(start, next, oppositeCorner(corner), px) };
}

/** The middle at which a model of scale `units` has the corner `fixed` of its box where it was at the start. */
export function centerKeeping(start: Omit<LiveResizeStart, "corner">, units: number, fixed: LiveCorner, px: number): LivePoint {
  const { center } = start;
  const from = cornerPoint(liveModelBox(start.bounds, px), fixed);
  const to = cornerPoint(boxAtScale(start, units, center, px), fixed);
  return { x: center.x + from.x - to.x, y: center.y + from.y - to.y };
}

/** The box of the model at scale `units` with its middle at `center`, from its drawn bounds at the start. */
export function boxAtScale(start: Omit<LiveResizeStart, "corner">, units: number, center: LivePoint, px: number): LiveRect {
  const { bounds } = start;
  const k = units / start.units;
  return liveModelBox({
    x: center.x + (bounds.x - start.center.x) * k, y: center.y + (bounds.y - start.center.y) * k,
    width: bounds.width * k, height: bounds.height * k
  }, px);
}

/**
 * `by`, shortened so that `box` moved by it still has `keep` of each side on `reachable`; with `by` zero, the least
 * shift that brings it back there. A model can always be taken back.
 */
export function keptReachable(box: LiveRect, by: LivePoint, reachable: LiveRect, keep: number): LivePoint {
  const limit = (start: number, size: number, low: number, span: number, shift: number) => {
    const least = Math.min(keep, size, span);
    return Math.min(low + span - least - start, Math.max(low + least - start - size, shift));
  };
  return {
    x: limit(box.x, box.width, reachable.x, reachable.width, by.x),
    y: limit(box.y, box.height, reachable.y, reachable.height, by.y)
  };
}

/** Whether `box` lies within `outer`, give or take a thousandth of its size. */
export function rectInside(box: LiveRect, outer: LiveRect): boolean {
  const slack = 1e-3 * Math.max(box.width, box.height);
  return box.x >= outer.x - slack && box.y >= outer.y - slack &&
    box.x + box.width <= outer.x + outer.width + slack && box.y + box.height <= outer.y + outer.height + slack;
}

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
/** Pixels: a handle's side, the same at every size so that nothing jumps while resizing. */
const HANDLE = 10;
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

export interface LiveHandle { corner: LiveCorner; rect: LiveRect }

/**
 * The resize squares of `box` (as `reachableBox` gives it): each just outside its corner, so that none covers an atom of
 * a small model. Where that would leave the reachable page (the box runs along its edge), the square is pushed back
 * onto it, into the box, so that it can be taken; it slides there, never jumps. What is drawn is what takes a press.
 */
export function liveHandles(box: LiveRect, px: number, reachable?: LiveRect): LiveHandle[] {
  const size = HANDLE * px;
  const within = reachable && rectsMeet(box, reachable) ? reachable : undefined;
  const onto = (start: number, low: number, span: number) => Math.max(low, Math.min(start, low + span - size));
  return LIVE_CORNERS.map(corner => {
    const at = cornerPoint(box, corner), side = cornerSide(corner);
    let x = side.x < 0 ? at.x - size : at.x, y = side.y < 0 ? at.y - size : at.y;
    if (within) {
      x = onto(x, within.x, within.width);
      y = onto(y, within.y, within.height);
    }
    return { corner, rect: { x, y, width: size, height: size } };
  });
}

export type LiveBoxPart = LiveCorner | "outline" | "inside";

/**
 * What of the box (as `reachableBox` gives it) is at `p`, or undefined off it; handles (`liveHandles`, outside the
 * box) only when `handles`.
 */
export function liveBoxPartAt(box: LiveRect, p: LivePoint, px: number, handles: boolean, reachable?: LiveRect): LiveBoxPart | undefined {
  if (handles) {
    for (const { corner, rect } of liveHandles(box, px, reachable)) {
      if (p.x >= rect.x && p.x <= rect.x + rect.width && p.y >= rect.y && p.y <= rect.y + rect.height) return corner;
    }
  }
  const edge = LIVE_EDGE * px;
  if (p.x < box.x - edge || p.x > box.x + box.width + edge || p.y < box.y - edge || p.y > box.y + box.height + edge) return undefined;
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

/** Of what is taken, only the nearest this many give lines that every other line crosses: the search stays small. */
const NEAREST_EDGES = 32;

/** The most grid cells along each side of the page that `nearestFreePlace` searches. */
const GRID_MOST = 200;

/**
 * The shift that puts `box` at the free place nearest to `drawing` (middle to middle) wholly inside `area`, `gap` away
 * from the drawing, from everything `taken` and from the edges of `area`; undefined when there is none.
 *
 * Candidates, each `gap` off what it stands beside: every x with every y of the lines along the edges of the drawing,
 * of the `NEAREST_EDGES` taken rects nearest to it and of `area`, and in line with the drawing's middle (at most 69 of
 * each); and beside each side of every taken rect, flush with its ends, pulled onto `area` (eight each). One pass tries
 * only those nearer than the best free one so far, against a grid of cells the size of the box (larger on a page more
 * than `GRID_MOST` boxes across), so each try meets only what lies in the few cells under it. With 2,000 objects that
 * is about 21,000 candidates, no sort but of the 2,000 distances, and on a full page a few hundred thousand rect tests.
 */
export function nearestFreePlace(box: LiveRect, drawing: LiveRect, area: LiveRect, taken: readonly LiveRect[], gap: number): LivePoint | undefined {
  const { width: w, height: h } = box;
  const inner = { x: area.x + gap, y: area.y + gap, width: area.width - 2 * gap, height: area.height - 2 * gap };
  if (!(w > 0 && h > 0) || inner.width < w || inner.height < h) return undefined;
  const middle = { x: drawing.x + drawing.width / 2, y: drawing.y + drawing.height / 2 };
  const count = taken.length + 1;
  // What is taken, grown by the gap, as [left, top, right, bottom] in a row; the drawing first.
  const blocked = new Float64Array(4 * count);
  [drawing, ...taken].forEach((r, index) => blocked.set([r.x - gap, r.y - gap, r.x + r.width + gap, r.y + r.height + gap], 4 * index));
  const away = (index: number) => {
    const at = 4 * index;
    return Math.hypot(Math.max(blocked[at]! - middle.x, 0, middle.x - blocked[at + 2]!), Math.max(blocked[at + 1]! - middle.y, 0, middle.y - blocked[at + 3]!));
  };
  const nearest = [...taken.keys()].map(index => ({ index: index + 1, away: away(index + 1) })).sort((a, b) => a.away - b.away)
    .slice(0, NEAREST_EDGES).map(({ index }) => index);
  const right = inner.x + inner.width - w, bottom = inner.y + inner.height - h;
  const lines = (low: number, high: number, size: number, center: number, axis: 0 | 1) => {
    const out = new Set([low, high, center - size / 2]);
    for (const index of [0, ...nearest]) out.add(blocked[4 * index + axis]! - size).add(blocked[4 * index + axis + 2]!);
    return [...out].filter(at => at >= low && at <= high);
  };
  const xs = lines(inner.x, right, w, middle.x, 0), ys = lines(inner.y, bottom, h, middle.y, 1);

  // Candidates as [x, y] in a row, and their distances.
  const places = new Float64Array(2 * (xs.length * ys.length + 8 * count));
  let total = 0;
  const add = (x: number, y: number) => {
    places[2 * total] = Math.min(right, Math.max(inner.x, x));
    places[2 * total + 1] = Math.min(bottom, Math.max(inner.y, y));
    total += 1;
  };
  for (const x of xs) for (const y of ys) add(x, y);
  for (let index = 0; index < count; index += 1) {
    const [left, top, end, foot] = blocked.subarray(4 * index, 4 * index + 4) as unknown as [number, number, number, number];
    add(left - w, top); add(left - w, foot - h); add(end, top); add(end, foot - h);
    add(left, top - h); add(end - w, top - h); add(left, foot); add(end - w, foot);
  }
  // What is taken, by grid cell over `inner`: each try meets only what lies in the cells under it. Cells are the box's
  // size, but no more than `GRID_MOST` a side: a tiny model on a large page would otherwise cost time and memory.
  const cell = Math.max(w, h, inner.width / GRID_MOST, inner.height / GRID_MOST);
  const columns = Math.max(1, Math.ceil(inner.width / cell)), rows = Math.max(1, Math.ceil(inner.height / cell));
  const column = (x: number) => Math.min(columns - 1, Math.max(0, Math.floor((x - inner.x) / cell)));
  const row = (y: number) => Math.min(rows - 1, Math.max(0, Math.floor((y - inner.y) / cell)));
  const grid: number[][] = Array.from({ length: columns * rows }, () => []);
  for (let index = 0; index < count; index += 1) {
    const at = 4 * index;
    if (blocked[at + 2]! <= inner.x || blocked[at]! >= inner.x + inner.width || blocked[at + 3]! <= inner.y || blocked[at + 1]! >= inner.y + inner.height) continue;
    for (let j = row(blocked[at + 1]!); j <= row(blocked[at + 3]!); j += 1) {
      for (let i = column(blocked[at]!); i <= column(blocked[at + 2]!); i += 1) grid[j * columns + i]!.push(at);
    }
  }
  // Touching is free, as `rectsMeet` has it.
  const free = (x: number, y: number) => {
    for (let j = row(y); j <= row(y + h); j += 1) {
      for (let i = column(x); i <= column(x + w); i += 1) {
        for (const at of grid[j * columns + i]!) {
          if (blocked[at]! < x + w && blocked[at + 2]! > x && blocked[at + 1]! < y + h && blocked[at + 3]! > y) return false;
        }
      }
    }
    return true;
  };
  // One pass, no sort: only a place nearer than the best free one so far is tried; the first of equals wins.
  let best: LivePoint | undefined, bestAway = Infinity;
  for (let i = 0; i < total; i += 1) {
    const x = places[2 * i]!, y = places[2 * i + 1]!;
    const away = Math.hypot(x + w / 2 - middle.x, y + h / 2 - middle.y);
    if (away < bestAway && free(x, y)) {
      best = { x: x - box.x, y: y - box.y };
      bestAway = away;
    }
  }
  return best;
}

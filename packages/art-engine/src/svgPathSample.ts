import {
  getPathBBox,
  getPointAtLength,
  getTotalLength,
  isSpace,
  parsePathString
} from "svg-path-commander/util";

export interface SvgPathSamplePoint {
  x: number;
  y: number;
}

type ParsedPath = ReturnType<typeof parsePathString>;

/**
 * Points along a path, in path order.
 *
 * This used to append the four corners of the path's bounding box. Callers treat the list as an
 * ordered walk — it drives the visible stroke, the marker terminals, and hit-testing — so those
 * corners were phantom segments: a bent polyline drew its legs and then scribbled its own bounding
 * rectangle, hit-testing reported hits along empty box edges, and the end terminal snapped to
 * whichever corner came last, putting the arrowhead on the wrong end pointing the wrong way. No
 * caller ever wanted them; the two that asked for bounds asked `getPathBBox` directly.
 *
 * The path text is read once. A single subpath made only of straight lines is walked once here,
 * with the same arithmetic, in the same order, as svg-path-commander's `getTotalLength` and
 * `getPointAtLength`, including how that library behaves at corners and at the end. Any other path
 * (curves, arcs, several subpaths) goes through the library's own functions, handed the parsed path
 * instead of the text so that it is not parsed again for every point.
 */
export function svgPathSamplePoints(pathD: string): SvgPathSamplePoint[] {
  try {
    const parsed = parseValidPath(pathD);
    if (!parsed) {
      return [];
    }

    const lines = straightLineWalk(parsed);
    if (lines && Number.isFinite(lines.length) && lines.length > 0) {
      return sampleStraightLines(lines);
    }

    return sampleWithLibrary(parsed);
  } catch {
    return [];
  }
}

/**
 * The parsed path, or undefined for what `isValidPath` rejects: empty or non-string input, a parse
 * error, or a first command that is not a moveto. The parser itself forces the first command to an
 * absolute `M`, so the original command is read from the text.
 */
function parseValidPath(pathD: string): ParsedPath | undefined {
  if (typeof pathD !== "string" || !pathD.length) {
    return undefined;
  }
  let first = 0;
  while (first < pathD.length && isSpace(pathD.charCodeAt(first))) {
    first += 1;
  }
  const command = pathD.charAt(first);
  if (command !== "M" && command !== "m") {
    return undefined;
  }
  const parsed = parsePathString(pathD);
  return parsed.length ? parsed : undefined;
}

function sampleWithLibrary(parsed: ParsedPath): SvgPathSamplePoint[] {
  const length = getTotalLength(parsed);
  if (!Number.isFinite(length) || length <= 0) {
    // A zero-length path is a dot: its bounding box collapses to that point.
    const bounds = getPathBBox(parsed);
    return [{ x: bounds.x, y: bounds.y }].filter(
      (point) => Number.isFinite(point.x) && Number.isFinite(point.y)
    );
  }

  const steps = sampleSteps(length);
  return Array.from({ length: steps + 1 }, (_, index) => {
    const point = getPointAtLength(parsed, length * index / steps);
    return { x: point.x, y: point.y };
  }).filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
}

function sampleSteps(length: number): number {
  return Math.max(8, Math.min(96, Math.ceil(length / 8)));
}

interface StraightLineWalk {
  /** Start of the subpath (the library's moveto point). */
  startX: number;
  startY: number;
  /** Per segment: start, end, length, and whether it is the closing segment. */
  fromX: number[];
  fromY: number[];
  toX: number[];
  toY: number[];
  lengths: number[];
  closing: boolean[];
  /** Per segment: total length of all segments before it; one extra entry holds the full total. */
  before: number[];
  length: number;
}

// The library's `getLineLength`: sqrt of the squared differences, in this order.
function lineLength(x1: number, y1: number, x2: number, y2: number): number {
  return Math.sqrt((x1 - x2) * (x1 - x2) + (y1 - y2) * (y1 - y2));
}

/**
 * Walks a path of one subpath and straight lines only: a first moveto, then L, H, V (absolute or
 * relative, implicit lines after the moveto included), and at most one closing Z last. Returns
 * undefined for anything else. Coordinates follow the library's normalization, `value + (relative ?
 * current : 0)`, so even the sign of a zero matches.
 */
function straightLineWalk(parsed: ParsedPath): StraightLineWalk | undefined {
  const first = parsed[0];
  if (!first || first[0] !== "M" || parsed.length < 2) {
    return undefined;
  }

  const startX = (first[1] as number) + 0;
  const startY = (first[2] as number) + 0;
  const walk: StraightLineWalk = {
    startX,
    startY,
    fromX: [],
    fromY: [],
    toX: [],
    toY: [],
    lengths: [],
    closing: [],
    before: [0],
    length: 0
  };

  let x = startX;
  let y = startY;
  let total = 0;
  for (let index = 1; index < parsed.length; index += 1) {
    const segment = parsed[index];
    const command = segment[0];
    let nextX = x;
    let nextY = y;
    let closing = false;
    if (command === "L" || command === "l") {
      const relative = command === "l";
      nextX = (segment[1] as number) + (relative ? x : 0);
      nextY = (segment[2] as number) + (relative ? y : 0);
    } else if (command === "H" || command === "h") {
      nextX = (segment[1] as number) + (command === "h" ? x : 0);
    } else if (command === "V" || command === "v") {
      nextY = (segment[1] as number) + (command === "v" ? y : 0);
    } else if ((command === "Z" || command === "z") && index === parsed.length - 1) {
      nextX = startX;
      nextY = startY;
      closing = true;
    } else {
      return undefined;
    }

    const length = lineLength(x, y, nextX, nextY);
    walk.fromX.push(x);
    walk.fromY.push(y);
    walk.toX.push(nextX);
    walk.toY.push(nextY);
    walk.lengths.push(length);
    walk.closing.push(closing);
    total += length;
    walk.before.push(total);
    x = nextX;
    y = nextY;
  }

  walk.length = total;
  return walk;
}

/**
 * All sample points in one pass, matching `getPointAtLength` exactly:
 * - below 1e-5 the answer is the moveto point;
 * - the walk stops at the first segment whose start length is not below the target; if the target
 *   is within 1e-5 of that start length (or past the total), the answer is the END of that
 *   segment, which at a corner is the far end of the next segment, not the corner;
 * - otherwise the answer is the point inside the last segment that started below the target;
 * - a closing segment answers the moveto point, not a point along the closing line.
 */
function sampleStraightLines(walk: StraightLineWalk): SvgPathSamplePoint[] {
  const { before, length } = walk;
  const count = walk.lengths.length;
  const steps = sampleSteps(length);
  const points: SvgPathSamplePoint[] = [];
  let stop = 1;

  for (let index = 0; index <= steps; index += 1) {
    const distance = length * index / steps;
    let point: SvgPathSamplePoint;
    if (distance < 1e-5) {
      point = { x: walk.startX, y: walk.startY };
    } else {
      // First segment starting at or beyond the distance, or `count` when there is none.
      while (stop > 1 && before[stop - 1] >= distance) {
        stop -= 1;
      }
      while (stop < count && before[stop] < distance) {
        stop += 1;
      }
      const reach = stop < count ? stop : count - 1;
      if (distance > before[stop] - 1e-5) {
        point = { x: walk.toX[reach], y: walk.toY[reach] };
      } else {
        point = pointInSegment(walk, stop - 1, distance - before[stop - 1]);
      }
    }
    if (Number.isFinite(point.x) && Number.isFinite(point.y)) {
      points.push(point);
    }
  }
  return points;
}

// The library's `getPointAtLineLength` for lines; the closing segment answers its subpath start.
function pointInSegment(walk: StraightLineWalk, segment: number, distance: number): SvgPathSamplePoint {
  if (walk.closing[segment]) {
    return { x: walk.startX, y: walk.startY };
  }
  const x1 = walk.fromX[segment];
  const y1 = walk.fromY[segment];
  const x2 = walk.toX[segment];
  const y2 = walk.toY[segment];
  if (distance <= 0) {
    return { x: x1, y: y1 };
  }
  const length = walk.lengths[segment];
  if (distance >= length) {
    return { x: x2, y: y2 };
  }
  const t = distance / length;
  return { x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t };
}

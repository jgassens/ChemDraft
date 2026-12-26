/**
 * Fewer points for the curve of a copied spectrum. The curve is sampled finer than the eye can tell, so most points
 * lie on the line between their neighbors. A point is left out only where that moves the drawn line by less than the
 * tolerance, and every local maximum and minimum stays, so the top of every line and every dip between the lines of
 * a multiplet is exactly where it was drawn.
 */
export interface CurvePoint { x: number; y: number }

/** The indexes of the points that must stay: both ends, and each turn from rising to falling or the other way. A flat
 * top or bottom keeps both of its ends. */
function turningPoints(points: readonly CurvePoint[]): number[] {
  const kept = [0];
  let direction = 0;
  let plateauStart = -1;
  for (let index = 1; index < points.length; index += 1) {
    const step = Math.sign(points[index]!.y - points[index - 1]!.y);
    if (step === 0) {
      if (plateauStart < 0) plateauStart = index - 1;
      continue;
    }
    if (direction !== 0 && step !== direction) {
      // The turn is at the last point before the new direction; a flat top also keeps the point where it began.
      if (plateauStart >= 0) kept.push(plateauStart);
      kept.push(index - 1);
    }
    direction = step;
    plateauStart = -1;
  }
  kept.push(points.length - 1);
  return [...new Set(kept)].sort((a, b) => a - b);
}

/** How far `point` stands from the segment `from`-`to`. */
function distanceToSegment(point: CurvePoint, from: CurvePoint, to: CurvePoint): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = dx * dx + dy * dy;
  const share = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length));
  return Math.hypot(point.x - (from.x + share * dx), point.y - (from.y + share * dy));
}

/** Douglas-Peucker over `points[from..to]`, marking in `keep` the points that stay. Iterative: a curve has thousands of points. */
function markFarPoints(points: readonly CurvePoint[], from: number, to: number, tolerance: number, keep: Uint8Array): void {
  const pending: [number, number][] = [[from, to]];
  while (pending.length > 0) {
    const [start, end] = pending.pop()!;
    let farthest = -1;
    let farthestDistance = tolerance;
    for (let index = start + 1; index < end; index += 1) {
      const distance = distanceToSegment(points[index]!, points[start]!, points[end]!);
      if (distance > farthestDistance) {
        farthest = index;
        farthestDistance = distance;
      }
    }
    if (farthest < 0) continue;
    keep[farthest] = 1;
    pending.push([start, farthest], [farthest, end]);
  }
}

/** The points of `points` that remain at `tolerance` (in the units of the points), in their order. */
export function simplifyCurve(points: readonly CurvePoint[], tolerance: number): CurvePoint[] {
  if (points.length <= 2) return [...points];
  const keep = new Uint8Array(points.length);
  const turns = turningPoints(points);
  for (const index of turns) keep[index] = 1;
  // Between two turns the line rises or falls only, so the points left out there can only be those near the segment.
  for (let at = 1; at < turns.length; at += 1) markFarPoints(points, turns[at - 1]!, turns[at]!, tolerance, keep);
  return points.filter((_point, index) => keep[index] === 1);
}

/**
 * The pieces of one drawn curve as whole curves. The window draws a curve in pieces, one for each stretch of one color,
 * each starting where the one before it ends. Consecutive pieces of the same kind whose end and start are the same point
 * become one curve, and a point that repeats the one before it is left out (the sampling can write a line's top twice),
 * so no point is doubled. A piece that does not begin where the one before it ends, or is of another kind, starts a new
 * curve, so a real gap is never drawn across.
 */
export function joinCurvePieces<T extends { alternative: boolean; points: readonly CurvePoint[] }>(pieces: readonly T[]): { alternative: boolean; points: CurvePoint[] }[] {
  const curves: { alternative: boolean; points: CurvePoint[] }[] = [];
  const append = (points: CurvePoint[], more: readonly CurvePoint[]): void => {
    for (const point of more) {
      const end = points.at(-1);
      if (!end || end.x !== point.x || end.y !== point.y) points.push(point);
    }
  };
  for (const piece of pieces) {
    if (piece.points.length === 0) continue;
    const last = curves.at(-1);
    const end = last?.points.at(-1);
    const start = piece.points[0]!;
    if (last && end && last.alternative === piece.alternative && end.x === start.x && end.y === start.y) {
      append(last.points, piece.points);
    } else {
      const points: CurvePoint[] = [];
      append(points, piece.points);
      curves.push({ alternative: piece.alternative, points });
    }
  }
  return curves;
}

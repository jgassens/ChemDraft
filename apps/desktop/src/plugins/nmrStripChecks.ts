import type { PlacedStripLabel, StripGeometry } from "./nmrShiftStrip";

/**
 * What a placed strip must satisfy, as plain checks for tests: the same rules the layout is built to
 * keep, measured on its output. Each function returns the problems it found, so a test can show them.
 */

type Point = { x: number; y: number };

function segmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  const cross = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  const pointToSegment = (p: Point, s: Point, e: Point) => {
    const dx = e.x - s.x, dy = e.y - s.y;
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.x) * dx + (p.y - s.y) * dy) / length));
    return Math.hypot(p.x - (s.x + t * dx), p.y - (s.y + t * dy));
  };
  return Math.min(pointToSegment(a, c, d), pointToSegment(b, c, d), pointToSegment(c, a, b), pointToSegment(d, a, b));
}

function segmentToBox(a: Point, b: Point, box: { x: number; y: number; width: number; height: number }): number {
  const corners = [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y }, { x: box.x + box.width, y: box.y + box.height }, { x: box.x, y: box.y + box.height }];
  const inside = (p: Point) => p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;
  if (inside(a) || inside(b)) return 0;
  let least = Infinity;
  for (let i = 0; i < 4; i += 1) least = Math.min(least, segmentDistance(a, b, corners[i]!, corners[(i + 1) % 4]!));
  return least;
}

/** The box of a label: its width across, and its length from where the text starts upward. */
export function stripLabelBox(label: Pick<PlacedStripLabel, "x" | "bottom" | "length">, width: number) {
  return { x: label.x - width / 2, y: label.bottom - label.length, width, height: label.length };
}

/** Where a line stands at a height; undefined above its start and under its end. */
function xAt(line: readonly Point[], y: number): number | undefined {
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1]!, b = line[i]!;
    if (y < a.y || y > b.y) continue;
    return b.y === a.y ? b.x : a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y);
  }
  return undefined;
}

/** The part of a line above a height. */
function partAbove(line: readonly Point[], y: number): Point[] {
  const kept = line.filter((point) => point.y <= y + 1e-6);
  const x = xAt(line, y);
  if (x !== undefined && kept.length > 0 && kept.at(-1)!.y < y - 1e-6) kept.push({ x, y });
  return kept;
}

/** `peaks` holds the x of each label's peak, worked out by the test from its shift and the axis. */
export function stripProblems(
  placed: readonly PlacedStripLabel[], peaks: ReadonlyMap<string, number>, geometry: StripGeometry, height: number
): string[] {
  const problems: string[] = [];
  const ordered = [...placed].sort((a, b) => (peaks.get(a.key)! - peaks.get(b.key)!) || a.key.localeCompare(b.key, "en", { numeric: true }));
  // Labels and lines keep the order of the peaks.
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i]!.x < ordered[i - 1]!.x - 1e-6) problems.push(`label ${ordered[i]!.key} is left of ${ordered[i - 1]!.key}`);
  }
  // Under the lowest row the lines run together towards their peaks; above that they keep their distance.
  const lowest = Math.max(...placed.filter((label) => label.row === 0).map((label) => label.leader[0]!.y));
  for (const label of placed) {
    const off = Math.abs(label.leader.at(-1)!.x - peaks.get(label.key)!);
    if (off > 0.11) problems.push(`the line of ${label.key} ends ${off.toFixed(2)} px beside its peak`);
    const box = stripLabelBox(label, geometry.labelWidth);
    if (box.x < geometry.left - 1e-6 || box.x + box.width > geometry.right + 1e-6) problems.push(`label ${label.key} leaves the plot sideways`);
    if (box.y < 0 || label.bottom > height) problems.push(`label ${label.key} leaves the strip`);
    for (const point of label.leader) if (point.x < geometry.left - 1.1 || point.x > geometry.right + 1.1) problems.push(`line of ${label.key} leaves the plot`);
  }
  for (let i = 0; i < placed.length; i += 1) {
    const a = placed[i]!;
    const boxA = stripLabelBox(a, geometry.labelWidth);
    for (let j = i + 1; j < placed.length; j += 1) {
      const b = placed[j]!;
      const boxB = stripLabelBox(b, geometry.labelWidth);
      const overlapX = boxA.x < boxB.x + boxB.width && boxB.x < boxA.x + boxA.width;
      const overlapY = boxA.y < boxB.y + boxB.height && boxB.y < boxA.y + boxA.height;
      if (overlapX && overlapY) problems.push(`labels ${a.key} and ${b.key} overlap`);
      if (a.row === b.row && Math.abs(a.x - b.x) < geometry.pitch - 1e-6) problems.push(`labels ${a.key} and ${b.key} of one row are closer than the pitch`);
      const [first, second] = peaks.get(a.key)! <= peaks.get(b.key)! ? [a, b] : [b, a];
      const equal = peaks.get(a.key) === peaks.get(b.key);
      for (const { y } of [...a.leader, ...b.leader]) {
        const one = xAt(first.leader, y), other = xAt(second.leader, y);
        // Lines are written to a tenth of a pixel.
        if (!equal && one !== undefined && other !== undefined && one > other + 0.11) problems.push(`the lines of ${a.key} and ${b.key} cross`);
      }
      const upperA = partAbove(a.leader, lowest), upperB = partAbove(b.leader, lowest);
      for (let p = 1; p < upperA.length; p += 1) {
        for (let q = 1; q < upperB.length; q += 1) {
          const gap = segmentDistance(upperA[p - 1]!, upperA[p]!, upperB[q - 1]!, upperB[q]!);
          if (gap < 1) problems.push(`lines of ${a.key} and ${b.key} come within ${gap.toFixed(2)} px`);
        }
      }
    }
    // A line stays clear of every other label.
    for (const other of placed) {
      if (other === a) continue;
      const box = stripLabelBox(other, geometry.labelWidth);
      for (let p = 1; p < a.leader.length; p += 1) {
        const gap = segmentToBox(a.leader[p - 1]!, a.leader[p]!, box);
        if (gap < 1) problems.push(`line of ${a.key} touches label ${other.key}`);
      }
    }
  }
  return problems;
}

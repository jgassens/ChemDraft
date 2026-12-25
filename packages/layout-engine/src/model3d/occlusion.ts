import type { Ball } from "./balls";
import type { Model3DProjection } from "./projection";
import type { ProjectedModel3DPoint as Point } from "./types";

// Buckets contain centers in increasing depth order.
export function occluders(sorted: Ball[], camera: Model3DProjection, spend?: (steps: number) => void) {
  return spatialSearch(sorted, camera.units, camera.origin, spend);
}

export function spatialSearch<T extends { page: Point & { radius: number } }>(
  sorted: T[], units: number, origin: { x: number; y: number }, spend: (steps: number) => void = () => {}
) {
  const cells = new Map<number, T[]>();
  const size = 2 * units;
  const column = (x: number) => Math.floor((x - origin.x) / size);
  const row = (y: number) => Math.floor((y - origin.y) / size);
  // Valid positions are within ±1e6 Å per axis and magnification is capped at 2.
  const key = (x: number, y: number) => x * 1e7 + y;
  let maxRadius = 0, maxDepthRadius = 0;
  for (const ball of sorted) {
    const p = ball.page;
    const id = key(column(p.x), row(p.y));
    const cell = cells.get(id);
    if (cell) cell.push(ball);
    else cells.set(id, [ball]);
    maxRadius = Math.max(maxRadius, p.radius);
    maxDepthRadius = Math.max(maxDepthRadius, p.radius / p.scale);
  }

  return function candidates(a: Point, b: Point, width: number, dashRadius?: number, sphere = false) {
    const left = Math.min(a.x, b.x) - width, right = Math.max(a.x, b.x) + width;
    const top = Math.min(a.y, b.y) - width, bottom = Math.max(a.y, b.y) + width;
    const x0 = column(left - maxRadius), x1 = column(right + maxRadius);
    const y0 = row(top - maxRadius), y1 = row(bottom + maxRadius);
    const low = Math.min(a.depth, b.depth) - (dashRadius === undefined ? 0 : maxDepthRadius + dashRadius);
    const high = sphere ? a.depth + width + maxDepthRadius
      : dashRadius === undefined ? Math.max(a.depth, b.depth) : Infinity;
    const hits: T[] = [];
    let steps = 0;
    function scan(cell: T[]) {
      let i = 0, end = cell.length;
      while (i < end) {
        const mid = (i + end) >>> 1;
        if (cell[mid].page.depth < low) i = mid + 1;
        else end = mid;
      }
      for (; i < cell.length; i++) {
        steps++;
        const p = cell[i].page;
        if (p.depth >= high) break;
        if (p.x + p.radius >= left && p.x - p.radius <= right
          && p.y + p.radius >= top && p.y - p.radius <= bottom) hits.push(cell[i]);
      }
    }
    const many = (x1 - x0 + 1) * (y1 - y0 + 1) > sorted.length;
    spend(many ? 1 : (x1 - x0 + 1) * (y1 - y0 + 1));
    if (many) scan(sorted);
    else for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const cell = cells.get(key(x, y));
      if (cell) scan(cell);
    }
    spend(steps);
    return hits;
  };
}

export type Occluders = ReturnType<typeof occluders>;

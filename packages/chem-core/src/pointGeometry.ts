export interface GeometryPoint { x: number; y: number }

/** Mirror image of `point` in the line through `a` and `b`: its projection onto the line, doubled
 *  back. `point` itself when `a` and `b` coincide (there is no line). */
export function reflectPointAcrossLine(point: GeometryPoint, a: GeometryPoint, b: GeometryPoint): GeometryPoint {
  const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
  if (!(length2 > 0)) return { x: point.x, y: point.y };
  const along = ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2;
  return { x: 2 * (a.x + along * dx) - point.x, y: 2 * (a.y + along * dy) - point.y };
}

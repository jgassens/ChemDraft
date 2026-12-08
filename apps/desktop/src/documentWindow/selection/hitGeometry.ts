import type { ClientPoint } from "../types/canvasTypes";

export function normalizedRect(startPoint: ClientPoint, latestPoint: ClientPoint): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const x = Math.min(startPoint.x, latestPoint.x);
  const y = Math.min(startPoint.y, latestPoint.y);
  return {
    x,
    y,
    width: Math.abs(startPoint.x - latestPoint.x),
    height: Math.abs(startPoint.y - latestPoint.y)
  };
}

export function rectangleContainsRect(
  outer: { x: number; y: number; width: number; height: number },
  inner: { x: number; y: number; width: number; height: number }
): boolean {
  return (
    inner.x >= outer.x &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y >= outer.y &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function rectangleIntersectsRect(
  first: { x: number; y: number; width: number; height: number },
  second: { x: number; y: number; width: number; height: number }
): boolean {
  return (
    first.x <= second.x + second.width &&
    first.x + first.width >= second.x &&
    first.y <= second.y + second.height &&
    first.y + first.height >= second.y
  );
}

export function pointInRect(
  point: ClientPoint,
  rect: { x: number; y: number; width: number; height: number }
): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

export function polygonIntersectsRect(
  polygon: readonly ClientPoint[],
  rect: { x: number; y: number; width: number; height: number }
): boolean {
  if (polygon.length < 3) {
    return false;
  }

  const corners = rectCorners(rect);
  return (
    corners.some((corner) => pointInPolygon(corner, polygon)) ||
    polygon.some((point) => pointInRect(point, rect)) ||
    polygonEdges(polygon).some(([start, end]) => lineIntersectsRect(start, end, rect))
  );
}

export function pointInPolygon(point: ClientPoint, polygon: readonly ClientPoint[]): boolean {
  if (polygon.length < 3) {
    return false;
  }

  if (polygonEdges(polygon).some(([start, end]) => pointOnSegment(point, start, end))) {
    return true;
  }

  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    const crossesY = (currentPoint.y > point.y) !== (previousPoint.y > point.y);
    if (!crossesY) {
      continue;
    }

    const xAtY = ((previousPoint.x - currentPoint.x) * (point.y - currentPoint.y)) /
      (previousPoint.y - currentPoint.y) + currentPoint.x;
    if (point.x <= xAtY) {
      inside = !inside;
    }
  }
  return inside;
}

export function lineIntersectsPolygon(
  start: ClientPoint,
  end: ClientPoint,
  polygon: readonly ClientPoint[]
): boolean {
  return (
    pointInPolygon(start, polygon) ||
    pointInPolygon(end, polygon) ||
    polygonEdges(polygon).some(([edgeStart, edgeEnd]) => segmentsIntersect(start, end, edgeStart, edgeEnd))
  );
}

export function lineIntersectsRect(
  start: ClientPoint,
  end: ClientPoint,
  rect: { x: number; y: number; width: number; height: number }
): boolean {
  const left = rect.x;
  const right = rect.x + rect.width;
  const top = rect.y;
  const bottom = rect.y + rect.height;

  return (
    segmentsIntersect(start, end, { x: left, y: top }, { x: right, y: top }) ||
    segmentsIntersect(start, end, { x: right, y: top }, { x: right, y: bottom }) ||
    segmentsIntersect(start, end, { x: right, y: bottom }, { x: left, y: bottom }) ||
    segmentsIntersect(start, end, { x: left, y: bottom }, { x: left, y: top })
  );
}

function polygonEdges(polygon: readonly ClientPoint[]): Array<[ClientPoint, ClientPoint]> {
  return polygon.map((point, index) => [point, polygon[(index + 1) % polygon.length]]);
}

export function polygonContainsRect(
  polygon: readonly ClientPoint[],
  rect: { x: number; y: number; width: number; height: number },
  marginPx = 0
): boolean {
  const expanded = {
    x: rect.x - marginPx,
    y: rect.y - marginPx,
    width: rect.width + marginPx * 2,
    height: rect.height + marginPx * 2
  };
  return rectangleContainsRect(polygonBounds(polygon), expanded) &&
    rectCorners(expanded).every((point) => pointInPolygon(point, polygon));
}

function polygonBounds(polygon: readonly ClientPoint[]): { x: number; y: number; width: number; height: number } {
  const xs = polygon.map((point) => point.x);
  const ys = polygon.map((point) => point.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return {
    x: minX,
    y: minY,
    width: Math.max(...xs) - minX,
    height: Math.max(...ys) - minY
  };
}

function rectCorners(rect: { x: number; y: number; width: number; height: number }): ClientPoint[] {
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height }
  ];
}

function segmentsIntersect(a: ClientPoint, b: ClientPoint, c: ClientPoint, d: ClientPoint): boolean {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const cdx = d.x - c.x;
  const cdy = d.y - c.y;
  const denominator = abx * cdy - aby * cdx;

  if (denominator === 0) {
    return false;
  }

  const acx = c.x - a.x;
  const acy = c.y - a.y;
  const t = (acx * cdy - acy * cdx) / denominator;
  const u = (acx * aby - acy * abx) / denominator;

  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

function pointOnSegment(point: ClientPoint, start: ClientPoint, end: ClientPoint): boolean {
  const lengthSquared = (end.x - start.x) ** 2 + (end.y - start.y) ** 2;
  if (lengthSquared === 0) {
    // Degenerate (zero-length) segment — lasso paths routinely contain consecutive
    // duplicate points (release without moving). Without this guard the cross/dot
    // math below degenerates to 0 <= 0 and EVERY point tests "on segment", which
    // made pointInPolygon swallow the whole page and the lasso grab whole molecules.
    return point.x === start.x && point.y === start.y;
  }

  const cross = (point.y - start.y) * (end.x - start.x) - (point.x - start.x) * (end.y - start.y);
  if (Math.abs(cross) > 0.0001) {
    return false;
  }

  const dot = (point.x - start.x) * (end.x - start.x) + (point.y - start.y) * (end.y - start.y);
  if (dot < 0) {
    return false;
  }

  return dot <= lengthSquared;
}

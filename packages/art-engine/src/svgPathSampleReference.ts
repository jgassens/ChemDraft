import {
  getPathBBox,
  getPointAtLength,
  getTotalLength,
  isValidPath
} from "svg-path-commander/util";

/**
 * Test reference only: a plain copy of `svgPathSamplePoints` as it was before it read the path
 * once. It hands the path text to every library call, so each point reads and walks the whole
 * path again. Tests compare the shipped function with this one, exactly.
 */
export function referenceSvgPathSamplePoints(pathD: string): { x: number; y: number }[] {
  try {
    if (!isValidPath(pathD)) {
      return [];
    }
    const length = getTotalLength(pathD);
    if (!Number.isFinite(length) || length <= 0) {
      const bounds = getPathBBox(pathD);
      return [{ x: bounds.x, y: bounds.y }].filter(
        (point) => Number.isFinite(point.x) && Number.isFinite(point.y)
      );
    }

    const steps = Math.max(8, Math.min(96, Math.ceil(length / 8)));
    return Array.from({ length: steps + 1 }, (_, index) => {
      const point = getPointAtLength(pathD, length * index / steps);
      return { x: point.x, y: point.y };
    }).filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  } catch {
    return [];
  }
}

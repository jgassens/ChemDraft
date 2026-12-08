import type { ClientPoint } from "./types/canvasTypes";

export const DOCUMENT_OBJECT_LAYER_OFFSET = 20;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function markFrame<T>(label: string, fn: () => T): T {
  const perf = typeof performance !== "undefined" ? performance : undefined;
  const start = perf?.now();
  try {
    return fn();
  } finally {
    if (start !== undefined) {
      const elapsed = perf!.now() - start;
      if (elapsed > 8) {
        console.warn(`[perf] ${label}: ${elapsed.toFixed(1)}ms`);
      }
    }
  }
}

export function clientPointDistance(left: ClientPoint, right: ClientPoint): number {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

export function cssEscapeIdentifier(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&");
}

export function degreesToRadians(degrees: number): number {
  return degrees * Math.PI / 180;
}

export function radiansToDegrees(radians: number): number {
  return radians * 180 / Math.PI;
}

export function capitalizeLabel(label: string): string {
  return label.length > 0 ? `${label[0].toUpperCase()}${label.slice(1)}` : label;
}

export function clientPointIsInsideRect(
  point: ClientPoint,
  rect: Pick<DOMRect, "bottom" | "left" | "right" | "top">
): boolean {
  return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
}

export function pageScaledCssPx(value: number): string {
  return `calc(${value}px * var(--page-scale))`;
}

export function formatSvgNumber(value: number): number {
  return Number(value.toFixed(3));
}

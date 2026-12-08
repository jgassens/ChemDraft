import type { ResolvedBondCrossing } from "@chemdraft/layout-engine";
import { clientToPage } from "../../interaction/camera";
import { clientPointDistance } from "../canvasPrimitives";
import type { ClientPoint, WebKitGestureEvent } from "../types/canvasTypes";

export function findNearestCrossingHit(
  crossings: readonly ResolvedBondCrossing[],
  point: ClientPoint,
  hitRadius = 10
): ResolvedBondCrossing | undefined {
  return crossings
    .map((crossing) => ({
      crossing,
      distance: clientPointDistance(point, crossing.point)
    }))
    .filter((candidate) => candidate.distance <= hitRadius)
    .sort((left, right) => left.distance - right.distance || left.crossing.key.localeCompare(right.crossing.key))[0]?.crossing;
}

function clientPointFromElementCenter(element: HTMLElement): ClientPoint {
  const rect = element.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2
  };
}

export function clientPointFromGesture(
  event: WebKitGestureEvent,
  element: HTMLElement,
  fallback?: ClientPoint
): ClientPoint {
  if (typeof event.clientX === "number" && typeof event.clientY === "number") {
    return { x: event.clientX, y: event.clientY };
  }

  return fallback ?? clientPointFromElementCenter(element);
}

export function shouldUseViewportWheelZoom(event: Pick<globalThis.WheelEvent, "ctrlKey" | "deltaY" | "metaKey">): boolean {
  return Number.isFinite(event.deltaY) && event.deltaY !== 0 && (event.ctrlKey || event.metaKey);
}

export function pagePointFromRenderedPageRect(
  rect: Pick<DOMRect, "left" | "top">,
  scale: number,
  clientPoint: ClientPoint
): ClientPoint {
  // The page-coordinate conversion lives in the camera module (single source of truth);
  // this thin wrapper preserves the existing call sites and test imports.
  return clientToPage(clientPoint, { pageRect: rect, scale });
}

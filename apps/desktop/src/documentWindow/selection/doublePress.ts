import type { ObjectResizeCorner } from "../types/gestureStateTypes";

// Whole-molecule double-click is normally read from the browser's `event.detail` click
// counter. That counter is unreliable when the first press mutates the DOM/selection under
// the pointer (seen at low zoom, where the wide bond catcher routes the press to the object
// handler and the first click selects a part, so the second press never reaches detail 2).
// We OR `event.detail` with a self-tracked detector keyed on wall-clock time and SCREEN
// distance (zoom-independent), shared by the page and object selection handlers.
const DOUBLE_PRESS_MS = 400;
export const DOUBLE_PRESS_SCREEN_PX = 6;

export interface SelectionPressSample {
  time: number;
  x: number;
  y: number;
  /** The document object resolved under the press, if any. */
  objectId?: string;
  /**
   * The molecule sub-part the press resolved to (atom/bond/ring), if any. Different parts count
   * only when both presses stay on the same molecule and are spatially tight; clicking a distant
   * ring or a neighboring molecule remains ordinary part selection.
   */
  partKey?: string;
}

export type TransformHandlePressKind =
  | "rotate-z"
  | "rotate-xy"
  | `resize-${ObjectResizeCorner}`;

export interface TransformHandlePressSample extends SelectionPressSample {
  objectId: string;
  handleKind: TransformHandlePressKind;
}

/**
 * True when `current` is the second press of a double-click. Two presses that resolve to the
 * same object within the time window count, even when they land on different visible parts —
 * a small low-zoom object can span more than the screen-distance fallback, and the first press
 * mutates selection so the browser's `event.detail` counter is unreliable. Empty-canvas /
 * cross-target presses fall back to a tight screen-distance check.
 */
export function isSelectionDoublePress(
  previous: SelectionPressSample | undefined,
  current: SelectionPressSample,
  windowMs: number = DOUBLE_PRESS_MS,
  radiusPx: number = DOUBLE_PRESS_SCREEN_PX
): boolean {
  if (!previous || current.time - previous.time > windowMs) {
    return false;
  }
  // When both presses resolve to an object, the double-click is defined by the same object
  // (regardless of screen distance — a small low-zoom object exceeds the fallback radius).
  if (previous.objectId !== undefined && current.objectId !== undefined) {
    return previous.objectId === current.objectId;
  }
  // Empty-canvas / unresolved presses fall back to a tight screen-distance check.
  return Math.hypot(current.x - previous.x, current.y - previous.y) <= radiusPx;
}

export function isTransformHandleDoublePress(
  previous: TransformHandlePressSample | undefined,
  current: TransformHandlePressSample,
  windowMs: number = DOUBLE_PRESS_MS,
  radiusPx: number = 18
): boolean {
  return Boolean(
    previous &&
    current.time - previous.time <= windowMs &&
    previous.objectId === current.objectId &&
    previous.handleKind === current.handleKind &&
    Math.hypot(current.x - previous.x, current.y - previous.y) <= radiusPx
  );
}

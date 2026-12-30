/**
 * Where the frame's rotate handle is on screen, and where a drag from it must end to be a quarter turn. The handle's place
 * is the stylesheet's (App.css, `.object-rotate-handle`): jsdom lays nothing out. `rotateHandle.test.ts` holds these
 * numbers to the stylesheet.
 */
import type { Point } from "./planParts";

/** The handle's `top` from the frame's top edge, and its square size. */
export const ROTATE_HANDLE_TOP_PX = -34;
export const ROTATE_HANDLE_SIZE_PX = 25;
/** How far left of the frame's centre line the handle stands in a frame that also offers the 3D tilt handle. */
export const ROTATE_HANDLE_TILT_SHIFT_PX = 17;

/** The centre of the rotate handle of a frame at `box`, in the coordinates `box` is given in. */
export function rotateHandlePoint(box: { x: number; y: number; width: number }, hasTilt3d: boolean): Point {
  return {
    x: box.x + box.width / 2 - (hasTilt3d ? ROTATE_HANDLE_TILT_SHIFT_PX : 0),
    y: box.y + ROTATE_HANDLE_TOP_PX + ROTATE_HANDLE_SIZE_PX / 2
  };
}

/** `from` swung a quarter turn clockwise on screen about `pivot`: the app turns by the angle the pointer sweeps about the
 * pivot it turns about, which need not be the frame's centre. */
export function quarterTurnAbout(from: Point, pivot: Point): Point {
  return { x: pivot.x - (from.y - pivot.y), y: pivot.y + (from.x - pivot.x) };
}

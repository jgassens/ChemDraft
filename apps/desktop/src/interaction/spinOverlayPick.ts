/**
 * Where a pointer is on the Spin 3D overlay: the atom it is over, where a pulled atom is wanted, and whether
 * it is inside the rotate area. Pure; a press and the hover marks both ask here, so they agree.
 */
import {
  conformerCentroid, medianBondLength3d, projectSpin, projectSpinPoint, spinPageDeltaToModel,
  type ScreenPlacement, type SpinOverlayBox
} from "./spinOverlay";
import { quatToViewMatrix, rotateVectorByQuat, type Quaternion, type Vec3 } from "./rotation3d";

/** What picking reads of the overlay. */
export interface SpinPickView {
  quat: Quaternion;
  placement: ScreenPlacement;
  coords3d: ArrayLike<number>;
  bondPairs: readonly (readonly [number, number])[];
}

/** The smallest grab radius around an atom's center, in screen pixels, so it does not shrink with the zoom. */
export const SPIN_GRAB_MIN_CSS_PX = 14;
export const SPIN_GRAB_MIN_TOUCH_CSS_PX = 22;

/** A pull's smallest grab radius in page units, at `pxPerUnit` screen pixels to the page unit. */
export function spinGrabMinRadius(pointerType: string, pxPerUnit: number): number {
  const px = pointerType === "touch" ? SPIN_GRAB_MIN_TOUCH_CSS_PX : SPIN_GRAB_MIN_CSS_PX;
  return pxPerUnit > 0 ? px / pxPerUnit : px;
}

/**
 * The atom at a page point: within half a median bond (6 page units at least, `minRadius` if that is larger)
 * of its projection, the nearest, and on a tie the one nearest the viewer. `minRadius` is the grab
 * area a small or zoomed-out drawing keeps.
 */
export function spinOverlayAtomAt(
  view: SpinPickView, pageX: number, pageY: number, coords: ArrayLike<number> = view.coords3d, minRadius = 0
): number | undefined {
  const projection = projectSpin(coords, view.bondPairs, view.quat, view.placement);
  const hitRadius = Math.max(6, minRadius, 0.5 * view.placement.scale * medianBondLength3d(coords, view.bondPairs));
  let bestIndex: number | undefined;
  let bestScore = Infinity;
  for (const atom of projection.atoms) {
    const dist = Math.hypot(atom.sx - pageX, atom.sy - pageY);
    const score = dist - atom.depth * 1e-3;
    if (dist <= hitRadius && score < bestScore) {
      bestScore = score;
      bestIndex = atom.index;
    }
  }
  return bestIndex;
}

/**
 * Where the pointer wants the held atom: its position when taken, moved by the pointer's page motion in the
 * view plane, so it follows at any orientation. The overlay draws about the drawn atoms' centroid, which a
 * pull moves; that drift, in the view plane, is added so the atom stays under the pointer on screen.
 */
export function spinPullTarget(
  view: Pick<SpinPickView, "quat" | "placement" | "coords3d">,
  taken: { pressPage: { x: number; y: number }; startModel: Vec3; pressCentroid: Vec3 },
  pointer: { pageX: number; pageY: number }
): [number, number, number] {
  const centroid = conformerCentroid(view.coords3d);
  const drift = rotateVectorByQuat(view.quat, [
    centroid[0] - taken.pressCentroid[0], centroid[1] - taken.pressCentroid[1], centroid[2] - taken.pressCentroid[2]
  ]);
  const delta = spinPageDeltaToModel(
    view.quat, view.placement, pointer.pageX - taken.pressPage.x, pointer.pageY - taken.pressPage.y, drift);
  return [taken.startModel[0] + delta[0], taken.startModel[1] + delta[1], taken.startModel[2] + delta[2]];
}

/** A point in the overlay's frame, on the page, as `projectSpin` draws the atoms of `coords`. */
export function spinOverlayPagePointOf(
  view: Pick<SpinPickView, "quat" | "placement">, coords: ArrayLike<number>, point: readonly [number, number, number]
): { x: number; y: number } {
  const { sx, sy } = projectSpinPoint(
    [point[0], point[1], point[2]], conformerCentroid(coords), quatToViewMatrix(view.quat), view.placement);
  return { x: sx, y: sy };
}

/** A client point on the page, for an overlay `rect` whose view box spans the page. */
export function spinOverlayPagePointAt(
  rect: { left: number; top: number; width: number; height: number }, page: { width: number; height: number },
  clientX: number, clientY: number
): { x: number; y: number } {
  return {
    x: rect.width > 0 ? ((clientX - rect.left) / rect.width) * page.width : 0,
    y: rect.height > 0 ? ((clientY - rect.top) / rect.height) * page.height : 0
  };
}

// The rotate area around the molecule's selection box. Its margin is measured per axis in screen (client CSS)
// pixels: the larger of the minimum in CSS pixels and the old fixed margin in page units at the current zoom.
// So a small molecule's area never shrinks below the old one at any zoom, and zoomed out it stays at least
// 48 px wide on screen. A press outside it flattens.
const SPIN_ROTATE_MARGIN_MIN_CSS_PX = 48;
const SPIN_ROTATE_MARGIN_MIN_PAGE_UNITS = 14;

/**
 * Whether a page point is inside the rotate area of `box`, for an overlay `rect` (client px) whose view box
 * spans the page. A zero-size overlay or page counts as a scale of 1.
 */
export function spinOverlayInsideRotateArea(
  rect: { width: number; height: number }, page: { width: number; height: number },
  box: SpinOverlayBox, pageX: number, pageY: number
): boolean {
  const scaleX = rect.width > 0 && page.width > 0 ? rect.width / page.width : 1;
  const scaleY = rect.height > 0 && page.height > 0 ? rect.height / page.height : 1;
  const padX = Math.max(SPIN_ROTATE_MARGIN_MIN_CSS_PX, SPIN_ROTATE_MARGIN_MIN_PAGE_UNITS * scaleX) / scaleX;
  const padY = Math.max(SPIN_ROTATE_MARGIN_MIN_CSS_PX, SPIN_ROTATE_MARGIN_MIN_PAGE_UNITS * scaleY) / scaleY;
  return pageX >= box.x - padX && pageX <= box.x + box.width + padX &&
    pageY >= box.y - padY && pageY <= box.y + box.height + padY;
}

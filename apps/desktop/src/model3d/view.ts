import {
  model3dDrawingTurn, type Model3dQuaternion, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { quatMultiply, rotateVectorByQuat } from "../interaction/rotation3d";

declare const onDrawingNow: unique symbol;

/**
 * How the model sits on the drawing as the drawing is now: its turn, page units per ångström, and offset
 * from the middle of the drawing. Like a stored view it is in the molecule's own frame, before the object's
 * `rotation`, which the page adds when it draws the model (layout-engine storedModel3d.ts), so a model never
 * turns twice.
 *
 * A record's own `view` says how the model sat on the drawing *when it was stored*; storing it again after
 * the drawing was turned, flipped, scaled or moved would lose that change for good. So the record builder
 * takes only this type, which only `model3dDrawingView`, `storedModel3dView` and a fresh first shape make.
 */
export type Model3dDrawingView = Readonly<{
  rotation: Readonly<Model3dQuaternion>;
  unitsPerAngstrom: number;
  offset: Readonly<{ x: number; y: number }>;
}> & { readonly [onDrawingNow]: true };

// The type alone can be cast away; this catches a view that did not come from here at run time too.
const made = new WeakSet<object>();

/**
 * A view the caller has for the drawing as it is now (the Workshop's own turn of the model, say). A stored
 * view, which has `drawnAt`, is refused: take that one through `storedModel3dView`.
 */
export function model3dDrawingView(view: {
  rotation: Readonly<Model3dQuaternion>;
  unitsPerAngstrom: number;
  offset: Readonly<{ x: number; y: number }>;
  drawnAt?: never;
}): Model3dDrawingView {
  if ("drawnAt" in view) {
    throw new RangeError("A stored 3D model's view describes the drawing as it was when stored; use storedModel3dView.");
  }
  const { rotation: { w, x, y, z }, unitsPerAngstrom, offset } = view;
  if (![w, x, y, z, unitsPerAngstrom, offset.x, offset.y].every(Number.isFinite) || !(Math.hypot(w, x, y, z) > 1e-9) ||
      !(unitsPerAngstrom > 0)) {
    throw new RangeError("A 3D model's view needs a turn that is not zero, a positive scale and a finite offset.");
  }
  const placed = Object.freeze({
    rotation: Object.freeze({ w, x, y, z }), unitsPerAngstrom, offset: Object.freeze({ x: offset.x, y: offset.y })
  });
  made.add(placed);
  return placed as Model3dDrawingView;
}

export function isModel3dDrawingView(view: unknown): view is Model3dDrawingView {
  return typeof view === "object" && view !== null && made.has(view);
}

/**
 * The stored view moved onto the drawing as it is now: turned, flipped and scaled as `model3dDrawingTurn`
 * finds the drawing has been since, the way the page draws it. Storing this again draws the same picture.
 */
export function storedModel3dView(
  molecule: Pick<MoleculeObject, "atoms">, record: Model3dReadonly<Pick<Model3dRecordV1, "atoms" | "view">>
): Model3dDrawingView {
  const { rotation: turn, scale } = model3dDrawingTurn(record, molecule);
  const { rotation, unitsPerAngstrom, offset } = record.view;
  // The offset turns in the view frame, where y points up; its depth is dropped (chem-core, model3d.ts).
  const [right, up] = rotateVectorByQuat(turn, [offset.x, -offset.y, 0]);
  return model3dDrawingView({
    rotation: quatMultiply(turn, rotation),
    unitsPerAngstrom: unitsPerAngstrom * scale,
    // `0 -` keeps an unmoved offset +0, as it was stored.
    offset: { x: scale * right, y: 0 - scale * up }
  });
}

// Turning and moving between the screen, where the user acts, and the molecule's own unrotated frame,
// where a model's view is stored (docs/architecture/model3d-storage.md, "Drawing the stored model").
import type { Model3dQuaternion, MoleculeObject } from "@chemdraft/chem-core";
import { quatConjugate, quatMultiply, quatNormalize } from "../interaction/rotation3d";

export type LiveQuaternion = Readonly<Model3dQuaternion>;
export interface LivePoint { x: number; y: number }

/**
 * The turn the page adds for the object's `rotation`, in the view frame (y up, z toward the viewer). The
 * page turns the object clockwise by `rotation` degrees, which in a y-up frame is a turn about z by minus that.
 */
export function moleculeFrameTurn(rotationDegrees: number): LiveQuaternion {
  const half = -(Number.isFinite(rotationDegrees) ? rotationDegrees : 0) * Math.PI / 360;
  return { w: Math.cos(half), x: 0, y: 0, z: Math.sin(half) };
}

/** The turn the page shows for a view turn in the molecule's frame: the object's `rotation` acts after it. */
export function shownTurn(molecule: Pick<MoleculeObject, "rotation">, viewRotation: LiveQuaternion): LiveQuaternion {
  return quatMultiply(moleculeFrameTurn(molecule.rotation), viewRotation);
}

/**
 * The view turn after the user turned the model by `screenTurn` on the screen. The page shows
 * `frame × view`; turning that by `screenTurn` gives `frame × view'` with `view' = frame⁻¹ × screenTurn × frame × view`,
 * so the stored view never holds the object's own rotation and the model never turns twice.
 */
export function turnOnScreen(
  molecule: Pick<MoleculeObject, "rotation">, viewRotation: LiveQuaternion, screenTurn: LiveQuaternion
): LiveQuaternion {
  const frame = moleculeFrameTurn(molecule.rotation);
  return quatNormalize(quatMultiply(quatMultiply(quatMultiply(quatConjugate(frame), screenTurn), frame), viewRotation));
}

/** A page vector (y down) in the molecule's unrotated frame: the page turns that frame clockwise by `rotation`. */
export function pageVectorInMoleculeFrame(molecule: Pick<MoleculeObject, "rotation">, vector: LivePoint): LivePoint {
  const angle = -(Number.isFinite(molecule.rotation) ? molecule.rotation : 0) * Math.PI / 180;
  if (angle === 0) return { x: vector.x, y: vector.y };
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return { x: vector.x * cos - vector.y * sin, y: vector.x * sin + vector.y * cos };
}

/** Eases in and out with no jump in speed at either end. */
export function smootherstep(t: number): number {
  const s = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 1));
  return s * s * s * (s * (6 * s - 15) + 10);
}

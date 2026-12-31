/**
 * The camera an edit holds still: the page's own projection of a model (layout-engine `modelInput`, `layoutModel3D`)
 * with its pivot and reach fixed where they were at the press (`model3DFrame`). The page centers a model on the mean
 * of its atoms, so without this every atom drifts when one is dragged or a new one joins.
 */
import type { Model3dQuaternion, MoleculeObject } from "@chemdraft/chem-core";
import { modelInput, type Model3dPaper, type StoredModel3dRecord } from "@chemdraft/layout-engine";
import {
  createModel3DProjection, layoutModel3D, model3DFrame, type Model3DLayout, type Model3DPoint, type Model3DProjection,
  type Model3DSettings
} from "@chemdraft/layout-engine/model3d";

export interface EditCamera {
  /** Where the page puts the model's middle, its turn and its scale for the frame of the press. */
  placement: { center: { x: number; y: number }; rotation: Model3dQuaternion; unitsPerAngstrom: number };
  pivot: Model3DPoint;
  reach: number;
}

export function frozenLayout(molecule: MoleculeObject, record: StoredModel3dRecord, camera: EditCamera, paper: Readonly<Model3dPaper>): Model3DLayout {
  const input = modelInput(molecule, record, camera.placement, paper);
  return layoutModel3D({ ...input, view: { ...input.view, pivot: camera.pivot, reach: camera.reach } });
}

/**
 * The camera of `record` as the page placed it in `shown`, held. Undefined when the held camera would not draw
 * exactly what the page drew (a drawing turned on the page places its model otherwise): such a drawing is refused.
 */
export function holdCamera(molecule: MoleculeObject, record: StoredModel3dRecord, placement: EditCamera["placement"],
  paper: Readonly<Model3dPaper>, shown: Model3DLayout): EditCamera | undefined {
  const { pivot, reach } = model3DFrame(modelInput(molecule, record, placement, paper).atoms);
  const camera = { placement, pivot, reach };
  const held = new Map(frozenLayout(molecule, record, camera, paper).atoms.map(atom => [atom.id, atom]));
  const same = held.size === shown.atoms.length && shown.atoms.every(atom => {
    const other = held.get(atom.id);
    return other !== undefined && Math.abs(other.x - atom.x) < 1e-6 && Math.abs(other.y - atom.y) < 1e-6;
  });
  return same ? camera : undefined;
}

/** Projects model points (Å) to the page through a held camera, and back at a depth. */
export function cameraProjection(camera: EditCamera, settings: Partial<Model3DSettings>): Model3DProjection {
  return createModel3DProjection({
    atoms: [], settings,
    view: { ...camera.placement, pivot: camera.pivot, reach: camera.reach, dark: false, paper: "#ffffff" }
  });
}

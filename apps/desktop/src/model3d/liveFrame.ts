// What the live view draws, one frame: a record-shaped value handed to the page's own `layoutStoredModel3d`, so
// that the live view and the page share one input to `layoutModel3D` and a model at rest looks the same in both.
import {
  model3dDrawingCenter, moleculeBeforeTilt,
  type Model3dAtom, type Model3dBond, type Model3dQuaternion, type Model3dRecordV1, type Model3dSettings, type Model3dShow,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { layoutStoredModel3d, type Model3dPaper, type StoredModel3dRecord } from "@chemdraft/layout-engine";
import type { Model3DLayout } from "@chemdraft/layout-engine/model3d";
import { quatConjugate, quatNormalize, rotateVectorByQuat } from "../interaction/rotation3d";
import { overlayScale } from "../interaction/spinOverlay";
import { spinBondPairs } from "../interaction/spinFragmentPlacement";
import { buildModel3dRecordFromSession } from "./record";
import { model3dDrawingView } from "./view";

/** A model's atoms as the engine has them: the drawn atoms, then the added hydrogens. Ångström, y up. */
export interface LiveShape {
  readonly drawn: Float64Array;
  readonly hydrogens: Float64Array;
  readonly hydrogenParents: readonly number[];
  /** Engine indices of hydrogens that stand for the rest of a label: never drawn, picked or stored. */
  readonly hiddenHydrogens: readonly number[];
}

/** Where the model sits, in the molecule's unrotated frame, as a stored view has it. Plain numbers, never a view object. */
export interface LivePlace {
  readonly rotation: Readonly<Model3dQuaternion>;
  readonly unitsPerAngstrom: number;
  readonly offset: Readonly<{ x: number; y: number }>;
}

/** One frame: every record atom's position, in record order, and the place. */
export interface LivePose extends LivePlace {
  readonly coords: Float64Array;
}

/** The record's atoms and bonds for a shape's atoms, and where each record atom is in the engine's order. */
export interface LiveTopology {
  readonly drawnCount: number;
  readonly atoms: readonly Model3dAtom[];
  readonly bonds: readonly Model3dBond[];
  /** Per record atom: its index in the engine's order. */
  readonly engineAtom: readonly number[];
  /** A record built for the shape: its signature and other fields carry over to every frame. */
  readonly template: Model3dRecordV1;
}

export function placeOf(place: LivePlace): LivePlace {
  const { rotation: { w, x, y, z }, unitsPerAngstrom, offset } = place;
  return { rotation: { w, x, y, z }, unitsPerAngstrom, offset: { x: offset.x, y: offset.y } };
}

/** The record layout for a shape, made with the record builder itself so that frames and records agree. */
export function liveTopology(molecule: MoleculeObject, shape: LiveShape, place: LivePlace): LiveTopology {
  const template = buildModel3dRecordFromSession({
    molecule,
    session: { standInAtoms: [], standInHydrogens: shape.hiddenHydrogens },
    state: shape,
    view: model3dDrawingView(placeOf(place))
  });
  const drawnCount = molecule.atoms.length;
  const hidden = new Set(shape.hiddenHydrogens);
  const engineAtom = [
    ...molecule.atoms.map((_, index) => index),
    ...shape.hydrogenParents.flatMap((_, h) => hidden.has(drawnCount + h) ? [] : [drawnCount + h])
  ];
  if (engineAtom.length !== template.atoms.length) throw new RangeError("The 3D model's atoms do not match its record.");
  return { drawnCount, atoms: template.atoms, bonds: template.bonds, engineAtom, template };
}

/**
 * Every record atom's position, in record order. Throws for a shape with fewer atoms than the record has: an atom the shape lacks
 * would be a NaN position, and a model drawn from it is gone.
 */
export function recordCoords(shape: Pick<LiveShape, "drawn" | "hydrogens">, topology: LiveTopology): Float64Array {
  const out = new Float64Array(topology.engineAtom.length * 3);
  topology.engineAtom.forEach((engine, index) => {
    const from = engine < topology.drawnCount ? shape.drawn : shape.hydrogens;
    const at = 3 * (engine < topology.drawnCount ? engine : engine - topology.drawnCount);
    if (!(at + 2 < from.length)) throw new RangeError(`The 3D shape has no position for atom ${index + 1} of the record (it has ${from.length / 3} ${engine < topology.drawnCount ? "drawn atoms" : "hydrogens"}).`);
    out[3 * index] = from[at]!;
    out[3 * index + 1] = from[at + 1]!;
    out[3 * index + 2] = from[at + 2]!;
  });
  return out;
}

// The positions now, so the page finds no turn of the drawing since (chem-core `model3dDrawingTurn`).
const drawnAts = new WeakMap<MoleculeObject, number[]>();
function drawnAtNow(molecule: MoleculeObject): number[] {
  let drawnAt = drawnAts.get(molecule);
  if (!drawnAt) {
    const drawing = moleculeBeforeTilt(molecule);
    const middle = model3dDrawingCenter(drawing);
    drawnAt = drawing.atoms.flatMap(atom => [atom.x - middle.x, atom.y - middle.y]);
    drawnAts.set(molecule, drawnAt);
  }
  return drawnAt;
}

/** What the page would draw for this pose, as a record: never stored, only drawn. */
export function liveFrameRecord(
  molecule: MoleculeObject, topology: LiveTopology, pose: LivePose, settings: Model3dSettings, show: Model3dShow
): StoredModel3dRecord {
  const { rotation: { w, x, y, z }, unitsPerAngstrom, offset } = pose;
  return {
    ...topology.template,
    coords3d: Array.from(pose.coords),
    settings,
    show,
    view: { rotation: { w, x, y, z }, unitsPerAngstrom, offset: { x: offset.x, y: offset.y }, drawnAt: drawnAtNow(molecule) }
  };
}

export function layoutLiveRecord(
  molecule: MoleculeObject, record: StoredModel3dRecord, paper: Readonly<Model3dPaper>
): Model3DLayout | undefined {
  return layoutStoredModel3d(molecule, record, paper);
}

/** The scale at which the model's bonds are as long as the drawing's ("100 %"). */
export function drawingScale(molecule: MoleculeObject, drawn: Float64Array): number {
  const drawing = moleculeBeforeTilt(molecule);
  return overlayScale(drawing.atoms.map(({ x, y }) => ({ x, y })), drawn, spinBondPairs(drawing).chemicalBondPairs);
}

/**
 * The drawing itself as a pose: each drawn atom where the page draws it, seen through `rotation` at
 * `unitsPerAngstrom`, and each added hydrogen inside its atom, so that every atom lies in the screen plane and
 * the perspective changes none of them.
 */
export function flatPose(
  molecule: MoleculeObject, topology: LiveTopology, rotation: LivePlace["rotation"], unitsPerAngstrom: number
): LivePose {
  const turn = quatNormalize(rotation);
  const back = quatConjugate(turn);
  // Only the endpoint pose uses the squeezed picture; shape, view and stereo stay with the flat drawing.
  const middle = model3dDrawingCenter(molecule);
  const coords = new Float64Array(topology.atoms.length * 3);
  const center = [0, 0, 0];
  topology.atoms.forEach((atom, index) => {
    let point: readonly number[];
    if (atom.id !== undefined) {
      const drawn = molecule.atoms[topology.engineAtom[index]!]!;
      point = rotateVectorByQuat(back, [(drawn.x - middle.x) / unitsPerAngstrom, -(drawn.y - middle.y) / unitsPerAngstrom, 0]);
    } else {
      point = [coords[3 * atom.parent]!, coords[3 * atom.parent + 1]!, coords[3 * atom.parent + 2]!];
    }
    for (let axis = 0; axis < 3; axis += 1) {
      coords[3 * index + axis] = point[axis]!;
      center[axis]! += point[axis]! / topology.atoms.length;
    }
  });
  // The page draws the atoms' mean at the middle of the drawing plus the offset; this offset puts the drawn atoms back.
  const [right, up] = rotateVectorByQuat(turn, [center[0]!, center[1]!, center[2]!]);
  return { coords, rotation: turn, unitsPerAngstrom, offset: { x: right * unitsPerAngstrom, y: -up * unitsPerAngstrom } };
}

/**
 * Between two poses at `k` (0 is `from`): drawn atoms straight across, each added hydrogen at its own bond from
 * wherever its atom is, so it grows out of the atom (or into it) at its own length.
 */
export function blendPoses(topology: LiveTopology, from: LivePose, to: LivePose, k: number): LivePose {
  const coords = new Float64Array(to.coords.length);
  topology.atoms.forEach((atom, index) => {
    for (let axis = 0; axis < 3; axis += 1) {
      const at = 3 * index + axis;
      if (atom.id !== undefined) {
        coords[at] = from.coords[at]! + k * (to.coords[at]! - from.coords[at]!);
      } else {
        const parent = 3 * atom.parent + axis;
        const before = from.coords[at]! - from.coords[parent]!, after = to.coords[at]! - to.coords[parent]!;
        coords[at] = coords[parent]! + before + k * (after - before);
      }
    }
  });
  return {
    coords,
    rotation: to.rotation,
    unitsPerAngstrom: from.unitsPerAngstrom + k * (to.unitsPerAngstrom - from.unitsPerAngstrom),
    offset: { x: from.offset.x + k * (to.offset.x - from.offset.x), y: from.offset.y + k * (to.offset.y - from.offset.y) }
  };
}

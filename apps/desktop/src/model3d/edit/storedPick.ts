/**
 * The atom or bond of a model that is not selected, as the page draws it from the stored record: what a key or a click would
 * take there, and the light it gets. The picks are the live model's own, applied to the stored model's layout: `bondAt`
 * (the middle of a drawn bond, taken before any atom) and `liveAtomAt` (the atom under the pointer). The Eraser's light is
 * the live model's own too (`eraseLight`, of `erasePlan`). Nothing lights where the model would take nothing, so what lights
 * here is what the model lights once it is live.
 */
import { readModel3d, type MoleculeObject } from "@chemdraft/chem-core";
import { shownStoredModel3d, layoutStoredModel3d, type Model3dPaper, type StoredModel3dRecord } from "@chemdraft/layout-engine";
import type { Model3DLayout } from "@chemdraft/layout-engine/model3d";
import { spinBondPairs } from "../../interaction/spinFragmentPlacement";
import type { LivePoint } from "../liveGeometry";
import type { LiveModel3dPicture } from "../livePaint";
import { liveAtomAt } from "../livePick";
import { model3dSessionSeed } from "../record";
import { storedModel3dView } from "../view";
import { bondAt } from "./editPick";
import type { EditShape } from "./editEngine";
import { erasePlan, type EraseTarget } from "./erase";
import { eraseLight, erasedParts, type Ball } from "./eraseLight";
import type { EditToolKind } from "./liveEdit";

/** One shown, editable model with what picks need of it, worked out once for each molecule object. */
export interface StoredPickModel {
  molecule: MoleculeObject;
  record: StoredModel3dRecord;
  layout: Model3DLayout;
  unitsPerAngstrom: number;
  pairs: readonly (readonly [number, number])[];
  /** The shape the live model would open with: what `erasePlan` judges. */
  shape: EditShape;
}

/** The part of a model that is lit: an atom (or a hydrogen of it, named by it) or a bond. */
export interface StoredPart {
  atomId?: string;
  bondId?: string;
  /** The atom is a hydrogen the model adds to `atomId`. */
  hydrogen?: true;
}

/** What is under the pointer: a part of the model `id`, and the light it gets. */
export interface StoredPick extends StoredPart {
  id: string;
  picture: LiveModel3dPicture;
}

/** The model of `molecule` as picks see it; none where it is not shown, current and openable, or can't be laid out. */
export function storedPickModel(molecule: MoleculeObject, paper: Readonly<Model3dPaper>): StoredPickModel | undefined {
  const record = shownStoredModel3d(molecule);
  const read = readModel3d(molecule);
  if (!record || read.status !== "current") return undefined;
  try {
    const layout = layoutStoredModel3d(molecule, record, paper);
    const seed = model3dSessionSeed(molecule, read.model);
    if (!layout) return undefined;
    return {
      molecule, record, layout, unitsPerAngstrom: storedModel3dView(molecule, record).unitsPerAngstrom,
      pairs: spinBondPairs(molecule).chemicalBondPairs,
      shape: { drawn: seed.coords, hydrogens: seed.givenHydrogens.coords, hydrogenParents: seed.givenHydrogens.parents }
    };
  } catch {
    // A model that can't be laid out, or that a session can't take up, is not lit.
    return undefined;
  }
}

/**
 * The part of `model` at `point` (page units) that the model's own picks take, and its light, or undefined. `tool`: the label
 * tools take atoms only, as the live model's do; the Eraser lights what its click takes, and nothing on a hydrogen or where
 * it refuses. `pxPerUnit`: the zoom.
 */
export function storedPickAt(model: StoredPickModel, point: LivePoint, pxPerUnit: number, tool: EditToolKind | undefined): StoredPick | undefined {
  const { molecule, record, layout } = model;
  /** Page units for a screen pixel. */
  const px = 1 / pxPerUnit;
  const drawn = new Map(layout.atoms.map(atom => [Number(atom.id), atom]));
  const recordIndex = (atomId: string) => record.atoms.findIndex(atom => atom.id === atomId);
  const ballOf = (atomId: string): Ball | undefined => drawn.get(recordIndex(atomId));
  const taking = (target: EraseTarget): LiveModel3dPicture | undefined => {
    const plan = erasePlan(molecule, model.shape, target);
    if (plan.status === "refused") return undefined;
    const parts = erasedParts(molecule, plan);
    if (!parts.atoms.length && !parts.bonds.length) return undefined;
    return { model: [], atoms: [], edit: eraseLight(molecule, parts, {
      atom: index => ballOf(molecule.atoms[index]?.id ?? ""),
      hydrogens: index => {
        const parent = recordIndex(molecule.atoms[index]?.id ?? "");
        return record.atoms.flatMap((atom, at) => atom.id === undefined && atom.parent === parent ? drawn.get(at) ?? [] : []);
      }
    }, px) };
  };
  const bondId = tool === "label" ? undefined : bondAt(layout, record.atoms, molecule.bonds, point, pxPerUnit);
  if (bondId !== undefined) {
    const bond = molecule.bonds.find(candidate => candidate.id === bondId)!;
    const [from, to] = [ballOf(bond.fromAtomId), ballOf(bond.toAtomId)];
    if (!from || !to) return undefined;
    const away = (ball: Ball) => Math.hypot(ball.x - point.x, ball.y - point.y);
    const picture = tool === "erase"
      ? taking({ bondId, litAtomId: away(from) <= away(to) ? bond.fromAtomId : bond.toAtomId })
      : { model: [], atoms: [], edit: { rings: [], bond: { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, lit: true as const } } };
    return picture && { id: molecule.id, bondId, picture };
  }
  const index = liveAtomAt(layout.atoms, { x: point.x, y: point.y, pointerType: "mouse" }, pxPerUnit, model.unitsPerAngstrom, model.pairs);
  const atom = index === undefined ? undefined : record.atoms[index];
  const ring = index === undefined ? undefined : drawn.get(index);
  if (!atom || !ring) return undefined;
  const atomId = atom.id ?? record.atoms[atom.parent]?.id;
  if (atomId === undefined) return undefined;
  const hydrogen = atom.id === undefined;
  // The Eraser takes a hydrogen with its atom, never by itself: nothing is lit there and no key is its.
  if (tool === "erase" && hydrogen) return undefined;
  const picture = tool === "erase" ? taking({ atomId })
    : { model: [], atoms: [], lit: { x: ring.x, y: ring.y, radius: ring.radius + 3 * px, held: false } };
  return picture && { id: molecule.id, atomId, ...(hydrogen ? { hydrogen: true as const } : {}), picture };
}

/** Whether two picks are the same part, lit the same way. */
export function samePick(a: StoredPick | undefined, b: StoredPick | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.id === b.id && a.atomId === b.atomId && a.bondId === b.bondId &&
    a.hydrogen === b.hydrogen && JSON.stringify(a.picture) === JSON.stringify(b.picture));
}

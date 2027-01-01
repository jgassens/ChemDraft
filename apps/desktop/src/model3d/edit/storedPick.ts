/**
 * The atom or bond of a model that is not selected, as the page draws it from the stored record: what a key or a click would
 * take there, and the light it gets. The picks are the live model's own, applied to the stored model's layout: `bondAt`
 * (the middle of a drawn bond, taken before any atom) and `liveAtomAt` (the atom under the pointer). Nothing here is a third
 * pick, so what lights here is what the model lights once it is live.
 */
import { readModel3d, type MoleculeObject } from "@chemdraft/chem-core";
import { STORED_MODEL_HIT_SCREEN_PX, storedModelAtPoint } from "@chemdraft/document-workflow-core";
import { layoutStoredModel3d, shownStoredModel3d, type Model3dPaper, type StoredModel3dRecord } from "@chemdraft/layout-engine";
import type { Model3DLayout } from "@chemdraft/layout-engine/model3d";
import { spinBondPairs } from "../../interaction/spinFragmentPlacement";
import type { LivePoint } from "../liveGeometry";
import type { LiveModel3dPicture } from "../livePaint";
import { liveAtomAt } from "../livePick";
import { storedModel3dView } from "../view";
import type { EditToolKind } from "./liveEdit";
import { bondAt } from "./editPick";

/** One shown, editable model of the page with what picks need of it, worked out once for each page content. */
export interface StoredPickModel {
  molecule: MoleculeObject;
  record: StoredModel3dRecord;
  layout: Model3DLayout;
  unitsPerAngstrom: number;
  pairs: readonly (readonly [number, number])[];
}

/** What is under the pointer: an atom (or a hydrogen of one, named by it) or a bond of the model `id`, and where it is drawn. */
export interface StoredPick {
  id: string;
  atomId?: string;
  bondId?: string;
  /** The picked atom is a hydrogen the model adds to `atomId`. */
  hydrogen?: true;
  /** An atom's drawn ball, in page units. */
  ring?: { x: number; y: number; radius: number };
  /** A bond's two drawn ends, in page units. */
  line?: { from: LivePoint; to: LivePoint };
}

/** The page's models that `editable` accepts, by molecule id. Their layouts are the page's own (cached by it). */
export function storedPickModels(
  objects: readonly { id: string; type: string }[], paper: Readonly<Model3dPaper>, editable: (id: string) => boolean
): ReadonlyMap<string, StoredPickModel> {
  const models = new Map<string, StoredPickModel>();
  for (const object of objects) {
    if (object.type !== "molecule" || !editable(object.id)) continue;
    const molecule = object as MoleculeObject;
    const record = shownStoredModel3d(molecule);
    if (!record || readModel3d(molecule).status !== "current") continue;
    try {
      const layout = layoutStoredModel3d(molecule, record, paper);
      if (layout) {
        models.set(molecule.id, {
          molecule, record, layout, unitsPerAngstrom: storedModel3dView(molecule, record).unitsPerAngstrom,
          pairs: spinBondPairs(molecule).chemicalBondPairs
        });
      }
    } catch {
      // A model that can't be laid out is not lit.
    }
  }
  return models;
}

/**
 * The part of the front-most model at `point` (page units) that the model's own picks take, or undefined. The front-most model
 * is the one a press is given to (`storedModelAtPoint`): a model behind it is not reached through it. `tool`: the label tools
 * take atoms only, as the live model's do.
 */
export function storedPickAt(
  models: ReadonlyMap<string, StoredPickModel>, objects: Parameters<typeof storedModelAtPoint>[0], point: LivePoint,
  pxPerUnit: number, tool: EditToolKind | undefined
): StoredPick | undefined {
  if (models.size === 0) return undefined;
  const top = storedModelAtPoint(objects, point, STORED_MODEL_HIT_SCREEN_PX / pxPerUnit);
  const model = top && models.get(top.objectId);
  if (!model) return undefined;
  const { molecule, record, layout } = model;
  const drawn = new Map(layout.atoms.map(atom => [Number(atom.id), atom]));
  const bondId = tool === "label" ? undefined : bondAt(layout, record.atoms, molecule.bonds, point, pxPerUnit);
  if (bondId !== undefined) {
    const bond = molecule.bonds.find(candidate => candidate.id === bondId)!;
    const end = (atomId: string) => drawn.get(record.atoms.findIndex(atom => atom.id === atomId));
    const [from, to] = [end(bond.fromAtomId), end(bond.toAtomId)];
    return from && to ? { id: molecule.id, bondId, line: { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } } } : undefined;
  }
  const index = liveAtomAt(layout.atoms, { x: point.x, y: point.y, pointerType: "mouse" }, pxPerUnit, model.unitsPerAngstrom, model.pairs);
  const atom = index === undefined ? undefined : record.atoms[index];
  const ball = index === undefined ? undefined : drawn.get(index);
  if (!atom || !ball) return undefined;
  const ring = { x: ball.x, y: ball.y, radius: ball.radius };
  if (atom.id !== undefined) return { id: molecule.id, atomId: atom.id, ring };
  const atomId = record.atoms[atom.parent]?.id;
  return atomId === undefined ? undefined : { id: molecule.id, atomId, hydrogen: true, ring };
}

/** Whether two picks name the same atom or bond of the same model. */
export function samePick(a: StoredPick | undefined, b: StoredPick | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.id === b.id && a.atomId === b.atomId && a.bondId === b.bondId &&
    a.ring?.x === b.ring?.x && a.ring?.y === b.ring?.y);
}

/**
 * The light for `pick` with `tool`, drawn as a live model draws it (`createSvgLiveModel3dSurface`): a ring on an atom and the
 * accent line on a bond; with the Eraser the red ones, and none on a hydrogen, which it takes nothing from. `px`: page units
 * per screen pixel.
 */
export function storedPickPicture(pick: StoredPick, tool: EditToolKind | undefined, px: number): LiveModel3dPicture | undefined {
  const bare = { model: [], atoms: [] };
  if (tool === "erase") {
    if (pick.hydrogen) return undefined;
    if (pick.line) return { ...bare, edit: { erase: { rings: [], bonds: [pick.line] } } };
    return pick.ring ? { ...bare, edit: { erase: { rings: [{ x: pick.ring.x, y: pick.ring.y, radius: pick.ring.radius + 3 * px }], bonds: [] } } } : undefined;
  }
  if (pick.line) return { ...bare, edit: { rings: [], bond: { from: pick.line.from, to: pick.line.to, lit: true } } };
  return pick.ring ? { ...bare, lit: { x: pick.ring.x, y: pick.ring.y, radius: pick.ring.radius + 3 * px, held: false } } : undefined;
}

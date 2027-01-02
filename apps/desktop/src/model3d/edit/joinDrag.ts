/**
 * The other molecules of the page a held atom can be dropped on, worked out once a drag, the first time the pointer is over none
 * of the held model's own atoms: which of their atoms count under the pointer, and why one can't take the bond. A model shown in 3D or
 * Both is joined as it stands (`joinModels`); a molecule shown in 2D only, or one whose model is out of date, counts by its
 * drawn atoms, and its first 3D shape is made at the drop (`flatSide.ts`). Picture and words only: the join itself is the editor's.
 */
import { readModel3d, type ChemDraftDocument, type DocumentPage, type MoleculeObject } from "@chemdraft/chem-core";
import type { Model3dPaper } from "@chemdraft/layout-engine";
import type { ProjectedModel3DAtom } from "@chemdraft/layout-engine/model3d";
import { messageOf } from "./editEngine";
import { frontAt } from "./editPick";
import { drawnAtoms, flatJoinRefusal, flatSideRefusal, type KeptLook } from "./flatSide";
import { MODEL_OUT_OF_DATE, modelJoinRefusal, modelPair, otherModels, type ModelPair, type ModelSide, type OtherModel } from "./joinModels";
import { SNAP_OFF_FACTOR, SNAP_ON_PX } from "./snap";

/**
 * A molecule a held atom may be dropped on: a `model` joined as it stands, or one with no model to join as it stands
 * (`flat`), whose first shape is made at the drop, an out-of-date model's look and place `kept`.
 */
export interface JoinTarget {
  molecule: MoleculeObject;
  /** The drawn atoms where the page shows them. */
  atoms: OtherModel["atoms"];
  /** The balls its layout paints, by atom id: what is in front where two lie on each other. A molecule drawn flat has none, and no front. */
  balls?: ReadonlyMap<string, ProjectedModel3DAtom>;
  model?: OtherModel;
  flat?: { kept?: KeptLook };
  /** Why nothing can be bonded to it at all, in words for the user. */
  refused?: string;
}

interface FarTarget {
  target: JoinTarget;
  /** The snap's index of its first atom: the held model's own atoms come first. */
  first: number;
  /** Both in one drawing and model, or why they can't be (`modelPair`), once asked. */
  pair?: ModelPair | string;
  /** What its drawing alone refuses (`flatSideRefusal`), once asked; null for nothing. */
  side?: string | null;
  refusals: Map<string, string | undefined>;
}

/**
 * An atom of another molecule where the page draws it; `snap`: its index in the snap, after the held model's own atoms. `ball`: its
 * drawn ball, for a model (`JoinTarget.balls`).
 */
export interface FarAtom { target: JoinTarget; index: number; id: string; x: number; y: number; radius: number; snap: number; ball?: ProjectedModel3DAtom }

export class JoinTargets {
  private readonly targets: FarTarget[] = [];

  /**
   * `first`: the snap's index of the first atom of another molecule, past the held model's own. `document`: the one the page is
   * in, so that the pair's new ids skip what it keeps for either molecule (`modelPair`).
   */
  constructor(page: DocumentPage, private readonly held: ModelSide, paper: Readonly<Model3dPaper>, first: number, private readonly document?: ChemDraftDocument) {
    const models = new Map(otherModels(page, held.molecule.id, paper).map(model => [model.molecule.id, model]));
    let next = first;
    // The one in front first.
    for (const object of [...page.objects].reverse()) {
      if (object.type !== "molecule" || object.id === held.molecule.id || !object.atoms.length) continue;
      const target = targetOf(object, models.get(object.id));
      if (!target) continue;
      this.targets.push({ target, first: next, refusals: new Map() });
      next += target.atoms.length;
    }
  }

  get empty(): boolean {
    return this.targets.length === 0;
  }

  /**
   * The atoms that count under the pointer (page units, `px` page units per screen pixel): those of the molecule in front that
   * has an atom within the snap of it or a ball covering it, or, while within the snap's off distance, of the one `current` (a snap
   * index) is on.
   */
  atomsAt(pointer: { x: number; y: number }, px: number, current?: number): readonly FarAtom[] {
    const within = (far: FarTarget, reach: number) => far.target.atoms.some(atom =>
      Math.hypot(atom.x - pointer.x, atom.y - pointer.y) / px <= reach || covers(far.target.balls?.get(atom.id), pointer));
    const held = current === undefined ? undefined : this.targetOf(current);
    const far = this.targets.find(each => within(each, SNAP_ON_PX)) ?? (held && within(held, SNAP_ON_PX * SNAP_OFF_FACTOR) ? held : undefined);
    return far ? far.target.atoms.map((atom, k) => ({ target: far.target, ...atom, snap: far.first + k, ...ballOf(far.target, atom.id) })) : [];
  }

  /** The atom of another molecule at the snap's index `snap`. */
  atom(snap: number): FarAtom | undefined {
    const far = this.targetOf(snap);
    const atom = far?.target.atoms[snap - far.first];
    return far && atom && { target: far.target, ...atom, snap, ...ballOf(far.target, atom.id) };
  }

  /** The pair of the held model with `model`, or why there is none: worked out once, the first time it is asked. */
  pair(model: OtherModel): ModelPair | string {
    const far = this.targets.find(each => each.target.model === model)!;
    if (far.pair === undefined) {
      try {
        const made = modelPair(this.held, model, this.document);
        far.pair = "status" in made ? made.reason : made;
      } catch (error) {
        far.pair = messageOf(error);
      }
    }
    return far.pair;
  }

  /**
   * Why the held atom can't be bonded to `atom`, once for each atom: a sentence of its own about the molecule ("It has a typed
   * label, ..."), or a reason as the functions word it, the other's atoms named "of the other molecule".
   */
  refusal(atom: FarAtom, fromAtomId: string, dative: boolean): string | undefined {
    const far = this.targets.find(each => each.target === atom.target)!;
    const { target } = far;
    if (target.refused) return target.refused;
    const key = `${fromAtomId} ${atom.id} ${dative}`;
    if (!far.refusals.has(key)) {
      let reason: string | undefined;
      if (target.model) {
        const pair = this.pair(target.model);
        reason = typeof pair === "string" ? pair : modelJoinRefusal(pair, fromAtomId, atom.id, dative);
      } else {
        far.side ??= flatSideRefusal(target.molecule) ?? null;
        reason = far.side ?? flatJoinRefusal(this.held, target.molecule, fromAtomId, atom.id, dative, this.document);
      }
      far.refusals.set(key, reason);
    }
    return far.refusals.get(key);
  }

  private targetOf(snap: number): FarTarget | undefined {
    return this.targets.find(far => snap >= far.first && snap < far.first + far.target.atoms.length);
  }
}

const covers = (ball: ProjectedModel3DAtom | undefined, pointer: { x: number; y: number }) => ball !== undefined && frontAt(ball, pointer) > -Infinity;
const ballOf = (target: JoinTarget, id: string) => { const ball = target.balls?.get(id); return ball ? { ball } : {}; };

/**
 * The drawn balls of a model's atoms by atom id, where the atoms are those its layout draws (not the flat stand-ins of a model the page
 * can't read).
 */
function ballsOf(model: OtherModel): ReadonlyMap<string, ProjectedModel3DAtom> {
  const balls = new Map<string, ProjectedModel3DAtom>();
  for (const ball of model.layout.atoms) {
    const id = model.record.atoms[Number(ball.id)]?.id;
    const atom = id === undefined ? undefined : model.atoms.find(each => each.id === id);
    if (atom && atom.x === ball.x && atom.y === ball.y) balls.set(id!, ball);
  }
  return balls;
}

/**
 * The page's molecule as a target: its model where the page shows one that can be joined; its drawing where it shows that
 * alone (2D only, no model, or one that can't be read), and where its model is out of date, which the page draws as its
 * drawing too. None for a model the page shows that the layout can't place.
 */
function targetOf(molecule: MoleculeObject, model: OtherModel | undefined): JoinTarget | undefined {
  if (model?.refused === MODEL_OUT_OF_DATE) {
    const { settings, show, view: { offset } } = model.record;
    return { molecule, atoms: model.atoms, flat: { kept: { settings: { ...settings }, show, offset: { x: offset.x, y: offset.y } } } };
  }
  if (model) return { molecule, atoms: model.atoms, balls: ballsOf(model), model, ...(model.refused ? { refused: model.refused } : {}) };
  const read = readModel3d(molecule);
  if (read.status === "current" && read.model.show !== "2d") return undefined;
  return { molecule, atoms: drawnAtoms(molecule), flat: {} };
}

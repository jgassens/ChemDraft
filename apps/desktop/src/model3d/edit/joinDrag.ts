/**
 * The other models of the page a held atom can be dropped on (`otherModels`), worked out once a drag, the first time the
 * pointer leaves the held model's own box: which of their atoms count under the pointer, why one can't take the bond, and
 * the molecules shown in 2D only, which are no target. Picture and words only: the join itself is `joinModels`.
 */
import { readModel3d, type ChemDraftDocument, type DocumentPage } from "@chemdraft/chem-core";
import { transformPointForObject, type Model3dPaper } from "@chemdraft/layout-engine";
import { messageOf } from "./editEngine";
import { modelJoinRefusal, modelPair, otherModels, type ModelPair, type ModelSide, type OtherModel } from "./joinModels";
import { SNAP_OFF_FACTOR, SNAP_ON_PX } from "./snap";

interface FarModel {
  other: OtherModel;
  /** The snap's index of its first atom: the held model's own atoms come first. */
  first: number;
  /** Both in one drawing and model, or why they can't be (`modelPair`), once asked. */
  pair?: ModelPair | string;
  refusals: Map<string, string | undefined>;
}

/** An atom of another model where the page draws it; `snap`: its index in the snap, after the held model's own atoms. */
export interface FarAtom { model: OtherModel; index: number; id: string; x: number; y: number; radius: number; snap: number }

export class JoinTargets {
  private readonly models: FarModel[] = [];
  /** Molecules shown in 2D only, their atoms where the page draws them. */
  private readonly flat: { id: string; atoms: { x: number; y: number }[] }[] = [];

  /**
   * `first`: the snap's index of the first atom of another model, past the held model's own. `document`: the one the page is
   * in, so that the pair's new ids skip what it keeps for either molecule (`modelPair`).
   */
  constructor(page: DocumentPage, private readonly held: ModelSide, paper: Readonly<Model3dPaper>, first: number, private readonly document?: ChemDraftDocument) {
    let next = first;
    for (const other of otherModels(page, held.molecule.id, paper)) {
      this.models.push({ other, first: next, refusals: new Map() });
      next += other.atoms.length;
    }
    const shown = new Set(this.models.map(model => model.other.molecule.id));
    for (const object of page.objects) {
      if (object.type !== "molecule" || object.id === held.molecule.id || shown.has(object.id)) continue;
      const read = readModel3d(object);
      // An outdated or unreadable model shows the drawing: neither is the drawing alone that 3D would show.
      if (read.status !== "none" && !(read.status === "current" && read.model.show === "2d")) continue;
      this.flat.push({ id: object.id, atoms: object.atoms.map(atom => transformPointForObject(object, atom)) });
    }
  }

  get empty(): boolean {
    return this.models.length === 0 && this.flat.length === 0;
  }

  /**
   * The atoms that count under the pointer (page units, `px` page units per screen pixel): those of the model in front that
   * has an atom within the snap of it, or, while within the snap's off distance, of the model `current` (a snap index) is on.
   */
  atomsAt(pointer: { x: number; y: number }, px: number, current?: number): readonly FarAtom[] {
    const within = (model: FarModel, reach: number) =>
      model.other.atoms.some(atom => Math.hypot(atom.x - pointer.x, atom.y - pointer.y) / px <= reach);
    const held = current === undefined ? undefined : this.modelOf(current);
    const model = this.models.find(each => within(each, SNAP_ON_PX)) ?? (held && within(held, SNAP_ON_PX * SNAP_OFF_FACTOR) ? held : undefined);
    return model ? model.other.atoms.map((atom, k) => ({ model: model.other, ...atom, snap: model.first + k })) : [];
  }

  /** The atom of another model at the snap's index `snap`. */
  atom(snap: number): FarAtom | undefined {
    const model = this.modelOf(snap);
    const atom = model?.other.atoms[snap - model.first];
    return model && atom && { model: model.other, ...atom, snap };
  }

  /** The pair of the held model with `model`, or why there is none: worked out once, the first time it is asked. */
  pair(model: OtherModel): ModelPair | string {
    const far = this.models.find(each => each.other === model)!;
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
   * Why the held atom can't be bonded to `atom`, once for each atom: a sentence of its own about the model ("Its 3D model is
   * out of date. ..."), or a reason as the functions word it, the other's atoms named "of the other molecule".
   */
  refusal(atom: FarAtom, fromAtomId: string, dative: boolean): string | undefined {
    const far = this.models.find(each => each.other === atom.model)!;
    if (far.other.refused) return far.other.refused;
    const key = `${fromAtomId} ${atom.id}`;
    if (!far.refusals.has(key)) {
      const pair = this.pair(far.other);
      far.refusals.set(key, typeof pair === "string" ? pair : modelJoinRefusal(pair, fromAtomId, atom.id, dative));
    }
    return far.refusals.get(key);
  }

  /** A molecule shown in 2D only with an atom within the snap of the pointer, by id. */
  flatAt(pointer: { x: number; y: number }, px: number): string | undefined {
    return this.flat.find(each => each.atoms.some(atom => Math.hypot(atom.x - pointer.x, atom.y - pointer.y) / px <= SNAP_ON_PX))?.id;
  }

  private modelOf(snap: number): FarModel | undefined {
    return this.models.find(model => snap >= model.first && snap < model.first + model.other.atoms.length);
  }
}

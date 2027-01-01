/**
 * A molecule a held atom is dropped on that has no 3D model to join as it stands: one shown in 2D only, or one whose model is
 * out of date. While the atom is held only its drawn atoms count (where the page draws them) and what its drawing alone says
 * refuses (`flatSideRefusal`, `flatJoinRefusal`); at the drop its first 3D shape is made as 3D Workshop makes one
 * (`flatModelSide`), and it goes into `joinModels` as the other side.
 */
import {
  attachModel3d, defaultModel3dSettings, model3dDrawingCenter, moleculeBeforeTilt, nativeDrawingStyleFromObjectStyle, readModel3d,
  type ChemDraftDocument, type Model3dSettings, type Model3dShow, type MoleculeObject
} from "@chemdraft/chem-core";
import { layoutStoredModel3d, transformPointForObject, type Model3dPaper } from "@chemdraft/layout-engine";
import { mergeNativeMoleculeObjects, moveDocumentObject } from "../../documentWorkflow";
import { assertDrawnHydrogenCounts, atomPullStandIns } from "../../atomPull/engineInput";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import type { FirstModel3dShapeResult } from "../firstShape";
import { layoutLiveRecord, liveFrameRecord, liveTopology, placeOf, recordCoords, type LivePlace, type LiveShape, type LiveTopology } from "../liveFrame";
import { pageVectorInMoleculeFrame } from "../liveGeometry";
import { buildModel3dRecordFromSession, MODEL3D_ENGINE } from "../record";
import { model3dDrawingView } from "../view";
import { MODELED_METALS } from "../zinc";
import { noteOf } from "./dropNote";
import { BOTH_BRACKETED, dropNoteWords, editStatus, HELD_BRACKETED, joinedDativeWords, joinedWords, joinRefusal, NO_SHAPE_FOR_HELD, NO_SHAPE_FOR_OTHER } from "./editWords";
import { engineMolecule, messageOf, workerHydrogens, type EditShape, type EditTools } from "./editEngine";
import { openingEngine } from "./editInput";
import { bracketsHold } from "./exchange";
import { pastPage, typedLabel } from "./growCarbon";
import { documentWithModelsJoined, joinModels, MODEL_OUT_OF_DATE, modelsJoinedProblem, type ModelSide, type OtherModel } from "./joinModels";
import { newPartIds } from "./newPartIds";
import { dativeDrop, zincEditProblem } from "./zincEdit";

/** What an out-of-date model keeps when a new shape takes its place: its look, and where it stood beside its drawing. */
export interface KeptLook { settings: Model3dSettings; show: Model3dShow; offset: { x: number; y: number } }

/** The drawn atoms of `molecule` where the page draws them, a third of a bond round. */
export function drawnAtoms(molecule: MoleculeObject): OtherModel["atoms"] {
  const radius = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx / 3;
  return molecule.atoms.map((atom, index) => ({ index, id: atom.id, ...transformPointForObject(molecule, atom), radius }));
}

/** Errors `openingEngine` gives before it looks at hydrogens: about the drawing alone. */
const DRAWING_ONLY = /^(the molecule has duplicate|a bond has a missing atom|the aromatic bonds have no Kekulé structure)/;

/**
 * Why the editor can't take a side of a join, from its drawing alone, as a clause after "it", or undefined: a squeezed drawing,
 * R-group definitions (`absorbed`: the merge does not take them along), a typed label, atom maps, stereo groups, and what
 * `openingEngine` refuses of a drawing. As `joinModels` asks it of a model; `shape`, where there is one, is asked too.
 */
export function sideWhy(molecule: MoleculeObject, absorbed: boolean, shape?: EditShape): string | undefined {
  if (moleculeBeforeTilt(molecule) !== molecule) return "is drawn squeezed, which can't be edited in 3D yet";
  if (absorbed && molecule.rGroups.length) return "has R-group definitions, which a join would lose";
  if (molecule.atoms.some(typedLabel)) return "has a typed label, which can't be edited in 3D yet";
  try {
    if (engineMolecule(molecule, shape?.hydrogenParents ?? []).standIns.length) return "has a typed label, which can't be edited in 3D yet";
  } catch {
    // Not told here: the drop says.
  }
  const flat: EditShape = shape ?? { drawn: Float64Array.from(molecule.atoms.flatMap(atom => [atom.x, -atom.y, 0])), hydrogens: new Float64Array(), hydrogenParents: [] };
  try {
    openingEngine(molecule, flat, true);
  } catch (error) {
    const reason = messageOf(error);
    if (reason === "the edit would lose atom maps") return "has atom maps, which a join would lose";
    if (reason === "the edit would lose stereo groups") return "has stereo groups, which a join would lose";
    // Without a shape, only what the drawing alone says counts: its hydrogens are the shape's to come.
    if (shape || DRAWING_ONLY.test(reason)) return `can't be edited in 3D: ${reason.replace(/\.$/, "")}`;
  }
  return undefined;
}

/** Why nothing can be bonded to the molecule `molecule` dropped on, as a sentence of its own ("It has ..."), or undefined. */
export function flatSideRefusal(molecule: MoleculeObject): string | undefined {
  const why = sideWhy(molecule, true);
  return why ? `It ${why}.` : undefined;
}

/**
 * Why the held atom `fromAtomId` can't be bonded to `toAtomId` of the molecule `flat` that has no model to join, as the
 * functions word it, or undefined; asked while the atom is held, from the drawings alone: the held side as `modelPair` asks
 * it, repeat-unit brackets on the held one, and the zinc rules of the two drawings with the bond. What only a shape can tell
 * is asked at the drop.
 */
export function flatJoinRefusal(held: ModelSide, flat: MoleculeObject, fromAtomId: string, toAtomId: string, dative: boolean,
  document?: ChemDraftDocument): string | undefined {
  const heldWhy = sideWhy(held.molecule, false, held.shape);
  if (heldWhy) return `the held molecule ${heldWhy}`;
  const bracketed = (molecule: MoleculeObject) => document?.pages.some(page =>
    bracketsHold(page, molecule.id, new Set(molecule.atoms.map(atom => atom.id)), true)) === true;
  if (bracketed(held.molecule)) return bracketed(flat) ? BOTH_BRACKETED : HELD_BRACKETED;
  const from = held.molecule.atoms.find(atom => atom.id === fromAtomId);
  const to = flat.atoms.find(atom => atom.id === toAtomId);
  if (!from || !to) return "the atom is gone";
  const zincs = [from, to].filter(atom => MODELED_METALS.includes(atom.element)).length;
  if (dative && zincs !== 1) return zincs ? "a dative bond can't join two metals" : "a dative bond goes to a metal, and neither atom is one";
  if (!held.molecule.atoms.concat(flat.atoms).some(atom => MODELED_METALS.includes(atom.element))) return undefined;
  // What a zinc may hold, of the two drawings in one with the bond.
  const merged = mergeNativeMoleculeObjects(held.molecule, flat, document);
  const other = merged?.atomIdMap.get(toAtomId);
  if (!merged || !other) return undefined;
  const [donor, metal] = from.element === "Zn" ? [other, fromAtomId] : [fromAtomId, other];
  const [id] = newPartIds(merged.molecule, "bond", 1);
  // A dative bond by the Dative Bond tool, or where the donor has no hydrogen to give but a lone pair left (`dativeDrop`).
  const byDative = dativeDrop(merged.molecule, donor, metal, dative);
  return zincEditProblem(merged.molecule, { ...merged.molecule, bonds: [...merged.molecule.bonds, { id: id!, fromAtomId: donor, toAtomId: metal, order: "single",
    ...(byDative ? { display: { bondStyle: "dashed", dativeArrow: true } } : {}) }] });
}

export interface FlatModelInput {
  molecule: MoleculeObject;
  /** 3D Workshop's first shape (`firstModel3dShape` with its own `embed` and options): `fresh` leaves a stored model aside. */
  firstShape: (molecule: MoleculeObject, signal: AbortSignal, fresh: boolean) => Promise<FirstModel3dShapeResult>;
  tools: EditTools;
  paper: Readonly<Model3dPaper>;
  signal: AbortSignal;
  /** What it is shown as once joined: the held model's show, for a molecule shown in 2D only. */
  show: Model3dShow;
  /** An out-of-date model's look and place, which the new shape keeps. */
  kept?: KeptLook;
  /**
   * A molecule shown in 2D only, which has no look of its own: it takes the held model's settings and size, standing with
   * the atom dropped on (`at`, by id) where the page draws it (page units). Not with `kept`, which keeps its own.
   */
  look?: { settings: Model3dSettings; unitsPerAngstrom: number; at: { atomId: string; x: number; y: number } };
}

/**
 * The first 3D shape of a molecule with no model to join, as a side of a join (`OtherModel`): on the drawing's own size and
 * place, with the default look (or the kept one), and its hydrogens placed as the live model places them. A reason, in the
 * engine's words, where no shape can be made.
 */
export async function flatModelSide(input: FlatModelInput): Promise<OtherModel | { status: "unavailable"; reason: string }> {
  const { molecule, signal, kept } = input;
  let first = await input.firstShape(molecule, signal, kept !== undefined);
  if (first.status !== "ready" && first.storedUnusable && !signal.aborted) first = await input.firstShape(molecule, signal, true);
  if (first.status !== "ready") return { status: "unavailable", reason: first.reason };
  const made = first.shape;
  let hydrogens = made.givenHydrogens;
  if (!hydrogens) {
    try {
      const standIn = atomPullStandIns(moleculeBeforeTilt(molecule), serializeEngine3dMolfile(molecule, []));
      const outcome = await (input.tools.placeHydrogens ?? workerHydrogens)(standIn.molfile, made.coords.slice(), signal);
      if (outcome.status !== "placed") return { status: "unavailable", reason: "its hydrogens could not be placed" };
      assertDrawnHydrogenCounts(molecule, outcome.placement, standIn.atoms);
      if (outcome.placement.parents.some(parent => standIn.atoms.includes(parent))) return { status: "unavailable", reason: "it has a typed label" };
      hydrogens = outcome.placement;
    } catch (error) {
      return { status: "unavailable", reason: messageOf(error) };
    }
  }
  if (signal.aborted) return { status: "unavailable", reason: "the edit was canceled" };
  const shape: EditShape = { drawn: made.coords, hydrogens: Float64Array.from(hydrogens.coords), hydrogenParents: [...hydrogens.parents] };
  const view = placeOf(made.view);
  const look = kept ? undefined : input.look;
  let place: LivePlace = kept ? { ...view, offset: { ...kept.offset } } : look ? { ...view, unitsPerAngstrom: look.unitsPerAngstrom } : view;
  const settings = { ...(kept?.settings ?? look?.settings ?? made.stored?.settings ?? defaultModel3dSettings) };
  const show = kept?.show ?? input.show;
  try {
    const recordAt = (at: LivePlace) => buildModel3dRecordFromSession({
      molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape, view: model3dDrawingView(at), show, settings,
      ...(made.engine ? { engine: made.engine } : {})
    });
    let record = recordAt(place);
    let layout = layoutStoredModel3d(molecule, record, input.paper);
    // At the held model's size, the atom dropped on stands where the page drew it: twice, as a perspective moves it again.
    for (let pass = 0; look && layout && pass < 2; pass += 1) {
      const index = record.atoms.findIndex(atom => atom.id === look.at.atomId);
      const drawn = layout.atoms.find(atom => Number(atom.id) === index);
      if (!drawn) break;
      const shift = pageVectorInMoleculeFrame(molecule, { x: look.at.x - drawn.x, y: look.at.y - drawn.y });
      place = { ...place, offset: { x: place.offset.x + shift.x, y: place.offset.y + shift.y } };
      record = recordAt(place);
      layout = layoutStoredModel3d(molecule, record, input.paper);
    }
    if (!layout) return { status: "unavailable", reason: "its 3D model can't be laid out on the page" };
    const atoms = layout.atoms.flatMap(atom => {
      const id = record.atoms[Number(atom.id)]?.id;
      const index = id === undefined ? -1 : molecule.atoms.findIndex(each => each.id === id);
      return index < 0 ? [] : [{ index, id: id!, x: atom.x, y: atom.y, radius: atom.radius }];
    });
    return { molecule, shape, place, settings, record, layout, atoms };
  } catch (error) {
    return { status: "unavailable", reason: messageOf(error) };
  }
}

/**
 * `start` with its offset moved so that the page draws the `anchors` (drawn atoms, by index) of `coords` (record order) on
 * average where `before` (by layout atom id) has them, with the show and settings of `look`.
 */
export function anchoredPlace(molecule: MoleculeObject, topology: LiveTopology, coords: Float64Array, start: LivePlace,
  look: { settings: Model3dSettings; show: Model3dShow }, paper: Readonly<Model3dPaper>, before: ReadonlyMap<string, { x: number; y: number }>,
  anchors: readonly number[]): LivePlace {
  let offset = start.offset;
  for (let pass = 0; pass < 2; pass += 1) {
    const record = liveFrameRecord(molecule, topology, { ...start, offset, coords }, look.settings, look.show);
    const after = new Map(layoutLiveRecord(molecule, record, paper)?.atoms.map(atom => [atom.id, atom]) ?? []);
    let dx = 0, dy = 0, count = 0;
    for (const index of anchors) {
      const [a, b] = [before.get(String(index)), after.get(String(index))];
      if (!a || !b) continue;
      dx += a.x - b.x;
      dy += a.y - b.y;
      count += 1;
    }
    if (!count) break;
    const shift = pageVectorInMoleculeFrame(molecule, { x: dx / count, y: dy / count });
    offset = { x: offset.x + shift.x, y: offset.y + shift.y };
  }
  return { ...start, offset };
}

/** An atom of another molecule as the words name it: "C2 of the other molecule". */
const otherName = (molecule: MoleculeObject, index: number) => `${molecule.atoms[index]!.element}${index + 1} of the other molecule`;

/**
 * Why the flat molecule `flat` can't be joined onto `model` from its atom `fromAtomId`, in words for the status line, or
 * undefined: what its drawing alone refuses as the held side, and what refuses the model at all (but its being out of date).
 * Asked while the Bond tool's drag is over the model's atom `toAtomId`.
 */
export function flatOntoModelRefusal(flat: MoleculeObject, fromAtomId: string, model: OtherModel, toAtomId: string): string | undefined {
  const names = { atom: atomName(flat, fromAtomId), other: otherName(model.molecule, model.molecule.atoms.findIndex(atom => atom.id === toAtomId)) };
  if (model.refused && model.refused !== MODEL_OUT_OF_DATE) return joinRefusal(model.refused, names);
  const why = sideWhy(flat, false);
  return why ? joinRefusal(`the held molecule ${why}`, names) : undefined;
}

const atomName = (molecule: MoleculeObject, atomId: string) => {
  const index = molecule.atoms.findIndex(atom => atom.id === atomId);
  return `${molecule.atoms[index]?.element ?? "C"}${index + 1}`;
};

export interface FlatOntoModelInput {
  /** The document both are in, as it is now: what is stored is made from it. */
  document: ChemDraftDocument;
  flat: MoleculeObject;
  fromAtomId: string;
  /** The model dropped on, as the page shows it (`otherModels`). */
  model: OtherModel;
  toAtomId: string;
  firstShape: FlatModelInput["firstShape"];
  tools: EditTools;
  paper: Readonly<Model3dPaper>;
  signal: AbortSignal;
  timeLimitMs?: number;
}

export type FlatOntoModelResult =
  | {
    status: "joined";
    /** The document with the one joined molecule in place of the two, selected, its model in the other's look and place. */
    stored: ChemDraftDocument;
    /** The ids of the two molecules made one, for the window's guard. */
    edited: readonly [string, string];
    /** Throws for a final document that is not `stored` with just this done (`modelsJoinedProblem`). */
    check: (final: ChemDraftDocument) => void;
    /** What the status line says once it is stored. */
    done: string;
  }
  | { status: "refused"; words: string };

/**
 * The Bond tool's drag from an atom of a flat molecule let go on an atom of a 3D model: the two become one molecule, as a drop
 * of a model's atom on another model does (`joinModels`), the flat molecule the held side, with a first 3D shape made as 3D
 * Workshop makes one (`flatModelSide`); the model the other side, whose look and place the result has. One document to store
 * as one Undo step, or the words that say why not. The bond is never refused but by what refuses a join.
 */
export async function joinFlatOntoModel(input: FlatOntoModelInput): Promise<FlatOntoModelResult> {
  const { document, flat, fromAtomId, toAtomId, signal } = input;
  const page = document.pages.find(candidate => candidate.objects.includes(flat));
  const fromIndex = flat.atoms.findIndex(atom => atom.id === fromAtomId);
  const toIndex = input.model.molecule.atoms.findIndex(atom => atom.id === toAtomId);
  if (!page || !page.objects.includes(input.model.molecule) || fromIndex < 0 || toIndex < 0) {
    return { status: "refused", words: editStatus("join", "the document changed") };
  }
  const names = { atom: atomName(flat, fromAtomId), other: otherName(input.model.molecule, toIndex) };
  const said = flatOntoModelRefusal(flat, fromAtomId, input.model, toAtomId);
  if (said) return { status: "refused", words: said };
  // The model dropped on keeps its look and place; one out of date gets a new shape, as at a drop of a model's atom.
  let other: OtherModel | { status: "unavailable"; reason: string } = input.model;
  if (input.model.refused === MODEL_OUT_OF_DATE) {
    const { settings, show, view: { offset } } = input.model.record;
    other = await flatModelSide({ molecule: input.model.molecule, firstShape: input.firstShape, tools: input.tools, paper: input.paper, signal,
      show, kept: { settings: { ...settings }, show, offset: { x: offset.x, y: offset.y } } });
    if ("status" in other) return { status: "refused", words: NO_SHAPE_FOR_OTHER };
  }
  const model = other;
  const held = await flatModelSide({ molecule: flat, firstShape: input.firstShape, tools: input.tools, paper: input.paper, signal, show: model.record.show });
  if ("status" in held) return { status: "refused", words: signal.aborted ? editStatus("join", "the edit was canceled") : NO_SHAPE_FOR_HELD };
  const result = await joinModels({
    held, other: model, fromAtomId, toAtomId, tools: input.tools, signal, ...(input.timeLimitMs === undefined ? {} : { timeLimitMs: input.timeLimitMs }),
    page: { width: page.width, height: page.height }, document
  });
  if (result.status === "refused") return { status: "refused", words: joinRefusal(result.reason, names) };
  const look = { settings: { ...model.record.settings }, show: model.record.show };
  const id = flat.id;
  let molecule = result.molecule;
  try {
    if (pastPage(molecule, page)) {
      // Moved back onto the page whole where only the drawing moves; room never refuses a join.
      const placed = withMolecule(document, molecule);
      const moved = moveDocumentObject(placed, id, { x: molecule.x, y: molecule.y }, { clampToPage: true });
      const onPage = moved.pages.flatMap(each => each.objects).find(object => object.id === id);
      if (onPage?.type === "molecule" && !pastPage(onPage, page)) molecule = onPage;
    }
    const shape: LiveShape = { drawn: result.shape.drawn, hydrogens: result.shape.hydrogens, hydrogenParents: result.shape.hydrogenParents, hiddenHydrogens: [] };
    const topology = liveTopology(molecule, shape, result.place);
    const coords = recordCoords(shape, topology);
    // The model's atoms stay where the page drew them.
    const nh = flat.atoms.length;
    const before = new Map(model.atoms.map(atom => [String(nh + atom.index), atom]));
    const [was, now] = [model3dDrawingCenter(result.molecule), model3dDrawingCenter(molecule)];
    const start = { ...result.place, offset: { x: result.place.offset.x + was.x - now.x, y: result.place.offset.y + was.y - now.y } };
    const place = anchoredPlace(molecule, topology, coords, start, look, input.paper, before, model.atoms.map(atom => nh + atom.index));
    const record = buildModel3dRecordFromSession({
      molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape, view: model3dDrawingView(placeOf(place)),
      show: look.show, settings: look.settings, engine: MODEL3D_ENGINE
    });
    const joined = attachModel3d(withMolecule(document, molecule), id, record).pages.flatMap(each => each.objects).find(object => object.id === id) as MoleculeObject;
    if (readModel3d(joined).status !== "current") return { status: "refused", words: editStatus("join", "the 3D model would not read back") };
    let stored = documentWithModelsJoined(document, flat, model.molecule, joined, result.pair, result.from);
    stored = { ...stored, selection: { ...stored.selection, pageId: page.id, objectIds: [id] } };
    const check = (final: ChemDraftDocument) => {
      const problem = modelsJoinedProblem(document, final, flat, model.molecule, result);
      if (problem) throw new Error(problem);
      const after = final.pages.flatMap(each => each.objects).find(object => object.id === id);
      const read = after?.type === "molecule" ? readModel3d(after) : undefined;
      if (read?.status !== "current") throw new Error(`the 3D model would read back as ${read?.status ?? "gone"}`);
    };
    const name = (atomId: string) => {
      const k = result.molecule.atoms.findIndex(atom => atom.id === atomId);
      const element = result.molecule.atoms[k]?.element;
      return element === undefined ? undefined : k < nh ? `${element}${k + 1}` : `${element}${k - nh + 1} of the other molecule`;
    };
    // The bond the join made, as it says itself: a dative one where the zinc met an atom with no hydrogen to give.
    const made = result.declared.addedDative
      ? joinedDativeWords(flat.atoms[fromIndex]!.element === "Zn" ? names.other : names.atom) : joinedWords(names.atom, names.other);
    const note = dropNoteWords(result.molecule, noteOf(result), { before: result.pair.molecule, name });
    return { status: "joined", stored, edited: [id, model.molecule.id], check, done: note ? `${made} ${note}` : made };
  } catch (error) {
    return { status: "refused", words: editStatus("join", messageOf(error)) };
  }
}

function withMolecule(document: ChemDraftDocument, molecule: MoleculeObject): ChemDraftDocument {
  return { ...document, pages: document.pages.map(page => page.objects.some(object => object.id === molecule.id)
    ? { ...page, objects: page.objects.map(object => object.id === molecule.id ? molecule : object) } : page) };
}

/**
 * Two molecules on one page, each shown as its own 3D model, joined by a drop: the atom held in one bonded to an atom of the
 * other. A pair of models is a model in two pieces (`modelPair`): the app's own merge puts both drawings into one, and the
 * other model's frame holds both shapes. Then it is the join of two pieces: `ringPartnerRefusal` says what chemistry
 * refuses, and `closeRing` (`joinPieces`) bonds them. The molecule dropped on keeps its place, turn, size and look on the
 * page; the held one comes over whole, takes them, and stands at an open place of the atom it was dropped on.
 */
import {
  applyPatches, bracketPairs, defaultModel3dSettings, MODEL3D_KEY, model3dDrawingCenter, moleculeBeforeTilt, nativeDrawingStyleFromObjectStyle, readModel3d,
  reservedPartIdsInDocument, resolveRepeatUnitAtomMembership, type ChemDraftDocument, type DocumentObject, type DocumentPage, type Model3dSettings, type MoleculeObject,
  type ReservedPartIds
} from "@chemdraft/chem-core";
import { committedElectronMarkAssignments, normalizeNativeMoleculeGeometry, phase4Timestamp } from "@chemdraft/document-workflow-core";
import { layoutStoredModel3d, shownStoredModel3d, transformPointForObject, type Model3dPaper, type StoredModel3dRecord } from "@chemdraft/layout-engine";
import { createModel3DProjection, model3DFrame, type Model3DLayout, type Model3DProjection } from "@chemdraft/layout-engine/model3d";
import { mergeNativeMoleculeObjects, remapAnchorsAfterMoleculeMerge } from "../../documentWorkflow";
import { quatConjugate, quatMultiply, quatNormalize, rotateVectorByQuat } from "../../interaction/rotation3d";
import { placeOf, type LivePlace } from "../liveFrame";
import { model3dSessionSeed } from "../record";
import { storedModel3dView } from "../view";
import { closeRing, givingHydrogens, ringPartnerRefusal, type CloseRingInput } from "./closeRing";
import { declaredChange, stable, type DeclaredChange } from "./declaredChange";
import type { DropNote } from "./dropNote";
import { engineMolecule, messageOf, refused, whole, type EditShape, type EditTools, type Refusal } from "./editEngine";
import { openingEngine } from "./editInput";
import { bracketsHold, exchangedAtoms, onlyExchanged, referredIn, type Referred } from "./exchange";
import { at, type Vec3 } from "./geometry";
import { typedLabel } from "./growCarbon";
import { movedPieceMarks } from "./pieces";

/** A model as it stands on the page: at rest (the live one) or as stored (`model3dSessionSeed`). */
export interface ModelSide {
  molecule: MoleculeObject; shape: EditShape; place: LivePlace;
  /** The look it is shown with, whose perspective says where each atom stands on the page; the default look when left out. */
  settings?: Readonly<Model3dSettings>;
}
export interface OtherModel extends ModelSide {
  record: StoredModel3dRecord; layout: Model3DLayout;   // the page's own layout of it; in it an atom's id is its index in the record
  /** The drawn atoms where the page shows them. */
  atoms: readonly { index: number; id: string; x: number; y: number; radius: number }[];
  /** Why nothing can be bonded to this model at all, in words for the user. */
  refused?: string;
}

/**
 * Both in ONE drawing and ONE model, nothing bonded yet. The held object goes on (its id, its atoms' ids and order); the other's atoms and bonds come
 * after them under new ids (`atomIdMap`, `bondIdMap`: old id to new). In the other model's frame and `place`: the other's atoms keep their coordinates
 * and their spot on the page, the held ones are carried over rigidly, at true lengths.
 * `from`: the same atoms as a picture to ease from: each stands on the page where it was shown before, though the held model was larger or smaller.
 * On the page: through the other model's camera as the page laid it out (its pivot and reach, `holdCamera`).
 */
export interface ModelPair { molecule: MoleculeObject; shape: EditShape; from: EditShape; place: LivePlace; atomIdMap: ReadonlyMap<string, string>; bondIdMap: ReadonlyMap<string, string> }

export interface JoinModelsInput {
  held: ModelSide; other: ModelSide; fromAtomId: string; toAtomId: string; dative?: true; tools: EditTools; signal?: AbortSignal; timeLimitMs?: number;
  /** The page: a flat place whose drawing stays on it comes first. */
  page?: { width: number; height: number };
  /** The document both are in: no new atom or bond takes an id its kept fields still name, for either molecule. */
  document?: ChemDraftDocument;
}
export type JoinModelsResult =
  /**
   * `gone`: the added hydrogens of `pair.shape` that gave way. `declared`: from `pair.molecule` to `molecule`, or from `from`
   * where there is one: the pair's drawing with two equal groups exchanged in their flat places (`exchange.ts`).
   */
  | {
    status: "joined"; pair: ModelPair; molecule: MoleculeObject; shape: EditShape; place: LivePlace; resting: boolean; declared: DeclaredChange; gone: readonly number[];
    from?: MoleculeObject;
    /** As `closeRing`'s: the page may settle on only from a shape the engine settled; optional only for the page's older fakes. */
    settleOn?: boolean;
    /** What the status line tells besides the bond (`DropNote`). */
    note?: DropNote;
  }
  | Refusal;

export const MODEL_OUT_OF_DATE = "Its 3D model is out of date. Make it new first: right-click it and choose Make a new 3D model.";
/** Å: no atom's sphere is wider, for keeping a picture within the camera's reach. */
const WIDEST_ATOM = 2.2;

/** The page's other molecules shown as a 3D model, the one in front first. Worked out once a drag. */
export function otherModels(page: DocumentPage, heldId: string, paper: Readonly<Model3dPaper>): readonly OtherModel[] {
  return page.objects.flatMap(object => object.type === "molecule" && object.id !== heldId ? [otherModel(object, paper)] : [])
    .filter((model): model is OtherModel => model !== undefined).reverse();
}

function otherModel(molecule: MoleculeObject, paper: Readonly<Model3dPaper>): OtherModel | undefined {
  const read = readModel3d(molecule);
  if ((read.status !== "current" && read.status !== "outdated") || read.model.show === "2d") return undefined;
  if (read.status === "current" && !shownStoredModel3d(molecule)) return undefined;
  const record = read.model;
  const layout = layoutStoredModel3d(molecule, record, paper);
  if (!layout) return undefined;
  const settings = record.settings;
  let shape: EditShape, place: LivePlace;
  try {
    const seed = model3dSessionSeed(molecule, record);
    shape = { drawn: seed.coords, hydrogens: seed.givenHydrogens.coords, hydrogenParents: seed.givenHydrogens.parents };
    place = placeOf(storedModel3dView(molecule, record));
  } catch (error) {
    // Refused all the same: the drawing in its place, flat, stands for it.
    const { rotation, unitsPerAngstrom, offset } = record.view;
    const middle = model3dDrawingCenter(molecule);
    shape = { drawn: Float64Array.from(molecule.atoms.flatMap(atom => [(atom.x - middle.x) / unitsPerAngstrom, (middle.y - atom.y) / unitsPerAngstrom, 0])),
      hydrogens: new Float64Array(), hydrogenParents: [] };
    place = placeOf({ rotation, unitsPerAngstrom, offset });
    const flat = flatAtoms(molecule);
    return { molecule, shape, place, settings, record, layout, atoms: flat,
      refused: read.status === "outdated" ? MODEL_OUT_OF_DATE : `It can't be edited in 3D: ${messageOf(error).replace(/\.$/, "")}.` };
  }
  if (read.status === "outdated") return { molecule, shape, place, settings, record, layout, atoms: flatAtoms(molecule), refused: MODEL_OUT_OF_DATE };
  const atoms = layout.atoms.flatMap(atom => {
    const id = record.atoms[Number(atom.id)]?.id;
    const index = id === undefined ? -1 : molecule.atoms.findIndex(each => each.id === id);
    return index < 0 ? [] : [{ index, id: id!, x: atom.x, y: atom.y, radius: atom.radius }];
  });
  const why = sideRefusal(molecule, shape, true);
  return { molecule, shape, place, settings, record, layout, atoms, ...(why ? { refused: `It ${why}.` } : {}) };
}

/** The drawing's atoms where the page draws them, a third of a bond round: what an out-of-date model shows. */
function flatAtoms(molecule: MoleculeObject): OtherModel["atoms"] {
  const radius = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx / 3;
  return molecule.atoms.map((atom, index) => ({ index, id: atom.id, ...transformPointForObject(molecule, atom), radius }));
}

/**
 * Why the editor can't take one side of a join, as a clause after "it", or undefined: what it refuses for one molecule
 * (`openingEngine`), a typed label, a squeezed drawing, and (`absorbed`) R-group definitions, which the merge does not take along.
 */
function sideRefusal(molecule: MoleculeObject, shape: EditShape, absorbed: boolean): string | undefined {
  if (moleculeBeforeTilt(molecule) !== molecule) return "is drawn squeezed, which can't be edited in 3D yet";
  if (absorbed && molecule.rGroups.length) return "has R-group definitions, which a join would lose";
  if (molecule.atoms.some(typedLabel)) return "has a typed label, which can't be edited in 3D yet";
  try {
    if (openingEngine(molecule, shape, true).standIns.length) return "has a typed label, which can't be edited in 3D yet";
  } catch (error) {
    const reason = messageOf(error);
    return reason === "the edit would lose atom maps" ? "has atom maps, which a join would lose"
      : reason === "the edit would lose stereo groups" ? "has stereo groups, which a join would lose"
        : `can't be edited in 3D: ${reason.replace(/\.$/, "")}`;
  }
  return undefined;
}

/** How the page turns a model: its place's turn, then the object's own turn of its frame. */
function pageTurn({ molecule, place }: ModelSide) {
  const half = -molecule.rotation * Math.PI / 360;
  return quatNormalize(quatMultiply({ w: Math.cos(half), x: 0, y: 0, z: Math.sin(half) }, place.rotation));
}

/** Where a model stands on the page: its camera as the page lays it out (`layoutStoredModel3d`), turn, size and middle. */
function sideCamera(side: ModelSide): Model3DProjection {
  const { molecule, shape, place } = side;
  const rotation = pageTurn(side);
  const middle = model3dDrawingCenter(molecule);
  const center = transformPointForObject(molecule, { x: middle.x + place.offset.x, y: middle.y + place.offset.y });
  const elements = engineMolecule(molecule, shape.hydrogenParents).graph.elements;
  const full = whole(shape);
  const { pivot, reach } = model3DFrame(elements.map((element, i) => {
    const [x, y, z] = at(full, i);
    return { id: String(i), element, position: { x, y, z } };
  }));
  return createModel3DProjection({ atoms: [], settings: side.settings ?? defaultModel3dSettings,
    view: { rotation, center, unitsPerAngstrom: place.unitsPerAngstrom, pivot, reach, dark: false, paper: "#ffffff" } });
}

/** The molecule without a stored 3D model: neither side's record is the pair's own. */
function withoutRecord(molecule: MoleculeObject): MoleculeObject {
  const compatibility = molecule.compatibility;
  if (!compatibility?.unknown || !Object.hasOwn(compatibility.unknown, MODEL3D_KEY)) return molecule;
  const { [MODEL3D_KEY]: _record, ...unknown } = compatibility.unknown;
  const { compatibility: _old, ...rest } = molecule;
  const kept = Object.keys(unknown).length || compatibility.warnings?.length || Object.keys(compatibility).some(key => !["unknown", "warnings"].includes(key));
  return kept ? { ...rest, compatibility: { ...compatibility, unknown } } : rest;
}

/**
 * The style of the other molecule, with what the held one's atoms and bonds carry of their own (colors, widths, by id): its
 * look is the other's, as the model's is.
 */
function otherLook(merged: MoleculeObject["style"], other: MoleculeObject, ids: ReadonlySet<string>): MoleculeObject["style"] {
  const own = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).some(id => ids.has(id));
  const style: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(merged)) if (key === "ringStyles" || own(value)) style[key] = value;
  for (const [key, value] of Object.entries(other.style)) if (!(key in style) && (key !== "ringStyles" && !own(value))) style[key] = value;
  return style as MoleculeObject["style"];
}

/**
 * Whether a repeat-unit bracket of `document` holds atoms of the held molecule: then nothing of its flat drawing moves in a
 * join (the bracket would be left holding other atoms), and the joining bond is drawn as long as it is, as the flat
 * drawing's own join draws it.
 */
export function heldBracketed(document: ChemDraftDocument, molecule: MoleculeObject): boolean {
  return document.pages.some(page => bracketsHold(page, molecule.id, new Set(molecule.atoms.map(atom => atom.id)), true));
}

/** `document`: the one both are in, as in `JoinModelsInput`. */
export function modelPair(held: ModelSide, other: ModelSide, document?: ChemDraftDocument): ModelPair | Refusal {
  const heldWhy = sideRefusal(held.molecule, held.shape, false), otherWhy = sideRefusal(other.molecule, other.shape, true);
  if (heldWhy) return refused(`the held molecule ${heldWhy}`);
  if (otherWhy) return refused(`the other molecule ${otherWhy}`);
  const merged = mergeNativeMoleculeObjects(held.molecule, other.molecule, document);
  if (!merged) return refused("the two drawings can't be put into one");
  const nh = held.molecule.atoms.length, no = other.molecule.atoms.length;
  // Drawn at the other's bond length, about its own middle on the page; a drawing a repeat-unit bracket holds stays where it
  // is, at its own size, as the brackets do (`heldBracketed`).
  const [heldLength, otherLength] = [held, other].map(side => nativeDrawingStyleFromObjectStyle(side.molecule.style).bondLengthPx) as [number, number];
  const k = document && heldBracketed(document, held.molecule) ? 1 : otherLength / heldLength;
  const heldAtoms = merged.molecule.atoms.slice(0, nh);
  const mid = heldAtoms.reduce((sum, atom) => ({ x: sum.x + atom.x / nh, y: sum.y + atom.y / nh }), { x: 0, y: 0 });
  const ids = new Set([...merged.molecule.atoms.map(atom => atom.id), ...merged.molecule.bonds.map(bond => bond.id)]);
  const molecule = normalizeNativeMoleculeGeometry(withoutRecord({
    ...merged.molecule, style: otherLook(merged.molecule.style, other.molecule, ids),
    atoms: merged.molecule.atoms.map((atom, i) => i < nh && k !== 1 ? { ...atom, x: mid.x + k * (atom.x - mid.x), y: mid.y + k * (atom.y - mid.y) } : atom)
  }));

  // The other's camera holds both; the held atoms come over as the held camera showed them.
  const [heldCamera, otherCamera] = [sideCamera(held), sideCamera(other)];
  const turn = pageTurn(other);
  const back = quatConjugate(turn);
  const pivot = otherCamera.unproject(otherCamera.origin, 0);
  const heldFull = whole(held.shape);
  const count = heldFull.length / 3;
  const views = Array.from({ length: count }, (_, i) => { const [x, y, z] = at(heldFull, i); return heldCamera.toView({ x, y, z }); });
  const size = heldCamera.units / otherCamera.units;
  // Not nearer than the camera reaches: a nearer atom would widen its reach and move every other atom on the page.
  const depth = Math.min(0, otherCamera.reach - WIDEST_ATOM - Math.max(...views.map(v => Math.max(v.z, size * v.z))));
  const scale = otherCamera.projectView({ x: 0, y: 0, z: depth }).scale;
  const middle = { x: (heldCamera.origin.x - otherCamera.origin.x) / scale, y: (otherCamera.origin.y - heldCamera.origin.y) / scale, z: depth };
  const inFrame = (v: { x: number; y: number; z: number }): Vec3 => {
    const [x, y, z] = rotateVectorByQuat(back, [v.x, v.y, v.z]);
    return [pivot.x + x, pivot.y + y, pivot.z + z];
  };
  const carried = views.map(v => inFrame({ x: middle.x + v.x, y: middle.y + v.y, z: middle.z + v.z }));
  const shown = views.map((v, i) => {
    const [x, y, z] = at(heldFull, i);
    const p = otherCamera.unproject(heldCamera.project({ x, y, z }), depth + size * v.z);
    return [p.x, p.y, p.z] as Vec3;
  });
  const both = (heldPoints: readonly Vec3[]): EditShape => ({
    drawn: Float64Array.from([...heldPoints.slice(0, nh).flat(), ...other.shape.drawn]),
    hydrogens: Float64Array.from([...heldPoints.slice(nh).flat(), ...other.shape.hydrogens]),
    hydrogenParents: [...held.shape.hydrogenParents, ...other.shape.hydrogenParents.map(parent => parent + nh)]
  });
  const shape = both(carried), from = both(shown);
  const center = model3dDrawingCenter(molecule);
  const place: LivePlace = { rotation: turn, unitsPerAngstrom: other.place.unitsPerAngstrom,
    offset: { x: otherCamera.origin.x - center.x, y: otherCamera.origin.y - center.y } };
  if (molecule.atoms.length !== nh + no) return refused("the two drawings lost atoms when put into one");
  try {
    openingEngine(molecule, shape, true);
  } catch (error) {
    return refused(messageOf(error));
  }
  return { molecule, shape, from, place, atomIdMap: merged.atomIdMap, bondIdMap: merged.bondIdMap };
}

/** The pair's atom names as a user reads them: the held molecule's as they are, the other's by their own number, "of the other molecule". */
function named(pair: ModelPair, text: string): string {
  const nh = pair.molecule.atoms.length - pair.atomIdMap.size;
  return text.replace(/\b([A-Z][a-z]?)(\d+)\b/g, (name, element: string, digits: string) => {
    const k = Number(digits);
    if (pair.molecule.atoms[k - 1]?.element !== element || k <= nh) return name;
    return `${element}${k - nh} of the other molecule`;
  });
}

/** Asked while the atom is held, for atoms near the pointer; synchronous, a few ms. `toAtomId`: the other molecule's own id. */
export function modelJoinRefusal(pair: ModelPair, fromAtomId: string, toAtomId: string, dative = false): string | undefined {
  const to = pair.atomIdMap.get(toAtomId);
  if (!to) return "the atom is not in the other molecule";
  const reason = ringPartnerRefusal(pair.molecule, pair.shape, fromAtomId, to, dative);
  return reason && named(pair, reason);
}

/** What the document's kept fields still name for either molecule: the joining bond skips it as the merge skips it for the other's parts. */
function reservedForJoin(document: ChemDraftDocument, held: MoleculeObject, other: MoleculeObject): ReservedPartIds {
  const [a, b] = [reservedPartIdsInDocument(document, held), reservedPartIdsInDocument(document, other)];
  return { atoms: new Set([...a.atoms, ...b.atoms]), bonds: new Set([...a.bonds, ...b.bonds]) };
}

/** What the document refers to, for the pair's atoms (`referredIn`): the held ones by their own ids, the other's by the ids they had on the page. */
function pairReferred(document: ChemDraftDocument, held: MoleculeObject, other: MoleculeObject, pair: ModelPair): Referred {
  const [heldAtoms, heldBonds] = [new Set(held.atoms.map(atom => atom.id)), new Set(held.bonds.map(bond => bond.id))];
  const [atomBack, bondBack] = [pair.atomIdMap, pair.bondIdMap].map(map => new Map([...map].map(([was, now]) => [now, was]))) as [Map<string, string>, Map<string, string>];
  const [ofHeld, ofOther] = [referredIn(document, held.id), referredIn(document, other.id)];
  return (atoms, bonds) => {
    const mine = [[...atoms].filter(id => heldAtoms.has(id)), [...bonds].filter(id => heldBonds.has(id))] as const;
    const theirs = [[...atoms].flatMap(id => atomBack.get(id) ?? []), [...bonds].flatMap(id => bondBack.get(id) ?? [])] as const;
    return (mine[0].length + mine[1].length > 0 && ofHeld(new Set(mine[0]), new Set(mine[1]))) ||
      (theirs[0].length + theirs[1].length > 0 && ofOther(new Set(theirs[0]), new Set(theirs[1])));
  };
}

export async function joinModels(input: JoinModelsInput): Promise<JoinModelsResult> {
  const pair = modelPair(input.held, input.other, input.document);
  if ("status" in pair) return pair;
  const dative = input.dative === true;
  const why = modelJoinRefusal(pair, input.fromAtomId, input.toAtomId, dative);
  if (why) return refused(why);
  const toAtomId = pair.atomIdMap.get(input.toAtomId)!;
  const [a, b] = [input.fromAtomId, toAtomId].map(id => pair.molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
  const hydrogens = givingHydrogens(pair.molecule, pair.shape, a, b, dative);
  const stays = input.document !== undefined && heldBracketed(input.document, input.held.molecule);
  const close: CloseRingInput = {
    molecule: pair.molecule, shape: pair.shape, fromAtomId: input.fromAtomId, toAtomId, hydrogens, ...(dative ? { dative: true as const } : {}),
    tools: input.tools, ...(input.signal ? { signal: input.signal } : {}), ...(input.timeLimitMs === undefined ? {} : { timeLimitMs: input.timeLimitMs }),
    ...(input.page ? { page: input.page } : {}), moving: input.held.molecule.atoms.map(atom => atom.id), ...(stays ? { bracketed: () => true } : {}),
    ...(input.document ? { reserved: reservedForJoin(input.document, input.held.molecule, input.other.molecule),
      referred: pairReferred(input.document, input.held.molecule, input.other.molecule, pair) } : {})
  };
  const result = await closeRing(close);
  if (result.status === "refused") return refused(named(pair, result.reason));
  if (result.status !== "joined") return refused("the two molecules were not joined");
  // The page keeps the model's middle where the other's was: the drawing's own middle moved with the held piece.
  const was = model3dDrawingCenter(pair.molecule), now = model3dDrawingCenter(result.molecule);
  const place = { ...pair.place, offset: { x: pair.place.offset.x + was.x - now.x, y: pair.place.offset.y + was.y - now.y } };
  return { status: "joined", pair, molecule: result.molecule, shape: result.shape, place, resting: result.resting, declared: result.declared, gone: result.gone,
    ...(result.from ? { from: result.from } : {}), settleOn: result.settleOn ?? !result.resting, ...(result.note ? { note: result.note } : {}) };
}

const pageOf = (document: ChemDraftDocument, molecule: MoleculeObject) =>
  document.pages.find(page => page.objects.includes(molecule)) ?? document.pages.find(page => page.objects.some(object => object.id === molecule.id));

/**
 * `document` with `joined` (its record in it) in place of the held object and without the other; whatever named the other molecule,
 * its atoms or bonds names the new one. `from`: the pair's drawing with two equal groups exchanged, whose atoms moved without a turn.
 */
export function documentWithModelsJoined(document: ChemDraftDocument, held: MoleculeObject, other: MoleculeObject, joined: MoleculeObject, pair: ModelPair,
  from?: MoleculeObject): ChemDraftDocument {
  const page = pageOf(document, held);
  if (!page || !page.objects.some(object => object.id === other.id)) throw new Error("the two molecules are not on one page");
  // Each mark goes with its atom: the held one's turned with the piece, the other's where they are, on their new ids. An exchanged atom has no mark.
  const swapped = from ? exchangedAtoms(pair.molecule, from) : new Set<string>();
  const marks = [
    ...movedPieceMarks(page, held, joined, held.atoms.map(atom => atom.id).filter(id => !swapped.has(id))),
    ...movedPieceMarks(page, other, joined, other.atoms.map(atom => atom.id).filter(id => !swapped.has(pair.atomIdMap.get(id)!)),
      { objectId: joined.id, atomIds: pair.atomIdMap })
  ];
  return applyPatches(document, [
    { op: "updateObject", objectId: held.id, changes: joined },
    ...remapAnchorsAfterMoleculeMerge(page, other.id, held.id, pair.atomIdMap, pair.bondIdMap),
    ...marks,
    { op: "removeObject", objectId: other.id }
  ], { now: phase4Timestamp, preserveRepeatUnitBrackets: true });
}

/** Whether anything in `value` is the string `id`: where a document still names an object by its id. */
const names = (value: unknown, id: string): boolean => typeof value === "string" ? value === id
  : value !== null && typeof value === "object" && Object.values(value).some(each => names(each, id));

/** Where `value` names `id`, as a path without list positions, and a reaction's role at each (the same molecule may stand in two): "components//objectId@product". */
function namedAt(value: unknown, id: string, path = ""): string[] {
  if (typeof value === "string") return value === id ? [path] : [];
  if (value === null || typeof value !== "object") return [];
  const role = !Array.isArray(value) && typeof (value as { role?: unknown }).role === "string" ? `@${(value as { role: string }).role}` : "";
  return Object.entries(value).flatMap(([key, each]) => namedAt(each, id, `${path}/${Array.isArray(value) ? "" : key}${role}`));
}

/** Each bracket pair of `page` by its id, with the atoms it holds as `object atom`; `was`: the other molecule's atoms by their new ids, in the held one. */
function bracketMembers(page: DocumentPage, was?: { held: string; other: string; atoms: ReadonlyMap<string, string> }): Map<string, string[]> {
  return new Map([...bracketPairs(page.objects)].map(([id, pair]) => [id, resolveRepeatUnitAtomMembership(pair, page.objects).members
    .flatMap(({ molecule, atomIds }) => atomIds.map(atom => was && molecule.id === was.other ? `${was.held} ${was.atoms.get(atom)}` : `${molecule.id} ${atom}`)).sort()]));
}

/**
 * Why `final` is not `before` with just that done, or undefined: every other object as it was, both molecules whole in the pair, the pair changed
 * by `declared` alone. Besides the expected document, an independent look: nothing names the other molecule any more, what named it names the
 * joined one, and every repeat unit holds the same atoms.
 */
export function modelsJoinedProblem(before: ChemDraftDocument, final: ChemDraftDocument, held: MoleculeObject, other: MoleculeObject,
  result: Extract<JoinModelsResult, { status: "joined" }>): string | undefined {
  const page = pageOf(before, held);
  if (!page || !page.objects.some(object => object.id === other.id)) return "the two molecules are not on one page";
  const after = final.pages.find(each => each.id === page.id);
  const joined = after?.objects.find((object): object is MoleculeObject => object.id === held.id && object.type === "molecule");
  if (!after || !joined) return "the joined molecule is not on the page";
  if (after.objects.some(object => object.id === other.id)) return "the other molecule is still on the page";
  const whole = pairProblem(held, other, result.pair);
  if (whole) return whole;
  // The whole drawing may have been moved back onto the page, as one.
  const shift = { x: joined.atoms[0]!.x - result.molecule.atoms[0]!.x, y: joined.atoms[0]!.y - result.molecule.atoms[0]!.y };
  const unmoved = withoutRecord({ ...joined, atoms: joined.atoms.map(atom => ({ ...atom, x: atom.x - shift.x, y: atom.y - shift.y })) });
  if (unmoved.atoms.some((atom, i) => {
    const made = result.molecule.atoms[i];
    return !made || Math.abs(atom.x - made.x) > 1e-6 || Math.abs(atom.y - made.y) > 1e-6;
  })) return "the joined drawing is not the one the join made";
  // Two equal groups exchanged in their flat places are the one change of the pair that is no move of the held piece.
  const base = result.from ?? result.pair.molecule;
  const exchange = result.from && onlyExchanged(result.pair.molecule, result.from);
  if (exchange) return `the pair's drawing changed more than by two equal groups exchanged: ${exchange}`;
  const change = declaredChange(base, unmoved, result.declared);
  if (change) return `the joined molecule differs from the two: ${change}`;
  // Nothing names the other molecule any more, and what did names the joined one: every reaction, group, note, bracket and mark.
  if (names(final.pages.map(each => ({ ...each, objects: each.objects.filter(object => object !== joined) })), other.id)) return "something still names the other molecule";
  for (const object of page.objects) {
    if (object.id === held.id || object.id === other.id) continue;
    const now = new Set(namedAt(after.objects.find(each => each.id === object.id), held.id));
    if (namedAt(object, other.id).some(place => !now.has(place))) return `a ${object.type} that named the other molecule does not name the joined one`;
  }
  const crossing = (bonds: readonly { objectId: string; bondId: string }[]) => bonds.map(ref => `${ref.objectId} ${ref.bondId}`).sort().join("|");
  const crossed = new Set(after.crossings.map(each => crossing(each.bonds)));
  for (const each of page.crossings) {
    if (!each.bonds.some(ref => ref.objectId === other.id)) continue;
    if (!crossed.has(crossing(each.bonds.map(ref => ref.objectId === other.id ? { objectId: held.id, bondId: result.pair.bondIdMap.get(ref.bondId) ?? "?" } : ref)))) {
      return "a bond crossing of the other molecule was lost";
    }
  }
  // Every repeat unit holds the same atoms, the other's under their new ids.
  const [was, is] = [bracketMembers(page, { held: held.id, other: other.id, atoms: result.pair.atomIdMap }), bracketMembers(after)];
  for (const [id, members] of was) if (stable(members) !== stable(is.get(id))) return "a repeat-unit bracket would hold other atoms than before";
  // Every other object as the join leaves it, and every mark with its own atom.
  const expected = documentWithModelsJoined(before, held, other, joined, result.pair, result.from);
  if (final.pages.length !== expected.pages.length) return "pages were added or removed";
  const wanted = committedElectronMarkAssignments(expected.pages.find(each => each.id === page.id)!).anchorByMarkId;
  for (const each of final.pages) {
    const want = expected.pages.find(candidate => candidate.id === each.id);
    if (!want || want.objects.length !== each.objects.length) return "objects were added or removed";
    const byId = new Map(want.objects.map(object => [object.id, object]));
    // The window clears the new bond of the marks of its atoms (`clearElectronMarksOfNewBondsForCommit`): such a mark may stand elsewhere, turned.
    const unplaced = (object: DocumentObject | undefined) => object?.type === "electron-mark" && wanted.get(object.id)?.objectId === joined.id
      ? stable({ ...object, x: 0, y: 0, rotation: 0 }) : stable(object);
    const changed = each.objects.find((object: DocumentObject) => object.id !== joined.id && unplaced(object) !== unplaced(byId.get(object.id)));
    if (changed) return `another object changed (${changed.type})`;
  }
  const [marksWere, marksAre] = [committedElectronMarkAssignments(page).anchorByMarkId, committedElectronMarkAssignments(after).anchorByMarkId];
  for (const [markId, owner] of marksWere) {
    if (owner?.objectId !== held.id && owner?.objectId !== other.id) continue;
    const atomId = owner.objectId === held.id ? owner.atomId : result.pair.atomIdMap.get(owner.atomId);
    const now = marksAre.get(markId);
    if (now?.objectId !== joined.id || now.atomId !== atomId) return "a charge, radical or lone pair mark lost its atom";
  }
  return undefined;
}

/**
 * Why the pair is not both molecules whole, or undefined: every atom and bond of each, the other's under its new ids, with
 * every field as it was but its place; the other's atoms where the page drew them, the held ones as the page drew them,
 * turned, slid and scaled as one, never mirrored.
 */
function pairProblem(held: MoleculeObject, other: MoleculeObject, pair: ModelPair): string | undefined {
  const nh = held.atoms.length;
  const { atoms, bonds } = pair.molecule;
  if (atoms.length !== nh + other.atoms.length || bonds.length !== held.bonds.length + other.bonds.length) return "the pair does not hold both molecules";
  const place = ({ x: _x, y: _y, ...rest }: MoleculeObject["atoms"][number]) => rest;
  const mapped = (id: string) => pair.atomIdMap.get(id) ?? `?${id}`;
  for (const [i, atom] of held.atoms.entries()) if (stable(place(atom)) !== stable(place(atoms[i]!))) return `${atom.element}${i + 1} changed in the pair`;
  for (const [i, atom] of other.atoms.entries()) {
    const now = atoms[nh + i]!;
    const { labelBondSide, labelEnds, ...rest } = place(atom);
    const expected = { ...rest, id: mapped(atom.id), ...(labelBondSide ? { labelBondSide: { ...labelBondSide, atomId: mapped(labelBondSide.atomId) } } : {}),
      ...(labelEnds ? { labelEnds: labelEnds.map(end => end.atomId === undefined ? end : { ...end, atomId: mapped(end.atomId) }) } : {}) };
    if (stable(expected) !== stable(place(now))) return `${atom.element}${i + 1} of the other molecule changed in the pair`;
    const shown = transformPointForObject(other, atom);
    if (Math.abs(shown.x - now.x) > 1e-6 || Math.abs(shown.y - now.y) > 1e-6) return `${atom.element}${i + 1} of the other molecule moved in the pair`;
  }
  for (const [i, bond] of held.bonds.entries()) if (stable(bond) !== stable(bonds[i])) return "a bond of the held molecule changed in the pair";
  for (const [i, bond] of other.bonds.entries()) {
    const expected = { ...bond, id: pair.bondIdMap.get(bond.id), fromAtomId: mapped(bond.fromAtomId), toAtomId: mapped(bond.toAtomId) };
    if (stable(expected) !== stable(bonds[held.bonds.length + i])) return "a bond of the other molecule changed in the pair";
  }
  // One turn, slide and size for the whole held drawing, as the page drew it.
  const from = held.atoms.map(atom => transformPointForObject(held, atom)), to = atoms.slice(0, nh);
  const [p0, q0] = [from[0]!, to[0]!];
  const pairs = from.map((p, i) => [p.x - p0.x, p.y - p0.y, to[i]!.x - q0.x, to[i]!.y - q0.y] as const);
  let dot = 0, cross = 0, size = 0;
  for (const [px, py, qx, qy] of pairs) { dot += px * qx + py * qy; cross += px * qy - py * qx; size += px * px + py * py; }
  const [c, s] = size > 1e-12 ? [dot / size, cross / size] : [1, 0];
  if (pairs.some(([px, py, qx, qy]) => Math.abs(c * px - s * py - qx) > 1e-6 || Math.abs(s * px + c * py - qy) > 1e-6)) return "the held drawing was bent or mirrored in the pair";
  return undefined;
}

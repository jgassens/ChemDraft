/**
 * An atom dropped on another: one single bond, made by the flat drawing's own function, one added hydrogen fewer on each
 * end that has one. The bond is always made, as the flat drawing makes it: only the atom itself, an atom that is gone, a
 * bond that is there already, a molecule the editor can't read and the rules for zinc refuse. One start shape is not
 * enough (most close hexane as a boat), so several are settled, each in a session of its own and with the same hydrogens
 * giving way, and the lowest UFF energy among the sound ones wins; where none is sound, a settled one with the right
 * chemistry is kept as strained, and where nothing settles (or the time ran out first), the start whose two ends are
 * nearest, unsettled (`DropNote`), losing the least: the marks of the stated centers that came out turned over, and the sides drawn open.
 * A stated center or side that the drawing can't state any more (two equal groups at it) is named in the note, and its wedge stays. The flat
 * drawing keeps its long bond in this try-out: it is not laid out again.
 * Which hydrogen of a CH2 gives way is the drawing's to say nothing of (the engine added both): where the nearest pair leaves no settled,
 * sound shape, the pairs in which a CH2 end gives its other hydrogen follow (`otherHydrogens`), in the one time limit.
 *
 * An end without a hydrogen to give (a quaternary carbon, a carbonyl, a fluorine, N+, O-) takes one bond more than its
 * element can have, as in the flat drawing, which badges it; the new bond starts where `fullAtomPlaces` says. A double
 * bond of the new ring that is trans in the model, where the ring has seven members or fewer, is turned cis in every start
 * (no such ring holds it, and RDKit reads no side for it there): where the drawing stated that side, the note says it is
 * gone. In a bigger ring a stated side is kept, always.
 *
 * Onto a zinc, or the zinc onto a donor: a zinc gives no hydrogen, and with the Dative Bond tool (`dative`) neither does
 * the donor, whichever of the two was dragged: the bond is an arrow from the donor to the zinc. So it is for any tool where the
 * donor has no hydrogen to give but a lone pair left (`holdsByDative`); the result's `declared.addedDative` says which was made. A chelate ring is judged
 * by the zinc's own angles (`angleFloor`), and what a zinc may hold is asked of the zinc rules, of the drawing after it;
 * a zinc's bond is kept only with a sound shape, as before.
 */
import { isMetalSymbol, type MoleculeObject, type ReservedPartIds } from "@chemdraft/chem-core";
import { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { overfullAtoms } from "../fullAtoms";
import { hasZinc, MODELED_METALS } from "../zinc";
import {
  budget, drawingCheck, engineMolecule, engineShape, failure, messageOf, refused, split, whole,
  type Budget, type EditShape, type EditTools, type Refusal
} from "./editEngine";
import { drawingChange, statedEnded, type DrawingStereo } from "./drawingStereo";
import type { DropNote } from "./dropNote";
import { dropMarkCandidates, dropMarks, drawnDative, flatShape, neighborsOf, openedSides, withMarks } from "./editDrawing";
import { openingEngine, transRing, transRings } from "./editInput";
import { READING_LIMIT_MS } from "./editShape";
import {
  add, amideBonds, at, bondsAway, cross, dihedral, dist, dot, editGraph, fullAtomPlaces, hydrogenLength, newBondLength, norm, orderOf, protectedAxis, raisedHydrogenPlaces,
  ringThrough, rotated, sideOf, soundShape, sub, turnableBonds, turned, turnSearch, unit, type EditGraph, type Vec3
} from "./geometry";
import { checkedEdit, type DeclaredChange } from "./declaredChange";
import { editedAtomRefusal, typedLabel } from "./growCarbon";
import type { Referred } from "./exchange";
import { doubleBondRuns, ledgerChange, noCenterRows, runRow, sides } from "./ledger";
import { newPartIds, withNewPartIds } from "./newPartIds";
import { joinPieces } from "./joinPieces";
import { piecesOf, translatedPiece } from "./pieces";
import { shownSide } from "./setBondOrderShape";
import { dativeDrop, lonePairDirection, NO_GIVE_SAID, NO_LONE_PAIR, NO_PAIR_LEFT_SAID, zincChange, zincEditProblem } from "./zincEdit";
import { pulled } from "./moveAtom";
import { turnedOverRefusal, zincDropStarts } from "./zincDrop";

export interface CloseRingInput {
  molecule: MoleculeObject;
  shape: EditShape;
  /** The atom held, and the one it was dropped on. */
  fromAtomId: string;
  toAtomId: string;
  /**
   * The added hydrogens that give way, one on each end that gives one and has one, in the order of the two ends, as shown at
   * release (`givingHydrogens`): two, one or none for an ordinary bond, the donor's for an ordinary bond to the zinc, none
   * for a dative one.
   */
  hydrogens: readonly number[];
  /** The new bond is dative, from the donor to the metal, whichever of the two was dragged. */
  dative?: true;
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
  /** Ids the document still names beyond the molecule's own (`reservedPartIdsInDocument`): the new bond never takes one. */
  reserved?: ReservedPartIds;
  /** For a join of two pieces (`joinPieces`) only. The page: a flat place whose drawing stays on it comes first. */
  page?: { width: number; height: number };
  /** For a join only. The drawn atoms that come over with the held one: its piece by default, a whole model of several pieces for a model. */
  moving?: readonly string[];
  /**
   * For a join only. Whether a repeat-unit bracket holds any of these atoms (`bracketsHold`): then nothing moves in the flat
   * drawing, and the bond is drawn from where the one atom is to where the other is, however long.
   */
  bracketed?: (atoms: ReadonlySet<string>) => boolean;
  /** For a join only. Something else in the document refers to one of these atoms or bonds: two equal groups are not exchanged there. */
  referred?: Referred;
}

export type CloseRingResult =
  | {
    /** `energy`: UFF's, of the shape kept; not a number when nothing settled (`note.shape` "unsettled"). */
    status: "closed"; molecule: MoleculeObject; shape: EditShape; energy: number; resting: boolean; tried: number; sound: number; ringSize: number;
    /** What changed, for the final check (`declaredChange`), and the added hydrogens of the input's shape that gave way. */
    declared: DeclaredChange; gone: readonly number[];
    /**
     * The page may settle on from the shape kept: only from one the engine settled with the right chemistry, before it came
     * to rest; never from a start that did not settle. Always told by this function; optional only for the page's older fakes.
     */
    settleOn?: boolean;
    /** What the status line tells besides the bond (`DropNote`). */
    note?: DropNote;
  }
  | {
    status: "joined"; molecule: MoleculeObject; shape: EditShape; resting: boolean; declared: DeclaredChange; gone: readonly number[]; reason?: undefined;
    /** The drawing joined from, when not the input's: two equal groups exchanged in their flat places (`exchange.ts`). */
    from?: MoleculeObject;
    settleOn?: boolean;
    note?: DropNote;
  }
  | Refusal;

export const CANCELED = "the edit was canceled";

const MAX_STARTS = 16;
/** Each pull of a donor onto a zinc's place may take this share of the time left. */
const PULL_SHARE = 8;
/** A start the engine stopped short in goes on from its last right shape this many times over, at most. */
const MAX_GOES_ON = 2;
const MIN_START_MS = 40;
/** The other pairs of hydrogens a ring closure tries when the nearest pair gives no settled shape (`otherHydrogens`). */
const MAX_OTHER_PAIRS = 3;
const FINAL_CHECK_MS = 20;
/** A new ring of this many atoms or fewer holds no trans double bond, and RDKit reads no side for one in it. */
const SMALL_RING = 7;

/** Hydrogen indices for the two drawn atom indices in the picture at release. */
export function nearestHydrogens(shape: EditShape, a: number, b: number): [number, number] | undefined {
  const own = (atom: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atom ? [h] : []);
  return own(a).flatMap(x => own(b).map(y => [x, y] as [number, number]))
    .sort((p, q) => dist(shape.hydrogens, ...p) - dist(shape.hydrogens, ...q))[0];
}

/**
 * Of the drawn atoms `a` and `b`, those that give a hydrogen for a new bond between them: never a metal, and neither for a dative
 * bond, which a drop of the zinc and an atom with no hydrogen is too (`dativeDrop`).
 */
const giversOf = (molecule: MoleculeObject, a: number, b: number, dative: boolean) =>
  dativeDrop(molecule, molecule.atoms[a]!.id, molecule.atoms[b]!.id, dative) ? [] : [a, b].filter(i => !isMetalSymbol(molecule.atoms[i]!.element));

/**
 * The hydrogens that give way for a new bond between the drawn atoms `a` and `b`, in the picture at release: one for each
 * end that gives one (never a metal, neither for a dative bond) and has one, in the order of the two ends. Two: the two
 * nearest each other; one: that end's nearest the other atom. An end without a hydrogen gives none: it takes one bond more
 * than its element can have.
 */
export function givingHydrogens(molecule: MoleculeObject, shape: EditShape, a: number, b: number, dative = false): readonly number[] {
  const giving = giversOf(molecule, a, b, dative).filter(i => shape.hydrogenParents.includes(i));
  if (giving.length === 2) return nearestHydrogens(shape, a, b)!;
  if (!giving.length) return [];
  const [end, other] = giving[0] === a ? [a, b] : [b, a];
  const own = shape.hydrogenParents.flatMap((parent, h) => parent === end ? [h] : []);
  const near = (h: number) => Math.hypot(...sub(at(shape.hydrogens, h), at(shape.drawn, other)));
  return [own.reduce((best, h) => near(h) < near(best) ? h : best)];
}

/**
 * The ends that give a hydrogen, each with its hydrogen's index in `shape`, and those that have none to give; or why
 * `given` is not one hydrogen of each giving end that has one, in their order.
 */
export function givingEnds(shape: EditShape, giving: readonly number[], given: readonly number[]): { lost: Map<number, number>; full: number[] } | string {
  const having = giving.filter(i => shape.hydrogenParents.includes(i));
  if (given.length !== having.length || given.some((h, k) => shape.hydrogenParents[h] !== having[k])) return "those hydrogens are not on the atoms that give one";
  return { lost: new Map(having.map((end, k) => [end, given[k]!])), full: giving.filter(i => !having.includes(i)) };
}

/**
 * Why `fromAtomId` can't be bonded to `toAtomId` in this try-out, or undefined; the snap asks it once per atom at the
 * press. `dative`: by the Dative Bond tool, from the donor to the zinc. Only what the flat drawing refuses (the atom
 * itself, one that is gone, a bond that is there), a molecule the editor can't read (`openingEngine`, a typed label, a
 * turned drawing) and the rules for zinc refuse: any other bond is made, with what comes with it noted.
 */
export function ringPartnerRefusal(molecule: MoleculeObject, shape: EditShape, fromAtomId: string, toAtomId: string, dative = false): string | undefined {
  let engine;
  try { engine = openingEngine(molecule, shape, true); } catch (error) { return messageOf(error); }
  const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id));
  if (a! < 0 || b! < 0) return "the atom is not in this molecule";
  if (a === b) return "an atom can't bond to itself";
  if (molecule.bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [fromAtomId, toAtomId].sort().join())) {
    return "the two atoms are bonded already";
  }
  const zincs = [a!, b!].filter(i => MODELED_METALS.includes(engine.graph.elements[i]!));
  if (dative && zincs.length !== 1) return zincs.length ? "a dative bond can't join two metals" : "a dative bond goes to a metal, and neither atom is one";
  // The Bond tool's drop of the zinc and an atom with no hydrogen to give but a lone pair left is a dative bond too.
  const held = dative || dativeDrop(molecule, fromAtomId, toAtomId);
  // A join of two pieces leaves a wedge's wide end as it is; a ring closure, in one piece, does not.
  const pieces = piecesOf(molecule);
  const joins = pieces.findIndex(piece => piece.has(fromAtomId)) !== pieces.findIndex(piece => piece.has(toAtomId));
  for (const i of [a!, b!]) {
    const name = `${molecule.atoms[i]!.element}${i + 1}`;
    if (!zincs.length) {
      // What the editor can't read, at either end; every other end takes the bond.
      if (molecule.rotation) return "a tilted drawing can't be edited in 3D yet";
      if (engine.standIns.includes(i) || typedLabel(molecule.atoms[i]!)) return `${name} is a typed label`;
      continue;
    }
    // The rules for zinc, as they were: a bond to the zinc leaves both atoms' charges as they are.
    const limit = editedAtomRefusal(molecule, engine, i, true, held, joins);
    if (limit) return limit;
    if (zincs.includes(i)) continue;
    // The donor: a bond to the zinc makes no other atom of it, so its own bonds are no reason.
    if (held && engine.graph.elements[i] === "C") return NO_LONE_PAIR;
    // Neither a hydrogen nor (for the Bond tool) a lone pair to give: the Dative Bond tool refuses it as well.
    if (!held && !shape.hydrogenParents.includes(i)) return engine.graph.elements[i] === "C" ? `${name} ${NO_GIVE_SAID}` : `${name} ${NO_PAIR_LEFT_SAID}`;
  }
  if (!hasZinc(molecule)) return undefined;
  // What a zinc may hold, of the drawing with the bond.
  const donor = zincs.length && zincs[0] === a ? toAtomId : fromAtomId;
  const metal = donor === fromAtomId ? toAtomId : fromAtomId;
  const [id] = newPartIds(molecule, "bond", 1);
  const problem = zincEditProblem(molecule, { ...molecule, bonds: [...molecule.bonds, { id: id!, fromAtomId: donor, toAtomId: metal, order: "single",
    ...(held ? { display: { bondStyle: "dashed", dativeArrow: true } } : {}) }] });
  if (problem || zincs.length !== 1) return problem;
  // The zinc comes to the donor's lone pair, or where its hydrogen gives way.
  const [zinc, giver] = zincs[0] === a ? [a!, b!] : [b!, a!];
  const full = whole(shape);
  const given = held ? undefined : givingHydrogens(molecule, shape, a!, b!)[0];
  const toward = given === undefined ? lonePairDirection(full, giver, engine.graph.neighbors[giver]!)
    : unit(sub(at(shape.hydrogens, given), at(full, giver)));
  return turnedOverRefusal(engine.graph, full, zinc, giver, toward);
}

/** The atoms an overfull atom of `after` names that `before` did not have overfull: the ends that took one bond too many. */
export const newlyOverfull = (before: MoleculeObject, after: MoleculeObject): string[] => {
  const was = overfullAtoms(before);
  return [...overfullAtoms(after).keys()].filter(id => !was.has(id));
};

/**
 * The ends of the new bond that have more hydrogens in the drawing after it than the ones left on them: the flat drawing's own
 * valence rules give a sulfur its hydrogen when it takes a third bond (or a fifth), a phosphorus when it takes a fourth; no other
 * element's count rises (measured for 0 to 7 bonds of N, O, F, Cl, Br, I, B, Si, Se, Zn). `ends`: the drawn atoms of the bond that are no metal, `gave`: those that gave a hydrogen.
 * `extra`: the hydrogens the model gets in addition to those it keeps; `hydrogens`: the count the drawing gives the atom.
 */
export function raisedEnds(before: MoleculeObject, after: MoleculeObject, ends: readonly number[], gave: ReadonlySet<number>):
  { index: number; id: string; extra: number; hydrogens: number }[] {
  const [was, now] = [drawnHydrogenCounts(before), drawnHydrogenCounts(after)];
  return ends.flatMap(index => {
    const [old, count] = [was[index], now[index]];
    if (old === undefined || count === undefined) return [];
    const kept = Math.max(0, old - (gave.has(index) ? 1 : 0));
    return count > kept ? [{ index, id: before.atoms[index]!.id, extra: count - kept, hydrogens: count }] : [];
  });
}

/** The note, with only what there is to tell; undefined when there is nothing. */
export function dropNote(note: DropNote): DropNote | undefined {
  const told = Object.fromEntries(Object.entries(note).filter(([, value]) => value !== undefined && (!Array.isArray(value) || value.length))) as DropNote;
  return Object.keys(told).length ? told : undefined;
}

/**
 * The flat drawing's own bond between the atoms `a` and `b` where they stand (a dative arrow from `donor` with `dative`),
 * with the new bond's ids kept clear of `reserved`; or why the flat drawing refused it.
 */
export function flatBond(molecule: MoleculeObject, a: number, b: number, reserved?: ReservedPartIds, dative?: { donor: string }): MoleculeObject | Refusal {
  const document = createPhase4Document();
  const [from, to] = [molecule.atoms[a]!, molecule.atoms[b]!];
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const target = { kind: "atom", atomId: from.id, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
  const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] }, target,
    { newAtomPoint: { x: to.x, y: to.y }, targetAtomId: to.id, direction: { x: (to.x - from.x) / length, y: (to.y - from.y) / length } });
  const made = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
  if (done.refusal || !made) return refused(`the flat drawing refused the bond${done.refusal ? ` (${done.refusal})` : ""}`);
  const bonded = withNewPartIds(molecule, made, reserved);
  const newBond = bonded.bonds.find(bond => !molecule.bonds.some(old => old.id === bond.id));
  const closed = dative && newBond ? drawnDative(bonded, newBond.id, dative.donor) : bonded;
  return closed ?? refused("the flat drawing refused the dative bond");
}

/** What a drop's drawing came to (`dropDrawing`): the drawing, its reading without the marks that may change, and what it opened. */
export interface DropDrawing {
  molecule: MoleculeObject;
  /** The drawing as it was read for the shapes: without the marks of `candidates`, which are made to agree with the shape kept. */
  free: DrawingStereo;
  candidates: readonly string[];
  opened: readonly string[];
}

/**
 * The drawing's part of a drop, before the shape: the bond made (`made`), each double bond that can be E or Z only since
 * the bond (two equal groups no more, a ring of eight or more) drawn as the model shows it, or as open where the drawing
 * can't show that (`opened`); every side the drawing stated still read as stated, but one that can't be E or Z any more
 * (a ring of seven or fewer, two equal groups); and the marks that may change set apart (`dropMarkCandidates`).
 * `model`: the model's shape, for the sides it shows. `ends`: the two atoms of the new bond, by index. `places`: where an
 * end's partner will stand, seen from the end, where `model` does not have it there yet (a ring closure's start).
 */
export async function dropDrawing(original: DrawingStereo, made: MoleculeObject, model: Float64Array, graph: EditGraph, ends: readonly [number, number],
  read: (drawing: MoleculeObject) => Promise<DrawingStereo>, also: readonly string[] = [], places?: ReadonlyMap<number, Vec3>,
  markAt: readonly number[] = ends): Promise<DropDrawing | Refusal> {
  const n = made.atoms.length;
  const ids = made.atoms.map(atom => atom.id);
  let reading = await read(made);
  const could = original.possibleDoubles?.() ?? original.doubles;
  const can = reading.possibleDoubles?.() ?? reading.doubles;
  const flat = flatShape(made);
  // A double bond that can be E or Z only now: the drawing says the model's side, or nothing.
  const opened = [...also];
  for (const id of can) {
    if (could.has(id) || opened.includes(id)) continue;
    const bond = made.bonds.find(each => each.id === id)!;
    if (bond.stereo) continue;
    const [c, d] = [ids.indexOf(bond.fromAtomId), ids.indexOf(bond.toAtomId)];
    const { left, right } = neighborsOf(graph, n, c, d);
    const side = shownSide(model, c, d, left, right);
    if (!side || !reading.doubles.has(id) || side !== shownSide(flat, c, d, left, right)) opened.push(id);
  }
  // A side the drawing states at an end of the new bond: the model keeps it, the new bond standing where the end's
  // hydrogen gave way (`places`). Drawn where it is, the new bond can make the drawing state the other side, or none: RDKit
  // reads that bond alone (every other side open, no mark) against the model, and where it reads otherwise it is drawn open.
  const marked = new Set(made.bonds.flatMap(bond => ["wedge", "hashed", "wavy"].includes(bond.display?.bondStyle ?? "") ? [bond.id] : []));
  for (const id of can) {
    if (!could.has(id) || !original.doubles.has(id) || opened.includes(id)) continue;
    const bond = made.bonds.find(each => each.id === id)!;
    const e = [ids.indexOf(bond.fromAtomId), ids.indexOf(bond.toAtomId)].find(i => ends.includes(i));
    if (e === undefined) continue;
    const partner = e === ends[0] ? ends[1] : ends[0];
    if (MODELED_METALS.includes(graph.elements[partner]!)) continue;
    const alone = openedSides(withMarks(made, marked, new Set()), [...original.doubles].filter(other => other !== id && can.has(other)));
    if (!alone) continue;
    const probe = model.slice(0, 3 * n);
    const place = places?.get(e);
    if (place) probe.set(add(at(probe, e), unit(sub(place, at(probe, e))), 1.5), 3 * partner);
    if ((await read(alone)).check(probe)) opened.push(id);
  }
  let molecule = made;
  if (opened.length) {
    const open = openedSides(made, opened);
    if (!open) return refused("the drawing can't leave the side of a double bond open");
    molecule = open;
    reading = await read(molecule);
  }
  const seen = new Set([...can].filter(id => !opened.includes(id)));
  const change = drawingChange(original, reading, { could, can: seen });
  if (change) return refused(change);
  const candidates = dropMarkCandidates(molecule, markAt.map(i => ids[i]!), reading.centers, original.centers);
  const free = candidates.length ? await read(withMarks(molecule, new Set(candidates), new Set())) : reading;
  return { molecule, free, candidates, opened };
}

/** Where an end with no hydrogen to give takes the new bond, toward `partner`: of `fullAtomPlaces`, the one nearest that direction. */
const placeToward = (shape: Float64Array, end: number, neighbors: readonly number[], partner: Vec3): Vec3 => {
  const toward = unit(sub(partner, at(shape, end)));
  return fullAtomPlaces(shape, end, neighbors).reduce((best, place) => dot(place, toward) > dot(best, toward) ? place : best);
};

/**
 * The pairs of hydrogens, other than `input.hydrogens`, a ring closure may give instead, nearest first and three at most: an end with
 * exactly two added hydrogens (a CH2) may give either, and which one is the drawing's to say nothing of (they are the same, added by the
 * engine), while no shape settles with the wrong one, for the two that stay would stand on opposite faces of a small new ring. A CH3 turns,
 * an end with one hydrogen has no other, and a drawn H, D or T is no added hydrogen. None for a zinc, a dative bond or a join.
 */
export function otherHydrogens(molecule: MoleculeObject, shape: EditShape, a: number, b: number, hydrogens: readonly number[], dative: boolean): readonly (readonly number[])[] {
  if (dative || hasZinc(molecule)) return [];
  const ends = givingEnds(shape, giversOf(molecule, a, b, false), hydrogens);
  if (typeof ends === "string") return [];
  const own = (end: number) => shape.hydrogenParents.flatMap((parent, h) => parent === end ? [h] : []);
  const choices = [...ends.lost].map(([end, h]) => own(end).length === 2 ? own(end) : [h]);
  if (choices.every(list => list.length === 1)) return [];
  const combos = choices.reduce<number[][]>((so, list) => so.flatMap(done => list.map(h => [...done, h])), [[]])
    .filter(pair => pair.some((h, k) => h !== hydrogens[k]));
  // Two ends: the hydrogens nearest each other; one: that hydrogen nearest the other atom.
  const apart = (pair: readonly number[]) => pair.length === 2 ? dist(shape.hydrogens, pair[0]!, pair[1]!)
    : Math.hypot(...sub(at(shape.hydrogens, pair[0]!), at(shape.drawn, [...ends.lost.keys()][0] === a ? b : a)));
  return combos.sort((p, q) => apart(p) - apart(q)).slice(0, MAX_OTHER_PAIRS);
}

/** What a result that landed loses: the marks and sides; a result that did not land is worse than any. */
const lossOf = (result: CloseRingResult) => result.status === "refused" ? Infinity
  : (result.note?.marks?.length ?? 0) + (result.note?.opened?.length ?? 0) + (result.note?.sidesGone?.length ?? 0);
const landsBadly = (result: CloseRingResult): result is Extract<CloseRingResult, { status: "closed" }> =>
  result.status === "closed" && result.note?.shape !== undefined;

/**
 * `first`, the drop with the hydrogens the page passed, stays unless it landed unsettled or strained and another pair of hydrogens does better
 * (`otherHydrogens`): each other pair is tried in turn in the time that is left, and the first that settles, sound, wins; if none does, the result
 * that loses least: strained before unsettled, then the fewest marks and sides lost, then the pair passed in.
 */
async function withOtherHydrogens(first: CloseRingResult, input: CloseRingInput, a: number, b: number, time: Budget, reads: Budget): Promise<CloseRingResult> {
  if (!landsBadly(first)) return first;
  const { molecule, shape } = input;
  let kept: CloseRingResult = first;
  for (const hydrogens of otherHydrogens(molecule, shape, a, b, input.hydrogens, input.dative === true)) {
    if (time.canceled) return refused(CANCELED);
    if (time.left() < MIN_START_MS + FINAL_CHECK_MS) break;
    let next: CloseRingResult;
    try {
      next = await closeOnce({ ...input, hydrogens }, a, b, time, reads);
    } catch {
      // A pair that fails is no reason to refuse a drop that landed.
      if (time.canceled) return refused(CANCELED);
      break;
    }
    if (next.status !== "closed") continue;
    if (next.note?.shape === undefined) return next;
    const [rank, now] = [kept.status === "closed" && kept.note?.shape === "strained" ? 0 : 1, next.note.shape === "strained" ? 0 : 1];
    if (now < rank || (now === rank && lossOf(next) < lossOf(kept))) kept = next;
  }
  return kept;
}

export async function closeRing(input: CloseRingInput): Promise<CloseRingResult> {
  const { molecule, shape, fromAtomId, toAtomId, tools } = input;
  const time = budget(input.timeLimitMs, input.signal);
  // Each reading of the drawing has a clock of its own: no clock decides whether the bond is made.
  const reads = budget(READING_LIMIT_MS, input.signal);
  try {
    if (time.canceled) return refused(CANCELED);
    const limit = ringPartnerRefusal(molecule, shape, fromAtomId, toAtomId, input.dative === true);
    if (limit) return refused(limit);
    // Which bond it is is settled here once, for what is made below: the tool's, or the drop's own (`dativeDrop`).
    if (input.dative !== true && dativeDrop(molecule, fromAtomId, toAtomId)) input = { ...input, dative: true };
    const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
    const pieces = piecesOf(molecule);
    if (pieces.length > 1 && pieces.findIndex(piece => piece.has(fromAtomId)) !== pieces.findIndex(piece => piece.has(toAtomId))) {
      return await joinPieces(input, a, b, time);
    }
    const first = await closeOnce(input, a, b, time, reads);
    return await withOtherHydrogens(first, input, a, b, time, reads);
  } catch (error) {
    return refused(input.signal?.aborted ? CANCELED : failure(reads, error));
  } finally {
    time.end();
    reads.end();
  }
}

async function closeOnce(input: CloseRingInput, a: number, b: number, time: Budget, reads: Budget): Promise<CloseRingResult> {
  const { molecule, shape, fromAtomId, toAtomId, tools } = input;
  const dative = input.dative === true;
  const read = (drawing: MoleculeObject, opening?: EditShape) => drawingCheck(tools, drawing, reads, opening);
  const original = await read(molecule, shape);
  const n = molecule.atoms.length;
  const full = whole(shape);
  const giving = giversOf(molecule, a, b, dative);
  const ends = givingEnds(shape, giving, input.hydrogens);
  if (typeof ends === "string") return refused(ends);
  // Each end that gives a hydrogen, with that hydrogen's engine index.
  const lost = new Map([...ends.lost].map(([end, h]) => [end, n + h]));
  const given = [...ends.lost.values()];
  const other = (end: number) => end === a ? b : a;
  const metal = isMetalSymbol(molecule.atoms[a]!.element) ? fromAtomId : isMetalSymbol(molecule.atoms[b]!.element) ? toAtomId : undefined;
  const donor = metal === fromAtomId ? toAtomId : fromAtomId;

  const made = flatBond(molecule, a, b, input.reserved, dative ? { donor } : undefined);
  if ("status" in made) return made;
  const fullIds = ends.full.map(i => molecule.atoms[i]!.id);
  // The hydrogens the flat drawing's valence rules add at an end (a sulfur's third bond): the model gets them too.
  const raised = metal || dative ? [] : raisedEnds(molecule, made, [a, b], new Set(ends.lost.keys()));
  const declare = (more: Omit<NonNullable<DeclaredChange["dropped"]>, "full" | "raised"> = {}): DeclaredChange => {
    const dropped = { ...(fullIds.length ? { full: fullIds } : {}), ...(raised.length ? { raised: raised.map(({ id, hydrogens }) => ({ id, hydrogens })) } : {}),
      ...Object.fromEntries(Object.entries(more).filter(([, list]) => list?.length)) };
    return {
      ...(dative ? { addedCarbons: [], addedBonds: [[donor, metal!]], addedDative: true as const } : { addedCarbons: [], addedBonds: [[fromAtomId, toAtomId]] }),
      ...(Object.keys(dropped).length ? { dropped } : {})
    };
  };
  const problem = checkedEdit(molecule, made, declare());
  if (problem) return refused(problem);

  const before = engineMolecule(molecule, shape.hydrogenParents);
  const gone = new Set(lost.values());
  const keptHydrogens = shape.hydrogenParents.flatMap((_, h) => gone.has(n + h) ? [] : [h]);
  const parents = [...keptHydrogens.map(h => shape.hydrogenParents[h]!), ...raised.flatMap(({ index, extra }) => Array<number>(extra).fill(index))];
  const after = engineMolecule(made, parents);
  // A shape of the new structure from one of the old: the hydrogens that gave way go, those a raised end gets stand in its free places.
  const withoutPair = (s: Float64Array) => Float64Array.from([...s.slice(0, 3 * n), ...keptHydrogens.flatMap(h => at(s, n + h)),
    ...raised.flatMap(({ index, extra }) => raisedHydrogenPlaces(s, index, before.graph.neighbors[index]!.filter(i => !gone.has(i)), at(s, other(index)), extra,
      hydrogenLength(before.graph.elements[index]!)).flat())]);
  // A settled shape in the old structure's atoms: each hydrogen that gave way stands toward the other end.
  const asBefore = (s: Float64Array) => {
    const out = full.slice();
    out.set(s.slice(0, 3 * n));
    keptHydrogens.forEach((h, k) => out.set(at(s, n + k), 3 * (n + h)));
    for (const [end, h] of lost) out.set(add(at(s, end), unit(sub(at(s, other(end)), at(s, end))), 1.09), 3 * h);
    return out;
  };

  const bondEnds = [a, b];
  const [away, awayB] = [bondsAway(before.graph, a), bondsAway(before.graph, b)];
  const ringSize = away[b]! + 1;
  const onPath = (i: number) => away[i]! + awayB[i]! === away[b];
  // Each double bond of the new ring that the model holds trans, in a ring too small for it: turned cis in every start.
  const pathNeighbor = (c: number, d: number) => c === a ? b : c === b ? a : before.graph.neighbors[c]!.find(i => i !== d && i < n && onPath(i) && Math.abs(away[i]! - away[c]!) === 1);
  const tooSmall = ringSize <= SMALL_RING ? before.graph.bonds.filter(({ a: c, b: d, order }) => order === "double" && c < n && d < n &&
    onPath(c) && onPath(d) && Math.abs(away[c]! - away[d]!) === 1) : [];
  const turnedCis = tooSmall.filter(({ a: c, b: d }) => {
    const [p, q] = [pathNeighbor(c, d), pathNeighbor(d, c)];
    return p !== undefined && q !== undefined && Math.abs(dihedral(full, p, c, d, q)) > Math.PI / 2;
  });
  let base: Float64Array = full;
  for (const { a: c, b: d } of turnedCis) {
    const [sideC, sideD] = [sideOf(before.graph, c, d), sideOf(before.graph, d, c)];
    base = turned(base, sideC.length <= sideD.length ? { axis: [d, c], moving: sideC } : { axis: [c, d], moving: sideD }, Math.PI);
  }
  const bondIdOf = (c: number, d: number) => molecule.bonds.find(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [molecule.atoms[c]!.id, molecule.atoms[d]!.id].sort().join())!.id;
  const sidesGone = turnedCis.map(({ a: c, b: d }) => bondIdOf(c, d)).filter(id => original.doubles.has(id));
  // Their rows of the ledger end: the side is turned on purpose.
  const exempt = new Set(doubleBondRuns(before.graph).filter(run => turnedCis.some(({ a: c, b: d }) => run.includes(c) && run.includes(d)))
    .map(run => runRow(before.graph, run)));
  const was = sides(before.graph, full);

  // Where each end's partner will stand: where its hydrogen gave way, or where a full end takes the bond.
  const places = metal ? undefined : new Map([a, b].map(end => [end, lost.has(end) ? at(base, lost.get(end)!)
    : add(at(base, end), placeToward(base, end, before.graph.neighbors[end]!, at(base, other(end))))] as const));
  // The atoms whose marks may change: the ends, and the stated centers on the ring the bond closes (a bridged ring can turn one).
  const markAt = molecule.atoms.flatMap((atom, i) => i === a || i === b || (i < n && onPath(i) && original.centers.has(atom.id)) ? [i] : []);
  const drawn0 = await dropDrawing(original, made, withoutPair(base), after.graph, [a, b], drawn => read(drawn), [], places, markAt);
  if ("status" in drawn0) return drawn0;
  // Why a shape in the old structure's atoms does not keep every row of the ledger, but for the rows turned on purpose, those of atoms that surely
  // are no center in the drawing after the bond (`noCenterRows`), and `except`.
  const noCenters = noCenterRows(made, after.graph, drawn0.free.centers);
  const sidesKept = (s: Float64Array, except: ReadonlySet<string> = new Set()) => ledgerChange(was, sides(before.graph, s), new Set([...exempt, ...noCenters, ...except]));

  const pathBonds = turnableBonds(before.graph).filter(bond => onPath(bond.axis[0]) && onPath(bond.axis[1]));
  const ringed = editGraph(before.graph.elements, [...before.graph.bonds, { a, b, order: "single" }]);
  const reach = newBondLength(before.graph.elements[a]!, before.graph.elements[b]!);
  const toward = turnSearch(ringed, base, pathBonds, s => Math.max(reach, dist(s, a, b)), gone, performance.now() + time.left() / 4);

  // Point the end's open place (the hydrogen that gives way, or where a full end takes the bond) at the partner by
  // rotating its end about the last chain bond.
  const amides = new Set(amideBonds(before.graph).map(pair => [...pair].sort().join("-")));
  const turnable = (end: number, next: number) => orderOf(before.graph, end, next) === "single" && !ringThrough(before.graph, end, next).length &&
    !protectedAxis(before.graph, end, next) && !amides.has([end, next].sort().join("-"));
  const face = (s: Float64Array, end: number, partner: number) => {
    const next = before.graph.neighbors[end]!.find(onPath);
    if (next === undefined || !turnable(end, next)) return s;
    const h = lost.get(end);
    // A zinc's place is the zinc starts' to find (`zincDropStarts`).
    if (h === undefined ? !ends.full.includes(end) : before.graph.neighbors[end]!.length !== 4) return s;
    const moving = sideOf(before.graph, end, next);
    const place = h !== undefined ? at(s, h) : add(at(s, end), placeToward(s, end, before.graph.neighbors[end]!, at(s, partner)));
    const probe = Float64Array.from([...s, ...place]);
    const angle = dihedral(probe, s.length / 3, next, end, partner);
    return turned(s, { axis: [next, end], moving }, angle);
  };
  const aim = (s: Float64Array) => [a, b].reduce((shape, end) => face(shape, end, other(end)), s);
  let first = aim(toward);
  // Aim an unturnable end on the current shape.
  for (const [end, gave] of lost) {
    const partner = other(end);
    const next = before.graph.neighbors[end]!.find(onPath);
    if (next !== undefined && turnable(end, next) && before.graph.neighbors[end]!.length === 4) continue;
    const near = before.graph.neighbors[end]!.filter(i => i !== gave);
    const hydrogens = near.filter(i => i >= n);
    if (hydrogens.length !== 1 || near.length !== 3) continue;
    const h = hydrogens[0]!;
    const origin = at(first, end);
    const direction = [...near.filter(i => i !== h), partner].reduce((sum, i) =>
      add(sum, unit(sub(origin, at(first, i)))), [0, 0, 0] as [number, number, number]);
    first = first.slice();
    first.set(add(origin, unit(direction), 1.09), h * 3);
  }
  // Reserve the original shape and spend the turns on bonds closest to either end.
  const distance = (i: number) => Math.min(away[i]!, awayB[i]!);
  const rank = ({ axis: [u, v] }: typeof pathBonds[number]) => Math.min(distance(u), distance(v));
  const turns = pathBonds.sort((p, q) => rank(p) - rank(q)).slice(0, (MAX_STARTS - 2) / 2)
    .flatMap(bond => [Math.PI / 3, -Math.PI / 3].map(angle => aim(turned(toward, bond, angle))));
  const gap = (s: Float64Array) => Math.abs(dist(s, a, b) - reach);
  const starts = [first, ...turns.sort((p, q) => gap(p) - gap(q))];
  if (first !== base) starts.push(base);
  const plainStarts = starts.slice();
  /**
   * Starts with each end's partner on the side of the hydrogen that gave way (or at a full end's place): the center keeps its
   * configuration there, a stated double bond at the end keeps its side, and no angle at the end is crushed by a partner on
   * its flank. Made only where no start keeps the chemistry: each of the nearest starts, once with the one end's partner brought
   * to the other's open place, once the other way round. The partner's branch is slid and turned there as one, so that its own
   * angles stay, and spun about its bond to the chain for the roomiest angle at its new neighbor.
   */
  const bring = (s: Float64Array, end: number, partner: number): Float64Array | undefined => {
    const h = lost.get(end);
    const open: Vec3 | undefined = h !== undefined ? unit(sub(at(s, h), at(s, end)))
      : ends.full.includes(end) ? placeToward(s, end, before.graph.neighbors[end]!, at(s, partner)) : undefined;
    if (!open) return undefined;
    const target = add(at(s, end), open, reach);
    const fromEnd = bondsAway(before.graph, end);
    const next = before.graph.neighbors[partner]!.filter(i => i < n && onPath(i)).sort((p, q) => fromEnd[p]! - fromEnd[q]!)[0];
    if (next === undefined) return undefined;
    let branch = sideOf(before.graph, partner, next);
    // A bond in another ring holds the partner to the chain: only it and its own hydrogens come.
    if (branch.includes(end) || branch.includes(next)) branch = [partner, ...before.graph.neighbors[partner]!.filter(i => i >= n)];
    const [u0, u1] = [unit(sub(at(s, next), at(s, partner))), unit(sub(at(s, next), target))];
    const axis = cross(u0, u1);
    const slid = translatedPiece(s, branch, sub(target, at(s, partner)));
    const turnedAbout = rotated(slid, branch, target, norm(axis) > 1e-9 ? axis : cross(u0, Math.abs(u0[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]),
      Math.atan2(norm(axis), dot(u0, u1)));
    const toEnd = unit(sub(at(s, end), target));
    const others = before.graph.neighbors[partner]!.filter(i => i !== next && !gone.has(i));
    const crowd = (t: Float64Array) => Math.max(-1, ...others.map(i => dot(unit(sub(at(t, i), target)), toEnd)));
    let best = turnedAbout;
    for (let k = 1; k < 24; k++) {
      const spun = rotated(turnedAbout, branch, target, u1, 2 * Math.PI * k / 24);
      if (crowd(spun) < crowd(best) - 1e-9) best = spun;
    }
    return best;
  };
  let madeList: Float64Array[] | undefined;
  const madeStarts = () => madeList ??= [first, ...[...plainStarts].sort((p, q) => dist(p, a, b) - dist(q, a, b)).slice(0, 2), base]
    .filter((start, k, all) => all.indexOf(start) === k)
    .flatMap(start => [bring(start, a, b), bring(start, b, a)].flatMap(made => made ? [made] : []));
  if (metal) {
    // A donor on a zinc: first the starts that stand as the zinc will (`zincDrop.ts`), each pulled there with the new bond.
    const [zinc, donorIndex] = metal === fromAtomId ? [a, b] : [b, a];
    const pull = async (start: Float64Array, target: Vec3) => {
      const limit = budget(time.left() / PULL_SHARE, input.signal);
      try {
        return asBefore(await pulled({ molecule: made, shape: split(withoutPair(start), n, parents), tools }, donorIndex, target, limit, drawn0.free.check, true));
      } catch {
        // The new bond can't open from here (an angle too small in a small ring): pulled without it.
        return await pulled({ molecule, shape: split(start, n, shape.hydrogenParents), tools }, donorIndex, target, limit, original.check, true);
      } finally {
        limit.end();
      }
    };
    const deadline = performance.now() + time.left() / 4;
    starts.unshift(...await zincDropStarts({ before: before.graph, ringed, full, donor: donorIndex, zinc, reach, bonds: pathBonds, ignore: gone, deadline }, pull));
  }

  type Choice = { shape: Float64Array; energy: number; resting: boolean };
  let best: Choice | undefined, fallback: Choice | undefined, strained: Choice | undefined, stopped: Choice | undefined;
  let sound = 0;
  let lastProblem = "";
  let tried = 0;
  // The chemistry every kept shape keeps, and what a sound one is besides.
  const chemistryOf = (settled: Float64Array) => drawn0.free.check(settled.slice(0, n * 3)) ?? zincChange(after.graph, settled, full, n, before.graph) ??
    sidesKept(asBefore(settled));
  // A ring the shape before held trans (an earlier edit made it) is no fault of a new shape.
  const transBefore = transRings(before.graph, full);
  const soundnessOf = (settled: Float64Array) => soundShape(after.graph, settled) ?? transRing(after.graph, settled, transBefore);
  // How many times each start goes on from another's last right shape.
  const goneOn = new Map<Float64Array, number>();
  let madeAdded = false;
  for (let k = 0; ; k++) {
    if (k >= starts.length) {
      // Nothing settled with the right chemistry: the starts with the partner on the hydrogen's side.
      if (madeAdded || best || fallback || strained || metal) break;
      madeAdded = true;
      starts.push(...madeStarts());
      if (k >= starts.length) break;
    }
    const start = starts[k]!;
    if (time.canceled) return refused(CANCELED);
    const left = time.left();
    if (left < MIN_START_MS + FINAL_CHECK_MS) break;
    const share = tried === 0 ? left / 4 : left / (starts.length - tried);
    const limit = budget(Math.max(MIN_START_MS, Math.min(share, left - FINAL_CHECK_MS)), input.signal);
    tried += 1;
    let last: Float64Array | undefined, lastEnergy = NaN;
    try {
      const settled = await engineShape(tools, after, withoutPair(start), limit, true, undefined, metal ? (frame, energy) => { last = frame; lastEnergy = energy; } : undefined, a);
      const wrong = chemistryOf(settled.shape);
      if (wrong) { lastProblem = wrong; continue; }
      const choice = { shape: settled.shape, energy: settled.energy, resting: settled.resting && settled.stopReason !== "iteration-limit" };
      const unsound = soundnessOf(settled.shape);
      if (unsound) {
        lastProblem = unsound;
        if (!strained || (choice.resting && !strained.resting) || (choice.resting === strained.resting && choice.energy < strained.energy)) strained = choice;
        continue;
      }
      sound += 1;
      if (!choice.resting) fallback ??= choice;
      else if (!best || choice.energy < best.energy) best = choice;
    } catch (error) {
      lastProblem = failure(limit, error);
      // The engine stopped short of the zinc's settled shape where the arrangement it holds from the start ends: the
      // last right shape is a start of its own, whose arrangement it reads anew.
      const times = (goneOn.get(start) ?? 0) + 1;
      if (last && !time.canceled && !chemistryOf(last) && !soundnessOf(last)) {
        // Kept, if no start settles or runs out of time: the shape the engine stopped at, not at rest, with its own energy.
        if (Number.isFinite(lastEnergy) && (!stopped || lastEnergy < stopped.energy)) stopped = { shape: last, energy: lastEnergy, resting: false };
        if (times <= MAX_GOES_ON) {
          const next = asBefore(last);
          goneOn.set(next, times);
          starts.splice(k + 1, 0, next);
        }
      }
    } finally {
      limit.end();
    }
  }
  if (time.canceled) return refused(CANCELED);
  const because = lastProblem ? ` (${lastProblem})` : "";
  /** The drawing's marks made to say what the shape `chosen` shows (`dropMarks`), the note and the result; or what the marks can't be made to agree with. */
  const finish = async (chosen: Choice & { note?: DropNote["shape"] }, drawing: DropDrawing, removed: readonly string[] = []): Promise<CloseRingResult | { problem: string }> => {
    let [final, reading, marks] = [drawing.molecule, drawing.free, { gone: [] as string[], turned: [] as string[] }];
    if (drawing.candidates.length) {
      const marked = await dropMarks(final, drawing.candidates, chosen.shape.slice(0, 3 * n), drawn => read(drawn), removed);
      if (marked.problem) return { problem: marked.problem };
      [final, reading, marks] = [marked.molecule, marked.reading, { gone: marked.gone, turned: marked.turned }];
    }
    const declared = declare({ marksGone: marks.gone, marksTurned: marks.turned, opened: drawing.opened });
    const fault = checkedEdit(molecule, final, declared);
    if (fault) return refused(fault);
    // The stated centers and sides that end are named, but for those with words of their own: a mark that went, a side opened or turned.
    const ended = statedEnded(original, reading, new Set(marks.gone.map(id => final.bonds.find(bond => bond.id === id)!.fromAtomId)),
      new Set([...drawing.opened, ...tooSmall.map(({ a: c, b: d }) => bondIdOf(c, d))]));
    const note = dropNote({
      shape: chosen.note, overfull: newlyOverfull(molecule, final), sidesGone, opened: drawing.opened, marks: [...marks.gone, ...marks.turned],
      hydrogens: raised.map(({ id }) => id), ...ended
    });
    return {
      status: "closed", molecule: final, shape: split(chosen.shape, n, parents), resting: chosen.resting, energy: chosen.energy, tried, sound, ringSize,
      declared, gone: given, settleOn: chosen.note !== "unsettled" && !chosen.resting && piecesOf(final).length === 1, ...(note ? { note } : {})
    };
  };
  const kept: (Choice & { note?: DropNote["shape"] }) | undefined = best ?? fallback ?? stopped ?? (metal ? undefined : strained && { ...strained, note: "strained" as const });
  if (!kept && metal) return refused(`no sound shape came out for the zinc with this partner${because}`);
  if (kept) {
    const done = await finish(kept, drawn0);
    return "problem" in done ? refused(`the model doesn't match the new drawing: ${done.problem}`) : done;
  }

  // The last resort: nothing settled with the right chemistry, or there was no time for a try. Each start is taken as it stands (each
  // hydrogen that gave way is simply gone), the bond is made all the same, and what must go for it is named: the marks of the stated
  // centers at the new bond or on its ring that came out turned over, and the sides of the new bond's ends drawn open.
  const rowOf = (i: number) => `center ${before.graph.elements[i]}${i + 1}`;
  const nearest = (list: readonly Float64Array[], brought: boolean) => list.map(start => ({ start, brought, apart: dist(start, a, b) })).sort((p, q) => p.apart - q.apart);
  const pool = [...nearest(plainStarts, false), ...nearest(madeStarts(), true)];
  const statedAtEnds = [...original.doubles].filter(id => !drawn0.opened.includes(id) && made.bonds.some(bond => bond.id === id &&
    (bondEnds.includes(made.atoms.findIndex(atom => atom.id === bond.fromAtomId)) || bondEnds.includes(made.atoms.findIndex(atom => atom.id === bond.toAtomId)))));
  /**
   * What drawing `drawing` (with the sides `open` drawn open besides) must lose for `start`: the marks of the stated centers that turned over,
   * or why the start can't be used (something far from the bond changes, a zinc). The rows of the ends and of the open sides are not asked.
   */
  const resort = (start: Float64Array, drawing: DropDrawing, open: readonly string[]): { gone: string[] } | string => {
    const runs = open.flatMap(id => {
      const bond = made.bonds.find(each => each.id === id)!;
      const [c, d] = [bond.fromAtomId, bond.toAtomId].map(atomId => made.atoms.findIndex(atom => atom.id === atomId));
      return doubleBondRuns(before.graph).filter(run => run.includes(c!) && run.includes(d!)).map(run => runRow(before.graph, run));
    });
    const why = drawing.free.check(start.slice(0, 3 * n)) ?? zincChange(after.graph, withoutPair(start), full, n, before.graph) ??
      sidesKept(start, new Set([...markAt.map(rowOf), ...runs]));
    if (why) return why;
    // A center's row is the one the partner makes, standing where the hydrogen was (`asBefore`).
    const now = sides(before.graph, asBefore(withoutPair(start)));
    const turned = markAt.filter(i => { const row = was.get(rowOf(i)); return row !== undefined && row !== "unreadable" && now.get(rowOf(i)) !== row; })
      .map(i => molecule.atoms[i]!.id).filter(id => original.centers.has(id));
    return { gone: drawing.candidates.filter(id => turned.includes(drawing.molecule.bonds.find(bond => bond.id === id)!.fromAtomId)) };
  };
  const lists = [[], ...(statedAtEnds.length > 1 ? statedAtEnds.map(id => [id]) : []), ...(statedAtEnds.length ? [statedAtEnds] : [])];
  const options: (typeof pool[number] & { loss: number; gone: string[]; drawing: DropDrawing })[] = [];
  let unfit = "";
  // The smallest loss (marks gone and sides opened) first, then the starts that are no made ones, then the nearest ends; where the marks
  // can't be made to agree with a shape (`dropMarks`), the next is tried. A list of sides is opened only when no smaller loss is left.
  for (const [k, open] of lists.entries()) {
    const drawing = open.length ? await dropDrawing(original, made, withoutPair(base), after.graph, [a, b], drawn => read(drawn), [...drawn0.opened, ...open], places, markAt) : drawn0;
    if ("status" in drawing) continue;
    for (const entry of pool) {
      const result = resort(entry.start, drawing, open);
      if (typeof result === "string") lastProblem = result;
      else options.push({ ...entry, loss: open.length + result.gone.length, ...result, drawing });
    }
    options.sort((p, q) => p.loss - q.loss || Number(p.brought) - Number(q.brought) || p.apart - q.apart);
    while (options.length && options[0]!.loss <= (lists[k + 1]?.length ?? Infinity)) {
      const option = options.shift()!;
      const done = await finish({ shape: withoutPair(option.start), energy: NaN, resting: false, note: "unsettled" }, option.drawing, option.gone);
      if (!("problem" in done)) return done;
      unfit = done.problem;
    }
  }
  return refused(unfit ? `the model doesn't match the new drawing: ${unfit}` : `no shape keeps the drawing's chemistry with the new bond${lastProblem ? ` (${lastProblem})` : ""}`);
}

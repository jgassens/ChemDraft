/**
 * An atom dropped on another: one single bond, made by the flat drawing's own function, one added hydrogen fewer on each
 * end that has one. The bond is always made, as the flat drawing makes it: only the atom itself, an atom that is gone, a
 * bond that is there already, a molecule the editor can't read and the rules for zinc refuse. One start shape is not
 * enough (most close hexane as a boat), so several are settled, each in a session of its own and with the same hydrogens
 * giving way, and the lowest UFF energy among the sound ones wins; where none is sound, a settled one with the right
 * chemistry is kept as strained, and where nothing settles (or the time ran out first), the start whose two ends are
 * nearest, unsettled (`DropNote`). The flat drawing keeps its long bond in this try-out: it is not laid out again.
 *
 * An end without a hydrogen to give (a quaternary carbon, a carbonyl, a fluorine, N+, O-) takes one bond more than its
 * element can have, as in the flat drawing, which badges it; the new bond starts where `fullAtomPlaces` says. A double
 * bond of the new ring that is trans in the model, where the ring has seven members or fewer, is turned cis in every start
 * (no such ring holds it, and RDKit reads no side for it there): where the drawing stated that side, the note says it is
 * gone. In a bigger ring a stated side is kept, always.
 *
 * Onto a zinc, or the zinc onto a donor: a zinc gives no hydrogen, and with the Dative Bond tool (`dative`) neither does
 * the donor, whichever of the two was dragged: the bond is an arrow from the donor to the zinc. A chelate ring is judged
 * by the zinc's own angles (`angleFloor`), and what a zinc may hold is asked of the zinc rules, of the drawing after it;
 * a zinc's bond is kept only with a sound shape, as before.
 */
import { isMetalSymbol, type MoleculeObject, type ReservedPartIds } from "@chemdraft/chem-core";
import { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { overfullAtoms } from "../fullAtoms";
import { hasZinc, MODELED_METALS } from "../zinc";
import {
  budget, drawingCheck, engineMolecule, engineShape, failure, messageOf, refused, split, stereoChange, whole,
  type Budget, type EditShape, type EditTools, type Refusal
} from "./editEngine";
import { drawingChange, type DrawingStereo } from "./drawingStereo";
import type { DropNote } from "./dropNote";
import { dropMarkCandidates, dropMarks, drawnDative, flatShape, neighborsOf, openedSides, withMarks } from "./editDrawing";
import { openingEngine, transRing } from "./editInput";
import { READING_LIMIT_MS } from "./editShape";
import {
  add, amideBonds, at, bondsAway, dihedral, dist, editGraph, fullAtomPlaces, newBondLength, orderOf, protectedAxis, ringThrough, sideOf, soundShape, sub,
  turnableBonds, turned, turnSearch, unit, type EditGraph, type Vec3
} from "./geometry";
import { checkedEdit, type DeclaredChange } from "./declaredChange";
import { editedAtomRefusal, typedLabel } from "./growCarbon";
import type { Referred } from "./exchange";
import { doubleBondRuns, ledgerChange, runRow, sides } from "./ledger";
import { newPartIds, withNewPartIds } from "./newPartIds";
import { joinPieces } from "./joinPieces";
import { piecesOf } from "./pieces";
import { shownSide } from "./setBondOrderShape";
import { lonePairDirection, NO_LONE_PAIR, zincChange, zincEditProblem } from "./zincEdit";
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
const FINAL_CHECK_MS = 20;
/** A new ring of this many atoms or fewer holds no trans double bond, and RDKit reads no side for one in it. */
const SMALL_RING = 7;

/** Hydrogen indices for the two drawn atom indices in the picture at release. */
export function nearestHydrogens(shape: EditShape, a: number, b: number): [number, number] | undefined {
  const own = (atom: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atom ? [h] : []);
  return own(a).flatMap(x => own(b).map(y => [x, y] as [number, number]))
    .sort((p, q) => dist(shape.hydrogens, ...p) - dist(shape.hydrogens, ...q))[0];
}

/** Of the drawn atoms `a` and `b`, those that give a hydrogen for a new bond between them: never a metal, and neither for a dative bond. */
const giversOf = (molecule: MoleculeObject, a: number, b: number, dative: boolean) =>
  dative ? [] : [a, b].filter(i => !isMetalSymbol(molecule.atoms[i]!.element));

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
    const limit = editedAtomRefusal(molecule, engine, i, true, dative, joins);
    if (limit) return limit;
    if (zincs.includes(i)) continue;
    // The donor: a bond to the zinc makes no other atom of it, so its own bonds are no reason.
    if (dative && engine.graph.elements[i] === "C") return NO_LONE_PAIR;
    if (!dative && !shape.hydrogenParents.includes(i)) return `${name} has no hydrogen to give for an ordinary bond to the zinc; the Dative Bond tool bonds it as it is`;
  }
  if (!hasZinc(molecule)) return undefined;
  // What a zinc may hold, of the drawing with the bond.
  const donor = zincs.length && zincs[0] === a ? toAtomId : fromAtomId;
  const metal = donor === fromAtomId ? toAtomId : fromAtomId;
  const [id] = newPartIds(molecule, "bond", 1);
  const problem = zincEditProblem(molecule, { ...molecule, bonds: [...molecule.bonds, { id: id!, fromAtomId: donor, toAtomId: metal, order: "single",
    ...(dative ? { display: { bondStyle: "dashed", dativeArrow: true } } : {}) }] });
  if (problem || zincs.length !== 1) return problem;
  // The zinc comes to the donor's lone pair, or where its hydrogen gives way.
  const [zinc, giver] = zincs[0] === a ? [a!, b!] : [b!, a!];
  const full = whole(shape);
  const given = dative ? undefined : givingHydrogens(molecule, shape, a!, b!)[0];
  const toward = given === undefined ? lonePairDirection(full, giver, engine.graph.neighbors[giver]!)
    : unit(sub(at(shape.hydrogens, given), at(full, giver)));
  return turnedOverRefusal(engine.graph, full, zinc, giver, toward);
}

/** The atoms an overfull atom of `after` names that `before` did not have overfull: the ends that took one bond too many. */
export const newlyOverfull = (before: MoleculeObject, after: MoleculeObject): string[] => {
  const was = overfullAtoms(before);
  return [...overfullAtoms(after).keys()].filter(id => !was.has(id));
};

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
  read: (drawing: MoleculeObject) => Promise<DrawingStereo>, also: readonly string[] = [], places?: ReadonlyMap<number, Vec3>): Promise<DropDrawing | Refusal> {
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
  const candidates = dropMarkCandidates(molecule, ends.map(i => ids[i]!), reading.centers, original.centers);
  const free = candidates.length ? await read(withMarks(molecule, new Set(candidates), new Set())) : reading;
  return { molecule, free, candidates, opened };
}

/** Where an end with no hydrogen to give takes the new bond, toward `partner`: of `fullAtomPlaces`, the one nearest that direction. */
const placeToward = (shape: Float64Array, end: number, neighbors: readonly number[], partner: Vec3): Vec3 => {
  const toward = unit(sub(partner, at(shape, end)));
  return fullAtomPlaces(shape, end, neighbors).reduce((best, place) => dotOf(place, toward) > dotOf(best, toward) ? place : best);
};
const dotOf = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];

export async function closeRing(input: CloseRingInput): Promise<CloseRingResult> {
  const { molecule, shape, fromAtomId, toAtomId, tools } = input;
  const time = budget(input.timeLimitMs, input.signal);
  // Each reading of the drawing has a clock of its own: no clock decides whether the bond is made.
  const reads = budget(READING_LIMIT_MS, input.signal);
  try {
    if (time.canceled) return refused(CANCELED);
    const dative = input.dative === true;
    const limit = ringPartnerRefusal(molecule, shape, fromAtomId, toAtomId, dative);
    if (limit) return refused(limit);
    const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
    const pieces = piecesOf(molecule);
    if (pieces.length > 1 && pieces.findIndex(piece => piece.has(fromAtomId)) !== pieces.findIndex(piece => piece.has(toAtomId))) {
      return await joinPieces(input, a, b, time);
    }
    return await closeOnce(input, a, b, time, reads);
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
  const declare = (more: Omit<NonNullable<DeclaredChange["dropped"]>, "full"> = {}): DeclaredChange => {
    const dropped = { ...(fullIds.length ? { full: fullIds } : {}), ...Object.fromEntries(Object.entries(more).filter(([, list]) => list?.length)) };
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
  const parents = keptHydrogens.map(h => shape.hydrogenParents[h]!);
  const after = engineMolecule(made, parents);
  const withoutPair = (s: Float64Array) => Float64Array.from([...s.slice(0, 3 * n), ...keptHydrogens.flatMap(h => at(s, n + h))]);
  // A settled shape in the old structure's atoms: each hydrogen that gave way stands toward the other end.
  const asBefore = (s: Float64Array) => {
    const out = full.slice();
    out.set(s.slice(0, 3 * n));
    keptHydrogens.forEach((h, k) => out.set(at(s, n + k), 3 * (n + h)));
    for (const [end, h] of lost) out.set(add(at(s, end), unit(sub(at(s, other(end)), at(s, end))), 1.09), 3 * h);
    return out;
  };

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
  const was = exempt.size ? sides(before.graph, full) : undefined;
  const sidesKept = (s: Float64Array) => was ? ledgerChange(was, sides(before.graph, s), exempt) : stereoChange(before, full, s);

  // Where each end's partner will stand: where its hydrogen gave way, or where a full end takes the bond.
  const places = metal ? undefined : new Map([a, b].map(end => [end, lost.has(end) ? at(base, lost.get(end)!)
    : add(at(base, end), placeToward(base, end, before.graph.neighbors[end]!, at(base, other(end))))] as const));
  const drawing = await dropDrawing(original, made, withoutPair(base), after.graph, [a, b], drawn => read(drawn), [], places);
  if ("status" in drawing) return drawing;
  const { free } = drawing;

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
  if (metal) {
    // A donor on a zinc: first the starts that stand as the zinc will (`zincDrop.ts`), each pulled there with the new bond.
    const [zinc, donorIndex] = metal === fromAtomId ? [a, b] : [b, a];
    const pull = async (start: Float64Array, target: Vec3) => {
      const limit = budget(time.left() / PULL_SHARE, input.signal);
      try {
        return asBefore(await pulled({ molecule: made, shape: split(withoutPair(start), n, parents), tools }, donorIndex, target, limit, free.check, true));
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
  let best: Choice | undefined, fallback: Choice | undefined, strained: Choice | undefined;
  let sound = 0;
  let lastProblem = "";
  let tried = 0;
  // The chemistry every kept shape keeps, and what a sound one is besides.
  const chemistryOf = (settled: Float64Array) => free.check(settled.slice(0, n * 3)) ?? zincChange(after.graph, settled, full, n, before.graph) ??
    sidesKept(asBefore(settled));
  const soundnessOf = (settled: Float64Array) => soundShape(after.graph, settled) ?? transRing(after.graph, settled);
  // How many times each start goes on from another's last right shape.
  const goneOn = new Map<Float64Array, number>();
  for (let k = 0; k < starts.length; k++) {
    const start = starts[k]!;
    if (time.canceled) return refused(CANCELED);
    const left = time.left();
    if (left < MIN_START_MS + FINAL_CHECK_MS) break;
    const share = tried === 0 ? left / 4 : left / (starts.length - tried);
    const limit = budget(Math.max(MIN_START_MS, Math.min(share, left - FINAL_CHECK_MS)), input.signal);
    tried += 1;
    let last: Float64Array | undefined;
    try {
      const settled = await engineShape(tools, after, withoutPair(start), limit, true, undefined, metal ? frame => { last = frame; } : undefined, a);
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
      if (last && times <= MAX_GOES_ON && !time.canceled && !chemistryOf(last) && !soundnessOf(last)) {
        const next = asBefore(last);
        goneOn.set(next, times);
        starts.splice(k + 1, 0, next);
      }
    } finally {
      limit.end();
    }
  }
  if (time.canceled) return refused(CANCELED);
  const because = lastProblem ? ` (${lastProblem})` : "";
  let kept: Choice & { note?: DropNote["shape"] } | undefined = best ?? fallback ?? (metal ? undefined : strained && { ...strained, note: "strained" as const });
  if (!kept && metal) return refused(`no sound shape came out for the zinc with this partner${because}`);
  if (!kept) {
    // Nothing settled with the right chemistry, or no time for a try: the start whose ends are nearest, as it stands. A start
    // made by turning about single bonds keeps every side; each hydrogen that gave way is simply gone.
    const ranked = plainStarts.map(start => ({ start, apart: dist(start, a, b) })).sort((p, q) => p.apart - q.apart);
    const right = ranked.find(({ start }) => !(free.check(start.slice(0, 3 * n)) ?? zincChange(after.graph, withoutPair(start), full, n, before.graph) ??
      sidesKept(start)));
    if (!right) return refused(`no shape keeps the drawing's chemistry with the new bond${because}`);
    kept = { shape: withoutPair(right.start), energy: NaN, resting: false, note: "unsettled" };
  }
  const shapeNote = kept.note;

  // The marks that may change say what the shape kept shows.
  let final = drawing.molecule;
  let marks = { gone: [] as string[], turned: [] as string[] };
  if (drawing.candidates.length) {
    const marked = await dropMarks(drawing.molecule, drawing.candidates, kept.shape.slice(0, 3 * n), drawn => read(drawn));
    if (marked.problem) return refused(`the model doesn't match the new drawing: ${marked.problem}`);
    final = marked.molecule;
    marks = { gone: marked.gone, turned: marked.turned };
  }
  const declared = declare({ marksGone: marks.gone, marksTurned: marks.turned, opened: drawing.opened });
  const fault = checkedEdit(molecule, final, declared);
  if (fault) return refused(fault);
  const note = dropNote({
    shape: shapeNote, overfull: newlyOverfull(molecule, final), sidesGone, opened: drawing.opened, marks: [...marks.gone, ...marks.turned]
  });
  return {
    status: "closed", molecule: final, shape: split(kept.shape, n, parents), resting: kept.resting, energy: kept.energy, tried, sound, ringSize,
    declared, gone: given, settleOn: shapeNote !== "unsettled" && !kept.resting && piecesOf(final).length === 1, ...(note ? { note } : {})
  };
}

/**
 * An atom dropped on another: one single bond, made by the flat drawing's own function, one added hydrogen fewer
 * on each end. One start shape is not enough (most close hexane as a boat), so several are settled, each in a
 * session of its own and with the same two hydrogens giving way, and the lowest UFF energy among the sound ones
 * wins. The flat drawing keeps its long bond in this try-out: it is not laid out again.
 *
 * Onto a zinc, or the zinc onto a donor: a zinc gives no hydrogen, and with the Dative Bond tool (`dative`) neither does
 * the donor, whichever of the two was dragged: the bond is an arrow from the donor to the zinc. A chelate ring is judged
 * by the zinc's own angles (`angleFloor`), and what a zinc may hold is asked of the zinc rules, of the drawing after it.
 */
import { isMetalSymbol, type MoleculeObject, type ReservedPartIds } from "@chemdraft/chem-core";
import { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { hasZinc, MODELED_METALS } from "../zinc";
import {
  budget, checkTime, drawingCheck, engineMolecule, engineShape, failure, messageOf, refused, split, stereoChange, whole,
  type EditShape, type EditTools, type Refusal
} from "./editEngine";
import { drawingChange } from "./drawingStereo";
import { drawnDative } from "./editDrawing";
import { newAxis, openingEngine, transRing } from "./editInput";
import {
  add, at, bondsAway, dihedral, dist, editBondLength, editGraph, orderOf, ringThrough, sideOf, soundShape, sub, turnableBonds, turned, turnSearch, unit,
  type Vec3
} from "./geometry";
import { checkedEdit, type DeclaredChange } from "./declaredChange";
import { editedAtomRefusal } from "./growCarbon";
import type { Referred } from "./exchange";
import { newPartIds, withNewPartIds } from "./newPartIds";
import { joinPieces } from "./joinPieces";
import { piecesOf } from "./pieces";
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
   * The added hydrogens that give way, one on each atom that gives one, as shown at release: two for an ordinary ring, the
   * donor's for an ordinary bond to the zinc, none for a dative one (`givingHydrogens`).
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
  /** For a join only. Whether a repeat-unit bracket holds any of these atoms, which would be left behind where they were (`bracketsHold`). */
  bracketed?: (atoms: ReadonlySet<string>) => boolean;
  /** For a join only. Something else in the document refers to one of these atoms or bonds: two equal groups are not exchanged there. */
  referred?: Referred;
}

export type CloseRingResult =
  | {
    status: "closed"; molecule: MoleculeObject; shape: EditShape; energy: number; resting: boolean; tried: number; sound: number; ringSize: number;
    /** What changed, for the final check (`declaredChange`), and the added hydrogens of the input's shape that gave way. */
    declared: DeclaredChange; gone: readonly number[];
  }
  | {
    status: "joined"; molecule: MoleculeObject; shape: EditShape; resting: boolean; declared: DeclaredChange; gone: readonly number[]; reason?: undefined;
    /** The drawing joined from, when not the input's: two equal groups exchanged in their flat places (`exchange.ts`). */
    from?: MoleculeObject;
  }
  | Refusal;

const MAX_STARTS = 16;
/** Each pull of a donor onto a zinc's place may take this share of the time left. */
const PULL_SHARE = 8;
/** A start the engine stopped short in goes on from its last right shape this many times over, at most. */
const MAX_GOES_ON = 2;
const MIN_START_MS = 40;
const FINAL_CHECK_MS = 20;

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
 * The hydrogens that give way for a new bond between the drawn atoms `a` and `b`, in the picture at release: the two
 * nearest each other for an ordinary ring, the donor's nearest the zinc for an ordinary bond to it, none for a dative
 * one. Undefined where an atom that has to give one has none.
 */
export function givingHydrogens(molecule: MoleculeObject, shape: EditShape, a: number, b: number, dative = false): readonly number[] | undefined {
  const giving = giversOf(molecule, a, b, dative);
  if (giving.length !== 1) return giving.length ? nearestHydrogens(shape, a, b) : [];
  const [donor, metal] = giving[0] === a ? [a, b] : [b, a];
  const own = shape.hydrogenParents.flatMap((parent, h) => parent === donor ? [h] : []);
  const near = (h: number) => Math.hypot(...sub(at(shape.hydrogens, h), at(shape.drawn, metal)));
  return own.length ? [own.reduce((best, h) => near(h) < near(best) ? h : best)] : undefined;
}

/**
 * Why `fromAtomId` can't be bonded to `toAtomId` in this try-out, or undefined; the snap asks it once per atom at the
 * press. `dative`: by the Dative Bond tool, from the donor to the zinc.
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
    // A bond to the zinc leaves both atoms' charges as they are.
    const limit = editedAtomRefusal(molecule, engine, i, zincs.length > 0, dative, joins);
    if (limit) return limit;
    if (zincs.includes(i)) continue;
    if (zincs.length) {
      // The donor: a bond to the zinc makes no other atom of it, so its own bonds are no reason.
      if (dative && engine.graph.elements[i] === "C") return NO_LONE_PAIR;
      if (!dative && !shape.hydrogenParents.includes(i)) return `${name} has no hydrogen to give for an ordinary bond to the zinc; the Dative Bond tool bonds it as it is`;
      continue;
    }
    if (!shape.hydrogenParents.includes(i)) return `${name} has no free place for a bond`;
    const orders = engine.graph.bonds.filter(bond => bond.a === i || bond.b === i).map(bond => bond.order);
    if (orders.includes("triple") || orders.filter(order => order === "double").length > 1) return `${name} is not an sp3 or sp2 atom`;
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
  const given = dative ? undefined : givingHydrogens(molecule, shape, a!, b!)?.[0];
  const toward = given === undefined ? lonePairDirection(full, giver, engine.graph.neighbors[giver]!)
    : unit(sub(at(shape.hydrogens, given), at(full, giver)));
  return turnedOverRefusal(engine.graph, full, zinc, giver, toward);
}

export async function closeRing(input: CloseRingInput): Promise<CloseRingResult> {
  const { molecule, shape, fromAtomId, toAtomId, tools } = input;
  const time = budget(input.timeLimitMs, input.signal);
  try {
    checkTime(time);
    const dative = input.dative === true;
    const limit = ringPartnerRefusal(molecule, shape, fromAtomId, toAtomId, dative);
    if (limit) return refused(limit);
    const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
    const pieces = piecesOf(molecule);
    if (pieces.length > 1 && pieces.findIndex(piece => piece.has(fromAtomId)) !== pieces.findIndex(piece => piece.has(toAtomId))) {
      return await joinPieces(input, a, b, time);
    }
    const original = await drawingCheck(tools, molecule, time, shape);
    const n = molecule.atoms.length;
    const full = whole(shape);
    const giving = giversOf(molecule, a, b, dative);
    const given = input.hydrogens;
    if (given.length !== giving.length || given.some((h, k) => shape.hydrogenParents[h] !== giving[k])) {
      return refused("those hydrogens are not on the atoms that give one");
    }
    // Each end that gives a hydrogen, with that hydrogen's engine index.
    const lost = new Map(giving.map((end, k) => [end, n + given[k]!]));
    const other = (end: number) => end === a ? b : a;
    const metal = isMetalSymbol(molecule.atoms[a]!.element) ? fromAtomId : isMetalSymbol(molecule.atoms[b]!.element) ? toAtomId : undefined;
    const donor = metal === fromAtomId ? toAtomId : fromAtomId;

    const document = createPhase4Document();
    const [from, to] = [molecule.atoms[a]!, molecule.atoms[b]!];
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const target = { kind: "atom", atomId: fromAtomId, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
    const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] }, target,
      { newAtomPoint: { x: to.x, y: to.y }, targetAtomId: toAtomId, direction: { x: (to.x - from.x) / length, y: (to.y - from.y) / length } });
    const made = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
    if (done.refusal || !made) return refused(`the flat drawing refused the bond${done.refusal ? ` (${done.refusal})` : ""}`);
    const bonded = withNewPartIds(molecule, made, input.reserved);
    const newBond = bonded.bonds.find(bond => !molecule.bonds.some(old => old.id === bond.id));
    const closed = dative && newBond ? drawnDative(bonded, newBond.id, donor) : bonded;
    if (!closed) return refused("the flat drawing refused the dative bond");
    const declared: DeclaredChange = dative
      ? { addedCarbons: [], addedBonds: [[donor, metal!]], addedDative: true }
      : { addedCarbons: [], addedBonds: [[fromAtomId, toAtomId]] };
    const problem = checkedEdit(molecule, closed, declared);
    if (problem) return refused(problem);

    const reading = await drawingCheck(tools, closed, time);
    // A wedge elsewhere that states a side only now must state the model's: no start could turn that atom over.
    const stated = reading.check(shape.drawn);
    const change = drawingChange(original, reading) ??
      (stated?.startsWith("the stereocenter") ? `the model doesn't match the new drawing: ${stated}` : undefined);
    if (change) return refused(change);
    const before = engineMolecule(molecule, shape.hydrogenParents);
    const gone = new Set(lost.values());
    const keptHydrogens = shape.hydrogenParents.flatMap((_, h) => gone.has(n + h) ? [] : [h]);
    const parents = keptHydrogens.map(h => shape.hydrogenParents[h]!);
    const after = engineMolecule(closed, parents);
    const axis = newAxis(before.graph, after.graph);
    if (axis) return refused(axis);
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
    const onPath = (i: number) => away[i]! + awayB[i]! === away[b];
    const pathBonds = turnableBonds(before.graph).filter(bond => onPath(bond.axis[0]) && onPath(bond.axis[1]));
    const ringed = editGraph(before.graph.elements, [...before.graph.bonds, { a, b, order: "single" }]);
    const reach = editBondLength(before.graph.elements[a]!, before.graph.elements[b]!, "single");
    if (!reach) return refused("the new bond has no known length");
    const toward = turnSearch(ringed, full, pathBonds, s => Math.max(reach, dist(s, a, b)), gone, performance.now() + time.left() / 4);

    // Point the selected hydrogen at the partner by rotating its end about the last chain bond.
    const face = (s: Float64Array, end: number, h: number, partner: number) => {
      const next = before.graph.neighbors[end]!.find(onPath)!;
      if (orderOf(before.graph, end, next) !== "single" || ringThrough(before.graph, end, next).length ||
        before.graph.neighbors[end]!.length !== 4) return s;
      const moving = sideOf(before.graph, end, next);
      return turned(s, { axis: [next, end], moving }, dihedral(s, h, next, end, partner));
    };
    const aim = (s: Float64Array) => [...lost].reduce((shape, [end, h]) => face(shape, end, h, other(end)), s);
    let first = aim(toward);
    // Aim an unturnable end on the current shape.
    for (const [end, gave] of lost) {
      const partner = other(end);
      const next = before.graph.neighbors[end]!.find(onPath)!;
      if (orderOf(before.graph, end, next) === "single" && !ringThrough(before.graph, end, next).length &&
          before.graph.neighbors[end]!.length === 4) continue;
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
    if (first !== full) starts.push(full);
    if (metal) {
      // A donor on a zinc: first the starts that stand as the zinc will (`zincDrop.ts`), each pulled there with the new bond.
      const [zinc, donor] = metal === fromAtomId ? [a, b] : [b, a];
      const pull = async (start: Float64Array, target: Vec3) => {
        const limit = budget(time.left() / PULL_SHARE, input.signal);
        try {
          return asBefore(await pulled({ molecule: closed, shape: split(withoutPair(start), n, parents), tools }, donor, target, limit, reading.check, true));
        } catch {
          // The new bond can't open from here (an angle too small in a small ring): pulled without it.
          return await pulled({ molecule, shape: split(start, n, shape.hydrogenParents), tools }, donor, target, limit, original.check, true);
        } finally {
          limit.end();
        }
      };
      const deadline = performance.now() + time.left() / 4;
      starts.unshift(...await zincDropStarts({ before: before.graph, ringed, full, donor, zinc, reach, bonds: pathBonds, ignore: gone, deadline }, pull));
    }

    type Choice = { shape: Float64Array; energy: number };
    let best: Choice | undefined, fallback: Choice | undefined;
    let sound = 0;
    let lastProblem = "";
    let tried = 0;
    // The checks every kept shape passes.
    const problemOf = (settled: Float64Array) => reading.check(settled.slice(0, n * 3)) ?? soundShape(after.graph, settled) ??
      zincChange(after.graph, settled, full, n, before.graph) ??
      transRing(after.graph, settled) ??
      stereoChange(before, full, asBefore(settled));
    // How many times each start goes on from another's last right shape.
    const goneOn = new Map<Float64Array, number>();
    for (let k = 0; k < starts.length; k++) {
      const start = starts[k]!;
      if (time.canceled) return refused("the edit was canceled");
      const left = time.left();
      if (left < MIN_START_MS + FINAL_CHECK_MS) break;
      const share = tried === 0 ? left / 4 : left / (starts.length - tried);
      const limit = budget(Math.max(MIN_START_MS, Math.min(share, left - FINAL_CHECK_MS)), input.signal);
      tried += 1;
      let last: Float64Array | undefined;
      try {
        const settled = await engineShape(tools, after, withoutPair(start), limit, true, undefined, metal ? frame => { last = frame; } : undefined, a);
        const problem = problemOf(settled.shape);
        if (problem) { lastProblem = problem; continue; }
        sound += 1;
        if (!settled.resting || settled.stopReason === "iteration-limit") {
          fallback ??= settled;
        } else if (!best || settled.energy < best.energy) best = settled;
      } catch (error) {
        lastProblem = failure(limit, error);
        // The engine stopped short of the zinc's settled shape where the arrangement it holds from the start ends: the
        // last right shape is a start of its own, whose arrangement it reads anew.
        const times = (goneOn.get(start) ?? 0) + 1;
        if (last && times <= MAX_GOES_ON && !time.canceled && !problemOf(last)) {
          const next = asBefore(last);
          goneOn.set(next, times);
          starts.splice(k + 1, 0, next);
        }
      } finally {
        limit.end();
      }
    }
    if (time.canceled) return refused("the edit was canceled");
    if (!tried) return refused("no ring was found in time");
    const winner = best ?? fallback;
    const because = lastProblem ? ` (${lastProblem})` : "";
    if (!winner && metal) return refused(`no sound shape came out for the zinc with this partner${because}`);
    if (!winner) return refused(`no sound ring came out; bring the two ends closer first${because}`);
    return {
      status: "closed", molecule: closed, shape: split(winner.shape, n, parents), resting: !!best, energy: winner.energy, tried, sound, ringSize: away[b]! + 1,
      declared, gone: given
    };
  } catch (error) {
    return refused(failure(time, error));
  } finally {
    time.end();
  }
}

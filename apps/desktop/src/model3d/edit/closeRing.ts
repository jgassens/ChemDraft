/**
 * An atom dropped on another: one single bond, made by the flat drawing's own function, one added hydrogen fewer
 * on each end. One start shape is not enough (most close hexane as a boat), so several are settled, each in a
 * session of its own and with the same two hydrogens giving way, and the lowest UFF energy among the sound ones
 * wins. The flat drawing keeps its long bond in this try-out: it is not laid out again.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import {
  budget, checkTime, drawingCheck, engineMolecule, engineShape, failure, messageOf, refused, split, stereoChange, whole, type EditShape, type EditTools, type Refusal
} from "./editEngine";
import { drawingChange } from "./drawingStereo";
import { newAxis, openingEngine, transRing } from "./editInput";
import { add, at, bondLength, bondsAway, dihedral, dist, editGraph, orderOf, ringThrough, sideOf, soundShape, sub, turnableBonds, turned, turnSearch, unit } from "./geometry";
import { checkedEdit } from "./declaredChange";
import { editedAtomRefusal } from "./growCarbon";
import { withNewPartIds } from "./newPartIds";
import { zincChange } from "./zincEdit";

export interface CloseRingInput {
  molecule: MoleculeObject;
  shape: EditShape;
  /** The atom held, and the one it was dropped on. */
  fromAtomId: string;
  toAtomId: string;
  /** The two added hydrogens that give way, one on each, as shown at release. */
  hydrogens: readonly [number, number];
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
}

export type CloseRingResult =
  | { status: "closed"; molecule: MoleculeObject; shape: EditShape; energy: number; resting: boolean; tried: number; sound: number; ringSize: number }
  | Refusal;

const MAX_STARTS = 16;
const MIN_START_MS = 40;
const FINAL_CHECK_MS = 20;

/** Hydrogen indices for the two drawn atom indices in the picture at release. */
export function nearestHydrogens(shape: EditShape, a: number, b: number): [number, number] | undefined {
  const own = (atom: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atom ? [h] : []);
  return own(a).flatMap(x => own(b).map(y => [x, y] as [number, number]))
    .sort((p, q) => dist(shape.hydrogens, ...p) - dist(shape.hydrogens, ...q))[0];
}

/** Why `fromAtomId` can't be bonded to `toAtomId` in this try-out, or undefined; the snap asks it once per atom at the press. */
export function ringPartnerRefusal(molecule: MoleculeObject, shape: EditShape, fromAtomId: string, toAtomId: string): string | undefined {
  let engine;
  try { engine = openingEngine(molecule, shape, true); } catch (error) { return messageOf(error); }
  const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id));
  if (a! < 0 || b! < 0) return "the atom is not in this molecule";
  if (a === b) return "an atom can't bond to itself";
  if (molecule.bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [fromAtomId, toAtomId].sort().join())) {
    return "the two atoms are bonded already";
  }
  for (const i of [a!, b!]) {
    const name = `${molecule.atoms[i]!.element}${i + 1}`;
    const limit = editedAtomRefusal(molecule, engine, i);
    if (limit) return limit;
    if (!shape.hydrogenParents.includes(i)) return `${name} has no free place for a bond`;
    const orders = engine.graph.bonds.filter(bond => bond.a === i || bond.b === i).map(bond => bond.order);
    if (orders.includes("triple") || orders.filter(order => order === "double").length > 1) return `${name} is not an sp3 or sp2 atom`;
  }
  return undefined;
}

export async function closeRing(input: CloseRingInput): Promise<CloseRingResult> {
  const { molecule, shape, fromAtomId, toAtomId, tools } = input;
  const time = budget(input.timeLimitMs, input.signal);
  try {
    checkTime(time);
    const limit = ringPartnerRefusal(molecule, shape, fromAtomId, toAtomId);
    if (limit) return refused(limit);
    const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
    const original = await drawingCheck(tools, molecule, time, shape);
    const n = molecule.atoms.length;
    const full = whole(shape);
    const [x, y] = input.hydrogens;
    if (shape.hydrogenParents[x] !== a || shape.hydrogenParents[y] !== b) return refused("those hydrogens are not on the two atoms");
    const ha = n + x, hb = n + y;

    const document = createPhase4Document();
    const [from, to] = [molecule.atoms[a]!, molecule.atoms[b]!];
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const target = { kind: "atom", atomId: fromAtomId, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
    const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] }, target,
      { newAtomPoint: { x: to.x, y: to.y }, targetAtomId: toAtomId, direction: { x: (to.x - from.x) / length, y: (to.y - from.y) / length } });
    const made = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
    if (done.refusal || !made) return refused(`the flat drawing refused the bond${done.refusal ? ` (${done.refusal})` : ""}`);
    const closed = withNewPartIds(molecule, made);
    const declared = checkedEdit(molecule, closed, { addedCarbons: [], addedBonds: [[fromAtomId, toAtomId]] });
    if (declared) return refused(declared);

    const reading = await drawingCheck(tools, closed, time);
    // A wedge elsewhere that states a side only now must state the model's: no start could turn that atom over.
    const stated = reading.check(shape.drawn);
    const change = drawingChange(original, reading) ??
      (stated?.startsWith("the stereocenter") ? `the model doesn't match the new drawing: ${stated}` : undefined);
    if (change) return refused(change);
    const before = engineMolecule(molecule, shape.hydrogenParents);
    const keptHydrogens = shape.hydrogenParents.flatMap((_, h) => n + h === ha || n + h === hb ? [] : [h]);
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
      out.set(add(at(s, a), unit(sub(at(s, b), at(s, a))), 1.09), 3 * ha);
      out.set(add(at(s, b), unit(sub(at(s, a), at(s, b))), 1.09), 3 * hb);
      return out;
    };

    const [away, awayB] = [bondsAway(before.graph, a), bondsAway(before.graph, b)];
    const onPath = (i: number) => away[i]! + awayB[i]! === away[b];
    const pathBonds = turnableBonds(before.graph).filter(bond => onPath(bond.axis[0]) && onPath(bond.axis[1]));
    const ringed = editGraph(before.graph.elements, [...before.graph.bonds, { a, b, order: "single" }]);
    const reach = bondLength(before.graph.elements[a]!, before.graph.elements[b]!, "single");
    if (!reach) return refused("the new bond has no known length");
    const toward = turnSearch(ringed, full, pathBonds, s => Math.max(reach, dist(s, a, b)), new Set([ha, hb]), performance.now() + time.left() / 4);

    // Point the selected hydrogen at the partner by rotating its end about the last chain bond.
    const face = (s: Float64Array, end: number, h: number, partner: number) => {
      const next = before.graph.neighbors[end]!.find(onPath)!;
      if (orderOf(before.graph, end, next) !== "single" || ringThrough(before.graph, end, next).length ||
        before.graph.neighbors[end]!.length !== 4) return s;
      const moving = sideOf(before.graph, end, next);
      return turned(s, { axis: [next, end], moving }, dihedral(s, h, next, end, partner));
    };
    const aim = (s: Float64Array) => face(face(s, a, ha, b), b, hb, a);
    let first = aim(toward);
    // Aim an unturnable end on the current shape.
    for (const [end, partner, lost] of [[a, b, ha], [b, a, hb]] as const) {
      const next = before.graph.neighbors[end]!.find(onPath)!;
      if (orderOf(before.graph, end, next) === "single" && !ringThrough(before.graph, end, next).length &&
          before.graph.neighbors[end]!.length === 4) continue;
      const near = before.graph.neighbors[end]!.filter(i => i !== lost);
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

    type Choice = { shape: Float64Array; energy: number };
    let best: Choice | undefined, fallback: Choice | undefined;
    let sound = 0;
    let lastProblem = "";
    let tried = 0;
    for (const start of starts) {
      if (time.canceled) return refused("the edit was canceled");
      const left = time.left();
      if (left < MIN_START_MS + FINAL_CHECK_MS) break;
      const share = tried === 0 ? left / 4 : left / (starts.length - tried);
      const limit = budget(Math.max(MIN_START_MS, Math.min(share, left - FINAL_CHECK_MS)), input.signal);
      tried += 1;
      try {
        const settled = await engineShape(tools, after, withoutPair(start), limit, true);
        const problem = reading.check(settled.shape.slice(0, n * 3)) ?? soundShape(after.graph, settled.shape) ??
          zincChange(after.graph, settled.shape, full, n) ??
          transRing(after.graph, settled.shape) ??
          stereoChange(before, full, asBefore(settled.shape));
        if (problem) { lastProblem = problem; continue; }
        sound += 1;
        if (!settled.resting || settled.stopReason === "iteration-limit") {
          fallback ??= settled;
        } else if (!best || settled.energy < best.energy) best = settled;
      } catch (error) {
        lastProblem = failure(limit, error);
      } finally {
        limit.end();
      }
    }
    if (time.canceled) return refused("the edit was canceled");
    if (!tried) return refused("no ring was found in time");
    const winner = best ?? fallback;
    if (!winner) return refused(`no sound ring came out; bring the two ends closer first${lastProblem ? ` (${lastProblem})` : ""}`);
    return {
      status: "closed", molecule: closed, shape: split(winner.shape, n, parents), resting: !!best, energy: winner.energy, tried, sound, ringSize: away[b]! + 1
    };
  } catch (error) {
    return refused(failure(time, error));
  } finally {
    time.end();
  }
}

/**
 * An atom dropped on another: one single bond, made by the flat drawing's own function, one added hydrogen fewer
 * on each end. One start shape is not enough (most close hexane as a boat), so several are settled, each in a
 * session of its own and with the same two hydrogens giving way, and the lowest UFF energy among the sound ones
 * wins. The flat drawing keeps its long bond in this try-out: it is not laid out again.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import {
  budget, engineMolecule, engineShape, messageOf, refused, split, stereoChange, whole, type EditShape, type EditTools, type Refusal
} from "./editEngine";
import { add, amideSides, at, bondLength, bondsAway, dist, editGraph, smallRings, soundShape, sub, turnableBonds, turned, turnSearch, unit } from "./geometry";
import { checkedEdit, editedAtomRefusal } from "./growCarbon";

export interface CloseRingInput {
  molecule: MoleculeObject;
  shape: EditShape;
  /** The atom held, and the one it was dropped on. */
  fromAtomId: string;
  toAtomId: string;
  /** The two added hydrogens that give way, one on each; the pair nearest each other by default. */
  hydrogens?: readonly [number, number];
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
}

export type CloseRingResult =
  | { status: "closed"; molecule: MoleculeObject; shape: EditShape; energy: number; tried: number; sound: number; ringSize: number }
  | Refusal;

const TURN_DEGREES = 60;

/** Why `fromAtomId` can't be bonded to `toAtomId` in this try-out, or undefined; the snap asks it once per atom at the press. */
export function ringPartnerRefusal(molecule: MoleculeObject, shape: EditShape, fromAtomId: string, toAtomId: string): string | undefined {
  const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id));
  if (a! < 0 || b! < 0) return "the atom is not in this molecule";
  if (a === b) return "an atom can't bond to itself";
  if (molecule.bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [fromAtomId, toAtomId].sort().join())) {
    return "the two atoms are bonded already";
  }
  const engine = engineMolecule(molecule, shape.hydrogenParents);
  for (const i of [a!, b!]) {
    const name = `${molecule.atoms[i]!.element}${i + 1}`;
    const limit = editedAtomRefusal(molecule, engine, i);
    if (limit) return limit;
    if (!shape.hydrogenParents.includes(i)) return `${name} has no free place for a bond`;
    const orders = engine.graph.bonds.filter(bond => bond.a === i || bond.b === i).map(bond => bond.order);
    if (orders.includes("triple") || orders.filter(order => order === "double").length > 1) return `${name} is not an sp3 or sp2 atom`;
  }
  if (!Number.isFinite(bondsAway(engine.graph, a!)[b!])) return "joining two pieces isn't in this version yet";
  return undefined;
}

export async function closeRing(input: CloseRingInput): Promise<CloseRingResult> {
  const { molecule, shape, fromAtomId, toAtomId, tools } = input;
  const time = budget(input.timeLimitMs, input.signal);
  try {
    const limit = ringPartnerRefusal(molecule, shape, fromAtomId, toAtomId);
    if (limit) return refused(limit);
    const [a, b] = [fromAtomId, toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
    const n = molecule.atoms.length;
    const full = whole(shape);
    const own = (atom: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atom ? [n + h] : []);
    const [ha, hb] = input.hydrogens?.map(h => n + h) ?? own(a).flatMap(x => own(b).map(y => [x, y] as const))
      .sort((p, q) => dist(full, ...p) - dist(full, ...q))[0]!;
    if (shape.hydrogenParents[ha - n] !== a || shape.hydrogenParents[hb - n] !== b) return refused("those hydrogens are not on the two atoms");

    const document = createPhase4Document();
    const [from, to] = [molecule.atoms[a]!, molecule.atoms[b]!];
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const target = { kind: "atom", atomId: fromAtomId, distanceToPointer: 0, objectId: molecule.id } as NativeMoleculeDeleteTarget;
    const done = nativeSingleBondHotkeyAtAtomTarget({ ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] }, target,
      { newAtomPoint: { x: to.x, y: to.y }, targetAtomId: toAtomId, direction: { x: (to.x - from.x) / length, y: (to.y - from.y) / length } });
    const closed = done.document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject | undefined;
    if (done.refusal || !closed) return refused(`the flat drawing refused the bond${done.refusal ? ` (${done.refusal})` : ""}`);
    const declared = checkedEdit(molecule, closed, { addedCarbons: [], addedBonds: [[fromAtomId, toAtomId]] });
    if (declared) return refused(declared);

    const before = engineMolecule(molecule, shape.hydrogenParents);
    const keptHydrogens = shape.hydrogenParents.flatMap((_, h) => n + h === ha || n + h === hb ? [] : [h]);
    const parents = keptHydrogens.map(h => shape.hydrogenParents[h]!);
    const after = engineMolecule(closed, parents);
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
    const amides = amideSides(before.graph, full).join();

    // Start shapes: as it is, the ends turned toward each other, and from there each bond along the ring turned both ways.
    const rings = smallRings(before.graph);
    const [away, awayB] = [bondsAway(before.graph, a), bondsAway(before.graph, b)];
    const onPath = (i: number) => away[i]! + awayB[i]! === away[b];
    const pathBonds = turnableBonds(before.graph, rings).filter(bond => onPath(bond.axis[0]) && onPath(bond.axis[1]));
    const ringed = editGraph(before.graph.elements, [...before.graph.bonds, { a, b, order: "single" }]);
    const reach = bondLength(before.graph.elements[a]!, before.graph.elements[b]!, "single") ?? 1.5;
    const toward = turnSearch(ringed, full, pathBonds, s => Math.max(reach, dist(s, a, b)), new Set([ha, hb]));
    const radians = (TURN_DEGREES * Math.PI) / 180;
    const starts = [...(toward === full ? [] : [toward]), ...pathBonds.flatMap(bond => [turned(toward, bond, radians), turned(toward, bond, -radians)]), full];

    let best: { shape: Float64Array; energy: number } | undefined;
    let sound = 0;
    let lastProblem = "";
    let tried = 0;
    for (const start of starts) {
      if (time.left() <= 0) break;
      tried += 1;
      try {
        const settled = await engineShape(tools, after, withoutPair(start), time, true);
        const problem = soundShape(after.graph, settled.shape) ?? stereoChange(tools, before, full, asBefore(settled.shape)) ??
          (amideSides(before.graph, asBefore(settled.shape)).join() === amides ? undefined : "an amide bond would turn");
        if (problem) { lastProblem = problem; continue; }
        sound += 1;
        if (!best || settled.energy < best.energy) best = { shape: settled.shape, energy: settled.energy };
      } catch (error) {
        lastProblem = time.signal.aborted ? "no answer in time" : messageOf(error);
      }
    }
    if (input.signal?.aborted) return refused("the edit was canceled");
    if (!best) return refused(`no sound ring came out; bring the two ends closer first${lastProblem ? ` (${lastProblem})` : ""}`);
    return {
      status: "closed", molecule: closed, shape: split(best.shape, n, parents), energy: best.energy, tried, sound, ringSize: away[b]! + 1
    };
  } catch (error) {
    return refused(messageOf(error));
  } finally {
    time.end();
  }
}

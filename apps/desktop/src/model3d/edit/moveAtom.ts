/**
 * An atom held and let go at a point: two shapes are settled off screen, each in a session of its own, and the
 * rule of the plan (5.10) picks one. *Turned*: single bonds outside rings turned toward the point, plain geometry,
 * then settled. *Pulled*: today's pull on a straight line to the point in a fixed number of steps. The structure
 * never changes; only the shape does.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { openAtomPull } from "../../atomPull/atomPullController";
import { openingEngine } from "./editInput";
import { budget, checkTime, drawingCheck, engineShape, failure, split, stereoChange, whole, type Budget, type EditShape, type EditTools } from "./editEngine";
import { at, bondsAway, norm, soundShape, sub, turnableBonds, turnSearch, type Vec3 } from "./geometry";
import { noCenterRows } from "./ledger";
import { movePiece, piecesOf } from "./pieces";
import { zincChange } from "./zincEdit";

/** How far the far half of the molecule may move for a shape to count as leaving the rest where it was. */
export const REST_LIMIT_ANGSTROM = 0.5;
/** A shape must bring the atom at least this much nearer to count as nearer. */
const NEARER_ANGSTROM = 0.05;
const PULL_STEPS = 6;
/** Asks at the release point after the last step, as a resting pointer does, while the atom catches up. */
const PULL_REST = 4;

export type MoveCandidateName = "turned" | "pulled";
export interface MoveCandidate { name: MoveCandidateName; ms: number; distance?: number; restMoved?: number; refusal?: string; resting?: boolean; shape?: EditShape }

export interface MoveAtomInput {
  molecule: MoleculeObject;
  /** The shape before the press. */
  shape: EditShape;
  atomId: string;
  /** Where it was let go, in the model's coordinates (Angstrom). */
  release: Vec3;
  tools: EditTools;
  signal?: AbortSignal;
  timeLimitMs?: number;
  /** For measuring other limits; `REST_LIMIT_ANGSTROM` otherwise. */
  restLimit?: number;
}

export type MoveAtomResult =
  | { status: "moved"; winner: MoveCandidateName; resting: boolean; shape: EditShape; startDistance: number; candidates: MoveCandidate[] }
  | { status: "back"; reason: string; startDistance: number; candidates: MoveCandidate[] };

/** Include the whole shell at the cutoff, even when only one of its atoms would fill the half. */
export function farHalf(away: readonly number[]): number[] {
  const boundary = [...away].sort((a, b) => b - a)[Math.max(1, Math.floor(away.length / 2)) - 1]!;
  return away.flatMap((distance, i) => distance >= boundary ? [i] : []);
}

export async function moveAtom(input: MoveAtomInput): Promise<MoveAtomResult> {
  const { molecule, shape, atomId, release, tools } = input;
  const time = budget(input.timeLimitMs, input.signal);
  const index = molecule.atoms.findIndex(atom => atom.id === atomId);
  const full = whole(shape);
  const startDistance = index < 0 ? NaN : norm(sub(at(full, index), release));
  const back = (reason: string, candidates: MoveCandidate[] = []): MoveAtomResult => ({ status: "back", reason, startDistance, candidates });
  try {
    checkTime(time);
    if (index < 0) return back("the atom is not in this molecule");
    const engine = openingEngine(molecule, shape, false);
    const { check: strict, centers } = await drawingCheck(tools, molecule, time, shape);
    if (piecesOf(molecule).length > 1) {
      const moved = movePiece(molecule, shape, atomId, release);
      const distance = norm(sub(at(moved.shape.drawn, index), release));
      const candidate = { name: "turned" as const, ms: 0, distance, restMoved: 0, resting: true, shape: moved.shape };
      return { status: "moved", winner: "turned", resting: true, shape: moved.shape, startDistance, candidates: [candidate] };
    }
    if (engine.standIns.includes(index) || molecule.atoms[index]!.labelLiteral) return back("a typed label can't be moved in 3D yet");
    const { graph } = engine;
    const noCenters = noCenterRows(molecule, graph, centers);
    const n = molecule.atoms.length;
    const rest = farHalf(bondsAway(graph, index).slice(0, n));
    const judged = (settled: Float64Array): Omit<MoveCandidate, "name" | "ms"> => {
      const refusal = strict(settled.slice(0, 3 * n)) ?? soundShape(graph, settled) ?? zincChange(graph, settled, full, n, graph) ??
        stereoChange(engine, full, settled, noCenters);
      if (refusal) return { refusal };
      const restMoved = Math.max(...rest.map(i => norm(sub(at(settled, i), at(full, i)))));
      return { distance: norm(sub(at(settled, index), release)), restMoved, shape: split(settled, n, shape.hydrogenParents) };
    };
    const run = async (name: MoveCandidateName, limit: Budget, make: () => Promise<{ shape: Float64Array; resting: boolean }>): Promise<MoveCandidate> => {
      const started = performance.now();
      try {
        checkTime(limit);
        const made = await make();
        return { name, resting: made.resting, ...judged(made.shape), ms: performance.now() - started };
      } catch (error) {
        return { name, refusal: failure(limit, error), ms: performance.now() - started };
      }
    };
    const half = budget(time.left() / 2, input.signal);
    const candidates: MoveCandidate[] = [];
    try {
      candidates.push(await run("turned", half, async () => {
        const bonds = turnableBonds(graph).filter(bond => bond.moving.includes(index) && !bond.axis.includes(index));
        const turned = turnSearch(graph, full, bonds, s => norm(sub(at(s, index), release)), undefined,
          performance.now() + half.left() / 2);
        if (turned === full) throw new Error("no bond turns it nearer without a collision");
        return engineShape(tools, engine, turned, half, true);
      }));
    } finally {
      half.end();
    }
    candidates.push(await run("pulled", time, async () => ({
      shape: await pulled(input, index, release, time, strict), resting: true
    })));
    if (input.signal?.aborted) return back("the edit was canceled", candidates);
    const winner = chooseMove(candidates, startDistance, input.restLimit);
    if (!winner) {
      if (!time.left()) return back("no nearer shape was found in time", candidates);
      const reasons = candidates.filter(c => c.refusal).map(c => `${c.name}: ${c.refusal}`);
      return back(`it found no resting place nearer to where it was let go${reasons.length ? ` (${reasons.join("; ")})` : ""}`, candidates);
    }
    return { status: "moved", winner: winner.name, resting: winner.resting!, shape: winner.shape!, startDistance, candidates };
  } catch (error) {
    return back(failure(time, error));
  } finally {
    time.end();
  }
}

/**
 * The rule of 5.10: of the shapes that bring the atom nearer, those that leave the far half within `restLimit`
 * first, else the others; the one whose atom ends nearest wins. Undefined: the atom goes back.
 */
export function chooseMove(candidates: readonly MoveCandidate[], startDistance: number, restLimit = REST_LIMIT_ANGSTROM): MoveCandidate | undefined {
  const nearer = candidates.filter(c => c.distance !== undefined && c.distance < startDistance - NEARER_ANGSTROM);
  const still = nearer.filter(c => c.restMoved! < restLimit);
  return [...(still.length ? still : nearer)].sort((a, b) => a.distance! - b.distance!)[0];
}

/**
 * Today's pull of the atom `index` to `release`, in steps that each wait for the engine's answer; the session is closed
 * on every path. The shape it ends on, in the order of `shape`'s atoms. `held`: the last shape with the atom still held,
 * not let go: the start of a donor dropped on a zinc, which the settle of a release would take back from it.
 */
export async function pulled({ molecule, shape, tools }: Pick<MoveAtomInput, "molecule" | "shape" | "tools">, index: number, release: Vec3,
  time: Budget, checkStereo: (drawn: Float64Array) => string | undefined, held = false): Promise<Float64Array> {
  const left = time.left();
  const opening = await openAtomPull({
    ...tools.pull, molecule, coords: shape.drawn, checkStereo, signal: time.signal,
    givenHydrogens: { coords: shape.hydrogens, parents: [...shape.hydrogenParents] },
    ...(tools.placeHydrogens ? { placeHydrogens: tools.placeHydrogens } : {}),
    ...(tools.transport ? { transport: tools.transport() } : {}),
    // Off screen: no display frame is waited for, and no ask is repeated unless the steps below ask.
    scheduleFrame: () => () => undefined,
    timeouts: { startMs: left, hydrogensMs: left, frameMs: left, settleMs: left }
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  const session = opening.session;
  try {
    // Match before moving. Matching after a turn could silently exchange two hydrogens.
    const order = hydrogenOrder(shape, session.state, session.standInAtoms);
    const from = at(shape.drawn, index);
    session.grab(index);
    for (let step = 1; step <= PULL_STEPS + PULL_REST; step++) {
      const t = Math.min(1, step / PULL_STEPS);
      session.aim([from[0] + (release[0] - from[0]) * t, from[1] + (release[1] - from[1]) * t, from[2] + (release[2] - from[2]) * t]);
      await session.whenQuiet();
    }
    if (!held) session.release();
    const state = held ? session.state : await session.whenIdle();
    if (state.phase === "closed") throw new Error(state.closedReason ?? "the 3D engine stopped");
    if (state.putBack) throw new Error(state.putBack);
    checkTime(time);
    return Float64Array.from([...state.drawn, ...order.flatMap(h => at(state.hydrogens, h))]);
  } finally {
    session.close();
  }
}

function hydrogenOrder(before: EditShape, opened: EditShape, standIns: readonly number[]): number[] {
  const free = new Set(opened.hydrogenParents.keys());
  const order = before.hydrogenParents.map((parent, h) => {
    const distance = (k: number) => norm(sub(at(before.hydrogens, h), at(opened.hydrogens, k)));
    const nearest = [...free].filter(k => opened.hydrogenParents[k] === parent).sort((a, b) => distance(a) - distance(b))[0];
    if (nearest === undefined) throw new Error("the pull lost a hydrogen");
    free.delete(nearest);
    return nearest;
  });
  // Stored models omit the rest of a label. The session fills it back in.
  for (const h of free) {
    const parent = opened.hydrogenParents[h]!;
    if (!standIns.includes(parent) || before.hydrogenParents.includes(parent)) throw new Error("the pull added a hydrogen");
  }
  return order;
}

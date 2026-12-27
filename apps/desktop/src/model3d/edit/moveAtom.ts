/**
 * An atom held and let go at a point: two shapes are settled off screen, each in a session of its own, and the
 * rule of the plan (5.10) picks one. *Turned*: single bonds outside rings turned toward the point, plain geometry,
 * then settled. *Pulled*: today's pull on a straight line to the point in a fixed number of steps. The structure
 * never changes; only the shape does.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { openAtomPull } from "../../atomPull/atomPullController";
import { budget, engineMolecule, engineShape, messageOf, split, stereoChange, whole, type Budget, type EditShape, type EditTools } from "./editEngine";
import { amideSides, at, bondsAway, norm, smallRings, soundShape, sub, turnableBonds, turnSearch, type Vec3 } from "./geometry";

/** How far the far half of the molecule may move for a shape to count as leaving the rest where it was. */
export const REST_LIMIT_ANGSTROM = 0.5;
/** A shape must bring the atom at least this much nearer to count as nearer. */
const NEARER_ANGSTROM = 0.05;
const PULL_STEPS = 6;
/** Asks at the release point after the last step, as a resting pointer does, while the atom catches up. */
const PULL_REST = 4;

export type MoveCandidateName = "turned" | "pulled";
export interface MoveCandidate { name: MoveCandidateName; ms: number; distance?: number; restMoved?: number; refusal?: string; shape?: EditShape }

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
  | { status: "moved"; winner: MoveCandidateName; shape: EditShape; startDistance: number; candidates: MoveCandidate[] }
  | { status: "back"; reason: string; startDistance: number; candidates: MoveCandidate[] };

export async function moveAtom(input: MoveAtomInput): Promise<MoveAtomResult> {
  const { molecule, shape, atomId, release, tools } = input;
  const time = budget(input.timeLimitMs, input.signal);
  const index = molecule.atoms.findIndex(atom => atom.id === atomId);
  const full = whole(shape);
  const startDistance = index < 0 ? NaN : norm(sub(at(full, index), release));
  const back = (reason: string, candidates: MoveCandidate[] = []): MoveAtomResult => ({ status: "back", reason, startDistance, candidates });
  try {
    if (index < 0) return back("the atom is not in this molecule");
    const engine = engineMolecule(molecule, shape.hydrogenParents);
    if (engine.standIns.includes(index) || molecule.atoms[index]!.labelLiteral) return back("a typed label can't be moved in 3D yet");
    const { graph } = engine;
    const n = molecule.atoms.length;
    // The far half of its piece, counted in bonds: what must stay where it was.
    const away = bondsAway(graph, index);
    const piece = Array.from({ length: n }, (_, i) => i).filter(i => Number.isFinite(away[i]));
    const boundary = [...piece].sort((a, b) => away[b]! - away[a]!)[Math.max(1, Math.floor(piece.length / 2)) - 1]!;
    const rest = piece.filter(i => away[i]! >= away[boundary]!);
    const amides = amideSides(graph, full).join();
    const judged = (settled: Float64Array): Omit<MoveCandidate, "name" | "ms"> => {
      const refusal = soundShape(graph, settled) ?? stereoChange(tools, engine, full, settled) ??
        (amideSides(graph, settled).join() === amides ? undefined : "an amide bond would turn");
      if (refusal) return { refusal };
      const restMoved = Math.max(...rest.map(i => norm(sub(at(settled, i), at(full, i)))));
      return { distance: norm(sub(at(settled, index), release)), restMoved, shape: split(settled, n, shape.hydrogenParents) };
    };
    const run = async (name: MoveCandidateName, make: () => Promise<Float64Array>): Promise<MoveCandidate> => {
      const started = performance.now();
      try {
        const made = await make();
        return { name, ...judged(made), ms: performance.now() - started };
      } catch (error) {
        return { name, refusal: time.signal.aborted ? "no answer in time" : messageOf(error), ms: performance.now() - started };
      }
    };
    const candidates = [
      await run("turned", async () => {
        const bonds = turnableBonds(graph, smallRings(graph)).filter(bond => bond.moving.includes(index) && !bond.axis.includes(index));
        const turned = turnSearch(graph, full, bonds, s => norm(sub(at(s, index), release)));
        if (turned === full) throw new Error("no bond turns it nearer without a collision");
        return (await engineShape(tools, engine, turned, time, true)).shape;
      }),
      await run("pulled", () => pulled(input, index, time))
    ];
    if (input.signal?.aborted) return back("the edit was canceled", candidates);
    const winner = chooseMove(candidates, startDistance, input.restLimit);
    if (!winner) {
      const reasons = candidates.filter(c => c.refusal).map(c => `${c.name}: ${c.refusal}`);
      return back(`it found no resting place nearer to where it was let go${reasons.length ? ` (${reasons.join("; ")})` : ""}`, candidates);
    }
    return { status: "moved", winner: winner.name, shape: winner.shape!, startDistance, candidates };
  } catch (error) {
    return back(messageOf(error));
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

/** Today's pull, in steps that each wait for the engine's answer; the session is closed on every path. */
async function pulled({ molecule, shape, release, tools }: MoveAtomInput, index: number, time: Budget): Promise<Float64Array> {
  const checkStereo = await tools.checkStereo(molecule);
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
    const from = at(shape.drawn, index);
    session.grab(index);
    for (let step = 1; step <= PULL_STEPS + PULL_REST; step++) {
      const t = Math.min(1, step / PULL_STEPS);
      session.aim([from[0] + (release[0] - from[0]) * t, from[1] + (release[1] - from[1]) * t, from[2] + (release[2] - from[2]) * t]);
      await session.whenQuiet();
    }
    session.release();
    const state = await session.whenIdle();
    if (state.phase === "closed") throw new Error(state.closedReason ?? "the 3D engine stopped");
    if (state.putBack) throw new Error(state.putBack);
    if (state.hydrogenParents.join() !== shape.hydrogenParents.join()) throw new Error("the pull's hydrogens came back in another order");
    return whole(state);
  } finally {
    session.close();
  }
}

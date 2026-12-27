/**
 * What every 3D edit shares: the tools it is given (engine, hydrogens, stereo checks), one time limit for all
 * of its searches, and off-screen engine sessions. A settle here asks the engine directly (`EngineLink`):
 * `AtomPullSession` paces itself for the animation and does not report UFF's energy, which ring closing ranks by.
 */
import { chemicalBonds, type MoleculeObject } from "@chemdraft/chem-core";
import {
  Engine3DOptimizeStepMaxIterations, Engine3DProtocolVersion, parseEngine3DOptimizeStepResult, type Engine3DOptimizeStopReason
} from "@chemdraft/engine3d-api";
import type { AtomPullHydrogenPlacer, AtomPullOptions } from "../../atomPull/atomPullController";
import { assertPullableAtoms, atomPullEngineInput, atomPullStandIns, coordsByAtomId, molfileAtomSymbols } from "../../atomPull/engineInput";
import { EngineLink } from "../../atomPull/engineLink";
import type { HydrogenPlacement } from "../../chemistry3d/hydrogens";
import { createDefaultEngine3dTransport, engine3dCoordsInAtomOrder, serializeEngine3dMolfile, type Engine3dTransport } from "../../engine3dSidecar";
import { editGraph, type EditGraph } from "./geometry";

/** A model's shape as the live model and the stored record have it: drawn atoms in molecule order, then added hydrogens. */
export interface EditShape {
  readonly drawn: Float64Array;
  readonly hydrogens: Float64Array;
  readonly hydrogenParents: readonly number[];
}

/** Reads every stereo element of a whole shape of `molfile`'s atoms (`atomPullStereoJudge.stereoJudge`). */
export type StereoJudge = (molfile: string, opening: ArrayLike<number>) => (shape: ArrayLike<number>) => ReadonlyMap<string, string>;

export interface EditTools {
  /** The judge of every center, double bond and axis, drawn or not. Required: the one there is is test support. */
  judge: StereoJudge;
  /** The drawing's strict stereo check, for today's pull (`Spin3dStereoReference.checkGeometry(drawn, true)`). */
  checkStereo: (molecule: MoleculeObject) => Promise<(drawn: Float64Array) => string | undefined>;
  /** RDKit's hydrogens; the conformer worker's by default. */
  placeHydrogens?: AtomPullHydrogenPlacer;
  /** A transport for engine sessions; the app's module transport by default. */
  transport?: () => Engine3dTransport;
  /** Passed to today's pull as it is (a test's engine status, say). */
  pull?: Partial<AtomPullOptions>;
}

export type Refusal = { status: "refused"; reason: string };
export const refused = (reason: string): Refusal => ({ status: "refused", reason });

export const DEFAULT_TIME_LIMIT_MS = 1500;

/** One time limit and one abort for every search of an edit; `end` must run on every path. */
export interface Budget { signal: AbortSignal; left(): number; end(): void }

export function budget(limitMs = DEFAULT_TIME_LIMIT_MS, outer?: AbortSignal): Budget {
  const control = new AbortController();
  const until = performance.now() + limitMs;
  const stop = () => control.abort();
  const timer = setTimeout(stop, limitMs);
  outer?.addEventListener("abort", stop);
  if (outer?.aborted) stop();
  return {
    signal: control.signal,
    left: () => Math.max(0, until - performance.now()),
    end() { clearTimeout(timer); outer?.removeEventListener("abort", stop); stop(); }
  };
}

/** The engine's view of a molecule: its input, atom ids, and the graph of every engine atom. */
export interface EngineMolecule {
  input: ReturnType<typeof atomPullEngineInput>["input"];
  atomIds: readonly string[];
  graph: EditGraph;
  standIns: readonly number[];
}

/** Throws, with the reason, for a molecule the engine can't take (a metal among them). */
export function engineMolecule(molecule: MoleculeObject, hydrogenParents: readonly number[]): EngineMolecule {
  const standIn = atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, []));
  assertPullableAtoms(molecule, standIn.molfile);
  const placement: HydrogenPlacement = { coords: new Float64Array(hydrogenParents.length * 3), parents: [...hydrogenParents] };
  const { input, atomIds } = atomPullEngineInput(standIn.molecule, standIn.molfile, placement);
  const index = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
  const bonds = [
    ...chemicalBonds(molecule.bonds).map(bond => ({ a: index.get(bond.fromAtomId)!, b: index.get(bond.toAtomId)!, order: bond.order })),
    ...hydrogenParents.map((parent, h) => ({ a: parent, b: molecule.atoms.length + h, order: "single" }))
  ];
  const elements = [...molfileAtomSymbols(standIn.molfile), ...hydrogenParents.map(() => "H")];
  return { input, atomIds, graph: editGraph(elements, bonds), standIns: standIn.atoms };
}

export const whole = (shape: EditShape) => Float64Array.from([...shape.drawn, ...shape.hydrogens]);
export const split = (full: Float64Array, drawnCount: number, hydrogenParents: readonly number[]): EditShape =>
  ({ drawn: full.slice(0, drawnCount * 3), hydrogens: full.slice(drawnCount * 3), hydrogenParents });

const NOT_SETTLED: readonly Engine3DOptimizeStopReason[] = ["refused", "failed", "unavailable", "atom-held"];
const UNDONE_IN_A_ROW = 6;

export interface Settled { shape: Float64Array; energy: number; stopReason?: Engine3DOptimizeStopReason; openMs: number; settleMs: number }

/**
 * Opens an engine session on `shape` and checks it took the shape as given, digit for digit, with a finite energy;
 * with `settle`, then optimizes until the engine says it has settled. The session is closed on every path.
 * Throws with the reason; `refused` and the other ends that are not a resting shape throw too.
 */
export async function engineShape(
  tools: EditTools, molecule: EngineMolecule, shape: Float64Array, time: Budget, settle: boolean
): Promise<Settled> {
  if (time.left() <= 0 || time.signal.aborted) throw new Error("no time was left");
  const started = performance.now();
  const seeded = { ...molecule.input, coords3dByAtomId: coordsByAtomId(molecule.atomIds, shape) };
  const { link, answer } = await EngineLink.start((tools.transport ?? createDefaultEngine3dTransport)(), seeded, time.signal, time.left());
  try {
    if (!answer.ok) throw new Error(`the 3D engine refused the shape: ${answer.error ?? "no reason given"}`);
    if (answer.forceField?.status === "failed" || answer.forceField?.status === "unsupported-element") {
      throw new Error(answer.forceField.warning ?? "UFF has no parameters for this molecule");
    }
    if (!Number.isFinite(answer.energy)) throw new Error("UFF's energy of the shape is not finite");
    const taken = answer.coords && engine3dCoordsInAtomOrder(molecule.atomIds, answer.coords);
    if (!taken || taken.some((value, i) => value !== shape[i])) throw new Error("the 3D engine moved the shape it was given");
    const openMs = performance.now() - started;
    let current = shape;
    let energy = answer.energy!;
    let iterations = Engine3DOptimizeStepMaxIterations;
    let undone = 0;
    while (settle) {
      const step = await link.request((requestId, sessionId) => ({
        protocolVersion: Engine3DProtocolVersion, type: "optimizeStep", requestId, sessionId, iterations
      }), time.signal, time.left());
      const result = step.ok ? parseEngine3DOptimizeStepResult(step.result) : undefined;
      if (!result) throw new Error(step.error ?? "the 3D engine's answer had no optimization result");
      if (!step.coords && result.maxAtomMove !== undefined && result.maxAtomMove > 0) throw new Error("the 3D engine reported movement without coordinates");
      if (step.coords) current = engine3dCoordsInAtomOrder(molecule.atomIds, step.coords) ?? Float64Array.of(NaN);
      // The engine leaves out an energy that is out of range: such a shape is never kept.
      if (step.coords || result.energy !== undefined) energy = result.energy ?? NaN;
      if (result.settled) {
        if (!Number.isFinite(energy)) throw new Error("UFF's energy of the settled shape is not finite");
        if (NOT_SETTLED.includes(result.stopReason!)) throw new Error(`UFF did not settle (${result.stopReason}${result.warning ? `: ${result.warning}` : ""})`);
        return { shape: current, energy, stopReason: result.stopReason, openMs, settleMs: performance.now() - started - openMs };
      }
      // An undone step: the engine is back where it was; fewer iterations next, as the pull's own settle does.
      const wasUndone = !step.coords && result.maxForce === undefined && result.maxAtomMove === 0;
      undone = wasUndone ? undone + 1 : 0;
      if (undone >= UNDONE_IN_A_ROW) throw new Error("UFF could not take a step that keeps the shape");
      iterations = wasUndone ? Math.max(1, Math.floor(iterations / 4)) : Engine3DOptimizeStepMaxIterations;
    }
    return { shape: current, energy, openMs, settleMs: 0 };
  } finally {
    link.stop();
  }
}

/**
 * What the judge reads as changed from `before` (whole shape of `beforeMolecule`) to `mapped` (the new shape,
 * written back into the old structure's atoms); undefined when nothing did.
 */
export function stereoChange(tools: EditTools, before: EngineMolecule, beforeShape: Float64Array, mapped: Float64Array): string | undefined {
  const read = tools.judge(before.input.molfile, beforeShape);
  const [was, now] = [read(beforeShape), read(mapped)];
  const changed = [...was].filter(([key, value]) => now.get(key) !== value).map(([key]) => key);
  return changed.length ? `the stereochemistry would change (${changed.join(", ")})` : undefined;
}

export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The conformer worker's hydrogens, as the pull session places them. */
export const workerHydrogens: AtomPullHydrogenPlacer = async (molfile, shape, signal) => {
  const { getConformerWorkerClient } = await import("../../conformerClient");
  const client = getConformerWorkerClient();
  if (!client) return { status: "failed", message: "this window has no worker for hydrogens" };
  return client.placeHydrogens(molfile, shape, signal);
};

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
import { bounded, DeadlinePassed, EngineLink } from "../../atomPull/engineLink";
import type { HydrogenPlacement } from "../../chemistry3d/hydrogens";
import { createDefaultEngine3dTransport, engine3dCoordsInAtomOrder, serializeEngine3dMolfile, type Engine3dTransport } from "../../engine3dSidecar";
import { hasZinc, zincDativeBonds } from "../zinc";
import type { DrawingStereo } from "./drawingStereo";
import { ledgerChange, sides } from "./ledger";
import { at, editGraph, type EditGraph } from "./geometry";
import { graphPieces, pieceApart } from "./pieces";

/** A model's shape as the live model and the stored record have it: drawn atoms in molecule order, then added hydrogens. */
export interface EditShape {
  readonly drawn: Float64Array;
  readonly hydrogens: Float64Array;
  readonly hydrogenParents: readonly number[];
}

export interface EditTools {
  /** The drawing's strict stereo check, for today's pull (`Spin3dStereoReference.checkGeometry(drawn, true)`). */
  checkStereo: (molecule: MoleculeObject, signal: AbortSignal) => Promise<DrawingStereo>;
  /** Settles once what the checks need is loaded (RDKit, whatever came of it), or at `signal`: a click's clock starts then. */
  loaded?: (signal?: AbortSignal) => Promise<void>;
  /** RDKit's hydrogens; the conformer worker's by default. */
  placeHydrogens?: AtomPullHydrogenPlacer;
  /** A transport for engine sessions; the app's module transport by default. */
  transport?: () => Engine3dTransport;
  /** Passed to today's pull as it is (a test's engine status, say). */
  pull?: Partial<AtomPullOptions>;
  /** The page's spare engine (`spareEngine.ts`), whose worker `transport` hands out: the editor says when one is wanted. */
  spare?: EditSpare;
}

export interface EditSpare {
  /** One could be made after the frame; `quiet`, asked then, says whether the editor and its model are still (no edit, no engine working). */
  want(quiet: () => boolean): void;
  /** The editor ended: with the last editor, the spare and its timers go. */
  end(): void;
}

export type Refusal = { status: "refused"; reason: string };
export const refused = (reason: string): Refusal => ({ status: "refused", reason });

export const DEFAULT_TIME_LIMIT_MS = 1500;

/** One time limit and one abort for every search of an edit; `end` must run on every path. */
export interface Budget { readonly canceled: boolean; signal: AbortSignal; left(): number; end(): void }

export function budget(limitMs = DEFAULT_TIME_LIMIT_MS, outer?: AbortSignal): Budget {
  const control = new AbortController();
  const until = performance.now() + limitMs;
  const stop = () => control.abort();
  const timer = setTimeout(stop, limitMs);
  outer?.addEventListener("abort", stop);
  if (outer?.aborted) stop();
  return {
    get canceled() { return outer?.aborted === true; },
    signal: control.signal,
    left: () => control.signal.aborted ? 0 : Math.max(0, until - performance.now()),
    end() { clearTimeout(timer); outer?.removeEventListener("abort", stop); stop(); }
  };
}

export function checkTime(time: Budget): void {
  if (time.canceled) throw new Error("the edit was canceled");
  if (!time.left()) throw new DeadlinePassed("no answer in time");
}

export async function drawingCheck(tools: EditTools, molecule: MoleculeObject, time: Budget, opening?: EditShape) {
  checkTime(time);
  const check = await bounded(tools.checkStereo(molecule, time.signal), time.signal, time.left());
  checkTime(time);
  const problem = opening && check.check(opening.drawn);
  checkTime(time);
  if (problem) throw new Error(`the model doesn't match the drawing: ${problem}`);
  return check;
}

export function failure(time: Budget, error: unknown): string {
  if (time.canceled) return "the edit was canceled";
  return time.left() <= 0 || error instanceof DeadlinePassed ? "no answer in time" : messageOf(error);
}

/** The engine's view of a molecule: its input, atom ids, and the graph of every engine atom. */
export interface EngineMolecule {
  input: ReturnType<typeof atomPullEngineInput>["input"];
  atomIds: readonly string[];
  graph: EditGraph;
  standIns: readonly number[];
  molecule: MoleculeObject;
  hydrogenParents: readonly number[];
}

/** Said of a drawing that is a zinc alone: it has no hydrogens, and the engine's energy of one atom is no number. */
export const NO_SINGLE_ATOM_SHAPE = "There is no 3D shape for a single atom.";

/** Throws, with the reason, for a molecule the engine can't take (a metal among them). */
export function engineMolecule(molecule: MoleculeObject, hydrogenParents: readonly number[]): EngineMolecule {
  // Before the engine is asked. A lone water or methane has its hydrogens, and a shape.
  if (molecule.atoms.length === 1 && !hydrogenParents.length && hasZinc(molecule)) throw new Error(NO_SINGLE_ATOM_SHAPE);
  const standIn = atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, []));
  assertPullableAtoms(molecule, standIn.molfile);
  const placement: HydrogenPlacement = { coords: new Float64Array(hydrogenParents.length * 3), parents: [...hydrogenParents] };
  const { input, atomIds } = atomPullEngineInput(standIn.molecule, standIn.molfile, placement);
  const index = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
  const zinc = zincDativeBonds(molecule).map(({ donorAtomId, zincAtomId }) => `${donorAtomId} ${zincAtomId}`);
  const toZinc = ({ fromAtomId: a, toAtomId: b }: MoleculeObject["bonds"][number]) => zinc.includes(`${a} ${b}`) || zinc.includes(`${b} ${a}`);
  const bonds = [
    ...chemicalBonds(molecule.bonds).map(bond => ({ a: index.get(bond.fromAtomId)!, b: index.get(bond.toAtomId)!, order: bond.order,
      marked: !!bond.stereo || ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""),
      ...(zinc.length && toZinc(bond) ? { dativeToZinc: true as const } : {}) })),
    ...hydrogenParents.map((parent, h) => ({ a: parent, b: molecule.atoms.length + h, order: "single" }))
  ];
  const elements = [...molfileAtomSymbols(standIn.molfile), ...hydrogenParents.map(() => "H")];
  return { input, atomIds, graph: editGraph(elements, bonds), standIns: standIn.atoms, molecule, hydrogenParents };
}

export const whole = (shape: EditShape) => Float64Array.from([...shape.drawn, ...shape.hydrogens]);
export const split = (full: Float64Array, drawnCount: number, hydrogenParents: readonly number[]): EditShape =>
  ({ drawn: full.slice(0, drawnCount * 3), hydrogens: full.slice(drawnCount * 3), hydrogenParents });

const NOT_SETTLED: readonly Engine3DOptimizeStopReason[] = ["refused", "failed", "unavailable", "atom-held"];

/** The engine's sentence for a step it refused at a center of five or six ligands (engine3d_session.cpp, `addArrangement`). */
const ARRANGEMENT_HELD = "Rejected UFF step because it would change which ligands lie opposite each other.";

/** UFF stopped without settling (`stopReason`), with the engine's sentence why. The message is the one it always was. */
export class NotSettled extends Error {
  constructor(readonly stopReason: Engine3DOptimizeStopReason, readonly warning?: string) {
    super(`UFF did not settle (${stopReason}${warning ? `: ${warning}` : ""})`);
  }
}

/**
 * Whether `error` (an `engineShape` failure) is the engine's refusal to settle a center of five or six ligands: it keeps
 * the arrangement the center starts with, which ligands lie opposite each other, and a start that is no trigonal
 * bipyramid can't settle from there. An overfull carbon or N+ with five neighbors does this; the edit keeps the shape it has.
 */
export const cannotSettle = (error: unknown): boolean => error instanceof NotSettled && error.warning === ARRANGEMENT_HELD;

const UNDONE_IN_A_ROW = 6;

/** `steps`: the settle steps the engine answered (none: it never answered one). */
export interface Settled {
  resting: boolean; shape: Float64Array; energy: number; stopReason?: Engine3DOptimizeStopReason; openMs: number; settleMs: number; steps: number;
}

/**
 * Opens an engine session on `shape` and checks it took the shape as given, digit for digit, with a finite energy;
 * on timeout only, keep the last accepted frame for further settling. Always close the session. `frame` sees each
 * settled frame with the engine's energy of it, for a caller that may keep an earlier one.
 */
export async function engineShape(
  tools: EditTools, molecule: EngineMolecule, shape: Float64Array, time: Budget, settle: boolean, accepted?: () => void,
  frame?: (shape: Float64Array, energy: number) => void, piece = 0
): Promise<Settled> {
  const pieces = graphPieces(molecule.graph);
  // The ordinary path is byte-for-byte the old one: one session on the one whole molecule.
  if (pieces.length === 1) return engineSession(tools, molecule, shape, time, settle, accepted, frame);
  const selected = pieces.find(each => each.includes(piece)) ?? pieces[0]!;
  const n = molecule.molecule.atoms.length;
  const drawn = selected.filter(i => i < n);
  const hydrogens = selected.filter(i => i >= n);
  const oldToNew = new Map(drawn.map((old, i) => [old, i]));
  const own = new Set(drawn);
  const part: MoleculeObject = {
    ...molecule.molecule,
    atoms: drawn.map(i => molecule.molecule.atoms[i]!),
    bonds: molecule.molecule.bonds.filter(bond => own.has(molecule.molecule.atoms.findIndex(atom => atom.id === bond.fromAtomId)) &&
      own.has(molecule.molecule.atoms.findIndex(atom => atom.id === bond.toAtomId)))
  };
  const parents = hydrogens.map(i => oldToNew.get(molecule.hydrogenParents[i - n]!)!);
  const one = engineMolecule(part, parents);
  const order = [...drawn, ...hydrogens];
  const opening = Float64Array.from(order.flatMap(i => at(shape, i)));
  const combine = (current: Float64Array) => {
    const out = shape.slice();
    order.forEach((old, i) => out.set(at(current, i), 3 * old));
    return out;
  };
  const settled = await engineSession(tools, one, opening, time, settle, accepted, (current, energy) => frame?.(combine(current), energy));
  const combined = combine(settled.shape);
  return { ...settled, shape: pieceApart(molecule.graph, combined, selected) };
}

async function engineSession(
  tools: EditTools, molecule: EngineMolecule, shape: Float64Array, time: Budget, settle: boolean, accepted?: () => void,
  frame?: (shape: Float64Array, energy: number) => void
): Promise<Settled> {
  checkTime(time);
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
    accepted?.();
    let current = shape;
    let energy = answer.energy!;
    let iterations = Engine3DOptimizeStepMaxIterations;
    let undone = 0;
    let steps = 0;
    while (settle && time.left() > 0) {
      let step;
      try {
        step = await link.request((requestId, sessionId) => ({
          protocolVersion: Engine3DProtocolVersion, type: "optimizeStep", requestId, sessionId, iterations
        }), time.signal, time.left());
      } catch (error) {
        if (error instanceof DeadlinePassed || time.signal.aborted) break;
        throw error;
      }
      if (time.canceled) throw new Error("the edit was canceled");
      steps += 1;
      const result = step.ok ? parseEngine3DOptimizeStepResult(step.result) : undefined;
      if (!result) throw new Error(step.error ?? "the 3D engine's answer had no optimization result");
      if (!step.coords && result.maxAtomMove > 0) throw new Error("the 3D engine reported movement without coordinates");
      if (step.coords) {
        const next = engine3dCoordsInAtomOrder(molecule.atomIds, step.coords);
        if (!next) throw new Error("the 3D engine returned incomplete coordinates");
        current = next;
      }
      // The engine leaves out an energy that is out of range: such a shape is never kept.
      if (step.coords || result.energy !== undefined) energy = result.energy ?? NaN;
      if (step.coords && Number.isFinite(energy)) frame?.(current, energy);
      if (result.settled) {
        if (!Number.isFinite(energy)) throw new Error("UFF's energy of the settled shape is not finite");
        if (NOT_SETTLED.includes(result.stopReason!)) throw new NotSettled(result.stopReason!, result.warning);
        return { resting: result.stopReason !== "iteration-limit", shape: current, energy, stopReason: result.stopReason, openMs, settleMs: performance.now() - started - openMs, steps };
      }
      // An undone step: the engine is back where it was; fewer iterations next, as the pull's own settle does.
      const wasUndone = !step.coords && result.maxForce === undefined && result.maxAtomMove === 0;
      undone = wasUndone ? undone + 1 : 0;
      if (undone >= UNDONE_IN_A_ROW) throw new Error("UFF could not take a step that keeps the shape");
      iterations = wasUndone ? Math.max(1, Math.floor(iterations / 4)) : Engine3DOptimizeStepMaxIterations;
    }
    if (time.canceled) throw new Error("the edit was canceled");
    if (!Number.isFinite(energy)) throw new Error("UFF's energy of the last shape is not finite");
    return { resting: false, shape: current, energy, openMs, settleMs: settle ? performance.now() - started - openMs : 0, steps };
  } finally {
    link.stop();
  }
}

/** Compare in the opening graph, with the chosen hydrogen slots filled by their replacements; `ended`: the rows not compared (`noCenterRows` of the drawing after). */
export function stereoChange(before: EngineMolecule, opening: Float64Array, mapped: Float64Array, ended?: ReadonlySet<string>): string | undefined {
  return ledgerChange(sides(before.graph, opening), sides(before.graph, mapped), ended);
}

export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The conformer worker's hydrogens, as the pull session places them. */
export const workerHydrogens: AtomPullHydrogenPlacer = async (molfile, shape, signal) => {
  const { getConformerWorkerClient } = await import("../../conformerClient");
  const client = getConformerWorkerClient();
  if (!client) return { status: "failed", message: "this window has no worker for hydrogens" };
  return client.placeHydrogens(molfile, shape, signal);
};

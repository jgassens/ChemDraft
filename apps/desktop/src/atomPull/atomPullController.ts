/**
 * One atom-pulling session on a 3D shape: the atom follows the pointer and UFF (the Interactive 3D
 * engine, with `keepSeed`) moves the rest of the molecule with it, every hydrogen included. No user
 * interface: the caller turns pointer input into grab, aim, release and cancel, and draws what
 * `subscribe` reports. It knows no React, window, SVG or page.
 *
 * Atoms are numbered as the engine has them: the drawn atoms in order (0 .. drawnAtomCount - 1), then
 * the added hydrogens. Coordinates are Angstrom, y up, as Spin 3D shows them.
 *
 * A group label the engine could only take as a placeholder ("OMe", "Ph", "R1") is pulled as a stand-in
 * atom at the drawn atom's place (`standInAtoms`, `standInHydrogens`).
 *
 * What it guarantees:
 * - Nothing changes without a pull or an explicit optimize(): after opening, after a grab released before
 *   the pointer moved past the engine's start distance, and after cancel(), the coordinates are those before,
 *   digit for digit.
 * - Every reported shape passes the caller's stereo check. A frame that fails it is not shown; the engine
 *   starts over from the shape before the pull and is asked for that point once more. A release while
 *   the newest answer is such a one puts the pull back, and so do a settled shape that fails, that the
 *   engine put back, or that has no finite energy. Any failure of the engine or its transport (a status
 *   of "failed" or coordinates that are not finite among them) puts back the shape from before the pull,
 *   and the engine continues from it in a new session. If there is none to be had, the session closes on
 *   that shape.
 * - Each gesture (grab to release or cancel) is its own: a call reaches only the newest, and a later
 *   one begins from what the one before leaves.
 * - An optimization reports only checked chunks. A bad one leaves the last good shape and ends the run;
 *   a grab, cancel or close ends it too, and a release never resumes it. A step the engine undid does not
 *   end it: the next, shorter one is asked for, up to `OPTIMIZE_UNDONE_IN_A_ROW` undone in a row. A run
 *   the engine ends by going back to its last acceptable shape (`refused` with coordinates) keeps that
 *   shape when it passes the same checks.
 * - An optimization is shown one chunk per display frame, each sized to the engine's own time (`chunkBudgetMs`):
 *   14 ms, more only while the page itself is busy drawing, the engine's time aside (`measurePageBusy`).
 *   A run not over `optimizeAnimationMs` after it began goes on without display frames and without reports
 *   until it ends, every chunk checked as before; only its end is reported.
 * - One request at a time. While one runs only the newest pointer position is kept. Every wait on
 *   something outside ends at the deadline or at close, and nothing late is applied.
 */
import {
  Engine3DProtocolVersion,
  Engine3DOptimizeStepDefaultIterations,
  Engine3DOptimizeStepMaxIterations,
  Engine3DPullStartAngstroms,
  parseEngine3DCreateSessionResult,
  parseEngine3DOptimizeStepResult,
  parseEngine3DUpdateDragResult,
  type Engine3DOptimizeStopReason,
  type Engine3DPullHold,
  type Engine3DRequest,
  type Engine3DSessionInput,
  type Engine3DUnheldStereo
} from "@chemdraft/engine3d-api";
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { HydrogenPlacementOutcome } from "../conformerClient";
import type { HydrogenPlacement } from "../chemistry3d/hydrogens";
import {
  createDefaultEngine3dTransport,
  engine3dCoordsInAtomOrder,
  engine3dMoleculeSizeLimitReason,
  engine3dSidecarDisabledReason,
  readEngine3dSidecarStatus,
  serializeEngine3dMolfile,
  type Engine3dSidecarStatus,
  type Engine3dTransport
} from "../engine3dSidecar";
import {
  AtomPullUnavailable,
  assertDrawnHydrogenCounts,
  assertPullableAtoms,
  atomPullEngineInput,
  atomPullStandIns,
  coordsByAtomId,
  drawnHydrogenCounts,
  type AtomPullUnavailableCode
} from "./engineInput";
import { bounded, DeadlinePassed, EngineLink, type EngineAnswer } from "./engineLink";
import { lockedCenterChange, lockedCenters } from "./lockedCenters";

export type AtomPullVec3 = readonly [number, number, number];
export type AtomPullPhase = "ready" | "pulling" | "settling" | "optimizing" | "closed";

/** How far the held atom is behind the pointer, and why. */
export interface AtomPullGap {
  /** From the atom as shown to the pointer, in Angstrom. */
  distance: number;
  /**
   * The engine's reason (`Engine3DPullHold`), for the frame shown at this pointer position. `stereo` too
   * when the engine's frame failed the stereo check and the last good one is shown. Undefined while the
   * atom is at the pointer, or the newest pointer position has no answer yet.
   */
  heldBy?: Engine3DPullHold;
}

export interface AtomPullState {
  readonly phase: AtomPullPhase;
  /** Goes up by one with every report. */
  readonly revision: number;
  /** The drawn atoms, x, y, z each, in atom order. */
  readonly drawn: Float64Array;
  /** The added hydrogens, x, y, z each. */
  readonly hydrogens: Float64Array;
  /** The drawn atom each added hydrogen is bonded to. */
  readonly hydrogenParents: readonly number[];
  /** The atom the pointer holds (a grab waiting for the last pull to settle included). */
  readonly heldAtom?: number;
  /** Where the held atom is shown. */
  readonly heldPosition?: AtomPullVec3;
  /** Where the pointer wants it. */
  readonly target?: AtomPullVec3;
  readonly gap?: AtomPullGap;
  /** Why the last pull was put back, until the next grab. */
  readonly putBack?: string;
  /**
   * Goes up by one with every pull that ended (kept, cancelled, put back, or let go before it began): pulls end in the
   * order they were grabbed, so a `putBack` reported with a rise belongs to the newest pull that rise ended.
   */
  readonly endedPulls?: number;
  /** The engine's own end for the last optimization. */
  readonly optimizationStopReason?: Engine3DOptimizeStopReason;
  /** Why an optimization ended early, or why it could not start. Undefined after convergence. */
  readonly optimizationReason?: string;
  /** Why the session closed. */
  readonly closedReason?: string;
}

export interface AtomPullSession {
  readonly drawnAtomCount: number;
  /** Drawn atoms and added hydrogens. */
  readonly atomCount: number;
  /** Drawn atoms whose label the engine has as a stand-in atom, not as the group it names. */
  readonly standInAtoms: readonly number[];
  /** The added hydrogens on those atoms, which stand for the rest of the group: a view can leave them out. */
  readonly standInHydrogens: readonly number[];
  /** What the engine named as not held yet (`Engine3DUnheldStereo`) when it opened. */
  readonly unheldStereo: readonly Engine3DUnheldStereo[];
  readonly state: AtomPullState;
  /** Called with every new state; returns the unsubscribe. */
  subscribe(listener: (state: AtomPullState) => void): () => void;
  /** Takes hold of an atom; false for an atom that does not exist or a closed session. */
  grab(atom: number): boolean;
  /** Where the pointer wants the held atom, in Angstrom. */
  aim(point: AtomPullVec3): void;
  /** Lets go: the molecule settles, and is checked. */
  release(): void;
  /** Lets go and puts back the shape from before the grab; also ends an optimization. */
  cancel(): void;
  /**
   * Optimizes one checked chunk per display frame until the engine settles; past the animation's limit the chunks
   * follow one another without frames, and only the end is reported. A grab ends the run.
   */
  optimize(): void;
  close(): void;
  /** Resolves when nothing is held, sent or waiting, or the session closed. */
  whenIdle(): Promise<AtomPullState>;
  /** Resolves when no request is out or about to go (one waiting for the next display frame aside). */
  whenQuiet(): Promise<AtomPullState>;
}

export type AtomPullOpening =
  | { status: "ready"; session: AtomPullSession }
  | { status: "unavailable"; code: AtomPullUnavailableCode; reason: string };

export type AtomPullHydrogenPlacer = (molfile: string, shape: Float64Array, signal: AbortSignal) => Promise<HydrogenPlacementOutcome>;

/** A report for measurements and diagnostics; nothing here depends on it. */
export type AtomPullTrace =
  | { kind: "open"; hydrogensMs: number; engineMs: number; atoms: number }
  | { kind: "frame"; ms: number; shown: boolean; atomToTarget?: number; heldBy?: Engine3DPullHold; refusal?: string }
  | { kind: "settle"; ms: number; outcome: "kept" | "cancelled" | "put-back"; reason?: string }
  | {
    kind: "optimize"; ms: number; iterations: number; shown: boolean; settled: boolean; reason?: string;
    /** Iterations asked for, the engine's own time when the transport gave it, and whether past the animation's limit. */
    asked?: number; engineMs?: number; late?: boolean;
  }
  | { kind: "reseed"; ms: number; restarted: boolean };

export interface AtomPullOptions {
  molecule: MoleculeObject;
  /** x, y, z of each drawn atom, in atom order, in Angstrom, y up: what Spin 3D shows. Never changed. */
  coords: ArrayLike<number>;
  /** Why drawn-atom coordinates break the drawing's stereochemistry, or undefined when they don't. */
  checkStereo: (drawn: Float64Array) => string | undefined;
  signal?: AbortSignal;
  /** RDKit's hydrogens, in the conformer worker; the shared worker client unless a test passes its own. */
  placeHydrogens?: AtomPullHydrogenPlacer;
  /** Stored positions for ordinary added hydrogens. Stand-in hydrogens are always placed fresh. */
  givenHydrogens?: HydrogenPlacement;
  /** The engine's transport; a module transport of its own unless a test passes one. */
  transport?: Engine3dTransport;
  /** Whether this build has the engine; the shell's status unless a test passes its own. */
  engineStatus?: () => Promise<Engine3dSidecarStatus | undefined>;
  /** Runs a callback at the next display frame and returns its cancel; requestAnimationFrame by default. */
  scheduleFrame?: (callback: () => void) => () => void;
  /** Milliseconds on a monotonic clock, for an optimization's timing and its animation's limit; `performance.now` by default. */
  clock?: () => number;
  /** Runs a callback in a task of its own, behind those already waiting, and returns its cancel; a message by default. */
  postTask?: (callback: () => void) => () => void;
  timeouts?: Partial<AtomPullTimeouts>;
  trace?: (event: AtomPullTrace) => void;
}

export interface AtomPullTimeouts {
  /** The engine's start, its module load included; the status read before it too. */
  startMs: number;
  /** The hydrogens, waiting behind the conformer worker's other work included. */
  hydrogensMs: number;
  /** One pull frame. */
  frameMs: number;
  /** A release, its settle included. */
  settleMs: number;
  /** How long an optimization is animated; the rest runs without display frames (`OPTIMIZE_ANIMATION_LIMIT_MS`). */
  optimizeAnimationMs: number;
}

/** A user waits this long for an animated settle; after it the end matters more than the way there. */
export const OPTIMIZE_ANIMATION_LIMIT_MS = 5_000;

export const DefaultAtomPullTimeouts: AtomPullTimeouts = {
  startMs: 10_000, hydrogensMs: 10_000, frameMs: 5_000, settleMs: 10_000, optimizeAnimationMs: OPTIMIZE_ANIMATION_LIMIT_MS
};

/**
 * Opens a pulling session on the shape, in the background: hydrogens in the conformer worker, the
 * engine in a worker of its own. Not available is an answer, not an error.
 */
export async function openAtomPull(options: AtomPullOptions): Promise<AtomPullOpening> {
  // Ends everything the session starts; the caller's signal is listened to only until then.
  const lifetime = new AbortController();
  const outer = options.signal;
  const forward = () => lifetime.abort();
  outer?.addEventListener("abort", forward);
  lifetime.signal.addEventListener("abort", () => outer?.removeEventListener("abort", forward));
  if (outer?.aborted) lifetime.abort();
  const closed: AtomPullOpening = { status: "unavailable", code: "closed", reason: "the view closed" };
  try {
    const session = await openSession(options, lifetime);
    return lifetime.signal.aborted ? closed : { status: "ready", session };
  } catch (error) {
    // Only the caller's signal can have ended it by now.
    if (lifetime.signal.aborted) return closed;
    lifetime.abort();
    return {
      status: "unavailable",
      code: error instanceof AtomPullUnavailable ? error.code : "start-failed",
      reason: messageOf(error)
    };
  }
}

async function openSession(options: AtomPullOptions, lifetime: AbortController): Promise<Controller> {
  const { molecule } = options;
  const { signal } = lifetime;
  if (signal.aborted) throw new AtomPullUnavailable("closed", "the view closed");
  const drawnCount = molecule.atoms.length;
  if (drawnCount === 0 || options.coords.length !== drawnCount * 3) {
    throw new AtomPullUnavailable("start-failed", "the shape doesn't have one point per drawn atom");
  }
  const given = Float64Array.from(options.coords);
  if (!given.every(Number.isFinite)) throw new AtomPullUnavailable("start-failed", "the shape has coordinates that are not finite");
  const tooLarge = engine3dMoleculeSizeLimitReason(molecule);
  if (tooLarge) throw new AtomPullUnavailable("too-large", tooLarge);
  let drawnMolfile: string;
  try {
    drawnMolfile = serializeEngine3dMolfile(molecule, []);
  } catch (error) {
    throw new AtomPullUnavailable("unknown-bond", messageOf(error));
  }
  const standIn = atomPullStandIns(molecule, drawnMolfile);
  assertPullableAtoms(molecule, standIn.molfile);
  const refusal = options.checkStereo(given.slice());
  if (refusal) throw new AtomPullUnavailable("stereo", `the shape doesn't match the drawing: ${refusal}`);

  const timeouts = { ...DefaultAtomPullTimeouts, ...options.timeouts };
  const within = <T>(work: Promise<T>, ms: number, code: AtomPullUnavailableCode, what: string) =>
    bounded(work, signal, ms).catch(error => {
      if (error instanceof AtomPullUnavailable) throw error;
      throw new AtomPullUnavailable(code, `${what}: ${messageOf(error)}`);
    });
  const status = await within((options.engineStatus ?? readEngine3dSidecarStatus)(), timeouts.startMs,
    "start-timeout", "the 3D engine's status didn't come");
  const disabled = engine3dSidecarDisabledReason(status);
  if (disabled) throw new AtomPullUnavailable("no-engine", disabled.replace("Interactive 3D", "Pulling atoms"));

  const hydrogensStarted = performance.now();
  const place = async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const outcome = await within((options.placeHydrogens ?? defaultHydrogenPlacer)(standIn.molfile, given.slice(), signal),
        timeouts.hydrogensMs, "hydrogens", "hydrogens could not be placed");
      if (outcome.status === "placed") return outcome.placement;
      // A replacement worker can take the same job at once; other refusals would only repeat.
      if (attempt === 0 && outcome.status === "failed" && outcome.message.includes(WORKER_RESTARTED)) continue;
      throw new AtomPullUnavailable("hydrogens",
        `hydrogens could not be placed: ${outcome.status === "failed" ? outcome.message : "the job was dropped"}`);
    }
    throw new AtomPullUnavailable("hydrogens", "hydrogens could not be placed");
  };
  const stored = options.givenHydrogens;
  if (stored) assertGivenHydrogens(molecule, stored, standIn.atoms);
  const placed = stored && standIn.atoms.length === 0 ? stored : await place();
  const placement = stored ? mergeGivenHydrogens(stored, placed, standIn.atoms) : placed;
  assertDrawnHydrogenCounts(molecule, placement, standIn.atoms);
  const { atomIds, input } = atomPullEngineInput(standIn.molecule, standIn.molfile, placement);
  const hydrogensMs = performance.now() - hydrogensStarted;

  const shape = new Float64Array(atomIds.length * 3);
  shape.set(given);
  shape.set(placement.coords, given.length);
  const transport = options.transport ?? createDefaultEngine3dTransport();
  const engineStarted = performance.now();
  const opened = await startOnShape(transport, input, atomIds, shape, signal, timeouts.startMs).catch(error => {
    throw new AtomPullUnavailable(error instanceof DeadlinePassed ? "start-timeout" : "start-failed",
      `the 3D engine didn't start: ${messageOf(error)}`);
  });
  if (signal.aborted) {
    opened.link.stop();
    throw new AtomPullUnavailable("closed", "the view closed");
  }
  tell(options, { kind: "open", hydrogensMs, engineMs: performance.now() - engineStarted, atoms: atomIds.length });
  // What the drawing can't define but a bond would have to break to change: held as it is now.
  const locked = lockedCenters(molecule, placement.parents, shape, opened.unheldStereo);
  const check = (full: Float64Array) =>
    options.checkStereo(full.slice(0, given.length)) ?? lockedCenterChange(molecule, locked, full);
  return new Controller({
    options, check, timeouts, transport, input, atomIds, drawnCount, shape, lifetime,
    hydrogenParents: placement.parents, standInAtoms: standIn.atoms, link: opened.link, unheldStereo: opened.unheldStereo
  });
}

const defaultHydrogenPlacer: AtomPullHydrogenPlacer = async (molfile, shape, signal) => {
  const { getConformerWorkerClient } = await import("../conformerClient");
  const client = getConformerWorkerClient();
  if (!client) throw new AtomPullUnavailable("no-worker", "this window has no worker for hydrogens");
  return client.placeHydrogens(molfile, shape, signal);
};

const WORKER_RESTARTED = "conformer worker restarted to cancel another request";

function assertGivenHydrogens(molecule: MoleculeObject, given: HydrogenPlacement, standIns: readonly number[]): void {
  if (given.coords.length !== given.parents.length * 3 || !given.coords.every(Number.isFinite)) {
    throw new AtomPullUnavailable("hydrogens", "the stored hydrogens don't have three finite coordinates each");
  }
  const counts = new Array<number>(molecule.atoms.length).fill(0);
  for (const parent of given.parents) {
    if (!Number.isInteger(parent) || parent < 0 || parent >= counts.length) {
      throw new AtomPullUnavailable("hydrogens", "a stored hydrogen is on no drawn atom");
    }
    counts[parent]! += 1;
  }
  for (const [parent, expected] of drawnHydrogenCounts(molecule).entries()) {
    if (standIns.includes(parent) || expected === counts[parent]) continue;
    throw new AtomPullUnavailable("hydrogens", `the stored hydrogens don't match ${molecule.atoms[parent]!.element.trim()}${parent + 1}`);
  }
}

// Kept behind the opening option so the ordinary worker path is byte-for-byte unchanged.
function mergeGivenHydrogens(given: HydrogenPlacement, fresh: HydrogenPlacement, standIns: readonly number[]): HydrogenPlacement {
  const coords: number[] = [];
  const parents: number[] = [];
  given.parents.forEach((parent, h) => {
    if (standIns.includes(parent)) return;
    parents.push(parent);
    coords.push(given.coords[3 * h]!, given.coords[3 * h + 1]!, given.coords[3 * h + 2]!);
  });
  fresh.parents.forEach((parent, h) => {
    if (!standIns.includes(parent)) return;
    parents.push(parent);
    coords.push(fresh.coords[3 * h]!, fresh.coords[3 * h + 1]!, fresh.coords[3 * h + 2]!);
  });
  return { coords: Float64Array.from(coords), parents };
}

type AtomPullEngineInputValue = ReturnType<typeof atomPullEngineInput>["input"];

/**
 * A session on `shape`, checked: the engine took it as it is, digit for digit, and UFF can evaluate it.
 * On `link`, a new seed in that session; without, a new session.
 */
async function startOnShape(
  transport: Engine3dTransport, input: AtomPullEngineInputValue, atomIds: readonly string[], shape: Float64Array,
  signal: AbortSignal, deadlineMs: number, link?: EngineLink
): Promise<{ link: EngineLink; unheldStereo: readonly Engine3DUnheldStereo[] }> {
  const seeded: Engine3DSessionInput = { ...input, coords3dByAtomId: coordsByAtomId(atomIds, shape) };
  let answer: EngineAnswer;
  if (link) {
    answer = await link.request((requestId, sessionId) => ({
      protocolVersion: Engine3DProtocolVersion, type: "createSession", requestId, sessionId, input: seeded
    }), signal, deadlineMs);
  } else {
    ({ link, answer } = await EngineLink.start(transport, seeded, signal, deadlineMs));
  }
  try {
    if (!answer.ok) throw new Error(`the 3D engine refused the shape: ${answer.error ?? "no reason given"}`);
    const result = parseEngine3DCreateSessionResult(answer.result);
    if (!result) throw new Error("the 3D engine's answer had no session");
    const status = answer.forceField?.status;
    if (status === "unsupported-element" || status === "failed") {
      throw new Error(answer.forceField?.warning ?? "UFF has no parameters for this molecule");
    }
    if (!Number.isFinite(answer.energy)) throw new Error(NO_ENERGY);
    const embedded = answer.coords && engine3dCoordsInAtomOrder(atomIds, answer.coords);
    if (!embedded || !sameShape(embedded, shape)) throw new Error("the 3D engine moved the shape it was given");
    return { link, unheldStereo: result.unheldStereo ?? [] };
  } catch (error) {
    link.stop();
    throw error;
  }
}

/** One grab, to its release or cancel. */
interface Gesture {
  readonly atom: number;
  target?: AtomPullVec3;
  ending?: "release" | "cancel";
  /** The shape it returns to; set once the engine is asked to take hold of the atom. */
  prePull?: Float64Array;
  /** Goes up with every aim; a frame answers the serial it was sent for. */
  targetSerial: number;
  sentSerial: number;
  /** The serial of the frame now shown or refused. */
  answeredSerial: number;
  /** The serial sent a second time, after a refused frame. */
  retriedSerial?: number;
  heldBy?: Engine3DPullHold;
  /** Why the newest frame was not shown; a release then puts the pull back. */
  refusal?: string;
}

interface ControllerInit {
  options: AtomPullOptions;
  /** The caller's stereo check, then the held centers, on a whole shape. */
  check: (full: Float64Array) => string | undefined;
  timeouts: AtomPullTimeouts;
  transport: Engine3dTransport;
  input: AtomPullEngineInputValue;
  atomIds: readonly string[];
  drawnCount: number;
  shape: Float64Array;
  lifetime: AbortController;
  hydrogenParents: readonly number[];
  standInAtoms: readonly number[];
  link: EngineLink;
  unheldStereo: readonly Engine3DUnheldStereo[];
}

class Controller implements AtomPullSession {
  readonly drawnAtomCount: number;
  readonly atomCount: number;
  readonly standInAtoms: readonly number[];
  readonly standInHydrogens: readonly number[];
  readonly unheldStereo: readonly Engine3DUnheldStereo[];
  state: AtomPullState;
  private readonly listeners = new Set<(state: AtomPullState) => void>();
  private readonly idleWaiters: ((state: AtomPullState) => void)[] = [];
  private readonly quietWaiters: ((state: AtomPullState) => void)[] = [];
  private readonly scheduleFrame: (callback: () => void) => () => void;
  private readonly clock: () => number;
  private readonly postTask: (callback: () => void) => () => void;
  /** The shape reported last: every coordinate here passed the stereo check. */
  private shown: Float64Array;
  /** The engine is known to hold exactly `shown` (when no pull is under way). */
  private engineHoldsShown = true;
  private link: EngineLink;
  /** The first is under way; only the last can still be held by the pointer. */
  private readonly gestures: Gesture[] = [];
  private busy = false;
  private closed = false;
  private reaskDue = false;
  private cancelReask?: () => void;
  private optimizing = false;
  private optimizeDue = false;
  private optimizeIterations = Engine3DOptimizeStepDefaultIterations;
  private cancelOptimizeFrame?: () => void;
  private optimizationStopReason?: Engine3DOptimizeStopReason;
  private optimizationReason?: string;
  /** Steps of this run the engine undid since the last one it kept. */
  private undoneInARow = 0;
  /** When this run began, and whether it is past the animation's limit. */
  private optimizeStarted = 0;
  private optimizeLate = false;
  /** The engine time the page allowed at each of the last few chunks of this run (`notePageBusy`). */
  private readonly chunkBudgets: number[] = [];
  /** Ends the measure of the chunk that is out, and returns what it saw (`measurePageBusy`). */
  private endPageMeasure?: () => number;
  /** The step under way is a chunk past the animation's limit: unless it ends the run, nothing is reported. */
  private quietStep = false;
  private putBack?: string;
  private closedReason?: string;
  private endedPulls = 0;

  constructor(private readonly init: ControllerInit) {
    this.drawnAtomCount = init.drawnCount;
    this.atomCount = init.atomIds.length;
    this.standInAtoms = init.standInAtoms;
    this.standInHydrogens = init.hydrogenParents.flatMap((parent, h) =>
      init.standInAtoms.includes(parent) ? [init.drawnCount + h] : []);
    this.unheldStereo = init.unheldStereo;
    this.scheduleFrame = init.options.scheduleFrame ?? defaultScheduleFrame;
    this.clock = init.options.clock ?? (() => performance.now());
    this.postTask = init.options.postTask ?? defaultPostTask;
    this.shown = init.shape.slice();
    this.link = init.link;
    this.state = this.snapshot("ready", 0);
    init.lifetime.signal.addEventListener("abort", () => this.close());
  }

  subscribe(listener: (state: AtomPullState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  grab(atom: number): boolean {
    if (this.closed || !Number.isInteger(atom) || atom < 0 || atom >= this.atomCount) return false;
    this.stopOptimization("optimization interrupted by a pull");
    const last = this.gestures.at(-1);
    if (last) last.ending ??= "release";
    this.gestures.push({ atom, targetSerial: 0, sentSerial: 0, answeredSerial: 0 });
    this.putBack = undefined;
    this.changed();
    return true;
  }

  aim(point: AtomPullVec3): void {
    const gesture = this.gestures.at(-1);
    if (!gesture || gesture.ending || point.length !== 3 || !point.every(Number.isFinite)) return;
    gesture.target = [point[0], point[1], point[2]];
    gesture.targetSerial += 1;
    this.changed();
  }

  release(): void {
    const gesture = this.gestures.at(-1);
    if (!gesture || gesture.ending) return;
    gesture.ending = "release";
    this.changed();
  }

  cancel(): void {
    const gesture = this.gestures.at(-1);
    if (!gesture) {
      if (!this.optimizing) return;
      this.stopOptimization("optimization cancelled");
      this.changed();
      return;
    }
    if (gesture.ending === "cancel") return;
    gesture.ending = "cancel";
    this.changed();
  }

  optimize(): void {
    if (this.closed || this.optimizing) return;
    this.optimizationStopReason = undefined;
    this.optimizationReason = undefined;
    if (this.gestures.length > 0) {
      this.optimizationReason = "an atom is being pulled";
      this.report();
      return;
    }
    this.optimizing = true;
    this.optimizeDue = false;
    this.optimizeIterations = Engine3DOptimizeStepDefaultIterations;
    this.undoneInARow = 0;
    this.optimizeStarted = this.clock();
    this.optimizeLate = false;
    this.chunkBudgets.length = 0;
    this.scheduleOptimization();
    this.changed();
  }

  close(): void {
    this.closeWith("closed");
  }

  whenIdle(): Promise<AtomPullState> {
    if (this.idle()) return Promise.resolve(this.state);
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }

  whenQuiet(): Promise<AtomPullState> {
    if (this.closed || !this.busy) return Promise.resolve(this.state);
    return new Promise(resolve => this.quietWaiters.push(resolve));
  }

  /** After a call from the pointer: a pause is over, and there may be something to send. */
  private changed(): void {
    this.stopReasking();
    this.report();
    void this.pump();
  }

  private closeWith(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closedReason = reason;
    this.gestures.length = 0;
    this.stopReasking();
    this.stopOptimization();
    this.link.stop();
    this.init.lifetime.abort();
    this.report();
    this.notifyIdle();
  }

  private idle(): boolean {
    return this.closed || (!this.busy && !this.optimizing && this.gestures.length === 0 && this.engineHoldsShown);
  }

  private notifyIdle(): void {
    if (this.closed || !this.busy) for (const resolve of this.quietWaiters.splice(0)) resolve(this.state);
    if (!this.idle()) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve(this.state);
  }

  /** Runs the next step until there is none; one request at a time. */
  private async pump(): Promise<void> {
    if (this.busy || this.closed) return;
    this.busy = true;
    for (let step = this.nextStep(); step && !this.closed; step = this.nextStep()) {
      try {
        await step();
      } catch (error) {
        this.fail(messageOf(error));
      }
      const quiet = this.quietStep && this.optimizing && !this.closed;
      this.quietStep = false;
      if (!quiet) this.report();
    }
    this.busy = false;
    this.notifyIdle();
  }

  private nextStep(): (() => void | Promise<void>) | undefined {
    const gesture = this.gestures[0];
    if (!this.engineHoldsShown && !gesture?.prePull) return () => this.reseed();
    if (!gesture) return this.optimizing && this.optimizeDue ? () => this.optimizeChunk() : undefined;
    if (!gesture.prePull) {
      const { atom, target, ending } = gesture;
      if (ending !== "cancel" && target && distance(target, point(this.shown, atom)) > Engine3DPullStartAngstroms) {
        return () => this.begin(gesture);
      }
      // Let go before the pointer passed the start distance: nothing is sent, nothing moves.
      return ending ? () => { this.gestures.shift(); this.endedPulls += 1; } : undefined;
    }
    // A release lands where the pointer was last: its newest position goes out once first.
    if (gesture.targetSerial !== gesture.sentSerial && gesture.ending !== "cancel") return () => this.frame(gesture);
    if (gesture.ending) return () => this.end(gesture);
    if (!this.reaskDue) return undefined;
    this.reaskDue = false;
    return () => this.frame(gesture);
  }

  /** The one way back from any failure: the shape from before the pull, on a new session, or closed on it. */
  private fail(reason: string): void {
    if (this.closed) return;
    const gesture = this.gestures[0];
    if (!gesture?.prePull) return this.closeWith(`the 3D engine stopped: ${reason}`);
    this.gestures.shift();
    this.endedPulls += 1;
    this.stopReasking();
    this.link.stop();
    this.shown = gesture.prePull;
    this.engineHoldsShown = false;
    this.putBack = reason;
    tell(this.init.options, { kind: "settle", ms: 0, outcome: "put-back", reason });
  }

  private async ask(
    type: "beginDrag" | "updateDrag" | "endDrag", atom: number, deadlineMs: number, extra: object = {}
  ): Promise<EngineAnswer> {
    const atomId = this.init.atomIds[atom]!;
    const answer = await this.link.request((requestId, sessionId) => ({
      protocolVersion: Engine3DProtocolVersion, type, requestId, sessionId, atomId, ...extra
    }) as Engine3DRequest, this.init.lifetime.signal, deadlineMs);
    if (!answer.ok) throw new Error(answer.error ?? `the 3D engine refused ${type}`);
    return answer;
  }

  /** The shape a frame or settle answered with, unless the engine says it failed. */
  private answeredShape(answer: EngineAnswer): Float64Array {
    const field = answer.forceField;
    if (field?.status === "failed") throw new Error(field.warning ?? "UFF failed on the shape");
    const coords = answer.coords && engine3dCoordsInAtomOrder(this.init.atomIds, answer.coords);
    if (!coords) {
      throw new Error("the 3D engine returned numbers that are not finite");
    }
    return coords;
  }

  private async begin(gesture: Gesture): Promise<void> {
    gesture.prePull = this.shown.slice();
    this.putBack = undefined;
    await this.ask("beginDrag", gesture.atom, this.init.timeouts.frameMs);
  }

  private async frame(gesture: Gesture): Promise<void> {
    const serial = gesture.targetSerial;
    const [x, y, z] = gesture.target!;
    gesture.sentSerial = serial;
    const started = performance.now();
    const answer = await this.ask("updateDrag", gesture.atom, this.init.timeouts.frameMs, { target: { x, y, z } });
    if (this.closed) return;
    const result = parseEngine3DUpdateDragResult(answer.result);
    if (!result) throw new Error("the 3D engine's answer had no pull result");
    const coords = this.answeredShape(answer);
    // The energy is not asked for: a pull does not use it, and the engine sends none for a strained shape.
    const refusal = this.init.check(coords);
    if (!refusal) this.shown = coords;
    gesture.refusal = refusal;
    gesture.heldBy = refusal ? "stereo" : result.heldBy;
    gesture.answeredSerial = serial;
    tell(this.init.options, { kind: "frame", ms: performance.now() - started, shown: !refusal, atomToTarget: result.atomToTarget,
      ...(result.heldBy ? { heldBy: result.heldBy } : {}), ...(refusal ? { refusal } : {}) });
    if (refusal) {
      // The engine must not go on from a refused shape: a center it doesn't hold would stay turned over,
      // and the atom would never come home.
      await this.reseed(gesture.prePull!);
      await this.ask("beginDrag", gesture.atom, this.init.timeouts.frameMs);
      // From there the same target can have another answer: a pointer resting at the start must get there.
      if (gesture.retriedSerial !== serial) {
        gesture.retriedSerial = serial;
        gesture.sentSerial = 0;
      }
      return;
    }
    if (!gesture.ending && gesture.targetSerial === serial && result.heldBy !== undefined && result.heldBy !== "reach") {
      this.scheduleReask();
    }
  }

  private async end(gesture: Gesture): Promise<void> {
    const started = performance.now();
    const answer = await this.ask("endDrag", gesture.atom, this.init.timeouts.settleMs,
      gesture.ending === "cancel" ? { cancelled: true } : {});
    if (this.closed) return;
    const settled = this.answeredShape(answer);
    // Read after the answer: a cancel while the release was out wins.
    const keep = gesture.ending === "release";
    // `guarded`: the engine went back to its own shape from before the pull.
    const reason = !keep ? undefined : gesture.refusal ?? (answer.forceField?.status === "guarded"
      ? answer.forceField.warning ?? "the 3D engine put the shape back"
      : Number.isFinite(answer.energy) ? this.init.check(settled) : NO_ENERGY);
    this.shown = keep && !reason ? settled : gesture.prePull!;
    this.engineHoldsShown = sameShape(settled, this.shown);
    if (reason) this.putBack = reason;
    this.gestures.shift();
    this.endedPulls += 1;
    tell(this.init.options, { kind: "settle", ms: performance.now() - started,
      outcome: !keep ? "cancelled" : reason ? "put-back" : "kept", ...(reason ? { reason } : {}) });
  }

  private async optimizeChunk(): Promise<void> {
    if (!this.optimizing || !this.optimizeDue || this.closed) return;
    this.optimizeDue = false;
    const iterations = this.optimizeIterations;
    const late = this.optimizeLate;
    // Past the limit only the run's end is drawn.
    this.quietStep = late;
    const started = this.clock();
    let result: ReturnType<typeof parseEngine3DOptimizeStepResult>;
    let answer: EngineAnswer;
    try {
      const request = this.link.request((requestId, sessionId) => ({
        protocolVersion: Engine3DProtocolVersion, type: "optimizeStep", requestId, sessionId, iterations
      }), this.init.lifetime.signal, this.init.timeouts.frameMs);
      // Past the limit the budget is fixed.
      if (!late) this.endPageMeasure = measurePageBusy(this.clock, this.postTask);
      answer = await request;
      if (this.closed) return;
      // Here, before any work on the answer: that work is not time the engine can have.
      this.notePageBusy();
      if (!answer.ok) throw new Error(answer.error ?? "the 3D engine refused optimizeStep");
      result = parseEngine3DOptimizeStepResult(answer.result);
      if (!result) throw new Error("the 3D engine's answer had no optimization result");
      if (!Number.isFinite(answer.energy) && answer.coords) throw new Error(NO_ENERGY);
    } catch (error) {
      this.failOptimization(messageOf(error), true, started, iterations);
      return;
    }
    const ms = this.clock() - started;
    // A pull called while the request was out owns the session now; never show this chunk.
    if (!this.optimizing) {
      if (answer.coords) this.engineHoldsShown = false;
      void this.pump();
      return;
    }
    const reason = result.stopReason ? optimizationEndReason(result.stopReason, result.warning) : result.warning;
    // Undone: the engine is back on the shape shown and tries fewer iterations next time, so the run goes on.
    if (!answer.coords && !result.settled && result.maxForce === undefined && result.maxAtomMove === 0) {
      this.undoneInARow += 1;
      const endsRun = this.undoneInARow >= OPTIMIZE_UNDONE_IN_A_ROW;
      if (endsRun) {
        this.stopOptimization();
        this.optimizationStopReason = undefined;
        this.optimizationReason = `UFF could not take a step that keeps the shape (${this.undoneInARow} in a row were undone)` +
          (result.warning ? `: ${result.warning}` : "");
      } else {
        this.optimizeIterations = Math.max(1, Math.floor(iterations / 4));
        this.scheduleOptimization();
      }
      tell(this.init.options, { kind: "optimize", ms, iterations: result.iterationsRun, shown: false, settled: endsRun,
        reason: endsRun ? this.optimizationReason! : result.warning ?? "the 3D engine undid the step", ...chunkTrace(iterations, answer, late) });
      return;
    }
    if (!answer.coords) {
      this.optimizing = false;
      this.optimizationStopReason = result.stopReason;
      this.optimizationReason = reason ?? "the 3D engine returned no coordinates";
      // A step undone or never taken left the last good shape; a kept one whose coordinates were lost did not.
      this.engineHoldsShown = result.maxAtomMove === 0 && result.maxForce === undefined;
      tell(this.init.options, { kind: "optimize", ms, iterations: result.iterationsRun, shown: false, settled: true,
        ...(this.optimizationReason ? { reason: this.optimizationReason } : {}), ...chunkTrace(iterations, answer, late) });
      if (!this.engineHoldsShown) void this.pump();
      return;
    }
    try {
      const coords = this.answeredShape(answer);
      if (!Number.isFinite(answer.energy)) throw new Error(NO_ENERGY);
      // `refused` with coordinates is the engine's last acceptable shape, which it now holds: kept when it
      // passes the same checks as any chunk, with the engine's reason.
      const refusal = this.init.check(coords) ?? (result.stopReason === "failed" ? reason : undefined);
      if (refusal) throw new Error(refusal);
      this.shown = coords;
      this.engineHoldsShown = true;
      this.undoneInARow = 0;
      this.optimizationStopReason = result.stopReason;
      this.optimizationReason = result.settled ? reason : undefined;
      this.optimizing = !result.settled;
      this.optimizeIterations = adaptedIterations(iterations, answer.engineMs, ms, this.chunkBudgetMs());
      tell(this.init.options, { kind: "optimize", ms, iterations: result.iterationsRun, shown: true, settled: result.settled,
        ...(this.optimizationReason ? { reason: this.optimizationReason } : {}), ...chunkTrace(iterations, answer, late) });
      if (this.optimizing) this.scheduleOptimization();
    } catch (error) {
      this.failOptimization(messageOf(error), true, started, iterations);
    }
  }

  private failOptimization(reason: string, reseed: boolean, started: number, iterations: number): void {
    if (this.closed) return;
    // A grab that arrived while the request was out handles the engine's recovery itself.
    if (!this.optimizing) {
      if (reseed) this.engineHoldsShown = false;
      void this.pump();
      return;
    }
    this.stopOptimization();
    this.optimizationReason = reason;
    this.engineHoldsShown = !reseed;
    tell(this.init.options, { kind: "optimize", ms: this.clock() - started, iterations, shown: false, settled: true, reason });
  }

  private scheduleOptimization(): void {
    this.cancelOptimizeFrame?.();
    this.cancelOptimizeFrame = undefined;
    if (!this.optimizing || !this.engineHoldsShown || this.closed) return;
    const due = () => {
      this.cancelOptimizeFrame = undefined;
      this.optimizeDue = true;
      void this.pump();
    };
    if (this.pastAnimationLimit()) {
      // No display frame to wait for; a task of its own lets the page take input, a press included, in between.
      const timer = setTimeout(due, 0);
      this.cancelOptimizeFrame = () => clearTimeout(timer);
      return;
    }
    this.cancelOptimizeFrame = this.scheduleFrame(due);
  }

  private pastAnimationLimit(): boolean {
    this.optimizeLate ||= this.clock() - this.optimizeStarted >= this.init.timeouts.optimizeAnimationMs;
    return this.optimizeLate;
  }

  /**
   * What the page's busy time while the chunk was out allows the next one: the engine may fill it, less a little for
   * the answer. On a page that is free it holds neither the engine's time nor the answer's transport: sizing by the
   * round trip fed each chunk's length back into the next.
   */
  private notePageBusy(): void {
    const busy = this.endPageMeasure?.();
    this.endPageMeasure = undefined;
    if (busy === undefined) return;
    this.chunkBudgets.push(Math.min(CHUNK_BUDGET_MAX_MS, Math.max(CHUNK_BUDGET_MS, busy - ANSWER_SLACK_MS)));
    if (this.chunkBudgets.length > CHUNK_BUDGETS_KEPT) this.chunkBudgets.shift();
  }

  /** Engine time for the next chunk: the least of the last few measures, and of two or more, so one slow frame does not grow it. */
  private chunkBudgetMs(): number {
    if (this.pastAnimationLimit()) return LATE_CHUNK_BUDGET_MS;
    return this.chunkBudgets.length > 1 ? Math.min(...this.chunkBudgets) : CHUNK_BUDGET_MS;
  }

  private stopOptimization(reason?: string): void {
    this.cancelOptimizeFrame?.();
    this.cancelOptimizeFrame = undefined;
    this.endPageMeasure?.();
    this.endPageMeasure = undefined;
    this.optimizeDue = false;
    if (reason && this.optimizing) this.optimizationReason = reason;
    this.optimizing = false;
  }

  /** Puts the engine on `shape`: a new seed in this session, else a new session. */
  private async reseed(shape = this.shown): Promise<void> {
    const started = performance.now();
    const { transport, input, atomIds, lifetime: { signal }, timeouts } = this.init;
    const open = (link?: EngineLink) => startOnShape(transport, input, atomIds, shape, signal, timeouts.startMs, link);
    let restarted = !this.link.alive;
    // A session that refuses the seed, or has gone quiet, is replaced once.
    if (!restarted) await open(this.link).catch(() => { restarted = true; });
    if (this.closed) return;
    if (restarted) {
      const { link } = await open();
      if (this.closed) return link.stop();
      this.link = link;
    }
    this.engineHoldsShown = true;
    if (this.optimizing) this.scheduleOptimization();
    tell(this.init.options, { kind: "reseed", ms: performance.now() - started, restarted });
  }

  private scheduleReask(): void {
    this.stopReasking();
    this.cancelReask = this.scheduleFrame(() => {
      this.cancelReask = undefined;
      this.reaskDue = true;
      void this.pump();
    });
  }

  private stopReasking(): void {
    this.cancelReask?.();
    this.cancelReask = undefined;
    this.reaskDue = false;
  }

  /** The gesture the pointer still holds. */
  private held(): Gesture | undefined {
    const last = this.gestures.at(-1);
    return last?.ending ? undefined : last;
  }

  private phase(): AtomPullPhase {
    if (this.closed) return "closed";
    if (this.gestures.length === 1 && this.held()) return "pulling";
    if (this.gestures.length || !this.engineHoldsShown) return "settling";
    return this.optimizing ? "optimizing" : "ready";
  }

  private snapshot(phase: AtomPullPhase, revision: number): AtomPullState {
    const n = this.drawnAtomCount * 3;
    const held = this.held();
    const heldPosition = held && point(this.shown, held.atom);
    const gap = held === this.gestures[0] && held?.target && heldPosition ? {
      distance: distance(heldPosition, held.target),
      ...(held.answeredSerial === held.targetSerial && held.heldBy ? { heldBy: held.heldBy } : {})
    } : undefined;
    return {
      phase,
      revision,
      drawn: this.shown.slice(0, n),
      hydrogens: this.shown.slice(n),
      hydrogenParents: this.init.hydrogenParents,
      ...(held ? { heldAtom: held.atom, heldPosition } : {}),
      ...(held?.target ? { target: held.target } : {}),
      ...(gap ? { gap } : {}),
      ...(this.putBack ? { putBack: this.putBack } : {}),
      endedPulls: this.endedPulls,
      ...(this.optimizationStopReason ? { optimizationStopReason: this.optimizationStopReason } : {}),
      ...(this.optimizationReason ? { optimizationReason: this.optimizationReason } : {}),
      ...(this.closedReason ? { closedReason: this.closedReason } : {})
    };
  }

  private report(): void {
    if (this.state.phase === "closed") return;
    this.state = this.snapshot(this.phase(), this.state.revision + 1);
    for (const listener of [...this.listeners]) {
      try {
        listener(this.state);
      } catch {
        // A listener's failure is its own.
      }
    }
  }
}

function defaultScheduleFrame(callback: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(() => callback());
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(callback, 16);
  return () => clearTimeout(id);
}

/** A message, not a timer: a timer can be held back, a message only waits for the page to be free. */
function defaultPostTask(callback: () => void): () => void {
  const { port1, port2 } = new MessageChannel();
  const close = () => {
    port1.onmessage = null;
    port1.close();
    port2.close();
  };
  port1.onmessage = () => {
    close();
    callback();
  };
  port2.postMessage(null);
  return close;
}

/**
 * How long the page stays busy from now, the engine aside: a task queued now runs once the page is free, after the
 * drawing of the display frame the request went out from. A second one, queued by the first, also waits for a webview
 * that paints in a task of its own after that frame. The engine works in a worker, so neither ever waits for it.
 * Returns the end of the measure, to be called as the answer is read. WebKit reads an answer that came while the page
 * drew before a task queued earlier: with the first task still out, the page was busy all along, and the time since
 * the request is its busy time. A free page runs that task long before any answer.
 */
function measurePageBusy(clock: () => number, postTask: (callback: () => void) => () => void): () => number {
  const started = clock();
  let busy: number | undefined;
  let cancel = postTask(() => {
    busy = clock() - started;
    cancel = postTask(() => { busy = clock() - started; });
  });
  return () => {
    cancel();
    return busy ?? clock() - started;
  };
}

/** `trace` only measures: what it throws must not leave a step, and so the session, half done. */
function tell(options: AtomPullOptions, event: AtomPullTrace): void {
  try {
    options.trace?.(event);
  } catch {
    // Its own failure.
  }
}

/** Undone steps in a row that end a run. The engine quarters each next step and ends at one iteration, so
 *  from its 50 at most four come in a row; more means it is not ending the run itself. */
const OPTIMIZE_UNDONE_IN_A_ROW = 6;

/** Engine time per chunk on a page that draws in time: a 16.7 ms display frame less a little for the answer. */
const CHUNK_BUDGET_MS = 14;
/** What a busy page's time keeps back from the engine's budget, for the answer to come before the page is free. */
const ANSWER_SLACK_MS = 3;
/** The most engine time a busy page gives one chunk, since a press waits for it; fills an 80 ms drawing. */
const CHUNK_BUDGET_MAX_MS = 100;
/** Chunks whose measures size the next one. */
const CHUNK_BUDGETS_KEPT = 3;
/** Engine time per chunk past the animation's limit: a press waits for at most one chunk. */
const LATE_CHUNK_BUDGET_MS = 50;

/**
 * The next chunk's iterations, for the engine's own time on this one to fill `budgetMs`; double or halve at most to
 * avoid oscillation. Without the engine's time only the round trip is known, and that holds the page's drawing too:
 * it may make the next chunk larger, never smaller.
 */
function adaptedIterations(previous: number, engineMs: number | undefined, roundTripMs: number, budgetMs: number): number {
  const wanted = Math.round(previous * budgetMs / Math.max(1, engineMs ?? roundTripMs));
  const next = Math.min(previous * 2, Math.max(Math.ceil(previous / 2), wanted));
  return Math.max(1, Math.min(Engine3DOptimizeStepMaxIterations, engineMs === undefined ? Math.max(previous, next) : next));
}

function chunkTrace(asked: number, answer: EngineAnswer, late: boolean): { asked: number; engineMs?: number; late: boolean } {
  return { asked, ...(answer.engineMs === undefined ? {} : { engineMs: answer.engineMs }), late };
}

function optimizationEndReason(reason: Engine3DOptimizeStopReason, warning?: string): string | undefined {
  if (reason === "converged") return undefined;
  if (warning) return warning;
  return {
    "no-progress": "UFF stopped before the forces reached convergence",
    "iteration-limit": "UFF reached its iteration limit",
    refused: "UFF could not keep the shape's geometry",
    "atom-held": "an atom is being pulled",
    unavailable: "UFF cannot optimize this molecule",
    failed: "UFF's optimizer failed"
  }[reason];
}

/** A shape to be kept needs a number: the engine sends null for an energy that is huge or not finite. */
const NO_ENERGY = "UFF's energy of the shape is not finite";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function point(shape: ArrayLike<number>, atom: number): AtomPullVec3 {
  return [shape[3 * atom]!, shape[3 * atom + 1]!, shape[3 * atom + 2]!];
}

function distance(a: AtomPullVec3, b: AtomPullVec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function sameShape(a: Float64Array, b: Float64Array): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

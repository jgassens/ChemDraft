/**
 * One atom-pulling session on a 3D shape: the atom follows the pointer and UFF (the Interactive 3D
 * engine, with `keepSeed`) moves the rest of the molecule with it, every hydrogen included. No user
 * interface: the caller turns pointer input into grab, aim, release and cancel, and draws what
 * `subscribe` reports. It knows no React, window, SVG or page.
 *
 * Atoms are numbered as the engine has them: the drawn atoms in order (0 .. drawnAtomCount - 1), then
 * the added hydrogens. Coordinates are Angstrom, y up, as Spin 3D shows them.
 *
 * What it guarantees:
 * - Nothing changes without a pull: after opening, after a grab released before the pointer moved past
 *   the engine's start distance, and after cancel(), the coordinates are those before, digit for digit.
 * - Every reported shape passes the caller's stereo check. A frame that fails is not shown; a settled
 *   shape that fails, an engine error and coordinates that are not finite put back the shape from before
 *   the pull, and the engine continues from it (a new session on it if need be).
 * - One request at a time. While one runs only the newest pointer position is kept. Nothing late is
 *   applied to a newer pull or to a closed session.
 */
import {
  Engine3DProtocolVersion,
  Engine3DPullStartAngstroms,
  parseEngine3DCreateSessionResult,
  parseEngine3DUpdateDragResult,
  type Engine3DPullHold,
  type Engine3DSessionInput,
  type Engine3DUnheldStereo
} from "@chemdraft/engine3d-api";
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { HydrogenPlacementOutcome } from "../conformerClient";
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
  coordsByAtomId,
  type AtomPullUnavailableCode
} from "./engineInput";
import { EngineGone, EngineLink, type EngineAnswer } from "./engineLink";
import { lockedCenterChange, lockedCenters } from "./lockedCenters";

export type AtomPullVec3 = readonly [number, number, number];
export type AtomPullPhase = "ready" | "pulling" | "settling" | "closed";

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
  /** Why the session closed. */
  readonly closedReason?: string;
}

export interface AtomPullSession {
  readonly drawnAtomCount: number;
  /** Drawn atoms and added hydrogens. */
  readonly atomCount: number;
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
  /** Lets go and puts back the shape from before the grab. */
  cancel(): void;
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
  | { kind: "settle"; ms: number; outcome: "kept" | "unchanged" | "cancelled" | "put-back"; reason?: string }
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
  /** The engine's transport; a module transport of its own unless a test passes one. */
  transport?: Engine3dTransport;
  /** Whether this build has the engine; the shell's status unless a test passes its own. */
  engineStatus?: () => Promise<Engine3dSidecarStatus | undefined>;
  /** Runs a callback at the next display frame and returns its cancel; requestAnimationFrame by default. */
  scheduleFrame?: (callback: () => void) => () => void;
  timeouts?: Partial<AtomPullTimeouts>;
  trace?: (event: AtomPullTrace) => void;
}

export interface AtomPullTimeouts {
  /** The engine's start, its module load included. */
  startMs: number;
  /** One pull frame. */
  frameMs: number;
  /** A release, its settle included. */
  settleMs: number;
}

export const DefaultAtomPullTimeouts: AtomPullTimeouts = { startMs: 10_000, frameMs: 5_000, settleMs: 10_000 };

/**
 * Opens a pulling session on the shape, in the background: hydrogens in the conformer worker, the
 * engine in a worker of its own. Not available is an answer, not an error.
 */
export async function openAtomPull(options: AtomPullOptions): Promise<AtomPullOpening> {
  const lifetime = new AbortController();
  const outer = options.signal;
  const forward = () => lifetime.abort();
  if (outer?.aborted) return unavailable("closed", "the view closed");
  outer?.addEventListener("abort", forward, { once: true });
  let link: EngineLink | undefined;
  try {
    const opened = await openSession(options, lifetime.signal, made => { link = made; });
    outer?.removeEventListener("abort", forward);
    if (outer?.aborted) {
      opened.close();
      return unavailable("closed", "the view closed");
    }
    outer?.addEventListener("abort", () => opened.close(), { once: true });
    return { status: "ready", session: opened };
  } catch (error) {
    outer?.removeEventListener("abort", forward);
    lifetime.abort();
    await (link as EngineLink | undefined)?.stop();
    if (outer?.aborted) return unavailable("closed", "the view closed");
    if (error instanceof AtomPullUnavailable) return unavailable(error.code, error.message);
    return unavailable("start-failed", error instanceof Error ? error.message : String(error));
  }
}

function unavailable(code: AtomPullUnavailableCode, reason: string): AtomPullOpening {
  return { status: "unavailable", code, reason };
}

async function openSession(options: AtomPullOptions, signal: AbortSignal, keep: (link: EngineLink) => void): Promise<Controller> {
  const { molecule } = options;
  const closed = () => {
    if (signal.aborted) throw new AtomPullUnavailable("closed", "the view closed");
  };
  const drawnCount = molecule.atoms.length;
  if (drawnCount === 0 || options.coords.length !== drawnCount * 3) {
    throw new AtomPullUnavailable("start-failed", "the shape doesn't have one point per drawn atom");
  }
  const given = Float64Array.from(options.coords);
  if (!given.every(Number.isFinite)) throw new AtomPullUnavailable("start-failed", "the shape has coordinates that are not finite");
  const tooLarge = engine3dMoleculeSizeLimitReason(molecule);
  if (tooLarge) throw new AtomPullUnavailable("too-large", tooLarge);
  let molfile: string;
  try {
    molfile = serializeEngine3dMolfile(molecule, []);
  } catch (error) {
    throw new AtomPullUnavailable("unknown-bond", error instanceof Error ? error.message : String(error));
  }
  assertPullableAtoms(molecule, molfile);
  const refusal = options.checkStereo(given.slice());
  if (refusal) throw new AtomPullUnavailable("stereo", `the shape doesn't match the drawing: ${refusal}`);

  const disabled = engine3dSidecarDisabledReason(await (options.engineStatus ?? readEngine3dSidecarStatus)());
  if (disabled) throw new AtomPullUnavailable("no-engine", disabled.replace("Interactive 3D", "Pulling atoms"));
  closed();

  const hydrogensStarted = performance.now();
  const outcome = await (options.placeHydrogens ?? defaultHydrogenPlacer)(molfile, given.slice(), signal);
  closed();
  if (outcome.status === "cancelled") throw new AtomPullUnavailable("closed", "the view closed");
  if (outcome.status === "failed") throw new AtomPullUnavailable("hydrogens", `hydrogens could not be placed: ${outcome.message}`);
  const placement = outcome.placement;
  if (placement.coords.length !== placement.parents.length * 3 || !placement.coords.every(Number.isFinite)) {
    throw new AtomPullUnavailable("hydrogens", "hydrogens could not be placed");
  }
  assertDrawnHydrogenCounts(molecule, placement);
  const { atomIds, input } = atomPullEngineInput(molecule, molfile, placement);
  const hydrogensMs = performance.now() - hydrogensStarted;

  const shape = new Float64Array(atomIds.length * 3);
  shape.set(given);
  shape.set(placement.coords, given.length);
  // What the drawing can't define but a bond would have to break to change: held as it is now.
  const locked = lockedCenters(molecule, placement.parents, shape);
  const check = (full: Float64Array) =>
    options.checkStereo(full.slice(0, given.length)) ?? lockedCenterChange(molecule, locked, full);
  const timeouts = { ...DefaultAtomPullTimeouts, ...options.timeouts };
  const transport = options.transport ?? createDefaultEngine3dTransport();
  const engineStarted = performance.now();
  const opened = await startOnShape(transport, input, atomIds, shape, signal, timeouts.startMs, true).catch(error => {
    if (error instanceof AtomPullUnavailable) throw error;
    throw new AtomPullUnavailable(/time/.test(String(error)) ? "start-timeout" : "start-failed",
      `the 3D engine didn't start: ${error instanceof Error ? error.message : String(error)}`);
  });
  keep(opened.link);
  closed();
  const engineMs = performance.now() - engineStarted;
  options.trace?.({ kind: "open", hydrogensMs, engineMs, atoms: atomIds.length });
  return new Controller({
    options, check, timeouts, transport, input, atomIds, drawnCount, shape, signal,
    hydrogenParents: placement.parents, link: opened.link, unheldStereo: opened.unheldStereo
  });
}

const defaultHydrogenPlacer: AtomPullHydrogenPlacer = async (molfile, shape, signal) => {
  const { getConformerWorkerClient } = await import("../conformerClient");
  const client = getConformerWorkerClient();
  if (!client) throw new AtomPullUnavailable("no-worker", "this window has no worker for hydrogens");
  return client.placeHydrogens(molfile, shape, signal);
};

/**
 * A session on `shape`, checked: the engine took it as it is, digit for digit, and UFF can evaluate it.
 * On `link`, a new seed in that session; without, a new session.
 */
async function startOnShape(
  transport: Engine3dTransport, input: AtomPullEngineInputValue, atomIds: readonly string[], shape: Float64Array,
  signal: AbortSignal, deadlineMs: number, opening: boolean, link?: EngineLink
): Promise<{ link: EngineLink; unheldStereo: readonly Engine3DUnheldStereo[] }> {
  const seeded: Engine3DSessionInput = { ...input, coords3dByAtomId: coordsByAtomId(atomIds, shape) };
  let answer: EngineAnswer;
  if (link) {
    answer = await link.request((requestId, sessionId) => ({
      protocolVersion: Engine3DProtocolVersion, type: "createSession", requestId, sessionId, input: seeded
    }), deadlineMs);
  } else {
    ({ link, answer } = await EngineLink.start(transport, seeded, signal, deadlineMs));
  }
  const fail = (message: string): never => {
    void link!.stop();
    throw opening ? new AtomPullUnavailable("start-failed", message) : new EngineGone(message);
  };
  if (!answer.ok) fail(`the 3D engine refused the shape: ${answer.error ?? "no reason given"}`);
  const result = parseEngine3DCreateSessionResult(answer.result);
  if (!result) fail("the 3D engine's answer had no session");
  const status = answer.forceField?.status;
  if (status === "unsupported-element" || status === "failed") {
    fail(answer.forceField?.warning ?? "UFF has no parameters for this molecule");
  }
  const embedded = answer.coords && engine3dCoordsInAtomOrder(atomIds, answer.coords);
  if (!embedded || !embedded.every((value, i) => value === shape[i])) fail("the 3D engine moved the shape it was given");
  return { link, unheldStereo: result!.unheldStereo ?? [] };
}

type AtomPullEngineInputValue = ReturnType<typeof atomPullEngineInput>["input"];

interface Pull {
  readonly atom: number;
  readonly prePull: Float64Array;
  readonly start: AtomPullVec3;
  target?: AtomPullVec3;
  /** Goes up with every aim; a frame answers the serial it was sent for. */
  targetSerial: number;
  sentSerial: number;
  /** The serial of the frame now shown or refused. */
  answeredSerial: number;
  /** The pointer has gone past the engine's start distance: from here the engine moves atoms. */
  started: boolean;
  began: boolean;
  ending?: "release" | "cancel";
  failed?: string;
  heldBy?: Engine3DPullHold;
  refusal?: string;
}

interface ControllerInit {
  options: AtomPullOptions;
  /** The caller's stereo check, then the held ring junctions, on a whole shape. */
  check: (full: Float64Array) => string | undefined;
  timeouts: AtomPullTimeouts;
  transport: Engine3dTransport;
  input: AtomPullEngineInputValue;
  atomIds: readonly string[];
  drawnCount: number;
  shape: Float64Array;
  signal: AbortSignal;
  hydrogenParents: readonly number[];
  link: EngineLink;
  unheldStereo: readonly Engine3DUnheldStereo[];
}

class Controller implements AtomPullSession {
  readonly drawnAtomCount: number;
  readonly atomCount: number;
  readonly unheldStereo: readonly Engine3DUnheldStereo[];
  state: AtomPullState;
  private readonly listeners = new Set<(state: AtomPullState) => void>();
  private readonly idleWaiters: ((state: AtomPullState) => void)[] = [];
  private readonly quietWaiters: ((state: AtomPullState) => void)[] = [];
  private readonly checkStereo: (full: Float64Array) => string | undefined;
  private readonly scheduleFrame: (callback: () => void) => () => void;
  private readonly trace?: (event: AtomPullTrace) => void;
  /** The shape reported last: every coordinate here passed the stereo check. */
  private shown: Float64Array;
  /** The engine is known to hold exactly `shown` (when no pull is under way). */
  private engineHoldsShown = true;
  private link: EngineLink;
  private pull?: Pull;
  private queued?: { atom: number; target?: AtomPullVec3 };
  private busy = false;
  private closed = false;
  private reaskDue = false;
  private cancelReask?: () => void;
  private putBack?: string;
  private closedReason?: string;

  constructor(private readonly init: ControllerInit) {
    this.drawnAtomCount = init.drawnCount;
    this.atomCount = init.atomIds.length;
    this.unheldStereo = init.unheldStereo;
    this.checkStereo = init.check;
    this.scheduleFrame = init.options.scheduleFrame ?? defaultScheduleFrame;
    this.trace = init.options.trace;
    this.shown = init.shape.slice();
    this.link = init.link;
    this.state = this.snapshot("ready", 0);
  }

  subscribe(listener: (state: AtomPullState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  grab(atom: number): boolean {
    if (this.closed || !Number.isInteger(atom) || atom < 0 || atom >= this.atomCount) return false;
    const pull = this.pull;
    if (pull && !pull.ending) pull.ending = "release";
    if (pull || !this.engineHoldsShown || this.busy) {
      // It begins once the last pull has settled, from the shape that leaves.
      this.queued = { atom };
    } else {
      this.beginPull(atom);
    }
    this.report();
    void this.pump();
    return true;
  }

  aim(point: AtomPullVec3): void {
    if (this.closed || point.length !== 3 || !point.every(Number.isFinite)) return;
    const target: AtomPullVec3 = [point[0], point[1], point[2]];
    if (this.queued) {
      this.queued.target = target;
      this.report();
      return;
    }
    const pull = this.pull;
    if (!pull || pull.ending || pull.failed) return;
    pull.target = target;
    pull.targetSerial += 1;
    if (!pull.started && distance(target, pull.start) > Engine3DPullStartAngstroms) pull.started = true;
    this.stopReasking();
    this.report();
    void this.pump();
  }

  release(): void {
    if (this.closed) return;
    if (this.queued) {
      // Released before it could begin: nothing was pulled.
      this.queued = undefined;
      this.report();
      void this.pump();
      return;
    }
    const pull = this.pull;
    if (!pull || pull.ending) return;
    pull.ending = "release";
    this.stopReasking();
    this.report();
    void this.pump();
  }

  cancel(): void {
    if (this.closed) return;
    this.queued = undefined;
    const pull = this.pull;
    if (pull) pull.ending = "cancel";
    this.stopReasking();
    this.report();
    void this.pump();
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

  private closeWith(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closedReason = reason;
    this.pull = undefined;
    this.queued = undefined;
    this.stopReasking();
    void this.link.stop();
    this.report();
    this.notifyIdle();
  }

  private idle(): boolean {
    return this.closed || (!this.busy && !this.pull && !this.queued && this.engineHoldsShown);
  }

  private notifyIdle(): void {
    if (this.closed || !this.busy) for (const resolve of this.quietWaiters.splice(0)) resolve(this.state);
    if (!this.idle()) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve(this.state);
  }

  private beginPull(atom: number): void {
    this.putBack = undefined;
    this.pull = {
      atom, prePull: this.shown.slice(), start: point(this.shown, atom),
      targetSerial: 0, sentSerial: 0, answeredSerial: 0, started: false, began: false
    };
  }

  /** Runs the next step until there is none; one request at a time. */
  private async pump(): Promise<void> {
    if (this.busy || this.closed) return;
    this.busy = true;
    try {
      for (let step = this.nextStep(); step && !this.closed; step = this.nextStep()) await step();
    } catch (error) {
      this.closeWith(`the 3D engine stopped: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.busy = false;
    }
    this.report();
    this.notifyIdle();
  }

  private nextStep(): (() => Promise<void>) | undefined {
    const pull = this.pull;
    if (!this.engineHoldsShown && (!pull || !pull.began)) return () => this.reseed();
    if (pull) {
      if (pull.failed) return () => this.putBackFailedPull(pull);
      if (!pull.began) {
        if (pull.ending) return async () => this.endUnbegunPull();
        return pull.started ? () => this.begin(pull) : undefined;
      }
      // A release lands where the pointer was last: its newest position goes out once first.
      if (pull.targetSerial !== pull.sentSerial && pull.ending !== "cancel") return () => this.frame(pull);
      if (pull.ending) return () => this.end(pull);
      if (this.reaskDue) {
        this.reaskDue = false;
        return () => this.frame(pull);
      }
      return undefined;
    }
    const queued = this.queued;
    if (queued) {
      return async () => {
        this.queued = undefined;
        this.beginPull(queued.atom);
        this.report();
        if (queued.target) this.aim(queued.target);
      };
    }
    return undefined;
  }

  private async begin(pull: Pull): Promise<void> {
    const atomId = this.init.atomIds[pull.atom]!;
    const answer = await this.engineCall(link => link.request((requestId, sessionId) => ({
      protocolVersion: Engine3DProtocolVersion, type: "beginDrag", requestId, sessionId, atomId
    }), this.init.timeouts.frameMs));
    if (this.pull !== pull) return;
    if (!answer?.ok) {
      pull.failed = answer?.error ?? "the 3D engine stopped";
      return;
    }
    pull.began = true;
  }

  private async frame(pull: Pull): Promise<void> {
    const serial = pull.targetSerial;
    const target = pull.target!;
    pull.sentSerial = serial;
    const atomId = this.init.atomIds[pull.atom]!;
    const started = performance.now();
    const answer = await this.engineCall(link => link.request((requestId, sessionId) => ({
      protocolVersion: Engine3DProtocolVersion, type: "updateDrag", requestId, sessionId, atomId,
      target: { x: target[0], y: target[1], z: target[2] }
    }), this.init.timeouts.frameMs));
    // Late: the pull it answers is gone. Nothing of it is applied.
    if (this.closed || this.pull !== pull) return;
    const result = answer?.ok ? parseEngine3DUpdateDragResult(answer.result) : undefined;
    const coords = answer?.ok && answer.coords ? engine3dCoordsInAtomOrder(this.init.atomIds, answer.coords) : undefined;
    if (!answer?.ok || !result || !coords) {
      pull.failed = !answer ? "the 3D engine stopped"
        : !answer.ok ? answer.error ?? "the 3D engine refused the pull"
          : "the 3D engine returned coordinates that are not finite";
      return;
    }
    const refusal = this.checkStereo(coords);
    if (!refusal) this.shown = coords;
    pull.refusal = refusal;
    pull.heldBy = refusal ? "stereo" : result.heldBy;
    // What the engine is asked to keep going after is its own reason, not the check's.
    const engineHold = result.heldBy;
    pull.answeredSerial = serial;
    this.trace?.({ kind: "frame", ms: performance.now() - started, shown: !refusal, atomToTarget: result.atomToTarget,
      ...(engineHold ? { heldBy: engineHold } : {}), ...(refusal ? { refusal } : {}) });
    this.report();
    if (pull.ending || pull.targetSerial !== serial) return;
    if (engineHold !== undefined && engineHold !== "reach") this.scheduleReask();
  }

  private async end(pull: Pull): Promise<void> {
    this.stopReasking();
    const atomId = this.init.atomIds[pull.atom]!;
    const started = performance.now();
    const answer = await this.engineCall(link => link.request((requestId, sessionId) => ({
      protocolVersion: Engine3DProtocolVersion, type: "endDrag", requestId, sessionId, atomId,
      ...(pull.ending === "cancel" ? { cancelled: true } : {})
    }), this.init.timeouts.settleMs));
    if (this.closed || this.pull !== pull) return;
    const settled = answer?.ok && answer.coords ? engine3dCoordsInAtomOrder(this.init.atomIds, answer.coords) : undefined;
    // Read after the answer: a cancel while the release was out wins.
    const keep = pull.started && pull.ending === "release";
    let outcome: "kept" | "unchanged" | "cancelled" | "put-back" = pull.started ? "cancelled" : "unchanged";
    let reason: string | undefined;
    if (!settled) {
      reason = !answer ? "the 3D engine stopped" : !answer.ok ? answer.error ?? "the 3D engine refused to settle"
        : "the 3D engine returned coordinates that are not finite";
    } else if (keep) {
      reason = this.checkStereo(settled);
    }
    if (keep && settled && !reason) {
      this.shown = settled;
      outcome = "kept";
    } else {
      this.shown = pull.prePull;
      if (keep || !settled) {
        outcome = pull.started ? "put-back" : "unchanged";
        if (pull.started) this.putBack = reason;
      }
    }
    this.engineHoldsShown = !!settled && this.link.alive && sameShape(settled, this.shown);
    this.trace?.({ kind: "settle", ms: performance.now() - started, outcome, ...(reason ? { reason } : {}) });
    this.pull = undefined;
    this.report();
  }

  private async endUnbegunPull(): Promise<void> {
    // Nothing was sent, so nothing moved.
    this.pull = undefined;
    this.report();
  }

  private async putBackFailedPull(pull: Pull): Promise<void> {
    this.stopReasking();
    const reason = pull.failed!;
    if (pull.began && this.link.alive) {
      const atomId = this.init.atomIds[pull.atom]!;
      await this.engineCall(link => link.request((requestId, sessionId) => ({
        protocolVersion: Engine3DProtocolVersion, type: "endDrag", requestId, sessionId, atomId, cancelled: true
      }), this.init.timeouts.settleMs));
    }
    if (this.closed || this.pull !== pull) return;
    this.shown = pull.prePull;
    this.putBack = reason;
    this.engineHoldsShown = false;
    this.trace?.({ kind: "settle", ms: 0, outcome: "put-back", reason });
    this.pull = undefined;
    this.report();
  }

  /** Puts the engine on `shown`: a new seed in this session, else a new session. */
  private async reseed(): Promise<void> {
    const started = performance.now();
    const shape = this.shown;
    const { transport, input, atomIds, signal, timeouts } = this.init;
    let restarted = false;
    try {
      if (!this.link.alive) throw new EngineGone("the 3D engine session has ended");
      this.link = (await startOnShape(transport, input, atomIds, shape, signal, timeouts.startMs, false, this.link)).link;
    } catch (error) {
      if (this.closed) return;
      if (!(error instanceof EngineGone)) throw error;
      restarted = true;
      await this.link.stop();
      this.link = (await startOnShape(transport, input, atomIds, shape, signal, timeouts.startMs, false)).link;
    }
    if (this.closed) {
      void this.link.stop();
      return;
    }
    this.engineHoldsShown = true;
    this.trace?.({ kind: "reseed", ms: performance.now() - started, restarted });
  }

  /** The answer, or undefined when the session is gone; any other failure is the caller's. */
  private async engineCall(call: (link: EngineLink) => Promise<EngineAnswer>): Promise<EngineAnswer | undefined> {
    try {
      return await call(this.link);
    } catch (error) {
      if (error instanceof EngineGone) return undefined;
      throw error;
    }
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

  private phase(): AtomPullPhase {
    if (this.closed) return "closed";
    const pull = this.pull;
    if (pull && !pull.ending && !pull.failed) return "pulling";
    return pull || this.queued || !this.engineHoldsShown ? "settling" : "ready";
  }

  private snapshot(phase: AtomPullPhase, revision: number): AtomPullState {
    const n = this.drawnAtomCount * 3;
    const pull = this.pull;
    const active = pull && !pull.ending && !pull.failed ? pull : undefined;
    const heldAtom = this.queued?.atom ?? active?.atom;
    const target = this.queued ? this.queued.target : active?.target;
    const heldPosition = heldAtom === undefined ? undefined : point(this.shown, heldAtom);
    const gap = active && target && heldPosition ? {
      distance: distance(heldPosition, target),
      ...(active.answeredSerial === active.targetSerial && active.heldBy ? { heldBy: active.heldBy } : {})
    } : undefined;
    return {
      phase,
      revision,
      drawn: this.shown.slice(0, n),
      hydrogens: this.shown.slice(n),
      hydrogenParents: this.init.hydrogenParents,
      ...(heldAtom === undefined ? {} : { heldAtom, heldPosition }),
      ...(target ? { target } : {}),
      ...(gap ? { gap } : {}),
      ...(this.putBack ? { putBack: this.putBack } : {}),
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

function point(shape: ArrayLike<number>, atom: number): AtomPullVec3 {
  return [shape[3 * atom]!, shape[3 * atom + 1]!, shape[3 * atom + 2]!];
}

function distance(a: AtomPullVec3, b: AtomPullVec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function sameShape(a: Float64Array, b: Float64Array): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

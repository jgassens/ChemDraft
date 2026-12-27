/**
 * Test support for the live model: a session that reports as the real one and answers only when the test says,
 * a clock and display frames run by hand, a surface that keeps what it was given, and an owner that keeps what it
 * was told.
 */
import type { Model3dRecordV1, MoleculeObject } from "@chemdraft/chem-core";
import { Engine3DPullStartAngstroms } from "@chemdraft/engine3d-api";
import { ensureRdkit } from "@chemdraft/rdkit-adapter";
import type {
  AtomPullHydrogenPlacer, AtomPullOpening, AtomPullOptions, AtomPullSession, AtomPullState, AtomPullVec3
} from "../atomPull/atomPullController";
import { atomPullStandIns, type AtomPullUnavailableCode } from "../atomPull/engineInput";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { quatFromAxisAngle } from "../interaction/rotation3d";
import type { FirstModel3dShapeOptions, FirstModel3dShapeResult } from "./firstShape";
import type { LiveModel3dOwner } from "./liveModel";
import type { LiveModel3dPicture, LiveModel3dSurface } from "./livePaint";
import { drawingScale } from "./liveFrame";
import { model3dDrawingView } from "./view";

interface FakeGesture {
  atom: number;
  ending?: "release" | "cancel";
  /** The whole shape from before the pull, once the engine began it. */
  prePull?: Float64Array;
  target?: AtomPullVec3;
}

/**
 * A session that reports as `atomPullController`'s does, with the engine's answers given by the test. As there:
 * - grab, aim, release and cancel report at once what they change (a release or cancel with no gesture reports
 *   nothing);
 * - the engine begins a pull only once the pointer wants the atom more than `Engine3DPullStartAngstroms` from where
 *   it is shown, and only on a shape it holds; a grab let go before that resolves by itself, a moment later, with
 *   nothing moved;
 * - the shape a settle or a cancel comes to arrives only when the test answers (`answer`); a put-back of a release
 *   stays `settling` until the engine took the shape again (`reseed`), as does a failure (`drop`);
 * - an optimization chunk can be out (`sendChunk`): stopped meanwhile, the session reports ready at once, and when
 *   the chunk comes back (`chunk`) settling until `reseed`, then ready, the shape unchanged throughout.
 * Every call is noted.
 */
export class FakeSession implements AtomPullSession {
  readonly drawnAtomCount: number;
  readonly atomCount: number;
  readonly standInAtoms: readonly number[];
  readonly standInHydrogens: readonly number[];
  readonly unheldStereo = [];
  state: AtomPullState;
  readonly calls: string[] = [];
  readonly aims: AtomPullVec3[] = [];
  closed = false;
  private listeners = new Set<(state: AtomPullState) => void>();
  private gestures: FakeGesture[] = [];
  /** Drawn atoms, then the added hydrogens. */
  private shown: Float64Array;
  private readonly parents: readonly number[];
  private engineHoldsShown = true;
  private optimizing = false;
  /** An optimization chunk the engine has not answered yet. */
  private chunkOut = false;
  private extra: { -readonly [K in keyof AtomPullState]?: AtomPullState[K] } = {};
  /** As the real session counts them: every gesture that left its list. */
  private ended = 0;
  private readonly observe?: (state: AtomPullState, atRest: boolean) => void;

  constructor(drawn: Float64Array, hydrogens: Float64Array, parents: readonly number[], options: FakeSessionOptions = {}) {
    this.drawnAtomCount = drawn.length / 3;
    this.atomCount = this.drawnAtomCount + parents.length;
    this.parents = parents;
    this.standInAtoms = options.standInAtoms ?? [];
    this.standInHydrogens = parents.flatMap((parent, h) => this.standInAtoms.includes(parent) ? [this.drawnAtomCount + h] : []);
    this.observe = options.observe;
    this.shown = new Float64Array(drawn.length + hydrogens.length);
    this.shown.set(drawn);
    this.shown.set(hydrogens, drawn.length);
    this.state = this.snapshot(0);
  }

  /** Someone listens to it. */
  get listened(): boolean {
    return this.listeners.size > 0;
  }
  subscribe(listener: (state: AtomPullState) => void) {
    this.listeners.add(listener);
    if (!this.closed) this.observe?.(this.state, this.atRest());
    return () => { this.listeners.delete(listener); };
  }
  grab(atom: number) {
    this.calls.push(`grab ${atom}`);
    if (this.closed || !Number.isInteger(atom) || atom < 0 || atom >= this.atomCount) return false;
    if (this.optimizing) {
      this.optimizing = false;
      this.extra.optimizationReason = "optimization interrupted by a pull";
    }
    const last = this.gestures.at(-1);
    if (last) last.ending ??= "release";
    this.gestures.push({ atom });
    delete this.extra.putBack;
    this.report();
    this.later();
    return true;
  }
  aim(point: AtomPullVec3) {
    this.calls.push("aim");
    this.aims.push(point);
    const gesture = this.gestures.at(-1);
    if (!gesture || gesture.ending) return;
    gesture.target = point;
    this.advance();
    this.report();
  }
  release() {
    this.calls.push("release");
    const gesture = this.gestures.at(-1);
    if (!gesture || gesture.ending) return;
    gesture.ending = "release";
    this.report();
    this.later();
  }
  cancel() {
    this.calls.push("cancel");
    const gesture = this.gestures.at(-1);
    if (!gesture) {
      if (!this.optimizing) return;
      this.optimizing = false;
      this.extra.optimizationReason = "optimization cancelled";
      this.report();
      return;
    }
    if (gesture.ending === "cancel") return;
    gesture.ending = "cancel";
    this.report();
    this.later();
  }
  optimize() {
    this.calls.push("optimize");
    if (this.closed || this.optimizing) return;
    if (this.gestures.length) {
      this.extra.optimizationReason = "an atom is being pulled";
      this.report();
      return;
    }
    this.optimizing = true;
    this.report();
  }
  close() {
    this.calls.push("close");
    this.closeWith("closed");
  }
  whenIdle() { return Promise.resolve(this.state); }
  whenQuiet() { return Promise.resolve(this.state); }

  // ── The engine's side, as the test drives it ──

  /** The engine is still answering something: a pull, a settle, an optimization, a chunk, or a new seed. */
  busy(): boolean {
    return !this.closed && (this.gestures.length > 0 || this.optimizing || this.chunkOut || !this.engineHoldsShown);
  }
  /** A cancel would put something back: the newest gesture is still the engine's and not cancelled. */
  cancellable(): boolean {
    const newest = this.gestures.at(-1);
    return !this.closed && newest !== undefined && newest.ending !== "cancel";
  }
  /** The engine answers the oldest gesture it began that was let go: kept or put back, a cancel always put back. False when none waits. */
  answer(outcome: "kept" | "put-back" = "kept"): boolean {
    const gesture = this.gestures[0];
    if (this.closed || !gesture?.ending || !gesture.prePull) return false;
    if (gesture.ending === "cancel") {
      this.shown = gesture.prePull;
    } else if (outcome === "put-back") {
      // The engine settled elsewhere: it must take the shape from before the pull again.
      this.shown = gesture.prePull;
      this.engineHoldsShown = false;
      this.extra.putBack = "the test put it back";
    }
    this.gestures.shift();
    this.ended += 1;
    this.advance();
    this.report();
    return true;
  }
  /** A pull frame for the gesture under way: the shape moved by `by` Å along x, or as `change` says. */
  frame(change: number | Partial<Pick<AtomPullState, "drawn" | "hydrogens">> = 0.1): boolean {
    const gesture = this.gestures[0];
    if (this.closed || !gesture?.prePull || gesture.ending === "cancel") return false;
    this.reshape(change);
    this.report();
    return true;
  }
  /** A chunk of the optimization goes out; `chunk` or `converge` answers it. */
  sendChunk(): boolean {
    if (this.closed || !this.optimizing || this.chunkOut) return false;
    this.chunkOut = true;
    return true;
  }
  /** One optimization chunk. One that comes back after the optimization stopped is never shown: the engine is reseeded. */
  chunk(change: number | Partial<Pick<AtomPullState, "drawn" | "hydrogens">> = 0.05): boolean {
    if (this.closed) return false;
    if (this.chunkOut && !this.optimizing) {
      this.chunkOut = false;
      this.engineHoldsShown = false;
      this.report();
      return true;
    }
    if (!this.optimizing) return false;
    this.chunkOut = false;
    this.reshape(change);
    this.report();
    return true;
  }
  /** A chunk that fails the checks ends the run: nothing new is shown, and the engine takes the shown shape again (`reseed`). */
  refuseChunk(): boolean {
    if (this.closed || !this.optimizing) return false;
    this.optimizing = false;
    this.chunkOut = false;
    this.engineHoldsShown = false;
    this.extra.optimizationReason = "the test refused a chunk";
    this.report();
    return true;
  }
  /** The optimization settles. */
  converge(): boolean {
    if (this.closed || !this.optimizing) return false;
    this.optimizing = false;
    this.chunkOut = false;
    this.report();
    return true;
  }
  /** The engine fails during a pull: the shape from before it comes back at once, the engine starts anew (`reseed`). */
  drop(reason = "the engine failed"): boolean {
    const gesture = this.gestures[0];
    if (this.closed) return false;
    if (!gesture?.prePull) {
      this.closeWith(`the 3D engine stopped: ${reason}`);
      return true;
    }
    this.gestures.shift();
    this.ended += 1;
    this.shown = gesture.prePull;
    this.engineHoldsShown = false;
    this.extra.putBack = reason;
    this.report();
    return true;
  }
  /** The engine took the shape again after a put-back, a failure or a late chunk. */
  reseed(): boolean {
    if (this.closed || this.engineHoldsShown || this.chunkOut) return false;
    this.engineHoldsShown = true;
    this.advance();
    this.report();
    return true;
  }
  /** The engine can't go on: the session closes, as the real one does, on the shape from before any pull under way. */
  fail(reason = "the engine stopped"): void {
    const begun = this.gestures.find(gesture => gesture.prePull);
    if (begun) this.shown = begun.prePull!;
    this.closeWith(reason);
  }

  /** Something the engine reports that changes no phase: a gap, a putBack, or (as a frame or chunk) a shape. */
  send(change: Partial<Omit<AtomPullState, "phase" | "revision">>) {
    if (this.closed) return;
    const { drawn, hydrogens, ...rest } = change;
    if (drawn || hydrogens) this.reshape({ ...(drawn ? { drawn } : {}), ...(hydrogens ? { hydrogens } : {}) });
    for (const [key, value] of Object.entries(rest)) {
      if (value === undefined) delete (this.extra as Record<string, unknown>)[key];
      else (this.extra as Record<string, unknown>)[key] = value;
    }
    this.report();
  }

  /** The shape moved by `by` Å along x: an optimization chunk or a pull frame, whichever is under way. */
  moved(by: number, change: Partial<Omit<AtomPullState, "phase" | "revision">> = {}) {
    this.reshape(by);
    this.send(change);
  }

  /** The shape shown is one the engine has at rest: nothing let go waits, nothing optimizes, nothing held moved it. */
  private atRest(): boolean {
    if (this.closed) return true;
    if (this.optimizing || this.gestures.some(gesture => gesture.ending)) return false;
    const held = this.gestures[0];
    return !held?.prePull || sameNumbers(held.prePull, this.shown);
  }

  /** As the controller's own steps run a moment after the call that asked for them. */
  private later(): void {
    queueMicrotask(() => {
      if (this.closed) return;
      const before = this.gestures.length;
      this.advance();
      if (this.gestures.length !== before) this.report();
    });
  }

  /** Begins the oldest gesture the engine can take, or drops those let go before they began. */
  private advance(): void {
    for (let gesture = this.gestures[0]; gesture && !gesture.prePull; gesture = this.gestures[0]) {
      if (!this.engineHoldsShown || this.chunkOut) return;
      const at = this.shown.subarray(3 * gesture.atom, 3 * gesture.atom + 3);
      const far = gesture.target && Math.hypot(gesture.target[0] - at[0]!, gesture.target[1] - at[1]!, gesture.target[2] - at[2]!) >
        Engine3DPullStartAngstroms;
      if (gesture.ending !== "cancel" && far) {
        gesture.prePull = this.shown.slice();
        return;
      }
      if (!gesture.ending) return;
      this.gestures.shift();
      this.ended += 1;
    }
  }

  private reshape(change: number | Partial<Pick<AtomPullState, "drawn" | "hydrogens">>): void {
    const n = this.drawnAtomCount * 3;
    const next = this.shown.slice();
    if (typeof change === "number") {
      for (let i = 0; i < next.length; i += 3) next[i]! += change;
    } else {
      if (change.drawn) next.set(change.drawn, 0);
      if (change.hydrogens) next.set(change.hydrogens, n);
    }
    this.shown = next;
  }

  private closeWith(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.gestures = [];
    this.optimizing = false;
    this.chunkOut = false;
    this.extra.closedReason = reason;
    this.report();
    this.listeners.clear();
  }

  private phase(): AtomPullState["phase"] {
    if (this.closed) return "closed";
    const last = this.gestures.at(-1);
    if (this.gestures.length === 1 && !last!.ending) return "pulling";
    if (this.gestures.length || !this.engineHoldsShown) return "settling";
    return this.optimizing ? "optimizing" : "ready";
  }

  private snapshot(revision: number): AtomPullState {
    const n = this.drawnAtomCount * 3;
    const last = this.gestures.at(-1);
    const held = last && !last.ending ? last : undefined;
    return {
      ...this.extra,
      phase: this.phase(), revision, drawn: this.shown.slice(0, n), hydrogens: this.shown.slice(n), hydrogenParents: this.parents,
      endedPulls: this.ended,
      ...(held ? { heldAtom: held.atom } : {}), ...(held?.target ? { target: held.target } : {})
    };
  }

  private report(): void {
    if (this.state.phase === "closed") return;
    this.state = this.snapshot(this.state.revision + 1);
    // Only what someone listens to: a session closed unused never showed its shape.
    if (this.listeners.size) this.observe?.(this.state, this.atRest());
    for (const listener of [...this.listeners]) listener(this.state);
  }
}

function sameNumbers(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export interface FakeSessionOptions {
  /** Drawn atoms the engine has as stand-ins: their added hydrogens are hidden. */
  standInAtoms?: readonly number[];
  /** Sees every state of the session while it is listened to, before any listener does, and whether its shape is at rest. */
  observe?: (state: AtomPullState, atRest: boolean) => void;
}

/** A clock and display frames the test runs: `frame(ms)` moves the clock on and runs what waits for the next frame. */
export function manualTime() {
  let now = 0;
  let due: (() => void)[] = [];
  return {
    clock: () => now,
    schedule(callback: () => void) {
      due.push(callback);
      return () => { due = due.filter(entry => entry !== callback); };
    },
    waiting: () => due.length,
    /** Moves the clock on by `ms` and runs one display frame. */
    frame(ms = 16) {
      now += ms;
      const run = due;
      due = [];
      run.forEach(callback => callback());
    },
    set(ms: number) { now = ms; }
  };
}

export function recordingSurface() {
  const pictures: LiveModel3dPicture[] = [];
  let cleared = 0;
  const surface: LiveModel3dSurface = { draw: picture => { pictures.push(picture); }, clear: () => { cleared += 1; } };
  return { surface, pictures, last: () => pictures.at(-1), cleared: () => cleared };
}

export function recordingOwner() {
  const records: { record: Model3dRecordV1; label: string }[] = [];
  const statuses: string[] = [];
  let clicks = 0;
  const owner: LiveModel3dOwner = {
    record: (record, label) => { records.push({ record, label }); },
    status: message => { statuses.push(message); },
    clicked: () => { clicks += 1; }
  };
  return { owner, records, statuses, clicks: () => clicks };
}

/** A made-up 3D shape for a drawing: its atoms lifted off the page in a wave, at 30 page units per Å. */
export function fakeShape(molecule: MoleculeObject): Float64Array {
  return Float64Array.from(molecule.atoms.flatMap((atom, index) => [atom.x / 30, -atom.y / 30, 0.5 * Math.sin(index * 1.3)]));
}

/** Two hydrogens on the first atom and one on the second, 1.09 Å out in different directions. */
export function fakeHydrogens(drawn: Float64Array): { coords: Float64Array; parents: number[] } {
  const out = (atom: number, dx: number, dy: number, dz: number) => [drawn[3 * atom]! + dx, drawn[3 * atom + 1]! + dy, drawn[3 * atom + 2]! + dz];
  return { coords: Float64Array.from([...out(0, 0, 0, 1.09), ...out(0, 0.77, 0, -0.77), ...out(1, 0, -1.09, 0)]), parents: [0, 0, 1] };
}

/** `firstModel3dShape` as far as the live model sees it: a fresh shape of `fakeShape`, turned a little. */
export function fakeFirstShape(options: { calls?: FirstModel3dShapeOptions[]; wait?: Promise<void> } = {}) {
  return async (asked: FirstModel3dShapeOptions): Promise<FirstModel3dShapeResult> => {
    options.calls?.push(asked);
    await options.wait;
    if (asked.signal?.aborted) return { status: "unavailable", reason: "the view closed" };
    const coords = fakeShape(asked.molecule);
    return {
      status: "ready",
      shape: {
        source: "embedded", coords,
        view: model3dDrawingView({ rotation: quatFromAxisAngle([1, 0.2, 0], 0.3), unitsPerAngstrom: drawingScale(asked.molecule, coords), offset: { x: 0, y: 0 } })
      }
    };
  };
}

/**
 * `openAtomPull` with a `FakeSession` on the shape it is given (and its hydrogens, or `fakeHydrogens`). As the real
 * one does, a stand-in label's hydrogens are always placed afresh after the given ones, and hidden.
 */
export function fakeOpenPull(sessions: FakeSession[], options: {
  refuse?: string | (() => string | undefined); wait?: Promise<void> | (() => Promise<void> | undefined);
  observe?: (state: AtomPullState, atRest: boolean) => void;
  /** The code a refusal comes with; "no-engine" when left out. */
  refuseCode?: AtomPullUnavailableCode;
} = {}) {
  return async (asked: AtomPullOptions): Promise<AtomPullOpening> => {
    await (typeof options.wait === "function" ? options.wait() : options.wait);
    const refuse = typeof options.refuse === "function" ? options.refuse() : options.refuse;
    if (refuse) return { status: "unavailable", code: options.refuseCode ?? "no-engine", reason: refuse };
    const drawn = Float64Array.from(asked.coords);
    const standIns = atomPullStandIns(asked.molecule, serializeEngine3dMolfile(asked.molecule, [])).atoms;
    const given = asked.givenHydrogens ?? fakeHydrogens(drawn);
    const coords = [...given.coords];
    const parents = [...given.parents];
    if (asked.givenHydrogens) {
      for (const atom of standIns) {
        for (let k = 0; k < 3; k += 1) {
          parents.push(atom);
          coords.push(drawn[3 * atom]! + 0.6 * (k - 1), drawn[3 * atom + 1]! + 0.9, drawn[3 * atom + 2]! + 0.3 * k);
        }
      }
    }
    const session = new FakeSession(drawn, Float64Array.from(coords), parents, { standInAtoms: standIns, observe: options.observe });
    sessions.push(session);
    if (asked.signal?.aborted) session.close();
    return { status: "ready", session };
  };
}

/** RDKit's own hydrogens on a shape, placed in this thread, as the conformer worker would. */
export async function rdkitHydrogens(): Promise<AtomPullHydrogenPlacer> {
  const rdkit = await ensureRdkit();
  return async (molfile, shape) => ({ status: "placed", placement: placeHydrogensOnShape(rdkit, molfile, shape) });
}

/** Lets every waiting promise run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Test support for the live model: a session that does only what the test says, a clock and display frames run by
 * hand, a surface that keeps what it was given, and an owner that keeps what it was told.
 */
import type { Model3dRecordV1, MoleculeObject } from "@chemdraft/chem-core";
import type {
  AtomPullOpening, AtomPullOptions, AtomPullSession, AtomPullState, AtomPullVec3
} from "../atomPull/atomPullController";
import { quatFromAxisAngle } from "../interaction/rotation3d";
import type { FirstModel3dShapeOptions, FirstModel3dShapeResult } from "./firstShape";
import type { LiveModel3dOwner } from "./liveModel";
import type { LiveModel3dPicture, LiveModel3dSurface } from "./livePaint";
import { drawingScale } from "./liveFrame";
import { model3dDrawingView } from "./view";

/** A session whose answers the test gives: every call is noted, and states go out only when the test sends them. */
export class FakeSession implements AtomPullSession {
  readonly drawnAtomCount: number;
  readonly atomCount: number;
  readonly standInAtoms: readonly number[] = [];
  readonly standInHydrogens: readonly number[] = [];
  readonly unheldStereo = [];
  state: AtomPullState;
  readonly calls: string[] = [];
  readonly aims: AtomPullVec3[] = [];
  closed = false;
  private listeners = new Set<(state: AtomPullState) => void>();
  private prePull?: AtomPullState;

  constructor(drawn: Float64Array, hydrogens: Float64Array, parents: readonly number[]) {
    this.drawnAtomCount = drawn.length / 3;
    this.atomCount = this.drawnAtomCount + parents.length;
    this.state = { phase: "ready", revision: 0, drawn, hydrogens, hydrogenParents: parents };
  }

  subscribe(listener: (state: AtomPullState) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  grab(atom: number) {
    this.calls.push(`grab ${atom}`);
    if (this.closed) return false;
    this.prePull = this.state;
    this.send({ phase: "pulling", heldAtom: atom });
    return true;
  }
  aim(point: AtomPullVec3) {
    this.calls.push("aim");
    this.aims.push(point);
    this.send({ target: point });
  }
  release() {
    this.calls.push("release");
    this.send({ phase: "settling", heldAtom: undefined, target: undefined, gap: undefined });
  }
  cancel() {
    this.calls.push("cancel");
    if (this.state.phase === "optimizing") {
      this.send({ phase: "ready", optimizationReason: "optimization cancelled" });
    } else if (this.prePull) {
      const before = this.prePull;
      this.prePull = undefined;
      this.send({ phase: "ready", drawn: before.drawn, hydrogens: before.hydrogens, heldAtom: undefined, target: undefined, gap: undefined });
    }
  }
  optimize() {
    this.calls.push("optimize");
    this.send({ phase: "optimizing" });
  }
  close() {
    this.calls.push("close");
    this.closed = true;
    this.listeners.clear();
  }
  whenIdle() { return Promise.resolve(this.state); }
  whenQuiet() { return Promise.resolve(this.state); }

  /** A new state, as the engine's answer would bring it. */
  send(change: Partial<AtomPullState>) {
    if (this.closed) return;
    this.state = { ...this.state, ...change, revision: this.state.revision + 1 };
    for (const key of Object.keys(change) as (keyof AtomPullState)[]) if (change[key] === undefined) delete (this.state as Partial<AtomPullState>)[key];
    for (const listener of [...this.listeners]) listener(this.state);
  }

  /** The shape moved by `by` Å along x: an optimization chunk or a pull frame. */
  moved(by: number, change: Partial<AtomPullState> = {}) {
    this.send({ drawn: this.state.drawn.map((v, i) => i % 3 === 0 ? v + by : v), hydrogens: this.state.hydrogens.map((v, i) => i % 3 === 0 ? v + by : v), ...change });
  }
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

/** `openAtomPull` with a `FakeSession` on the shape it is given (and its hydrogens, or `fakeHydrogens`). */
export function fakeOpenPull(sessions: FakeSession[], options: { refuse?: string; wait?: Promise<void> } = {}) {
  return async (asked: AtomPullOptions): Promise<AtomPullOpening> => {
    await options.wait;
    if (options.refuse) return { status: "unavailable", code: "no-engine", reason: options.refuse };
    const drawn = Float64Array.from(asked.coords);
    const hydrogens = asked.givenHydrogens ?? fakeHydrogens(drawn);
    const session = new FakeSession(drawn, Float64Array.from(hydrogens.coords), hydrogens.parents);
    sessions.push(session);
    if (asked.signal?.aborted) session.close();
    return { status: "ready", session };
  };
}

/** Lets every waiting promise run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
}

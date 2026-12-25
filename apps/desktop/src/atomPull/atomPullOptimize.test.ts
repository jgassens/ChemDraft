// Optimization on the controller's fake transport: opt-in, one chunk per display frame, interruption,
// validation and recovery. The real engine covers the same paths in atomPullOptimize.real.test.ts.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openAtomPull, type AtomPullOptions, type AtomPullSession, type AtomPullState, type AtomPullTrace } from "./atomPullController";
import { directHydrogenPlacer, drawSmiles, fakeEngineTransport, manualFrames, spin3dShape, strictStereoCheck } from "./atomPullTestKit";

const LIMIT = { timeout: 60_000 };
const whole = (state: AtomPullState) => Float64Array.from([...state.drawn, ...state.hydrogens]);
let molecule: MoleculeObject;
let coords: Float64Array;
let checkStereo: (drawn: Float64Array) => string | undefined;
let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;

beforeAll(async () => {
  installNodeRdkitModuleLoader();
  const rdkit = await ensureRdkit();
  molecule = drawSmiles(rdkit, "C[C@H](N)C(=O)O");
  coords = await spin3dShape(molecule);
  checkStereo = await strictStereoCheck(molecule);
  placeHydrogens = await directHydrogenPlacer();
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Fake = ReturnType<typeof fakeEngineTransport>;
async function open(fake: Fake, extra: Partial<AtomPullOptions> = {}) {
  const frames = manualFrames();
  const opening = await openAtomPull({
    molecule, coords, checkStereo, placeHydrogens, transport: fake.transport,
    engineStatus: async () => undefined, scheduleFrame: frames.schedule, ...extra
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  const states: AtomPullState[] = [];
  opening.session.subscribe(state => states.push(state));
  return { session: opening.session, frames, states };
}

const optimizeRequests = (fake: Fake) => fake.requests.filter(request => request.type === "optimizeStep");
const point = (session: AtomPullSession, atom: number) => {
  const shape = whole(session.state);
  return [shape[3 * atom]!, shape[3 * atom + 1]!, shape[3 * atom + 2]!] as const;
};

async function finishOptimization(session: AtomPullSession, frames: ReturnType<typeof manualFrames>) {
  const done = session.whenIdle();
  for (let frame = 0; frame < 20 && session.state.phase !== "ready"; frame += 1) {
    expect(frames.flush()).toBe(true);
    await session.whenQuiet();
  }
  return done;
}

describe("optimization is opt-in", () => {
  it("does not ask for or show an optimized shape until optimize is called", LIMIT, async () => {
    const fake = fakeEngineTransport();
    const { session, frames } = await open(fake);
    const before = whole(session.state);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(frames.flush()).toBe(false);
    expect(optimizeRequests(fake)).toHaveLength(0);
    expect(Array.from(whole(session.state))).toEqual(Array.from(before));
    session.optimize();
    expect(session.state.phase).toBe("optimizing");
    expect(optimizeRequests(fake)).toHaveLength(0);
    const after = await finishOptimization(session, frames);
    expect(after.phase).toBe("ready");
    expect(after.optimizationStopReason).toBe("converged");
    expect(after.optimizationReason).toBeUndefined();
    expect(optimizeRequests(fake)).toHaveLength(3);
    expect(after.drawn[2]).toBeCloseTo(before[2]! + 0.03, 12);
    session.close();
  });

  it("keeps every chunk checked and reports one optimizing state per kept unsettled chunk", LIMIT, async () => {
    const fake = fakeEngineTransport();
    const { session, frames, states } = await open(fake);
    session.optimize();
    await finishOptimization(session, frames);
    expect(states.filter(state => state.phase === "optimizing" && state.drawn[2] !== coords[2])).toHaveLength(2);
    expect(states.every(state => checkStereo(state.drawn) === undefined)).toBe(true);
    session.close();
  });
});

describe("a pull, cancel and close own the ending", () => {
  it("a grab before the first chunk prevents it, and releasing does not restart it", LIMIT, async () => {
    const fake = fakeEngineTransport();
    const { session, frames } = await open(fake);
    session.optimize();
    session.grab(0);
    const at = point(session, 0);
    session.aim([at[0] + 0.5, at[1], at[2]]);
    session.release();
    const after = await session.whenIdle();
    expect(after.phase).toBe("ready");
    expect(optimizeRequests(fake)).toHaveLength(0);
    expect(frames.flush()).toBe(false);
    session.close();
  });

  it("a grab during a chunk discards it, takes over, and never resumes after release", LIMIT, async () => {
    const fake = fakeEngineTransport();
    const { session, frames } = await open(fake);
    const before = whole(session.state);
    fake.hold("optimizeStep");
    session.optimize();
    frames.flush();
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(optimizeRequests(fake)).toHaveLength(1);
    session.grab(0);
    const at = point(session, 0);
    session.aim([at[0], at[1] + 0.5, at[2]]);
    fake.releaseHeld();
    await session.whenQuiet();
    expect(session.state.phase).toBe("pulling");
    expect(Array.from(whole(session.state))).not.toEqual(Array.from(before));
    session.release();
    await session.whenIdle();
    expect(optimizeRequests(fake)).toHaveLength(1);
    expect(frames.flush()).toBe(false);
    session.close();
  });

  it("cancel during a chunk keeps the last good shape and ends the run", LIMIT, async () => {
    const fake = fakeEngineTransport();
    const { session, frames } = await open(fake);
    const before = whole(session.state);
    fake.hold("optimizeStep");
    session.optimize();
    frames.flush();
    await new Promise(resolve => setTimeout(resolve, 5));
    session.cancel();
    fake.releaseHeld();
    const after = await session.whenIdle();
    expect(after.phase).toBe("ready");
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(optimizeRequests(fake)).toHaveLength(1);
    session.close();
  });

  it("close during a chunk stops everything and applies nothing late", LIMIT, async () => {
    const fake = fakeEngineTransport();
    const { session, frames, states } = await open(fake);
    fake.hold("optimizeStep");
    session.optimize();
    frames.flush();
    await new Promise(resolve => setTimeout(resolve, 5));
    session.close();
    const reported = states.length;
    fake.releaseHeld();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(session.state.phase).toBe("closed");
    expect(states).toHaveLength(reported);
    expect(fake.stopped).toBe(true);
  });
});

describe("a bad chunk is never shown", () => {
  it.each(["stereo", "coordinates", "energy", "engine"] as const)("%s", LIMIT, async kind => {
    const fake = fakeEngineTransport({
      change: (request, messages) => {
        if (request.type !== "optimizeStep") return;
        const response = messages.find(message => message.type === "response")!;
        if (kind === "engine") Object.assign(response, { ok: false, error: "UFF stopped", result: undefined });
        const event = messages.find(message => message.type === "event" && message.coords3dByAtomId);
        if (kind === "stereo" && event) {
          for (const value of Object.values(event.coords3dByAtomId as Record<string, { z: number }>)) value.z = -value.z;
        }
        if (kind === "coordinates" && event) {
          const first = Object.values(event.coords3dByAtomId as Record<string, { x: number }>)[0]!;
          first.x = Number.NaN;
        }
        if (kind === "energy") {
          const energy = messages.find(message => message.eventType === "energyChanged");
          if (energy) energy.energy = null;
        }
      }
    });
    const { session, frames, states } = await open(fake);
    const before = whole(session.state);
    session.optimize();
    const after = await finishOptimization(session, frames);
    expect(after.phase).toBe("ready");
    expect(after.optimizationReason).toBeDefined();
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(states.every(state => whole(state).every(Number.isFinite) && checkStereo(state.drawn) === undefined)).toBe(true);
    expect(optimizeRequests(fake)).toHaveLength(1);
    session.close();
  });
});

type FakeMessages = Parameters<NonNullable<NonNullable<Parameters<typeof fakeEngineTransport>[0]>["change"]>>[1];
const HYDROGEN_ON_ATOM = "Rejected UFF step because it left a hydrogen on another atom.";

/** The answer of a step the engine undid: no coordinates, a warning, and not the end of the run. */
function undo(messages: FakeMessages) {
  const response = messages.find(message => message.type === "response")!;
  const energy = (response.result as { energy?: number }).energy;
  response.result = { iterationsRun: 10, energy, maxAtomMove: 0, settled: false, warning: "Rejected UFF step because it would invert or flatten a stereocenter." };
  messages.splice(messages.findIndex(message => message.type === "event" && message.coords3dByAtomId), 1);
}

/** The engine's end on going back to its last acceptable shape: `refused`, with that shape's coordinates. */
function refuseWithShape(messages: FakeMessages) {
  const response = messages.find(message => message.type === "response")!;
  const energy = (response.result as { energy?: number }).energy;
  response.result = { iterationsRun: 1, energy, maxAtomMove: 0.01, settled: true, stopReason: "refused", warning: HYDROGEN_ON_ATOM };
  const field = messages.find(message => message.eventType === "energyChanged")!;
  Object.assign(field, { forceField: { ...(field.forceField as object), status: "guarded", warning: HYDROGEN_ON_ATOM } });
}

describe("an undone step does not end the run", () => {
  it("keeps the shown shape, asks for a shorter next chunk, and goes on to the end", LIMIT, async () => {
    let steps = 0;
    const fake = fakeEngineTransport({ change: (request, messages) => {
      if (request.type === "optimizeStep" && ++steps === 1) undo(messages);
    } });
    const traces: AtomPullTrace[] = [];
    const { session, frames, states } = await open(fake, { trace: event => traces.push(event) });
    const before = whole(session.state);
    session.optimize();
    frames.flush();
    await session.whenQuiet();
    expect(session.state.phase).toBe("optimizing");
    expect(Array.from(whole(session.state))).toEqual(Array.from(before));
    expect(traces.at(-1)).toMatchObject({ kind: "optimize", shown: false, settled: false });
    const after = await finishOptimization(session, frames);
    expect(after.optimizationStopReason).toBe("converged");
    expect(after.optimizationReason).toBeUndefined();
    const sent = optimizeRequests(fake) as { iterations?: number }[];
    expect(sent.length).toBeGreaterThan(1);
    expect(sent[1]!.iterations).toBe(Math.floor(sent[0]!.iterations! / 4));
    // No reseed: the engine was still on the shape shown.
    expect(fake.types().filter(type => type === "createSession")).toHaveLength(1);
    expect(states.every(state => checkStereo(state.drawn) === undefined)).toBe(true);
    session.close();
  });

  it("ends with a plain reason after six undone in a row, on the last good shape", LIMIT, async () => {
    const fake = fakeEngineTransport({ change: (request, messages) => { if (request.type === "optimizeStep") undo(messages); } });
    const { session, frames } = await open(fake);
    const before = whole(session.state);
    session.optimize();
    const after = await finishOptimization(session, frames);
    expect(after.phase).toBe("ready");
    expect(after.optimizationStopReason).toBeUndefined();
    expect(after.optimizationReason).toBe("UFF could not take a step that keeps the shape (6 in a row were undone): " +
      "Rejected UFF step because it would invert or flatten a stereocenter.");
    expect(optimizeRequests(fake)).toHaveLength(6);
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(frames.flush()).toBe(false);
    session.close();
  });
});

describe("the engine's last acceptable shape", () => {
  it("is shown and kept, with the engine's reason, when it passes the checks", LIMIT, async () => {
    let steps = 0;
    let returned: Float64Array | undefined;
    const fake = fakeEngineTransport({ change: (request, messages) => {
      if (request.type !== "optimizeStep" || ++steps !== 2) return;
      refuseWithShape(messages);
      const event = messages.find(message => message.type === "event" && message.coords3dByAtomId)!;
      returned = Float64Array.from(Object.values(event.coords3dByAtomId as Record<string, { x: number; y: number; z: number }>)
        .flatMap(({ x, y, z }) => [x, y, z]));
    } });
    const { session, frames } = await open(fake);
    session.optimize();
    const after = await finishOptimization(session, frames);
    expect(after.optimizationStopReason).toBe("refused");
    expect(after.optimizationReason).toBe(HYDROGEN_ON_ATOM);
    expect(Array.from(whole(after))).toEqual(Array.from(returned!));
    expect(checkStereo(after.drawn)).toBeUndefined();
    expect(fake.types().filter(type => type === "createSession")).toHaveLength(1);
    session.close();
  });

  it("is not shown when it fails the stereo check", LIMIT, async () => {
    let steps = 0;
    const fake = fakeEngineTransport({ change: (request, messages) => {
      if (request.type !== "optimizeStep" || ++steps !== 2) return;
      refuseWithShape(messages);
      const event = messages.find(message => message.type === "event" && message.coords3dByAtomId)!;
      for (const value of Object.values(event.coords3dByAtomId as Record<string, { z: number }>)) value.z = -value.z;
    } });
    const { session, frames, states } = await open(fake);
    session.optimize();
    frames.flush();
    await session.whenQuiet();
    const kept = whole(session.state);
    const after = await finishOptimization(session, frames);
    expect(after.optimizationReason).toMatch(/would invert|turn over/);
    expect(Array.from(whole(after))).toEqual(Array.from(kept));
    expect(states.every(state => checkStereo(state.drawn) === undefined)).toBe(true);
    session.close();
  });
});

describe("stored hydrogens and worker recovery", () => {
  it("uses given ordinary hydrogen positions without calling the worker", LIMIT, async () => {
    const first = await open(fakeEngineTransport());
    const givenHydrogens = {
      coords: first.session.state.hydrogens.slice(),
      parents: [...first.session.state.hydrogenParents]
    };
    first.session.close();
    const second = await open(fakeEngineTransport(), {
      givenHydrogens,
      placeHydrogens: async () => { throw new Error("the worker must not be called"); }
    });
    expect(Array.from(second.session.state.hydrogens)).toEqual(Array.from(givenHydrogens.coords));
    expect(second.session.state.hydrogenParents).toEqual(givenHydrogens.parents);
    second.session.close();
  });

  it("refuses stored hydrogens whose counts do not match the drawing", LIMIT, async () => {
    const opening = await openAtomPull({
      molecule, coords, checkStereo, transport: fakeEngineTransport().transport, engineStatus: async () => undefined,
      givenHydrogens: { coords: new Float64Array(3), parents: [0] },
      placeHydrogens: async () => { throw new Error("the worker must not be called"); }
    });
    expect(opening).toMatchObject({ status: "unavailable", code: "hydrogens", reason: "the stored hydrogens don't match C1" });
  });

  it("retries once when another request replaced the conformer worker", LIMIT, async () => {
    let calls = 0;
    const { session } = await open(fakeEngineTransport(), {
      placeHydrogens: async (molfile, shape, signal) => {
        if (calls++ === 0) return { status: "failed", message: "conformer worker restarted to cancel another request" };
        return placeHydrogens(molfile, shape, signal);
      }
    });
    expect(calls).toBe(2);
    expect(session.state.hydrogenParents).toHaveLength(7);
    session.close();
  });
});

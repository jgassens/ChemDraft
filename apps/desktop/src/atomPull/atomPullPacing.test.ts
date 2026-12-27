// How an optimization is paced, on the fake engine with a clock and display frames the test runs: each chunk is
// sized by the engine's own time, never by a round trip that holds the page's drawing; a slow page gives the
// engine its longer frame; a run past the animation's limit goes on without frames and is drawn once at its end,
// every chunk checked. The real engine on slow pages: atomPullSettling.real.test.ts.
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { Engine3DRequest } from "@chemdraft/engine3d-api";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  OPTIMIZE_ANIMATION_LIMIT_MS, openAtomPull, type AtomPullOptions, type AtomPullSession, type AtomPullState, type AtomPullTrace
} from "./atomPullController";
import { directHydrogenPlacer, drawSmiles, fakeEngineTransport, spin3dShape, strictStereoCheck } from "./atomPullTestKit";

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

/** A clock and display frames the test runs: `frame(ms)` moves the clock on and runs what waits for the next frame. */
function clockedFrames() {
  let now = 0;
  let due: (() => void)[] = [];
  return {
    clock: () => now,
    schedule(callback: () => void) {
      due.push(callback);
      return () => { due = due.filter(entry => entry !== callback); };
    },
    waiting: () => due.length,
    frame(ms: number): boolean {
      now += ms;
      const run = due;
      due = [];
      run.forEach(callback => callback());
      return run.length > 0;
    }
  };
}

/**
 * A run of `steps` chunks on the fake engine, the last converged, each moving every atom 0.001 Å along x (a shift,
 * so no stereo changes); `undo` names steps the engine undoes. `edit` may change a step's messages further.
 */
function longRun(steps: number, options: {
  undo?: readonly number[]; edit?: (step: number, messages: Record<string, unknown>[]) => void;
  engineMs?: (request: Engine3DRequest) => number | undefined; answerDelayMs?: number;
} = {}) {
  let asked = 0;
  const fake = fakeEngineTransport({
    ...(options.engineMs ? { engineMs: options.engineMs } : {}),
    ...(options.answerDelayMs ? { answerDelayMs: options.answerDelayMs } : {}),
    change(request, messages) {
      if (request.type !== "optimizeStep") return;
      asked += 1;
      const response = messages.find(message => message.type === "response")!;
      const iterationsRun = request.iterations ?? 10;
      if (options.undo?.includes(asked)) {
        response.result = { iterationsRun, maxAtomMove: 0, settled: false, warning: "the test undid the step" };
        messages.splice(1);
      } else {
        const settled = asked >= steps;
        response.result = { iterationsRun, energy: 1, maxForce: settled ? 0 : 1, maxAtomMove: 0.001, settled, ...(settled ? { stopReason: "converged" } : {}) };
        for (const message of messages) {
          // The event's points are the fake session's own: each is replaced, never changed.
          const moved = message.coords3dByAtomId as Record<string, { x: number }> | undefined;
          if (moved) for (const [id, point] of Object.entries(moved)) moved[id] = { ...point, x: point.x + 0.001 * asked };
        }
      }
      options.edit?.(asked, messages);
    }
  });
  return { fake, asked: () => asked };
}

type Fake = ReturnType<typeof fakeEngineTransport>;
async function open(fake: Fake, frames: ReturnType<typeof clockedFrames>, extra: Partial<AtomPullOptions> = {}) {
  const checked: Float64Array[] = [];
  const traces: AtomPullTrace[] = [];
  const opening = await openAtomPull({
    molecule, coords, placeHydrogens, transport: fake.transport, engineStatus: async () => undefined,
    checkStereo: drawn => { checked.push(drawn); return checkStereo(drawn); },
    scheduleFrame: frames.schedule, clock: frames.clock, trace: event => traces.push(event), ...extra
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  const states: AtomPullState[] = [];
  opening.session.subscribe(state => states.push(state));
  checked.length = 0;
  return { session: opening.session, states, checked, traces };
}

const asked = (fake: Fake) => fake.requests.flatMap(request => request.type === "optimizeStep" ? [request.iterations ?? 10] : []);
const chunks = (traces: AtomPullTrace[]) => traces.flatMap(event => event.kind === "optimize" ? [event] : []);

/** Display frames `ms` apart until the run ends or stops waiting for frames; the frames that ran a chunk. */
async function framesUntilDone(session: AtomPullSession, frames: ReturnType<typeof clockedFrames>, ms: number, most = 200) {
  let count = 0;
  while (session.state.phase === "optimizing" && count < most) {
    await session.whenQuiet();
    if (!frames.frame(ms)) break;
    count += 1;
    await session.whenQuiet();
  }
  return count;
}

describe("a chunk is sized by the engine's own time", () => {
  it("keeps one chunk per frame at about 14 ms of engine time on a fast page", LIMIT, async () => {
    const { fake } = longRun(20, { engineMs: request => 0.5 * ((request as { iterations?: number }).iterations ?? 10) });
    const frames = clockedFrames();
    const { session, traces, states } = await open(fake, frames);
    session.optimize();
    const ran = await framesUntilDone(session, frames, 1000 / 60);
    const after = await session.whenIdle();
    expect(after.optimizationStopReason).toBe("converged");
    expect(asked(fake)).toEqual([10, 20, 28, ...Array<number>(17).fill(28)]);
    expect(chunks(traces).slice(2).every(chunk => chunk.engineMs === 14)).toBe(true);
    // One chunk and one report per display frame.
    expect(ran).toBe(20);
    expect(states.filter(state => state.phase === "optimizing" && state.drawn[0] !== coords[0])).toHaveLength(19);
    session.close();
  });

  it("does not shrink a chunk because the answer waited for the page to draw", LIMIT, async () => {
    const { fake } = longRun(16, { engineMs: request => 0.5 * ((request as { iterations?: number }).iterations ?? 10), answerDelayMs: 30 });
    const frames = clockedFrames();
    const { session } = await open(fake, frames);
    session.optimize();
    await framesUntilDone(session, frames, 1000 / 60);
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    expect(asked(fake)).toEqual([10, 20, 28, ...Array<number>(13).fill(28)]);
    session.close();
  });

  it("never shrinks a chunk for the round trip when the transport gives no engine time", LIMIT, async () => {
    const { fake } = longRun(12, { answerDelayMs: 30 });
    const frames = clockedFrames();
    const { session } = await open(fake, frames);
    session.optimize();
    await framesUntilDone(session, frames, 1000 / 60);
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    const sizes = asked(fake);
    expect(sizes).toHaveLength(12);
    sizes.slice(1).forEach((size, i) => expect(size).toBeGreaterThanOrEqual(sizes[i]!));
    session.close();
  });

  it.each([
    [40, 1, 37],
    [60, 0.5, 50],
    [100, 3, 32]
  ] as const)("gives the engine the display frame of a slow page (%i ms frames, %f ms per iteration)", LIMIT, async (frameMs, perIteration, settlesAt) => {
    const { fake } = longRun(14, { engineMs: request => perIteration * ((request as { iterations?: number }).iterations ?? 10) });
    const frames = clockedFrames();
    const { session } = await open(fake, frames);
    session.optimize();
    await framesUntilDone(session, frames, frameMs);
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    expect(asked(fake).slice(-4)).toEqual([settlesAt, settlesAt, settlesAt, settlesAt]);
    session.close();
  });

  it("keeps the shortest of the last frames, so a frame the run overran does not grow the next chunk", LIMIT, async () => {
    const { fake } = longRun(12, { engineMs: request => 0.5 * ((request as { iterations?: number }).iterations ?? 10) });
    const frames = clockedFrames();
    const { session } = await open(fake, frames);
    session.optimize();
    for (const ms of [16.7, 16.7, 16.7, 16.7, 33.3, 16.7, 16.7, 16.7, 16.7, 16.7, 16.7, 16.7]) {
      await session.whenQuiet();
      frames.frame(ms);
      await session.whenQuiet();
    }
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    expect(asked(fake).slice(3)).toEqual(Array<number>(9).fill(28));
    session.close();
  });

  it("still quarters the chunk after an undone step, then grows it again", LIMIT, async () => {
    const { fake } = longRun(10, { undo: [4], engineMs: request => 0.5 * ((request as { iterations?: number }).iterations ?? 10) });
    const frames = clockedFrames();
    const { session } = await open(fake, frames);
    session.optimize();
    await framesUntilDone(session, frames, 1000 / 60);
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    expect(asked(fake)).toEqual([10, 20, 28, 28, 7, 14, 28, 28, 28, 28]);
    session.close();
  });
});

describe("the animation's time limit", () => {
  const perIteration = (request: Engine3DRequest) => 0.5 * ((request as { iterations?: number }).iterations ?? 10);

  it("is 5 seconds", () => {
    expect(OPTIMIZE_ANIMATION_LIMIT_MS).toBe(5_000);
  });

  it("runs the rest without frames or reports, every chunk checked, and reports the end once", LIMIT, async () => {
    const { fake } = longRun(30, { engineMs: perIteration });
    const frames = clockedFrames();
    const { session, states, checked, traces } = await open(fake, frames);
    session.optimize();
    // A slow page: a second a frame, so five frames reach the limit.
    const ran = await framesUntilDone(session, frames, 1_000);
    expect(ran).toBe(5);
    expect(frames.waiting()).toBe(0);
    const reportsAtLimit = states.length;
    const after = await session.whenIdle();
    expect(frames.waiting()).toBe(0);
    expect(after.phase).toBe("ready");
    expect(after.optimizationStopReason).toBe("converged");
    expect(states.length - reportsAtLimit).toBe(1);
    expect(states.at(-1)!.drawn[0]).toBeCloseTo(coords[0]! + 0.001 * 30, 9);
    // Every chunk returned a shape, and every one was checked, before the limit and after it.
    expect(asked(fake)).toHaveLength(30);
    expect(checked).toHaveLength(30);
    expect(chunks(traces).map(chunk => chunk.late)).toEqual([...Array<boolean>(5).fill(false), ...Array<boolean>(25).fill(true)]);
    expect(asked(fake).slice(6).every(size => size === 50)).toBe(true);
    session.close();
  });

  it("ends the run past the limit on a chunk that breaks stereochemistry, keeping the last good shape", LIMIT, async () => {
    const { fake } = longRun(30, {
      engineMs: perIteration,
      edit: (step, messages) => {
        if (step !== 9) return;
        for (const message of messages) {
          const moved = message.coords3dByAtomId as Record<string, { z: number }> | undefined;
          if (moved) for (const [id, point] of Object.entries(moved)) moved[id] = { ...point, z: -point.z };
        }
      }
    });
    const frames = clockedFrames();
    const { session, states } = await open(fake, frames);
    session.optimize();
    await framesUntilDone(session, frames, 1_000);
    const after = await session.whenIdle();
    expect(after.phase).toBe("ready");
    expect(after.optimizationReason).toMatch(/stereocenter at C2 would invert/);
    expect(asked(fake)).toHaveLength(9);
    expect(after.drawn[0]).toBeCloseTo(coords[0]! + 0.001 * 8, 9);
    expect(states.every(state => checkStereo(state.drawn) === undefined)).toBe(true);
    session.close();
  });

  it("lets a press end the run past the limit with the last checked shape, and never shows the chunk it overtook", LIMIT, async () => {
    const run = longRun(30, {
      engineMs: perIteration,
      edit: step => { if (step === 7) run.fake.hold("optimizeStep"); }
    });
    const { fake } = run;
    const frames = clockedFrames();
    const { session, states } = await open(fake, frames);
    session.optimize();
    await framesUntilDone(session, frames, 1_000);
    for (let wait = 0; wait < 200 && run.asked() < 8; wait += 1) await new Promise(resolve => setTimeout(resolve, 1));
    expect(run.asked()).toBe(8);
    const reportsAtPress = states.length;
    expect(session.grab(0)).toBe(true);
    // The press reports the last checked chunk, the seventh, which past the limit was never reported by itself.
    expect(states.length).toBe(reportsAtPress + 1);
    expect(session.state.drawn[0]).toBeCloseTo(coords[0]! + 0.001 * 7, 9);
    expect(session.state.optimizationReason).toBe("optimization interrupted by a pull");
    fake.releaseHeld();
    session.release();
    const after = await session.whenIdle();
    expect(after.phase).toBe("ready");
    expect(Array.from(whole(after))).toEqual(Array.from(whole(states[reportsAtPress]!)));
    expect(states.every(state => Math.abs(state.drawn[0]! - coords[0]! - 0.001 * 8) > 1e-9)).toBe(true);
    expect(run.asked()).toBe(8);
    session.close();
  });
});

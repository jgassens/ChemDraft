// How an optimization is paced, on the fake engine with a clock and display frames the test runs: each chunk is
// sized by the engine's own time toward 14 ms; only the page's own busy time gives the engine more, whether it reads an
// answer before or after the measuring task, never what an answer carries nor the page's work after it; a run past the animation's limit goes on
// without frames and is drawn once at its end, every chunk checked. The real engine on slow pages:
// atomPullSettling.real.test.ts.
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { Engine3DRequest } from "@chemdraft/engine3d-api";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  OPTIMIZE_ANIMATION_LIMIT_MS, openAtomPull, type AtomPullOptions, type AtomPullSession, type AtomPullState, type AtomPullTrace
} from "./atomPullController";
import {
  directHydrogenPlacer, drawSmiles, fakeEngineTransport, manualFrames, slowPage, spin3dShape, strictStereoCheck, virtualPage
} from "./atomPullTestKit";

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

type Page = ReturnType<typeof virtualPage>;
/** `open` on a virtual page: its transport, clock and frames, and its work after each answer in the stereo check. */
async function openOnPage(fake: Fake, page: Page, extra: Partial<AtomPullOptions> = {}) {
  return open(fake, { schedule: page.schedule, clock: page.clock } as unknown as ReturnType<typeof clockedFrames>, {
    transport: page.transport, postTask: page.postTask,
    checkStereo: drawn => { page.work(); return checkStereo(drawn); },
    ...extra
  });
}

/** The page's frames until the run ends or stops waiting for frames. */
async function pageUntilDone(session: AtomPullSession, page: Page, most = 200) {
  for (let count = 0; session.state.phase === "optimizing" && count < most; count++) {
    await session.whenQuiet();
    if (!page.frame()) break;
    await session.whenQuiet();
  }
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

  it("gives the engine the time the page is busy drawing", LIMIT, async () => {
    const { fake } = longRun(16);
    const page = virtualPage(fake.transport, { engineMs: iterations => 0.5 * iterations, drawMs: 30 });
    const { session } = await openOnPage(fake, page);
    session.optimize();
    await pageUntilDone(session, page);
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    // 30 ms of drawing less 3 for the answer: 54 iterations, held to the engine's 50.
    expect(asked(fake)).toEqual([10, 20, 40, ...Array<number>(13).fill(50)]);
    session.close();
  });

  it("never shrinks a chunk for the round trip when the transport gives no engine time", LIMIT, async () => {
    const { fake } = longRun(12);
    const page = virtualPage(fake.transport, { engineMs: iterations => 0.5 * iterations, drawMs: 30 });
    const transport = { ...page.transport, send: async (...args: Parameters<typeof page.transport.send>) => {
      const { engineMs: _dropped, ...output } = await page.transport.send(...args);
      return output;
    } };
    const { session } = await openOnPage(fake, page, { transport });
    session.optimize();
    await pageUntilDone(session, page);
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
  ] as const)("gives the engine a slow page's drawing (%i ms a frame, %f ms per iteration)", LIMIT, async (drawMs, perIteration, settlesAt) => {
    const { fake } = longRun(14);
    const page = virtualPage(fake.transport, { engineMs: iterations => perIteration * iterations, drawMs });
    const { session } = await openOnPage(fake, page);
    session.optimize();
    await pageUntilDone(session, page);
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    expect(asked(fake).slice(-4)).toEqual([settlesAt, settlesAt, settlesAt, settlesAt]);
    session.close();
  });

  it("is back at 14 ms within a few answers once the page is fast, whatever each answer carries, and stays there", LIMIT, async () => {
    const { fake } = longRun(30);
    const page = virtualPage(fake.transport, { engineMs: iterations => iterations, answerMs: 5, drawMs: 60 });
    const { session, traces } = await openOnPage(fake, page);
    session.optimize();
    for (let frame = 0; frame < 30 && session.state.phase === "optimizing"; frame++) {
      await session.whenQuiet();
      if (frame === 10) page.setDrawMs(0);
      page.frame();
      await session.whenQuiet();
    }
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    const spent = chunks(traces).map(chunk => chunk.engineMs!);
    expect(spent.slice(5, 10)).toEqual(Array<number>(5).fill(50));
    // The chunk under way at the change was sized on the slow page; then at most two halvings, then 14 for good.
    expect(spent.slice(13)).toEqual(Array<number>(spent.length - 13).fill(14));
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

describe("only the page's own busy time gives the engine more", () => {
  const half = (iterations: number) => 0.5 * iterations;

  it.each([false, true].flatMap(answersFirst => [0, 1, 3, 5, 10].map(answerMs => [answerMs, answersFirst] as const)))(
    "stays at 14 ms on a fast page whose answers each carry %i ms, one slow picture among them (answers first: %s)",
    LIMIT, async (answerMs, answersFirst) => {
    const { fake } = longRun(30);
    const page = virtualPage(fake.transport, { engineMs: half, answerMs, answersFirst });
    const { session, traces } = await openOnPage(fake, page);
    session.optimize();
    for (let frame = 0; frame < 30 && session.state.phase === "optimizing"; frame++) {
      await session.whenQuiet();
      page.setDrawMs(frame === 4 ? 80 : 0);
      page.frame();
      await session.whenQuiet();
    }
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    expect(asked(fake)).toEqual([10, 20, ...Array<number>(28).fill(28)]);
    expect(chunks(traces).slice(2).every(chunk => chunk.engineMs === 14)).toBe(true);
    session.close();
  });

  it.each([0, 1, 3, 5, 10])("is back at 14 ms a few answers after a slow first picture, %i ms on each answer", LIMIT, async answerMs => {
    const { fake } = longRun(20);
    const page = virtualPage(fake.transport, { engineMs: half, answerMs, drawMs: 80 });
    const { session } = await openOnPage(fake, page);
    session.optimize();
    for (let frame = 0; frame < 20 && session.state.phase === "optimizing"; frame++) {
      await session.whenQuiet();
      if (frame === 1) page.setDrawMs(0);
      page.frame();
      await session.whenQuiet();
    }
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    expect(asked(fake).slice(3)).toEqual(Array<number>(17).fill(28));
    session.close();
  });

  // A webview may paint inside the frame's own task, or in a task of its own after it.
  it.each([false, true])("fills 80 ms pictures (painting in a task of its own: %s)", LIMIT, async paintsLater => {
    const { fake } = longRun(16);
    const page = virtualPage(fake.transport, { engineMs: iterations => 2 * iterations, answerMs: 3, drawMs: 80, paintsLater });
    const { session, traces } = await openOnPage(fake, page);
    session.optimize();
    await pageUntilDone(session, page);
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    // One measure alone holds 14 ms (10 iterations of 2 ms halve to 7); then double at most.
    expect(asked(fake)).toEqual([10, 7, 14, 28, ...Array<number>(12).fill(39)]);
    expect(chunks(traces).slice(4).every(chunk => chunk.engineMs === 78)).toBe(true);
    session.close();
  });

  // WebKit: an answer that came while the page drew is read before the measuring task, so that task never counts.
  it.each([
    [80, [10, 14, 28], 50],
    [40, [10, 14, 28], 37]
  ] as const)("fills %i ms pictures when every answer is read before the measuring task", LIMIT, async (drawMs, first, steady) => {
    const { fake } = longRun(16);
    const page = virtualPage(fake.transport, { engineMs: iterations => iterations, answerMs: 3, drawMs, answersFirst: true });
    let measured = 0;
    const { session } = await openOnPage(fake, page, { postTask: task => page.postTask(() => { measured += 1; task(); }) });
    session.optimize();
    await pageUntilDone(session, page);
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    expect(measured).toBe(0);
    expect(asked(fake)).toEqual([...first, ...Array<number>(13).fill(steady)]);
    session.close();
  });

  it("does not grow a step for one slow first picture", LIMIT, async () => {
    const { fake } = longRun(8);
    const page = virtualPage(fake.transport, { engineMs: iterations => iterations, drawMs: 80, answersFirst: true });
    const { session } = await openOnPage(fake, page);
    session.optimize();
    for (let frame = 0; frame < 8 && session.state.phase === "optimizing"; frame++) {
      await session.whenQuiet();
      if (frame === 1) page.setDrawMs(0);
      page.frame();
      await session.whenQuiet();
    }
    expect(asked(fake)).toEqual([10, ...Array<number>(7).fill(14)]);
    session.close();
  });

  it("counts what the first task measured when only the second is still out", LIMIT, async () => {
    const { fake } = longRun(16);
    const page = virtualPage(fake.transport, { engineMs: iterations => 2 * iterations, answerMs: 200, drawMs: 80 });
    let queued = 0;
    // One first and one second task a chunk: every second one never runs.
    const { session } = await openOnPage(fake, page, { postTask: task => ++queued % 2 ? page.postTask(task) : () => undefined });
    session.optimize();
    await pageUntilDone(session, page);
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    // 39, or 38 where the virtual clock's 77 ms is a hair short; the time since the request would give the cap, 50.
    for (const size of asked(fake).slice(4)) expect([38, 39]).toContain(size);
    session.close();
  });

  it("sees an idle page from a request sent outside a display frame", LIMIT, async () => {
    const { fake } = longRun(16);
    const page = virtualPage(fake.transport, { engineMs: half, answerMs: 5, drawMs: 80 });
    const frames = manualFrames();
    const { session } = await openOnPage(fake, page, { scheduleFrame: frames.schedule });
    session.optimize();
    while (session.state.phase === "optimizing") {
      await session.whenQuiet();
      if (!frames.flush()) break;
      await session.whenQuiet();
    }
    expect(asked(fake)).toEqual([10, 20, ...Array<number>(14).fill(28)]);
    session.close();
  });

  // A suspended window comes back with a measure as long as it was away.
  it("asks for no more than 100 ms after a window was away while a measure was out", LIMIT, async () => {
    const { fake } = longRun(6);
    const page = virtualPage(fake.transport, { engineMs: iterations => 8 * iterations, drawMs: 60_000 });
    const { session } = await openOnPage(fake, page, { timeouts: { optimizeAnimationMs: 1e9 } });
    session.optimize();
    for (let frame = 0; frame < 6 && session.state.phase === "optimizing"; frame++) {
      await session.whenQuiet();
      if (frame === 3) page.setDrawMs(0);
      page.frame();
      await session.whenQuiet();
    }
    // 100 ms of 8 ms iterations is 13 (from 10, once two measures exist), then halving toward 14 ms.
    expect(asked(fake)).toEqual([10, 5, 10, 13, 7, 4]);
    session.close();
  });

  it.each(["closed", "grabbed"] as const)("leaves no measuring task behind when the session is %s while one is out", LIMIT, async how => {
    const { fake } = longRun(6);
    const page = virtualPage(fake.transport, { engineMs: half, drawMs: 80 });
    const { session } = await openOnPage(fake, page);
    fake.hold("optimizeStep");
    session.optimize();
    page.frame();
    expect(page.tasks()).toBe(1);
    if (how === "closed") session.close();
    else session.grab(0);
    expect(page.tasks()).toBe(0);
    fake.releaseHeld();
    session.close();
    await session.whenIdle();
    expect(page.tasks()).toBe(0);
  });

  it("closes every message channel it opens, those still out when the session closes too", LIMIT, async () => {
    const Channel = globalThis.MessageChannel;
    let unclosed = 0;
    let made = 0;
    vi.stubGlobal("MessageChannel", class extends Channel {
      constructor() {
        super();
        made += 1;
        unclosed += 1;
        const close = this.port1.close.bind(this.port1);
        let closed = false;
        this.port1.close = () => {
          if (!closed) unclosed -= 1;
          closed = true;
          close();
        };
      }
    });
    try {
      const { fake } = longRun(3);
      const frames = clockedFrames();
      const { session } = await open(fake, frames);
      session.optimize();
      await framesUntilDone(session, frames, 1000 / 60);
      await session.whenIdle();
      await vi.waitFor(() => expect(unclosed).toBe(0));
      expect(made).toBeGreaterThan(0);
      fake.hold("optimizeStep");
      session.optimize();
      frames.frame(1000 / 60);
      expect(unclosed).toBe(1);
      session.close();
      expect(unclosed).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Real time and the default task: the answer comes 200 ms after the request, the drawing takes 80.
  it.each([[80, 30, 49], [0, 7, 7]] as const)("measures a page that draws %i ms, not the round trip", LIMIT, async (drawMs, least, most) => {
    const { fake } = longRun(8, { engineMs: request => 2 * ((request as { iterations?: number }).iterations ?? 10), answerDelayMs: 200 });
    const page = slowPage(drawMs);
    const { session } = await open(fake, { schedule: page.schedule } as unknown as ReturnType<typeof clockedFrames>,
      { clock: () => performance.now(), timeouts: { optimizeAnimationMs: 1e9 } });
    session.optimize();
    await session.whenIdle();
    for (const size of asked(fake).slice(4)) {
      expect(size).toBeGreaterThanOrEqual(least);
      expect(size).toBeLessThanOrEqual(most);
    }
    session.close();
  });
});

describe("the page's work after an answer", () => {
  /** The rule before the engine's own time sized a chunk: by the whole round trip, toward 14 ms. */
  const previousRule = (previous: number, roundTripMs: number) =>
    Math.max(1, Math.min(50, previous * 2, Math.max(Math.ceil(previous / 2), Math.round(previous * 14 / Math.max(1, roundTripMs)))));

  /** That rule's drawings per second on the same page, where an answer never waits: its round trip is the engine's time. */
  function previousDrawingsPerSecond(perIteration: number, workMs: number, chunkCount: number): number {
    const vsync = 1000 / 60;
    const first = vsync;
    let now = first;
    let iterations = 10;
    for (let chunk = 1; chunk < chunkCount; chunk++) {
      const engineMs = perIteration * iterations;
      iterations = previousRule(iterations, engineMs);
      now = (Math.floor((now + engineMs + workMs) / vsync + 1e-9) + 1) * vsync;
    }
    return (chunkCount - 1) / ((now - first) / 1000);
  }

  /** A run where the next frame is the first refresh after the answer and `workMs` of the page's work. */
  async function run(perIteration: number, workMs: number) {
    const { fake } = longRun(40);
    const page = virtualPage(fake.transport, { engineMs: iterations => perIteration * iterations, workMs });
    const { session, traces } = await openOnPage(fake, page);
    session.optimize();
    const frames: number[] = [];
    while (session.state.phase === "optimizing") {
      await session.whenQuiet();
      if (!page.frame()) break;
      frames.push(page.clock());
      await session.whenQuiet();
    }
    expect((await session.whenIdle()).optimizationStopReason).toBe("converged");
    session.close();
    return {
      asked: asked(fake),
      spent: chunks(traces).map(chunk => chunk.engineMs!),
      // One chunk, and one drawing, a frame.
      drawingsPerSecond: (frames.length - 1) / ((frames.at(-1)! - frames[0]!) / 1000)
    };
  }

  it.each([0.5, 1, 1.5])("never makes a chunk larger, and draws as often as before (%f ms per iteration)", LIMIT, async perIteration => {
    const unhurried = await run(perIteration, 0);
    expect(Math.max(...unhurried.spent)).toBeLessThanOrEqual(15);
    for (const workMs of [0, 4, 10]) {
      const busy = await run(perIteration, workMs);
      expect(busy.asked).toEqual(unhurried.asked);
      expect(Math.max(...busy.spent)).toBeLessThanOrEqual(Math.max(...unhurried.spent));
      expect(busy.drawingsPerSecond).toBeGreaterThanOrEqual(previousDrawingsPerSecond(perIteration, workMs, busy.asked.length) - 1e-9);
    }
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

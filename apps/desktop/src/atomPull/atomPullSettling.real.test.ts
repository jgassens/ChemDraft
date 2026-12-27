// Settling a new model on the real engine module (in a Node stand-in for its worker), on a virtual 60 Hz page whose
// every frame draws for 0, 20, 60 or 80 ms, an answer that comes meanwhile waiting for the drawing and read after the
// measuring task or, as in WebKit, before it. The engine's time is
// virtual too (`PER_ITERATION_MS`), so frames, chunk sizes and the 5 s limit do not depend on this computer's speed;
// the real engine gives the shapes, the iterations they need and its own end. Pulls on such pages follow the pointer
// as before: they use fixed steps per frame, not the chunk rule.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { openAtomPull, type AtomPullSession, type AtomPullState, type AtomPullTrace, type AtomPullVec3 } from "./atomPullController";
import { changedElements, judgeMolfile, stereoJudge } from "./atomPullStereoJudge";
import {
  blockFor, blockingFrames, directHydrogenPlacer, drawSmiles, moduleTransport, recordingTransport, spin3dShape,
  straightPath, strictStereoCheck, virtualPage
} from "./atomPullTestKit";

const LIMIT = { timeout: 120_000 };
/** Deadlines no slower computer reaches: the test judges frames and iterations, never wall time. */
const UNHURRIED = { startMs: 600_000, hydrogensMs: 600_000, frameMs: 600_000, settleMs: 600_000 };
const TESTOSTERONE = "C[C@]12CC[C@H]3[C@@H](CCC4=CC(=O)CC[C@]34C)[C@@H]1CC[C@@H]2O";
const PACLITAXEL = "CC1=C2[C@H](C(=O)[C@@]3([C@H](C[C@@H]4[C@]([C@H]3[C@@H]([C@@](C2(C)C)(C[C@@H]1OC(=O)[C@@H]([C@H](c5ccccc5)NC(=O)c6ccccc6)O)O)OC(=O)c7ccccc7)(CO4)OC(=O)C)O)C)OC(=O)C";
/** The most display frames a settle may take: past them the run is closed and fails. */
const MOST_FRAMES = 120;
/** Virtual engine time per iteration: about twice paclitaxel's on a 2020 desktop (docs/benchmarks/atom-pull.md). */
const PER_ITERATION_MS = 0.5;
/** Transport and parsing on every answer, on top of the engine's time. */
const ANSWER_MS = 3;
/** Iterations a steady chunk asks for, by the page's drawing: 14 ms of engine time, or the drawing less 3 ms, to 50. */
const STEADY_ASKED: Record<number, number> = { 0: 28, 20: 34, 60: 50, 80: 50 };
/**
 * How far the end energy on a slow page may be from the fast page's, in kJ/mol and as a share of it. The chunks
 * differ in size, so the engine takes a different path to its own convergence and can come to rest in a nearby
 * minimum; a broken run (a chunk lost, the stereo turned) lands far outside.
 */
const ENERGY_TOLERANCE = { kJ: 5, share: 0.01 };

let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;
let rdkit: Awaited<ReturnType<typeof ensureRdkit>>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  rdkit = await ensureRdkit();
  placeHydrogens = await directHydrogenPlacer();
}, 60_000);
afterAll(() => resetRdkitForTesting());

const whole = (state: AtomPullState) => Float64Array.from([...state.drawn, ...state.hydrogens]);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;

/** RDKit's embedded shape, unrefined: what the 3D Workshop opens a new model on. */
async function embeddedShape(molecule: MoleculeObject): Promise<Float64Array> {
  const { embedded } = await generate3DConformerProgressive(
    { molfile: serializeEngine3dMolfile(molecule, []), originalAtomCount: molecule.atoms.length },
    { optimize: "none", seed: 42, embedCandidates: 4 });
  if (embedded.embed.status !== "ok") throw new Error("no embedded shape");
  return Float64Array.from(embedded.mapping.coords3dByOriginalAtom);
}

interface Settled {
  after: AtomPullState;
  frames: number;
  chunks: Extract<AtomPullTrace, { kind: "optimize" }>[];
  energy?: number;
  /** Reports of a new shape, by the display frame they came in. */
  reportsPerFrame: number[];
  checked: number;
  shapesReturned: number;
  states: AtomPullState[];
}

async function settle(
  molecule: MoleculeObject, coords: Float64Array, drawMs: number, perIterationMs = PER_ITERATION_MS, answersFirst = false
): Promise<Settled> {
  const strict = await strictStereoCheck(molecule);
  let energy: number | undefined;
  const recorder = recordingTransport(moduleTransport(), message => {
    const { eventType, energy: reported } = message as typeof message & { eventType?: string; energy?: number | null };
    if (message.requestType === "optimizeStep" && eventType === "energyChanged" && typeof reported === "number") energy = reported;
  });
  const page = virtualPage(recorder.transport, { engineMs: iterations => perIterationMs * iterations, drawMs, answerMs: ANSWER_MS, answersFirst });
  const traces: AtomPullTrace[] = [];
  let checked = 0;
  const opening = await openAtomPull({
    molecule, coords, placeHydrogens, transport: page.transport, engineStatus: async () => undefined,
    postTask: page.postTask, checkStereo: drawn => { checked += 1; return strict(drawn); },
    scheduleFrame: page.schedule, clock: page.clock, trace: event => traces.push(event), timeouts: UNHURRIED
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  const session: AtomPullSession = opening.session;
  checked = 0;
  const states: AtomPullState[] = [];
  const reportsPerFrame: number[] = [];
  let lastShape = whole(session.state);
  session.subscribe(state => {
    states.push(state);
    const shape = whole(state);
    if (shape.every((value, i) => value === lastShape[i])) return;
    lastShape = shape;
    reportsPerFrame[page.frames()] = (reportsPerFrame[page.frames()] ?? 0) + 1;
  });
  const shapesBefore = recorder.answers.length;
  session.optimize();
  while (session.state.phase === "optimizing") {
    await session.whenQuiet();
    if (page.frames() >= MOST_FRAMES) session.close();
    if (!page.frame()) break;
    await session.whenQuiet();
  }
  const after = await session.whenIdle();
  const shapesReturned = recorder.answers.slice(shapesBefore).filter(answer => answer.type === "optimizeStep").length;
  session.close();
  const chunks = traces.flatMap(event => event.kind === "optimize" ? [event] : []);
  return { after, frames: page.frames(), chunks, ...(energy === undefined ? {} : { energy }), reportsPerFrame, checked, shapesReturned, states };
}

function describeRun(name: string, drawMs: number, run: Settled): string {
  const iterations = run.chunks.reduce((sum, chunk) => sum + chunk.iterations, 0);
  return `${name}, drawing ${drawMs} ms: ${run.frames} frames, ${run.chunks.length} chunks (${run.chunks.filter(c => c.late).length} past the limit), ` +
    `${iterations} iterations, median ${median(run.chunks.map(c => c.asked ?? 0))} asked, median engine ` +
    `${median(run.chunks.map(c => c.engineMs ?? NaN)).toFixed(1)} ms, end ${run.after.optimizationStopReason}, energy ${run.energy?.toFixed(2)} kJ/mol`;
}

describe.each([["testosterone", TESTOSTERONE], ["paclitaxel", PACLITAXEL]] as const)("settling %s on the real engine", (name, smiles) => {
  let molecule: MoleculeObject;
  let coords: Float64Array;
  const ends: Record<number, number> = {};
  beforeAll(async () => {
    molecule = drawSmiles(rdkit, smiles);
    coords = await embeddedShape(molecule);
  }, 60_000);

  it.each([[0, false], [20, false], [60, false], [80, false], [20, true], [80, true]] as const)(
    "ends converged on a page that draws %i ms a frame (answers first: %s), in few frames, every chunk checked",
    LIMIT, async (drawMs, answersFirst) => {
    const run = await settle(molecule, coords, drawMs, PER_ITERATION_MS, answersFirst);
    console.log(describeRun(name, drawMs, run));
    expect(run.after.closedReason).toBeUndefined();
    expect(run.after.phase).toBe("ready");
    expect(run.after.optimizationStopReason).toBe("converged");
    expect(run.after.optimizationReason).toBeUndefined();
    expect(run.frames).toBeLessThanOrEqual(MOST_FRAMES);
    // Animated to the end: the run is far inside the 5 s limit.
    expect(run.chunks.every(chunk => !chunk.late)).toBe(true);
    // One chunk per display frame, and at most one drawing (a report of a new shape) per frame.
    expect(run.chunks.length).toBeLessThanOrEqual(run.frames);
    expect(run.reportsPerFrame.every(count => count === undefined || count <= 1)).toBe(true);
    // Every shape the engine returned was checked, and every one reported passes the drawing's check.
    expect(run.checked).toBe(run.shapesReturned);
    const strict = await strictStereoCheck(molecule);
    expect(run.states.every(state => strict(state.drawn) === undefined)).toBe(true);
    // After the first few chunks the engine's time fills 14 ms, or the drawing's time less 3 ms.
    // A chunk right after one the engine undid is a quarter of it, by design.
    const steady = run.chunks.flatMap((chunk, i) => i >= 4 && run.chunks[i - 1]!.shown ? [chunk.asked!] : []);
    if (steady.length) expect(median(steady)).toBe(STEADY_ASKED[drawMs]);
    expect(Math.max(...run.chunks.map(chunk => chunk.engineMs!))).toBeLessThanOrEqual(Math.max(14, drawMs - 3, 5));
    expect(run.energy).toBeDefined();
    ends[drawMs] = run.energy!;
    if (drawMs > 0 && ends[0] !== undefined) {
      expect(Math.abs(run.energy! - ends[0])).toBeLessThanOrEqual(Math.max(ENERGY_TOLERANCE.kJ, ENERGY_TOLERANCE.share * Math.abs(ends[0])));
    }
  });
});

describe("the animation's limit on the real engine", () => {
  it("settles paclitaxel to the engine's own end past the 5 s limit, every chunk checked and the end reported once", LIMIT, async () => {
    const molecule = drawSmiles(rdkit, PACLITAXEL);
    const coords = await embeddedShape(molecule);
    // A slow engine on a slow page: 14 iterations a 66.7 ms frame, about 1,000 in the 5 virtual seconds (75 frames),
    // do not end a settle that needs 1,300 or more.
    const run = await settle(molecule, coords, 60, 4);
    console.log(describeRun("paclitaxel, 4 ms an iteration", 60, run));
    expect(run.after.optimizationStopReason).toBe("converged");
    const late = run.chunks.filter(chunk => chunk.late);
    expect(late.length).toBeGreaterThan(0);
    expect(run.frames).toBe(75);
    expect(run.checked).toBe(run.shapesReturned);
    // Past the limit only the end is reported.
    const reported = run.states.filter(state => state.phase === "optimizing");
    expect(reported.length).toBeLessThanOrEqual(run.chunks.length - late.length + 1);
    const strict = await strictStereoCheck(molecule);
    expect(run.states.every(state => strict(state.drawn) === undefined)).toBe(true);
  });
});

describe.each([20, 60])("a pull on a page that draws %i ms a frame", drawMs => {
  it.each([
    ["testosterone (stereocenters and a ring double bond)", TESTOSTERONE],
    ["(E)-cinnamic acid (a double bond)", "OC(=O)/C=C/c1ccccc1"],
    ["a hindered biphenyl (an axis)", "COc1cccc(C)c1-c1c(C)cccc1OC"]
  ] as const)("follows the pointer, comes home, and keeps the stereo of %s", LIMIT, async (_name, smiles) => {
    const molecule = drawSmiles(rdkit, smiles);
    const coords = await spin3dShape(molecule);
    const strict = await strictStereoCheck(molecule);
    const frames = blockingFrames(drawMs);
    const recorder = recordingTransport(moduleTransport());
    const opening = await openAtomPull({
      molecule, coords, checkStereo: strict, placeHydrogens, transport: recorder.transport, engineStatus: async () => undefined,
      scheduleFrame: frames.schedule, timeouts: UNHURRIED
    });
    if (opening.status !== "ready") throw new Error(opening.reason);
    const { session } = opening;
    const start = whole(session.state);
    const sent = (recorder.requests[0] as unknown as { input: { molfile: string } }).input.molfile;
    const read = stereoJudge(rdkit, judgeMolfile(sent, molecule, session.standInAtoms), start);
    const opened = read(start);
    const shapes: AtomPullState[] = [];
    session.subscribe(state => shapes.push(state));
    /** Each point answered before the next, with the page drawing after each move, then frames at rest. */
    const pullTo = async (path: readonly AtomPullVec3[]) => {
      for (const point of path) {
        session.aim(point);
        blockFor(drawMs);
        await session.whenQuiet();
      }
      for (let frame = 0; frame < 30 && frames.flush(); frame++) await session.whenQuiet();
      return session.state;
    };
    // A terminal heavy atom, which nothing holds back from the pointer.
    const atom = molecule.atoms.findIndex(candidate =>
      molecule.bonds.filter(bond => bond.fromAtomId === candidate.id || bond.toAtomId === candidate.id).length === 1);
    session.grab(atom);
    const from = session.state.heldPosition!;
    const out = straightPath(from, [0.6, 0.6, 0.5], 1.5);
    const far = await pullTo(out);
    expect(far.gap!.distance).toBeLessThanOrEqual(0.1);
    const home = await pullTo([...out.slice(0, -1).reverse(), from]);
    expect(Math.hypot(...home.heldPosition!.map((value, i) => value - from[i]!))).toBeLessThanOrEqual(0.1);
    session.release();
    const after = await session.whenIdle();
    expect(after.putBack).toBeUndefined();
    for (const state of [...shapes, after]) {
      expect(strict(state.drawn)).toBeUndefined();
      expect(changedElements(opened, read(whole(state)))).toEqual([]);
    }
    session.close();
  });
});

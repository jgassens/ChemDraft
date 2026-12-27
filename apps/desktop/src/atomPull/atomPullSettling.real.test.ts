// Settling a new model on a page that draws slowly, on the real engine module (in a Node stand-in for its worker):
// display frames are a 60 Hz screen whose every frame draws for 0, 20 or 60 ms, blocking this thread as a slow
// page blocks the window's, so an answer is read only after the drawing. Judged by frames, iterations per chunk,
// the engine's own end and the end energy, never by wall time alone. Pulls on such pages follow the pointer as
// before: they use fixed steps per frame, not the chunk rule.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { openAtomPull, type AtomPullSession, type AtomPullState, type AtomPullTrace, type AtomPullVec3 } from "./atomPullController";
import { changedElements, judgeMolfile, stereoJudge } from "./atomPullStereoJudge";
import {
  blockFor, blockingFrames, directHydrogenPlacer, drawSmiles, moduleTransport, recordingTransport, slowPage, spin3dShape,
  straightPath, strictStereoCheck
} from "./atomPullTestKit";

const LIMIT = { timeout: 120_000 };
const TESTOSTERONE = "C[C@]12CC[C@H]3[C@@H](CCC4=CC(=O)CC[C@]34C)[C@@H]1CC[C@@H]2O";
const PACLITAXEL = "CC1=C2[C@H](C(=O)[C@@]3([C@H](C[C@@H]4[C@]([C@H]3[C@@H]([C@@](C2(C)C)(C[C@@H]1OC(=O)[C@@H]([C@H](c5ccccc5)NC(=O)c6ccccc6)O)O)OC(=O)c7ccccc7)(CO4)OC(=O)C)O)C)OC(=O)C";
/** The most display frames a settle may take: past them the run is closed and fails. */
const MOST_FRAMES = 120;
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

async function settle(molecule: MoleculeObject, coords: Float64Array, drawMs: number, animationMs?: number): Promise<Settled> {
  const strict = await strictStereoCheck(molecule);
  let session: AtomPullSession | undefined;
  const page = slowPage(drawMs, MOST_FRAMES, () => session?.close());
  let energy: number | undefined;
  const recorder = recordingTransport(moduleTransport(), message => {
    const { eventType, energy: reported } = message as typeof message & { eventType?: string; energy?: number | null };
    if (message.requestType === "optimizeStep" && eventType === "energyChanged" && typeof reported === "number") energy = reported;
  });
  const traces: AtomPullTrace[] = [];
  let checked = 0;
  const opening = await openAtomPull({
    molecule, coords, placeHydrogens, transport: recorder.transport, engineStatus: async () => undefined,
    checkStereo: drawn => { checked += 1; return strict(drawn); },
    scheduleFrame: page.schedule, trace: event => traces.push(event),
    timeouts: { startMs: 60_000, frameMs: 60_000, ...(animationMs === undefined ? {} : { optimizeAnimationMs: animationMs }) }
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  session = opening.session;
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

  it.each([0, 20, 60])("ends converged on a page that draws %i ms a frame, in few frames, every chunk checked", LIMIT, async drawMs => {
    const run = await settle(molecule, coords, drawMs);
    console.log(describeRun(name, drawMs, run));
    expect(run.after.closedReason).toBeUndefined();
    expect(run.after.phase).toBe("ready");
    expect(run.after.optimizationStopReason).toBe("converged");
    expect(run.after.optimizationReason).toBeUndefined();
    expect(run.frames).toBeLessThanOrEqual(MOST_FRAMES);
    // One chunk per display frame while animated, and at most one drawing (a report of a new shape) per frame.
    const animated = run.chunks.filter(chunk => !chunk.late);
    expect(animated.length).toBeLessThanOrEqual(run.frames);
    expect(run.reportsPerFrame.every(count => count === undefined || count <= 1)).toBe(true);
    // Every shape the engine returned was checked, and every one reported passes the drawing's check.
    expect(run.checked).toBe(run.shapesReturned);
    const strict = await strictStereoCheck(molecule);
    expect(run.states.every(state => strict(state.drawn) === undefined)).toBe(true);
    // The size does not collapse to an iteration a frame: after the first few chunks the engine's own time fills
    // about 14 ms on a fast page and the frame on a slow one.
    // A chunk right after one the engine undid is a quarter of it, by design.
    const steady = animated.flatMap((chunk, i) => i >= 4 && animated[i - 1]!.shown ? [chunk.asked!] : []);
    if (steady.length) {
      expect(median(steady)).toBeGreaterThanOrEqual(drawMs === 0 ? 3 : 10);
      expect(Math.min(...steady)).toBeGreaterThan(1);
    }
    if (drawMs === 0) {
      const busy = animated.filter(chunk => chunk.asked! < 50).map(chunk => chunk.engineMs!);
      if (busy.length > 4) expect(median(busy)).toBeLessThanOrEqual(25);
    }
    expect(run.energy).toBeDefined();
    ends[drawMs] = run.energy!;
    if (drawMs > 0 && ends[0] !== undefined) {
      expect(Math.abs(run.energy! - ends[0])).toBeLessThanOrEqual(Math.max(ENERGY_TOLERANCE.kJ, ENERGY_TOLERANCE.share * Math.abs(ends[0])));
    }
  });
});

describe("the animation's limit on the real engine", () => {
  it("settles paclitaxel to the engine's own end past the limit, every chunk checked and the end reported once", LIMIT, async () => {
    const molecule = drawSmiles(rdkit, PACLITAXEL);
    const coords = await embeddedShape(molecule);
    // A short limit, so that most of the run is past it.
    const run = await settle(molecule, coords, 60, 1_000);
    console.log(describeRun("paclitaxel, limit 1 s", 60, run));
    expect(run.after.optimizationStopReason).toBe("converged");
    const late = run.chunks.filter(chunk => chunk.late);
    expect(late.length).toBeGreaterThan(0);
    expect(run.frames).toBeLessThan(40);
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
      scheduleFrame: frames.schedule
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

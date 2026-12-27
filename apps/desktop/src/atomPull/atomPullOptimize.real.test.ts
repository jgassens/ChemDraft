// Optimization and the drawing's hydrogen rules on the real Avogadro module.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { openAtomPull, type AtomPullSession, type AtomPullState, type AtomPullTrace } from "./atomPullController";
import {
  directHydrogenPlacer, drawSmiles, manualFrames, moduleTransport, recordingTransport, spin3dShape, strictStereoCheck
} from "./atomPullTestKit";
import { drawnHydrogenCounts } from "./engineInput";

const LIMIT = { timeout: 120_000 };
let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  await ensureRdkit();
  placeHydrogens = await directHydrogenPlacer();
}, 60_000);
afterAll(() => resetRdkitForTesting());

const whole = (state: AtomPullState) => Float64Array.from([...state.drawn, ...state.hydrogens]);
const derivedHydrogens = (molecule: MoleculeObject, atoms: readonly number[]): MoleculeObject => ({
  ...molecule,
  atoms: molecule.atoms.map((atom, index) => atoms.includes(index) ? { ...atom, hydrogenCount: undefined } : atom)
});

async function openOn(molecule: MoleculeObject, change?: Parameters<typeof recordingTransport>[1], shape?: Float64Array) {
  const coords = shape ?? await spin3dShape(molecule);
  const checkStereo = await strictStereoCheck(molecule);
  const frames = manualFrames();
  const recorder = recordingTransport(moduleTransport(), change);
  const traces: AtomPullTrace[] = [];
  const opening = await openAtomPull({
    molecule, coords, checkStereo, placeHydrogens, transport: recorder.transport,
    engineStatus: async () => undefined, scheduleFrame: frames.schedule, trace: event => traces.push(event)
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  return { session: opening.session, coords, checkStereo, frames, recorder, traces };
}

/** RDKit's embedded shape, unrefined, as the Workshop opens on. */
async function embeddedShape(molecule: MoleculeObject): Promise<Float64Array> {
  const { embedded } = await generate3DConformerProgressive(
    { molfile: serializeEngine3dMolfile(molecule, []), originalAtomCount: molecule.atoms.length },
    { optimize: "none", seed: 42, embedCandidates: 4 });
  if (embedded.embed.status !== "ok") throw new Error("no embedded shape");
  return Float64Array.from(embedded.mapping.coords3dByOriginalAtom);
}

/** `shape` pressed in depth by `squash` and moved by up to `magnitude` / 2 Å on each axis, the same for one seed. */
function disturbed(shape: Float64Array, seed: number, magnitude: number, squash: number): Float64Array {
  let state = seed;
  const next = () => (state = (state * 16807) % 2147483647) / 2147483647 - 0.5;
  return shape.map((value, index) => (index % 3 === 2 ? value * squash : value) + next() * magnitude);
}

async function finish(session: AtomPullSession, frames: ReturnType<typeof manualFrames>) {
  const done = session.whenIdle();
  for (let count = 0; count < 1000 && session.state.phase !== "ready"; count += 1) {
    if (session.state.phase === "closed") throw new Error(session.state.closedReason);
    expect(frames.flush()).toBe(true);
    await session.whenQuiet();
  }
  const state = await done;
  expect(state.phase).toBe("ready");
  return state;
}

describe("optimization on the real engine", () => {
  it("moves nothing unasked, then optimizes to the end with every shown shape checked", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O");
    const { session, coords, checkStereo, frames, recorder } = await openOn(molecule);
    const before = whole(session.state);
    expect(Array.from(before)).toEqual(Array.from(whole(session.state)));
    expect(recorder.requests.filter(request => request.type === "optimizeStep")).toHaveLength(0);
    expect(Array.from(session.state.drawn)).toEqual(Array.from(coords));
    session.optimize();
    const after = await finish(session, frames);
    expect(after.optimizationStopReason).toBe("converged");
    expect(after.optimizationReason).toBeUndefined();
    expect(recorder.requests.filter(request => request.type === "optimizeStep").length).toBeGreaterThan(0);
    expect(Array.from(whole(after))).not.toEqual(Array.from(before));
    expect(checkStereo(after.drawn)).toBeUndefined();
    session.close();
  });

  it("a grab takes over, release does not resume, and cancel and close end the run", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O");
    const { session, frames, recorder } = await openOn(molecule);
    session.optimize();
    frames.flush();
    await session.whenQuiet();
    session.grab(0);
    const at = session.state.heldPosition!;
    session.aim([at[0] + 0.4, at[1], at[2]]);
    await session.whenQuiet();
    session.release();
    await session.whenIdle();
    expect(recorder.requests.filter(request => request.type === "optimizeStep")).toHaveLength(1);
    expect(frames.flush()).toBe(false);
    session.optimize();
    session.cancel();
    await session.whenIdle();
    expect(recorder.requests.filter(request => request.type === "optimizeStep")).toHaveLength(1);
    session.optimize();
    session.close();
    expect(session.state.phase).toBe("closed");
    expect(frames.flush()).toBe(false);
  });

  it("an engine failure in the middle leaves the last good shape and a plain reason", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O");
    const { session, frames } = await openOn(molecule, message => {
      if (message.requestType !== "optimizeStep" || message.type !== "response") return;
      message.ok = false;
      message.error = "UFF stopped in the test";
      delete message.result;
    });
    const before = whole(session.state);
    session.optimize();
    const after = await finish(session, frames);
    expect(after.optimizationReason).toBe("UFF stopped in the test");
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    session.close();
  });

  it("a chunk that breaks stereochemistry is not shown and ends the run", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O");
    const { session, frames, checkStereo } = await openOn(molecule, message => {
      if (message.requestType !== "optimizeStep" || !message.coords3dByAtomId) return;
      for (const point of Object.values(message.coords3dByAtomId)) point.z = -point.z;
    });
    const before = whole(session.state);
    session.optimize();
    const after = await finish(session, frames);
    expect(after.optimizationReason).toMatch(/stereocenter at C2 would invert/);
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(checkStereo(after.drawn)).toBeUndefined();
    session.close();
  });

  it("optimizes disconnected parts the engine supports", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "CC(=O)[O-].[NH4+]");
    const { session, frames, checkStereo } = await openOn(molecule);
    session.optimize();
    const after = await finish(session, frames);
    expect(after.optimizationStopReason).toBeDefined();
    expect(checkStereo(after.drawn)).toBeUndefined();
    session.close();
  });
});

describe("an undone step on the real engine", () => {
  // Bicyclo[1.1.0]butane: UFF's first steps would flatten a ring junction, so the engine undoes them.
  it.each([
    ["its embedded shape", (shape: Float64Array) => shape],
    ["a flattened shape", (shape: Float64Array) => shape.map((value, index) => index % 3 === 2 ? value * 0.05 : value)],
    ["a shaken shape", (shape: Float64Array) => disturbed(shape, 13, 0.6, 1)]
  ] as const)("does not end the run, from %s", LIMIT, async (_name, disturb) => {
    const molecule = drawSmiles(await ensureRdkit(), "C1C2C1C2");
    const { session, frames, checkStereo, recorder, traces } = await openOn(molecule, undefined, disturb(await embeddedShape(molecule)));
    const states: AtomPullState[] = [];
    session.subscribe(state => states.push(state));
    session.optimize();
    const after = await finish(session, frames);
    const chunks = traces.filter(event => event.kind === "optimize");
    const firstUndone = chunks.findIndex(chunk => !chunk.shown && !chunk.settled);
    expect(firstUndone).toBeGreaterThanOrEqual(0);
    expect(chunks.length).toBeGreaterThan(firstUndone + 1);
    expect(recorder.requests.filter(request => request.type === "optimizeStep")).toHaveLength(chunks.length);
    expect(after.optimizationStopReason).toBeDefined();
    expect(states.every(state => checkStereo(state.drawn) === undefined)).toBe(true);
    expect(recorder.requests.filter(request => request.type === "createSession")).toHaveLength(1);
    session.close();
  });
});

describe("the engine's last acceptable shape on the real engine", () => {
  // Norbornane shaken and pressed: on the way out a hydrogen passes another atom, and the run ends there.
  it.each([[118_798, 1, 0.6], [174_231, 0.7, 0.3], [182_150, 1, 0.3]] as const)(
    "is kept with the reason when the run ends on its way back (seed %i)", LIMIT, async (seed, magnitude, squash) => {
      const molecule = drawSmiles(await ensureRdkit(), "C1CC2CCC1C2");
      const shape = disturbed(await embeddedShape(molecule), seed, magnitude, squash);
      let refusedWithShape = false;
      let last: Record<string, { x: number; y: number; z: number }> | undefined;
      const { session, frames, checkStereo, recorder } = await openOn(molecule, message => {
        if (message.requestType !== "optimizeStep") return;
        if (message.type === "response") refusedWithShape = (message.result as { stopReason?: string }).stopReason === "refused";
        if (message.coords3dByAtomId) last = message.coords3dByAtomId;
      }, shape);
      session.optimize();
      const after = await finish(session, frames);
      expect(refusedWithShape).toBe(true);
      expect(after.optimizationStopReason).toBe("refused");
      expect(after.optimizationReason).toBe("Rejected UFF step because it left a hydrogen on another atom.");
      const atomIds = recorder.requests.find(request => request.type === "createSession") as unknown as
        { input: { atomIdByMolfileIndex: string[] } };
      const returned = atomIds.input.atomIdByMolfileIndex.flatMap(id => [last![id]!.x, last![id]!.y, last![id]!.z]);
      expect(Array.from(whole(after))).toEqual(returned);
      expect(checkStereo(after.drawn)).toBeUndefined();
      // The engine holds what is shown: nothing was sent again.
      expect(recorder.requests.filter(request => request.type === "createSession")).toHaveLength(1);
      session.close();
    });
});

describe("the drawing's own hydrogen count", () => {
  it.each([
    ["phosphorus", "CCOP(=O)OCC", 3, 1],
    ["sulfur", "S(=O)c1ccccc1", 0, 1]
  ] as const)("%s has exactly the hydrogens the drawing counts", LIMIT, async (_name, smiles, atom, expected) => {
    const molecule = derivedHydrogens(drawSmiles(await ensureRdkit(), smiles), [atom]);
    expect(drawnHydrogenCounts(molecule)[atom]).toBe(expected);
    const { session } = await openOn(molecule);
    expect(session.state.hydrogenParents.filter(parent => parent === atom)).toHaveLength(expected);
    session.close();
  });

  it.each([
    ["phosphorus", "CCOP(=O)OCC", 3, "P4"],
    ["sulfur", "S(=O)c1ccccc1", 0, "S1"]
  ] as const)("refuses a mismatched engine hydrogen count for %s", LIMIT, async (_name, smiles, atom, label) => {
    const molecule = derivedHydrogens(drawSmiles(await ensureRdkit(), smiles), [atom]);
    const coords = await spin3dShape(molecule);
    const opening = await openAtomPull({
      molecule, coords, checkStereo: await strictStereoCheck(molecule), transport: moduleTransport(),
      engineStatus: async () => undefined,
      placeHydrogens: async (molfile, shape, signal) => {
        const placed = await placeHydrogens(molfile, shape, signal);
        if (placed.status !== "placed") return placed;
        const keep = placed.placement.parents.flatMap((parent, h) => parent === atom ? [] : [h]);
        return {
          status: "placed",
          placement: {
            parents: keep.map(h => placed.placement.parents[h]!),
            coords: Float64Array.from(keep.flatMap(h => Array.from(placed.placement.coords.slice(3 * h, 3 * h + 3))))
          }
        };
      }
    });
    expect(opening).toMatchObject({ status: "unavailable", code: "hydrogens" });
    if (opening.status === "unavailable") expect(opening.reason).toContain(`${label} would have 0 hydrogens in 3D where the drawing has 1`);
  });

  it("refuses a metal complex before making a model", LIMIT, async () => {
    const molecule: MoleculeObject = drawSmiles(await ensureRdkit(), "N->[Pt](Cl)Cl");
    const coords = Float64Array.from(molecule.atoms.flatMap((atom, index) => [atom.x / 20, -atom.y / 20, index * 0.1]));
    const opening = await openAtomPull({
      molecule, coords, checkStereo: () => undefined, placeHydrogens, transport: moduleTransport(), engineStatus: async () => undefined
    });
    expect(opening).toMatchObject({ status: "unavailable", code: "metal", reason: "pulling a molecule with a metal (Pt) isn't supported" });
  });
});

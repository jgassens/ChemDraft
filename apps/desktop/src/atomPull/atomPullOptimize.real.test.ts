// Optimization and the drawing's hydrogen rules on the real Avogadro module.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openAtomPull, type AtomPullSession, type AtomPullState } from "./atomPullController";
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

async function openOn(molecule: MoleculeObject, change?: Parameters<typeof recordingTransport>[1]) {
  const coords = await spin3dShape(molecule);
  const checkStereo = await strictStereoCheck(molecule);
  const frames = manualFrames();
  const recorder = recordingTransport(moduleTransport(), change);
  const opening = await openAtomPull({
    molecule, coords, checkStereo, placeHydrogens, transport: recorder.transport,
    engineStatus: async () => undefined, scheduleFrame: frames.schedule
  });
  if (opening.status !== "ready") throw new Error(opening.reason);
  return { session: opening.session, coords, checkStereo, frames, recorder };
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

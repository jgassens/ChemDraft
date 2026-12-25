// Pulling on the real engine module in Node, with hydrogens placed by the app's own conformer worker
// runtime: nothing changes without a pull, every hydrogen is there with the drawing's count, and the two
// known cases the engine does not hold (the bridgehead nitrogens of Tröger's base, the bridgeheads of
// 1-methylbicyclo[2.1.0]pentane) are turned over by real pulls without one such shape being shown.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { engine3dCoordsInAtomOrder } from "../engine3dSidecar";
import { openAtomPull, type AtomPullSession, type AtomPullState } from "./atomPullController";
import {
  drawSmiles, inProcessHydrogenPlacer, manualFrames, moduleTransport, pullAlong, recordingTransport, relabel, spin3dShape,
  straightPath, strictStereoCheck
} from "./atomPullTestKit";
import { drawnHydrogenCounts } from "./engineInput";

// The browser loader would replace the Node one inside the worker runtime.
vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

// Generous: a cold engine module and RDKit on a slow shared runner.
const LIMIT = { timeout: 120_000 };

let placeHydrogens: ReturnType<typeof inProcessHydrogenPlacer>;
let rdkit: Awaited<ReturnType<typeof ensureRdkit>>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  rdkit = await ensureRdkit();
  placeHydrogens = inProcessHydrogenPlacer();
}, 60_000);
afterAll(() => resetRdkitForTesting());

const whole = (state: AtomPullState) => Float64Array.from([...state.drawn, ...state.hydrogens]);

async function openOn(molecule: MoleculeObject, change?: Parameters<typeof recordingTransport>[1]) {
  const coords = await spin3dShape(molecule);
  const check = await strictStereoCheck(molecule);
  const frames = manualFrames();
  const recorder = recordingTransport(moduleTransport(), change);
  const opening = await openAtomPull({
    molecule, coords, checkStereo: check, placeHydrogens, transport: recorder.transport, engineStatus: async () => undefined,
    scheduleFrame: frames.schedule
  });
  if (opening.status !== "ready") throw new Error(`not available: ${opening.reason}`);
  const states: AtomPullState[] = [];
  opening.session.subscribe(state => states.push(state));
  return { session: opening.session, coords, check, frames, recorder, states };
}

function engineIds(molecule: MoleculeObject, session: AtomPullSession, recorder: ReturnType<typeof recordingTransport>): string[] {
  const create = recorder.requests[0] as unknown as { input: { atomIdByMolfileIndex: string[] } };
  expect(create.input.atomIdByMolfileIndex.slice(0, molecule.atoms.length)).toEqual(molecule.atoms.map(atom => atom.id));
  expect(create.input.atomIdByMolfileIndex).toHaveLength(session.atomCount);
  return create.input.atomIdByMolfileIndex;
}

describe("on the real engine", () => {
  it("changes nothing without a pull, keeps a pull, and puts back on cancel", LIMIT, async () => {
    for (const smiles of ["CCO", "C[C@H](N)C(=O)O"]) {
      const molecule = drawSmiles(rdkit, smiles);
      const { session, coords, check, frames, states } = await openOn(molecule);
      expect(Array.from(session.state.drawn), smiles).toEqual(Array.from(coords));
      const opened = whole(session.state);
      session.grab(1);
      session.aim(session.state.heldPosition!.map(value => value + 0.02) as unknown as [number, number, number]);
      session.release();
      expect(Array.from(whole(await session.whenIdle()))).toEqual(Array.from(opened));
      session.grab(0);
      await pullAlong(session, frames, straightPath(session.state.heldPosition!, [0, 1, 0.5], 2), 20);
      expect(Array.from(whole(session.state))).not.toEqual(Array.from(opened));
      session.cancel();
      expect(Array.from(whole(await session.whenIdle()))).toEqual(Array.from(opened));
      session.grab(0);
      await pullAlong(session, frames, straightPath(session.state.heldPosition!, [1, 0, 0], 1), 20);
      session.release();
      const kept = await session.whenIdle();
      expect(kept.putBack).toBeUndefined();
      expect(Array.from(whole(kept))).not.toEqual(Array.from(opened));
      expect(states.every(state => check(state.drawn) === undefined && whole(state).every(Number.isFinite))).toBe(true);
      session.close();
    }
  });

  it("has every hydrogen, with the drawing's count, for typed labels, charges and radicals", LIMIT, async () => {
    const cases: [string, MoleculeObject][] = [
      ["OH, NH2 and Me labels", relabel(drawSmiles(rdkit, "CC(O)CCN"), { 0: "Me", 2: "OH", 5: "NH2" })],
      ["a zwitterion", drawSmiles(rdkit, "[NH3+]CC(=O)[O-]")],
      ["a radical", drawSmiles(rdkit, "CC1(C)CCCC(C)(C)N1[O]")]
    ];
    for (const [name, molecule] of cases) {
      const { session } = await openOn(molecule);
      const counts = molecule.atoms.map((_, atom) => session.state.hydrogenParents.filter(parent => parent === atom).length);
      expect(counts, name).toEqual(drawnHydrogenCounts(molecule));
      session.close();
    }
  });
});

describe("what the engine does not hold", () => {
  it("never shows Tröger's base with a bridgehead nitrogen turned over, and puts back a settle that turns one", LIMIT, async () => {
    // The drawing gives the nitrogens no stereo (RDKit reads none there): the held ring junctions do.
    const troger = drawSmiles(rdkit, "Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3");
    const nitrogens = [8, 17];
    expect(nitrogens.map(index => troger.atoms[index]!.element)).toEqual(["N", "N"]);
    // The test's own reading: the side of each nitrogen against the plane of its three neighbors.
    const neighbors = (atom: number) => troger.bonds.flatMap(bond => {
      const ends = [bond.fromAtomId, bond.toAtomId].map(id => troger.atoms.findIndex(a => a.id === id));
      return ends.includes(atom) ? ends.filter(end => end !== atom) : [];
    });
    const sides = (shape: ArrayLike<number>) => nitrogens.map(atom => {
      const at = (i: number) => [0, 1, 2].map(axis => shape[3 * i + axis]!);
      const [a, b, c] = neighbors(atom).map(n => at(n).map((value, axis) => value - at(atom)[axis]!));
      return Math.sign(a![0]! * (b![1]! * c![2]! - b![2]! * c![1]!) - a![1]! * (b![0]! * c![2]! - b![2]! * c![0]!) +
        a![2]! * (b![0]! * c![1]! - b![1]! * c![0]!));
    });
    // Pulls found to turn a nitrogen over: the bridging CH2 (atom 18) and an aryl carbon (atom 4).
    const pulls: [number, [number, number, number], number][] = [[18, [0, 0, 1], 4], [18, [0, 0, 1], 6], [4, [1, 0, 0], 4]];
    let turnedByEngine = 0;
    let putBack = 0;
    for (const [atom, direction, distance] of pulls) {
      const { session, recorder, frames, states } = await openOn(troger);
      const ids = engineIds(troger, session, recorder);
      const start = sides(session.state.drawn);
      const before = whole(session.state);
      session.grab(atom);
      await pullAlong(session, frames, straightPath(session.state.heldPosition!, direction, distance), 30);
      session.release();
      const after = await session.whenIdle();
      const engineShapes = recorder.answers.map(answer => ({ type: answer.type, shape: engine3dCoordsInAtomOrder(ids, answer.coords)! }));
      const turned = engineShapes.filter(({ shape }) => sides(shape).some((side, i) => side !== start[i]));
      turnedByEngine += turned.length;
      expect(states.every(state => sides(state.drawn).every((side, i) => side === start[i]))).toBe(true);
      if (turned.some(({ type }) => type === "endDrag")) {
        putBack += 1;
        expect(after.putBack).toMatch(/ring junction at N(9|18) would turn over/);
        expect(Array.from(whole(after))).toEqual(Array.from(before));
      }
      session.close();
    }
    expect(turnedByEngine, "no pull turned a nitrogen over on the engine").toBeGreaterThan(0);
    expect(putBack, "no settle turned a nitrogen over on the engine").toBeGreaterThan(0);
  });

  it("never shows 1-methylbicyclo[2.1.0]pentane with its bridgehead inverted", LIMIT, async () => {
    const bicycle = drawSmiles(rdkit, "C[C@@]12CC[C@@H]1C2");
    const { session, recorder, frames, check, states } = await openOn(bicycle);
    const ids = engineIds(bicycle, session, recorder);
    expect(session.unheldStereo.map(unheld => unheld.atomIds)).toContainEqual([bicycle.atoms[1]!.id]);
    session.grab(1);
    await pullAlong(session, frames, straightPath(session.state.heldPosition!, [0, 0, -1], 4), 30);
    const inverted = recorder.answers.filter(answer =>
      check(engine3dCoordsInAtomOrder(ids, answer.coords)!.slice(0, bicycle.atoms.length * 3))?.includes("C2 would invert"));
    expect(inverted.length, "the engine never inverted the bridgehead").toBeGreaterThan(0);
    expect(session.state.gap?.heldBy).toBe("stereo");
    session.release();
    await session.whenIdle();
    expect(states.every(state => check(state.drawn) === undefined)).toBe(true);
    session.close();
  });

  it.each([
    ["Tröger's base", "Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3", /ring junction at N(9|18) would turn over/],
    ["1-methylbicyclo[2.1.0]pentane", "C[C@@]12CC[C@@H]1C2", /stereocenter at C(2|5) would invert|ring junction at C(2|5) would turn over/]
  ])("puts back %s when the engine's settle comes back mirrored", LIMIT, async (_name, smiles, reason) => {
    // The engine never settled the bicycle inverted in any pull tried, so here its answer does it.
    const molecule = drawSmiles(rdkit, smiles);
    const mirror = (message: { requestType?: string; coords3dByAtomId?: Record<string, { z: number }> }) => {
      if (message.requestType !== "endDrag" || !message.coords3dByAtomId) return;
      for (const point of Object.values(message.coords3dByAtomId)) point.z = -point.z;
    };
    const { session, frames, states, check } = await openOn(molecule, mirror);
    const before = whole(session.state);
    session.grab(2);
    await pullAlong(session, frames, straightPath(session.state.heldPosition!, [1, 0, 0], 1), 10);
    session.release();
    const after = await session.whenIdle();
    expect(after.putBack).toMatch(reason);
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(states.every(state => check(state.drawn) === undefined)).toBe(true);
    // The engine was put on that shape again, and a pull goes on from it.
    session.grab(0);
    await pullAlong(session, frames, straightPath(session.state.heldPosition!, [0, 1, 0], 0.5), 10);
    expect(session.state.phase).toBe("pulling");
    session.cancel();
    expect(Array.from(whole(await session.whenIdle()))).toEqual(Array.from(before));
    session.close();
  });
});

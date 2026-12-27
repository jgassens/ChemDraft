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
  drawSmiles, handedness, inProcessHydrogenPlacer, manualFrames, mirrored, moduleTransport, otherKekule, pullAlong, pullPast,
  recordingTransport, relabel, sameSide, spin3dShape, straightPath, strictStereoCheck
} from "./atomPullTestKit";
import { drawnHydrogenCounts } from "./engineInput";
import { lockedCenters } from "./lockedCenters";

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
  // The pyridine ring of the aza relative, drawn either way: its C=N beside N9 once let N9 turn over.
  it.each([
    ["Tröger's base", "Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3", []],
    ["its aza relative", "Cc1ccc2c(c1)CN3c4ncc(C)cc4CN2C3", []],
    ["its aza relative, the other Kekule structure", "Cc1ccc2c(c1)CN3c4ncc(C)cc4CN2C3", [9, 10, 11, 12, 14, 15]]
  ] as const)("never shows %s with a bridgehead nitrogen turned over, and puts back a settle that turns one", LIMIT, async (_name, smiles, flipped) => {
    // The drawing gives the nitrogens no stereo (RDKit reads none there): the held ring junctions do.
    const plain = drawSmiles(rdkit, smiles);
    const troger = flipped.length ? otherKekule(plain, flipped) : plain;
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
        expect(after.putBack).toMatch(/ring junction at N(9|18) would turn over/);
        expect(Array.from(whole(after))).toEqual(Array.from(before));
      }
      session.close();
    }
    // The measurement's own pulls must reach the case, on the base at least.
    if (smiles.includes("c4ccc")) expect(turnedByEngine, "no pull turned a nitrogen over on the engine").toBeGreaterThan(0);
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

  // The engine turns a nitrogen over in these pulls and, left there, the atom never came back.
  it("brings the atom home from a pull that the engine answered by turning a held center over", LIMIT, async () => {
    const cage = drawSmiles(rdkit, "C1N2CN3CN1CN(C2)C3");
    const { session, frames, states } = await openOn(cage);
    let refused = 0;
    session.subscribe(state => { if (state.gap?.heldBy === "stereo") refused += 1; });
    for (const atom of [0, 1, 2]) {
      for (const direction of [[1, 0, 0], [0, -0.6, 0.8], [0.577, 0.577, -0.577]] as const) {
        session.grab(atom);
        const from = session.state.heldPosition!;
        const out = straightPath(from, direction, 4);
        await pullAlong(session, frames, out, 30);
        const home = await pullAlong(session, frames, [...out.slice(0, -1).reverse(), from], 30);
        expect(Math.hypot(...home.heldPosition!.map((value, i) => value - from[i]!)), `atom ${atom}`).toBeLessThan(0.1);
        session.release();
        await session.whenIdle();
      }
    }
    expect(refused, "no pull met a held center").toBeGreaterThan(0);
    expect(states.length).toBeGreaterThan(100);
    session.close();
  });

  it.each([
    ["Tröger's base", "Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3", /ring junction at N(9|18) would turn over/],
    ["1-methylbicyclo[2.1.0]pentane", "C[C@@]12CC[C@@H]1C2", /stereocenter at C(2|5) would invert|ring junction at C(2|5) would turn over/]
  ])("puts back %s when the engine's settle comes back mirrored", LIMIT, async (_name, smiles, reason) => {
    // The engine never settled the bicycle inverted in any pull tried, so here its answer does it.
    const molecule = drawSmiles(rdkit, smiles);
    const mirror = (message: { requestType?: string; coords3dByAtomId?: Record<string, { z: number }>; forceField?: { status: string } }) => {
      // As if the engine had accepted the mirrored shape, so the drawing's check is what judges it.
      if (message.requestType === "endDrag" && message.forceField) message.forceField.status = "running";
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

describe("a ring nitrogen that turns over freely", () => {
  // Held, these pulls were refused and put back.
  it.each([
    ["a fused aniline", "c1cc2c3c(c1)CCCN3CCC2"],
    ["a fused aniline as pyramidal as an alkyl amine", "c1cc2c3c(c1)CCN3CCC2"],
    ["a fused enamine", "C1CCN2C=CCCC2C1"],
    ["an isoindoline fused to piperidine", "c1ccc2c(c1)CN1CCCCC21"],
    ["a pyrrolo[2,1-a]isoquinoline", "c1ccc2c(c1)C=Cn1cccc1-2"]
  ])("does not stick in %s", LIMIT, async (_name, smiles) => {
    const molecule = drawSmiles(rdkit, smiles);
    const { session, frames } = await openOn(molecule);
    const nitrogen = molecule.atoms.findIndex(atom => atom.element === "N");
    const beside = molecule.bonds.flatMap(bond => [bond.fromAtomId, bond.toAtomId].includes(molecule.atoms[nitrogen]!.id)
      ? [molecule.atoms.findIndex(atom => atom.id === (bond.fromAtomId === molecule.atoms[nitrogen]!.id ? bond.toAtomId : bond.fromAtomId))]
      : []);
    let releases = 0;
    let putBack = 0;
    for (const atom of [nitrogen, ...beside]) {
      for (const direction of [[1, 0, 0], [0, -0.6, 0.8], [0.577, 0.577, -0.577], [0, 0, -1]] as const) {
        session.grab(atom);
        await pullAlong(session, frames, straightPath(session.state.heldPosition!, direction, 2), 10);
        session.release();
        releases += 1;
        if ((await session.whenIdle()).putBack) putBack += 1;
      }
    }
    expect(putBack, `of ${releases} releases`).toBeLessThanOrEqual(releases / 10);
    session.close();
  });
});

// Turning a bowl over makes the same compound, so none of its carbons may be held.
describe("a bowl-shaped aromatic", () => {
  const cross = (u: number[], v: number[]) => [0, 1, 2].map(i => u[(i + 1) % 3]! * v[(i + 2) % 3]! - u[(i + 2) % 3]! * v[(i + 1) % 3]!);

  /**
   * A pull session on the bowl, bent out of plane: Spin 3D's conformer can be flat, and UFF leaves a flat one
   * flat, so it is bent here and then relaxed by a release. `normal` is the direction it was bent in.
   */
  async function openBent(molecule: MoleculeObject) {
    const count = molecule.atoms.length;
    const flat = await spin3dShape(molecule);
    const points = Array.from({ length: count }, (_, i) => Array.from(flat.slice(3 * i, 3 * i + 3)));
    const center = [0, 1, 2].map(axis => points.reduce((sum, p) => sum + p[axis]!, 0) / count);
    const spokes = points.map(p => p.map((x, axis) => x - center[axis]!));
    const widest = spokes.map(v => cross(spokes[0]!, v)).sort((a, b) => Math.hypot(...b) - Math.hypot(...a))[0]!;
    const normal = widest.map(x => x / Math.hypot(...widest));
    const coords = Float64Array.from(points.flatMap((p, i) => p.map((x, axis) => x + 0.08 * Math.hypot(...spokes[i]!) ** 2 * normal[axis]!)));
    const frames = manualFrames();
    const opening = await openAtomPull({
      molecule, coords, checkStereo: await strictStereoCheck(molecule), placeHydrogens, transport: moduleTransport(),
      engineStatus: async () => undefined, scheduleFrame: frames.schedule
    });
    if (opening.status !== "ready") throw new Error(`not available: ${opening.reason}`);
    return { session: opening.session, frames, normal: normal as [number, number, number] };
  }

  it("keeps relaxed corannulene turned through to its other side", LIMIT, async () => {
    const molecule = drawSmiles(rdkit, "c1cc2ccc3ccc4ccc5ccc1c1c2c3c4c51");
    const { session, frames, normal } = await openBent(molecule);
    session.grab(session.atomCount - 1);
    await pullAlong(session, frames, straightPath(session.state.heldPosition!, [1, 0, 0], 1), 30);
    session.release();
    await session.whenIdle();
    // The five-membered ring's carbons are those nearest the middle; the other fifteen make up the rim.
    const middle = (shape: ArrayLike<number>, atoms: number[]) =>
      [0, 1, 2].map(axis => atoms.reduce((sum, i) => sum + shape[3 * i + axis]!, 0) / atoms.length);
    const all = molecule.atoms.map((_, i) => i);
    const center = middle(session.state.drawn, all);
    const radius = (i: number) => Math.hypot(...center.map((x, axis) => session.state.drawn[3 * i + axis]! - x));
    const byRadius = [...all].sort((a, b) => radius(a) - radius(b));
    const hub = byRadius.slice(0, 5);
    const rim = byRadius.slice(5);
    /** How far the hub sits above the rim, along the hub's own face, so turning the molecule changes nothing. */
    const depth = (shape: ArrayLike<number>) => {
      const from = (i: number) => [0, 1, 2].map(axis => shape[3 * i + axis]! - shape[3 * hub[0]! + axis]!);
      const face = cross(from(hub[1]!), from(hub[3]!));
      return middle(shape, hub).reduce((sum, x, axis) => sum + (x - middle(shape, rim)[axis]!) * face[axis]!, 0) / Math.hypot(...face);
    };
    const before = depth(session.state.drawn);
    expect(Math.abs(before), "a bowl").toBeGreaterThan(0.5);
    // One carbon of the five-membered ring taken 4 A toward where the bowl was bent.
    session.grab(hub[0]!);
    await pullAlong(session, frames, straightPath(session.state.heldPosition!, normal, 4), 30);
    session.release();
    const through = await session.whenIdle();
    expect(through.putBack).toBeUndefined();
    expect(Math.sign(depth(through.drawn))).toBe(-Math.sign(before));
    // Let go, it is as deep as before, and stays so.
    expect(Math.abs(depth(through.drawn))).toBeGreaterThan(0.5);
    expect(Array.from((await session.whenIdle()).drawn)).toEqual(Array.from(through.drawn));
    session.close();
  });

  it.each([
    ["corannulene", "c1cc2ccc3ccc4ccc5ccc1c1c2c3c4c51", 20],
    ["sumanene", "C1C2=CC=C3CC4=CC=C5CC6=CC=C1C1=C6C5=C4C3=C21", 21]
  ])("has no held center in relaxed %s", LIMIT, async (_name, smiles, carbons) => {
    const molecule = drawSmiles(rdkit, smiles);
    expect(molecule.atoms).toHaveLength(carbons);
    const { session, frames } = await openBent(molecule);
    session.grab(session.atomCount - 1);
    await pullAlong(session, frames, straightPath(session.state.heldPosition!, [1, 0, 0], 1), 30);
    session.release();
    const relaxed = await session.whenIdle();
    expect(relaxed.putBack).toBeUndefined();
    const shape = whole(relaxed);
    // Curved past the limit that would hold a carbon with three ring bonds.
    const volumes = molecule.atoms.flatMap((atom, i) => {
      const near = molecule.bonds.flatMap(bond => bond.fromAtomId === atom.id ? [bond.toAtomId]
        : bond.toAtomId === atom.id ? [bond.fromAtomId] : []).map(id => molecule.atoms.findIndex(a => a.id === id));
      if (near.length !== 3 || relaxed.hydrogenParents.includes(i)) return [];
      const [u, v, w] = near.map(n => {
        const d = [0, 1, 2].map(axis => shape[3 * n + axis]! - shape[3 * i + axis]!);
        return d.map(x => x / Math.hypot(...d));
      }) as [number[], number[], number[]];
      return [Math.abs([0, 1, 2].reduce((sum, k) => sum + u[k]! * cross(v, w)[k]!, 0))];
    });
    expect(Math.max(...volumes)).toBeGreaterThan(0.35);
    expect(lockedCenters(molecule, relaxed.hydrogenParents, shape, session.unheldStereo)).toEqual([]);
    session.close();
  });
});

describe("group labels", () => {
  it("holds a center with OMe and OH, which the engine's stand-ins make look alike", LIMIT, async () => {
    // A sugar's anomeric carbon with OMe, and an OAc: the engine sees two hydroxyls on one carbon's side.
    const sugar = relabel(drawSmiles(rdkit, "O[C@@H]1O[C@H](CO)[C@@H](O)[C@H](O)[C@H]1O"), { 0: "OMe", 5: "OAc" });
    const { session, check, frames, states } = await openOn(sugar);
    expect(session.standInAtoms).toEqual([0, 5]);
    for (const [atom, direction] of [[1, [0, 0, 1]], [1, [0, 0, -1]], [0, [-1, 0.3, 0.4]]] as const) {
      session.grab(atom);
      await pullAlong(session, frames, straightPath(session.state.heldPosition!, direction, 3), 20);
      session.release();
      await session.whenIdle();
    }
    expect(states.every(state => check(state.drawn) === undefined)).toBe(true);
    expect(states.length).toBeGreaterThan(30);
    session.close();
  });

  /** Every shape shown, and every one the engine answered with, reads as the opening one does. */
  async function keeps(
    molecule: MoleculeObject, read: (shape: ArrayLike<number>) => number,
    pulls: (shape: Float64Array) => readonly (readonly [number, readonly [number, number, number]])[]
  ) {
    const { session, recorder, frames, states } = await openOn(molecule);
    const ids = engineIds(molecule, session, recorder);
    const opened = whole(session.state);
    const hand = read(opened);
    expect(hand).not.toBe(0);
    for (const [atom, target] of pulls(opened)) await pullPast(session, frames, atom, target, 10);
    expect(states.filter(state => read(whole(state)) !== hand), "shown turned over").toEqual([]);
    const answered = recorder.answers.map(answer => engine3dCoordsInAtomOrder(ids, answer.coords)!);
    expect(answered.filter(shape => read(shape) !== hand), "the engine turned it over").toEqual([]);
    expect(answered.length).toBeGreaterThan(20);
    session.close();
  }

  // None of the first four has a wedge. As bare carbons and oxygens the labels looked like the group
  // beside them, the engine saw no stereocenter, and pulls turned it over.
  it.each([
    ["Ph beside CH3", "CC(O)C", { 3: "Ph" }, [1, 0, 2, 3]],
    ["OMe beside OH", "OC(O)CC", { 0: "OMe" }, [1, 0, 2, 3]],
    ["CO2H beside a drawn CH2OH", "OCC(C)C", { 4: "CO2H" }, [2, 1, 3, 4]],
    ["Et beside OMe", "CC(O)C", { 2: "OMe", 3: "Et" }, [1, 0, 2, 3]],
    ["a wedged Ph", "C[C@H](O)C", { 3: "Ph" }, [1, 0, 2, 3]]
  ] as const)("keeps the hand of a center with %s", LIMIT, async (_name, smiles, labels, center) => {
    const [at, a, b, c] = center;
    await keeps(relabel(drawSmiles(rdkit, smiles), labels), shape => handedness(shape, center),
      shape => [[a, mirrored(shape, a, [at, b, c])], [b, mirrored(shape, b, [at, a, c])], [c, mirrored(shape, c, [at, a, b])],
        [at, mirrored(shape, at, [a, b, c])]]);
  });

  it("keeps E/Z with two different labels on one alkene carbon", LIMIT, async () => {
    const alkene = relabel(drawSmiles(rdkit, "CC(C)=CC"), { 0: "Ph", 2: "Et" });
    const at = (shape: Float64Array, atom: number) => [shape[3 * atom]!, shape[3 * atom + 1]!, shape[3 * atom + 2]!] as const;
    await keeps(alkene, shape => sameSide(shape, [0, 1, 3, 4]), shape => [[0, at(shape, 2)], [2, at(shape, 0)], [4, [
      2 * shape[9]! - shape[12]!, 2 * shape[10]! - shape[13]!, 2 * shape[11]! - shape[14]!]]]);
  });
});

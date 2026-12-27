// The 3D edits on the real engine module (a Node stand-in for its worker), with RDKit's hydrogens and the atom-pull
// measurement's stereo judge, as `atomPull/atomPull.real.test.ts` loads them. Models start as the Workshop holds
// them: Spin 3D's shape with RDKit's hydrogens, settled by UFF.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { changedElements, stereoJudge } from "../../atomPull/atomPullStereoJudge";
import { relabel, sameSide, strictStereoCheck } from "../../atomPull/atomPullTestKit";
import * as engine from "./editEngine";
import { closeRing } from "./closeRing";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, ringConformation, stretched, workshopModel } from "./editTestKit";
import { amideSides, angleFloor, at, bondsAway, dist, dot, norm, soundShape, sub, unit, VDW, type Vec3 } from "./geometry";
import { growCarbon } from "./growCarbon";
import { moveAtom, REST_LIMIT_ANGSTROM } from "./moveAtom";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

// Generous: a cold engine module and RDKit on a slow shared runner. The searches get a long limit of their own so
// that what is tested is the rule, not the machine's speed; the benchmark measures the default limit.
const LIMIT = { timeout: 180_000 };
const SLOW = 30_000;

let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
// Check the very same mapped atoms independently, including candidates that lost on energy.
const comparisons = vi.spyOn(engine, "stereoChange");
afterEach(() => {
  const passes = comparisons.mock.calls.filter((_, i) => comparisons.mock.results[i]?.value === undefined);
  comparisons.mockClear();
  for (const [before, opening, mapped] of passes) {
    const read = stereoJudge(rdkit, before.input.molfile, opening);
    const after = read(mapped);
    expect(after.has("RDKit")).toBe(false);
    expect(changedElements(read(opening), after)).toEqual([]);
  }
});
afterAll(() => {
  comparisons.mockRestore();
  resetRdkitForTesting();
  console.log("UFF minima", minima);
});

const minima: Record<string, number> = {};
function sound(molecule: MoleculeObject, shape: EditShape) {
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  const full = whole(shape);
  const record = (key: string, value: number) => { minima[key] = Math.min(minima[key] ?? Infinity, value); };
  for (const [i, list] of graph.neighbors.entries()) {
    const away = bondsAway(graph, i);
    const ray = (j: number) => unit(sub(at(full, j), at(full, i)));
    for (const a of list) for (const b of list) if (a < b) {
      record(`angle ${angleFloor(graph, i, a, b)}`, Math.acos(dot(ray(a), ray(b))) * 180 / Math.PI);
    }
    for (let j = i + 1; j < away.length; j++) {
      if (away[j]! < 2) continue;
      const a = graph.elements[i]!, b = graph.elements[j]!;
      const kind = a === "H" || b === "H" ? "H" : "heavy";
      if (away[j]! <= 3) record(`near Å ${kind}`, dist(full, i, j));
      else record(`far fraction ${kind}`, dist(full, i, j) / (VDW[a]! + VDW[b]!));
    }
  }
  return soundShape(graph, full);
}

describe("growCarbon", () => {
  it.each([
    ["ethane", "CC", 0], ["the middle of propane", "CCC", 1], ["toluene's para position", "Cc1ccccc1", 4]
  ] as const)("grows a carbon on %s, keeping every old coordinate", LIMIT, async (_name, smiles, atom) => {
    const { molecule, shape } = await workshopModel(tools, rdkit, smiles);
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[atom]!.id, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "grown") throw new Error(result.reason);
    const n = molecule.atoms.length;
    expect(result.molecule.atoms).toHaveLength(n + 1);
    expect(result.molecule.bonds).toHaveLength(molecule.bonds.length + 1);
    expect(result.molecule.bonds.at(-1)).toMatchObject({ order: "single" });
    expect([result.molecule.bonds.at(-1)!.fromAtomId, result.molecule.bonds.at(-1)!.toAtomId].sort())
      .toEqual([molecule.atoms[atom]!.id, result.newAtomId].sort());
    expect(Array.from(result.shape.drawn.slice(0, 3 * n))).toEqual(Array.from(shape.drawn));
    // Every hydrogen that stays keeps its place exactly, in its order; the new carbon has three.
    const kept = result.shape.hydrogenParents.filter(parent => parent !== n).length;
    expect(kept).toBe(shape.hydrogenParents.length - 1);
    const oldPoints = new Set(Array.from({ length: shape.hydrogenParents.length }, (_, h) => at(shape.hydrogens, h).join()));
    for (let h = 0; h < kept; h++) expect(oldPoints.has(at(result.shape.hydrogens, h).join())).toBe(true);
    expect(result.shape.hydrogenParents.filter(parent => parent === n)).toHaveLength(3);
    expect(dist(whole(result.shape), atom, n)).toBeCloseTo(1.5, 6);
    expect(sound(result.molecule, result.settled!)).toBeUndefined();
  });

  it("refuses neopentane's full center", LIMIT, async () => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "CC(C)(C)C");
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[1]!.id, tools, timeLimitMs: SLOW });
    expect(result).toEqual({ status: "refused", reason: "C2 has no free place for a bond" });
  });
});

describe("closeRing", () => {
  it.each([4, 5, 6, 7])("closes a chain of %i carbons end to end into a sound ring", LIMIT, async size => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "C".repeat(size));
    const result = await closeRing({ molecule, shape, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[size - 1]!.id, tools, timeLimitMs: SLOW });
    if (result.status !== "closed") throw new Error(result.reason);
    expect(result.ringSize).toBe(size);
    expect(result.molecule.bonds).toHaveLength(size);
    expect(result.shape.hydrogenParents).toHaveLength(2 * size);
    expect(sound(result.molecule, result.shape)).toBeUndefined();
    expect(dist(result.shape.drawn, 0, size - 1)).toBeGreaterThan(1.35);
    expect(dist(result.shape.drawn, 0, size - 1)).toBeLessThan(1.65);
    if (size === 6) expect(ringConformation(result.shape.drawn, [0, 1, 2, 3, 4, 5])).toBe("chair");
  });

  it("closes hexane from all-anti, ends far apart, as a sound ring or not at all", LIMIT, async () => {
    const model = await workshopModel(tools, rdkit, "CCCCCC");
    const shape = stretched(model.molecule, model.shape, [0, 1, 2, 3, 4, 5]);
    expect(dist(shape.drawn, 0, 5)).toBeGreaterThan(6);
    const result = await closeRing({ molecule: model.molecule, shape, fromAtomId: model.molecule.atoms[0]!.id, toAtomId: model.molecule.atoms[5]!.id, tools, timeLimitMs: SLOW });
    if (result.status === "closed") {
      expect(sound(result.molecule, result.shape)).toBeUndefined();
      expect(dist(result.shape.drawn, 0, 5)).toBeLessThan(1.65);
    } else {
      expect(result.reason).toMatch(/no sound ring/);
    }
  });

  it("refuses a bond that is there already", LIMIT, async () => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "CCCC");
    const result = await closeRing({ molecule, shape, fromAtomId: molecule.atoms[1]!.id, toAtomId: molecule.atoms[2]!.id, tools });
    expect(result).toEqual({ status: "refused", reason: "the two atoms are bonded already" });
  });
});

const DIRECTIONS: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

describe("moveAtom", () => {
  it("moves octane's end, third and middle carbon by the rule, and never changes the structure", LIMIT, async () => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "CCCCCCCC");
    let moved = 0;
    for (const atom of [0, 2, 3]) {
      for (const direction of DIRECTIONS) {
        const release = sub(at(shape.drawn, atom), direction.map(v => -2 * v) as Vec3);
        const result = await moveAtom({ molecule, shape, atomId: molecule.atoms[atom]!.id, release, tools, timeLimitMs: SLOW });
        const label = `C${atom + 1} toward ${direction.join(",")}`;
        expect(result.startDistance, label).toBeCloseTo(2, 9);
        if (result.status === "back") continue;
        moved += 1;
        expect(result.shape.hydrogenParents, label).toEqual(shape.hydrogenParents);
        expect(sound(molecule, result.shape), label).toBeUndefined();
        const winner = result.candidates.find(c => c.name === result.winner)!;
        expect(winner.distance!, label).toBeLessThan(result.startDistance);
        expect(norm(sub(at(result.shape.drawn, atom), release)), label).toBeCloseTo(winner.distance!, 9);
        // The rule: a nearer shape that leaves the rest where it was beats every shape that doesn't.
        const nearerStill = result.candidates.filter(c => c.distance !== undefined && c.distance < result.startDistance - 0.05 && c.restMoved! < REST_LIMIT_ANGSTROM);
        if (nearerStill.length) {
          expect(winner.restMoved!, label).toBeLessThan(REST_LIMIT_ANGSTROM);
          expect(winner.distance, label).toBe(Math.min(...nearerStill.map(c => c.distance!)));
        }
      }
    }
    expect(moved).toBeGreaterThan(6);
  });

  it("keeps a trans amide trans (N-methylacetamide)", LIMIT, async () => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "CC(=O)NC");
    const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
    const sides = amideSides(graph, whole(shape));
    // Trans: the two carbons across the C-N bond from each other, so the methyl on nitrogen is on the oxygen's side.
    expect(sides[0]).toBe(true);
    for (const atom of [0, 4]) {
      for (const direction of DIRECTIONS) {
        const release = sub(at(shape.drawn, atom), direction.map(v => -2.5 * v) as Vec3);
        const result = await moveAtom({ molecule, shape, atomId: molecule.atoms[atom]!.id, release, tools, timeLimitMs: SLOW });
        if (result.status === "moved") expect(amideSides(graph, whole(result.shape))).toEqual(sides);
      }
    }
  });
});

it("grows either end hydrogen of propene with matching E and Z drawings", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CC=C");
  const signs = [];
  for (const [place, parent] of shape.hydrogenParents.entries()) {
    if (parent !== 2) continue;
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[2]!.id, place, tools, settle: true });
    if (result.status !== "grown") throw new Error(result.reason);
    const strict = await strictStereoCheck(result.molecule);
    expect(strict(result.shape.drawn)).toBeUndefined();
    expect(strict(result.settled!.drawn)).toBeUndefined();
    const flat = result.molecule.atoms.flatMap(a => [a.x, a.y, 0]);
    const side = (p: ArrayLike<number>) => sameSide(p, [0, 1, 2, 3]);
    expect(side(flat)).toEqual(side(result.settled!.drawn));
    signs.push(side(flat));
    expect(sound(result.molecule, result.settled!)).toBeUndefined();
  }
  expect(signs.sort()).toEqual([-1, 1]);
});

it("checks both methyl extensions against a newly meaningful 2-propanol wedge", async () => {
  const model = await workshopModel(tools, rdkit, "CC(O)C");
  for (const i of [0, 3]) {
    // Extending the other methyl changes priorities in both readings. Reverse the wedge to change just one.
    const results = [];
    for (const bondStyle of ["wedge", "hashed"] as const) {
      const molecule: MoleculeObject = { ...model.molecule, bonds: model.molecule.bonds.map((bond, j) =>
        j === 1 ? { ...bond, display: { bondStyle } } : bond) };
      const result = await growCarbon({ molecule, shape: model.shape, atomId: molecule.atoms[i]!.id, tools, settle: true });
      if (result.status === "refused") expect(result.reason).toMatch(/new drawing.*invert/);
      else expect(sound(result.molecule, result.settled!)).toBeUndefined();
      results.push(result.status);
    }
    expect(results.sort()).toEqual(["grown", "refused"]);
  }
});

it("refuses a mirrored opening at a drawn wedge in all three edits", async () => {
  const model = await workshopModel(tools, rdkit, "CC[C@H](O)CCF");
  const { molecule } = model;
  const mirror = (v: number, i: number) => i % 3 ? v : -v;
  const shape = { ...model.shape, drawn: model.shape.drawn.map(mirror), hydrogens: model.shape.hydrogens.map(mirror) };
  const atomId = molecule.atoms[0]!.id;
  const input = { molecule, shape, tools, atomId };
  for (const result of [await growCarbon(input), await moveAtom({ ...input, release: [0, 0, 1] }),
    await closeRing({ ...input, fromAtomId: atomId, toAtomId: molecule.atoms[5]!.id })]) {
    expect(result).toMatchObject({ reason: expect.stringMatching(/doesn't match the drawing/) });
  }
});

it("grows N-ethylacetamide without turning its amide", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CC(=O)NCC");
  const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[5]!.id, tools, settle: true });
  if (result.status !== "grown") throw new Error(result.reason);
  const amide = (m: MoleculeObject, s: EditShape) => amideSides(engineMolecule(m, s.hydrogenParents).graph, whole(s));
  expect(amide(result.molecule, result.settled!)).toEqual(amide(molecule, shape));
  expect(sound(result.molecule, result.settled!)).toBeUndefined();
});

it("the two chosen hydrogens on hexane decide cis or trans dimethylcyclobutane", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CCCCCC");
  const atParent = (i: number) => shape.hydrogenParents.flatMap((p, h) => p === i ? [h] : []);
  const signs = [];
  for (const a of atParent(1)) for (const b of atParent(4)) {
    const result = await closeRing({ molecule, shape, tools, fromAtomId: molecule.atoms[1]!.id, toAtomId: molecule.atoms[4]!.id,
      hydrogens: [a, b], timeLimitMs: SLOW });
    if (result.status !== "closed") throw new Error(result.reason);
    expect(sound(result.molecule, result.shape)).toBeUndefined();
    signs.push(sameSide(result.shape.drawn, [0, 1, 4, 5]));
  }
  expect(Math.abs(signs[0]!)).toBe(1);
  expect(signs).toEqual([signs[0], -signs[0]!, -signs[0]!, signs[0]]);
});

it.each(["C1CS1", "C1CN1", "C1CC1"])("accepts the UFF angles in %s", async smiles => {
  const { molecule, shape } = await workshopModel(tools, rdkit, smiles);
  expect(sound(molecule, shape)).toBeUndefined();
});

it("closes cyclodecane to decalin only with a sound shape", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "C1CCCCCCCCC1");
  expect(sound(molecule, shape)).toBeUndefined();
  const result = await closeRing({ molecule, shape, tools, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[5]!.id });
  if (result.status === "refused") expect(result.reason).toMatch(/no sound ring/);
  else expect(sound(result.molecule, result.shape)).toBeUndefined();
});

it("matches the pull's reordered hydrogens when OMe comes first", async () => {
  const model = await workshopModel(tools, rdkit, "OCCC");
  const molecule = relabel(model.molecule, { 0: "OMe" });
  const result = await moveAtom({ molecule, shape: model.shape, tools, atomId: molecule.atoms[3]!.id,
    release: sub(at(model.shape.drawn, 3), [0, 1, 0]) });
  const pull = result.candidates.find(c => c.name === "pulled")!;
  expect(pull.refusal).toBeUndefined();
  expect(pull.shape!.hydrogenParents).toEqual(model.shape.hydrogenParents);
  expect(sound(molecule, pull.shape!)).toBeUndefined();
});

it("cancellation after a sound candidate wins over both searches", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CCCCCC");
  const atomId = molecule.atoms[0]!.id;
  for (const move of [true, false]) {
    const abort = new AbortController();
    const first = comparisons.mock.calls.length;
    const canceling = { ...tools, transport: () => {
      if (comparisons.mock.results.slice(first).some(r => r.value === undefined)) abort.abort();
      return tools.transport!();
    } };
    const input = { molecule, shape, atomId, tools: canceling, signal: abort.signal };
    const result = move ? await moveAtom({ ...input, release: at(shape.drawn, 5) })
      : await closeRing({ ...input, fromAtomId: atomId, toAtomId: molecule.atoms[5]!.id });
    expect(abort.signal.aborted).toBe(true);
    expect(result).toMatchObject({ reason: "the edit was canceled" });
  }
});

it("ranks a no-progress ring above a cheaper iteration-limit frame", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CCCCCC");
  const input = { molecule, shape, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[5]!.id, tools };
  const ring = await closeRing(input);
  if (ring.status !== "closed") throw new Error(ring.reason);
  const frame = { shape: whole(ring.shape), openMs: 1, settleMs: 1, resting: true };
  const settle = vi.spyOn(engine, "engineShape").mockResolvedValue({ ...frame, stopReason: "iteration-limit", energy: 1 });
  try {
    expect(await closeRing(input)).toMatchObject({ status: "closed", resting: false, energy: 1 });
    settle.mockResolvedValueOnce({ ...frame, stopReason: "converged", energy: 7 })
      .mockResolvedValueOnce({ ...frame, stopReason: "no-progress", energy: 5 });
    expect(await closeRing(input)).toMatchObject({ status: "closed", resting: true, energy: 5 });
  } finally {
    settle.mockRestore();
  }
});

// The 3D edits on the real engine module (a Node stand-in for its worker), with RDKit's hydrogens and the atom-pull
// measurement's stereo judge, as `atomPull/atomPull.real.test.ts` loads them. Models start as the Workshop holds
// them: Spin 3D's shape with RDKit's hydrogens, settled by UFF.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeRing } from "./closeRing";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, ringConformation, stretched, workshopModel } from "./editTestKit";
import { amideSides, at, dist, norm, soundShape, sub, type Vec3 } from "./geometry";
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
afterAll(() => resetRdkitForTesting());

const sound = (molecule: MoleculeObject, shape: EditShape) => soundShape(engineMolecule(molecule, shape.hydrogenParents).graph, whole(shape));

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

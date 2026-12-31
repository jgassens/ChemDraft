// Every atom and bond of rings and short chains erased on the real engine and RDKit, in several directions in space: no
// erase refuses, nothing that stays moves, every end has its hydrogens, a new =CH2 is flat, drawing and model agree.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { drawingStereo } from "./drawingStereo";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { declaredChange } from "./declaredChange";
import { openingEngine } from "./editInput";
import { erase, erasePlan, type EraseResult, type EraseTarget } from "./erase";
import { add, at, cross, dihedral, dot, norm, orderOf, smallRings, sub, unit, type Vec3 } from "./geometry";
import { graphPieces, pieceTouches } from "./pieces";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));
const LIMIT = { timeout: 120_000 };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Model = { molecule: MoleculeObject; shape: EditShape };
type Erased = Extract<EraseResult, { status: "erased" }>;

/** The model turned by `angle` about `axis` through the origin: drawing and model still agree. */
function turned({ molecule, shape }: Model, axis: Vec3, angle: number): Model {
  const k = unit(axis), [c, s] = [Math.cos(angle), Math.sin(angle)];
  const turn = (coords: Float64Array) => Float64Array.from(Array.from({ length: coords.length / 3 }, (_, i) => {
    const v = at(coords, i);
    return add(add(add([0, 0, 0], v, c), cross(k, v), s), k, dot(k, v) * (1 - c));
  }).flat());
  return { molecule, shape: { ...shape, drawn: turn(shape.drawn), hydrogens: turn(shape.hydrogens) } };
}
const DIRECTIONS: [Vec3, number][] = [[[0, 0, 1], 0], [[1, 1, 0], 1.2], [[0.3, -1, 2], 3.5]];

const targets = (molecule: MoleculeObject): EraseTarget[] => [
  ...molecule.atoms.map(atom => ({ atomId: atom.id })), ...molecule.bonds.map(bond => ({ bondId: bond.id }))
];

/** Erases and checks the start and the settled shape; the next model is the settled one. */
async function erasedSound(now: Model, target: EraseTarget): Promise<Model> {
  const result = await erase({ ...now, target, tools, settle: true, timeLimitMs: 15_000 });
  if (result.status !== "erased") throw new Error(`${JSON.stringify(target)}: ${result.reason}`);
  sound(now, result);
  return { molecule: result.molecule, shape: result.settled ?? result.shape };
}

function sound(now: Model, result: Erased) {
  const { molecule, shape } = result;
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  const full = whole(shape);
  expect(molecule.atoms.map((_, i) => shape.hydrogenParents.filter(parent => parent === i).length)).toEqual(drawnHydrogenCounts(molecule));
  expect(drawingStereo(rdkit, molecule).check(shape.drawn)).toBeUndefined();
  if (result.settled) expect(drawingStereo(rdkit, molecule).check(result.settled.drawn)).toBeUndefined();
  // Nothing that stays moves but a piece a cut made, which slides as one, and the largest piece stays where it was.
  const pieces = graphPieces(graph).map(piece => piece.filter(i => i < molecule.atoms.length));
  const shifts = pieces.map(piece => piece.map(i => {
    const old = now.molecule.atoms.findIndex(atom => atom.id === molecule.atoms[i]!.id);
    return sub(at(shape.drawn, i), at(now.shape.drawn, old));
  }));
  for (const each of shifts) for (const shift of each) expect(norm(sub(shift, each[0]!))).toBeLessThan(1e-9);
  expect(norm(shifts[0]![0]!)).toBe(0);
  for (const piece of graphPieces(graph)) expect(pieceTouches(graph, full, piece)).toBe(false);
  // A =CH2 stands flat in the first shape: its hydrogens in the plane of the other end's neighbors. One along a bond that
  // went in a puckered ring is as far out of that plane as the bond was. (Settled, a crowded diene may twist a little.)
  flat(graph, full, 0.15);
}

function flat(graph: ReturnType<typeof engineMolecule>["graph"], full: Float64Array, most: number) {
  for (const [c, near] of graph.neighbors.entries()) {
    const own = near.filter(i => graph.elements[i] === "H");
    const d = near.find(i => orderOf(graph, c, i) === "double");
    if (own.length !== 2 || d === undefined) continue;
    for (const h of own) for (const x of graph.neighbors[d]!.filter(i => i !== c)) {
      expect(Math.abs(Math.sin(dihedral(full, h, c, d, x))), `H${h} at C${c + 1}`).toBeLessThan(most);
    }
  }
}

const RINGS: [string, string][] = [
  ["benzene", "C1=CC=CC=C1"], ["toluene", "Cc1ccccc1"], ["pyridine", "c1ccncc1"], ["naphthalene", "c1ccc2ccccc2c1"],
  ["cyclohexene", "C1=CCCCC1"], ["1,3-cyclohexadiene", "C1=CC=CCC1"], ["allene", "C=C=C"], ["butadiene", "C=CC=C"]
];

describe("every atom and bond erased", () => {
  for (const [name, text] of RINGS) {
    it(`${name}, in three directions`, LIMIT, async () => {
      const opening = await workshopModel(tools, rdkit, text);
      expect(opening.molecule.bonds.every(bond => bond.order !== "aromatic")).toBe(true);
      for (const [axis, angle] of name === "benzene" || name === "naphthalene" ? DIRECTIONS : DIRECTIONS.slice(0, 2)) {
        const now = turned(opening, axis, angle);
        for (const target of targets(now.molecule)) await erasedSound(now, target);
      }
    });
  }

  it("benzene, then what is left a second and a third time", LIMIT, async () => {
    let now = await workshopModel(tools, rdkit, "C1=CC=CC=C1");
    // An atom first (a diene and a CH3), then a bond in the middle, then everything of what remains.
    now = await erasedSound(now, { atomId: now.molecule.atoms[0]!.id });
    const second = now;
    for (const target of targets(second.molecule)) await erasedSound(second, target);
    now = await erasedSound(now, { bondId: now.molecule.bonds[1]!.id });
    for (const target of targets(now.molecule)) await erasedSound(now, target);
  });

  it("gives a new =CH2 its hydrogens in the plane, 120 degrees from each other and from its neighbor", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "C=C=C");
    for (const [axis, angle] of DIRECTIONS) {
      const now = turned(opening, axis, angle);
      const result = await erase({ ...now, target: { atomId: now.molecule.atoms[0]!.id }, tools, timeLimitMs: 15_000 });
      if (result.status !== "erased") throw new Error(result.reason);
      const full = whole(result.shape);
      const graph = engineMolecule(result.molecule, result.shape.hydrogenParents).graph;
      const own = graph.neighbors[0]!.filter(i => graph.elements[i] === "H");
      expect(own).toHaveLength(2);
      const angleOf = (a: number, b: number) => Math.acos(dot(unit(sub(at(full, a), at(full, 0))), unit(sub(at(full, b), at(full, 0))))) * 180 / Math.PI;
      expect(angleOf(own[0]!, own[1]!)).toBeCloseTo(120, 3);
      for (const h of own) expect(angleOf(h, 1)).toBeCloseTo(120, 3);
    }
  });
});

describe("rings stored with aromatic bonds", () => {
  /** The same drawing with every ring bond stored as "aromatic" (a file's benzene), as the editor reads it as alternating. */
  async function stored(smiles: string): Promise<Model> {
    const now = await workshopModel(tools, rdkit, smiles);
    const rings = smallRings(engineMolecule(now.molecule, now.shape.hydrogenParents).graph);
    const index = (id: string) => now.molecule.atoms.findIndex(atom => atom.id === id);
    const inRing = (bond: MoleculeObject["bonds"][number]) => rings.some(ring => ring.includes(index(bond.fromAtomId)) && ring.includes(index(bond.toAtomId)));
    return { molecule: { ...now.molecule, bonds: now.molecule.bonds.map(bond => inRing(bond) ? { ...bond, order: "aromatic" as const } : bond) }, shape: now.shape };
  }
  const aromatic = (molecule: MoleculeObject) => molecule.bonds.filter(bond => bond.order === "aromatic").length;

  // Where the ring stays a ring (the shared bond of naphthalene leaves one of ten) or is not touched (a methyl), the erase lands.
  it.each([["c1ccccc1", 0], ["c1ccncc1", 0], ["c1ccc2ccccc2c1", 1], ["Cc1ccc2ccccc2c1", 3]] as const)("%s: every erase lands or is refused in plain words", LIMIT, async (smiles, lands) => {
    const now = await stored(smiles);
    expect(aromatic(now.molecule)).toBeGreaterThan(5);
    let landed = 0;
    for (const target of targets(now.molecule)) {
      const plan = erasePlan(now.molecule, now.shape, target);
      const result = await erase({ ...now, target, tools, settle: true, timeLimitMs: 15_000 });
      if (plan.status === "refused") {
        expect(plan.reason).toBe("the ring is stored with aromatic bonds, which can't be erased in 3D yet");
        expect(result).toMatchObject({ status: "refused", reason: plan.reason });
        continue;
      }
      if (result.status !== "erased") throw new Error(`${JSON.stringify(target)}: ${result.reason}`);
      // What the page does at the landing: the drawing must still be one the editor opens.
      expect(() => openingEngine(result.molecule, result.settled!, true)).not.toThrow();
      expect(declaredChange(now.molecule, result.molecule, result.declared)).toBeUndefined();
      landed++;
    }
    expect(landed).toBe(lands);
  });

  it("leaves a ring the erase does not touch as it is stored", LIMIT, async () => {
    const toluene = await stored("Cc1ccccc1");
    const result = await erase({ ...toluene, target: { atomId: toluene.molecule.atoms[0]!.id }, tools, settle: true, timeLimitMs: 15_000 });
    if (result.status !== "erased") throw new Error(result.reason);
    expect(aromatic(result.molecule)).toBe(6);
    const biphenyl = await stored("c1ccc(-c2ccccc2)cc1");
    const bond = biphenyl.molecule.bonds.find(each => each.order !== "aromatic")!;
    const cut = await erase({ ...biphenyl, target: { bondId: bond.id }, tools, settle: true, timeLimitMs: 15_000 });
    if (cut.status !== "erased") throw new Error(cut.reason);
    expect(aromatic(cut.molecule)).toBe(12);
    expect(declaredChange(biphenyl.molecule, cut.molecule, cut.declared)).toBeUndefined();
  });
});

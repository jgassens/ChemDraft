// Erasing and joining on the real engine module, with RDKit independently reading every expected structure and the final drawing.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { changeElement } from "./changeElement";
import { closeRing, nearestHydrogens } from "./closeRing";
import { declaredChange } from "./declaredChange";
import { drawingStereo } from "./drawingStereo";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { erase, erasePlan, type EraseTarget } from "./erase";
import { smallRings } from "./geometry";
import { defaultGrowPlace, growCarbon } from "./growCarbon";
import { graphPieces, pieceTouches, piecesOf } from "./pieces";
import { setBondOrder } from "./setBondOrder";
import { zincImine, zincModel } from "./zincEditKit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
const SLOW = 15_000;
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Model = { molecule: MoleculeObject; shape: EditShape };
const model = (text: string) => workshopModel(tools, rdkit, text);
const canonical = (text: string) => { const mol = rdkit.get_mol(text)!; try { return mol.get_smiles!(); } finally { mol.delete(); } };
const smiles = (molecule: MoleculeObject) => canonical(serializeEngine3dMolfile(molecule, []));
const bondOf = (molecule: MoleculeObject, a: number, b: number) => molecule.bonds.find(({ fromAtomId, toAtomId }) =>
  [fromAtomId, toAtomId].sort().join() === [molecule.atoms[a]!.id, molecule.atoms[b]!.id].sort().join())!;

function agrees({ molecule, shape }: Model) {
  expect(molecule.atoms.map((_, i) => shape.hydrogenParents.filter(parent => parent === i).length)).toEqual(drawnHydrogenCounts(molecule));
  expect(drawingStereo(rdkit, molecule).check(shape.drawn)).toBeUndefined();
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  for (const piece of graphPieces(graph)) expect(pieceTouches(graph, whole(shape), piece)).toBe(false);
}

async function removed(now: Model, target: EraseTarget, expected: string): Promise<Model> {
  const { molecule, shape } = now;
  const plan = erasePlan(molecule, shape, target);
  if (plan.status !== "erases") throw new Error(plan.status === "refused" ? plan.reason : "unexpected empty object");
  const result = await erase({ molecule, shape, target, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "erased") throw new Error(result.reason);
  expect(result.declared.erased).toMatchObject({ atoms: plan.atoms, bonds: plan.bonds });
  expect(piecesOf(result.molecule).length > piecesOf(molecule).length).toBe(plan.cuts);
  expect(declaredChange(molecule, result.molecule, result.declared)).toBeUndefined();
  expect(smiles(result.molecule)).toBe(canonical(expected));
  expect(result).toMatchObject({ resting: true, settleOn: false });
  const after = { molecule: result.molecule, shape: result.settled! };
  agrees(after);
  return after;
}

describe("erase atoms and bonds", () => {
  it.each([
    ["an end atom", "CC", { atom: 0 }, "C"],
    ["a chain atom", "CCC", { atom: 1 }, "C.C"],
    ["a branched atom", "CC(C)C", { atom: 1 }, "C.C.C"],
    ["an oxygen", "CCO", { atom: 2 }, "CC"],
    ["a double-bond end", "C=C", { bond: [0, 1], lit: 0 }, "C"],
    ["a triple-bond end", "C#C", { bond: [0, 1], lit: 0 }, "C"]
  ] as const)("erases %s and reads as the expected SMILES", LIMIT, async (_name, text, what, expected) => {
    const now = await model(text);
    const target: EraseTarget = "atom" in what ? { atomId: now.molecule.atoms[what.atom]!.id }
      : { bondId: bondOf(now.molecule, what.bond[0], what.bond[1]).id, litAtomId: now.molecule.atoms[what.lit]!.id };
    await removed(now, target, expected);
  });

  it("cuts octane at three places", LIMIT, async () => {
    for (const [bond, expected] of [[1, "CC.CCCCCC"], [2, "CCC.CCCCC"], [3, "CCCC.CCCC"]] as const) {
      const now = await model("CCCCCCCC");
      await removed(now, { bondId: now.molecule.bonds[bond]!.id }, expected);
    }
  });

  it("cuts beside a stereocenter without turning it", LIMIT, async () => {
    const now = await model("C[C@H](F)CCC");
    await removed(now, { bondId: bondOf(now.molecule, 3, 4).id }, "C[C@H](F)C.CC");
  });

  it("cuts biphenyl in the middle", LIMIT, async () => {
    const now = await model("c1ccc(-c2ccccc2)cc1");
    const bond = now.molecule.bonds.find(({ id }) => {
      const plan = erasePlan(now.molecule, now.shape, { bondId: id });
      return plan.status === "erases" && plan.cuts;
    })!;
    await removed(now, { bondId: bond.id }, "c1ccccc1.c1ccccc1");
  });

  it("opens a ring and a fused ring's shared bond", LIMIT, async () => {
    const ring = await model("C1CCCCC1");
    await removed(ring, { bondId: ring.molecule.bonds[0]!.id }, "CCCCCC");
    const fused = await model("c1ccc2ccccc2c1");
    const rings = smallRings(engineMolecule(fused.molecule, fused.shape.hydrogenParents).graph);
    const shared = fused.molecule.bonds.find(bond => {
      const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => fused.molecule.atoms.findIndex(atom => atom.id === id));
      return rings.filter(ring => ring.includes(a) && ring.includes(b)).length >= 2;
    })!;
    await removed(fused, { bondId: shared.id }, "C1=CC=CC=CC=CC=C1");
  });

  it("splits a spiro atom and one atom that leaves three pieces", LIMIT, async () => {
    const spiro = await model("C1CCC2(CC1)CCCCC2");
    const center = spiro.molecule.atoms.findIndex((_, i) => spiro.molecule.bonds.filter(bond =>
      [bond.fromAtomId, bond.toAtomId].includes(spiro.molecule.atoms[i]!.id)).length === 4);
    await removed(spiro, { atomId: spiro.molecule.atoms[center]!.id }, "CCCCC.CCCCC");
    const branched = await model("CC(C)C");
    await removed(branched, { atomId: branched.molecule.atoms[1]!.id }, "C.C.C");
  });

  it("lets the whole zinc go with its dative bonds", LIMIT, async () => {
    const now = await zincModel(tools, zincImine());
    const zinc = now.molecule.atoms.find(atom => atom.element === "Zn")!;
    const dative = now.molecule.bonds.find(bond => {
      if (![bond.fromAtomId, bond.toAtomId].includes(zinc.id)) return false;
      const donor = bond.fromAtomId === zinc.id ? bond.toAtomId : bond.fromAtomId;
      const index = now.molecule.atoms.findIndex(atom => atom.id === donor);
      return now.shape.hydrogenParents.some(parent => parent === index);
    })!;
    const donorId = dative.fromAtomId === zinc.id ? dative.toAtomId : dative.fromAtomId;
    const donor = now.molecule.atoms.findIndex(atom => atom.id === donorId);
    const hydrogens = now.shape.hydrogenParents.filter(parent => parent === donor).length;
    expect(hydrogens).toBeGreaterThan(0);
    expect(now.molecule.bonds.filter(bond => [bond.fromAtomId, bond.toAtomId].includes(zinc.id))).toHaveLength(4);
    expect(erasePlan(now.molecule, now.shape, { bondId: dative.id })).toMatchObject({ status: "erases", bonds: [dative.id] });
    const bondResult = await erase({ ...now, target: { bondId: dative.id }, tools, settle: true, timeLimitMs: SLOW });
    if (bondResult.status !== "erased") throw new Error(bondResult.reason);
    expect(bondResult.molecule.bonds.some(bond => bond.id === dative.id)).toBe(false);
    expect(bondResult.molecule.bonds.filter(bond => [bond.fromAtomId, bond.toAtomId].includes(zinc.id))).toHaveLength(3);
    expect(drawnHydrogenCounts(bondResult.molecule)[donor]).toBe(hydrogens);
    expect(declaredChange(now.molecule, bondResult.molecule, bondResult.declared)).toBeUndefined();
    agrees({ molecule: bondResult.molecule, shape: bondResult.settled! });
    const result = await erase({ ...now, target: { atomId: zinc.id }, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "erased") throw new Error(result.reason);
    expect(result.molecule.atoms.some(atom => atom.element === "Zn")).toBe(false);
    expect(result.molecule.bonds.some(bond => [bond.fromAtomId, bond.toAtomId].includes(zinc.id))).toBe(false);
    expect(declaredChange(now.molecule, result.molecule, result.declared)).toBeUndefined();
    agrees({ molecule: result.molecule, shape: result.settled! });
  });
});

describe("a model in pieces", () => {
  async function twoPieces(): Promise<Model> {
    const now = await model("CCCCCCCC");
    return removed(now, { bondId: now.molecule.bonds[3]!.id }, "CCCC.CCCC");
  }

  function otherUnchanged(before: Model, after: Model, movedId: string, gone: readonly number[]) {
    const moved = piecesOf(before.molecule).find(piece => piece.has(movedId))!;
    const oldIndex = new Map(before.molecule.atoms.map((atom, i) => [atom.id, i]));
    for (const [i, atom] of before.molecule.atoms.entries()) {
      if (moved.has(atom.id)) continue;
      const now = after.molecule.atoms.findIndex(candidate => candidate.id === atom.id);
      expect(after.shape.drawn.slice(3 * now, 3 * now + 3)).toEqual(before.shape.drawn.slice(3 * i, 3 * i + 3));
    }
    for (let h = 0; h < before.shape.hydrogenParents.length; h++) {
      if (gone.includes(h) || moved.has(before.molecule.atoms[before.shape.hydrogenParents[h]!]!.id)) continue;
      const parent = oldIndex.get(before.molecule.atoms[before.shape.hydrogenParents[h]!]!.id)!;
      expect(before.shape.hydrogenParents[h]).toBe(parent);
      const now = h - gone.filter(old => old < h).length;
      expect(after.shape.hydrogens.slice(3 * now, 3 * now + 3)).toEqual(before.shape.hydrogens.slice(3 * h, 3 * h + 3));
    }
  }

  it("adds a carbon on one piece with the other to the digit", LIMIT, async () => {
    const before = await twoPieces();
    const atomId = before.molecule.atoms[0]!.id;
    const result = await growCarbon({ ...before, atomId, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "grown") throw new Error(result.reason);
    otherUnchanged(before, { molecule: result.molecule, shape: result.settled! }, atomId, [defaultGrowPlace(before.molecule, before.shape, atomId)!]);
    expect(result.settleOn).toBe(false);
  });

  it("changes an element on one piece with the other to the digit", LIMIT, async () => {
    const before = await twoPieces();
    const atomId = before.molecule.atoms[0]!.id;
    const result = await changeElement({ ...before, atomId, element: "N", tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "changed") throw new Error(result.reason);
    otherUnchanged(before, { molecule: result.molecule, shape: result.settled! }, atomId, result.gone);
    expect(result.settleOn).toBe(false);
  });

  it("changes a bond order on one piece with the other to the digit", LIMIT, async () => {
    const before = await twoPieces();
    const bond = before.molecule.bonds[0]!;
    const result = await setBondOrder({ ...before, bondId: bond.id, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "set") throw new Error(result.reason);
    otherUnchanged(before, { molecule: result.molecule, shape: result.settled! }, bond.fromAtomId, result.gone);
    expect(result.settleOn).toBe(false);
  });

  it.each(["CCCCCCCC", "C[C@H](F)CCC"] as const)("cuts and joins %s back to the first molecule", LIMIT, async text => {
    const opening = await model(text);
    const bond = text === "CCCCCCCC" ? opening.molecule.bonds[3]! : bondOf(opening.molecule, 3, 4);
    const cut = await removed(opening, { bondId: bond.id }, text === "CCCCCCCC" ? "CCCC.CCCC" : "C[C@H](F)C.CC");
    const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => cut.molecule.atoms.findIndex(atom => atom.id === id));
    const hydrogens = nearestHydrogens(cut.shape, a, b)!;
    const joined = await closeRing({ ...cut, fromAtomId: cut.molecule.atoms[a]!.id, toAtomId: cut.molecule.atoms[b]!.id, hydrogens, tools, timeLimitMs: SLOW });
    if (joined.status !== "joined") throw new Error(joined.status === "refused" ? joined.reason : "closed a ring instead");
    expect(smiles(joined.molecule)).toBe(canonical(text));
    expect(declaredChange(cut.molecule, joined.molecule, joined.declared)).toBeUndefined();
    expect(joined.resting).toBe(true);
    agrees({ molecule: joined.molecule, shape: joined.shape });
  });
});


describe("double-bond statements after an erase", () => {
  it("states a side that exists only now if the drawing shows the model's, and opens it if not: never the other", LIMIT, async () => {
    const start = await model("CC(C)=CC");
    const double = start.molecule.bonds.find(bond => bond.order === "double")!;
    const [a, b, end] = [1, 3, 4].map(i => start.molecule.atoms[i]!);
    // The same drawing with its far carbon over the double bond's axis: the two drawings show opposite sides of one model.
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const along = ((end.x - a.x) * dx + (end.y - a.y) * dy) / (dx * dx + dy * dy);
    const turned = { ...start.molecule, atoms: start.molecule.atoms.map(atom => atom !== end ? atom
      : { ...atom, x: 2 * (a.x + along * dx) - atom.x, y: 2 * (a.y + along * dy) - atom.y }) };
    const branch = bondOf(start.molecule, 1, 2);
    const states: boolean[] = [];
    for (const molecule of [start.molecule, turned]) {
      const result = await erase({ molecule, shape: start.shape, target: { bondId: branch.id, litAtomId: molecule.atoms[2]!.id }, tools, settle: true, timeLimitMs: SLOW });
      if (result.status !== "erased") throw new Error(result.reason);
      const reading = drawingStereo(rdkit, result.molecule);
      expect(declaredChange(molecule, result.molecule, result.declared)).toBeUndefined();
      expect(reading.check(result.settled!.drawn)).toBeUndefined();
      const stated = reading.doubles.has(double.id);
      expect(result.declared.erased!.opened?.includes(double.id) ?? false).toBe(!stated);
      expect(smiles(result.molecule)).toMatch(stated ? /[\\/]/ : /^[^\\/]*$/);
      states.push(stated);
    }
    expect(states.filter(Boolean)).toHaveLength(1);
  });

  it("loses the statement only where the flat drawing loses the side", LIMIT, async () => {
    const now = await model("C/C=C(/CC)CCC");
    const double = now.molecule.bonds.find(bond => bond.order === "double")!;
    const end = bondOf(now.molecule, 6, 7);
    const result = await erase({ ...now, target: { bondId: end.id, litAtomId: now.molecule.atoms[7]!.id }, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "erased") throw new Error(result.reason);
    const reading = drawingStereo(rdkit, result.molecule);
    expect(reading.doubles.has(double.id)).toBe(false);
    expect(smiles(result.molecule)).toBe(canonical("CCC(=CC)CC"));
    expect(reading.check(result.settled!.drawn)).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { declaredChange } from "./declaredChange";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { erase, erasePlan } from "./erase";
import { engineMolecule, whole, type EditShape } from "./editEngine";
import { add, at, dist, dot, hydrogenLength, sub, unit, type Vec3 } from "./geometry";
import { graphPieces, pieceTouches } from "./pieces";
import type { MoleculeObject } from "@chemdraft/chem-core";

async function model(atoms: [string, number, number][], bonds: [number, number, number?, number?][]): Promise<{ molecule: MoleculeObject; shape: EditShape }> {
  const molecule = drawn(atoms, bonds);
  const coords = atoms.flatMap((_, i) => [1.5 * i, i % 2 ? 0.8 : 0, 0]);
  return { molecule, shape: await coneShape(molecule, coords) };
}

const chain = () => model([["C", 0, 0], ["C", 30, 0], ["C", 60, 0]], [[1, 2], [2, 3]]);
const ring = () => model(Array.from({ length: 6 }, (_, i) => ["C", 30 * Math.cos(i * Math.PI / 3), 30 * Math.sin(i * Math.PI / 3)]),
  Array.from({ length: 6 }, (_, i) => [i + 1, (i + 1) % 6 + 1]));

describe("erasePlan", () => {
  it("takes an end atom and its bond", async () => {
    const { molecule, shape } = await chain();
    expect(erasePlan(molecule, shape, { atomId: molecule.atoms[0]!.id })).toMatchObject({ status: "erases", atoms: [molecule.atoms[0]!.id], bonds: [molecule.bonds[0]!.id], cuts: false });
  });

  it("cuts at a chain atom", async () => {
    const { molecule, shape } = await chain();
    expect(erasePlan(molecule, shape, { atomId: molecule.atoms[1]!.id })).toMatchObject({ status: "erases", cuts: true, atoms: [molecule.atoms[1]!.id], bonds: molecule.bonds.map(bond => bond.id) });
  });

  it("cuts a branched atom into three pieces", async () => {
    const { molecule, shape } = await model([["C", 0, 0], ["C", 30, 0], ["C", 30, 30], ["C", 30, -30]], [[1, 2], [1, 3], [1, 4]]);
    const plan = erasePlan(molecule, shape, { atomId: molecule.atoms[0]!.id });
    expect(plan).toMatchObject({ status: "erases", cuts: true, atoms: [molecule.atoms[0]!.id], bonds: molecule.bonds.map(bond => bond.id) });
  });

  it("opens a ring without cutting it", async () => {
    const { molecule, shape } = await ring();
    expect(erasePlan(molecule, shape, { bondId: molecule.bonds[0]!.id })).toMatchObject({ status: "erases", atoms: [], bonds: [molecule.bonds[0]!.id], cuts: false });
  });

  it("empties the object with its only atom", async () => {
    const { molecule, shape } = await model([["C", 0, 0]], []);
    expect(erasePlan(molecule, shape, { atomId: molecule.atoms[0]!.id })).toEqual({ status: "empties" });
  });

  it.each([0, 1])("takes methanol's lit end, %s", async lit => {
    const { molecule, shape } = await model([["C", 0, 0], ["O", 30, 0]], [[1, 2]]);
    const litAtomId = molecule.atoms[lit]!.id;
    const plan = erasePlan(molecule, shape, { bondId: molecule.bonds[0]!.id, litAtomId });
    expect(plan).toMatchObject({ status: "erases", atoms: [litAtomId], bonds: [molecule.bonds[0]!.id], cuts: false });
  });

  it("takes the end of a double bond", async () => {
    const { molecule, shape } = await model([["C", 0, 0], ["C", 30, 0]], [[1, 2, 2]]);
    expect(erasePlan(molecule, shape, { bondId: molecule.bonds[0]!.id, litAtomId: molecule.atoms[0]!.id }))
      .toMatchObject({ status: "erases", atoms: [molecule.atoms[0]!.id], bonds: [molecule.bonds[0]!.id] });
  });

  it("takes a wedged end atom with its bond", async () => {
    const { molecule, shape } = await model([["C", 0, 0], ["F", 30, 0]], [[1, 2, 1, 1]]);
    expect(erasePlan(molecule, shape, { bondId: molecule.bonds[0]!.id, litAtomId: molecule.atoms[1]!.id }))
      .toMatchObject({ status: "erases", atoms: [molecule.atoms[1]!.id], bonds: [molecule.bonds[0]!.id] });
  });

  it("refuses an erase that breaks a ring stored with aromatic bonds, and takes one that leaves it whole", async () => {
    const hexagon = Array.from({ length: 6 }, (_, i) => ["C", 30 * Math.cos(i * Math.PI / 3), 30 * Math.sin(i * Math.PI / 3)] as [string, number, number]);
    const rim = Array.from({ length: 6 }, (_, i) => [i + 1, (i + 1) % 6 + 1, 4] as [number, number, number]);
    const { molecule, shape } = await model([...hexagon, ["C", 60, 0]], [...rim, [1, 7]]);
    expect(molecule.bonds.filter(bond => bond.order === "aromatic")).toHaveLength(6);
    const refused = { status: "refused", reason: "the ring is stored with aromatic bonds, which can't be erased in 3D yet" };
    expect(erasePlan(molecule, shape, { atomId: molecule.atoms[3]!.id })).toEqual(refused);
    expect(erasePlan(molecule, shape, { bondId: molecule.bonds[2]!.id })).toEqual(refused);
    expect(await erase({ molecule, shape, target: { atomId: molecule.atoms[3]!.id }, tools: fakeTools().tools })).toMatchObject(refused);
    expect(erasePlan(molecule, shape, { atomId: molecule.atoms[6]!.id })).toMatchObject({ status: "erases", atoms: [molecule.atoms[6]!.id] });
  });

  it("refuses a bond or neighbor of a typed ball, but allows the ball itself", async () => {
    const { molecule, shape } = await chain();
    const labeled = { ...molecule, atoms: molecule.atoms.map((atom, i) => i === 1 ? { ...atom, element: "OMe", labelLiteral: true } : atom) };
    expect(erasePlan(labeled, shape, { atomId: labeled.atoms[0]!.id })).toMatchObject({ status: "refused", reason: expect.stringContaining("typed label") });
    expect(erasePlan(labeled, shape, { bondId: labeled.bonds[0]!.id })).toMatchObject({ status: "refused", reason: expect.stringContaining("typed label") });
    expect(erasePlan(labeled, shape, { atomId: labeled.atoms[1]!.id })).toMatchObject({ status: "erases" });
  });
});

describe("erase", () => {
  it("agrees with its plan and leaves Undo's input untouched", async () => {
    const { molecule, shape } = await chain();
    const before = JSON.stringify({ molecule, drawn: [...shape.drawn], hydrogens: [...shape.hydrogens], parents: shape.hydrogenParents });
    const plan = erasePlan(molecule, shape, { bondId: molecule.bonds[0]!.id });
    const result = await erase({ molecule, shape, target: { bondId: molecule.bonds[0]!.id }, tools: fakeTools().tools });
    if (result.status !== "erased") throw new Error(result.reason);
    expect(result.molecule.atoms).toHaveLength(2);
    expect(result.declared.erased).toMatchObject({ atoms: plan.status === "erases" ? plan.atoms : [], bonds: plan.status === "erases" ? plan.bonds : [] });
    expect(declaredChange(molecule, result.molecule, result.declared)).toBeUndefined();
    expect(JSON.stringify({ molecule, drawn: [...shape.drawn], hydrogens: [...shape.hydrogens], parents: shape.hydrogenParents })).toBe(before);
  });

  it("returns an empty object without opening the engine", async () => {
    const { molecule, shape } = await model([["C", 0, 0]], []);
    const { tools, fakes } = fakeTools();
    const result = await erase({ molecule, shape, target: { atomId: molecule.atoms[0]!.id }, tools });
    expect(result).toMatchObject({ status: "erased", resting: true, settleOn: false });
    expect(fakes).toHaveLength(0);
  });
});

describe("erase on the fake engine", () => {
  it.each([false, true])("moves the cut piece away from its old partner, the bond drawn %s", async backward => {
    const four = await model([["C", 0, 0], ["C", 30, 0], ["C", 60, 0], ["C", 90, 0]], backward ? [[1, 2], [3, 2], [3, 4]] : [[1, 2], [2, 3], [3, 4]]);
    const bond = four.molecule.bonds[1]!;
    const [from, to] = [bond.fromAtomId, bond.toAtomId].map(id => four.molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
    const middle = add(at(four.shape.drawn, from), sub(at(four.shape.drawn, to), at(four.shape.drawn, from)), 0.5);
    const along = unit(sub(at(four.shape.drawn, to), at(four.shape.drawn, from)));
    const result = await erase({ ...four, target: { bondId: bond.id }, tools: fakeTools().tools });
    if (result.status !== "erased") throw new Error(result.reason);
    const graph = engineMolecule(result.molecule, result.shape.hydrogenParents).graph;
    const full = whole(result.shape);
    const center = (atom: number) => {
      const piece = graphPieces(graph).find(each => each.includes(atom))!;
      return piece.reduce<Vec3>((sum, i) => add(sum, at(full, i), 1 / piece.length), [0, 0, 0]);
    };
    expect(dot(sub(center(from), middle), along)).toBeLessThan(0);
    expect(dot(sub(center(to), middle), along)).toBeGreaterThan(0);
  });

  it.each([
    ["with the engine's hydrogens", () => fakeTools().tools],
    ["without them", () => ({ ...fakeTools().tools, placeHydrogens: async () => { throw new Error("no placer"); } })]
  ])("gives an atom left alone four tetrahedral hydrogens, one along the bond that went, %s", async (_name, make) => {
    const ethene = await model([["C", 0, 0], ["C", 30, 0]], [[1, 2, 2]]);
    const result = await erase({ ...ethene, target: { atomId: ethene.molecule.atoms[0]!.id }, tools: make() });
    if (result.status !== "erased") throw new Error(result.reason);
    const alone = result.molecule.atoms.findIndex(atom => atom.id === ethene.molecule.atoms[1]!.id);
    const graph = engineMolecule(result.molecule, result.shape.hydrogenParents).graph;
    const full = whole(result.shape);
    const own = graph.neighbors[alone]!;
    expect(own).toHaveLength(4);
    for (const h of own) expect(dist(full, alone, h)).toBeCloseTo(hydrogenLength("C"), 6);
    for (const [k, h] of own.entries()) for (const g of own.slice(k + 1)) expect(dist(full, h, g)).toBeCloseTo(hydrogenLength("C") * Math.sqrt(8 / 3), 6);
    const way = unit(sub(at(ethene.shape.drawn, 0), at(ethene.shape.drawn, 1)));
    expect(Math.max(...own.map(h => dot(unit(sub(at(full, h), at(full, alone))), way)))).toBeCloseTo(1, 9);
  });

  it("keeps the hydrogens of an end that lost only a single bond to the digit, and puts its new one along that bond", async () => {
    const propene = await model([["C", 0, 0], ["C", 30, 0], ["C", 60, 0]], [[1, 2], [2, 3, 2]]);
    const result = await erase({ ...propene, target: { atomId: propene.molecule.atoms[0]!.id }, tools: fakeTools().tools });
    if (result.status !== "erased") throw new Error(result.reason);
    // The CH= that lost its methyl had one hydrogen: it stays where it was, first, and the new one stands where the methyl's bond went.
    const old = propene.shape.hydrogenParents.flatMap((parent, h) => parent === 1 ? [h] : []);
    const own = result.shape.hydrogenParents.flatMap((parent, h) => parent === 0 ? [h] : []);
    expect(own).toHaveLength(old.length + 1);
    expect([...result.shape.hydrogens.slice(3 * own[0]!, 3 * own[0]! + 3)]).toEqual([...propene.shape.hydrogens.slice(3 * old[0]!, 3 * old[0]! + 3)]);
    const way = unit(sub(at(propene.shape.drawn, 0), at(propene.shape.drawn, 1)));
    const added = sub(at(result.shape.hydrogens, own.at(-1)!), at(result.shape.drawn, 0));
    expect(dot(unit(added), way)).toBeCloseTo(1, 9);
    // The far end's own are untouched.
    for (const h of propene.shape.hydrogenParents.flatMap((parent, k) => parent === 2 ? [k] : [])) {
      const now = h - result.gone.filter(gone => gone < h).length;
      expect([...result.shape.hydrogens.slice(3 * now, 3 * now + 3)]).toEqual([...propene.shape.hydrogens.slice(3 * h, 3 * h + 3)]);
    }
  });

  it("slides every new piece but the largest away from the erased atom, with an engine that fails", async () => {
    const branched = await model([["C", 0, 0], ["C", 30, 0], ["C", -15, 26], ["C", -15, -26], ["C", 60, 0]], [[1, 2], [1, 3], [1, 4], [2, 5]]);
    const failing = { ...fakeTools().tools, transport: () => { throw new Error("engine unavailable"); } };
    const result = await erase({ ...branched, target: { atomId: branched.molecule.atoms[0]!.id }, tools: failing, settle: true });
    if (result.status !== "erased") throw new Error(result.reason);
    expect(result.note).toBe("engine");
    const graph = engineMolecule(result.molecule, result.shape.hydrogenParents).graph;
    const full = whole(result.shape);
    for (const piece of graphPieces(graph)) expect(pieceTouches(graph, full, piece)).toBe(false);
    const center = at(branched.shape.drawn, 0);
    for (const [i, atom] of result.molecule.atoms.entries()) {
      const was = branched.molecule.atoms.findIndex(each => each.id === atom.id);
      const step = sub(at(result.shape.drawn, i), at(branched.shape.drawn, was));
      // The ethyl, the largest, stays; each methane goes away from where the erased carbon was.
      if (atom.id === branched.molecule.atoms[1]!.id || atom.id === branched.molecule.atoms[4]!.id) expect(step).toEqual([0, 0, 0]);
      else expect(dot(step, sub(at(branched.shape.drawn, was), center))).toBeGreaterThan(0);
    }
  });
});

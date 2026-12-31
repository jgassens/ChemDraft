import { describe, expect, it } from "vitest";
import { declaredChange } from "./declaredChange";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { erase, erasePlan } from "./erase";
import type { EditShape } from "./editEngine";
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

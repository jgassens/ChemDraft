// The Eraser's light: what an erase plan takes, drawn as the live model and the model that is not selected both draw it.
import { describe, expect, it } from "vitest";
import { coneShape, drawn } from "./editTestKit";
import { erasePlan } from "./erase";
import { eraseLight, erasedParts, type Ball } from "./eraseLight";

const chain = () => drawn([["C", 0, 0], ["C", 30, 0], ["C", 60, 0]], [[1, 2], [2, 3]]);
const balls = (molecule: ReturnType<typeof chain>): Record<string, Ball> =>
  Object.fromEntries(molecule.atoms.map((atom, i) => [atom.id, { x: 10 * i, y: 5, radius: 4 }]));

describe("the parts an erase plan takes", () => {
  it("are its atoms and bonds, and all of them for an erase that empties the molecule", async () => {
    const molecule = chain();
    const shape = await coneShape(molecule, molecule.atoms.flatMap((_, i) => [1.5 * i, i % 2 ? 0.8 : 0, 0]));
    const end = erasePlan(molecule, shape, { atomId: molecule.atoms[0]!.id });
    if (end.status !== "erases") throw new Error("an end atom erases");
    expect(erasedParts(molecule, end)).toEqual({ atoms: [molecule.atoms[0]!.id], bonds: [molecule.bonds[0]!.id] });
    expect(erasedParts(molecule, { status: "empties" })).toEqual({
      atoms: molecule.atoms.map(atom => atom.id), bonds: molecule.bonds.map(bond => bond.id)
    });
  });
});

describe("the Eraser's light", () => {
  it("rings each atom taken a little beyond its ball, and the hydrogens the model adds to it a little less, and draws each bond", () => {
    const molecule = chain();
    const at = balls(molecule);
    const light = eraseLight(molecule, { atoms: [molecule.atoms[0]!.id], bonds: [molecule.bonds[0]!.id] }, {
      atom: index => at[molecule.atoms[index]!.id],
      hydrogens: index => index === 0 ? [{ x: 1, y: 2, radius: 3 }] : []
    }, 0.5);
    expect(light).toEqual({
      rings: [],
      erase: {
        rings: [{ x: 0, y: 5, radius: 5.5 }, { x: 1, y: 2, radius: 4 }],
        bonds: [{ from: { x: 0, y: 5 }, to: { x: 10, y: 5 } }]
      }
    });
  });

  it("leaves out what the model has not drawn, and draws nothing for a part it does not know", () => {
    const molecule = chain();
    const light = eraseLight(molecule, { atoms: [molecule.atoms[1]!.id, "gone"], bonds: [molecule.bonds[0]!.id, "gone"] }, {
      atom: index => index === 1 ? { x: 1, y: 1, radius: 2 } : undefined, hydrogens: () => []
    }, 1);
    expect(light.erase).toEqual({ rings: [{ x: 1, y: 1, radius: 5 }], bonds: [] });
  });
});

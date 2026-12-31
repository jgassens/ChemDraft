import { describe, expect, it } from "vitest";
import { declaredChange } from "./declaredChange";
import { drawn } from "./editTestKit";

const declaration = (ids: readonly string[]) => ({ addedCarbons: [], addedBonds: [], movedPiece: { atoms: ids } });

function moved(molecule: ReturnType<typeof drawn>, place: (x: number, y: number) => [number, number]) {
  return { ...molecule, atoms: molecule.atoms.map(atom => {
    const [x, y] = place(atom.x, atom.y);
    return { ...atom, x, y };
  }) };
}

function turned(molecule: ReturnType<typeof drawn>, degrees: number) {
  const angle = degrees * Math.PI / 180;
  return moved(molecule, (x, y) => [200 + x * Math.cos(angle) - y * Math.sin(angle), 100 + x * Math.sin(angle) + y * Math.cos(angle)]);
}

const bent = () => drawn([["C", 0, 0], ["C", 30, 0], ["C", 30, 30]], [[1, 2], [2, 3]]);
const branched = () => drawn([["C", 0, 0], ["C", 30, 0], ["C", -20, 20], ["C", 0, -30]], [[1, 2], [1, 3], [1, 4]]);

describe("a moved flat piece", () => {
  it.each([0, 37, 90, 180])("accepts a bent piece turned by %i degrees", degrees => {
    const before = bent(), after = turned(before, degrees);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toBeUndefined();
  });

  it.each([0, 37, 90, 180])("accepts a branched piece turned by %i degrees", degrees => {
    const before = branched(), after = turned(before, degrees);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toBeUndefined();
  });

  it("refuses a mirrored piece", () => {
    const before = branched(), after = moved(before, (x, y) => [200 - x, 100 + y]);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toContain("mirrored");
  });

  it("refuses a stretched piece", () => {
    const before = branched(), after = moved(before, (x, y) => [1.1 * x, y]);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toContain("did not move rigidly");
  });

  it("refuses one atom out of place", () => {
    const before = branched();
    const after = turned(before, 37);
    after.atoms[2] = { ...after.atoms[2]!, x: after.atoms[2]!.x + 0.1 };
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toContain("did not move rigidly");
  });

  it("accepts a straight piece turned out of its line", () => {
    const before = drawn([["C", 0, 0], ["C", 30, 0], ["C", 60, 0]], [[1, 2], [2, 3]]);
    const after = turned(before, 37);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toBeUndefined();
  });

  it("accepts one atom and a two-atom piece turned by 90 degrees", () => {
    const one = drawn([["C", 0, 0]], []);
    expect(declaredChange(one, turned(one, 90), declaration(one.atoms.map(atom => atom.id)))).toBeUndefined();
    const two = drawn([["C", 0, 0], ["O", 30, 0]], [[1, 2]]);
    expect(declaredChange(two, turned(two, 90), declaration(two.atoms.map(atom => atom.id)))).toBeUndefined();
  });
});

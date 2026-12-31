import { describe, expect, it } from "vitest";
import { declaredChange } from "./declaredChange";
import { drawn } from "./editTestKit";
import type { MoleculeObject } from "@chemdraft/chem-core";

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

describe("a stated center left without a mark", () => {
  // A center with a wedge to the bromine; the second drawing has a hashed bond from it as well.
  const center = (second = false) => drawn([["C", 0, 0], ["F", 30, 0], ["Cl", -30, 0], ["Br", 0, 30], ["C", 0, -30]],
    [[1, 2, 1, second ? 6 : 0], [1, 3], [1, 4, 1, 1], [1, 5]]);
  const without = (molecule: MoleculeObject, atomId: string): MoleculeObject => ({ ...molecule,
    atoms: molecule.atoms.filter(atom => atom.id !== atomId),
    bonds: molecule.bonds.filter(bond => bond.fromAtomId !== atomId && bond.toAtomId !== atomId) });
  const erasing = (before: MoleculeObject, unstated?: readonly string[]) => {
    const bromine = before.atoms.find(atom => atom.element === "Br")!;
    const bond = before.bonds.find(each => each.toAtomId === bromine.id)!;
    return { after: without(before, bromine.id), declared: { addedCarbons: [], addedBonds: [], erased: { atoms: [bromine.id], bonds: [bond.id], marksGone: [], ...(unstated ? { unstated } : {}) } } };
  };

  it("accepts the atom named, which was stated and has no mark of its own now", () => {
    const before = center();
    const { after, declared } = erasing(before, [before.atoms[0]!.id]);
    expect(declaredChange(before, after, declared)).toBeUndefined();
  });

  it("refuses an atom that was no stated center", () => {
    const before = center();
    const { after, declared } = erasing(before, [before.atoms[4]!.id]);
    expect(declaredChange(before, after, declared)).toContain("unstated");
  });

  it("refuses an atom that still has a mark of its own", () => {
    const before = center(true);
    const { after, declared } = erasing(before, [before.atoms[0]!.id]);
    expect(declaredChange(before, after, declared)).toContain("unstated");
  });

  it("refuses an atom that is gone", () => {
    const before = center();
    const { after, declared } = erasing(before, [before.atoms[3]!.id]);
    expect(declaredChange(before, after, declared)).toContain("unstated");
  });

  it("still accepts the erase without the list: it only tells what the page has to say", () => {
    const before = center();
    const { after, declared } = erasing(before);
    expect(declaredChange(before, after, declared)).toBeUndefined();
  });
});

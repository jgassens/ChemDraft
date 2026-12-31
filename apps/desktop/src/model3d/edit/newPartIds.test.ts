// The one place new atoms and bonds of a 3D edit get their ids: never one in use, and never one still named.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { closeRing, nearestHydrogens } from "./closeRing";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { flatChoices } from "./growCarbon";
import { newPartIds, withNewPartIds } from "./newPartIds";

const butane = () => drawn([["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["C", 51, -10]], [[1, 2], [2, 3], [3, 4]]);
/** With a record that names a part that is gone. */
const naming = (molecule: MoleculeObject, record: unknown): MoleculeObject =>
  ({ ...molecule, compatibility: { ...molecule.compatibility, unknown: { ...molecule.compatibility?.unknown, record } } } as MoleculeObject);
const grown = (molecule: MoleculeObject, element?: string) => {
  const place = flatChoices(molecule, molecule.atoms[0]!.id, undefined, element).next().value;
  if (!("molecule" in place)) throw new Error(place.reason);
  return place;
};

describe("newPartIds", () => {
  it("counts on from the number of atoms, with at least three digits", () => {
    const molecule = butane();
    expect(newPartIds(molecule, "atom", 2)).toEqual(["atom_005", "atom_006"]);
    expect(newPartIds(molecule, "bond", 1)).toEqual(["bond_004"]);
    expect(newPartIds(molecule, "bond", 0)).toEqual([]);
  });

  it("skips what is in use, what is reserved, and what a text or a field's name still names", () => {
    const molecule = butane();
    const inUse = { ...molecule, atoms: molecule.atoms.map((atom, i) => i ? atom : { ...atom, id: "atom_005" }) };
    expect(newPartIds(inUse, "atom", 1)).toEqual(["atom_006"]);
    expect(newPartIds(molecule, "atom", 1, { atoms: new Set(["atom_005", "atom_006"]), bonds: new Set() })).toEqual(["atom_007"]);
    // Each kind reads its own set.
    expect(newPartIds(molecule, "bond", 1, { atoms: new Set(), bonds: new Set(["bond_004"]) })).toEqual(["bond_005"]);
    expect(newPartIds(molecule, "bond", 1, { atoms: new Set(["bond_004"]), bonds: new Set() })).toEqual(["bond_004"]);
    expect(newPartIds(naming(molecule, { colors: { atom_005: "red" }, note: "see\natom_006, bond_004" }), "atom", 1)).toEqual(["atom_007"]);
    expect(newPartIds(naming(molecule, ["see bond_004"]), "bond", 1)).toEqual(["bond_005"]);
    // Part of a longer name is another one.
    expect(newPartIds(naming(molecule, ["atom_0051", "my_atom_005"]), "atom", 1)).toEqual(["atom_005"]);
  });

  it("leaves what the app made alone when the ids agree", () => {
    const molecule = butane();
    const { molecule: made } = grown(molecule);
    expect(withNewPartIds(molecule, made)).toBe(made);
  });
});

describe("every new atom and bond", () => {
  it.each([undefined, "F"])("of a growth has its id from here (%s)", element => {
    const molecule = naming(butane(), { colors: { atom_005: "red", bond_004: "red" } });
    const { molecule: made, newAtomId } = grown(molecule, element);
    expect(newAtomId).toBe("atom_006");
    expect(made.atoms.at(-1)).toMatchObject({ id: "atom_006", element: element ?? "C" });
    expect(made.bonds.at(-1)).toEqual({ id: "bond_005", fromAtomId: molecule.atoms[0]!.id, toAtomId: "atom_006", order: "single" });
    // The record that names the part that is gone is left alone.
    expect(made.compatibility).toEqual(molecule.compatibility);
  });

  it("of a closed ring has its id from here", async () => {
    const molecule = naming(butane(), "bond_004 went");
    // Its two ends a bond apart.
    const shape = await coneShape(molecule, [0, 0, 0, 1.5, 0, 0, 1.5, 1.5, 0, 0, 1.5, 0]);
    const result = await closeRing({
      molecule, shape, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[3]!.id, hydrogens: nearestHydrogens(shape, 0, 3)!, tools: fakeTools().tools, timeLimitMs: 5000
    });
    if (result.status !== "closed") throw new Error(result.reason);
    expect(result.molecule.bonds.at(-1)!.id).toBe("bond_005");
  });
});

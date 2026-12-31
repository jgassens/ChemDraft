// The derived chemical fields (stored text, its format, the chemistry record) of a drawing the 3D edit hands back are
// what a fresh derivation of its atoms and bonds gives, and a typed bare name leaves what the flat drawing's label box
// leaves, without the real engine: the drawing functions the edits call. The edits themselves: derivedFields.real.test.ts.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { commitNativeAtomLabelTarget, createPhase4Document } from "../../documentWorkflow";
import { drawnElement } from "./editDrawing";
import { derivedFresh, drawn, staleFields } from "./editTestKit";

/** Ethanol, its derived fields fresh; the oxygen with `formalCharge` and, where given, the share its charge marks hold. */
function ethanol(oxygen: { formalCharge?: number; markCharge?: number } = {}): MoleculeObject {
  const molecule = drawn([["C", 0, 0], ["C", 17, -10], ["O", 34, 0]], [[1, 2], [2, 3]]);
  return derivedFresh({ ...molecule, atoms: molecule.atoms.map((atom, i) => i === 2 ? { ...atom, ...oxygen } : atom) });
}

/** The flat drawing's label box, typing `label` over the atom. */
function flatTyped(molecule: MoleculeObject, atomId: string, label: string): MoleculeObject {
  const document = createPhase4Document();
  const page = { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
  const done = commitNativeAtomLabelTarget(page, { kind: "atom", atomId, distanceToPointer: 0, objectId: molecule.id }, label);
  return done.document.pages[0]!.objects[0] as MoleculeObject;
}

describe("staleFields", () => {
  it("names what a hand-made change of a charge leaves behind, and nothing for a derived molecule", () => {
    const base = ethanol({ formalCharge: -1 });
    expect(staleFields(base)).toEqual([]);
    expect(base.structure).toContain("[O-]");
    const careless = { ...base, atoms: base.atoms.map((atom, i) => i === 2 ? { ...atom, formalCharge: 0 } : atom) };
    expect(staleFields(careless)).toEqual(["structure", "chemistry"]);
  });
});

describe("a typed bare name takes the charge off", () => {
  it("leaves the stored text and formula of the new charge: O over O- on ethanol", () => {
    const before = ethanol({ formalCharge: -1 });
    expect(before.structure).toBe("CC[O-]");
    expect(JSON.stringify(before.chemistry)).toContain("C2H5O");
    const after = drawnElement(before, before.atoms[2]!.id, "O", { typed: true, charge: 0 })!;
    expect(after.atoms[2]).toMatchObject({ element: "O", formalCharge: 0 });
    expect(drawnHydrogenCounts(after)).toEqual([3, 2, 1]);
    expect(after.structure).toBe("CCO");
    expect(JSON.stringify(after.chemistry)).toContain("C2H6O");
    expect(JSON.stringify(after.chemistry)).not.toContain("C2H5O");
    expect(staleFields(after)).toEqual([]);
  });

  it("also where the element changes, and for Zn over Zn2+", () => {
    const charged = ethanol({ formalCharge: -1 });
    const nitrogen = drawnElement(charged, charged.atoms[2]!.id, "N", { typed: true, charge: 0 })!;
    expect(nitrogen.atoms[2]).toMatchObject({ element: "N", formalCharge: 0 });
    expect(staleFields(nitrogen)).toEqual([]);
    const zinc = ethanol({ formalCharge: 2 });
    const typed2 = drawnElement(zinc, zinc.atoms[2]!.id, "Zn", { typed: true, charge: 2 })!;
    expect(typed2.atoms[2]).toMatchObject({ element: "Zn", formalCharge: 2 });
    expect(staleFields(typed2)).toEqual([]);
    const bare = drawnElement(typed2, typed2.atoms[2]!.id, "Zn", { typed: true, charge: 0 })!;
    expect(bare.atoms[2]).toMatchObject({ element: "Zn", formalCharge: 0 });
    expect(JSON.stringify(bare.chemistry)).not.toContain("2+");
    expect(staleFields(bare)).toEqual([]);
  });

  it("keeps the fields of an atom whose charge is not taken off exactly as before", () => {
    const base = ethanol();
    const after = drawnElement(base, base.atoms[2]!.id, "N", { typed: true, charge: 0 })!;
    expect(after.atoms[2]).toMatchObject({ element: "N", formalCharge: 0 });
    expect(staleFields(after)).toEqual([]);
    // A key keeps the charge, and does not touch what it leaves.
    const charged = ethanol({ formalCharge: -1 });
    const key = drawnElement(charged, charged.atoms[2]!.id, "S")!;
    expect(key.atoms[2]).toMatchObject({ element: "S", formalCharge: -1 });
    expect(staleFields(key)).toEqual([]);
  });
});

describe("a typed bare name over an atom with a charge mark", () => {
  /** Ethanol whose oxygen is -1 by a mark, and dimethylammonium whose nitrogen is +1 by one. */
  const marked = () => {
    const amine = drawn([["C", 0, 0], ["N", 17, -10], ["C", 34, 0]], [[1, 2], [2, 3]], "M  CHG  1   2   1");
    return [
      ["Zn", ethanol({ formalCharge: -1, markCharge: -1 }), 2],
      ["N", ethanol({ formalCharge: -1, markCharge: -1 }), 2],
      ["O", ethanol({ formalCharge: -1, markCharge: -1 }), 2],
      ["N", derivedFresh({ ...amine, atoms: amine.atoms.map((atom, i) => i === 1 ? { ...atom, formalCharge: 1, markCharge: 1 } : atom) }), 1],
      ["Zn", derivedFresh({ ...amine, atoms: amine.atoms.map((atom, i) => i === 1 ? { ...atom, formalCharge: 1, markCharge: 1 } : atom) }), 1]
    ] as const;
  };

  it("leaves the marks' share, never an opposite charge, as the flat drawing's label box does", () => {
    for (const [name, molecule, index] of marked()) {
      const atomId = molecule.atoms[index]!.id;
      const flat = flatTyped(molecule, atomId, name);
      const model = drawnElement(molecule, atomId, name, { typed: true, charge: 0 });
      const label = `${name} on ${molecule.atoms[index]!.element}${molecule.atoms[index]!.markCharge}`;
      expect(model, label).toBeDefined();
      for (const field of ["element", "formalCharge", "markCharge", "markRadicals"] as const) expect(model!.atoms[index]![field], `${label} ${field}`).toBe(flat.atoms[index]![field]);
      expect(drawnHydrogenCounts(model!), label).toEqual(drawnHydrogenCounts(flat));
      expect(model!.atoms[index]!.formalCharge, label).toBe(molecule.atoms[index]!.markCharge);
      expect(staleFields(model!), label).toEqual([]);
    }
  });
});

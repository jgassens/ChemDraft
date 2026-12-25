import { describe, expect, it } from "vitest";
import type { MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { BLANK_LABEL_NAME, nativeUncountedGroupAtomIndices, nativeUncountedGroupLabels } from "../src/smiles";
import { nativeAnalysisMolfile } from "../src/molfileInterop";

const molecule = (elements: string[]): MoleculeObject => {
  const atoms: MoleculeAtom[] = elements.map((element, index) =>
    ({ id: `a${index}`, element, x: index * 26, y: (index % 2) * 15, formalCharge: 0, ...(/^(?:C|O|F|Cl)$/.test(element) ? {} : { labelLiteral: true }) }));
  const bonds: MoleculeBond[] = atoms.slice(1).map((atom, index) =>
    ({ id: `b${index}`, fromAtomId: atoms[index]!.id, toAtomId: atom.id, order: "single" }));
  return { id: "mol", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structureFormat: "smiles",
    structure: "", superatoms: [], rGroups: [], atoms, bonds };
};

describe("nativeUncountedGroupLabels", () => {
  it("names a label kept as text, in a chain or on an end atom, once each", () => {
    expect(nativeUncountedGroupLabels(molecule(["F", "SO2NH", "Cl"]))).toEqual(["SO2NH"]);
    expect(nativeUncountedGroupLabels(molecule(["C", "CONH", "C"]))).toEqual(["CONH"]);
    expect(nativeUncountedGroupLabels(molecule(["C", "C", "Foo"]))).toEqual(["Foo"]);
    expect(nativeUncountedGroupLabels(molecule(["Foo", "C", "Foo", "C", "Bar"]))).toEqual(["Foo", "Bar"]);
  });

  it("does not name a variable group, a group that expands, or a plain element", () => {
    for (const label of ["R", "R1", "R12", "R'", "R''", "X", "Ar", "*", "OMe", "Ph", "O", "Cl"]) {
      expect(nativeUncountedGroupLabels(molecule(["C", "C", label])), label).toEqual([]);
    }
    expect(nativeUncountedGroupLabels(molecule(["C", "C", "O"]))).toEqual([]);
  });
});

describe("nativeUncountedGroupLabels follows what the writer writes as a placeholder", () => {
  it("names NH15 and a label of only spaces, which the writer cannot spell", () => {
    expect(nativeUncountedGroupLabels(molecule(["C", "C", "NH15"]))).toEqual(["NH15"]);
    expect(nativeUncountedGroupLabels(molecule(["C", "C", "   "]))).toEqual([BLANK_LABEL_NAME]);
  });

  it("names an NH on an aromatic ring the writer cannot kekulize, and not an O there", () => {
    const ring = (label: string): MoleculeObject => {
      const atoms: MoleculeAtom[] = Array.from({ length: 6 }, (_, index) => ({
        id: `r${index}`, element: index === 0 ? label : "C", x: Math.cos(index * Math.PI / 3) * 40, y: Math.sin(index * Math.PI / 3) * 40,
        formalCharge: 0, ...(index === 0 && label !== "C" ? { labelLiteral: true } : {})
      }));
      const bonds: MoleculeBond[] = atoms.map((atom, index) =>
        ({ id: `rb${index}`, fromAtomId: atom.id, toAtomId: atoms[(index + 1) % 6]!.id, order: "aromatic" }));
      return { ...molecule(["C"]), atoms, bonds };
    };
    const drawn = ring("NH");
    expect(nativeAnalysisMolfile(drawn).placeholders).toEqual([{ atomId: "r0", label: "NH" }]);
    expect(nativeUncountedGroupLabels(drawn)).toEqual(["NH"]);
    expect(nativeUncountedGroupLabels(ring("C"))).toEqual([]);
  });

  it("does not name any deliberate variable: A, Q, M, Nu, E, LG, PG, ?, *, Ar, R, R1 and a drawn prime", () => {
    for (const label of ["A", "Q", "M", "Nu", "E", "LG", "PG", "?", "*", "Ar", "R", "R1", "R99", "R\u2032", "R\u2033", "X"]) {
      expect(nativeUncountedGroupLabels(molecule(["C", "C", label])), label).toEqual([]);
    }
  });

  it("lists nothing for a drawing the analysis refuses (an unknown bond order) or one with no atoms", () => {
    const refused = molecule(["C", "Foo", "C"]);
    expect(nativeUncountedGroupLabels({ ...refused, bonds: refused.bonds.map((bond) => ({ ...bond, order: "unknown" as const })) })).toEqual([]);
    expect(nativeUncountedGroupLabels({ ...refused, atoms: [], bonds: [] })).toEqual([]);
  });
});

describe("nativeUncountedGroupAtomIndices", () => {
  it("lists the unread atoms by their index in the file for the engine, and not a variable group or a group that expands", () => {
    // A Foo not read, an R1 kept on purpose, an OMe at the end that expands (its atoms follow the drawn ones).
    expect(nativeUncountedGroupAtomIndices(molecule(["Foo", "C", "R1", "C", "OMe"]))).toEqual([0]);
    expect(nativeUncountedGroupAtomIndices(molecule(["C", "OMe", "C", "R1", "C", "Foo"]))).toEqual([1, 5]);
    expect(nativeUncountedGroupAtomIndices(molecule(["Foo", "C", "SO2NH", "C", "R"]))).toEqual([0, 2]);
    expect(nativeUncountedGroupAtomIndices(molecule(["C", "C", "R1"]))).toEqual([]);
    expect(nativeUncountedGroupAtomIndices(molecule(["C", "C", "O"]))).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { engineSmilesAtomWarnings } from "./moleculeSmiles";

/** [Cu+2].[CH3] as drawn: Cu with no dot, the methyl carbon with `carbonRadicals` dots and three hydrogens. */
function copperAndMethyl(carbonRadicals: number): MoleculeObject {
  return {
    id: "mol", type: "molecule", x: 0, y: 0, width: 100, height: 100, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "", superatoms: [], rGroups: [],
    atoms: [
      { id: "a0", element: "Cu", formalCharge: 2, x: 0, y: 0 },
      { id: "a1", element: "C", formalCharge: 0, x: 50, y: 0, hydrogenCount: 3, ...(carbonRadicals ? { markRadicals: carbonRadicals } : {}) }
    ],
    bonds: []
  };
}

/** RDKit's reparse: Cu2+ with its one unpaired d electron, the methyl radical carbon. */
function reparse(copperRadicals: number, carbonRadicals: number) {
  return {
    smilesAtomOrder: [0, 1],
    smilesAtomStates: [
      { element: "Cu", formalCharge: 2, isotope: 0, nRad: copperRadicals, hydrogenCount: 0 },
      { element: "C", formalCharge: 0, isotope: 0, nRad: carbonRadicals, hydrogenCount: 3 }
    ]
  } as Parameters<typeof engineSmilesAtomWarnings>[1];
}

const radicalLosses = (molecule: MoleculeObject, identifiers: Parameters<typeof engineSmilesAtomWarnings>[1], closedShellDOrFMetals = true) =>
  engineSmilesAtomWarnings(molecule, identifiers, undefined, { closedShellDOrFMetals })
    .filter(warning => warning.code === "export.smiles_radical_loss");

describe("engineSmilesAtomWarnings on SMILES input reads a d/f-block metal drawn without a dot as closed-shell (drawnRadicalCount)", () => {
  it("accepts Cu2+ drawn without a dot though RDKit reparses it with one unpaired electron", () => {
    expect(radicalLosses(copperAndMethyl(1), reparse(1, 1))).toEqual([]);
    expect(radicalLosses(copperAndMethyl(1), reparse(0, 1))).toEqual([]);
  });

  it("still reports a main-group radical the reparse changes, beside the metal", () => {
    expect(radicalLosses(copperAndMethyl(1), reparse(1, 0)).map(warning => warning.message))
      .toEqual(["Atom a1 (C) is drawn with 1 radical electron; SMILES reparses with 0 radical electrons."]);
    expect(radicalLosses(copperAndMethyl(0), reparse(1, 1)).map(warning => warning.message))
      .toEqual(["Atom a1 (C) is drawn with 0 radical electrons; SMILES reparses with 1 radical electron."]);
  });

  it("still reports a dot drawn on a metal that the reparse does not keep", () => {
    const dotted = copperAndMethyl(1);
    dotted.atoms[0] = { ...dotted.atoms[0]!, markRadicals: 1 };
    expect(radicalLosses(dotted, reparse(0, 1)).map(warning => warning.message))
      .toEqual(["Atom a0 (Cu) is drawn with 1 radical electron; SMILES reparses with 0 radical electrons."]);
    expect(radicalLosses(dotted, reparse(1, 1))).toEqual([]);
  });

  it("leaves native drawings unchanged: without the option an undotted Cu2+ still reports the radical RDKit reads", () => {
    expect(radicalLosses(copperAndMethyl(1), reparse(1, 1), false).map(warning => warning.message))
      .toEqual(["Atom a0 (Cu) is drawn with 0 radical electrons; SMILES reparses with 1 radical electron."]);
  });
});

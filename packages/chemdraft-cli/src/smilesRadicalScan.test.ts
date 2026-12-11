import { describe, expect, it } from "vitest";
import { smilesRadicalCandidate } from "./smilesRadicalScan";

describe("smilesRadicalCandidate (used only when RDKit cannot read the input)", () => {
  it.each([
    "CCO", "c1ccccc1", "c1cc[nH]c1", "CC=CC/C=C/C[C@H](F)Cl", "[Na+].[Cl-]", "[NH4+]", "C[N+](C)(C)C",
    "CC(=O)[O-]", "O=[N+]([O-])c1ccccc1", "[CH3+]", "[CH3-]", "[OH3+]", "[2H]C", "C[13CH2]C", "[HH]", "[2HH]",
    "[3HH]", "[H][H]", "[H+]", "[H-]", "CS(=O)(=O)C", "C[S@@](=O)C", "C1CC[CH2]C1", "[H]C([H])([H])[H]",
    "OP(=O)(O)O", "F[Si](F)(F)F", "C%10CCCCC%10", "CC(C)(C)N1C(=O)CCC1=O"
  ])("finds no radical in closed-shell %s", smiles => {
    expect(smilesRadicalCandidate(smiles)).toBeUndefined();
  });

  it.each([
    ["C |^1:0|", "in its CXSMILES radical field"],
    ["CC |^1:1|", "in its CXSMILES radical field"],
    ["[CH3]", "on atom 1 ([CH3])"],
    ["C[C]C", "on atom 2 ([C])"],
    ["[N]", "on atom 1 ([N])"],
    ["[C-]", "on atom 1 ([C-])"],
    ["[B]", "on atom 1 ([B])"],
    ["[H]", "on atom 1 ([H])"],
    ["[2H]", "on atom 1 ([2H])"],
    ["[NH3+]", "on atom 1 ([NH3+])"],
    ["CC1(C)CCCC(C)(C)N1[O]", "on atom 11 ([O])"],
    ["c1ccc[c]c1", "on atom 5 ([c])"],
    ["[NH2-]CC=O", "on atom 1 ([NH2-])"],
    ["[NH4]", "on atom 1 ([NH4])"]
  ])("reports a certain radical in %s at %s", (smiles, where) => {
    expect(smilesRadicalCandidate(smiles)).toEqual({ where, certain: true });
  });

  it.each([
    ["[Cu]", "on atom 1 ([Cu])"],
    ["[Fe]", "on atom 1 ([Fe])"],
    ["Cl[Cu]Cl", "on atom 2 ([Cu])"],
    ["[Ga+]", "on atom 1 ([Ga+])"],
    ["[Na]", "on atom 1 ([Na])"],
    ["[Mg+]", "on atom 1 ([Mg+])"],
    ["[Xx]", "on atom 1 ([Xx])"]
  ])("cannot rule out a radical in %s at %s", (smiles, where) => {
    expect(smilesRadicalCandidate(smiles)).toEqual({ where, certain: false });
  });
});

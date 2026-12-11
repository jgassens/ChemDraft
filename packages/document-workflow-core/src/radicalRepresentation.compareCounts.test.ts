import { describe, expect, it } from "vitest";
import { compareRadicalAtomCounts, isRadicalRepresentationRefusal } from "./index";

const atom = (atomicNumber: number, radicals: number) => ({ atomicNumber, radicals });

describe("compareRadicalAtomCounts (shared by the CLI and desktop SMILES paste)", () => {
  it("passes matching per-atom radicals", () => {
    expect(() => compareRadicalAtomCounts("C[CH2]", [atom(6, 0), atom(6, 1)], [atom(6, 0), atom(6, 1)])).not.toThrow();
  });

  it("refuses a radical the drawing would drop, naming the atom ([Cu]: RDKit's molblock omits it)", () => {
    let error: unknown;
    try { compareRadicalAtomCounts("[Cu]", [atom(29, 1)], [atom(29, 0)], ["Cu"]); } catch (caught) { error = caught; }
    expect(isRadicalRepresentationRefusal(error)).toBe(true);
    expect((error as Error).message).toBe('SMILES "[Cu]": atom 1 (Cu) carries 1 radical electron, but the drawing would carry 0; ' +
      "ChemDraft refuses rather than change the radical.");
  });

  it("names the element from its atomic number when no drawn element is given", () => {
    expect(() => compareRadicalAtomCounts("[Ga+]", [atom(31, 2)], [atom(31, 0)]))
      .toThrow('SMILES "[Ga+]": atom 1 (Ga) carries 2 radical electrons, but the drawing would carry 0');
  });

  it("refuses a radical input it cannot read back, or cannot match atom by atom", () => {
    expect(() => compareRadicalAtomCounts("[CH3]", [atom(6, 1)], undefined))
      .toThrow('SMILES "[CH3]": atom 1 carries 1 radical electron, but RDKit could not read the drawn structure back to verify it.');
    expect(() => compareRadicalAtomCounts("[CH3]", [atom(6, 1)], [atom(6, 1), atom(1, 0)])).toThrow("cannot be matched one to one");
    expect(() => compareRadicalAtomCounts("CC", [atom(6, 0), atom(6, 0)], undefined)).not.toThrow();
  });

  it("refuses a radical the drawing would add", () => {
    expect(() => compareRadicalAtomCounts("CC", [atom(6, 0), atom(6, 0)], [atom(6, 0), atom(6, 0), atom(6, 1)]))
      .toThrow('SMILES "CC" carries no radical, but the drawing would carry 1 radical electron on its atom 3 (C)');
  });
});

import { describe, expect, it, vi } from "vitest";
import type { DocumentObject } from "@chemdraft/chem-core";
import { createSmilesMolecule } from "@chemdraft/document-workflow-core";
import { callAssistantTool } from "./assistantTools";
import { reactionBalanceWarning, type ReactionBalanceInput, type ReactionBalanceStructure } from "./reactionBalance";
import { testContext } from "./tools/testContext";
import type { AssistantStructureInspection, AssistantToolContext } from "./AssistantToolContext";

const structure = (formula?: string, formalCharge = 0): ReactionBalanceStructure => ({ formula, formalCharge });
const noArrowText = "A reactant may be missing, a second equivalent may be needed, or a structure is wrong.";
const missingCarbon = `The products have 1 more C than the drawn reactants. ${noArrowText}`;

const cases: { name: string; input: ReactionBalanceInput; expected?: string }[] = [
  {
    name: "Suzuki coupling with omitted by-products",
    input: { arrowKind: "forward", reactants: [structure("C6H5Br"), structure("C6H7BO2")],
      products: [structure("C12H10")], hasArrowText: true }
  },
  {
    name: "esterification without the alcohol",
    input: { arrowKind: "forward", reactants: [structure("C2H4O2")], products: [structure("C3H6O2")], hasArrowText: false },
    expected: missingCarbon
  },
  {
    name: "oxidation without a label",
    input: { arrowKind: "forward", reactants: [structure("C2H6O")], products: [structure("C2H4O")], hasArrowText: false },
    expected: "Both sides have the same heavy atoms, but the products have 2 fewer H. Nothing on the arrow explains this."
  },
  {
    name: "oxidation with a label",
    input: { arrowKind: "forward", reactants: [structure("C2H6O")], products: [structure("C2H4O")], hasArrowText: true }
  },
  {
    name: "hydrogen and charge differences without a label",
    input: { arrowKind: "forward", reactants: [structure("CH2", 1)], products: [structure("CH4")], hasArrowText: false },
    expected: "Both sides have the same heavy atoms, but the products have 2 more H and a total charge of 0 instead of +1. Nothing on the arrow explains this."
  },
  {
    name: "balanced hydrogenation",
    input: { arrowKind: "forward", reactants: [structure("C2H4"), structure("H2")], products: [structure("C2H6")], hasArrowText: true }
  },
  {
    name: "dimerisation from one reactant",
    input: { arrowKind: "forward", reactants: [structure("C2H4")], products: [structure("C4H8")], hasArrowText: false },
    expected: `The products have 2 more C than the drawn reactants. ${noArrowText}`
  },
  {
    name: "balanced equilibrium",
    input: { arrowKind: "equilibrium", reactants: [structure("C2H4O2"), structure("H2O")],
      products: [structure("C2H3O2", -1), structure("H3O", 1)], hasArrowText: false }
  },
  {
    name: "unbalanced equilibrium",
    input: { arrowKind: "equilibrium", reactants: [structure("C2H4O2")],
      products: [structure("C2H3O2", -1), structure("H3O", 1)], hasArrowText: false },
    expected: "The products have 1 more O and 2 more H than the reactants. An equilibrium must have the same atoms and total charge on both sides."
  },
  {
    name: "equilibrium with different excesses on both sides",
    input: { arrowKind: "equilibrium", reactants: [structure("C2H6O")], products: [structure("C2H4O2")], hasArrowText: false },
    expected: "The products have 1 more O than the reactants and the reactants have 2 more H than the products. An equilibrium must have the same atoms and total charge on both sides."
  },
  {
    name: "keto-enol pair",
    input: { arrowKind: "forward", reactants: [structure("C3H6O")], products: [structure("C3H6O")], hasArrowText: false }
  },
  {
    name: "acetate resonance forms",
    input: { arrowKind: "resonance", reactants: [structure("C2H3O2", -1)], products: [structure("C2H3O2", -1)], hasArrowText: false }
  },
  {
    name: "wrong acetate resonance form",
    input: { arrowKind: "resonance", reactants: [structure("C2H3O2", -1)], products: [structure("C2H4O2")], hasArrowText: false },
    expected: "The forms on the right have 1 more H than the forms on the left. The forms on the right have a total charge of 0 instead of −1. Resonance forms must have the same atoms and the same total charge."
  },
  {
    name: "resonance forms differing in charge only",
    input: { arrowKind: "resonance", reactants: [structure("CH3", 1)], products: [structure("CH3", -1)], hasArrowText: false },
    expected: "The forms on the right have a total charge of −1 instead of +1. Resonance forms must have the same atoms and the same total charge."
  },
  {
    name: "equilibrium differing in charge only",
    input: { arrowKind: "equilibrium", reactants: [structure("NH4", 1)], products: [structure("NH4")], hasArrowText: false },
    expected: "The products have a total charge of 0 instead of +1. An equilibrium must have the same atoms and total charge on both sides."
  },
  {
    name: "balanced salt metathesis",
    input: { arrowKind: "forward", reactants: [structure("C2H3O2", -1), structure("Na", 1), structure("HCl")],
      products: [structure("C2H4O2"), structure("NaCl")], hasArrowText: false }
  },
  {
    name: "deuterium counts with hydrogen",
    input: { arrowKind: "forward", reactants: [structure("CH3DO")], products: [structure("CH4O")], hasArrowText: false }
  },
  {
    name: "wildcard makes the comparison silent",
    input: { arrowKind: "forward", reactants: [structure("C2H5*")], products: [structure("C3H7*")], hasArrowText: false }
  },
  {
    name: "failing engine makes the comparison silent",
    input: { arrowKind: "forward", reactants: [structure()], products: [structure("C3H6O2")], hasArrowText: false }
  },
  {
    name: "more than six elements",
    input: { arrowKind: "forward", reactants: [structure("C")],
      products: [structure("CB2Cl3F4N5O6P7S8")], hasArrowText: false },
    expected: `The products have 2 more B, 3 more Cl, 4 more F, 5 more N, 6 more O, 7 more P and others than the drawn reactants. ${noArrowText}`
  },
  {
    name: "Boc protection with Boc2O written on the arrow",
    input: { arrowKind: "forward", reactants: [structure("C6H7N")], products: [structure("C11H15NO2")], hasArrowText: true },
    expected: "The products have 5 more C and 2 more O than the drawn reactants. Check that what is written on the arrow supplies them; otherwise a reactant is missing or a structure is wrong."
  },
  {
    name: "retrosynthetic input keeps its chemical sides despite swapped drawing",
    input: { arrowKind: "retrosynthetic", reactants: [structure("C2H6")], products: [structure("C3H8")], hasArrowText: false },
    expected: "The target has 1 more C than the precursors. A precursor may be missing, a second equivalent may be needed, or a structure is wrong."
  },
  {
    name: "retrosynthetic target with fewer hydrogens than its precursors",
    input: { arrowKind: "retrosynthetic", reactants: [structure("C2H6O")], products: [structure("C2H4O")], hasArrowText: false },
    expected: "The precursors have the same heavy atoms as the target but 2 more H. A reagent or a redox step must account for this difference."
  },
  {
    name: "retrosynthetic precursors differing in hydrogen and charge",
    input: { arrowKind: "retrosynthetic", reactants: [structure("CH4")], products: [structure("CH2", 1)], hasArrowText: false },
    expected: "The precursors have the same heavy atoms as the target but 2 more H and a total charge of 0 instead of +1. A reagent or a redox step must account for this difference."
  }
];

describe("reaction balance warning", () => {
  it.each(cases)("$name", ({ input, expected }) => {
    expect(reactionBalanceWarning(input)).toBe(expected);
  });

  it("counts each entry of a repeated formula in the side total", () => {
    const input: ReactionBalanceInput = { arrowKind: "equilibrium", reactants: [structure("CH4"), structure("CH4")],
      products: [structure("C2H6")], hasArrowText: false };
    expect(reactionBalanceWarning(input)).toBe("The reactants have 2 more H than the products. An equilibrium must have the same atoms and total charge on both sides.");
  });
});

function installChemistry(context: AssistantToolContext, formulas: ReadonlyMap<string, string>) {
  context.chemistry.structureFromSmiles = vi.fn(async ({ smiles }) => {
    const atoms = Array.from({ length: smiles.length }, (_, index) => ({ element: "C", x: index * 30, y: 0, charge: 0 }));
    const bonds = atoms.slice(1).map((_, index) => ({ from: index, to: index + 1, order: "single" as const, wedge: null }));
    const object = createSmilesMolecule(context.getDocument()!, { x: 200, y: 200 }, { atoms, bonds }, smiles);
    return { available: true as const, built: true as const, object };
  });
  context.chemistry.inspectStructure = vi.fn(async (format, value): Promise<AssistantStructureInspection> => {
    if (format === "smiles") {
      return { valid: true, canonicalSmiles: value, identitySmiles: value, formula: formulas.get(value) ?? "not-a-formula",
        heavyAtoms: value.length, warnings: [] };
    }
    const carbonCount = (value.match(/\sC\s/g) ?? []).length;
    const canonicalSmiles = "C".repeat(carbonCount);
    return { valid: true, canonicalSmiles, identitySmiles: canonicalSmiles,
      formula: formulas.get(canonicalSmiles) ?? "not-a-formula", heavyAtoms: carbonCount, warnings: [] };
  });
}

function comparableObjects(write: { patch: unknown }) {
  const patch = write.patch as { op: "batch"; patches: { op: "addObject"; pageId: string; object: DocumentObject }[] };
  return patch.patches.map((operation, index) => ({ ...operation, object: { ...operation.object, id: `object_${index}` } }));
}

describe("insert_reaction balance warning", () => {
  it("returns the warning after layout warnings without changing objects or repeating a SMILES inspection", async () => {
    const run = async (withFormula: boolean) => {
      const { context } = testContext(false);
      installChemistry(context, new Map(withFormula ? [["C", "CH4"], ["CC", "C2H6"]] : []));
      context.chemistry.reactionProductAligner = async () => { throw new Error("alignment unavailable"); };
      const result = await callAssistantTool(context, "insert_reaction", { reactants: ["C"], products: ["CC"] });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      return { context, result };
    };
    const checked = await run(true);
    const silent = await run(false);
    expect(checked.result.structuredContent?.warnings).toEqual([
      "Shared-core orientation unavailable: alignment unavailable", missingCarbon
    ]);
    expect(silent.result.structuredContent?.warnings).toEqual(["Shared-core orientation unavailable: alignment unavailable"]);
    const checkedWrite = vi.mocked(checked.context.write).mock.calls[0]![0];
    const silentWrite = vi.mocked(silent.context.write).mock.calls[0]![0];
    expect(comparableObjects({ patch: checkedWrite })).toEqual(comparableObjects({ patch: silentWrite }));
    expect(vi.mocked(checked.context.chemistry.inspectStructure).mock.calls.filter(([format]) => format === "smiles"))
      .toEqual([["smiles", "C"], ["smiles", "CC"]]);
    expect(vi.mocked(checked.context.chemistry.inspectStructure).mock.calls)
      .toEqual(vi.mocked(silent.context.chemistry.inspectStructure).mock.calls);
  });

  it("compares a retrosynthesis drawn with the target on the left as target against precursors", async () => {
    const { context } = testContext(false);
    installChemistry(context, new Map([["CC", "C2H6"], ["CCC", "C3H8"]]));
    const result = await callAssistantTool(context, "insert_reaction",
      { reactants: ["CC"], products: ["CCC"], arrowKind: "retrosynthetic" });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(result.structuredContent?.warnings).toEqual([
      "The target has 1 more C than the precursors. A precursor may be missing, a second equivalent may be needed, or a structure is wrong."
    ]);
    const molecules = context.getDocument()!.pages[0]!.objects
      .filter((object): object is Extract<DocumentObject, { type: "molecule" }> => object.type === "molecule")
      .filter(object => (result.structuredContent!.objectIds as string[]).includes(object.id));
    expect(molecules).toHaveLength(2);
    const [left, right] = [...molecules].sort((a, b) => a.x - b.x);
    expect(left!.atoms).toHaveLength(3); // the target CCC is drawn on the left
    expect(right!.atoms).toHaveLength(2);
  });

  it("inspects one repeated SMILES once for the whole reaction", async () => {
    const { context } = testContext(false);
    installChemistry(context, new Map([["C", "CH4"]]));
    const result = await callAssistantTool(context, "insert_reaction", { reactants: ["C", "C"], products: ["C"] });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(result.structuredContent?.warnings).toEqual([]);
    expect(vi.mocked(context.chemistry.inspectStructure).mock.calls.filter(([format]) => format === "smiles"))
      .toEqual([["smiles", "C"]]);
  });
});

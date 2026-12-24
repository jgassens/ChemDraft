import { afterAll, describe, expect, it } from "vitest";

import type { AnalysisRun } from "@chemdraft/analysis-core";
import { resetRdkitForTesting } from "@chemdraft/rdkit-adapter";

import { runAnalyzeCommand } from "./commands/analyze";

afterAll(() => resetRdkitForTesting());

interface Line {
  ok: boolean;
  warnings: string[];
  report?: string;
  run?: AnalysisRun;
  summary: Record<string, { value: unknown; status: string; reason?: string }>;
}

async function analyze(smiles: string, format = "json"): Promise<Line> {
  const out: string[] = [];
  const code = await runAnalyzeCommand(["--smiles", smiles, "--format", format],
    { stdout: (line) => { out.push(line); }, stderr: () => {} });
  expect(code).toBe(0);
  expect(out).toHaveLength(1);
  return JSON.parse(out[0]!) as Line;
}

const SENTENCE = "The dative bond from N1 to B2 was left out of the calculation, because the engine would count it as an ordinary bond.";

describe("chemdraft analyze on a dative bond to a nonmetal", () => {
  it.each([
    ["N->B", "BH6N", 30.87], ["CCO(CC)->B(F)(F)F", "C4H10BF3O", 141.93],
    ["N->[Al](Cl)(Cl)Cl", "AlCl3H3N", 150.37], ["B<-S(C)C", "C2H9BS", 75.97]
  ])("%s gives the numbers of the drawing", async (smiles, formula, mass) => {
    const { summary } = await analyze(smiles);
    expect(summary.formula).toMatchObject({ value: formula, status: "ok" });
    expect(summary.averageMass!.value).toBeCloseTo(mass, 1);
    for (const name of ["canonicalSmiles", "inchiKey", "logP", "tpsa", "hbd", "hba", "rotatableBonds", "pka"]) {
      expect(summary[name], name).toMatchObject({ value: null, status: "unsupported",
        reason: expect.stringContaining("the dative bond from") as string });
    }
  });

  it("shows the warning and the ledger step in json, md and text", async () => {
    const json = await analyze("N->B");
    expect(json.warnings).toContainEqual(expect.stringContaining(SENTENCE));
    expect(json.run!.interpretations[0]!.transformations[0]!.unrepresentableFeatures)
      .toEqual(["dative bond from N1 to B2 left out of the calculation"]);
    for (const format of ["md", "text"]) {
      const line = await analyze("N->B", format);
      expect(line.warnings).toContainEqual(expect.stringContaining(SENTENCE));
      expect(line.report).toContain(SENTENCE);
      expect(line.report).toContain("dative-bonds-left-out: ⚠ dative bond from N1 to B2 left out of the calculation");
    }
  });

  it("gives one warning with the count at the top level, and the reason on each method that declines", async () => {
    for (const format of ["json", "md", "text"]) {
      const { warnings, summary } = await analyze("N->B<-N", format);
      expect(warnings.filter((message) => message.startsWith("structure.dative_bond_left_out"))).toEqual([
        expect.stringContaining("2 dative bonds were left out of the calculation, because the engine would count them as ordinary bonds.")]);
      expect(summary.canonicalSmiles).toMatchObject({ value: null, status: "unsupported",
        reason: "Not given, because this value depends on how the atoms are connected and 2 dative bonds were left out of the calculation." });
    }
    expect((await analyze("N->B")).warnings.filter((message) => message.includes("dative"))).toHaveLength(1);
  });

  it("reads what a bracket states, and a coordinate bond written after the SMILES", async () => {
    expect((await analyze("N->[BH2]")).summary.formula).toMatchObject({ value: "BH5N", status: "ok" });
    expect((await analyze("N->[B-](F)(F)F")).summary.formula).toMatchObject({ value: "BF3H3N", status: "ok" });
    expect((await analyze("CCO(CC)B(F)(F)F |C:2.4|")).summary.formula).toMatchObject({ value: "C4H10BF3O", status: "ok" });
  });

  it("gives no count of unpaired electrons, and no values where the input marks one", async () => {
    const { run } = await analyze("N->[BH2]");
    expect(run!.results.find((result) => result.kind === "composition")).toMatchObject({ formula: "BH5N", radicalElectronCount: null });
    expect((await analyze("CN1C=CN(C)[C]1->B", "text")).report).not.toContain("Radical electrons");
    const reason = "The radical marked on B2 cannot be counted beside the dative bond from N1 to B2. No values are given.";
    const marked = await analyze("N->B |^1:1|");
    expect(marked.warnings).toContainEqual(expect.stringContaining(reason));
    for (const [name, entry] of Object.entries(marked.summary)) expect(entry, name).toMatchObject({ value: null, status: "unsupported", reason });
  });

  it("leaves a metal acceptor as it was", async () => {
    const { summary, warnings } = await analyze("N->[Zn+2]");
    expect(summary.formula!.value).toBe("H3NZn");
    expect(summary.canonicalSmiles).toMatchObject({ value: "[NH3]->[Zn+2]", status: "ok" });
    expect(warnings.some((message) => message.includes("dative"))).toBe(false);
  });
});

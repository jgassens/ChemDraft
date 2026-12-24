import { afterAll, describe, expect, it, vi } from "vitest";

import type { AnalysisRun } from "@chemdraft/analysis-core";
import { resetRdkitForTesting } from "@chemdraft/rdkit-adapter";

import { runAnalyzeCommand } from "./commands/analyze";

// The adapter's dative-bond module, switched off for a run that shows what the engine reads without it.
const moduleSwitch = vi.hoisted(() => ({ off: false }));
vi.mock("../../rdkit-adapter/src/dativeBonds", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../rdkit-adapter/src/dativeBonds")>();
  const engineInput: typeof original.engineInput = (value, ...rest) => moduleSwitch.off
    ? { value, leftOut: [], bonds: { ends: [] }, agrees: () => true } : original.engineInput(value, ...rest);
  return { ...original, engineInput };
});

afterAll(() => resetRdkitForTesting());

interface Line {
  ok: boolean;
  warnings: string[];
  report?: string;
  run?: AnalysisRun;
  summary: Record<string, { value: unknown; status: string; reason?: string }>;
}

/** The command's exit code and the one JSON line it wrote, whether or not the input could be read. */
async function runAnalyze(smiles: string, format = "json", withoutModule = false): Promise<{ code: number; line: Line }> {
  const out: string[] = [];
  moduleSwitch.off = withoutModule;
  try {
    const code = await runAnalyzeCommand(["--smiles", smiles, "--format", format],
      { stdout: (line) => { out.push(line); }, stderr: () => {} });
    expect(out).toHaveLength(1);
    return { code, line: JSON.parse(out[0]!) as Line };
  } finally {
    moduleSwitch.off = false;
  }
}
async function analyze(smiles: string, format = "json"): Promise<Line> {
  const { code, line } = await runAnalyze(smiles, format);
  expect(code).toBe(0);
  return line;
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

  it("reads what a bracket states", async () => {
    // Read as written, the first two are BH5N and unreadable.
    expect((await analyze("[NH3]->B")).summary.formula).toMatchObject({ value: "BH6N", status: "ok" });
    expect((await analyze("N->[BH3]")).summary.formula).toMatchObject({ value: "BH6N", status: "ok" });
    expect((await analyze("N->[BH2]")).summary.formula).toMatchObject({ value: "BH5N", status: "ok" });
    expect((await analyze("N->[B-](F)(F)F")).summary.formula).toMatchObject({ value: "BF3H3N", status: "ok" });
  });

  // A bond written only in a CXSMILES extension, and an unpaired electron the input marks, are read as written: the
  // module is not asked, so the exit code and the line are what the engine gives with it switched off.
  it.each(["CCO(CC)B(F)(F)F |C:2.4|", "NB |C:0.0| N->B", "n->B", "N->B |^1:1|", "[CH2]N->B |^1:1|"])("%s is read as written", async (smiles) => {
    const on = await runAnalyze(smiles), off = await runAnalyze(smiles, "json", true);
    expect(on.code).toBe(off.code);
    const { run: _onRun, ...onLine } = on.line, { run: _offRun, ...offLine } = off.line;
    expect(onLine).toEqual(offLine);
    expect((on.line.warnings ?? []).filter((message) => message.includes("structure.dative_bond"))).toEqual([]);
  });

  it("gives no count of unpaired electrons beside the bond, and counts one away from it", async () => {
    const composition = async (smiles: string) => (await analyze(smiles)).run!.results.find((result) => result.kind === "composition");
    expect(await composition("N->[BH2]")).toMatchObject({ formula: "BH5N", radicalElectronCount: null });
    expect((await analyze("CN1C=CN(C)[C]1->B", "text")).report).not.toContain("Radical electrons");
    expect(await composition("[CH2]N->B")).toMatchObject({ formula: "CH7BN", radicalElectronCount: 1 });
  });

  it("leaves a metal acceptor as it was", async () => {
    const { summary, warnings } = await analyze("N->[Zn+2]");
    expect(summary.formula!.value).toBe("H3NZn");
    expect(summary.canonicalSmiles).toMatchObject({ value: "[NH3]->[Zn+2]", status: "ok" });
    expect(warnings.some((message) => message.includes("dative"))).toBe(false);
  });
});

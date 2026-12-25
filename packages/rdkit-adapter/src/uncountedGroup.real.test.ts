/**
 * A group the drawing holds that is not read as atoms is missing from every count of the atoms, so no formula, mass,
 * m/z or isotope pattern is given for the molecule (AGENTS.md section 8: declining is a feature). Real engine.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AnalysisRunSchema, statusHasValue, type AnalysisRun } from "@chemdraft/analysis-core";

import { analyzeStructure, analyzeStructureDetailed, rdkitAnalysisContracts, readsEveryAtom, uncountedGroupSentence } from "./analysis";
import { createRdkitAdapter } from "./adapter";
import { resetRdkitForTesting } from "./conformer";
import { installRealRdkitModuleLoader } from "./testing";

beforeAll(() => installRealRdkitModuleLoader());
afterAll(() => resetRdkitForTesting());

const run = (value: string, extra: { uncountedLabels?: string[]; interpretationOverride?: "neutralized"; methodIds?: string[] } = {}): Promise<AnalysisRun> =>
  analyzeStructure({ format: "smiles", value, runId: "uncounted", startedAt: "2026-12-25T00:00:00.000Z", ...extra } as never);

describe("the sentence", () => {
  it("names one label, two, or more, in one sentence", () => {
    expect(uncountedGroupSentence(["SO2NH"])).toBe("SO2NH isn't read as atoms, so formula and mass can't be given.");
    expect(uncountedGroupSentence(["SO2NH", "CONH"])).toBe("SO2NH and CONH aren't read as atoms, so formula and mass can't be given.");
    expect(uncountedGroupSentence(["A", "B", "C"])).toBe("A, B and C aren't read as atoms, so formula and mass can't be given.");
  });
});

describe("the family that is the sum of the atoms", () => {
  // Point 4: every number that adds up atoms declines, not only the formula and the masses.
  const KEPT = ["rdkit.canonical-smiles", "rdkit.ring-count",
    "rdkit.saturated-ring-count", "rdkit.spiro-atom-count", "rdkit.bridgehead-atom-count", "rdkit.atom-stereocentre-count",
    "rdkit.unspecified-atom-stereocentre-count"];

  it("is every method but the graph's rings, its stereo marks and the canonical SMILES", () => {
    const contracts = rdkitAnalysisContracts();
    const family = contracts.filter(({ id }) => readsEveryAtom(id)).map(({ id }) => id);
    const kept = contracts.filter(({ id }) => !readsEveryAtom(id)).map(({ id }) => id);
    expect(kept.sort()).toEqual([...KEPT].sort());
    expect(family).toEqual(expect.arrayContaining([
      "isospec.isotope-envelope", "rdkit.average-mass", "rdkit.composition", "rdkit.monoisotopic-mass", "rdkit.inchi", "rdkit.inchikey",
      "rdkit.heavy-atom-count", "rdkit.heteroatom-count", "rdkit.tpsa", "rdkit.crippen-logp", "rdkit.crippen-mr", "rdkit.labute-asa",
      "rdkit.hall-kier-alpha", "rdkit.kappa1", "rdkit.kappa2", "rdkit.kappa3", "rdkit.phi", "rdkit.hbd", "rdkit.hba",
      "rdkit.lipinski-hbd", "rdkit.lipinski-hba", "rdkit.fraction-csp3", "joback.normal-boiling-point", "joback.critical-temperature",
      "joback.critical-pressure", "joback.critical-volume", "dimorphite.ionizable-sites"]));
    // Every m/z contract, so a new adduct or loss cannot be left out of the family.
    expect(family.filter((id) => id.startsWith("rdkit.mz.")).sort()).toEqual(
      contracts.filter(({ id }) => id.startsWith("rdkit.mz.")).map(({ id }) => id).sort());
  });
});

describe("a drawing with a group that is not read as atoms", () => {
  it("declines each of them as unsupported and out of domain, with no value and the label named", async () => {
    const answer = await run("FS[*]Cl", { uncountedLabels: ["SO2NH"] });
    const family = answer.results.filter(({ methodId }) => readsEveryAtom(methodId));
    // The methods asked of the run, so a loop over a filtered list can never be a loop over nothing.
    const expected = rdkitAnalysisContracts().filter(({ id }) => readsEveryAtom(id)).map(({ id }) => id).sort();
    expect(expected).toEqual(expect.arrayContaining(["rdkit.composition", "rdkit.average-mass", "rdkit.crippen-logp", "joback.critical-volume"]));
    expect(family.map(({ methodId }) => methodId).sort()).toEqual(expected);
    for (const result of family) {
      expect(result.status, result.methodId).toBe("unsupported");
      expect(result.applicability.status, result.methodId).toBe("out-of-domain");
      expect(result.applicability.reasons, result.methodId).toEqual(["SO2NH isn't read as atoms, so formula and mass can't be given."]);
      expect(result.applicability.unsupportedFeatures, result.methodId).toEqual(["group not read as atoms"]);
      expect(statusHasValue(result.status), result.methodId).toBe(false);
    }
    AnalysisRunSchema.parse(answer);
  });

  it("declines on a derived interpretation too: the group is missing from it as well", async () => {
    const answer = await run("[Na+].[O-]C(=O)C[*]", { uncountedLabels: ["Foo"], interpretationOverride: "neutralized" });
    const declined = answer.results.filter(({ methodId }) => readsEveryAtom(methodId));
    expect(declined.map(({ methodId }) => methodId).sort()).toEqual(
      rdkitAnalysisContracts().filter(({ id }) => readsEveryAtom(id)).map(({ id }) => id).sort());
    expect(declined.every(({ interpretationId }) => interpretationId === "neutralized")).toBe(true);
    for (const result of declined) {
      expect(result.status, `${result.methodId} on ${result.interpretationId}`).toBe("unsupported");
    }
  });

  it("is unchanged for the same structure when no label is named: a placeholder atom with no label is a variable group", async () => {
    const answer = await run("CC[*]");
    expect(answer.results.find(({ methodId }) => methodId === "rdkit.composition")).toMatchObject({ status: "ok", formula: "C2H5*" });
    for (const id of ["rdkit.average-mass", "rdkit.monoisotopic-mass", "rdkit.mz.M+H", "rdkit.mz.M+Na"]) {
      expect(answer.results.find(({ methodId }) => methodId === id), id).toMatchObject({ status: "ok" });
    }
    expect(answer.results.some(({ applicability }) => applicability.unsupportedFeatures.includes("group not read as atoms"))).toBe(false);
  });

  it("is unchanged for a normal molecule, whether or not the field is empty", async () => {
    for (const extra of [{}, { uncountedLabels: [] }, { uncountedLabels: [" ", ""] }]) {
      const answer = await run("CCO", extra);
      expect(answer.results.find(({ methodId }) => methodId === "rdkit.composition")).toMatchObject({ status: "ok", formula: "C2H6O" });
      expect(answer.results.find(({ methodId }) => methodId === "rdkit.average-mass")).toMatchObject({ status: "ok" });
    }
  });
});

describe("the detailed result and the fingerprint", () => {
  const detailed = (uncountedLabels?: string[]) => analyzeStructureDetailed({
    format: "smiles", value: "FS[*]Cl", runId: "detailed", startedAt: "2026-12-25T00:00:00.000Z", ...(uncountedLabels ? { uncountedLabels } : {})
  });

  it("carries no composition when a group is not read as atoms, and the one of the drawing when none is", async () => {
    const unread = await detailed(["SO2NH"]);
    expect(unread).not.toHaveProperty("composition");
    expect(JSON.stringify(unread)).not.toMatch(/"formula":"/);
    const read = await detailed();
    expect(read.composition?.formula).toContain("*");
    expect(read.composition?.elements.length).toBeGreaterThan(0);
  });

  it("is a different run for the same structure with and without the unread labels, and for different labels", async () => {
    const [none, one, other, again] = (await Promise.all([detailed(), detailed(["SO2NH"]), detailed(["Foo"]), detailed(["SO2NH"])]))
      .map(({ run }) => run.fingerprint);
    expect(new Set([none, one, other]).size).toBe(3);
    expect(again).toBe(one);
  });
});

describe("the legacy adapter, which says valid or invalid", () => {
  it.each(["analyzeStructure", "validateStructure"] as const)("gives neither over a label not read as atoms: %s rejects", async (method) => {
    const adapter = createRdkitAdapter();
    await expect(adapter[method]({ format: "smiles", value: "FS[*]Cl", uncountedLabels: ["SO2NH"] })).rejects.toMatchObject({
      name: "RdkitAnalysisIncompleteError", sizeRefusal: false, message: uncountedGroupSentence(["SO2NH"])
    });
    const read = await adapter[method]({ format: "smiles", value: "FS[*]Cl" });
    expect("validation" in read ? read.validation.valid : read.valid).toBe(true);
  });
});

describe("no partial formula anywhere in the run data (review points 1 and 3)", () => {
  // An unread label, an acid and an amine, in two parts: every interpretation the engine can derive is asked for.
  const OVERRIDES = [undefined, "largest-organic-fragment", "neutralized", "reference-protomer", "reference-tautomer"] as const;
  const SMILES = "[Na+].[NH3+]CC([*])C(=O)[O-].NCC";

  /** Every string in the run that reads as a molecular formula: element symbols, counts, a placeholder atom. */
  const formulaStrings = (value: unknown): string[] => {
    if (typeof value === "string") return /^(?:\[?\d*[A-Z][a-z]?\*?\]?\d*[+-]?)+$/.test(value) && /\d|[A-Z][a-z]?[A-Z]/.test(value) ? [value] : [];
    if (Array.isArray(value)) return value.flatMap(formulaStrings);
    if (value && typeof value === "object") return Object.values(value).flatMap(formulaStrings);
    return [];
  };

  it.each(OVERRIDES)("has no formula with a placeholder atom and none that leaves the label out (%s)", async (override) => {
    const answer = await run(SMILES, { uncountedLabels: ["SO2NH"], ...(override ? { interpretationOverride: override as never } : {}) });
    // The run as exported: no formula of the drawing with the label left out, and none with the placeholder in it.
    // (The canonical SMILES keeps its placeholder atom as written: it is the one identifier that stays.)
    const text = JSON.stringify({ ...answer, results: answer.results.filter(({ kind }) => kind !== "identifier") });
    expect(text.match(/.{0,60}(?:C\d*H\d*\*|\*[A-Z]|C3H5NO2|C3H6NO2|C3H7NO2|C3H8NO2).{0,30}/g), override).toBeNull();
    // Not a formula of the rest of the molecule: the drawn F, S and Cl never stand without their group.
    expect(formulaStrings(answer.interpretations).filter((formula) => formula.includes("*")), override).toEqual([]);
    for (const interpretation of answer.interpretations) {
      for (const step of interpretation.transformations) {
        for (const formula of [...step.componentsRemoved, ...step.componentsRetained, ...step.componentsNeutralized]) {
          expect(formula, `${override} ${step.name}`).not.toContain("*");
        }
      }
    }
  });

  it("keeps the formula of a component that holds only a deliberate variable, and names one that holds an unread label", async () => {
    // Atoms in drawn order: 0 F, 1 S, 2 [*] (the unread SO2NH), 3 Cl, then 4 C, 5 C, 6 [*] (R1, deliberate), 7 O.
    const answer = await run("FS[*]Cl.CC([*])O", { uncountedLabels: ["SO2NH"], uncountedAtomIndices: [2], interpretationOverride: "largest-organic-fragment" } as never);
    const steps = answer.interpretations.flatMap((entry) => entry.transformations).filter(({ name }) => name === "largest-organic-fragment");
    expect(steps.length).toBeGreaterThan(0);
    const named = steps.flatMap((step) => [...step.componentsRemoved, ...step.componentsRetained]);
    expect(named.filter((formula) => formula.includes("*"))).toEqual(["C2H5*O"]);
    expect(named).toContain("a component with a group not read as atoms");
  });

  it("declines the aromatic and the aliphatic ring count with the same sentence, and keeps ring, spiro and bridgehead", async () => {
    const answer = await run("c1ccccc1[*]", { uncountedLabels: ["Foo"] });
    for (const id of ["rdkit.aromatic-ring-count", "rdkit.aliphatic-ring-count"]) {
      expect(readsEveryAtom(id), id).toBe(true);
      const result = answer.results.find(({ methodId }) => methodId === id)!;
      expect(result.status, id).toBe("unsupported");
      expect(result.applicability.reasons, id).toEqual(["Foo isn't read as atoms, so formula and mass can't be given."]);
    }
    for (const id of ["rdkit.ring-count", "rdkit.spiro-atom-count", "rdkit.bridgehead-atom-count", "rdkit.canonical-smiles"]) {
      expect(answer.results.find(({ methodId }) => methodId === id)?.status, id).toBe("ok");
    }
  });
});

import { beforeAll, describe, expect, it } from "vitest";
import { buildAnalysisReport, renderSelectionMarkdown, renderSelectionText, type AnalysisRun } from "@chemdraft/analysis-core";
import { applyPatch, createEmptyDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { analyzeStructure } from "@chemdraft/rdkit-adapter";
import { nativeAnalysisMolfile, nativeUncountedGroupAtomIndices, nativeUncountedGroupLabels } from "@chemdraft/document-workflow-core";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { analysisFacingStructure, getSelectedMolecule, refreshNativeSingleBondGraph } from "../documentWorkflow";

// The Molecular Inspector's run, as the app makes it: the drawn graph written for the engine, and the labels of the
// drawing that are not read as atoms named beside it. A formula or a mass is never given for a molecule that has a
// group missing from it (AGENTS.md section 8: declining is a feature).

beforeAll(() => installNodeRdkitModuleLoader());

/** A typed label is literal; a plain element is the atom the user picked, with the hydrogens its valence leaves. */
const atom = (id: string, element: string): MoleculeAtom =>
  ({ id, element, x: 0, y: 0, formalCharge: 0, ...(/^(?:C|O|F|Cl)$/.test(element) ? {} : { labelLiteral: true }) });

/** A drawn graph, selected, as the app holds it. */
function drawing(atoms: MoleculeAtom[], bonds: MoleculeBond[]): MoleculeObject {
  const base: MoleculeObject = {
    id: "mol", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms: [], bonds: []
  };
  const molecule = refreshNativeSingleBondGraph(base, atoms, bonds);
  const empty = createEmptyDocument(), pageId = empty.pages[0]!.id;
  return getSelectedMolecule(applyPatch(empty, { op: "batch", patches: [
    { op: "addObject", pageId, object: molecule }, { op: "setSelection", pageId, objectIds: ["mol"] }
  ] }))!;
}

/** A chain of atoms, each bonded to the next by a single bond. */
function chain(elements: string[]): MoleculeObject {
  const atoms = elements.map((element, index) => ({ ...atom(`a${index}`, element), x: index * 26, y: (index % 2) * 15 }));
  return drawing(atoms, atoms.slice(1).map((entry, index) => ({
    id: `b${index}`, fromAtomId: atoms[index]!.id, toAtomId: entry.id, order: "single" as const
  })));
}

/** Benzene drawn with aromatic bond orders, the first carbon replaced by the typed label `label`. */
function aromaticRing(label: string): MoleculeObject {
  const atoms = Array.from({ length: 6 }, (_, index) => ({
    ...atom(`r${index}`, index === 0 ? label : "C"), x: 40 * Math.cos(index * Math.PI / 3), y: 40 * Math.sin(index * Math.PI / 3)
  }));
  return drawing(atoms, atoms.map((entry, index) => ({
    id: `rb${index}`, fromAtomId: entry.id, toAtomId: atoms[(index + 1) % 6]!.id, order: "aromatic" as const
  })));
}

/** Two parts in one drawing: `first` and `second` chains, not bonded to each other. */
function twoParts(first: string[], second: string[]): MoleculeObject {
  const make = (elements: string[], tag: string, dy: number) => elements.map((element, index) =>
    ({ ...atom(`${tag}${index}`, element), x: index * 26, y: dy + (index % 2) * 15 }));
  const one = make(first, "p", 0), two = make(second, "q", 200);
  const links = (atoms: MoleculeAtom[], tag: string) => atoms.slice(1).map((entry, index) => ({
    id: `${tag}b${index}`, fromAtomId: atoms[index]!.id, toAtomId: entry.id, order: "single" as const
  }));
  return drawing([...one, ...two], [...links(one, "p"), ...links(two, "q")]);
}

/** What the Inspector asks the engine, for one drawing. */
async function inspect(molecule: MoleculeObject): Promise<AnalysisRun> {
  return analyzeStructure({
    runId: "uncounted-group", startedAt: "2026-12-25T00:00:00.000Z", format: "molfile-v3000",
    value: analysisFacingStructure(molecule).structure, uncountedLabels: nativeUncountedGroupLabels(molecule)
  });
}

const COMPOSITION_IDS = ["rdkit.composition", "rdkit.average-mass", "rdkit.monoisotopic-mass", "isospec.isotope-envelope"];
const result = (run: AnalysisRun, id: string) => run.results.find((entry) => entry.methodId === id)!;

describe.each([
  ["F-SO2NH-Cl", ["F", "SO2NH", "Cl"], "SO2NH"],
  ["a chain with CONH", ["C", "CONH", "C"], "CONH"],
  ["a label that is no known group on an end atom", ["C", "C", "Foo"], "Foo"]
])("%s", (_name, elements, label) => {
  it("gives no formula, mass, m/z or isotope pattern, and says which label is not counted", async () => {
    const run = await inspect(chain(elements));
    const sentence = `${label} isn't read as atoms, so formula and mass can't be given.`;
    const declined = run.results.filter((entry) => COMPOSITION_IDS.includes(entry.methodId) || entry.methodId.startsWith("rdkit.mz."));
    expect(declined.length).toBeGreaterThan(COMPOSITION_IDS.length);
    for (const entry of declined) {
      expect(entry.status, entry.methodId).toBe("unsupported");
      expect(entry.applicability.status, entry.methodId).toBe("out-of-domain");
      expect(entry.applicability.reasons, entry.methodId).toEqual([sentence]);
    }
    const composition = result(run, "rdkit.composition");
    expect(composition).toMatchObject({ kind: "composition", formula: null });
    expect(result(run, "rdkit.average-mass")).toMatchObject({ value: null });
    expect(JSON.stringify(run.results.filter((entry) => declined.includes(entry)))).not.toMatch(/\[1\*\]|54\.451/);
  });

  it("is the label, not the molfile, that tells the engine: the file alone holds an anonymous placeholder", async () => {
    const molecule = chain(elements);
    const bare = await analyzeStructure({ runId: "bare", startedAt: "2026-12-25T00:00:00.000Z", format: "molfile-v3000",
      value: analysisFacingStructure(molecule).structure, methodIds: ["rdkit.composition"] });
    expect(bare.results[0]).toMatchObject({ status: "ok", formula: expect.stringContaining("[1*]") as string });
    expect(nativeUncountedGroupLabels(molecule)).toEqual([label]);
  });

  it("says the sentence on the screen and in what is copied, with the wrong formula and mass in neither", async () => {
    const molecule = chain(elements);
    // What the engine gave before: the molfile alone, no label named.
    const before = await analyzeStructure({ runId: "before", startedAt: "2026-12-25T00:00:00.000Z", format: "molfile-v3000",
      value: analysisFacingStructure(molecule).structure, methodIds: ["rdkit.composition", "rdkit.average-mass"] });
    const wrongFormula = (before.results.find((entry) => entry.methodId === "rdkit.composition") as { formula: string }).formula;
    const wrongMass = ((before.results.find((entry) => entry.methodId === "rdkit.average-mass") as { value: number }).value).toFixed(3);
    expect([wrongFormula, wrongMass]).toEqual([expect.stringContaining("[1*]"), expect.stringMatching(/^\d+\.\d{3}$/)]);
    const report = buildAnalysisReport(await inspect(molecule));
    expect(JSON.stringify(report)).toContain(`${label} isn't read as atoms, so formula and mass can't be given.`);
    for (const copied of [JSON.stringify(report), renderSelectionText(report, {}), renderSelectionMarkdown(report, {})]) {
      expect(copied).toContain(`${label} isn't read as atoms`);
      expect(copied).not.toContain(wrongFormula);
      expect(copied).not.toContain(wrongMass);
    }
  });

  it("leaves a property that needs no composition to its own rules", async () => {
    const run = await inspect(chain(elements));
    // Heavy atoms are a sum over the atoms, and the group is several of them: no number (point 4). Rings do not read them.
    expect(result(run, "rdkit.heavy-atom-count").status).toBe("unsupported");
    expect(result(run, "rdkit.ring-count").status).toBe("ok");
  });
});

describe("what keeps its numbers", () => {
  it("an R group keeps the behavior it has: formula and mass, with the placeholder shown", async () => {
    for (const label of ["R1", "R", "X"]) {
      const molecule = chain(["C", "C", label]);
      expect(nativeUncountedGroupLabels(molecule), label).toEqual([]);
      const run = await inspect(molecule);
      expect(result(run, "rdkit.composition"), label).toMatchObject({ status: "ok", formula: expect.stringContaining("[1*]") as string });
      expect(result(run, "rdkit.average-mass").status, label).toBe("ok");
    }
  });

  it("a normal molecule and a group that expands are unchanged", async () => {
    for (const [elements, formula] of [[["C", "C", "O"], "C2H6O"], [["C", "C", "OMe"], "C3H8O"]] as const) {
      const molecule = chain([...elements]);
      expect(nativeUncountedGroupLabels(molecule)).toEqual([]);
      const run = await inspect(molecule);
      expect(result(run, "rdkit.composition")).toMatchObject({ status: "ok", formula });
      for (const id of COMPOSITION_IDS) expect(result(run, id).status, id).toBe("ok");
    }
  });
});

describe("unread is what the writer writes as a placeholder (point 1)", () => {
  it("names a typed NH on an aromatic ring the writer cannot spell, and gives no formula for it", async () => {
    const molecule = aromaticRing("NH");
    // The molfile holds an R# there, whatever the label looks like.
    expect(analysisFacingStructure(molecule).structure).toMatch(/ R# /);
    expect(nativeUncountedGroupLabels(molecule)).toEqual(["NH"]);
    const run = await inspect(molecule);
    expect(result(run, "rdkit.composition")).toMatchObject({ status: "unsupported", formula: null });
    expect(JSON.stringify(run.results.filter((entry) => COMPOSITION_IDS.includes(entry.methodId)))).not.toMatch(/\[1\*\]|65\.095/);
  });

  it("names NH15, whose hydrogens the valence field cannot hold, and a label of only spaces", async () => {
    expect(nativeUncountedGroupLabels(chain(["C", "C", "NH15"]))).toEqual(["NH15"]);
    const blank = chain(["C", "C", "   "]);
    expect(nativeUncountedGroupLabels(blank)).toHaveLength(1);
    const run = await inspect(blank);
    expect(result(run, "rdkit.composition")).toMatchObject({ status: "unsupported", formula: null });
  });

  it("does not name a label the writer spells (NH2 on a chain, the same NH2 on an aromatic ring with a Kekulé form)", () => {
    expect(nativeUncountedGroupLabels(chain(["C", "C", "NH2"]))).toEqual([]);
    expect(nativeUncountedGroupLabels(aromaticRing("O"))).toEqual([]);
  });

  it("the shared writer step and analysisFacingStructure write the same molfile", () => {
    for (const molecule of [chain(["F", "SO2NH", "Cl"]), aromaticRing("NH"), chain(["C", "C", "OMe"]), chain(["C", "C", "Ar"])]) {
      expect(nativeAnalysisMolfile(molecule).contents).toBe(analysisFacingStructure(molecule).structure);
    }
  });
});

describe("deliberate variables keep their numbers (point 2)", () => {
  it("A, Q, M, Nu, E, LG, PG, ?, Ar and R1 are not unread", async () => {
    for (const label of ["A", "Q", "M", "Nu", "E", "LG", "PG", "?", "Ar", "R1", "R\u2032", "X", "R"]) {
      const molecule = chain(["C", "C", label]);
      expect(nativeUncountedGroupLabels(molecule), label).toEqual([]);
      expect(result(await inspect(molecule), "rdkit.composition").status, label).toBe("ok");
    }
  });
});

describe("a drawing with two parts, one of them F-SO2NH-Cl (points 3 and 4)", () => {
  const molecule = () => twoParts(["F", "SO2NH", "Cl"], ["C", "C", "C", "C", "O"]);
  // The canonical SMILES keeps its placeholder atom as written; a formula, a mass or a fragment note of the rest may not
  // appear. (The formula of the clean fragment in a ledger is exact, and may stay.)
  const PARTIAL = /ClF|"formula":"|largest organic fragment|[\d.]+ g\/mol/;

  it("has no partial formula in the report, in the copied text or Markdown, or in the transformation notes", async () => {
    const run = await inspect(molecule());
    const report = buildAnalysisReport(run);
    for (const copied of [JSON.stringify(run), JSON.stringify(report), renderSelectionText(report, {}), renderSelectionMarkdown(report, {})]) {
      const hit = copied.match(new RegExp(`.{0,120}(${PARTIAL.source}).{0,80}`));
      expect(hit?.[0]).toBeUndefined();
      expect(copied).not.toMatch(/ removed/);
      expect(copied).toContain("SO2NH isn't read as atoms");
    }
  });

  it("has no partial formula in the transformation notes when the largest organic fragment is asked for", async () => {
    const run = await analyzeStructure({ runId: "override", startedAt: "2026-12-25T00:00:00.000Z", format: "molfile-v3000",
      value: analysisFacingStructure(molecule()).structure, uncountedLabels: nativeUncountedGroupLabels(molecule()),
      interpretationOverride: "largest-organic-fragment" });
    const report = buildAnalysisReport(run);
    expect(run.interpretations.some((entry) => entry.id === "largest-organic-fragment")).toBe(true);
    // The fragment is asked for, so its note may say so; what it may not say is the formula of the rest of the other one.
    for (const copied of [JSON.stringify(run), JSON.stringify(report), renderSelectionText(report, {}), renderSelectionMarkdown(report, {})]) {
      expect(copied.match(/.{0,120}(ClF|\[1\*\]|"formula":").{0,80}/)?.[0]).toBeUndefined();
      expect(copied).toContain("a component with a group not read as atoms");
    }
  });

  it("declines every number that adds up atoms with the same sentence, and keeps what does not", async () => {
    const run = await inspect(molecule());
    const sentence = "SO2NH isn't read as atoms, so formula and mass can't be given.";
    for (const id of ["rdkit.heavy-atom-count", "rdkit.heteroatom-count", "rdkit.tpsa", "rdkit.crippen-logp", "rdkit.crippen-mr",
      "rdkit.labute-asa", "rdkit.hall-kier-alpha", "rdkit.kappa1", "rdkit.kappa2", "rdkit.kappa3", "rdkit.phi", "rdkit.hbd", "rdkit.hba",
      "rdkit.lipinski-hbd", "rdkit.lipinski-hba", "rdkit.fraction-csp3", "joback.normal-boiling-point", "joback.critical-temperature",
      "joback.critical-pressure", "joback.critical-volume", "dimorphite.ionizable-sites"]) {
      const entry = result(run, id);
      expect(entry.status, id).toBe("unsupported");
      expect(entry.applicability.reasons, id).toEqual([sentence]);
      expect(JSON.stringify(entry), id).not.toMatch(/"value":-?\d/);
    }
    for (const id of ["rdkit.ring-count"]) expect(result(run, id).status, id).toBe("ok");
  });
});

describe("the run fingerprint (point 6)", () => {
  it("differs between the same molfile with and without its unread labels, and between different labels", async () => {
    const molecule = chain(["F", "SO2NH", "Cl"]), value = analysisFacingStructure(molecule).structure;
    const fingerprint = async (uncountedLabels?: string[]) => (await analyzeStructure({ runId: "f", startedAt: "2026-12-25T00:00:00.000Z",
      format: "molfile-v3000", value, ...(uncountedLabels ? { uncountedLabels } : {}) })).fingerprint;
    const [none, soNh, other, again, order] = [await fingerprint(), await fingerprint(["SO2NH"]), await fingerprint(["Foo"]),
      await fingerprint(["SO2NH"]), await fingerprint(["Foo", "SO2NH"])];
    expect(new Set([none, soNh, other]).size).toBe(3);
    expect(again).toBe(soNh);
    expect(order).toBe(await fingerprint(["SO2NH", "Foo"]));
  });
});

describe("a component with only a deliberate variable keeps its formula in the ledger (review point 2)", () => {
  it("names the component with the unread label and not the one with R1, from the atoms the drawing left unread", async () => {
    const molecule = twoParts(["F", "SO2NH", "Cl"], ["C", "C", "R1", "O"]);
    expect(nativeUncountedGroupAtomIndices(molecule)).toEqual([1]);
    const run = await analyzeStructure({ runId: "variable", startedAt: "2026-12-25T00:00:00.000Z", format: "molfile-v3000",
      value: analysisFacingStructure(molecule).structure, uncountedLabels: nativeUncountedGroupLabels(molecule),
      uncountedAtomIndices: nativeUncountedGroupAtomIndices(molecule), interpretationOverride: "largest-organic-fragment" });
    const named = run.interpretations.flatMap((entry) => entry.transformations).flatMap((step) => [...step.componentsRemoved, ...step.componentsRetained]);
    expect(named.filter((formula) => formula.includes("*"))).toEqual(["C2H6O[1*]"]);
    expect(named).toContain("a component with a group not read as atoms");
    expect(JSON.stringify(run)).not.toMatch(/ClF/);
  });
});

import { beforeAll, describe, expect, it } from "vitest";
import { buildAnalysisReport, buildInspectorModel, type AnalysisRun } from "@chemdraft/analysis-core";
import {
  applyPatch, createEmptyDocument, elementSymbols, isMetalSymbol,
  type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  analyzeStructure, compositionFromRdkitJson, ensureRdkit, rdkitAnalysisContracts, type AnalyzeStructureRequest, type RdkitJson
} from "@chemdraft/rdkit-adapter";
import { RdkitAnalysisIncompleteError, createRdkitAdapter } from "@chemdraft/rdkit-adapter/adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import {
  analysisFacingStructure, applyAnalysisToSelectedMolecule, dativeFormulaDisagreement, getSelectedMolecule,
  refreshNativeSingleBondGraph, validationFacingStructure
} from "./documentWorkflow";
import { formatAnalysisStatus } from "./documentWindow/status/statusText";
import type { AnalysisClient } from "./analysisClient";
import { computePropertiesForPlugin } from "./plugins/pluginProperties";

// A dative bond to a nonmetal, read the two ways the app reads a drawing: Validate (the adapter) and the
// Molecular Inspector (the analysis run). The engine must give the drawing's own formula.

beforeAll(() => installNodeRdkitModuleLoader());

type Looks = Pick<MoleculeBond, "order" | "display">;
const HYDROGEN: Looks = { order: "hydrogen" };
const DASHED_SINGLE: Looks = { order: "single", display: { bondStyle: "dashed-single" } };
const DASHED: Looks = { order: "single", display: { bondStyle: "dashed" } };
const ARROW: Looks = { order: "single", display: { bondStyle: "dashed", dativeArrow: true } };

const atom = (id: string, element: string, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element, x: 0, y: 0, formalCharge: 0, ...extra });
/** Atoms spread on a zigzag; bonds as "from-to", the special one passed apart. */
function drawn(atoms: MoleculeAtom[], bonds: string[], special: [string, Looks][]): ChemDraftDocument {
  const placed = atoms.map((entry, index) => ({ ...entry, x: index * 26, y: index % 2 * 15 }));
  const joined = (pair: string, index: number, looks: Looks): MoleculeBond => {
    const [fromAtomId, toAtomId] = pair.split(/[-=]/) as [string, string];
    return { id: `b${index}`, fromAtomId, toAtomId, ...looks };
  };
  const base: MoleculeObject = {
    id: "mol", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms: [], bonds: []
  };
  const molecule = refreshNativeSingleBondGraph(base, placed, [
    ...bonds.map((pair, index) => joined(pair, index, { order: pair.includes("=") ? "double" : "single" })),
    ...special.map(([pair, looks], index) => joined(pair, bonds.length + index, looks))
  ]);
  const empty = createEmptyDocument(), pageId = empty.pages[0]!.id;
  return applyPatch(empty, { op: "batch", patches: [
    { op: "addObject", pageId, object: molecule }, { op: "setSelection", pageId, objectIds: ["mol"] }
  ] });
}

/** Standard atomic weights, and each isotope's mass and natural abundance, typed here and not read from an engine. */
const WEIGHT: Record<string, number> = {
  H: 1.008, B: 10.812, C: 12.011, N: 14.007, O: 15.999, F: 18.998, Al: 26.982, S: 32.067, Cl: 35.453, Zn: 65.39
};
const ISOTOPES: Record<string, [mass: number, abundance: number][]> = {
  H: [[1.007825, 0.999885], [2.014102, 0.000115]], B: [[10.012937, 0.199], [11.009305, 0.801]],
  C: [[12, 0.9893], [13.003355, 0.0107]], N: [[14.003074, 0.99636], [15.000109, 0.00364]],
  O: [[15.994915, 0.99757], [16.999132, 0.00038], [17.99916, 0.00205]], F: [[18.998403, 1]], Al: [[26.981538, 1]],
  S: [[31.972071, 0.9499], [32.971459, 0.0075], [33.967867, 0.0425]],
  Cl: [[34.968853, 0.7576], [36.965903, 0.2424]],
  Zn: [[63.929142, 0.4917], [65.926034, 0.2773], [66.927128, 0.0404], [67.924845, 0.1845], [69.925319, 0.0061]]
};
const counts = (formula: string): [string, number][] =>
  [...formula.matchAll(/([A-Z][a-z]?)(\d*)/g)].map(([, symbol, count]) => [symbol!, Number(count || 1)]);
const averageMass = (formula: string) => counts(formula).reduce((sum, [symbol, count]) => sum + WEIGHT[symbol]! * count, 0);
/** Nominal mass to intensity, the strongest peak 100: one convolution per atom. */
function isotopePattern(formula: string): Map<number, number> {
  let pattern = new Map([[0, 1]]);
  for (const [symbol, count] of counts(formula)) for (let index = 0; index < count; index += 1) {
    const next = new Map<number, number>();
    for (const [mass, share] of pattern) for (const [isotope, abundance] of ISOTOPES[symbol]!) {
      const nominal = mass + Math.round(isotope);
      next.set(nominal, (next.get(nominal) ?? 0) + share * abundance);
    }
    pattern = next;
  }
  const top = Math.max(...pattern.values());
  return new Map([...pattern].map(([mass, share]) => [mass, 100 * share / top]));
}

async function inspect(document: ChemDraftDocument) {
  const molecule = getSelectedMolecule(document)!;
  const input = analysisFacingStructure(molecule);
  const run: AnalysisRun = await analyzeStructure({
    runId: "app", startedAt: "2026-12-22T12:00:00.000Z", format: "molfile-v3000", value: input.structure
  });
  return { molecule, run };
}
async function read(document: ChemDraftDocument) {
  const { molecule, run } = await inspect(document);
  return { molecule, run, validation: await createRdkitAdapter().analyzeStructure(validationFacingStructure(molecule)) };
}

/** Neither reading gives a value: the run says why, and Validate reports the structure as not checked. */
async function expectNoValues(document: ChemDraftDocument, reason: string) {
  const { molecule, run } = await inspect(document);
  expect(run.warnings).toEqual([expect.objectContaining({ code: "structure.dative_bond_unsupported", message: reason })]);
  expect(run.results.length).toBeGreaterThan(50);
  expect(new Set(run.results.map(({ status }) => status)), reason).toEqual(new Set(["unsupported"]));
  const refusal = await createRdkitAdapter().analyzeStructure(validationFacingStructure(molecule)).then(() => undefined, (error: unknown) => error);
  expect(refusal, reason).toBeInstanceOf(RdkitAnalysisIncompleteError);
  expect((refusal as Error).message).toBe(reason);
}

/** The drawing's formula and both readings of it agree with each other and with an independent sum. */
async function expectDrawnNumbers(document: ChemDraftDocument, formula: string, charge = 0) {
  const { molecule, run, validation } = await read(document);
  expect(molecule.chemistry?.formula).toBe(formula);
  expect(validation.validation.errors).toEqual([]);
  expect(validation.properties).toMatchObject({ formula, totalCharge: charge });
  expect(validation.properties.averageMass).toBeCloseTo(averageMass(formula), 1);
  const composition = run.results.find((result) => result.id === "rdkit.composition");
  expect(composition).toMatchObject({ status: "ok", formula, formalCharge: charge });
  const envelope = run.results.find((result) => result.id === "isospec.isotope-envelope");
  if (envelope?.kind !== "distribution") throw new Error("no envelope");
  const binned = new Map<number, number>();
  envelope.positions.forEach((position, index) =>
    binned.set(Math.round(position), (binned.get(Math.round(position)) ?? 0) + envelope.intensities[index]!));
  const top = Math.max(...binned.values());
  // Whole-number bins, so fine structure and the engine's own carbon-13 abundance stay inside the tolerance.
  for (const [mass, intensity] of isotopePattern(formula)) {
    if (intensity > 1) expect(Math.abs(100 * (binned.get(mass) ?? 0) / top - intensity), `${formula} at ${mass}`).toBeLessThan(1);
  }
  return { molecule, run, validation };
}

const pyridine = [atom("n", "N"), ...[1, 2, 3, 4, 5].map((index) => atom(`c${index}`, "C"))];
const pyridineBonds = ["n=c1", "c1-c2", "c2=c3", "c3-c4", "c4=c5", "c5-n"];

describe("the nine drawings", () => {
  const drawings = {
    "N to B": (looks: Looks) => drawn([atom("n", "N"), atom("b", "B")], [], [["n-b", looks]]),
    "acetaldehyde C to C": (looks: Looks) => drawn([atom("a", "C"), atom("b", "C"), atom("o", "O")], ["b=o"], [["a-b", looks]]),
    "pyridine N to Zn": (looks: Looks) => drawn([...pyridine, atom("m", "Zn")], pyridineBonds, [["n-m", looks]])
  };
  it.each([
    ["N to B", HYDROGEN, "BH6N", 30.87], ["N to B", DASHED_SINGLE, "BH4N", 28.85], ["N to B", ARROW, "BH6N", 30.87],
    ["acetaldehyde C to C", HYDROGEN, "C2H6O", 46.07], ["acetaldehyde C to C", DASHED_SINGLE, "C2H4O", 44.05],
    ["acetaldehyde C to C", ARROW, "C2H6O", 46.07], ["pyridine N to Zn", HYDROGEN, "C5H5NZn", 144.49],
    // The engine reads an ordinary bond from a four-bonded neutral nitrogen to a metal as dative itself.
    ["pyridine N to Zn", DASHED_SINGLE, "C5H5NZn", 144.49], ["pyridine N to Zn", ARROW, "C5H5NZn", 144.49]
  ] as const)("%s, %o", async (name, looks, formula, mass) => {
    const { validation, run } = await expectDrawnNumbers(drawings[name](looks), formula);
    expect(validation.properties.averageMass).toBeCloseTo(mass, 1);
    const leftOut = looks === ARROW && name !== "pyridine N to Zn";
    expect(run.warnings).toHaveLength(leftOut ? 1 : 0);
    expect(run.interpretations[0]!.transformations).toHaveLength(leftOut ? 1 : 0);
  });
});

const ether = [atom("o", "O"), ...["c1", "c2", "c3", "c4"].map((id) => atom(id, "C")), atom("m", "B"),
  ...["x1", "x2", "x3"].map((id) => atom(id, "F"))];
const ADDUCTS: Record<string, [MoleculeAtom[], string[], string, string, string, number]> = {
  "H3N to BH3": [[atom("n", "N"), atom("m", "B")], [], "n", "m", "BH6N", 30.87],
  "diethyl ether to BF3": [ether, ["o-c1", "c1-c2", "o-c3", "c3-c4", "m-x1", "m-x2", "m-x3"], "o", "m", "C4H10BF3O", 141.93],
  "NH3 to AlCl3": [[atom("n", "N"), atom("m", "Al"), ...["x1", "x2", "x3"].map((id) => atom(id, "Cl"))],
    ["m-x1", "m-x2", "m-x3"], "n", "m", "AlCl3H3N", 150.37],
  "Me2S to BH3": [[atom("s", "S"), atom("c1", "C"), atom("c2", "C"), atom("m", "B")], ["s-c1", "s-c2"], "s", "m", "C2H9BS", 75.97]
};

describe.each(Object.entries(ADDUCTS))("%s", (_name, [atoms, bonds, donor, acceptor, formula, mass]) => {
  it.each([["arrow", ARROW, false], ["dashed", DASHED, false], ["arrow drawn backward", ARROW, true],
    ["dashed drawn from the acceptor", DASHED, true]] as const)("%s", async (_look, looks, backward) => {
    const pair = backward ? `${acceptor}-${donor}` : `${donor}-${acceptor}`;
    const { validation, run } = await expectDrawnNumbers(drawn(atoms, bonds, [[pair, looks]]), formula);
    expect(validation.properties.averageMass).toBeCloseTo(mass, 1);
    expect(run.warnings).toEqual([expect.objectContaining({ code: "structure.dative_bond_left_out" })]);
  });
});

describe("atoms that state something of their own", () => {
  const adduct = (donor: Partial<MoleculeAtom>, acceptor: Partial<MoleculeAtom>) =>
    drawn([atom("n", "N", donor), atom("b", "B", acceptor)], [], [["n-b", ARROW]]);
  it.each([
    ["a stated count on the acceptor", {}, { hydrogenCount: 3 }, "BH6N", 0],
    ["a stated zero on the acceptor", {}, { hydrogenCount: 0 }, "BH3N", 0],
    ["a typed label on the acceptor", {}, { element: "BH3", labelLiteral: true }, "BH6N", 0],
    ["a typed bare label on the acceptor", {}, { labelLiteral: true }, "BH3N", 0]
  ] as const)("%s", async (_name, donor, acceptor, formula, charge) => {
    await expectDrawnNumbers(adduct(donor, acceptor), formula, charge);
  });

  it("a charged donor", async () => {
    await expectDrawnNumbers(
      drawn([atom("c", "C"), atom("o", "O", { formalCharge: -1 }), atom("b", "B")], ["c-o"], [["o-b", ARROW]]), "CH6BO", -1);
  });

  it("an isotope label", async () => {
    const { molecule, validation, run } = await read(adduct({ isotope: 15 }, {}));
    expect(molecule.chemistry?.formula).toBe(validation.properties.formula);
    expect(validation.properties.averageMass).toBeCloseTo(6 * 1.008 + 10.812 + 15.0001, 1);
    expect(run.results.find((result) => result.id === "isospec.isotope-envelope")!.status).toBe("ok");
  });

  it("two such bonds in one drawing", async () => {
    const { run } = await expectDrawnNumbers(drawn(
      [atom("n1", "N"), atom("c1", "C"), atom("c2", "C"), atom("n2", "N"), atom("b1", "B"), atom("b2", "B")],
      ["n1-c1", "c1-c2", "c2-n2"], [["n1-b1", ARROW], ["n2-b2", DASHED]]), "C2H14B2N2");
    expect(run.warnings.map(({ message }) => message)).toEqual([expect.stringContaining("2 dative bonds were left out")]);
  });
});

describe("hydrogens the drawing takes off a donor, and radicals it does not show", () => {
  const thiolate = (element: string, metal: string, ligands: string[], arrow = "s-m") => drawn(
    [atom("c", "C"), atom("s", element), atom("m", metal), ...ligands.map((ligand, index) => atom(`x${index}`, ligand))],
    ["c-s", ...ligands.map((_ligand, index) => `m-x${index}`)], [[arrow, ARROW]]);
  const pyrrole = (metal: string, ligands: string[], arrow = "n-m") => drawn(
    [atom("n", "N"), ...[1, 2, 3, 4].map((index) => atom(`c${index}`, "C")), atom("m", metal), ...ligands.map((ligand, index) => atom(`x${index}`, ligand))],
    ["n-c1", "c1=c2", "c2-c3", "c3=c4", "c4-n", ...ligands.map((_ligand, index) => `m-x${index}`)], [[arrow, ARROW]]);
  const radicals = (run: AnalysisRun) => run.results.flatMap((result) => result.kind === "composition" ? [result.radicalElectronCount] : []);

  it("a thiol, a selenol and a pyrrole nitrogen lose one to every metal whose bond is left out", async () => {
    await expectDrawnNumbers(thiolate("S", "Al", ["Cl", "Cl", "Cl"]), "CH3AlCl3S");
    await expectDrawnNumbers(pyrrole("Al", ["Cl", "Cl", "Cl"]), "C4H4AlCl3N");
    for (const [metal, [acceptor]] of Object.entries(LEFT_OUT)) {
      const ligands = /^\d\+$/.test(acceptor!) ? [] : acceptor!.split(" ").map((ligand) => ligand === "Me" ? "C" : ligand);
      for (const document of [thiolate("S", metal, ligands), thiolate("Se", metal, ligands), pyrrole(metal, ligands)]) {
        const { molecule, run, validation } = await read(document);
        expect(validation.properties.formula, metal).toBe(molecule.chemistry!.formula);
        expect(run.results.find((result) => result.id === "rdkit.composition"), metal).toMatchObject({ formula: molecule.chemistry!.formula });
        expect(radicals(run), metal).toEqual([null]);
      }
    }
  });

  it("a count the donor states stands, and a donor to a nonmetal keeps its hydrogen", async () => {
    const stated = drawn([atom("c", "C"), atom("s", "S", { hydrogenCount: 1 }), atom("m", "Al"), atom("x", "Cl"), atom("y", "Cl"), atom("z", "Cl")],
      ["c-s", "m-x", "m-y", "m-z"], [["s-m", ARROW]]);
    await expectDrawnNumbers(stated, "CH4AlCl3S");
    await expectDrawnNumbers(thiolate("S", "B", []), "CH7BS");
  });

  // The engine cannot be told the drawing's count there without adding a radical electron the drawing does not
  // show, so its formula has one hydrogen too many (CH4AuS for CH3AuS) and no value is given.
  it.each(["Au", "Pd", "Zn", "Ag", "Cu", "Hg", "Mg", "Tl"])("a thiol, a selenol and a pyrrole nitrogen bonded to %s, whose bond is kept, get no values", async (metal) => {
    const reason = (atomName: string, metalName: string) =>
      `The engine counts a hydrogen on ${atomName} that its dative bond to ${metalName} rules out. No values are given.`;
    for (const ligands of [[], ["Cl", "Cl"]]) {
      // Bare magnesium gets hydrogens of its own from the engine too; which atom is named first does not matter here.
      if (metal === "Mg" && ligands.length === 0) continue;
      for (const [document, atomName, metalName] of [
        [thiolate("S", metal, ligands), "S2", `${metal}3`], [thiolate("S", metal, ligands, "m-s"), "S2", `${metal}3`],
        [thiolate("Se", metal, ligands), "Se2", `${metal}3`], [thiolate("Se", metal, ligands, "m-s"), "Se2", `${metal}3`],
        [pyrrole(metal, ligands), "N1", `${metal}6`], [pyrrole(metal, ligands, "m-n"), "N1", `${metal}6`]
      ] as const) await expectNoValues(document, reason(atomName, metalName));
    }
  });

  it.each(["Au", "Pd", "Zn"])("a donor that loses no hydrogen to %s in the drawing keeps its values", async (metal) => {
    const bondedTo = (atoms: MoleculeAtom[], bonds: string[], donor: string) =>
      [`${donor}-m`, `m-${donor}`].map((arrow) => drawn([...atoms, atom("m", metal)], bonds, [[arrow, ARROW]]));
    const c = (id: string) => atom(id, "C");
    for (const [toMetal, fromMetal] of [
      bondedTo([atom("s", "S"), c("a"), c("b")], ["s-a", "s-b"], "s"), bondedTo([atom("s", "S"), c("a")], ["s=a"], "s"), bondedTo([atom("s", "S")], [], "s"),
      bondedTo([atom("s", "S", { hydrogenCount: 1 }), c("a")], ["s-a"], "s"), bondedTo([atom("s", "S", { formalCharge: -1 }), c("a")], ["s-a"], "s"),
      bondedTo(pyridine, pyridineBonds, "n"), bondedTo([atom("n", "N"), c("a"), c("b")], ["n-a", "n-b"], "n"),
      bondedTo([atom("n", "N"), c("a"), c("b"), atom("o", "O")], ["n-a", "n-b", "a=o"], "n"), bondedTo([atom("o", "O"), c("a"), c("b")], ["o-a", "o-b"], "o"),
      bondedTo([atom("o", "O"), c("a")], ["o-a"], "o")
    ]) {
      for (const document of [toMetal!, fromMetal!]) {
        const { molecule, run, validation } = await read(document);
        expect(validation.properties.formula).toBe(molecule.chemistry!.formula);
        expect(run.results.find((result) => result.id === "rdkit.composition")).toMatchObject({ status: "ok", formula: molecule.chemistry!.formula });
      }
      expect((await inspect(toMetal!)).run.warnings).toEqual([]);
    }
  });

  it("a drawn hydrogen bonded to a metal is one atom, or gets no values", async () => {
    await expectNoValues(drawn([atom("h", "H"), atom("m", "Au")], [], [["h-m", ARROW]]),
      "The engine counts a hydrogen on H1 that its dative bond to Au2 rules out. No values are given.");
    const beside = drawn([atom("h", "H"), atom("m", "Zn"), atom("n", "N"), atom("c", "C"), atom("p", "N"), atom("b", "B")],
      ["n-c", "c-p"], [["h-m", ARROW], ["n-m", ARROW], ["p-b", ARROW]]);
    await expectDrawnNumbers(beside, "CH10BN2Zn");
  });

  it.each([["H", "BH4"], ["D", "H3DB"], ["T", "H3TB"]])("%s to B has the drawn formula and no count of unpaired electrons", async (element, formula) => {
    const { molecule, run, validation } = await read(drawn([atom("h", element), atom("b", "B")], [], [["h-b", ARROW]]));
    expect(molecule.chemistry!.radicalCount ?? 0).toBe(0);
    expect(radicals(run)).toEqual([null]);
    expect(validation.properties.formula).toBe(formula);
  });

  it("a radical dot beside a bond that is left out gets no values", async () => {
    await expectNoValues(drawn([atom("n", "N"), atom("b", "B", { markRadicals: 1 })], [], [["n-b", ARROW]]),
      "The radical marked on B2 cannot be counted beside the dative bond from N1 to B2. No values are given.");
  });
});

describe("where the result goes", () => {
  const ammoniaBorane = () => drawn([atom("n", "N"), atom("b", "B")], [], [["n-b", ARROW]]);

  it("Validate stores the drawn formula and leaves the bond alone", async () => {
    const document = ammoniaBorane();
    const { molecule, validation } = await read(document);
    const stored = getSelectedMolecule(applyAnalysisToSelectedMolecule(document, validation))!;
    expect(stored.chemistry).toMatchObject({ formula: "BH6N", averageMass: 30.867, atomCount: 2, bondCount: 1, totalCharge: 0 });
    expect(stored.bonds).toEqual(molecule.bonds);
    expect(stored.atoms).toEqual(molecule.atoms);
    expect(stored.structure).toBe(molecule.structure);
    expect(formatAnalysisStatus(validation)).toBe("Validated BH6N, avg mass 30.867 with 1 warning(s)");
  });

  it("the Inspector shows the ledger and the warning, and every method that needs the bond declines", async () => {
    const { run } = await read(ammoniaBorane());
    const model = buildInspectorModel(buildAnalysisReport(run));
    expect(model.interpretations[0]).toMatchObject({ active: true, label: "as drawn, without the dative bond",
      ledger: [expect.stringContaining("dative bond from N1 to B2")] });
    expect(model.categories.find(({ id }) => id === "Notices")!.entries[0]!.value).toContain("The dative bond from N1 to B2");
    const readsConnections = new Set(rdkitAnalysisContracts().filter((entry) => entry.dependsOnConnections !== false).map(({ id }) => id));
    expect(run.results.filter((result) => readsConnections.has(result.methodId)).map(({ status }) => status))
      .toEqual([...readsConnections].map(() => "unsupported"));
  });

  it("a plugin asking for properties gets the drawn formula and is told", async () => {
    const structure = analysisFacingStructure(getSelectedMolecule(ammoniaBorane())!).structure;
    const client = { analyze: (_slot: string, request: Parameters<AnalysisClient["analyze"]>[1]) =>
      analyzeStructure({ ...request as AnalyzeStructureRequest, runId: "plugin", startedAt: "2026-12-22T12:00:00.000Z" }) } as unknown as AnalysisClient;
    const result = await computePropertiesForPlugin({ format: "molfile", structure }, client);
    expect(result).toMatchObject({ available: true, formula: "BH6N" });
    expect(result.available && result.method.conventions.join("\n")).toContain("dative bond from N1 to B2 was left out");
  });
});

// Which metals lose their dative bond. Each entry is one acceptor: its ligands (Me and Et are drawn as
// carbons), or its charge for a bare ion. In neither table, because the drawing and the engine disagree on
// the metal's own hydrogens even with no dative bond: tin(II) (SnCl2, Sn2+), indium(I) and gallium(I)
// chloride (tested below), and bare neutral Be, Mg, Ca, Sr, Ba, Ga, In, Sn, Pb, Bi, Sb.
const LEFT_OUT: Record<string, string[]> = {
  Be: ["Cl Cl", "Me Me", "2+"], Al: ["Cl Cl Cl", "Me Me Me", "3+"], Ga: ["Cl Cl Cl", "Me Me Me", "3+"],
  In: ["Cl Cl Cl", "Me Me Me", "3+"], Sn: ["Cl Cl Cl Cl", "Me Me Cl Cl"], Pb: ["Cl Cl", "Me Me Me Cl", "2+"],
  Bi: ["Cl Cl Cl", "Me Me Me", "3+"], Cs: ["Cl", "1+"], Ba: ["Cl Cl", "2+"], Po: ["Cl Cl", "Cl Cl Cl Cl"], Fr: ["Cl", "1+"]
};
const KEPT: [acceptor: string, metals: string][] = [
  ["Cl", "Li Na K Rb Cu Ag Au Rh Ir Tl"], ["Me", "Li Au"], ["1+", "Li Na K Cu Ag Tl"], ["", "Ni Pd Pt"],
  ["Cl Cl", "Mg Ca Sr Ra Cr Mn Fe Co Ni Cu Zn Ru Pd Cd Os Pt Hg"], ["Me Br", "Mg"], ["Br Br", "Mg"], ["Et Et", "Mg Zn"],
  ["Me Me", "Cd Hg Pt"], ["2+", "Mg Ca Sr Mn Fe Ni Cu Zn Ru"], ["3+", "Fe Co"], ["Me Me Cl", "Tl"],
  ["Cl Cl Cl", "Sc Y La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Ac Pu Am Cm Bk Cf Es Ti V Cr Fe Co Ru Rh Re Ir Au Tl"],
  ["Cl Cl Cl Cl", "Ti Zr Hf Mo W Tc Pt Th Pa U Np Rf"], ["Cl Cl Cl Cl Cl", "Nb Ta Db"],
  // No simple halide is known for these; a chloride stands in.
  ["Cl Cl Cl", "Fm Md No Lr"], ["Cl Cl Cl Cl", "Sg Bh Hs Mt Ds Rg Cn"]
];

function complex(metal: string, acceptor: string, donor: "NH3" | "OMe2", donors: number): ChemDraftDocument {
  const charge = Number(/^(\d)\+$/.exec(acceptor)?.[1] ?? 0);
  const atoms = [atom("m", metal, { formalCharge: charge })], bonds: string[] = [], dative: [string, Looks][] = [];
  const add = (id: string, element: string, to?: string) => {
    atoms.push(atom(id, element));
    if (to) bonds.push(`${to}-${id}`);
  };
  (charge ? [] : acceptor.split(" ").filter(Boolean)).forEach((ligand, index) => {
    add(`x${index}`, ligand === "Me" || ligand === "Et" ? "C" : ligand, "m");
    if (ligand === "Et") add(`y${index}`, "C", `x${index}`);
  });
  for (let index = 0; index < donors; index += 1) {
    add(`d${index}`, donor === "NH3" ? "N" : "O");
    if (donor === "OMe2") for (const methyl of ["e", "f"]) add(`${methyl}${index}`, "C", `d${index}`);
    dative.push([`d${index}-m`, ARROW]);
  }
  return drawn(atoms, bonds, dative);
}

/** The drawn formula, the analysis's, and the engine's own when it is handed the molfile with the bond in it. */
async function readComplex(metal: string, acceptor: string, donor: "NH3" | "OMe2", donors: number) {
  const molecule = getSelectedMolecule(complex(metal, acceptor, donor, donors))!;
  const { structure } = analysisFacingStructure(molecule);
  expect(structure.match(/^M {2}V30 \d+ 9 /gm)).toHaveLength(donors);
  const run = await analyzeStructure({ runId: "sweep", startedAt: "2026-12-22T12:00:00.000Z",
    format: "molfile-v3000", value: structure, methodIds: ["rdkit.composition"] });
  const composition = run.results.find((result) => result.kind === "composition");
  const parsed = (await ensureRdkit()).get_mol(structure);
  try {
    return {
      name: `${donors} ${donor} to ${metal} (${acceptor})`,
      drawn: molecule.chemistry?.formula,
      analyzed: composition?.kind === "composition" ? composition.formula : undefined,
      // Whether Validate and the Inspector would refuse this drawing for the formula the analysis gave.
      refused: dativeFormulaDisagreement(molecule, composition?.kind === "composition" ? composition.formula : undefined),
      bondKept: parsed ? compositionFromRdkitJson(JSON.parse(parsed.get_json!()) as RdkitJson).formula : "unreadable",
      leftOut: run.warnings.some(({ code }) => code === "structure.dative_bond_left_out")
    };
  } finally {
    parsed?.delete();
  }
}
async function sweep(metal: string, acceptors: readonly string[]) {
  const cases = [];
  for (const acceptor of acceptors) for (const donor of ["NH3", "OMe2"] as const) for (const donors of [1, 2, 4]) {
    cases.push(await readComplex(metal, acceptor, donor, donors));
  }
  return cases;
}

describe("which metals lose their dative bond", () => {
  it("measures every metal once, on one side or the other", () => {
    const kept = new Set(KEPT.flatMap(([, metals]) => metals.split(" ")));
    expect(Object.keys(LEFT_OUT).filter((metal) => kept.has(metal))).toEqual([]);
    expect([...kept, ...Object.keys(LEFT_OUT)].sort()).toEqual(elementSymbols.filter(isMetalSymbol).sort());
  });

  it.each(Object.entries(LEFT_OUT))("%s: the formula is the drawn one, and is not always so with the bond kept", async (metal, acceptors) => {
    const cases = await sweep(metal, acceptors);
    for (const entry of cases) {
      expect(entry.analyzed, entry.name).toBe(entry.drawn);
      expect(entry.leftOut, entry.name).toBe(true);
      expect(entry.refused, entry.name).toBeUndefined();
    }
    expect(cases.filter((entry) => entry.bondKept !== entry.drawn)).not.toEqual([]);
  }, 20_000);

  it.each(KEPT)("(%s) on %s: the formula is the drawn one with the bond kept", async (acceptor, metals) => {
    for (const metal of metals.split(" ")) for (const entry of await sweep(metal, [acceptor])) {
      expect(entry.bondKept, entry.name).toBe(entry.drawn);
      expect(entry.analyzed, entry.name).toBe(entry.drawn);
      expect(entry.leftOut, entry.name).toBe(false);
      expect(entry.refused, entry.name).toBeUndefined();
    }
  }, 60_000);

  // The engine gives a metal(I) hydrogens of its own, which the drawing does not. With the bond kept it was
  // right with two donors by coincidence, and wrong with one.
  it.each(["In", "Ga"])("%s(I) chloride has the drawn formula", async (metal) => {
    for (const entry of await sweep(metal, ["Cl", "Me Me"])) {
      expect(entry.analyzed, entry.name).toBe(entry.drawn);
      expect(entry.leftOut, entry.name).toBe(true);
      expect(entry.refused, entry.name).toBeUndefined();
    }
  });

  // The adapter keeps its own list of the elements a drawing gives hydrogens. This holds it to the drawing's.
  it("gives every element beside a left-out bond the hydrogens the drawing gives it", async () => {
    const differ: string[] = [], without: string[] = [];
    for (const element of elementSymbols) for (const ligands of [0, 1]) {
      const { molecule, run } = await inspect(drawn([atom("n", "N"), atom("b", "B"), atom("e", element), atom("c", "C")],
        ligands ? ["e-c"] : [], [["n-b", ARROW]]));
      const composition = run.results.find((result) => result.kind === "composition");
      const formula = composition?.kind === "composition" ? composition.formula : null;
      if (!formula) without.push(`${element} ${ligands}`);
      else if (formula !== molecule.chemistry!.formula) differ.push(`${element} ${ligands}: ${formula}, drawn ${molecule.chemistry!.formula}`);
    }
    expect(differ).toEqual([]);
    // Unreadable with a bond, or tin(II).
    expect(without).toEqual(["He 1", "Ne 1", "Ar 1", "Kr 1", "Sn 0", "Sn 1", "Rn 1"]);
  }, 20_000);

  // The drawing counts tin(II) as tin(IV) and gives SnCl2 two hydrogens, so no value would agree with it.
  it("tin(II) gets no values", async () => {
    for (const [acceptor, donors] of [["Cl Cl", 1], ["Cl Cl", 2], ["Me Me", 1], ["2+", 1]] as const) {
      await expectNoValues(complex("Sn", acceptor, "NH3", donors), "Sn1 is tin(II), which cannot be calculated in a structure with a dative bond yet. No values are given.");
    }
  });
});

// The drawing's formula and the engine's, compared where the drawing holds a dative bond. Measured: a charged atom
// that the drawing and the engine give hydrogens differently (germanium and tellurium ions, tin(2+) with one bond,
// a three-bonded sulfide or an iodide), whichever way the bond is read, so the engine's formula is not the drawing's.
describe("where the engine's formula is not the drawing's", () => {
  const sentence = (drawnFormula: string, engineFormula: string) =>
    `The drawing is ${drawnFormula}, but the chemistry engine counted ${engineFormula}. No values are given.`;
  const ion = (element: string, charge: number, ligands: number) => drawn(
    [atom("n", "N"), atom("m", element, { formalCharge: charge }), ...Array.from({ length: ligands }, (_, index) => atom(`x${index}`, "C"))],
    Array.from({ length: ligands }, (_, index) => `m-x${index}`), [["n-m", ARROW]]);

  it.each([
    ["germanium(2+)", ion("Ge", 2, 0), "GeH5N", "GeH3N"], ["tellurium(2+)", ion("Te", 2, 0), "H7NTe", "H5NTe"],
    ["methyltin(2+)", ion("Sn", 2, 1), "CH7NSn", "CH6NSn"], ["methyl iodide(1-)", ion("I", -1, 1), "CH6IN", "CH7IN"],
    ["dimethyl sulfide(1-)", ion("S", -1, 2), "C2H9NS", "C2H10NS"], ["dimethyl iodine", ion("I", 0, 2), "C2H9IN", "C2H10IN"]
  ])("%s: both readings give the engine's formula, and it is refused", async (_name, document, drawnFormula, engineFormula) => {
    const { molecule, run, validation } = await read(document);
    expect(molecule.chemistry?.formula).toBe(drawnFormula);
    expect(run.results.find((result) => result.id === "rdkit.composition")).toMatchObject({ status: "ok", formula: engineFormula });
    expect(validation.properties.formula).toBe(engineFormula);
    expect(dativeFormulaDisagreement(molecule, engineFormula)).toBe(sentence(drawnFormula, engineFormula));
  });

  it("a placeholder on the drawing does not make the comparison, however the counts stand", async () => {
    const withLabel = (label: string) => {
      const document = drawn([atom("n", "N"), atom("m", "Ge", { formalCharge: 2 }), atom("r", label, { labelLiteral: true })],
        ["n-r"], [["n-m", ARROW]]);
      return getSelectedMolecule(document)!;
    };
    for (const label of ["R", "Foo", "*", "Ar"]) {
      const molecule = withLabel(label);
      const run = await analyzeStructure({ runId: "placeholder", startedAt: "2026-12-24T00:00:00.000Z", format: "molfile-v3000",
        value: analysisFacingStructure(molecule).structure, methodIds: ["rdkit.composition"] });
      const formula = run.results.find((result) => result.kind === "composition");
      if (formula?.kind !== "composition" || !formula.formula) throw new Error(`${label}: no formula`);
      expect(formula.formula, label).toContain("*");
      expect(dativeFormulaDisagreement(molecule, formula.formula), label).toBeUndefined();
      // Without the placeholder's mark the same counts are a real disagreement, so the mark is what holds the check
      // back; a bonded "Ar" is a placeholder atom of the drawing too, which holds it back by itself.
      const unmarked = dativeFormulaDisagreement(molecule, formula.formula.replace("[1*]", ""));
      if (label === "Ar") expect(unmarked, label).toBeUndefined();
      else expect(unmarked, label).toEqual(expect.stringContaining("the chemistry engine counted"));
    }
  });
});

describe("no refusal where the engine's formula is the drawing's", () => {
  const formulaOf = (run: AnalysisRun) => {
    const found = run.results.find((result) => result.id === "rdkit.composition");
    return found?.kind === "composition" ? found.formula : undefined;
  };
  /** The drawing's own formula and the engine's, read both ways; neither refuses. */
  async function expectNoRefusal(document: ChemDraftDocument, formula: string) {
    const { molecule, run, validation } = await read(document);
    expect(formulaOf(run)).toBe(formula);
    expect(validation.properties.formula).toBe(formula);
    expect(dativeFormulaDisagreement(molecule, formulaOf(run))).toBeUndefined();
    expect(dativeFormulaDisagreement(molecule, validation.properties.formula)).toBeUndefined();
  }
  const adduct = (donor: MoleculeAtom, acceptor: MoleculeAtom, bonds: string[] = [], extra: MoleculeAtom[] = []) =>
    drawn([donor, acceptor, ...extra], bonds, [[`${donor.id}-${acceptor.id}`, ARROW]]);

  it.each([
    ["H3N to BH3", ADDUCTS["H3N to BH3"]!, "BH6N"], ["diethyl ether to BF3", ADDUCTS["diethyl ether to BF3"]!, "C4H10BF3O"]
  ])("%s", async (_name, [atoms, bonds, donor, acceptor], formula) => {
    await expectNoRefusal(drawn(atoms, bonds, [[`${donor}-${acceptor}`, ARROW]]), formula);
  });

  it.each([["D", "H3DB"], ["T", "H3TB"]])("%s on the donor", async (element, formula) => {
    await expectNoRefusal(adduct(atom("h", element), atom("b", "B")), formula);
  });

  it("a charged donor, a charged acceptor, and two bonds", async () => {
    await expectNoRefusal(adduct(atom("o", "O", { formalCharge: -1 }), atom("b", "B"), ["c-o"], [atom("c", "C")]), "CH6BO");
    await expectNoRefusal(adduct(atom("n", "N", { formalCharge: 1 }), atom("b", "B")), "BH7N");
    await expectNoRefusal(adduct(atom("n", "N"), atom("b", "B", { formalCharge: -1 })), "BH7N");
    await expectNoRefusal(drawn(
      [atom("n1", "N"), atom("c1", "C"), atom("c2", "C"), atom("n2", "N"), atom("b1", "B"), atom("b2", "B")],
      ["n1-c1", "c1-c2", "c2-n2"], [["n1-b1", ARROW], ["n2-b2", DASHED]]), "C2H14B2N2");
  });

  it.each([["OMe", "CH8BNO"], ["Ph", "C6H10BN"]])("a group label (%s) on the acceptor or on the donor", async (label, formula) => {
    const group = (id: string) => atom(id, label, { labelLiteral: true });
    await expectNoRefusal(drawn([atom("n", "N"), atom("b", "B"), group("r")], ["b-r"], [["n-b", ARROW]]), formula);
    await expectNoRefusal(drawn([atom("n", "N"), atom("b", "B"), group("r")], ["n-r"], [["n-b", ARROW]]), formula);
  });

  it.each(["R", "Foo", "*", "Ar"])("a placeholder label (%s)", async (label) => {
    const document = drawn([atom("n", "N"), atom("b", "B"), atom("r", label, { labelLiteral: true })], ["b-r"], [["n-b", ARROW]]);
    const molecule = getSelectedMolecule(document)!;
    const run = await analyzeStructure({ runId: "placeholder", startedAt: "2026-12-24T00:00:00.000Z", format: "molfile-v3000",
      value: analysisFacingStructure(molecule).structure, methodIds: ["rdkit.composition"] });
    expect(formulaOf(run)).toBe("H5BN[1*]");
    expect(dativeFormulaDisagreement(molecule, formulaOf(run))).toBeUndefined();
  });

  it("a drawing with no dative bond is never compared", async () => {
    const plain = getSelectedMolecule(drawn([atom("n", "N"), atom("b", "B")], ["n-b"], []))!;
    expect(dativeFormulaDisagreement(plain, "C99H99")).toBeUndefined();
  });

  it("a formula the engine did not give, or wrote another way", async () => {
    const borane = getSelectedMolecule(drawn([atom("n", "N"), atom("b", "B")], [], [["n-b", ARROW]]))!;
    expect(borane.chemistry?.formula).toBe("BH6N");
    for (const missing of [undefined, null, ""]) expect(dativeFormulaDisagreement(borane, missing)).toBeUndefined();
    // Order, a charge suffix, an isotope mark, and D or T for H are other ways to write the same atoms.
    for (const written of ["BH6N", "H6BN", "NH6B", "BH6N+", "BH6N2+", "BH6N-", "BH6N(+)", "H6N[11B]", "[11B]H6N", "BH3D3N", "BH3T3N", "BH5DN"]) {
      expect(dativeFormulaDisagreement(borane, written), written).toBeUndefined();
    }
    // Other atoms are a difference: a missing hydrogen, one too many, another element.
    for (const other of ["BH5N", "BH7N", "BH6N2", "H6N", "CH6N"]) {
      expect(dativeFormulaDisagreement(borane, other), other).toBe(`The drawing is BH6N, but the chemistry engine counted ${other}. No values are given.`);
    }
    // Heavy hydrogen in the drawing is hydrogen too.
    const deuterated = getSelectedMolecule(drawn([atom("h", "D"), atom("b", "B")], [], [["h-b", ARROW]]))!;
    for (const written of ["H3DB", "BH4", "BH3T", "DH3B"]) expect(dativeFormulaDisagreement(deuterated, written), written).toBeUndefined();
    expect(dativeFormulaDisagreement(deuterated, "BH5")).toEqual(expect.stringContaining("The drawing is"));
  });
});

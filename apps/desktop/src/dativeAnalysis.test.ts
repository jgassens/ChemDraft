import { beforeAll, describe, expect, it } from "vitest";
import { buildAnalysisReport, buildInspectorModel, type AnalysisRun } from "@chemdraft/analysis-core";
import {
  applyPatch, createEmptyDocument, elementSymbols, isMetalSymbol,
  type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  analyzeStructure, compositionFromRdkitJson, ensureRdkit, rdkitAnalysisContracts, type AnalyzeStructureRequest, type RdkitJson
} from "@chemdraft/rdkit-adapter";
import { createRdkitAdapter } from "@chemdraft/rdkit-adapter/adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import {
  analysisFacingStructure, applyAnalysisToSelectedMolecule, applyClipboardPastePayload, commitNativeAtomLabelTarget, dativeFormulaDisagreement, getSelectedMolecule,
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

/** The same atoms in two formulas: their order, isotope marks and D or T for H do not count. */
function sameAtoms(one: string, other: string): boolean {
  const tally = (formula: string) => {
    const atoms = new Map<string, number>();
    for (const [, marked, plain, count] of formula.matchAll(/(?:\[\d*([A-Z][a-z]?)\]|([A-Z][a-z]?))(\d*)/g)) {
      const symbol = marked ?? plain!, key = /^[DT]$/.test(symbol) ? "H" : symbol;
      atoms.set(key, (atoms.get(key) ?? 0) + Number(count || 1));
    }
    return [...atoms].sort().join();
  };
  return tally(one) === tally(other);
}

/**
 * What each reading of a drawing comes to, and that neither gives a wrong value. The engine's formula is the drawing's,
 * or the app refuses it with a sentence that names both formulas, or the engine gave none. Validate and the Molecular
 * Inspector read the same molfile, and each is compared with the drawing the way the app compares it.
 */
type Outcome = "drawn" | "refused" | "none";
async function outcomes(document: ChemDraftDocument): Promise<{ inspector: Outcome; validate: Outcome }> {
  const { molecule, run } = await inspect(document);
  const drawnFormula = molecule.chemistry!.formula!;
  const judge = (engine: string | null | undefined): Outcome => {
    if (!engine) return "none";
    const refusal = dativeFormulaDisagreement(molecule, engine);
    if (refusal) {
      expect(refusal).toBe(`The drawing is ${drawnFormula}, but the chemistry engine counted ${engine}. No values are given.`);
      expect(sameAtoms(engine, drawnFormula), `${drawnFormula} refused against ${engine}`).toBe(false);
      return "refused";
    }
    expect(sameAtoms(engine, drawnFormula), `${drawnFormula} shown as ${engine}`).toBe(true);
    return "drawn";
  };
  const composition = run.results.find((result) => result.kind === "composition");
  const validated = await createRdkitAdapter().analyzeStructure(validationFacingStructure(molecule)).then((result) => result.properties.formula, () => undefined);
  return { inspector: judge(composition?.kind === "composition" ? composition.formula : undefined), validate: judge(validated) };
}
const both = (outcome: Outcome) => ({ inspector: outcome, validate: outcome });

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

  const aromatic: Looks = { order: "aromatic" };
  const aromaticPyrrole = (metal: string, ligands: string[], arrow: string) => drawn(
    [atom("n", "N"), ...[1, 2, 3, 4].map((index) => atom(`c${index}`, "C")), atom("m", metal), ...ligands.map((ligand, index) => atom(`x${index}`, ligand))],
    ligands.map((_ligand, index) => `m-x${index}`), [[arrow, ARROW], ...["n-c1", "c1-c2", "c2-c3", "c3-c4", "c4-n"].map((pair): [string, Looks] => [pair, aromatic])]);
  /** A thiol, a selenol and a pyrrole nitrogen written two ways, each bound to the metal with the arrow either way. */
  const donors = (metal: string, ligands: string[]): [string, (arrow: string) => ChemDraftDocument, string][] => [
    ["a thiol", (arrow) => thiolate("S", metal, ligands, arrow), "s"], ["a selenol", (arrow) => thiolate("Se", metal, ligands, arrow), "s"],
    ["a pyrrole nitrogen", (arrow) => pyrrole(metal, ligands, arrow), "n"], ["an aromatic pyrrole nitrogen", (arrow) => aromaticPyrrole(metal, ligands, arrow), "n"]
  ];

  // The module hands these back: the engine reads each as it is written. The drawing takes a hydrogen off the donor and
  // the engine does not, so from the donor the engine's formula has one too many and the app refuses it with both
  // formulas; to the donor there is nothing to disagree about; and where the engine cannot read the structure at all
  // (aluminum is given a dative bond beside three chlorides) it gives none.
  it.each([["Au", [], "refused"], ["Pd", [], "refused"], ["Zn", [], "refused"], ["Al", ["Cl", "Cl", "Cl"], "none"]] as [string, string[], Outcome][])(
    "a thiol, a selenol and a pyrrole nitrogen with %s are never given a wrong value", async (metal, ligands, fromDonor) => {
      for (const [name, build, donor] of donors(metal, ligands)) {
        expect(await outcomes(build(`${donor}-m`)), `${name} to ${metal}`).toEqual(both(fromDonor));
        expect(await outcomes(build(`m-${donor}`)), `${name} from ${metal}`).toEqual(both("drawn"));
      }
    });

  it.each(["Ag", "Cu", "Hg", "Mg", "Tl"])("a thiol, a selenol and a pyrrole nitrogen with %s are never given a wrong value either", async (metal) => {
    for (const ligands of [[], ["Cl", "Cl"]]) for (const [, build, donor] of donors(metal, ligands)) {
      await outcomes(build(`${donor}-m`));
      await outcomes(build(`m-${donor}`));
    }
  });

  it("methyl thiolate from gold chloride gives the drawn formula and mass in both readings", async () => {
    const methylThiolate = (arrow: string) => drawn([atom("c", "C"), atom("s", "S"), atom("au", "Au"), atom("cl", "Cl")], ["c-s", "au-cl"], [[arrow, ARROW]]);
    const { molecule, run, validation } = await read(methylThiolate("au-s"));
    expect(molecule.chemistry?.formula).toBe("CH3AuClS");
    expect(validation.properties).toMatchObject({ formula: "CH3AuClS", totalCharge: 0 });
    expect(validation.properties.averageMass).toBeCloseTo(279.52, 2);
    expect(run.results.find((result) => result.id === "rdkit.composition")).toMatchObject({ status: "ok", formula: "CH3AuClS" });
    expect(run.results.find((result) => result.id === "rdkit.average-mass")).toMatchObject({ status: "ok", value: expect.closeTo(279.52, 2) as number });
    expect(await outcomes(methylThiolate("au-s"))).toEqual(both("drawn"));
    // With the arrow the other way the engine counts a hydrogen the drawing takes off the sulfur.
    expect(await outcomes(methylThiolate("s-au"))).toEqual(both("refused"));
  });

  it("a count the donor states stands, and a donor to a nonmetal keeps its hydrogen", async () => {
    const stated = drawn([atom("c", "C"), atom("s", "S", { hydrogenCount: 1 }), atom("m", "Al"), atom("x", "Cl"), atom("y", "Cl"), atom("z", "Cl")],
      ["c-s", "m-x", "m-y", "m-z"], [["s-m", ARROW]]);
    await expectDrawnNumbers(stated, "CH4AlCl3S");
    await expectDrawnNumbers(thiolate("S", "B", []), "CH7BS");
  });

  it.each(["Au", "Pd", "Zn"])("a donor that loses no hydrogen to %s in the drawing keeps its values", async (metal) => {
    const bondedTo = (atoms: MoleculeAtom[], bonds: string[], donor: string) =>
      [`${donor}-m`, `m-${donor}`].map((arrow) => drawn([...atoms, atom("m", metal)], bonds, [[arrow, ARROW]]));
    const c = (id: string) => atom(id, "C");
    for (const [toMetal, fromMetal] of [
      bondedTo([atom("s", "S"), c("a"), c("b")], ["s-a", "s-b"], "s"), bondedTo([atom("s", "S")], [], "s"),
      bondedTo([atom("s", "S", { hydrogenCount: 1 }), c("a")], ["s-a"], "s"),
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
      expect(await outcomes(toMetal!)).toEqual(both("drawn"));
      expect(await outcomes(fromMetal!)).toEqual(both("drawn"));
    }
  });

  // A charged thiolate is handed back as well. Gold given to it the engine reads as written, with a hydrogen the sulfur's
  // charge makes room for, so the app refuses that one and shows the drawing's formula for the other.
  it("a thiolate that is charged is never given a wrong value", async () => {
    const thiolateAnion = (arrow: string) => drawn([atom("s", "S", { formalCharge: -1 }), atom("c", "C"), atom("m", "Au")], ["s-c"], [[arrow, ARROW]]);
    expect(await outcomes(thiolateAnion("s-m"))).toEqual(both("drawn"));
    expect(await outcomes(thiolateAnion("m-s"))).toEqual(both("refused"));
  });

  it("a thione, whose sulfur the drawing keeps a hydrogen off, is read as written from the metal too", async () => {
    const thione = (arrow: string) => drawn([atom("s", "S"), atom("c", "C"), atom("m", "Au")], ["s=c"], [[arrow, ARROW]]);
    expect(await outcomes(thione("s-m"))).toEqual(both("drawn"));
    expect(await outcomes(thione("m-s"))).toEqual(both("refused"));
  });

  it("a drawn hydrogen bonded to a metal is read as written, and the app refuses what the drawing does not count", async () => {
    expect(await outcomes(drawn([atom("h", "H"), atom("m", "Au")], [], [["h-m", ARROW]]))).toEqual(both("refused"));
    expect(await outcomes(drawn([atom("m", "Zn"), atom("h", "D")], [], [["h-m", ARROW]]))).toEqual(both("refused"));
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

  it("a radical dot is read as written, and the app refuses the formula where the engine's hydrogens differ", async () => {
    for (const document of [drawn([atom("n", "N"), atom("b", "B", { markRadicals: 1 })], [], [["n-b", ARROW]]),
      drawn([atom("n", "N", { markRadicals: 1 }), atom("b", "B")], [], [["n-b", ARROW]]),
      drawn([atom("n", "N"), atom("b", "B"), atom("c", "C", { markRadicals: 1 })], [], [["n-b", ARROW]])]) {
      const { run } = await inspect(document);
      expect(run.warnings.map(({ code }) => code)).toEqual([]);
      expect(await outcomes(document)).toEqual(both("refused"));
    }
  });
});

// A typed label counts as the atoms it stands for, not the element with the same letters (Pr, Ac).
it.each([
  ["N(Pr)3->BH3", "C9H24BN", ["N", "B", "Pr", "Pr", "Pr"], [[9, 1, 2], [1, 1, 3], [1, 1, 4], [1, 1, 5]]],
  ["(P(Pr)3)2->PtCl2", "C18H42Cl2P2Pt", ["Pt", "Cl", "Cl", "P", "Pr", "Pr", "Pr", "P", "Pr", "Pr", "Pr"],
    [[1, 1, 2], [1, 1, 3], [9, 4, 1], [1, 4, 5], [1, 4, 6], [1, 4, 7], [9, 8, 1], [1, 8, 9], [1, 8, 10], [1, 8, 11]]],
  ["AcNH-CH2CH2-NH2->BH3", "C4H13BN2O", ["N", "B", "C", "C", "N", "Ac"],
    [[9, 1, 2], [1, 1, 3], [1, 3, 4], [1, 4, 5], [1, 5, 6]]]
])("typed groups in %s retain their formula", async (_name, formula, atoms, bonds) => {
  const labels = atoms.map((a, i) => [i, a] as const).filter(([, a]) => a === "Pr" || a === "Ac");
  const lines = ["BEGIN CTAB", `COUNTS ${atoms.length} ${bonds.length} 0 0 0`, "BEGIN ATOM",
    ...atoms.map((a, i) => `${i + 1} ${a === "Pr" || a === "Ac" ? "C" : a} ${(1.56 * Math.cos(i * 2.4) * Math.sqrt(i + 1)).toFixed(3)} ${(1.56 * Math.sin(i * 2.4) * Math.sqrt(i + 1)).toFixed(3)} 0 0`),
    "END ATOM", "BEGIN BOND", ...bonds.map((b, i) => `${i + 1} ${b.join(" ")}`), "END BOND", "END CTAB"];
  const text = ["", "  test", "", "  0  0  0     0  0            999 V3000", ...lines.map((line) => `M  V30 ${line}`), "M  END", ""].join("\n");
  let document = applyClipboardPastePayload(createEmptyDocument(), { kind: "molfile", text, format: "molfile-v3000", warnings: [] }, { x: 300, y: 300 }).document;
  const initial = getSelectedMolecule(document)!;
  for (const [index, label] of labels) {
    const result = commitNativeAtomLabelTarget(document, { objectId: initial.id, kind: "atom", atomId: initial.atoms[index]!.id, distanceToPointer: 0 }, label, { literal: true, replaceElement: true });
    expect(result.refusal).toBeUndefined();
    document = result.document;
  }
  const { molecule, run, validation } = await read(document);
  expect(molecule.atoms.filter((a) => a.labelLiteral).map((a) => a.element)).toEqual(labels.map(([, label]) => label));
  const composition = run.results.find((result) => result.kind === "composition");
  const analysisFormula = composition?.kind === "composition" ? composition.formula : undefined;
  for (const actual of [analysisFormula, validation.properties.formula]) {
    expect(actual).toBe(formula);
    expect(dativeFormulaDisagreement(molecule, actual)).toBeUndefined();
  }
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
// carbons), or its charge for a bare ion. Tin only as tin(IV): its ordinary bond orders and charge add up to four.
const LEFT_OUT: Record<string, string[]> = {
  Be: ["Cl Cl", "Me Me", "2+"], Al: ["Cl Cl Cl", "Me Me Me", "3+"], Ga: ["Cl Cl Cl", "Me Me Me", "3+"],
  In: ["Cl Cl Cl", "Me Me Me", "3+"], Sn: ["Cl Cl Cl Cl", "Me Me Cl Cl"]
};
// Metals the module hands back, because the engine's own count of their bonds is as good as the drawing's: the
// engine reads each dative bond to one of them as written. Tin(II) is the same: tin as an acceptor that is not tin(IV).
const HANDED_BACK_METALS: Record<string, string[]> = {
  Pb: ["Cl Cl", "Me Me Me Cl", "2+"], Bi: ["Cl Cl Cl", "Me Me Me", "3+"], Cs: ["Cl", "1+"], Ba: ["Cl Cl", "2+"],
  Po: ["Cl Cl", "Cl Cl Cl Cl"], Fr: ["Cl", "1+"]
};
const TIN_BELOW_FOUR = ["Cl Cl", "Me Me", "2+"];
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
    const handedBack = Object.keys(HANDED_BACK_METALS);
    expect(Object.keys(LEFT_OUT).filter((metal) => kept.has(metal) || handedBack.includes(metal))).toEqual([]);
    expect(handedBack.filter((metal) => kept.has(metal))).toEqual([]);
    expect([...kept, ...Object.keys(LEFT_OUT), ...handedBack].sort()).toEqual(elementSymbols.filter(isMetalSymbol).sort());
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

  // The engine reads a dative bond to these as written, so what it counts is its own; the app refuses it where it is not
  // the drawing's, and shows it where it is. Nothing is left out, so no warning says so.
  const ownReading = async (metal: string, acceptors: readonly string[]) => {
    for (const entry of await sweep(metal, acceptors)) {
      expect(entry.analyzed, entry.name).toBe(entry.bondKept === "unreadable" ? undefined : entry.bondKept);
      expect(entry.leftOut, entry.name).toBe(false);
      expect(entry.refused === undefined, entry.name).toBe(entry.analyzed === undefined || entry.analyzed === entry.drawn);
    }
  };
  it.each(Object.entries(HANDED_BACK_METALS))("%s: the engine's own reading, refused where it is not the drawing's", async (metal, acceptors) => {
    await ownReading(metal, acceptors);
  }, 20_000);
  it("tin(II) is read the same way, and tin(IV) is not", async () => {
    await ownReading("Sn", TIN_BELOW_FOUR);
    for (const entry of await sweep("Sn", LEFT_OUT.Sn!)) expect(entry.leftOut, entry.name).toBe(true);
  }, 20_000);

  // The engine gives a metal(I) hydrogens of its own, which the drawing does not. With the bond kept it was
  // right with two donors by coincidence, and wrong with one.
  it.each(["In", "Ga"])("%s(I) chloride has the drawn formula", async (metal) => {
    for (const entry of await sweep(metal, ["Cl", "Me Me"])) {
      expect(entry.analyzed, entry.name).toBe(entry.drawn);
      expect(entry.leftOut, entry.name).toBe(true);
      expect(entry.refused, entry.name).toBeUndefined();
    }
  });

  // The module counts nothing on the atoms beside the bond: the engine gives each its own hydrogens. This lists where that
  // is not the drawing's (tin, which the engine reads as tin(II) while the drawing gives it four bonds' worth), and the app
  // refuses each; the noble gases the engine cannot read with a bond to carbon.
  it("gives every element beside a left-out bond the engine's hydrogens, and the app refuses those the drawing counts otherwise", async () => {
    const differ: string[] = [], without: string[] = [];
    for (const element of elementSymbols) for (const ligands of [0, 1]) {
      const { molecule, run } = await inspect(drawn([atom("n", "N"), atom("b", "B"), atom("e", element), atom("c", "C")],
        ligands ? ["e-c"] : [], [["n-b", ARROW]]));
      const composition = run.results.find((result) => result.kind === "composition");
      const formula = composition?.kind === "composition" ? composition.formula : null;
      if (!formula) without.push(`${element} ${ligands}`);
      else if (formula !== molecule.chemistry!.formula) {
        differ.push(`${element} ${ligands}: ${formula}, drawn ${molecule.chemistry!.formula}`);
        expect(dativeFormulaDisagreement(molecule, formula), element).toBe(
          `The drawing is ${molecule.chemistry!.formula}, but the chemistry engine counted ${formula}. No values are given.`);
      }
    }
    expect(differ).toEqual(["Sn 0: CH12BNSn, drawn CH14BNSn", "Sn 1: CH10BNSn, drawn CH12BNSn"]);
    expect(without).toEqual(["He 1", "Ne 1", "Ar 1", "Kr 1", "Rn 1"]);
  }, 20_000);

  // The drawing counts tin(II) as tin(IV) and gives SnCl2 two hydrogens, which the engine does not, so the app refuses the
  // engine's formula in both readings.
  it("tin(II) is read as written, and the app refuses what the drawing counts otherwise", async () => {
    for (const [acceptor, donors] of [["Cl Cl", 1], ["Cl Cl", 2], ["Me Me", 1], ["2+", 1]] as const) {
      expect(await outcomes(complex("Sn", acceptor, "NH3", donors)), `${donors} NH3 to Sn (${acceptor})`).toEqual(both("refused"));
    }
  });
});

// The drawing's formula and the engine's, compared where the drawing holds a dative bond. Measured: a charged atom
// that the drawing and the engine give hydrogens differently (germanium and tellurium ions, tin(2+) with one bond,
// a three-bonded selenide or an iodide), whichever way the bond is read, so the engine's formula is not the drawing's.
describe("where the engine's formula is not the drawing's", () => {
  const sentence = (drawnFormula: string, engineFormula: string) =>
    `The drawing is ${drawnFormula}, but the chemistry engine counted ${engineFormula}. No values are given.`;
  const ion = (element: string, charge: number, ligands: number) => drawn(
    [atom("n", "N"), atom("m", element, { formalCharge: charge }), ...Array.from({ length: ligands }, (_, index) => atom(`x${index}`, "C"))],
    Array.from({ length: ligands }, (_, index) => `m-x${index}`), [["n-m", ARROW]]);

  it.each([
    ["germanium(2+)", ion("Ge", 2, 0), "GeH5N", "GeH3N"], ["tellurium(2+)", ion("Te", 2, 0), "H7NTe", "H5NTe"],
    ["methyltin(2+)", ion("Sn", 2, 1), "CH7NSn", "CH6NSn"], ["methyl iodide(1-)", ion("I", -1, 1), "CH6IN", "CH7IN"],
    ["dimethyl selenide(1-)", ion("Se", -1, 2), "C2H9NSe", "C2H10NSe"], ["dimethyl iodine", ion("I", 0, 2), "C2H9IN", "C2H10IN"]
  ])("%s: both readings give the engine's formula, and it is refused", async (_name, document, drawnFormula, engineFormula) => {
    const { molecule, run, validation } = await read(document);
    expect(molecule.chemistry?.formula).toBe(drawnFormula);
    expect(run.results.find((result) => result.id === "rdkit.composition")).toMatchObject({ status: "ok", formula: engineFormula });
    expect(validation.properties.formula).toBe(engineFormula);
    expect(dativeFormulaDisagreement(molecule, engineFormula)).toBe(sentence(drawnFormula, engineFormula));
  });

  it("dimethyl sulfide(1-): the drawing counts the H the engine counts on S, so the formula is kept", async () => {
    const { molecule, run } = await read(ion("S", -1, 2));
    expect(molecule.chemistry?.formula).toBe("C2H10NS");
    expect(run.results.find((result) => result.id === "rdkit.composition")).toMatchObject({ status: "ok", formula: "C2H10NS" });
    expect(dativeFormulaDisagreement(molecule, "C2H10NS")).toBeUndefined();
  });

  // A placeholder atom (R, a label the engine cannot spell, a star) is left out of the engine's formula and out of the
  // drawing's, and the known atoms around it are compared: R on a germanium(2+) amine is a real disagreement.
  it("a placeholder on the drawing is left out of both formulas, and the atoms around it are compared", async () => {
    const withLabel = (label: string, element = "Ge", charge = 2) => getSelectedMolecule(drawn(
      [atom("n", "N"), atom("m", element, { formalCharge: charge }), atom("r", label, { labelLiteral: true })], ["n-r"], [["n-m", ARROW]]))!;
    const engineFormula = async (molecule: MoleculeObject) => {
      const run = await analyzeStructure({ runId: "placeholder", startedAt: "2026-12-24T00:00:00.000Z", format: "molfile-v3000",
        value: analysisFacingStructure(molecule).structure, methodIds: ["rdkit.composition"] });
      const formula = run.results.find((result) => result.kind === "composition");
      if (formula?.kind !== "composition" || !formula.formula) throw new Error("no formula");
      return formula.formula;
    };
    for (const label of ["R", "Foo", "*", "Ar"]) {
      const molecule = withLabel(label), formula = await engineFormula(molecule);
      expect(formula, label).toBe("H2GeN[1*]");
      expect(dativeFormulaDisagreement(molecule, formula), label).toBe(sentence("GeH4N", "H2GeN[1*]"));
    }
    // An amine with R on it bonded to BH3, and R on a carbon elsewhere, keep their values.
    const amine = getSelectedMolecule(drawn([atom("n", "N"), atom("b", "B"), atom("r", "R", { labelLiteral: true })], ["n-r"], [["n-b", ARROW]]))!;
    expect(dativeFormulaDisagreement(amine, await engineFormula(amine))).toBeUndefined();
    const elsewhere = getSelectedMolecule(drawn([atom("n", "N"), atom("b", "B"), atom("c", "C"), atom("r", "R", { labelLiteral: true })],
      ["c-r"], [["n-b", ARROW]]))!;
    expect(dativeFormulaDisagreement(elsewhere, await engineFormula(elsewhere))).toBeUndefined();
  });

  // Where the engine's placeholders are not the drawing's, the two formulas are not of the same atoms, so nothing is shown.
  it("is refused where the engine counted another number of placeholders than the drawing has", async () => {
    const molecule = getSelectedMolecule(drawn([atom("n", "N"), atom("m", "Ge", { formalCharge: 2 }), atom("r", "R", { labelLiteral: true })],
      ["n-r"], [["n-m", ARROW]]))!;
    expect(dativeFormulaDisagreement(molecule, "H2GeN[1*]")).toBe(sentence("GeH4N", "H2GeN[1*]"));
    for (const other of ["H2GeN[1*]2", "H2GeN", "GeH4N"]) expect(dativeFormulaDisagreement(molecule, other), other).toBe(sentence("GeH4N", other));
  });

  const R = (id: string, label = "R") => atom(id, label, { labelLiteral: true });
  const AROMATIC: Looks = { order: "aromatic" };
  it("a placeholder the drawing counts, or one label that is a placeholder here and an element there, is refused in both readings", async () => {
    // CH2 typed on a ring of type-4 bonds, which leaves the ring no Kekulé form: the engine is sent a placeholder for it.
    const ring = drawn([R("c0", "CH2"), ...[1, 2, 3, 4, 5].map((index) => atom(`c${index}`, "C")), atom("n", "N"), atom("b", "B")], ["c1-n"],
      [["n-b", ARROW], ...[0, 1, 2, 3, 4, 5].map((index): [string, Looks] => [`c${index}-c${(index + 1) % 6}`, AROMATIC])]);
    // Aryl on the nitrogen and an argon atom beside it, both labeled "Ar".
    const argon = drawn([atom("n", "N"), atom("m", "Ge", { formalCharge: 2 }), R("r", "Ar"), atom("x", "Ar")], ["n-r"], [["n-m", ARROW]]);
    for (const [document, drawnFormula, engineFormula] of [[ring, "C6H16BN", "C5H9BN[1*]"], [argon, "ArGeH4N", "H2ArGeN[1*]"]] as const) {
      const { molecule, run, validation } = await read(document);
      expect(molecule.chemistry?.formula).toBe(drawnFormula);
      expect(run.results.find((result) => result.id === "rdkit.composition")).toMatchObject({ status: "ok", formula: engineFormula });
      expect(validation.properties.formula).toBe(engineFormula);
      expect(dativeFormulaDisagreement(molecule, engineFormula)).toBe(sentence(drawnFormula, engineFormula));
      expect(await outcomes(document)).toEqual(both("refused"));
    }
    // The elements agree by accident, but the engine's are not those of the atoms the drawing counts.
    expect(dativeFormulaDisagreement(getSelectedMolecule(ring)!, "C6H16BN[1*]")).toBe(sentence("C6H16BN", "C6H16BN[1*]"));
  });

  it("placeholders both sides hold, expanded groups, D and T keep their values, and R-NH to germanium(2+) does not", async () => {
    const onNitrogen = (label: string, metal = atom("b", "B")) => drawn([atom("n", "N"), metal, R("r", label)], ["n-r"], [["n-b", ARROW]]);
    for (const label of ["R", "R1", "R2", "Ar", "*", "Foo", "Ph", "OMe", "CH3", "D", "T"]) expect(await outcomes(onNitrogen(label)), label).toEqual(both("drawn"));
    // Aryl on the nitrogen beside argon, with a bond the two count alike.
    expect(await outcomes(drawn([atom("n", "N"), atom("b", "B"), R("r", "Ar"), atom("x", "Ar")], ["n-r"], [["n-b", ARROW]]))).toEqual(both("drawn"));
    expect(await outcomes(onNitrogen("R", atom("b", "Ge", { formalCharge: 2 })))).toEqual(both("refused"));
  });

  it("a thiol to gold beside ammonia borane: only the bond to boron is left out, and the app refuses the thiol's hydrogen", async () => {
    const document = drawn([atom("n", "N"), atom("b", "B"), atom("c", "C"), atom("s", "S"), atom("au", "Au"), atom("cl", "Cl")], ["c-s", "au-cl"],
      [["n-b", ARROW], ["s-au", ARROW]]);
    const { molecule, run } = await inspect(document);
    expect(run.results.find((result) => result.id === "rdkit.composition")).toMatchObject({ status: "ok", formula: "CH10AuBClNS" });
    expect(dativeFormulaDisagreement(molecule, "CH10AuBClNS")).toBe(sentence("CH9AuBClNS", "CH10AuBClNS"));
    expect(await outcomes(document)).toEqual(both("refused"));
  });
});

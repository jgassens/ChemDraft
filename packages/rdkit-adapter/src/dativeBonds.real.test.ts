/**
 * A dative bond to a nonmetal (or to a metal the engine miscounts) is left out of what the engine
 * reads, the run says so, and only the methods that read nothing but the atoms still answer. Every other
 * input is read as it was written, exactly as if the module did not exist: those tests compare a run with
 * the module on against one with it switched off.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  AnalysisRunSchema,
  MethodRegistry,
  buildAnalysisReport,
  buildInspectorModel,
  identityAtomMapping,
  propertyCorpus,
  renderReportMarkdown,
  renderReportText,
  statusHasValue,
  type AnalysisRun
} from "@chemdraft/analysis-core";

import { RdkitAnalysisIncompleteError, createRdkitAdapter } from "./adapter";
import { analyzeStructureDetailed, rdkitAnalysisContracts, type AnalyzeStructureRequest } from "./analysis";
import { compositionFromRdkitJson, type RdkitJson } from "./composition";
import { ensureRdkit, resetRdkitForTesting, type RdkitJsMol } from "./conformer";
import { DATIVE_BOND_LEFT_OUT_CODE, DATIVE_BOND_UNSUPPORTED_CODE, MISCOUNTED_DATIVE_BOND_MESSAGE, acceptorElementIsMiscounted, engineInput, isRadicalWithLeftOutBond } from "./dativeBonds";
import { rdkitEngineInstanceKey } from "./engineGuard";
import { installRealRdkitModuleLoader } from "./testing";

/** While `off` is set, the module hands every input back as it came in: the run as if the module did not exist. */
const moduleSwitch = vi.hoisted(() => ({ off: false }));
vi.mock("./dativeBonds", async (importOriginal) => {
  const original = await importOriginal<typeof import("./dativeBonds")>();
  const engineInput: typeof original.engineInput = (value, ...rest) => moduleSwitch.off
    ? { value, leftOut: [], bonds: { ends: [] }, agrees: () => true } : original.engineInput(value, ...rest);
  return { ...original, engineInput };
});

beforeAll(() => installRealRdkitModuleLoader());
afterAll(() => resetRdkitForTesting());

const ATOMS_ONLY = [
  "isospec.isotope-envelope", "rdkit.average-mass", "rdkit.composition", "rdkit.heavy-atom-count",
  "rdkit.heteroatom-count", "rdkit.monoisotopic-mass", "rdkit.mz.M+2H", "rdkit.mz.M+Cl", "rdkit.mz.M+H",
  "rdkit.mz.M+HCOO", "rdkit.mz.M+K", "rdkit.mz.M+NH4", "rdkit.mz.M+Na", "rdkit.mz.M-2H", "rdkit.mz.M-H"
];

function v3000(atoms: readonly string[], bonds: readonly string[], extra: readonly string[] = []): string {
  return ["", "  test", "", "  0  0  0  0  0  0  0  0  0  0999 V3000", "M  V30 BEGIN CTAB",
    `M  V30 COUNTS ${atoms.length} ${bonds.length} 0 0 0`, "M  V30 BEGIN ATOM",
    ...atoms.map((atom, index) => {
      const [symbol, ...rest] = atom.split(" ");
      return `M  V30 ${index + 1} ${symbol} ${index} ${index % 2} 0 0${rest.length ? ` ${rest.join(" ")}` : ""}`;
    }),
    "M  V30 END ATOM", "M  V30 BEGIN BOND", ...bonds.map((bond, index) => `M  V30 ${index + 1} ${bond}`),
    "M  V30 END BOND", ...extra, "M  V30 END CTAB", "M  END", ""].join("\n");
}

/** `hydrogens` and `valence` are the second atom's CTfile fields. */
const v2000 = (from: string, to: string, bondType: string, extra: readonly string[] = [], valence = 0, hydrogens = 0): string => [
  "", "  test", "", "  2  1  0  0  0  0  0  0  0  0999 V2000",
  `    0.0000    0.0000    0.0000 ${from.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`,
  `    1.0000    0.0000    0.0000 ${to.padEnd(3)} 0  0  0${String(hydrogens).padStart(3)}  0${String(valence).padStart(3)}  0  0  0  0  0  0`,
  `  1  2${bondType.padStart(3)}  0`, ...extra, "M  END", ""].join("\n");

const AMMONIA_BORANE = v3000(["N", "B"], ["9 1 2"]);

const detailed = (value: string, options: Partial<AnalyzeStructureRequest> = {}) => analyzeStructureDetailed({
  format: value.includes("V3000") ? "molfile-v3000" : value.includes("V2000") ? "molfile-v2000" : "smiles",
  value, runId: "dative", startedAt: "2026-12-22T12:00:00.000Z", ...options
});
const analyze = async (value: string, options: Partial<AnalyzeStructureRequest> = {}) => (await detailed(value, options)).run;

function composition(run: AnalysisRun) {
  const found = run.results.find((result) => result.id === "rdkit.composition");
  if (found?.kind !== "composition") throw new Error("no composition");
  return found;
}
function number(run: AnalysisRun, id: string): number | null {
  const found = run.results.find((result) => result.id === id);
  if (found?.kind !== "scalar") throw new Error(`no scalar ${id}`);
  return found.value;
}

/** What the engine is given for `value`, read the ordinary way first, as the run does. */
async function settle(value: string) {
  const engine = await ensureRdkit(), mol = engine.get_mol(value);
  try {
    const input = engineInput(value, engine, mol ? JSON.parse(mol.get_json!()) as RdkitJson : undefined);
    if (typeof input === "string") throw new Error(input);
    return input;
  } finally {
    mol?.delete();
  }
}

/** The run declines every method with this one reason, and Validate says neither valid nor invalid. */
async function expectDeclined(value: string, reason: string) {
  const run = await analyze(value);
  expect(run.warnings, value).toEqual([expect.objectContaining({ code: DATIVE_BOND_UNSUPPORTED_CODE, message: reason })]);
  expect(run.results.length, value).toBeGreaterThan(50);
  for (const result of run.results) {
    expect(statusHasValue(result.status), result.id).toBe(false);
    expect(result.applicability.reasons, result.id).toEqual([reason]);
  }
  expect(composition(run).radicalElectronCount, value).toBeNull();
  AnalysisRunSchema.parse(run);
  const format = value.includes("V3000") ? "molfile-v3000" : value.includes("V2000") ? "molfile-v2000" : "smiles";
  const refusal = await createRdkitAdapter().analyzeStructure({ format, value }).then(() => undefined, (error: unknown) => error);
  expect(refusal, value).toBeInstanceOf(RdkitAnalysisIncompleteError);
  expect(refusal, value).toMatchObject({ message: reason, sizeRefusal: false });
}

/** Counts the engine's molecules while `work` runs: every parse, with its options, every call on a molecule, and every delete. */
async function countingHandles<T>(work: () => Promise<T>, parseFails: (details?: string) => boolean = () => false) {
  const engine = await ensureRdkit(), parse = engine.get_mol.bind(engine);
  const parses: [string, string?][] = [], deletes: number[] = [], calls: string[] = [];
  const spy = vi.spyOn(engine, "get_mol").mockImplementation(((...args: [string, string?]) => {
    parses.push(args);
    const mol = parseFails(args[1]) ? null : (parse as (...args: [string, string?]) => RdkitJsMol | null)(...args);
    if (!mol) return null;
    const handle = deletes.push(0) - 1;
    return new Proxy(mol, { get: (target, key) => {
      const member: unknown = Reflect.get(target, key);
      if (typeof member !== "function") return member;
      return (...args: unknown[]): unknown => {
        if (key === "delete") deletes[handle]! += 1;
        else calls.push(String(key));
        return Reflect.apply(member, target, args);
      };
    } });
  }) as typeof engine.get_mol);
  try {
    return { result: await work(), parses, deletes, calls };
  } finally {
    spy.mockRestore();
  }
}

/** `work` with the module switched off. */
async function withModuleOff<T>(work: () => Promise<T>): Promise<T> {
  moduleSwitch.off = true;
  try {
    return await work();
  } finally {
    moduleSwitch.off = false;
  }
}

const formatOf = (value: string): AnalyzeStructureRequest["format"] =>
  value.includes("V3000") ? "molfile-v3000" : value.includes("V2000") ? "molfile-v2000" : "smiles";

/** SMILES no engine reading accepts, dative bonds or not. Writing one of the last five out is fatal to the engine. */
const NO_VALID_STRUCTURE = ["n->B", "N->B.c", "n->[BH3]", "N->b", "[nH3]->B", "N->B.cc", "N->Bc", "N->B.c1ccccc1cc1ccccc1", "c1ccccc1c.N->B", "n1ccccB<-1",
  "[c]1CCCC1.N->B", "N->B.[n]1CCCC1", "N->B.[c]1=CCCC1", "CN1C=CN(C)[c]1->B", "c1cccc1.N->B", "N->B.c1ccCCC1", "[NH3]->[H]",
  "C[nH]1cccc1.N->B", "[nH]1(=O)cccc1.N->B", "[H][nH]1cccc1.N->B", "[nH]1(F)cccc1.N->B", "[nH]1(C)ccc2ccccc12.N->B"];

/**
 * Inputs the module does not touch: the engine reads each as it is written. A donor that loses a hydrogen to a metal
 * (a thiol, a selenol, a pyrrole nitrogen) comes with each metal, in both directions.
 */
const HANDED_BACK: [name: string, value: string][] = (() => {
  const table: [string, string][] = [];
  const kekule = ["1 1 2", "2 2 3", "1 3 4", "2 4 5", "1 5 1"], aromatic = ["4 1 2", "4 2 3", "4 3 4", "4 4 5", "4 5 1"];
  const donors: [string, string[], string[]][] = [["a thiol", ["S", "C"], ["1 1 2"]], ["a selenol", ["Se", "C"], ["1 1 2"]],
    ["a pyrrole nitrogen, ring bonds 1 and 2", ["N", "C", "C", "C", "C"], kekule], ["a pyrrole nitrogen, ring bonds 4", ["N", "C", "C", "C", "C"], aromatic]];
  const metals: [string, string[]][] = [["Au", []], ["Pd", []], ["Zn", []], ["Al", ["Cl", "Cl", "Cl"]]];
  for (const [donor, atoms, ring] of donors) for (const [metal, ligands] of metals) for (const arrow of ["to", "from"]) {
    const at = atoms.length + 1, bonds = [...ring, ...ligands.map((_ligand, index) => `1 ${at} ${at + 1 + index}`)];
    table.push([`${donor} ${arrow} ${metal}`, v3000([...atoms, metal, ...ligands], [...bonds, arrow === "to" ? `9 1 ${at}` : `9 ${at} 1`])]);
  }
  const ammonia = (acceptor: string, ligands: string[]) => v3000(["N", acceptor, ...ligands],
    ["9 1 2", ...ligands.map((_ligand, index) => `1 2 ${3 + index}`)]);
  table.push(
    ["V2000 ammonia to boron", v2000("N", "B", "9")], ["a V2000 valence", v2000("N", "B", "9", [], 3)], ["the V2000 zero valence", v2000("N", "B", "9", [], 15)],
    ["a zero-padded V2000 type", v2000("N", "B", "09")], ["a V2000 thiol to gold", v2000("S", "Au", "9")],
    ["a V2000 coordinate bond named in an S-group", v2000("N", "B", "8", ["M  STY  1   1 DAT", "M  SAL   1  2   1   2",
      "M  SDT   1 MRV_COORDINATE_BOND_TYPE", "M  SDD   1     0.0000    0.0000    DR    ALL  0       0", "M  SED   1 1"])],
    ["a V2000 radical code", v2000("N", "B", "9", [], 4).replace("N   0  0", "N   0  4")], ["a V2000 M  RAD", v2000("N", "B", "9", ["M  RAD  1   2   2"])],
    ["CXSMILES coordinate bond", "NB |C:0.0|"], ["CXSMILES coordinate bond to BF3", "CCO(CC)B(F)(F)F |C:2.4|"], ["CXSMILES, bond to zinc", "N[Zn+2] |C:0.0|"],
    // Only the structure is looked at: an arrow in the text after it does not switch the rule on.
    ["CXSMILES coordinate bond with an arrow in the name", "NB |C:0.0| N->B"], ["CXSMILES label with an arrow", "NB |$a->b;$|"], ["CXSMILES, none, with an arrow in the name", "NB a->b"],
    ["a CXSMILES radical and an arrow in the name", "N->B |^1:1| a->b"],
    ...NO_VALID_STRUCTURE.map((smiles): [string, string] => [`no valid structure, ${smiles}`, smiles]),
    ["a radical on the acceptor", v3000(["N", "B RAD=2"], ["9 1 2"])], ["RAD=+2", v3000(["N", "B RAD=+2"], ["9 1 2"])],
    ["a radical on the donor", v3000(["N RAD=2", "B"], ["9 1 2"])], ["a radical elsewhere", v3000(["N", "B", "C RAD=2"], ["9 1 2"])],
    ["RAD=1", v3000(["N", "B", "C RAD=1"], ["9 1 2"])], ["RAD=3", v3000(["N", "B", "C RAD=3"], ["9 1 2"])],
    ["a radical with no room for it", v3000(["N", "B RAD=2", "F", "F", "F"], ["9 1 2", "1 2 3", "1 2 4", "1 2 5"])],
    ["a CXSMILES radical on the acceptor", "N->B |^1:1|"], ["a CXSMILES radical elsewhere", "N->B.[CH2] |^1:2|"], ["a CXSMILES radical on the donor", "[NH2]->B |^1:0|"],
    ["tin(II) chloride", ammonia("Sn", ["Cl", "Cl"])], ["tin(2+)", ammonia("Sn CHG=2", [])], ["tin(1+) chloride", ammonia("Sn CHG=1", ["Cl"])],
    ["one chloride on tin", ammonia("Sn", ["Cl"])], ["bare tin", ammonia("Sn", [])], ["a stated valence 3 on tin(II)", ammonia("Sn VAL=3", ["Cl", "Cl"])],
    ["a stated valence 5 on tin(II)", ammonia("Sn VAL=5", ["Cl", "Cl"])], ["a stated valence on tin(1+)", ammonia("Sn CHG=1 VAL=4", ["Cl"])],
    ["tin(II) beside a dative bond to zinc", v3000(["N", "Sn CHG=1", "Cl", "Zn"], ["9 1 4", "1 2 3"])],
    ["tin with three carbons", ammonia("Sn", ["C", "C", "C"])],
    ["tin(II) with an arrow written in SMILES", "N->[Sn](Cl)Cl"], ["bare tin in SMILES", "N->[Sn]"], ["tin(2+) in SMILES", "N->[Sn+2]"],
    ["tin(II) beside a dative bond to boron", v3000(["N", "B", "Sn", "Cl", "Cl", "N"], ["9 1 2", "1 3 4", "1 3 5", "9 6 3"])],
    ["lead(II) chloride", ammonia("Pb", ["Cl", "Cl"])], ["PbCl2 in SMILES", "N->[Pb](Cl)Cl"], ["bismuth(III) chloride", ammonia("Bi", ["Cl", "Cl", "Cl"])],
    ["BiCl3 in SMILES", "N->[Bi](Cl)(Cl)Cl"], ["bare lead", ammonia("Pb", [])], ["cesium chloride", ammonia("Cs", ["Cl"])], ["barium chloride", ammonia("Ba", ["Cl", "Cl"])],
    ["polonium chloride", ammonia("Po", ["Cl", "Cl"])], ["francium chloride", ammonia("Fr", ["Cl"])], ["bare cesium in SMILES", "N->[Cs]"],
    ["an imide nitrogen to palladium", v3000(["N", "C", "C", "O", "O", "Pd"], ["1 1 2", "1 1 3", "2 2 4", "2 3 5", "9 1 6"])],
    ["a thiol to gold with three atoms in V2000", v2000("S", "Au", "9").replace("  2  1  0", "  3  2  0").replace("  1  2  9  0",
      "    2.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n  1  2  9  0\n  1  3  1  0")],
    ["a drawn hydrogen to gold", v3000(["H", "Au"], ["9 1 2"])], ["a drawn deuterium to zinc", v3000(["Zn", "D"], ["9 2 1"])],
    ["bare magnesium", v3000(["N", "Mg"], ["9 1 2"])], ["indium elsewhere, beside a bond to zinc", v3000(["N", "Zn", "In", "Cl"], ["9 1 2", "1 3 4"])],
    ["a placeholder donor", v3000(["*", "B"], ["9 1 2"])], ["a placeholder donor in SMILES", "*->B"], ["a placeholder donor to a nonmetal with a ligand", "*->B(F)F"]);
  return table;
})();

describe("the registry", () => {
  it("declines every method that has not declared it reads only the atoms", async () => {
    const run = await analyze(AMMONIA_BORANE);
    const contracts = rdkitAnalysisContracts();
    expect(contracts.filter((contract) => contract.dependsOnConnections === false).map(({ id }) => id).sort())
      .toEqual(ATOMS_ONLY);
    expect(new Set(run.results.map((result) => result.methodId))).toEqual(new Set(contracts.map(({ id }) => id)));
    expect(run.results).toHaveLength(contracts.length);
    for (const result of run.results) {
      if (ATOMS_ONLY.includes(result.methodId)) {
        expect(result.status, result.methodId).toBe("ok");
        expect(result.conventions.at(-1), result.methodId).toContain("dative bond from N1 to B2 was left out");
      } else {
        expect(result.status, result.methodId).toBe("unsupported");
        expect(result.applicability.reasons, result.methodId).toEqual([
          "Not given, because this value depends on how the atoms are connected and the dative bond from N1 to B2 " +
            "was left out of the calculation."]);
        expect(statusHasValue(result.status)).toBe(false);
      }
    }
    AnalysisRunSchema.parse(run);
  });

  it("treats a contract without the flag as depending on connections, and accepts no other value", () => {
    const contract = rdkitAnalysisContracts().find(({ id }) => id === "rdkit.tpsa")!;
    expect(new MethodRegistry().register(contract).dependsOnConnections).toBeUndefined();
    expect(contract.declinesWhen.at(-1)).toContain("dative bond");
    expect(() => new MethodRegistry().register({ ...contract, dependsOnConnections: true as unknown as false })).toThrow();
  });
});

describe("what the run says", () => {
  it("carries a ledger step with an identity mapping and one warning, in every rendering", async () => {
    const run = await analyze(AMMONIA_BORANE);
    expect(run.interpretations).toHaveLength(1);
    expect(run.interpretations[0]).toMatchObject({ id: "source", label: "as drawn, without the dative bond" });
    expect(run.interpretations[0]!.transformations).toEqual([expect.objectContaining({
      name: "dative-bonds-left-out", atomMapping: identityAtomMapping(2), bondOrderChanges: 0, hydrogenChanges: 0,
      unrepresentableFeatures: ["dative bond from N1 to B2 left out of the calculation"]
    })]);
    const sentence = "The dative bond from N1 to B2 was left out of the calculation, because the engine would count it as an ordinary bond.";
    expect(run.warnings).toEqual([expect.objectContaining({
      code: DATIVE_BOND_LEFT_OUT_CODE, severity: "warning", message: expect.stringContaining(sentence) as string })]);

    const report = buildAnalysisReport(run);
    for (const text of [renderReportText(report), renderReportMarkdown(report)]) {
      expect(text).toContain(sentence);
      expect(text).toContain("dative-bonds-left-out: ⚠ dative bond from N1 to B2 left out of the calculation");
    }
    const model = buildInspectorModel(report);
    // The atoms and the drawing are unchanged, so the Inspector must not say "identity changed".
    expect(model.interpretations).toEqual([expect.objectContaining({ active: true, changesIdentity: false })]);
    expect(model.categories.find(({ id }) => id === "Notices")?.entries[0]?.value).toContain(sentence);
    // The drawing is one piece, so no table of two components.
    expect(model.categories.some(({ id }) => id === "Components")).toBe(false);
  });

  it("gives the count for several bonds and one warning through the adapter", async () => {
    const twoAdducts = v3000(["N", "B", "O", "B"], ["9 1 2", "9 3 4"]);
    const run = await analyze(twoAdducts);
    expect(composition(run).formula).toBe("B2H11NO");
    expect(run.warnings).toHaveLength(1);
    expect(run.warnings[0]!.message).toContain("2 dative bonds were left out of the calculation");
    expect(run.interpretations[0]!.label).toBe("as drawn, without 2 dative bonds");
    expect(run.interpretations[0]!.transformations[0]!.unrepresentableFeatures).toHaveLength(2);

    const result = await createRdkitAdapter().analyzeStructure({ format: "molfile-v3000", value: twoAdducts });
    expect(result.validation.valid).toBe(true);
    expect(result.warnings.filter(({ code }) => code === DATIVE_BOND_LEFT_OUT_CODE)).toHaveLength(1);
    expect(result.properties).toMatchObject({ formula: "B2H11NO", atomCount: 4, bondCount: 2 });
  });

  it("names the parse failure before the bond when the rest cannot be read either", async () => {
    const run = await analyze(v3000(["N", "B", "Cl", "Cl", "Cl", "Cl"], ["9 1 2", "1 2 3", "1 2 4", "1 2 5", "1 2 6"]));
    expect(run.status).toBe("failed");
    expect(run.warnings.map(({ code }) => code)).toEqual(["structure.parse_failed", DATIVE_BOND_LEFT_OUT_CODE]);
  });
});

describe("the molfile the engine reads", () => {
  const read = async (value: string) => composition(await analyze(value, { methodIds: ["rdkit.composition"] }));

  it("takes the bond off a stated valence, down to the zero sentinel", async () => {
    expect((await read(v3000(["N", "B VAL=4"], ["9 1 2"]))).formula).toBe("BH6N");
    expect((await read(v3000(["N", "B VAL=1"], ["9 1 2"]))).formula).toBe("BH3N");
    expect((await read(v3000(["N", "N", "Al VAL=5"], ["9 1 3", "9 2 3"]))).formula).toBe("AlH9N2");
    // Trimethylamine N-oxide drawn with a dative arrow: the engine must not add an oxygen diradical.
    expect(await read(v3000(["N", "C", "C", "C", "O VAL=1"], ["1 1 2", "1 1 3", "1 1 4", "9 1 5"])))
      .toMatchObject({ formula: "C3H9NO" });
  });

  it("reads continued lines, extra spaces, signs, sparse numbers and CRLF", async () => {
    const odd = AMMONIA_BORANE
      .replace("M  V30 1 9 1 2", "M  V30  +7   -\nM  V30 9   10   20 ")
      .replace("M  V30 1 N", "M  V30 10   N").replace("M  V30 2 B 1 1 0 0", "M  V30 20 B 1 1 -\nM  V30 0 0   VAL=+4");
    expect((await read(odd)).formula).toBe("BH6N");
    expect((await read(odd.replace(/\n/g, "\r\n"))).formula).toBe("BH6N");
  });

  it("hands on the atoms and the other bonds, and no group or collection that could still name the bond", async () => {
    for (const reference of ["1", "+1"]) {
      const value = v3000(["N", "B", "C", "F", "Cl"], ["9 1 2", "1 3 4", "1 3 5", "1 3 1"], [
        "M  V30 BEGIN SGROUP", `M  V30 1 SUP 0 ATOMS=(1 2) XBONDS=(1 ${reference}) LABEL=X`, "M  V30 END SGROUP",
        "M  V30 BEGIN COLLECTION", `M  V30 MDLV30/HILITE ATOMS=(1 1) BONDS=(2 ${reference} 2)`, "M  V30 END COLLECTION"]);
      const input = await settle(value);
      expect(input.leftOut).toEqual(["N1 to B2"]);
      const { molecules } = JSON.parse(input.value) as RdkitJson;
      expect(molecules.map((molecule) => Object.keys(molecule))).toEqual([["atoms", "bonds"]]);
      expect(molecules[0]!.bonds.map(({ atoms }) => atoms)).toEqual([[2, 3], [2, 4], [2, 0]]);
      expect(await read(value)).toMatchObject({ formula: "CH6BClFN", components: [expect.objectContaining({ multiplicity: 1 })] });
    }
  });

  it("keeps drawn hydrogens, bridging and alone, in one piece", async () => {
    // Diborane, each bridging hydrogen bonded to one boron and dative to the other.
    const diborane = await read(v3000(["B", "B", "H", "H"], ["1 1 3", "9 3 2", "1 2 4", "9 4 1"]));
    expect(diborane).toMatchObject({ formula: "B2H6", components: [expect.objectContaining({ multiplicity: 1 })] });
    const explicit = await read(v3000(["H", "N", "H", "H", "B", "H", "H", "H"],
      ["1 1 2", "1 2 3", "1 2 4", "9 2 5", "1 5 6", "1 5 7", "1 5 8"]));
    expect(explicit).toMatchObject({ formula: "BH6N", components: [expect.objectContaining({ formula: "BH6N" })] });
    expect(await read(v3000(["N", "H"], ["9 1 2"]))).toMatchObject({ formula: "H4N" });
  });

  it("reads a V3000 block that holds a hydrogen bond too", async () => {
    expect((await read(v3000(["O", "N", "B"], ["10 1 2", "9 2 3"]))).formula).toBe("BH8NO");
  });
});

/** The independent review's inputs, each with the numbers of the structure as it is written. */
describe("counts the input states, and counts it leaves to the ordinary rule", () => {
  it.each([
    ["a SMILES bracket", "N->[BH2]", "BH5N", 0, 29.859], ["a charged SMILES bracket", "N->[B-](F)(F)F", "BF3H3N", -1, 84.837],
    ["a SMILES bracket with no hydrogens", "N->[B](F)F", "BF2H3N", 0, 65.839], ["no bracket", "N->B(F)F", "BF2H4N", 0, 66.847],
    // The engine works out a chiral bracket's hydrogens from its bonds, the dative one included.
    ["a chiral bracket", "N->[Si@H](F)(Cl)C", "CH7ClFNSi", 0, 115.611],
    ["a chiral donor bracket", "B<-[P@@H](C)CC", "C3H12BP", 0, 89.915],
    ["a chiral donor short of a bond", "C[C@H](F)->B", "C2H7BF", 0, 60.888],
    // The same count as F[CH]N.B, where the engine would work out one hydrogen more.
    ["a chiral bracket away from the bond", "F[C@H]N->B", "CH6BFN", 0, 61.876, 1],
    ["a chiral bracket two atoms away", "N->BCC[C@@H]F", "C3H10BFN", 0, 89.93, 1],
    ["a V3000 valence", v3000(["N", "B VAL=3"], ["9 1 2"]), "BH5N", 0, 29.859],
    ["VAL=0, which states nothing", v3000(["N", "B VAL=0"], ["9 1 2"]), "BH6N", 0, 30.867],
    ["VAL=-1, which states zero", v3000(["N", "B VAL=-1"], ["9 1 2"]), "BH3N", 0, 27.843],
    ["CHG=+1", v3000(["N", "B CHG=+1"], ["9 1 2"]), "BH5N", 1, 29.859],
    ["MASS=+11", v3000(["N", "B MASS=+11"], ["9 1 2"]), "H6N[11B]", 0, 31.064],
    ["MASS=+10 continued before the sign", v3000(["N", "B MASS=-\nM  V30 +10"], ["9 1 2"]), "H6N[10B]", 0, 30.068],
    ["MASS=+10 continued after the sign", v3000(["N", "B MASS=+-\nM  V30 10"], ["9 1 2"]), "H6N[10B]", 0, 30.068],
    ["CHG=+1 continued after the sign", v3000(["N", "B CHG=+-\r\nM  V30 1"], ["9 1 2"]), "BH5N", 1, 29.859],
    ["CHG=-1 continued after the sign", v3000(["N", "B CHG=--\nM  V30 1"], ["9 1 2"]), "BH7N", -1, 31.875]
  ] as [string, string, string, number, number, (number | null)?][])("%s", async (_name, value, formula, formalCharge, mass, radicals = null) => {
    const run = await analyze(value);
    expect(composition(run)).toMatchObject({ status: "ok", formula, formalCharge, radicalElectronCount: radicals });
    expect(number(run, "rdkit.average-mass")).toBeCloseTo(mass, 3);
    expect(number(run, "rdkit.kappa1")).toBeNull();
  });

  it("writes a molfile out only to take the count of an acceptor that states none", async () => {
    const writes = async (value: string) => (await countingHandles(() => analyze(value, { methodIds: ["rdkit.composition"] }))).calls
      .filter((call) => call === "get_v3Kmolblock");
    expect(await writes("N->B")).toHaveLength(1);
    expect(await writes("N->[BH2]")).toEqual([]);
    expect(await writes(v3000(["N", "B VAL=3"], ["9 1 2"]))).toEqual([]);
    // One acceptor that states nothing is enough, whatever the other states.
    expect(await writes("N->[BH2].N->B")).toHaveLength(1);
  });

  it("puts the isotope envelope and the ions on the same count", async () => {
    // Read as written it is BH5N, 30.051505.
    const run = await analyze("N->B");
    expect(number(run, "rdkit.monoisotopic-mass")).toBeCloseTo(31.059330, 5);
    expect(number(run, "rdkit.mz.M+H")).toBeCloseTo(32.066606, 5);
    const envelope = run.results.find((result) => result.id === "isospec.isotope-envelope");
    if (envelope?.kind !== "distribution") throw new Error("no envelope");
    expect(envelope.positions[envelope.intensities.indexOf(Math.max(...envelope.intensities))]).toBeCloseTo(31.0593, 3);
  });

  it.each([
    ["a V3000 hydrogen count query", v3000(["N", "B HCOUNT=2"], ["9 1 2"])],
    ["an atom list elsewhere", v3000(["N", "B", "[C,N]"], ["9 1 2", "1 2 3"])],
    ["an unknown bond", "N->B.C~C"]
  ])("declines every method beside %s", async (_name, value) => {
    const run = await analyze(value);
    expect(run.status).toBe("unsupported");
    expect(new Set(run.results.map(({ status }) => status))).toEqual(new Set(["unsupported"]));
    expect(run.warnings).toEqual([expect.objectContaining({ code: "structure.dative_bond_unsupported" })]);
  });

  it("declines where the engine turns another bond into a dative one and counts that atom's hydrogens differently", async () => {
    // Alone, C-S(-)-Au is CH3AuS. Read with no valence check, its sulfur has a hydrogen.
    const thiolate = ["C", "S CHG=-1", "Au"], bonds = ["1 1 2", "1 2 3"];
    expect(composition(await analyze(v3000(thiolate, bonds)))).toMatchObject({ status: "ok", formula: "CH3AuS" });
    await expectDeclined(v3000([...thiolate, "N", "B"], [...bonds, "9 4 5"]), MISCOUNTED_DATIVE_BOND_MESSAGE);
    // A SMILES bracket states that it has none.
    expect(composition(await analyze("C[S-][Au].N->B"))).toMatchObject({ status: "ok", formula: "CH9AuBNS", formalCharge: -1 });
    // An amine drawn with a plain bond to the metal has no hydrogen in either reading, and stays right.
    expect(composition(await analyze(v3000(["N", "C", "C", "C", "Zn", "O", "B"], ["1 1 2", "1 1 3", "1 1 4", "1 1 5", "9 6 7"])))).toMatchObject({ formula: "C3H14BNOZn" });
  });

  it("gives no count of unpaired electrons the bond decides, and the report prints no line for one", async () => {
    expect((await analyze(v3000(["D", "B"], ["9 1 2"]))).warnings[0]!.message).toContain("from D1 to B2");
    for (const [value, formula] of [[v3000(["H", "B"], ["9 1 2"]), "BH4"], [v3000(["D", "B"], ["9 1 2"]), "H3DB"], [v3000(["T", "B"], ["9 1 2"]), "H3TB"],
      [v3000(["N", "O VAL=1"], ["9 1 2"]), "H3NO"],
      // The acceptor has an odd number of electrons, or a carbene's: zero and two would both be wrong.
      ["N->[BH2]", "BH5N"], ["N->[CH3]", "CH6N"]] as const) {
      const run = await analyze(value), report = buildAnalysisReport(run);
      expect(composition(run), value).toMatchObject({ status: "ok", formula, radicalElectronCount: null });
      expect(renderReportText(report), value).not.toContain("Radical electrons");
      expect(run.warnings[0]!.message, value).toContain("the number of unpaired electrons on the atoms of the bond, are not given");
      AnalysisRunSchema.parse(run);
    }
    // A structure whose bonds are all read keeps its count, and so does a separate piece beside such a bond.
    const radical = await analyze("[CH3]");
    expect(composition(radical).radicalElectronCount).toBe(1);
    expect(renderReportText(buildAnalysisReport(radical))).toContain("Radical electrons");
    const piece = await analyze("[Na+].[CH2]CC(=O)[O-].N->B", { interpretationOverride: "largest-organic-fragment" });
    expect(piece.results.find((result) => result.methodId === "rdkit.composition")).toMatchObject({ formula: "C3H4O2", radicalElectronCount: 1 });
  });

  it("gives the unpaired electrons the ordinary reading finds on atoms away from the bond", async () => {
    for (const [value, formula, radicals] of [
      ["[CH3].N->B", "CH9BN", 1], ["[CH2]N->B", "CH7BN", 1], ["[CH2]N->B(F)(F)F", "CH4BF3N", 1], [v3000(["N", "B", "Cu"], ["9 1 2"]), "BCuH6N", 1],
      ["[CH2]N->[BH2]", "CH6BN", 1], ["[H].N->B", "BH7N", 1], ["[CH3].[CH3].N->[BH2]", "C2H11BN", 2],
      // The carbene's own electrons are the bond's pair; the radical beside it is counted.
      ["[CH2]CN1C=CN(C)[C]1->B", "C6H12BN2", 1]
    ] as const) {
      const run = await analyze(value), report = buildAnalysisReport(run);
      expect(composition(run), value).toMatchObject({ status: "ok", formula, radicalElectronCount: radicals });
      expect(renderReportText(report), value).toMatch(new RegExp(`Radical electrons\\W+${radicals}\\b`));
      AnalysisRunSchema.parse(run);
    }
    // The ends of the bond: a carbene's pair, a bare oxygen atom's, an electron the engine finds on the donor.
    for (const value of ["CN1C=CN(C)[C]1->B", "CS(C)->[O]", "[O]->S(C)C", "[NH2]->B"]) {
      expect(composition(await analyze(value)), value).toMatchObject({ status: "ok", radicalElectronCount: null });
    }
  });
});

describe("a molfile that holds a donor or an acceptor with hydrogens of its own", () => {
  it.each([
    ["dimethyl sulfide to gold", v3000(["S", "C", "C", "Au"], ["1 1 2", "1 1 3", "9 1 4"]), "C2H6AuS"],
    ["hydrogen sulfide to gold", v3000(["S", "Au"], ["9 1 2"]), "AuH2S"], ["a thiolate anion to gold", v3000(["S CHG=-1", "C", "Au CHG=1"], ["1 1 2", "9 1 3"]), "CH3AuS"],
    ["a thiol whose valence is stated to gold", v3000(["S VAL=2", "C", "Au"], ["1 1 2", "9 1 3"]), "CH4AuS"],
    ["a thiol stated to have lost its hydrogen", v3000(["S VAL=1", "C", "Au"], ["1 1 2", "9 1 3"]), "CH3AuS"],
    ["a thione to gold", v3000(["S", "C", "Au"], ["2 1 2", "9 1 3"]), "CH2AuS"],
    ["methylamine to zinc", v3000(["N", "C", "Zn"], ["1 1 2", "9 1 3"]), "CH5NZn"], ["dimethylamine to zinc", v3000(["N", "C", "C", "Zn"], ["1 1 2", "1 1 3", "9 1 4"]), "C2H7NZn"],
    ["an amide nitrogen to palladium", v3000(["N", "C", "C", "O", "Pd"], ["1 1 2", "1 1 3", "2 2 4", "9 1 5"]), "C2H5NOPd"],
    ["pyridine to palladium", v3000(["N", "C", "C", "C", "C", "C", "Pd"], ["2 1 2", "1 2 3", "2 3 4", "1 4 5", "2 5 6", "1 6 1", "9 1 7"]), "C5H5NPd"],
    ["methanol to zinc", v3000(["O", "C", "Zn"], ["1 1 2", "9 1 3"]), "CH4OZn"], ["a bridging hydride to zinc", v3000(["H", "B", "Zn"], ["1 1 2", "9 1 3"]), "BH3Zn"],
    ["a thiol to boron", v3000(["S", "C", "B"], ["1 1 2", "9 1 3"]), "CH7BS"],
    // The structure without the bond to boron is written out, so the drawn hydrogen's count is stated too.
    ["a drawn hydrogen to zinc beside N to B", v3000(["H", "Zn", "N", "C", "N", "B"], ["9 1 2", "9 3 2", "1 3 4", "1 4 5", "9 5 6"]), "CH10BN2Zn"],
    ["an arrow from gold to a drawn hydrogen", v3000(["Au", "H"], ["9 1 2"]), "AuH"]
  ])("keeps the value of %s", async (_name, value, formula) => {
    const run = await analyze(value);
    expect(composition(run)).toMatchObject({ status: "ok", formula });
    expect(run.warnings.map(({ code }) => code)).not.toContain(DATIVE_BOND_UNSUPPORTED_CODE);
  });

  it("gives a metal no hydrogens the input does not state", async () => {
    for (const [value, formula] of [[v3000(["N", "In", "Cl"], ["9 1 2", "1 2 3"]), "ClH3InN"], [v3000(["N", "Ga", "Cl", "N"], ["9 1 2", "1 2 3", "9 4 2"]), "ClGaH6N2"],
      [v3000(["N", "In VAL=3", "Cl"], ["9 1 2", "1 2 3"]), "ClH4InN"], [v3000(["N", "B", "Mg"], ["9 1 2"]), "BH6MgN"],
      // Aluminum has the hydrogens the drawing gives it.
      [v3000(["N", "Al"], ["9 1 2"]), "AlH6N"]] as const) {
      expect(composition(await analyze(value)), value).toMatchObject({ status: "ok", formula });
    }
  });

  it("leaves tin as tin(IV) only when its bonds and charge add up to four", async () => {
    // With no dative bond nothing changes.
    expect(composition(await analyze(v3000(["Sn", "Cl", "Cl"], ["1 1 2", "1 1 3"])))).toMatchObject({ status: "ok", formula: "Cl2Sn" });
    for (const [value, formula, formalCharge, mass] of [
      [v3000(["N", "Sn", "Cl", "Cl", "Cl", "Cl"], ["9 1 2", "1 2 3", "1 2 4", "1 2 5", "1 2 6"]), "Cl4H3NSn", 0, 277.553],
      [v3000(["N", "Sn", "Cl", "Cl", "Cl", "Cl", "N"], ["9 1 2", "1 2 3", "1 2 4", "1 2 5", "1 2 6", "9 7 2"]), "Cl4H6N2Sn", 0, 294.584],
      [v3000(["N", "Sn CHG=1", "Cl", "Cl", "Cl"], ["9 1 2", "1 2 3", "1 2 4", "1 2 5"]), "Cl3H3NSn", 1, 242.1],
      [v3000(["N", "Sn", "C", "C", "C", "Cl"], ["9 1 2", "1 2 3", "1 2 4", "1 2 5", "1 2 6"]), "C3H12ClNSn", 0, 216.299]
    ] as const) {
      const run = await analyze(value);
      expect(composition(run), value).toMatchObject({ status: "ok", formula, formalCharge });
      expect(number(run, "rdkit.average-mass"), value).toBeCloseTo(mass, 2);
      expect(run.warnings.map(({ code }) => code), value).toEqual([DATIVE_BOND_LEFT_OUT_CODE]);
    }
    // One bond short of that, the bond is kept and the input is read as written (the table above).
    for (const value of [v3000(["N", "Sn", "C", "C", "C"], ["9 1 2", "1 2 3", "1 2 4", "1 2 5"]), "N->[Sn](Cl)Cl"]) {
      expect(await settle(value), value).toMatchObject({ value, leftOut: [] });
    }
  });

  it("gives germanium(II) and germanium(IV) chloride the drawing's formula", async () => {
    // Both formulas are those of nativeSingleBondGraphMetadata: the drawing gives GeCl2 two hydrogens, as the engine does.
    // The masses use the engine's own weight for germanium, 72.61.
    for (const [value, formula, mass] of [[v3000(["N", "Ge", "Cl", "Cl"], ["9 1 2", "1 2 3", "1 2 4"]), "Cl2GeH5N", 162.563],
      [v3000(["N", "Ge", "Cl", "Cl", "Cl", "Cl"], ["9 1 2", "1 2 3", "1 2 4", "1 2 5", "1 2 6"]), "Cl4GeH3N", 231.453]] as const) {
      const run = await analyze(value);
      expect(composition(run), value).toMatchObject({ status: "ok", formula });
      expect(number(run, "rdkit.average-mass"), value).toBeCloseTo(mass, 2);
    }
  });

  it("does not decline an ordinary bond that the engine itself reads as dative to a kept metal", async () => {
    // Me3N-Mg: the engine adds a hydrogen to the magnesium, with no dative bond in the input.
    const run = await analyze(v3000(["N", "C", "C", "C", "Mg"], ["1 1 2", "1 1 3", "1 1 4", "1 1 5"]));
    expect(run.warnings).toEqual([]);
    expect(composition(run)).toMatchObject({ status: "ok", formula: "C3H10MgN" });
  });
});

describe("SMILES", () => {
  it.each([
    ["N->B", "BH6N", 30.867], ["B<-N", "BH6N", 30.867], ["[NH3]->[BH3]", "BH6N", 30.867],
    ["CCO(CC)->B(F)(F)F", "C4H10BF3O", 141.93], ["N->[Al](Cl)(Cl)Cl", "AlCl3H3N", 150.37],
    ["CS(C)->B", "C2H9BS", 75.97], ["c1ccccn1->[BH3]", "C5H8BN", 92.94], ["O=S(=O)(=O)<-n1ccccc1", "C5H5NO3S", 159.17],
    ["N->[Ga](C)(C)C", "C3H12GaN", 131.86], ["CO(C)->[Sn](Cl)(Cl)(Cl)Cl", "C2H6Cl4OSn", 306.59],
    // SMILES states the indium's hydrogens (none), so the fault of the drawn InCl does not arise.
    ["N->[In](Cl)<-N", "ClH6InN2", 184.33]
  ])("%s", async (smiles, formula, mass) => {
    const run = await analyze(smiles);
    expect(composition(run)).toMatchObject({ formula, components: [expect.objectContaining({ formula, multiplicity: 1 })] });
    expect(number(run, "rdkit.average-mass")).toBeCloseTo(mass, 1);
    expect(run.warnings.map(({ code }) => code)).toEqual([DATIVE_BOND_LEFT_OUT_CODE]);
  });

  it("gives an adduct the atoms its two parts have when they are written apart", async () => {
    const methodIds = ["rdkit.composition"];
    const wrong: string[] = [], unreadable: string[] = [];
    for (const donor of ["N", "[NH3]", "[NH2]", "[15NH3]", "CN(C)C", "c1ccccn1", "[OH-]", "C1CCCO1", "CS", "[C-]#[O+]", "[2H]N", "[H-]", "[2H]", "CN1C=CN(C)[C]1", "O=N(=O)C"]) {
      for (const acceptor of ["B", "[BH3]", "[BH2]", "[B]", "B(F)(F)F", "[B-](F)(F)F", "B(F)F", "[11BH3]", "[Al](Cl)(Cl)Cl", "[Al+3]", "C", "[CH3+]", "O", "[O]", "S(=O)(=O)=O",
        "[SiH4]", "[Si@H](F)(Cl)C", "P(Cl)(Cl)Cl", "II", "F", "[H]", "[H+]", "[Sn](Cl)(Cl)(Cl)Cl"]) {
        const run = await analyze(`${donor}->${acceptor}`, { methodIds });
        if (run.status === "failed") {
          unreadable.push(`${donor}->${acceptor}`);
          continue;
        }
        const found = composition(run), apart = composition(await analyze(`${donor}.${acceptor}`, { methodIds }));
        if (found.formula !== apart.formula || found.formalCharge !== apart.formalCharge) wrong.push(`${donor}->${acceptor}: ${found.formula}, apart ${apart.formula}`);
      }
    }
    expect(wrong).toEqual([]);
    // Handed back: with its arrow counting for nothing, such an arrow to a bare hydrogen is still unreadable.
    expect(unreadable).toEqual(["[NH3]", "[15NH3]", "c1ccccn1", "[OH-]", "C1CCCO1", "[C-]#[O+]"].flatMap((donor) => [`${donor}->[H]`, `${donor}->[H+]`]));
  }, 20_000);

  it("changes nothing else in the structure: each corpus entry beside H3N->BH3 adds exactly BH6N", async () => {
    const methodIds = ["rdkit.composition", "rdkit.average-mass", "rdkit.monoisotopic-mass"];
    for (const { smiles } of propertyCorpus) {
      const alone = await analyze(smiles, { methodIds }), both = await analyze(`${smiles}.N->B`, { methodIds });
      const count = (run: AnalysisRun) => Object.fromEntries(
        composition(run).elements.map((entry) => [`${entry.isotope ?? ""}${entry.symbol}`, entry.count]));
      const expected = count(alone);
      for (const [symbol, added] of [["B", 1], ["N", 1], ["H", 6]] as const) expected[symbol] = (expected[symbol] ?? 0) + added;
      expect(count(both), smiles).toEqual(expected);
      expect(composition(both).formalCharge, smiles).toBe(composition(alone).formalCharge);
      // The unpaired electrons of the structure beside the bond are its own; the bond's are not known.
      expect(composition(both).radicalElectronCount, smiles).toBe(composition(alone).radicalElectronCount || null);
      expect(number(both, "rdkit.average-mass")! - number(alone, "rdkit.average-mass")!, smiles).toBeCloseTo(30.867, 6);
    }
  });

  it("never gives a formula it cannot vouch for", async () => {
    for (const smiles of ["c1cccc1.N->B", "N->B.C~C"]) {
      const run = await analyze(smiles);
      expect(run.results.every((result) => !statusHasValue(result.status)), smiles).toBe(true);
      expect(run.warnings.length, smiles).toBeGreaterThan(0);
    }
    // The failed rewrite did not cost the engine.
    expect(composition(await analyze("CCO")).formula).toBe("C2H6O");
  });
});

describe("what stays as it was", () => {
  it("hands the engine the very text that came in, for every structure without such a bond", async () => {
    const engine = await ensureRdkit();
    const inputs: [string, string][] = [
      ["smiles", "N->[Zn+2]"], ["smiles", "Cl[Pt](Cl)(<-N)<-N"], ["smiles", "C~C"], ["smiles", "[#6]-,=[#6]"],
      // Hydrogen bond, dative to a metal, and the three query bond types: 10, 9, and 8, 5, 6.
      ["molfile-v3000", v3000(["O", "O"], ["10 1 2"])], ["molfile-v3000", v3000(["N", "Zn"], ["9 1 2"])],
      ["molfile-v3000", v3000(["O", "N", "Fe CHG=2"], ["10 1 2", "9 2 3"])],
      ...["8", "5", "6"].flatMap((type): [string, string][] =>
        [["molfile-v3000", v3000(["C", "C"], [`${type} 1 2`])], ["molfile-v2000", v2000("C", "C", type)]]),
      ["molfile-v2000", v2000("N", "Zn", "9")],
      // What the closer reading settles for a miscounted bond must not touch any other structure.
      ["molfile-v3000", v3000(["C", "N CHG=+1"], ["1 1 2"])], ["molfile-v3000", v3000(["N", "Zn HCOUNT=2"], ["9 1 2"])],
      ["molfile-v3000", v3000(["C", "S VAL=1", "Au"], ["1 1 2", "9 2 3"])], ["molfile-v3000", v3000(["H", "O", "H"], ["1 1 2", "1 2 3"])],
      ["molfile-v3000", v3000(["N", "[B,C]"], ["9 1 2"])], ["smiles", "C[C@H](F)Cl |&1:1|"], ["smiles", "C[N](C)(C)-[Al](Cl)Cl"],
      ["smiles", "N[Zn+2] |C:0.0|"]
    ];
    for (const { smiles } of propertyCorpus) {
      inputs.push(["smiles", smiles]);
      const mol = engine.get_mol(smiles) as (RdkitJsMol & { get_molblock(): string; get_v3Kmolblock(): string }) | null;
      expect(mol, smiles).not.toBeNull();
      inputs.push(["molfile-v2000", mol!.get_molblock()], ["molfile-v3000", mol!.get_v3Kmolblock()]);
      mol!.delete();
    }
    await analyze("C", { methodIds: ["rdkit.composition"] }); // The engine's own start-up probes.
    for (const [format, value] of inputs) {
      const { result, parses, deletes } = await countingHandles(() => analyzeStructureDetailed({ format: format as AnalyzeStructureRequest["format"], value,
        runId: "same", startedAt: "2026-12-22T12:00:00.000Z", methodIds: ["rdkit.composition"] }));
      // The very text with no option, once. A closer look only at a SMILES that writes an arrow, whose bond the ordinary
      // reading may fold away, and at a V3000 molfile it cannot read.
      const mol = engine.get_mol(value);
      expect(parses[0], value).toEqual([value]);
      expect(parses.slice(1), value).toEqual((format === "smiles" ? /->|<-/.test(value) : format === "molfile-v3000" && !mol)
        ? [[expect.any(String), JSON.stringify({ sanitize: false, removeHs: false, fastFindRings: false })]] : []);
      expect(deletes, value).toEqual(deletes.map(() => 1));
      // And the result is that reading's own.
      const json = mol && JSON.parse(mol.get_json!()) as RdkitJson;
      mol?.delete();
      if (result.composition) expect(result.composition, value).toEqual(compositionFromRdkitJson(json!));
      else expect(result.run.warnings.map(({ code }) => code), value).toEqual([json ? "structure.unknown_bond_order" : "structure.parse_failed"]);
    }
  });

  it("deletes every molecule of the engine once, whatever the outcome", async () => {
    const values = [
      "N->B", AMMONIA_BORANE, "CCO(CC)->B(F)(F)F", v3000(["S", "C", "Au"], ["1 1 2", "9 1 3"]), v3000(["N", "B RAD=2"], ["9 1 2"]), "N->B.C~C",
      v3000(["N", "B", "Cl", "Cl", "Cl", "Cl"], ["9 1 2", "1 2 3", "1 2 4", "1 2 5", "1 2 6"]), "C~C", "C1CC", v3000([], []), "[Na+].[O-]C(=O)C.N->B"
    ];
    for (const value of values) for (const maxHeavyAtoms of [undefined, 1]) {
      const { deletes } = await countingHandles(() => analyze(value, { maxHeavyAtoms, interpretationOverride: "neutralized", methodIds: ["rdkit.composition"] }));
      expect(deletes, value).toEqual(deletes.map(() => 1));
    }
  });

  it("deletes the ordinary reading once when that delete throws, and hands its error on", async () => {
    const engine = await ensureRdkit(), parse = engine.get_mol.bind(engine);
    let deletes = 0;
    const spy = vi.spyOn(engine, "get_mol").mockImplementation(((...args: [string, string?]) => {
      const mol = (parse as (...args: [string, string?]) => RdkitJsMol | null)(...args);
      if (mol && args.length === 1) {
        const release = mol.delete.bind(mol);
        mol.delete = () => {
          deletes += 1;
          release();
          throw new Error("injected cleanup failure");
        };
      }
      return mol;
    }) as typeof engine.get_mol);
    try {
      await expect(analyze(AMMONIA_BORANE, { methodIds: ["rdkit.composition"] })).rejects.toThrow("injected cleanup failure");
      expect(deletes).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("does not take a failed closer look for proof that there is no such bond", async () => {
    const unsanitized = (details?: string) => details?.includes('"sanitize":false') === true;
    for (const value of ["N->B", "N->[H]", AMMONIA_BORANE]) {
      const { result, deletes } = await countingHandles(() => analyze(value, { methodIds: ["rdkit.composition"] }), unsanitized);
      expect(result.status, value).toBe("unsupported");
      expect(result.warnings.map(({ code }) => code), value).toEqual([DATIVE_BOND_UNSUPPORTED_CODE]);
      expect(deletes, value).toEqual([1]);
    }
    // What neither reading can read is unreadable, and Validate says so.
    for (const value of ["N->B(", v3000(["N", "B"], ["9 1 7"])]) {
      expect((await analyze(value)).warnings.map(({ code }) => code), value).toEqual(["structure.parse_failed"]);
      expect((await createRdkitAdapter().analyzeStructure({ format: value.includes("V3000") ? "molfile-v3000" : "smiles", value })).validation.valid, value).toBe(false);
    }
  });

  it("reads a signed bond type as the engine does, as an unknown order", async () => {
    const run = await analyze(v3000(["N", "B"], ["+9 1 2"]));
    expect(run.warnings.map(({ code }) => code)).toEqual(["structure.unknown_bond_order"]);
    expect(run.results.every((result) => !statusHasValue(result.status))).toBe(true);
  });

  it("rejects a run declined for an unknown bond order as not checked, neither valid nor invalid", async () => {
    for (const value of [v3000(["N", "B"], ["+9 1 2"]), v3000(["C", "C"], ["8 1 2"]), "C~C"]) {
      const [message] = (await analyze(value)).warnings.map((entry) => entry.message);
      const outcome = createRdkitAdapter().analyzeStructure({ format: value.includes("V3000") ? "molfile-v3000" : "smiles", value });
      await expect(outcome, value).rejects.toMatchObject({ name: "RdkitAnalysisIncompleteError", message, sizeRefusal: false });
    }
  });

  it("refuses a structure over the size limit for its size, whatever its bonds", async () => {
    for (const value of [v3000(["C", "C", "C"], ["1 1 2", "1 2 3"]), v3000(["S", "C", "Au"], ["1 1 2", "9 1 3"]), v3000(["N", "B", "C RAD=2"], ["9 1 2"]),
      "CN->B", "CO(C)->B(F)(F)F"]) {
      expect((await analyze(value, { maxHeavyAtoms: 2 })).warnings.map(({ code }) => code), value).toContain("structure.too_many_atoms");
    }
  });

  it("leaves metal acceptors and placeholders alone", async () => {
    for (const value of ["N->[Zn+2]", "N->[Fe]", "Cl[Pt](Cl)(<-N)<-N", "N->[Tl](Cl)Cl", "CCO",
      v3000(["N", "Zn"], ["9 1 2"]), v3000(["N", "*"], ["9 1 2"]), v3000(["*", "B"], ["9 1 2"]), "*->B", "N->*"]) {
      expect(await settle(value)).toMatchObject({ value, leftOut: [], bonds: { ends: [] } });
    }
    const zinc = await analyze(v3000(["N", "Zn"], ["9 1 2"]));
    expect(composition(zinc).formula).toBe("H3NZn");
    expect(zinc.interpretations[0]!.transformations).toEqual([]);
    expect(number(zinc, "rdkit.kappa1")).not.toBeNull();
  });

  it("keeps the values of an ordinary bond the engine itself reads as dative to aluminum", async () => {
    const run = await analyze("C[N](C)(C)-[Al](Cl)Cl");
    expect(composition(run)).toMatchObject({ status: "ok", formula: "C3H9AlCl2N" });
    expect(run.warnings).toEqual([]);
    expect(composition(await analyze("C[N](C)(C)-[Al](Cl)Cl.N->B")).formula).toBe("C3H15AlBCl2N2");
  });

  it("does not decline such an ordinary bond beside a dative bond the engine counts correctly", async () => {
    // Me3N-SnCl3 is written with an ordinary bond, which the engine turns into a dative one to tin.
    for (const value of ["N->[Zn+2].C[N](C)(C)-[Sn](Cl)(Cl)Cl",
      v3000(["N", "Zn CHG=2", "N", "C", "C", "C", "Sn", "Cl", "Cl", "Cl"],
        ["9 1 2", "1 3 4", "1 3 5", "1 3 6", "1 3 7", "1 7 8", "1 7 9", "1 7 10"])]) {
      const run = await analyze(value);
      expect(run.warnings.map(({ code }) => code)).not.toContain("structure.dative_bond_unsupported");
      expect(composition(run)).toMatchObject({ status: "ok", formula: "C3H12Cl3N2SnZn" });
    }
  });

  it("leaves out only the nonmetal bond beside a metal one", async () => {
    for (const value of [v3000(["Zn", "N", "O", "B"], ["9 2 1", "9 3 1", "9 3 4"]), "[Zn](<-N)<-O->B"]) {
      const run = await analyze(value);
      expect(composition(run)).toMatchObject({ formula: "BH8NOZn", components: [expect.objectContaining({ multiplicity: 1 })] });
      expect(run.interpretations[0]!.transformations[0]!.unrepresentableFeatures)
        .toEqual(["dative bond from O3 to B4 left out of the calculation"]);
      expect(number(run, "rdkit.kappa1")).toBeNull();
    }
  });

  it("leaves out only the bond to boron beside one to a metal the engine counts correctly, donor and all", async () => {
    // The thiol that gives its pair to gold is one the rule would hand back if gold were an acceptor the engine miscounts.
    for (const [value, formula, mass, leftOut] of [
      ["N->B.N->[Pt](Cl)Cl", "BCl2H9N2Pt", 313.88, "N1 to B2"],
      [v3000(["N", "B", "C", "S", "Au", "Cl"], ["9 1 2", "1 3 4", "9 4 5", "1 5 6"]), "CH10AuBClNS", 311.39, "N1 to B2"]
    ] as const) {
      const run = await analyze(value);
      expect(composition(run), value).toMatchObject({ status: "ok", formula });
      expect(number(run, "rdkit.average-mass"), value).toBeCloseTo(mass, 1);
      expect(run.interpretations[0]!.transformations[0]!.unrepresentableFeatures, value).toEqual([`dative bond from ${leftOut} left out of the calculation`]);
    }
  });

  it("offers no organic fragment for a drawing the left-out bond split", async () => {
    const run = await analyze("CCO(CC)->B(F)(F)F");
    expect(run.interpretations.map(({ id }) => id)).toEqual(["source"]);
    const forced = await analyze("CCO(CC)->B(F)(F)F", { interpretationOverride: "largest-organic-fragment" });
    expect(forced.interpretations.map(({ id }) => id)).toEqual(["source"]);
    expect(forced.warnings.map(({ code }) => code)).toContain("interpretation.override_unavailable");
    for (const interpretationOverride of ["reference-tautomer", "reference-protomer"] as const) {
      expect((await analyze("CC(O)=CC(C)=O->B", { interpretationOverride })).interpretations.map(({ id }) => id)).toEqual(["source"]);
    }
  });

  it("keeps the organic fragment of a drawing that has several pieces", async () => {
    const salt = "[Na+].[O-]C(=O)c1ccccc1";
    const id = "rdkit.crippen-logp@largest-organic-fragment";
    const alone = await analyze(salt), beside = await analyze(`${salt}.N->B`);
    expect(number(beside, id)).toBe(number(alone, id));
    expect(beside.interpretations.find((entry) => entry.id === "largest-organic-fragment")!.transformations).toHaveLength(1);

    // The bond is inside the kept fragment: the formula is that of the whole adduct, and logP declines.
    const adduct = await analyze("[Na+].[Cl-].CCN->C", { interpretationOverride: "largest-organic-fragment" });
    expect(adduct.results.find((result) => result.methodId === "rdkit.composition")).toMatchObject({ formula: "C3H11N" });
    expect(adduct.results.find((result) => result.methodId === "rdkit.crippen-logp")!.status).toBe("unsupported");
    const drawn = await analyze("[Na+].[Cl-].CCN->C");
    expect(drawn.results.filter((result) => result.methodId === "rdkit.crippen-logp").map(({ status }) => status))
      .toEqual(["unsupported"]);
  });

  it("neutralizes the adduct as one piece", async () => {
    const run = await analyze("CC(=O)[O-]->B(F)(F)F", { interpretationOverride: "neutralized" });
    expect(run.results.find((result) => result.methodId === "rdkit.composition"))
      .toMatchObject({ formula: "C2H4BF3O2", formalCharge: 0, components: [expect.objectContaining({ multiplicity: 1 })] });
    expect(run.results.find((result) => result.methodId === "rdkit.hbd")!.status).toBe("unsupported");
    // Drawn hydrogens keep their places, so the bond still joins the same two atoms.
    const explicit = await analyze("[H]OC(=O)C([H])([H])C(=O)[O-]->B(F)(F)F.[H]O[H]", { interpretationOverride: "neutralized" });
    expect(explicit.results.find((result) => result.methodId === "rdkit.composition")).toMatchObject({ formula: "C3H4BF3O4", formalCharge: 0,
      components: [expect.objectContaining({ multiplicity: 1, sourceAtomIndices: Array.from({ length: 14 }, (_unused, index) => index) })] });
  });

  it("reads a separate organic piece drawn with its hydrogens as it reads the piece alone, or not at all", async () => {
    const interpretationOverride = "largest-organic-fragment", methodIds = ["rdkit.kappa1", "rdkit.crippen-logp"];
    const values = async (value: string) => (await analyze(value, { interpretationOverride, methodIds })).results
      .map((result) => result.kind === "scalar" ? result.value : undefined);
    const atoms = ["Na CHG=1", "O CHG=-1", "C", "O", "C", "H", "H", "H"], bonds = ["1 2 3", "2 3 4", "1 3 5", "1 5 6", "1 5 7", "1 5 8"];
    const beside = await values(v3000([...atoms, "N", "B"], [...bonds, "9 9 10"]));
    expect(beside).toEqual(await values(v3000(atoms, bonds)));
    expect(beside).not.toContain(null);
    // The engine folds such hydrogens into their neighbors when it reads a SMILES, but not here.
    const smiles = await analyze("[Na+].[O-]C(=O)C([H])([H])[H].N->B", { interpretationOverride });
    expect(smiles.interpretations.map(({ id }) => id)).toEqual(["source"]);
    expect(smiles.results.find((result) => result.methodId === "rdkit.composition")).toMatchObject({ formula: "C2H9BNNaO2" });
  });

  it("reads stereo labels from the input as written, or gives none", async () => {
    expect((await detailed("C[C@H](F)N->B")).stereochemistry).toEqual(["atom 1 (S)"]);
    // Boron with four neighbors cannot be read as written.
    expect((await detailed("C[C@H](F)N->B(F)(F)F")).stereochemistry).toEqual([]);
    // Numbered as the ledger numbers the drawing: the hydrogen is atom 0 and boron atom 2.
    const explicit = await detailed("[H]N(->B)[C@H](F)C");
    expect(explicit.stereochemistry).toEqual(["atom 3 (R)"]);
    expect(explicit.run.interpretations[0]!.transformations[0]!.atomMapping).toEqual(identityAtomMapping(6));
  });

  it("names a kept fragment's atoms by their place in the drawing", async () => {
    const atoms = async (value: string, interpretationOverride: AnalyzeStructureRequest["interpretationOverride"]) =>
      (await analyze(value, { interpretationOverride })).results.flatMap((result) =>
        result.kind === "composition" ? result.components.flatMap(({ sourceAtomIndices }) => sourceAtomIndices) : []);
    for (const [value, first, count, interpretationOverride] of [
      ["[Na+].[Cl-].CCO(CC)->B(F)(F)F", 2, 9, "largest-organic-fragment"], ["[Na+].CC(=O)[O-]->B(F)(F)F", 1, 8, "neutralized"],
      ["N->B.[Na+].[O-]C(=O)C", 3, 4, "largest-organic-fragment"]
    ] as const) {
      expect(await atoms(value, interpretationOverride), value).toEqual(Array.from({ length: count }, (_unused, index) => first + index));
    }
  });
});

/** Everything a caller can see of a run: the run itself, what the app reads from it, and what Validate does with it. */
async function everythingOf(value: string) {
  const format = formatOf(value);
  const detailed = await analyzeStructureDetailed({ format, value, runId: "same", startedAt: "2026-12-22T12:00:00.000Z" });
  const validated = await createRdkitAdapter().analyzeStructure({ format, value })
    .then((result) => ({ result }), (error: unknown) => ({ refused: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }));
  return { detailed, validated };
}

describe("what the module hands back", () => {
  it("holds the whole table outside the rule: nothing is left out, nothing is declined", async () => {
    const touched: string[] = [];
    for (const [name, value] of HANDED_BACK) {
      const input = await settle(value).catch((error: Error) => error);
      if (input instanceof Error || input.value !== value || input.leftOut.length > 0 || input.bonds.ends.length > 0) touched.push(name);
    }
    expect(touched).toEqual([]);
  });

  it("reads every one as it does without the module: results, warnings, codes and what Validate says", async () => {
    const differing: string[] = [];
    for (const [name, value] of HANDED_BACK) {
      const on = await everythingOf(value), off = await withModuleOff(() => everythingOf(value));
      if (JSON.stringify(on) !== JSON.stringify(off)) differing.push(name);
    }
    expect(differing).toEqual([]);
  }, 60_000);

  it("asks the engine for no more than the one reading that decides, and writes nothing out", async () => {
    // With no valence check, or with `~` for each arrow.
    const decides = ([text, details]: [string, string?]) => details?.includes('"sanitize":false') === true || text.includes("~");
    const writes = (calls: string[]) => calls.filter((call) => /block|smiles|inchi/.test(call));
    for (const [name, value] of HANDED_BACK) {
      const on = await countingHandles(() => analyze(value)), off = await withModuleOff(() => countingHandles(() => analyze(value)));
      expect(on.parses.filter((parse) => !decides(parse)), name).toEqual(off.parses);
      expect(on.parses.filter(decides).length, name).toBeLessThanOrEqual(1);
      expect(writes(on.calls), name).toEqual(writes(off.calls));
      expect(on.deletes, name).toEqual(on.deletes.map(() => 1));
      // The text alone says V2000 and CXSMILES are not looked at.
      if (/^(a )?V2000|^CXSMILES/.test(name)) expect(on.parses, name).toEqual(off.parses);
    }
  }, 60_000);
});

describe("an arrow in the text after a SMILES", () => {
  it("changes nothing, and that text still counts for a structure that has an arrow of its own", async () => {
    const formula = async (value: string) => composition(await analyze(value)).formula;
    expect(await formula("NB a->b")).toBe("BH4N");
    expect(await formula("NB |C:0.0| N->B")).toBe(await formula("NB |C:0.0|"));
    for (const value of ["N->B a->b", "N->B name", " N->B"]) expect(await formula(value), value).toBe("BH6N");
    // The mark after the structure hands the input back, as it does without the name.
    expect(composition(await analyze("N->B |^1:1| a->b"))).toMatchObject({ formula: "BH4N", radicalElectronCount: 1 });
  });
});

describe("a SMILES the engine cannot read even with its arrows counting for nothing", () => {
  it("fails to parse, as without the module, and the engine goes on as the same instance", async () => {
    const instance = rdkitEngineInstanceKey(await ensureRdkit());
    for (const value of NO_VALID_STRUCTURE) {
      const { result, calls, deletes } = await countingHandles(() => analyze(value));
      expect(result.warnings.map(({ code }) => code), value).toEqual(["structure.parse_failed"]);
      expect(JSON.stringify(result), value).toBe(JSON.stringify(await withModuleOff(() => analyze(value))));
      expect(calls.filter((call) => /block/.test(call)), value).toEqual([]);
      expect(deletes, value).toEqual(deletes.map(() => 1));
      expect(rdkitEngineInstanceKey(await ensureRdkit()), value).toBe(instance);
    }
  });

  it("is not one whose ring is written partly aromatic", async () => {
    const instance = rdkitEngineInstanceKey(await ensureRdkit());
    for (const [value, formula] of [["n1(->B)cccC=C1", "C5H8BN"], ["c1cccC=C1.N->B", "C6H12BN"], ["C1CCcC1.N->B", "C5H16BN"],
      ["n1(->B)C=CC=CC=1", "C5H8BN"], ["[nH]1(->B)C=CC=C1", "C4H8BN"]] as const) {
      const { result, deletes } = await countingHandles(() => analyze(value));
      expect(composition(result), value).toMatchObject({ status: "ok", formula });
      expect(result.warnings.map(({ code }) => code), value).toEqual([DATIVE_BOND_LEFT_OUT_CODE]);
      expect(deletes, value).toEqual(deletes.map(() => 1));
    }
    expect(rdkitEngineInstanceKey(await ensureRdkit())).toBe(instance);
  });

  it("is not an ordinary aromatic structure", async () => {
    for (const [value, formula] of [["n1ccccc1->B", "C5H8BN"], ["c1ccccn1->B", "C5H8BN"], ["c1ccc2[nH]ccc2c1.N->B", "C8H13BN2"], ["c1ccccc1c1ccccc1.N->B", "C12H16BN"],
      ["c1ccccc1-c1ccccn1->B", "C11H12BN"], ["O=c1cccccc1.N->B", "C7H12BNO"], ["[cH-]1cccc1.N->B", "C5H11BN"], ["c1ccc2cccc2cc1.N->B", "C10H14BN"]] as const) {
      const run = await analyze(value);
      expect(composition(run), value).toMatchObject({ status: "ok", formula });
      expect(run.warnings.map(({ code }) => code), value).toEqual([DATIVE_BOND_LEFT_OUT_CODE]);
    }
  });
});

describe("whether a structure with a left-out bond is a radical", () => {
  it("follows the reading of the text as written, else the count, else the donor, and deletes every molecule once", async () => {
    for (const [value, count, radical, parses] of [
      ["N->B", null, false, 1], ["[NH2]->B", null, true, 1], ["CN1C=CN(C)[C]1->B", null, true, 1],
      // The reading decides over the count.
      ["N->B", 1, false, 1], ["[CH2]N->B", null, true, 1],
      // The engine cannot read these as written.
      ["CCO(CC)->B(F)(F)F", 1, true, 1], ["CCO(CC)->B(F)(F)F", null, false, undefined], ["[NH2]->[Al](Cl)(Cl)Cl", null, true, undefined]
    ] as const) {
      const found = await countingHandles(() => isRadicalWithLeftOutBond(value, count));
      expect(found.result, value).toBe(radical);
      if (parses !== undefined) expect(found.parses, value).toHaveLength(parses);
      expect(found.deletes, value).toEqual(found.deletes.map(() => 1));
    }
  });
});

describe("an aromatic bond at an acceptor", () => {
  it("is declined before anything is written, and the engine goes on as the same instance", async () => {
    // The key, not the module: the front object is the same after a replacement.
    const instance = rdkitEngineInstanceKey(await ensureRdkit());
    const pyridineAcceptor = v3000(["N", "N", "C", "C", "C", "C", "C"], ["9 1 2", "4 2 3", "4 3 4", "4 4 5", "4 5 6", "4 6 7", "4 7 2"]);
    for (const value of ["N->[nH]1cccc1", "N->[nH]1ccc2ccccc12", "N->[nH]1ccnc1", "c1ccccn1<-N", pyridineAcceptor]) {
      for (let round = 0; round < 6; round += 1) {
        const { result, calls } = await countingHandles(() => analyze(value));
        expect(result.warnings, value).toEqual([expect.objectContaining({ code: DATIVE_BOND_UNSUPPORTED_CODE, message: MISCOUNTED_DATIVE_BOND_MESSAGE })]);
        expect(calls.filter((call) => /block/.test(call)), value).toEqual([]);
      }
      expect(composition(await analyze("CCO")).formula, value).toBe("C2H6O");
      expect(rdkitEngineInstanceKey(await ensureRdkit()), value).toBe(instance);
    }
  });

  it("does not take an aromatic donor for one", async () => {
    expect(composition(await analyze("O=S(=O)(=O)<-n1ccccc1"))).toMatchObject({ status: "ok", formula: "C5H5NO3S" });
    expect(composition(await analyze("[nH]1(->B)cccc1"))).toMatchObject({ status: "ok", formula: "C4H8BN" });
  });
});

describe("the exported acceptor element rule", () => {
  it("names nonmetals and only the metals whose dative bonds RDKit miscounts", () => {
    for (const element of ["B", "C", "N", "O", "P", "S", "Cl", "Be", "Al", "Ga", "In", "Sn"]) {
      expect(acceptorElementIsMiscounted(element), element).toBe(true);
    }
    for (const element of ["Mg", "Zn", "Pt", "Pb", "Bi", "Fe", "Au", "Tl", ""]) {
      expect(acceptorElementIsMiscounted(element), element).toBe(false);
    }
  });
});

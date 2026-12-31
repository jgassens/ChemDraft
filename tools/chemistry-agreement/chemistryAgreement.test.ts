/**
 * Chemistry agreement table: every drawing is sent through each reader of chemistry in the app and each answer is
 * compared with a hand-written expectation. Known limits of what the table can see:
 *  - The Copy As SMILES route (RDKit, native, stored or arrow) is found by counting how often the command reads the
 *    stored structure, not by asking the command which writer it chose.
 *  - CDXML and CDX stereo is read by reopening the exported file with the app's own importer.
 *  - A pasted SMILES skips the app's wrapper around the paste (its template lookup and verify steps).
 *  - MainWindow's "user sees no values" path is not exercised; `valuesHidden` is only inferred from the analysis reader.
 *  - The pointer resolver (Q) is invisible here: rows build their pointer targets by hand, so Q needs its own tests.
 *  - An aromatic ring imported with an unstated N-H is not covered.
 *  - Drawn bond orders are checked against the expectation; the orders of an expanded group's own bonds (not drawn) are checked only through the formula until step R's readers land.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportDocumentToCdxml, openChemDraftPayload } from "@chemdraft/cdx-compat";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { nativeAtomOpenValenceCount, nativeBondOrderResolution, nativeOpenValenceCount } from "@chemdraft/layout-engine";
import { answerText, assertAgreement } from "./compare";
import { assertExpectationConsistency } from "./expectationGuard";
import {
  ELEMENT_MEASUREMENT_GAPS, ELEMENT_METAL_MEASUREMENT_GAPS, FILE_BOND_GAPS, knownGaps, METAL_MEASUREMENT_GAPS, PRESENTATION_GAPS
} from "./knownGaps";
import { expectedLabelText, readLabelRow, structureText } from "./labelReaders";
import { buildLabelReadingRows, LABEL_READER_IDS, type LabelReaderId, type LabelReadingRow } from "./labelRows";
import { readRow, valenceBadges, writtenMolfile } from "./readers";
import { rawCdxBondOrder } from "./rawCdx";
import { buildRows } from "./rows";
import type { ChemicalAnswer, KnownGap, ReaderAnswer, ReaderId, RowAnswers } from "./types";
import { computeStructureIdentifiers } from "../../packages/rdkit-adapter/src/identifiers";
import { ensureRdkit, resetRdkitForTesting, type RdkitMinimalModule } from "../../packages/rdkit-adapter/src/conformer";
import { installRealRdkitModuleLoader } from "../../packages/rdkit-adapter/src/testing";

// The app's commands fetch the engine as a browser does; here the same vendored engine is read from disk (below).
vi.mock("../../apps/desktop/src/rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

/** Every row by name, so that none can leave the table unnoticed. */
const ROW_NAMES = `methane | ethane | ethanol | dimethyl ether | acetone | acetic acid | methylamine | ammonia | water | hydrogen sulfide | chloromethane
bromoethane | iodoethane | carbonyl sulfide | nitromethane | benzene | pyridine | ammonium [NH4+] | hydroxide [OH-]
oxygen anion radical [O-] | tetramethylammonium | acetate | sodium chloride | methyl radical | ethyl radical | propyl radical
nitrogen radical | oxygen radical | ethoxy radical | deuterated methane | carbon-13 methane | carbon-13 ethane | heavy water | indole
pyridinium | phenyl anion | imidazolium | phosphine PH3 | P bond sum 1 | P bond sum 2 | trimethylphosphine | P bond sum 4
phosphaalkene C=PC | C=PC beside CP(C)C | trimethylphosphine oxide | dimethylphosphine oxide | diethyl phosphite | phosphate | phosphate ion
methanethiol | dimethyl sulfide | DMSO bond sum 4 | sulfinyl with one carbon | S bond sum 5 | S bond sum 6 | sulfone | sulfonamide
sulfur hexafluoride | trimethylarsine | arsine | trimethylarsine oxide | dimethyl selenide | methyl selenol | dimethyl selenoxide
boric acid | methylboronic acid | boron trifluoride | borohydride | acetylene triple bond | acetonitrile triple bond | two hydrogen-bearing parts
typed OH on one bond | typed OH in a chain | typed HO on one bond | typed HO in a chain | typed NH2 on one bond | typed NH2 in a chain
typed SH on one bond | typed SH in a chain | typed CH3 on one bond | typed CH3 in a chain | typed NH on one bond | typed NH in a chain
typed O- on one bond | typed O- in a chain | typed NH3+ on one bond | typed NH3+ in a chain | typed OMe on one bond | typed OMe in a chain
typed Ph on one bond | typed Ph in a chain | typed Ar on one bond | typed Ar in a chain | typed R on one bond | typed R in a chain
typed CONH2 on one bond | typed CONH2 in a chain | typed COCH3 on one bond | typed COCH3 in a chain | typed N(CH3)2 on one bond
typed N(CH3)2 in a chain | typed B(OH)2 on one bond | typed B(OH)2 in a chain | typed Foo on one bond | typed Foo in a chain
imported aromatic pyrrole N-H | imported aromatic imidazole N-0-H | drawn Kekule pyrrole | imported OMe group still closed | ordinary O with stated zero H
wedged stereocenter | hashed stereocenter | E-2-butene | Z-2-butene | two stereocenters | zinc ion Zn2+ | magnesium ion Mg2+
sulfate 2- | iron ion Fe3+ | carbon with five bonds | neutral nitrogen with four bonds | tetramethylsilane | tetramethylgermane
tetramethylstannane | dimethyltelluride | trimethylaluminum | hexafluorophosphate | chlorine trifluoride | bromine pentafluoride | iodine pentafluoride | iodine heptafluoride
dative H3N to BH3 | dative Me3N to BF3 | dative pyridine to palladium | dative pyrrole N to zinc | dative thiolate to gold
dative selenolate to gold | dimethylphosphine oxide without its H | dimethylphosphine oxide with its H
dimethylphosphine oxide with stated H | sulfinyl with stated H | sulfinyl with explicit H | dimethylarsine oxide | seleninyl with one carbon
P with 4 single bonds and no charge | S with 3 single bonds and no charge | charged P on one carbon | charged S on one carbon
radical P on one carbon | radical S on one carbon
typed bare P with an oxo and two carbons | typed bare S with an oxo and one carbon | Ph3P bonded to palladium
Me2S bonded to palladium | thiolate C-S(-) bonded to palladium | dative Me3P to palladium | dative Me2P(=O) to palladium`.split(/ \| |\n/);

/** Every label-reading row by name. */
const LABEL_ROW_NAMES = ["typed Ac on a wedged stereocenter", "typed Pr on a wedged stereocenter", "typed Ts on a wedged stereocenter",
  "actinium on a wedged stereocenter", "praseodymium on a wedged stereocenter", "typed Ac beside a CH2 radical label",
  "typed Ac beside a CH3 radical label"];

let engine: RdkitMinimalModule;
let answers: RowAnswers[];
let KNOWN_GAPS: readonly KnownGap[];
let labelAnswers: { row: LabelReadingRow; answers: Record<LabelReaderId, string> }[];
const row = (id: string) => {
  const found = answers.find((candidate) => candidate.row.id === id);
  if (!found) throw new Error(`Missing test row ${id}`);
  return found;
};
beforeAll(async () => {
  installRealRdkitModuleLoader();
  engine = await ensureRdkit();
  const rows = await buildRows();
  answers = [];
  for (const item of rows) answers.push(await readRow(item, engine));
  KNOWN_GAPS = knownGaps(rows);
  labelAnswers = [];
  for (const row of buildLabelReadingRows()) labelAnswers.push({ row, answers: await readLabelRow(engine, row) });
}, 90_000);

afterAll(() => resetRdkitForTesting());

describe("one reading of a typed label on a stereocenter", () => {
  it("asks about exactly the listed drawings", () => {
    expect(labelAnswers.map(({ row }) => row.id)).toEqual(LABEL_ROW_NAMES);
  });

  it("states each drawing consistently by hand: its SMILES has the stated formula and R or S", () => {
    for (const { row } of labelAnswers) {
      const [formula, smilesAndCentre] = structureText(engine, row.smiles).split(": ");
      expect([formula, smilesAndCentre!.split("; ")[1]], row.id).toEqual([row.formula, row.descriptor ?? "no centre"]);
    }
  });

  it("gets the drawing's own answer from every reader it reaches: the group where typed, the element where it is one", () => {
    const failures = labelAnswers.flatMap(({ row, answers: read }) => LABEL_READER_IDS.flatMap((reader) => {
      const expected = expectedLabelText(engine, row, reader);
      return read[reader] === expected ? [] : [`${row.id} / ${reader}\n  answer today: ${read[reader]}\n  expected:     ${expected}`];
    }));
    expect(failures).toEqual([]);
  });
});

describe("chemistry agreement", () => {
  it("asks about exactly the listed drawings", () => {
    expect(answers.map((answer) => answer.row.id)).toEqual(ROW_NAMES);
  });

  it("agrees atom by atom with what each row expects, except for recorded gaps", () => {
    assertAgreement(answers, KNOWN_GAPS, FILE_BOND_GAPS, PRESENTATION_GAPS,
      [ELEMENT_MEASUREMENT_GAPS, ELEMENT_METAL_MEASUREMENT_GAPS, METAL_MEASUREMENT_GAPS]);
  });

  it("checks the hand-written atoms and bonds without a product reader", () => {
    assertExpectationConsistency(answers.map(({ row: source }) => source));
  });

  it("fills P, S, As and Se to the valence the engine fills them to, at every charge, bond sum and radical count", async () => {
    const pad = (value: number) => String(value).padStart(3), at = (value: number) => value.toFixed(4).padStart(10);
    // Once with carbon on every bond, once with palladium on the first: the drawing's own count for that atom.
    const measure = async (first: "C" | "Pd", sums: readonly number[]) => {
      const differs: string[] = [], radicalDiffs: string[] = [], chargeDiffs: string[] = [];
      let answered = 0;
      for (const element of ["P", "S", "As", "Se"] as const) for (const charge of [-2, -1, 0, 1, 2]) {
        const onMetal = first === "Pd" ? nativeBondOrderResolution(
          [element, first].map((symbol, index) => ({ id: index ? "m" : "x", element: symbol, formalCharge: 0, x: index, y: 0 })),
          [{ id: "b", fromAtomId: "x", toAtomId: "m", order: "single" }]) : undefined;
        for (const radicals of [0, 1, 2]) for (const sum of sums) {
          const text = ["", "", "", `${pad(sum + 1)}${pad(sum)}  0  0  0  0  0  0  0  0999 V2000`,
            ...Array.from({ length: sum + 1 }, (_unused, index) => `${at(index && Math.cos(index))}${at(index && Math.sin(index))}${at(0)} ${
              (index === 0 ? element : index === 1 ? first : "C").padEnd(3)} 0  0`),
            ...Array.from({ length: sum }, (_unused, index) => `  1${pad(index + 2)}  1  0`),
            ...(charge ? [`M  CHG  1   1 ${pad(charge)}`] : []), ...(radicals ? [`M  RAD  1   1 ${pad(radicals + 1)}`] : []),
            "M  END", ""].join("\n");
          const read = await computeStructureIdentifiers(text, { includeAtomStates: true });
          const state = read?.smilesAtomStates?.[read.smilesAtomOrder?.indexOf(0) ?? -1];
          if (state) answered += 1;
          // The engine refuses a bond sum above the largest allowed valence; the drawing counts no H there.
          const expected = state?.hydrogenCount ?? 0;
          const counted = onMetal ? nativeAtomOpenValenceCount({ id: "x" }, onMetal, element, sum, charge, radicals)
            : nativeOpenValenceCount(element, sum, charge, radicals);
          const prefix = `${element} ${charge} sum ${sum} radicals ${radicals}`;
          if (counted !== expected) differs.push(`${prefix}: ${counted}, engine ${expected}`);
          if (state && state.nRad !== radicals) radicalDiffs.push(`${prefix}: ${state.nRad}, expected ${radicals}`);
          if (state && state.formalCharge !== charge) chargeDiffs.push(`${prefix}: ${state.formalCharge}, expected ${charge}`);
        }
      }
      return { differs, radicals: radicalDiffs, charges: chargeDiffs, answered };
    };
    expect(await measure("C", [0, 1, 2, 3, 4, 5, 6])).toEqual({ differs: ELEMENT_MEASUREMENT_GAPS.counts,
      radicals: ELEMENT_MEASUREMENT_GAPS.radicals, charges: ELEMENT_MEASUREMENT_GAPS.charges, answered: 270 });
    expect(await measure("Pd", [1, 2, 3, 4, 5, 6])).toEqual({
      differs: [...METAL_MEASUREMENT_GAPS.counts, ...ELEMENT_METAL_MEASUREMENT_GAPS.counts],
      radicals: [...METAL_MEASUREMENT_GAPS.radicals, ...ELEMENT_METAL_MEASUREMENT_GAPS.radicals],
      charges: [...METAL_MEASUREMENT_GAPS.charges, ...ELEMENT_METAL_MEASUREMENT_GAPS.charges], answered: 232 });
  });

  it("states the one-bond groups as their expanded atoms and the in-chain groups like OMe and Ph", () => {
    for (const label of ["CONH2", "COCH3", "N(CH3)2", "B(OH)2"]) {
      expect(row(`typed ${label} in a chain`).row, label).toMatchObject({ expected: "C2H6: CH3 * CH3",
        fileBonds: ["1-2:1", "2-3:1"], badges: [`atom_002: ${label} attaches by 1 bond; this atom has 2.`] });
      expect(row(`typed ${label} on one bond`).row.expected, label).not.toContain("*");
    }
    expect(row("typed OMe in a chain").row.expected).toBe("C2H6: CH3 * CH3");
    expect(row("typed Foo in a chain").row.badges).toEqual(["atom_002: Foo isn't an element or a known group."]);
    expect(row("neutral nitrogen with four bonds").row.expected).toBe("C4H12N: N CH3 CH3 CH3 CH3");
  });

  // RDKit parses each hand-written SMILES; the formula is counted by ChemDraft's compositionFromRdkitJson over that parse,
  // and must be the one the row expects.
  it.each([["CONH2", "CC(N)=O"], ["COCH3", "CC(C)=O"], ["N(CH3)2", "CN(C)C"], ["B(OH)2", "CB(O)O"]])(
    "the expected formula of typed %s on one bond is that of its hand-written SMILES %s", (label, smiles) => {
      const source = row(`typed ${label} on one bond`).row;
      expect(structureText(engine, smiles).split(": ")[0]).toBe(source.expected.split(": ")[0]);
    });

  it.each([
    ["a repeated bond", "typed OMe on one bond", ["1-2:1", "2-3:1", "3-2:1"], /repeats expected bond 2-3/],
    ["a bond to itself", "typed OMe on one bond", ["1-2:1", "2-3:1", "3-3:1"], /to itself/],
    ["a bond past the last atom", "typed OMe on one bond", ["1-2:1", "2-3:1", "3-4:1"], /outside its 3 expected atoms/],
    ["an unreadable bond", "typed OMe on one bond", ["1-2:1", "2-3"], /unreadable expected bond/]
  ])("self-check: the guard rejects %s", (_name, id, fileBonds, message) => {
    expect(() => assertExpectationConsistency([{ ...row(id).row, fileBonds }])).toThrow(message);
  });

  it("self-check: a wrong bond order on a drawn bond fails, naming the bond", () => {
    const source = row("typed OMe on one bond").row;
    expect(() => assertExpectationConsistency([{ ...source, fileBonds: ["1-2:2", "2-3:1"] }]))
      .toThrow(/bond 1-2 to have order 2, but it is drawn single/);
  });

  it("self-check: rewiring Ph to a four-membered ring moves the methyl off its original attachment", () => {
    const source = row("typed Ph on one bond").row;
    const fileBonds = ["1-3:1", "3-4:2", "4-2:1", "2-5:2", "5-6:1", "6-7:2", "7-2:1"];
    expect(() => assertExpectationConsistency([{ ...source, fileBonds }])).toThrow(/drawn bond 1-2/);
  });

  it("self-check: a dative bond written from the other end is not the drawn one", () => {
    const source = row("dative H3N to BH3").row;
    expect(() => assertExpectationConsistency([{ ...source, fileBonds: ["2-1:dative"] }])).toThrow(/drawn bond 1-2/);
    expect(() => assertExpectationConsistency([{ ...source, fileBonds: ["1-2:1"] }])).toThrow(/drawn bond 1-2/);
  });

  it("self-check: an expanded group's extra bond must stay among its own atoms", () => {
    const source = row("typed Ph on one bond").row;
    const fileBonds = ["1-2:1", "1-3:2", "3-4:1", "4-5:2", "5-6:1", "6-7:2", "7-2:1"];
    expect(() => assertExpectationConsistency([{ ...source, fileBonds }])).toThrow(/outside its expanded group/);
  });

  it("self-check: a drawn H beyond the hydrogens its token states is refused", () => {
    const source = row("dimethylphosphine oxide with its H").row;
    expect(() => assertExpectationConsistency([{ ...source, expected: "C2H7OP: CH3 P CH3 O H" }]))
      .toThrow(/atom 2 has more drawn H than its token states/);
  });

  it.each([
    ["typed B(OH)2 on one bond", "CH4"],
    ["typed CONH2 in a chain", "C2H5NO"],
    ["dimethylphosphine oxide with its H", "C2H8OP"],
    ["heavy water", "H2O"],
    ["carbon-13 ethane", "C2H6"],
    ["typed CONH2 on one bond", "CH3"],
    ["typed Foo in a chain", "CH3"]
  ])("self-check: %s cannot have formula %s", (id, formula) => {
    const source = row(id).row, expected = source.expected.replace(/^[^:]+/, formula);
    expect(() => assertExpectationConsistency([{ ...source, expected }])).toThrow(/formula/);
  });

  it("does not count a suppressed valence badge", () => {
    const source = row("carbon with five bonds").row;
    expect(valenceBadges(source.molecule)).toEqual(source.badges);
    const suppressed = { ...source.molecule, atoms: source.molecule.atoms.map((atom) =>
      atom.id === "x" ? { ...atom, warningSuppressed: true as const } : atom) };
    expect(valenceBadges(suppressed)).toEqual([]);
  });

  it("keeps an imported closed group's members and attachment through visible export", () => {
    const source = row("imported OMe group still closed").row;
    const opened = openChemDraftPayload(exportDocumentToCdxml(source.document, { embedNativePayload: false }).contents);
    const molecule = opened.document?.pages[0]?.objects.find((object): object is MoleculeObject => object.type === "molecule");
    const group = molecule?.superatoms[0];
    const atomIds = group?.atomIds ?? [];
    expect(atomIds.map((id) => molecule?.atoms.find((atom) => atom.id === id)?.element)).toEqual(["O", "C"]);
    expect(group?.attachmentPoints[0]).toMatchObject({ kind: "atom", atomId: atomIds[0] });
  });

  const changed = (id: string, reader: ReaderId, change: (answer: ChemicalAnswer) => ReaderAnswer): RowAnswers => {
    const original = row(id), answer = original.answers[reader];
    if (answer.kind !== "chemistry") throw new Error("The self-check needs a chemical answer.");
    return { ...original, answers: { ...original.answers, [reader]: change(answer) } };
  };
  const gapsOf = (id: string) => KNOWN_GAPS.filter((gap) => gap.row === id);

  it("self-check: a reader that answered before cannot become refused silently", () => {
    const refused = changed("methane", "native SMILES", () => ({ kind: "refused", reason: "new refusal", notices: [] }));
    expect(() => assertAgreement([refused], [])).toThrow(/New chemistry disagreement: methane \/ native SMILES/);
  });

  it("self-check: moving one H between atoms with the same formula fails", () => {
    const moved = changed("two hydrogen-bearing parts", "native SMILES", (answer) => ({ ...answer, atoms: answer.atoms.map((atom, index) =>
      index === 1 ? { ...atom, hydrogens: 2 } : index === 3 ? { ...atom, hydrogens: 1 } : atom) }));
    expect(answerText(moved.answers["native SMILES"])).toBe("C2H9NO: CH3 OH2 CH3 NH");
    expect(() => assertAgreement([moved], [])).toThrow(/New chemistry disagreement/);
  });

  it("self-check: a change beside a recorded gap, in an atom or a warning, fails", () => {
    const id = "typed Foo on one bond";
    expect(() => assertAgreement([row(id)], gapsOf(id))).not.toThrow();
    const atom = changed(id, "native SMILES", (answer) => ({ ...answer, atoms: answer.atoms.map((state) => ({ ...state, charge: 1 })) }));
    expect(() => assertAgreement([atom], gapsOf(id))).toThrow(/Known gap changed/);
    const silent = changed(id, "Copy As SMILES", (answer) => ({ ...answer, notices: [] }));
    expect(() => assertAgreement([silent], gapsOf(id))).toThrow(/Known gap changed/);
  });

  it("self-check: a change beside a recorded presentation gap fails", () => {
    const id = "hexafluorophosphate", gaps = PRESENTATION_GAPS.filter((gap) => gap.row === id);
    expect(() => assertAgreement([row(id)], gapsOf(id), [], gaps)).not.toThrow();
    expect(() => assertAgreement([{ ...row(id), badges: ["different"] }], gapsOf(id), [], gaps)).toThrow(/Known presentation gap changed/);
    const diagnostic = row(id).badges[0]!.replace("valence 6", "valence 5");
    expect(() => assertAgreement([{ ...row(id), badges: [diagnostic] }], gapsOf(id), [], gaps))
      .toThrow(/Known presentation gap changed/);
    expect(() => assertAgreement([{ ...row(id), badges: [] }], gapsOf(id), [], gaps)).toThrow(/Known presentation gap no longer exists/);
  });

  it("self-check: presentation lists compare their lengths, entries and boundaries exactly", () => {
    const id = "typed CONH2 in a chain", gaps = PRESENTATION_GAPS.filter((gap) => gap.row === id);
    expect(() => assertAgreement([{ ...row(id), badges: [""] }], gapsOf(id), [], gaps)).toThrow(/Known presentation gap changed/);
    const split = gaps.map((gap) => gap.kind === "badges" ? { ...gap, answer: ["a", "b"] } : gap);
    expect(() => assertAgreement([{ ...row(id), badges: ["a|b"] }], gapsOf(id), [], split)).toThrow(/Known presentation gap changed/);
  });

  it("self-check: measurement gap metadata requires a real date and a reason", () => {
    expect(() => assertAgreement([], [], [], [], [{ ...ELEMENT_MEASUREMENT_GAPS, date: "2026-02-30" }]))
      .toThrow(/Measurement gap 1 lacks a real date or a reason/);
    expect(() => assertAgreement([], [], [], [], [{ ...ELEMENT_MEASUREMENT_GAPS, why: "No sentence" }]))
      .toThrow(/Measurement gap 1 lacks a real date or a reason/);
  });

  it("self-check: a gap for an unknown row fails", () => {
    expect(() => assertAgreement(answers.slice(0, 1), [{ row: "a row that does not exist", reader: "canvas", answer: "anything",
      why: "This self-check requires an unknown row to be rejected.", date: "2026-12-25" }])).toThrow(/Known gap names unknown row/);
  });

  it("self-check: a repeated warning is a change", () => {
    const id = "typed Foo on one bond";
    const repeated = changed(id, "native SMILES", (answer) => ({ ...answer, notices: [...answer.notices, answer.notices[0]!] }));
    expect(() => assertAgreement([repeated], gapsOf(id))).toThrow(/Known gap changed/);
  });

  it("self-check: duplicate file-bond gap keys fail", () => {
    const id = "typed OMe on one bond", gap = FILE_BOND_GAPS.find((candidate) => candidate.row === id && candidate.reader === "CDXML")!;
    expect(() => assertAgreement([row(id)], gapsOf(id), [gap, { ...gap, answer: "1-2:2" }])).toThrow(/Duplicate known file-bond gap/);
  });

  it("self-check: every CDX bond order is read and an unknown one fails", () => {
    const orders = new Map([[0x0001, "1"], [0x0002, "2"], [0x0004, "3"], [0x0008, "4"], [0x0010, "5"], [0x0020, "6"],
      [0x0040, "0.5"], [0x0080, "1.5"], [0x0100, "2.5"], [0x0200, "3.5"], [0x0400, "4.5"], [0x0800, "5.5"],
      [0x1000, "dative"], [0x2000, "ionic"], [0x4000, "hydrogen"], [0x8000, "threecenter"], [0xffff, "any"]]);
    for (const [value, expected] of orders) expect(rawCdxBondOrder(value)).toBe(expected);
    expect(rawCdxBondOrder(0x0003)).toBe("1 2");
    expect(() => rawCdxBondOrder(0x00400000)).toThrow(/Unknown CDX bond order/);
    expect(() => rawCdxBondOrder(0)).toThrow(/Unknown CDX bond order/);
  });

  it("self-check: V2000 snapshots include inline charge and radical codes", () => {
    const at = (value: number) => value.toFixed(4).padStart(10);
    const text = ["", "  ChemDraft", "", "  2  0  0  0  0  0  0  0  0  0999 V2000",
      `${at(0)}${at(0)}${at(0)} C   0  3  0  0  0  5`, `${at(1)}${at(0)}${at(0)} O   0  4  0  0  0  0`,
      "M  END", ""].join("\n");
    expect(writtenMolfile(text)).toBe("C CHG=1 VAL=5; O RAD=2; bonds ");
  });

  it("self-check: V3000 bond ends use atom positions and only the BOND block", () => {
    const text = ["", "  ChemDraft", "", "  0  0  0  0  0  0  0  0  0  0999 V3000",
      "M  V30 BEGIN CTAB", "M  V30 COUNTS 2 1 0 0 0", "M  V30 BEGIN ATOM",
      "M  V30 20 C 0 0 0 0", "M  V30 50 O 1 0 0 0", "M  V30 END ATOM", "M  V30 BEGIN BOND",
      "M  V30 1 2 20 50 CFG=1", "M  V30 END BOND", "M  V30 99 3 20 50 CFG=2", "M  V30 END CTAB", "M  END", ""].join("\n");
    expect(writtenMolfile(text)).toBe("C; O; bonds 1-2:2:1");
  });
});

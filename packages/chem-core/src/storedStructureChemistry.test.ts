import { describe, expect, it } from "vitest";
import { createEmptyDocument, readDocument, retiredChemistryMessage, serializeDocument, withoutDeletedPartRecords, type MoleculeObject,
  type RetiredPartRecord } from "./index";
import { storedStructureChemistry, storedStructuresChemistry } from "./storedStructureChemistry";

/** A CDXML source node as the codec keeps it, with one hidden node and one hidden bond carrying `node` and `bond`. */
const source = (node: Record<string, string> = {}, bond: Record<string, string> = {}) => ({
  name: "n", attrs: { id: "5", NodeType: "Fragment" }, text: "", kids: [
    { name: "t", attrs: { p: "1 2" }, text: "", kids: [{ name: "s", attrs: { font: "3", size: "10" }, kids: [], text: "OMe" }] },
    { name: "fragment", attrs: { id: "7" }, text: "", kids: [
      { name: "n", attrs: { id: "20", p: "0 0", ...node }, kids: [], text: "" },
      { name: "n", attrs: { id: "21", p: "10 0", Element: "8" }, kids: [], text: "" },
      { name: "b", attrs: { id: "22", B: "20", E: "21", ...bond }, kids: [], text: "" }] }]
});

/** A V2000 molfile of two atoms, the first with mass difference `mass` and charge code `charge`. */
const v2000 = (mass = " 0", charge = "  0") => [
  "", "  ChemDraft", "",
  "  2  1  0  0  0  0  0  0  0  0999 V2000",
  `    0.0000    0.0000    0.0000 C  ${mass}${charge}  0  0  0  0  0  0  0  0  0  0`,
  "    1.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "  1  2  1  0  0  0  0",
  "M  END"].join("\n");

describe("storedStructureChemistry reads each format by its fields", () => {
  it.each([
    ["a hidden wedge (WedgeBegin)", source({}, { Display: "WedgeBegin" }), "stereochemistry"],
    ["a hidden hashed wedge (WedgedHashEnd)", source({}, { Display: "WedgedHashEnd" }), "stereochemistry"],
    ["an element-list query node", source({ NodeType: "ElementList", ElementList: "6 7" }), "a query"],
    ["a ring-topology bond query", source({}, { Topology: "Ring" }), "a query"],
    ["a reaction inversion", source({ RxnStereo: "Inversion" }), "a reaction"],
    ["deuterium written as Element=\"D\"", source({ Element: "D" }), "an isotope"],
    ["a carbon-13", source({ Isotope: "13" }), "an isotope"],
    ["a charge", source({ Charge: "-1" }), "a charge"],
    ["a radical", source({ Radical: "Doublet" }), "a radical"],
    ["an enhanced stereo group", source({ EnhancedStereoType: "And" }), "stereochemistry"],
    ["a stated hand", source({ AS: "R" }), "stereochemistry"],
    ["an R-group", source({ GenericNickname: "R1" }), "an R-group"]
  ])("CDXML: %s", (_name, tree, found) => {
    expect(storedStructureChemistry(tree)).toBe(found);
  });

  it("CDXML: no warning for values that say nothing", () => {
    expect(storedStructureChemistry(source({ Charge: "0", Radical: "None", EnhancedStereoType: "None", AS: "N", Isotope: "0" },
      { Order: "2", Display: "Solid", BS: "N", Topology: "Unspecified", RxnParticipation: "Unspecified" }))).toBeUndefined();
  });

  it("CDXML: every shape a node is kept in", () => {
    expect(storedStructureChemistry({ name: "n", attributes: { Isotope: "2" }, children: [] })).toBe("an isotope");
    expect(storedStructureChemistry([{ n: [{ b: [], ":@": { Display: "WedgeBegin" } }], ":@": {} }])).toBe("stereochemistry");
  });

  it.each([
    ["C/C=C/C", "stereochemistry"], ["C\\C=C\\C", "stereochemistry"], ["C[C@H](N)O", "stereochemistry"], ["C[C@@H](N)O", "stereochemistry"],
    ["[13CH3]O", "an isotope"], ["[2H]C", "an isotope"], ["C[O-]", "a charge"], ["*C", "an R-group"], ["[R1]C", "an R-group"],
    ["[C,N]C", "a query"], ["CC(=O)O", undefined], ["[Ti]Cl", undefined], ["[CH4+0]", undefined]
  ])("SMILES %s", (smiles, found) => {
    expect(storedStructureChemistry(smiles, "smiles")).toBe(found);
  });

  it.each([
    // A radical: a bracket atom that states fewer hydrogens and bonds than its element's lowest valence.
    ["[CH3]", "a radical"], ["[CH2]C", "a radical"], ["C[O]", "a radical"], ["[NH2]", "a radical"], ["C[CH2]", "a radical"],
    ["C[CH2]C", undefined], ["[CH3]C", undefined], ["CC[CH]=C", undefined], ["C[N](C)C", undefined], ["[CH2]=C", undefined],
    ["C1CC[CH2]C1", undefined], ["C1=CC=CC=C1", undefined], ["[nH]1cccc1", undefined], ["[Na+].[Cl-]", "a charge"],
    // An atom map of 0 is no map; any other is a reaction's.
    ["C[CH2:0]C", undefined], ["C[CH2:7]C", "a reaction"], ["[CH3:0]", "a radical"], ["[CH4:12]", "a reaction"],
    // A bond mark is no chemistry unless it is a stereo mark; "=" and "#" are bonds.
    ["C=C", undefined], ["C#N", undefined], ["F/C=C/F", "stereochemistry"], ["C%10CC%10", undefined], ["C%(100)CC%(100)", undefined],
    // A reaction.
    ["CC>>CO", "a reaction"], ["CC>[Pd]>CO", "a reaction"]
  ])("SMILES %s, read bond by bond: %s", (smiles, found) => {
    expect(storedStructureChemistry(smiles, "smiles")).toBe(found);
  });

  it.each([
    // Text it cannot read says so: a bracket never closed, a ring never closed, a character no SMILES has.
    ["C[", "content ChemDraft cannot read"], ["C1CC", "content ChemDraft cannot read"], ["C)C", "content ChemDraft cannot read"],
    ["C{C}", "content ChemDraft cannot read"], ["[CH4:x]", "content ChemDraft cannot read"], ["C%1", "content ChemDraft cannot read"],
    // The first word is the structure; a name after it says nothing, but a CXSMILES extension may state a radical, a label or a stereo group.
    ["CCO ethanol", undefined], ["CCO   a name, with more words", undefined], ["CC(=O)O |$;;;_R1$|", "content ChemDraft cannot read"],
    ["C[C@H](N)O |&1:1|", "stereochemistry, content ChemDraft cannot read"]
  ])("SMILES %s that is not all read", (smiles, found) => {
    expect(storedStructureChemistry(smiles, "smiles")).toBe(found);
    // And when the format is not stated and the text is one word, it is read as SMILES all the same.
    if (!/\s/.test(smiles)) expect(storedStructureChemistry(smiles)).toBe(found);
  });

  it("SMILES: 50,000 '[' with no ']', and 50,000 brackets that close, are read in one pass each", () => {
    const time = (text: string) => {
      let found: string | undefined, best = Infinity;
      for (let run = 0; run < 5; run += 1) {
        const start = performance.now();
        found = storedStructureChemistry(text, "smiles");
        best = Math.min(best, performance.now() - start);
      }
      return { found, time: best };
    };
    const open = time("[".repeat(50_000)), closed = time("[CH4]".repeat(50_000)), wide = time("[".repeat(200_000));
    expect(open.found).toBe("content ChemDraft cannot read");
    expect(closed.found).toBeUndefined();
    // Linear: milliseconds. A pattern that looked for the closing bracket from each opening one took about 3 s here.
    expect(open.time).toBeLessThan(500);
    expect(closed.time).toBeLessThan(500);
    // Four times the text must not cost sixteen times: a ceiling of its own, no ratio of two clock readings (best of five
    // each, so a pause cannot decide). Linear is a few milliseconds; the square would be tens of seconds at this size.
    expect(wide.time).toBeLessThan(2_000);
  });

  it("CDXML: an aromatic bond is a known order, in either case; a list of orders is a query", () => {
    expect(storedStructureChemistry(source({}, { Order: "aromatic" }))).toBeUndefined();
    expect(storedStructureChemistry(source({}, { Order: "Aromatic" }))).toBeUndefined();
    expect(storedStructureChemistry(source({}, { Order: "1.5" }))).toBeUndefined();
    expect(storedStructureChemistry(source({}, { Order: "1 2" }))).toBe("a query");
    expect(storedStructureChemistry(source({}, { Order: "resonant" }))).toBe("a query");
  });

  it("CDXML: both forms of a source node are read, since the writer prefers the second", () => {
    const quiet = source(), loud = { name: "n", attributes: { NodeType: "Fragment" }, children: [{ name: "n", attributes: { Isotope: "13" }, children: [] }] };
    expect(storedStructureChemistry(quiet)).toBeUndefined();
    expect(storedStructuresChemistry([[quiet], [loud]])).toBe("an isotope");
    expect(storedStructuresChemistry([[quiet], [undefined]])).toBeUndefined();
  });

  it("molfile V2000: the isotope and charge codes of an atom line, not only its property lines", () => {
    expect(storedStructureChemistry(v2000(), "molfile-v2000")).toBeUndefined();
    expect(storedStructureChemistry(v2000(" 1"), "molfile-v2000")).toBe("an isotope");
    expect(storedStructureChemistry(v2000(" 0", "  3"), "molfile-v2000")).toBe("a charge");
    expect(storedStructureChemistry(v2000(" 0", "  4"), "molfile-v2000")).toBe("a radical");
    expect(storedStructureChemistry(`${v2000().replace("M  END", "M  CHG  1   1  -1\nM  END")}`)).toBe("a charge");
    expect(storedStructureChemistry(`${v2000().replace("M  END", "M  CHG  1   1   0\nM  END")}`)).toBeUndefined();
  });

  it("molfile V2000: the atom-to-atom map (columns 61 to 63), inversion or retention (64 to 66) and exact change (67 to 69) of an atom line", () => {
    /** The molfile with the first atom's ten three-column fields after its charge (parity to exact change) as given. */
    const withText = (...fields: string[]) => {
      const lines = v2000().split("\n");
      lines[4] = `    0.0000    0.0000    0.0000 C   0  0${fields.map(field => field.padStart(3)).join("")}`;
      return lines.join("\n");
    };
    const withFields = (...values: number[]) => withText(...values.map(String));
    expect(storedStructureChemistry(withFields(0, 0, 0, 0, 0, 0, 0, 0, 0, 0), "molfile-v2000")).toBeUndefined();
    expect(storedStructureChemistry(withFields(0, 0, 0, 0, 0, 0, 0, 5, 0, 0), "molfile-v2000")).toBe("a reaction");
    expect(storedStructureChemistry(withFields(0, 0, 0, 0, 0, 0, 0, 0, 1, 0), "molfile-v2000")).toBe("a reaction");
    expect(storedStructureChemistry(withFields(0, 0, 0, 0, 0, 0, 0, 0, 2, 0), "molfile-v2000")).toBe("a reaction");
    expect(storedStructureChemistry(withFields(0, 0, 0, 0, 0, 0, 0, 0, 0, 1), "molfile-v2000")).toBe("a reaction");
    // A field that is no number may be anything.
    expect(storedStructureChemistry(withText("0", "0", "0", "0", "0", "0", "0", "xx", "0", "0"), "molfile-v2000")).toBe("content ChemDraft cannot read");
  });

  it("molfile V3000, and a text in no format it reads, which may hold anything", () => {
    const v3000 = (atom: string) => ["", "  ChemDraft", "", "  0  0  0  0  0  0  0  0  0  0999 V3000", "M  V30 BEGIN CTAB",
      "M  V30 BEGIN ATOM", `M  V30 1 ${atom}`, "M  V30 END ATOM", "M  V30 END CTAB", "M  END"].join("\n");
    expect(storedStructureChemistry(v3000("C 0 0 0 0"), "molfile-v3000")).toBeUndefined();
    expect(storedStructureChemistry(v3000("C 0 0 0 0 MASS=13"), "molfile-v3000")).toBe("an isotope");
    expect(storedStructureChemistry(v3000("C 0 0 0 0 CHG=0"), "molfile-v3000")).toBeUndefined();
    expect(storedStructureChemistry(v3000("C 0 0 0 0 CHG=1 CFG=2"), "molfile-v3000")).toBe("a charge, stereochemistry");
    expect(storedStructureChemistry("an opaque note from another program", "unknown")).toBe("content ChemDraft cannot read");
  });
});

describe("the warning on opening a file whose dead group's record is retired", () => {
  const opened = (unknown: Record<string, unknown>, superatoms: MoleculeObject["superatoms"] = []) => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    file.pages[0].objects.push({ id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "",
      structureFormat: "unknown", atoms: [{ id: "a", element: "C", x: 0, y: 0, formalCharge: 0 }], bonds: [], superatoms, rGroups: [],
      compatibility: { warnings: [], unknown } });
    return readDocument(file).warnings.filter(({ code }) => code === "NATIVE_DELETED_PART_RECORDS_RETIRED").map(({ message }) => message);
  };

  it("names a hidden wedge, and says nothing for default values", () => {
    expect(opened({ cdxmlAbbreviations: [{ atomIds: ["dead"], expanded: false, source: source({}, { Display: "WedgeBegin" }) }] }))
      .toEqual([expect.stringContaining('the structure stored for group "OMe" (stereochemistry)')]);
    expect(opened({ cdxmlAbbreviations: [{ atomIds: ["dead"], expanded: false,
      source: source({ Charge: "0", Radical: "None", EnhancedStereoType: "None" }) }] })).toEqual([]);
  });

  it("names a V2000 atom-line charge of a group's stored structure", () => {
    expect(opened({}, [{ label: "OMe", atomIds: ["dead"], expandedStructureFormat: "molfile-v2000", expandedStructure: v2000(" 0", "  3"),
      attachmentPoints: [], warnings: [] }])).toEqual([expect.stringContaining('the structure stored for group "OMe" (a charge)')]);
  });

  it("names the first twelve and says how many more", () => {
    const retired = Array.from({ length: 19 }, (_, index) => ({ record: "atomQueryIds", kind: "atom" as const, part: `q${index}`, chemistry: "a query" }));
    expect(retiredChemistryMessage("m", retired)).toMatch(/a query of atom q11 \(atomQueryIds\), and 7 more\. /);
  });
});

describe("a stored structure is read only for a caller that asks what was retired", () => {
  /** A molecule with a group that lost an atom (its stored structure holds a carbon-13) and a dead group's source record. */
  const molecule = (source: unknown, sourceNode?: unknown): MoleculeObject => ({
    id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
    atoms: [{ id: "a", element: "C", x: 0, y: 0, formalCharge: 0 }], bonds: [], rGroups: [],
    superatoms: [{ label: "OMe", atomIds: ["a", "dead"], expandedStructure: "[13CH3]O", expandedStructureFormat: "smiles", attachmentPoints: [], warnings: [] }],
    compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [{ atomIds: ["dead"], expanded: false, source, ...(sourceNode ? { sourceNode } : {}) }] } }
  });

  it("a read of a file (a collector) reads the structures and names what each held", () => {
    const retired: RetiredPartRecord[] = [];
    const cleaned = withoutDeletedPartRecords(molecule(source({ Isotope: "13" })), { retired });
    expect(cleaned.superatoms[0]!.expandedStructure).toBeUndefined();
    expect(retired.map(({ record, chemistry }) => [record, chemistry])).toEqual([["superatoms", "an isotope"], ["cdxmlAbbreviations", "an isotope"]]);
  });

  it("an edit (no collector) looks into no structure at all, and a read looks into the source node", () => {
    let looked = 0;
    const spy = new Proxy({ name: "n", attrs: { id: "5" }, kids: [], text: "" }, { ownKeys(target) { looked += 1; return Reflect.ownKeys(target); } });
    withoutDeletedPartRecords(molecule(spy));
    expect(looked).toBe(0);
    withoutDeletedPartRecords(molecule(spy), { retired: [] });
    expect(looked).toBeGreaterThan(0);
  });

  it("a group retired from a file whose parser's view states a stereo mark the codec's tree does not is named for it", () => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    const ordered = { name: "n", attributes: { id: "5" }, children: [{ name: "b", attributes: { Display: "WedgeBegin" }, children: [] }] };
    file.pages[0].objects.push({ id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "",
      structureFormat: "unknown", atoms: [{ id: "a", element: "C", x: 0, y: 0, formalCharge: 0 }], bonds: [], superatoms: [], rGroups: [],
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [{ atomIds: ["dead"], expanded: false, source: source(), sourceNode: ordered }] } } });
    const messages = readDocument(file).warnings.filter(({ code }) => code === "NATIVE_DELETED_PART_RECORDS_RETIRED").map(({ message }) => message);
    expect(messages).toEqual([expect.stringContaining("(stereochemistry)")]);
  });
});

const UNREADABLE = "content ChemDraft cannot read";

/** A V3000 molfile with the given atom and bond lines (without their "M  V30 " prefix), and the counts they make. */
const v3000Molfile = (atoms: string[], bonds: string[] = [], counts = `COUNTS ${atoms.length} ${bonds.length} 0 0 0`) => [
  "", "  ChemDraft", "", "  0  0  0  0  0  0  0  0  0  0999 V3000", "M  V30 BEGIN CTAB", `M  V30 ${counts}`,
  "M  V30 BEGIN ATOM", ...atoms.map(line => `M  V30 ${line}`), "M  V30 END ATOM",
  "M  V30 BEGIN BOND", ...bonds.map(line => `M  V30 ${line}`), "M  V30 END BOND", "M  V30 END CTAB", "M  END"].join("\n");

describe("text that cannot be parsed is never read as no chemistry", () => {
  it.each([["\n", "LF"], ["\r\n", "CRLF"], ["\r", "bare CR"]])("molfiles with %j line ends (%s) are parsed", end => {
    expect(storedStructureChemistry(v2000().replaceAll("\n", end), "molfile-v2000")).toBeUndefined();
    expect(storedStructureChemistry(v2000(" 0", "  3").replaceAll("\n", end), "molfile-v2000")).toBe("a charge");
    expect(storedStructureChemistry(v3000Molfile(["1 C 0 0 0 0 CHG=1"]).replaceAll("\n", end), "molfile-v3000")).toBe("a charge");
  });

  it("a structure whose reading throws is unreadable, and nothing is thrown", () => {
    const hostile = new Proxy({}, { ownKeys() { throw new Error("no"); } });
    expect(storedStructureChemistry(hostile)).toBe(UNREADABLE);
    expect(storedStructuresChemistry([[hostile], ["[13CH4]", "smiles"]])).toBe(`an isotope, ${UNREADABLE}`);
  });

  const lines = v2000().split("\n");
  const withLine = (index: number, line: string) => lines.map((was, at) => at === index ? line : was).join("\n");
  it.each([
    ["the tag alone", "V2000"],
    ["no counts", "\n\n\nV2000\nM  END"],
    ["counts that are no numbers", withLine(3, " xx  y  0  0  0  0  0  0  0  0999 V2000")],
    ["a blank bond count", withLine(3, "  2     0  0  0  0  0  0  0  0999 V2000")],
    ["fewer atom lines than the count", withLine(3, "  9  1  0  0  0  0  0  0  0  0999 V2000")],
    ["fewer bond lines than the count", withLine(3, "  2  9  0  0  0  0  0  0  0  0999 V2000")],
    ["cut off after the counts", lines.slice(0, 4).join("\n")],
    ["cut off before the end line", lines.slice(0, -1).join("\n")],
    ["an atom line that is none", withLine(4, "garbage")],
    ["a bond line that is none", withLine(6, "garbage")],
    ["more bond lines than the count", withLine(6, "  1  2  1  0  0  0  0\n  1  2  1  1  0  0  0")],
    ["a cut-off property line", v2000().replace("M  END", "M  CHG  1   1\nM  END")]
  ])("molfile V2000: %s", (_name, text) => {
    for (const format of ["molfile-v2000", "unknown", undefined]) expect(storedStructureChemistry(text, format)).toContain(UNREADABLE);
  });

  it("\"V2000\" stated to be SMILES is unreadable too", () => {
    expect(storedStructureChemistry("V2000", "smiles")).toContain(UNREADABLE);
  });

  it("a lone neutral bracket hydrogen is a radical; bonded or charged it is not", () => {
    expect(storedStructureChemistry("[H]", "smiles")).toBe("a radical");
    expect(storedStructureChemistry("C.[H]", "smiles")).toBe("a radical");
    expect(storedStructureChemistry("[H][H]", "smiles")).toBeUndefined();
    expect(storedStructureChemistry("[H]C", "smiles")).toBeUndefined();
    expect(storedStructureChemistry("[H+]", "smiles")).toBe("a charge");
  });

  it.each(["CC(", "CC=", "CC#", "C(=)C", "C=.C", "=CC", "CC=(", "C-"])("SMILES %s: a branch open or a bond awaiting an atom", smiles => {
    expect(storedStructureChemistry(smiles, "smiles")).toBe(UNREADABLE);
  });

  it.each(["CC(C)C", "CC(=O)O", "C=1CCCCC=1", "C1CCCCC=1", "C(C(C))C"])("SMILES %s: closed branches and bonds say nothing", smiles => {
    expect(storedStructureChemistry(smiles, "smiles")).toBeUndefined();
  });

  it("molfile V3000: the control, with neutral values", () => {
    expect(storedStructureChemistry(v3000Molfile(["1 C 0 0 0 0 CHG=0 MASS=0 RAD=0 CFG=0 VAL=-1 HCOUNT=0", "2 O 1 0 0 0 VAL=2"],
      ["1 1 1 2 CFG=0"]), "molfile-v3000")).toBeUndefined();
  });

  it.each([
    ["the tag alone", "V3000"],
    ["an atom line that is none", v3000Molfile(["1 garbage"])],
    ["a bond line that is none", v3000Molfile(["1 C 0 0 0 0"], ["1 garbage"])],
    ["a bond type there is not", v3000Molfile(["1 C 0 0 0 0", "2 C 1 0 0 0"], ["1 99 1 2"])],
    ["an unknown atom property", v3000Molfile(["1 C 0 0 0 0 FutureChemistry=7"])],
    ["ATTCHORD", v3000Molfile(["1 C 0 0 0 0 ATTCHORD=(4 1 Al 2 Br)"])],
    ["CLASS", v3000Molfile(["1 C 0 0 0 0 CLASS=AA"])],
    ["a word that is no property", v3000Molfile(["1 C 0 0 0 0 garbage"])],
    ["an unknown bond property", v3000Molfile(["1 C 0 0 0 0", "2 C 1 0 0 0"], ["1 1 1 2 ENDPTS=(2 1 2)"])],
    ["fewer atom lines than the count", v3000Molfile(["1 C 0 0 0 0"], [], "COUNTS 2 0 0 0 0")],
    ["a counts line that is none", v3000Molfile(["1 C 0 0 0 0"], [], "COUNTS x y")],
    ["a block never closed", v3000Molfile(["1 C 0 0 0 0"]).replace("M  V30 END CTAB\n", "")],
    ["no end line", v3000Molfile(["1 C 0 0 0 0"]).replace("\nM  END", "")]
  ])("molfile V3000: %s", (_name, text) => {
    expect(storedStructureChemistry(text, "molfile-v3000")).toContain(UNREADABLE);
  });

  it.each([{ NodeType: "FutureQuery" }, { NodeType: "15" }])("CDXML: an unknown node type %o", node => {
    expect(storedStructureChemistry(source(node))).toBe(UNREADABLE);
  });

  it.each<Record<string, string>>([{ Display: "FutureStereo" }, { Display2: "FutureStereo" }, { Display: "15" }])("CDXML: an unknown bond display %o", bond => {
    expect(storedStructureChemistry(source({}, bond))).toBe(UNREADABLE);
  });

  it("CDXML: known node types and bond displays that say nothing stay quiet", () => {
    for (const NodeType of ["Unspecified", "Element", "Nickname", "Fragment", "Formula", "ExternalConnectionPoint", "Monomer", "1", "5"]) {
      expect(storedStructureChemistry(source({ NodeType })), NodeType).toBeUndefined();
    }
    for (const Display of ["Solid", "Dash", "Bold", "Dot", "DashDot", "DottedHydrogen", "0"]) {
      expect(storedStructureChemistry(source({}, { Display, Display2: Display })), Display).toBeUndefined();
    }
  });
});

describe("opening a file asks about a retired group's stored text", () => {
  const read = (expandedStructure: string, expandedStructureFormat: "molfile-v2000" | "smiles") => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    file.pages[0].objects.push({ id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "",
      structureFormat: "unknown", atoms: [{ id: "a", element: "C", x: 0, y: 0, formalCharge: 0 }], bonds: [], rGroups: [],
      superatoms: [{ label: "OMe", atomIds: ["dead"], expandedStructure, expandedStructureFormat, attachmentPoints: [], warnings: [] }],
      compatibility: { warnings: [], unknown: {} } });
    return readDocument(file).warnings.filter(({ code }) => code === "NATIVE_DELETED_PART_RECORDS_RETIRED").map(({ message }) => message);
  };

  it("a bare-CR V2000 molfile does not stop the file opening, and is named", () => {
    expect(read(v2000(" 0", "  3").replaceAll("\n", "\r"), "molfile-v2000"))
      .toEqual([expect.stringContaining('the structure stored for group "OMe" (a charge)')]);
  });

  it.each([["V2000", "molfile-v2000"], ["CC(", "smiles"]] as const)("unsure means warn: %s", (text, format) => {
    expect(read(text, format)).toEqual([expect.stringContaining(`the structure stored for group "OMe" (${UNREADABLE})`)]);
  });

  it("an LF V2000 molfile that states nothing goes without a warning", () => {
    expect(read(v2000(), "molfile-v2000")).toEqual([]);
  });
});

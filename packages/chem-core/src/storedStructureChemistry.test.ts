import { describe, expect, it } from "vitest";
import { CDXML_SOURCE_FORMAT as WRITER_SOURCE_FORMAT, isOwnEmptyGroupStructure, openChemDraftPayload, writtenGroupMolecules } from "@chemdraft/cdx-compat";
import { applyPatch, createDocumentHistory, createEmptyDocument, moleculeToMolfileV2000, moleculeToMolfileV3000, readDocument,
  retiredChemistryMessage, serializeDocument, undo, withoutDeletedPartRecords, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject,
  type RetiredPartRecord } from "./index";
import { CDXML_SOURCE_FORMAT } from "./deletedPartRecords";
import { storedSourceNames, storedStructureNames } from "./storedStructureChemistry";

type Group = MoleculeObject["superatoms"][number];
type Format = Group["expandedStructureFormat"];

const atom = (id: string, element = "C", changes: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element, x: 0, y: 0, formalCharge: 0, ...changes });
const bond = (id: string, fromAtomId: string, toAtomId: string, order: MoleculeBond["order"] = "single"): MoleculeBond =>
  ({ id, fromAtomId, toAtomId, order });
const molecule = (changes: Partial<MoleculeObject> = {}): MoleculeObject => ({
  id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
  atoms: [atom("a")], bonds: [], superatoms: [], rGroups: [], compatibility: { warnings: [], unknown: {} }, ...changes
});
/** A document file holding the molecule exactly as given, as a version that never cleaned it would have saved it. */
const file = (object: MoleculeObject) => {
  const saved = JSON.parse(serializeDocument(createEmptyDocument()));
  saved.pages[0].objects.push(JSON.parse(JSON.stringify(object)));
  return saved;
};
const moleculeOf = (document: ChemDraftDocument) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const REMOVED = "the structure stored for a group was removed, because an edit deleted or replaced atoms of it";
const UNREAD = "it could not be read, so it may have held chemistry";
const UNCHECKED = "it could not be checked, so it may have held chemistry";
/** What an edit says of the hidden structures it removed. It is never stored in the molecule, so it is read from what the edit reported. */
const said = (retired: RetiredPartRecord[], id = "m") => retiredChemistryMessage(id, retired);
/** The molecule drawn, then atom "b" of it deleted, as the user's edit; with ChemDraft's writer handed in unless `writer` is false. */
const withoutB = (object: MoleculeObject, writer = true) => {
  const empty = createEmptyDocument();
  const retired: RetiredPartRecord[] = [];
  const drawn = applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object });
  const edited = applyPatch(drawn, { op: "updateObject", objectId: "m", changes: { atoms: object.atoms.filter(({ id }) => id !== "b") } },
    { retired, ...(writer ? { isOwnEmptyStructure: isOwnEmptyGroupStructure } : {}) });
  return { drawn, edited, retired, message: said(retired) };
};
/** Nothing of an edit's warning is in the molecule or in the file saved from it. */
const nothingStored = (document: ChemDraftDocument) => {
  const before = moleculeOf(document).compatibility?.warnings ?? [];
  expect(before.filter(({ code }) => code.startsWith("chemistry."))).toEqual([]);
  expect(serializeDocument(document)).not.toContain("hidden_structure_removed");
};
const named = (found: string | undefined, unread = UNREAD) => `Molecule m: ${REMOVED}: group "OMe" (${found ? `it held ${found}` : unread}).`;

/** What the CDXML import writes for a group's hidden structure. */
const written = (atoms: MoleculeAtom[], bonds: MoleculeBond[] = []) =>
  moleculeToMolfileV3000(molecule({ atoms, bonds }), { kekuleBondOrders: new Map() }).contents;
const ring = Array.from({ length: 6 }, (_, index) => atom(`r${index}`, "C", { x: index * 10.123456, y: -index / 3 }));
const PLAIN: [string, string][] = [
  ["a plain chain", written([atom("a"), atom("b"), atom("c", "O")], [bond("ab", "a", "b"), bond("bc", "b", "c")])],
  ["a double bond", written([atom("a"), atom("b", "O")], [bond("ab", "a", "b", "double")])],
  ["a triple bond", written([atom("a"), atom("b", "N")], [bond("ab", "a", "b", "triple")])],
  ["an aromatic ring", written(ring, ring.map((item, index) => bond(`ring${index}`, item.id, ring[(index + 1) % 6]!.id, "aromatic")))],
  ["an empty molecule", written([])],
  ["a metal and no bond", written([atom("a", "Og", { x: -1234.5, y: 1e-9 })])]
];

/** The writer's ethanol-like pair, with the V3000 lines (without their "M  V30 " prefix) put in its place. */
const v3000 = (atoms: string[], bonds: string[] = [], counts = `COUNTS ${atoms.length} ${bonds.length} 0 0 0`) => [
  "", "  ChemDraft", "", "  0  0  0  0  0  0  0  0  0  0999 V3000", "M  V30 BEGIN CTAB", `M  V30 ${counts}`,
  "M  V30 BEGIN ATOM", ...atoms.map(line => `M  V30 ${line}`), "M  V30 END ATOM",
  "M  V30 BEGIN BOND", ...bonds.map(line => `M  V30 ${line}`), "M  V30 END BOND", "M  V30 END CTAB", "M  END", ""].join("\n");
const two = ["1 C 0 0 0 0", "2 O 1 0 0 0"];
const plain = v3000(two, ["1 1 1 2"]);
const v2000 = moleculeToMolfileV2000(molecule({ atoms: [atom("a"), atom("b", "O")], bonds: [bond("ab", "a", "b")] }),
  { kekuleBondOrders: new Map() }).contents;
const v2000Symbol = (symbol: string) => v2000.replace(" C  ", ` ${symbol.padEnd(3)}`);
const v2000Property = (line: string) => v2000.replace("M  END", `${line}\nM  END`);

/** Every one of these is kept: [what it is, the text, its format, what the warning names (if anything)]. */
const KEEP: [string, string, Format, string?][] = [
  ["V2000 alone", "V2000", "molfile-v2000"],
  ["bad V2000 counts", v2000.replace("  2  1", " xx  y"), "molfile-v2000"],
  ["bare-CR V2000", v2000.replaceAll("\n", "\r"), "molfile-v2000"],
  ["plain V2000, which no writer stores", v2000, "molfile-v2000"],
  ["V2000 symbol R1", v2000Symbol("R1"), "molfile-v2000"],
  ["V2000 symbol X", v2000Symbol("X"), "molfile-v2000"],
  ["V2000 symbol AH", v2000Symbol("AH"), "molfile-v2000"],
  ["M  LIN", v2000Property("M  LIN  1   1   2"), "molfile-v2000"],
  ["M  STY", v2000Property("M  STY  1   1 SUP"), "molfile-v2000"],
  ["an unknown M line", v2000Property("M  ZZZ  1   1   1"), "molfile-v2000"],
  ["CC(", "CC(", "smiles"],
  ["CC=", "CC=", "smiles"],
  ["[H]", "[H]", "smiles"],
  ["C==C", "C==C", "smiles"],
  ["C()C", "C()C", "smiles"],
  ["C11", "C11", "smiles"],
  ["[X]", "[X]", "smiles"],
  ["plain SMILES, which no writer stores", "CC", "smiles"],
  ["a broken ATOM line", v3000(["1 garbage"]), "molfile-v3000"],
  ["a broken BOND line", v3000(two, ["1 garbage"]), "molfile-v3000"],
  ["an unknown atom property", v3000(["1 C 0 0 0 0 FutureChemistry=7"]), "molfile-v3000"],
  ["LINKNODE", plain.replace("M  V30 END CTAB", "M  V30 LINKNODE 1 3 2 1 2 1 3\nM  V30 END CTAB"), "molfile-v3000"],
  ["SGROUP", plain.replace("M  V30 END CTAB", "M  V30 BEGIN SGROUP\nM  V30 1 SUP 0 ATOMS=(1 1) LABEL=Me\nM  V30 END SGROUP\nM  V30 END CTAB"), "molfile-v3000"],
  ["an unknown block", plain.replace("M  V30 END CTAB", "M  V30 BEGIN FUTURE\nM  V30 END FUTURE\nM  V30 END CTAB"), "molfile-v3000"],
  ["no COUNTS", plain.replace("M  V30 COUNTS 2 1 0 0 0\n", ""), "molfile-v3000"],
  ["counts that are not the lines", v3000(two, ["1 1 1 2"], "COUNTS 3 1 0 0 0"), "molfile-v3000"],
  ["an S-group counted", v3000(two, ["1 1 1 2"], "COUNTS 2 1 1 0 0"), "molfile-v3000"],
  ["the chiral flag", v3000(two, ["1 1 1 2"], "COUNTS 2 1 0 0 1"), "molfile-v3000"],
  ["atoms numbered otherwise", v3000(["2 C 0 0 0 0"]), "molfile-v3000"],
  ["a bond to no atom", v3000(two, ["1 1 1 3"]), "molfile-v3000"],
  ["a bond from an atom to itself", v3000(two, ["1 1 1 1"]), "molfile-v3000"],
  ["a symbol that is no element", v3000(["1 Xx 0 0 0 0"]), "molfile-v3000"],
  ["a dummy atom", v3000(["1 * 0 0 0 1"]), "molfile-v3000", "an R-group"],
  ["a z coordinate", v3000(["1 C 0 0 5 0"]), "molfile-v3000"],
  ["an atom map", v3000(["1 C 0 0 0 3"]), "molfile-v3000"],
  ["a query bond type", v3000(two, ["1 8 1 2"]), "molfile-v3000"],
  ["a coordination bond", v3000(two, ["1 9 1 2"]), "molfile-v3000"],
  ["a line after the end", `${plain}M  V30 MORE\n`, "molfile-v3000"],
  ["no last line end", plain.slice(0, -1), "molfile-v3000"],
  ["bare-CR V3000", plain.replaceAll("\n", "\r"), "molfile-v3000"],
  ["CRLF V3000", plain.replaceAll("\n", "\r\n"), "molfile-v3000"],
  ["an unknown header", plain.replace("  ChemDraft", "  Other"), "molfile-v3000"],
  ["an isotope", written([atom("a", "C", { isotope: 13 })]), "molfile-v3000", "an isotope"],
  ["a lone deuterium atom", written([atom("a", "D")]), "molfile-v3000", "an isotope, a stated hydrogen count"],
  ["a charge", written([atom("a", "O", { formalCharge: -1 })]), "molfile-v3000", "a charge"],
  ["a radical", written([atom("a", "C", { markRadicals: 1 })]), "molfile-v3000", "a radical"],
  ["a lone hydrogen atom", written([atom("a", "H")]), "molfile-v3000", "a stated hydrogen count"],
  ["a wedge", written([atom("a"), atom("b")], [{ ...bond("ab", "a", "b"), display: { bondStyle: "wedge" } }]), "molfile-v3000", "stereochemistry"],
  ["an R-group label", written([atom("a", "R1")]), "molfile-v3000", "an R-group"],
  ["V3000 text under another format", plain, "molfile-v2000"],
  ["V3000 text of unknown format", plain, "unknown"],
  ["V3000 text with no format", plain, undefined]
];

describe("a stored structure goes with its group's atoms, and silently only when it is exactly ChemDraft's own output", () => {
  const group = (text: string, format: Format, atomIds: string[]): Group => ({ label: "OMe", atomIds, expandedStructure: text,
    ...(format === undefined ? {} : { expandedStructureFormat: format }), attachmentPoints: [], warnings: [] });

  it("the format name chem-core offers a source node under is the one the writer's check expects", () => {
    expect(CDXML_SOURCE_FORMAT).toBe(WRITER_SOURCE_FORMAT);
  });

  it("no stored text is nothing to lose, with or without a writer", () => {
    for (const writer of [true, false]) {
      for (const empty of [undefined, ""]) {
        const whole = molecule({ atoms: [atom("a"), atom("b")], superatoms: [{ label: "OMe", atomIds: ["a", "b"], attachmentPoints: [], warnings: [],
          ...(empty === undefined ? {} : { expandedStructure: empty }) }] });
        expect(withoutB(whole, writer).message).toBeUndefined();
      }
    }
  });

  it.each([...PLAIN.map(([name, text]) => [name, text, "molfile-v3000"] as [string, string, Format]),
    ...KEEP.map(([name, text, format]) => [name, text, format] as [string, string, Format])])(
    "%s: where no writer is handed in nothing is certainly empty: it goes, and the edit says it could not be checked", (name, text, format) => {
      const found = KEEP.find(([keptName]) => keptName === name)?.[3];
      const { edited, message } = withoutB(molecule({ atoms: [atom("a"), atom("b")], superatoms: [group(text, format, ["a", "b"])] }), false);
      expect(moleculeOf(edited).superatoms[0]).not.toHaveProperty("expandedStructure");
      expect(message).toBe(named(found, UNCHECKED));
      nothingStored(edited);
    });

  it.each(KEEP)("%s: opened with atoms gone, nothing changes; deleted by an edit, it goes with a warning", (_name, text, format, found) => {
    for (const atomIds of [["a", "dead"], ["dead"]]) {
      const before = molecule({ superatoms: [group(text, format, atomIds)] });
      const read = readDocument(file(before));
      expect(moleculeOf(read.document)).toEqual(before);
      expect(read.warnings).toEqual([]);
    }
    for (const atomIds of [["a", "b"], ["b"]]) {
      const whole = molecule({ atoms: [atom("a"), atom("b")], superatoms: [group(text, format, atomIds)] });
      const { edited, message } = withoutB(whole);
      expect(moleculeOf(edited).superatoms).toEqual(atomIds.length > 1 ? [{ label: "OMe", atomIds: ["a", "gone"], attachmentPoints: [], warnings: [] }] : []);
      expect(message).toBe(named(found));
      nothingStored(edited);
    }
  });

  it.each(PLAIN)("the import's output for %s is not the writer's for the label \"OMe\": it goes with a warning", (_name, text) => {
    const { edited, message } = withoutB(molecule({ atoms: [atom("a"), atom("b")], superatoms: [group(text, "molfile-v3000", ["a", "b"])] }));
    expect(moleculeOf(edited).superatoms).toEqual([{ label: "OMe", atomIds: ["a", "gone"], attachmentPoints: [], warnings: [] }]);
    expect(message).toBe(named(undefined));
    nothingStored(edited);
  });

  it("Undo brings the group back whole", () => {
    const whole = molecule({ atoms: [atom("a"), atom("b")], superatoms: [group("[13CH3]O", "smiles", ["a", "b"])] });
    const { drawn, edited } = withoutB(whole);
    const back = undo({ ...createDocumentHistory(edited), past: [drawn] }).present;
    expect(moleculeOf(back)).toEqual(moleculeOf(drawn));
    nothingStored(back);
  });

  it("what is named is read from the structure and never throws", () => {
    expect(storedStructureNames(written([atom("a", "C", { isotope: 13 })]))).toBe("an isotope");
    expect(storedStructureNames("CC")).toBeUndefined();
    const hostile = new Proxy({}, { ownKeys() { throw new Error("no"); } });
    for (const structure of [hostile, 5, null, {}, "M  V30 ".repeat(100_000)]) expect(() => storedStructureNames(structure)).not.toThrow();
    expect(storedSourceNames({ source: hostile })).toBeUndefined();
  });
});

describe("ChemDraft's own output is removed without a word; a structure that differs from it in any way is removed with one", () => {
  /** A molecule the writer reads back, drawn in a document, and the edit that deletes its last atom. */
  const edit = (object: MoleculeObject) => {
    const empty = createEmptyDocument();
    const drawn = applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object });
    const last = object.atoms.at(-1)!;
    const retired: RetiredPartRecord[] = [];
    const edited = applyPatch(drawn, { op: "updateObject", objectId: object.id, changes: {
      atoms: object.atoms.filter(({ id }) => id !== last.id), bonds: object.bonds.filter(({ fromAtomId, toAtomId }) => fromAtomId !== last.id && toAtomId !== last.id)
    } }, { retired, isOwnEmptyStructure: isOwnEmptyGroupStructure });
    return { edited, retired, message: said(retired, object.id) };
  };
  const stored = (object: MoleculeObject) => object.superatoms[0]!.expandedStructure!;
  const withStored = (object: MoleculeObject, expandedStructure: string): MoleculeObject =>
    ({ ...object, superatoms: [{ ...object.superatoms[0]!, expandedStructure }] });

  it.each(["OMe", "CONH"])("a ChemDraft-written %s with no chemistry, as a typed label, goes silently", label => {
    const { edited, retired, message } = edit(writtenGroupMolecules(label).typed);
    // Not vacuous: the node was removed, and nothing was said of it.
    expect(retired.map(({ record }) => record)).toEqual(["cdxmlAbbreviations"]);
    expect(message).toBeUndefined();
    expect(Object.keys(moleculeOf(edited).compatibility!.unknown)).not.toContain("cdxmlAbbreviations");
    nothingStored(edited);
  });

  it("a ChemDraft-written OMe group, opened into its atoms with its stored molfile and every node kept for it, goes silently", () => {
    const { opened } = writtenGroupMolecules("OMe");
    expect(stored(opened!)).toContain("M  V30 BEGIN CTAB");
    expect((opened!.compatibility!.unknown.cdxmlAbbreviations as unknown[]).length).toBeGreaterThan(1);
    const { edited, retired, message } = edit(opened!);
    expect(moleculeOf(edited).superatoms[0]).not.toHaveProperty("expandedStructure");
    expect(retired.map(({ record }) => record)).toEqual(expect.arrayContaining(["superatoms", "cdxmlAbbreviations"]));
    expect(message).toBeUndefined();
    nothingStored(edited);
  });

  it("a ChemDraft-written OMe whose record gained a leading text run, a field, or a hidden depth is warned about, not removed silently", () => {
    const written = writtenGroupMolecules("OMe").typed;
    const changeRecord = (change: (record: Record<string, any>) => void): MoleculeObject => {
      const object = JSON.parse(JSON.stringify(written)) as MoleculeObject;
      change((object.compatibility!.unknown.cdxmlAbbreviations as Record<string, any>[])[0]!);
      return object;
    };
    // The unchanged record is the control: it goes silently.
    expect(edit(changeRecord(() => {})).message).toBeUndefined();
    for (const [name, object] of [
      ["a leading run of text", changeRecord(record => { record.source.kids.unshift({ name: "t", attrs: {}, kids: [{ name: "s", attrs: {}, kids: [], text: "D" }], text: "" }); })],
      ["a futureStructure field", changeRecord(record => { record.futureStructure = "[2H]OC"; })],
      ["a hidden z depth", changeRecord(record => { record.source.attrs.Z = "9"; })],
      ["a coordinate attribute", changeRecord(record => { record.source.attrs.xyz = "1 2 3"; })]
    ] as const) {
      const { message, retired } = edit(object);
      expect(retired.filter(({ record, chemistry }) => record === "cdxmlAbbreviations" && chemistry), name).not.toEqual([]);
      expect(message, name).toMatch(/group "OMe"/);
    }
  });

  it("a molfile that differs from the writer's output only in how a coordinate is written goes with a warning", () => {
    const { opened } = writtenGroupMolecules("OMe");
    const coordinate = /(M {2}V30 1 O )(\S+)/.exec(stored(opened!))![2]!;
    const respelled = stored(opened!).replace(`1 O ${coordinate}`, `1 O ${coordinate}${coordinate.includes(".") ? "0" : ".0"}`);
    expect(respelled).not.toBe(stored(opened!));
    const { edited, message } = edit(withStored(opened!, respelled));
    expect(moleculeOf(edited).superatoms[0]).not.toHaveProperty("expandedStructure");
    expect(message).toBe(`Molecule ${opened!.id}: ${REMOVED}: group "OMe" (${UNREAD}).`);
    nothingStored(edited);
  });

  it("a molfile with CRLF or CR line ends is the writer's, and goes silently", () => {
    const { opened } = writtenGroupMolecules("OMe");
    for (const ends of ["\r\n", "\r"]) expect(edit(withStored(opened!, stored(opened!).replaceAll("\n", ends))).message).toBeUndefined();
  });

  it("a real imported CONH whose source holds a nested Nickname containing D goes with a warning", () => {
    const file = `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
      <n id="5" p="60 60" NodeType="Fragment"><t id="6" p="56 63"><s>CONH</s></t>
       <fragment id="7"><n id="20" p="60 60"/><n id="21" p="60 40" Element="8"/><n id="30" p="80 70" NodeType="Nickname"><t><s>D</s></t></n>
        <b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="30"/><n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/></fragment></n>
      <b id="4" B="3" E="5"/></fragment></page></CDXML>`;
    const object = openChemDraftPayload(file).document!.pages[0]!.objects.find((item): item is MoleculeObject => item.type === "molecule")!;
    const records = object.compatibility!.unknown.cdxmlAbbreviations as { expanded: boolean; source: unknown }[];
    expect(JSON.stringify(records)).toContain('"text":"D"');
    const { edited, retired, message } = edit({ ...object, atoms: [...object.atoms], bonds: [...object.bonds] });
    // The group's source node is one of the records removed, and it is warned about.
    expect(retired.filter(({ record, chemistry }) => record === "cdxmlAbbreviations" && chemistry)).not.toEqual([]);
    expect(message).toMatch(/group "CONH"/);
    expect(moleculeOf(edited).superatoms[0]).not.toHaveProperty("expandedStructure");
    nothingStored(edited);
  });
});

// ── CDXML source nodes ──────────────────────────────────────────────────────

/** A CDXML source node as the codec keeps it, with one hidden node and one hidden bond carrying `node` and `bond`. */
const element = (name: string, attrs: Record<string, string> = {}, kids: unknown[] = [], text = "") => ({ name, attrs, kids, text });
const source = (node: Record<string, string> = {}, hiddenBond: Record<string, string> = {}, extra: unknown[] = []) =>
  element("n", { id: "5", p: "60 60", NodeType: "Fragment" }, [
    element("t", { p: "56 63" }, [element("s", { font: "3", size: "10", face: "96" }, [], "OMe")]),
    element("fragment", { id: "7" }, [
      element("n", { id: "20", p: "0 0", ...node }),
      element("n", { id: "21", p: "10 0", Element: "8" }),
      element("b", { id: "22", B: "20", E: "21", ...hiddenBond }),
      element("#text", {}, [], "\n  "),
      ...extra])]);
const sourceRecord = (tree: unknown, more: Record<string, unknown> = {}) => ({ atomIds: ["dead"], expanded: false, source: tree, ...more });

/** [what it is, the record, what the warning names] */
const KEEP_SOURCES: [string, Record<string, unknown>, string?][] = [
  ["NodeType=\"FutureQuery\"", sourceRecord(source({ NodeType: "FutureQuery" }))],
  ["Display=\"FutureStereo\"", sourceRecord(source({}, { Display: "FutureStereo" }))],
  ["a wedge", sourceRecord(source({}, { Display: "WedgeBegin" })), "stereochemistry"],
  ["an isotope", sourceRecord(source({ Isotope: "13" })), "an isotope"],
  ["a charge", sourceRecord(source({ Charge: "-1" })), "a charge"],
  ["a radical", sourceRecord(source({ Radical: "Doublet" })), "a radical"],
  ["a stated hydrogen count", sourceRecord(source({ NumHydrogens: "0" })), "a stated hydrogen count"],
  ["an element list", sourceRecord(source({ NodeType: "ElementList", ElementList: "6 7" })), "a query"],
  ["a bond order there is not", sourceRecord(source({}, { Order: "1 2" }))],
  ["an attribute that is not written", sourceRecord(source({ Future: "1" }))],
  ["a value that is not written", sourceRecord(source({ Element: "200" }))],
  ["an element that is not written", sourceRecord(source({}, {}, [element("objecttag", { Name: "x" })]))],
  ["text outside a label", sourceRecord(source({}, {}, [element("#text", {}, [], "R1")]))],
  ["a bond to no node", sourceRecord(source({}, { E: "99" }))],
  ["a connection point declaring an atom", sourceRecord(source({ NodeType: "ExternalConnectionPoint", Element: "7" }))],
  ["a node of another shape", sourceRecord({ ...source(), future: 1 })],
  ["a record field that is not written", sourceRecord(source(), { futureStructure: "x" })],
  ["the parser's view beside the codec's", sourceRecord(source(), { sourceNode: { name: "n", attributes: { Isotope: "13" }, children: [] } }), "an isotope"]
];

describe("the source node kept for an opened node goes with its atom, with a warning when it is not the writer's", () => {
  it.each(KEEP_SOURCES)("%s: kept when the file is opened; deleted with its atom by an edit, with a warning", (_name, record, found) => {
    const stale = molecule({ compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [record] } } });
    const read = readDocument(file(stale));
    expect(moleculeOf(read.document)).toEqual(stale);
    expect(read.warnings).toEqual([]);
    const whole = molecule({ atoms: [atom("a"), atom("b")],
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [{ ...record, atomIds: ["b"] }] } } });
    const { edited, message } = withoutB(whole);
    expect(moleculeOf(edited).compatibility!.unknown).toEqual({});
    expect(message).toBe(named(found));
    nothingStored(edited);
  });

  it("with no writer handed in it is removed too, saying it could not be checked", () => {
    const whole = molecule({ atoms: [atom("a"), atom("b")],
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [sourceRecord(source(), { atomIds: ["b"] })] } } });
    const { edited, message } = withoutB(whole, false);
    expect(moleculeOf(edited).compatibility!.unknown).toEqual({});
    expect(message).toBe(named(undefined, UNCHECKED));
  });

  it("a record still names its group when an edit removes the group before it", () => {
    const group = (label: string, atomId: string): Group => ({ label, atomIds: [atomId], attachmentPoints: [], warnings: [] });
    const later = sourceRecord(source({ Isotope: "13" }), { superatomIndex: 1, atomIds: ["a"] });
    const { edited, message } = withoutB(molecule({ atoms: [atom("a"), atom("b")], superatoms: [group("Me", "b"), group("OMe", "a")],
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [later] } } }));
    expect(moleculeOf(edited).superatoms).toEqual([group("OMe", "a")]);
    expect(moleculeOf(edited).compatibility!.unknown.cdxmlAbbreviations).toEqual([{ ...later, superatomIndex: 0 }]);
    expect(message).toBeUndefined();
  });
});

describe("the warning", () => {
  it("says a structure nothing could check it against could not be checked", () => {
    const message = retiredChemistryMessage("m", [{ record: "superatoms", kind: "group", part: "OMe", chemistry: UNCHECKED },
      { record: "cdxmlAbbreviations", kind: "group", part: "OMe", chemistry: UNCHECKED }]);
    expect(message).toBe(`Molecule m: ${REMOVED}: group "OMe" (${UNCHECKED}).`);
  });

  it("names a group once, with what was found in it or that it could not be read, and says nothing of other records", () => {
    const message = retiredChemistryMessage("m", [
      { record: "atomQueryIds", kind: "atom", part: "c" },
      { record: "superatoms", kind: "group", part: "OMe", chemistry: UNREAD },
      { record: "cdxmlAbbreviations", kind: "group", part: "OMe", chemistry: "a charge" },
      { record: "cdxmlAbbreviations", kind: "atom", part: "atom_004", chemistry: UNREAD }]);
    // No atom id is written: a text that names one would keep its number taken.
    expect(message).toBe(`Molecule m: ${REMOVED}: group "OMe" (it held a charge); a group with no label (${UNREAD}).`);
    expect(retiredChemistryMessage("m", [{ record: "cdxmlAtomIdsByAtomId", kind: "atom", part: "c" }])).toBeUndefined();
  });

  it("names the first twelve and says how many more", () => {
    const retired = Array.from({ length: 19 }, (_, index) => ({ record: "superatoms", kind: "group" as const, part: `G${index}`, chemistry: "a query" }));
    expect(retiredChemistryMessage("m", retired)).toMatch(/group "G11" \(it held a query\), and 7 more\.$/);
  });
});

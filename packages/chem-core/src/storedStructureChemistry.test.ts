import { describe, expect, it } from "vitest";
import { exportDocumentToCdxml, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { applyPatch, createDocumentHistory, createEmptyDocument, moleculeToMolfileV2000, moleculeToMolfileV3000, readDocument,
  retiredChemistryMessage, serializeDocument, undo, withoutDeletedPartRecords, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject,
  type RetiredPartRecord } from "./index";
import { storedSourceVerdict, storedStructureVerdict } from "./storedStructureChemistry";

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
/** The warnings edits have left on the molecule about hidden structures they removed. */
const removalWarnings = (document: ChemDraftDocument) => (moleculeOf(document).compatibility?.warnings ?? [])
  .filter(({ code }) => code === "chemistry.hidden_structure_removed").map(({ message }) => message);
/** The molecule drawn, then atom "b" of it deleted, as the user's edit. */
const withoutB = (object: MoleculeObject) => {
  const empty = createEmptyDocument();
  const drawn = applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object });
  const edited = applyPatch(drawn, { op: "updateObject", objectId: "m", changes: { atoms: object.atoms.filter(({ id }) => id !== "b") } });
  return { drawn, edited };
};
const named = (found: string | undefined) => `Molecule m: ${REMOVED}: group "OMe" (${found ? `it held ${found}` : UNREAD}).`;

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

describe("a stored structure is deletable only when it is what ChemDraft writes and holds no chemistry", () => {
  it.each(PLAIN)("the writer's own output for %s is deletable", (_name, text) => {
    expect(storedStructureVerdict(text, "molfile-v3000")).toEqual({ deletable: true });
  });

  it("no stored text is nothing to lose", () => {
    expect(storedStructureVerdict(undefined, "smiles")).toEqual({ deletable: true });
    expect(storedStructureVerdict("", undefined)).toEqual({ deletable: true });
  });

  it.each(KEEP)("%s is kept", (_name, text, format, found) => {
    expect(storedStructureVerdict(text, format)).toEqual({ deletable: false, found });
  });

  it("nothing is thrown, whatever is stored", () => {
    const hostile = new Proxy({}, { ownKeys() { throw new Error("no"); } });
    for (const structure of [hostile, 5, null, {}, "M  V30 ".repeat(100_000), "M  V30 COUNTS 999999999999999999999 0 0 0 0"]) {
      expect(storedStructureVerdict(structure, "molfile-v3000").deletable).toBe(false);
    }
    expect(storedSourceVerdict({ source: hostile })).toEqual({ deletable: false, found: undefined });
  });
});

describe("opening a file keeps a group's stored structure; an edit that deletes its atoms removes it, and says so", () => {
  const group = (text: string, format: Format, atomIds: string[]): Group => ({ label: "OMe", atomIds, expandedStructure: text,
    ...(format === undefined ? {} : { expandedStructureFormat: format }), attachmentPoints: [], warnings: [] });

  it.each(KEEP)("%s: opened with atoms gone, nothing changes; deleted by an edit, it goes with a warning", (_name, text, format, found) => {
    for (const atomIds of [["a", "dead"], ["dead"]]) {
      const before = molecule({ superatoms: [group(text, format, atomIds)] });
      const read = readDocument(file(before));
      expect(moleculeOf(read.document)).toEqual(before);
      expect(read.warnings).toEqual([]);
    }
    for (const atomIds of [["a", "b"], ["b"]]) {
      const whole = molecule({ atoms: [atom("a"), atom("b")], superatoms: [group(text, format, atomIds)] });
      const { edited } = withoutB(whole);
      expect(moleculeOf(edited).superatoms).toEqual(atomIds.length > 1 ? [{ label: "OMe", atomIds: ["a", "gone"], attachmentPoints: [], warnings: [] }] : []);
      expect(removalWarnings(edited)).toEqual([named(found)]);
    }
  });

  it.each(PLAIN)("the writer's output for %s goes with the deleted atoms without a warning", (_name, text) => {
    const { edited } = withoutB(molecule({ atoms: [atom("a"), atom("b")], superatoms: [group(text, "molfile-v3000", ["a", "b"])] }));
    expect(moleculeOf(edited).superatoms).toEqual([{ label: "OMe", atomIds: ["a", "gone"], attachmentPoints: [], warnings: [] }]);
    expect(removalWarnings(edited)).toEqual([]);
    expect(moleculeOf(withoutB(molecule({ atoms: [atom("a"), atom("b")], superatoms: [group(text, "molfile-v3000", ["b"])] })).edited).superatoms).toEqual([]);
  });

  it("Undo brings the group back whole, structure and warning state included", () => {
    const whole = molecule({ atoms: [atom("a"), atom("b")], superatoms: [group("[13CH3]O", "smiles", ["a", "b"])] });
    const { drawn, edited } = withoutB(whole);
    const back = undo({ ...createDocumentHistory(edited), past: [drawn] }).present;
    expect(moleculeOf(back)).toEqual(moleculeOf(drawn));
    expect(removalWarnings(back)).toEqual([]);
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

describe("the source node kept for an opened node is judged the same way", () => {
  it("the plain form is deletable, and so is a deep one without overflowing the stack", () => {
    expect(storedSourceVerdict(sourceRecord(source()))).toEqual({ deletable: true });
    let deep = element("fragment", {});
    for (let level = 0; level < 100_000; level += 1) deep = element("fragment", {}, [element("n", {}, [deep])]);
    expect(storedSourceVerdict(sourceRecord(element("n", {}, [deep])))).toEqual({ deletable: true });
  });

  it.each(KEEP_SOURCES)("%s: kept when the file is opened; deleted with its atom by an edit, with a warning", (_name, record, found) => {
    const stale = molecule({ compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [record] } } });
    const read = readDocument(file(stale));
    expect(moleculeOf(read.document)).toEqual(stale);
    expect(read.warnings).toEqual([]);
    const whole = molecule({ atoms: [atom("a"), atom("b")],
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [{ ...record, atomIds: ["b"] }] } } });
    const { edited } = withoutB(whole);
    expect(moleculeOf(edited).compatibility!.unknown).toEqual({});
    expect(removalWarnings(edited)).toEqual([named(found)]);
  });

  it("a record still names its group when an edit removes the group before it", () => {
    const group = (label: string, atomId: string): Group => ({ label, atomIds: [atomId], attachmentPoints: [], warnings: [] });
    const later = sourceRecord(source({ Isotope: "13" }), { superatomIndex: 1, atomIds: ["a"] });
    const { edited } = withoutB(molecule({ atoms: [atom("a"), atom("b")], superatoms: [group("Me", "b"), group("OMe", "a")],
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [later] } } }));
    expect(moleculeOf(edited).superatoms).toEqual([group("OMe", "a")]);
    expect(moleculeOf(edited).compatibility!.unknown.cdxmlAbbreviations).toEqual([{ ...later, superatomIndex: 0 }]);
    expect(removalWarnings(edited)).toEqual([]);
  });
});

// ── What ChemDraft's own writers emit, through the writers ──────────────────

const group = (label: string, body: string) => `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
  <n id="5" p="60 60" NodeType="Nickname"><t id="6" p="56 63"><s font="3" size="10" face="96">${label}</s></t><fragment id="7">${body}
  <n id="90" p="40 70" NodeType="ExternalConnectionPoint"/><b id="91" B="90" E="20"/></fragment></n><b id="4" B="3" E="5"/></fragment></page></CDXML>`;
const node = (id: number, more = "") => `<n id="${id}" p="${id * 3} ${id % 2 * 10}" ${more}/>`;
const link = (id: number, from: number, to: number, more = "") => `<b id="${id}" B="${from}" E="${to}" ${more}/>`;
const IMPORTED: [string, string][] = [
  ["a plain chain", group("Et", node(20) + node(21) + link(30, 20, 21))],
  ["a double bond", group("CHO", node(20) + node(21, 'Element="8"') + link(30, 20, 21, 'Order="2"'))],
  ["an aromatic ring", group("Ph", [20, 21, 22, 23, 24, 25].map(id => node(id)).join("") +
    [20, 21, 22, 23, 24, 25].map((id, index) => link(30 + index, id, 20 + (index + 1) % 6, 'Order="1.5"')).join(""))]
];

describe("what the CDXML writer and import make of a plain group goes with its atoms, without a warning", () => {
  const emptied = (document: ChemDraftDocument) => {
    const whole = moleculeOf(document), unknown = whole.compatibility!.unknown;
    // Not vacuous: there is a stored structure and a source node to judge.
    expect(whole.superatoms.map(item => item.expandedStructureFormat)).toEqual(["molfile-v3000"]);
    expect((unknown.cdxmlAbbreviations as unknown[]).length).toBeGreaterThan(0);
    const retired: RetiredPartRecord[] = [];
    const cleaned = withoutDeletedPartRecords({ ...whole, atoms: [], bonds: [] }, { retired });
    expect(retired.filter(record => record.chemistry)).toEqual([]);
    expect(cleaned.superatoms).toEqual([]);
    expect(cleaned.compatibility!.unknown).not.toHaveProperty("cdxmlAbbreviations");
  };

  it.each(IMPORTED)("%s, opened from a file, and from the file ChemDraft writes back", (_name, text) => {
    const opened = openChemDraftPayload(text).document!;
    emptied(opened);
    emptied(openChemDraftPayload(exportDocumentToCdxml(opened, { embedNativePayload: false }).contents).document!);
  });
});

describe("the warning", () => {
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

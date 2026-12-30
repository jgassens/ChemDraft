import { describe, expect, it } from "vitest";
import { moleculeToMolfileV3000, type MoleculeObject } from "@chemdraft/chem-core";
import { CDXML_SOURCE_FORMAT, isOwnEmptyGroupStructure, openChemDraftPayload, ownGroupStructures, recordsMatch, writtenGroupMolecules } from "./index";

/**
 * Whether a stored structure is ChemDraft's own empty output is decided by equality with what the writer produces now for
 * the group's label (ownGroupStructure.ts), not by what a field of it may hold.
 */
type Record_ = Record<string, any>;
/** The whole record the import keeps, as the group's cleanup offers it. */
const recordOf = (molecule: MoleculeObject, expanded: boolean, depth = 0): Record_ =>
  (molecule.compatibility!.unknown.cdxmlAbbreviations as Record_[]).find(record => record.expanded === expanded && record.depth === depth)!;
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const structureOf = (molecule: MoleculeObject) => molecule.superatoms[0]!.expandedStructure!;
/** A source node of the codec's tree. */
const node = (name: string, attrs: Record<string, string> = {}, kids: unknown[] = [], text = "") => ({ name, attrs, kids, text });

describe("what the writer produces for a label", () => {
  it("a label of the table has its molfile, its opened node and its typed node; its molfile is the import's for the table's atoms", () => {
    const forms = ownGroupStructures("OMe")!;
    // The typed record, the opened group's record, and one for each of its two atoms.
    expect(forms.records).toHaveLength(4);
    expect(forms.molfile).toMatch(/^\n {2}ChemDraft\n\n {2}0 {2}0 {2}0 {2}0 {2}0 {2}0 {2}0 {2}0 {2}0 {2}0999 V3000\nM {2}V30 BEGIN CTAB\nM {2}V30 COUNTS 2 1 0 0 0\n/);
    expect(forms.molfile).toMatch(/M {2}V30 1 O [\d.]+ [\d.]+ 0 0\nM {2}V30 2 C [\d.]+ [\d.]+ 0 0\n/);
    const { opened } = writtenGroupMolecules("OMe");
    expect(forms.molfile).toBe(moleculeToMolfileV3000({ ...opened!, atoms: opened!.atoms.filter(({ id }) => opened!.superatoms[0]!.atomIds!.includes(id)),
      bonds: opened!.bonds.filter(({ fromAtomId, toAtomId }) => opened!.superatoms[0]!.atomIds!.includes(fromAtomId) && opened!.superatoms[0]!.atomIds!.includes(toAtomId)) },
      { kekuleBondOrders: new Map() }).contents);
  });

  it("a label the table lacks has only its typed node", () => {
    const forms = ownGroupStructures("CONH")!;
    expect(forms.molfile).toBeUndefined();
    expect(forms.records).toHaveLength(1);
  });

  it("is what ChemDraft writes and reads back: the molecule the writer reads back is judged own, line ends aside", () => {
    const { typed, opened } = writtenGroupMolecules("OMe");
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, structureOf(opened!), "molfile-v3000")).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, structureOf(opened!).replaceAll("\n", "\r\n"), "molfile-v3000")).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, structureOf(opened!).replaceAll("\n", "\r"), "molfile-v3000")).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, recordOf(opened!, true), CDXML_SOURCE_FORMAT)).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, recordOf(typed, false), CDXML_SOURCE_FORMAT)).toBe(true);
    // The record of each atom inside the group is judged by its element and the group it is in.
    expect(isOwnEmptyGroupStructure({ label: "O", within: "OMe" }, recordOf(opened!, false, 1), CDXML_SOURCE_FORMAT)).toBe(true);
    const conh = writtenGroupMolecules("CONH").typed;
    expect(isOwnEmptyGroupStructure({ label: "CONH" }, recordOf(conh, false), CDXML_SOURCE_FORMAT)).toBe(true);
  });

  it("the writer's record at other ids and another place is the same record: ids renamed consistently, positions moved together", () => {
    const written = recordOf(writtenGroupMolecules("OMe").opened!, true);
    const own = (record: unknown) => isOwnEmptyGroupStructure({ label: "OMe" }, record, CDXML_SOURCE_FORMAT);
    const moved = clone(written);
    const rename = (id: string) => String(Number(id) + 4000);
    const visit = (node: Record_) => {
      for (const key of ["id", "B", "E"]) if (node.attrs[key] !== undefined) node.attrs[key] = rename(node.attrs[key]);
      if (node.attrs.p !== undefined) { const [x, y] = node.attrs.p.split(" ").map(Number); node.attrs.p = `${x + 100} ${y - 30}`; }
      node.kids.forEach(visit);
    };
    visit(moved.source);
    moved.atomIds = ["other_a", "other_b"];
    moved.superatomIndex = 3;
    expect(own(moved)).toBe(true);
    // One position moved alone, or two ids made one, or one id renamed in one place only, is another record.
    const skewed = clone(moved);
    skewed.source.kids[0].kids[1].attrs.p = "1 1";
    expect(own(skewed)).toBe(false);
    const merged = clone(moved);
    merged.source.kids[0].kids[1].attrs.id = merged.source.kids[0].kids[0].attrs.id;
    expect(own(merged)).toBe(false);
    const halfRenamed = clone(moved);
    halfRenamed.source.kids[0].kids[2].attrs.B = "77";
    expect(own(halfRenamed)).toBe(false);
    for (const atomIds of [["only"], ["same", "same"], ["", "x"], ["a", "b", "c"]]) expect(own({ ...moved, atomIds })).toBe(false);
    for (const superatomIndex of [-1, 1.5, "0"]) expect(own({ ...moved, superatomIndex })).toBe(false);
  });

  it("a record that holds more or another than the writer's, anywhere in it, is not the writer's", () => {
    const written = recordOf(writtenGroupMolecules("CONH").typed, false);
    const own = (record: unknown) => isOwnEmptyGroupStructure({ label: "CONH" }, record, CDXML_SOURCE_FORMAT);
    expect(own(clone(written))).toBe(true);
    const text = (value: string) => node("t", {}, [node("s", {}, [], value)]);
    const edit = (change: (record: Record_) => void) => { const record = clone(written); change(record); return record; };
    for (const [name, other] of [
      // The probes of the review: a leading text run, a field of the record the writer does not write, a hidden depth.
      ["a leading run of text", edit(record => { record.source.kids.unshift(text("D")); })],
      ["a leading run of text inside the label", edit(record => { record.source.kids[0].kids.unshift(node("s", {}, [], "D")); })],
      ["a field that is not written", edit(record => { record.futureStructure = "[2H]OC"; })],
      ["a hidden z depth", edit(record => { record.source.attrs.Z = "7"; })],
      ["a hidden z depth on the label", edit(record => { record.source.kids[0].attrs.Z = "7"; })],
      ["a bounding box", edit(record => { record.source.attrs.BoundingBox = "1 2 3 4"; })],
      ["a colour", edit(record => { record.source.attrs.color = "4"; })],
      ["an isotope", edit(record => { record.source.attrs.Isotope = "13"; })],
      ["a charge", edit(record => { record.source.attrs.Charge = "-1"; })],
      ["another label", edit(record => { record.source.attrs.GenericNickname = "CONH2"; })],
      ["another text", edit(record => { record.source.kids[0].kids[0].text = "CONH2"; })],
      ["a run of text more", edit(record => { record.source.kids.push(text("D")); })],
      ["another element more", edit(record => { record.source.kids.push(node("objecttag", { Name: "x" })); })],
      ["a body", edit(record => { record.source.kids.push(node("fragment", {}, [node("n", { Isotope: "13" })])); })],
      ["text on the node", edit(record => { record.source.text = "x"; })],
      ["the parser's view beside the codec's tree", edit(record => { record.sourceNode = { name: "n", attributes: {}, children: [] }; })],
      ["a field of the atom's state", edit(record => { record.nativeState.futureField = 1; })],
      ["another state of the atom", edit(record => { record.nativeState.isotope = 2; })],
      ["another depth", edit(record => { record.depth = 1; })],
      ["another flag", edit(record => { record.expanded = true; })],
      ["a field removed", edit(record => { delete record.depth; })],
      ["a position that is no number", edit(record => { record.source.attrs.p = "x y"; })],
      ["a position of three numbers", edit(record => { record.source.attrs.p += " 1"; })],
      ["an id that is no whole number", edit(record => { record.source.attrs.id = "a1"; })],
      ["an atom position that is no number", edit(record => { record.nativeState.x = "1"; })],
      ["the node's tree not a record", [written]],
      ["a record of another prototype", Object.create({ ...clone(written) })]
    ] as const) {
      expect(own(other), name).toBe(false);
    }
  });

  it("text is compared with line ends made LF, and by nothing else", () => {
    const written = recordOf(writtenGroupMolecules("CONH").typed, false);
    const edited = clone(written);
    // Both a CRLF and a bare CR in the stored text read as the LF of the writer's; the writer's text has none, so make the writer's own form carry one.
    expect(recordsMatch(edited, written)).toBe(true);
    const withBreak = (text: string) => { const record = clone(written); record.source.kids[0].kids[0].text = text; return record; };
    expect(recordsMatch(withBreak("a\r\nb"), withBreak("a\nb"))).toBe(true);
    expect(recordsMatch(withBreak("a\rb"), withBreak("a\nb"))).toBe(true);
    expect(recordsMatch(withBreak("a\n b"), withBreak("a\nb"))).toBe(false);
    expect(recordsMatch(withBreak("a b"), withBreak("a\nb"))).toBe(false);
  });

  it("a molfile that differs from the writer's output in any way is not its own, a coordinate's formatting included", () => {
    const { opened } = writtenGroupMolecules("OMe");
    const own = structureOf(opened!);
    const coordinate = /(M {2}V30 1 O )(\S+)/.exec(own)![2]!;
    for (const [name, text] of [
      ["a coordinate written with a decimal place more", own.replace(`1 O ${coordinate}`, `1 O ${coordinate}${coordinate.includes(".") ? "0" : ".0"}`)],
      ["a coordinate in exponent form", own.replace(`1 O ${coordinate}`, `1 O ${Number(coordinate).toExponential(3)}`)],
      ["another atom", own.replace(" C ", " N ")],
      ["an isotope", own.replace("1 O ", "1 O ").replace(/(M {2}V30 1 O \S+ \S+ 0 0)/, "$1 MASS=17")],
      ["a line more", own.replace("M  END", "M  V30 MORE\nM  END")],
      ["no last line end", own.slice(0, -1)],
      ["nothing", ""]
    ] as const) {
      expect(isOwnEmptyGroupStructure({ label: "OMe" }, text, "molfile-v3000"), name).toBe(false);
    }
  });

  it("is judged against the group's own label, in the format it is stored in, and nothing else", () => {
    const { opened } = writtenGroupMolecules("OMe");
    const own = structureOf(opened!);
    expect(isOwnEmptyGroupStructure({ label: "Et" }, own, "molfile-v3000")).toBe(false);
    expect(isOwnEmptyGroupStructure({ label: "CONH" }, own, "molfile-v3000")).toBe(false);
    expect(isOwnEmptyGroupStructure({ label: "" }, own, "molfile-v3000")).toBe(false);
    expect(isOwnEmptyGroupStructure({ label: undefined }, own, "molfile-v3000")).toBe(false);
    for (const format of ["molfile-v2000", "smiles", "unknown", undefined]) expect(isOwnEmptyGroupStructure({ label: "OMe" }, own, format)).toBe(false);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, recordOf(opened!, true), "molfile-v3000")).toBe(false);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, own, CDXML_SOURCE_FORMAT)).toBe(false);
  });

  it("an imported group, with the file's own nodes, is not the writer's: a real CONH with a nested Nickname holding D", () => {
    const file = `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
      <n id="5" p="60 60" NodeType="Fragment"><t id="6" p="56 63"><s>CONH</s></t>
       <fragment id="7"><n id="20" p="60 60"/><n id="21" p="60 40" Element="8"/><n id="30" p="80 70" NodeType="Nickname"><t><s>D</s></t></n>
        <b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="30"/><n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/></fragment></n>
      <b id="4" B="3" E="5"/></fragment></page></CDXML>`;
    const molecule = openChemDraftPayload(file).document!.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    const records = molecule.compatibility!.unknown.cdxmlAbbreviations as { source: unknown }[];
    expect(records.length).toBeGreaterThan(1);
    for (const record of records) expect(isOwnEmptyGroupStructure({ label: "CONH" }, record, CDXML_SOURCE_FORMAT)).toBe(false);
    expect(isOwnEmptyGroupStructure({ label: "CONH" }, molecule.superatoms[0]!.expandedStructure, "molfile-v3000")).toBe(false);
  });

  it("an unknown format, SMILES, or a structure of the wrong kind is refused before the writer is run for the label", () => {
    const first = ownGroupStructures("OMe");
    // The writer is run (and remembered) for a label only when the format and the structure can be the writer's; if any of these
    // ran it, 300 new labels would push the first label out of the bounded memory.
    for (let label = 0; label < 300; label += 1) {
      for (const [structure, format] of [["CC", "smiles"], ["CC", "unknown"], ["M  END", undefined], ["M  END", "molfile-v2000"], [5, "molfile-v3000"],
        ["text", CDXML_SOURCE_FORMAT], [{}, "smiles"], [{ atomIds: [] }, "molfile-v3000"]] as const) {
        expect(isOwnEmptyGroupStructure({ label: `refused${label}` }, structure, format)).toBe(false);
      }
    }
    expect(ownGroupStructures("OMe")).toBe(first);
  });

  it("the memory of labels is bounded and lets the oldest go, not everything at once", () => {
    // Whatever was asked before, the last 256 labels asked are the ones remembered.
    const asked = Array.from({ length: 256 }, (_, index) => ownGroupStructures(`evict_${index}`)!);
    expect(ownGroupStructures("evict_0")).toBe(asked[0]);
    expect(ownGroupStructures("evict_255")).toBe(asked[255]);
    // One more pushes out the oldest, and only the oldest.
    ownGroupStructures("evict_new");
    expect(ownGroupStructures("evict_1")).toBe(asked[1]);
    expect(ownGroupStructures("evict_255")).toBe(asked[255]);
    expect(ownGroupStructures("evict_0")).not.toBe(asked[0]);
  });

  it("never throws, whatever it is given", () => {
    const hostile = new Proxy({}, { ownKeys() { throw new Error("no"); }, get() { throw new Error("no"); } });
    let deep: Record<string, unknown> = node("n");
    for (let level = 0; level < 100_000; level += 1) deep = node("n", {}, [deep]);
    for (const structure of [hostile, deep, 5, null, undefined, {}, [], "M  V30 ".repeat(100_000), { atomIds: [], source: node("n", { id: 5 as never }) }]) {
      for (const format of ["molfile-v3000", CDXML_SOURCE_FORMAT, undefined]) {
        expect(isOwnEmptyGroupStructure({ label: "OMe" }, structure, format)).toBe(false);
      }
    }
    expect(isOwnEmptyGroupStructure(hostile as never, "x", "molfile-v3000")).toBe(false);
  });
});

describe("the nodes the import keeps of the atoms inside a group", () => {
  it("an element's plain node is the writer's for that element and for no other", () => {
    const oxygen = recordOf(writtenGroupMolecules("O").plain!, false, 1);
    const carbon = recordOf(writtenGroupMolecules("C").plain!, false, 1);
    expect(isOwnEmptyGroupStructure({ label: "O" }, oxygen, CDXML_SOURCE_FORMAT)).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "C" }, carbon, CDXML_SOURCE_FORMAT)).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "C" }, oxygen, CDXML_SOURCE_FORMAT)).toBe(false);
    const isotope = clone(oxygen);
    isotope.source.attrs.Isotope = "18";
    expect(isOwnEmptyGroupStructure({ label: "O" }, isotope, CDXML_SOURCE_FORMAT)).toBe(false);
  });
});

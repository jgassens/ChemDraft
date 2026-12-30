import { describe, expect, it } from "vitest";
import { moleculeToMolfileV3000, type MoleculeObject } from "@chemdraft/chem-core";
import { CDXML_SOURCE_FORMAT, isOwnEmptyGroupStructure, normalizedSourceNode, openChemDraftPayload, ownGroupStructures, writtenGroupMolecules } from "./index";

/**
 * Whether a stored structure is ChemDraft's own empty output is decided by equality with what the writer produces now for
 * the group's label (ownGroupStructure.ts), not by what a field of it may hold.
 */
const sourceOf = (molecule: MoleculeObject, expanded: boolean) =>
  (molecule.compatibility!.unknown.cdxmlAbbreviations as { expanded: boolean; source: Record<string, unknown> }[]).find(record => record.expanded === expanded)!.source;
const structureOf = (molecule: MoleculeObject) => molecule.superatoms[0]!.expandedStructure!;
/** A source node of the codec's tree. */
const node = (name: string, attrs: Record<string, string> = {}, kids: unknown[] = [], text = "") => ({ name, attrs, kids, text });

describe("what the writer produces for a label", () => {
  it("a label of the table has its molfile, its opened node and its typed node; its molfile is the import's for the table's atoms", () => {
    const forms = ownGroupStructures("OMe")!;
    expect(forms.sources).toHaveLength(2);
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
    expect(forms.sources).toHaveLength(1);
  });

  it("is what ChemDraft writes and reads back: the molecule the writer reads back is judged own, line ends aside", () => {
    const { typed, opened } = writtenGroupMolecules("OMe");
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, structureOf(opened!), "molfile-v3000")).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, structureOf(opened!).replaceAll("\n", "\r\n"), "molfile-v3000")).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, structureOf(opened!).replaceAll("\n", "\r"), "molfile-v3000")).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, sourceOf(opened!, true), CDXML_SOURCE_FORMAT)).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, sourceOf(typed, false), CDXML_SOURCE_FORMAT)).toBe(true);
    const conh = writtenGroupMolecules("CONH").typed;
    expect(isOwnEmptyGroupStructure({ label: "CONH" }, sourceOf(conh, false), CDXML_SOURCE_FORMAT)).toBe(true);
  });

  it("a node of another id, place and colour is the same node; one that holds more or another is not", () => {
    const written = sourceOf(writtenGroupMolecules("CONH").typed, false) as { attrs: Record<string, string>; kids: unknown[] };
    const moved = { ...written, attrs: { ...written.attrs, id: "999", p: "1 2", color: "4", Z: "7" } };
    expect(isOwnEmptyGroupStructure({ label: "CONH" }, moved, CDXML_SOURCE_FORMAT)).toBe(true);
    expect(normalizedSourceNode(moved)).toBe(normalizedSourceNode(written));
    for (const [name, other] of [
      ["an isotope", { ...written, attrs: { ...written.attrs, Isotope: "13" } }],
      ["a charge", { ...written, attrs: { ...written.attrs, Charge: "-1" } }],
      ["another label", { ...written, attrs: { ...written.attrs, GenericNickname: "CONH2" } }],
      ["a run of text more", { ...written, kids: [...written.kids, node("t", {}, [node("s", {}, [], "D")])] }],
      ["another element more", { ...written, kids: [...written.kids, node("objecttag", { Name: "x" })] }],
      ["a body", { ...written, kids: [...written.kids, node("fragment", {}, [node("n", { Isotope: "13" })])] }]
    ] as const) {
      expect(isOwnEmptyGroupStructure({ label: "CONH" }, other, CDXML_SOURCE_FORMAT), name).toBe(false);
    }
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
    expect(isOwnEmptyGroupStructure({ label: "OMe" }, sourceOf(opened!, true), "molfile-v3000")).toBe(false);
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
    for (const record of records) expect(isOwnEmptyGroupStructure({ label: "CONH" }, record.source, CDXML_SOURCE_FORMAT)).toBe(false);
    expect(isOwnEmptyGroupStructure({ label: "CONH" }, molecule.superatoms[0]!.expandedStructure, "molfile-v3000")).toBe(false);
  });

  it("never throws, whatever it is given", () => {
    const hostile = new Proxy({}, { ownKeys() { throw new Error("no"); }, get() { throw new Error("no"); } });
    let deep: Record<string, unknown> = node("n");
    for (let level = 0; level < 100_000; level += 1) deep = node("n", {}, [deep]);
    for (const structure of [hostile, deep, 5, null, undefined, {}, [], "M  V30 ".repeat(100_000), node("n", { id: 5 as never })]) {
      for (const format of ["molfile-v3000", CDXML_SOURCE_FORMAT, undefined]) {
        expect(isOwnEmptyGroupStructure({ label: "OMe" }, structure, format)).toBe(false);
      }
    }
    expect(isOwnEmptyGroupStructure(hostile as never, "x", "molfile-v3000")).toBe(false);
  });
});

describe("the nodes the import keeps of the atoms inside a group", () => {
  it("an element's plain node is the writer's for that element and for no other", () => {
    const oxygen = sourceOf(writtenGroupMolecules("O").plain!, false);
    const carbon = sourceOf(writtenGroupMolecules("C").plain!, false);
    expect(isOwnEmptyGroupStructure({ label: "O" }, oxygen, CDXML_SOURCE_FORMAT)).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "C" }, carbon, CDXML_SOURCE_FORMAT)).toBe(true);
    expect(isOwnEmptyGroupStructure({ label: "C" }, oxygen, CDXML_SOURCE_FORMAT)).toBe(false);
    expect(isOwnEmptyGroupStructure({ label: "O" }, { ...oxygen, attrs: { ...(oxygen.attrs as object), Isotope: "18" } }, CDXML_SOURCE_FORMAT)).toBe(false);
  });
});

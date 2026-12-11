import { describe, expect, it } from "vitest";
import { cdxElementFromOrderedTree, readCdx, writeCdx, type CdxElement, type CdxWarning } from "./cdxBinary";
import { cdxmlElementTextReading, cdxmlTextShowsElement, type CdxmlImportedElementAtom } from "./cdxmlNodeReading";
import { parseCdxml } from "./cdxmlXml";
import { importCdx, openChemDraftPayload, type ChemDraftOpenResult } from "./index";

// Round 4 of the CDX/CDXML follow-ups (AGENTS.md §7, §11): a numeric Element the import reads as no
// element reopens from CDX as the same unknown atom, and text the import discards is always named.

const page = (body: string) => `<CDXML><page id="1"><fragment id="2">${body}</fragment></page></CDXML>`;
const tree = (xml: string) => cdxElementFromOrderedTree(parseCdxml(xml));
const nodes = (root: CdxElement): CdxElement[] => [...(root.name === "n" ? [root] : []), ...root.kids.flatMap(nodes)];
const elements = (opened: ChemDraftOpenResult) =>
  (opened.document as { pages: { objects: { atoms?: { element: string }[] }[] }[] }).pages[0]!.objects[0]!.atoms!.map((atom) => atom.element);

/** O - node 6 - N, node 6 carrying `attributes` and, optionally, `text`. */
const chain = (attributes: string, text?: string) => page(
  `<n id="5" p="0 0" Element="8"/><n id="6" p="10 0" ${attributes}>${text === undefined ? "" : `<t><s>${text}</s></t>`}</n>` +
  `<n id="7" p="20 0" Element="7"/><b id="8" B="5" E="6" Order="1"/><b id="9" B="6" E="7" Order="1"/>`);

const toCdx = (source: string) => {
  const warnings: CdxWarning[] = [];
  const bytes = writeCdx(tree(source), warnings);
  return { bytes, warnings };
};
const spellingWarnings = (warnings: readonly CdxWarning[]) =>
  warnings.filter((warning) => warning.code === "cdx.element_spelling_not_written");

describe("a numeric Element the CDXML import reads as no element", () => {
  it.each(["+6", "6.0", "-6"])("Element=\"%s\" imports and reopens from CDX as the unknown atom, with a warning", (spelling) => {
    const source = chain(`Element="${spelling}"`);
    expect(elements(openChemDraftPayload(source))).toEqual(["O", "*", "N"]);
    const { bytes, warnings } = toCdx(source);
    expect(elements(importCdx(bytes))).toEqual(["O", "*", "N"]);
    const written = nodes(readCdx(bytes)).find((node) => node.attrs.id === "6");
    expect(written?.attrs.Element).toBeUndefined();
    expect(spellingWarnings(warnings)).toEqual([{
      code: "cdx.element_spelling_not_written", sourceObjectId: "6",
      message: `CDX export: Element="${spelling}" on node 6 names no element as the CDXML import reads it, so it was not written; ` +
        `the node was written as the unknown atom "*" it imports as.`
    }]);
    expect(warnings.some((warning) => warning.code === "cdx.unencodable_data")).toBe(false);
  });

  it.each(["+6", "6.0", "-6"])("keeps the own label an Unspecified node with Element=\"%s\" imports as", (spelling) => {
    const source = chain(`NodeType="Unspecified" Element="${spelling}"`, "Ph");
    const imported = elements(openChemDraftPayload(source));
    const { bytes, warnings } = toCdx(source);
    expect(elements(importCdx(bytes))).toEqual(imported);
    expect(imported).not.toContain("C");
    expect(spellingWarnings(warnings).map((warning) => warning.message)).toEqual([
      `CDX export: Element="${spelling}" on node 6 names no element as the CDXML import reads it, so it was not written; ` +
        `the node's own label "Ph", which the import reads, was kept.`
    ]);
  });

  it("writes an atomic number the import reads, however it is spelled, without a warning", () => {
    const source = chain(`Element="06"`);
    expect(elements(openChemDraftPayload(source))).toEqual(["O", "C", "N"]);
    const { bytes, warnings } = toCdx(source);
    expect(nodes(readCdx(bytes)).find((node) => node.attrs.id === "6")?.attrs.Element).toBe("6");
    expect(elements(importCdx(bytes))).toEqual(["O", "C", "N"]);
    expect(spellingWarnings(warnings)).toEqual([]);
  });

  it("leaves the spelling out of a connection point, and says so", () => {
    const source = page(`
      <n id="9" p="0 0" NodeType="Nickname"><t><s>OMe</s></t><fragment id="19">
        <n id="20" p="0 0" Element="8"/><n id="21" p="10 0"/>
        <n id="25" p="-10 0" NodeType="ExternalConnectionPoint" Element="+6"/>
        <b id="26" B="25" E="20" Order="1"/><b id="27" B="20" E="21" Order="1"/>
      </fragment></n>
      <n id="3" p="-30 0" Element="17"/><b id="4" B="9" E="3" Order="1"/>`);
    const { bytes, warnings } = toCdx(source);
    expect(nodes(readCdx(bytes)).find((node) => node.attrs.id === "25")?.attrs.Element).toBeUndefined();
    expect(spellingWarnings(warnings)).toEqual([expect.objectContaining({ sourceObjectId: "25" })]);
    expect(spellingWarnings(warnings)[0]!.message).toContain(`Element="+6" on connection point node 25`);
  });
});

const textNotRead = (result: { warnings: readonly { code: string; message: string; sourceObjectId?: string }[] }) =>
  result.warnings.filter((warning) => warning.code === "cdxml.atom_label_text_not_read");

describe("cdxml.atom_label_text_not_read names discarded text whatever the Element", () => {
  it("names text on a node whose Element is an atomic number", () => {
    const opened = openChemDraftPayload(chain(`Element="8"`, "Ph"));
    expect(elements(opened)).toEqual(["O", "O", "N"]);
    expect(textNotRead(opened)).toEqual([{
      code: "cdxml.atom_label_text_not_read", sourceObjectId: "6",
      message: `CDXML node 6's own text "Ph" was not imported: the node was imported as O, the element its Element "8" names.`
    }]);
  });

  it("names text on a node with no Element, which imports as carbon", () => {
    expect(textNotRead(openChemDraftPayload(chain("", "Ph"))).map((warning) => warning.message)).toEqual([
      `CDXML node 6's own text "Ph" was not imported: the node states no Element, so it was imported as carbon (C).`
    ]);
  });

  it("names text on a node whose numeric Element names no element", () => {
    expect(textNotRead(openChemDraftPayload(chain(`Element="+6"`, "Ph"))).map((warning) => warning.message)).toEqual([
      `CDXML node 6's own text "Ph" was not imported: its Element "+6" names no element, so the node was imported as the unknown atom (*).`
    ]);
  });

  it("names text on a plain isotopic node", () => {
    const opened = openChemDraftPayload(chain(`Element="Pr" Isotope="141"`, "nPr"));
    expect(elements(opened)).toEqual(["O", "Pr", "N"]);
    expect(textNotRead(opened).map((warning) => warning.message)).toEqual([
      `CDXML node 6's own text "nPr" was not imported: the node was imported as Pr with isotope 141, as its Element "Pr" and Isotope state.`
    ]);
  });

  it("is silent when the text only draws the element the node imports as", () => {
    for (const source of [
      chain(`Element="8" NumHydrogens="1"`, "OH"),
      chain(`Element="7" NumHydrogens="2"`, "H2N"),
      chain(`Element="7" Charge="1"`, "NH2+"),
      chain(`Element="Pr" Isotope="141"`, "141Pr"),
      chain(`Element="1" Isotope="2"`, "D"),
      chain("", "CH2"),
      chain(`Element="+6"`, "*")
    ]) expect(textNotRead(openChemDraftPayload(source))).toEqual([]);
  });

  it("reads element text the same way for every symbol", () => {
    const atom = (element: string, more: Partial<CdxmlImportedElementAtom> = {}): CdxmlImportedElementAtom =>
      ({ element, formalCharge: 0, hydrogens: 0, ...more });
    expect(cdxmlTextShowsElement("H3C", atom("C", { hydrogens: 3 }))).toBe(true);
    expect(cdxmlTextShowsElement("O –", atom("O", { formalCharge: -1 }))).toBe(true);
    expect(cdxmlTextShowsElement("¹³C", atom("C", { isotope: 13 }))).toBe(true);
    expect(cdxmlTextShowsElement("CH₃•", atom("C", { hydrogens: 3, markRadicals: 1 }))).toBe(true);
    expect(cdxmlTextShowsElement("2H", atom("D"))).toBe(true);
    expect(cdxmlTextShowsElement("Ph", atom("O"))).toBe(false);
    expect(cdxmlTextShowsElement("Cl", atom("C"))).toBe(false);
    expect(cdxmlTextShowsElement("OMe", atom("O"))).toBe(false);
    // Text that says less than the atom is silent; text that says more (or otherwise) warns.
    expect(cdxmlTextShowsElement("N", atom("N", { hydrogens: 3, hydrogensImplicit: true }))).toBe(true);
    expect(cdxmlTextShowsElement("N", atom("N", { hydrogens: 3 }))).toBe(true);
    expect(cdxmlTextShowsElement("CH3", atom("C", { isotope: 13, hydrogens: 3 }))).toBe(true);
    expect(cdxmlTextShowsElement("C", atom("C", { hydrogens: 3 }))).toBe(true);
    expect(cdxmlTextShowsElement("C", atom("C", { formalCharge: 1 }))).toBe(true);
    expect(cdxmlTextShowsElement("13CH3", atom("C", { hydrogens: 3 }))).toBe(false);
    expect(cdxmlTextShowsElement("CH2", atom("C", { hydrogens: 3 }))).toBe(false);
    expect(cdxmlTextShowsElement("Na+", atom("Na"))).toBe(false);
    expect(cdxmlTextShowsElement("C+", atom("C"))).toBe(false);
    expect(cdxmlTextShowsElement("NH", atom("N", { hydrogens: 3, hydrogensImplicit: true }))).toBe(false);
  });

  it("reads what element text states", () => {
    expect(cdxmlElementTextReading("¹³CH₃", "C")).toEqual({ isotope: 13, hydrogens: 3, hydrogensShown: true, charge: 0, radical: false });
    expect(cdxmlElementTextReading("H2N", "N")).toEqual({ isotope: undefined, hydrogens: 2, hydrogensShown: true, charge: 0, radical: false });
    expect(cdxmlElementTextReading("O2−", "O")).toEqual({ isotope: undefined, hydrogens: 0, hydrogensShown: false, charge: -2, radical: false });
    expect(cdxmlElementTextReading("Na+", "Na")).toEqual({ isotope: undefined, hydrogens: 0, hydrogensShown: false, charge: 1, radical: false });
    expect(cdxmlElementTextReading("T", "H")).toEqual({ isotope: 3, hydrogens: 0, hydrogensShown: false, charge: 0, radical: false });
    expect(cdxmlElementTextReading("3D", "H")).toBeUndefined();
    expect(cdxmlElementTextReading("nPr", "Pr")).toBeUndefined();
  });
});

describe("cdxml.atom_label_text_not_read names element text that disagrees with the imported atom", () => {
  /** A lone node carrying `attributes` and the text `text`. */
  const lone = (attributes: string, text: string) => page(`<n id="6" p="0 0" ${attributes}><t><s>${text}</s></t></n>`);
  /** A node carrying `attributes` and `text`, bonded once to a chlorine. */
  const terminal = (attributes: string, text: string) => page(
    `<n id="6" p="0 0" ${attributes}><t><s>${text}</s></t></n><n id="7" p="10 0" Element="17"/><b id="8" B="6" E="7" Order="1"/>`);

  it("names 13CH3 on an ordinary carbon", () => {
    const opened = openChemDraftPayload(terminal(`Element="6"`, "13CH3"));
    expect(elements(opened)).toEqual(["C", "Cl"]);
    expect(textNotRead(opened)).toEqual([{
      code: "cdxml.atom_label_text_not_read", sourceObjectId: "6",
      message: `CDXML node 6's own text "13CH3" was not imported: it draws the element, but not the atom the node was imported as: C, charge 0, 3 hydrogens.`
    }]);
  });

  it("names Na+ on a neutral sodium", () => {
    const opened = openChemDraftPayload(lone(`Element="11" NumHydrogens="0"`, "Na+"));
    expect(textNotRead(opened).map((warning) => warning.message)).toEqual([
      `CDXML node 6's own text "Na+" was not imported: it draws the element, but not the atom the node was imported as: Na, charge 0, 0 hydrogens.`
    ]);
  });

  it("names an element label whose hydrogens the atom does not carry", () => {
    expect(textNotRead(openChemDraftPayload(terminal(`Element="7" NumHydrogens="1"`, "NH2")))).toHaveLength(1);
    expect(textNotRead(openChemDraftPayload(terminal(`Element="6"`, "CH3•")))).toHaveLength(1);
  });

  it("is silent when the text draws the imported atom's isotope, charge and hydrogens", () => {
    for (const source of [
      terminal(`Element="6" Isotope="13"`, "13CH3"),
      terminal(`Element="6" Isotope="13" NumHydrogens="3"`, "¹³CH₃"),
      terminal(`Element="7" NumHydrogens="2"`, "NH2"),
      terminal(`Element="7"`, "NH2"),
      lone(`Element="11" Charge="1"`, "Na+"),
      lone(`Element="11" Charge="1" NumHydrogens="0"`, "Na⁺")
    ]) expect(textNotRead(openChemDraftPayload(source))).toEqual([]);
  });

  it("is silent on a bare N whose hydrogens the import derives", () => {
    for (const source of [lone(`Element="7"`, "N"), terminal(`Element="7"`, "N")]) {
      expect(textNotRead(openChemDraftPayload(source))).toEqual([]);
      expect(textNotRead(importCdx(toCdx(source).bytes))).toEqual([]);
    }
  });

  it("names NH on a nitrogen with three hydrogens", () => {
    expect(textNotRead(openChemDraftPayload(lone(`Element="7"`, "NH")))).toEqual([{
      code: "cdxml.atom_label_text_not_read", sourceObjectId: "6",
      message: `CDXML node 6's own text "NH" was not imported: it draws the element, but not the atom the node was imported as: N, charge 0, 3 hydrogens.`
    }]);
    expect(textNotRead(openChemDraftPayload(lone(`Element="7" NumHydrogens="3"`, "NH")))).toHaveLength(1);
  });

  it("names the source format, CDXML or CDX, in the warning", () => {
    const source = terminal(`Element="6"`, "13CH3");
    const fromCdxml = textNotRead(openChemDraftPayload(source));
    const fromCdx = textNotRead(importCdx(toCdx(source).bytes));
    expect(fromCdxml.map((warning) => warning.message)).toEqual([
      `CDXML node 6's own text "13CH3" was not imported: it draws the element, but not the atom the node was imported as: C, charge 0, 3 hydrogens.`
    ]);
    expect(fromCdx).toHaveLength(1);
    expect(fromCdx[0]!.message).toMatch(/^CDX node \d+'s own text "13CH3" was not imported: /u);
    expect(fromCdx[0]!.message).not.toContain("CDXML");
  });
});

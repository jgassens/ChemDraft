import { describe, expect, it } from "vitest";
import { cdxElementFromOrderedTree, readCdx, writeCdx, type CdxElement, type CdxWarning } from "./cdxBinary";
import { cdxmlTextShowsElement } from "./cdxmlNodeReading";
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
      message: `Node 6's own text "Ph" was not imported: the node was imported as O, the element its Element "8" names.`
    }]);
  });

  it("names text on a node with no Element, which imports as carbon", () => {
    expect(textNotRead(openChemDraftPayload(chain("", "Ph"))).map((warning) => warning.message)).toEqual([
      `Node 6's own text "Ph" was not imported: the node states no Element, so it was imported as carbon (C).`
    ]);
  });

  it("names text on a node whose numeric Element names no element", () => {
    expect(textNotRead(openChemDraftPayload(chain(`Element="+6"`, "Ph"))).map((warning) => warning.message)).toEqual([
      `Node 6's own text "Ph" was not imported: its Element "+6" names no element, so the node was imported as the unknown atom (*).`
    ]);
  });

  it("names text on a plain isotopic node", () => {
    const opened = openChemDraftPayload(chain(`Element="Pr" Isotope="141"`, "nPr"));
    expect(elements(opened)).toEqual(["O", "Pr", "N"]);
    expect(textNotRead(opened).map((warning) => warning.message)).toEqual([
      `Node 6's own text "nPr" was not imported: the node was imported as Pr with isotope 141, as its Element "Pr" and Isotope state.`
    ]);
  });

  it("is silent when the text only draws the element the node imports as", () => {
    for (const source of [
      chain(`Element="8" NumHydrogens="1"`, "OH"),
      chain(`Element="7" NumHydrogens="2"`, "H2N"),
      chain(`Element="7" Charge="1"`, "NH3+"),
      chain(`Element="Pr" Isotope="141"`, "141Pr"),
      chain(`Element="1" Isotope="2"`, "D"),
      chain("", "CH3"),
      chain(`Element="+6"`, "*")
    ]) expect(textNotRead(openChemDraftPayload(source))).toEqual([]);
  });

  it("reads element text the same way for every symbol", () => {
    expect(cdxmlTextShowsElement("H3C", "C")).toBe(true);
    expect(cdxmlTextShowsElement("O –", "O")).toBe(true);
    expect(cdxmlTextShowsElement("¹³C", "C")).toBe(true);
    expect(cdxmlTextShowsElement("Ph", "O")).toBe(false);
    expect(cdxmlTextShowsElement("Cl", "C")).toBe(false);
    expect(cdxmlTextShowsElement("OMe", "O")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { XMLParser } from "fast-xml-parser";
import { createEmptyDocument, type ChemDraftDocument, type MoleculeObject, type TableObject, type TextObject } from "@chemdraft/chem-core";
import { cdxElementFromOrderedTree, cdxElementToCdxml, CDX_NATIVE_ENVELOPE_ATTRIBUTE, readCdx, writeCdx } from "./cdxBinary";
import { textContent } from "./cdxmlText";
import { elementView, parseCdxml, xmlRootElement, type OrderedXmlTree } from "./cdxmlXml";
import { readCdxmlDocumentStyle } from "./documentStyle";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "./index";

const numberLikeTexts = ["3.00", "007.50", "0001", "+5", "1e3", "0xA0", " 3.00", "-0", "1.", ".5", "Infinity", "true"] as const;
const formats = ["CDXML", "CDX"] as const;
const placements = [{ name: "on the page", offPage: false }, { name: "off the page", offPage: true }] as const;

const rawFixtureParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseAttributeValue: false,
  parseTagValue: false,
  trimValues: false
});
const rawTree = (xml: string) => rawFixtureParser.parse(xml) as OrderedXmlTree;
const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function elements(tree: OrderedXmlTree, name: string) {
  const found: ReturnType<typeof elementView>[] = [];
  const visit = (nodes: OrderedXmlTree) => {
    for (const node of nodes) {
      const element = elementView(node);
      if (!element) continue;
      if (element.name === name) found.push(element);
      visit(element.children);
    }
  };
  visit(tree);
  return found.flatMap(element => element === undefined ? [] : [element]);
}

function visibleTextValues(xml: string): string[] {
  return elements(rawTree(xml), "t").map(element => textContent(element.children));
}

// Every visible caption, kept apart by where it sits, as its own list of [bold, text] runs.
function visibleCaptions(xml: string) {
  const children = (nodes: OrderedXmlTree, name: string) => nodes.flatMap(node => {
    const element = elementView(node);
    return element?.name === name ? [element] : [];
  });
  const runs = (caption: { children: OrderedXmlTree }) => caption.children.map(node => {
    const run = elementView(node);
    return run ? [(Number(run.attributes.face ?? 0) & 1) === 1, textContent(run.children)] : [false, textContent([node])];
  });
  const page = elements(rawTree(xml), "page")[0]!.children;
  return {
    page: children(page, "t").map(runs),
    cells: children(page, "group").flatMap(group => children(group.children, "t")).map(runs),
    labels: children(page, "fragment").flatMap(fragment => children(fragment.children, "n"))
      .flatMap(atom => children(atom.children, "t")).map(runs)
  };
}

function expectedCaptions(value: string, cells: number) {
  return {
    page: [[[false, value]], [[false, "yield "], [true, value], [false, " g"]]],
    cells: Array.from({ length: cells }, () => [[false, value]]),
    labels: [[[false, value]]]
  };
}

function externalSource(value: string, offPage: boolean): string {
  const p = offPage ? -100 : 40;
  const text = escapeXml(value);
  return `<CDXML><page id="1" BoundingBox="0 0 612 792">
    <t id="plain" p="${p} ${p}">${text}</t>
    <t id="styled" p="${p} ${p + 30}">yield <s face="1">${text}</s> g</t>
    <fragment id="molecule"><n id="label" NodeType="Unspecified" p="${p} ${p + 60}"><t><s>${text}</s></t></n></fragment>
  </page></CDXML>`;
}

function openExternal(source: string, format: typeof formats[number]) {
  return format === "CDXML"
    ? openChemDraftPayload(source)
    : importCdx(writeCdx(cdxElementFromOrderedTree(rawTree(source))));
}

function requireDocument(result: ReturnType<typeof openChemDraftPayload>): ChemDraftDocument {
  expect(result.document, JSON.stringify(result.warnings)).toBeDefined();
  return result.document!;
}

function expectExternalDocument(document: ChemDraftDocument, value: string): void {
  const objects = document.pages[0]!.objects;
  const texts = objects.filter((object): object is TextObject => object.type === "text");
  expect(texts.map(text => text.text)).toEqual([value, `yield ${value} g`]);
  expect(texts[1]!.spans.map(span => [span.text, span.style.fontWeight])).toEqual(
    [["yield ", undefined], [value, 700], [" g", undefined]]);
  const molecules = objects.filter((object): object is MoleculeObject => object.type === "molecule");
  expect(molecules).toHaveLength(1);
  expect(molecules[0]!.atoms.map(atom => atom.element)).toEqual([value.trim()]);
  for (const format of formats) {
    expect(visibleCaptions(exportVisible(document, format).xml), `${format} visible captions`).toEqual(expectedCaptions(value, 0));
  }
}

function nativeDocument(value: string, offPage: boolean): ChemDraftDocument {
  const document = createEmptyDocument();
  const x = offPage ? -240 : 60;
  const y = offPage ? -240 : 60;
  const plain: TextObject = { id: "plain", type: "text", x, y, width: 220, height: 24, rotation: 0,
    style: {}, text: value, spans: [] };
  const styled: TextObject = { id: "styled", type: "text", x, y: y + 40, width: 260, height: 24, rotation: 0,
    style: {}, text: `yield ${value} g`, spans: [
      { text: "yield ", script: "normal", style: {} },
      { text: value, script: "normal", style: { fontWeight: 700 } },
      { text: " g", script: "normal", style: {} }
    ] };
  const table: TableObject = { id: "table", type: "table", x, y: y + 80, width: 180, height: 60, rotation: 0,
    style: {}, tableVersion: 1,
    columns: [{ id: "column", align: "left", width: { mode: "auto" }, formula: "off" }],
    rows: [{ id: "row", cells: [{ text: value, spans: [], formula: "off" }] }],
    headerRowCount: 0, footnotes: [],
    tableStyle: { preset: "grid", topRulePt: 1, headerRulePt: 0.5, bottomRulePt: 1, gridRulePt: 0.5,
      headerBold: false, cellPaddingPx: { x: 6, y: 2 } }
  };
  const molecule: MoleculeObject = { id: "molecule", type: "molecule", x, y: y + 160, width: 40, height: 24, rotation: 0,
    style: {}, structure: "", structureFormat: "unknown", superatoms: [], rGroups: [],
    atoms: [{ id: "label", element: value, x, y: y + 160, formalCharge: 0, labelLiteral: true }], bonds: [] };
  document.pages[0]!.objects = [plain, styled, table, molecule];
  return document;
}

function exportVisible(document: ChemDraftDocument, format: typeof formats[number]) {
  const result = format === "CDXML"
    ? exportDocumentToCdxml(document, { embedNativePayload: false })
    : exportDocumentToCdx(document, { embedNativePayload: false });
  return { result, xml: "bytes" in result ? cdxElementToCdxml(readCdx(result.bytes)) : result.contents };
}

describe.each(placements)("number-like text $name", ({ offPage }) => {
  it.each(numberLikeTexts)("opens %j exactly from external CDXML and CDX", value => {
    const source = externalSource(value, offPage);
    for (const format of formats) expectExternalDocument(requireDocument(openExternal(source, format)), value);
  });

  it.each(numberLikeTexts)("exports %j exactly to visible CDXML and CDX", value => {
    const document = nativeDocument(value, offPage);
    for (const format of formats) {
      const { result, xml } = exportVisible(document, format);
      expect(visibleCaptions(xml), `${format} visible captions`).toEqual(expectedCaptions(value, 1));
      const reopened = "bytes" in result ? importCdx(result.bytes) : openChemDraftPayload(result.contents);
      const objects = requireDocument(reopened).pages[0]!.objects;
      const reopenedTexts = objects.filter((object): object is TextObject => object.type === "text");
      // In order: the plain caption, the styled caption, the table cell.
      expect(reopenedTexts.map(text => text.text), `${format} reopened text`).toEqual([value, `yield ${value} g`, value]);
      expect(reopenedTexts.map(text => text.spans.map(span => [span.text, span.style.fontWeight]))).toEqual([
        format === "CDXML" ? [] : [[value, undefined]],
        [["yield ", undefined], [value, 700], [" g", undefined]],
        [[value, undefined]]
      ]);
      const molecules = objects.filter((object): object is MoleculeObject => object.type === "molecule");
      expect(molecules.map(molecule => molecule.atoms.map(atom => atom.element))).toEqual([[value.trim()]]);
      expect(visibleCaptions(exportVisible(requireDocument(reopened), format).xml), `${format} re-export captions`)
        .toEqual(expectedCaptions(value, 1));
    }
  });
});

it("keeps attributes, ids and coordinates numeric while leaving text raw", () => {
  const source = `<CDXML BondLength="007.50" LabelSize="12"><page id="0001"><fragment id="0xA0"><n id="+5" Element="6" p="007.50 +5"/></fragment></page></CDXML>`;
  const root = xmlRootElement(parseCdxml(source))!;
  expect(root.attributes).toMatchObject({ BondLength: "007.50", LabelSize: "12" });
  expect(readCdxmlDocumentStyle(source).style).toMatchObject({ bondLengthPt: 7.5, labelSizePt: 12 });
  const molecule = requireDocument(openChemDraftPayload(source)).pages[0]!.objects[0] as MoleculeObject;
  expect(molecule.atoms[0]).toMatchObject({ element: "C", x: 10, y: 5 * 96 / 72 });
  expect(molecule.compatibility?.originalId).toBe("0xA0");
});

it("decodes entities once without coercing the decoded text or trimming whitespace", () => {
  const tree = parseCdxml(`<CDXML><page><t><s>&#51;.00</s><s>true</s><s> 3.00</s><s>&amp;#51;.00</s></t></page></CDXML>`);
  expect(elements(tree, "s").map(element => textContent(element.children))).toEqual(["3.00", "true", " 3.00", "&#51;.00"]);
});

function fixtureDocument(): ChemDraftDocument {
  const document = requireDocument(openChemDraftPayload(`<CDXML><page id="1" BoundingBox="0 0 612 792"><t id="2" p="30 40"><s>old</s></t></page></CDXML>`));
  const text = document.pages[0]!.objects[0] as TextObject;
  text.text = "3.00";
  text.spans = [];
  return document;
}

// Captured with exportDocumentToCdxml/exportDocumentToCdx before parseTagValue was disabled.
// The hashes are the old reader's expected values for both these files and newly written ones.
const releasedFixtures = {
  cdxmlHash: "fe1dc194d8cb2819ec77099929f3dc55116374b6bfc6f87355d6aa74529d26c1",
  cdxHash: "7396fa7e62084f129961c0d013f90df1cd193f3bc29b1d332b777239352ace44",
  cdxml: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE CDXML SYSTEM "http://www.cambridgesoft.com/xml/cdxml.dtd">
<CDXML CreationProgram="ChemDraft" attrib4345="|x|32">
  <colortable>
    <color r="1" g="1" b="1"/>
    <color r="0" g="0" b="0"/>
    <color r="1" g="0" b="0"/>
    <color r="1" g="1" b="0"/>
    <color r="0" g="1" b="0"/>
    <color r="0" g="1" b="1"/>
    <color r="0" g="0" b="1"/>
    <color r="1" g="0" b="1"/>
  </colortable>
  <page id="page_001" BoundingBox="0 0 612 792">
    <t id="2" p="30 40">3.00</t>
${"  "}
    <objecttag Name="org.chemdraft/codec-version" Persistent="yes" TagType="String" Value="chemdraft.cdxml.v2"/>
    <objecttag Name="org.chemdraft/schema-version" Persistent="yes" TagType="String" Value="chemdraft.document.v1"/>
    <objecttag Name="org.chemdraft/native-payload-hash" Persistent="yes" TagType="String" Value="6f277bf748149a18ee393d31594d9c8076a8f5c0298923f7a016a2c74c9eb23f"/>
    <objecttag Name="org.chemdraft/visible-cdxml-hash" Persistent="yes" TagType="String" Value="fe1dc194d8cb2819ec77099929f3dc55116374b6bfc6f87355d6aa74529d26c1"/>
    <objecttag Name="org.chemdraft/native-document" Persistent="yes" TagType="String" Value="eyJzY2hlbWEiOiJjaGVtZHJhZnQuZG9jdW1lbnQudjEiLCJpZCI6ImRvY18wMDEiLCJ0aXRsZSI6IkltcG9ydGVkIENEWE1MLmNoZW1kcmFmdCIsImNyZWF0ZWRBdCI6IjIwMjYtMDUtMjlUMDA6MDA6MDAuMDAwWiIsInVwZGF0ZWRBdCI6IjIwMjYtMDUtMjlUMDA6MDA6MDAuMDAwWiIsInBhZ2VzIjpbeyJpZCI6InBhZ2VfMDAxIiwid2lkdGgiOjgxNiwiaGVpZ2h0IjoxMDU2LCJtYXJnaW4iOnsidG9wIjo3MiwicmlnaHQiOjcyLCJib3R0b20iOjcyLCJsZWZ0Ijo3Mn0sImxheW91dCI6eyJwcmVzZXRJZCI6ImxldHRlciIsIm9yaWVudGF0aW9uIjoicG9ydHJhaXQiLCJ3aWR0aFB4Ijo4MTYsImhlaWdodFB4IjoxMDU2LCJtYXJnaW5Ub3BQeCI6NzIsIm1hcmdpblJpZ2h0UHgiOjcyLCJtYXJnaW5Cb3R0b21QeCI6NzIsIm1hcmdpbkxlZnRQeCI6NzIsInNvdXJjZVVuaXQiOiJpbmNoIiwic291cmNlV2lkdGgiOjguNSwic291cmNlSGVpZ2h0IjoxMX0sImNvbXBhdGliaWxpdHkiOnsic291cmNlRm9ybWF0IjoiY2R4bWwiLCJvcmlnaW5hbElkIjoiMSIsIndhcm5pbmdzIjpbXSwidW5rbm93biI6eyJjZHhtbFBhZ2VBdHRyaWJ1dGVzIjp7ImlkIjoiMSIsIkJvdW5kaW5nQm94IjoiMCAwIDYxMiA3OTIifSwiY2R4bWxSb290UGFnZUF0dHJpYnV0ZXMiOnt9LCJjZHhtbFBhZ2VOYXRpdmVTZXR1cCI6Ils4MTYsMTA1Niw3Miw3Miw3Miw3MixcImxldHRlclwiLFwicG9ydHJhaXRcIiw4MTYsMTA1Niw3Miw3Miw3Miw3MixcImluY2hcIiw4LjUsMTFdIn19LCJvYmplY3RzIjpbeyJpZCI6ImNkeG1sX3RleHRfMV8xIiwieCI6NDAsInkiOjUzLjMzMzMzMzMzMzMzMzMzNiwid2lkdGgiOjM2LCJoZWlnaHQiOjI0LCJyb3RhdGlvbiI6MCwic3R5bGUiOnt9LCJjb21wYXRpYmlsaXR5Ijp7InNvdXJjZUZvcm1hdCI6ImNkeG1sIiwib3JpZ2luYWxJZCI6IjIiLCJ3YXJuaW5ncyI6W10sInVua25vd24iOnsiY2R4bWxUZXh0RWxlbWVudCI6Ijx0IGlkPVwiMlwiIHA9XCIzMCA0MFwiPjxzPm9sZDwvcz48L3Q-IiwiY2R4bWxUZXh0Rm9udFRhYmxlIjpbXSwiY2R4bWxUZXh0Q29sb3JUYWJsZSI6eyIwIjoiIzAwMDAwMCIsIjEiOiIjZmZmZmZmIiwiMiI6IiNmZmZmZmYiLCIzIjoiIzAwMDAwMCIsIjQiOiIjZmYwMDAwIiwiNSI6IiNmZmZmMDAiLCI2IjoiIzAwZmYwMCIsIjciOiIjMDBmZmZmIiwiOCI6IiMwMDAwZmYiLCI5IjoiI2ZmMDBmZiJ9LCJjZHhtbFRleHROYXRpdmVTdGF0ZSI6IltcIm9sZFwiLFt7XCJ0ZXh0XCI6XCJvbGRcIixcInNjcmlwdFwiOlwibm9ybWFsXCIsXCJzdHlsZVwiOnt9fV0se30sMzYsMjQsMF0ifX0sInR5cGUiOiJ0ZXh0IiwidGV4dCI6IjMuMDAiLCJzcGFucyI6W119XSwiY3Jvc3NpbmdzIjpbXX1dLCJzZWxlY3Rpb24iOnsib2JqZWN0SWRzIjpbXX0sInN0eWxlcyI6e30sInBsdWdpbnMiOnt9LCJjb21wYXRpYmlsaXR5Ijp7Indhcm5pbmdzIjpbXX0sImZvcm1hdFZlcnNpb24iOiIxLjIuMCIsIm1pbkFwcFZlcnNpb24iOiIxLjIuMCJ9"/>
  </page>
</CDXML>
`,
  cdxBase64: "VmpDRDAxMDAEAwIBAAAAAAAAAAAAAACAAAAAAAMACwAAAENoZW1EcmFmdEVDAQAyR0MDAHh5ekRD2wl7ImZvcm1hdCI6Im9yZy5jaGVtZHJhZnQvY2R4LWVudmVsb3BlLnYxIiwidmlzaWJsZUhhc2hWZXJzaW9uIjoiMiIsInZpc2libGVCaW5hcnlIYXNoIjoiNDNhNTQxMGNmYzVmMTM1NGM2OGQ4MzYzMTQzZDcyYzM2OTNlZTg4Y2NiOWY3NjEzNjI1YWE4NmM3MzgxNzUzYyIsInRhZ3MiOltbIm9yZy5jaGVtZHJhZnQvY29kZWMtdmVyc2lvbiIsImNoZW1kcmFmdC5jZHhtbC52MiJdLFsib3JnLmNoZW1kcmFmdC9zY2hlbWEtdmVyc2lvbiIsImNoZW1kcmFmdC5kb2N1bWVudC52MSJdLFsib3JnLmNoZW1kcmFmdC9uYXRpdmUtcGF5bG9hZC1oYXNoIiwiNmYyNzdiZjc0ODE0OWExOGVlMzkzZDMxNTk0ZDljODA3NmE4ZjVjMDI5ODkyM2Y3YTAxNmEyYzc0YzllYjIzZiJdLFsib3JnLmNoZW1kcmFmdC92aXNpYmxlLWNkeG1sLWhhc2giLCI3Mzk2ZmE3ZTYyMDg0ZjEyOTk2MWMwZDAxM2Y5MGRmMWNkMTkzZjNiYzI5YjFkMzMyYjc3NzIzOTM1MmFjZTQ0Il0sWyJvcmcuY2hlbWRyYWZ0L25hdGl2ZS1kb2N1bWVudCIsImV5SnpZMmhsYldFaU9pSmphR1Z0WkhKaFpuUXVaRzlqZFcxbGJuUXVkakVpTENKcFpDSTZJbVJ2WTE4d01ERWlMQ0owYVhSc1pTSTZJa2x0Y0c5eWRHVmtJRU5FV0UxTUxtTm9aVzFrY21GbWRDSXNJbU55WldGMFpXUkJkQ0k2SWpJd01qWXRNRFV0TWpsVU1EQTZNREE2TURBdU1EQXdXaUlzSW5Wd1pHRjBaV1JCZENJNklqSXdNall0TURVdE1qbFVNREE2TURBNk1EQXVNREF3V2lJc0luQmhaMlZ6SWpwYmV5SnBaQ0k2SW5CaFoyVmZNREF4SWl3aWQybGtkR2dpT2pneE5pd2lhR1ZwWjJoMElqb3hNRFUyTENKdFlYSm5hVzRpT25zaWRHOXdJam8zTWl3aWNtbG5hSFFpT2pjeUxDSmliM1IwYjIwaU9qY3lMQ0pzWldaMElqbzNNbjBzSW14aGVXOTFkQ0k2ZXlKd2NtVnpaWFJKWkNJNklteGxkSFJsY2lJc0ltOXlhV1Z1ZEdGMGFXOXVJam9pY0c5eWRISmhhWFFpTENKM2FXUjBhRkI0SWpvNE1UWXNJbWhsYVdkb2RGQjRJam94TURVMkxDSnRZWEpuYVc1VWIzQlFlQ0k2TnpJc0ltMWhjbWRwYmxKcFoyaDBVSGdpT2pjeUxDSnRZWEpuYVc1Q2IzUjBiMjFRZUNJNk56SXNJbTFoY21kcGJreGxablJRZUNJNk56SXNJbk52ZFhKalpWVnVhWFFpT2lKcGJtTm9JaXdpYzI5MWNtTmxWMmxrZEdnaU9qZ3VOU3dpYzI5MWNtTmxTR1ZwWjJoMElqb3hNWDBzSW1OdmJYQmhkR2xpYVd4cGRIa2lPbnNpYzI5MWNtTmxSbTl5YldGMElqb2lZMlI0Yld3aUxDSnZjbWxuYVc1aGJFbGtJam9pTVNJc0luZGhjbTVwYm1keklqcGJYU3dpZFc1cmJtOTNiaUk2ZXlKalpIaHRiRkJoWjJWQmRIUnlhV0oxZEdWeklqcDdJbWxrSWpvaU1TSXNJa0p2ZFc1a2FXNW5RbTk0SWpvaU1DQXdJRFl4TWlBM09USWlmU3dpWTJSNGJXeFNiMjkwVUdGblpVRjBkSEpwWW5WMFpYTWlPbnQ5TENKalpIaHRiRkJoWjJWT1lYUnBkbVZUWlhSMWNDSTZJbHM0TVRZc01UQTFOaXczTWl3M01pdzNNaXczTWl4Y0lteGxkSFJsY2x3aUxGd2ljRzl5ZEhKaGFYUmNJaXc0TVRZc01UQTFOaXczTWl3M01pdzNNaXczTWl4Y0ltbHVZMmhjSWl3NExqVXNNVEZkSW4xOUxDSnZZbXBsWTNSeklqcGJleUpwWkNJNkltTmtlRzFzWDNSbGVIUmZNVjh4SWl3aWVDSTZOREFzSW5raU9qVXpMak16TXpNek16TXpNek16TXpNek5pd2lkMmxrZEdnaU9qTTJMQ0pvWldsbmFIUWlPakkwTENKeWIzUmhkR2x2YmlJNk1Dd2ljM1I1YkdVaU9udDlMQ0pqYjIxd1lYUnBZbWxzYVhSNUlqcDdJbk52ZFhKalpVWnZjbTFoZENJNkltTmtlRzFzSWl3aWIzSnBaMmx1WVd4SlpDSTZJaklpTENKM1lYSnVhVzVuY3lJNlcxMHNJblZ1YTI1dmQyNGlPbnNpWTJSNGJXeFVaWGgwUld4bGJXVnVkQ0k2SWp4MElHbGtQVndpTWx3aUlIQTlYQ0l6TUNBME1Gd2lQanh6UG05c1pEd3ZjejQ4TDNRLUlpd2lZMlI0Yld4VVpYaDBSbTl1ZEZSaFlteGxJanBiWFN3aVkyUjRiV3hVWlhoMFEyOXNiM0pVWVdKc1pTSTZleUl3SWpvaUl6QXdNREF3TUNJc0lqRWlPaUlqWm1abVptWm1JaXdpTWlJNklpTm1abVptWm1ZaUxDSXpJam9pSXpBd01EQXdNQ0lzSWpRaU9pSWpabVl3TURBd0lpd2lOU0k2SWlObVptWm1NREFpTENJMklqb2lJekF3Wm1Zd01DSXNJamNpT2lJak1EQm1abVptSWl3aU9DSTZJaU13TURBd1ptWWlMQ0k1SWpvaUkyWm1NREJtWmlKOUxDSmpaSGh0YkZSbGVIUk9ZWFJwZG1WVGRHRjBaU0k2SWx0Y0ltOXNaRndpTEZ0N1hDSjBaWGgwWENJNlhDSnZiR1JjSWl4Y0luTmpjbWx3ZEZ3aU9sd2libTl5YldGc1hDSXNYQ0p6ZEhsc1pWd2lPbnQ5ZlYwc2UzMHNNellzTWpRc01GMGlmWDBzSW5SNWNHVWlPaUowWlhoMElpd2lkR1Y0ZENJNklqTXVNREFpTENKemNHRnVjeUk2VzExOVhTd2lZM0p2YzNOcGJtZHpJanBiWFgxZExDSnpaV3hsWTNScGIyNGlPbnNpYjJKcVpXTjBTV1J6SWpwYlhYMHNJbk4wZVd4bGN5STZlMzBzSW5Cc2RXZHBibk1pT250OUxDSmpiMjF3WVhScFltbHNhWFI1SWpwN0luZGhjbTVwYm1keklqcGJYWDBzSW1admNtMWhkRlpsY25OcGIyNGlPaUl4TGpJdU1DSXNJbTFwYmtGd2NGWmxjbk5wYjI0aU9pSXhMakl1TUNKOSJdXX0AAzIACAD///////8AAAAAAAD//wAAAAD/////AAAAAP//AAAAAP////8AAAAA/////wAA//8BgAEAAAAEAhAAAAAAAAAAAAAAABgDAABkAgaAAgAAAAACCAAAACgAAAAeAAAHDQABAAAA//8AAAAAAwAzCQcNAAEAAAD//wAAAAADADMAAAAAAAA="
};

function cdxEnvelopeHash(bytes: Uint8Array): string {
  const root = readCdx(bytes);
  const envelope = JSON.parse(Buffer.from(root.attrs[CDX_NATIVE_ENVELOPE_ATTRIBUTE]!.slice(3), "hex").toString("utf8")) as {
    tags: [string, string][];
  };
  return envelope.tags.find(([name]) => name === "org.chemdraft/visible-cdxml-hash")![1];
}

describe("visible-hash compatibility", () => {
  it.each(formats)("reopens an embedded %s fixture written by the released parser without conflict", format => {
    const opened = format === "CDXML"
      ? openChemDraftPayload(releasedFixtures.cdxml)
      : importCdx(Buffer.from(releasedFixtures.cdxBase64, "base64"));
    expect(opened.conflict).toBeUndefined();
    expect(opened.source).toBe("native-payload");
    expect((requireDocument(opened).pages[0]!.objects[0] as TextObject).text).toBe("3.00");
  });

  it.each(formats)("writes a new embedded %s whose visible hash still matches the old reader", format => {
    const document = fixtureDocument();
    if (format === "CDXML") {
      const saved = exportDocumentToCdxml(document, { embedNativePayload: true });
      expect(saved.contents).toContain(`Value="${releasedFixtures.cdxmlHash}"`);
      expect(openChemDraftPayload(saved.contents).conflict).toBeUndefined();
      expect(visibleTextValues(saved.contents)).toEqual(["3.00"]);
    } else {
      const saved = exportDocumentToCdx(document, { embedNativePayload: true });
      expect(cdxEnvelopeHash(saved.bytes)).toBe(releasedFixtures.cdxHash);
      expect(importCdx(saved.bytes).conflict).toBeUndefined();
      expect(visibleTextValues(cdxElementToCdxml(readCdx(saved.bytes)))).toEqual(["3.00"]);
    }
  });
});

import { describe, expect, it } from "vitest";
import { XMLParser } from "fast-xml-parser";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { cdxElementFromOrderedTree, readCdx, writeCdx } from "./cdxBinary";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "./index";

/**
 * A file may state R or S at a center (node AS, with Geometry and BondOrdering) and draw no wedge or
 * hashed bond there. AS is a CALCULATED descriptor: the writing program derived it from a drawing,
 * and a file can carry a stale one. Opening never draws a wedge from AS (that would invent a hand).
 * It gives ONE warning for the file, with the number of such centers, in the report of this opening
 * only (not in the document, so not in a saved file), and a file whose centers carry a mark opens as
 * before (AGENTS.md section 7).
 */
const code = "cdxml.atom_stated_stereo_not_drawn";
const baseline = ["cdxml.external_subset_imported", "cdxml.structure_string_not_derived"];
const PLAIN = ["20", "21", "22", "23"].map((id, index) => `<b id="${id}" B="10" E="${11 + index}"/>`);
const STATED = 'AS="S" Geometry="Tetrahedral" BondOrdering="20 21 22 23"';
/** One center (10) with four different neighbors, drawn the way each test says. */
const fragment = (bonds: string[] = PLAIN, stated = STATED) => `<fragment id="2">
  <n id="10" p="100 100" ${stated}/><n id="11" p="100 70" Element="9"/><n id="12" p="130 100" Element="17"/>
  <n id="13" p="100 130" Element="35"/><n id="14" p="70 100" Element="53"/>
  ${bonds.join("")}</fragment>`;
const center = (bonds: string[] = PLAIN, stated = STATED) => `<CDXML><page id="1">${fragment(bonds, stated)}</page></CDXML>`;
const withDisplay = (display: string, from = "10", to = "11") =>
  [`<b id="20" B="${from}" E="${to}" Display="${display}"/>`, ...PLAIN.slice(1)];
/** A center with the given number of different neighbors, and no mark. */
const withNeighbors = (count: number, stated = 'AS="R"') => `<CDXML><page id="1"><fragment id="2">
  <n id="10" p="100 100" ${stated}/><n id="11" p="100 70" Element="9"/><n id="12" p="130 100" Element="17"/><n id="13" p="100 130" Element="35"/>
  ${[0, 1, 2].slice(0, count).map(index => `<b id="${20 + index}" B="10" E="${11 + index}"/>`).join("")}</fragment></page></CDXML>`;

const font = 'font="3" size="10" face="96"';
/** A closed group label (node 5) whose hidden center (8, AS=R) has the given marks on its own bonds, and on the bond to its connection point. */
const closedGroup = (own = "", viaConnectionPoint = "", outer = "") => `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 60"/>
  <b id="4" B="3" E="5"${outer}/>
  <n id="5" p="60 60" NodeType="Nickname"><t id="6" p="56 63" LabelJustification="Left"><s ${font}>GRP</s></t>
  <fragment id="7"><n id="8" p="60 60" AS="R" Geometry="Tetrahedral" BondOrdering="15 13 0 14"/><n id="9" p="60 40" Element="8"/>
  <n id="10" p="80 70"/><n id="12" p="40 60" NodeType="ExternalConnectionPoint"/>
  <b id="13" B="8" E="9"${own}/><b id="14" B="8" E="10"/><b id="15" B="12" E="8"${viaConnectionPoint}/></fragment></n></fragment></page></CDXML>`;

const tree = (xml: string) => cdxElementFromOrderedTree(new XMLParser({ ignoreAttributes: false, preserveOrder: true,
  attributeNamePrefix: "", trimValues: false }).parse(xml));
const formats = [
  ["CDXML", (xml: string) => openChemDraftPayload(xml)],
  ["CDX", (xml: string) => importCdx(writeCdx(tree(xml)))]
] as const;
type Open = (typeof formats)[number][1];
type Opened = ReturnType<typeof openChemDraftPayload>;
const molecule = (result: Opened) => result.document?.pages[0].objects[0] as MoleculeObject;
const notDrawn = (result: Opened) => result.warnings.filter(warning => warning.code === code);
const TEXT_TWO = "2 centers are labeled R or S in this file but have no wedge or hash. The labels may be out of date. " +
  "ChemDraft did not add a wedge, and a saved CDXML or CDX file may lose the labels.";
const TEXT_ONE = "1 center is labeled R or S in this file but has no wedge or hash. The label may be out of date. " +
  "ChemDraft did not add a wedge, and a saved CDXML or CDX file may lose the label.";
/** The AS letters a CDXML or CDX export writes, from its visible layer. */
const lettersOf = (bytes: Uint8Array | string) => {
  const found: string[] = [];
  const visit = (node: ReturnType<typeof readCdx>) => { if (node.name === "n" && node.attrs.AS) found.push(node.attrs.AS); node.kids.forEach(visit); };
  visit(typeof bytes === "string" ? tree(bytes.replace(/^<\?xml[^>]*\?>\s*|<!DOCTYPE[^>]*>\s*/g, "")) : readCdx(bytes));
  return found;
};

describe.each(formats)("a stated R or S that nothing draws, %s", (_format, open: Open) => {
  it("is one warning for the file, with its count, and no wedge is invented", () => {
    const result = open(center());
    const [warning, ...rest] = notDrawn(result);
    expect(rest).toEqual([]);
    expect(warning!.message).toBe(TEXT_ONE);
    expect(molecule(result).bonds.map(bond => bond.display)).toEqual([undefined, undefined, undefined, undefined]);
    expect(molecule(result).chemistry?.stereochemistry).toEqual(["atom_001:S"]);
  });

  it("counts the centers of every page and fragment in one warning", () => {
    const second = fragment(PLAIN, 'AS="R"').replace('fragment id="2"', 'fragment id="3"')
      .replace(/id="(1\d|2\d)"/g, (_all, id) => `id="${100 + Number(id)}"`).replace(/([BE])="(1\d|2\d)"/g, (_all, end, id) => `${end}="${100 + Number(id)}"`);
    const two = `<CDXML><page id="1">${fragment()}</page><page id="9">${second}</page></CDXML>`;
    const [warning, ...rest] = notDrawn(open(two));
    expect(rest).toEqual([]);
    expect(warning!.message).toBe(TEXT_TWO);
    // Two centers in one fragment: the same one warning.
    const sameFragment = center().replace("</fragment>", `<n id="30" p="200 100" AS="R"/><n id="31" p="230 100" Element="8"/>
      <n id="32" p="200 130" Element="7"/><n id="33" p="170 100" Element="16"/>
      <b id="40" B="30" E="31"/><b id="41" B="30" E="32"/><b id="42" B="30" E="33"/></fragment>`);
    const [together, ...others] = notDrawn(open(sameFragment));
    expect(others).toEqual([]);
    expect(together!.message).toBe(TEXT_TWO);
  });

  it.each(["WedgeBegin", "WedgeEnd", "WedgedHashBegin", "WedgedHashEnd", "Hash", "Bold", "HollowWedgeBegin", "HollowWedgeEnd"])(
    "is not counted when a %s touches the center, at either end of the bond", display => {
      for (const bonds of [withDisplay(display), withDisplay(display, "11", "10")]) {
        expect(notDrawn(open(center(bonds)))).toEqual([]);
      }
    });

  it("is not counted when a wedge's wide end is at the center, as the opening of the file before did", () => {
    const result = open(center(withDisplay("WedgeBegin", "11", "10")));
    expect(notDrawn(result)).toEqual([]);
    expect(molecule(result).chemistry?.stereochemistry).toEqual(["atom_001:S"]);
  });

  it("is counted when its bonds are plain, dashed, or wavy: no mark of a hand", () => {
    for (const display of ["Solid", "Dash", "Wavy"]) expect(notDrawn(open(center(withDisplay(display))))).toHaveLength(1);
  });

  it("is not counted when the only mark is on a bond that crosses into a closed group label", () => {
    // The bond to the connection point is dropped on reading; the file still draws the wedge on it.
    expect(notDrawn(open(closedGroup("", ' Display="WedgeBegin"')))).toEqual([]);
    expect(notDrawn(open(closedGroup(' Display="WedgedHashEnd"')))).toEqual([]);
    expect(notDrawn(open(closedGroup()))).toHaveLength(1);
  });

  it("counts a center only with three neighbors in the file", () => {
    expect(notDrawn(open(withNeighbors(2)))).toEqual([]);
    expect(notDrawn(open(withNeighbors(3)))).toHaveLength(1);
    // Two bonds to one neighbor are one neighbor.
    const doubled = withNeighbors(2).replace("</fragment>", '<b id="29" B="10" E="11"/></fragment>');
    expect(notDrawn(open(doubled))).toEqual([]);
  });

  it.each(["r", "s", "U", "u", "N", "", "x", "RS"])("never counts AS=%j", stated => {
    const result = open(center(PLAIN, `AS="${stated}" Geometry="Tetrahedral"`));
    expect(notDrawn(result)).toEqual([]);
    expect(molecule(result).bonds.map(bond => bond.display)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("is in the report of this opening only: not in the document, so not in a saved file", () => {
    const result = open(center());
    expect(notDrawn(result)).toHaveLength(1);
    expect(result.document!.compatibility.warnings.map(item => item.code)).not.toContain(code);
    for (const saved of [exportDocumentToCdxml(result.document!, {}).contents, exportDocumentToCdxml(result.document!, { embedNativePayload: false }).contents]) {
      expect(saved).not.toContain(code);
    }
  });

  it("keeps the drawn wedge as drawn, and a file whose centers are all marked opens as before", () => {
    // TODO(cdx-compat): name a letter that contradicts its wedge; that needs a CIP read of the drawing,
    // which the app has (stereoReadout) and this package has no engine for.
    const result = open(center(withDisplay("WedgeBegin"), 'AS="R" Geometry="Tetrahedral" BondOrdering="20 21 22 23"'));
    expect(molecule(result).bonds.map(bond => bond.display?.bondStyle)).toEqual(["wedge", undefined, undefined, undefined]);
    expect(molecule(result).chemistry?.stereochemistry).toEqual(["atom_001:R"]);
    expect(result.warnings.map(warning => warning.code)).toEqual(baseline);
  });
});

describe.each(formats)("ChemDraft's own file with a stated R or S, %s", (format, open: Open) => {
  // The hidden center of a closed group keeps its stated letter on export. Its wedge is taken off here, as an edit would.
  const unmarked = (xml: string) => {
    const document = structuredClone(open(xml).document!) as ChemDraftDocument;
    for (const bond of (document.pages[0].objects[0] as MoleculeObject).bonds) delete bond.display;
    return document;
  };
  const write = (document: ChemDraftDocument, embedNativePayload: boolean) => format === "CDXML"
    ? exportDocumentToCdxml(document, { embedNativePayload }).contents
    : exportDocumentToCdx(document, { embedNativePayload }).bytes;

  it("is not given back as a visible R or S when its wedge is not written (no embedded data)", () => {
    expect(lettersOf(write(unmarked(closedGroup(' Display="WedgeBegin"')), false))).toEqual([]);
  });

  it("keeps a letter that stood alone when the file was opened, as it did", () => {
    expect(lettersOf(write(open(closedGroup()).document!, false))).toEqual(["R"]);
  });

  it("keeps the letter beside the wedge it does write", () => {
    const document = open(closedGroup(' Display="WedgeBegin"')).document!;
    const out = write(document, false);
    expect(lettersOf(out)).toEqual(["R"]);
  });

  it("does not show the warning about the visible part when the embedded drawing is restored", () => {
    const document = unmarked(closedGroup(' Display="WedgeBegin"'));
    const embedded = write(document, true);
    const restored = format === "CDXML" ? openChemDraftPayload(embedded as string) : importCdx(embedded as Uint8Array);
    expect(restored.source).toBe("native-payload");
    expect(restored.warnings.map(item => item.code)).not.toContain(code);
    // The visible layer was changed outside ChemDraft: the choice is offered, and no stale-label warning rides on it.
    let changed: Opened;
    if (format === "CDXML") {
      changed = openChemDraftPayload((embedded as string).replace("<page ", '<page Name="edited" '));
    } else {
      const root = readCdx(embedded as Uint8Array);
      root.kids.find(kid => kid.name === "page")!.attrs.Name = "edited";
      changed = importCdx(writeCdx(root));
    }
    expect(changed.conflict).toBeDefined();
    expect(changed.warnings.map(item => item.code)).toContain("cdxml.visible_layer_modified");
    expect(changed.warnings.map(item => item.code)).not.toContain(code);
  });
});

describe("a double bond's stated E or Z", () => {
  // BS is read by no one: the drawing decides E/Z. Opening already names every such bond; this
  // pins that, for a letter that matches the drawing, contradicts it and one that is absent.
  const alkene = (bondAttributes: string) => `<CDXML><page id="1"><fragment id="2">
    <n id="1" p="100 100"/><n id="2" p="130 100"/><n id="3" p="90 80" Element="9"/><n id="4" p="140 80" Element="9"/>
    <b id="5" B="1" E="2" Order="2" ${bondAttributes}/><b id="6" B="1" E="3"/><b id="7" B="2" E="4"/></fragment></page></CDXML>`;
  it.each([["a stated E", 'BS="E"'], ["a stated Z", 'BS="Z"']])("is named when the file states it (%s)", (_name, attribute) => {
    const warnings = openChemDraftPayload(alkene(attribute)).warnings.filter(item => item.code === "cdxml.bond_stereo_attribute_unsupported");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.message).toContain(attribute);
  });
  it("is not named when the file states none", () => {
    expect(openChemDraftPayload(alkene("")).warnings.map(item => item.code)).toEqual(baseline);
  });
});

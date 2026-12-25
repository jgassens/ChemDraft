import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "./index";
import { amideInner, inChainGroupFile, inChainGroupFiles, sulfonylInner } from "./labelEnds.testkit";

const moleculeOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const open = (cdxml: string) => moleculeOf(openChemDraftPayload(cdxml).document!);
const throughCdx = (cdxml: string) => {
  const saved = exportDocumentToCdx(openChemDraftPayload(cdxml).document!, { embedNativePayload: false });
  return moleculeOf(importCdx(saved.bytes).document!);
};
/** The recorded ends as [letters, element of the neighbor there], F being at the group's first end and Cl at its second. */
const ends = (molecule: MoleculeObject) => molecule.atoms.find((atom) => atom.labelEnds)?.labelEnds
  ?.map(({ text, atomId }) => [text, molecule.atoms.find((atom) => atom.id === atomId)?.element]);

describe("the record of which end of an in-chain group meets which bond (labelEnds)", () => {
  it.each<[string, [string, string], [string, string]]>([
    ["CONH", ["CO", "F"], ["NH", "Cl"]],
    ["NHCO", ["NH", "F"], ["CO", "Cl"]],
    ["COO", ["CO", "F"], ["O", "Cl"]],
    ["CO2", ["CO", "F"], ["O", "Cl"]],
    ["OCO", ["O", "F"], ["CO", "Cl"]],
    ["SO2NH", ["SO2", "F"], ["NH", "Cl"]],
    ["CONMe", ["CO", "F"], ["NMe", "Cl"]],
    ["HNOC", ["CO", "Cl"], ["NH", "F"]],
    ["OCHN", ["NH", "Cl"], ["CO", "F"]],
    ["CH2CONH", ["CH2CO", "F"], ["NH", "Cl"]],
    ["NHCOCH2NH", ["NHCOCH2", "F"], ["NH", "Cl"]]
  ])("is written for %s, opened from CDXML and from CDX", (label, first, second) => {
    const source = inChainGroupFiles[label]!;
    // The parts stand in the order the label, read forward, holds them; each keeps the neighbor its bond leads to.
    const expected = [first, second];
    expect(ends(open(source))).toEqual(expected);
    expect(ends(throughCdx(source))).toEqual(expected);
    // The bonds named the other way around change the neighbors and not the letters.
    const swapped = source.replace('BondOrdering="60 61"', 'BondOrdering="61 60"');
    const exchanged = [[first[0], second[1]], [second[0], first[1]]];
    expect(ends(open(swapped))).toEqual(exchanged);
    expect(ends(throughCdx(swapped))).toEqual(exchanged);
  });

  it("is written for the end the file names, wherever its bond is drawn", () => {
    const mirrored = inChainGroupFiles.CONH!.replace('id="3" p="150 215"', 'id="3" p="202 215"').replace('id="4" p="202 215"', 'id="4" p="150 215"');
    expect(ends(open(mirrored))).toEqual([["CO", "F"], ["NH", "Cl"]]);
  });

  const amide = inChainGroupFiles.CONH!;
  it.each<[string, string]>([
    ["both bonds are on one atom (SO2)", inChainGroupFile("SO2", sulfonylInner, "20", "20")],
    ["the label spells other atoms", inChainGroupFile("COS", amideInner, "20", "24")],
    ["the label spells more than the group holds", inChainGroupFile("CONMe", amideInner, "20", "24")],
    ["a letter has a mass number", inChainGroupFile("13CONH", amideInner, "20", "24")],
    ["the label has parentheses", inChainGroupFile("(CO)NH", amideInner, "20", "24")],
    ["a charge stands in the middle", inChainGroupFile("CO+NH", amideInner, "20", "24")],
    ["BondOrdering is missing", amide.replace(' BondOrdering="60 61"', "")],
    ["BondOrdering names one bond", amide.replace('BondOrdering="60 61"', 'BondOrdering="60"')],
    ["BondOrdering has a free end", amide.replace('BondOrdering="60 61"', 'BondOrdering="0 61"')],
    ["BondOrdering has a free end and some bond has the id 0", amide.replace('BondOrdering="60 61"', 'BondOrdering="0 61"').replace('id="60"', 'id="0"')],
    ["an atom of the group is joined to no other", amide.replace('<n id="26"', '<n id="40" p="300 300" Element="16"/><n id="26"')],
    ["BondOrdering names an unknown bond", amide.replace('BondOrdering="60 61"', 'BondOrdering="60 99"')],
    ["ConnectionOrder gives another order than the file", amide.replace('ConnectionOrder="26 28"', 'ConnectionOrder="28 26"')],
    ["ExternalConnectionNum gives another order than the file", amide.replace('ExternalConnectionNum="1"', 'ExternalConnectionNum="9"')],
    ["a third bond meets the group", amide.replace('<b id="61"', '<n id="5" p="176 230"/><b id="62" B="10" E="5"/><b id="61"')]
  ])("is not written when %s", (_name, source) => {
    expect(open(source).atoms.length).toBeGreaterThanOrEqual(3);
    expect(ends(open(source))).toBeUndefined();
  });

  it("keeps the picture of a group that reads alike from both ends, which bond BondOrdering names first or not", () => {
    const inner = '<n id="20" p="176 200"/><n id="24" p="190 200"/><b id="25" B="20" E="24"/>';
    for (const [first, second] of [["20", "24"], ["24", "20"]] as const) {
      expect(ends(open(inChainGroupFile("CH2CH2", inner, first, second)))).toEqual([["CH2", "F"], ["CH2", "Cl"]]);
    }
  });

  it("is written when the fragment has neither a ConnectionOrder nor connection numbers", () => {
    const plain = amide.replace(' ConnectionOrder="26 28"', "").replace(/ ExternalConnectionNum="\d"/g, "");
    expect(ends(open(plain))).toEqual([["CO", "F"], ["NH", "Cl"]]);
  });

  it("changes nothing that is saved", () => {
    for (const source of Object.values(inChainGroupFiles)) {
      const document = openChemDraftPayload(source).document!;
      const without = structuredClone(document);
      moleculeOf(without).atoms.forEach((atom) => delete atom.labelEnds);
      expect(moleculeOf(document).atoms.some((atom) => atom.labelEnds)).toBe(true);
      const options = { embedNativePayload: false };
      expect(exportDocumentToCdxml(document, options).contents).toBe(exportDocumentToCdxml(without, options).contents);
      expect(exportDocumentToCdx(document, options).bytes).toEqual(exportDocumentToCdx(without, options).bytes);
    }
  });
});

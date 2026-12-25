// A label typed with the text tool that is one heavy atom ("OH", "NH2", "O-", "NH3+") goes into CDXML and CDX
// with that atom's own numbers and its drawn sign, and ChemDraft reopens it as the same typed label.
// Every other label, and every label an opened file left a record of, is written exactly as before.
import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { nativeSingleBondGraphMetadata } from "@chemdraft/document-workflow-core";
import { planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import {
  applyNativeAtomElementTarget, applySingleBondToolAtNativeAtom, createPhase4Document, insertNativeSingleBondMolecule, SPIN3D_MODEL_KEY
} from "./documentWorkflow";

const VISIBLE = { embedNativePayload: false };
const moleculeOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const target = (document: ChemDraftDocument) =>
  ({ kind: "atom" as const, objectId: moleculeOf(document).id, atomId: moleculeOf(document).atoms[1]!.id, distanceToPointer: 0 });
const type = (document: ChemDraftDocument, label: string) => applyNativeAtomElementTarget(document, target(document), label, { literal: true });

/** `label` typed over the second atom of ethane, or over the middle atom of propane. */
function typed(label: string, chain = false): ChemDraftDocument {
  const ethane = insertNativeSingleBondMolecule(createPhase4Document("Typed label"), { x: 300, y: 300 });
  return type(chain ? applySingleBondToolAtNativeAtom(ethane, target(ethane)) : ethane, label);
}
const withMolecule = (document: ChemDraftDocument, change: (molecule: MoleculeObject) => MoleculeObject): ChemDraftDocument => ({ ...document,
  pages: document.pages.map((page) => ({ ...page, objects: page.objects.map((object) => object.type === "molecule" ? change(object) : object) })) });
const withAtom = (document: ChemDraftDocument, change: Partial<MoleculeAtom>) => withMolecule(document, (molecule) =>
  ({ ...molecule, atoms: molecule.atoms.map((atom, index) => index === 1 ? { ...atom, ...change } : atom) }));

const cdxmlOf = (document: ChemDraftDocument) => exportDocumentToCdxml(document, VISIBLE).contents;
/** The labelled node without its id and position. */
const node = (contents: string) => /<n [^>]*[^/]><t>.*?<\/n>/.exec(contents)?.[0].replace(/ (?:id|p)="[^"]*"/g, "");
const nodesAndBonds = (contents: string) => (contents.match(/<n [^>]*\/>|<n .*?<\/n>|<b [^>]*>/g) ?? [])
  .map((item) => item.replace("></n>", "/>").replace(/([^/])>$/, "$1/>").replace("</n/>", "</n>"));
const open = { CDXML: (document: ChemDraftDocument) => openChemDraftPayload(cdxmlOf(document)).document!,
  CDX: (document: ChemDraftDocument) => importCdx(exportDocumentToCdx(document, VISIBLE).bytes).document! };

const chemistry = (document: ChemDraftDocument) => {
  const molecule = moleculeOf(document), { formula, totalCharge } = nativeSingleBondGraphMetadata(molecule.atoms, molecule.bonds);
  return { formula, totalCharge, labels: planMoleculeAtomLabels(molecule).map((plan) => plan.label),
    atoms: molecule.atoms.map(({ element, formalCharge, labelLiteral }) => [element, formalCharge, labelLiteral === true]) };
};

const CASES = [
  ["OH", 'Element="8" NumHydrogens="1"', "OH"], ["HO", 'Element="8" NumHydrogens="1"', "HO"],
  ["NH2", 'Element="7" NumHydrogens="2"', "NH2"], ["H2N", 'Element="7" NumHydrogens="2"', "H2N"],
  ["SH", 'Element="16" NumHydrogens="1"', "SH"], ["NH", 'Element="7" NumHydrogens="1"', "NH"],
  ["CH3", 'NumHydrogens="3"', "CH3"],
  ["O-", 'Element="8" Charge="-1"', "O", "-"], ["S-", 'Element="16" Charge="-1"', "S", "-"],
  ["N+", 'Element="7" Charge="1"', "N", "+"], ["NH3+", 'Element="7" Charge="1" NumHydrogens="3"', "NH3", "+"],
  ["Zn2+", 'Element="30" Charge="2"', "Zn", "2+"]
] as const;

describe.each([["on an end atom", false], ["in a chain", true]] as const)("a typed one-atom label %s", (_place, chain) => {
  it.each(CASES)("%s is written with its numbers and reopens as typed", (label, numbers, nickname, sign?: string) => {
    const document = typed(label, chain);
    const cdxml = exportDocumentToCdxml(document, VISIBLE), cdx = exportDocumentToCdx(document, VISIBLE);
    expect(node(cdxml.contents)).toBe(`<n ${numbers} NodeType="GenericNickname" GenericNickname="${nickname}">` +
      `<t><s>${nickname}</s>${sign ? `<s face="64">${sign}</s>` : ""}</t></n>`);
    expect([...cdxml.warnings, ...cdx.warnings]).toEqual([]);
    for (const reopen of [open.CDXML, open.CDX]) {
      const once = reopen(document), twice = reopen(once);
      expect(chemistry(once)).toEqual(chemistry(document));
      expect(chemistry(twice)).toEqual(chemistry(document));
      expect(cdxmlOf(twice)).toBe(cdxmlOf(once));
    }
    expect(nodesAndBonds(cdxmlOf(open.CDXML(document)))).toEqual(nodesAndBonds(cdxml.contents));
    expect(exportDocumentToCdx(open.CDX(open.CDX(document)), VISIBLE).bytes).toEqual(exportDocumentToCdx(open.CDX(document), VISIBLE).bytes);
  });
});

describe("labels written as before", () => {
  it.each([
    ["O", 'Element="8"', "O"], ["N", 'Element="7"', "N"], ["Br", 'Element="35"', "Br"], ["C", "", "C"],
    ["OMe", 'Element="OMe"', "OMe"], ["CONH2", 'Element="CONH2"', "CONH2"], ["ArH", 'Element="ArH"', "ArH"], ["Foo", 'Element="Foo"', "Foo"]
  ])("a typed %s", (label, numbers, text) => {
    expect(node(cdxmlOf(typed(label)))).toBe(`<n ${numbers}${numbers && " "}NodeType="GenericNickname" GenericNickname="${text}"><t><s>${text}</s></t></n>`);
  });

  const old = '<n Element="OH" NodeType="GenericNickname" GenericNickname="OH"><t><s>OH</s></t></n>';
  it("an atom with a mark's charge, a mark's radical, an isotope or a stated count", () => {
    expect(node(cdxmlOf(withAtom(typed("OH"), { markCharge: -1, formalCharge: -1 })))).toBe(old.replace(" NodeType", ' Charge="-1" NodeType'));
    expect(node(cdxmlOf(withAtom(typed("OH"), { markRadicals: 1 })))).toBe(old.replace(" NodeType", ' Radical="Doublet" NodeType'));
    expect(node(cdxmlOf(withAtom(typed("O-"), { isotope: 18 })))).toBe(
      '<n Element="8" Isotope="18" Charge="-1" NodeType="GenericNickname" GenericNickname="O"><t><s>O</s></t></n>');
    expect(node(cdxmlOf(withAtom(typed("OH"), { hydrogenCount: 1 })))).toBe(old.replace(" NodeType", ' NumHydrogens="1" NodeType'));
  });

  it("an atom with a record of an opened file, but not one that Spin 3D remembers", () => {
    const document = typed("OH"), id = moleculeOf(document).atoms[1]!.id;
    const remembering = (unknown: Record<string, unknown>) =>
      withMolecule(document, (molecule) => ({ ...molecule, compatibility: { warnings: [], unknown } }));
    expect(node(cdxmlOf(remembering({ cdxmlAtomIdsByAtomId: { [id]: "77" } })))).toBe(old);
    expect(node(cdxmlOf(withAtom(document, { cdxmlSourceId: "77" })))).toBe(old);
    expect(node(cdxmlOf(remembering({ [SPIN3D_MODEL_KEY]: { atomIds: [id] } })))).toBe(node(cdxmlOf(document)));
  });

  it.each([
    'Element="OH" NodeType="GenericNickname" GenericNickname="OH"><t><s>OH</s></t>',
    'Element="8" Charge="-1" NodeType="GenericNickname" GenericNickname="O"><t><s>O</s></t>',
    'Charge="1" NodeType="Nickname"><t><s face="96">NH3+</s></t>',
    'NodeType="Nickname"><t><s face="96">OH</s></t>'
  ])("an opened %s", (source) => {
    const file = `<CDXML><page id="1"><fragment id="2"><n id="3" p="10 20"/><n id="4" p="30 20" ${source}</n><b id="5" B="3" E="4"/></fragment></page></CDXML>`;
    expect(node(cdxmlOf(openChemDraftPayload(file).document!))).toBe(`<n ${source}</n>`);
  });
});

describe("a label typed on a plain atom of an opened file", () => {
  const plain = () => openChemDraftPayload('<CDXML><page id="1"><fragment id="2"><n id="3" p="10 20"/><n id="4" p="30 20"/><b id="5" B="3" E="4"/></fragment></page></CDXML>').document!;
  it("has its numbers, and its sign beside hydrogens only", () => {
    expect(node(cdxmlOf(type(plain(), "OH")))).toBe(node(cdxmlOf(typed("OH"))));
    expect(node(cdxmlOf(type(plain(), "NH3+")))).toBe(node(cdxmlOf(typed("NH3+"))));
    expect(node(cdxmlOf(type(plain(), "O-")))).toBe('<n Element="8" Charge="-1" NodeType="GenericNickname" GenericNickname="O"><t><s>O</s></t></n>');
  });
});

describe("a reopened typed label that is edited", () => {
  const reopened = (label: string) => open.CDXML(typed(label));
  it("takes no number, count or sign of the old label along", () => {
    expect(node(cdxmlOf(type(reopened("OH"), "NH2")))).toBe('<n Element="NH2" NodeType="GenericNickname" GenericNickname="NH2"><t><s>NH2</s></t></n>');
    expect(node(cdxmlOf(type(reopened("O-"), "S-")))).toBe('<n Element="16" Charge="-1" NodeType="GenericNickname" GenericNickname="S"><t><s>S</s></t></n>');
    expect(node(cdxmlOf(withAtom(reopened("O-"), { formalCharge: 0 })))).toBe('<n Element="8" NodeType="GenericNickname" GenericNickname="O"><t><s>O</s></t></n>');
  });

  it("keeps the count its label says when only its bonds change", () => {
    const document = reopened("OH");
    const bonded = applySingleBondToolAtNativeAtom(document, target(document));
    expect(moleculeOf(bonded).atoms[1]!.hydrogenCount).toBeUndefined();
    expect(node(cdxmlOf(bonded))).toBe('<n Element="8" NodeType="GenericNickname" GenericNickname="OH" NumHydrogens="1"><t><s>OH</s></t></n>');
  });
});

describe("the run formatting warning when a reopened typed label is retyped", () => {
  const code = "cdxml.atom_snapshot_attribute_not_written";
  const warned = (document: ChemDraftDocument) => exportDocumentToCdxml(document, VISIBLE).warnings.filter((warning) => warning.code === code);
  it.each([["O-", "S-"], ["O-", "NH2"], ["NH3+", "OH"], ["N+", "Foo"]])("is not raised for %s retyped as %s, whose text is written anew", (from, to) => {
    for (const reopen of [open.CDXML, open.CDX]) {
      const document = type(reopen(typed(from)), to);
      expect(warned(document)).toEqual([]);
      expect(exportDocumentToCdx(document, VISIBLE).warnings.filter((warning) => warning.code === code)).toEqual([]);
    }
  });

  it("is raised for the runs of an opened label that keeps the first run's formatting", () => {
    const file = '<CDXML><page id="1"><fragment id="2"><n id="3" p="10 20"/><n id="4" p="30 20" NodeType="Nickname">' +
      '<t><s face="96">NH</s><s face="64">+</s></t></n><b id="5" B="3" E="4"/></fragment></page></CDXML>';
    const document = type(openChemDraftPayload(file).document!, "OH");
    expect(warned(document)).toEqual([expect.objectContaining({ message: expect.stringContaining("run formatting") })]);
  });
});

describe("a charged typed label in a re-indented file", () => {
  const indented = (contents: string) => contents.replace(/<t>(.*?)<\/t>/g, (_match, runs: string) =>
    `\n  <t>\n    ${runs.replace(/<s([^>]*)>(.*?)<\/s>/g, "<s$1>\n      $2\n    </s>\n    ")}\n  </t>\n`);
  const between = (contents: string) => contents.replace("</s><s ", "</s>\n    <s ").replace("<t><s>", "<t>\n    <s>").replace("</s></t>", "</s>\n  </t>");

  it.each(["O-", "NH3+"])("reads %s as the same atom, with the trimmed label", (label) => {
    const document = typed(label);
    for (const change of [indented, between]) {
      const contents = change(cdxmlOf(document));
      expect(contents).not.toBe(cdxmlOf(document));
      const opened = openChemDraftPayload(contents).document!;
      expect(chemistry(opened)).toEqual(chemistry(document));
      expect(chemistry(open.CDXML(opened))).toEqual(chemistry(document));
      expect(chemistry(open.CDX(opened))).toEqual(chemistry(document));
    }
  });

  it("reads a padded nickname and text as the trimmed label", () => {
    const contents = cdxmlOf(typed("OH")).replace('GenericNickname="OH"', 'GenericNickname=" OH "').replace("<s>OH</s>", "<s> OH </s>");
    expect(chemistry(openChemDraftPayload(contents).document!)).toEqual(chemistry(typed("OH")));
  });

  it.each([["<s>O</s>", "<s>\n O x\n </s>"], ["<s>O</s>", "<s>\n S\n </s>"]])("does not take %s changed to %j for the typed atom", (from, to) => {
    const contents = cdxmlOf(typed("O-")).replace(from, to);
    expect(contents).not.toBe(cdxmlOf(typed("O-")));
    const atom = moleculeOf(openChemDraftPayload(contents).document!).atoms[1]!;
    expect(atom.element).not.toBe("O");
  });
});

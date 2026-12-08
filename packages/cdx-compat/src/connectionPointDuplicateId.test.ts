import { describe, expect, it } from "vitest";
import { XMLParser } from "fast-xml-parser";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { cdxElementFromOrderedTree, readCdx, writeCdx, type CdxElement } from "./cdxBinary";
import { exportDocumentToCdxml, importCdx, openChemDraftPayload } from "./index";

// An abbreviation's external connection point may not share an id with a body atom: the file then
// cannot say which bond is the attachment, so the node stays a literal label and the import warns.

const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "", parseAttributeValue: false, trimValues: false });
const binaryFromXml = (xml: string) => writeCdx(cdxElementFromOrderedTree(parser.parse(xml)));

const file = (body: string, outerBond = '<b id="4" B="3" E="9"/>') => '<CDXML><page id="1"><fragment id="2"><n id="3" p="100 100"/>' +
  `<n id="9" p="130 100" NodeType="Fragment"><fragment id="19">${body}</fragment><t><s>OMe</s></t></n>` +
  `${outerBond}</fragment></page></CDXML>`;

const sharedOneBond = '<n id="21" p="150 100"/><n id="20" p="170 100" Element="8"/><n id="20" p="120 100" NodeType="ExternalConnectionPoint"/><b id="22" B="21" E="20"/>';
const sharedTwoBonds = `${sharedOneBond}<n id="23" p="150 120" Element="7"/><b id="24" B="23" E="20"/>`;
const wellFormed = '<n id="21" p="150 100"/><n id="20" p="170 100" Element="8"/><n id="25" p="120 100" NodeType="ExternalConnectionPoint"/><b id="22" B="21" E="20"/><b id="26" B="25" E="21"/>';

const opened = {
  cdxml: (xml: string) => openChemDraftPayload(xml),
  cdx: (xml: string) => importCdx(binaryFromXml(xml))
};

function moleculeOf(result: ReturnType<typeof openChemDraftPayload>) {
  const document = result.document as ChemDraftDocument;
  const molecule = document.pages[0]!.objects.filter(o => o.type === "molecule")[0] as unknown as MoleculeObject;
  const element = (id: string) => molecule.atoms.find(atom => atom.id === id)!.element;
  const bonds = molecule.bonds.map(bond => [element(bond.fromAtomId), element(bond.toAtomId)].sort().join("-")).sort();
  return { molecule, bonds, warnings: result.warnings };
}

const notExpanded = <T extends { code: string }>(warnings: readonly T[]): T[] => warnings.filter(w => w.code === "cdxml.abbreviation_not_expanded");

function expectRefusedAsLabel(result: ReturnType<typeof openChemDraftPayload>, sharedId: string, sourceObjectId?: string) {
  const { molecule, bonds, warnings } = moleculeOf(result);
  expect(molecule.atoms).toHaveLength(2);
  expect(molecule.atoms.map(a => a.element).sort()).toEqual(["C", "OMe"]);
  expect(molecule.atoms.find(a => a.element === "OMe")).toMatchObject({ element: "OMe", labelLiteral: true });
  expect(bonds).toEqual(["C-OMe"]);
  const refusals = notExpanded(warnings);
  expect(refusals).toHaveLength(1);
  expect(refusals[0]!.message).toContain(`shares id ${sharedId}`);
  if (sourceObjectId !== undefined) expect(refusals[0]!.sourceObjectId).toBe(sourceObjectId);
  expect(warnings.map(w => w.code)).not.toContain("cdxml.bond_alias_id_ambiguous");
  return refusals[0]!;
}

describe("abbreviation whose external connection point shares an id with a body atom", () => {
  it("case 1: one bond on the shared id is refused, not read as an attachment", () => {
    expectRefusedAsLabel(opened.cdxml(file(sharedOneBond)), "20", "9");
  });

  it("case 2: two bonds on the shared id are refused with the shared-id reason", () => {
    const warning = expectRefusedAsLabel(opened.cdxml(file(sharedTwoBonds)), "20", "9");
    expect(warning.message).not.toContain("exactly one attachment bond");
  });

  for (const format of ["cdxml", "cdx"] as const) {
    it(`case 3 (${format}): a well-formed abbreviation still expands`, () => {
      const { molecule, bonds, warnings } = moleculeOf(opened[format](file(wellFormed)));
      expect(molecule.atoms).toHaveLength(3);
      expect(molecule.atoms.map(a => a.element).sort()).toEqual(["C", "C", "O"]);
      expect(bonds).toEqual(["C-C", "C-O"]);
      const codes = warnings.map(w => w.code);
      for (const code of ["cdxml.abbreviation_not_expanded", "cdxml.bond_alias_id_ambiguous", "cdxml.bond_node_id_duplicated"]) expect(codes).not.toContain(code);
    });
  }

  it("case 4: id-less nodes (absent or empty id) are no clash", () => {
    const bodies = [
      '<n p="120 100" NodeType="ExternalConnectionPoint"/><n id="20" p="170 100" Element="8"/><n p="150 100"/>',
      '<n id="" p="120 100" NodeType="ExternalConnectionPoint"/><n id="20" p="170 100" Element="8"/><n id="" p="150 100"/>'
    ];
    for (const body of bodies) {
      const { warnings } = moleculeOf(opened.cdxml(file(body, "")));
      expect(warnings.filter(w => w.message.includes("shares id"))).toEqual([]);
    }
  });

  it("case 5: binary CDX gives the same refusal", () => {
    const xml = file(sharedOneBond);
    const root = readCdx(binaryFromXml(xml));
    const found: CdxElement[] = [];
    const visit = (element: CdxElement) => { if (element.name === "n" && element.attrs.id === "20") found.push(element); element.kids.forEach(visit); };
    visit(root);
    expect(found).toHaveLength(2);
    expect(found.filter(n => n.attrs.NodeType === "ExternalConnectionPoint")).toHaveLength(1);
    expectRefusedAsLabel(opened.cdx(xml), "20", "9");
  });

  it("case 6: Save As keeps the refusal", () => {
    const first = opened.cdxml(file(sharedOneBond));
    expectRefusedAsLabel(first, "20", "9");
    const saved = exportDocumentToCdxml(first.document!);
    const plain = saved.contents.replace(/<objecttag\b[^>]*\/>/g, "");
    expect(plain).not.toContain("org.chemdraft/");

    const root = cdxElementFromOrderedTree(parser.parse(plain));
    const isPoint = (n: CdxElement) => n.name === "n" && n.attrs.NodeType === "ExternalConnectionPoint";
    const hasPoint = (e: CdxElement): boolean => e.kids.some(k => isPoint(k) || hasPoint(k));
    let wrapper: CdxElement | undefined;
    let point: CdxElement | undefined;
    const visit = (e: CdxElement) => {
      if (e.name === "n") {
        const nested = e.kids.find(k => k.name === "fragment" && hasPoint(k));
        if (nested && !wrapper) { wrapper = e; point = nested.kids.find(isPoint); }
      }
      e.kids.forEach(visit);
    };
    visit(root);
    expect(wrapper).toBeDefined();
    expect(point).toBeDefined();
    const bodyOxygen = wrapper!.kids.find(k => k.name === "fragment")!.kids.find(k => k.name === "n" && k.attrs.Element === "8");
    expect(bodyOxygen?.attrs.id).toBe(point!.attrs.id);

    const reopened = openChemDraftPayload(plain);
    expect(reopened.source).toBe("external-cdxml");
    const refusal = expectRefusedAsLabel(reopened, point!.attrs.id!, wrapper!.attrs.id);
    expect(refusal.message).toContain(`node ${wrapper!.attrs.id}`);
  });
});

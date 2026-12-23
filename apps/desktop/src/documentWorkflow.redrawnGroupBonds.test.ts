import { describe, expect, it } from "vitest";
import { createDocumentHistory, undo, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { cdxElementFromOrderedTree, readCdx, type CdxElement } from "../../../packages/cdx-compat/src/cdxBinary";
import { parseCdxml } from "../../../packages/cdx-compat/src/cdxmlXml";
import {
  applyNativeMoleculePartsDelete, commitNativeAtomLabelTarget, nativeSingleBondHotkeyAtAtomTarget, normalizeCommittedDocument
} from "./documentWorkflow";

/** F-CONH-Cl, written for these tests: atoms F, group, Cl, the group-Cl bond first, and the F end named first. */
const source = `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
  <n id="5" p="60 60" NodeType="Fragment" BondOrdering="4 10"><t id="6" p="56 63"><s>CONH</s></t>
   <fragment id="7" ConnectionOrder="26 28"><n id="20" p="60 60"/><n id="21" p="60 40" Element="8"/><n id="24" p="80 70" Element="7"/><b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="24"/>
    <n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/><n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="24"/></fragment></n>
  <n id="8" p="100 60" Element="17"/><b id="10" B="5" E="8"/><b id="4" B="3" E="5"/></fragment></page></CDXML>`;

const moleculeOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const labeled = (document: ChemDraftDocument, element: string) => moleculeOf(document).atoms.find(atom => atom.element === element)!;
const target = (document: ChemDraftDocument, atom: MoleculeAtom) => ({ kind: "atom" as const, objectId: moleculeOf(document).id, atomId: atom.id, distanceToPointer: 0 });
// Every step is committed as the app commits it.
const opened = (contents = source) => normalizeCommittedDocument(openChemDraftPayload(contents).document!, { preserveElectronMarks: true });
const cut = (document: ChemDraftDocument, ...elements: string[]) => normalizeCommittedDocument(applyNativeMoleculePartsDelete(document,
  { objectId: moleculeOf(document).id, atomIds: elements.map(element => labeled(document, element).id), bondIds: [] }));
/** Draws a bond from the group to a point (pt) and labels its new atom. */
const draw = (document: ChemDraftDocument, x: number, y: number, element: string) => {
  const before = new Set(moleculeOf(document).atoms.map(atom => atom.id));
  const grown = normalizeCommittedDocument(nativeSingleBondHotkeyAtAtomTarget(document, target(document, labeled(document, "CONH")),
    { direction: { x: 1, y: 0 }, newAtomPoint: { x: x / 0.75, y: y / 0.75 } }).document);
  const added = moleculeOf(grown).atoms.find(atom => !before.has(atom.id))!;
  return normalizeCommittedDocument(commitNativeAtomLabelTarget(grown, target(grown, added), element, { replaceElement: true }).document);
};
const bondTo = (document: ChemDraftDocument, element: string) => {
  const { id } = labeled(document, element);
  return moleculeOf(document).bonds.find(bond => [bond.fromAtomId, bond.toAtomId].includes(id))!;
};

const all = (root: CdxElement, name: string): CdxElement[] => [...(root.name === name ? [root] : []), ...root.kids.flatMap(kid => all(kid, name))];
/** The element number at the far end of each bond the group's BondOrdering names. */
function saved(document: ChemDraftDocument, format: "CDXML" | "CDX") {
  const options = { embedNativePayload: false };
  const file = format === "CDX" ? exportDocumentToCdx(document, options) : exportDocumentToCdxml(document, options);
  const root = "bytes" in file ? readCdx(file.bytes) : cdxElementFromOrderedTree(parseCdxml(file.contents));
  const group = all(root, "n").find(node => node.kids.some(kid => kid.name === "fragment"))!;
  const order = group.attrs.BondOrdering?.split(" ").map(id => {
    const bond = all(root, "b").find(item => item.attrs.id === id);
    return bond ? all(root, "n").find(node => node !== group && [bond.attrs.B, bond.attrs.E].includes(node.attrs.id))!.attrs.Element : id;
  });
  return { order, warned: file.warnings.filter(warning => /BondOrdering/.test(warning.message)).length };
}

describe.each(["CDXML", "CDX"] as const)("a group's bonds that are deleted and drawn again, %s", format => {
  it("never take each other's ends when both were deleted and the new ones got their ids", () => {
    const document = opened();
    expect(saved(document, format)).toEqual({ order: ["9", "17"], warned: 0 });
    const bare = cut(document, "F", "Cl");
    expect(saved(bare, format)).toEqual({ order: ["0", "0"], warned: 0 });
    const redrawn = draw(draw(bare, 35, 70, "F"), 110, 60, "Cl");
    // The new F bond has the id the Cl bond had, and joins atoms of the same ids.
    expect(bondTo(redrawn, "F").id).toBe(bondTo(document, "Cl").id);
    expect(saved(redrawn, format)).toEqual({ order: ["0", "0"], warned: 1 });
  });

  it("take the one free end when only one was deleted", () => {
    expect(saved(draw(cut(opened(), "F"), 35, 70, "F"), format)).toEqual({ order: ["9", "17"], warned: 0 });
    expect(saved(draw(cut(opened(), "Cl"), 110, 60, "Cl"), format)).toEqual({ order: ["9", "17"], warned: 0 });
  });

  it("stay deleted when the other end is deleted and drawn later", () => {
    const both = draw(cut(cut(opened(), "F"), "Cl"), 35, 70, "F");
    expect(saved(both, format)).toEqual({ order: ["0", "0"], warned: 1 });
  });

  it("are told again after undo", () => {
    const document = opened(), bare = cut(document, "F", "Cl");
    const back = undo({ ...createDocumentHistory(document), past: [document], present: bare }).present;
    expect(saved(normalizeCommittedDocument(back), format)).toEqual({ order: ["9", "17"], warned: 0 });
  });
});

describe("the record of source bonds on commit", () => {
  const record = (document: ChemDraftDocument) => moleculeOf(document).compatibility!.unknown.cdxmlAbbreviationBonds as Record<string, string>;

  it("marks only the entry of a deleted bond", () => {
    const document = opened(), before = record(document);
    expect(record(cut(document, "F"))).toEqual({ ...before, 4: "gone" });
    expect(record(document)).toEqual(before);
  });

  it("keeps an untouched molecule, a reversed bond and an entry already marked as they are", () => {
    const document = opened();
    expect(normalizeCommittedDocument(document)).toBe(document);
    const bare = cut(document, "F");
    expect(normalizeCommittedDocument(bare)).toBe(bare);
    const molecule = moleculeOf(document);
    const reversed: MoleculeObject = { ...molecule, bonds: molecule.bonds.map(bond => ({ ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId })) };
    const turned = { ...document, pages: [{ ...document.pages[0]!, objects: [reversed] }] };
    expect(normalizeCommittedDocument(turned)).toBe(turned);
    // Beside a molecule that does change, too.
    const second = { ...molecule, id: "second" };
    const two = { ...document, pages: [{ ...document.pages[0]!, objects: [{ ...molecule, bonds: molecule.bonds.slice(1) }, second] }] };
    const committed = normalizeCommittedDocument(two);
    expect(committed.pages[0]!.objects[0]).not.toBe(two.pages[0]!.objects[0]);
    expect(committed.pages[0]!.objects[1]).toBe(second);
  });

  it("leaves an id that named no single bond empty", () => {
    const document = opened(source.replace("<n id=\"8\"", '<n id="9" p="120 70"/><b id="10" B="8" E="9"/><n id="8"'));
    expect(record(document)["10"]).toBe("");
    expect(record(cut(document, "F"))["10"]).toBe("");
  });
});

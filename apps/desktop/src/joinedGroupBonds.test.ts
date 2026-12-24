import { describe, expect, it } from "vitest";
import { createDocumentHistory, undo, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { cdxElementFromOrderedTree, readCdx, type CdxElement } from "../../../packages/cdx-compat/src/cdxBinary";
import { parseCdxml } from "../../../packages/cdx-compat/src/cdxmlXml";
import * as ui from "./documentWorkflow";
const frag = (o: number, dy: number, a: number, b: number, order: string) => { const i = (n: number) => n + o, y = (n: number) => n + dy;
 return `<fragment id="${i(2)}"><n id="${i(3)}" p="40 ${y(70)}" Element="${a}"/>
  <n id="${i(5)}" p="60 ${y(60)}" NodeType="Fragment" BondOrdering="${order.split(" ").map(n => i(+n)).join(" ")}"><t id="${i(6)}" p="56 ${y(63)}"><s>CONH</s></t>
   <fragment id="${i(7)}" ConnectionOrder="${i(26)} ${i(28)}"><n id="${i(20)}" p="60 ${y(60)}"/><n id="${i(21)}" p="60 ${y(40)}" Element="8"/><n id="${i(24)}" p="80 ${y(70)}" Element="7"/><b id="${i(22)}" B="${i(20)}" E="${i(21)}" Order="2"/><b id="${i(25)}" B="${i(20)}" E="${i(24)}"/>
    <n id="${i(26)}" p="40 ${y(70)}" NodeType="ExternalConnectionPoint"/><b id="${i(27)}" B="${i(26)}" E="${i(20)}"/><n id="${i(28)}" p="100 ${y(60)}" NodeType="ExternalConnectionPoint"/><b id="${i(29)}" B="${i(28)}" E="${i(24)}"/></fragment></n>
  <n id="${i(8)}" p="100 ${y(60)}" Element="${b}"/><b id="${i(10)}" B="${i(5)}" E="${i(8)}"/><b id="${i(4)}" B="${i(3)}" E="${i(5)}"/></fragment>`; };
const norm = (d: ChemDraftDocument) => ui.normalizeCommittedDocument(d);
const open = (body: string) => norm(openChemDraftPayload(`<CDXML><page id="1">${body}</page></CDXML>`).document!);
const mols = (d: ChemDraftDocument): MoleculeObject[] => d.pages[0].objects.filter((o): o is MoleculeObject => o.type === "molecule");
const all = (r: CdxElement, n: string): CdxElement[] => [...(r.name === n ? [r] : []), ...r.kids.flatMap(k => all(k, n))];

function saved(d: ChemDraftDocument, format: "CDX" | "CDXML") {
  const file = format === "CDX" ? exportDocumentToCdx(d, { embedNativePayload: false }) : exportDocumentToCdxml(d, { embedNativePayload: false });
  const root = "bytes" in file ? readCdx(file.bytes) : cdxElementFromOrderedTree(parseCdxml(file.contents));
  const nodes = all(root, "n"), bonds = all(root, "b");
  const groups = nodes.filter(n => n.kids.some(k => k.name === "fragment"));
  return { orders: groups.map(group => group.attrs.BondOrdering?.split(" ").map(id => {
    const bond = bonds.find(b => b.attrs.id === id);
    if (!bond || ![bond.attrs.B, bond.attrs.E].includes(group.attrs.id)) return "wrong bond";
    return nodes.find(n => n !== group && [bond.attrs.B, bond.attrs.E].includes(n.attrs.id))?.attrs.Element;
  })), warnings: file.warnings.filter(w => /BondOrdering/.test(w.message)).length };
}
function pair(kind: "one" | "different" | "same", opposite = false) {
  const first = frag(0, 0, 9, 17, "4 10"), second = frag(kind === "same" ? 0 : 100, 150, 35, 53, opposite ? "10 4" : "4 10");
  if (kind === "one") return open(first + second);
  const d = open(first), m = mols(open(second))[0]!;
  return norm({ ...d, pages: [{ ...d.pages[0]!, objects: [...d.pages[0]!.objects, { ...m, id: "second" }] }] });
}
function join(d: ChemDraftDocument, reverse: boolean, style: "hydrogen" | "dative" | "dashed-single" | undefined) {
  const [a, b] = mols(d) as [MoleculeObject, MoleculeObject];
  const fromMol = reverse ? b : a, toMol = reverse ? a : b;
  const from = fromMol.atoms.find(x => x.element === (reverse ? "Br" : "F"))!;
  const to = toMol.atoms.find(x => x.element === (reverse ? "F" : "Br"))!;
  return norm(ui.applyFreeformSingleBondToolAtPoint(d, fromMol.id, from.id, { x: to.x, y: to.y }, style ? { bondStyle: style } : undefined));
}
const endGroup = (label: "OMe" | "CO2Me", y: number) => `<fragment id="2"><n id="3" p="40 ${y}"/>
  <b id="4" B="3" E="5"/><n id="5" p="60 ${y}" NodeType="Nickname"><t id="6"><s>${label}</s></t>
  <fragment id="7"><n id="8" p="60 ${y}" Element="${label === "OMe" ? 8 : 6}"/>
  <n id="9" p="80 ${y}"/><n id="12" p="40 ${y}" NodeType="ExternalConnectionPoint"/>
  <b id="13" B="8" E="9"/><b id="15" B="12" E="8"/>
  ${label === "OMe" ? "" : `<n id="16" p="60 ${y - 20}" Element="8"/><n id="17" p="100 ${y}" Element="8"/>
    <b id="18" B="8" E="16" Order="2"/><b id="19" B="9" E="17"/>`}
  </fragment></n></fragment>`;
describe.each(["CDXML", "CDX"] as const)("joined groups in %s", format => {
  it.each(["one", "different", "same"] as const)("keeps each group's ordering from %s source IDs", kind => {
    for (const reverse of [false, true]) for (const opposite of [false, true]) for (const style of [undefined, "hydrogen", "dative", "dashed-single"] as const) {
      const result = join(pair(kind, opposite), reverse, style);
      expect(mols(result)).toHaveLength(1);
      const { orders, warnings } = saved(result, format);
      expect(orders).toHaveLength(2);
      expect(orders).toContainEqual(["9", "17"]);
      expect(orders).toContainEqual(opposite ? ["53", "35"] : ["35", "53"]);
      expect(warnings).toBe(0);
    }
  });

  it("keeps three groups with the same source IDs after consecutive joins", () => {
    const firstJoin = join(pair("same"), false, undefined);
    const third = mols(open(frag(0, 300, 8, 16, "10 4")))[0]!;
    const withThird = norm({ ...firstJoin, pages: [{ ...firstJoin.pages[0]!, objects: [...firstJoin.pages[0]!.objects, { ...third, id: "third" }] }] });
    const [host, other] = mols(withThird) as [MoleculeObject, MoleculeObject];
    const from = host.atoms.find(atom => atom.element === "Cl")!, to = other.atoms.find(atom => atom.element === "S")!;
    const joined = norm(ui.applyFreeformSingleBondToolAtPoint(withThird, host.id, from.id, { x: to.x, y: to.y }));
    const result = saved(joined, format);
    expect(result.orders).toHaveLength(3);
    expect(result.orders).toContainEqual(["9", "17"]);
    expect(result.orders).toContainEqual(["35", "53"]);
    expect(result.orders).toContainEqual(["16", "8"]);
    expect(result.warnings).toBe(0);
  });

  it("retains the free end when a neighbor of the absorbed group is redrawn", () => {
    const joined = join(pair("same"), false, undefined), molecule = mols(joined)[0]!;
    const iodine = molecule.atoms.find(atom => atom.element === "I")!;
    const bond = molecule.bonds.find(b => [b.fromAtomId, b.toAtomId].includes(iodine.id))!;
    const groupId = bond.fromAtomId === iodine.id ? bond.toAtomId : bond.fromAtomId;
    const cut = norm(ui.applyNativeMoleculePartsDelete(joined, { objectId: molecule.id, atomIds: [iodine.id], bondIds: [] }));
    const target = { kind: "atom" as const, objectId: molecule.id, atomId: groupId, distanceToPointer: 0 };
    const before = new Set(mols(cut)[0]!.atoms.map(atom => atom.id));
    const grown = norm(ui.nativeSingleBondHotkeyAtAtomTarget(cut, target,
      { direction: { x: 1, y: 0 }, newAtomPoint: { x: iodine.x / 0.75, y: iodine.y / 0.75 } }).document);
    const added = mols(grown)[0]!.atoms.find(atom => !before.has(atom.id))!;
    const redrawn = norm(ui.commitNativeAtomLabelTarget(grown, { ...target, atomId: added.id }, "I", { replaceElement: true }).document);
    expect(saved(redrawn, format)).toEqual({ orders: [["9", "17"], ["35", "53"]], warnings: 0 });
  });

  // The base also warns here because it loses every absorbed bond record.
  it("does not resolve an absent second-molecule reference to the first molecule", () => {
    const first = open(frag(0, 0, 9, 17, "4 10"));
    const second = mols(open(frag(100, 150, 35, 53, "4 10").replace('BondOrdering="104 110"', 'BondOrdering="104 4"')))[0]!;
    const document = norm({ ...first, pages: [{ ...first.pages[0]!, objects: [...first.pages[0]!.objects, { ...second, id: "second" }] }] });
    const result = saved(join(document, false, undefined), format);
    expect(result.orders).toContainEqual(["9", "17"]);
    expect(result.orders[1]).toBeUndefined();
    expect(result.warnings).toBeGreaterThan(0);
  });

  // This also guards pre-existing expanded-group and undo behavior, which can pass on the base.
  it.each(["OMe", "CO2Me"] as const)("keeps expanded %s groups and undo intact", label => {
    const first = open(endGroup(label, 40)), original = mols(open(endGroup(label, 190)))[0]!;
    const second = { ...original, id: "second", superatoms: original.superatoms.map(group => ({ ...group,
      attachmentPoints: group.attachmentPoints.map(anchor => anchor.objectId === original.id ? { ...anchor, objectId: "second" } : anchor) })) };
    const document = norm({ ...first, pages: [{ ...first.pages[0]!, objects: [...first.pages[0]!.objects, second] }] });
    const [a, b] = mols(document) as [MoleculeObject, MoleculeObject];
    const from = a.atoms.find(atom => atom.x === 40 / 0.75)!, to = b.atoms.find(atom => atom.x === 40 / 0.75)!;
    const joined = norm(ui.applyFreeformSingleBondToolAtPoint(document, a.id, from.id, { x: to.x, y: to.y }));
    expect(mols(joined)).toHaveLength(1);
    const file = format === "CDX" ? exportDocumentToCdx(joined, { embedNativePayload: false }) : exportDocumentToCdxml(joined, { embedNativePayload: false });
    const root = "bytes" in file ? readCdx(file.bytes) : cdxElementFromOrderedTree(parseCdxml(file.contents));
    expect(all(root, "n").filter(node => node.attrs.NodeType === "Nickname"), JSON.stringify(file.warnings)).toHaveLength(2);
    const reopened = "bytes" in file ? importCdx(file.bytes).document! : openChemDraftPayload(file.contents).document!;
    const before = mols(joined)[0]!, after = mols(reopened)[0]!;
    expect(after.atoms.map(atom => atom.element).sort()).toEqual(before.atoms.map(atom => atom.element).sort());
    expect(after.bonds.map(bond => bond.order).sort()).toEqual(before.bonds.map(bond => bond.order).sort());
    expect(undo({ ...createDocumentHistory(document), past: [document], present: joined }).present).toEqual(document);
  });
});

describe("joined group page references", () => {
  const withReference = (body: string, id: string) => body.replace('NodeType="Fragment"', `NodeType="Fragment" AltGroupID="${id}"`);
  const exportTree = (document: ChemDraftDocument) => {
    const file = exportDocumentToCdxml(document, { embedNativePayload: false });
    return { root: cdxElementFromOrderedTree(parseCdxml(file.contents)), warnings: file.warnings };
  };

  it("keeps both references to the same page object", () => {
    const document = open(withReference(frag(0, 0, 9, 17, "4 10"), "200") +
      withReference(frag(100, 150, 35, 53, "4 10"), "200") + '<t id="200" p="200 200"><s>Shared</s></t>');
    for (const current of [document, join(document, false, undefined)]) {
      const { root } = exportTree(current);
      const text = all(root, "t").find(node => node.kids.some(kid => kid.text === "Shared"));
      const groups = all(root, "n").filter(node => node.kids.some(kid => kid.name === "fragment"));
      expect(text).toBeDefined();
      expect(groups.map(group => group.attrs.AltGroupID)).toEqual([text!.attrs.id, text!.attrs.id]);
    }
  });

  it("leaves a clashing reference out even when a page object has a small ID", () => {
    const first = open(frag(0, 0, 9, 17, "4 10") + '<t id="1" p="200 200"><s>Other</s></t>');
    const second = mols(open(withReference(frag(100, 150, 35, 53, "4 10"), "4")))[0]!;
    const document = norm({ ...first, pages: [{ ...first.pages[0]!, objects: [...first.pages[0]!.objects, { ...second, id: "second" }] }] });
    const { root } = exportTree(join(document, false, undefined));
    const groups = all(root, "n").filter(node => node.kids.some(kid => kid.name === "fragment"));
    expect(groups).toHaveLength(2);
    expect(groups[1]!.attrs.AltGroupID).toBeUndefined();
    expect(all(root, "t").some(node => node.kids.some(kid => kid.text === "Other"))).toBe(true);
  });
});


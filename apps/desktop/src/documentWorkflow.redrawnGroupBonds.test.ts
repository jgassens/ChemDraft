import { describe, expect, it } from "vitest";
import { createDocumentHistory, undo, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { cdxElementFromOrderedTree, readCdx, type CdxElement } from "../../../packages/cdx-compat/src/cdxBinary";
import { parseCdxml } from "../../../packages/cdx-compat/src/cdxmlXml";
import {
  applyFreeformSingleBondToolAtPoint, applyNativeAtomElementTarget, applyNativeMoleculePartsDelete, applySingleBondToolAtNativeAtom,
  clearSelectedAtomIsotopes, commitNativeAtomLabelTarget, nativeSingleBondHotkeyAtAtomTarget,
  normalizeCommittedDocument, selectDocumentObject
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

it("writes atoms drawn after an erased group atom even when its id is reused", () => {
  const contents = `<CDXML BondLength="30"><page id="1">
    <fragment id="2"><n id="3" p="160 200" Element="8"/></fragment>
    <fragment id="50"><n id="51" p="200 200" Element="7"/>
      <n id="60" p="226 215" NodeType="Nickname"><t><s>OMe</s></t><fragment id="70">
        <n id="71" p="226 215" Element="8"/><n id="72" p="226 215"/>
        <n id="73" p="226 215" NodeType="ExternalConnectionPoint"/>
        <b id="74" B="73" E="71"/><b id="75" B="71" E="72"/>
      </fragment></n><b id="52" B="51" E="60"/></fragment></page></CDXML>`;
  const molecules = (document: ChemDraftDocument) => document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
  const graph = (document: ChemDraftDocument) => {
    const ms = molecules(document);
    return {
      atoms: ms.flatMap(molecule => molecule.atoms.map(atom => atom.element)).sort(),
      bonds: ms.flatMap(molecule => molecule.bonds.map(bond => [
        molecule.atoms.find(atom => atom.id === bond.fromAtomId)!.element,
        molecule.atoms.find(atom => atom.id === bond.toAtomId)!.element
      ].sort().join("-") + `:${bond.order}`)).sort()
    };
  };

  for (const scenario of ["new nitrogen", "bond to water", "new carbon"] as const) {
    const document = opened(contents);
    const molecule = molecules(document).find(item => item.superatoms.some(group => group.label === "OMe"))!;
    const group = molecule.superatoms.find(item => item.label === "OMe")!;
    const oxygen = molecule.atoms.find(atom => group.atomIds!.includes(atom.id) && atom.element === "O")!;
    const carbon = molecule.atoms.find(atom => group.atomIds!.includes(atom.id) && atom.element === "C")!;
    const water = molecules(document).find(item => item.id !== molecule.id)!.atoms[0]!;
    const bare = normalizeCommittedDocument(applyNativeMoleculePartsDelete(document,
      { objectId: molecule.id, atomIds: [carbon.id], bondIds: [] }));
    const before = new Set(molecules(bare).find(item => item.id === molecule.id)!.atoms.map(atom => atom.id));
    let drawn = scenario === "bond to water"
      ? normalizeCommittedDocument(applyFreeformSingleBondToolAtPoint(bare, molecule.id, oxygen.id, { x: water.x, y: water.y }))
      : normalizeCommittedDocument(applySingleBondToolAtNativeAtom(bare, { kind: "atom", objectId: molecule.id, atomId: oxygen.id, distanceToPointer: 0 }));
    const added = molecules(drawn).find(item => item.id === molecule.id)!.atoms.find(atom => !before.has(atom.id))!;
    expect(added.id, scenario).toBe(carbon.id);
    if (scenario === "new nitrogen") {
      drawn = normalizeCommittedDocument(applyNativeAtomElementTarget(drawn,
        { kind: "atom", objectId: molecule.id, atomId: added.id, distanceToPointer: 0 }, "N"));
    }
    const expected = scenario === "new nitrogen" ? { atoms: ["N", "N", "O", "O"], bonds: ["N-O:single", "N-O:single"] }
      : scenario === "bond to water" ? { atoms: ["N", "O", "O"], bonds: ["N-O:single", "O-O:single"] }
      : { atoms: ["C", "N", "O", "O"], bonds: ["C-O:single", "N-O:single"] };
    expect(graph(drawn), scenario).toEqual(expected);
    for (const format of ["CDXML", "CDX"] as const) {
      const file = format === "CDXML" ? exportDocumentToCdxml(drawn, { embedNativePayload: false }) : exportDocumentToCdx(drawn, { embedNativePayload: false });
      const root = "bytes" in file ? readCdx(file.bytes) : cdxElementFromOrderedTree(parseCdxml(file.contents));
      const reopened = "bytes" in file ? importCdx(file.bytes) : openChemDraftPayload(file.contents);
      expect.soft(graph(reopened.document!), `${scenario} ${format} graph`).toEqual(expected);
      if (scenario !== "new carbon") {
        expect.soft(all(root, "n").some(node => node.kids.some(kid => kid.name === "fragment")), `${scenario} ${format} group`).toBe(false);
        expect.soft(all(root, "t").some(text => text.kids.some(run => run.text?.includes("OMe"))), `${scenario} ${format} text`).toBe(false);
        expect.soft(molecules(reopened.document!).flatMap(item => item.superatoms), `${scenario} ${format} imported group`).toHaveLength(0);
        if (format === "CDXML") expect.soft(file.warnings.map(warning => warning.code), scenario).toContain("cdxml.superatom_not_collapsed");
      }
    }
  }
});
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

/**
 * A methylimidazole ring in a group: the first nitrogen (40 60) and the second (85 55) say their hydrogens in their own text.
 * `water` names the nitrogen (0 or 1) that holds a hydrogen bond, written in the file, to an oxygen in the group.
 * That group is labeled with its formula: unlike "G", the label survives Clear Isotope, and the group's record of its bonds with it.
 */
const imidazole = (first: string, second: string, water?: 0 | 1) => {
  const t = (id: number, p: string, text: string) => `<t id="${id}" p="${p}"><s font="3" size="10" face="96">${text}</s></t>`;
  const isotope = (text: string) => text.startsWith("15") ? ' Isotope="15"' : "";
  return `<CDXML><page id="1"><fragment id="2"><n id="3" p="20 85"/><b id="4" B="3" E="5"/>
  <n id="5" p="40 60" NodeType="Nickname">${t(6, "36 63", water === undefined ? "G" : "C4H7N2O")}
   <fragment id="7"><n id="10" p="40 60" Element="7"${isotope(first)}>${t(20, "36 63", first)}</n>
    <n id="11" p="60 40"/><n id="12" p="85 55" Element="7"${isotope(second)}>${t(21, "81 58", second)}</n>
    <n id="13" p="75 85"/><n id="14" p="45 85"/><n id="15" p="85 20"/>
    <n id="16" p="20 85" NodeType="ExternalConnectionPoint"/>
    <b id="17" B="10" E="11" Order="1.5"/><b id="18" B="11" E="12" Order="1.5"/><b id="19" B="12" E="13" Order="1.5"/>
    <b id="20" B="13" E="14" Order="1.5"/><b id="21" B="14" E="10" Order="1.5"/><b id="22" B="11" E="15"/><b id="23" B="16" E="14"/>
   ${water === undefined ? "" : `<n id="40" p="${water ? "115 55" : "10 55"}" Element="8"/>
    <b id="41" B="${water ? 12 : 10}" E="40" Order="1" Display="Dash" Display2="DottedHydrogen"/>`}
   </fragment></n></fragment></page></CDXML>`;
};
const nitrogens = (document: ChemDraftDocument) => moleculeOf(document).atoms.filter(atom => atom.element === "N");
/** Clear Isotope as the app runs it, with the whole molecule selected, then the commit. */
const cleared = (document: ChemDraftDocument) => normalizeCommittedDocument(clearSelectedAtomIsotopes(selectDocumentObject(document, moleculeOf(document).id)));
/** A bond drawn from a nitrogen to a new atom. */
const grown = (document: ChemDraftDocument, nitrogen: number, point: { x: number; y: number }) => normalizeCommittedDocument(
  nativeSingleBondHotkeyAtAtomTarget(document, target(document, nitrogens(document)[nitrogen]!),
    { direction: { x: 1, y: 0 }, newAtomPoint: { x: point.x / 0.75, y: point.y / 0.75 } }).document);
/** NumHydrogens of the first and the second nitrogen node as saved. */
function nitrogenHydrogens(document: ChemDraftDocument, format: "CDXML" | "CDX") {
  const options = { embedNativePayload: false };
  const file = format === "CDX" ? exportDocumentToCdx(document, options) : exportDocumentToCdxml(document, options);
  const root = "bytes" in file ? readCdx(file.bytes) : cdxElementFromOrderedTree(parseCdxml(file.contents));
  const nodes = all(root, "n").filter(node => node.attrs.Element === "7");
  return ["40 60", "85 55"].map(place => nodes.find(node => node.attrs.p === place)!.attrs.NumHydrogens);
}

describe.each(["CDXML", "CDX"] as const)("a ring nitrogen's hydrogens after Clear Isotope, %s", format => {
  const record = (document: ChemDraftDocument) => (moleculeOf(document).compatibility!.unknown.cdxmlAbbreviations as unknown[]).length;

  it.each([
    ["N", "15NH", [undefined, "1"]],
    ["15N", "NH", ["0", undefined]]
  ])("writes the count the text stated: %s and %s", (first, second, expected) => {
    const document = opened(imidazole(first, second));
    expect(nitrogens(document).map(atom => atom.isotope)).toEqual([first.startsWith("15") ? 15 : undefined, second.startsWith("15") ? 15 : undefined]);
    const clear = cleared(document);
    // The group's own record is gone with its label, so nothing says how many bonds each nitrogen was opened with.
    expect(record(clear)).toBeLessThan(record(document));
    expect(nitrogens(clear).map(atom => atom.isotope)).toEqual([undefined, undefined]);
    expect(nitrogenHydrogens(clear, format)).toEqual(expected);
  });

  it.each([
    ["N", "15NH", 1, [undefined, "1"]],
    ["15N", "NH", 0, ["0", undefined]]
  ])("writes it also where that nitrogen holds a hydrogen bond, which is no bond of the ring atom: %s and %s", (first, second, nitrogen, expected) => {
    const document = opened(imidazole(first, second));
    const molecule = structuredClone(moleculeOf(document));
    molecule.atoms.push({ ...molecule.atoms[0]!, id: "water", element: "O", x: 200, y: 53 });
    molecule.bonds.push({ id: "hydrogen_bond", fromAtomId: nitrogens(document)[nitrogen]!.id, toAtomId: "water", order: "hydrogen" });
    const bonded = normalizeCommittedDocument({ ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] });
    expect(nitrogenHydrogens(cleared(bonded), format)).toEqual(expected);
  });

  // The hydrogen bond is in the file, so the opened group's own bonds list it. It is no bond of the nitrogen, however the atom is selected.
  describe.each([
    ["only that atom", (document: ChemDraftDocument, nitrogen: number) => normalizeCommittedDocument(clearSelectedAtomIsotopes(document,
      [{ objectId: moleculeOf(document).id, atomIds: [nitrogens(document)[nitrogen]!.id] }]))],
    ["the whole molecule", (document: ChemDraftDocument, _nitrogen: number) => cleared(document)]
  ])("with a hydrogen bond written in the file, %s selected", (_selection, clear) => {
    it.each([
      ["15N", "NH", 0, ["0", undefined]],
      ["N", "15NH", 1, [undefined, "1"]]
    ] as const)("writes the count the text stated: %s and %s", (first, second, nitrogen, expected) => {
      const document = opened(imidazole(first, second, nitrogen));
      expect(moleculeOf(document).bonds.filter(bond => bond.order === "hydrogen")).toHaveLength(1);
      expect(nitrogens(document)[nitrogen]!.isotope).toBe(15);
      const result = clear(document, nitrogen);
      expect(nitrogens(result).map(atom => atom.isotope)).toEqual([undefined, undefined]);
      expect(moleculeOf(result).bonds.filter(bond => bond.order === "hydrogen")).toHaveLength(1);
      expect(nitrogenHydrogens(result, format)).toEqual(expected);
    });
  });

  // Guards: a bond that came changes the count whatever the text said.
  it.each([
    ["N", "15NH", 1, { x: 105, y: 40 }],
    ["15NH", "N", 0, { x: 25, y: 45 }]
  ])("does not write the count the text stated once the nitrogen got a bond: %s and %s", (first, second, nitrogen, point) => {
    for (const order of ["bond first", "Clear Isotope first"]) {
      const document = opened(imidazole(first, second));
      const result = order === "bond first" ? cleared(grown(document, nitrogen, point)) : grown(cleared(document), nitrogen, point);
      expect(nitrogenHydrogens(result, format)[nitrogen], order).toBe("0");
    }
  });
});

describe.each(["CDXML", "CDX"] as const)("a hydrogen bond at a group, %s", format => {
  const withHydrogenBond = (document: ChemDraftDocument) => {
    const molecule = structuredClone(moleculeOf(document));
    molecule.bonds.push({ id: "hydrogen_bond", fromAtomId: labeled(document, "CONH").id, toAtomId: labeled(document, "O").id, order: "hydrogen" });
    return normalizeCommittedDocument({ ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] });
  };
  // F-CONH-Cl-O, the oxygen beside the chain.
  const chain = () => opened(source.replace('<b id="10"', '<n id="9" p="130 60" Element="8"/><b id="12" B="8" E="9"/><b id="10"'));

  it("never takes the place of the end a deleted bond left free", () => {
    const freed = cut(chain(), "F");
    expect(saved(freed, format)).toEqual({ order: ["0", "17"], warned: 0 });
    expect(saved(withHydrogenBond(freed), format)).toEqual({ order: ["0", "17"], warned: 0 });
  });

  it("leaves a bond drawn at the freed end its place", () => {
    expect(saved(withHydrogenBond(draw(cut(chain(), "F"), 35, 70, "F")), format)).toEqual({ order: ["9", "17"], warned: 0 });
  });

  it("changes neither the order nor the warnings of a group that lost nothing", () => {
    expect(saved(chain(), format)).toEqual({ order: ["9", "17"], warned: 0 });
    expect(saved(withHydrogenBond(chain()), format)).toEqual({ order: ["9", "17"], warned: 0 });
  });
});

/** A closed NMe3 group on a chain. One that states an isotope is opened as the element it names; without an Element such a file is not opened at all. */
const ammonium = (attributes: string) => `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 60"/><b id="4" B="3" E="5"/>
  <n id="5" p="60 60" NodeType="Nickname" ${attributes}><t id="6" p="56 63"><s font="3" size="10" face="96">NMe3</s></t>
   <fragment id="7"><n id="8" p="60 60" Element="7" Charge="1"/><n id="9" p="80 60"/><n id="10" p="60 40"/><n id="11" p="60 80"/>
    <b id="13" B="8" E="9"/><b id="14" B="8" E="10"/><b id="15" B="8" E="11"/><n id="12" p="40 60" NodeType="ExternalConnectionPoint"/><b id="16" B="12" E="8"/></fragment></n></fragment></page></CDXML>`;

describe.each(["CDXML", "CDX"] as const)("a closed group typed over with the text tool, %s", format => {
  const charge = 'Charge="1"', isotope = 'Element="7" Isotope="15" Charge="1"';
  const groupAtom = (document: ChemDraftDocument) => moleculeOf(document).atoms.find(atom => atom.x === 80 && atom.y === 80)!;
  const typed = (attributes: string, label: string) => {
    const document = opened(ammonium(attributes));
    const result = commitNativeAtomLabelTarget(document, target(document, groupAtom(document)), label, { literal: true });
    return { ...result, document: normalizeCommittedDocument(result.document) };
  };
  const file = (document: ChemDraftDocument) => {
    const options = { embedNativePayload: false };
    const saved = format === "CDX" ? exportDocumentToCdx(document, options) : exportDocumentToCdxml(document, options);
    const root = "bytes" in saved ? readCdx(saved.bytes) : cdxElementFromOrderedTree(parseCdxml(saved.contents));
    const reopened = "bytes" in saved ? importCdx(saved.bytes) : openChemDraftPayload(saved.contents);
    return { root, node: all(root, "n").find(node => node.attrs.p === "60 60")!, atom: groupAtom(reopened.document!) };
  };

  it.each([
    ["a charge", charge, "Br", 1, "35"], ["a charge", charge, "O", 1, "8"], ["a charge", charge, "N", 1, "7"], ["a charge", charge, "Zn2+", 2, "30"],
    ["an isotope", isotope, "Br", 1, "35"], ["an isotope", isotope, "O", 1, "8"], ["an isotope", isotope, "Cl-", -1, "17"]
  ])("that states %s says only the new atom's charge and isotope: %s to %s", (_name, attributes, label, formalCharge, number) => {
    const { document, refusal } = typed(attributes, label);
    expect(refusal).toBeUndefined();
    const live = groupAtom(document);
    expect(live).toMatchObject({ element: label.replace(/[\d+-]+$/, ""), labelLiteral: true, formalCharge });
    expect(live.isotope).toBeUndefined();
    const { root, node, atom } = file(document);
    expect([node.attrs.Element, node.attrs.Charge, node.attrs.Isotope]).toEqual([number, String(formalCharge), undefined]);
    expect(all(root, "t").map(text => text.kids.map(run => run.text).join(""))).toEqual([live.element]);
    expect(all(root, "fragment")).toHaveLength(1);
    expect(atom).toMatchObject({ element: live.element, labelLiteral: true, formalCharge });
    expect(atom.isotope).toBeUndefined();
  });

  it("keeps the isotope when the app refuses a label that cannot carry it", () => {
    const { document, refusal } = typed(isotope, "Ph");
    expect(refusal).toMatch(/cannot keep isotope 15/);
    const { node } = file(document);
    expect([node.attrs.Element, node.attrs.Charge, node.attrs.Isotope]).toEqual(["7", "1", "15"]);
  });

  it.each(["Ph", "CO"])("has no element number when %s is typed", label => {
    const { document } = typed(charge, label);
    const { root, node, atom } = file(document);
    expect([node.attrs.Element, node.attrs.NodeType, node.attrs.Charge]).toEqual([undefined, "Nickname", "1"]);
    expect(all(root, "fragment")).toHaveLength(1);
    expect(atom).toMatchObject({ element: label, labelLiteral: true, formalCharge: 1 });
  });
});

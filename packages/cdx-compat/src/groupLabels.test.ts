import { describe, expect, it } from "vitest";
import { XMLParser } from "fast-xml-parser";
import type { ChemDraftDocument, ElectronMarkObject, MoleculeAtom, MoleculeObject, Point } from "@chemdraft/chem-core";
import { cdxElementFromOrderedTree, readCdx, type CdxElement } from "./cdxBinary";
import { PROPS } from "./cdxTags";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "./index";

/** Every document here was written by hand for these tests. */
const page = (body: string) => `<CDXML><page id="1"><fragment id="2">${body}</fragment></page></CDXML>`;
const tree = (xml: string) => cdxElementFromOrderedTree(new XMLParser({ ignoreAttributes: false, preserveOrder: true,
  attributeNamePrefix: "", trimValues: false }).parse(xml));
const all = (root: CdxElement, name: string): CdxElement[] =>
  [...(root.name === name ? [root] : []), ...root.kids.flatMap(child => all(child, name))];
const textOf = (node: CdxElement): string => node.text + node.kids.map(textOf).join("");
const texts = (root: CdxElement) => all(root, "t").map(textOf);
const labelOf = (node: CdxElement) => node.kids.find(kid => kid.name === "t");
const moleculeOf = (opened: { document?: ChemDraftDocument }) =>
  opened.document!.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const element = (root: CdxElement, number: string, index = 0) => all(root, "n").filter(node => node.attrs.Element === number)[index]!;
const wrappers = (root: CdxElement) => all(root, "n").filter(node => node.attrs.NodeType === "Nickname");

const formats = ["CDXML", "CDX"] as const;
function save(document: ChemDraftDocument, format: typeof formats[number]) {
  if (format === "CDX") {
    const saved = exportDocumentToCdx(document, { embedNativePayload: false });
    return { root: readCdx(saved.bytes), reopened: importCdx(saved.bytes), warnings: saved.warnings };
  }
  const saved = exportDocumentToCdxml(document, { embedNativePayload: false });
  return { root: tree(saved.contents), reopened: openChemDraftPayload(saved.contents), warnings: saved.warnings };
}
const open = (source: string, edit: (molecule: MoleculeObject, document: ChemDraftDocument) => void = () => {}) => {
  const document = structuredClone(openChemDraftPayload(source).document!);
  edit(moleculeOf({ document }), document);
  return document;
};
const move = (atoms: MoleculeAtom[], place: (point: Point) => Point) =>
  atoms.forEach(atom => Object.assign(atom, place({ x: atom.x, y: atom.y })));
const dropped = (warnings: { code: string; message: string }[]) => warnings.filter(warning => warning.code === "cdxml.superatom_not_collapsed")
  .map(warning => /can't carry the (.+?)\./.exec(warning.message)?.[1]);

const font = 'font="3" size="10" face="96"';
const oxide = `<t id="11" p="66 80" BoundingBox="66 73 78 80" LabelJustification="Left"><s ${font}>O-</s></t>`;
/** Acetate: the charged oxygen (10) and the group (5) both carry their own text. */
const acetate = (text = oxide, extra = "") => page(`<n id="3" p="40 60"/><b id="4" B="3" E="5"/>
  <n id="5" p="60 60" NodeType="Nickname"><t id="6" p="56 63" BoundingBox="56 55 80 63" LabelJustification="Left"><s ${font}>CO2-</s></t>
   <fragment id="7" BoundingBox="55 40 80 80"><n id="8" p="60 60"/><n id="9" p="70 43" Element="8"><t id="16" p="66.125 46.5"><s ${font}>O</s></t></n>
    <n id="10" p="70 77" Element="8" Charge="-1">${text}</n>
    <n id="12" p="40 60" NodeType="ExternalConnectionPoint"/><b id="13" B="8" E="9" Order="2"/><b id="14" B="8" E="10"/><b id="15" B="12" E="8"/></fragment></n>${extra}`);
const charged = (molecule: MoleculeObject) => molecule.atoms.find(atom => atom.formalCharge !== 0)!;

/** An amine group on carbon 3; the source's outer bond order and the connection point's need not agree. */
const amine = (order: string, label = "NHMe", nitrogen = "NH", attributes = "") => page(`<n id="3" p="40 40"/><b id="4" B="3" E="5" Order="${order}"/>
  <n id="5" p="60 40" NodeType="Nickname"><t id="6" p="56 43" LabelJustification="Left"><s ${font}>${label}</s></t>
   <fragment id="7"><n id="8" p="60 40" Element="7" ${attributes}><t id="11" p="56 43" LabelJustification="Left"><s ${font}>${nitrogen}</s></t></n>
    <n id="9" p="80 40"/><n id="12" p="40 40" NodeType="ExternalConnectionPoint"/><b id="13" B="8" E="9"/><b id="15" B="12" E="8"/></fragment></n>`);

describe.each(formats)("text inside an abbreviation after an edit, %s", format => {
  it("leaves out O- and CO2- once the carboxylate is neutral, and keeps the other oxygen's text", () => {
    const { root, reopened, warnings } = save(open(acetate(), molecule => { charged(molecule).formalCharge = 0; }), format);
    expect(texts(root)).toEqual(["O"]);
    expect(labelOf(element(root, "8"))!.attrs).toMatchObject({ p: "66.125 46.5" });
    expect(element(root, "8", 1).attrs.Charge ?? "0").toBe("0");
    expect(dropped(warnings)).toEqual(["charge"]);
    expect(moleculeOf(reopened).atoms.map(atom => [atom.element, atom.formalCharge])).toEqual([["C", 0], ["C", 0], ["O", 0], ["O", 0]]);
  });

  it.each<[string, (atom: MoleculeAtom) => void, string]>([
    ["charge", atom => { atom.formalCharge = 2; }, "charge"],
    ["element", atom => { atom.element = "P"; }, "element"],
    ["isotope", atom => { atom.isotope = 15; }, "isotope"],
    ["radical", atom => { atom.markRadicals = 1; }, "radical"],
    ["hydrogen count", atom => { atom.hydrogenCount = 1; }, "hydrogen count"]
  ])("leaves out NH3+ and its group's label after a change of %s", (_name, edit, issue) => {
    const { root, reopened, warnings } = save(open(amine("1", "Am", "NH3+", 'Charge="1"'), molecule => edit(charged(molecule))), format);
    expect(texts(root)).toEqual([]);
    expect(dropped(warnings)).toEqual([issue]);
    const atom = moleculeOf(reopened).atoms[1]!;
    expect(atom.labelLiteral).toBeUndefined();
    if (issue === "charge") expect(atom).toMatchObject({ element: "N", formalCharge: 2 });
  });

  it.each<[string, string, string, (molecule: MoleculeObject) => void]>([
    ["another bond", "1", "NHMe", molecule => {
      molecule.atoms.push({ ...molecule.atoms[0]!, id: "added", x: 100, y: 100 });
      molecule.bonds.push({ id: "added_bond", fromAtomId: molecule.atoms[1]!.id, toAtomId: "added", order: "single" });
    }],
    ["a double bond", "1", "NHMe", molecule => { molecule.bonds.find(bond => bond.fromAtomId === molecule.atoms[0]!.id)!.order = "double"; }],
    ["no outer bond", "1", "NHMe", molecule => { molecule.bonds = molecule.bonds.filter(bond => bond.fromAtomId !== molecule.atoms[0]!.id); }],
    ["a single bond for the double one it was opened with", "2", "NMe",
      molecule => { molecule.bonds.find(bond => bond.fromAtomId === molecule.atoms[0]!.id)!.order = "single"; }]
  ])("leaves out the text and label of an attachment nitrogen given %s", (_name, order, label, edit) => {
    const { root, warnings } = save(open(amine(order, label, label.replace("Me", "")), edit), format);
    expect(texts(root)).toEqual([]);
    expect(dropped(warnings)).toEqual(["hydrogen count"]);
  });

  it("keeps text and label where the bond orders inside and outside the group differ in the source", () => {
    const { root, warnings } = save(open(amine("2", "NMe", "N")), format);
    expect(texts(root).sort()).toEqual(["N", "NMe"]);
    expect(dropped(warnings)).toEqual([]);
  });

  it("does not draw a charge twice when it became a mark of its own", () => {
    const marked = (molecule: MoleculeObject, document: ChemDraftDocument) => {
      const atom = charged(molecule);
      atom.markCharge = -1;
      document.pages[0]!.objects.push({ id: "mark", type: "electron-mark", markKind: "charge", charge: -1, chargeStyle: "plain",
        x: atom.x + 10, y: atom.y - 20, width: 18, height: 18, rotation: 0, style: { source: "chemdraft-native-charge" },
        anchor: { kind: "atom", objectId: molecule.id, atomId: atom.id }, atomAssociation: "explicit" } as ElectronMarkObject);
    };
    const { root } = save(open(acetate(), marked), format);
    expect(all(root, "graphic").map(graphic => graphic.attrs.SymbolType)).toEqual(["Minus"]);
    expect(texts(root)).toEqual(["O"]);
    expect(element(root, "8", 1).attrs.Charge).toBe("-1");
  });

  it("keeps the text of an atom whose charge the file itself drew as a sign", () => {
    const sign = '<graphic id="20" GraphicType="Symbol" SymbolType="Minus" BoundingBox="80 70 72.5 70"><represent object="10" attribute="Charge"/></graphic>';
    const document = open(acetate(oxide.replace("O-", "O"), sign));
    expect(charged(moleculeOf({ document })).markCharge).toBe(-1);
    const { root } = save(document, format);
    expect(texts(root).sort()).toEqual(["CO2-", "O", "O"]);
  });

  it("follows a hydrogen count the file stated once the app lets go of it with a new bond order", () => {
    const source = amine("1", "NHMe", "NH", 'NumHydrogens="1"');
    expect(texts(save(open(source), format).root).sort()).toEqual(["NH", "NHMe"]);
    // Letting go of it alone changes nothing: the nitrogen still has one.
    expect(texts(save(open(source, molecule => { delete molecule.atoms[1]!.hydrogenCount; }), format).root).sort()).toEqual(["NH", "NHMe"]);
    const { root } = save(open(source, molecule => {
      delete molecule.atoms[1]!.hydrogenCount;
      molecule.bonds.find(bond => bond.fromAtomId === molecule.atoms[0]!.id)!.order = "double";
    }), format);
    expect(texts(root)).toEqual([]);
    expect(element(root, "7").attrs.NumHydrogens).toBeUndefined();
  });

  it("writes an isotopic nickname node as its element once its text is left out", () => {
    const source = amine("1", "G", "15NH3+", 'Charge="1" Isotope="15" NodeType="Nickname" GenericNickname="15NH3+"');
    const { root } = save(open(source, molecule => { charged(molecule).formalCharge = 2; }), format);
    expect(texts(root)).toEqual([]);
    expect(element(root, "7").attrs).toMatchObject({ Isotope: "15", Charge: "2" });
    expect([undefined, "Element"]).toContain(element(root, "7").attrs.NodeType);
    expect(element(root, "7").attrs.GenericNickname).toBeUndefined();
  });

  it.each(["Foo", "N"])("writes no text for the typed label %s that became an element", typed => {
    const source = amine("1", "G", typed, 'NodeType="Nickname"').replace('Element="7" ', "");
    const { root } = save(open(source, molecule => { Object.assign(molecule.atoms[1]!, { element: "N", labelLiteral: undefined }); }), format);
    expect(texts(root)).toEqual([]);
    expect(element(root, "7")).toBeDefined();
  });

  it("removes a plain node's GenericNickname when its edited atom's text is left out", () => {
    const source = amine("1", "G", "NH", 'GenericNickname="NH"');
    const { root, reopened } = save(open(source, molecule => { molecule.atoms[1]!.element = "O"; }), format);
    expect(labelOf(element(root, "8"))).toBeUndefined();
    expect(element(root, "8").attrs.GenericNickname).toBeUndefined();
    expect(moleculeOf(reopened).atoms[1]!.element).toBe("O");
    expect(moleculeOf(reopened).atoms[1]!.labelLiteral).toBeUndefined();
  });
});

/** An abbreviation with everything a save has to place: atom text, a tag, an object no importer lifts out, and depths. */
const methoxy = (dx = 0, id = 0) => {
  const at = (...values: number[]) => values.map((value, index) => index % 2 ? value : value + dx).join(" ");
  const n = (value: number) => value + id;
  return `<n id="${n(3)}" p="${at(40, 40)}"/><b id="${n(4)}" B="${n(3)}" E="${n(5)}"/>
  <n id="${n(5)}" p="${at(60, 40)}" xyz="${at(60, 40)} 7" NodeType="Nickname"><t id="${n(6)}" p="${at(56.125, 43)}" BoundingBox="${at(56, 35, 90, 43)}" LabelJustification="Left"><s ${font}>OMe</s></t>
   <fragment id="${n(7)}" BoundingBox="${at(50, 30, 90, 50)}"><n id="${n(8)}" p="${at(60, 40)}" xyz="${at(60, 40)} 7" Element="8"><t id="${n(11)}" p="${at(56, 43)}" BoundingBox="${at(56, 35, 64, 43)}" LabelJustification="Left"><s ${font}>O</s></t></n>
    <n id="${n(9)}" p="${at(80, 40)}"><objecttag id="${n(16)}" TagType="Unknown" Name="number"><t id="${n(17)}" p="${at(80, 30)}" BoundingBox="${at(78, 28, 82, 32)}"><s ${font}>1</s></t></objecttag></n>
    <n id="${n(12)}" p="${at(40, 40)}" NodeType="ExternalConnectionPoint"/><b id="${n(13)}" B="${n(8)}" E="${n(9)}"/><b id="${n(15)}" B="${n(12)}" E="${n(8)}"/>
    <embeddedobject id="${n(18)}" BoundingBox="${at(68, 20, 72, 30)}"/></fragment></n>`;
};
/** Where everything of one group is written. */
const parts = (wrapper: CdxElement) => {
  const oxygen = element(wrapper, "8"), carbon = all(wrapper, "n").find(node => all(node, "objecttag").length && node !== wrapper)!;
  const tag = all(carbon, "t").at(-1)!;
  return { wrapper: wrapper.attrs.p, label: [labelOf(wrapper)!.attrs.p, labelOf(wrapper)!.attrs.BoundingBox],
    body: all(wrapper, "fragment")[0]!.attrs.BoundingBox, oxygen: oxygen.attrs.p,
    oxygenText: labelOf(oxygen) && [labelOf(oxygen)!.attrs.p, labelOf(oxygen)!.attrs.BoundingBox],
    carbon: carbon.attrs.p, tag: [tag.attrs.p, tag.attrs.BoundingBox], object: all(wrapper, "embeddedobject")[0]!.attrs.BoundingBox };
};
const still = { wrapper: "60 40", label: ["56.125 43", "56 35 90 43"], body: "50 30 90 50", oxygen: "60 40", oxygenText: ["56 43", "56 35 64 43"],
  carbon: "80 40", tag: ["80 30", "78 28 82 32"], object: "68 20 72 30" };
// 100 px is 75 pt.
const shifted = { wrapper: "135 115", label: ["131.125 118", "131 110 165 118"], body: "125 105 165 125", oxygen: "135 115", oxygenText: ["131 118", "131 110 139 118"],
  carbon: "155 115", tag: ["155 105", "153 103 157 107"], object: "143 95 147 105" };
const by100 = ({ x, y }: Point) => ({ x: x + 100, y: y + 100 });

/** An element and its content as text, without the ids a save numbers anew. */
const print = (node: CdxElement): string => JSON.stringify([node.name, Object.entries(node.attrs)
  .filter(([key]) => !["id", "B", "E"].includes(key)).sort(), node.text.trim(), node.kids.filter(kid => kid.name !== "#text" || kid.text.trim()).map(print)]);

describe.each(formats)("what an abbreviation holds follows its atoms, %s", format => {
  const saved = (edit: (molecule: MoleculeObject) => void, source = page(methoxy())) => save(open(source, edit), format);

  it("writes an untouched group as it was", () => {
    const { root, warnings } = saved(() => {});
    expect(parts(wrappers(root)[0]!)).toEqual(still);
    expect(warnings.filter(warning => warning.code.startsWith("cdxml.superatom") || warning.code.startsWith("cdxml.atom_snapshot"))).toEqual([]);
    if (format === "CDX") return; // Binary CDX has its own spelling of the same values.
    const source = wrappers(tree(page(methoxy())))[0]!;
    expect(all(source, "t").map(print)).toEqual(all(wrappers(root)[0]!, "t").map(print));
    // Only the connection point is made anew, without a position, after the rest of the body.
    const body = (wrapper: CdxElement) => all(wrapper, "fragment")[0]!.kids.filter(kid => kid.name !== "b" && kid.name !== "#text" &&
      kid.attrs.NodeType !== "ExternalConnectionPoint").map(print);
    expect(body(wrappers(root)[0]!)).toEqual(body(source));
  });

  it("shifts all of it with a paste", () => {
    const { root, reopened } = saved(molecule => move(molecule.atoms, by100));
    expect(parts(wrappers(root)[0]!)).toEqual(shifted);
    expect(moleculeOf(reopened).superatoms.map(group => group.label)).toEqual(["OMe"]);
  });

  it("keeps each atom's text, and the frame only while the atoms' shifts differ by no more than 0.01 pt", () => {
    const nudged = (px: number) => parts(wrappers(saved(molecule => {
      move(molecule.atoms, by100);
      molecule.atoms[2]!.x += px;
    }).root)[0]!);
    expect(nudged(0.012)).toMatchObject({ oxygenText: shifted.oxygenText, body: shifted.body });
    expect(nudged(0.02)).toMatchObject({ oxygenText: shifted.oxygenText, body: undefined });
  });

  // About the oxygen, at 60,40 pt.
  const at = { x: 80, y: 160 / 3 };
  it.each<[string, (point: Point) => Point, string, string[]]>([
    ["a quarter turn", ({ x, y }) => ({ x: at.x - (y - at.y), y: at.y + (x - at.x) }), "60 60", ["60 50", "58 48 62 52"]],
    ["a mirror", ({ x, y }) => ({ x: 2 * at.x - x, y }), "40 40", ["40 30", "38 28 42 32"]],
    ["a scaling", ({ x, y }) => ({ x: at.x + 2 * (x - at.x), y: at.y + 2 * (y - at.y) }), "100 40", ["100 30", "98 28 102 32"]]
  ])("keeps the inner text and tag upright at their own atoms, with their boxes, after %s", (_name, place, carbon, tag) => {
    const { root, reopened } = saved(molecule => move(molecule.atoms, place));
    // Only the frame around all the atoms says nothing true any more.
    expect(parts(wrappers(root)[0]!)).toEqual({ ...still, body: undefined, carbon, tag });
    expect(moleculeOf(reopened).superatoms.map(group => group.label)).toEqual(["OMe"]);
    // The group's own label stays with the attachment atom wherever that went.
    const away = saved(molecule => { move(molecule.atoms, place); move(molecule.atoms, by100); });
    expect(parts(wrappers(away.root)[0]!)).toMatchObject({ wrapper: "135 115", label: shifted.label });
  });

  it("keeps a typed inner label after a turn, with its box", () => {
    const source = page(methoxy().replace('Element="8"', 'NodeType="Nickname"').replace(">O<", ">Qx<"));
    const { root } = saved(molecule => move(molecule.atoms, ({ x, y }) => ({ x: at.x - (y - at.y), y: at.y + (x - at.x) })), source);
    const label = all(root, "t").find(text => textOf(text) === "Qx")!;
    expect(label.attrs).toMatchObject({ p: "56 43", BoundingBox: "56 35 64 43" });
  });

  it("moves one of two groups and leaves the other as it was", () => {
    const source = page(`${methoxy()}${methoxy(200, 100)}`);
    // The wrappers are written in reverse.
    const untouched = wrappers(saved(() => {}, source).root).reverse();
    const { root } = saved(molecule => move(molecule.atoms.slice(0, 3), by100), source);
    const [dragged, other] = wrappers(root).reverse();
    expect(parts(dragged!)).toEqual(shifted);
    expect(print(other!)).toBe(print(untouched[1]!));
    expect(parts(other!).oxygenText).toEqual(["256 43", "256 35 264 43"]);
  });

  it("decides for a group inside a group by its own atoms", () => {
    // Et-O-Me: the outer group holds C 20 and the methoxy group.
    const source = page(`<n id="50" p="20 40"/><b id="51" B="50" E="52"/><n id="52" p="40 40" NodeType="Nickname"><t id="53" p="36 43"><s ${font}>Outer</s></t>
      <fragment id="54" BoundingBox="30 30 90 50">${methoxy()}<n id="55" p="20 40" NodeType="ExternalConnectionPoint"/><b id="56" B="55" E="3"/></fragment></n>`);
    const { root } = saved(molecule => move(molecule.atoms.slice(2), by100), source);
    const [outer, inner] = wrappers(root);
    expect(textOf(labelOf(outer!)!)).toBe("Outer");
    expect(outer!.kids.find(kid => kid.name === "fragment")!.attrs.BoundingBox).toBeUndefined();
    expect(parts(inner!)).toEqual(shifted);
  });

  it("shifts the hidden body of a group that was never opened", () => {
    const source = page(`<n id="3" p="60 60" NodeType="Nickname" Charge="1"><t id="4" p="56 63" LabelJustification="Left"><s ${font}>NMe</s></t>
      <fragment id="5" BoundingBox="55 55 85 65"><n id="6" p="60 60" xyz="60 60 5" Element="7"><t id="7" p="56 63"><s ${font}>N</s></t></n><n id="8" p="80 60"/><b id="9" B="6" E="8"/></fragment></n>`);
    const { root } = saved(molecule => move(molecule.atoms, by100), source);
    expect(all(root, "n").map(node => node.attrs.p)).toEqual(["135 135", "135 135", "155 135"]);
    // The hidden atom keeps its depth at its new place.
    expect(all(root, "n").map(node => node.attrs.xyz)).toEqual([undefined, "135 135 5", undefined]);
    expect(all(root, "t").map(text => text.attrs.p)).toEqual(["131 138", "131 138"]);
    expect(all(root, "fragment").at(-1)!.attrs.BoundingBox).toBe("130 130 160 140");
  });

  it("shifts the hidden body of an unopened group inside a group that was turned", () => {
    const hidden = '<fragment id="30" BoundingBox="58 38 62 42"><n id="31" p="60 40" Element="8"><t id="32" p="56 43"><s>O</s></t></n></fragment>';
    const source = page(methoxy().replace(">O<", ">Qx<").replace('Element="8">', `NodeType="Nickname" Charge="1">${hidden}`));
    const { root } = saved(molecule => { move(molecule.atoms, ({ x, y }) => ({ x: at.x - (y - at.y), y: at.y + (x - at.x) })); move(molecule.atoms, by100); }, source);
    expect(element(root, "8").attrs.p).toBe("135 115");
    expect(labelOf(element(root, "8"))!.attrs.p).toBe("131 118");
    expect(all(root, "t").find(text => textOf(text) === "Qx")!.attrs).toMatchObject({ p: "131 118", BoundingBox: "131 110 139 118" });
  });

  it("writes a depth only beside the coordinates it belongs to", () => {
    const depths = (root: CdxElement) => [wrappers(root)[0]!, element(root, "8"), all(root, "n")[0]!].map(node => node.attrs.xyz);
    expect(depths(saved(() => {}).root)).toEqual(["60 40 7", "60 40 7", undefined]);
    expect(depths(saved(molecule => move(molecule.atoms, by100)).root)).toEqual(["135 115 7", "135 115 7", undefined]);
    const flattened = saved(molecule => { move(molecule.atoms, by100); molecule.atoms.forEach(atom => { delete atom.z; }); });
    expect(depths(flattened.root)).toEqual([undefined, undefined, undefined]);
  });
});

/** A methylimidazole ring drawn for these tests; neither nitrogen states NumHydrogens. */
const methylimidazole = (first = "NH", second = "N") => page(`<n id="3" p="20 85"/><b id="4" B="3" E="5"/>
  <n id="5" p="40 60" NodeType="Nickname"><t id="6" p="36 63"><s ${font}>G</s></t>
   <fragment id="7"><n id="10" p="40 60" Element="7"><t id="20" p="36 63"><s ${font}>${first}</s></t></n>
    <n id="11" p="60 40"/><n id="12" p="85 55" Element="7"><t id="21" p="81 58"><s ${font}>${second}</s></t></n>
    <n id="13" p="75 85"/><n id="14" p="45 85"/><n id="15" p="85 20"/>
    <n id="16" p="20 85" NodeType="ExternalConnectionPoint"/>
    <b id="17" B="10" E="11" Order="1.5"/><b id="18" B="11" E="12" Order="1.5"/><b id="19" B="12" E="13" Order="1.5"/>
    <b id="20" B="13" E="14" Order="1.5"/><b id="21" B="14" E="10" Order="1.5"/><b id="22" B="11" E="15"/><b id="23" B="16" E="14"/>
   </fragment></n>`);
const quarterTurn = ({ x, y }: Point) => ({ x: 80 - (y - 80), y: 80 + (x - 80) });
const xy = (value: string | undefined) => value!.split(" ").map(Number);
const labelledNode = (root: CdxElement, label: string) => all(root, "n").find(node => labelOf(node) && textOf(labelOf(node)!) === label)!;

describe.each(formats)("movement never removes an abbreviation's inner text or positions, %s", format => {
  it("keeps NH and N at their own methylimidazole atoms through a quarter turn and reopening", () => {
    const source = methylimidazole();
    expect(all(tree(source), "b").filter(bond => bond.attrs.Order === "1.5")).toHaveLength(5);
    expect(all(tree(source), "n").every(node => node.attrs.NumHydrogens === undefined)).toBe(true);
    const { root, reopened } = save(open(source, molecule => move(molecule.atoms, quarterTurn)), format);
    expect(texts(root).sort()).toEqual(["G", "N", "NH"]);
    for (const label of ["NH", "N"]) {
      const before = labelledNode(tree(source), label), after = labelledNode(root, label);
      const expected = xy(labelOf(before)!.attrs.p).map((value, index) =>
        value + xy(after.attrs.p)[index]! - xy(before.attrs.p)[index]!);
      expect(xy(labelOf(after)!.attrs.p)).toEqual(expected);
      expect(labelOf(after)!.attrs.BoundingBox).toBeUndefined();
    }
    const again = save(reopened.document!, format).root;
    for (const label of ["NH", "N"]) {
      expect(labelledNode(again, label).attrs.p).toBe(labelledNode(root, label).attrs.p);
      expect(labelOf(labelledNode(again, label))!.attrs.p).toBe(labelOf(labelledNode(root, label))!.attrs.p);
    }

    const exchange = (first: string, second: string) => open(methylimidazole(first, second), molecule => move(molecule.atoms, quarterTurn));
    if (format === "CDX") {
      expect(exportDocumentToCdx(exchange("N", "NH"), { embedNativePayload: false }).bytes)
        .not.toEqual(exportDocumentToCdx(exchange("NH", "N"), { embedNativePayload: false }).bytes);
    } else {
      expect(exportDocumentToCdxml(exchange("N", "NH"), { embedNativePayload: false }).contents)
        .not.toBe(exportDocumentToCdxml(exchange("NH", "N"), { embedNativePayload: false }).contents);
    }
  });

  it("keeps NH2+ text that has no Charge attribute after a quarter turn", () => {
    const source = amine("1", "G", "NH2+");
    const { root, reopened } = save(open(source, molecule => move(molecule.atoms, quarterTurn)), format);
    expect(texts(root).sort()).toEqual(["G", "NH2+"]);
    expect(labelOf(element(root, "7"))!.attrs.BoundingBox).toBeUndefined();
    expect(texts(save(reopened.document!, format).root).sort()).toEqual(["G", "NH2+"]);
  });

  it("shifts xyz-only atoms in an unopened charged nickname and keeps their depth and separation", () => {
    const source = page(`<n id="3" p="60 60" NodeType="Nickname" Charge="1"><t id="4" p="56 63"><s ${font}>NMe</s></t>
      <fragment id="5" BoundingBox="25 20 65 30"><n id="6" xyz="30 25 3" Element="7"/><n id="8" xyz="60 25 3"/><b id="9" B="6" E="8"/></fragment></n>`);
    const { root } = save(open(source, molecule => move(molecule.atoms, by100)), format);
    const atoms = all(root, "n").filter(node => node.attrs.NodeType !== "Nickname");
    expect(atoms.map(node => node.attrs.xyz)).toEqual(["105 100 3", "135 100 3"]);
    expect(atoms.map(node => node.attrs.p)).toEqual([undefined, undefined]);
    expect(xy(atoms[1]!.attrs.xyz)[0]! - xy(atoms[0]!.attrs.xyz)[0]!).toBe(30);
  });
});

const turn = (degrees: number) => ({ x, y }: Point) => {
  const angle = degrees * Math.PI / 180, dx = x - 100, dy = y - 100;
  return { x: 100 + dx * Math.cos(angle) - dy * Math.sin(angle), y: 100 + dx * Math.sin(angle) + dy * Math.cos(angle) };
};
const isotope = (molecule: MoleculeObject) => { molecule.atoms[2]!.isotope = 13; };
/** Every way a drawing moves, and whether the group's last atom is edited too. */
const motions: [string, (molecule: MoleculeObject) => void][] = [
  ["a turn by 37 degrees", molecule => move(molecule.atoms, turn(37))],
  ["a quarter turn", molecule => move(molecule.atoms, turn(90))],
  ["a mirror", molecule => move(molecule.atoms, ({ x, y }) => ({ x: 200 - x, y }))],
  ["a scaling", molecule => move(molecule.atoms, ({ x, y }) => ({ x: 2 * x, y: 2 * y }))],
  ["a drag of the labeled atom", molecule => move([molecule.atoms[1]!], ({ x, y }) => ({ x: x + 7, y: y - 9 }))],
  ["a drag of its neighbor", molecule => move([molecule.atoms[2]!], ({ x, y }) => ({ x: x + 7, y: y - 9 }))],
  ["an edit of its neighbor, then a turn", molecule => { isotope(molecule); move(molecule.atoms, turn(37)); }],
  ["a turn, then an edit of its neighbor", molecule => { move(molecule.atoms, turn(37)); isotope(molecule); }]
];
const tag = (id: number, x: number, y: number, name = "number", text = "1") => `<objecttag id="${id}" TagType="Unknown" Name="${name}">` +
  `<t id="${id + 1}" p="${x} ${y}" BoundingBox="${x - 2} ${y - 2} ${x + 2} ${y + 2}"><s ${font}>${text}</s></t></objecttag>`;
/** An amine whose texts have a box and no LabelJustification, so the box alone says where they stand. */
const boxed = page(`<n id="3" p="40 40"/><b id="4" B="3" E="5"/><n id="5" p="60 40" NodeType="Nickname" BoundingBox="55 30 90 45">
  <t id="6" p="56 43" BoundingBox="56 35 84 43"><s ${font}>NHMe</s></t>${tag(30, 66, 28)}
  <fragment id="7"><n id="8" p="60 40" Element="7" NumHydrogens="1" BoundingBox="55 30 71 45"><t id="11" p="56 43" BoundingBox="56 35 70 43"><s ${font}>NH</s></t>${tag(32, 60, 30)}</n>
   <n id="9" p="80 40">${tag(34, 80, 30)}</n><n id="12" p="40 40" NodeType="ExternalConnectionPoint"/><b id="13" B="8" E="9"/><b id="15" B="12" E="8"/></fragment></n>`);
/** Where all a node holds itself stands, seen from the node's own place. */
const held = (node: CdxElement) => {
  const [x, y] = xy(node.attrs.p) as [number, number];
  const own = [node, ...node.kids.filter(kid => kid.name !== "fragment").flatMap(kid => all(kid, "t"))];
  return own.flatMap(item => [item === node ? undefined : item.attrs.p, item.attrs.BoundingBox])
    .map(value => value === undefined ? undefined : xy(value).map((number, index) => Number((number - (index % 2 ? y : x)).toFixed(3))));
};

describe.each(formats)("everything a node holds keeps its distance from its own atom, %s", format => {
  it.each(motions)("after %s", (_name, edit) => {
    const source = tree(boxed), document = open(boxed, edit), { root, reopened } = save(document, format);
    const edited = moleculeOf({ document }).atoms[2]!.isotope !== undefined;
    // The tag tells the carbon; the nitrogen is the only one with an Element.
    const carbon = (from: CdxElement) => all(from, "n").filter(node => node.kids.some(kid => kid.name === "objecttag")).at(-1)!;
    const close = (after: CdxElement, before: CdxElement) => held(after).forEach((values, index) => {
      const expected = held(before)[index];
      expect(values === undefined, String(index)).toBe(expected === undefined);
      // Binary CDX and the four decimals of CDXML round.
      values?.forEach((value, at) => expect(Math.abs(value - expected![at]!)).toBeLessThan(0.002));
    });
    expect(held(element(root, "7"))).toHaveLength(6);
    close(element(root, "7"), element(source, "7"));
    close(carbon(root), carbon(source));
    if (edited) expect(wrappers(root)).toHaveLength(0); // NHMe with a carbon-13 is written as its atoms.
    else close(wrappers(root)[0]!, wrappers(source)[0]!);
    const offset = (opened: { document?: ChemDraftDocument }) => moleculeOf(opened).atoms.find(atom => atom.element === "N")!.labelOffset!;
    expect(offset(reopened).x).toBeCloseTo(offset(openChemDraftPayload(boxed)).x, 2);
    expect(offset(reopened).y).toBeCloseTo(offset(openChemDraftPayload(boxed)).y, 2);
  });

  it.each([["stated only by its text", ""], ["stated by NumHydrogens", ' NumHydrogens="1"']])("keeps a ring hydrogen %s when that nitrogen is edited", (_name, stated) => {
    const source = methylimidazole().replace('id="10" p="40 60" Element="7"', `id="10" p="40 60" Element="7"${stated}`);
    const ring = (molecule: MoleculeObject) => molecule.atoms.filter(atom => atom.element === "N");
    for (const steps of [[true, false], [false, true]]) {
      const { root, reopened } = save(open(source, molecule => steps.forEach(first => {
        if (first) ring(molecule)[0]!.isotope = 15; else move(molecule.atoms, quarterTurn);
      })), format);
      const labeled = all(root, "n").find(node => node.attrs.Isotope === "15")!;
      expect(labelOf(labeled)).toBeUndefined();
      expect(labeled.attrs.NumHydrogens).toBe("1");
      expect(ring(moleculeOf(reopened)).map(atom => [atom.isotope, atom.hydrogenCount])).toEqual([[15, 1], [undefined, undefined]]);
      expect(texts(root)).toContain("N");
    }
  });

  const ring = (first: string, second: string, edit: (molecule: MoleculeObject) => void) => {
    const { root } = save(open(methylimidazole(first, second).replace('id="10" p="40 60"', `id="10" p="40 60"${first.startsWith("15") ? ' Isotope="15"' : ""}`)
      .replace('id="12" p="85 55"', `id="12" p="85 55"${second.startsWith("15") ? ' Isotope="15"' : ""}`), edit), format);
    return all(root, "n").filter(node => node.attrs.Element === "7").map(node => [node.attrs.p, node.attrs.NumHydrogens]);
  };
  const nitrogens = (molecule: MoleculeObject) => molecule.atoms.filter(atom => atom.element === "N");

  it.each<[string, string, string, (string | undefined)[][]]>([
    ["1 where it said 15NH", "N", "15NH", [["40 60", undefined], ["85 55", "1"]]],
    ["0 where it said 15N", "15N", "NH", [["40 60", "0"], ["85 55", undefined]]]
  ])("writes the hydrogen count the text of a ring nitrogen stated once Clear Isotope takes that text: %s", (_name, first, second, expected) => {
    expect(ring(first, second, molecule => molecule.atoms.forEach(atom => { delete atom.isotope; }))).toEqual(expected);
  });

  it("does not hold on to a stated ring hydrogen when more than the isotope changed, nor read one from a carbon's bare C", () => {
    expect(ring("N", "NH", molecule => { nitrogens(molecule)[1]!.formalCharge = -1; })[1]).toEqual(["85 55", "0"]);
    expect(ring("N", "15NH", molecule => {
      const nitrogen = nitrogens(molecule)[1]!;
      delete nitrogen.isotope;
      molecule.atoms.push({ ...molecule.atoms[0]!, id: "methyl", x: 150, y: 60 });
      molecule.bonds.push({ id: "methyl_bond", fromAtomId: nitrogen.id, toAtomId: "methyl", order: "single" });
    })[1]).toEqual(["85 55", "0"]);
    const source = methylimidazole().replace('<n id="13" p="75 85"/>', `<n id="13" p="75 85"><t id="24" p="71 88"><s ${font}>C</s></t></n>`);
    const { root } = save(open(source, molecule => { molecule.atoms.find(atom => atom.x === 100 && Math.abs(atom.y - 340 / 3) < 0.01)!.isotope = 13; }), format);
    expect(all(root, "n").find(node => node.attrs.Isotope === "13")!.attrs.NumHydrogens).toBe("1");
  });

  it("leaves out a GenericNickname that has no text beside it once its atom is edited", () => {
    const source = amine("1", "G", "", 'GenericNickname="NH"').replace(/<t id="11".*?<\/t>/, "");
    expect(element(save(open(source), format).root, "7").attrs.GenericNickname).toBe("NH");
    const { root } = save(open(source, molecule => { molecule.atoms[1]!.isotope = 15; }), format);
    expect(element(root, "7").attrs).toMatchObject({ Isotope: "15" });
    expect(element(root, "7").attrs.GenericNickname).toBeUndefined();
  });

  it("drops the shown (R) and the order of a center's bonds with its AS, and nothing else", () => {
    const source = page(`<n id="3" p="40 60"/><b id="4" B="3" E="5"/><n id="5" p="60 60" NodeType="Nickname"><t id="6" p="56 63"><s ${font}>G</s></t>
      <fragment id="7"><n id="8" p="60 60" AS="R" Geometry="Tetrahedral" BondOrdering="15 13 0 14">${tag(20, 60, 50, "stereo", "(R)")}${tag(22, 66, 50)}</n><n id="9" p="60 40" Element="8"/><n id="10" p="80 70"/>
       <n id="12" p="40 60" NodeType="ExternalConnectionPoint"/><b id="13" B="8" E="9" Display="WedgeBegin"/><b id="14" B="8" E="10"/><b id="15" B="12" E="8"/></fragment></n>`);
    const center = (root: CdxElement) => all(root, "n").find(node => node.attrs.Geometry)!;
    const kept = save(open(source), format).root;
    expect(all(center(kept), "t").map(textOf)).toEqual(["(R)", "1"]);
    // First the connection point's bond, which stands for the outer one, then the oxygen, the hydrogen and the carbon.
    expect(ends(kept, center(kept))).toEqual(["point", "60 40", "0", "80 70"]);
    const redrawn = save(open(source, molecule => {
      molecule.bonds.find(bond => bond.display)!.display!.bondStyle = "hashed";
      delete molecule.chemistry;
    }), format).root;
    expect(all(center(redrawn), "t").map(textOf)).toEqual(["1"]);
    expect([center(redrawn).attrs.AS, center(redrawn).attrs.BondOrdering]).toEqual([undefined, undefined]);
  });
});

/** The far end of each bond a node's BondOrdering names: its place, "point" for a connection point, or "0" as written. */
const ends = (root: CdxElement, node: CdxElement): string[] | undefined => node.attrs.BondOrdering?.split(" ").map(id => {
  if (id === "0") return id;
  const body = all(root, "fragment").find(fragment => fragment.kids.includes(node))!;
  const bond = body.kids.find(kid => kid.name === "b" && kid.attrs.id === id && [kid.attrs.B, kid.attrs.E].includes(node.attrs.id));
  const far = body.kids.find(kid => kid.name === "n" && kid !== node && [bond?.attrs.B, bond?.attrs.E].includes(kid.attrs.id));
  return far === undefined ? "nothing" : far.attrs.NodeType === "ExternalConnectionPoint" ? "point" : far.attrs.p!;
});
/** An amide written in the chain; which end meets which neighbor is said by BondOrdering and ConnectionOrder alone. */
const amideNode = (order: string, inner = "22 25 27") => `<n id="5" p="60 60" NodeType="Fragment" BondOrdering="${order}"><t id="6" p="56 63" LabelJustification="Left"><s ${font}>CONH</s></t>
  <fragment id="7" ConnectionOrder="26 28"><n id="20" p="60 60" BondOrdering="${inner}"/><n id="21" p="60 40" Element="8"/><n id="24" p="80 70" Element="7"/><b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="24"/>
   <n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/><n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="24"/></fragment></n>`;
const chain = (node: string) => page(`<n id="3" p="40 70"/>${node}<n id="8" p="100 60"/><n id="9" p="120 70" Element="17"/><b id="4" B="3" E="5"/><b id="10" B="5" E="8"/><b id="11" B="8" E="9"/>`);
const amideOf = (root: CdxElement) => all(root, "n").find(node => labelOf(node) && textOf(labelOf(node)!) === "CONH")!;

describe.each(formats)("ids that a kept node names, %s", format => {
  const notWritten = (warnings: { code: string; message: string }[]) => warnings.filter(warning => /BondOrdering/.test(warning.message)).length;

  it.each([["4 10", ["40 70", "100 60"]], ["10 4", ["100 60", "40 70"]]])("writes an untouched in-chain group's BondOrdering %s in the source's order", (order, expected) => {
    const { root, reopened, warnings } = save(open(chain(amideNode(order))), format);
    expect(ends(root, amideOf(root))).toEqual(expected);
    // The hidden atom's order names bonds of the hidden body.
    const hidden = all(amideOf(root), "n").find(node => node !== amideOf(root) && node.attrs.BondOrdering)!;
    expect(ends(root, hidden)).toEqual(["60 40", "80 70", "point"]);
    expect(notWritten(warnings)).toBe(0);
    const again = save(reopened.document!, format).root;
    expect(ends(again, amideOf(again))).toEqual(expected);
  });

  it("keeps the order through a turn and a mirror, which change no bond", () => {
    for (const place of [turn(37), ({ x, y }: Point) => ({ x: 300 - x, y })]) {
      const document = open(chain(amideNode("10 4")), molecule => move(molecule.atoms, place));
      const { root } = save(document, format), [left, , right] = moleculeOf({ document }).atoms;
      const found = ends(root, amideOf(root))!.map(xy);
      [right!, left!].forEach((atom, index) => { expect(found[index]![0]).toBeCloseTo(atom.x * 0.75, 2); expect(found[index]![1]).toBeCloseTo(atom.y * 0.75, 2); });
    }
  });

  type Bond = MoleculeObject["bonds"][number];
  /** The group's two neighbors are atoms 0 and 2, on its bonds 0 and 1. */
  const without = (molecule: MoleculeObject, ...neighbors: number[]) => {
    const gone = neighbors.map(index => molecule.atoms[index]!.id);
    molecule.atoms = molecule.atoms.filter(atom => !gone.includes(atom.id));
    molecule.bonds = molecule.bonds.filter(bond => !gone.includes(bond.fromAtomId) && !gone.includes(bond.toAtomId));
  };
  const drawn = (molecule: MoleculeObject, x: number) => {
    const group = molecule.atoms.find(atom => atom.labelLiteral)!;
    molecule.atoms.push({ id: `new_${x}`, element: "C", formalCharge: 0, x, y: 120 });
    molecule.bonds.push({ id: `new_bond_${x}`, fromAtomId: group.id, toAtomId: `new_${x}`, order: "single" });
  };
  it.each<[string, (molecule: MoleculeObject) => void, string[] | undefined, number]>([
    ["the first neighbor is deleted", molecule => without(molecule, 0), ["0", "100 60"], 0],
    ["the second neighbor is deleted", molecule => without(molecule, 2), ["40 70", "0"], 0],
    ["a new bond is drawn where the first was deleted", molecule => { without(molecule, 0); drawn(molecule, 40); }, ["30 90", "100 60"], 0],
    ["a new bond is drawn where the second was deleted", molecule => { without(molecule, 2); drawn(molecule, 160); }, ["40 70", "120 90"], 0],
    ["one bond was drawn again", molecule => { molecule.bonds[1]!.id = "bond_new"; }, ["40 70", "100 60"], 0],
    ["two new bonds are drawn where one was deleted", molecule => { without(molecule, 0); drawn(molecule, 40); drawn(molecule, 160); }, ["0", "100 60"], 1],
    ["both neighbors are deleted", molecule => without(molecule, 0, 2), ["0", "0"], 0],
    ["both neighbors are deleted and one new bond is drawn", molecule => { without(molecule, 0, 2); drawn(molecule, 40); }, ["0", "0"], 1],
    // The app gives the ids of deleted bonds out again, so an id alone would turn the group around.
    ["both bonds were drawn again with each other's ids", molecule => {
      const [first, second] = molecule.bonds as [Bond, Bond];
      [first.id, second.id] = [second.id, first.id];
    }, ["0", "0"], 1]
  ])("keeps each end of the group in its own place, and guesses none, when %s", (_name, edit, expected, warned) => {
    for (const [order, places] of [["4 10", expected], ["10 4", expected && [...expected].reverse()]] as const) {
      const { root, warnings } = save(open(chain(amideNode(order)), edit), format);
      expect(ends(root, amideOf(root))).toEqual(places);
      expect(all(amideOf(root), "fragment")).toHaveLength(1);
      expect(notWritten(warnings)).toBe(warned);
    }
  });

  it("fills the end a save left free once a bond is drawn there after reopening", () => {
    const { reopened } = save(open(chain(amideNode("4 10")), molecule => without(molecule, 0)), format);
    const again = structuredClone(reopened.document!);
    drawn(moleculeOf({ document: again }), 40);
    const { root, warnings } = save(again, format);
    expect(ends(root, amideOf(root))).toEqual(["30 90", "100 60"]);
    expect(notWritten(warnings)).toBe(0);
  });

  /** A file whose ids are kept, because a scheme on its page names them. */
  const kept = (source: string) => source.replace("</page>", '<scheme id="72"><step id="73" ReactionStepReactants="2"/></scheme></page>');
  const orders = (root: CdxElement) => all(root, "n").filter(node => node.attrs.BondOrdering).map(node => ends(root, node));
  const add = (document: ChemDraftDocument, molecule: MoleculeObject, first = false) =>
    document.pages[0]!.objects[first ? "unshift" : "push"]({ ...structuredClone(molecule), id: "second_molecule" });

  it("keeps the references of two files with the same ids in their own molecules on one page", () => {
    // Bond 22 is the outer bond of one file's group and a hidden bond of the other's.
    const other = kept(chain(amideNode("22 10", "122 25 27").replace('<b id="22"', '<b id="122"')).replace('<b id="4"', '<b id="22"'));
    for (const first of [true, false]) {
      const document = open(other);
      add(document, moleculeOf({ document: open(chain(amideNode("4 10"))) }), first);
      const one = [["40 70", "100 60"], ["60 40", "80 70", "point"]];
      expect(orders(save(document, format).root)).toEqual([...one, ...one]);
    }
  });

  it("keeps the references of a duplicated molecule in each copy when an older version saved no record of its bonds", () => {
    const twice = (source: string) => {
      const document = open(kept(source), molecule => { delete molecule.compatibility!.unknown.cdxmlAbbreviationBonds; });
      add(document, moleculeOf({ document }));
      return save(document, format);
    };
    const amides = twice(chain(amideNode("4 10")));
    const one = [["40 70", "100 60"], ["60 40", "80 70", "point"]];
    expect(orders(amides.root)).toEqual([...one, ...one]);
    expect(notWritten(amides.warnings)).toBe(0);
    const center = ["60 40", "80 70", "100 60"];
    expect(orders(twice(page(`<n id="3" p="40 60"/><b id="4" B="3" E="5"/><n id="5" p="60 60" NodeType="Nickname"><t id="6" p="56 63"><s ${font}>G</s></t>
      <fragment id="7"><n id="8" p="60 60" BondOrdering="13 14 16"/><n id="9" p="60 40" Element="8"/><n id="10" p="80 70"/><n id="11" p="100 60" Element="9"/>
       <n id="12" p="40 60" NodeType="ExternalConnectionPoint"/><b id="13" B="8" E="9"/><b id="14" B="8" E="10"/><b id="16" B="8" E="11"/><b id="15" B="12" E="8"/></fragment></n>`)).root))
      .toEqual([center, center]);
  });

  it("leaves the order out where the source gives one id to two bonds, or the saved document has neither a record of its bonds nor their ids", () => {
    const doubled = chain(amideNode("4 10")).replace('<b id="11"', '<b id="10"');
    expect(amideOf(save(open(doubled), format).root).attrs.BondOrdering).toBeUndefined();
    const older = open(chain(amideNode("4 10")), molecule => { delete molecule.compatibility!.unknown.cdxmlAbbreviationBonds; });
    expect(amideOf(save(older, format).root).attrs.BondOrdering).toBeUndefined();
  });

  it("reads the order from a molecule's own ids in a native document an older version saved beside a linked charge sign", () => {
    const linked = chain(amideNode("10 4")).replace("</page>", '<graphic id="90" GraphicType="Symbol" SymbolType="Plus" BoundingBox="120 60 126 66"><represent attribute="Charge" object="9"/></graphic></page>')
      .replace('p="120 70" Element="17"', 'p="120 70" Element="7" Charge="1"');
    const older = open(linked, molecule => { delete molecule.compatibility!.unknown.cdxmlAbbreviationBonds; });
    const native = format === "CDX" ? importCdx(exportDocumentToCdx(older, { embedNativePayload: true }).bytes)
      : openChemDraftPayload(exportDocumentToCdxml(older, { embedNativePayload: true }).contents);
    expect(native.source).toBe("native-payload");
    const document = structuredClone(native.document!), { unknown } = moleculeOf({ document }).compatibility!;
    expect([unknown.cdxmlAbbreviationBonds, typeof unknown.cdxmlBondIdsByBondId]).toEqual([undefined, "object"]);
    const one = [["100 60", "40 70"], ["60 40", "80 70", "point"]];
    const single = save(document, format);
    expect(orders(single.root)).toEqual(one);
    expect(notWritten(single.warnings)).toBe(0);
    add(document, moleculeOf({ document }));
    expect(orders(save(document, format).root)).toEqual([...one, ...one]);
    // A bond the ids do not name cannot be told.
    without(moleculeOf({ document }), 0);
    const { root, warnings } = save(document, format);
    expect(orders(root)).toEqual([one[1], ...one]);
    expect(notWritten(warnings)).toBe(1);
  });

  it("leaves the order out where one connection bond would stand for two bonds that leave the outer group", () => {
    const source = page(`<n id="50" p="20 60" Element="9"/><b id="51" B="50" E="52"/><n id="52" p="60 60" NodeType="Nickname" BondOrdering="51"><t id="53" p="36 73"><s ${font}>Outer</s></t>
      <fragment id="54">${amideNode("57 10")}<n id="8" p="100 60" NodeType="Nickname"><t id="58" p="96 63"><s ${font}>Q</s></t></n><b id="10" B="5" E="8"/>
       <n id="56" p="20 60" NodeType="ExternalConnectionPoint"/><b id="57" B="56" E="5"/></fragment></n>`);
    const { root, warnings } = save(open(source, molecule => {
      const group = molecule.atoms.find(atom => atom.element === "CONH")!, inner = molecule.atoms.find(atom => atom.element === "Q")!;
      molecule.bonds = molecule.bonds.filter(bond => ![bond.fromAtomId, bond.toAtomId].includes(inner.id));
      molecule.atoms.push({ id: "new", element: "C", formalCharge: 0, x: 40, y: 120 });
      molecule.bonds.push({ id: "new_bond", fromAtomId: group.id, toAtomId: "new", order: "single" });
    }), format);
    expect(texts(root)).toContain("Outer");
    expect(wrappers(root).some(node => all(node, "n").includes(amideOf(root)))).toBe(true);
    expect(amideOf(root).attrs.BondOrdering).toBeUndefined();
    expect(warnings.filter(warning => /BondOrdering/.test(warning.message)).map(warning => warning.message)).toEqual([expect.stringMatching(/^Source atom node 5: BondOrdering.* is not written/)]);
  });

  it("names the connection point's bond inside an opened group, and the outer bond once the group is written as its atoms", () => {
    const source = page(`<n id="50" p="20 60" Element="9"/><b id="51" B="50" E="52"/><n id="52" p="60 60" NodeType="Nickname" BondOrdering="51"><t id="53" p="36 73"><s ${font}>Outer</s></t>
      <fragment id="54">${amideNode("57 10")}<n id="8" p="100 60"/><n id="9" p="120 70" Element="17"/><b id="10" B="5" E="8"/><b id="11" B="8" E="9"/>
       <n id="56" p="20 60" NodeType="ExternalConnectionPoint"/><b id="57" B="56" E="5"/></fragment></n>`);
    const { root } = save(open(source), format);
    expect(ends(root, amideOf(root))).toEqual(["point", "100 60"]);
    expect(ends(root, wrappers(root)[0]!)).toEqual(["20 60"]);
    const edited = save(open(source, molecule => { molecule.atoms.at(-1)!.element = "Br"; }), format).root;
    expect(wrappers(edited)).toHaveLength(0);
    expect(ends(edited, amideOf(edited))).toEqual(["20 60", "100 60"]);
  });

  describe("a hydrogen bond at the opened group", () => {
    const outer = (chemical: boolean, hydrogen: boolean) => page(`${chemical ? '<n id="50" p="20 60" Element="9"/><b id="51" B="50" E="52"/>' : ""}
      <n id="52" p="60 60" NodeType="Nickname"><t id="53" p="36 73"><s ${font}>Outer</s></t>
      <fragment id="54">${amideNode("57 10")}<n id="8" p="100 60"/><b id="10" B="5" E="8"/>
       <n id="56" p="20 60" NodeType="ExternalConnectionPoint"/><b id="57" B="56" E="5"/></fragment></n>
      ${hydrogen ? '<n id="60" p="60 100" Element="8"/><b id="61" B="52" E="60" Order="hydrogen"/>' : ""}`);
    const order = (chemical: boolean, hydrogen: boolean) => {
      const { root, warnings } = save(open(outer(chemical, hydrogen)), format);
      return { ends: ends(root, amideOf(root)), warned: warnings.filter(warning => /BondOrdering/.test(warning.message)).length };
    };

    it("leaves the connection point's bond standing for the bond that leaves the group", () => {
      expect(order(true, false)).toEqual({ ends: ["point", "100 60"], warned: 0 });
      expect(order(true, true)).toEqual(order(true, false));
    });

    it("is not the bond that leaves the group where no other bond does", () => {
      expect(order(false, true)).toEqual(order(false, false));
    });
  });

  it("renumbers every other reference inside a hidden body, and leaves out one that names nothing in the file", () => {
    const source = page(`<n id="3" p="40 60"/><b id="4" B="3" E="5"/><n id="5" p="60 60" NodeType="Nickname" Charge="1" AltGroupID="30"><t id="6" p="56 63"><s ${font}>G</s></t>
      <fragment id="7"><n id="8" p="60 60" Element="8" AltGroupID="99"/><n id="9" p="80 60"/><b id="13" B="8" E="9"/><n id="40" p="70 60" NodeType="MultiAttachment" Attachments="9 8"/>
       <altgroup id="30" BoundingBox="60 60 80 80"/><geometry id="41" GeometricFeature="LineFromPoints" BasisObjects="8 9"/>
       <bracketedgroup id="22" BracketedObjectIDs="9" BracketUsage="SRU" SRULabel="n"><bracketattachment id="23" GraphicID="20"><crossingbond id="24" BondID="13" InnerAtomID="9"/></bracketattachment></bracketedgroup>
       <graphic id="20" GraphicType="Bracket" BracketType="Square" BoundingBox="70 50 70 70"/><graphic id="21" GraphicType="Bracket" BracketType="Square" BoundingBox="90 70 90 50"/></fragment></n>`);
    const { root } = save(open(source), format);
    const node = all(root, "n").find(item => item.attrs.Charge === "1")!, body = node.kids.find(kid => kid.name === "fragment")!;
    const named = (value: string | undefined) => value?.split(" ").map(id => { const found = all(body, "fragment")[0]!.kids.find(kid => kid.attrs.id === id); return found?.attrs.p ?? found?.name; });
    expect(named(node.attrs.AltGroupID)).toEqual(["altgroup"]);
    expect(element(body, "8").attrs.AltGroupID).toBeUndefined();
    expect(named(all(body, "n").find(item => item.attrs.NodeType === "MultiAttachment")!.attrs.Attachments)).toEqual(["80 60", "60 60"]);
    expect(named(all(body, "geometry")[0]!.attrs.BasisObjects)).toEqual(["60 60", "80 60"]);
    expect(named(all(body, "bracketedgroup")[0]!.attrs.BracketedObjectIDs)).toEqual(["80 60"]);
    expect(named(all(body, "crossingbond")[0]!.attrs.BondID)).toEqual(["b"]);
    expect(named(all(body, "crossingbond")[0]!.attrs.InnerAtomID)).toEqual(["80 60"]);
    // The brackets themselves are objects of the page.
    expect(all(root, "graphic").map(graphic => graphic.attrs.id)).toContain(all(body, "bracketattachment")[0]!.attrs.GraphicID);
  });

  it("knows every attribute of the CDX table that names objects by id", () => {
    // Two lists of the kind "ids" hold numbers, and a reaction step is never inside a node.
    const names = PROPS.filter(([, name, kind, , reference]) => (reference || ["ids", "attachments"].includes(kind)) &&
      !["ChemicalPropertyType", "SplitterPositions"].includes(name) && !name.startsWith("ReactionStep")).map(([, name]) => name);
    expect(names).toHaveLength(15);
    for (const name of names) {
      const source = page(`<n id="3" p="60 60" NodeType="Nickname" Charge="1"><t id="4" p="56 63"><s ${font}>G</s></t>
        <fragment id="50"><n id="80" p="60 60" Element="8"/><geometry id="41" ${name}="80"/></fragment></n>`);
      const { root } = save(open(source), format);
      expect([name, all(root, "geometry")[0]!.attrs[name]]).toEqual([name, element(root, "8").attrs.id]);
      expect(element(root, "8").attrs.id).not.toBe("80");
    }
  });

  it("points an opened group's other objects at its live atoms and at the group inside it", () => {
    const line = (id: number, names: string) => `<geometry id="${id}" GeometricFeature="LineFromPoints" BasisObjects="${names}"/>`;
    const { root } = save(open(page(`<n id="50" p="20 40"/><b id="51" B="50" E="52"/><n id="52" p="40 40" NodeType="Nickname"><t id="53" p="36 43"><s ${font}>Outer</s></t>
      <fragment id="54">${methoxy().replace("<embeddedobject", `${line(41, "9 8")}<embeddedobject`)}${line(42, "5 3")}
       <n id="55" p="20 40" NodeType="ExternalConnectionPoint"/><b id="56" B="55" E="3"/></fragment></n>`)), format);
    expect(wrappers(root)).toHaveLength(2);
    const named = all(root, "geometry").map(({ attrs }) => attrs.BasisObjects?.split(" ").map(id => all(root, "n").find(node => node.attrs.id === id)));
    expect(named.map(nodes => nodes?.map(node => node?.attrs.p)).sort()).toEqual([["60 40", "40 40"], ["80 40", "60 40"]]);
    expect(named.flat().filter(node => node?.attrs.NodeType === "Nickname").map(node => textOf(labelOf(node!)!))).toEqual(["OMe"]);
  });
});

/** An ammonium group that stays unopened because of its charge, on carbon 3. */
const ammonium = page(`<n id="3" p="40 60"/><b id="4" B="3" E="5"/><n id="5" p="60 60" NodeType="Nickname" Charge="1"><t id="6" p="56 63" LabelJustification="Left"><s ${font}>NMe3+</s></t>
  <fragment id="7"><n id="8" p="60 60" Element="7" Charge="1"/><n id="9" p="80 60"/><n id="10" p="60 40"/><n id="11" p="60 80"/><b id="13" B="8" E="9"/><b id="14" B="8" E="10"/><b id="15" B="8" E="11"/>
   <n id="12" p="40 60" NodeType="ExternalConnectionPoint"/><b id="16" B="12" E="8"/></fragment></n>`);
const sulfonyl = chain(amideNode("4 10").replace("CONH", "SO2"));

describe.each(formats)("the hidden structure of a relabeled group, %s", format => {
  const relabel = (source: string, element: string, literal = true) => save(open(source, molecule => {
    const atom = molecule.atoms.find(item => item.labelLiteral)!;
    atom.element = element;
    if (!literal) delete atom.labelLiteral;
  }), format);
  const reported = (warnings: { code: string }[]) => warnings.filter(warning => warning.code === "cdxml.abbreviation_expansion_not_written").length;

  it.each<[string, string, string, boolean]>([
    ["NMe3+", "Br", ammonium, true], ["NMe3+", "Br, an element", ammonium, false], ["NMe3+", "NEt3+", ammonium, true], ["NMe3+", "Foo", ammonium, true],
    ["SO2 in a chain", "CO", sulfonyl, true], ["SO2 in a chain", "O2C", sulfonyl, true]
  ])("goes, with a warning, when %s becomes %s", (_old, name, source, literal) => {
    const label = name.replace(", an element", "");
    const { root, reopened, warnings } = relabel(source, label, literal);
    expect(all(root, "fragment")).toHaveLength(1);
    expect(reported(warnings)).toBe(1);
    expect(moleculeOf(reopened).atoms.map(atom => atom.element)).toContain(label);
    expect(moleculeOf(reopened).atoms).toHaveLength(moleculeOf(openChemDraftPayload(source)).atoms.length);
  });

  /** The atom a saved node is, by the file format's rule: a number names the atom, a label kind without one is an unknown group. */
  const atomOf = ({ attrs }: CdxElement) => /^\d+$/.test(attrs.Element ?? "") ? Number(attrs.Element)
    : ["Nickname", "Fragment", "GenericNickname"].includes(attrs.NodeType!) ? "unknown group" : attrs.Element ?? 6;
  const groupNode = (root: CdxElement) => all(root, "n").find(node => node.attrs.p === "60 60")!;
  const groupAtom = (opened: { document?: ChemDraftDocument }) => moleculeOf(opened).atoms.find(atom => atom.x === 80 && atom.y === 80)!;
  const amide = chain(amideNode("4 10"));

  it.each<[string, string, string, number, number]>([
    ["NMe3+", "Br", ammonium, 35, 1], ["NMe3+", "O", ammonium, 8, 1], ["NMe3+", "N", ammonium, 7, 1], ["NMe3+", "C", ammonium, 6, 1],
    ["SO2 in a chain", "S", sulfonyl, 16, 0], ["SO2 in a chain", "O", sulfonyl, 8, 0], ["CONH in a chain", "O", amide, 8, 0],
    // Without a bond this symbol is the element, not propyl.
    ["a free NMe4+", "Pr", ammonium.replace('<b id="4" B="3" E="5"/>', ""), 59, 1]
  ])("goes when %s is typed over with %s, which is saved as that element", (_old, symbol, source, number, charge) => {
    const { root, reopened, warnings } = relabel(source, symbol);
    const node = groupNode(root), label = labelOf(node)!;
    expect(atomOf(node)).toBe(number);
    expect(textOf(label)).toBe(symbol);
    expect(all(label, "s").map(run => run.attrs)).toMatchObject([{ font: "3", size: "10", face: "96" }]);
    expect(Number(node.attrs.Charge ?? 0)).toBe(charge);
    expect(node.attrs.Isotope).toBeUndefined();
    expect(all(root, "fragment")).toHaveLength(1);
    expect(reported(warnings)).toBe(1);
    expect(groupAtom(reopened)).toMatchObject({ element: symbol, labelLiteral: true, formalCharge: charge });
    expect(groupAtom(reopened).isotope).toBeUndefined();
  });

  it.each(["Ph", "CO", "NEt3", "Foo", "OH", "Ac", "Pr"])("goes without an element number when NMe3+ becomes %s, which is no element there", label => {
    const { root, reopened } = relabel(ammonium, label);
    const node = groupNode(root);
    expect([atomOf(node), node.attrs.Element, node.attrs.NodeType, node.attrs.Charge]).toEqual(["unknown group", undefined, "Nickname", "1"]);
    expect(textOf(labelOf(node)!)).toBe(label);
    expect(groupAtom(reopened)).toMatchObject({ element: label, labelLiteral: true, formalCharge: 1 });
  });

  it.each<[string, Partial<MoleculeAtom>, number, string, string | undefined]>([
    ["no charge", { element: "Br", formalCharge: 0 }, 35, "0", undefined],
    ["a charge of its own", { element: "O", formalCharge: -1 }, 8, "-1", undefined],
    ["an isotope", { element: "N", isotope: 15 }, 7, "1", "15"],
    ["deuterium", { element: "D" }, 1, "1", "2"]
  ])("is replaced by the element with the charge and isotope of the new atom: %s", (_name, atom, number, charge, isotope) => {
    const { root, reopened } = save(open(ammonium, molecule => { Object.assign(molecule.atoms.find(item => item.labelLiteral)!, atom); }), format);
    const node = groupNode(root);
    expect([atomOf(node), node.attrs.Charge ?? "0", node.attrs.Isotope]).toEqual([number, charge, isotope]);
    expect(groupAtom(reopened)).toMatchObject({ formalCharge: 1, ...atom });
  });

  it("leaves a group whose own label looks like an element an unknown group", () => {
    // "F" may stand for phenylalanine; only a label the user changed names an atom.
    const { root } = save(open(ammonium.replace("NMe3+", "F"), molecule => { molecule.atoms.find(item => item.labelLiteral)!.formalCharge = 0; }), format);
    expect(all(root, "fragment")).toHaveLength(1);
    expect([atomOf(groupNode(root)), textOf(labelOf(groupNode(root))!)]).toEqual(["unknown group", "F"]);
  });

  it.each(["NMe3", "Me3N", "Me3N+", "NMe3\u207A"])("stays when NMe3+ is only spelled %s", label => {
    const { root, warnings } = relabel(ammonium, label);
    expect(texts(root)).toEqual([label]);
    expect(all(root, "fragment")).toHaveLength(2);
    expect(reported(warnings)).toBe(0);
  });

  it.each<[string, string, string, Partial<MoleculeAtom>, Partial<MoleculeAtom>]>([
    ["isotope", "13CH2", 'Isotope="13" NumHydrogens="2"', { element: "C" }, { isotope: 13 }],
    ["charge", "NH2+", 'Element="7" Charge="1" NumHydrogens="2"', { element: "N", formalCharge: 0 }, { formalCharge: 1 }]
  ])("goes when its one atom has another %s than the new atom, and stays with the same one", (_name, label, hidden, atom, same) => {
    const source = chain(`<n id="5" p="60 60" NodeType="Fragment"${label.endsWith("+") ? ' Charge="1"' : ""}><t id="6" p="56 63"><s ${font}>${label}</s></t>
      <fragment id="7" ConnectionOrder="26 28"><n id="20" p="60 60" ${hidden}/><n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/>
       <n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="20"/></fragment></n>`);
    const change = (edit: Partial<MoleculeAtom>) => save(open(source, molecule => {
      const group = molecule.atoms.find(item => item.labelLiteral)!;
      delete group.labelLiteral;
      Object.assign(group, edit);
    }), format);
    const plain = change(atom), kept = change({ ...atom, ...same });
    expect(all(plain.root, "fragment")).toHaveLength(1);
    expect(all(plain.root, "n").filter(node => node.attrs.Isotope || (node.attrs.Charge ?? "0") !== "0")).toEqual([]);
    expect(reported(plain.warnings)).toBe(1);
    expect(all(kept.root, "fragment")).toHaveLength(2);
    expect(reported(kept.warnings)).toBe(0);
  });

  it("stays when only the charge changes", () => {
    const { root } = save(open(ammonium, molecule => { molecule.atoms.find(item => item.labelLiteral)!.formalCharge = 2; }), format);
    expect(all(root, "fragment")).toHaveLength(2);
  });
});

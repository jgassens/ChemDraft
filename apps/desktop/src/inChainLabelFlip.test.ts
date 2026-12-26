// A group inside a chain, opened from a CDXML file ("CONH" between two bonds), reads with each end at its own bond after
// every edit the app makes; nothing that is saved changes, and a second flip gives the first picture back.

import { afterEach, describe, expect, it } from "vitest";
import { exportDocumentToCdx, exportDocumentToCdxml, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { deserializeDocument, serializeDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToSvg } from "@chemdraft/export-engine";
import { STORED_MODEL_HIT_SCREEN_PX, withNativeLabelBondSides } from "@chemdraft/document-workflow-core";
import { atomLabelAtPoint, atomLabelRunAdvance, atomLabelRunClipShapes, nativeAtomLabelHydrogensHitBoxes, nativeAtomLabelPressBoxes, planMoleculeAtomLabels, planPageSvgRender } from "@chemdraft/layout-engine";
import { elementFragments } from "@chemdraft/layout-engine/testing";
import { inChainGroupFile, inChainGroupFiles } from "../../../packages/cdx-compat/src/labelEnds.testkit";
import {
  applyFreeformSingleBondToolAtPoint, applyNativeAtomElementTarget, applyNativeAtomLabelDraft, applyNativeMoleculeDeleteTarget, applySingleBondToolAtNativeAtom,
  copyAsMergedMolecule, copyAsSmiles, createSelectionClipboardPayload, duplicateSelectedDocumentObjects, finishNativeAtomLabelEdit, flipSelectedDocumentObjects,
  insertNativeSingleBondMolecule, nativeLabelPressTarget, normalizeCommittedDocument, parseSelectionClipboardPayload, pasteSelectionClipboardPayload, rotateSelectedDocumentObjects90,
  selectDocumentObjects, serializeSelectionClipboardPayload
} from "./documentWorkflow";
import { createAtomLabelDraftRollback, recordAtomLabelDraftRollback, restoreAtomLabelDraft, type AtomLabelDraftState } from "./atomLabelDraft";

// Lets the test runner answer between the tests.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

type Point = { x: number; y: number };
const moleculesOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const moleculeOf = (document: ChemDraftDocument, index = 0) => moleculesOf(document)[index]!;
const selected = (document: ChemDraftDocument, id = moleculeOf(document).id) => selectDocumentObjects(document, document.pages[0]!.id, [id]);
const open = (label: string) => normalizeCommittedDocument(openChemDraftPayload(inChainGroupFiles[label]!).document!, { preserveElectronMarks: true });
const groupOf = (molecule: MoleculeObject): MoleculeAtom => molecule.atoms.find((atom) => atom.labelLiteral)!;
const flip = (document: ChemDraftDocument, axis: "horizontal" | "vertical" = "horizontal") =>
  normalizeCommittedDocument(flipSelectedDocumentObjects(selected(document), axis));
const turn = (document: ChemDraftDocument, times = 1): ChemDraftDocument =>
  times === 0 ? document : turn(normalizeCommittedDocument(rotateSelectedDocumentObjects90(selected(document))), times - 1);
const svg = (document: ChemDraftDocument): string => {
  const { contents } = exportDocumentToSvg(document);
  expect(contents).toContain("data-atom-label");
  return contents;
};
const target = (document: ChemDraftDocument, atomId: string, molecule = moleculeOf(document)) =>
  ({ kind: "atom" as const, objectId: molecule.id, atomId, distanceToPointer: 0 });
const atomNamed = (molecule: MoleculeObject, element: string) => molecule.atoms.find((atom) => atom.element === element)!;
/** The group's lines as drawn, top to bottom. */
function drawn(molecule: MoleculeObject): string[] {
  const plan = planMoleculeAtomLabels(molecule).find(({ atom }) => atom.id === groupOf(molecule).id)!;
  const upper = plan.labelAnchor?.stacked?.upper;
  return upper === undefined ? [plan.label] : [plan.label.slice(0, upper), plan.label.slice(upper)];
}
const withoutRecord = (document: ChemDraftDocument): ChemDraftDocument => {
  const copy = structuredClone(document);
  for (const molecule of moleculesOf(copy)) for (const atom of molecule.atoms) delete atom.labelEnds;
  return copy;
};
const remove = (document: ChemDraftDocument, element: string) =>
  normalizeCommittedDocument(applyNativeMoleculeDeleteTarget(document, target(document, atomNamed(moleculeOf(document), element).id)));
/** A bond drawn from the group to a new atom at `dx`, `dy` from it. */
const draw = (document: ChemDraftDocument, dx: number, dy: number) => {
  const molecule = moleculeOf(document), group = groupOf(molecule);
  return normalizeCommittedDocument(applyFreeformSingleBondToolAtPoint(document, molecule.id, group.id, { x: group.x + dx, y: group.y + dy }, { forceCustomLength: true }));
};

const poses: readonly [string, (document: ChemDraftDocument) => ChemDraftDocument][] = [
  ["as opened", (document) => document], ["flipped left to right", (document) => flip(document)], ["flipped top to bottom", (document) => flip(document, "vertical")],
  ["turned 90", (document) => turn(document)], ["turned 180", (document) => turn(document, 2)], ["turned 270", (document) => turn(document, 3)]
];
const turned: Readonly<Record<string, string>> = {
  CONH: "HNOC", NHCO: "OCHN", COO: "OOC", CO2: "O2C", OCO: "OCO", SO2NH: "HNO2S", CONMe: "MeNOC", HNOC: "CONH", OCHN: "NHCO", CH2CONH: "HNOCH2C", NHCOCH2NH: "HNH2COCHN"
};

describe("an opened in-chain group", () => {
  it.each(Object.keys(turned))("%s reads from its bonds after a flip and a half turn, and two flips give the first picture back", (label) => {
    const document = open(label);
    expect(drawn(moleculeOf(document))).toEqual([label]);
    expect(svg(document)).toBe(svg(withoutRecord(document)));
    expect(drawn(moleculeOf(flip(document)))).toEqual([turned[label]]);
    expect(drawn(moleculeOf(turn(document, 2)))).toEqual([turned[label]]);
    expect(svg(flip(flip(document)))).toBe(svg(document));
    expect(svg(flip(flip(document, "vertical"), "vertical"))).toBe(svg(document));
  });

  it("stands on two lines, in the order of its bonds, when the chain runs up and down", () => {
    const document = open("CONH");
    // Turned clockwise F, at the CO, is above; turned the other way the NH is on top, and each line is turned to its bond.
    expect(drawn(moleculeOf(turn(document)))).toEqual(["CO", "NH"]);
    expect(drawn(moleculeOf(turn(document, 3)))).toEqual(["HN", "OC"]);
  });

  it.each(Object.keys(turned))("%s: no pose changes what is saved, copied or counted", async (label) => {
    for (const [name, pose] of poses) {
      const document = pose(open(label)), plain = withoutRecord(document), options = { embedNativePayload: false };
      expect(groupOf(moleculeOf(document)).labelEnds, name).toBeDefined();
      expect(exportDocumentToCdxml(document, options).contents, name).toBe(exportDocumentToCdxml(plain, options).contents);
      expect(exportDocumentToCdx(document, options).bytes, name).toEqual(exportDocumentToCdx(plain, options).bytes);
      const smiles = await copyAsSmiles(selected(document));
      expect(smiles, name).toBeTruthy();
      expect(smiles, name).toBe(await copyAsSmiles(selected(plain)));
      const [molecule, before] = [moleculeOf(document), moleculeOf(open(label))];
      expect(groupOf(molecule).element, name).toBe(label);
      expect([molecule.structure, molecule.chemistry?.formula], name).toEqual([before.structure, before.chemistry?.formula]);
    }
  });

  it("stands on its atom when stacked, wherever the file drew its text; turned on one line it stands in the mirror of its stored room; as opened again it is as before", () => {
    const document = normalizeCommittedDocument(openChemDraftPayload(inChainGroupFiles.CONH!.replace('p="172.1 203.6"', 'p="162 203.6"')).document!, { preserveElectronMarks: true });
    const planOf = (current: ChemDraftDocument) => planMoleculeAtomLabels(moleculeOf(current)).find(({ atom }) => atom.labelLiteral)!;
    const { labelOffset } = groupOf(moleculeOf(document));
    expect(labelOffset!.x).toBeLessThan(-13);
    for (const [name, pose] of poses) {
      const current = pose(document), group = groupOf(moleculeOf(current)), plan = planOf(current), asStored = name === "as opened" || name === "flipped top to bottom";
      expect(group.labelOffset, name).toEqual(labelOffset);
      // Changed with the mirror rule: a turned label on one line reads the file's text position into its layout (its room is the
      // mirror of the stored one), so its layout is laid out from the atom and its press box moves with it; only a label on two
      // lines ignores the position. The anchor is the atom's own in both.
      expect(plan.anchorOffset, name).toEqual(asStored ? labelOffset : { x: 0, y: 0 });
      // A press on the label as drawn, and none beside it.
      const boxes = nativeAtomLabelPressBoxes(moleculeOf(current));
      const box = plan.layout.bounds, middle = { x: plan.anchor.x + box.x + box.width / 2, y: plan.anchor.y + box.y + box.height * 0.3 };
      expect(atomLabelAtPoint(boxes, middle), name).toMatchObject({ atomId: group.id });
      if (!asStored) expect(atomLabelAtPoint(boxes, { x: plan.anchor.x + box.x - 8, y: middle.y }), name).toBeUndefined();
    }
    expect(svg(flip(flip(document)))).toBe(svg(document));
  });

  // The third molecule of a hand-made file: a CHMeCH2 between an F and a Cl, its text drawn 21 to the left of its atom. The first
  // run of its turned text used to stand on the atom, so the last C's bond ended at the first letter.
  const chmeCh2 = `<?xml version="1.0"?><CDXML BondLength="30" LabelFont="3" LabelSize="10"><fonttable><font id="3" charset="iso-8859-1" name="Arial"/></fonttable><page id="1" BoundingBox="0 0 540 720"><fragment id="144"><n id="146" p="174.00 315.00" Element="9"/><n id="147" p="252.00 300.00" Element="17"/><n id="145" p="200.00 300.00" NodeType="Fragment" BondOrdering="148 149"><t p="179.00 303.60"><s font="3" size="10" face="96">CHMeCH2</s></t><fragment id="159"><n id="150" p="200.00 300.00"/><n id="151" p="200.00 270.00"/><n id="152" p="226.00 315.00"/><b id="153" B="150" E="151" Display="WedgeBegin"/><b id="154" B="150" E="152"/><n id="155" p="174.00 315.00" NodeType="ExternalConnectionPoint"/><b id="156" B="150" E="155"/><n id="157" p="252.00 300.00" NodeType="ExternalConnectionPoint"/><b id="158" B="152" E="157"/></fragment></n><b id="148" B="146" E="145"/><b id="149" B="145" E="147"/></fragment></page></CDXML>`;
  const openChmeCh2 = () => normalizeCommittedDocument(openChemDraftPayload(chmeCh2).document!, { preserveElectronMarks: true });

  it("a CHMeCH2 with its text off its atom is turned by a flip, and flipped twice is the first picture byte for byte", () => {
    const document = openChmeCh2();
    expect(groupOf(moleculeOf(document)).labelEnds).toBeDefined();
    expect(groupOf(moleculeOf(document)).labelOffset).toBeDefined();
    expect(drawn(moleculeOf(document))).toEqual(["CHMeCH2"]);
    const once = flip(document);
    expect(drawn(moleculeOf(once))).toEqual(["H2CMeHC"]);
    expect(svg(once)).not.toBe(svg(document));
    expect(svg(flip(once))).toBe(svg(document));
    expect(drawn(moleculeOf(flip(once)))).toEqual(["CHMeCH2"]);
  });

  // A CN with both ends in the chain and its triple bond inside: its stored label stands with the C on the atom.
  const cn = inChainGroupFile("CN", '<n id="20" p="176 200"/><n id="24" p="190 200" Element="7"/><b id="25" B="20" E="24" Order="3"/>', "20", "24");
  const openCn = () => normalizeCommittedDocument(openChemDraftPayload(cn).document!, { preserveElectronMarks: true });

  /** The ink of each letter of the group as drawn, its charge left out, measured from the group's atom. */
  function letters(document: ChemDraftDocument): { x: number; y: number; width: number; height: number }[] {
    const molecule = moleculeOf(document), group = groupOf(molecule);
    const plan = planMoleculeAtomLabels(molecule).find(({ atom }) => atom.id === group.id)!;
    return atomLabelRunClipShapes(plan.layout.runs, plan.drawingStyle)!
      .map(({ box }) => ({ ...box, x: box.x + plan.anchor.x - group.x, y: box.y + plan.anchor.y - group.y }));
  }
  const opened: readonly [string, () => ChemDraftDocument][] = [
    ...Object.keys(turned).map((label) => [label, () => open(label)] as [string, () => ChemDraftDocument]), ["CHMeCH2", openChmeCh2], ["CN", openCn]
  ];
  it.each(opened)("the letters of %s, flipped left to right or turned 180, take the mirror image of their room at the same height", (_label, openIt) => {
    const room = (document: ChemDraftDocument) => {
      const boxes = letters(document);
      return { middle: (Math.min(...boxes.map((box) => box.x)) + Math.max(...boxes.map((box) => box.x + box.width))) / 2,
        // The height a label stands at is read from its capitals: every group here has a C or an O, whose ink is the tallest.
        top: Math.min(...boxes.map((box) => box.y)) };
    };
    const document = openIt(), before = room(document);
    expect(groupOf(moleculeOf(document)).labelEnds).toBeDefined();
    for (const current of [flip(document), turn(document, 2)]) {
      const after = room(current);
      expect(Math.abs(after.middle + before.middle)).toBeLessThan(0.05);
      expect(Math.abs(after.top - before.top)).toBeLessThan(0.05);
    }
  });

  it.each([{ x: -14, y: 0 }, { x: -14, y: 12 }, { x: 10, y: -6 }])("a press on every letter of a turned label whose text is off its atom, by %o, reaches the atom", (labelOffset) => {
    const opened = openChemDraftPayload(inChainGroupFiles.CONH!).document!;
    const withOffset: ChemDraftDocument = { ...opened, pages: opened.pages.map((page) => ({ ...page, objects: page.objects.map((object) =>
      object.type !== "molecule" ? object : { ...object, atoms: object.atoms.map((atom) => atom.labelLiteral ? { ...atom, labelOffset } : atom) }) })) };
    const document = flip(normalizeCommittedDocument(withOffset, { preserveElectronMarks: true }));
    const molecule = moleculeOf(document), group = groupOf(molecule);
    const plan = planMoleculeAtomLabels(molecule).find(({ atom }) => atom.id === group.id)!;
    expect(plan.label).toBe("HNOC");
    // The middle of the ink of each letter of the label as drawn, the first and the last among them.
    const ink = plan.layout.runs.flatMap((run) => {
      const advance = atomLabelRunAdvance(run, plan.drawingStyle);
      let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
      return [...run.text].map((text) => {
        const letter = { ...run, text, x, textAnchor: "start" as const };
        x += atomLabelRunAdvance(letter, plan.drawingStyle);
        const { box } = atomLabelRunClipShapes([letter], plan.drawingStyle)![0]!;
        return { x: plan.anchor.x + box.x + box.width / 2, y: plan.anchor.y + box.y + box.height / 2 };
      });
    });
    expect(ink).toHaveLength(4);
    // Mirrored about the atom from where the stored text's letters stand: C was at 29 px to the left of H, which was on the atom.
    expect(ink[3]!.x - ink[0]!.x).toBeGreaterThan(25);
    for (const [index, middle] of ink.entries()) {
      expect(nativeLabelPressTarget(document.pages[0]!, middle, undefined, STORED_MODEL_HIT_SCREEN_PX), `letter ${index}`).toMatchObject({ kind: "atom", atomId: group.id });
      expect(atomLabelAtPoint(nativeAtomLabelPressBoxes(molecule), middle), `letter ${index}`).toMatchObject({ atomId: group.id });
    }
  });

  it("shows its own charge and count in every pose, and saves them as before", () => {
    for (const label of ["CONH", "SO2NH", "CO2"]) for (const [formalCharge, charge] of [[1, "+"], [-1, "-"], [2, "2+"]] as const) {
      const opened = open(label);
      groupOf(moleculeOf(opened)).formalCharge = formalCharge;
      for (const [name, pose] of poses) {
        const document = pose(opened), message = `${label} ${charge} ${name}`;
        const { runs } = planMoleculeAtomLabels(moleculeOf(document)).find(({ atom }) => atom.labelLiteral)!.layout;
        expect(runs.at(-1), message).toMatchObject({ text: charge, script: "superscript" });
        expect(runs.filter((run) => run.script === "subscript").map((run) => run.text), message).toEqual(label === "SO2NH" || (label === "CO2" && !/turned (90|270)/.test(name)) ? ["2"] : []);
        const options = { embedNativePayload: false };
        expect(exportDocumentToCdxml(document, options).contents, message).toBe(exportDocumentToCdxml(withoutRecord(document), options).contents);
      }
    }
  });

  it("copies no atom without a record when a commit looks at the records", () => {
    let copied = 0;
    const molecule = moleculeOf(withoutRecord(open("CONH")));
    const watched = { ...molecule, atoms: molecule.atoms.map((atom) => new Proxy(atom, { ownKeys: (of) => { copied++; return Reflect.ownKeys(of); } })) };
    expect(withNativeLabelBondSides(watched)).toBe(watched);
    expect(copied).toBe(0);
  });

  it("keeps its record through a native save, and is drawn the same", () => {
    const document = flip(open("CONH")), again = normalizeCommittedDocument(deserializeDocument(serializeDocument(document)), { preserveElectronMarks: true });
    expect(groupOf(moleculeOf(again)).labelEnds).toEqual(groupOf(moleculeOf(document)).labelEnds);
    expect(svg(again)).toBe(svg(document));
  });
});

/** The file of a group with a "+" of its own, as the file states it. */
const chargedFile = (label: string) => inChainGroupFiles[label]!.replace('BondOrdering="60 61"', 'BondOrdering="60 61" Charge="1"');
const openFile = (file: string) => normalizeCommittedDocument(openChemDraftPayload(file).document!, { preserveElectronMarks: true });

describe("what the level bonds of an opened group with a + end at", () => {
  /** Each file with F and Cl level with the group, 33 pt (44 px) from it, and its text on the atom or by (-7.5, +7.5) px from it. */
  const openLevel = (label: string, text: "on the atom" | "off the atom") => openFile(chargedFile(label)
    .replaceAll('p="150 215"', 'p="143 200"').replaceAll('p="202 215"', 'p="209 200"')
    .replace(' p="172.1 203.6"', text === "on the atom" ? "" : ' p="166.765 209.125"'));
  /** The end of the group each character of the stored label belongs to: 0 at F, 1 at Cl, x for the O2 that is both ends' O. */
  const endsOf: Readonly<Record<string, string>> = { CONH: "0011", NHCO: "0011", COO: "001", CO2: "0xx", CH2CONH: "0000011" };

  /** What the ends of the two bonds, left and right, are nearest to: a letter of the bond's "own" end, one of the "other" end, or the "sign". */
  function nearest(document: ChemDraftDocument, label: string): string[] {
    const molecule = moleculeOf(document), group = groupOf(molecule);
    const plan = planMoleculeAtomLabels(molecule).find(({ atom }) => atom.id === group.id)!;
    const isStored = plan.label === `${label}+`;
    expect(plan.label).toBe(`${isStored ? label : turned[label]}+`);
    const ends = [...(isStored ? endsOf[label]! : [...endsOf[label]!].reverse()), "sign"];
    const characters = plan.layout.runs.flatMap((run) => {
      const advance = atomLabelRunAdvance(run, plan.drawingStyle);
      let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
      return [...run.text].map((text) => {
        const letter = { ...run, text, x, textAnchor: "start" as const };
        x += atomLabelRunAdvance(letter, plan.drawingStyle);
        const { box } = atomLabelRunClipShapes([letter], plan.drawingStyle)![0]!;
        return { ...box, x: box.x + plan.anchor.x, y: box.y + plan.anchor.y };
      });
    });
    expect(characters).toHaveLength(ends.length);
    const lines = planPageSvgRender(document.pages[0]!).fragments.flatMap(elementFragments)
      .filter(({ tag, attrs }) => tag === "line" && String(attrs.class).includes("native-bond-line"));
    expect(lines).toHaveLength(2);
    const neighbors = group.labelEnds!.map(({ atomId }, end) => ({ end: String(end), atom: molecule.atoms.find((atom) => atom.id === atomId)! }));
    return neighbors.sort((one, other) => one.atom.x - other.atom.x).map(({ end, atom }) => {
      const bond = molecule.bonds.find(({ fromAtomId, toAtomId }) => fromAtomId === atom.id || toAtomId === atom.id)!;
      const { attrs } = lines.find((line) => line.attrs["data-bond-id"] === bond.id)!;
      const fromGroup = (point: Point) => Math.hypot(point.x - group.x, point.y - group.y);
      const [point] = [{ x: Number(attrs.x1), y: Number(attrs.y1) }, { x: Number(attrs.x2), y: Number(attrs.y2) }].sort((one, other) => fromGroup(one) - fromGroup(other));
      const distances = characters.map((box) => Math.hypot(Math.max(box.x - point!.x, 0, point!.x - box.x - box.width), Math.max(box.y - point!.y, 0, point!.y - box.y - box.height)));
      const found = ends[distances.indexOf(Math.min(...distances))]!;
      return found === "sign" ? "sign" : found === "x" || found === end ? "own" : "other";
    });
  }

  // Why a bond ends at something else than its own end's letter. The sign always stands at the right end of the text.
  const justBelow = "the + stands just below the line of the bond, far enough that no rule moves it, and nearer to the bond than the letters";
  const afterCount = "no rule moves a + off a bond where the label has a count in it";
  // Not the sign's doing: the same bond of the CH2CONH without a charge ends at a letter of the other end too.
  const underLetters = "at 44 px the neighbor at the NH lies over or under the letters of so wide a label, so its bond ends among those of the CH2CO";
  const own = ["own", "own"], sign = ["own", "sign"];
  /** What the left and the right bond end at, as opened and flipped left to right; `why` for each that is not "own". */
  const table: readonly { label: string; text: "on the atom" | "off the atom"; opened: string[]; flipped: string[]; why?: string }[] = [
    { label: "CONH", text: "on the atom", opened: own, flipped: own },
    { label: "NHCO", text: "on the atom", opened: own, flipped: own },
    { label: "COO", text: "on the atom", opened: own, flipped: own },
    { label: "CO2", text: "on the atom", opened: sign, flipped: sign, why: afterCount },
    { label: "CH2CONH", text: "on the atom", opened: own, flipped: sign, why: afterCount },
    { label: "CONH", text: "off the atom", opened: sign, flipped: sign, why: justBelow },
    { label: "NHCO", text: "off the atom", opened: sign, flipped: sign, why: justBelow },
    { label: "COO", text: "off the atom", opened: sign, flipped: sign, why: justBelow },
    { label: "CO2", text: "off the atom", opened: sign, flipped: sign, why: afterCount },
    { label: "CH2CONH", text: "off the atom", opened: ["own", "other"], flipped: ["other", "sign"], why: `${afterCount}; ${underLetters}` }
  ];
  it.each(table)("$label, its text $text", ({ label, text, opened, flipped, why }) => {
    const document = openLevel(label, text), group = groupOf(moleculeOf(document));
    expect(group.formalCharge).toBe(1);
    expect(group.labelOffset?.x ?? 0).toBeCloseTo(text === "on the atom" ? 0 : -7.5, 6);
    expect(group.labelOffset?.y ?? 0).toBeCloseTo(text === "on the atom" ? 0 : 7.5, 6);
    // Exact both ways: a bond that no longer ends at the sign fails here as one that newly does.
    expect({ opened: nearest(document, label), flipped: nearest(flip(document), label) }, why).toEqual({ opened, flipped });
  });
});

describe("the + of an opened CO2", () => {
  it.each<[string, (document: ChemDraftDocument) => ChemDraftDocument, string]>([
    ["flipped left to right", (document) => flip(document), "O2C"], ["turned 180 degrees", (document) => turn(document, 2), "O2C"],
    ["flipped left to right and then turned 180 degrees", (document) => turn(flip(document), 2), "CO2"]
  ])("%s, the exported SVG shows one superscript + and no 2+, and the charge stays 1", (_name, pose, letters) => {
    const document = pose(openFile(chargedFile("CO2"))), contents = svg(document);
    expect(groupOf(moleculeOf(document)).formalCharge).toBe(1);
    // Each run of the labels as exported: a charge is marked as one, stands raised and in smaller type than the letters.
    const texts = [...contents.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)].map(([, attributes, text]) => ({
      text: text!, run: /data-atom-label-run="(\w+)"/.exec(attributes!)?.[1], y: Number(/ y="([^"]*)"/.exec(attributes!)?.[1]), small: / font-size=/.test(attributes!)
    }));
    expect(texts.filter(({ text }) => text.includes("+"))).toEqual([{ text: "+", run: "charge", y: expect.any(Number), small: true }]);
    expect(texts.find(({ text }) => text === "+")!.y).toBeLessThan(-2);
    expect(texts.filter(({ text }) => text.includes("2"))).toEqual([{ text: "2", run: "subscript", y: expect.any(Number), small: true }]);
    expect(texts.map(({ text }) => text).join("")).toContain(`${letters}+`);
  });
});

describe("copies of an in-chain group", () => {
  const flipped = flip(open("CONH"));

  it("a pasted copy of a flipped amide is drawn as it is, and turns with its own bonds", () => {
    const payload = parseSelectionClipboardPayload(serializeSelectionClipboardPayload(createSelectionClipboardPayload(selected(flipped))!))!;
    const pasted = normalizeCommittedDocument(pasteSelectionClipboardPayload(flipped, payload, { x: 400, y: 500 }));
    const copy = moleculeOf(pasted, 1);
    expect(drawn(copy)).toEqual(["HNOC"]);
    const back = normalizeCommittedDocument(flipSelectedDocumentObjects(selected(pasted, copy.id), "horizontal"));
    expect(moleculesOf(back).map(drawn)).toEqual([["HNOC"], ["CONH"]]);
  });

  it("a duplicate is drawn as it is", () => {
    expect(moleculesOf(normalizeCommittedDocument(duplicateSelectedDocumentObjects(selected(flipped)))).map(drawn)).toEqual([["HNOC"], ["HNOC"]]);
  });

  it("a merged copy names each neighbor by its new id", () => {
    const merged = copyAsMergedMolecule([moleculeOf(flipped), { ...structuredClone(moleculeOf(flipped)), id: "other" }])!;
    const groups = merged.atoms.filter((atom) => atom.labelEnds);
    expect(groups.map((group) => group.labelEnds!.map(({ atomId }) => merged.atoms.find((atom) => atom.id === atomId)?.element))).toEqual([["F", "Cl"], ["F", "Cl"]]);
    expect(groups[1]!.labelEnds!.every(({ atomId }) => atomId!.startsWith("m1_"))).toBe(true);
  });

  it.each([["the amide joined to another molecule", false], ["another molecule joined to the amide", true]])("%s keeps each end at its bond", (_name, amideAbsorbed) => {
    // Ethane beside the amide's chlorine, joined to it by a bond drawn between the two.
    const amide = moleculeOf(flipped), chlorine = atomNamed(amide, "Cl");
    const document = normalizeCommittedDocument(insertNativeSingleBondMolecule(flipped, { x: chlorine.x - 90, y: chlorine.y + 60 }));
    const ethane = moleculesOf(document).find((molecule) => molecule.id !== amide.id)!;
    const carbon = [...ethane.atoms].sort((first, second) => Math.hypot(first.x - chlorine.x, first.y - chlorine.y) - Math.hypot(second.x - chlorine.x, second.y - chlorine.y))[0]!;
    const [from, start, to] = amideAbsorbed ? [ethane, carbon, chlorine] : [amide, chlorine, carbon];
    const joined = normalizeCommittedDocument(applyFreeformSingleBondToolAtPoint(document, from.id, start.id, to, { forceCustomLength: true }));
    expect(moleculesOf(joined)).toHaveLength(1);
    const molecule = moleculeOf(joined);
    expect(groupOf(molecule).labelEnds!.map(({ text, atomId }) => [text, molecule.atoms.find((atom) => atom.id === atomId)?.element])).toEqual([["CO", "F"], ["NH", "Cl"]]);
    if (amideAbsorbed) expect(groupOf(molecule).id).not.toBe(groupOf(amide).id);
    expect(drawn(molecule)).toEqual(["HNOC"]);
    expect(drawn(moleculeOf(flip(joined)))).toEqual(["CONH"]);
  });
});

describe("the ends when a neighbor goes and a new one comes", () => {
  /** The elements at the ends BondOrdering names, "0" where it names none, with F and Cl told apart by where they stand. */
  const savedEnds = (document: ChemDraftDocument) => {
    const xml = exportDocumentToCdxml(document, { embedNativePayload: false }).contents;
    const ids = /BondOrdering="([^"]*)"/.exec(xml)?.[1]?.split(" ") ?? [];
    return ids.map((id) => {
      const bond = new RegExp(`<b [^>]*?id="${id}"[^>]*>`).exec(xml)?.[0];
      const ends = bond ? [/ B="(\d+)"/.exec(bond)?.[1], / E="(\d+)"/.exec(bond)?.[1]] : undefined;
      const node = ends?.map((end) => new RegExp(`<n [^>]*?id="${end}"[^>]*>`).exec(xml)?.[0] ?? "").find((text) => !text.includes("BondOrdering"));
      return node ? Number(/ p="([\d.]+)/.exec(node)![1]) * 4 / 3 : "0";
    });
  };

  it("one deleted neighbor frees its end, and a bond drawn there takes it, in the picture as in the saved BondOrdering", () => {
    for (const [gone, freed] of [["F", 0], ["Cl", 1]] as const) {
      const without = remove(open("CONH"), gone);
      expect(groupOf(moleculeOf(without)).labelEnds!.map((end) => end.atomId === undefined)).toEqual([freed === 0, freed === 1]);
      expect(savedEnds(without)[freed]).toBe("0");
      for (const dx of [-26, 26]) {
        // The other neighbor is moved out of the way by a flip where the new one goes to its side.
        const free = (gone === "F") === (dx < 0) ? without : flip(without);
        const again = draw(free, dx, 15), molecule = moleculeOf(again), group = groupOf(molecule);
        const added = molecule.atoms.find((atom) => !["F", "Cl"].includes(atom.element) && atom.id !== group.id)!;
        const [firstX, secondX] = savedEnds(again) as [number, number];
        expect([firstX, secondX][freed]).toBeCloseTo(added.x, 1);
        expect(drawn(molecule), `${gone} ${dx}`).toEqual([firstX < secondX ? "CONH" : "HNOC"]);
        expect(drawn(moleculeOf(flip(again)))).toEqual([firstX < secondX ? "HNOC" : "CONH"]);
      }
    }
  });

  it("with both neighbors replaced the ends cannot be told, so the label is drawn as stored", () => {
    let document = remove(remove(flip(open("CONH")), "F"), "Cl");
    expect(groupOf(moleculeOf(document)).labelEnds).toEqual([{ text: "CO" }, { text: "NH" }]);
    document = draw(draw(document, -26, 15), 26, 15);
    expect(moleculeOf(document).atoms).toHaveLength(3);
    // The new atoms were given the ids of the deleted ones, which the record no longer names.
    expect(drawn(moleculeOf(document))).toEqual(["CONH"]);
    expect(drawn(moleculeOf(flip(document)))).toEqual(["CONH"]);
    expect(savedEnds(document)).toEqual(["0", "0"]);
    expect(svg(document)).toBe(svg(withoutRecord(document)));
  });

  it("a bond sprouted from a neighbor leaves the ends as they are", () => {
    const document = flip(open("CONH"));
    const next = normalizeCommittedDocument(applySingleBondToolAtNativeAtom(document, target(document, atomNamed(moleculeOf(document), "Cl").id)));
    expect(moleculeOf(next).atoms).toHaveLength(4);
    expect(drawn(moleculeOf(next))).toEqual(["HNOC"]);
  });
});

describe("relabeling an in-chain group", () => {
  const document = flip(open("CONH")), group = groupOf(moleculeOf(document));

  it("drops the record with the old label, and a retyped CONH has none", () => {
    for (const label of ["CONMe", "NHCO", "HNOC", "O"]) {
      const next = normalizeCommittedDocument(applyNativeAtomElementTarget(document, target(document, group.id), label, { literal: true }));
      expect(moleculeOf(next).atoms.find((atom) => atom.id === group.id)).toMatchObject({ element: label });
      expect(moleculeOf(next).atoms.some((atom) => atom.labelEnds)).toBe(false);
      const back = normalizeCommittedDocument(applyNativeAtomElementTarget(next, target(next, group.id), "CONH", { literal: true }));
      expect(drawn(moleculeOf(back))).toEqual(["CONH"]);
    }
  });

  const start = { element: group.element, literal: true, labelEnds: group.labelEnds, formalCharge: 0 };
  const typed = (current: ChemDraftDocument, text: string) => normalizeCommittedDocument(applyNativeAtomLabelDraft(current, target(current, group.id), text, start));

  it("keeps the record when an edit comes back to the label it began with", () => {
    const changed = typed(document, "CON");
    expect(moleculeOf(changed).atoms.some((atom) => atom.labelEnds)).toBe(false);
    const back = typed(changed, "CONH");
    expect(groupOf(moleculeOf(back))).toEqual(group);
    expect(finishNativeAtomLabelEdit(back, target(back, group.id), start)).toBe(back);
  });

  it("puts the record back when the edit is canceled", () => {
    const before = moleculeOf(document);
    const state: AtomLabelDraftState = { objectId: before.id, atomId: group.id, draftBeforeAtom: group, draftBeforeMolecule: before,
      draftRollback: createAtomLabelDraftRollback(before) };
    const changed = typed(document, "CON");
    recordAtomLabelDraftRollback(state, before, moleculeOf(changed));
    expect(groupOf(moleculeOf(restoreAtomLabelDraft(changed, state)))).toEqual(group);
  });
});

/** What the drawing shows of the atom's label: its plan, the end of each of its bonds at it and its own click boxes. */
function labelAsDrawn(document: ChemDraftDocument, atomId: string) {
  const molecule = moleculeOf(document), atom = molecule.atoms.find((candidate) => candidate.id === atomId)!;
  const plan = planMoleculeAtomLabels(molecule).find((candidate) => candidate.atom.id === atomId)!;
  const own = new Set(molecule.bonds.filter((bond) => bond.fromAtomId === atomId || bond.toAtomId === atomId).map((bond) => bond.id));
  const bondEnds = planPageSvgRender({ ...document.pages[0]!, objects: [molecule] }).fragments.flatMap(elementFragments)
    .filter((fragment) => fragment.tag === "line" && String(fragment.attrs.class).includes("native-bond-line") && own.has(String(fragment.attrs["data-bond-id"])))
    .map(({ attrs }) => [{ x: Number(attrs.x1), y: Number(attrs.y1) }, { x: Number(attrs.x2), y: Number(attrs.y2) }]
      .sort((first, second) => Math.hypot(first.x - atom.x, first.y - atom.y) - Math.hypot(second.x - atom.x, second.y - atom.y))[0]!);
  expect(bondEnds.length).toBeGreaterThanOrEqual(2);
  return {
    label: plan.label, labelAnchor: plan.labelAnchor, anchor: plan.anchor, layout: plan.layout, bondEnds,
    hitBoxes: nativeAtomLabelHydrogensHitBoxes(molecule).filter((box) => box.atomId === atomId)
  };
}

/** The document with every label but the one of atom `kept` made a plain carbon, nothing moved. */
function onlyLabel(document: ChemDraftDocument, kept: string): ChemDraftDocument {
  const copy = structuredClone(document);
  const molecule = moleculeOf(copy);
  molecule.atoms = molecule.atoms.map((atom) => atom.id === kept ? atom : { id: atom.id, element: "C", formalCharge: 0, x: atom.x, y: atom.y });
  return copy;
}

describe("an opened in-chain CONH and a typed NH in one molecule", () => {
  // The opened CONH's chain goes on: F-CONH-C-N-C, the N then typed "NH".
  const file = inChainGroupFiles.CONH!.replace('<n id="4" p="202 215" Element="17"/>',
    '<n id="4" p="202 215"/><n id="5" p="228 200" Element="7"/><n id="6" p="254 215"/><b id="62" B="4" E="5"/><b id="63" B="5" E="6"/>');
  const openBoth = () => {
    const document = openFile(file);
    return normalizeCommittedDocument(applyNativeAtomElementTarget(document, target(document, atomNamed(moleculeOf(document), "N").id), "NH", { literal: true }));
  };

  it.each(poses.slice(0, 5))("draws each as it is drawn alone, %s", (_name, pose) => {
    const document = pose(openBoth());
    const nh = atomNamed(moleculeOf(document), "NH"), group = atomNamed(moleculeOf(document), "CONH");
    expect([nh.labelLiteral, nh.labelEnds, group.labelEnds?.length]).toEqual([true, undefined, 2]);
    for (const { id, element } of [group, nh]) expect(labelAsDrawn(document, id), element).toEqual(labelAsDrawn(onlyLabel(document, id), id));
  });

  it("turns the CONH and moves the NH's H clear of its bonds", () => {
    const shown = poses.slice(0, 5).map(([, pose]) => {
      const document = pose(openBoth()), nh = labelAsDrawn(document, atomNamed(moleculeOf(document), "NH").id);
      const group = labelAsDrawn(document, atomNamed(moleculeOf(document), "CONH").id);
      return [group.labelAnchor?.stacked ? `${group.label.slice(0, 2)}/${group.label.slice(2)}` : group.label, nh.labelAnchor?.hydrogens ?? "right"];
    });
    expect(shown).toEqual([["CONH", "above"], ["HNOC", "above"], ["CONH", "below"], ["CO/NH", "right"], ["HNOC", "below"]]);
  });
});

// No NH or HN the app holds has a record of ends: a record's two parts each name a heavy atom.
describe("an NH never has a record of ends", () => {
  it.each(["CONH", "NHCO"])("an opened %s retyped to NH or HN loses it, and so does its copy", (label) => {
    for (const text of ["NH", "HN"]) {
      const document = open(label), { id } = groupOf(moleculeOf(document));
      const atomOf = (current: ChemDraftDocument) => moleculeOf(current).atoms.find((atom) => atom.id === id)!;
      const relabeled = applyNativeAtomElementTarget(document, target(document, id), text, { literal: true });
      const drafted = applyNativeAtomLabelDraft(document, target(document, id), text,
        { element: label, literal: true, labelEnds: atomOf(document).labelEnds });
      for (const current of [relabeled, drafted]) {
        expect([atomOf(current).element, atomOf(current).labelEnds]).toEqual([text, undefined]);
        const copy = parseSelectionClipboardPayload(serializeSelectionClipboardPayload(createSelectionClipboardPayload(selected(current))!))!;
        const pasted = pasteSelectionClipboardPayload(current, copy, { x: 100, y: 100 });
        expect(moleculesOf(pasted)).toHaveLength(2);
        expect(moleculesOf(pasted).flatMap((molecule) => molecule.atoms).filter((atom) => atom.labelEnds)).toEqual([]);
      }
    }
  });

  it.each([
    ["its N meets both bonds", '<n id="24" p="176 200" Element="7" NumHydrogens="1"/>'],
    ["its H is an atom of its own", '<n id="24" p="176 200" Element="7"/><n id="33" p="176 186" Element="1"/><b id="34" B="24" E="33"/>']
  ])("a file's group NH or HN is opened without one, where %s", (_name, inner) => {
    for (const text of ["NH", "HN"]) {
      const document = openFile(inChainGroupFile(text, inner, "24", "24"));
      expect(groupOf(moleculeOf(document))).toMatchObject({ element: text, labelLiteral: true });
      expect(groupOf(moleculeOf(document)).labelEnds).toBeUndefined();
    }
  });
});

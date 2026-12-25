// Where a closed group's hidden atoms are written after the app's own edits. Places only (cdx-compat, hiddenGroupBody.test.ts has the tables).
import { describe, expect, it } from "vitest";
import { createDocumentHistory, undo, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { acrylamide, alkene, amide, beyond, charged, enamide, inside, labelFirst, lone, longAcrylamide, pair, phenylene, withDepth } from "../../../packages/cdx-compat/src/testSupport/hiddenGroupDrawings";
import { all, fitted, minus, moleculeText, offItsBond, placeOf, rootOf, size, statedAt, treeOf, writtenGroups, type WrittenGroup } from "../../../packages/cdx-compat/src/testSupport/hiddenGroupPlaces";
import {
  applyFreeformSingleBondToolAtPoint, applyNativeBondDisplayStyleTarget, applyNativeMoleculePartsDelete, cleanUpNativeMolecules2d,
  commitNativeAtomLabelTarget, createSelectionClipboardPayload,
  duplicateSelectedDocumentObjects, exportPhase4Cdxml, flipDocumentObjectsAroundPoint, moveDocumentObjects, moveNativeMoleculeParts, normalizeCommittedDocument,
  pasteSelectionClipboardPayload, rotateDocumentObjectsAroundPoint, scaleDocumentObjectsAroundPoint, tiltNativeMoleculeProjectedPlane
} from "./documentWorkflow";

type Edit = (document: ChemDraftDocument) => ChemDraftDocument;
const formats = ["CDXML", "CDX"] as const;
type Format = typeof formats[number];
const moleculesOf = (document: ChemDraftDocument) => document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const ids = (document: ChemDraftDocument) => moleculesOf(document).map(molecule => molecule.id);
const commit = (document: ChemDraftDocument) => normalizeCommittedDocument(document);
const open = (source: string) => normalizeCommittedDocument(openChemDraftPayload(source).document!, { preserveElectronMarks: true });
const write = (document: ChemDraftDocument, format: Format, embedNativePayload = false) =>
  (format === "CDX" ? exportDocumentToCdx : exportDocumentToCdxml)(document, { embedNativePayload });
const warned = ({ warnings }: { warnings: { code: string; message: string }[] }) =>
  warnings.filter(({ code }) => code === "cdxml.hidden_group_hand_not_written").map(({ message }) => /^Label "(.*?)"/.exec(message)![1]);

const about = { x: 200, y: 180 };
const move: Edit = document => commit(moveDocumentObjects(document, ids(document), 53, 33));
const turn = (degrees: number): Edit => document => commit(rotateDocumentObjectsAroundPoint(document, ids(document), about, degrees));
const flip = (axis: "horizontal" | "vertical"): Edit => document => commit(flipDocumentObjectsAroundPoint(document, ids(document), about, axis));
const scale = (sx: number, sy: number): Edit => document => commit(scaleDocumentObjectsAroundPoint(document, ids(document), about, sx, sy));
const cleanUp: Edit = document => commit(cleanUpNativeMolecules2d(document, ids(document)));
const together = (...edits: Edit[]): Edit => document => edits.reduce((now, edit) => edit(now), document);
const atomOf = (document: ChemDraftDocument, isotope: number) => {
  const molecule = moleculesOf(document).find(({ atoms }) => atoms.some(atom => atom.isotope === isotope))!;
  return { molecule, atom: molecule.atoms.find(atom => atom.isotope === isotope)! };
};
const drag = (isotope: number, dx: number, dy: number): Edit => document => {
  const { molecule, atom } = atomOf(document, isotope);
  return commit(moveNativeMoleculeParts(document, { kind: "parts", objectId: molecule.id, atomIds: [atom.id], bondIds: [] }, { x: dx, y: dy }));
};
const erase = (isotope: number): Edit => document => {
  const { molecule, atom } = atomOf(document, isotope);
  return commit(applyNativeMoleculePartsDelete(document, { objectId: molecule.id, atomIds: [atom.id], bondIds: [] }));
};
const restyleWedge: Edit = document => {
  const molecule = moleculesOf(document)[0]!, bond = molecule.bonds.find(({ display }) => display?.bondStyle === "wedge")!;
  return commit(applyNativeBondDisplayStyleTarget(document,
    { kind: "bond", objectId: molecule.id, bondId: bond.id, fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId, distanceToPointer: 0 }, "hashed"));
};
const drawFrom = (isotope: number, dx: number, dy: number): Edit => document => {
  const { molecule, atom } = atomOf(document, isotope);
  return commit(applyFreeformSingleBondToolAtPoint(document, molecule.id, atom.id, { x: atom.x + dx, y: atom.y + dy }));
};
/** The bond from the label to an atom goes, and is drawn again between the same two atoms. */
const redraw = (isotope: number): Edit => document => {
  const { molecule, atom } = atomOf(document, isotope), label = molecule.atoms.find(({ isotope: own }) => own === undefined)!;
  const bond = molecule.bonds.find(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].includes(label.id) && [fromAtomId, toAtomId].includes(atom.id))!;
  const cut = commit(applyNativeMoleculePartsDelete(document, { objectId: molecule.id, atomIds: [], bondIds: [bond.id] }));
  const now = atomOf(cut, isotope), other = moleculesOf(cut).flatMap(({ atoms }) => atoms).find(candidate => candidate.element === label.element)!;
  return commit(applyFreeformSingleBondToolAtPoint(cut, now.molecule.id, now.atom.id, { x: other.x, y: other.y }));
};

const openedOf = (source: string) => writtenGroups(treeOf(source));
/** One stiff piece, mirrored after an odd number of flips, with every connecting atom on its drawn bond and nothing stated there. */
function expectAnew(group: WrittenGroup, opened: WrittenGroup, mirrored: boolean) {
  expect(fitted(opened.places, group.places, mirrored).off).toBeLessThan(0.001);
  if (group.places.length > 2) expect(fitted(opened.places, group.places, !mirrored).off).toBeGreaterThan(0.05);
  for (const end of group.ends) {
    expect(offItsBond(end)).toBeLessThan(0.001);
    expect(statedAt(group, end.atom)).toEqual([]);
  }
}
const isMirrored = (group: WrittenGroup, opened: WrittenGroup) => fitted(opened.places, group.places, true).off < 0.001;

const edits: [string, Edit, boolean][] = [
  ["a turn", turn(45), false], ["a turn of 200 degrees and a move", together(turn(200), move), false], ["a flip", flip("horizontal"), true],
  ["a flip upside down and a turn", together(flip("vertical"), turn(20)), true], ["two flips on two axes", together(flip("horizontal"), flip("vertical")), false],
  ["an even scale", scale(1.4, 1.4), false], ["a stretch", scale(1.5, 0.6), false], ["Clean Up", cleanUp, false], ["a flip and Clean Up", together(flip("horizontal"), cleanUp), true],
  ["a drag", drag(33, 14, -9), false], ["a wedge made a hash", restyleWedge, false], ["a new bond beside it", drawFrom(35, 10, 30), false],
  ["a bond to the label drawn again", redraw(33), false], ["a neighbor's neighbor erased and another one drawn", together(erase(31), drawFrom(30, -30, 6)), false]
];

describe.each(formats)("the hidden atoms of a closed group after the app's own edits, %s", format => {
  it.each(edits)("stand on the drawn bonds, with no warning for an ordinary amide, after %s", (_name, edit, mirrored) => {
    const saved = write(edit(open(amide)), format), [group] = writtenGroups(rootOf(saved));
    expect(group!.ends.map(({ atom }) => atom.attrs.Isotope)).toEqual(["36", "38"]);
    expectAnew(group!, openedOf(amide)[0]!, mirrored);
    expect(warned(saved)).toEqual([]);
  });

  it.each(edits.slice(0, 7))("follow in a charged label, in two groups bonded to each other and beside a center drawn in a line, after %s", (_name, edit, mirrored) => {
    for (const source of [charged, pair, beyond]) {
      const saved = write(edit(open(source)), format);
      writtenGroups(rootOf(saved)).forEach((group, index) => expectAnew(group, openedOf(source)[index]!, mirrored));
      expect(warned(saved)).toEqual([]);
    }
  });

  it.each([...edits.slice(0, 2), ...edits.slice(2, 6)])("keep a hand at a connecting atom through %s, with the motion of what is around them", (_name, edit, mirrored) => {
    for (const source of [inside(false), alkene]) {
      const saved = write(edit(open(source)), format), [group] = writtenGroups(rootOf(saved)), [opened] = openedOf(source);
      const around = (one: WrittenGroup) => [...one.places, ...one.ends.map(({ outside }) => outside)];
      expect(fitted(around(opened!), around(group!), mirrored).off).toBeLessThan(0.001);
      expect(group!.ends.map(({ atom }) => statedAt(group!, atom))).toEqual(opened!.ends.map(({ atom }) => statedAt(opened!, atom)));
      expect(warned(saved)).toEqual([]);
    }
  });

  it("leave a hand at a connecting atom out with a warning after a drag, and keep the one deeper inside", () => {
    const saved = write(drag(36, 10, 30)(open(inside(false))), format), [group] = writtenGroups(rootOf(saved));
    expectAnew(group!, openedOf(inside(false))[0]!, false);
    expect(statedAt(group!, group!.atoms[2]!)).toEqual(["WedgedHashBegin"]);
    expect(warned(saved)).toEqual(["GRP"]);
  });

  it("are written as opened after two flips that cancel, an undone edit, and a native save and opening", () => {
    for (const source of [amide, inside(false), pair, lone]) {
      const textOf = (document: ChemDraftDocument) => JSON.stringify(writtenGroups(rootOf(write(document, format))).map(({ node }) => node));
      const document = open(source), text = textOf(document);
      expect(textOf(together(flip("vertical"), flip("vertical"))(document))).toBe(text);
      const flipped = flip("horizontal")(document);
      expect(textOf(flipped)).not.toBe(text);
      const undone = undo({ ...createDocumentHistory(document), past: [document], present: flipped }).present;
      expect(moleculeText(write(undone, format))).toBe(moleculeText(write(document, format)));
      // The mark of the flip and the record of the opened drawing are in the native document.
      const saved = write(flipped, format, true), reopened = "bytes" in saved ? importCdx(saved.bytes) : openChemDraftPayload(saved.contents);
      expect(reopened.source).toBe("native-payload");
      expect(textOf(reopened.document!)).toBe(textOf(flipped));
      expect(textOf(flip("horizontal")(reopened.document!))).toBe(text);
    }
  });

  it("are the same in a copy, a paste and a duplicate, and in the text that Copy writes", () => {
    for (const edit of [move, turn(30), flip("horizontal"), drag(33, 14, -9)]) {
      const document = edit(open(amide)), selected = { ...document, selection: { ...document.selection, objectIds: ids(document) } };
      const [once] = writtenGroups(rootOf(write(document, format)));
      const pasted = pasteSelectionClipboardPayload(selected, createSelectionClipboardPayload(selected)!, { x: 420, y: 330 });
      for (const result of [pasted, duplicateSelectedDocumentObjects(selected)]) {
        const saved = write(commit(result), format), groups = writtenGroups(rootOf(saved));
        expect(groups).toHaveLength(2);
        for (const group of groups) group.places.forEach((place, index) => expect(size(minus(place, once!.places[index]!))).toBeLessThan(0.001));
        expect(warned(saved)).toEqual([]);
      }
      const copied = exportPhase4Cdxml(selected).contents;
      writtenGroups(treeOf(copied))[0]!.places.forEach((place, index) => expect(size(minus(place, once!.places[index]!))).toBeLessThan(0.001));
    }
  });

  it("follow in each part of two molecules joined by a bond, one of them flipped before, and in what an erased atom leaves", () => {
    const second = structuredClone(moleculesOf(flip("horizontal")(open(amide.replace(/Isotope="3/g, 'Isotope="5'))))[0]!);
    second.atoms.forEach(atom => { atom.y += 160; });
    const both = open(amide);
    both.pages[0]!.objects.push({ ...second, id: "second" });
    const from = atomOf(both, 35), to = atomOf(both, 51).atom;
    const joined = commit(applyFreeformSingleBondToolAtPoint(both, from.molecule.id, from.atom.id, { x: to.x, y: to.y }));
    expect(moleculesOf(joined)).toHaveLength(1);
    const parted = erase(35)(joined);
    for (const [document, edited] of [[joined, false], [turn(50)(joined), true], [flip("vertical")(joined), true], [turn(50)(parted), true]] as const) {
      const saved = write(document, format), groups = writtenGroups(rootOf(saved)), [opened] = openedOf(amide);
      const flipped = document.id === joined.id && groups.map(group => isMirrored(group, opened!));
      expect(groups).toHaveLength(2);
      expect(new Set(flipped as boolean[]).size, "one of the two is mirrored").toBe(2);
      groups.forEach((group, index) => { if (edited) expectAnew(group, opened!, (flipped as boolean[])[index]!); });
      expect(warned(saved)).toEqual([]);
    }
  });

  it("give a warning for a tilted drawing that was opened with depth, and none for an ordinary amide that is flat, tilted or not", () => {
    const tilt = (document: ChemDraftDocument) => commit(tiltNativeMoleculeProjectedPlane(document, ids(document)[0]!, about, 0.4, 0.7).document);
    const depths = (saved: ReturnType<typeof write>) => all(rootOf(saved), "n").flatMap(({ attrs }) => attrs.xyz ?? []);
    // The tilt of a flat drawing is not written as depth, so its group is placed anew on the drawn bonds.
    const flat = open(amide), saved = write(tilt(flat), format);
    expectAnew(writtenGroups(rootOf(saved))[0]!, openedOf(amide)[0]!, false);
    expect(depths(saved)).toEqual([]);
    expect(warned(saved)).toEqual([]);
    expect(warned(write(flat, format))).toEqual([]);
    const deep = write(tilt(open(withDepth(amide))), format);
    expect(depths(deep)).not.toEqual([]);
    expect(warned(deep)).toEqual(["CONH"]);
  });

  it("follow in a document of an older version: always anew, and a hidden hand gives a warning", () => {
    const older = (source: string) => {
      const document = structuredClone(open(source));
      for (const record of moleculesOf(document)[0]!.compatibility!.unknown.cdxmlAbbreviations as { outside?: unknown }[]) delete record.outside;
      return document;
    };
    for (const edit of [(document: ChemDraftDocument) => document, move, turn(45)]) {
      for (const [source, warning] of [[inside(false), ["GRP"]], [amide, []]] as const) {
        const saved = write(edit(older(source)), format);
        expectAnew(writtenGroups(rootOf(saved))[0]!, openedOf(source)[0]!, false);
        expect(warned(saved)).toEqual(warning);
      }
    }
  });

  it("follow after one of two groups bonded to each other was cut, pasted in place, flipped and joined again, and the E/Z between them goes with a warning", () => {
    const document = open(enamide), { molecule, atom } = atomOf(document, 34);
    const label = (of: ChemDraftDocument, text: string) =>
      moleculesOf(of).flatMap(object => object.atoms.map(one => ({ objectId: object.id, one }))).find(({ one }) => one.element === text)!;
    const cutLabel = label(document, "CONH").one, own = [cutLabel.id, atom.id];
    const part = { objectId: molecule.id, atomIds: own, bondIds: molecule.bonds.filter(bond => own.includes(bond.fromAtomId) && own.includes(bond.toAtomId)).map(({ id }) => id) };
    const copied = createSelectionClipboardPayload({ ...document, selection: { ...document.selection, objectIds: [] } }, [part])!;
    const center = { x: copied.bounds.centerX, y: copied.bounds.centerY };
    const pasted = commit(pasteSelectionClipboardPayload(commit(applyNativeMoleculePartsDelete(document, part)), copied, center));
    const flipped = commit(flipDocumentObjectsAroundPoint(pasted, [atomOf(pasted, 34).molecule.id], center, "vertical"));
    const from = label(flipped, "C2H2"), to = label(flipped, "CONH").one;
    expect([to.x, to.y]).toEqual([expect.closeTo(cutLabel.x, 6), expect.closeTo(cutLabel.y, 6)]);
    const joined = commit(applyFreeformSingleBondToolAtPoint(flipped, from.objectId, from.one.id, { x: to.x, y: to.y }));
    expect(moleculesOf(joined)).toHaveLength(1);
    const saved = write(joined, format), groups = writtenGroups(rootOf(saved));
    expect(groups).toHaveLength(2);
    groups.forEach(group => group.ends.forEach(end => expect(offItsBond(end)).toBeLessThan(0.001)));
    expect(groups.flatMap(({ bonds }) => bonds.flatMap(({ attrs }) => attrs.Display ?? []))).toEqual(["Wavy"]);
    expect(warned(saved)).toEqual(["C2H2"]);
  });

  it("stand on the drawn bonds after an atom three bonds away was typed over with another element", () => {
    const source = acrylamide("", "124 85"), { molecule, atom } = atomOf(open(source), 33);
    const typed = commitNativeAtomLabelTarget(open(source), { kind: "atom", objectId: molecule.id, atomId: atom.id, distanceToPointer: 0 }, "Cl", { literal: true, replaceElement: true });
    const saved = write(commit(typed.document), format);
    expect(moleculesOf(typed.document)[0]!.atoms.map(({ element }) => element)).toContain("Cl");
    expectAnew(writtenGroups(rootOf(saved))[0]!, openedOf(source)[0]!, false);
    expect(warned(saved)).toEqual([]);
  });

  it("follow a turn about the label and two drags whose moves would cancel in a sum over the atoms", () => {
    const document = open(labelFirst), label = moleculesOf(document)[0]!.atoms[0]!;
    const turned = write(commit(rotateDocumentObjectsAroundPoint(document, ids(document), { x: label.x, y: label.y }, -14.036)), format);
    const around = (one: WrittenGroup) => [...one.places, ...one.ends.map(({ outside }) => outside)];
    expect(fitted(around(openedOf(labelFirst)[0]!), around(writtenGroups(rootOf(turned))[0]!), false).off).toBeLessThan(0.001);
    const dragged = write(together(drag(31, 8 / 3, -160 / 3), drag(43, -4 / 3, 80 / 3))(open(longAcrylamide)), format);
    expectAnew(writtenGroups(rootOf(dragged))[0]!, openedOf(longAcrylamide)[0]!, false);
    for (const saved of [turned, dragged]) expect(warned(saved)).toEqual([]);
  });

  it("keep a closed C6H4 a plain ring, with no warning", () => {
    for (const edit of [drag(41, 9, 33), turn(33), flip("horizontal"), cleanUp]) {
      const saved = write(edit(open(phenylene)), format), [group] = writtenGroups(rootOf(saved));
      group!.ends.forEach(end => expect(offItsBond(end)).toBeLessThan(0.001));
      expect(group!.bonds.filter(({ attrs }) => attrs.Display)).toEqual([]);
      expect(warned(saved)).toEqual([]);
    }
  });

  it("give a warning that also fits what Copy writes", () => {
    const document = drag(36, 10, 30)(open(inside(false)));
    const messages = [write(document, format), exportPhase4Cdxml(document)].map(({ warnings }) => warnings.find(({ code }) => code.includes("hidden_group"))!.message);
    expect(messages[0]).toBe(messages[1]);
    expect(messages[0]).toContain("was left out of the file, or may read differently");
  });

  it("move by what the label moved", () => {
    const [group] = writtenGroups(rootOf(write(move(open(amide)), format))), [opened] = openedOf(amide);
    expect(group!.places).toEqual(opened!.places);
    expect(size(minus(placeOf(group!.node), placeOf(opened!.node)))).toBeCloseTo(Math.hypot(53, 33) * 0.75, 3);
  });
});

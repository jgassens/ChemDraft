// Review of step Q, round 5: a part selection never widens to the group its host sits in; the stereo warning of a Cut says
// what the clipboard cannot carry, once, without naming centres (the one warning Cut, Copy and Copy As share).
import { describe, expect, it } from "vitest";
import { applyPatches, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import {
  deleteDocumentSelection, groupSelectedDocumentObjects, insertNativeSingleBondMolecule, insertNativeTextObject, selectDocumentObjects
} from "../../documentWorkflow";
import { metalLigand } from "../../pointerGrid/drawings";
import { clipboardScopedSelection, selectionClipboardContents, selectionDeleteTargets } from "./nativeSelectionParts";

const objectsOf = (document: ChemDraftDocument) => document.pages[0]!.objects;
const moleculeOf = (document: ChemDraftDocument, id = "m1") =>
  objectsOf(document).find((object): object is MoleculeObject => object.type === "molecule" && object.id === id)!;

/** The metal-ligand molecule m1 and a text note in one group, which is what is selected (an atom's open-warning row selects it so). */
function groupedWithNote() {
  const base = insertNativeTextObject(metalLigand.build(), { x: 420, y: 400 }, "note");
  const note = objectsOf(base).find(object => object.type === "text")!;
  const pageId = base.pages[0]!.id;
  const grouped = groupSelectedDocumentObjects(selectDocumentObjects(base, pageId, ["m1", note.id]));
  const group = objectsOf(grouped).find(object => object.type === "group")!;
  expect(grouped.selection.objectIds).toEqual([group.id]);
  return { document: grouped, noteId: note.id, groupId: group.id };
}

describe("a part selection never widens to the group its molecule is in", () => {
  const cl = { objectId: "m1", kind: "atom" as const, atomId: "cl" };
  const c1 = { objectId: "m1", kind: "atom" as const, atomId: "c1" };

  it("the delete targets do not name the group", () => {
    const { document } = groupedWithNote();
    expect(selectionDeleteTargets(document, [c1]).wholeObjectIds).toEqual([]);
  });

  it("deleting the atom keeps the molecule, the note and the group", () => {
    const { document, noteId, groupId } = groupedWithNote();
    const result = deleteDocumentSelection(document, selectionDeleteTargets(document, [c1]));
    expect(result.kind).toBe("parts");
    expect(objectsOf(result.document).map(({ id }) => id).sort()).toEqual(["m1", noteId, groupId].sort());
    expect(moleculeOf(result.document).atoms.map(({ id }) => id)).not.toContain("c1");
    expect(moleculeOf(result.document).atoms).toHaveLength(moleculeOf(document).atoms.length - 1);
  });

  it("clearing the label of a lone labelled atom keeps all three too", () => {
    const { document, noteId, groupId } = groupedWithNote();
    const result = deleteDocumentSelection(document, selectionDeleteTargets(document, [cl]));
    expect(result.kind).toBe("atom-label");
    expect(objectsOf(result.document).map(({ id }) => id).sort()).toEqual(["m1", noteId, groupId].sort());
  });

  it("Copy and Cut copy the atom's fragment, not the group with its note", () => {
    const { document } = groupedWithNote();
    for (const mode of ["copy", "cut"] as const) {
      const payload = selectionClipboardContents(document, [c1], mode);
      expect(payload!.objects.map(({ type }) => type)).toEqual(["molecule"]);
      const [copy] = payload!.objects;
      expect(copy!.type === "molecule" ? copy.atoms.map(({ id }) => id) : []).toEqual(["c1"]);
    }
    expect(clipboardScopedSelection(document, [c1]).document.selection.objectIds).toEqual([]);
  });

  it("a group selected on its own, beside a part of another molecule, still goes whole", () => {
    const { document, groupId } = groupedWithNote();
    const withOther = insertNativeSingleBondMolecule(document, { x: 120, y: 120 });
    const other = objectsOf(withOther).find((object): object is MoleculeObject => object.type === "molecule" && object.id !== "m1")!;
    const selected = selectDocumentObjects(withOther, withOther.pages[0]!.id, [groupId, other.id]);
    const part = { objectId: other.id, kind: "atom" as const, atomId: other.atoms[0]!.id };
    expect(selectionDeleteTargets(selected, [part]).wholeObjectIds).toEqual([groupId]);
  });
});

/** The metal-ligand molecule with `stereochemistry` as its chemistry records, and `structure` (a SMILES) as the source stored with it. */
function stereoDrawingWith(stereochemistry: string[], stored?: string): ChemDraftDocument {
  const base = metalLigand.build();
  const pageId = base.pages[0]!.id;
  const molecule = moleculeOf(base);
  const changes: MoleculeObject = {
    ...molecule,
    chemistry: { formula: "C3H9ClPPd", isotopeLabels: [], stereochemistry, warnings: [] },
    ...(stored === undefined ? {} : { structureFormat: "smiles" as const, structure: stored })
  };
  return selectDocumentObjects(applyPatches(base, [{ op: "updateObject", objectId: "m1", changes }]), pageId, []);
}

describe("the one stereo warning of a part taken from a molecule", () => {
  // Two bonds of P: the part holds P and the two carbons, which is a real part of the molecule.
  const parts = [{ objectId: "m1", kind: "bond" as const, bondId: "b4" }, { objectId: "m1", kind: "bond" as const, bondId: "b5" }];
  const wholeMolecule = (document: ChemDraftDocument) =>
    moleculeOf(document).bonds.map(bond => ({ objectId: "m1", kind: "bond" as const, bondId: bond.id }));

  it("a Cut says what the clipboard cannot carry, once, without naming a centre or saying what is left", () => {
    const payload = selectionClipboardContents(stereoDrawingWith(["p:R"]), parts, "cut");
    expect(payload!.warnings).toHaveLength(1);
    const text = payload!.warnings!.join(" ");
    expect(text).toMatch(/cut part/i);
    expect(text).toMatch(/stored stereochemistry/);
    expect(text).not.toMatch(/p:R|neither|what is left/i);
  });

  it("a Copy says it too", () => {
    const payload = selectionClipboardContents(stereoDrawingWith(["p:R"]), parts, "copy");
    expect(payload!.warnings).toHaveLength(1);
    expect(payload!.warnings![0]).toMatch(/^Copied part of a molecule/);
  });

  it("the stored source of the molecule is enough: a stereo SMILES stored with a part that holds none of the records", () => {
    const payload = selectionClipboardContents(stereoDrawingWith([], "C[C@H](F)Cl"), parts, "copy");
    expect(payload!.warnings).toHaveLength(1);
  });

  it("says nothing when the molecule holds no stereo", () => {
    expect(selectionClipboardContents(stereoDrawingWith([], "CC"), parts, "cut")!.warnings ?? []).toEqual([]);
    expect(selectionClipboardContents(stereoDrawingWith([]), parts, "cut")!.warnings ?? []).toEqual([]);
  });

  it("says nothing when the selection covers the whole molecule, which is copied whole with everything stored", () => {
    const document = stereoDrawingWith(["p:R"], "C[C@H](F)Cl");
    expect(selectionClipboardContents(document, wholeMolecule(document), "copy")!.warnings ?? []).toEqual([]);
  });

  it("never reads the records an opened file keeps beside the molecule (`compatibility.unknown`)", () => {
    const base = stereoDrawingWith([]);
    const imported = applyPatches(base, [{ op: "updateObject", objectId: "m1", changes: { ...moleculeOf(base),
      compatibility: { unknown: { cdxmlAtomStereochemistryByAtomId: { p: { assignment: "R", cdxmlAtomId: "9" } } }, warnings: [] } } }]);
    expect(selectionClipboardContents(imported, parts, "cut")!.warnings ?? []).toEqual([]);
  });

  it("a Cut's committed delete adds no second stereo note: the payload's warning is the one", () => {
    const before = stereoDrawingWith(["p:R"]);
    const targets = selectionDeleteTargets(before, parts);
    const after = deleteDocumentSelection(before, targets).document;
    expect(after).not.toBe(before);
    expect(selectionClipboardContents(before, parts, "cut")!.warnings).toHaveLength(1);
  });
});

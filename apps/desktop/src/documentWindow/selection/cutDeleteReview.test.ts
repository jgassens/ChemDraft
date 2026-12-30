// Review of step Q, round 5: a part selection never widens to the group its host sits in; the stereo warning of a Cut says
// what the clipboard cannot carry and, after the committed edit, only what that edit actually lost (imported records included).
import { describe, expect, it } from "vitest";
import { applyPatches, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import {
  deleteDocumentSelection, groupSelectedDocumentObjects, insertNativeSingleBondMolecule, insertNativeTextObject, selectDocumentObjects
} from "../../documentWorkflow";
import { metalLigand } from "../../pointerGrid/drawings";
import {
  clipboardScopedSelection, cutStereoLossNotes, selectionClipboardContents, selectionDeleteTargets, storedStereoRecords
} from "./nativeSelectionParts";

const importedOf = (object: { type: string; compatibility?: MoleculeObject["compatibility"] }) =>
  Object.entries((object.compatibility?.unknown.cdxmlAtomStereochemistryByAtomId ?? {}) as Record<string, { assignment: string }>)
    .map(([atomId, record]) => `${atomId}:${record.assignment}`);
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
      const { payload } = selectionClipboardContents(document, [c1], mode);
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

/** The metal-ligand molecule with `stereochemistry` as its chemistry records and `imported` as an opened CDXML's records. */
function stereoDrawingWith(stereochemistry: string[], imported: Record<string, { assignment: "R" | "S"; cdxmlAtomId: string }> | undefined): ChemDraftDocument {
  const base = metalLigand.build();
  const pageId = base.pages[0]!.id;
  const molecule = moleculeOf(base);
  const stored: MoleculeObject = {
    ...molecule,
    chemistry: { formula: "C3H9ClPPd", isotopeLabels: [], stereochemistry, warnings: [] },
    ...(imported ? { compatibility: { unknown: { cdxmlAtomStereochemistryByAtomId: imported }, warnings: [] } } : {})
  };
  return selectDocumentObjects(applyPatches(base, [{ op: "updateObject", objectId: "m1", changes: stored }]), pageId, []);
}

/** P carries a stored R, and with `imported` an opened CDXML's record of it too. */
function stereoDrawing(imported: boolean): ChemDraftDocument {
  return stereoDrawingWith(["p:R"], imported ? { p: { assignment: "R", cdxmlAtomId: "9" } } : undefined);
}

describe("storedStereoRecords", () => {
  it("counts the id-qualified entries and the opened file's records once each", () => {
    expect(storedStereoRecords(moleculeOf(stereoDrawing(true)))).toEqual(["p:R"]);
    expect(storedStereoRecords(moleculeOf(stereoDrawing(false)))).toEqual(["p:R"]);
    expect(storedStereoRecords(moleculeOf(metalLigand.build()))).toEqual([]);
  });
});

describe("the stereo warning of a Cut", () => {
  // Two bonds of P: the cut part holds P, which stays on the page, and the two carbons, which go.
  const parts = [{ objectId: "m1", kind: "bond" as const, bondId: "b4" }, { objectId: "m1", kind: "bond" as const, bondId: "b5" }];

  it("before the delete, says only what the clipboard cannot carry, and never that the remainder lost it", () => {
    const { payload } = selectionClipboardContents(stereoDrawing(false), parts, "cut");
    const text = (payload!.warnings ?? []).join(" ");
    expect(text).toMatch(/p:R/);
    expect(text).toMatch(/cut part/i);
    expect(text).not.toMatch(/neither|what is left/i);
  });

  it("still names the chemistry record the copy lacks when the copy carries the opened file's record of it", () => {
    const { payload } = selectionClipboardContents(stereoDrawing(true), parts, "cut");
    expect(importedOf(payload!.objects[0]!)).toEqual(["p:R"]);
    expect((payload!.warnings ?? []).join(" ")).toMatch(/p:R/);
  });

  it("names nothing when the copy carries both the chemistry record and the opened file's", () => {
    const wholeMolecule = moleculeOf(stereoDrawing(true)).bonds.map(bond => ({ objectId: "m1", kind: "bond" as const, bondId: bond.id }));
    const { payload } = selectionClipboardContents(stereoDrawing(true), wholeMolecule, "copy");
    expect((payload?.warnings ?? []).join(" ")).not.toMatch(/p:R/);
  });

  it("after the committed edit names the record the edit lost, and no other", () => {
    const before = stereoDrawing(false);
    const targets = selectionDeleteTargets(before, parts);
    const { payload } = selectionClipboardContents(before, parts, "cut", targets);
    const after = deleteDocumentSelection(before, targets).document;
    expect(moleculeOf(after).chemistry?.stereochemistry ?? []).not.toContain("p:R");
    expect(cutStereoLossNotes(before, after, payload!).join(" ")).toMatch(/p:R/);
    // Nothing deleted, nothing lost.
    expect(cutStereoLossNotes(before, before, payload!)).toEqual([]);
  });

  it("an opened file's record that stays does not hide the loss of the chemistry record of the same centre", () => {
    const before = stereoDrawing(true);
    const targets = selectionDeleteTargets(before, parts);
    const { payload } = selectionClipboardContents(before, parts, "cut", targets);
    const after = deleteDocumentSelection(before, targets).document;
    expect(moleculeOf(after).compatibility?.unknown.cdxmlAtomStereochemistryByAtomId).toMatchObject({ p: { assignment: "R" } });
    expect(moleculeOf(after).chemistry?.stereochemistry ?? []).not.toContain("p:R");
    expect(cutStereoLossNotes(before, after, payload!).join(" ")).toMatch(/p:R/);
  });

  it("a lost chemistry record is named whatever imported record remains, and an imported record of an untouched centre is not", () => {
    const before = stereoDrawingWith(["p:R"], { c1: { assignment: "S", cdxmlAtomId: "3" } });
    const targets = selectionDeleteTargets(before, parts);
    const { payload } = selectionClipboardContents(before, parts, "cut", targets);
    const after = deleteDocumentSelection(before, targets).document;
    expect(moleculeOf(after).compatibility?.unknown.cdxmlAtomStereochemistryByAtomId).toMatchObject({ c1: { assignment: "S" } });
    const notes = cutStereoLossNotes(before, after, payload!).join(" ");
    expect(notes).toMatch(/\(p:R\)/);
    expect(notes).not.toMatch(/c1:S/);
  });

  it("an imported record that stays on a centre that is no longer stereogenic counts as lost", () => {
    // The file stated R for P; the engine read S, and the edit leaves P with no chemistry record at all.
    const before = stereoDrawingWith(["p:S"], { p: { assignment: "R", cdxmlAtomId: "9" } });
    const targets = selectionDeleteTargets(before, parts);
    const { payload } = selectionClipboardContents(before, parts, "cut", targets);
    const after = deleteDocumentSelection(before, targets).document;
    expect(moleculeOf(after).compatibility?.unknown.cdxmlAtomStereochemistryByAtomId).toMatchObject({ p: { assignment: "R" } });
    expect(moleculeOf(after).chemistry?.stereochemistry ?? []).toEqual([]);
    expect(cutStereoLossNotes(before, after, payload!).join(" ")).toMatch(/p:S, p:R/);
  });

  it("an imported record on a centre that is still stereogenic is no loss", () => {
    const before = stereoDrawing(true);
    const { payload } = selectionClipboardContents(before, parts, "cut");
    // An edit that leaves the molecule and its records as they are.
    const after = insertNativeTextObject(before, { x: 420, y: 400 }, "note");
    expect(moleculeOf(after).chemistry?.stereochemistry).toEqual(["p:R"]);
    expect(cutStereoLossNotes(before, after, payload!)).toEqual([]);
  });
});

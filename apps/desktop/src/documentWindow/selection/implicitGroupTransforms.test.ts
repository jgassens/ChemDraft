// Review of step Q, round 6: Rotate 90 and Flip of selected parts, scoped as Delete and Cut are (a part selection never widens to
// the molecule it is on or the group that molecule sits in), move only the part, or the whole molecule where the single-atom
// exception applies, and never the other members of the enclosing group.
import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import { groupSelectedDocumentObjects, insertNativeTextObject, selectDocumentObjects } from "../../documentWorkflow";
import { metalLigand } from "../../pointerGrid/drawings";
import { flipSelection, rotateSelection90 } from "./nativeSelectionParts";

const objectsOf = (document: ChemDraftDocument) => document.pages[0]!.objects;
const moleculeOf = (document: ChemDraftDocument) =>
  objectsOf(document).find((object): object is MoleculeObject => object.type === "molecule" && object.id === "m1")!;
const atomsAt = (document: ChemDraftDocument, ids: readonly string[]) =>
  ids.map(id => { const atom = moleculeOf(document).atoms.find(candidate => candidate.id === id)!; return [id, atom.x, atom.y]; });
const objectById = (document: ChemDraftDocument, id: string): DocumentObject => objectsOf(document).find(object => object.id === id)!;

/**
 * The metal-ligand molecule m1 and a text note in one group. A click on a part selects its group (`selectDocumentObjects` turns
 * a grouped child into its group), and the open-warnings list also selects the molecule beside it: those are the two
 * selections a part selection can arrive with.
 */
function groupedWithNote(select: "group" | "group and molecule") {
  const base = insertNativeTextObject(metalLigand.build(), { x: 420, y: 400 }, "note");
  const note = objectsOf(base).find(object => object.type === "text")!;
  const pageId = base.pages[0]!.id;
  const grouped = groupSelectedDocumentObjects(selectDocumentObjects(base, pageId, ["m1", note.id]));
  const group = objectsOf(grouped).find(object => object.type === "group")!;
  const selected = select === "group" ? grouped : { ...grouped, selection: { pageId, objectIds: [group.id, "m1"] } };
  return { document: selected, noteId: note.id, groupId: group.id };
}

// The ligand: P and its three methyl carbons, joined to the Pd and Cl that stay.
const ligand = { objectId: "m1", kind: "parts" as const, atomIds: ["p", "c1", "c2", "c3"], bondIds: ["b3", "b4", "b5"] };
const staying = ["pd", "cl"];
const ligandAtoms = ["p", "c1", "c2", "c3"];

describe.each(["group", "group and molecule"] as const)("a part of a molecule in an implicit group (the selection holds the %s)", select => {
  it("Rotate 90 turns the part alone: the rest of the molecule, the note and the group do not move", () => {
    const { document, noteId, groupId } = groupedWithNote(select);
    const turned = rotateSelection90(document, [ligand]);
    expect(turned).not.toBe(document);
    expect(atomsAt(turned, staying)).toEqual(atomsAt(document, staying));
    expect(atomsAt(turned, ligandAtoms)).not.toEqual(atomsAt(document, ligandAtoms));
    // The pivot, the atom the ligand joins the metal at, is where it was.
    expect(atomsAt(turned, ["p"])).toEqual(atomsAt(document, ["p"]));
    expect(objectById(turned, noteId)).toEqual(objectById(document, noteId));
    expect(objectById(turned, groupId)).toEqual(objectById(document, groupId));
    expect(turned.selection.objectIds).toEqual(document.selection.objectIds);
  });

  it.each(["horizontal", "vertical"] as const)("Flip %s mirrors the part alone: the rest of the molecule, the note and the group do not move", axis => {
    const { document, noteId, groupId } = groupedWithNote(select);
    const flipped = flipSelection(document, [ligand], axis);
    expect(flipped).not.toBe(document);
    expect(atomsAt(flipped, staying)).toEqual(atomsAt(document, staying));
    expect(atomsAt(flipped, ligandAtoms)).not.toEqual(atomsAt(document, ligandAtoms));
    expect(objectById(flipped, noteId)).toEqual(objectById(document, noteId));
    expect(objectById(flipped, groupId)).toEqual(objectById(document, groupId));
    expect(flipped.selection.objectIds).toEqual(document.selection.objectIds);
  });
});

describe("one selected atom, where the single-atom exception applies", () => {
  const lone = { objectId: "m1", kind: "atom" as const, atomId: "c1" };

  it.each(["horizontal", "vertical"] as const)("Flip %s of a molecule that is not in a group mirrors the whole molecule, and not the note beside it", axis => {
    const base = insertNativeTextObject(metalLigand.build(), { x: 420, y: 400 }, "note");
    const note = objectsOf(base).find(object => object.type === "text")!;
    const document = selectDocumentObjects(base, base.pages[0]!.id, ["m1"]);
    const flipped = flipSelection(document, [lone], axis);
    const all = moleculeOf(document).atoms.map(({ id }) => id);
    // Every atom off the axis of the whole molecule's bounds moves, the metal and the chloride included.
    expect(atomsAt(flipped, staying)).not.toEqual(atomsAt(document, staying));
    expect(atomsAt(flipped, all)).not.toEqual(atomsAt(document, all));
    expect(objectById(flipped, note.id)).toEqual(objectById(document, note.id));
  });

  it.each(["horizontal", "vertical"] as const)("Flip %s of a molecule in a group never moves the note or the group", axis => {
    const { document, noteId, groupId } = groupedWithNote("group");
    const flipped = flipSelection(document, [lone], axis);
    expect(objectById(flipped, noteId)).toEqual(objectById(document, noteId));
    expect(objectById(flipped, groupId)).toEqual(objectById(document, groupId));
  });

  it("Rotate 90 of a molecule in a group never moves the note or the group", () => {
    const { document, noteId, groupId } = groupedWithNote("group");
    const turned = rotateSelection90(document, [lone]);
    expect(objectById(turned, noteId)).toEqual(objectById(document, noteId));
    expect(objectById(turned, groupId)).toEqual(objectById(document, groupId));
  });
});

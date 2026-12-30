// Review of step Q, round 6: Rotate 90 and Flip of selected parts, scoped as Delete and Cut are (a part selection never widens to
// the molecule it is on or the group that molecule sits in), move only the part, or the whole molecule where the single-atom
// exception applies, and never the other members of the enclosing group. Round 7: the exception holds whichever way the
// molecule's group arrived in the selection, Copy As and Flip read it alike, and Nudge and structure search do not widen a part.
import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import {
  copyAsScopeMolecules, groupSelectedDocumentObjects, insertNativeSingleBondMolecule, insertNativeTextObject, moveCanvasSelectionWithPositions,
  selectDocumentObjects
} from "../../documentWorkflow";
import { metalLigand } from "../../pointerGrid/drawings";
import { structureSearchDocument } from "../../structureSearch";
import { copyAsSelectionDocument, flipSelection, partScopedSelection, rotateSelection90 } from "./nativeSelectionParts";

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

const allAtoms = ["pd", "cl", "p", "c1", "c2", "c3"];
const lone = { objectId: "m1", kind: "atom" as const, atomId: "c1" };
const unchanged = (before: ChemDraftDocument, after: ChemDraftDocument, ids: readonly string[]) =>
  expect(atomsAt(after, ids)).toEqual(atomsAt(before, ids));

describe.each(["group", "group and molecule"] as const)("one selected atom of a molecule in a group (the selection holds the %s)", select => {
  it.each(["horizontal", "vertical"] as const)("Flip %s mirrors the whole molecule exactly, and moves neither the note nor the group", axis => {
    const { document, noteId, groupId } = groupedWithNote(select);
    const flipped = flipSelection(document, [lone], axis);
    // Not "No selected object": the molecule turned, every atom of it.
    expect(flipped).not.toBe(document);
    const before = moleculeOf(document).atoms, after = moleculeOf(flipped).atoms;
    const along = axis === "horizontal" ? "x" : "y", across = axis === "horizontal" ? "y" : "x";
    const sums = before.map(atom => atom[along] + after.find(candidate => candidate.id === atom.id)![along]);
    // A reflection: each atom and its image are the same distance from one axis (the same sum), and nothing moves along it.
    sums.forEach(sum => expect(sum).toBeCloseTo(sums[0]!, 6));
    before.forEach(atom => expect(after.find(candidate => candidate.id === atom.id)![across]).toBeCloseTo(atom[across], 6));
    expect(before.some(atom => Math.abs(atom[along] - after.find(candidate => candidate.id === atom.id)![along]) > 0.01)).toBe(true);
    expect(objectById(flipped, noteId)).toEqual(objectById(document, noteId));
    expect(objectById(flipped, groupId)).toEqual(objectById(document, groupId));
    // The selection is the user's own, untouched.
    expect(flipped.selection).toEqual(document.selection);
  });

  it("Flip of the one atom twice is the identity", () => {
    const { document } = groupedWithNote(select);
    const twice = flipSelection(flipSelection(document, [lone], "horizontal"), [lone], "horizontal");
    moleculeOf(document).atoms.forEach(atom => {
      const back = moleculeOf(twice).atoms.find(candidate => candidate.id === atom.id)!;
      expect(back.x).toBeCloseTo(atom.x, 6);
      expect(back.y).toBeCloseTo(atom.y, 6);
    });
  });

  it("Copy As copies all of the molecule (6 atoms, 5 bonds), and not the note or the group", () => {
    const { document, noteId, groupId } = groupedWithNote(select);
    const scope = copyAsSelectionDocument(document, [lone]);
    expect(scope.refusal).toBeUndefined();
    expect(scope.warnings).toEqual([]);
    const copied = scope.document!;
    expect(copied.selection.objectIds).toEqual(["m1"]);
    expect(copied.selection.objectIds).not.toContain(noteId);
    expect(copied.selection.objectIds).not.toContain(groupId);
    const molecules = copyAsScopeMolecules(copied);
    expect(molecules).toHaveLength(1);
    expect(molecules[0]!.atoms).toHaveLength(6);
    expect(molecules[0]!.bonds).toHaveLength(5);
  });

  it("Rotate 90 of the one atom is a no-op (one atom has nothing to turn about itself): the exception is for Flip and Copy As", () => {
    const { document, noteId, groupId } = groupedWithNote(select);
    const turned = rotateSelection90(document, [lone]);
    unchanged(document, turned, allAtoms);
    expect(objectById(turned, noteId)).toEqual(objectById(document, noteId));
    expect(objectById(turned, groupId)).toEqual(objectById(document, groupId));
    expect(turned.selection).toEqual(document.selection);
  });

  it.each(["horizontal", "vertical"] as const)("parts that cover every atom flip %s as the whole molecule, and the group's note stays", axis => {
    const { document, noteId, groupId } = groupedWithNote(select);
    const every = { objectId: "m1", kind: "parts" as const, atomIds: allAtoms, bondIds: [] };
    const flipped = flipSelection(document, [every], axis);
    const viaOneAtom = flipSelection(document, [lone], axis);
    expect(atomsAt(flipped, allAtoms)).toEqual(atomsAt(viaOneAtom, allAtoms));
    expect(atomsAt(flipped, allAtoms)).not.toEqual(atomsAt(document, allAtoms));
    expect(objectById(flipped, noteId)).toEqual(objectById(document, noteId));
    expect(objectById(flipped, groupId)).toEqual(objectById(document, groupId));
    expect(flipped.selection).toEqual(document.selection);
  });
});

describe("one selected atom of a molecule that is in no group, beside a note that is not selected", () => {
  it.each(["horizontal", "vertical"] as const)("Flip %s mirrors the whole molecule, and not the note beside it", axis => {
    const base = insertNativeTextObject(metalLigand.build(), { x: 420, y: 400 }, "note");
    const note = objectsOf(base).find(object => object.type === "text")!;
    const document = selectDocumentObjects(base, base.pages[0]!.id, ["m1"]);
    const flipped = flipSelection(document, [lone], axis);
    expect(flipped).not.toBe(document);
    // Every atom off the axis of the whole molecule's bounds moves, the metal and the chloride included.
    expect(atomsAt(flipped, staying)).not.toEqual(atomsAt(document, staying));
    expect(atomsAt(flipped, allAtoms)).not.toEqual(atomsAt(document, allAtoms));
    expect(objectById(flipped, note.id)).toEqual(objectById(document, note.id));
  });
});

describe("one selected atom beside another object selected on its own", () => {
  /** The ligand molecule, and a second molecule m2 selected whole beside a click on an atom of m1. */
  function withSecondMolecule() {
    const base = insertNativeSingleBondMolecule(metalLigand.build(), { x: 120, y: 120 });
    const second = objectsOf(base).find(object => object.type === "molecule" && object.id !== "m1")!;
    const selected = selectDocumentObjects(base, base.pages[0]!.id, ["m1", second.id]);
    return { document: selected, second };
  }

  it("is no longer the exception: the atom is a part, and only the other molecule flips whole", () => {
    const { document, second } = withSecondMolecule();
    expect(partScopedSelection(document, [lone]).document.selection.objectIds).toEqual([second.id]);
    const flipped = flipSelection(document, [lone], "horizontal");
    expect(flipped).not.toBe(document);
    // m1 is a part selection of one atom, which mirrors about itself: nothing of m1 moves.
    unchanged(document, flipped, allAtoms);
    expect(objectById(flipped, second.id)).not.toEqual(objectById(document, second.id));
  });

  it("Copy As copies the atom's fragment and the other molecule whole", () => {
    const { document, second } = withSecondMolecule();
    const scope = copyAsSelectionDocument(document, [lone]);
    const molecules = copyAsScopeMolecules(scope.document!);
    expect(molecules.map(molecule => molecule.id).sort()).toEqual(["m1", second.id].sort());
    expect(molecules.find(molecule => molecule.id === "m1")!.atoms.map(atom => atom.id)).toEqual(["c1"]);
  });
});

describe("a part of a molecule in a group, nudged and searched", () => {
  it.each(["group", "group and molecule"] as const)("Nudge moves only the part: the selection holding the %s names no whole object (%s)", select => {
    const { document, noteId, groupId } = groupedWithNote(select);
    const { document: scoped, fragments } = partScopedSelection(document, [ligand]);
    expect(scoped.selection.objectIds).toEqual([]);
    const { document: moved } = moveCanvasSelectionWithPositions(document, fragments, { x: 10, y: 0 }, scoped.selection.objectIds);
    unchanged(document, moved, staying);
    expect(atomsAt(moved, ["p"])).toEqual(atomsAt(document, ["p"]).map(([id, x, y]) => [id, (x as number) + 10, y]));
    expect(objectById(moved, noteId)).toEqual(objectById(document, noteId));
    expect(objectById(moved, groupId)).toEqual(objectById(document, groupId));
    // Moving with the raw selection (the group, and the molecule) is what widened the part to the whole group.
    const widened = moveCanvasSelectionWithPositions(document, fragments, { x: 10, y: 0 }).document;
    expect(objectById(widened, noteId)).not.toEqual(objectById(document, noteId));
  });

  it.each(["group", "group and molecule"] as const)("structure search takes the part's own atoms, never the molecule or the group (%s)", select => {
    const { document } = groupedWithNote(select);
    const search = structureSearchDocument(document, partScopedSelection(document, [ligand]).fragments);
    const molecules = copyAsScopeMolecules(search!);
    expect(molecules).toHaveLength(1);
    expect(molecules[0]!.atoms.map(atom => atom.id).sort()).toEqual([...ligandAtoms].sort());
    // Even handed the raw selection, with the group selected, the part is what is searched.
    expect(copyAsScopeMolecules(structureSearchDocument(document, [ligand])!)[0]!.atoms).toHaveLength(4);
  });
});

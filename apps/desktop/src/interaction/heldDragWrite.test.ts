import { describe, expect, it } from "vitest";
import { applyPatch, type ChemDraftDocument, type DocumentHistory, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { recordHistoryEntry } from "../documentHistoryBudget";
import { applyNativeTemplateToolAtPoint, createPhase4Document } from "../documentWorkflow";
import { firstEntryRecordedOnTop, recordEntriesOnto, withoutPressChanges } from "./heldDragWrite";

function documents(count: number): ChemDraftDocument[] {
  return Array.from({ length: count }, (_, index) => createPhase4Document(`Document ${index}`));
}

describe("firstEntryRecordedOnTop", () => {
  const [a, b, c, d] = documents(4);
  const previous: DocumentHistory = recordHistoryEntry(recordHistoryEntry({ past: [], present: a, future: [] }, a, b), b, c);

  it("finds the entries a write recorded on top of the history it was given", () => {
    expect(firstEntryRecordedOnTop(previous, recordHistoryEntry(previous, c, d))).toBe(2);
  });

  it("finds them on an empty past", () => {
    const empty: DocumentHistory = recordHistoryEntry(previous, c, d);
    const fresh = { ...empty, past: [] };
    expect(firstEntryRecordedOnTop(fresh, recordHistoryEntry(fresh, d, a))).toBe(0);
  });

  it("ignores a navigation, a present replaced in place and a whole new history", () => {
    expect(firstEntryRecordedOnTop(previous, { past: [a], present: b, future: [c] })).toBeUndefined();
    expect(firstEntryRecordedOnTop(previous, { ...previous, present: d })).toBeUndefined();
    expect(firstEntryRecordedOnTop(previous, { past: [d], present: a, future: [] })).toBeUndefined();
    expect(firstEntryRecordedOnTop(previous, previous)).toBeUndefined();
  });
});

describe("recordEntriesOnto", () => {
  it("records each entry in turn, ending on the present", () => {
    const [a, start, preview, written] = documents(4);
    const previous: DocumentHistory = { past: [a], present: preview, future: [] };
    const kept = recordEntriesOnto(previous, [start, preview], written);
    expect(kept.past).toEqual([a, start, preview]);
    expect(kept.past[1]).toBe(start);
    expect(kept.present).toBe(written);
    expect(kept.future).toEqual([]);
  });
});

describe("withoutPressChanges", () => {
  const ring = applyNativeTemplateToolAtPoint(createPhase4Document("Held press"), { x: 200, y: 260 }, "benzene");
  const molecule = ring.pages[0]!.objects[0] as MoleculeObject;
  const replace = (document: ChemDraftDocument, next: MoleculeObject): ChemDraftDocument =>
    applyPatch(document, { op: "updateObject", objectId: next.id, changes: { atoms: next.atoms, bonds: next.bonds } });
  const grown = (base: MoleculeObject, id: string, from: string): MoleculeObject => ({
    ...base,
    atoms: [...base.atoms, { id: `atom_${id}`, element: "C", x: 400, y: 400, formalCharge: 0 }],
    bonds: [...base.bonds, { id: `bond_${id}`, fromAtomId: from, toAtomId: `atom_${id}`, order: "single" } as MoleculeBond]
  });
  const pressed = replace(ring, grown(molecule, "700", "atom_002"));
  const ofMolecule = (document: ChemDraftDocument) => document.pages[0]!.objects.find(object => object.id === molecule.id) as MoleculeObject;

  it("gives the drawing before the press for the preview itself, and the write unchanged where the press changed nothing", () => {
    expect(withoutPressChanges(ring, pressed, pressed)).toBe(ring);
    expect(withoutPressChanges(ring, ring, pressed)).toBe(pressed);
  });

  it("keeps the write's atom on the molecule the press grew, and drops the press's", () => {
    const written = replace(pressed, grown(ofMolecule(pressed), "900", "atom_004"));
    const merged = ofMolecule(withoutPressChanges(ring, pressed, written));
    expect(merged.atoms.map(atom => atom.id)).toEqual([...molecule.atoms.map(atom => atom.id), "atom_900"]);
    expect(merged.bonds.map(bond => bond.id)).toEqual([...molecule.bonds.map(bond => bond.id), "bond_900"]);
    expect(merged.chemistry?.formula).toBe("C7H8");
  });

  it("keeps the write's change to a pre-existing atom, and drops the press's object and selection", () => {
    const changed = { ...ofMolecule(pressed), atoms: ofMolecule(pressed).atoms.map(atom => atom.id === "atom_001" ? { ...atom, element: "N" } : atom) };
    const written = replace(pressed, changed);
    const merged = ofMolecule(withoutPressChanges(ring, pressed, written));
    expect(merged.atoms).toHaveLength(6);
    expect(merged.atoms[0]).toMatchObject({ id: "atom_001", element: "N" });
    expect(merged.atoms.slice(1)).toEqual(molecule.atoms.slice(1));
    expect(merged.bonds).toEqual(molecule.bonds);
  });

  it("removes an object the press added even when the write also changed it, and its id from the selection", () => {
    const addedPress = applyNativeTemplateToolAtPoint(ring, { x: 500, y: 400 }, "benzene");
    const added = addedPress.pages[0]!.objects[1]!;
    expect(addedPress.selection.objectIds).toContain(added.id);
    const written = applyPatch(addedPress, { op: "moveObject", objectId: added.id, x: added.x + 10, y: added.y });
    const merged = withoutPressChanges(ring, addedPress, written);
    expect(merged.pages[0]!.objects.map(object => object.id)).toEqual([molecule.id]);
    expect(merged.selection.objectIds).not.toContain(added.id);
  });
});

import { describe, expect, it } from "vitest";
import { applyPatch, type ChemDraftDocument, type DocumentHistory, type DocumentObject, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { recordHistoryEntry } from "../documentHistoryBudget";
import { applyNativeTemplateToolAtPoint, createPhase4Document, insertNativeSingleBondMolecule } from "../documentWorkflow";
import { firstEntryRecordedOnTop, recordEntriesOnto, withoutPressChanges, type HeldPressMerge } from "./heldDragWrite";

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
  const merged = (result: HeldPressMerge): ChemDraftDocument => {
    if ("refused" in result) throw new Error(`Refused at ${result.refused}.`);
    return result.document;
  };
  const addObject = (document: ChemDraftDocument, object: DocumentObject): ChemDraftDocument =>
    applyPatch(document, { op: "addObject", pageId: document.pages[0]!.id, object });
  const chargeOn = (atomId: string, id = "mark_900"): DocumentObject => ({
    id, type: "electron-mark", markKind: "charge", charge: 1, x: 400, y: 380, width: 8, height: 8, rotation: 0, style: {},
    anchor: { kind: "atom", objectId: molecule.id, atomId }, atomAssociation: "explicit"
  } as DocumentObject);

  it("gives the drawing before the press for the preview itself, and the write unchanged where the press changed nothing", () => {
    expect(merged(withoutPressChanges(ring, pressed, pressed))).toBe(ring);
    expect(merged(withoutPressChanges(ring, ring, pressed))).toBe(pressed);
  });

  it("keeps the write's atom on the molecule the press grew, and drops the press's", () => {
    const written = replace(pressed, grown(ofMolecule(pressed), "900", "atom_004"));
    const after = ofMolecule(merged(withoutPressChanges(ring, pressed, written)));
    expect(after.atoms.map(atom => atom.id)).toEqual([...molecule.atoms.map(atom => atom.id), "atom_900"]);
    expect(after.bonds.map(bond => bond.id)).toEqual([...molecule.bonds.map(bond => bond.id), "bond_900"]);
    expect(after.chemistry?.formula).toBe("C7H8");
  });

  it("keeps the write's change to a pre-existing atom, and drops the press's object and selection", () => {
    const changed = { ...ofMolecule(pressed), atoms: ofMolecule(pressed).atoms.map(atom => atom.id === "atom_001" ? { ...atom, element: "N" } : atom) };
    const written = replace(pressed, changed);
    const after = ofMolecule(merged(withoutPressChanges(ring, pressed, written)));
    expect(after.atoms).toHaveLength(6);
    expect(after.atoms[0]).toMatchObject({ id: "atom_001", element: "N" });
    expect(after.atoms.slice(1)).toEqual(molecule.atoms.slice(1));
    expect(after.bonds).toEqual(molecule.bonds);
  });

  it("drops an object the press added and selected when the write left it as it was, and its id from the selection", () => {
    const addedPress = applyNativeTemplateToolAtPoint(ring, { x: 500, y: 400 }, "benzene");
    const added = addedPress.pages[0]!.objects[1]!;
    expect(addedPress.selection.objectIds).toContain(added.id);
    const written = applyPatch(addedPress, { op: "moveObject", objectId: molecule.id, x: molecule.x + 10, y: molecule.y });
    const result = merged(withoutPressChanges(ring, addedPress, written));
    expect(result.pages[0]!.objects.map(object => object.id)).toEqual([molecule.id]);
    expect(result.selection.objectIds).not.toContain(added.id);
  });

  // Atomic writes (round 3 ruling): a write that uses what only the press added is refused whole.
  it("refuses a write that bonds to an atom the press added", () => {
    const written = replace(pressed, grown(ofMolecule(pressed), "900", "atom_700"));
    expect(withoutPressChanges(ring, pressed, written)).toEqual({ refused: "bond_900" });
  });

  it("refuses a write that changes an atom the press added", () => {
    const live = ofMolecule(pressed);
    const written = replace(pressed, { ...live, atoms: live.atoms.map(atom => atom.id === "atom_700" ? { ...atom, element: "N" } : atom) });
    expect(withoutPressChanges(ring, pressed, written)).toEqual({ refused: "atom_700" });
  });

  it("refuses a write that puts a charge mark on an atom the press added", () => {
    const written = addObject(pressed, chargeOn("atom_700"));
    expect(withoutPressChanges(ring, pressed, written)).toEqual({ refused: molecule.id });
    // The control: the same mark on a ring atom lands.
    const control = merged(withoutPressChanges(ring, pressed, addObject(pressed, chargeOn("atom_001"))));
    expect(control.pages[0]!.objects.map(object => object.id)).toEqual([molecule.id, "mark_900"]);
    expect(ofMolecule(control).atoms).toEqual(molecule.atoms);
  });

  it("refuses a write that changes, groups or reuses the id of an object the press added", () => {
    const addedPress = applyNativeTemplateToolAtPoint(ring, { x: 500, y: 400 }, "benzene");
    const added = addedPress.pages[0]!.objects[1]!;
    const moved = applyPatch(addedPress, { op: "moveObject", objectId: added.id, x: added.x + 10, y: added.y });
    expect(withoutPressChanges(ring, addedPress, moved)).toEqual({ refused: added.id });
    const group = { id: "group_900", type: "group", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
      childObjectIds: [molecule.id, added.id] } as DocumentObject;
    expect(withoutPressChanges(ring, addedPress, addObject(addedPress, group))).toEqual({ refused: added.id });
    // A write not built on the preview that adds its own object under the id the press took.
    const own = { ...(ring.pages[0]!.objects[0] as MoleculeObject), id: added.id, x: 50, y: 50 };
    expect(withoutPressChanges(ring, addedPress, addObject(ring, own))).toEqual({ refused: added.id });
  });

  it("looks each molecule up on its own page when two pages share a molecule id", () => {
    const other = insertNativeSingleBondMolecule(createPhase4Document("Other"), { x: 300, y: 300 });
    const otherMolecule = { ...(other.pages[0]!.objects[0] as MoleculeObject), id: molecule.id };
    const twoPages = (document: ChemDraftDocument): ChemDraftDocument => ({
      ...document, pages: [...document.pages, { ...document.pages[0]!, id: "page_two", objects: [otherMolecule] }]
    });
    const before = twoPages(ring);
    const press = twoPages(pressed);
    const written = { ...press, pages: [replace(pressed, grown(ofMolecule(pressed), "900", "atom_004")).pages[0]!, press.pages[1]!] };
    const result = merged(withoutPressChanges(before, press, written));
    const first = ofMolecule(result);
    expect(first.atoms.map(atom => atom.id)).toEqual([...molecule.atoms.map(atom => atom.id), "atom_900"]);
    expect(first.bonds.map(bond => bond.id)).toEqual([...molecule.bonds.map(bond => bond.id), "bond_900"]);
    expect(first.chemistry?.formula).toBe("C7H8");
    expect(result.pages[1]!.objects).toEqual([otherMolecule]);
    expect(result.pages[1]!.objects[0]).toBe(otherMolecule);
  });
});

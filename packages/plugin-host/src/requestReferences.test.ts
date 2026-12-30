import { describe, expect, it } from "vitest";
import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { assertPreviewReferences, assertRequestReferences } from "./requestReferences";

/** A molecule whose group lists the living atom "a", a dead one, and the marker an edit leaves for an atom lost. */
const molecule = (members: string[]): MoleculeObject => ({
  id: "m", type: "molecule", x: 0, y: 0, width: 100, height: 100, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
  atoms: [{ id: "a", element: "C", x: 10, y: 10, formalCharge: 0 }, { id: "b", element: "O", x: 30, y: 10, formalCharge: 0 }],
  bonds: [{ id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" }],
  superatoms: [{ label: "OMe", atomIds: members, attachmentPoints: [], warnings: [] }], rGroups: [],
  compatibility: { warnings: [], unknown: {} }
});
const documentWith = (object: MoleculeObject): ChemDraftDocument => {
  const empty = createEmptyDocument();
  return applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object });
};

const group = (members: string[], attachmentPoints: MoleculeObject["superatoms"][number]["attachmentPoints"] = []) =>
  [{ label: "OMe", atomIds: members, attachmentPoints, warnings: [] }];
const refused = (before: ChemDraftDocument, after: ChemDraftDocument, edited = ["m"], inserted: string[] = []) =>
  () => assertRequestReferences(before, after, new Set(edited), inserted, () => undefined);

describe("a group's member that is no living atom is ignored only when the molecule already had it before the write", () => {
  it.each([["a dead atom", ["a", "ghost"]], ["the marker of an atom lost before", ["a", "gone"]], ["both", ["a", "ghost", "gone", "gone_"]]])(
    "%s in a group of the molecule the request writes to", (_name, members) => {
      const before = documentWith(molecule(members));
      const after = applyPatch(before, { op: "updateObject", objectId: "m", changes: { x: 5 } });
      expect(refused(before, after)).not.toThrow();
      expect(() => assertPreviewReferences(before.pages[0]!.objects, after.pages[0]!.objects, new Set(["m"]))).not.toThrow();
    });

  it("a request that inserts a molecule with such a group is refused: the plugin wrote the dangling member", () => {
    const empty = createEmptyDocument();
    const after = documentWith(molecule(["a", "ghost"]));
    expect(refused(empty, after, [], ["m"])).toThrow(/Invalid native reference "ghost" in "m"/);
    expect(() => assertPreviewReferences([], after.pages[0]!.objects, new Set(["m"]))).toThrow(/Invalid native reference "ghost"/);
    // The group of a molecule with living atoms only is fine.
    expect(refused(empty, documentWith(molecule(["a", "b"])), [], ["m"])).not.toThrow();
  });

  it("a dangling member the write adds is refused, though the molecule had another stale one before", () => {
    const before = documentWith(molecule(["a", "ghost"]));
    const after = applyPatch(before, { op: "updateObject", objectId: "m", changes: { superatoms: group(["a", "ghost", "fresh"]) } });
    expect(refused(before, after)).toThrow(/Invalid native reference "fresh" in "m"/);
    expect(() => assertPreviewReferences(before.pages[0]!.objects, after.pages[0]!.objects, new Set(["m"]))).toThrow(/"fresh"/);
    const clean = documentWith(molecule(["a", "b"]));
    const written = applyPatch(clean, { op: "updateObject", objectId: "m", changes: { superatoms: group(["a", "nowhere"]) } });
    expect(refused(clean, written)).toThrow(/Invalid native reference "nowhere" in "m"/);
  });

  it("the marker is the host's when the write removed an atom of a group, and a dangling member when it removed none", () => {
    const before = documentWith(molecule(["a", "b"]));
    const removed = applyPatch(before, { op: "updateObject", objectId: "m", changes: { atoms: [before.pages[0]!.objects[0]!].flatMap(object =>
      (object as MoleculeObject).atoms.filter(({ id }) => id === "a")), bonds: [] } });
    expect((removed.pages[0]!.objects[0] as MoleculeObject).superatoms[0]!.atomIds).toEqual(["a", "gone"]);
    expect(refused(before, removed)).not.toThrow();
    const written = applyPatch(before, { op: "updateObject", objectId: "m", changes: { superatoms: group(["a", "b", "gone"]) } });
    expect(refused(before, written)).toThrow(/Invalid native reference "gone" in "m"/);
  });

  it("an attachment, unchanged, to a stale member does not block an unrelated write; a new one does", () => {
    const stale = { kind: "atom" as const, objectId: "m", atomId: "ghost" };
    const object: MoleculeObject = { ...molecule(["a", "ghost"]), superatoms: group(["a", "ghost"], [stale]) };
    const before = documentWith(object);
    const after = applyPatch(before, { op: "updateObject", objectId: "m", changes: { x: 5 } });
    expect(refused(before, after)).not.toThrow();
    expect(() => assertPreviewReferences(before.pages[0]!.objects, after.pages[0]!.objects, new Set(["m"]))).not.toThrow();
    // A new attachment to the same stale member, and to an atom that was never a member, are the plugin's dangling writes.
    const added = applyPatch(before, { op: "updateObject", objectId: "m", changes: { superatoms: group(["a", "ghost"],
      [stale, { kind: "atom", objectId: "m", atomId: "ghost", bondId: "ab" }]) } });
    expect(refused(before, added)).toThrow(/Invalid native reference/);
    const unrelated = applyPatch(before, { op: "updateObject", objectId: "m", changes: { superatoms: group(["a", "ghost"],
      [stale, { kind: "atom", objectId: "m", atomId: "nowhere" }]) } });
    expect(refused(before, unrelated)).toThrow(/Invalid native reference/);
    // On a fresh insertion the same attachment is refused.
    expect(refused(createEmptyDocument(), before, [], ["m"])).toThrow(/Invalid native reference/);
  });
});

describe("the references a molecule keeps", () => {
  it("a bond to an atom the molecule does not have is still refused", () => {
    const before = documentWith(molecule(["a"]));
    const broken: MoleculeObject = { ...molecule(["a"]), bonds: [{ id: "ab", fromAtomId: "a", toAtomId: "nowhere", order: "single" }] };
    const after = { ...before, pages: [{ ...before.pages[0]!, objects: [broken] }] } as ChemDraftDocument;
    expect(() => assertRequestReferences(before, after, new Set(["m"]), [], () => undefined)).toThrow(/Invalid native reference "ab"/);
  });
});

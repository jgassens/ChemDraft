import { describe, expect, it } from "vitest";
import { applyPatch, applyPatches, createEmptyDocument, deserializeDocument, serializeDocument, withoutDeletedPartRecords, type ChemDraftDocument, type DocumentPatch,
  type MoleculeObject } from "./index";

const atom = (id: string) => ({ id, element: "C", x: 0, y: 0, formalCharge: 0 });
const bond = (id: string, fromAtomId: string, toAtomId: string) => ({ id, fromAtomId, toAtomId, order: "single" as const });
const record = (...atomIds: string[]) => ({ atomIds, expanded: atomIds.length > 1, source: { name: "n", attrs: {}, kids: [], text: atomIds.join() } });
const molecule = (changes: Partial<MoleculeObject> = {}): MoleculeObject => ({
  id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
  atoms: ["a", "b", "c"].map(atom), bonds: [bond("ab", "a", "b"), bond("bc", "b", "c")], superatoms: [], rGroups: [],
  compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [record("a"), record("c")], cdxmlAtomIdsByAtomId: { a: "1", b: "2", c: "3" },
    cdxmlBondIdsByBondId: { ab: "4", bc: "5" }, somethingElse: { c: "kept" } } },
  ...changes
});
const withoutC = { atoms: ["a", "b"].map(atom), bonds: [bond("ab", "a", "b")] };
const drawn = (object: MoleculeObject): ChemDraftDocument => {
  const document = createEmptyDocument();
  return applyPatch(document, { op: "addObject", pageId: document.pages[0]!.id, object });
};
const stored = (document: ChemDraftDocument) => (document.pages[0]!.objects[0] as MoleculeObject).compatibility!.unknown;
const left = { cdxmlAbbreviations: [record("a")], cdxmlAtomIdsByAtomId: { a: "1", b: "2" }, cdxmlBondIdsByBondId: { ab: "4" }, somethingElse: { c: "kept" } };

describe("file records of deleted atoms are dropped", () => {
  it("by the patch that deletes them, and the document before it keeps them", () => {
    const before = drawn(molecule()), after = applyPatch(before, { op: "updateObject", objectId: "m", changes: withoutC });
    expect(stored(after)).toEqual(left);
    expect(stored(before)).toEqual(molecule().compatibility!.unknown);
  });

  it("by the patch that adds a molecule with them, and when a file with them is read", () => {
    expect(stored(drawn(molecule(withoutC)))).toEqual(left);
    const file = JSON.parse(serializeDocument(drawn(molecule())));
    Object.assign(file.pages[0].objects[0], withoutC);
    expect(stored(deserializeDocument(JSON.stringify(file)))).toEqual(left);
  });

  it("and the records that come with a molecule replaced as a whole in one patch stay", () => {
    const own = record("d", "b"), unknown = { cdxmlAbbreviations: [record("c"), own], cdxmlAtomIdsByAtomId: { b: "12", c: "3", d: "14" }, cdxmlBondIdsByBondId: { ab: "4", bd: "15" } };
    const after = applyPatch(drawn(molecule()), { op: "updateObject", objectId: "m", changes: {
      atoms: ["b", "d"].map(atom), bonds: [bond("bd", "b", "d")], compatibility: { warnings: [], unknown } } });
    expect(stored(after)).toEqual({ cdxmlAbbreviations: [own], cdxmlAtomIdsByAtomId: { b: "12", d: "14" }, cdxmlBondIdsByBondId: { bd: "15" } });
  });

  const update = (changes: Partial<MoleculeObject>): DocumentPatch => ({ op: "updateObject", objectId: "m", changes });
  const grownToD = { atoms: ["a", "b", "c", "d"].map(atom), bonds: [bond("ab", "a", "b"), bond("bc", "b", "c"), bond("cd", "c", "d")] };
  const colors = { atomLabelColors: { d: "red" }, bondColors: { cd: "red" } };

  it.each(["before", "after"])("but not a colour that comes %s the patch of the same batch that adds its atom", order => {
    const batch = [update({ style: colors }), update(grownToD)];
    const before = drawn(molecule()), was = serializeDocument(before);
    const after = applyPatches(before, order === "before" ? batch : [...batch].reverse());
    expect((after.pages[0]!.objects[0] as MoleculeObject).style).toEqual(colors);
    expect(serializeDocument(before)).toBe(was);
  });

  it("so a colour whose atom never comes goes at the end of the batch, also from a molecule the batch added", () => {
    const document = createEmptyDocument();
    const after = applyPatches(document, [{ op: "addObject", pageId: document.pages[0]!.id, object: molecule() }, update({ style: colors })]);
    expect((after.pages[0]!.objects[0] as MoleculeObject).style).toEqual({});
  });

  it("and an atom given a deleted one's number later in the same batch takes none of its records", () => {
    const before = drawn(molecule({ style: { atomLabelColors: { a: "blue", c: "red" }, bondColors: { bc: "red" } },
      superatoms: [{ label: "G", atomIds: ["b", "c"], attachmentPoints: [], warnings: [] }] })), was = serializeDocument(before);
    const after = applyPatches(before, [update(withoutC), update({ atoms: molecule().atoms, bonds: molecule().bonds })]);
    const object = after.pages[0]!.objects[0] as MoleculeObject;
    expect(stored(after)).toEqual(left);
    expect(object.style).toEqual({ atomLabelColors: { a: "blue" } });
    expect(object.superatoms).toEqual([{ label: "G", atomIds: ["b", "gone"], attachmentPoints: [], warnings: [] }]);
    expect(serializeDocument(before)).toBe(was);
  });

  it("and a group or source node goes with its atoms within a batch, the ones kept still naming their group", () => {
    const group = (label: string, atomId: string) => ({ label, atomIds: [atomId], attachmentPoints: [], warnings: [] });
    const before = drawn(molecule({ superatoms: [group("C", "c"), group("A", "a"), group("B", "b")], compatibility: { warnings: [],
      unknown: { cdxmlAbbreviations: ["c", "a", "b"].map((id, superatomIndex) => ({ ...record(id), superatomIndex })) } } }));
    const after = applyPatches(before, [update(withoutC), update({ atoms: molecule().atoms })]);
    expect(stored(after)).toEqual({ cdxmlAbbreviations: ["a", "b"].map((id, superatomIndex) => ({ ...record(id), superatomIndex })) });
  });

  it("and a molecule with nothing to drop stays equal, empty records included", () => {
    const whole = molecule({ rGroups: [{ label: "R", querySemantics: "unknown", attachmentPoints: [], warnings: [] }], style: { atomLabelColors: {} },
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [], cdxmlAtomIdsByAtomId: {} } } });
    expect(withoutDeletedPartRecords(whole)).toEqual(whole);
    expect(withoutDeletedPartRecords(molecule())).toEqual(molecule());
    const { compatibility: _none, ...plain } = molecule();
    expect(withoutDeletedPartRecords(plain)).toEqual(plain);
  });

  it("and a group that lost an atom stays marked, however often it is cleaned", () => {
    const lost = withoutDeletedPartRecords(molecule({ ...withoutC, superatoms: [{ label: "G", atomIds: ["b", "c"], expandedStructure: "x",
      expandedStructureFormat: "smiles", attachmentPoints: [{ kind: "atom", objectId: "m", atomId: "c" }], warnings: [] }] }));
    expect(lost.superatoms).toEqual([{ label: "G", atomIds: ["b", "gone"], attachmentPoints: [], warnings: [] }]);
    expect(withoutDeletedPartRecords(lost)).toEqual(lost);
  });
});

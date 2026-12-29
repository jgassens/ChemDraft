import { describe, expect, it } from "vitest";
import { applyPatch, applyPatches, createEmptyDocument, deserializeDocument, readDocument, serializeDocument, withoutDeletedPartRecords,
  type ChemDraftDocument, type DocumentPatch, type MoleculeObject } from "./index";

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

describe("the cleaning is timid: it deletes only a record ChemDraft writes, of a part certainly gone", () => {
  const update = (changes: Partial<MoleculeObject>): DocumentPatch => ({ op: "updateObject", objectId: "m", changes });
  const plain = (changes: Partial<MoleculeObject> = {}) => molecule({ compatibility: { warnings: [], unknown: {} }, ...changes });
  type Anchor = MoleculeObject["rGroups"][number]["attachmentPoints"][number];
  const rGroup = (...attachmentPoints: Anchor[]) => ({ label: "R1", querySemantics: "unknown" as const, attachmentPoints, warnings: [] });

  it("an anchor whose own part is there stays, without only a dead secondary id", () => {
    const cleaned = withoutDeletedPartRecords(plain({ ...withoutC,
      rGroups: [rGroup({ kind: "atom", objectId: "m", atomId: "a", bondId: "bc" }), rGroup({ kind: "bond", objectId: "m", bondId: "ab", atomId: "c" })],
      superatoms: [{ label: "G", atomIds: ["a", "b"], attachmentPoints: [{ kind: "atom", objectId: "m", atomId: "b", bondId: "bc" }], warnings: [] }] }));
    expect(cleaned.rGroups.map(({ attachmentPoints }) => attachmentPoints)).toEqual([
      [{ kind: "atom", objectId: "m", atomId: "a" }], [{ kind: "bond", objectId: "m", bondId: "ab" }]]);
    expect(cleaned.superatoms[0]!.attachmentPoints).toEqual([{ kind: "atom", objectId: "m", atomId: "b" }]);
  });

  it("an anchor whose own part is gone goes, and an R-group left with none goes; one naming another object or of another kind stays", () => {
    const other: Anchor = { kind: "atom", objectId: "elsewhere", atomId: "c" }, point: Anchor = { kind: "point", point: { x: 1, y: 2 }, atomId: "c" };
    const cleaned = withoutDeletedPartRecords(plain({ ...withoutC, rGroups: [rGroup({ kind: "atom", objectId: "m", atomId: "c" }),
      rGroup({ kind: "bond", objectId: "m", bondId: "bc" }, other, point)] }));
    expect(cleaned.rGroups).toEqual([rGroup(other, point)]);
  });

  it("a plugin's or a newer version's map stays as it is, whatever its name ends with", () => {
    const unknown = { pluginNotesByAtomId: { c: "note" }, futureMarksByBondId: { bc: 1 }, "org.example.plugin": { notesByAtomId: { c: "x" } },
      // A map ChemDraft keeps in `style`, met in the bag, is not ChemDraft's there.
      atomLabelColors: { c: "red" } };
    const cleaned = withoutDeletedPartRecords(plain({ ...withoutC, compatibility: { warnings: [], unknown } }));
    expect(cleaned.compatibility!.unknown).toEqual(unknown);
  });

  it("an entry of a known map whose value is of another shape than ChemDraft writes stays", () => {
    const cleaned = withoutDeletedPartRecords(plain({ ...withoutC, style: { atomLabelColors: { c: { future: "gradient" }, a: "red" } } }));
    expect(cleaned.style).toEqual({ atomLabelColors: { c: { future: "gradient" }, a: "red" } });
  });

  it("a label end keeps every field but a dead atomId", () => {
    const ends = [{ text: "CO", atomId: "c", side: "left" }, { text: "NH", atomId: "a" }] as unknown as MoleculeObject["atoms"][number]["labelEnds"];
    const cleaned = withoutDeletedPartRecords(plain({ atoms: [atom("a"), { ...atom("b"), labelEnds: ends }], bonds: [bond("ab", "a", "b")] }));
    expect(cleaned.atoms[1]!.labelEnds).toEqual([{ text: "CO", side: "left" }, { text: "NH", atomId: "a" }]);
  });

  it("an id-qualified stereo entry of an atom that is gone goes, with a warning naming it; every other entry stays", () => {
    const stereochemistry = ["a:R", "c:S", "atom 3 (R)", "c:E", "1 unspecified stereocenter"];
    const chemistry = { isotopeLabels: [], stereochemistry, warnings: [] };
    expect(withoutDeletedPartRecords(plain({ ...withoutC, chemistry })).chemistry!.stereochemistry)
      .toEqual(["a:R", "atom 3 (R)", "c:E", "1 unspecified stereocenter"]);
    const file = JSON.parse(serializeDocument(drawn(plain({ chemistry }))));
    Object.assign(file.pages[0].objects[0], withoutC);
    const read = readDocument(file);
    expect((read.document.pages[0]!.objects[0] as MoleculeObject).chemistry!.stereochemistry).not.toContain("c:S");
    expect(read.warnings).toContainEqual(expect.objectContaining({ code: "NATIVE_DELETED_PART_RECORDS_RETIRED",
      message: expect.stringContaining("stereochemistry of atom c (chemistry.stereochemistry)") }));
  });

  it("a source bond record whose bond is there stays as it is, even with other ends", () => {
    const unknown = { cdxmlAbbreviationBonds: { "4": "ab a c", "5": "bc b c" } };
    const cleaned = withoutDeletedPartRecords(plain({ ...withoutC, compatibility: { warnings: [], unknown } }));
    expect(cleaned.compatibility!.unknown).toEqual({ cdxmlAbbreviationBonds: { "4": "ab a c", "5": "gone" } });
  });

  it("within a batch, a molecule the batch added is the state before the batch for its later removals", () => {
    const document = createEmptyDocument();
    const added = molecule({ style: { atomLabelColors: { a: "blue", c: "red" } }, compatibility: { warnings: [], unknown: {} } });
    const after = applyPatches(document, [{ op: "addObject", pageId: document.pages[0]!.id, object: added }, update(withoutC),
      update({ atoms: molecule().atoms, bonds: molecule().bonds })]);
    expect((after.pages[0]!.objects[0] as MoleculeObject).style).toEqual({ atomLabelColors: { a: "blue" } });
  });

  it("within a batch, the flat position of an atom the batch removed does not pass to the atom it adds under that number", () => {
    const flatDrawing = { v: 1, atoms: { a: [0, 0], b: [10, 0], c: [20, 0] }, joined: [{ c: [5, 5] }], graph: "g", seen: "s" };
    const before = drawn(molecule({ compatibility: { warnings: [], unknown: { flatDrawing } } }));
    const unknownOf = (document: ChemDraftDocument) => (document.pages[0]!.objects[0] as MoleculeObject).compatibility!.unknown;
    const again = applyPatches(before, [update(withoutC), update({ atoms: molecule().atoms, bonds: molecule().bonds })]);
    expect(unknownOf(again).flatDrawing).toEqual({ ...flatDrawing, atoms: { a: [0, 0], b: [10, 0] }, joined: [{}] });
    // Deleted and not given out again, the number stays named and reserved, and the position stays with it.
    expect(unknownOf(applyPatch(before, update(withoutC))).flatDrawing).toEqual(flatDrawing);
  });

  it("a batch that removes and re-adds every member of one 10,000-atom group reads each group and record once", () => {
    const count = 10_000, ids = Array.from({ length: count }, (_, index) => `atom_${index}`);
    const atoms = ids.map(atom), bonds = ids.slice(1).map((id, index) => bond(`bond_${index}`, ids[index]!, id));
    const big = drawn(molecule({ atoms, bonds, superatoms: [{ label: "Big", atomIds: ids, attachmentPoints: [], warnings: [] }],
      style: { atomLabelColors: Object.fromEntries(ids.map(id => [id, "red"])) },
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [{ atomIds: ids, expanded: true, superatomIndex: 0, source: record().source }] } } }));
    let fastest = Infinity, after = big;
    for (let run = 0; run < 2; run += 1) {
      const start = performance.now();
      after = applyPatches(big, [update({ atoms: atoms.slice(0, 1), bonds: [] }), update({ atoms, bonds })]);
      fastest = Math.min(fastest, performance.now() - start);
    }
    const object = after.pages[0]!.objects[0] as MoleculeObject;
    expect(object.superatoms[0]!.atomIds).toEqual([ids[0], "gone"]);
    expect(Object.keys(object.style.atomLabelColors as object)).toEqual([ids[0]]);
    // About 50 ms; one canonical reading of the whole group per member took about 3 s.
    expect(fastest).toBeLessThan(1_000);
  });
});

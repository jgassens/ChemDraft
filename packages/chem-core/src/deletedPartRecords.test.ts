import { describe, expect, it } from "vitest";
import { PART_RECORD_KINDS, applyPatch, applyPatches, createEmptyDocument, deserializeDocument, isGroupSourceRecord, moleculeToMolfileV3000,
  readDocument, serializeDocument, withoutDeletedPartRecords, type ChemDraftDocument, type DocumentPatch, type MoleculeObject, type RetiredPartRecord } from "./index";

const atom = (id: string) => ({ id, element: "C", x: 0, y: 0, formalCharge: 0 });
const bond = (id: string, fromAtomId: string, toAtomId: string) => ({ id, fromAtomId, toAtomId, order: "single" as const });
/** A source record as cdx-compat writes it for a plain node, told apart by its id. */
const record = (...atomIds: string[]) => ({ atomIds, expanded: atomIds.length > 1,
  source: { name: "n", attrs: atomIds.length ? { id: atomIds.join().split("").map(char => char.charCodeAt(0)).join("") } : {}, kids: [], text: "" } });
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

  it("but not by the patch that adds a molecule with them, nor when a file with them is read: nothing removed them", () => {
    const stale = molecule(withoutC);
    expect(stored(drawn(stale))).toEqual(stale.compatibility!.unknown);
    const file = JSON.parse(serializeDocument(drawn(molecule())));
    Object.assign(file.pages[0].objects[0], withoutC);
    const read = readDocument(file);
    expect(stored(read.document)).toEqual(stale.compatibility!.unknown);
    expect(read.warnings).toEqual([]);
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

  it("and a colour written for an atom no patch removed stays, its number reserved", () => {
    const document = createEmptyDocument();
    const after = applyPatches(document, [{ op: "addObject", pageId: document.pages[0]!.id, object: molecule() }, update({ style: colors })]);
    expect((after.pages[0]!.objects[0] as MoleculeObject).style).toEqual(colors);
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
    const hidden = moleculeToMolfileV3000(molecule(), { kekuleBondOrders: new Map() }).contents;
    const lost = withoutDeletedPartRecords(molecule({ ...withoutC, superatoms: [{ label: "G", atomIds: ["b", "c"], expandedStructure: hidden,
      expandedStructureFormat: "molfile-v3000", attachmentPoints: [{ kind: "atom", objectId: "m", atomId: "c" }], warnings: [] }] }));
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

  it("a label end keeps its text and its other end, without only a dead atomId (a field of a newer version is kept in the read-edit-save test of oldFileRecords.test.ts)", () => {
    const ends = [{ text: "CO", atomId: "c" }, { text: "NH", atomId: "a" }];
    const cleaned = withoutDeletedPartRecords(plain({ atoms: [atom("a"), { ...atom("b"), labelEnds: ends }], bonds: [bond("ab", "a", "b")] }));
    expect(cleaned.atoms[1]!.labelEnds).toEqual([{ text: "CO" }, { text: "NH", atomId: "a" }]);
  });

  it("an id-qualified stereo entry of a deleted atom goes without a warning; every other entry stays", () => {
    const stereochemistry = ["a:R", "c:S", "atom 3 (R)", "c:E", "1 unspecified stereocenter"];
    const chemistry = { isotopeLabels: [], stereochemistry, warnings: [] };
    const after = applyPatch(drawn(plain({ chemistry })), update(withoutC)).pages[0]!.objects[0] as MoleculeObject;
    expect(after.chemistry!.stereochemistry).toEqual(["a:R", "atom 3 (R)", "c:E", "1 unspecified stereocenter"]);
    expect(after.compatibility!.warnings).toEqual([]);
    // Opened with c already gone, the file keeps its entry.
    const file = JSON.parse(serializeDocument(drawn(plain({ chemistry }))));
    Object.assign(file.pages[0].objects[0], withoutC);
    expect((readDocument(file).document.pages[0]!.objects[0] as MoleculeObject).chemistry!.stereochemistry).toEqual(stereochemistry);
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

  it("a living atom whose id is the marker's is a member like any other, and the marker is another", () => {
    const atoms = [atom("gone"), atom("gone_")], group = { label: "G", atomIds: ["gone", "dead"], attachmentPoints: [], warnings: [] };
    const before = drawn(plain({ atoms: [...atoms, atom("dead")], bonds: [], superatoms: [group] }));
    const opened = applyPatch(before, update({ atoms: atoms.slice(0, 1) })).pages[0]!.objects[0] as MoleculeObject;
    expect(opened.superatoms).toEqual([{ ...group, atomIds: ["gone", "gone_"] }]);
    expect(withoutDeletedPartRecords(opened)).toBe(opened);
    // Both "gone" and "gone_" alive: both stay.
    const both = withoutDeletedPartRecords(plain({ atoms, bonds: [], superatoms: [{ ...group, atomIds: ["gone", "gone_", "dead"] }] }));
    expect(both.superatoms[0]!.atomIds).toEqual(["gone", "gone_", "gone__"]);
    expect(withoutDeletedPartRecords(both)).toBe(both);
  });

  it("a group with only living members is unchanged", () => {
    const whole = plain({ superatoms: [{ label: "G", atomIds: ["a", "b"], expandedStructure: "CC", expandedStructureFormat: "smiles",
      attachmentPoints: [], warnings: [] }] });
    expect(withoutDeletedPartRecords(whole)).toBe(whole);
  });

  it.each([
    ["no graph or seen, a position that is no pair, a field more", { v: 1, atoms: { b: { plugin: "keep" } }, future: { keep: true } }],
    ["a field more", { v: 1, atoms: { b: [10, 0] }, graph: "g", seen: "s", future: { keep: true } }],
    ["no seen", { v: 1, atoms: { b: [10, 0] }, graph: "g" }],
    ["a position of three numbers", { v: 1, atoms: { b: [10, 0, 0] }, graph: "g", seen: "s" }],
    ["a joined drawing that is no map of positions", { v: 1, atoms: { b: [10, 0] }, joined: [{ b: "x" }], graph: "g", seen: "s" }],
    ["another version", { v: 2, atoms: { b: [10, 0] }, graph: "g", seen: "s" }]
  ])("a flat drawing in another shape than written stays as it is within a batch: %s", (_name, flatDrawing) => {
    const before = drawn(plain({ compatibility: { warnings: [], unknown: { flatDrawing } } }));
    const again = applyPatches(before, [update({ atoms: [atom("a"), atom("c")], bonds: [] }),
      update({ atoms: molecule().atoms, bonds: molecule().bonds })]);
    expect((again.pages[0]!.objects[0] as MoleculeObject).compatibility!.unknown.flatDrawing).toEqual(flatDrawing);
  });

  it("a written flat drawing is left alone when the one before the batch is in another shape", () => {
    const written = { v: 1, atoms: { b: [10, 0] }, graph: "g", seen: "s" };
    const before = drawn(plain({ compatibility: { warnings: [], unknown: { flatDrawing: { ...written, future: true } } } }));
    const again = applyPatches(before, [update({ atoms: [atom("a"), atom("c")], bonds: [] }),
      update({ atoms: molecule().atoms, bonds: molecule().bonds, compatibility: { warnings: [], unknown: { flatDrawing: written } } })]);
    expect((again.pages[0]!.objects[0] as MoleculeObject).compatibility!.unknown.flatDrawing).toEqual(written);
  });

  it("a batch that removes the first member of one 10,000-atom group retires its source record, and reads each group and record once", () => {
    const count = 10_000, ids = Array.from({ length: count }, (_, index) => `atom_${index}`);
    const atoms = ids.map(atom), bonds = ids.slice(1).map((id, index) => bond(`bond_${index}`, ids[index]!, id));
    const big = drawn(molecule({ atoms, bonds, superatoms: [{ label: "Big", atomIds: ids, attachmentPoints: [], warnings: [] }],
      style: { atomLabelColors: Object.fromEntries(ids.map(id => [id, "red"])) },
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [{ atomIds: ids, expanded: true, superatomIndex: 0, source: record().source }],
        cdxmlAbbreviationBonds: Object.fromEntries(bonds.map(({ id, fromAtomId, toAtomId }, index) => [String(index), `${id} ${fromAtomId} ${toAtomId}`])) } } }));
    let fastest = Infinity, after = big;
    for (let run = 0; run < 2; run += 1) {
      const start = performance.now();
      // The first member goes with the bond that joined it to the second.
      after = applyPatches(big, [update({ atoms: atoms.slice(1), bonds: bonds.slice(1) })]);
      fastest = Math.min(fastest, performance.now() - start);
    }
    const object = after.pages[0]!.objects[0] as MoleculeObject;
    expect(object.superatoms[0]!.atomIds).toEqual([...ids.slice(1), "gone"]);
    // The source record named the first member, so it goes, and so does the first member's colour and bond key.
    expect(object.compatibility!.unknown.cdxmlAbbreviations).toBeUndefined();
    expect(Object.keys(object.style.atomLabelColors as object)).toEqual(ids.slice(1));
    const keys = object.compatibility!.unknown.cdxmlAbbreviationBonds as Record<string, string>;
    expect(keys["0"]).toBe("gone");
    expect(keys["1"]).toBe(`bond_1 ${ids[1]} ${ids[2]}`);
    // About 50 ms; one canonical reading of the whole group per member took about 3 s.
    expect(fastest).toBeLessThan(1_000);
  });
});

describe("the cleaning reads only what ChemDraft writes, in the shape it writes it, and keeps all else as it is", () => {
  const plain = (unknown: Record<string, unknown>, style: Record<string, unknown> = {}, changes: Partial<MoleculeObject> = {}) =>
    molecule({ ...withoutC, style: style as MoleculeObject["style"], compatibility: { warnings: [], unknown }, ...changes });

  /** One value of the shape ChemDraft writes in a map of `kind`, found among the shapes there are. */
  const written = (kind: { accepts: (value: unknown) => boolean }) => [{ assignment: "R", cdxmlAtomId: "5" }, { fromAtomId: "a", toAtomId: "b" }, "x", 1, true]
    .find(value => kind.accepts({ c: value }) || kind.accepts([value]));

  it.each([...PART_RECORD_KINDS])("%s: written as ChemDraft writes it, a record of a part that is gone goes; in any other shape, it stays whole", (key, kind) => {
    const entry = written(kind);
    expect(entry, "a shape of this kind").not.toBeUndefined();
    const holder = (value: unknown) => kind.holder === "style" ? plain({}, { [key]: value }) : plain({ [key]: value });
    const read = (cleaned: MoleculeObject) => kind.holder === "style" ? cleaned.style[key] : cleaned.compatibility!.unknown[key];
    const live = kind.part === "atom" ? "a" : "ab", dead = kind.part === "atom" ? "c" : "bc";
    if (kind.shape === "list") {
      expect(read(withoutDeletedPartRecords(holder([live, dead])))).toEqual([live]);
      // a list whose entry is not text is a newer version's: all of it stays
      const future = [live, dead, { future: dead }];
      expect(read(withoutDeletedPartRecords(holder(future)))).toEqual(future);
    } else {
      expect(read(withoutDeletedPartRecords(holder({ [live]: entry, [dead]: entry })))).toEqual({ [live]: entry });
      // {version, entries} where the map is written, and a map with one entry of another shape, stay whole
      for (const future of [{ version: 2, entries: { [dead]: entry } }, { [live]: entry, [dead]: entry, extra: { future: "gradient" } }]) {
        const original = holder(future);
        expect(withoutDeletedPartRecords(original)).toBe(original);
      }
    }
  });

  it("cdxmlAtomIdsByAtomId as { version: 2, entries: { a: '7' } } is kept verbatim, and reserved", () => {
    const unknown = { cdxmlAtomIdsByAtomId: { version: 2, entries: { a: "7", c: "9" } } };
    const original = plain(unknown);
    expect(withoutDeletedPartRecords(original)).toBe(original);
  });

  it("a source record that merely has a list of atom ids is kept, and one in the shape cdx-compat writes is read", () => {
    const merely = { atomIds: ["c"] }, alsoMerely = { atomIds: ["c"], expanded: true }, written = record("c");
    expect(isGroupSourceRecord(merely)).toBe(false);
    expect(isGroupSourceRecord(alsoMerely)).toBe(false);
    expect(isGroupSourceRecord(written)).toBe(true);
    expect(isGroupSourceRecord({ ...written, sourceNode: { name: "n", attributes: {}, children: [] }, superatomIndex: 0 })).toBe(true);
    expect(isGroupSourceRecord({ ...written, sourceNode: { name: "n" } })).toBe(false);
    const cleaned = withoutDeletedPartRecords(plain({ cdxmlAbbreviations: [merely, alsoMerely, written, record("a")] }));
    expect(cleaned.compatibility!.unknown.cdxmlAbbreviations).toEqual([merely, alsoMerely, record("a")]);
  });

  describe("a source bond key is \"bond atom atom\", and any of the three may hold a space", () => {
    const spaced = { atoms: [atom("a"), atom("b"), atom("x y"), atom("z")],
      bonds: [bond("link 1", "a", "b"), bond("link", "x y", "z"), bond("bc", "b", "x y")] };
    const sources = (bonds: Record<string, string>) => plain({ cdxmlAbbreviationBonds: bonds }, {}, spaced);
    const keys = (cleaned: MoleculeObject) => cleaned.compatibility!.unknown.cdxmlAbbreviationBonds;

    it("the key of a living bond, in its serialized form, stays, whatever spaces its ids hold", () => {
      const stays = { "1": "link 1 a b", "2": "link x y z", "3": "bc b x y" };
      expect(keys(withoutDeletedPartRecords(sources(stays)))).toEqual(stays);
    });

    it("a key no living bond's id begins goes; an empty one and \"gone\" are left", () => {
      const cleaned = withoutDeletedPartRecords(sources({ "1": "link 1 a b", "2": "dead 1 a b", "3": "", "4": "gone" }));
      expect(keys(cleaned)).toEqual({ "1": "link 1 a b", "2": "gone", "3": "", "4": "gone" });
    });

    it("a key that a living bond's id begins is ambiguous, and stays: it may be that bond with other ends, or a dead bond whose id begins the same", () => {
      // "link 1 q r" could be bond "link 1" (alive) with other atoms, and "link 7 q r" bond "link" with atoms "7 q" and "r"
      const ambiguous = { "1": "link 1 q r", "2": "link 7 q r", "3": "bc b q" };
      expect(keys(withoutDeletedPartRecords(sources(ambiguous)))).toEqual(ambiguous);
    });

    it("a living bond whose id holds a space keeps its key, though the first word of the key names no bond", () => {
      const onlyLink1 = plain({ cdxmlAbbreviationBonds: { "1": "link 1 a b", "2": "link 2 a b", "3": "link a b" } }, {},
        { atoms: [atom("a"), atom("b")], bonds: [bond("link 1", "a", "b")] });
      // "link 2 a b" and "link a b" begin with no id of a living bond ("link 1"), so they go; "link 1 a b" is its bond's whole key.
      // Read by its first word, "link", the living bond's own key named no bond, and went.
      expect(keys(withoutDeletedPartRecords(onlyLink1))).toEqual({ "1": "link 1 a b", "2": "gone", "3": "gone" });
    });

    it("within a batch, a bond given a removed one's number does not inherit its key, whatever spaces it holds", () => {
      const before = drawn(plain({ cdxmlAbbreviationBonds: { "1": "link 1 a b" } }, {}, { atoms: [atom("a"), atom("b")], bonds: [bond("link 1", "a", "b")] }));
      const again = applyPatches(before, [{ op: "updateObject", objectId: "m", changes: { atoms: [atom("a")], bonds: [] } },
        { op: "updateObject", objectId: "m", changes: { atoms: [atom("a"), atom("b")], bonds: [bond("link 1", "a", "b")] } }]);
      expect(stored(again).cdxmlAbbreviationBonds).toEqual({ "1": "gone" });
    });
  });
});

describe("an edit acts only on the atoms and bonds it removed, never on what was already stale when the file was opened", () => {
  const stale: Partial<MoleculeObject> = {
    atoms: [{ ...atom("a"), labelBondSide: { side: "left", atomId: "dead" }, labelEnds: [{ text: "CO", atomId: "dead" }, { text: "NH", atomId: "b" }] }, atom("b"), atom("c")],
    bonds: [bond("ab", "a", "b"), bond("bc", "b", "c")],
    superatoms: [{ label: "Half", atomIds: ["a", "dead"], expandedStructure: "[13CH3]O", expandedStructureFormat: "smiles",
      attachmentPoints: [{ kind: "atom", objectId: "m", atomId: "dead" }], warnings: [] }],
    style: { atomLabelColors: { dead: "red" }, bondColors: { deadBond: "red" } },
    compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [record("dead")], atomQueryIds: ["dead"],
      cdxmlAbbreviationBonds: { "1": "deadBond a dead" } } }
  };
  const opened = () => {
    const file = JSON.parse(serializeDocument(drawn(molecule())));
    file.pages[0].objects[0] = JSON.parse(JSON.stringify(molecule(stale)));
    return readDocument(file);
  };
  const moleculeOf = (document: ChemDraftDocument) => document.pages[0]!.objects[0] as MoleculeObject;

  it("opening changes nothing and warns of nothing", () => {
    const read = opened();
    expect(moleculeOf(read.document)).toEqual(molecule(stale));
    expect(read.warnings).toEqual([]);
  });

  it("deleting an atom no stale record names leaves them all, the half group and its structure included", () => {
    const after = moleculeOf(applyPatch(opened().document, { op: "updateObject", objectId: "m",
      changes: { atoms: molecule(stale).atoms.slice(0, 2), bonds: [bond("ab", "a", "b")] } }));
    expect(after.superatoms).toEqual(stale.superatoms);
    expect(after.style).toEqual(stale.style);
    expect(after.atoms).toEqual(stale.atoms!.slice(0, 2));
    expect(after.compatibility).toEqual(stale.compatibility);
  });

  it("also when the edit adds and removes an atom under the number a stale record names", () => {
    const read = opened().document, atoms = moleculeOf(read).atoms;
    const after = moleculeOf(applyPatches(read, [{ op: "updateObject", objectId: "m", changes: { atoms: [...atoms, atom("dead")] } },
      { op: "updateObject", objectId: "m", changes: { atoms } }]));
    expect(after).toEqual(molecule(stale));
  });

  it("deleting a living atom of the half group removes its structure and reports it, and only the deleted atom's records; no warning is stored", () => {
    const retired: RetiredPartRecord[] = [];
    const after = moleculeOf(applyPatch(opened().document, { op: "updateObject", objectId: "m",
      changes: { atoms: molecule(stale).atoms.slice(1), bonds: [bond("bc", "b", "c")] } }, { retired }));
    expect(after.superatoms).toEqual([]);
    // Nothing is said inside the molecule or the file; the edit's caller is told, and with nothing to check against, says it could not.
    expect(after.compatibility!.warnings).toEqual([]);
    expect(retired.filter(({ chemistry }) => chemistry)).toEqual([expect.objectContaining({ record: "superatoms", moleculeId: "m",
      chemistry: "it could not be checked, so it may have held chemistry" })]);
    expect(after.compatibility!.unknown).toEqual(stale.compatibility!.unknown);
    expect(after.style).toEqual(stale.style);
  });
});

describe("a deletion that retires more records than a call can take as arguments", () => {
  it("reports every one, each with the molecule's id", () => {
    // More entries than the argument limit of a spread call (about 120,000 in Node), so push(...list) would throw RangeError.
    const count = 200_000, ids = Array.from({ length: count }, (_, index) => `n${index}`);
    const big = molecule({ atoms: ids.map(atom), bonds: [], compatibility: { warnings: [], unknown: { atomQueryIds: ids } } });
    const retired: RetiredPartRecord[] = [];
    let after!: ChemDraftDocument;
    expect(() => { after = applyPatch(drawn(big), { op: "updateObject", objectId: "m", changes: { atoms: [], bonds: [] } }, { retired }); }).not.toThrow();
    expect(retired).toHaveLength(count);
    expect(retired[0]).toEqual({ record: "atomQueryIds", kind: "atom", part: "n0", moleculeId: "m" });
    expect(retired[count - 1]).toMatchObject({ part: `n${count - 1}`, moleculeId: "m" });
    expect(stored(after)).not.toHaveProperty("atomQueryIds");
  });
});

import { describe, expect, it } from "vitest";
import {
  MODEL3D_KEY, applyPatch, buildModel3dRecord, conformerGraphSignature, createEmptyDocument, nextFreePartId, nextFreePartIds, readDocument, reservedPartIds,
  serializeDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject
} from "./index";

/**
 * A number is never given out again while anything in the molecule still names it: `reservedPartIds` is every id the
 * molecule lives with or any record in it names, found without knowing a single format (every key, every string, and each
 * word of each), and `nextFreePartIds` numbers new parts around them.
 */

const atom = (id: string, changes: Partial<MoleculeAtom> = {}): MoleculeAtom => ({ id, element: "C", x: 0, y: 0, formalCharge: 0, ...changes });
const bond = (id: string, fromAtomId: string, toAtomId: string) => ({ id, fromAtomId, toAtomId, order: "single" as const });
const molecule = (changes: Partial<MoleculeObject> = {}): MoleculeObject => ({
  id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
  atoms: [atom("atom_001"), atom("atom_002")], bonds: [bond("bond_001", "atom_001", "atom_002")], superatoms: [], rGroups: [], ...changes
});
const withUnknown = (unknown: Record<string, unknown>, changes: Partial<MoleculeObject> = {}) =>
  molecule({ compatibility: { warnings: [], unknown }, ...changes });
const moleculeOf = (document: ChemDraftDocument) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
/** Both kinds of part are reserved against every id: a bond number is as unsafe for an atom's record, and the reverse. */
const reservesBoth = (reserved: ReturnType<typeof reservedPartIds>, ...ids: string[]) => {
  for (const id of ids) {
    expect(reserved.atoms.has(id), `atoms reserve ${id}`).toBe(true);
    expect(reserved.bonds.has(id), `bonds reserve ${id}`).toBe(true);
  }
};

describe("reservedPartIds is blind to formats: every key, string and word of a string in the molecule", () => {
  it("holds every living atom and bond, and the atoms each bond joins", () => {
    const reserved = reservedPartIds(molecule({ bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_001", "ghost_end")] }));
    reservesBoth(reserved, "atom_001", "atom_002", "bond_001", "bond_002", "ghost_end");
  });

  it("holds ids in places no reader of ChemDraft's own records looks: any key, any depth, any new field", () => {
    const reserved = reservedPartIds(withUnknown({
      "org.example.plugin": { nested: [{ deeper: { "key_atom": ["list_atom", { "map_bond": "value_bond" }] } }] },
      futureField: "future_atom future_bond"
    }, { style: { futureStyle: { ["style_key"]: { x: "style_value" } } }, chemistry: { isotopeLabels: [], stereochemistry: [], warnings: [], futureChemistry: ["chem_atom"] } } as Partial<MoleculeObject>));
    reservesBoth(reserved, "org.example.plugin", "key_atom", "list_atom", "map_bond", "value_bond", "future_atom", "future_bond", "style_key", "style_value", "chem_atom");
  });

  it("holds ids kept in a living atom or bond's own fields: a label's side and ends, and a field a newer version added", () => {
    const reserved = reservedPartIds(molecule({
      atoms: [atom("atom_001", { labelBondSide: { side: "left", atomId: "side_atom" }, labelEnds: [{ text: "CO", atomId: "end_atom" }, { text: "NH" }],
        futureAtomField: "atom_field_id" } as Partial<MoleculeAtom>), atom("atom_002")],
      superatoms: [{ label: "OMe", atomIds: ["group_atom"], attachmentPoints: [{ kind: "atom", objectId: "m", atomId: "group_anchor", bondId: "group_anchor_bond" }], warnings: [] }],
      rGroups: [{ label: "R1", querySemantics: "unknown", attachmentPoints: [{ kind: "bond", objectId: "other", bondId: "r_bond", atomId: "r_atom" }], warnings: [] }]
    }));
    reservesBoth(reserved, "side_atom", "end_atom", "atom_field_id", "group_atom", "group_anchor", "group_anchor_bond", "r_bond", "r_atom");
  });

  it("splits a string at white space, '|', ':', ',', '(' and ')', and holds the whole string too", () => {
    const reserved = reservedPartIds(withUnknown({ note: "a b\tc|d:e,f(g)h", "i|j": 1 }));
    reservesBoth(reserved, "a b\tc|d:e,f(g)h", "a", "b", "c", "d", "e", "f", "g", "h", "i|j", "i", "j");
    expect(reserved.atoms.has("")).toBe(false);
  });

  it("reads a molecule as a file holds it, of any shape, without throwing or looping", () => {
    const loop: Record<string, unknown> = { id: "loop_atom" };
    loop.self = loop;
    const broken = { type: "molecule", atoms: [null, 3, { id: 4 }, { id: "a" }, loop], bonds: "none", superatoms: [{ atomIds: "x" }],
      chemistry: { stereochemistry: [1, "b:S"] }, style: [], compatibility: { unknown: { atomLabelColors: ["c"], cdxmlAbbreviationBonds: { x: 5 } } } };
    const reserved = reservedPartIds(broken as unknown as MoleculeObject);
    reservesBoth(reserved, "a", "b", "c", "x", "loop_atom", "none");
  });

  it("gives atoms and bonds sets of their own: adding to one leaves the other as it was", () => {
    const reserved = reservedPartIds(molecule());
    reserved.atoms.add("only_an_atom");
    expect(reserved.bonds.has("only_an_atom")).toBe(false);
  });

  // One test per place a review found ids hiding that no list of formats had.
  describe("every place found so far, none of them named in the reader", () => {
    it("a ring fill keyed by the ring's bond ids, in style.ringStyles", () => {
      const reserved = reservedPartIds(molecule({ style: { ringStyles: { "bond_001|bond_002|bond_003": { fillColor: "#ff0000" } } } }));
      reservesBoth(reserved, "bond_002", "bond_003");
      expect(nextFreePartId("bond", ["bond_001"], reserved.bonds)).toBe("bond_004");
    });

    it("the points a retained CTAB keeps (requestWriteCtabGeometry)", () => {
      const reserved = reservedPartIds(withUnknown({ requestWriteCtabGeometry: { structure: "ctab", points: [{ id: "ctab_atom", x: 1, y: 2 }] } }));
      reservesBoth(reserved, "ctab_atom");
    });

    it("the atom a group's opened state remembers its label side by (cdxmlAbbreviations[].nativeState.labelBondSide.atomId)", () => {
      const reserved = reservedPartIds(withUnknown({ cdxmlAbbreviations: [{ atomIds: ["atom_001"], expanded: false,
        source: { name: "n", attrs: {}, kids: [], text: "" }, nativeState: { labelBondSide: { side: "left", atomId: "state_atom" } } }] }));
      reservesBoth(reserved, "state_atom");
    });

    it("the atom ids in the signature of a stored 3D model", () => {
      const before = molecule({ atoms: [atom("atom_001"), atom("atom_002"), atom("atom_003", { element: "O" })],
        bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_002", "atom_003")] });
      const signature = conformerGraphSignature(before);
      expect(signature).toContain("atom_003:O:0");
      const reserved = reservedPartIds(withUnknown({ "chemdraft.model3d.v1": { kind: "3d", graphSignature: signature, atoms: [] } }));
      reservesBoth(reserved, "atom_003");
      // The record ChemDraft itself writes: the signature holds every atom id, and the model's atoms hold them too.
      const stored = buildModel3dRecord({ molecule: before, atoms: before.atoms.map(({ id, element }) => ({ id, element })),
        bonds: [[0, 1, "single"], [1, 2, "single"]], coords3d: [0, 0, 0, 1, 0, 0, 2, 0, 0],
        view: { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 10, offset: { x: 0, y: 0 } } });
      const own = reservedPartIds(withUnknown({ [MODEL3D_KEY]: { ...stored, atoms: [] } }));
      reservesBoth(own, "atom_003");
    });

    it.each(["atom_002:(R)", "atom_002:r", "atom_003:(S)", "atom 3 (R)"])("the stereo entry %s", entry => {
      const reserved = reservedPartIds(molecule({ chemistry: { isotopeLabels: [], stereochemistry: [entry], warnings: [] } }));
      const id = entry.startsWith("atom_") ? entry.slice(0, 8) : "atom";
      reservesBoth(reserved, id);
    });

    it("a plugin's or a newer version's notes by atom: futureAtomNotes, and notesByAtomId with a version around its entries", () => {
      const reserved = reservedPartIds(withUnknown({ futureAtomNotes: { atom_003: "note" }, notesByAtomId: { version: 1, entries: { atom_004: "note" } } }));
      reservesBoth(reserved, "atom_003", "atom_004");
      expect(nextFreePartIds("atom", ["atom_001", "atom_002"], 3, reserved.atoms)).toEqual(["atom_005", "atom_006", "atom_007"]);
    });
  });

  it("after a delete, a save and a reopen, the deleted atom's number stays reserved while a record names it", () => {
    const document = createEmptyDocument();
    const drawn = applyPatch(document, { op: "addObject", pageId: document.pages[0]!.id, object: molecule({
      atoms: [atom("atom_001"), atom("atom_002"), atom("atom_003")],
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_002", "atom_003")],
      style: { atomLabelColors: { atom_003: "red" } },
      compatibility: { warnings: [], unknown: { pluginNotesByAtomId: { atom_003: "kept for the plugin" } } }
    }) });
    const deleted = applyPatch(drawn, { op: "updateObject", objectId: "m", changes: {
      atoms: [atom("atom_001"), atom("atom_002")], bonds: [bond("bond_001", "atom_001", "atom_002")] } });
    const reopened = moleculeOf(readDocument(JSON.parse(serializeDocument(deleted))).document);
    // The colour is ChemDraft's and is retired; the plugin's note is kept as it is, so its atom's number stays taken.
    expect(reopened.style).toEqual({});
    expect(reopened.compatibility!.unknown.pluginNotesByAtomId).toEqual({ atom_003: "kept for the plugin" });
    const reserved = reservedPartIds(reopened);
    expect(reserved.atoms.has("atom_003")).toBe(true);
    // The deleted bond is named by nothing now, so its number can be used again; the atom's cannot.
    expect(reserved.bonds.has("bond_002")).toBe(false);
    const ids = reopened.atoms.map(({ id }) => id);
    expect(nextFreePartId("atom", ids, reserved.atoms)).toBe("atom_004");
    expect(nextFreePartId("bond", reopened.bonds.map(({ id }) => id), reserved.bonds)).toBe("bond_002");
  });

  describe("cost: linear in the molecule", () => {
    const big = (count: number) => {
      const ids = Array.from({ length: count }, (_, index) => `atom_${index + 1}`);
      return molecule({ atoms: ids.map(id => atom(id)), bonds: ids.slice(1).map((id, index) => bond(`bond_${index + 1}`, ids[index]!, id)),
        superatoms: [{ label: "G", atomIds: ids, attachmentPoints: [], warnings: [] }],
        style: { atomLabelColors: Object.fromEntries(ids.map(id => [id, "red"])), ringStyles: { [ids.slice(0, 6).map(id => id.replace("atom", "bond")).join("|")]: { fillColor: "#fff" } } },
        compatibility: { warnings: [], unknown: { cdxmlAtomIdsByAtomId: Object.fromEntries(ids.map((id, index) => [id, String(index)])),
          flatDrawing: { v: 1, atoms: Object.fromEntries(ids.map(id => [id, [0, 0]])), joined: ids.map(id => ({ [id]: [1, 1] })), graph: ids.join(","), seen: "s" } } } });
    };
    const fastest = (value: MoleculeObject, runs = 5) => {
      let best = Infinity;
      for (let run = 0; run < runs; run += 1) {
        const start = performance.now();
        reservedPartIds(value);
        best = Math.min(best, performance.now() - start);
      }
      return best;
    };

    it("5,000 atoms with records on each: every atom reserved, in about the time of reading the molecule once", () => {
      const molecule5000 = big(5_000);
      const reserved = reservedPartIds(molecule5000);
      expect(reserved.atoms.has("atom_5000")).toBe(true);
      expect(reserved.bonds.has("bond_4999")).toBe(true);
      // About 10 ms on a laptop; the bound only catches a cost that grows with the square.
      expect(fastest(molecule5000)).toBeLessThan(500);
    });

    it("four times the atoms take about four times as long, not sixteen", () => {
      const small = big(5_000), large = big(20_000);
      fastest(small, 2);
      const ratio = fastest(large, 5) / Math.max(fastest(small, 5), 1);
      // Linear is 4; the square would be 16. A floor of 1 ms keeps a too-quick small reading from deciding.
      expect(ratio).toBeLessThan(12);
    });
  });
});

describe("nextFreePartIds", () => {
  it("numbers as the app numbers new atoms and bonds: from the count of ids plus one, three digits, skipping taken ids", () => {
    expect(nextFreePartIds("atom", ["atom_001", "atom_002"], 2)).toEqual(["atom_003", "atom_004"]);
    expect(nextFreePartIds("atom", ["atom_001", "atom_003"], 2)).toEqual(["atom_004", "atom_005"]);
    expect(nextFreePartIds("bond", ["x"], 1)).toEqual(["bond_002"]);
    expect(nextFreePartIds("atom", Array.from({ length: 999 }, (_, index) => `a${index}`), 1)).toEqual(["atom_1000"]);
    expect(nextFreePartIds("atom", [], 0)).toEqual([]);
  });

  it("skips every reserved id", () => {
    expect(nextFreePartIds("atom", ["atom_001", "atom_002"], 2, new Set(["atom_003", "atom_005"]))).toEqual(["atom_004", "atom_006"]);
    expect(nextFreePartId("bond", ["bond_001"], new Set(["bond_002"]))).toBe("bond_003");
  });
});

describe("the native reader's duplicate-id renumbering never gives out a reserved id", () => {
  it("two atoms 'a' and a query kept only under 'a_2': the second atom becomes a_3, and the stale query is not its", () => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    file.pages[0].objects.push({ ...molecule({ atoms: [atom("a"), atom("a", { x: 10 })], bonds: [],
      compatibility: { warnings: [], unknown: { atomQueriesById: { a_2: "[C,N]" } } } }) });
    const read = readDocument(file);
    const renumbered = moleculeOf(read.document);
    expect(renumbered.atoms.map(({ id }) => id)).toEqual(["a", "a_3"]);
    // The query named no atom of the molecule, so it is retired and named in the warnings.
    expect(renumbered.compatibility?.unknown.atomQueriesById).toBeUndefined();
    expect(read.warnings.map(({ code }) => code)).toEqual(["NATIVE_DUPLICATE_OBJECT_IDS_RENUMBERED", "NATIVE_DELETED_PART_RECORDS_RETIRED"]);
  });

  it("two atoms 'a' and a plugin's futureAtomNotes kept under 'a_2': the second atom becomes a_3, and the note is not its", () => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    file.pages[0].objects.push({ ...molecule({ atoms: [atom("a"), atom("a", { x: 10 })], bonds: [],
      compatibility: { warnings: [], unknown: { futureAtomNotes: { a_2: "a note for a deleted atom" } } } }) });
    const renumbered = moleculeOf(readDocument(file).document);
    expect(renumbered.atoms.map(({ id }) => id)).toEqual(["a", "a_3"]);
    // Not a record ChemDraft writes, so it is kept as it is, and its number stays taken.
    expect(renumbered.compatibility!.unknown.futureAtomNotes).toEqual({ a_2: "a note for a deleted atom" });
  });

  it("two atoms 'a' and notesByAtomId with a version around its entries kept under 'a_2' ('a_3' for the next): a_4", () => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    file.pages[0].objects.push({ ...molecule({ atoms: [atom("a"), atom("a", { x: 10 }), atom("a", { x: 20 })], bonds: [],
      compatibility: { warnings: [], unknown: { notesByAtomId: { version: 1, entries: { a_2: "x", a_3: "y" } } } } }) });
    expect(moleculeOf(readDocument(file).document).atoms.map(({ id }) => id)).toEqual(["a", "a_4", "a_5"]);
  });

  it("and a bond map keyed only by a bond's next suffix is avoided the same way", () => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    file.pages[0].objects.push({ ...molecule({ bonds: [bond("b", "atom_001", "atom_002"), bond("b", "atom_002", "atom_001")],
      style: { bondColors: { b_2: "red" } } }) });
    expect(moleculeOf(readDocument(file).document).bonds.map(({ id }) => id)).toEqual(["b", "b_3"]);
  });

  it("and a ring fill keyed by the next suffix, the one place no list of formats had", () => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    file.pages[0].objects.push({ ...molecule({ bonds: [bond("b", "atom_001", "atom_002"), bond("b", "atom_002", "atom_001")],
      style: { ringStyles: { "b_1|b_2|b_3": { fillColor: "#ff0000" } } } }) });
    expect(moleculeOf(readDocument(file).document).bonds.map(({ id }) => id)).toEqual(["b", "b_4"]);
  });
});

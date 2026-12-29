import { describe, expect, it } from "vitest";
import {
  MODEL3D_KEY, applyPatch, createEmptyDocument, nextFreePartId, nextFreePartIds, readDocument, reservedPartIds, serializeDocument,
  type ChemDraftDocument, type MoleculeAtom, type MoleculeObject
} from "./index";
import { MODEL3D_RECORD_KEY } from "./reservedPartIds";

/**
 * A number is never given out again while anything in the molecule still names it: `reservedPartIds` is every atom and
 * bond id the molecule lives with or a record in it names, and `nextFreePartIds` numbers new parts around them.
 */

const atom = (id: string, changes: Partial<MoleculeAtom> = {}): MoleculeAtom => ({ id, element: "C", x: 0, y: 0, formalCharge: 0, ...changes });
const bond = (id: string, fromAtomId: string, toAtomId: string) => ({ id, fromAtomId, toAtomId, order: "single" as const });
const molecule = (changes: Partial<MoleculeObject> = {}): MoleculeObject => ({
  id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
  atoms: [atom("atom_001"), atom("atom_002")], bonds: [bond("bond_001", "atom_001", "atom_002")], superatoms: [], rGroups: [], ...changes
});
const sorted = (ids: Set<string>) => [...ids].sort();
const moleculeOf = (document: ChemDraftDocument) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;

describe("reservedPartIds", () => {
  it("holds every living atom and bond", () => {
    const reserved = reservedPartIds(molecule());
    expect(sorted(reserved.atoms)).toEqual(["atom_001", "atom_002"]);
    expect(sorted(reserved.bonds)).toEqual(["bond_001"]);
  });

  it("holds every id a record of the molecule names, in each place ChemDraft keeps one", () => {
    const reserved = reservedPartIds(molecule({
      atoms: [atom("atom_001", { labelBondSide: { side: "left", atomId: "side_atom" },
        labelEnds: [{ text: "CO", atomId: "end_atom" }, { text: "NH" }] }), atom("atom_002")],
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_001", "ghost_end")],
      superatoms: [{ label: "OMe", atomIds: ["group_atom"], attachmentPoints: [{ kind: "atom", objectId: "m", atomId: "group_anchor", bondId: "group_anchor_bond" }], warnings: [] }],
      rGroups: [{ label: "R1", querySemantics: "unknown", attachmentPoints: [{ kind: "bond", objectId: "other", bondId: "r_bond", atomId: "r_atom" }], warnings: [] }],
      chemistry: { isotopeLabels: [], stereochemistry: ["stereo_atom:R", "atom 3 (R)", "1 unspecified stereocenter"], warnings: [] },
      style: { atomLabelColors: { style_atom: "red" }, bondStrokeWidths: { style_bond: 2 }, unrelated: { not_an_id: 1 } },
      compatibility: { warnings: [], unknown: {
        cdxmlAtomIdsByAtomId: { source_atom: "7" }, cdxmlUnknownBondOrdersByBondId: { order_bond: "0.5" },
        atomQueryIds: ["query_atom"], reactionBondIds: ["reaction_bond"],
        cdxmlAbbreviations: [{ atomIds: ["closed_atom"], expanded: false, source: { name: "n", attrs: {}, kids: [], text: "" } }],
        cdxmlAbbreviationBonds: { "9": "source_bond source_end_a source_end_b", "10": "", "11": "gone" },
        cdxmlAbbreviationAttachmentsByBondId: { attach_bond: { fromAtomId: "attach_from", toAtomId: "attach_to", BeginAttach: "1" } },
        flatDrawing: { v: 1, atoms: { flat_atom: [0, 0] }, joined: [{ joined_atom: [1, 1] }], graph: "g", seen: "s" },
        [MODEL3D_RECORD_KEY]: { atoms: [{ element: "C", id: "model_atom" }, { element: "H", parent: 0 }] },
        pluginNotesByAtomId: { plugin_atom: "a note" },
        "org.example.plugin": { nested: [{ marksByBondId: { plugin_bond: true } }] }
      } }
    }));
    expect(sorted(reserved.atoms)).toEqual(["atom_001", "atom_002", "attach_from", "attach_to", "closed_atom", "end_atom", "flat_atom",
      "ghost_end", "group_anchor", "group_atom", "joined_atom", "model_atom", "plugin_atom", "query_atom", "r_atom", "side_atom",
      "source_atom", "source_end_a", "source_end_b", "stereo_atom", "style_atom"]);
    expect(sorted(reserved.bonds)).toEqual(["attach_bond", "bond_001", "bond_002", "group_anchor_bond", "order_bond", "plugin_bond",
      "r_bond", "reaction_bond", "source_bond", "style_bond"]);
  });

  it("reads a molecule as a file holds it, of any shape, without throwing", () => {
    const broken = { type: "molecule", atoms: [null, 3, { id: 4 }, { id: "a" }], bonds: "none", superatoms: [{ atomIds: "x" }],
      chemistry: { stereochemistry: [1, "b:S"] }, style: [], compatibility: { unknown: { atomLabelColors: ["c"], cdxmlAbbreviationBonds: { x: 5 } } } };
    const reserved = reservedPartIds(broken as unknown as MoleculeObject);
    expect(sorted(reserved.atoms)).toEqual(["a", "b"]);
    expect(sorted(reserved.bonds)).toEqual([]);
  });

  it("reads the stored 3D model under the key model3d.ts writes it", () => {
    expect(MODEL3D_RECORD_KEY).toBe(MODEL3D_KEY);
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
    expect(reserved.bonds.has("bond_002")).toBe(false);
    const ids = reopened.atoms.map(({ id }) => id);
    expect(nextFreePartId("atom", ids, reserved.atoms)).toBe("atom_004");
    expect(nextFreePartId("bond", reopened.bonds.map(({ id }) => id), reserved.bonds)).toBe("bond_002");
  });

  it("takes about as long as reading the molecule once: 5,000 atoms with records on each", () => {
    const count = 5_000, ids = Array.from({ length: count }, (_, index) => `atom_${index + 1}`);
    const big = molecule({ atoms: ids.map(id => atom(id)), bonds: ids.slice(1).map((id, index) => bond(`bond_${index + 1}`, ids[index]!, id)),
      superatoms: [{ label: "G", atomIds: ids, attachmentPoints: [], warnings: [] }],
      style: { atomLabelColors: Object.fromEntries(ids.map(id => [id, "red"])) },
      compatibility: { warnings: [], unknown: { cdxmlAtomIdsByAtomId: Object.fromEntries(ids.map((id, index) => [id, String(index)])) } } });
    let fastest = Infinity, reserved = reservedPartIds(big);
    for (let run = 0; run < 3; run += 1) {
      const start = performance.now();
      reserved = reservedPartIds(big);
      fastest = Math.min(fastest, performance.now() - start);
    }
    expect(reserved.atoms.size).toBe(count);
    // About 5 ms on a laptop; the bound only catches a cost that grows with the square.
    expect(fastest).toBeLessThan(250);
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

  it("and a bond map keyed only by a bond's next suffix is avoided the same way", () => {
    const file = JSON.parse(serializeDocument(createEmptyDocument()));
    file.pages[0].objects.push({ ...molecule({ bonds: [bond("b", "atom_001", "atom_002"), bond("b", "atom_002", "atom_001")],
      style: { bondColors: { b_2: "red" } } }) });
    expect(moleculeOf(readDocument(file).document).bonds.map(({ id }) => id)).toEqual(["b", "b_3"]);
  });
});

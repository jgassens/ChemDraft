import { describe, expect, it } from "vitest";
import {
  applyPatch, createEmptyDocument, serializeDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  applyEditorSaveResultWithLabelWarnings, applyFreeformSingleBondToolAtPoint, applyNativeMoleculePartsDelete, commitNativeAtomLabelTarget,
  editorSaveLabelWarningsStatus, nativeRingHotkeyAttachAtAtomTarget, nativeSingleBondHotkeyAtAtomTarget, normalizeCommittedDocument,
  openNativeDocument, selectDocumentObject
} from "./documentWorkflow";

/**
 * A number given to a new atom or bond is never one that a record in the molecule (or one the document keeps for it) still
 * names: a deleted atom's colour, stereo entry, closed-group carbon-13 or a plugin's note must not pass to a new part.
 * Every case runs through the functions the app calls for the edit, on a document opened as the app opens a file.
 */

const atom = (id: string, x: number, y: number, changes: Partial<MoleculeAtom> = {}): MoleculeAtom => ({ id, element: "C", x, y, formalCharge: 0, ...changes });
const bond = (id: string, fromAtomId: string, toAtomId: string) => ({ id, fromAtomId, toAtomId, order: "single" as const });
const molecule = (id: string, changes: Partial<MoleculeObject> = {}): MoleculeObject => ({
  id, type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
  atoms: [atom("atom_001", 200, 200), atom("atom_002", 230, 200)], bonds: [bond("bond_001", "atom_001", "atom_002")], superatoms: [], rGroups: [], ...changes
});
/** A file holding these molecules, opened and committed as the app does. */
const opened = (objects: MoleculeObject[], newer?: Record<string, unknown>): ChemDraftDocument => {
  let document = createEmptyDocument();
  for (const object of objects) document = applyPatch(document, { op: "addObject", pageId: document.pages[0]!.id, object });
  const file = JSON.parse(serializeDocument(document));
  if (newer) {
    Object.assign(file, { formatVersion: "1.3.0", minAppVersion: "1.3.0", ignorableFields: ["pages.*.objects.*[type=molecule].futureAtomNotes"] });
    Object.assign(file.pages[0].objects[0], newer);
  }
  const result = openNativeDocument(JSON.stringify(file));
  expect(result.document, "the file opens").toBeDefined();
  return normalizeCommittedDocument(result.document!, { preserveElectronMarks: true });
};
const moleculesOf = (document: ChemDraftDocument) => document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const moleculeOf = (document: ChemDraftDocument, id = moleculesOf(document)[0]!.id) => moleculesOf(document).find((one) => one.id === id)!;
const atomTarget = (document: ChemDraftDocument, atomId: string, objectId = moleculeOf(document).id) => ({ kind: "atom" as const, objectId, atomId, distanceToPointer: 0 });
/** Draws a bond from `atomId` to a new carbon, as the bond hotkey does. */
const grow = (document: ChemDraftDocument, atomId: string, at: { x: number; y: number }) => {
  const from = moleculeOf(document).atoms.find((one) => one.id === atomId)!;
  return normalizeCommittedDocument(nativeSingleBondHotkeyAtAtomTarget(document, atomTarget(document, atomId),
    { direction: { x: 0, y: 1 }, newAtomPoint: { x: from.x + at.x, y: from.y + at.y } }).document);
};
const idsOf = (one: MoleculeObject) => ({ atoms: one.atoms.map(({ id }) => id), bonds: one.bonds.map(({ id }) => id) });

describe("a number of a deleted part is not given to a new atom or bond while a record still names it", () => {
  it("a deleted atom's colour, stereo entry and a plugin's note do not pass to the atom and bond drawn next", () => {
    const document = opened([molecule("m", {
      atoms: [atom("atom_001", 200, 200), atom("atom_002", 230, 200), atom("atom_003", 260, 200)],
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_002", "atom_003")],
      style: { atomLabelColors: { atom_003: "#ff0000" }, bondColors: { bond_002: "#00ff00" } },
      chemistry: { isotopeLabels: [], stereochemistry: ["atom_003:R"], warnings: [] },
      compatibility: { warnings: [], unknown: { pluginNotesByAtomId: { atom_003: "kept for the plugin" }, pluginNotesByBondId: { bond_002: "kept too" } } }
    })]);
    expect(idsOf(moleculeOf(document)).atoms).toEqual(["atom_001", "atom_002", "atom_003"]);
    const deleted = normalizeCommittedDocument(applyNativeMoleculePartsDelete(document, { objectId: "m", atomIds: ["atom_003"], bondIds: [] }));
    expect(idsOf(moleculeOf(deleted))).toEqual({ atoms: ["atom_001", "atom_002"], bonds: ["bond_001"] });

    // The plugin's records are not ones deletion cleans: they survive it, still naming the deleted atom and bond.
    const surviving = moleculeOf(deleted).compatibility!.unknown as Record<string, Record<string, string>>;
    expect(surviving.pluginNotesByAtomId).toEqual({ atom_003: "kept for the plugin" });
    expect(surviving.pluginNotesByBondId).toEqual({ bond_002: "kept too" });

    const grown = grow(deleted, "atom_002", { x: 20, y: -20 });
    const after = moleculeOf(grown);
    // Counting from the two atoms alive would give atom_003 and bond_002: the surviving records hold them, so the next free are these.
    expect(idsOf(after)).toEqual({ atoms: ["atom_001", "atom_002", "atom_004"], bonds: ["bond_001", "bond_003"] });
    expect(after.bonds.map(({ id, fromAtomId, toAtomId }) => [id, fromAtomId, toAtomId])).toEqual([
      ["bond_001", "atom_001", "atom_002"], ["bond_003", "atom_002", "atom_004"]
    ]);
    expect(after.atoms).toHaveLength(3);
    const added = after.atoms.find(({ id }) => !["atom_001", "atom_002"].includes(id))!;
    const addedBond = after.bonds.find(({ id }) => id !== "bond_001")!;
    expect(added.id).not.toBe("atom_003");
    expect(addedBond.id).not.toBe("bond_002");
    expect((after.style.atomLabelColors as Record<string, string> | undefined)?.[added.id]).toBeUndefined();
    expect((after.style.bondColors as Record<string, string> | undefined)?.[addedBond.id]).toBeUndefined();
    expect(after.chemistry?.stereochemistry ?? []).not.toContain(`${added.id}:R`);
    // The plugin's records are still under the numbers they were written for.
    expect((after.compatibility!.unknown as Record<string, Record<string, string>>).pluginNotesByAtomId).toEqual({ atom_003: "kept for the plugin" });
  });

  it("with no surviving record naming it, the number of a deleted atom is free again", () => {
    // The control of the test above: deletion cleans the colour, the stereo entry and the bond colour, so nothing holds atom_003.
    const document = opened([molecule("m", {
      atoms: [atom("atom_001", 200, 200), atom("atom_002", 230, 200), atom("atom_003", 260, 200)],
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_002", "atom_003")],
      style: { atomLabelColors: { atom_003: "#ff0000" }, bondColors: { bond_002: "#00ff00" } },
      chemistry: { isotopeLabels: [], stereochemistry: ["atom_003:R"], warnings: [] }
    })]);
    const deleted = normalizeCommittedDocument(applyNativeMoleculePartsDelete(document, { objectId: "m", atomIds: ["atom_003"], bondIds: [] }));
    expect(idsOf(moleculeOf(grow(deleted, "atom_002", { x: 20, y: -20 })))).toEqual({
      atoms: ["atom_001", "atom_002", "atom_003"], bonds: ["bond_001", "bond_002"]
    });
  });

  it("a newer-version field naming atom_003, with only atom_001 and atom_002 alive: a new atom gets atom_004", () => {
    const document = opened([molecule("m")], { futureAtomNotes: { atom_003: "a note for an atom that is gone" } });
    // The field is kept by the document, outside the molecule, so the molecule alone cannot show it.
    expect(document.compatibility.nativeExtensions).toHaveLength(1);
    expect(idsOf(moleculeOf(document)).atoms).toEqual(["atom_001", "atom_002"]);

    const grown = moleculeOf(grow(document, "atom_002", { x: 20, y: -20 }));
    expect(grown.atoms.map(({ id }) => id)).toEqual(["atom_001", "atom_002", "atom_004"]);
  });

  it("joining two molecules: the joined part does not take an id the absorbed molecule's record names", () => {
    // The absorbed molecule holds atoms 1 and 2, and a plugin's note under atom_003 and bond_002, which it does not have.
    const document = opened([
      molecule("host"),
      molecule("other", {
        atoms: [atom("atom_001", 300, 200), atom("atom_002", 330, 200)], bonds: [bond("bond_001", "atom_001", "atom_002")],
        compatibility: { warnings: [], unknown: { pluginNotesByAtomId: { atom_003: "kept for the plugin" }, pluginNotesByBondId: { bond_002: "kept too" } } }
      })
    ]);
    // Avoiding only the host's ids, the absorbed atoms would follow on atom_003 and atom_004 and its bond on bond_002:
    // the note names atom_003 and bond_002, which a joined part must not take.
    const joined = applyFreeformSingleBondToolAtPoint(document, "host", "atom_002", { x: 300, y: 200 });
    const molecules = moleculesOf(joined);
    expect(molecules, "the two molecules are one").toHaveLength(1);
    const joinedMolecule = molecules[0]!;
    const ids = idsOf(joinedMolecule);
    expect(ids.atoms).not.toContain("atom_003");
    expect(ids.bonds).not.toContain("bond_002");
    // The absorbed atoms (at x 300 and 330) come on atom_004 and atom_005 and its bond on bond_003; the joining bond follows.
    expect(ids).toEqual({ atoms: ["atom_001", "atom_002", "atom_004", "atom_005"], bonds: ["bond_001", "bond_003", "bond_004"] });
    expect(new Set(ids.bonds).size).toBe(3);
    expect(joinedMolecule.bonds.map(({ id, fromAtomId, toAtomId }) => [id, fromAtomId, toAtomId])).toEqual([
      ["bond_001", "atom_001", "atom_002"], ["bond_003", "atom_004", "atom_005"], ["bond_004", "atom_002", "atom_004"]
    ]);
    expect(joinedMolecule.atoms.map(({ id, x }) => [id, x])).toEqual([["atom_001", 200], ["atom_002", 230], ["atom_004", 300], ["atom_005", 330]]);
  });

  it("joining: a record that names an absorbed atom inside its value still points at that atom, not at the atom it is kept for", () => {
    // The host holds a note under atom_003. The absorbed molecule has atom_001 and atom_004 (no atom_002, no atom_003), and a
    // plugin's link kept for atom_001 names atom_004 as its partner. The style merger renames the link's key, never the
    // id inside its value, so no joined atom may take the number atom_004: the record would then point at itself.
    const document = opened([
      molecule("host", { compatibility: { warnings: [], unknown: { pluginNotesByAtomId: { atom_003: "kept for the plugin" } } } }),
      molecule("other", {
        atoms: [atom("atom_001", 300, 200), atom("atom_004", 330, 200)], bonds: [bond("bond_001", "atom_001", "atom_004")],
        style: { pluginLinksByAtomId: { atom_001: { partnerAtomId: "atom_004" } } }
      })
    ]);
    expect(moleculeOf(document, "other").style.pluginLinksByAtomId, "the file keeps the link").toEqual({ atom_001: { partnerAtomId: "atom_004" } });
    const joined = applyFreeformSingleBondToolAtPoint(document, "host", "atom_002", { x: 300, y: 200 });
    expect(moleculesOf(joined), "the two molecules are one").toHaveLength(1);
    const after = moleculeOf(joined);
    // atom_003 (the host's note) and atom_004 (the absorbed atom, and the link's value) are both skipped.
    expect(after.atoms.map(({ id, x }) => [id, x])).toEqual([["atom_001", 200], ["atom_002", 230], ["atom_005", 300], ["atom_006", 330]]);
    const links = after.style.pluginLinksByAtomId as Record<string, { partnerAtomId: string }>;
    // The link moved with the atom that was atom_001 (now atom_005 at x 300) ...
    expect(Object.keys(links)).toEqual(["atom_005"]);
    // ... and still names the number it named: no atom of the molecule is atom_004, so it names no atom, least of all its own.
    expect(links.atom_005!.partnerAtomId).toBe("atom_004");
    expect(after.atoms.map(({ id }) => id)).not.toContain("atom_004");
    expect(after.bonds.map(({ id, fromAtomId, toAtomId }) => [id, fromAtomId, toAtomId])).toEqual([
      ["bond_001", "atom_001", "atom_002"], ["bond_002", "atom_005", "atom_006"], ["bond_003", "atom_002", "atom_005"]
    ]);
  });

  it("the page-wide path (a chlorine typed on a carbon with two bonds) skips ids reserved by any molecule on the page", () => {
    // The page holds three atoms and two bonds in all besides the second molecule's two, so numbering starts at atom_006 and bond_004.
    const document = opened([
      molecule("first", {
        atoms: [atom("atom_001", 100, 100), atom("atom_002", 130, 100), atom("atom_003", 160, 100)],
        bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_002", "atom_003")]
      }),
      molecule("second", {
        atoms: [atom("atom_001", 400, 400), atom("atom_002", 430, 400)], bonds: [bond("bond_001", "atom_001", "atom_002")],
        compatibility: { warnings: [], unknown: {
          pluginNotesByAtomId: { atom_006: "a", atom_007: "b", atom_008: "c" }, pluginNotesByBondId: { bond_004: "d", bond_005: "e" } } }
      })
    ]);
    const typed = commitNativeAtomLabelTarget(document, atomTarget(document, "atom_002", "first"), "Cl", { replaceElement: true });
    const after = moleculeOf(typed.document, "first");
    expect(after.atoms.length, JSON.stringify([typed.message, typed.refusal])).toBe(4);
    // Three atom numbers and two bond numbers are held by the second molecule's records: the first free are atom_009 and bond_006.
    expect(idsOf(after)).toEqual({ atoms: ["atom_001", "atom_002", "atom_003", "atom_009"], bonds: ["bond_001", "bond_002", "bond_006"] });
    expect(after.bonds.at(-1)).toMatchObject({ fromAtomId: "atom_002", toAtomId: "atom_009" });
  });

  it("the page-wide path also skips what a newer-version field of any molecule on the page names", () => {
    // The field is kept by the document outside the first molecule; the second one holds three atom numbers itself.
    const document = opened([
      molecule("first", {
        atoms: [atom("atom_001", 100, 100), atom("atom_002", 130, 100), atom("atom_003", 160, 100)],
        bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_002", "atom_003")]
      }),
      molecule("second", {
        atoms: [atom("atom_001", 400, 400), atom("atom_002", 430, 400)], bonds: [bond("bond_001", "atom_001", "atom_002")],
        compatibility: { warnings: [], unknown: { pluginNotesByAtomId: { atom_006: "a", atom_007: "b", atom_008: "c" } } }
      })
    ], { futureAtomNotes: { atom_009: "a note", bond_004: "another" } });
    expect(document.compatibility.nativeExtensions).toHaveLength(1);
    const typed = commitNativeAtomLabelTarget(document, atomTarget(document, "atom_002", "first"), "Cl", { replaceElement: true });
    const after = moleculeOf(typed.document, "first");
    expect(idsOf(after)).toEqual({ atoms: ["atom_001", "atom_002", "atom_003", "atom_010"], bonds: ["bond_001", "bond_002", "bond_005"] });
  });

  it("a ring attached to an atom skips the numbers a record names", () => {
    // Four atoms alive, atom_005 to atom_007 named by a plugin's note: the five new ring atoms follow on atom_008 ... atom_012.
    const document = opened([molecule("m", {
      atoms: [atom("atom_001", 200, 200), atom("atom_002", 230, 200), atom("atom_003", 260, 200), atom("atom_004", 290, 200)],
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_002", "atom_003"), bond("bond_003", "atom_003", "atom_004")],
      compatibility: { warnings: [], unknown: { pluginNotesByAtomId: { atom_005: "a", atom_006: "b", atom_007: "c" }, pluginNotesByBondId: { bond_004: "d" } } }
    })]);
    const result = nativeRingHotkeyAttachAtAtomTarget(document, atomTarget(document, "atom_004", "m"), "cyclopentane");
    expect(result.refusal).toBeUndefined();
    const after = idsOf(moleculeOf(result.document, "m"));
    expect(after.atoms).toEqual(["atom_001", "atom_002", "atom_003", "atom_004", "atom_008", "atom_009", "atom_010", "atom_011"]);
    expect(after.bonds).toEqual(["bond_001", "bond_002", "bond_003", "bond_005", "bond_006", "bond_007", "bond_008", "bond_009"]);
  });
});

/** A V3000 molfile of a chain of `count` carbons, as the structure editor returns one. */
const chainV3000 = (count: number, extra: { bonds?: string[]; atoms?: string[] } = {}): string => [
  "", "  ChemDraft", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", `M  V30 COUNTS ${count} ${count - 1} 0 0 0`, "M  V30 BEGIN ATOM",
  ...(extra.atoms ?? Array.from({ length: count }, (_, index) => `M  V30 ${index + 1} C ${(index * 1.5).toFixed(4)} 0.0000 0.0000 0`)),
  "M  V30 END ATOM", "M  V30 BEGIN BOND",
  ...(extra.bonds ?? Array.from({ length: count - 1 }, (_, index) => `M  V30 ${index + 1} 1 ${index + 1} ${index + 2}`)),
  "M  V30 END BOND", "M  V30 END CTAB", "M  END"
].join("\n");

describe("a structure-editor save never gives two atoms or two bonds one id, or bonds an atom to itself", () => {
  /** After a join: atoms 001, 002, 004, 005 and bonds 001, 003, 004, with the numbers of 003 and 002 skipped. */
  const joinedChain = () => {
    const document = opened([molecule("m", {
      atoms: [atom("atom_001", 200, 200), atom("atom_002", 230, 200), atom("atom_004", 260, 200), atom("atom_005", 290, 200)],
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_003", "atom_002", "atom_004"), bond("bond_004", "atom_004", "atom_005")]
    })]);
    return selectDocumentObject(document, "m");
  };
  const save = (document: ChemDraftDocument, structure: string) =>
    applyEditorSaveResultWithLabelWarnings(document, { object: { ...moleculeOf(document, "m"), structureFormat: "molfile-v3000", structure }, warnings: [] });
  const endpoints = (one: MoleculeObject) => one.bonds.map(({ id, fromAtomId, toAtomId }) => [id, fromAtomId, toAtomId]);

  it("a five-carbon chain saved over the four-atom molecule: the added atom and bond take new numbers", () => {
    const document = joinedChain();
    const applied = save(document, chainV3000(5));
    expect(applied.refusal).toBeUndefined();
    const after = moleculeOf(applied.document, "m");
    // The four entries the save keeps keep their ids by position; the fifth atom and the fourth bond are numbered fresh.
    expect(idsOf(after)).toEqual({ atoms: ["atom_001", "atom_002", "atom_004", "atom_005", "atom_006"], bonds: ["bond_001", "bond_003", "bond_004", "bond_005"] });
    expect(endpoints(after)).toEqual([
      ["bond_001", "atom_001", "atom_002"], ["bond_003", "atom_002", "atom_004"], ["bond_004", "atom_004", "atom_005"], ["bond_005", "atom_005", "atom_006"]
    ]);
  });

  it("a record that names the next number is skipped by the added atom too", () => {
    const base = joinedChain();
    const document = applyPatch(base, { op: "updateObject", objectId: "m", changes: {
      compatibility: { warnings: [], unknown: { pluginNotesByAtomId: { atom_006: "kept" }, pluginNotesByBondId: { bond_005: "kept" } } } } });
    const after = moleculeOf(save(document, chainV3000(5)).document, "m");
    expect(idsOf(after)).toEqual({ atoms: ["atom_001", "atom_002", "atom_004", "atom_005", "atom_007"], bonds: ["bond_001", "bond_003", "bond_004", "bond_006"] });
  });

  it("several added atoms and bonds are numbered in one batch, with no id twice and no atom bonded to itself", () => {
    const document = joinedChain();
    const after = moleculeOf(save(document, chainV3000(8)).document, "m");
    expect(idsOf(after)).toEqual({
      atoms: ["atom_001", "atom_002", "atom_004", "atom_005", "atom_006", "atom_007", "atom_008", "atom_009"],
      bonds: ["bond_001", "bond_003", "bond_004", "bond_005", "bond_006", "bond_007", "bond_008"]
    });
    expect(new Set(after.atoms.map(({ id }) => id)).size).toBe(after.atoms.length);
    expect(new Set(after.bonds.map(({ id }) => id)).size).toBe(after.bonds.length);
    expect(after.bonds.every(({ fromAtomId, toAtomId }) => fromAtomId !== toAtomId)).toBe(true);
    expect(endpoints(after).slice(3)).toEqual([
      ["bond_005", "atom_005", "atom_006"], ["bond_006", "atom_006", "atom_007"], ["bond_007", "atom_007", "atom_008"], ["bond_008", "atom_008", "atom_009"]
    ]);
  });

  it("a save that is smaller than the molecule leaves no added id and no repeat either", () => {
    const after = moleculeOf(save(joinedChain(), chainV3000(3)).document, "m");
    expect(idsOf(after)).toEqual({ atoms: ["atom_001", "atom_002", "atom_004"], bonds: ["bond_001", "bond_003"] });
  });

  const bondLines = (...pairs: Array<[number, number]>) => pairs.map(([from, to], index) => `M  V30 ${index + 1} 1 ${from} ${to}`);
  const applied127 = "The structure-editor save of molecule m was applied with changes. ";
  /** The save went through, with unique ids, every bond between two different living atoms, and exactly this warning. */
  const expectRepaired = (result: ReturnType<typeof save>, sentences: string) => {
    expect(result.refusal).toBeUndefined();
    const after = moleculeOf(result.document, "m");
    const atomIds = after.atoms.map(({ id }) => id);
    expect(new Set(atomIds).size).toBe(atomIds.length);
    expect(new Set(after.bonds.map(({ id }) => id)).size).toBe(after.bonds.length);
    expect(after.bonds.every(({ fromAtomId, toAtomId }) =>
      fromAtomId !== toAtomId && atomIds.includes(fromAtomId) && atomIds.includes(toAtomId))).toBe(true);
    expect(result.labelWarnings.map(({ reason }) => reason)).toEqual([applied127 + sentences]);
    expect(editorSaveLabelWarningsStatus(result.labelWarnings)).toBe(applied127 + sentences);
    return after;
  };

  it("a bond from an atom to itself is dropped, and only that bond", () => {
    const result = save(joinedChain(), chainV3000(5, { bonds: bondLines([1, 2], [2, 2], [3, 4], [4, 5]) }));
    const after = expectRepaired(result, "Bond bond_003, from atom_002 to itself, was dropped.");
    expect(idsOf(after).atoms).toEqual(["atom_001", "atom_002", "atom_004", "atom_005", "atom_006"]);
    expect(endpoints(after)).toEqual([["bond_001", "atom_001", "atom_002"], ["bond_004", "atom_004", "atom_005"], ["bond_005", "atom_005", "atom_006"]]);
  });

  it("two atoms with one number in the editor's result are both kept, and bonds naming it join the first", () => {
    const atoms = [1, 2, 3, 3, 5].map((number, index) => `M  V30 ${number} C ${index}.0000 0.0000 0.0000 0`);
    const result = save(joinedChain(), chainV3000(5, { atoms, bonds: bondLines([1, 2], [2, 3], [3, 5]) }));
    const after = expectRepaired(result, "Two atoms carried the number 3; bonds naming it join atom_004. Atom atom_005 may have lost bonds.");
    expect(idsOf(after).atoms).toEqual(["atom_001", "atom_002", "atom_004", "atom_005", "atom_006"]);
    expect(endpoints(after)).toEqual([["bond_001", "atom_001", "atom_002"], ["bond_003", "atom_002", "atom_004"], ["bond_004", "atom_004", "atom_006"]]);
  });

  it("atoms and bonds that would share an id get fresh unreserved ids, and the warning names a lost colour or note", () => {
    const base = joinedChain();
    const document = applyPatch(base, { op: "updateObject", objectId: "m", changes: {
      atoms: [atom("atom_001", 200, 200), atom("atom_002", 230, 200), atom("atom_002", 260, 200), atom("atom_005", 290, 200)],
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_001", "atom_002", "atom_005")],
      style: { atomLabelColors: { atom_002: "#ff0000" } },
      compatibility: { warnings: [], unknown: { pluginNotesByAtomId: { atom_006: "kept" }, pluginNotesByBondId: { bond_002: "kept" } } } } });
    const result = save(document, chainV3000(4));
    const after = expectRepaired(result, "A second atom atom_002 is now atom_007. A second bond bond_001 is now bond_004. " +
      "Atom atom_007 lost its colour or notes, which stay with atom_002.");
    expect(idsOf(after).atoms).toEqual(["atom_001", "atom_002", "atom_007", "atom_005"]);
    // The third bond of the result is new: it is numbered in the first batch, so the repeat takes the number after it.
    expect(endpoints(after)).toEqual([["bond_001", "atom_001", "atom_002"], ["bond_004", "atom_002", "atom_007"], ["bond_003", "atom_007", "atom_005"]]);
  });

  const numberedAtoms = (...numbers: number[]) => numbers.map((number, index) => `M  V30 ${number} C ${(index * 1.5).toFixed(4)} 0.0000 0.0000 0`);

  it("a second bond between the same two atoms, made by joining the first of two twins, is dropped and named", () => {
    const result = save(joinedChain(), chainV3000(4, { atoms: numberedAtoms(1, 2, 2, 4), bonds: bondLines([1, 2], [2, 4], [2, 4]) }));
    const after = expectRepaired(result, "Two atoms carried the number 2; bonds naming it join atom_002. Atom atom_004 may have lost bonds. " +
      "Bond bond_004, a second bond between atom_002 and atom_005, was dropped.");
    expect(idsOf(after).atoms).toEqual(["atom_001", "atom_002", "atom_004", "atom_005"]);
    expect(endpoints(after)).toEqual([["bond_001", "atom_001", "atom_002"], ["bond_003", "atom_002", "atom_005"]]);
  });

  it("a bond between two atoms sharing a number is described as that, and three sharing one are counted", () => {
    const two = save(joinedChain(), chainV3000(4, { atoms: numberedAtoms(1, 2, 2, 4), bonds: bondLines([1, 2], [2, 2], [2, 4]) }));
    expect(endpoints(expectRepaired(two, "Two atoms carried the number 2; bonds naming it join atom_002. Atom atom_004 may have lost bonds. " +
      "Bond bond_003, a bond between the two atoms numbered 2, was dropped.")))
      .toEqual([["bond_001", "atom_001", "atom_002"], ["bond_004", "atom_002", "atom_005"]]);
    const three = save(joinedChain(), chainV3000(4, { atoms: numberedAtoms(1, 2, 2, 2), bonds: bondLines([1, 2], [2, 2]) }));
    expect(endpoints(expectRepaired(three, "Three atoms carried the number 2; bonds naming it join atom_002. " +
      "Atoms atom_004 and atom_005 may have lost bonds. Bond bond_003, a bond between two of the atoms numbered 2, was dropped.")))
      .toEqual([["bond_001", "atom_001", "atom_002"]]);
  });

  it("a renumbered bond that loses its colour or notes is named", () => {
    const document = applyPatch(joinedChain(), { op: "updateObject", objectId: "m", changes: {
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_001", "atom_002", "atom_004"), bond("bond_004", "atom_004", "atom_005")],
      style: { bondColors: { bond_001: "#00ff00" } } } });
    const after = expectRepaired(save(document, chainV3000(4)), "A second bond bond_001 is now bond_005. " +
      "Bond bond_005 lost its colour or notes, which stay with bond_001.");
    expect(endpoints(after)).toEqual([["bond_001", "atom_001", "atom_002"], ["bond_005", "atom_002", "atom_004"], ["bond_004", "atom_004", "atom_005"]]);
  });

  it("a dropped added bond keeps its number from the bond renumbered in the same save", () => {
    const document = applyPatch(joinedChain(), { op: "updateObject", objectId: "m", changes: {
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_001", "atom_002", "atom_004")] } });
    // The third bond is new, numbered bond_003, and dropped: the repeated bond_001 must not take that number.
    const result = save(document, chainV3000(4, { bonds: bondLines([1, 2], [2, 3], [3, 3]) }));
    const after = expectRepaired(result, "A second bond bond_001 is now bond_004. Bond bond_003, from atom_004 to itself, was dropped.");
    expect(endpoints(after)).toEqual([["bond_001", "atom_001", "atom_002"], ["bond_004", "atom_002", "atom_004"]]);
  });

  it("a dropped bond whose id a remaining bond has is described without it", () => {
    const document = applyPatch(joinedChain(), { op: "updateObject", objectId: "m", changes: {
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_001", "atom_002", "atom_004")] } });
    const after = expectRepaired(save(document, chainV3000(4, { bonds: bondLines([1, 2], [3, 3]) })), "A bond from atom_004 to itself was dropped.");
    expect(endpoints(after)).toEqual([["bond_001", "atom_001", "atom_002"]]);
  });

  it("a lone pair stays on the first of two atoms a file gave one id", () => {
    const base = opened([molecule("m", {
      atoms: [atom("atom_001", 200, 200), atom("atom_002", 230, 200), atom("atom_003", 260, 200), atom("atom_004", 290, 200)],
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_002", "atom_003"), bond("bond_003", "atom_003", "atom_004")]
    })]);
    const repeated = applyPatch(selectDocumentObject(base, "m"), { op: "updateObject", objectId: "m", changes: {
      atoms: [atom("atom_001", 200, 200), atom("atom_002", 230, 200), atom("atom_002", 260, 200), atom("atom_004", 290, 200)],
      bonds: [bond("bond_001", "atom_001", "atom_002"), bond("bond_002", "atom_002", "atom_004")] } });
    const document = applyPatch(repeated, { op: "addObject", pageId: repeated.pages[0]!.id, object: {
      id: "pair", type: "electron-mark", markKind: "lone-pair", x: 225, y: 185, width: 10, height: 6, rotation: 0, style: {},
      anchor: { kind: "atom", objectId: "m", atomId: "atom_002" }
    } });
    const markOf = (one: ChemDraftDocument) => one.pages[0]!.objects.find((object) => object.id === "pair")!;
    const result = save(document, chainV3000(4));
    expect(result.refusal).toBeUndefined();
    const before = moleculeOf(document, "m").atoms[1]!;
    const after = moleculeOf(result.document, "m").atoms[1]!;
    expect(after.id).toBe("atom_002");
    expect(markOf(result.document)).toMatchObject({ anchor: { kind: "atom", objectId: "m", atomId: "atom_002" } });
    expect(markOf(result.document).x - after.x).toBeCloseTo(markOf(document).x - before.x, 6);
    expect(markOf(result.document).y - after.y).toBeCloseTo(markOf(document).y - before.y, 6);
  });
});

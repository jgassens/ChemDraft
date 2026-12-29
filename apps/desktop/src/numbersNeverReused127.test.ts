import { describe, expect, it } from "vitest";
import {
  applyPatch, createEmptyDocument, serializeDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  applyFreeformSingleBondToolAtPoint, applyNativeMoleculePartsDelete, commitNativeAtomLabelTarget, nativeSingleBondHotkeyAtAtomTarget,
  normalizeCommittedDocument, openNativeDocument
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

    const grown = grow(deleted, "atom_002", { x: 20, y: -20 });
    const after = moleculeOf(grown);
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
    const ids = idsOf(molecules[0]!);
    expect(ids.atoms).toHaveLength(4);
    expect(ids.atoms).not.toContain("atom_003");
    expect(ids.bonds).not.toContain("bond_002");
    expect(new Set(ids.atoms).size).toBe(4);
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
        compatibility: { warnings: [], unknown: { pluginNotesByAtomId: { atom_006: "kept for the plugin" }, pluginNotesByBondId: { bond_004: "kept too" } } }
      })
    ]);
    const typed = commitNativeAtomLabelTarget(document, atomTarget(document, "atom_002", "first"), "Cl", { replaceElement: true });
    const after = moleculeOf(typed.document, "first");
    expect(after.atoms.length, JSON.stringify([typed.message, typed.refusal])).toBe(4);
    const added = after.atoms.find(({ id }) => !["atom_001", "atom_002", "atom_003"].includes(id))!;
    const addedBond = after.bonds.find(({ id }) => !["bond_001", "bond_002"].includes(id))!;
    expect(added.id).not.toBe("atom_006");
    expect(addedBond.id).not.toBe("bond_004");
  });
});

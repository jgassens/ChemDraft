// Findings of the review of the 1.2.7 sign rule that live in this package: F7's counted changes (an atom is never charged
// for a sign it did not count), F9's warning for explicit signs beyond a saved share, and F10's radical layout, which
// counts a dot as carried by an atom only when the dot is explicitly that atom's.
import { describe, expect, it } from "vitest";
import { createEmptyDocument, type DocumentObject, type ElectronMarkObject, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { countedChargeChange, countedRadicalChange } from "../src/electronMarks";
import { radicalDotMarksForMolecule } from "../src/radicalRepresentation";

function atom(id: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom {
  return { id, element: "C", x, y, formalCharge: 0, ...extra };
}

function molecule(id: string, atoms: MoleculeAtom[]): MoleculeObject {
  return { id, type: "molecule", x: atoms[0]!.x, y: atoms[0]!.y, width: 0, height: 0, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", atoms, bonds: [], superatoms: [], rGroups: [] };
}

const dot = (id: string, extra: Partial<ElectronMarkObject> = {}): ElectronMarkObject => ({
  id, type: "electron-mark", markKind: "radical-dot", x: 212, y: 186, width: 8, height: 8, rotation: 0, style: {},
  anchor: { kind: "atom", objectId: "m", atomId: "c" }, ...extra
});

function pageOf(objects: DocumentObject[]) {
  const document = createEmptyDocument({ pageId: "p", now: "2026-12-31T00:00:00.000Z" });
  document.pages[0]!.objects = objects;
  return document.pages[0]!;
}

describe("F10: radical layout counts only an explicit dot as carried by its atom", () => {
  const carbon = () => molecule("m", [atom("c", 200, 200, { markRadicals: 1 })]);

  it.each([
    ["an explicit dot", { atomAssociation: "explicit" as const }, 0],
    ["an unresolved dot that still names the atom", { atomAssociation: "unresolved" as const }, 1],
    ["a dot with no record that names the atom", {}, 1]
  ])("%s: %i dot(s) still to draw", (_name, record, drawn) => {
    const object = carbon();
    const page = pageOf([object, dot("d", record)]);
    const { marks } = radicalDotMarksForMolecule(page, object);
    expect(marks).toHaveLength(drawn);
    for (const mark of marks) expect(mark).toMatchObject({ atomAssociation: "explicit", anchor: { kind: "atom", objectId: "m", atomId: "c" } });
    // The unresolved dot stays where it is, and the planned dot clears it.
    if (drawn === 1) {
      const fresh = marks[0]!;
      expect(Math.abs(fresh.x - 212) >= 8 || Math.abs(fresh.y - 186) >= 8).toBe(true);
    }
  });
});

describe("F7: what taking signs away does to a charge the atom counted", () => {
  const none = { positive: 0, negative: 0 };

  it("a sign beyond the saved share gives nothing back; a counted one does", () => {
    // Saved +1: two + shown, one counted, one beyond.
    expect(countedChargeChange({ positive: 2, negative: 0 }, { positive: 1, negative: 0 }, 1)).toBe(0);
    expect(countedChargeChange({ positive: 2, negative: 0 }, none, 1)).toBe(-1);
    expect(countedChargeChange({ positive: 1, negative: 0 }, none, 1)).toBe(-1);
    // Saved nothing: a shown + was never counted.
    expect(countedChargeChange({ positive: 1, negative: 0 }, none, 0)).toBe(0);
    // An opposite sign is beyond the share whichever it is.
    expect(countedChargeChange({ positive: 1, negative: 1 }, { positive: 1, negative: 0 }, 1)).toBe(0);
    expect(countedChargeChange({ positive: 0, negative: 1 }, none, -1)).toBe(1);
  });

  it("a sign added always counts", () => {
    expect(countedChargeChange(none, { positive: 1, negative: 0 }, 0)).toBe(1);
    expect(countedChargeChange({ positive: 1, negative: 0 }, { positive: 2, negative: 0 }, 1)).toBe(1);
    expect(countedChargeChange(none, { positive: 0, negative: 2 }, 0)).toBe(-2);
  });

  it("unpaired electrons follow the same rule", () => {
    expect(countedRadicalChange(2, 1, 1)).toBe(0);
    expect(countedRadicalChange(2, 0, 1)).toBe(-1);
    expect(countedRadicalChange(1, 0, 0)).toBe(0);
    expect(countedRadicalChange(0, 1, 0)).toBe(1);
  });
});

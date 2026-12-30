import { describe, expect, it } from "vitest";
import { createEmptyDocument, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { electronMarkAssociationRadiusPx, transformPointForObject } from "@chemdraft/layout-engine";
import { committedElectronMarkAssignments, electronMarkAtomContribution, nativeChargeMarkCenter, nativeElectronMarkAssignments, nativeElectronMarkAtomKey } from "../src/electronMarks";

function fixture() {
  const page = createEmptyDocument().pages[0]!;
  const molecule: MoleculeObject = {
    id: "molecule", type: "molecule", x: 100, y: 100, width: 40, height: 0, rotation: 0,
    style: { bondLengthPx: 40 }, structureFormat: "smiles", structure: "O=C",
    atoms: [
      { id: "oxygen", element: "O", x: 100, y: 100, formalCharge: 0 },
      { id: "carbon", element: "C", x: 140, y: 100, formalCharge: 0 }
    ],
    bonds: [{ id: "bond", fromAtomId: "oxygen", toAtomId: "carbon", order: "double" }],
    superatoms: [], rGroups: []
  };
  const mark: ElectronMarkObject = {
    id: "mark", type: "electron-mark", x: 104, y: 94, width: 12, height: 12, rotation: 0,
    style: {}, markKind: "charge", charge: -1, anchor: { kind: "point", point: { x: 110, y: 100 } }
  };
  page.objects = [molecule, mark];
  return { page, molecule, mark };
}

describe("nativeElectronMarkAssignments", () => {
  it("uses the nearest atom even when the charge and radical exceed its valence", () => {
    const { page, molecule, mark } = fixture();
    mark.radical = true;
    const before = structuredClone(page);
    const result = nativeElectronMarkAssignments(page);
    expect(result.anchorByMarkId.get(mark.id)).toEqual({ objectId: molecule.id, atomId: "oxygen" });
    expect([...result.assignedChargeByAtomKey]).toEqual([[nativeElectronMarkAtomKey(molecule.id, "oxygen"), -1]]);
    expect([...result.assignedRadicalsByAtomKey]).toEqual([[nativeElectronMarkAtomKey(molecule.id, "oxygen"), 1]]);
    expect(page).toEqual(before);
  });

  it("never counts an opening-unresolved mark, even when it is nearest and could fill the saved share", () => {
    const { page, molecule, mark } = fixture();
    molecule.atoms[0]!.formalCharge = -1;
    molecule.atoms[0]!.markCharge = -1;
    mark.atomAssociation = "unresolved";
    for (const assignments of [nativeElectronMarkAssignments(page), committedElectronMarkAssignments(page)]) {
      expect(assignments.anchorByMarkId.has(mark.id)).toBe(true);
      expect(assignments.anchorByMarkId.get(mark.id)).toBeUndefined();
      expect(assignments.assignedChargeByAtomKey.size).toBe(0);
      expect(assignments.assignedRadicalsByAtomKey.size).toBe(0);
    }
  });

  it.each([false, true])("retains a distant atom anchor only when explicit is %s", explicit => {
    const { page, molecule, mark } = fixture();
    mark.x = 494;
    mark.anchor = { kind: "atom", objectId: molecule.id, atomId: "oxygen" };
    if (explicit) mark.atomAssociation = "explicit";
    const result = nativeElectronMarkAssignments(page);
    expect(result.anchorByMarkId.get(mark.id)).toEqual(explicit ? { objectId: molecule.id, atomId: "oxygen" } : undefined);
    expect(result.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen")) ?? 0).toBe(explicit ? -1 : 0);
  });

  it("keeps an in-radius legacy anchor even when another atom is nearer", () => {
    const { page, molecule, mark } = fixture();
    mark.anchor = { kind: "atom", objectId: molecule.id, atomId: "carbon" };
    expect(nativeElectronMarkAssignments(page).anchorByMarkId.get(mark.id))
      .toEqual({ objectId: molecule.id, atomId: "carbon" });
  });

  it.each(["point", "atom"] as const)("suppresses both passes for a floating drop with a %s anchor for this call only", kind => {
    const { page, molecule, mark } = fixture();
    if (kind === "atom") {
      mark.anchor = { kind, objectId: molecule.id, atomId: "oxygen" };
      mark.atomAssociation = "explicit";
    }
    const suppressed = nativeElectronMarkAssignments(page, { floatingElectronMarkIds: new Set([mark.id]) });
    expect(suppressed.anchorByMarkId.has(mark.id)).toBe(true);
    expect(suppressed.anchorByMarkId.get(mark.id)).toBeUndefined();
    expect(suppressed.assignedChargeByAtomKey.size).toBe(0);
    expect(suppressed.assignedRadicalsByAtomKey.size).toBe(0);
    expect(nativeElectronMarkAssignments(page).anchorByMarkId.get(mark.id))
      .toEqual({ objectId: molecule.id, atomId: "oxygen" });
  });

  it("uses proximity when an explicit anchor references a missing atom", () => {
    const { page, molecule, mark } = fixture();
    const nearby: MoleculeObject = {
      ...molecule, id: "nearby", atoms: [{ id: "other", element: "N", x: 110, y: 100, formalCharge: 1, markCharge: 1 }],
      bonds: []
    };
    page.objects.push(nearby);
    mark.anchor = { kind: "atom", objectId: molecule.id, atomId: "missing" };
    mark.atomAssociation = "explicit";
    const result = nativeElectronMarkAssignments(page);
    expect(result.anchorByMarkId.get(mark.id)).toEqual({ objectId: "nearby", atomId: "other" });
    expect(result.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey("nearby", "other"))).toBe(-1);
  });

  it("scales legacy capture with the molecule's drawing style", () => {
    const { page, molecule, mark } = fixture();
    molecule.style.bondLengthPx = 80;
    mark.x = 14; // Centre 20 is 80 px from oxygen: outside the base radius, inside this style's.
    expect(nativeElectronMarkAssignments(page).anchorByMarkId.get(mark.id))
      .toEqual({ objectId: molecule.id, atomId: "oxygen" });
  });

  it("anchors lone pairs without adding chemical contributions", () => {
    const { page, molecule, mark } = fixture();
    mark.markKind = "lone-pair";
    delete mark.charge;
    expect(electronMarkAtomContribution(mark)).toEqual({ charge: 0, radicals: 0 });
    const result = nativeElectronMarkAssignments(page);
    expect(result.anchorByMarkId.get(mark.id)).toEqual({ objectId: molecule.id, atomId: "oxygen" });
    expect(result.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(0);
    expect(result.assignedRadicalsByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(0);
  });
});


describe("recorded ownership and counted-mark safety", () => {
  it.each(["bond", "object"] as const)("an explicit %s anchor retains baseline proximity counting", kind => {
    const { page, molecule, mark } = fixture();
    mark.anchor = kind === "bond"
      ? { kind, objectId: "molecule", bondId: "bond" }
      : { kind, objectId: "molecule" };
    mark.atomAssociation = "explicit";
    for (const assignments of [nativeElectronMarkAssignments(page), committedElectronMarkAssignments(page)]) {
      expect(assignments.anchorByMarkId.get(mark.id)).toEqual({ objectId: molecule.id, atomId: "oxygen" });
      expect(assignments.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(-1);
      expect(assignments.assignedRadicalsByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(0);
    }
  });

  it("keeps molecule and atom ids containing newlines in distinct assignment entries", () => {
    const { page, molecule, mark } = fixture();
    const first: MoleculeObject = {
      ...molecule, id: "m\nx", atoms: [{ id: "y", element: "N", x: 100, y: 100, formalCharge: -1, markCharge: -1 }], bonds: []
    };
    const second: MoleculeObject = {
      ...molecule, id: "m", atoms: [{ id: "x\ny", element: "N", x: 300, y: 100, formalCharge: 0 }], bonds: []
    };
    page.objects = [first, second, mark];
    const firstKey = nativeElectronMarkAtomKey("m\nx", "y");
    const secondKey = nativeElectronMarkAtomKey("m", "x\ny");
    expect(firstKey).not.toBe(secondKey);
    for (const assignments of [nativeElectronMarkAssignments(page), committedElectronMarkAssignments(page)]) {
      expect(assignments.anchorByMarkId.get(mark.id)).toEqual({ objectId: "m\nx", atomId: "y" });
      expect(assignments.assignedChargeByAtomKey.get(firstKey)).toBe(-1);
      expect(assignments.assignedChargeByAtomKey.has(secondKey)).toBe(false);
    }
  });

  describe.each(["point", "bond"] as const)("duplicate ids with one ignored mark and a %s anchor", kind => {
    it.each(["counted-first", "ignored-first"] as const)("%s on a rotated molecule keeps the counted contribution", order => {
      const { page, molecule, mark } = fixture();
      molecule.rotation = 90;
      molecule.atoms[0]!.formalCharge = -1;
      molecule.atoms[0]!.markCharge = -1;
      if (kind === "bond") mark.anchor = { kind, objectId: molecule.id, bondId: "bond" };
      const ignored: ElectronMarkObject = { ...mark, markKind: "unknown" };
      page.objects = [molecule, ...(order === "counted-first" ? [mark, ignored] : [ignored, mark])];
      const raw = nativeElectronMarkAssignments(page);
      const committed = committedElectronMarkAssignments(page);
      for (const assignments of [raw, committed]) {
        expect(assignments.anchorByMarkId.get(mark.id)).toEqual({ objectId: molecule.id, atomId: "oxygen" });
        expect(assignments.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(-1);
        expect(assignments.assignedRadicalsByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(0);
      }
    });
  });

  it("subtracts a counted point sharing an ignored mark's id before proving a separate legacy bond mark", () => {
    const { page, molecule, mark } = fixture();
    molecule.rotation = 90;
    molecule.atoms[0]!.formalCharge = -1;
    molecule.atoms[0]!.markCharge = -1;
    const ignored: ElectronMarkObject = { ...mark, markKind: "unknown" };
    const legacy: ElectronMarkObject = {
      ...mark, id: "legacy", x: 94, y: 134,
      anchor: { kind: "bond", objectId: molecule.id, bondId: "bond" }
    };
    page.objects = [molecule, ignored, mark, legacy];
    const drawnOxygen = transformPointForObject(molecule, molecule.atoms[0]!);
    const displayedDistance = Math.hypot(
      nativeChargeMarkCenter(legacy).x - drawnOxygen.x,
      nativeChargeMarkCenter(legacy).y - drawnOxygen.y
    );
    expect(displayedDistance).toBeGreaterThan(electronMarkAssociationRadiusPx(molecule));

    const raw = nativeElectronMarkAssignments(page);
    expect(raw.anchorByMarkId.get("legacy")).toEqual({ objectId: molecule.id, atomId: "oxygen" });
    const committed = committedElectronMarkAssignments(page);
    expect(committed.anchorByMarkId.get(mark.id)).toEqual({ objectId: molecule.id, atomId: "oxygen" });
    expect(committed.anchorByMarkId.get("legacy")).toBeUndefined();
    expect(committed.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(-1);
    expect(committed.assignedRadicalsByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(0);
  });

  it("restores the public contribution of a radical-flagged zero charge", () => {
    const { mark } = fixture();
    mark.charge = 0;
    mark.radical = true;
    expect(electronMarkAtomContribution(mark)).toEqual({ charge: 0, radicals: 1 });
  });
});

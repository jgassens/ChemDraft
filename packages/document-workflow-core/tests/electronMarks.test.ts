import { describe, expect, it } from "vitest";
import { createEmptyDocument, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import {
  committedElectronMarkAssignments, electronMarkAtomContribution, electronMarkAwaitsDecision, nativeElectronMarkAssignments,
  nativeElectronMarkAtomKey
} from "../src/electronMarks";

// 1.2.7 sign rule: a mark counts toward an atom only when it is recorded `atomAssociation: "explicit"` on a live atom
// (any distance). The cases below that once pinned nearest-atom or in-radius counting now pin "no owner" instead.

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

const both = (page: Parameters<typeof nativeElectronMarkAssignments>[0]) =>
  [nativeElectronMarkAssignments(page), committedElectronMarkAssignments(page)];

describe("nativeElectronMarkAssignments", () => {
  // Was: "uses the nearest atom even when the charge and radical exceed its valence" — distance no longer owns.
  it("gives a loose mark beside an atom no owner, however near it stands", () => {
    const { page, mark } = fixture();
    mark.radical = true;
    const before = structuredClone(page);
    for (const result of both(page)) {
      expect(result.anchorByMarkId.has(mark.id)).toBe(true);
      expect(result.anchorByMarkId.get(mark.id)).toBeUndefined();
      expect(result.assignedChargeByAtomKey.size).toBe(0);
      expect(result.assignedRadicalsByAtomKey.size).toBe(0);
    }
    expect(page).toEqual(before);
  });

  it("never counts an opening-unresolved mark, even when it is nearest and could fill the saved share", () => {
    const { page, molecule, mark } = fixture();
    molecule.atoms[0]!.formalCharge = -1;
    molecule.atoms[0]!.markCharge = -1;
    mark.atomAssociation = "unresolved";
    for (const assignments of both(page)) {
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

  // Was: "keeps an in-radius legacy anchor even when another atom is nearer" — a non-explicit anchor is not an owner.
  it("gives an in-radius atom anchor with no recorded association no owner", () => {
    const { page, molecule, mark } = fixture();
    mark.anchor = { kind: "atom", objectId: molecule.id, atomId: "carbon" };
    for (const result of both(page)) expect(result.anchorByMarkId.get(mark.id)).toBeUndefined();
    expect(electronMarkAwaitsDecision(mark, () => true)).toBe(true);
  });

  // Was: the point form expected a nearest-atom owner without the option; an explicit atom anchor keeps that check.
  it("suppresses an explicit owner for a floating drop for this call only", () => {
    const { page, molecule, mark } = fixture();
    mark.anchor = { kind: "atom", objectId: molecule.id, atomId: "oxygen" };
    mark.atomAssociation = "explicit";
    const suppressed = nativeElectronMarkAssignments(page, { floatingElectronMarkIds: new Set([mark.id]) });
    expect(suppressed.anchorByMarkId.has(mark.id)).toBe(true);
    expect(suppressed.anchorByMarkId.get(mark.id)).toBeUndefined();
    expect(suppressed.assignedChargeByAtomKey.size).toBe(0);
    expect(suppressed.assignedRadicalsByAtomKey.size).toBe(0);
    expect(nativeElectronMarkAssignments(page).anchorByMarkId.get(mark.id))
      .toEqual({ objectId: molecule.id, atomId: "oxygen" });
  });

  // Was: "falls back to distance when an explicit anchor references a missing atom" — no fallback by distance now.
  it("gives an explicit anchor on a missing atom no owner and leaves it waiting for its decision", () => {
    const { page, molecule, mark } = fixture();
    mark.anchor = { kind: "atom", objectId: molecule.id, atomId: "missing" };
    mark.atomAssociation = "explicit";
    for (const result of both(page)) expect(result.anchorByMarkId.get(mark.id)).toBeUndefined();
    expect(electronMarkAwaitsDecision(mark, (objectId, atomId) => objectId === molecule.id && atomId !== "missing")).toBe(true);
  });

  // Was: "scales legacy capture with the molecule's drawing style" — capture radius no longer owns anything.
  it("gives a loose mark within the style-scaled radius no owner", () => {
    const { page, molecule, mark } = fixture();
    molecule.style.bondLengthPx = 80;
    mark.x = 14;
    for (const result of both(page)) expect(result.anchorByMarkId.get(mark.id)).toBeUndefined();
  });

  // Was: a loose lone pair took the nearest atom — a lone pair now belongs to the atom its anchor names, at any distance.
  it("anchors lone pairs by their atom link without adding chemical contributions", () => {
    const { page, molecule, mark } = fixture();
    mark.markKind = "lone-pair";
    delete mark.charge;
    expect(electronMarkAtomContribution(mark)).toEqual({ charge: 0, radicals: 0 });
    expect(nativeElectronMarkAssignments(page).anchorByMarkId.get(mark.id)).toBeUndefined();
    mark.anchor = { kind: "atom", objectId: molecule.id, atomId: "oxygen" };
    mark.x = 600;
    const result = nativeElectronMarkAssignments(page);
    expect(result.anchorByMarkId.get(mark.id)).toEqual({ objectId: molecule.id, atomId: "oxygen" });
    expect(result.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(0);
    expect(result.assignedRadicalsByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(0);
  });

  it("an explicit sign on an ineligible graph, or on a duplicated molecule id, has no owner", () => {
    const { page, molecule, mark } = fixture();
    mark.anchor = { kind: "atom", objectId: molecule.id, atomId: "oxygen" };
    mark.atomAssociation = "explicit";
    page.objects = [molecule, { ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom })) }, mark];
    for (const result of both(page)) expect(result.anchorByMarkId.get(mark.id)).toBeUndefined();
    page.objects = [{ ...molecule, bonds: [{ ...molecule.bonds[0]!, toAtomId: "gone" }] }, mark];
    for (const result of both(page)) expect(result.anchorByMarkId.get(mark.id)).toBeUndefined();
  });
});


describe("recorded ownership and counted-mark safety", () => {
  // Was: "an explicit %s anchor retains baseline proximity counting" — a bond or object anchor names no atom.
  it.each(["bond", "object"] as const)("an explicit %s anchor counts toward no atom", kind => {
    const { page, mark } = fixture();
    mark.anchor = kind === "bond"
      ? { kind, objectId: "molecule", bondId: "bond" }
      : { kind, objectId: "molecule" };
    mark.atomAssociation = "explicit";
    for (const assignments of both(page)) {
      expect(assignments.anchorByMarkId.get(mark.id)).toBeUndefined();
      expect(assignments.assignedChargeByAtomKey.size).toBe(0);
    }
  });

  // Same ids as before; the mark now names its atom explicitly instead of standing nearest to it.
  it("keeps molecule and atom ids containing newlines in distinct assignment entries", () => {
    const { page, molecule, mark } = fixture();
    const first: MoleculeObject = {
      ...molecule, id: "m\nx", atoms: [{ id: "y", element: "N", x: 100, y: 100, formalCharge: -1, markCharge: -1 }], bonds: []
    };
    const second: MoleculeObject = {
      ...molecule, id: "m", atoms: [{ id: "x\ny", element: "N", x: 300, y: 100, formalCharge: 0 }], bonds: []
    };
    mark.anchor = { kind: "atom", objectId: "m\nx", atomId: "y" };
    mark.atomAssociation = "explicit";
    page.objects = [first, second, mark];
    const firstKey = nativeElectronMarkAtomKey("m\nx", "y");
    const secondKey = nativeElectronMarkAtomKey("m", "x\ny");
    expect(firstKey).not.toBe(secondKey);
    for (const assignments of both(page)) {
      expect(assignments.anchorByMarkId.get(mark.id)).toEqual({ objectId: "m\nx", atomId: "y" });
      expect(assignments.assignedChargeByAtomKey.get(firstKey)).toBe(-1);
      expect(assignments.assignedChargeByAtomKey.has(secondKey)).toBe(false);
    }
  });

  // Was: a rotated molecule's legacy proof kept the counted contribution — the proof is gone; only explicit counts.
  describe.each(["counted-first", "ignored-first"] as const)("duplicate ids with one ignored mark (%s)", order => {
    it("on a rotated molecule counts the explicit mark once and the ignored one never", () => {
      const { page, molecule, mark } = fixture();
      molecule.rotation = 90;
      molecule.atoms[0]!.formalCharge = -1;
      molecule.atoms[0]!.markCharge = -1;
      mark.anchor = { kind: "atom", objectId: molecule.id, atomId: "oxygen" };
      mark.atomAssociation = "explicit";
      const ignored: ElectronMarkObject = { ...mark, markKind: "unknown" };
      page.objects = [molecule, ...(order === "counted-first" ? [mark, ignored] : [ignored, mark])];
      for (const assignments of both(page)) {
        expect(assignments.anchorByMarkId.get(mark.id)).toEqual({ objectId: molecule.id, atomId: "oxygen" });
        expect(assignments.assignedChargeByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(-1);
        expect(assignments.assignedRadicalsByAtomKey.get(nativeElectronMarkAtomKey(molecule.id, "oxygen"))).toBe(0);
      }
    });
  });

  // Was: "uses the first same-id mark's zero contribution before proving a separate legacy bond mark" — no proof now.
  it("a legacy bond mark beside a turned molecule counts toward no atom, however its share is stored", () => {
    const { page, molecule, mark } = fixture();
    molecule.rotation = 90;
    molecule.atoms[0]!.formalCharge = -1;
    molecule.atoms[0]!.markCharge = -1;
    const legacy: ElectronMarkObject = { ...mark, id: "legacy", anchor: { kind: "bond", objectId: molecule.id, bondId: "bond" } };
    page.objects = [molecule, legacy];
    for (const assignments of both(page)) {
      expect(assignments.anchorByMarkId.get("legacy")).toBeUndefined();
      expect(assignments.assignedChargeByAtomKey.size).toBe(0);
    }
  });

  it("restores the public contribution of a radical-flagged zero charge", () => {
    const { mark } = fixture();
    mark.charge = 0;
    mark.radical = true;
    expect(electronMarkAtomContribution(mark)).toEqual({ charge: 0, radicals: 1 });
  });

  it("only the three final records stop a sign from waiting for its decision", () => {
    const { molecule, mark } = fixture();
    const live = (objectId: string, atomId: string) => objectId === molecule.id && atomId === "oxygen";
    expect(electronMarkAwaitsDecision(mark, live)).toBe(true);
    expect(electronMarkAwaitsDecision({ ...mark, atomAssociation: "explicit" }, live)).toBe(false);
    expect(electronMarkAwaitsDecision({ ...mark, atomAssociation: "unresolved" }, live)).toBe(false);
    expect(electronMarkAwaitsDecision({ ...mark, atomAssociation: "explicit",
      anchor: { kind: "atom", objectId: molecule.id, atomId: "oxygen" } }, live)).toBe(false);
    expect(electronMarkAwaitsDecision({ ...mark, markKind: "lone-pair", charge: undefined }, live)).toBe(false);
  });
});

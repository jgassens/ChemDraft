import { describe, expect, it } from "vitest";
import {
  createEmptyDocument,
  type DocumentObject,
  type DocumentPage,
  type ElectronMarkObject,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  committedElectronMarkAssignments,
  electronMarkOwner,
  nativeElectronMarkAssignments,
  nativeElectronMarkAtomKey
} from "../src/electronMarks";

// The rotated-molecule legacy proof these cases once pinned (a bond- or object-anchored mark kept by a turned
// molecule's stored share or by reaching the drawn atom) was removed by the 1.2.7 sign rule: an owner is only ever an
// explicit atom record. Each case now pins that rule on the same turned drawing.

type Stored = { charge: number; radicals: number };

const o = { objectId: "A", atomId: "o" };
const oKey = nativeElectronMarkAtomKey("A", "o");

function pageOf(objects: DocumentObject[]): DocumentPage {
  const page = createEmptyDocument().pages[0]!;
  page.objects = objects;
  return page;
}

/** Molecule `A` (C–O, 80 px bond, default style) turned by `rotation`, plus a distant ethane `E`. */
function turned(rotation: number, stored: Stored): MoleculeObject[] {
  const oxygen: MoleculeObject["atoms"][number] = { id: "o", element: "O", x: 240, y: 200, formalCharge: stored.charge };
  if (stored.charge !== 0 || stored.radicals !== 0) {
    oxygen.markCharge = stored.charge;
    oxygen.markRadicals = stored.radicals;
  }
  const A: MoleculeObject = {
    id: "A", type: "molecule", x: 160, y: 200, width: 80, height: 0, rotation,
    style: {}, structureFormat: "smiles", structure: "CO",
    atoms: [{ id: "c", element: "C", x: 160, y: 200, formalCharge: 0 }, oxygen],
    bonds: [{ id: "co", fromAtomId: "c", toAtomId: "o", order: "single" }],
    superatoms: [], rGroups: []
  };
  const E: MoleculeObject = {
    id: "E", type: "molecule", x: 600, y: 500, width: 22, height: 0, rotation: 0,
    style: {}, structureFormat: "smiles", structure: "CC",
    atoms: [
      { id: "e1", element: "C", x: 600, y: 500, formalCharge: 0 },
      { id: "e2", element: "C", x: 622, y: 500, formalCharge: 0 }
    ],
    bonds: [{ id: "ee", fromAtomId: "e1", toAtomId: "e2", order: "single" }],
    superatoms: [], rGroups: []
  };
  return [A, E];
}

/** A 12 × 12 mark placed by its center. */
function markAt(id: string, cx: number, cy: number, fields: Partial<ElectronMarkObject>): ElectronMarkObject {
  return {
    id, type: "electron-mark", x: cx - 6, y: cy - 6, width: 12, height: 12, rotation: 0,
    style: {}, markKind: "charge", charge: -1, anchor: { kind: "point" }, ...fields
  };
}

const bondAnchor = { anchor: { kind: "bond", objectId: "A", bondId: "co" } } as const;
const objectAnchor = { anchor: { kind: "object", objectId: "A" } } as const;
const oLink = { kind: "atom", objectId: "A", atomId: "o" } as const;

describe("commit owner of a mark beside a turned molecule", () => {
  describe.each([["a: bond anchor", bondAnchor], ["f: object anchor", objectAnchor]] as const)("%s", (_name, anchor) => {
    it.each([0, 37, 90])("has no owner at %s°, whether or not O stores the charge", rotation => {
      for (const stored of [{ charge: 0, radicals: 0 }, { charge: -1, radicals: 0 }]) {
        const page = pageOf([...turned(rotation, stored), markAt("m", 240, 190, anchor)]);
        for (const assignments of [nativeElectronMarkAssignments(page), committedElectronMarkAssignments(page)]) {
          expect(assignments.anchorByMarkId.get("m")).toBeUndefined();
          expect(assignments.assignedChargeByAtomKey.size).toBe(0);
        }
      }
    });
  });

  it.each([0, 37, 90, 180])("an explicit link to O owns at %s°, at any distance from the drawn atom", rotation => {
    for (const [cx, cy] of [[240, 190], [900, 900]] as const) {
      const page = pageOf([...turned(rotation, { charge: -1, radicals: 0 }),
        markAt("m", cx, cy, { anchor: oLink, atomAssociation: "explicit", radical: true })]);
      for (const assignments of [nativeElectronMarkAssignments(page), committedElectronMarkAssignments(page)]) {
        expect(assignments.anchorByMarkId.get("m")).toEqual(o);
        expect(assignments.assignedChargeByAtomKey.get(oKey)).toBe(-1);
        expect(assignments.assignedRadicalsByAtomKey.get(oKey)).toBe(1);
      }
    }
  });

  it.each([
    ["plain point", { anchor: { kind: "point" } }],
    ["plain link to O at C", { anchor: oLink }],
    ["explicit point", { anchor: { kind: "point", point: { x: 240, y: 190 } }, atomAssociation: "explicit" }],
    ["unresolved link to O", { anchor: oLink, atomAssociation: "unresolved" }],
    ["explicit link to a missing atom", { anchor: { kind: "atom", objectId: "A", atomId: "gone" }, atomAssociation: "explicit" }]
  ] as const)("g: %s at 90° has no owner", (_name, fields) => {
    const page = pageOf([...turned(90, { charge: -1, radicals: 0 }), markAt("m", 160, 200, fields as Partial<ElectronMarkObject>)]);
    expect(committedElectronMarkAssignments(page).anchorByMarkId.get("m")).toBeUndefined();
  });

  it("e: a lone pair belongs to the atom its link names, bond-anchored ones to none", () => {
    const linked = markAt("lp", 900, 900, { markKind: "lone-pair", charge: undefined, anchor: oLink });
    const bonded = markAt("lb", 240, 190, { markKind: "lone-pair", charge: undefined, ...bondAnchor });
    const page = pageOf([...turned(90, { charge: 0, radicals: 0 }), linked, bonded]);
    const owners = committedElectronMarkAssignments(page).anchorByMarkId;
    expect(owners.get("lp")).toEqual(o);
    expect(owners.get("lb")).toBeUndefined();
  });
});

describe("duplicate molecule ids on one page", () => {
  // Was: "proves against the first molecule with the id and links through the last" — a duplicated id names nothing live.
  it("an explicit link through a duplicated molecule id has no owner", () => {
    const [A] = turned(90, { charge: -1, radicals: 0 });
    const page = pageOf([A!, { ...A!, x: 800 }, markAt("m", 240, 190, { anchor: oLink, atomAssociation: "explicit" })]);
    expect(committedElectronMarkAssignments(page).anchorByMarkId.get("m")).toBeUndefined();
  });
});

describe("electronMarkOwner", () => {
  function singleOxygenPage(center: { x: number; y: number }, fields: Partial<ElectronMarkObject> = {}) {
    const mol: MoleculeObject = {
      id: "mol", type: "molecule", x: 240, y: 200, width: 0, height: 0, rotation: 0,
      style: {}, structureFormat: "smiles", structure: "O",
      atoms: [{ id: "o", element: "O", x: 240, y: 200, formalCharge: 0 }],
      bonds: [], superatoms: [], rGroups: []
    };
    const m = markAt("m", center.x, center.y, { anchor: { kind: "atom", objectId: "mol", atomId: "o" }, atomAssociation: "explicit", ...fields });
    return { page: pageOf([mol, m]), m };
  }

  it("answers only for a member of the page given, by identity, the same in any order", () => {
    const P1 = singleOxygenPage({ x: 240, y: 190 });
    const P2 = singleOxygenPage({ x: 700, y: 500 }, { anchor: { kind: "point" }, atomAssociation: undefined });
    const molO = { objectId: "mol", atomId: "o" };
    const before1 = structuredClone(P1.page), before2 = structuredClone(P2.page);
    const ask = () => ({
      own1: electronMarkOwner(P1.page, P1.m),
      foreign: electronMarkOwner(P1.page, P2.m),
      copy: electronMarkOwner(P1.page, { ...P1.m }),
      own2: electronMarkOwner(P2.page, P2.m)
    });
    const first = ask();
    expect(first.own1).toEqual(molO);
    expect(first.foreign).toBeUndefined();
    expect(first.copy).toBeUndefined();
    expect(first.own2).toBeUndefined();
    expect(electronMarkOwner(P1.page, P1.m)).toEqual(molO);
    expect(electronMarkOwner(P2.page, P2.m)).toBeUndefined();
    expect(ask()).toEqual(first);
    expect(P1.page).toEqual(before1);
    expect(P2.page).toEqual(before2);
  });

  it("gives no owner to an unknown mark or a zero charge", () => {
    const { page, m } = singleOxygenPage({ x: 240, y: 190 });
    const u = markAt("u", 240, 190, { markKind: "unknown", anchor: m.anchor, atomAssociation: "explicit" });
    const z = markAt("z", 240, 190, { charge: 0, anchor: m.anchor, atomAssociation: "explicit" });
    page.objects = [...page.objects, u, z];
    expect(electronMarkOwner(page, u)).toBeUndefined();
    expect(electronMarkOwner(page, z)).toBeUndefined();
    expect(electronMarkOwner(page, m)).toEqual({ objectId: "mol", atomId: "o" });
  });

  it("gives two members sharing a mark id the batch's one entry for that id", () => {
    const { page, m } = singleOxygenPage({ x: 240, y: 190 });
    const twin = markAt("m", 240, 190, { markKind: "unknown" });
    page.objects = [...page.objects, twin];
    const batch = committedElectronMarkAssignments(page).anchorByMarkId.get("m");
    expect(batch).toEqual({ objectId: "mol", atomId: "o" });
    expect(electronMarkOwner(page, m)).toEqual(batch);
    expect(electronMarkOwner(page, twin)).toEqual(batch);
  });

  // Was: the point mark took O's stored −1 by distance — only the explicit mark owns now.
  it("matches the batch for every mark of a turned page", () => {
    const page = pageOf([
      ...turned(90, { charge: -1, radicals: 0 }),
      markAt("m1", 240, 190, bondAnchor),
      markAt("m2", 240, 190, bondAnchor),
      markAt("p", 240, 190, {}),
      markAt("x", 900, 900, { anchor: oLink, atomAssociation: "explicit" })
    ]);
    const batch = committedElectronMarkAssignments(page).anchorByMarkId;
    for (const object of page.objects) {
      if (object.type !== "electron-mark") continue;
      expect(electronMarkOwner(page, object), object.id).toEqual(batch.get(object.id));
    }
    expect([...batch]).toEqual([["m1", undefined], ["m2", undefined], ["p", undefined], ["x", o]]);
  });
});

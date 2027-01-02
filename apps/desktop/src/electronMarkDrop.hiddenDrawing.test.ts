// A sign that names an atom of a molecule shown as its 3D model alone keeps it when it is dragged within reach: in a selection
// (the document it is given already holds the mark moved) as when dragged by itself. Dragged out of reach it floats and the atom
// gives up exactly its share. A free sign never joins a hidden atom. A visible drawing is as before.
// The owner of a sign is the atom it names before the move, with everything at its old place, also when molecules move with it.
import { buildModel3dRecord, createEmptyDocument, readModel3d, withModel3d, withoutModel3d, type ChemDraftDocument,
  type DocumentObject, type ElectronMarkObject, type Model3dAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { committedElectronMarkAssignments, moleculeDrawingHidden } from "@chemdraft/document-workflow-core";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { describe, expect, it } from "vitest";
import { moveCanvasSelection, normalizeCommittedDocument, selectDocumentObjects } from "./documentWorkflow";
import { dropElectronMark, dropElectronMarksInSelection, resolveElectronMarksInSelectionTransform } from "./electronMarkDrop";

type Point = { x: number; y: number };

const documentOf = (...objects: DocumentObject[]): ChemDraftDocument => {
  const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "page_1" });
  return { ...empty, pages: [storedModel3dPage(objects)], selection: { pageId: "page_1", objectIds: [] } };
};
const moleculesOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const markOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is ElectronMarkObject => object.id === "mark")!;
const ownerOf = (document: ChemDraftDocument) =>
  committedElectronMarkAssignments(normalizeCommittedDocument(document).pages[0]!).anchorByMarkId.get("mark");

const markAt = (center: Point, extra: Partial<ElectronMarkObject>): ElectronMarkObject => ({
  id: "mark", type: "electron-mark", markKind: "charge", x: center.x - 6, y: center.y - 6, width: 12, height: 12, rotation: 0,
  style: {}, anchor: { kind: "point", point: center }, ...extra
});
const centerOf = (mark: ElectronMarkObject): Point => ({ x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 });

/** a0, the atom farthest to the left, and a1, its neighbor. */
function ends(molecule: MoleculeObject) {
  const a0 = molecule.atoms.reduce((left, atom) => atom.x < left.x ? atom : left);
  const bond = molecule.bonds.find(b => b.fromAtomId === a0.id || b.toAtomId === a0.id)!;
  const a1 = molecule.atoms.find(atom => atom.id === (bond.fromAtomId === a0.id ? bond.toAtomId : bond.fromAtomId))!;
  return { a0, a1, bond };
}

/** The atom of `molecule` nearest `point`. */
const nearestAtom = (molecule: MoleculeObject, point: Point) => molecule.atoms.reduce((best, atom) =>
  Math.hypot(atom.x - point.x, atom.y - point.y) < Math.hypot(best.x - point.x, best.y - point.y) ? atom : best);

const kinds = [{ markKind: "lone-pair" }, { markKind: "charge", charge: 1 }] as const;

/** `molecule`, its atoms changed, with its model made anew from them, so that its drawing is still hidden. */
function remodeled(molecule: MoleculeObject): MoleculeObject {
  const read = readModel3d(stored("caffeine"));
  if (read.status !== "current") throw new Error(read.status);
  const { atoms, bonds, coords3d, view, settings, updatedAt } = read.model;
  const bare = withoutModel3d(molecule);
  const next = withModel3d(bare, buildModel3dRecord({
    molecule: bare,
    atoms: atoms.map((atom): Model3dAtom => atom.id === undefined ? { ...atom }
      : { ...atom, formalCharge: bare.atoms.find(drawn => drawn.id === atom.id)!.formalCharge }),
    bonds: bonds.map(([from, to, order]) => [from, to, order] as const),
    coords3d: [...coords3d], view: { rotation: view.rotation, unitsPerAngstrom: view.unitsPerAngstrom, offset: view.offset },
    show: "3d", settings, updatedAt
  }));
  expect(moleculeDrawingHidden(next)).toBe(true);
  return next;
}

/** The caffeine shown as its model alone; for a charge mark, with the +1 it counts already on a0, as a mark's atom has it. */
function hiddenFor(kind: { markKind: string }): MoleculeObject {
  const plain = stored("caffeine");
  if (kind.markKind !== "charge") return plain;
  const { a0 } = ends(plain);
  return remodeled({ ...plain, atoms: plain.atoms.map(atom => atom.id === a0.id ? { ...atom, formalCharge: 1, markCharge: 1 } : atom) });
}

/**
 * A sign that names a0 of `molecule` (explicitly), 8 px beyond a0 away from a1, with a second object to select beside it.
 * `step` is the drag along a0 to a1, in px.
 */
function setup(molecule: MoleculeObject, extra: Partial<ElectronMarkObject>, step: number) {
  const { a0, a1 } = ends(molecule);
  const length = Math.hypot(a1.x - a0.x, a1.y - a0.y);
  const u = { x: (a1.x - a0.x) / length, y: (a1.y - a0.y) / length };
  const start = { x: a0.x - u.x * 8, y: a0.y - u.y * 8 };
  const mark = markAt(start, { ...extra, anchor: { kind: "atom", objectId: molecule.id, atomId: a0.id }, atomAssociation: "explicit" });
  const other: MoleculeObject = { ...withoutModel3d(molecule), id: "other", x: molecule.x + 400,
    atoms: [{ ...a0, id: "o0", element: "C", formalCharge: 0, x: a0.x + 400, y: a0.y - 150 }], bonds: [] };
  const document = normalizeCommittedDocument(documentOf(molecule, other, mark));
  return { a0, a1, document, delta: { x: u.x * step, y: u.y * step }, end: { x: start.x + u.x * step, y: start.y + u.y * step } };
}

function direct(document: ChemDraftDocument, delta: Point) {
  const mark = markOf(document), center = centerOf(mark);
  const r = dropElectronMark(document, "mark", { x: mark.x + delta.x, y: mark.y + delta.y },
    { x: center.x + delta.x, y: center.y + delta.y });
  return r.document;
}

function inSelection(document: ChemDraftDocument, delta: Point) {
  const center = centerOf(markOf(document));
  // The second object "other" only some documents have (`setup` adds it); select what is there.
  const ids = ["mark", ...(document.pages[0]!.objects.some(object => object.id === "other") ? ["other"] : [])];
  const selected = selectDocumentObjects(document, "page_1", ids);
  const r = dropElectronMarksInSelection(selected, ids, delta,
    { grabbedObjectId: "mark", point: { x: center.x + delta.x, y: center.y + delta.y } });
  return r.document;
}

describe("a mark of a hidden drawing dragged within reach of its atom, to a place nearer its neighbor", () => {
  for (const kind of kinds) {
    it(`${kind.markKind}: keeps its atom, as a direct drag and in a selection`, () => {
      const hidden = hiddenFor(kind);
      expect(moleculeDrawingHidden(hidden)).toBe(true);
      // 26 px: from 8 px outside a0 to 18 px inside, 4 px from a1.
      const { a0, a1, document, delta, end } = setup(hidden, kind, 26);
      expect(moleculeDrawingHidden(moleculesOf(document)[0]!)).toBe(true);
      expect(nearestAtom(hidden, end).id).toBe(a1.id);
      expect(Math.hypot(end.x - a0.x, end.y - a0.y)).toBeLessThan(25.3);
      expect(ownerOf(document)).toEqual({ objectId: hidden.id, atomId: a0.id });
      for (const [how, after] of [["direct", direct(document, delta)], ["selection", inSelection(document, delta)]] as const) {
        expect(markOf(after).anchor, how).toMatchObject({ kind: "atom", objectId: hidden.id, atomId: a0.id });
        expect(ownerOf(after), how).toEqual({ objectId: hidden.id, atomId: a0.id });
        expect(moleculesOf(after)[0]!.atoms, how).toEqual(moleculesOf(document)[0]!.atoms);
      }
    });

    it(`${kind.markKind}: dragged out of reach, floats and the atom gives up exactly its share, as a direct drag does`, () => {
      const hidden = hiddenFor(kind);
      const { a0, document, delta } = setup(hidden, kind, 150);
      const alone = direct(document, delta), selected = inSelection(document, delta);
      expect(ownerOf(alone)).toBeUndefined();
      expect(ownerOf(selected)).toBeUndefined();
      for (const [how, after] of [["direct", alone], ["selection", selected]] as const) {
        expect(markOf(after).anchor.kind, how).toBe("point");
        expect(markOf(after).atomAssociation, how).toBe("explicit");
        const atoms = moleculesOf(after)[0]!.atoms;
        // The charge's +1 goes with the sign; nothing else about any atom changes.
        const before = moleculesOf(document)[0]!.atoms;
        const atom = atoms.find(candidate => candidate.id === a0.id)!;
        if (kind.markKind === "charge") {
          expect(atom.formalCharge, how).toBe(0);
          expect(atom.markCharge, how).toBeUndefined();
        } else expect(atom, how).toEqual(before.find(candidate => candidate.id === a0.id));
        expect(atoms.filter(candidate => candidate.id !== a0.id), how).toEqual(before.filter(candidate => candidate.id !== a0.id));
      }
      expect(moleculesOf(selected)[0]!.atoms).toEqual(moleculesOf(alone)[0]!.atoms);
    });
  }

  it("a free sign never joins a hidden atom, dropped on it or near it", () => {
    const hidden = stored("caffeine");
    const { a0, a1 } = ends(hidden);
    const length = Math.hypot(a1.x - a0.x, a1.y - a0.y);
    const u = { x: (a1.x - a0.x) / length, y: (a1.y - a0.y) / length };
    // 30 px from a0 and out of its reach; 20 px of dragging bring it to 10 px from a0, 27 px to 3 px.
    const start = { x: a0.x - u.x * 30, y: a0.y - u.y * 30 };
    for (const association of ["explicit", "unresolved"] as const) {
      const mark = markAt(start, { markKind: "radical-dot", atomAssociation: association });
      const document = normalizeCommittedDocument(documentOf(hidden, { ...withoutModel3d(hidden), id: "other", atoms: [], bonds: [] }, mark));
      expect(ownerOf(document)).toBeUndefined();
      for (const step of [20, 27]) {
        const delta = { x: u.x * step, y: u.y * step };
        for (const after of [direct(document, delta), inSelection(document, delta)]) {
          expect(ownerOf(after), association).toBeUndefined();
          expect(markOf(after).anchor.kind).toBe("point");
          expect(moleculesOf(after)[0]!.atoms).toEqual(hidden.atoms);
        }
      }
    }
  });
});

describe("the same drag of a mark of a visible drawing", () => {
  it("takes the atom nearest the new place, as before", () => {
    const plain = withoutModel3d(stored("caffeine"));
    const { a0, a1, document, delta } = setup(plain, { markKind: "lone-pair" }, 26);
    expect(ownerOf(document)).toEqual({ objectId: plain.id, atomId: a0.id });
    expect(ownerOf(inSelection(document, delta))).toEqual({ objectId: plain.id, atomId: a1.id });
  });
});

/** The mark's charge and radical count and the atoms of `molecule`, as the chemistry sees them (not where they lie). */
const chemistryOf = (molecule: MoleculeObject) => molecule.atoms.map(({ id, element, formalCharge, markCharge, markRadicals }) =>
  ({ id, element, formalCharge, markCharge, markRadicals }));
const charges = (document: ChemDraftDocument) => Object.fromEntries(moleculesOf(document)
  .flatMap(molecule => molecule.atoms.map(atom => [`${molecule.id}.${atom.id}`, atom.formalCharge])));
const moleculeOf = (document: ChemDraftDocument, id: string) => moleculesOf(document).find(molecule => molecule.id === id)!;
const sameChemistry = (after: ChemDraftDocument, before: ChemDraftDocument, ids: readonly string[]) => {
  for (const id of ids) expect(chemistryOf(moleculeOf(after, id)), id).toEqual(chemistryOf(moleculeOf(before, id)));
};

/** `molecule` with `atomId` carrying the +1 that a charge mark on it counts, its drawing still hidden. */
function chargedHidden(molecule: MoleculeObject, atomId: string): MoleculeObject {
  return remodeled({ ...molecule, atoms: molecule.atoms.map(atom => atom.id === atomId ? { ...atom, formalCharge: 1, markCharge: 1 } : atom) });
}

/** A visible molecule of one nitrogen at `at`, with the +1 that a charge mark counts. */
const lone = (id: string, at: Point, charged: boolean): MoleculeObject => ({
  ...withoutModel3d(stored("caffeine")), id, x: at.x - 50, y: at.y - 30, width: 100, height: 60, bonds: [],
  atoms: [{ id: "n", element: charged ? "N" : "C", formalCharge: charged ? 1 : 0, ...(charged ? { markCharge: 1 } : {}), x: at.x, y: at.y }]
});

/** `molecule`, moved so that its atom `atomId` lies at `at`. */
function placed(molecule: MoleculeObject, atomId: string, at: Point, hidden: boolean): MoleculeObject {
  const atom = molecule.atoms.find(candidate => candidate.id === atomId)!;
  const dx = at.x - atom.x, dy = at.y - atom.y;
  const moved = { ...molecule, x: molecule.x + dx, y: molecule.y + dy,
    atoms: molecule.atoms.map(each => ({ ...each, x: each.x + dx, y: each.y + dy })) };
  return hidden ? remodeled(moved) : moved;
}

describe("a mark dragged in a selection that holds a molecule, with its drawing shown or hidden", () => {
  const mark = (at: Point, objectId: string, atomId: string): ElectronMarkObject =>
    markAt(at, { markKind: "charge", charge: 1, anchor: { kind: "atom", objectId, atomId }, atomAssociation: "explicit" });

  it("a visible nitrogen's charge is not given to a hidden oxygen that the move brings to the mark's old place", () => {
    // Well down the page: a group whose hidden model reaches above the page edge is pushed down by the clamp.
    const n = { x: 300, y: 400 }, start = { x: 308, y: 400 }, delta = { x: -15, y: 13 };
    const nitrogen = lone("nitrogen", n, true);
    // The oxygen a3 of the hidden caffeine lies at the old place of the mark only once the molecule is moved by the delta.
    const hidden = placed(stored("caffeine", { id: "hidden" }), "a3", { x: start.x - delta.x, y: start.y - delta.y }, true);
    const document = normalizeCommittedDocument(documentOf(nitrogen, hidden, mark(start, "nitrogen", "n")));
    expect(ownerOf(document)).toEqual({ objectId: "nitrogen", atomId: "n" });
    const end = { x: start.x + delta.x, y: start.y + delta.y };
    // The mark's new place is nearer the nitrogen than the oxygen, but further than the capture radius from it.
    expect(Math.hypot(end.x - n.x, end.y - n.y)).toBeGreaterThan(11);
    expect(Math.hypot(end.x - n.x, end.y - n.y)).toBeLessThan(Math.hypot(delta.x, delta.y));
    expect(moleculeDrawingHidden(moleculeOf(document, "hidden"))).toBe(true);
    const selected = selectDocumentObjects(document, "page_1", ["mark", "hidden"]);
    const afterSelection = dropElectronMarksInSelection(selected, ["mark", "hidden"], delta, { grabbedObjectId: "mark", point: end }).document;
    const alone = direct(document, delta);
    for (const [how, after] of [["selection", afterSelection], ["direct", alone]] as const) {
      expect(charges(after)["hidden.a3"], how).toBe(0);
      expect(charges(after)["nitrogen.n"], how).toBe(1);
      expect(chemistryOf(moleculeOf(after, "hidden")), how).toEqual(chemistryOf(moleculeOf(document, "hidden")));
      expect(markOf(after).anchor, how).toMatchObject({ kind: "atom", objectId: "nitrogen", atomId: "n" });
      expect(ownerOf(after), how).toEqual({ objectId: "nitrogen", atomId: "n" });
    }
    sameChemistry(afterSelection, alone, ["nitrogen", "hidden"]);
    expect(moveDocumentChargeCount(afterSelection)).toBe(moveDocumentChargeCount(document));
  });

  it("a hidden oxygen keeps its charge when a visible atom is moved onto the mark's old place, the mark staying in its reach", () => {
    const hiddenOxygen = chargedHidden(stored("caffeine", { id: "hidden" }), "a3");
    const o = hiddenOxygen.atoms.find(atom => atom.id === "a3")!, a2 = hiddenOxygen.atoms.find(atom => atom.id === "a2")!;
    const length = Math.hypot(a2.x - o.x, a2.y - o.y), u = { x: (a2.x - o.x) / length, y: (a2.y - o.y) / length };
    // 8 px beyond the oxygen, away from its neighbor; the group moves 14 px across, 16 px from the oxygen at the end.
    const start = { x: o.x - u.x * 8, y: o.y - u.y * 8 }, delta = { x: -u.y * 14, y: u.x * 14 };
    const end = { x: start.x + delta.x, y: start.y + delta.y };
    expect(Math.hypot(end.x - o.x, end.y - o.y)).toBeLessThan(25.3);
    const shown = placed(lone("shown", { x: 0, y: 0 }, false), "n", { x: start.x - delta.x, y: start.y - delta.y }, false);
    const document = normalizeCommittedDocument(documentOf(hiddenOxygen, shown, mark(start, "hidden", "a3")));
    expect(ownerOf(document)).toEqual({ objectId: "hidden", atomId: "a3" });
    const selected = selectDocumentObjects(document, "page_1", ["mark", "shown"]);
    const afterSelection = dropElectronMarksInSelection(selected, ["mark", "shown"], delta, { grabbedObjectId: "mark", point: end }).document;
    const alone = direct(document, delta);
    for (const [how, after] of [["selection", afterSelection], ["direct", alone]] as const) {
      expect(charges(after)["hidden.a3"], how).toBe(1);
      expect(charges(after)["shown.n"], how).toBe(0);
      expect(markOf(after).anchor, how).toMatchObject({ kind: "atom", objectId: "hidden", atomId: "a3" });
      expect(ownerOf(after), how).toEqual({ objectId: "hidden", atomId: "a3" });
    }
    sameChemistry(afterSelection, document, ["hidden", "shown"]);
    sameChemistry(alone, document, ["hidden", "shown"]);
  });
});

const moveDocumentChargeCount = (document: ChemDraftDocument) => Object.values(charges(document)).reduce((sum, charge) => sum + charge, 0);

describe("a charge sign that names a hidden oxygen, nudged or dragged", () => {
  const nudged = (document: ChemDraftDocument, delta: Point) => normalizeCommittedDocument(
    resolveElectronMarksInSelectionTransform(document, moveCanvasSelection(document, [], delta)).document);

  /** A +1 on the hidden oxygen a3 and a sign naming it on the line to its neighbor a2, `from` px from the oxygen (the atoms 22 px apart). */
  function chargedOxygen(from: number) {
    const hidden = chargedHidden(stored("caffeine"), "a3");
    const o = hidden.atoms.find(atom => atom.id === "a3")!, a2 = hidden.atoms.find(atom => atom.id === "a2")!;
    const length = Math.hypot(a2.x - o.x, a2.y - o.y), u = { x: (a2.x - o.x) / length, y: (a2.y - o.y) / length };
    const at = { x: o.x + u.x * from, y: o.y + u.y * from };
    const anchor = { kind: "atom" as const, objectId: hidden.id, atomId: "a3" };
    const mark = markAt(at, { markKind: "charge", charge: 1, anchor, atomAssociation: "explicit" });
    const document = selectDocumentObjects(normalizeCommittedDocument(documentOf(hidden, mark)), "page_1", ["mark"]);
    return { hidden, u, document };
  }

  it("one pixel to where the neighboring hidden atom is a hair nearer, keeps the oxygen's charge, as a direct drag does", () => {
    const { hidden, u, document } = chargedOxygen(10.6);
    expect(ownerOf(document)).toEqual({ objectId: hidden.id, atomId: "a3" });
    const delta = { x: u.x, y: u.y };
    const after = nudged(document, delta);
    const alone = direct(document, delta);
    // The neighbor is the nearer atom now, but the oxygen is in reach.
    const moved = markOf(after), o = moleculeOf(after, hidden.id).atoms.find(atom => atom.id === "a3")!;
    expect(Math.hypot(centerOf(moved).x - o.x, centerOf(moved).y - o.y)).toBeLessThan(25.3);
    expect(charges(after)["caffeine.a3"]).toBe(1);
    expect(charges(alone)["caffeine.a3"]).toBe(1);
    expect(moleculesOf(after)[0]!.atoms).toEqual(moleculesOf(document)[0]!.atoms);
    expect(moleculesOf(alone)[0]!.atoms).toEqual(moleculesOf(document)[0]!.atoms);
    expect(markOf(after).anchor).toMatchObject({ kind: "atom", objectId: hidden.id, atomId: "a3" });
    expect(ownerOf(after)).toEqual({ objectId: hidden.id, atomId: "a3" });
    expect(ownerOf(after)).toEqual(ownerOf(alone));
    expect(markOf(after).anchor.kind).toBe(markOf(alone).anchor.kind);
    expect(chemistryOf(moleculesOf(after)[0]!)).toEqual(chemistryOf(moleculesOf(alone)[0]!));
  });

  it("nudged far, keeps its oxygen and the oxygen's charge: a nudge never changes an owner", () => {
    const { hidden, u, document } = chargedOxygen(10.6);
    const after = nudged(document, { x: u.x * 150, y: u.y * 150 });
    expect(ownerOf(after)).toEqual({ objectId: hidden.id, atomId: "a3" });
    expect(markOf(after).anchor).toMatchObject({ kind: "atom", objectId: hidden.id, atomId: "a3" });
    expect(charges(after)["caffeine.a3"]).toBe(1);
    expect(moleculesOf(after)[0]!.atoms).toEqual(moleculesOf(document)[0]!.atoms);
  });

  it("dragged far out of reach, floats and the oxygen gives up exactly its charge; a selection drag ends as a direct drag does", () => {
    const { hidden, u, document } = chargedOxygen(10.6);
    const delta = { x: u.x * 150, y: u.y * 150 };
    const alone = direct(document, delta), selected = inSelection(document, delta);
    const before = moleculesOf(document)[0]!.atoms;
    for (const [how, after] of [["direct", alone], ["selection", selected]] as const) {
      expect(ownerOf(after), how).toBeUndefined();
      expect(markOf(after).anchor.kind, how).toBe("point");
      expect(charges(after)[`${hidden.id}.a3`], how).toBe(0);
      const atoms = moleculesOf(after)[0]!.atoms;
      expect(atoms.find(atom => atom.id === "a3")!.markCharge, how).toBeUndefined();
      expect(atoms.filter(atom => atom.id !== "a3"), how).toEqual(before.filter(atom => atom.id !== "a3"));
    }
    expect(charges(selected)).toEqual(charges(alone));
    expect(chemistryOf(moleculesOf(selected)[0]!)).toEqual(chemistryOf(moleculesOf(alone)[0]!));
  });
});

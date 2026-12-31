// A mark of a molecule shown as its 3D model alone keeps the atom it had when it is dragged: in a selection
// (the document it is given already holds the mark moved) as when dragged by itself. A visible drawing is as before.
import { buildModel3dRecord, createEmptyDocument, readModel3d, withModel3d, withoutModel3d, type ChemDraftDocument,
  type DocumentObject, type ElectronMarkObject, type Model3dAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { committedElectronMarkAssignments, moleculeDrawingHidden } from "@chemdraft/document-workflow-core";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { describe, expect, it } from "vitest";
import { normalizeCommittedDocument, selectDocumentObjects } from "./documentWorkflow";
import { dropElectronMark, dropElectronMarksInSelection, electronMarkDropTarget } from "./electronMarkDrop";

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
 * A mark anchored to a bond of `molecule`, 8 px beyond a0 away from a1 (so a0 is its atom), with a second object to
 * select beside it. `step` is the drag along a0 to a1, in px.
 */
function setup(molecule: MoleculeObject, extra: Partial<ElectronMarkObject>, step: number) {
  const { a0, a1, bond } = ends(molecule);
  const length = Math.hypot(a1.x - a0.x, a1.y - a0.y);
  const u = { x: (a1.x - a0.x) / length, y: (a1.y - a0.y) / length };
  const start = { x: a0.x - u.x * 8, y: a0.y - u.y * 8 };
  const mark = markAt(start, { ...extra, anchor: { kind: "bond", objectId: molecule.id, bondId: bond.id } });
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
  const selected = selectDocumentObjects(document, "page_1", ["mark", "other"]);
  const r = dropElectronMarksInSelection(selected, ["mark", "other"], delta,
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

    it(`${kind.markKind}: moved far away, ends up as a direct drag does`, () => {
      const { document, delta } = setup(hiddenFor(kind), kind, 150);
      const alone = direct(document, delta), selected = inSelection(document, delta);
      expect(ownerOf(alone)).toBeUndefined();
      expect(ownerOf(selected)).toEqual(ownerOf(alone));
      expect(markOf(selected).anchor.kind).toBe(markOf(alone).anchor.kind);
      expect(moleculesOf(selected)[0]!.atoms).toEqual(moleculesOf(alone)[0]!.atoms);
    });
  }

  it("a mark that had no atom takes none from a hidden drawing", () => {
    const hidden = stored("caffeine");
    const { a0, a1 } = ends(hidden);
    const length = Math.hypot(a1.x - a0.x, a1.y - a0.y);
    const u = { x: (a1.x - a0.x) / length, y: (a1.y - a0.y) / length };
    // 30 px from a0 and out of its reach; 20 px of dragging bring it to 10 px from a0.
    const start = { x: a0.x - u.x * 30, y: a0.y - u.y * 30 };
    const mark = markAt(start, { markKind: "radical-dot", anchor: { kind: "bond", objectId: hidden.id, bondId: ends(hidden).bond.id } });
    const document = normalizeCommittedDocument(documentOf(hidden, { ...withoutModel3d(hidden), id: "other", atoms: [], bonds: [] }, mark));
    expect(ownerOf(document)).toBeUndefined();
    const delta = { x: u.x * 20, y: u.y * 20 };
    for (const after of [direct(document, delta), inSelection(document, delta)]) {
      expect(ownerOf(after)).toBeUndefined();
      expect(markOf(after).anchor.kind).toBe("point");
      expect(moleculesOf(after)[0]!.atoms).toEqual(hidden.atoms);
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

// A drawing shown as its stored 3D model alone is not on the page: no hover lights it, no region or eraser takes its
// parts, no bond joins it, and a mechanism arrow from it is edited where it is painted. Pages without models: as before.

import { applyPatches, buildModel3dRecord, createEmptyDocument, readModel3d, undo, withModel3d, withoutModel3d,
  type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MechanismArrowObject, type Model3dAtom,
  type MoleculeObject } from "@chemdraft/chem-core";
import { mechanismArrowGeometry, storedModel3dOnPage } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { describe, expect, it } from "vitest";
import {
  applyChargeToolAtNativeAtom, applyChargeToolAtPoint, applyFreeformSingleBondToolAtPoint, applyMechanismArrowControlPoint, convertNativeTextObjectToAtomLabel,
  findNativeMoleculeAtomHit, findNativeMoleculeDeleteHit, findNativeMoleculeTemplateHit, insertNativeTextObject,
  mechanismArrowHandlePoints, moveCanvasSelection, nativeBondDragSourceAtomId, nativeSingleBondToolAtPoint,
  normalizeCommittedDocument, selectDocumentObject
} from "../documentWorkflow";
import { committedElectronMarkAssignments, moleculeDrawingHidden, storedModelHiddenMarkIds } from "@chemdraft/document-workflow-core";
import {
  dropElectronMark, dropElectronMarksInSelection, electronMarkDropTarget, resolveElectronMarksInSelectionTransform
} from "../electronMarkDrop";
import { chargeMarkEndpointAtPoint } from "../documentWindow/commands/toolCommandSpecs";
import {
  eraserSweepInSelectionRect, selectionInSelectionLasso, selectionInSelectionRect
} from "../documentWindow/selection/regionSelection";
import { contextMenuSelectionAtPoint, nativeMoleculeObjectAtPoint } from "../documentWindow/selection/pointerPicks";
import { contextStereoHits, nativeMoleculeCanvasHoverTarget, nativeMoleculeTemplateHoverTarget, resolveSelectionHit } from "./hitTest";

const documentOf = (...objects: DocumentObject[]): ChemDraftDocument => {
  const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "page_1" });
  return { ...empty, pages: [storedModel3dPage(objects)], selection: { pageId: "page_1", objectIds: [] } };
};
const modelBounds = (molecule: MoleculeObject, objects: DocumentObject[] = [molecule]) =>
  storedModel3dOnPage(storedModel3dPage(objects))!.models.get(molecule)!.bounds;

function lonePair(molecule: MoleculeObject, id = "pair"): ElectronMarkObject {
  const atom = molecule.atoms.find(a => a.id === "a3")!;
  return { id, type: "electron-mark", markKind: "charge", charge: 1, x: atom.x + 9, y: atom.y - 6, width: 12, height: 12, rotation: 0,
    style: {}, anchor: { kind: "atom", objectId: molecule.id, atomId: "a3" }, atomAssociation: "explicit" };
}

/** The three ways to show the same drawing: as its model alone, beside its model, and with no model. */
const shows = () => {
  const hidden = stored("caffeine");
  expect(moleculeDrawingHidden(hidden)).toBe(true);
  return { hidden, both: stored("caffeine", { show: "both" }), plain: withoutModel3d(hidden) };
};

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

describe("hover and pointer lookups", () => {
  it("never light up or find a part of a hidden drawing, and do for one shown", () => {
    const { hidden, both, plain } = shows();
    const atom = hidden.atoms[0]!;
    for (const [molecule, found] of [[hidden, false], [both, true], [plain, true]] as const) {
      const document = documentOf(molecule);
      expect(nativeMoleculeCanvasHoverTarget(document, atom) !== undefined, molecule.id).toBe(found);
      expect(nativeMoleculeTemplateHoverTarget(document, atom) !== undefined).toBe(found);
      expect(resolveSelectionHit(document, atom, { includeRings: true }) !== undefined).toBe(found);
      expect(contextStereoHits(document.pages[0]!.objects, atom, 1).length > 0 || !found).toBe(true);
      expect(nativeMoleculeObjectAtPoint(document.pages[0]!.objects, atom) !== undefined).toBe(found);
    }
    expect(contextStereoHits([hidden], atom, 1)).toEqual([]);
  });

  it("answer the molecule as a whole by its model's bounds for the right-click menu once it is selected", () => {
    const { hidden } = shows();
    const bounds = modelBounds(hidden);
    const middle = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    const selection = contextMenuSelectionAtPoint([hidden], new Set([hidden.id]), new Map(), middle, undefined);
    expect(selection).toEqual({ objectId: hidden.id });
    // Over its hidden drawing, nothing.
    expect(contextMenuSelectionAtPoint([hidden], new Set([hidden.id]), new Map(), hidden.atoms[0]!, undefined)).toBeUndefined();
  });
});

describe("regions and the eraser", () => {
  it("take a hidden drawing whole by its model, never its parts, and leave its marks out", () => {
    const { hidden } = shows();
    const mark = lonePair(hidden);
    const objects = [hidden, mark];
    const xs = hidden.atoms.map(atom => atom.x), ys = hidden.atoms.map(atom => atom.y);
    const around = { left: Math.min(...xs) - 30, top: Math.min(...ys) - 30, right: Math.max(...xs) + 30, bottom: Math.max(...ys) + 30 };
    const overDrawing = selectionInSelectionRect(objects, { x: around.left, y: around.top }, { x: around.right, y: around.bottom });
    expect(overDrawing).toEqual({ objectIds: [], nativeSelection: undefined });
    const lasso = [{ x: around.left, y: around.top }, { x: around.right, y: around.top }, { x: around.right, y: around.bottom },
      { x: around.left, y: around.bottom }];
    expect(selectionInSelectionLasso(objects, lasso).objectIds).toEqual([]);
    expect(selectionInSelectionLasso(objects, lasso).nativeSelection).toBeUndefined();
    const bounds = modelBounds(hidden, objects);
    const overModel = selectionInSelectionRect(objects, { x: bounds.x - 4, y: bounds.y - 4 },
      { x: bounds.x + bounds.width + 4, y: bounds.y + bounds.height + 4 });
    expect(overModel.objectIds).toEqual([hidden.id]);
    expect(eraserSweepInSelectionRect(objects, { x: around.left, y: around.top }, { x: around.right, y: around.bottom }))
      .toEqual({ objectIds: [], moleculeParts: [] });
  });

  it("take parts of a drawing shown beside its model, as of any drawing", () => {
    const { both, plain } = shows();
    const atom = both.atoms[0]!;
    const from = { x: atom.x - 3, y: atom.y - 3 }, to = { x: atom.x + 3, y: atom.y + 3 };
    expect(selectionInSelectionRect([both], from, to)).toEqual(selectionInSelectionRect([plain], from, to));
    expect(eraserSweepInSelectionRect([both], from, to)).toEqual(eraserSweepInSelectionRect([plain], from, to));
  });
});

describe("drawing tools beside a hidden drawing", () => {
  it("a bond let go on a hidden atom does not join its molecule", () => {
    const hidden = shows().hidden;
    const other = withoutModel3d(stored("alanine", { id: "other", x: 420, y: 300 }));
    const target = hidden.atoms[0]!;
    const document = documentOf(hidden, other);
    const joined = applyFreeformSingleBondToolAtPoint(document, "other", other.atoms[0]!.id, target);
    const hiddenAfter = joined.pages[0]!.objects.find(object => object.id === hidden.id) as MoleculeObject;
    expect(hiddenAfter).toEqual(hidden);
    // Shown beside its model, the same bond joins it, as before.
    const both = stored("caffeine", { show: "both" });
    const shown = applyFreeformSingleBondToolAtPoint(documentOf(both, other), "other", other.atoms[0]!.id, target);
    expect(shown.pages[0]!.objects.filter(object => object.type === "molecule")).toHaveLength(1);
  });

  it("a charge mark hidden with its drawing is no arrow end", () => {
    const { hidden, plain } = shows();
    const mark = lonePair(hidden);
    const middle = { x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 };
    expect(chargeMarkEndpointAtPoint(documentOf(hidden, mark), middle)).toBeUndefined();
    expect(chargeMarkEndpointAtPoint(documentOf(plain, { ...mark, anchor: { ...mark.anchor, objectId: plain.id } }), middle))
      .toBeDefined();
  });
});

describe("lookups by a point and a hidden drawing", () => {
  const molecules = (document: ChemDraftDocument) =>
    document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");

  it("find no atom or bond to grow, erase or fuse on, and do on one shown", () => {
    const { hidden, both, plain } = shows();
    const atom = hidden.atoms[0]!;
    for (const [molecule, found] of [[hidden, false], [both, true], [plain, true]] as const) {
      expect(findNativeMoleculeAtomHit(molecule, atom) !== undefined, "atom").toBe(found);
      expect(findNativeMoleculeDeleteHit(molecule, atom) !== undefined, "delete").toBe(found);
      expect(findNativeMoleculeTemplateHit(molecule, atom) !== undefined, "template").toBe(found);
      expect(nativeBondDragSourceAtomId(molecule, atom) !== undefined, "drag source").toBe(found);
    }
  });

  it("the bond tool on the selected molecule draws apart from a hidden drawing and extends a shown one", () => {
    const { hidden, both, plain } = shows();
    for (const [molecule, count] of [[hidden, 2], [both, 1], [plain, 1]] as const) {
      const selected = selectDocumentObject(documentOf(molecule), molecule.id);
      const next = nativeSingleBondToolAtPoint(selected, molecule.atoms[0]!).document;
      expect(molecules(next), molecule.id).toHaveLength(count);
    }
  });

  it("a text box on a hidden atom does not relabel it", () => {
    for (const [molecule, relabeled] of [[shows().hidden, false], [shows().plain, true]] as const) {
      const atom = molecule.atoms[0]!;
      const typed = insertNativeTextObject(documentOf(molecule), atom, "N");
      const textId = typed.selection.objectIds[0]!;
      const next = convertNativeTextObjectToAtomLabel(typed, textId, undefined, atom).document;
      expect(molecules(next)[0]!.atoms[0]!.element === "N" && next !== typed).toBe(relabeled);
    }
  });

  describe("a charge or radical placed by a point", () => {
    const specs = [{ kind: "charge", charge: 1 }, { kind: "radical-dot" }, { kind: "lone-pair" }] as const;
    const marks = (document: ChemDraftDocument) =>
      document.pages[0]!.objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");

    it("floats over a hidden atom, and stays floating when the drawing is shown", () => {
      for (const spec of specs) {
        const { hidden } = shows();
        const atom = hidden.atoms[0]!;
        const placed = normalizeCommittedDocument(applyChargeToolAtPoint(documentOf(hidden), spec, atom));
        expect(molecules(placed)[0], spec.kind).toEqual(hidden);
        expect(marks(placed)[0]!.anchor.kind).toBe("point");
        expect(storedModelHiddenMarkIds(placed.pages[0]!.objects).size).toBe(0);
        const shownAgain = normalizeCommittedDocument(applyPatches(placed, [{ op: "updateObject", objectId: hidden.id,
          changes: withoutModel3d(hidden) }]));
        expect(molecules(shownAgain)[0]!.atoms, spec.kind).toEqual(hidden.atoms);
      }
    });

    it("beside a shown atom floats too: a point names no atom", () => {
      for (const spec of specs) {
        const { hidden, plain } = shows();
        const atom = hidden.atoms[0]!;
        // A shown atom a little farther from the click than the hidden one under it.
        const other = { ...plain, id: "other", atoms: plain.atoms.map(at => ({ ...at, x: at.x + 6 })) };
        const before = documentOf(hidden, other);
        const kept = structuredClone(before);
        const placed = normalizeCommittedDocument(applyChargeToolAtPoint(before, spec, atom));
        expect(molecules(placed)[0], spec.kind).toEqual(hidden);
        expect(molecules(placed)[1]!.atoms, spec.kind).toEqual(other.atoms);
        expect(marks(placed)[0], spec.kind).toMatchObject({ atomAssociation: "explicit", anchor: { kind: "point" } });
        expect(undone(before, placed)).toEqual(kept);
      }
    });

    it("made for an atom of a hidden drawing, does not take it either", () => {
      for (const spec of specs) {
        const { hidden } = shows();
        const placed = normalizeCommittedDocument(applyChargeToolAtNativeAtom(documentOf(hidden), spec,
          { kind: "atom", objectId: hidden.id, atomId: "a0", distanceToPointer: 0 }));
        expect(molecules(placed)[0], spec.kind).toEqual(hidden);
        expect(marks(placed)[0]).toMatchObject({ atomAssociation: "explicit", anchor: { kind: "point" } });
      }
    });

    it("a sign made for a shown atom counts on it, and a sign that names a hidden atom keeps its charge", () => {
      const { plain } = shows();
      const atom = plain.atoms[0]!;
      const charged = normalizeCommittedDocument(applyChargeToolAtNativeAtom(documentOf(plain), specs[0],
        { kind: "atom", objectId: plain.id, atomId: atom.id, distanceToPointer: 0 }));
      expect(molecules(charged)[0]!.atoms[0]!.formalCharge).toBe(1);
      expect(marks(charged)[0]).toMatchObject({ atomAssociation: "explicit", anchor: { kind: "atom", objectId: plain.id, atomId: atom.id } });
      // Shown as its model alone afterwards: the sign that names the atom keeps it, and the charge stays as stored.
      const molecule = remodeled(molecules(charged)[0]!);
      const named = normalizeCommittedDocument(documentOf(molecule, marks(charged)[0]!));
      expect(molecules(named)[0]!.atoms[0]!.formalCharge).toBe(1);
      expect(marks(named)[0]!.anchor).toMatchObject({ kind: "atom", objectId: molecule.id, atomId: atom.id });
      // A sign at a point is free for good: the hidden atom neither takes it nor loses its charge.
      const free = { ...marks(charged)[0]!, anchor: { kind: "point" as const, point: atom }, atomAssociation: "explicit" as const };
      const floating = normalizeCommittedDocument(documentOf(molecule, free));
      expect(molecules(floating)[0]!.atoms).toEqual(molecules(named)[0]!.atoms);
      expect(marks(floating)[0]!.anchor.kind).toBe("point");
    });
  });
});

/** What Undo gives back after the edit that made `after` of `before`. */
const undone = (before: ChemDraftDocument, after: ChemDraftDocument) =>
  undo({ past: [before], present: after, future: [] }).present;

const moleculesOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const marksOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");

const markAt = (id: string, center: { x: number; y: number }, extra: Partial<ElectronMarkObject>): ElectronMarkObject => ({
  id, type: "electron-mark", markKind: "charge", x: center.x - 6, y: center.y - 6, width: 12, height: 12, rotation: 0,
  style: {}, anchor: { kind: "point", point: center }, ...extra
});

/** The atom of `molecule` farthest to the left: the page left of it is clear of the rest. */
const leftAtom = (molecule: MoleculeObject) => molecule.atoms.reduce((left, atom) => atom.x < left.x ? atom : left);

/** A shown molecule of one carbon atom. */
const lone = (molecule: MoleculeObject, at: { x: number; y: number }): MoleculeObject => ({
  ...withoutModel3d(molecule), id: "other", atoms: [{ ...molecule.atoms[0]!, id: "a0", element: "C", formalCharge: 0, ...at }], bonds: []
});

describe("a commit that has nothing to do with marks, beside a hidden drawing", () => {
  const linked = (molecule: MoleculeObject, charge: number) => {
    const atom = leftAtom(molecule);
    return markAt("linked", { x: atom.x - 9, y: atom.y - 7 },
      { charge, anchor: { kind: "atom", objectId: molecule.id, atomId: atom.id }, atomAssociation: "explicit" });
  };
  const loose = (molecule: MoleculeObject, charge: number) => {
    const atom = leftAtom(molecule);
    return markAt("loose", { x: atom.x - 9, y: atom.y + 7 }, { charge, atomAssociation: "explicit" });
  };

  /** A text note far from everything, committed. */
  const noted = (document: ChemDraftDocument) =>
    normalizeCommittedDocument(insertNativeTextObject(document, { x: 40, y: 40 }, "note"));

  /** The note leaves atoms and marks as they are stored when the same molecule has no model, which is as before. */
  function unchanged(molecule: MoleculeObject, others: DocumentObject[]): ChemDraftDocument {
    const plain = noted(documentOf(withoutModel3d(molecule), ...others));
    const before = documentOf(molecule, ...others);
    const kept = structuredClone(before);
    const after = noted(before);
    expect(moleculesOf(after).map(object => object.atoms)).toEqual(moleculesOf(plain).map(object => object.atoms));
    expect(marksOf(after)).toEqual(marksOf(plain));
    // Every atom and sign is as stored.
    expect(moleculesOf(after)[0]!.atoms).toEqual(molecule.atoms);
    expect(marksOf(after)).toEqual(others.filter(object => object.type === "electron-mark"));
    expect(undone(before, after)).toEqual(kept);
    return after;
  }

  it("leaves a linked +1 and a loose -1 of a neutral atom, in either order", () => {
    const { hidden } = shows();
    const marks = [linked(hidden, 1), loose(hidden, -1)];
    for (const ordered of [marks, [...marks].reverse()]) {
      const after = unchanged(hidden, ordered);
      expect(leftAtom(moleculesOf(after)[0]!).formalCharge).toBe(0);
      // The loose sign names no atom, so it belongs to no molecule.
      expect(marksOf(after).map(mark => mark.anchor.objectId)).toEqual(ordered.map(mark => mark.id === "linked" ? hidden.id : undefined));
    }
  });

  it("leaves a lone pair on its hidden atom, a shown atom in reach or not", () => {
    const { hidden } = shows();
    const atom = leftAtom(hidden);
    const pair = markAt("pair", { x: atom.x - 9, y: atom.y },
      { markKind: "lone-pair", anchor: { kind: "atom", objectId: hidden.id, atomId: atom.id }, atomAssociation: "explicit" });
    const after = unchanged(hidden, [lone(hidden, { x: atom.x - 24, y: atom.y }), pair]);
    expect(marksOf(after)[0]!.anchor).toMatchObject({ kind: "atom", objectId: hidden.id, atomId: atom.id });
  });

  it("leaves a cation its linked +2 and loose -1", () => {
    const { plain } = shows();
    const atom = leftAtom(plain);
    const cation = remodeled({ ...plain,
      atoms: plain.atoms.map(at => at.id === atom.id ? { ...at, formalCharge: 1, markCharge: 1 } : at) });
    const after = unchanged(cation, [linked(cation, 2), loose(cation, -1)]);
    expect(leftAtom(moleculesOf(after)[0]!)).toMatchObject({ formalCharge: 1, markCharge: 1 });
    // The loose sign names no atom, so it belongs to no molecule.
    expect(marksOf(after).map(mark => mark.anchor.objectId)).toEqual([cation.id, undefined]);
  });
});

describe("a mark moved by itself beside a hidden atom", () => {
  const kinds = [{ markKind: "radical-dot" }, { markKind: "charge", charge: 1 }, { markKind: "lone-pair" }] as const;

  /** A mark `away` to the left of the hidden drawing's left atom, committed. */
  function beside(hidden: MoleculeObject, away: number, extra: Partial<ElectronMarkObject>, ...others: DocumentObject[]) {
    const atom = leftAtom(hidden);
    const mark = markAt("mark", { x: atom.x - away, y: atom.y }, extra);
    const document = normalizeCommittedDocument(documentOf(hidden, ...others, mark));
    return { atom, document: selectDocumentObject(document, "mark") };
  }
  const naming = (hidden: MoleculeObject, atomId: string): Partial<ElectronMarkObject> =>
    ({ anchor: { kind: "atom", objectId: hidden.id, atomId }, atomAssociation: "explicit" });
  const owner = (document: ChemDraftDocument) => committedElectronMarkAssignments(document.pages[0]!).anchorByMarkId.get("mark");

  const nudged = (document: ChemDraftDocument, x: number) => normalizeCommittedDocument(
    resolveElectronMarksInSelectionTransform(document, moveCanvasSelection(document, [], { x, y: 0 })).document);
  const dragged = (document: ChemDraftDocument, x: number) => {
    const mark = marksOf(document)[0]!;
    const center = { x: mark.x + 6 + x, y: mark.y + 6 };
    return normalizeCommittedDocument(dropElectronMark(document, "mark", { x: mark.x + x, y: mark.y }, center).document);
  };

  /** The drag of a selection, here of the mark alone, has its own path. */
  const draggedAsSelection = (document: ChemDraftDocument, x: number) => {
    const mark = marksOf(document)[0]!;
    const release = { grabbedObjectId: "mark", point: { x: mark.x + 6 + x, y: mark.y + 6 } };
    return normalizeCommittedDocument(dropElectronMarksInSelection(document, ["mark"], { x, y: 0 }, release).document);
  };

  const moves = [["nudged", nudged], ["dragged", dragged], ["dragged as a selection", draggedAsSelection]] as const;
  for (const [name, move] of moves) {
    // 10 px: from 30 to 20 px from the atom. 27 px: onto it, 3 px from its place.
    for (const [step, where] of [[10, "from 30 to 20 px"], [27, "onto the hidden atom"]] as const) {
      it(`a free sign ${name} ${where} floats for good and joins no hidden atom`, () => {
        const { hidden } = shows();
        for (const kind of kinds) {
          for (const free of [{ atomAssociation: "explicit" as const }, { atomAssociation: "unresolved" as const }]) {
            const { document } = beside(hidden, 30, { ...kind, ...free });
            expect(owner(document)).toBeUndefined();
            const kept = structuredClone(document);
            const after = move(document, step);
            const what = `${kind.markKind} ${free.atomAssociation}`;
            expect(moleculesOf(after)[0], what).toEqual(hidden);
            expect(owner(after), what).toBeUndefined();
            expect(marksOf(after)[0]!.anchor.kind, what).toBe("point");
            // A nudge keeps what the sign said; a drop records the decision to leave it at a point.
            expect(marksOf(after)[0]!.atomAssociation, what).toBe(name === "nudged" ? free.atomAssociation : "explicit");
            expect(undone(document, after)).toEqual(kept);
          }
        }
      });
    }

    it(`a sign that names a hidden atom, ${name} by 1 px, keeps it and its charge`, () => {
      const { hidden } = shows();
      for (const kind of kinds) {
        const atom = leftAtom(hidden);
        const { document } = beside(hidden, 20, { ...kind, ...naming(hidden, atom.id) });
        expect(owner(document)).toEqual({ objectId: hidden.id, atomId: atom.id });
        const after = move(document, 1);
        expect(owner(after), kind.markKind).toEqual({ objectId: hidden.id, atomId: atom.id });
        expect(marksOf(after)[0]!.anchor, kind.markKind).toMatchObject({ kind: "atom", objectId: hidden.id, atomId: atom.id });
        expect(moleculesOf(after)[0]!.atoms).toEqual(moleculesOf(document)[0]!.atoms);
      }
    });
  }

  it("a sign that names a hidden atom, nudged far, keeps it at any distance", () => {
    const { hidden } = shows();
    for (const kind of kinds) {
      const atom = leftAtom(hidden);
      const { document } = beside(hidden, 20, { ...kind, ...naming(hidden, atom.id) });
      const after = nudged(document, 150);
      expect(owner(after), kind.markKind).toEqual({ objectId: hidden.id, atomId: atom.id });
      expect(marksOf(after)[0]!.anchor, kind.markKind).toMatchObject({ kind: "atom", objectId: hidden.id, atomId: atom.id });
      expect(moleculesOf(after)[0]!.atoms).toEqual(moleculesOf(document)[0]!.atoms);
    }
  });

  it("a free sign dropped on a shown atom in reach joins that one, also when a hidden atom is nearer", () => {
    const { hidden } = shows();
    const atom = leftAtom(hidden);
    // The drop lands 5 px from the hidden atom and 9 px from the shown one (in reach: 11 px).
    const other = lone(hidden, { x: atom.x - 14, y: atom.y });
    for (const free of [{ atomAssociation: "explicit" as const }, { atomAssociation: "unresolved" as const }]) {
      const { document } = beside(hidden, 30, { markKind: "radical-dot", ...free }, other);
      expect(owner(document)).toBeUndefined();
      for (const move of [dragged, draggedAsSelection]) {
        const after = move(document, 25);
        expect(moleculesOf(after)[0]).toEqual(hidden);
        expect(owner(after)).toEqual({ objectId: "other", atomId: "a0" });
        expect(moleculesOf(after)[1]!.atoms[0]!.markRadicals).toBe(1);
      }
    }
  });

  it("offers a sign no hidden atom as the drop's atom, except the one it names and only within its reach", () => {
    const { hidden } = shows();
    const atom = leftAtom(hidden);
    const target = (document: ChemDraftDocument, x: number) => {
      const mark = marksOf(document)[0]!;
      const moved = moveCanvasSelection(document, [], { x, y: 0 });
      const center = { x: mark.x + 6 + x, y: mark.y + 6 };
      return electronMarkDropTarget(moved, center, "page_1", { mark, center });
    };
    const free = beside(hidden, 30, { markKind: "radical-dot", atomAssociation: "explicit" }).document;
    expect(target(free, 10)).toBeUndefined();
    const named = beside(hidden, 20, { markKind: "radical-dot", ...naming(hidden, atom.id) }).document;
    expect(target(named, 1)).toMatchObject({ kind: "atom", objectId: hidden.id, atomId: atom.id });
    expect(target(named, 150)).toBeUndefined();
  });
});

describe("a mechanism arrow from a hidden drawing", () => {
  const arrow = (molecule: MoleculeObject, other: MoleculeObject): MechanismArrowObject => ({
    id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed", rotation: 0, style: {}, x: 0, y: 0, width: 10, height: 10,
    controlPoints: [], warnings: [], source: { kind: "atom", objectId: molecule.id, atomId: "a3" },
    target: { kind: "atom", objectId: other.id, atomId: "a1" }
  });

  it("has its curve handles on the arrow as painted, and keeps a dragged handle where it was dropped", () => {
    const hidden = shows().hidden;
    const other = withoutModel3d(stored("alanine", { id: "other", x: 520 }));
    const line = arrow(hidden, other);
    const document = documentOf(hidden, other, line);
    const page = document.pages[0]!;
    const painted = mechanismArrowGeometry(storedModel3dOnPage(page)!.anchorPage, line)!;
    expect(mechanismArrowHandlePoints(page, line)).toEqual(painted.controls);
    // The painted source is on the model, well above the drawing's atom.
    expect(painted.source.y).toBeLessThan(hidden.atoms.find(atom => atom.id === "a3")!.y - 60);
    const dropped = { x: painted.controls[0]!.x + 15, y: painted.controls[0]!.y - 10 };
    const moved = applyMechanismArrowControlPoint(document, "arrow", 0, dropped);
    const after = moved.pages[0]!.objects.find(object => object.id === "arrow") as MechanismArrowObject;
    expect(after.controlPoints[0]).toEqual(dropped);
    const repainted = mechanismArrowGeometry(storedModel3dOnPage(moved.pages[0]!)!.anchorPage, after)!;
    expect(repainted.controls[0]).toEqual(dropped);
    expect(repainted.controls[1]).toEqual(painted.controls[1]);
  });

  it("on a page without models, as before", () => {
    const plain = withoutModel3d(stored("caffeine"));
    const other = withoutModel3d(stored("alanine", { id: "other", x: 520 }));
    const line = arrow(plain, other);
    const page = documentOf(plain, other, line).pages[0]!;
    expect(mechanismArrowHandlePoints(page, line)).toEqual(mechanismArrowGeometry(page, line)!.controls);
  });
});

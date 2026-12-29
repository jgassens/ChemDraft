// A drawing shown as its stored 3D model alone is not on the page: no hover lights it, no region or eraser takes its
// parts, no bond joins it, and a mechanism arrow from it is edited where it is painted. Pages without models: as before.

import { applyPatches, createEmptyDocument, withoutModel3d, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject,
  type MechanismArrowObject, type MoleculeObject } from "@chemdraft/chem-core";
import { mechanismArrowGeometry, storedModel3dOnPage } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { describe, expect, it } from "vitest";
import {
  applyChargeToolAtPoint, applyFreeformSingleBondToolAtPoint, applyMechanismArrowControlPoint, convertNativeTextObjectToAtomLabel,
  findNativeMoleculeAtomHit, findNativeMoleculeDeleteHit, findNativeMoleculeTemplateHit, insertNativeTextObject,
  mechanismArrowHandlePoints, nativeBondDragSourceAtomId, nativeSingleBondToolAtPoint, normalizeCommittedDocument,
  selectDocumentObject
} from "../documentWorkflow";
import { storedModelHiddenMarkIds } from "@chemdraft/document-workflow-core";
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
    style: {}, anchor: { kind: "atom", objectId: molecule.id, atomId: "a3" } };
}

/** The three ways to show the same drawing: as its model alone, beside its model, and with no model. */
const shows = () => ({ hidden: stored("caffeine"), both: stored("caffeine", { show: "both" }), plain: withoutModel3d(stored("caffeine")) });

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
    const hidden = stored("caffeine");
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

    it("over a hidden atom goes to a shown atom in reach, as if the hidden drawing were not there", () => {
      const { hidden, plain } = shows();
      const atom = hidden.atoms[0]!;
      // A shown atom a little farther from the click than the hidden one under it.
      const other = { ...plain, id: "other", atoms: plain.atoms.map(at => ({ ...at, x: at.x + 6 })) };
      const placed = normalizeCommittedDocument(applyChargeToolAtPoint(documentOf(hidden, other), specs[0], atom));
      expect(molecules(placed)[0]).toEqual(hidden);
      expect(marks(placed)[0]!.anchor).toMatchObject({ kind: "atom", objectId: "other" });
    });

    it("still counts on a shown atom, and a charge already on a hidden one stays", () => {
      const { plain, hidden } = shows();
      const atom = plain.atoms[0]!;
      const charged = normalizeCommittedDocument(applyChargeToolAtPoint(documentOf(plain), specs[0], atom));
      expect(molecules(charged)[0]!.atoms[0]!.formalCharge).toBe(1);
      // Shown as its model alone afterwards: the mark keeps its atom, whether linked to it or still at a point.
      const molecule = { ...hidden, atoms: molecules(charged)[0]!.atoms };
      for (const anchor of [marks(charged)[0]!.anchor, { kind: "point" as const, point: atom }]) {
        const after = normalizeCommittedDocument(documentOf(molecule, { ...marks(charged)[0]!, anchor }));
        expect(molecules(after)[0]!.atoms[0]!.formalCharge, anchor.kind).toBe(1);
      }
    });
  });
});

describe("a mechanism arrow from a hidden drawing", () => {
  const arrow = (molecule: MoleculeObject, other: MoleculeObject): MechanismArrowObject => ({
    id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed", rotation: 0, style: {}, x: 0, y: 0, width: 10, height: 10,
    controlPoints: [], warnings: [], source: { kind: "atom", objectId: molecule.id, atomId: "a3" },
    target: { kind: "atom", objectId: other.id, atomId: "a1" }
  });

  it("has its curve handles on the arrow as painted, and keeps a dragged handle where it was dropped", () => {
    const hidden = stored("caffeine");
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

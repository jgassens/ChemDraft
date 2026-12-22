import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { applyPatch, nativeDrawingStyleFromObjectStyle, type MoleculeObject } from "@chemdraft/chem-core";
import {
  applyNativeChainTool,
  applySingleBondToolAtPoint,
  createPhase4Document,
  getSelectedMolecule,
  insertSmilesMolecule,
  nativeChainOverlapRefusal,
  nativeFreeformSingleBondToolAtPoint,
  nativeSingleBondHotkeyAtAtomTarget,
  normalizeCommittedDocument,
  previewNativeMoleculeFreeformBondGrowth
} from "./documentWorkflow";
import { NativeFreeformBondPreview } from "./documentWindow/canvas/nativeBondPreviews";

const polar = (origin: { x: number; y: number }, degrees: number, length: number) => ({
  x: origin.x + Math.cos(degrees * Math.PI / 180) * length,
  y: origin.y + Math.sin(degrees * Math.PI / 180) * length
});

/** A drawing of `smiles` with its atoms (in SMILES order) moved to `points`. */
function drawing(smiles: string, points: Array<{ x: number; y: number }>) {
  const inserted = insertSmilesMolecule(createPhase4Document("bond stacking"), { x: 300, y: 300 }, depictSmiles2D(smiles), smiles);
  const initial = getSelectedMolecule(inserted)!;
  const document = normalizeCommittedDocument(applyPatch(inserted, {
    op: "updateObject", objectId: initial.id,
    changes: { atoms: initial.atoms.map((atom, index) => ({ ...atom, ...points[index]! })) }
  }));
  const molecule = getSelectedMolecule(document)!;
  return { document, molecule, page: document.pages[0]!, atoms: molecule.atoms, bondLength: nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx };
}

const growth = (d: ReturnType<typeof drawing>, from: number, point: { x: number; y: number }, options = {}) =>
  previewNativeMoleculeFreeformBondGrowth(d.molecule, d.atoms[from]!.id, point, d.page.width, d.page.height,
    { placementAltKey: false, ...options });

describe("a freeform bond drag along an existing bond", () => {
  const ethane = () => drawing("CC", [{ x: 300, y: 300 }, { x: 322, y: 300 }]);

  it("resolves the bond once, in the preview, and the release adds no atom", () => {
    const d = ethane();
    const bond = d.molecule.bonds[0]!;
    const preview = growth(d, 0, d.atoms[1]!)!;
    expect(preview).toMatchObject({
      atomId: d.atoms[0]!.id,
      targetAtomId: d.atoms[1]!.id,
      newAtomPoint: { x: 322, y: 300 },
      existingBond: { objectId: d.molecule.id, kind: "bond", bondId: bond.id, fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId }
    });
    // Planning again at release (the legacy path) draws nothing: the caller edits the resolved bond.
    const release = nativeFreeformSingleBondToolAtPoint(d.document, d.molecule.id, d.atoms[0]!.id, d.atoms[1]!, { placementAltKey: false });
    expect(release.document).toBe(d.document);
  });

  it("draws no endpoint dot for an existing bond, and says nothing else about it", () => {
    const d = ethane();
    const render = (editsExistingBond: boolean) => renderToStaticMarkup(createElement(NativeFreeformBondPreview, {
      atom: d.atoms[0]!, targetAtom: d.atoms[1]!, newAtomPoint: d.atoms[1]!, object: d.molecule, editsExistingBond
    }));
    expect(render(true)).toContain("native-freeform-target-atom");
    expect(render(true)).not.toContain("native-freeform-endpoint");
    expect(render(false)).toContain("native-freeform-endpoint");
  });

  it("adds an atom for a drag one 15-degree step from the bond (guard)", () => {
    const d = ethane();
    const preview = growth(d, 0, polar(d.atoms[0]!, 15, 22))!;
    expect(preview.existingBond).toBeUndefined();
    expect(preview.targetAtomId).toBeUndefined();
    const after = getSelectedMolecule(nativeFreeformSingleBondToolAtPoint(
      d.document, d.molecule.id, d.atoms[0]!.id, polar(d.atoms[0]!, 15, 22), { placementAltKey: false }).document)!;
    expect(after.atoms).toHaveLength(3);
    expect(after.bonds).toHaveLength(2);
  });

  it("judges a long custom drag by its unclamped endpoint: cut back onto the neighbor, it is no edit and adds no atom", () => {
    const edge = createPhase4Document("edge").pages[0]!.width;
    const d = drawing("CC", [{ x: edge - 22, y: 300 }, { x: edge, y: 300 }]);
    const point = { x: edge + 60, y: 300 };
    expect(growth(d, 0, point, { forceCustomLength: true, placementAltKey: undefined })).toBeUndefined();
    const release = nativeFreeformSingleBondToolAtPoint(d.document, d.molecule.id, d.atoms[0]!.id, point,
      { forceCustomLength: true });
    expect(getSelectedMolecule(release.document)!.atoms).toHaveLength(2);
  });

  it("goes to an unbonded atom beside the neighbor only when dropped on that atom", () => {
    const d = drawing("CCC", [{ x: 300, y: 300 }, { x: 322, y: 300 }, { x: 332, y: 300 }]);
    expect(growth(d, 0, d.atoms[1]!)?.existingBond?.bondId).toBe(d.molecule.bonds[0]!.id);
    const toOther = growth(d, 0, d.atoms[2]!)!;
    expect(toOther.targetAtomId).toBe(d.atoms[2]!.id);
    expect(toOther.existingBond).toBeUndefined();
  });
});

describe("the chain tool on an existing bond", () => {
  const anchored = (d: ReturnType<typeof drawing>, drag: { x: number; y: number } | undefined, options = {}) => {
    const reasons: string[] = [];
    const source = d.atoms[0]!;
    const result = applyNativeChainTool(d.document, source, drag, { objectId: d.molecule.id, atomId: source.id },
      { onRefusal: reason => reasons.push(reason), ...options });
    return { result, reasons };
  };

  it.each([
    ["a click", undefined, undefined],
    ["a snapped drag", 30, false],
    ["a free-angle drag", 30, true]
  ])("refuses %s whose first segment lies on the bond: nothing changes and it says so", (_name, degrees, alt) => {
    const d = drawing("CC", [{ x: 300, y: 300 }, { x: 300 + 22 * Math.cos(Math.PI / 6), y: 300 - 22 * Math.sin(Math.PI / 6) }]);
    const source = d.atoms[0]!;
    // The chain zig-zag's first step leaves 30 degrees to the side of its axis: aim the axis at 0.
    const { result, reasons } = anchored(d, degrees === undefined ? undefined : polar(source, 0, 60), { placementAltKey: alt });
    expect(result).toBe(d.document);
    expect(reasons).toEqual([nativeChainOverlapRefusal]);
    expect(nativeChainOverlapRefusal).toBe("The chain would lie on an existing bond. Drag it in another direction.");
    expect(d.molecule.bonds[0]!.order).toBe("single");
  });

  it("a click beside the bond, about 4 px from the neighbor, draws; a drag aimed there is still refused", () => {
    const d = drawing("CC", [{ x: 300, y: 300 }, polar({ x: 300, y: 300 }, -23, 25)]);
    const clicked = anchored(d, undefined);
    expect(clicked.reasons).toEqual([]);
    const after = getSelectedMolecule(clicked.result)!;
    expect(after.atoms).toHaveLength(3);
    expect(after.atoms[2]).toMatchObject({ x: expect.closeTo(polar(d.atoms[0]!, -30, 22).x, 6), y: expect.closeTo(polar(d.atoms[0]!, -30, 22).y, 6) });
    const dragged = anchored(d, polar(d.atoms[0]!, 0, 60), { placementAltKey: false });
    expect(dragged.result).toBe(d.document);
    expect(dragged.reasons).toEqual([nativeChainOverlapRefusal]);
  });

  it("still draws a chain in another direction (guard)", () => {
    const d = drawing("CC", [{ x: 300, y: 300 }, { x: 300 + 22 * Math.cos(Math.PI / 6), y: 300 - 22 * Math.sin(Math.PI / 6) }]);
    const { result, reasons } = anchored(d, polar(d.atoms[0]!, 180, 60), { placementAltKey: false });
    expect(reasons).toEqual([]);
    expect(getSelectedMolecule(result)!.atoms.length).toBeGreaterThan(2);
    expect(getSelectedMolecule(result)!.bonds[0]!.order).toBe("single");
  });
});

describe("other growth near existing atoms (guards)", () => {
  it("connects to a non-neighbor atom in custom-length mode", () => {
    const inserted = insertSmilesMolecule(createPhase4Document("ring closure"), { x: 300, y: 300 },
      depictSmiles2D("CCC"), "CCC");
    const molecule = getSelectedMolecule(inserted)!;
    const after = getSelectedMolecule(nativeFreeformSingleBondToolAtPoint(
      inserted, molecule.id, molecule.atoms[0]!.id, molecule.atoms[2]!, { forceCustomLength: true }
    ).document)!;

    expect(after.atoms).toEqual(molecule.atoms);
    expect(after.bonds).toHaveLength(molecule.bonds.length + 1);
    expect(after.structure).toBe("C1CC1");
  });

  it("keeps click growth and the single-bond hotkey from stacking on a neighbor", () => {
    const d = drawing("CC", [{ x: 300, y: 300 }, { x: 340, y: 300 }]);
    for (const after of [
      applySingleBondToolAtPoint(d.document, d.atoms[1]!),
      nativeSingleBondHotkeyAtAtomTarget(d.document, {
        objectId: d.molecule.id, kind: "atom", atomId: d.atoms[0]!.id, distanceToPointer: 0
      }).document
    ]) {
      const molecule: MoleculeObject = getSelectedMolecule(after)!;
      expect(molecule.atoms).toHaveLength(3);
      expect(molecule.atoms.some((atom, index) => molecule.atoms.slice(0, index).some(other =>
        Math.hypot(atom.x - other.x, atom.y - other.y) < 0.01))).toBe(false);
    }
  });
});

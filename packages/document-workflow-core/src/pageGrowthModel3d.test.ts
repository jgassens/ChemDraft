// A page export, a page fit and an arrow's selection frame measure a stored 3D model as the page draws it.

import { describe, expect, it } from "vitest";
import {
  createEmptyDocument, withoutModel3d,
  type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MechanismArrowObject, type MoleculeObject
} from "@chemdraft/chem-core";
import { mechanismArrowGeometry, planPageSvgRender, storedModel3dOnPage, unionLayoutBounds, type LayoutBounds } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import {
  copyAsPagePaddingPx, documentObjectInteractionBounds, exportPageGrownToContent, mechanismArrowFrameBounds,
  pageContentBounds, pageFitObjectVisualBounds
} from "./pageGrowth";

const documentOf = (...objects: DocumentObject[]): ChemDraftDocument =>
  ({ ...createEmptyDocument({ now: "2026-12-25T08:00:00.000Z" }), pages: [storedModel3dPage(objects)] });
const modelBounds = (molecule: MoleculeObject, objects: DocumentObject[] = [molecule]) =>
  storedModel3dOnPage(storedModel3dPage(objects))!.models.get(molecule)!.bounds;
const drawingBounds = (molecule: MoleculeObject) => pageFitObjectVisualBounds(withoutModel3d(molecule), [withoutModel3d(molecule)]);
const inside = (inner: LayoutBounds, outer: LayoutBounds) => inner.x >= outer.x - 1e-6 && inner.y >= outer.y - 1e-6
  && inner.x + inner.width <= outer.x + outer.width + 1e-6 && inner.y + inner.height <= outer.y + outer.height + 1e-6;

/** A lone pair on atom a3 of `molecule`, linked to it. */
function lonePair(molecule: MoleculeObject, id = "pair"): ElectronMarkObject {
  const atom = molecule.atoms.find(a => a.id === "a3")!;
  return { id, type: "electron-mark", markKind: "lone-pair", x: atom.x + 9, y: atom.y - 6, width: 12, height: 12, rotation: 0,
    style: {}, anchor: { kind: "atom", objectId: molecule.id, atomId: "a3" } };
}

function arrow(source: MechanismArrowObject["source"], target: MechanismArrowObject["target"]): MechanismArrowObject {
  // A stored frame far from everything, which nothing may measure.
  return { id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed", rotation: 0, style: {}, x: 2000, y: 2000, width: 10,
    height: 10, controlPoints: [], warnings: [], source, target };
}

describe("a page export holds a stored 3D model", () => {
  it("grows the page for a model past its top edge and moves everything by one amount", () => {
    // The drawing sits at y 300 and its model 400 units above it, past the top edge.
    const molecule = stored("caffeine", { view: { offset: { x: 0, y: -400 } } });
    const document = documentOf(molecule);
    const before = modelBounds(molecule);
    expect(before.y).toBeLessThan(0);
    const grown = exportPageGrownToContent(document);
    const page = grown.pages[0]!;
    expect(page.height).toBeCloseTo(document.pages[0]!.height - before.y + copyAsPagePaddingPx, 6);
    const moved = page.objects[0] as MoleculeObject;
    const after = modelBounds(moved);
    expect(after.y).toBeCloseTo(copyAsPagePaddingPx, 6);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(inside(after, { x: 0, y: 0, width: page.width, height: page.height })).toBe(true);
    // Only the copy changes.
    expect(document.pages[0]!.objects[0]).toBe(molecule);
  });

  it("does not grow for a drawing the model stands in for, nor for the marks left out with it", () => {
    const page = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z" }).pages[0]!;
    // The drawing reaches past the bottom edge; its model sits 300 units higher, on the page.
    const options = { y: page.height + 40, view: { offset: { x: 0, y: -300 } } };
    const hidden = stored("caffeine", options);
    expect(drawingBounds(hidden).y + drawingBounds(hidden).height).toBeGreaterThan(page.height);
    expect(inside(modelBounds(hidden), { x: 0, y: 0, width: page.width, height: page.height })).toBe(true);
    for (const document of [documentOf(hidden), documentOf(hidden, lonePair(hidden))]) {
      expect(exportPageGrownToContent(document)).toBe(document);
    }
    // Drawn over its drawing, the drawing counts.
    const shown = stored("caffeine", { ...options, show: "both" });
    expect(exportPageGrownToContent(documentOf(shown)).pages[0]!.height).toBeGreaterThan(page.height);
    expect(pageContentBounds(documentOf(shown).pages[0]!)).toEqual(unionLayoutBounds([drawingBounds(shown), modelBounds(shown)]));
  });

  it("measures a model that is not drawn as no model", () => {
    const far = { view: { offset: { x: 0, y: -900 } } };
    const plain = withoutModel3d(stored("caffeine", far));
    const expected = pageContentBounds(documentOf(plain).pages[0]!);
    const flat = stored("caffeine", { ...far, show: "2d" });
    const outdated = { ...stored("caffeine", far), atoms: plain.atoms.map(atom => atom.id === "a3" ? { ...atom, element: "S" } : atom) };
    for (const molecule of [flat, outdated]) {
      expect(pageContentBounds(documentOf(molecule).pages[0]!)).toEqual(expected);
      const document = documentOf(molecule);
      expect(exportPageGrownToContent(document)).toBe(document);
    }
  });
});

describe("the page fit measures a molecule as drawn", () => {
  it("by its model alone, or by its drawing and model together", () => {
    const hidden = stored("caffeine");
    expect(pageFitObjectVisualBounds(hidden, [hidden])).toEqual(modelBounds(hidden));
    const shown = stored("caffeine", { show: "both" });
    expect(pageFitObjectVisualBounds(shown, [shown])).toEqual(unionLayoutBounds([drawingBounds(shown), modelBounds(shown)]));
  });
});

describe("a mechanism arrow's frame follows the painted arrow", () => {
  const other = stored("alanine", { id: "other", x: 480, show: "2d" });

  it.each([["an atom", false], ["a mark", true]] as const)("from %s of a drawing shown as its model", (_, fromMark) => {
    const molecule = stored("caffeine");
    const mark = lonePair(molecule);
    const line = arrow(fromMark ? { kind: "object", objectId: mark.id } : { kind: "atom", objectId: molecule.id, atomId: "a3" },
      { kind: "atom", objectId: other.id, atomId: "a1" });
    const objects = [molecule, other, ...fromMark ? [mark] : [], line];
    const page = storedModel3dPage(objects);
    const geometry = mechanismArrowGeometry(storedModel3dOnPage(page)!.anchorPage, line)!;
    const frame = documentObjectInteractionBounds(line, page.objects);
    expect(frame).toEqual(mechanismArrowFrameBounds([geometry.source, geometry.target, ...geometry.controls]));
    // Its end is on the model, far above the drawing's atom.
    const atom = molecule.atoms.find(a => a.id === "a3")!;
    expect(frame.y).toBeLessThan(atom.y - 60);
    // Every point of the painted path lies in it.
    const path = planPageSvgRender(page).fragments.filter(f => f.attrs["data-object-id"] === "arrow")
      .flatMap(f => [f, ...f.children]).flatMap(child => child.kind === "element" && child.tag === "path" ? [String(child.attrs.d)] : [])[0]!;
    const numbers = path.match(/-?[\d.]+(e-?\d+)?/g)!.map(Number);
    for (let i = 0; i < numbers.length; i += 2) {
      expect(inside({ x: numbers[i]!, y: numbers[i + 1]!, width: 0, height: 0 }, frame)).toBe(true);
    }
    expect(pageFitObjectVisualBounds(line, page.objects)).toEqual(frame);
  });

  it("from a drawing shown with its model, or without one, as before", () => {
    for (const molecule of [stored("caffeine", { show: "both" }), withoutModel3d(stored("caffeine"))]) {
      const line = arrow({ kind: "atom", objectId: molecule.id, atomId: "a3" }, { kind: "atom", objectId: other.id, atomId: "a1" });
      const objects = [molecule, other, line];
      const geometry = mechanismArrowGeometry(storedModel3dPage(objects), line)!;
      expect(documentObjectInteractionBounds(line, objects)).toEqual(
        mechanismArrowFrameBounds([geometry.source, geometry.target, ...geometry.controls]));
    }
  });
});

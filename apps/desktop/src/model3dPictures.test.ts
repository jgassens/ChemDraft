// @vitest-environment jsdom
// Pictures the app makes of a page or a selection hold a stored 3D model whole, as the page draws it, and the chemistry
// copied beside them is the 2D drawing's, byte for byte.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPatches, buildModel3dRecord, readModel3d, withoutModel3d, withModel3d,
  type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MechanismArrowObject, type Model3dBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { modelInput, storedModel3dOnPage, transformPointForObject, type LayoutBounds } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored } from "@chemdraft/layout-engine/testing";
import { copyAsPagePaddingPx, documentObjectInteractionBounds, exportPageGrownToContent } from "@chemdraft/document-workflow-core";
import {
  copyAsMolfile, copyAsScopedDocument, copyAsSmiles, createPhase4Document, createSelectionClipboardPayload, exportPhase4Cdxml
} from "./documentWorkflow";
import { createDialogExportPreview, createDialogExportResult, exportDialogFrame, exportFrameClipsObjects, formatExportStatus }
  from "./documentWindow/export/exportDialogResult";
import { exportFixture } from "./dialogs/exportTestFixtures";
import { selectionClipboardImageItems } from "./selectionClipboard";
import { planDocumentPageFit } from "./pageEnlargement";
import { atomPullStandIns, drawnHydrogenCounts, molfileAtomSymbols } from "./atomPull/engineInput";
import { serializeEngine3dMolfile } from "./engine3dSidecar";
import { exportDocumentToSvg } from "@chemdraft/export-engine";
import { exportDocumentToPdf } from "@chemdraft/export-engine/pdf";

const native = vi.hoisted(() => ({ raster: vi.fn() }));
vi.mock("./nativeRasterExport", () => ({ rasterizeSvgNative: native.raster }));
vi.mock("./window-manager", async original => ({ ...await original<typeof import("./window-manager")>(), isDesktopRuntime: () => true }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); native.raster.mockReset(); });
const onePixelPng = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="),
  character => character.charCodeAt(0));

function documentOf(objects: DocumentObject[], selected: string[] = []): ChemDraftDocument {
  const base = createPhase4Document("Model pictures");
  const pageId = base.pages[0]!.id;
  return applyPatches(base, [...objects.map(object => ({ op: "addObject" as const, pageId, object })),
    { op: "setSelection" as const, pageId, objectIds: selected }]);
}
const withoutModels = (document: ChemDraftDocument): ChemDraftDocument => ({ ...document, pages: document.pages.map(page =>
  ({ ...page, objects: page.objects.map(object => object.type === "molecule" ? withoutModel3d(object) : object) })) });
const modelBounds = (document: ChemDraftDocument, id: string): LayoutBounds => {
  const page = document.pages[0]!;
  return storedModel3dOnPage(page)!.models.get(page.objects.find(object => object.id === id)!)!.bounds;
};
const pageBox = (document: ChemDraftDocument): LayoutBounds =>
  ({ x: 0, y: 0, width: document.pages[0]!.width, height: document.pages[0]!.height });
/** Whether `inner` lies in `outer` with at least `margin` to spare on every side. */
const within = (inner: LayoutBounds, outer: LayoutBounds, margin = 0) => inner.x >= outer.x + margin - 1e-6
  && inner.y >= outer.y + margin - 1e-6 && inner.x + inner.width <= outer.x + outer.width - margin + 1e-6
  && inner.y + inner.height <= outer.y + outer.height - margin + 1e-6;
// CDXML always carries ChemDraft's own embedded copy and its hash.
const ownCopy = (contents: string) => contents.replace(/<objecttag Name="org\.chemdraft\/native-(?:payload-hash|document)"[^>]*\/>/g, "");

function lonePair(molecule: MoleculeObject): ElectronMarkObject {
  const atom = molecule.atoms.find(a => a.id === "a3")!;
  return { id: "pair", type: "electron-mark", markKind: "lone-pair", x: atom.x + 9, y: atom.y - 6, width: 12, height: 12, rotation: 0,
    style: {}, anchor: { kind: "atom", objectId: molecule.id, atomId: "a3" } };
}

describe("a copied picture and the Content crop hold the model", () => {
  it("of one molecule shown as its model, and nothing of the drawing it stands in for", () => {
    const molecule = stored("caffeine");
    const scoped = copyAsScopedDocument(documentOf([molecule], [molecule.id]));
    const model = modelBounds(scoped, molecule.id);
    expect(model.x).toBeCloseTo(copyAsPagePaddingPx, 6);
    expect(model.y).toBeCloseTo(copyAsPagePaddingPx, 6);
    expect(scoped.pages[0]!.width).toBeCloseTo(model.width + 2 * copyAsPagePaddingPx, 6);
    expect(scoped.pages[0]!.height).toBeCloseTo(model.height + 2 * copyAsPagePaddingPx, 6);
    // The marks left out with the drawing take no room either.
    const marked = copyAsScopedDocument(documentOf([molecule, lonePair(molecule)], [molecule.id]));
    expect(marked.pages[0]!.objects.map(object => object.id)).toEqual([molecule.id, "pair"]);
    expect([marked.pages[0]!.width, marked.pages[0]!.height]).toEqual([scoped.pages[0]!.width, scoped.pages[0]!.height]);
  });

  it("of one molecule shown with its model, together with the drawing", () => {
    const molecule = stored("caffeine", { show: "both" });
    const scoped = copyAsScopedDocument(documentOf([molecule], [molecule.id]));
    const drawing = copyAsScopedDocument(documentOf([withoutModel3d(molecule)], [molecule.id]));
    expect(within(modelBounds(scoped, molecule.id), pageBox(scoped), copyAsPagePaddingPx)).toBe(true);
    // The model sits above the drawing: the crop grows up by it and keeps the drawing's other sides.
    expect(scoped.pages[0]!.width).toBeCloseTo(drawing.pages[0]!.width, 6);
    expect(scoped.pages[0]!.height).toBeGreaterThan(drawing.pages[0]!.height + 100);
  });

  it("of several molecules, each model whole, and an arrow as painted, ending on a model", () => {
    const first = stored("caffeine", { view: { offset: { x: -40, y: -160 } } });
    const second = stored("ibuprofen", { id: "second", x: 560, show: "both", settings: { style: "space-filling", background: "card" } });
    const other = stored("alanine", { id: "other", x: 420, y: 520, show: "2d" });
    const arrow: MechanismArrowObject = { id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed", rotation: 0, style: {},
      x: 2000, y: 2000, width: 10, height: 10, controlPoints: [], warnings: [],
      source: { kind: "atom", objectId: first.id, atomId: "a3" }, target: { kind: "atom", objectId: other.id, atomId: "a1" } };
    const scoped = copyAsScopedDocument(documentOf([first, second, other, arrow], [first.id, second.id, other.id, arrow.id]));
    for (const id of [first.id, second.id]) expect(within(modelBounds(scoped, id), pageBox(scoped), copyAsPagePaddingPx - 1e-6)).toBe(true);
    // The arrow's stored frame, 2000 units away, is not measured.
    expect(scoped.pages[0]!.width).toBeLessThan(1000);
    expect(scoped.pages[0]!.height).toBeLessThan(1000);
  });

  it("in the picture flavors of a copy", async () => {
    native.raster.mockResolvedValue({ bytes: onePixelPng, warnings: [] });
    const molecule = stored("caffeine");
    const document = documentOf([molecule], [molecule.id]);
    const payload = createSelectionClipboardPayload(document)!;
    const { items } = await selectionClipboardImageItems(document, payload, "windows");
    const svgItem = items.find(item => item.type === "image/svg+xml");
    const svg = svgItem && "text" in svgItem ? svgItem.text : "";
    const scoped = copyAsScopedDocument(document);
    expect(svg).toContain(`viewBox="0 0 ${scoped.pages[0]!.width} ${scoped.pages[0]!.height}"`);
    expect(svg).toContain('data-model3d-style="ball-stick"');
  });

  it("leaves a copy without a drawn model as it was", () => {
    const plain = withoutModel3d(stored("caffeine"));
    const flat = stored("caffeine", { show: "2d" });
    const expected = copyAsScopedDocument(documentOf([plain], [plain.id]));
    const scoped = copyAsScopedDocument(documentOf([flat], [flat.id]));
    expect(withoutModels(scoped).pages).toEqual(expected.pages);
    expect(exportPhase4Cdxml(scoped).contents).not.toBe(exportPhase4Cdxml(expected).contents);
    expect(ownCopy(exportPhase4Cdxml(scoped).contents)).toBe(ownCopy(exportPhase4Cdxml(expected).contents));
  });
});

describe("the chemistry copied beside the picture is the 2D drawing's", () => {
  it.each(["3d", "both"] as const)("byte for byte, for a model shown %s", async show => {
    const molecule = stored("caffeine", { show });
    const other = stored("alanine", { id: "other", x: 520, show: "both" });
    const document = documentOf([molecule, other], [molecule.id, other.id]);
    const plain = withoutModels(document);
    // Copy As CDXML writes the copy's crop.
    const cdxml = [exportPhase4Cdxml(copyAsScopedDocument(document)).contents, exportPhase4Cdxml(copyAsScopedDocument(plain)).contents];
    expect(ownCopy(cdxml[0]!)).toBe(ownCopy(cdxml[1]!));
    for (const version of ["v2000", "v3000"] as const) expect(copyAsMolfile(document, version)).toBe(copyAsMolfile(plain, version));
    expect(await copyAsSmiles(document)).toBe(await copyAsSmiles(plain));
    // The export dialog writes CDXML and CDX of the document, whatever the crop.
    for (const format of ["cdxml", "cdx"] as const) {
      const state = { ...exportFixture(), format, busy: false, presentation: { width: 400, dpi: 96, crop: "content" as const, background: "white" as const } };
      const [ours, theirs] = await Promise.all([createDialogExportResult(document, state), createDialogExportResult(plain, state)]);
      if (ours.kind === "text" && theirs.kind === "text") expect(ownCopy(ours.contents)).toBe(ownCopy(theirs.contents));
      else if (ours.kind === "binary" && theirs.kind === "binary") expect(Buffer.from(ours.bytes).equals(Buffer.from(theirs.bytes))).toBe(true);
      else throw new Error("mixed kinds");
    }
  });
});

describe("the model labels every atom the engine stood in for", () => {
  it.each([
    ["C", 0], ["C", 1], ["CH3", 0], ["CH3", 1], ["CH3", 2], ["CH2", 1], ["CH2", 2], ["CH2", 3],
    ["OH", 0], ["OH", 1], ["OH", 2], ["NH2", 0], ["NH2", 1], ["NH2", 2], ["NH2", 3],
    ["OMe", 0], ["OMe", 1], ["Ph", 0], ["Ph", 1], ["NMe3", 1], ["R", 0], ["X", 1]
  ] as const)("%s with %i bonds uses the atom-pull rule", (label, bondCount) => {
    const atoms = [{ id: "a0", element: label, formalCharge: 0, x: 300, y: 300, labelLiteral: true },
      ...Array.from({ length: bondCount }, (_, index) => ({
        id: `a${index + 1}`, element: "C", formalCharge: 0, x: 300 + 45 * Math.cos(index * 2.1), y: 300 + 45 * Math.sin(index * 2.1)
      }))];
    const bonds = Array.from({ length: bondCount }, (_, index) => ({
      id: `b${index}`, fromAtomId: "a0", toAtomId: `a${index + 1}`, order: "single" as const
    }));
    const drawing: MoleculeObject = { ...withoutModel3d(stored("alanine", { id: `label-${label}`, plain: true })), atoms, bonds };
    const standing = atomPullStandIns(drawing, serializeEngine3dMolfile(drawing, []));
    const engineStandIn = standing.atoms.includes(0);
    const symbols = molfileAtomSymbols(standing.molfile);
    const modelAtoms: ({ id: string; element: string; formalCharge: number } | { parent: number; element: string })[] =
      drawing.atoms.map((atom, index) => ({ id: atom.id, element: symbols[index]!, formalCharge: 0 }));
    const modelBonds: Model3dBond[] = bonds.map((_, index) => [0, index + 1, "single"]);
    const coords3d = drawing.atoms.flatMap((_, index) => [1.5 * index, 0, 0]);
    for (const [parent, expected] of drawnHydrogenCounts(drawing).entries()) {
      if (standing.atoms.includes(parent)) continue;
      for (let hydrogen = 0; hydrogen < (expected ?? 0); hydrogen++) {
        const recordIndex = modelAtoms.length;
        modelAtoms.push({ parent, element: "H" });
        modelBonds.push([parent, recordIndex, "single"]);
        coords3d.push(1.5 * parent, hydrogen + 1, 0);
      }
    }
    const molecule = withModel3d(drawing, buildModel3dRecord({
      molecule: drawing, atoms: modelAtoms, bonds: modelBonds, coords3d,
      view: { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 16, offset: { x: 0, y: -130 } },
      show: "3d", settings: { atomLabels: "none" }, updatedAt: "2026-12-25T08:00:00.000Z"
    }));
    const read = readModel3d(molecule);
    if (read.status !== "current") throw new Error(read.status);
    const input = modelInput(molecule, read.model, {
      rotation: { w: 1, x: 0, y: 0, z: 0 }, center: { x: 300, y: 170 }, unitsPerAngstrom: 16
    }, { color: "#ffffff", dark: false });
    expect(input.atoms[0]?.label !== undefined).toBe(engineStandIn);
  });
});

describe("page fit and export clipping measure the painted page", () => {
  it("leaves out a hidden electron mark just as export growth does", () => {
    const molecule = stored("caffeine");
    const mark = { ...lonePair(molecule), x: -1000, y: -1000 };
    const before = documentOf([molecule]);
    const proposed = documentOf([molecule, mark]);
    expect(exportPageGrownToContent(proposed)).toBe(proposed);
    expect(planDocumentPageFit(before, proposed).growth).toEqual([]);
  });

  it("measures a turned mechanism arrow about its SVG pivot when a model is present", () => {
    const molecule = stored("caffeine");
    const arrow: MechanismArrowObject = { id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed", rotation: 90, style: {},
      x: 780, y: 100, width: 20, height: 20, controlPoints: [], warnings: [],
      source: { kind: "point", point: { x: 100, y: 100 } }, target: { kind: "point", point: { x: 200, y: 150 } } };
    const page = documentOf([molecule, arrow]).pages[0]!;
    const painted = documentObjectInteractionBounds(arrow, page.objects);
    const points = [
      { x: painted.x, y: painted.y }, { x: painted.x + painted.width, y: painted.y },
      { x: painted.x + painted.width, y: painted.y + painted.height }, { x: painted.x, y: painted.y + painted.height }
    ].map(point => transformPointForObject(arrow, point));
    const turned = {
      x: Math.min(...points.map(point => point.x)), y: Math.min(...points.map(point => point.y)),
      right: Math.max(...points.map(point => point.x)), bottom: Math.max(...points.map(point => point.y))
    };
    const outside = (bounds: LayoutBounds) => bounds.x < 0 || bounds.y < 0
      || bounds.x + bounds.width > page.width || bounds.y + bounds.height > page.height;
    expect(outside(painted)).toBe(false);
    expect(turned.x < 0 || turned.y < 0 || turned.right > page.width || turned.bottom > page.height).toBe(true);
    const withModel = documentOf([molecule, arrow]);
    const withoutModel = documentOf([arrow]);
    for (const document of [withModel, withoutModel]) {
      expect(exportFrameClipsObjects(document.pages[0]!)).toBe(true);
      expect(exportPageGrownToContent(document).pages[0]!.height).toBeGreaterThan(page.height);
    }
    expect(exportPageGrownToContent(withModel).pages[0]!.height).toBe(exportPageGrownToContent(withoutModel).pages[0]!.height);
    expect(planDocumentPageFit(documentOf([molecule]), withModel).growth).toHaveLength(1);
    expect(planDocumentPageFit(documentOf([]), withoutModel).growth).toHaveLength(1);
  });
});

describe("the export dialog", () => {
  it("frames the Content crop and the Page around the model", () => {
    const page = createPhase4Document("Page").pages[0]!;
    // The drawing reaches past the bottom edge; its model sits 300 units higher, on the page.
    const hidden = stored("caffeine", { y: page.height + 40, view: { offset: { x: 0, y: -300 } } });
    const document = documentOf([hidden]);
    const frame = exportDialogFrame(document);
    expect(frame.page).toEqual({ width: page.width, height: page.height });
    const model = modelBounds(document, hidden.id);
    expect(frame.content.width).toBeCloseTo(model.width + 2 * copyAsPagePaddingPx, 6);
    expect(frame.content.height).toBeCloseTo(model.height + 2 * copyAsPagePaddingPx, 6);
    // The drawing it stands in for lies outside the page, and is not drawn: nothing is said to be cut.
    expect(exportFrameClipsObjects(document.pages[0]!)).toBe(false);
    expect(exportFrameClipsObjects(withoutModels(document).pages[0]!)).toBe(true);
    // A model past the top edge grows the Page export.
    const above = documentOf([stored("caffeine", { view: { offset: { x: 0, y: -400 } } })]);
    expect(exportDialogFrame(above).page.height).toBeGreaterThan(page.height + 50);
  });

  it("says when a model could not be drawn, as it says other warnings", async () => {
    const molecule = stored("caffeine");
    const outdated = { ...molecule, atoms: molecule.atoms.map(atom => atom.id === "a3" ? { ...atom, element: "S" } : atom) };
    const document = documentOf([outdated]);
    native.raster.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), warnings: [] });
    // The PDF writer measures text with the DOM, which jsdom does not lay out.
    vi.stubGlobal("getComputedStyle", window.getComputedStyle.bind(window));
    Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 }) });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    for (const format of ["svg", "pdf", "png"] as const) {
      const result = await createDialogExportResult(document, { ...exportFixture(), format, busy: false });
      expect(result.warnings, format).toEqual([expect.objectContaining({ code: "model3d-outdated", severity: "warning", objectId: molecule.id,
        message: expect.stringContaining("The stored 3D model is out of date and is not drawn.") })]);
      expect(formatExportStatus("Drawing", format, result.warnings)).toBe("Exported Drawing with 1 warning(s)");
    }
    const preview = await createDialogExportPreview(document, { ...exportFixture(), format: "svg" });
    expect(preview.warnings).toEqual([expect.stringContaining("The stored 3D model is out of date and is not drawn.")]);
  }, 60_000);
});

describe("a stand-in for an unknown group keeps its dashes in a PDF", () => {
  /** R1 bonded to a two-carbon chain, the engine's carbon standing in for R1. */
  function unknownGroup(settings: Parameters<typeof buildModel3dRecord>[0]["settings"]): MoleculeObject {
    const atoms = [{ id: "a0", element: "R1", formalCharge: 0, x: 280, y: 300, labelLiteral: true },
      { id: "a1", element: "C", formalCharge: 0, x: 300, y: 290 }, { id: "a2", element: "C", formalCharge: 0, x: 320, y: 300 }];
    const bonds = [{ id: "b0", fromAtomId: "a0", toAtomId: "a1", order: "single" as const },
      { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single" as const }];
    const drawing: MoleculeObject = { ...withoutModel3d(stored("alanine", { id: "unknown-group", plain: true })), atoms, bonds };
    return withModel3d(drawing, buildModel3dRecord({
      molecule: drawing, atoms: atoms.map(({ id }) => ({ id, element: "C" })), bonds: [[0, 1, "single"], [1, 2, "single"]],
      coords3d: [-1.3, -0.4, 0.2, 0, 0.4, 0, 1.3, -0.4, -0.2],
      view: { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 16, offset: { x: 0, y: -130 } },
      show: "3d", settings, updatedAt: "2026-12-25T08:00:00.000Z"
    }));
  }

  it.each((["ball-stick", "stick", "wireframe", "space-filling"] as const).flatMap(style =>
    (["flat", "glossy"] as const).flatMap(look => (["none", "card"] as const).map(background => [style, look, background] as const))))(
    "%s, %s, background %s", async (style, look, background) => {
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
      Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 }) });
      const document = documentOf([unknownGroup({ style, look, background, depthFade: 0.35, perspective: 0.5 })]);
      const svg = exportDocumentToSvg(document).contents;
      const patterns = [...new Set([...svg.matchAll(/stroke-dasharray="([^"]+)"/g)].map(match => match[1]!))];
      expect(patterns.length).toBeGreaterThan(0);
      const { bytes, warnings } = await exportDocumentToPdf(document, { compress: false });
      expect(warnings).toEqual([]);
      const pdf = Buffer.from(bytes).toString("latin1");
      const set = [...pdf.matchAll(/\[([\d. ]+)\] [\d.]+ d\n/g)].map(match => match[1]!.trim().split(/\s+/).map(Number));
      // Every dash pattern of the SVG is set in the PDF, at its own lengths.
      for (const pattern of patterns) {
        const wanted = pattern.trim().split(/[\s,]+/).map(Number);
        expect(set.some(found => found.length === wanted.length && found.every((value, index) => Math.abs(value - wanted[index]!) < 1e-3)),
          pattern).toBe(true);
      }
    });
});

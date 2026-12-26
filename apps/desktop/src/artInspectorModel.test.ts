import { describe, expect, it } from "vitest";
import {
  ChemDraftSyntheticStylePreset,
  createEmptyDocument,
  stylePresetToObjectStyle,
  type ChemDraftDocument,
  type DocumentObject,
  type ElectronMarkObject,
  type GraphicObject,
  type GroupObject,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  createArtInspectorModel,
  createMoleculeRingArtInspectorModel,
  selectedGraphicObjectsForArtInspector,
  selectedVisualObjectsForArtInspector
} from "./artInspectorModel";
import { applyElectronMarkStyleToSelection } from "./documentWorkflow";
import type { MoleculeInspectorRingsModel } from "./moleculeInspectorModel";

const baseGraphic = {
  type: "graphic",
  x: 120,
  y: 80,
  rotation: 0,
  style: {
    strokeColor: "#111111",
    fillColor: "none",
    strokeWidth: 2
  },
  data: {}
} satisfies Omit<GraphicObject, "id" | "graphicKind" | "width" | "height">;

describe("ArtInspectorModel", () => {
  it.each([
    { width: 14, height: 24, strokeWidth: 1.5, mixedSize: false, mixedThickness: false },
    { width: 24, height: 30, strokeWidth: 1.5, mixedSize: true, mixedThickness: false },
    { width: 24, height: 14, strokeWidth: 2.5, mixedSize: false, mixedThickness: true }
  ])("reports electron-mark size and thickness independently ($mixedSize, $mixedThickness)", ({
    width, height, strokeWidth, mixedSize, mixedThickness
  }) => {
    const mark: ElectronMarkObject = { id: "mark_1", type: "electron-mark", markKind: "charge",
      charge: 1, anchor: { kind: "point", point: { x: 100, y: 100 } }, x: 100, y: 100,
      width: 24, height: 18, rotation: 0, style: {} };
    const other = { ...mark, id: "mark_2", width, height, style: { strokeWidth } };
    const model = createArtInspectorModel({ document: documentWithSelectedObjects([mark, other]), selectedGraphicObjects: [] });
    expect(model.electronMarks).toEqual({
      count: 2,
      sizePx: { value: mixedSize ? null : 24, mixed: mixedSize },
      thicknessPx: { value: mixedThickness ? null : 1.5, mixed: mixedThickness }
    });
  });

  it("reports a uniform size after proportionally resizing differently sized marks to 14 px", () => {
    const mark: ElectronMarkObject = { id: "mark_1", type: "electron-mark", markKind: "charge",
      charge: 1, anchor: { kind: "point", point: { x: 100, y: 100 } }, x: 100, y: 100,
      width: 18, height: 12, rotation: 0, style: {} };
    const drawing = documentWithSelectedObjects([mark, { ...mark, id: "mark_2", width: 20, height: 25 }]);
    const model = (document: ChemDraftDocument) =>
      createArtInspectorModel({ document, selectedGraphicObjects: [] }).electronMarks;

    expect(model(drawing)?.sizePx).toEqual({ value: null, mixed: true });
    const resized = applyElectronMarkStyleToSelection(drawing, "size", 14);
    expect(model(resized)?.sizePx).toEqual({ value: 14, mixed: false });
  });

  it("derives a serializable stroke-only model for line, arc, wavy, and quadratic path graphics", () => {
    for (const artPathKind of ["line", "arc", "wavy", "quadratic"] as const) {
      const graphic = pathGraphic(`graphic_${artPathKind}`, artPathKind);
      const model = createArtInspectorModel({
        document: documentWithSelectedGraphics([graphic]),
        selectedGraphicObjects: [graphic],
        requestedPaintTarget: "fill"
      });

      expect(JSON.parse(JSON.stringify(model))).toEqual(model);
      expect(model).toMatchObject({
        selectedCount: 1,
        selectedGraphicIds: [graphic.id],
        selectedGraphicKinds: ["path"],
        requestedPaintTarget: "fill",
        activePaintTarget: "stroke",
        supportsFillAny: false,
        supportsFillAll: false,
        supportsStrokeAny: true,
        supportsStrokeAll: true,
        supportsDashAny: true,
        supportsDashAll: true,
        supportsLineEndsAny: true,
        supportsLineEndsAll: true,
        supportsCornersAny: false,
        supportsCornersAll: false,
        supportsFillOpacityAny: false,
        supportsStrokeOpacityAny: true,
        skippedObjectIdsByControl: {
          fill: [{ objectId: graphic.id, reason: "open-stroke" }],
          corners: [{ objectId: graphic.id, reason: "no-corners" }]
        }
      });
      expect(model.skippedObjectIdsByControl.lineEnds).toBeUndefined();
      expect(model.values.fillColor).toEqual({ value: null, mixed: false });
      expect(model.values.strokeColor).toEqual({ value: "#111111", mixed: false });
    }
  });

  it("shows fill and stroke controls for closed ellipse graphics while hiding line ends and corners", () => {
    const graphic = ellipseGraphic("ellipse", {
      style: {
        strokeColor: "#1648ff",
        fillColor: "#1d7f68",
        strokeWidth: 4,
        strokeDasharray: "8 6",
        fillOpacity: 0.7,
        strokeOpacity: 0.5
      }
    });
    const model = createArtInspectorModel({
      document: documentWithSelectedGraphics([graphic]),
      selectedGraphicObjects: [graphic],
      requestedPaintTarget: "fill"
    });

    expect(model).toMatchObject({
      activePaintTarget: "fill",
      supportsFillAny: true,
      supportsFillAll: true,
      supportsStrokeAny: true,
      supportsStrokeAll: true,
      supportsDashAny: true,
      supportsDashAll: true,
      supportsLineEndsAny: false,
      supportsLineEndsAll: false,
      supportsCornersAny: false,
      supportsCornersAll: false,
      skippedObjectIdsByControl: {
        lineEnds: [{ objectId: "ellipse", reason: "closed-shape" }],
        corners: [{ objectId: "ellipse", reason: "no-corners" }]
      }
    });
    expect(model.skippedObjectIdsByControl.fill).toBeUndefined();
    expect(model.values).toMatchObject({
      fillColor: { value: "#1d7f68", mixed: false },
      strokeColor: { value: "#1648ff", mixed: false },
      fillOpacity: { value: 0.7, mixed: false },
      strokeOpacity: { value: 0.5, mixed: false },
      strokeWidth: { value: 4, mixed: false },
      dash: { value: "8 6", mixed: false }
    });
  });

  it("presents freehand strokes as stroke-color objects even though they render as filled outlines", () => {
    const graphic = pathGraphic("freehand", "freehand", {
      style: {
        fillColor: "none",
        strokeColor: "#1d7f68",
        strokeOpacity: 0.72
      },
      data: {
        artPathKind: "freehand",
        freehandPoints: [
          { x: 120, y: 100, pressure: 0.4 },
          { x: 150, y: 116, pressure: 0.8 }
        ],
        freehandOptions: { size: 8 }
      }
    });
    const model = createArtInspectorModel({
      document: documentWithSelectedGraphics([graphic]),
      selectedGraphicObjects: [graphic],
      requestedPaintTarget: "fill"
    });

    expect(model).toMatchObject({
      activePaintTarget: "stroke",
      supportsFillAny: false,
      supportsStrokeAny: true,
      supportsDashAny: false,
      fillSupportedCount: 0,
      strokeSupportedCount: 1
    });
    expect(model.values.fillColor).toEqual({ value: null, mixed: false });
    expect(model.values.strokeColor).toEqual({ value: "#1d7f68", mixed: false });
    expect(model.values.strokeOpacity).toEqual({ value: 0.72, mixed: false });
    expect(model.skippedObjectIdsByControl.fill).toEqual([{ objectId: "freehand", reason: "open-stroke" }]);
  });

  it("hides rectangle corners in this pass while preserving fill, stroke, width, and dash support", () => {
    const graphic = rectGraphic("rectangle");
    const model = createArtInspectorModel({
      document: documentWithSelectedGraphics([graphic]),
      selectedGraphicObjects: [graphic],
      requestedPaintTarget: "fill"
    });

    expect(model).toMatchObject({
      supportsFillAny: true,
      supportsFillAll: true,
      supportsStrokeAny: true,
      supportsStrokeAll: true,
      supportsDashAny: true,
      supportsDashAll: true,
      supportsLineEndsAny: false,
      supportsCornersAny: false,
      skippedObjectIdsByControl: {
        lineEnds: [{ objectId: "rectangle", reason: "closed-shape" }],
        corners: [{ objectId: "rectangle", reason: "no-corners" }]
      }
    });
  });

  it("reports native gradient and gloss paint types for selected graphics", () => {
    const gradient = rectGraphic("gradient", {
      style: {
        fillColor: "#1d7f68",
        fillPaint: {
          kind: "linear-gradient",
          units: "object",
          x1: 0,
          y1: 0,
          x2: 1,
          y2: 1,
          stops: [
            { offset: 0, color: "#1d7f68" },
            { offset: 1, color: "#ffffff", opacity: 0.35 }
          ]
        },
        strokeColor: "#b3261e",
        strokePaint: {
          kind: "radial-gradient",
          units: "object",
          cx: 0.5,
          cy: 0.5,
          r: 0.7,
          stops: [
            { offset: 0, color: "#ffffff" },
            { offset: 1, color: "#b3261e" }
          ]
        }
      }
    });
    const model = createArtInspectorModel({
      document: documentWithSelectedGraphics([gradient]),
      selectedGraphicObjects: [gradient],
      requestedPaintTarget: "fill"
    });

    expect(model.values.fillPaintType).toEqual({ value: "linear-gradient", mixed: false });
    expect(model.values.strokePaintType).toEqual({ value: "radial-gradient", mixed: false });
    expect(model.values.fillColor).toEqual({ value: "#1d7f68", mixed: false });
    expect(model.values.strokeColor).toEqual({ value: "#b3261e", mixed: false });
    expect(model.activeGradient).toEqual({
      paintType: "linear-gradient",
      mixed: false,
      editable: true,
      canAddStop: true,
      canDeleteStop: false,
      stops: [
        { offset: 0, color: "#1d7f68", opacity: 1 },
        { offset: 1, color: "#ffffff", opacity: 0.35 }
      ]
    });

    const strokeModel = createArtInspectorModel({
      document: documentWithSelectedGraphics([gradient]),
      selectedGraphicObjects: [gradient],
      requestedPaintTarget: "stroke"
    });
    expect(strokeModel.activeGradient).toEqual({
      paintType: "radial-gradient",
      mixed: false,
      editable: true,
      canAddStop: true,
      canDeleteStop: false,
      stops: [
        { offset: 0, color: "#ffffff", opacity: 1 },
        { offset: 1, color: "#b3261e", opacity: 1 }
      ]
    });

    const gloss = rectGraphic("gloss", {
      style: {
        fillColor: "#1d7f68",
        fillMode: "gloss",
        strokeColor: "#111111"
      }
    });
    const glossModel = createArtInspectorModel({
      document: documentWithSelectedGraphics([gloss]),
      selectedGraphicObjects: [gloss],
      requestedPaintTarget: "fill"
    });
    expect(glossModel.values.fillPaintType).toEqual({ value: "gloss", mixed: false });
    expect(glossModel.activeGradient).toEqual({
      paintType: null,
      stops: [],
      mixed: false,
      editable: false,
      canAddStop: false,
      canDeleteStop: false
    });
  });

  it("keeps corners available only for tested custom cornered paths", () => {
    const closedCorneredPath = pathGraphic("custom_path", undefined, {
      data: {
        pathD: "M 4 4 L 76 4 L 76 44 L 4 44 Z"
      },
      style: {
        fillColor: "#f8faf9",
        strokeColor: "#111111"
      }
    });
    const model = createArtInspectorModel({
      document: documentWithSelectedGraphics([closedCorneredPath]),
      selectedGraphicObjects: [closedCorneredPath],
      requestedPaintTarget: "fill"
    });

    expect(model).toMatchObject({
      supportsFillAny: true,
      supportsFillAll: true,
      supportsLineEndsAny: false,
      supportsCornersAny: true,
      supportsCornersAll: true
    });
    expect(model.skippedObjectIdsByControl.corners).toBeUndefined();
  });

  it("tracks partial applicability and skip reasons for mixed line plus circle selections", () => {
    const line = pathGraphic("line", "line", {
      style: {
        strokeColor: "#111111",
        strokeWidth: 6
      }
    });
    const circle = ellipseGraphic("circle", {
      style: {
        strokeColor: "#111111",
        fillColor: "#1d7f68",
        strokeWidth: 6
      }
    });
    const model = createArtInspectorModel({
      document: documentWithSelectedGraphics([line, circle]),
      selectedGraphicObjects: [line, circle],
      requestedPaintTarget: "fill"
    });

    expect(model).toMatchObject({
      selectedCount: 2,
      selectedGraphicIds: ["line", "circle"],
      selectedGraphicKinds: ["path", "ellipse"],
      activePaintTarget: "fill",
      supportsFillAny: true,
      supportsFillAll: false,
      supportsStrokeAny: true,
      supportsStrokeAll: true,
      supportsDashAny: true,
      supportsDashAll: true,
      supportsLineEndsAny: true,
      supportsLineEndsAll: false,
      supportsCornersAny: false,
      supportsCornersAll: false,
      fillSupportedCount: 1,
      strokeSupportedCount: 2,
      lineEndsSupportedCount: 1,
      skippedObjectIdsByControl: {
        fill: [{ objectId: "line", reason: "open-stroke" }],
        lineEnds: [{ objectId: "circle", reason: "closed-shape" }],
        corners: [
          { objectId: "line", reason: "no-corners" },
          { objectId: "circle", reason: "no-corners" }
        ]
      }
    });
    expect(model.values.fillColor).toEqual({ value: "#1d7f68", mixed: false });
    expect(model.values.strokeColor).toEqual({ value: "#111111", mixed: false });
    expect(model.values.strokeWidth).toEqual({ value: 6, mixed: false });
  });

  it("reports mixed supported values without letting unsupported objects create fake mixed states", () => {
    const first = ellipseGraphic("first", {
      style: {
        fillColor: "#1d7f68",
        strokeColor: "#111111",
        strokeWidth: 2
      }
    });
    const second = ellipseGraphic("second", {
      style: {
        fillColor: "#b3261e",
        strokeColor: "#111111",
        strokeWidth: 4
      }
    });
    const line = pathGraphic("line", "line", {
      style: {
        fillColor: "#ffffff",
        strokeColor: "#111111",
        strokeWidth: 4
      }
    });
    const model = createArtInspectorModel({
      document: documentWithSelectedGraphics([first, second, line]),
      selectedGraphicObjects: [first, second, line],
      requestedPaintTarget: "fill"
    });

    expect(model.values.fillColor).toEqual({ value: null, mixed: true });
    expect(model.values.strokeColor).toEqual({ value: "#111111", mixed: false });
    expect(model.values.strokeWidth).toEqual({ value: null, mixed: true });
    expect(model.skippedObjectIdsByControl.fill).toEqual([{ objectId: "line", reason: "open-stroke" }]);
  });

  it("reports art effect state for visible toolbar controls", () => {
    const plain = rectGraphic("plain");
    const shadow = rectGraphic("shadow", {
      style: {
        effects: [{ kind: "shadow", color: "#52616b" }]
      }
    });
    const stacked = rectGraphic("stacked", {
      style: {
        effects: [{ kind: "shadow" }, { kind: "sketch", seed: 42 }]
      }
    });
    const legacyShadow = rectGraphic("legacy_shadow", {
      style: {
        effect: "shadow"
      }
    });

    expect(createArtInspectorModel({
      document: documentWithSelectedGraphics([plain]),
      selectedGraphicObjects: [plain]
    })).toMatchObject({
      effectKinds: [],
      values: { effect: { value: "none", mixed: false } },
      effectControls: {
        shadow: {
          presentCount: 0,
          presentAll: false,
          color: { value: "#52616b", mixed: false },
          opacity: { value: 0.28, mixed: false },
          size: { value: 0.25, mixed: false }
        }
      }
    });
    const shadowModel = createArtInspectorModel({
      document: documentWithSelectedGraphics([shadow]),
      selectedGraphicObjects: [shadow]
    });
    expect(shadowModel.values.effect).toEqual({ value: "shadow", mixed: false });
    expect(shadowModel.effectKinds).toEqual(["shadow"]);
    expect(shadowModel.effectControls.shadow).toMatchObject({
      presentCount: 1,
      presentAll: true,
      color: { value: "#52616b", mixed: false },
      opacity: { value: 0.28, mixed: false },
      size: { value: 0.25, mixed: false }
    });
    const stackedModel = createArtInspectorModel({
      document: documentWithSelectedGraphics([stacked]),
      selectedGraphicObjects: [stacked]
    });
    expect(stackedModel.values.effect).toEqual({ value: "multiple", mixed: false });
    expect(stackedModel.effectKinds).toEqual(["shadow", "sketch"]);
    expect(stackedModel.effectControls.sketch).toMatchObject({
      presentCount: 1,
      presentAll: true,
      opacity: { value: 1, mixed: false }
    });
    expect(stackedModel.effectControls.sketch.size.value).toBeCloseTo(1.25 / 3);
    expect(createArtInspectorModel({
      document: documentWithSelectedGraphics([legacyShadow]),
      selectedGraphicObjects: [legacyShadow]
    })).toMatchObject({
      effectKinds: ["shadow"],
      values: { effect: { value: "shadow", mixed: false } },
      effectControls: {
        shadow: {
          presentCount: 1,
          presentAll: true,
          color: { value: "#52616b", mixed: false }
        }
      }
    });
    const mixedModel = createArtInspectorModel({
      document: documentWithSelectedGraphics([plain, shadow]),
      selectedGraphicObjects: [plain, shadow]
    });
    expect(mixedModel.values.effect).toEqual({ value: null, mixed: true });
    expect(mixedModel.effectKinds).toEqual(["shadow"]);
    expect(mixedModel.effectControls.shadow).toMatchObject({
      presentCount: 1,
      presentAll: false,
      color: { value: "#52616b", mixed: false }
    });
  });

  it("selects graphics from the current document selection without carrying UI state", () => {
    const line = pathGraphic("line", "line");
    const circle = ellipseGraphic("circle");
    const document = documentWithSelectedGraphics([line, circle], ["circle"]);

    expect(selectedGraphicObjectsForArtInspector(document)).toEqual([circle]);
  });

  it("reads the art parts inside a selected group, once each, and never a molecule in it", () => {
    const line = pathGraphic("line", "line");
    const circle = ellipseGraphic("circle");
    const molecule = moleculeObject("mol_in_group");
    const inner = groupObject("group_inner", ["circle"]);
    const outer = groupObject("group_outer", ["mol_in_group", "line", "group_inner", "group_outer"]);
    const document = documentWithSelectedObjects([molecule, line, circle, inner, outer], ["group_outer", "line"]);

    expect(selectedGraphicObjectsForArtInspector(document)).toEqual([line, circle]);
    expect(selectedVisualObjectsForArtInspector(document)).toEqual([line, circle]);
    const model = createArtInspectorModel({ document, selectedGraphicObjects: [], selectedVisualObjects: selectedVisualObjectsForArtInspector(document) });
    expect(model.selectedGraphicIds).toEqual(["line", "circle"]);
    // The line is selected itself, so it keeps the arrow-end controls; the circle, reached only through the group, has none.
    expect(model.markersSupportedCount).toBe(1);
  });

  it("reads nothing from a group of molecules only, and a molecule selected itself still counts", () => {
    const molecule = moleculeObject("mol_a");
    const group = groupObject("group_a", ["mol_a"]);
    const document = documentWithSelectedObjects([molecule, group], ["group_a"]);
    expect(selectedVisualObjectsForArtInspector(document)).toEqual([]);
    expect(createArtInspectorModel({ document, selectedGraphicObjects: [], selectedVisualObjects: [] }).selectedCount).toBe(0);
    expect(selectedVisualObjectsForArtInspector(documentWithSelectedObjects([molecule, group], ["mol_a"]))).toEqual([molecule]);
  });

  it("models selected molecules as art fill/stroke targets from the Art toolbar", () => {
    const molecule = moleculeObject("mol_effect", {
      style: {
        ...stylePresetToObjectStyle(ChemDraftSyntheticStylePreset),
        source: "chemdraft-native-drawing",
        bondColor: "#263238",
        fillColor: "#1d7f68",
        fillPaint: { kind: "solid", color: "#1d7f68", opacity: 0.4 },
        fillOpacity: 0.4,
        strokeOpacity: 0.72,
        visualEffects: [
          { kind: "glow", color: "#ffee66", opacity: 0.7, blurPx: 9, spreadPx: 2 }
        ]
      }
    });
    const document = documentWithSelectedObjects([molecule]);
    const selectedVisualObjects = selectedVisualObjectsForArtInspector(document);

    expect(selectedGraphicObjectsForArtInspector(document)).toEqual([]);
    expect(selectedVisualObjects).toEqual([molecule]);

    const model = createArtInspectorModel({
      document,
      selectedGraphicObjects: [],
      selectedVisualObjects
    });
    expect(model).toMatchObject({
      selectedCount: 1,
      selectedObjectIds: ["mol_effect"],
      selectedGraphicIds: [],
      supportsFillAny: true,
      supportsStrokeAny: true,
      supportsDashAny: false,
      values: {
        fillColor: { value: "#1d7f68", mixed: false },
        strokeColor: { value: "#263238", mixed: false },
        fillOpacity: { value: 0.4, mixed: false },
        strokeOpacity: { value: 0.72, mixed: false },
        effect: { value: "glow", mixed: false }
      },
      effectKinds: ["glow"],
      effectControls: {
        glow: {
          presentCount: 1,
          presentAll: true,
          color: { value: "#ffee66", mixed: false },
          opacity: { value: 0.7, mixed: false }
        }
      }
    });
    expect(model.effectControls.glow.size.value).toBeCloseTo(0.5);
    expect(model.activeGradient).toMatchObject({
      paintType: null,
      editable: false,
      mixed: false,
      stops: []
    });
  });

  it("projects selected molecule rings into the Art toolbar target model", () => {
    const moleculeInspector: MoleculeInspectorRingsModel = {
      enabled: true,
      selectedCount: 2,
      selectedRing: {
        objectId: "mol_ring",
        kind: "ring",
        ringKey: "bond_001|bond_002",
        atomIds: ["atom_001", "atom_002"],
        bondIds: ["bond_001", "bond_002"]
      },
      selectedRings: [
        {
          objectId: "mol_ring",
          kind: "ring",
          ringKey: "bond_001|bond_002",
          atomIds: ["atom_001", "atom_002"],
          bondIds: ["bond_001", "bond_002"]
        },
        {
          objectId: "mol_ring",
          kind: "ring",
          ringKey: "bond_003|bond_004",
          atomIds: ["atom_003", "atom_004"],
          bondIds: ["bond_003", "bond_004"]
        }
      ],
      effectKinds: ["glow"],
      values: {
        fillPaintType: { value: "solid", mixed: false },
        fillColor: { value: "#1d7f68", mixed: false },
        fillOpacity: { value: 0.42, mixed: false },
        effect: { value: "glow", mixed: false }
      },
      effectControls: {
        shadow: moleculeInspectorEffect("shadow"),
        glow: {
          ...moleculeInspectorEffect("glow"),
          presentCount: 2,
          presentAll: true,
          color: { value: "#ffee66", mixed: false },
          opacity: { value: 0.7, mixed: false },
          size: { value: 0.5, mixed: false }
        },
        sketch: moleculeInspectorEffect("sketch")
      }
    };

    const model = createMoleculeRingArtInspectorModel(moleculeInspector, "stroke");

    expect(model).toMatchObject({
      selectedCount: 2,
      selectedObjectIds: ["mol_ring:bond_001|bond_002", "mol_ring:bond_003|bond_004"],
      selectedGraphicIds: [],
      appearanceTarget: {
        kind: "molecule-rings",
        rings: [
          { objectId: "mol_ring", ringKey: "bond_001|bond_002" },
          { objectId: "mol_ring", ringKey: "bond_003|bond_004" }
        ]
      },
      requestedPaintTarget: "stroke",
      activePaintTarget: "fill",
      supportsFillAny: true,
      supportsStrokeAny: false,
      fillSupportedCount: 2,
      strokeSupportedCount: 0,
      values: {
        fillPaintType: { value: "solid", mixed: false },
        fillColor: { value: "#1d7f68", mixed: false },
        fillOpacity: { value: 0.42, mixed: false },
        effect: { value: "glow", mixed: false }
      },
      effectKinds: ["glow"],
      activeGradient: {
        paintType: null,
        editable: false,
        stops: []
      }
    });
    expect(JSON.parse(JSON.stringify(model))).toEqual(model);
  });
});

function documentWithSelectedGraphics(
  graphics: readonly GraphicObject[],
  selectedIds = graphics.map((graphic) => graphic.id)
): ChemDraftDocument {
  return documentWithSelectedObjects(graphics, selectedIds);
}

function documentWithSelectedObjects(
  objects: readonly DocumentObject[],
  selectedIds = objects.map((object) => object.id)
): ChemDraftDocument {
  const document = createEmptyDocument({
    id: "doc_art_inspector",
    pageId: "page_art_inspector",
    title: "Art Inspector"
  });
  return {
    ...document,
    pages: [{
      ...document.pages[0],
      objects: [...objects]
    }],
    selection: {
      objectIds: [...selectedIds]
    }
  };
}

function pathGraphic(
  id: string,
  artPathKind?: "line" | "arc" | "wavy" | "quadratic" | "polyline" | "bezier" | "freehand",
  overrides: Partial<GraphicObject> = {}
): GraphicObject {
  return {
    ...baseGraphic,
    id,
    graphicKind: "path",
    width: 82,
    height: 46,
    ...overrides,
    style: {
      ...baseGraphic.style,
      ...overrides.style
    },
    data: {
      ...(artPathKind ? { artPathKind } : {}),
      ...overrides.data
    }
  };
}

function ellipseGraphic(id: string, overrides: Partial<GraphicObject> = {}): GraphicObject {
  return {
    ...baseGraphic,
    id,
    graphicKind: "ellipse",
    width: 48,
    height: 48,
    ...overrides,
    style: {
      ...baseGraphic.style,
      ...overrides.style
    },
    data: {
      ...overrides.data
    }
  };
}

function rectGraphic(id: string, overrides: Partial<GraphicObject> = {}): GraphicObject {
  return {
    ...baseGraphic,
    id,
    graphicKind: "rect",
    width: 72,
    height: 40,
    ...overrides,
    style: {
      ...baseGraphic.style,
      ...overrides.style
    },
    data: {
      ...overrides.data
    }
  };
}

function groupObject(id: string, childObjectIds: string[]): GroupObject {
  return { id, type: "group", x: 0, y: 0, width: 10, height: 10, rotation: 0, style: {}, childObjectIds };
}

function moleculeObject(id: string, overrides: Partial<MoleculeObject> = {}): MoleculeObject {
  return {
    id,
    type: "molecule",
    x: 120,
    y: 120,
    width: 120,
    height: 32,
    rotation: 0,
    style: {
      ...stylePresetToObjectStyle(ChemDraftSyntheticStylePreset),
      source: "chemdraft-native-drawing"
    },
    structureFormat: "smiles",
    structure: "CC",
    atoms: [
      { id: "atom_001", element: "C", x: 140, y: 180, formalCharge: 0 },
      { id: "atom_002", element: "C", x: 220, y: 180, formalCharge: 0 }
    ],
    bonds: [
      { id: "bond_001", fromAtomId: "atom_001", toAtomId: "atom_002", order: "single" }
    ],
    chemistry: {
      formula: "C2H6",
      atomCount: 2,
      bondCount: 1,
      totalCharge: 0,
      radicalCount: 0,
      isotopeLabels: [],
      stereochemistry: [],
      warnings: []
    },
    superatoms: [],
    rGroups: [],
    ...overrides
  };
}

function moleculeInspectorEffect(
  kind: "shadow" | "glow" | "sketch"
): MoleculeInspectorRingsModel["effectControls"]["shadow"] {
  return {
    kind,
    presentCount: 0,
    presentAll: false,
    color: { value: "#52616b", mixed: false },
    opacity: { value: 1, mixed: false },
    size: { value: 0.25, mixed: false }
  };
}

describe("arrowhead size reporting", () => {
  function arrow(id: string, overrides: Partial<GraphicObject> = {}): GraphicObject {
    return {
      id,
      type: "graphic",
      x: 100,
      y: 100,
      width: 120,
      height: 24,
      rotation: 0,
      style: { strokeColor: "#111111", strokeWidth: 2 },
      graphicKind: "path",
      data: {
        artPathKind: "line",
        artToolId: "reactionArrow",
        markerEnd: { kind: "filled-arrow", sizePx: 16 }
      },
      ...overrides
    } satisfies GraphicObject;
  }

  function modelFor(objects: readonly GraphicObject[]) {
    return createArtInspectorModel({
      document: createEmptyDocument({ now: "2026-01-01T00:00:00.000Z" }),
      selectedGraphicObjects: objects,
      requestedPaintTarget: "stroke"
    });
  }

  it("reports mixed when one arrow's two heads differ, instead of claiming the end's size", () => {
    // Shift-dragging a head legitimately produces this; reporting 24 as uniform made the toolbar
    // claim a state the arrow was not in, and its size command then rewrote both heads.
    const asymmetric = arrow("art_asymmetric", {
      data: {
        artPathKind: "line",
        artToolId: "resonanceArrow",
        markerStart: { kind: "filled-arrow", sizePx: 12 },
        markerEnd: { kind: "filled-arrow", sizePx: 24 }
      }
    });

    expect(modelFor([asymmetric]).values.markerSizePx).toEqual({ value: null, mixed: true });
    // Symmetric heads still report a real value.
    const symmetric = arrow("art_symmetric", {
      data: {
        artPathKind: "line",
        artToolId: "resonanceArrow",
        markerStart: { kind: "filled-arrow", sizePx: 20 },
        markerEnd: { kind: "filled-arrow", sizePx: 20 }
      }
    });
    expect(modelFor([symmetric]).values.markerSizePx).toEqual({ value: 20, mixed: false });
  });

  it("reports the size an unset head renders at, not a fabricated one", () => {
    // The engine draws a head with no stored `sizePx` at max(2, 10, floor). Substituting 16 here
    // reported a size nothing rendered, and — worse — a selection mixing a stored 16 with an unset
    // head read as a confident uniform 16, the exact state this reporting exists to prevent.
    const unset = arrow("art_unset", {
      style: { strokeColor: "#111111", strokeWidth: 2 },
      data: { artPathKind: "line", artToolId: "reactionArrow", markerEnd: { kind: "filled-arrow" } }
    });
    // strokeWidth 2 -> filled floor 8, so the 10px default wins.
    expect(modelFor([unset]).values.markerSizePx).toEqual({ value: 10, mixed: false });

    // The pair that used to agree at a fabricated 16 now reads honestly as mixed.
    const stored16 = arrow("art_stored", {
      style: { strokeColor: "#111111", strokeWidth: 2 },
      data: { artPathKind: "line", artToolId: "reactionArrow", markerEnd: { kind: "filled-arrow", sizePx: 16 } }
    });
    expect(modelFor([unset, stored16]).values.markerSizePx).toEqual({ value: null, mixed: true });

    // The floor is part of the answer: a thick stroke raises what a small stored size draws at, and
    // the reported value must not sit below the minimum the widget clamps its choices to.
    const flooredByStroke = arrow("art_floored", {
      style: { strokeColor: "#111111", strokeWidth: 6 },
      data: { artPathKind: "line", artToolId: "reactionArrow", markerEnd: { kind: "filled-arrow", sizePx: 4 } }
    });
    const model = modelFor([flooredByStroke]);
    expect(model.values.markerSizePx).toEqual({ value: 24, mixed: false });
    expect(model.values.markerSizePx.value).toBeGreaterThanOrEqual(model.markerRenderedSizeFloorPx ?? 0);
  });

  it("ignores a present-but-none head when reporting size", () => {
    // `{kind: "none"}` is not a rendered head, so its size must not be read as the arrow's.
    const bareTail = arrow("art_bare_tail", {
      data: {
        artPathKind: "line",
        artToolId: "reactionArrow",
        markerStart: { kind: "filled-arrow", sizePx: 24 },
        markerEnd: { kind: "none", sizePx: 8 }
      }
    });

    expect(modelFor([bareTail]).values.markerSizePx).toEqual({ value: 24, mixed: false });
  });

  it("derives the rendered size floor from the thickest arrow and its marker kind", () => {
    // A 6px-stroke filled head cannot render below 24px; a bar head floors at 2.4x instead of 4x.
    const thin = arrow("art_thin", { style: { strokeColor: "#111111", strokeWidth: 1 } });
    const thick = arrow("art_thick", { style: { strokeColor: "#111111", strokeWidth: 6 } });
    expect(modelFor([thin]).markerRenderedSizeFloorPx).toBeCloseTo(4, 6);
    // Mixed selection takes the MAX, not a fallback: the thick arrow constrains the shared control.
    expect(modelFor([thin, thick]).markerRenderedSizeFloorPx).toBeCloseTo(24, 6);

    const bar = arrow("art_bar", {
      style: { strokeColor: "#111111", strokeWidth: 5 },
      data: {
        artPathKind: "line",
        artToolId: "reactionArrow",
        markerEnd: { kind: "bar", sizePx: 16 }
      }
    });
    expect(modelFor([bar]).markerRenderedSizeFloorPx).toBeCloseTo(12, 6);
  });
});

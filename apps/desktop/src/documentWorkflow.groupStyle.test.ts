import { applyPatch, applyPatches, type ChemDraftDocument, type DocumentObject, type GraphicObject, type GroupObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";

import { createArtInspectorModel, selectedGraphicObjectsForArtInspector, selectedVisualObjectsForArtInspector } from "./artInspectorModel";
import {
  applyGraphicObjectColorToSelection, applyGraphicObjectNoneToSelection, applyGraphicObjectStrokeStyleToSelection,
  createNativeArtGraphicObject, createNativeSingleBondMolecule, createPhase4Document, graphicObjectIdsUnderSelection,
  graphicObjectsUnderSelection, groupSelectedDocumentObjects, insertNativeTextObject, selectDocumentObjects,
  selectedGraphicObjectIds, selectedVisualEffectObjectIds
} from "./documentWorkflow";

const pageIdOf = (document: ChemDraftDocument) => document.pages[0]!.id;
const objectsOf = (document: ChemDraftDocument): DocumentObject[] => document.pages[0]!.objects;
const byId = (document: ChemDraftDocument, id: string) => objectsOf(document).find((object) => object.id === id)!;
const graphicOf = (document: ChemDraftDocument, id: string) => byId(document, id) as GraphicObject;

interface Scene {
  document: ChemDraftDocument;
  moleculeId: string;
  arrowId: string;
  rectId: string;
  groupId: string;
}

/** A molecule, an arrow and a rectangle, grouped; the group is selected. */
function groupScene(): Scene {
  let document = createPhase4Document("Group style");
  const molecule = createNativeSingleBondMolecule(document, { x: 100, y: 100 });
  const arrow = createNativeArtGraphicObject(document, { x: 300, y: 120 }, "tool.art.reactionArrow")!;
  const rect = createNativeArtGraphicObject(document, { x: 500, y: 140 }, "tool.art.rect")!;
  document = applyPatches(document, [molecule, arrow, rect].map((object) => ({ op: "addObject" as const, pageId: pageIdOf(document), object })));
  document = selectDocumentObjects(document, pageIdOf(document), [molecule.id, arrow.id, rect.id]);
  document = groupSelectedDocumentObjects(document);
  const group = objectsOf(document).find((object): object is GroupObject => object.type === "group")!;
  expect(document.selection.objectIds).toEqual([group.id]);
  return { document, moleculeId: molecule.id, arrowId: arrow.id, rectId: rect.id, groupId: group.id };
}

// Sets the selection exactly, without promoting a grouped part to its group, as a file or a plugin may.
const select = (document: ChemDraftDocument, ids: string[]) =>
  applyPatch(document, { op: "setSelection", pageId: pageIdOf(document), objectIds: ids });

/** The four toolbar controls, applied to the targets the window's style commands use. */
function styleControls(document: ChemDraftDocument, ids: readonly string[]): ChemDraftDocument {
  let next = applyGraphicObjectColorToSelection(document, "stroke", "#aa0000", ids);
  next = applyGraphicObjectColorToSelection(next, "fill", "#00aa00", ids);
  next = applyGraphicObjectStrokeStyleToSelection(next, { strokeWidth: 3.5 }, ids);
  return applyGraphicObjectStrokeStyleToSelection(next, { strokeDasharray: "4 3" }, ids);
}

/** Everything about an object except its style. */
const withoutStyle = (object: DocumentObject) => ({ ...object, style: undefined });

describe("graphic objects under the selection", () => {
  it("lists the art parts of a selected group, never the molecule or text", () => {
    const { document, arrowId, rectId } = groupScene();
    expect(graphicObjectIdsUnderSelection(document)).toEqual([arrowId, rectId]);
    expect(selectedGraphicObjectIds(document)).toEqual([]);
    expect(graphicObjectsUnderSelection(document).map((object) => object.id)).toEqual([arrowId, rectId]);
    expect(selectedGraphicObjectsForArtInspector(document).map((object) => object.id)).toEqual([arrowId, rectId]);
  });

  it("counts an object selected both directly and through its group once", () => {
    const { document, arrowId, rectId, groupId } = groupScene();
    expect(graphicObjectIdsUnderSelection(select(document, [arrowId, groupId]))).toEqual([arrowId, rectId]);
  });

  it("reaches a group inside a group at any depth", () => {
    const { document, arrowId, rectId, groupId } = groupScene();
    const outerRect = createNativeArtGraphicObject(document, { x: 700, y: 140 }, "tool.art.ellipse")!;
    let nested = applyPatch(document, { op: "addObject", pageId: pageIdOf(document), object: { ...outerRect, id: "outer_art_1" } });
    nested = select(nested, [groupId, "outer_art_1"]);
    nested = groupSelectedDocumentObjects(nested);
    const outer = objectsOf(nested).find((object): object is GroupObject => object.type === "group" && object.id !== groupId)!;
    expect(nested.selection.objectIds).toEqual([outer.id]);
    expect(graphicObjectIdsUnderSelection(nested).sort()).toEqual([arrowId, rectId, "outer_art_1"].sort());
    // A group whose child list names the outer group again (a damaged file) is entered once.
    const damaged = {
      ...nested,
      pages: [{ ...nested.pages[0]!, objects: objectsOf(nested).map((object) =>
        object.id === groupId ? { ...object, childObjectIds: [...(object as GroupObject).childObjectIds, outer.id, groupId] } : object) }]
    } as ChemDraftDocument;
    expect(graphicObjectIdsUnderSelection(damaged).sort()).toEqual([arrowId, rectId, "outer_art_1"].sort());
  });

  it("lists nothing for a group of molecules and text only", () => {
    let document = createPhase4Document("No art");
    const molecule = createNativeSingleBondMolecule(document, { x: 100, y: 100 });
    document = applyPatch(document, { op: "addObject", pageId: pageIdOf(document), object: molecule });
    document = insertNativeTextObject(document, { x: 300, y: 100 }, "label");
    const text = objectsOf(document).find((object) => object.type === "text")!;
    document = groupSelectedDocumentObjects(select(document, [molecule.id, text.id]));
    expect(objectsOf(document).some((object) => object.type === "group")).toBe(true);
    expect(graphicObjectIdsUnderSelection(document)).toEqual([]);
    expect(selectedVisualObjectsForArtInspector(document)).toEqual([]);
    expect(selectedVisualEffectObjectIds(document)).toEqual([]);
    expect(createArtInspectorModel({ document, selectedGraphicObjects: [], selectedVisualObjects: selectedVisualObjectsForArtInspector(document) }).selectedCount).toBe(0);
  });

  it("keeps a molecule selected directly as a style target, and leaves a molecule in a group out", () => {
    const { document, moleculeId, arrowId, groupId } = groupScene();
    expect(selectedVisualObjectsForArtInspector(select(document, [moleculeId])).map((object) => object.id)).toEqual([moleculeId]);
    expect(selectedVisualObjectsForArtInspector(document).map((object) => object.id)).toEqual([arrowId, ...graphicObjectIdsUnderSelection(document).slice(1)]);
    expect(selectedVisualEffectObjectIds(document)).toEqual(graphicObjectIdsUnderSelection(document));
    expect(selectedVisualEffectObjectIds(select(document, [moleculeId, groupId]))).toContain(moleculeId);
  });
});

describe("the four style controls on a selected group", () => {
  it("style the art parts exactly as when each part is selected one by one", () => {
    const { document, moleculeId, arrowId, rectId, groupId } = groupScene();
    const viaGroup = styleControls(document, graphicObjectIdsUnderSelection(document));

    let oneByOne = document;
    for (const id of [arrowId, rectId]) {
      const alone = select(oneByOne, [id]);
      oneByOne = styleControls(alone, selectedGraphicObjectIds(alone));
    }
    for (const id of [arrowId, rectId]) {
      expect(graphicOf(viaGroup, id).style).toEqual(graphicOf(oneByOne, id).style);
    }
    expect(graphicOf(viaGroup, rectId).style).toMatchObject({ strokeColor: "#aa0000", fillColor: "#00aa00", strokeWidth: 3.5, strokeDasharray: "4 3" });
    // An arrow gets no fill from the group when it gets none on its own.
    const arrowAlone = styleControls(select(document, [arrowId]), [arrowId]);
    expect(graphicOf(viaGroup, arrowId).style.fillColor).toBe(graphicOf(arrowAlone, arrowId).style.fillColor);
    expect(graphicOf(viaGroup, arrowId).style.fillColor).not.toBe("#00aa00");

    // Nothing but the art parts' style changed: the molecule, the group, positions, sizes and order.
    expect(byId(viaGroup, moleculeId)).toEqual(byId(document, moleculeId));
    expect(byId(viaGroup, groupId)).toEqual(byId(document, groupId));
    expect(objectsOf(viaGroup).map(withoutStyle)).toEqual(objectsOf(document).map(withoutStyle));
    expect(viaGroup.selection).toEqual(document.selection);
  });

  it("do nothing for the Fill of an open line, and clear fills as they do on the parts", () => {
    const { document, arrowId, rectId } = groupScene();
    const cleared = applyGraphicObjectNoneToSelection(document, "fill", graphicObjectIdsUnderSelection(document));
    const alone = applyGraphicObjectNoneToSelection(select(document, [arrowId, rectId]), "fill", selectedGraphicObjectIds(select(document, [arrowId, rectId])));
    expect(graphicOf(cleared, arrowId).style).toEqual(graphicOf(alone, arrowId).style);
    expect(graphicOf(cleared, rectId).style).toEqual(graphicOf(alone, rectId).style);
  });
});

describe("the values the toolbar shows for a selected group", () => {
  const modelOf = (document: ChemDraftDocument) => createArtInspectorModel({
    document, selectedGraphicObjects: [], selectedVisualObjects: selectedVisualObjectsForArtInspector(document)
  });

  it("show the common value when the art parts agree", () => {
    const { document, arrowId, rectId } = groupScene();
    const styled = styleControls(document, [arrowId, rectId]);
    const model = modelOf(styled);
    expect(model.selectedCount).toBe(2);
    expect(model.selectedGraphicIds).toEqual([arrowId, rectId]);
    expect(model.values.strokeColor).toEqual({ value: "#aa0000", mixed: false });
    expect(model.values.strokeWidth).toEqual({ value: 3.5, mixed: false });
    expect(model.values.dash).toEqual({ value: "4 3", mixed: false });
    expect(model.supportsStrokeAny).toBe(true);
    expect(model.supportsDashAny).toBe(true);
  });

  it("show the mixed state when they do not, and match the parts selected one by one", () => {
    const { document, arrowId, rectId } = groupScene();
    const mixed = applyGraphicObjectStrokeStyleToSelection(document, { strokeWidth: 5 }, [rectId]);
    const model = modelOf(mixed);
    expect(model.values.strokeWidth.mixed).toBe(true);
    const both = createArtInspectorModel({
      document: select(mixed, [arrowId, rectId]), selectedGraphicObjects: [],
      selectedVisualObjects: selectedVisualObjectsForArtInspector(select(mixed, [arrowId, rectId]))
    });
    // Arrow ends stay with directly selected objects, so only the style controls are compared.
    const styleOnly = (values: typeof model.values) => ({
      fillColor: values.fillColor, strokeColor: values.strokeColor, fillPaintType: values.fillPaintType,
      strokePaintType: values.strokePaintType, strokeWidth: values.strokeWidth, dash: values.dash
    });
    expect(styleOnly(model.values)).toEqual(styleOnly(both.values));
    expect(model.supportsFillAny).toBe(both.supportsFillAny);
    expect(model.supportsStrokeAny).toBe(both.supportsStrokeAny);
  });

  it("offer no arrow-end control for a part reached only through the group", () => {
    const { document, arrowId } = groupScene();
    const model = modelOf(document);
    expect(model.supportsMarkersAny).toBe(false);
    expect(model.arrowToolIds).toEqual([]);
    expect(modelOf(select(document, [arrowId])).supportsMarkersAny).toBe(true);
  });
});

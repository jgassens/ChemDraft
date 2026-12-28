import { describe, expect, it } from "vitest";
import { applyPatches, type ChemDraftDocument, type GraphicObject } from "@chemdraft/chem-core";
import { planNativeArtVisual } from "@chemdraft/art-engine";

import {
  applyGraphicObjectColorToSelection,
  applyGraphicObjectEyedropperToSelection,
  applyGraphicObjectPaintTypeToSelection,
  applyObjectColorToDocumentObjects,
  createPhase4Document,
  graphicObjectIdsUnderSelection,
  groupSelectedDocumentObjects,
  insertNativeArtGraphicObject,
  type GraphicStylePaintTarget
} from "./documentWorkflow";

function graphicById(document: ChemDraftDocument, objectId: string): GraphicObject {
  const graphic = document.pages
    .flatMap((page) => page.objects)
    .find((object): object is GraphicObject => object.id === objectId && object.type === "graphic");
  if (!graphic) {
    throw new Error(`Expected graphic "${objectId}".`);
  }
  return graphic;
}

function selectGraphic(document: ChemDraftDocument, objectId: string): ChemDraftDocument {
  return applyPatches(document, [{
    op: "setSelection",
    pageId: document.pages[0]!.id,
    objectIds: [objectId]
  }]);
}

function rectangleWithStyle(
  name: string,
  style: Partial<GraphicObject["style"]>
): { document: ChemDraftDocument; objectId: string } {
  const inserted = insertNativeArtGraphicObject(
    createPhase4Document(name),
    { x: 220, y: 180 },
    "tool.art.rect"
  );
  const objectId = inserted.selection.objectIds[0]!;
  const document = applyPatches(inserted, [{
    op: "updateObject",
    objectId,
    changes: { style: { ...graphicById(inserted, objectId).style, ...style } }
  }]);
  return { document, objectId };
}

function renderedSolidOpacity(object: GraphicObject, target: GraphicStylePaintTarget): number | undefined {
  const paint = planNativeArtVisual(object)[target].paint;
  if (paint.kind !== "solid") {
    throw new Error(`Expected a solid ${target} paint.`);
  }
  return paint.opacity;
}

describe("art object style commands", () => {
  it("keeps an arrow's own ends and curve when eyedropping a rectangle's stroke", () => {
    const withArrow = insertNativeArtGraphicObject(
      createPhase4Document("Rectangle Stroke Eyedropper"),
      { x: 220, y: 180 },
      "tool.art.arrow"
    );
    const arrowId = withArrow.selection.objectIds[0]!;
    const arrowData = graphicById(withArrow, arrowId).data;
    expect(arrowData.markerEnd).toBeDefined();

    const withRectangle = insertNativeArtGraphicObject(withArrow, { x: 360, y: 180 }, "tool.art.rect");
    const rectangleId = withRectangle.selection.objectIds[0]!;
    const selected = applyPatches(withRectangle, [
      {
        op: "updateObject",
        objectId: rectangleId,
        changes: {
          style: {
            ...graphicById(withRectangle, rectangleId).style,
            strokeColor: "#6046a8",
            strokeWidth: 7,
            strokeDasharray: "8 6"
          }
        }
      },
      { op: "setSelection", pageId: withRectangle.pages[0]!.id, objectIds: [arrowId] }
    ]);

    const result = applyGraphicObjectEyedropperToSelection(selected, rectangleId, "stroke");
    const arrow = graphicById(result, arrowId);
    expect(arrow.style).toMatchObject({
      strokeColor: "#6046a8",
      strokeWidth: 7,
      strokeDasharray: "8 6"
    });
    expect(arrow.data).toEqual(arrowData);
  });

  describe("eyedropper arrowheads between open lines of either kind", () => {
    const strokeStyle = { strokeColor: "#6046a8", strokeWidth: 7 };

    /** An arrow ("path") and a bare line, both made "line" or "path" kind as asked. The "line" kind
     *  is what older files and imported table rules store. */
    function twoLines(
      sourceKind: "line" | "path",
      targetKind: "line" | "path",
      sourceHasHeads: boolean
    ): { document: ChemDraftDocument; sourceId: string; targetId: string } {
      let document = insertNativeArtGraphicObject(
        createPhase4Document("Line Eyedropper"),
        { x: 220, y: 180 },
        sourceHasHeads ? "tool.art.arrow" : "tool.art.line"
      );
      const sourceId = document.selection.objectIds[0]!;
      document = insertNativeArtGraphicObject(document, { x: 220, y: 320 }, "tool.art.line");
      const targetId = document.selection.objectIds[0]!;
      const withHeads = insertNativeArtGraphicObject(
        createPhase4Document("Heads"),
        { x: 0, y: 0 },
        "tool.art.arrow"
      );
      const targetData = graphicById(withHeads, withHeads.selection.objectIds[0]!).data;
      const retarget = (objectId: string, kind: "line" | "path", data: GraphicObject["data"]): ChemDraftDocument => {
        const object = graphicById(document, objectId);
        return applyPatches(document, [{
          op: "updateObject",
          objectId,
          changes: {
            graphicKind: kind,
            data: kind === "line"
              ? { ...data, lineStart: { x: object.x, y: object.y }, lineEnd: { x: object.x + 120, y: object.y } }
              : data,
            style: { ...object.style, ...(objectId === sourceId ? strokeStyle : {}) }
          }
        }]);
      };
      document = retarget(sourceId, sourceKind, graphicById(document, sourceId).data);
      // The target starts with its own heads, so a copy from a headless source must visibly remove them.
      document = retarget(targetId, targetKind, {
        ...graphicById(document, targetId).data,
        markerStart: targetData.markerEnd,
        markerEnd: targetData.markerEnd
      });
      return { document, sourceId, targetId };
    }

    function copy(
      document: ChemDraftDocument,
      sourceId: string,
      targetId: string,
      fullAppearance: boolean
    ): GraphicObject {
      const selected = selectGraphic(document, targetId);
      return graphicById(
        applyGraphicObjectEyedropperToSelection(selected, sourceId, "stroke", { fullAppearance }),
        targetId
      );
    }

    const kinds = [["line", "line"], ["line", "path"], ["path", "line"]] as const;
    for (const [sourceKind, targetKind] of kinds) {
      for (const fullAppearance of [false, true]) {
        const mode = fullAppearance ? "full appearance" : "stroke";

        it(`copies arrowheads from a ${sourceKind} to a ${targetKind} (${mode})`, () => {
          const { document, sourceId, targetId } = twoLines(sourceKind, targetKind, true);
          const source = graphicById(document, sourceId);
          expect(source.graphicKind).toBe(sourceKind);
          expect(graphicById(document, targetId).graphicKind).toBe(targetKind);
          const target = copy(document, sourceId, targetId, fullAppearance);
          expect(target.style).toMatchObject(strokeStyle);
          expect(target.data.markerStart).toEqual(source.data.markerStart);
          expect(target.data.markerEnd).toEqual(source.data.markerEnd);
          expect(target.data.markerEnd).toBeDefined();
        });

        it(`removes the target's arrowheads when a ${sourceKind} source has none (${mode}, target ${targetKind})`, () => {
          const { document, sourceId, targetId } = twoLines(sourceKind, targetKind, false);
          expect(graphicById(document, targetId).data.markerEnd).toBeDefined();
          const target = copy(document, sourceId, targetId, fullAppearance);
          expect(target.data.markerStart).toBeUndefined();
          expect(target.data.markerEnd).toBeUndefined();
        });
      }
    }

    it("keeps a line's arrowheads when the source is a closed shape (line target)", () => {
      const { document, targetId } = twoLines("path", "line", true);
      const withRectangle = insertNativeArtGraphicObject(document, { x: 400, y: 180 }, "tool.art.rect");
      const rectangleId = withRectangle.selection.objectIds[0]!;
      const before = graphicById(withRectangle, targetId).data;
      for (const fullAppearance of [false, true]) {
        expect(copy(withRectangle, rectangleId, targetId, fullAppearance).data).toEqual(before);
      }
    });
  });

  it("does not copy markers to or from the open retrosynthesis path", () => {
    const withReaction = insertNativeArtGraphicObject(
      createPhase4Document("Reaction Retro Eyedropper"),
      { x: 220, y: 180 },
      "tool.art.reactionArrow"
    );
    const reactionId = withReaction.selection.objectIds[0]!;
    const reactionData = graphicById(withReaction, reactionId).data;
    const withRetro = insertNativeArtGraphicObject(withReaction, { x: 420, y: 180 }, "tool.art.retroArrow");
    const retroId = withRetro.selection.objectIds[0]!;
    const retroData = graphicById(withRetro, retroId).data;
    expect(reactionData.markerEnd).toBeDefined();
    expect(retroData.markerEnd).toBeUndefined();
    expect(planNativeArtVisual(graphicById(withRetro, retroId)).capabilities.isOpenStroke).toBe(true);

    const reactionTarget = applyGraphicObjectEyedropperToSelection(
      selectGraphic(withRetro, reactionId),
      retroId,
      "stroke"
    );
    expect(graphicById(reactionTarget, reactionId).data).toEqual(reactionData);

    const retroTarget = applyGraphicObjectEyedropperToSelection(
      selectGraphic(withRetro, retroId),
      reactionId,
      "stroke"
    );
    expect(graphicById(retroTarget, retroId).data).toEqual(retroData);
  });

  it("does not apply fill opacity twice when a color change creates the fill paint", () => {
    const inserted = insertNativeArtGraphicObject(
      createPhase4Document("Fill Opacity Color"),
      { x: 220, y: 180 },
      "tool.art.rect"
    );
    const objectId = inserted.selection.objectIds[0]!;
    const withoutFillPaint = applyPatches(inserted, [{
      op: "updateObject",
      objectId,
      changes: {
        style: {
          ...graphicById(inserted, objectId).style,
          fillColor: "#1d7f68",
          fillOpacity: 0.35,
          fillMode: "solid",
          fillPaint: undefined
        }
      }
    }]);
    expect(planNativeArtVisual(graphicById(withoutFillPaint, objectId)).fill.paint).toMatchObject({
      kind: "solid",
      opacity: 0.35
    });

    const result = applyGraphicObjectColorToSelection(withoutFillPaint, "fill", "#cc0000");
    const graphic = graphicById(result, objectId);
    expect(graphic.style.fillOpacity).toBe(0.35);
    expect(graphic.style.fillPaint).toEqual({ kind: "solid", color: "#cc0000", opacity: 1 });
    expect(planNativeArtVisual(graphic).fill.paint).toMatchObject({ kind: "solid", opacity: 0.35 });
  });

  it("does not outline a grouped rectangle whose only fill style is its stored paint", () => {
    const { document: withRectangle, objectId: rectangleId } = rectangleWithStyle("Saved Fill Paint Group", {
      fillColor: undefined,
      fillMode: undefined,
      fillPaint: { kind: "solid", color: "#1d7f68", opacity: 0.5 },
      strokeColor: "none",
      strokePaint: { kind: "none" }
    });
    const withLine = insertNativeArtGraphicObject(withRectangle, { x: 420, y: 180 }, "tool.art.line");
    const lineId = withLine.selection.objectIds[0]!;
    const selected = applyPatches(withLine, [{
      op: "setSelection",
      pageId: withLine.pages[0]!.id,
      objectIds: [rectangleId, lineId]
    }]);
    const grouped = groupSelectedDocumentObjects(selected);
    const rectangleBefore = graphicById(grouped, rectangleId);

    const result = applyGraphicObjectColorToSelection(
      grouped,
      "stroke",
      "#aa0000",
      graphicObjectIdsUnderSelection(grouped)
    );
    expect(graphicById(result, rectangleId)).toEqual(rectangleBefore);
    expect(graphicById(result, lineId).style.strokeColor).toBe("#aa0000");
  });

  it("does not fill an explicitly unfilled shadowed rectangle during document recolour", () => {
    const { document, objectId } = rectangleWithStyle("Shadowed None Fill Document Colour", {
      fillColor: "none",
      fillPaint: undefined,
      effect: "shadow"
    });

    const result = applyObjectColorToDocumentObjects(document, "#aa0000");
    expect(graphicById(result, objectId).style).toMatchObject({
      color: "#aa0000",
      strokeColor: "#aa0000",
      fillColor: "none"
    });
    expect(graphicById(result, objectId).style.fillPaint).toBeUndefined();
  });

  it("outlines a grouped shadowed rectangle whose stored fill paint is none", () => {
    const { document: withRectangle, objectId: rectangleId } = rectangleWithStyle("Shadowed None Paint Group", {
      fillColor: "#1d7f68",
      fillPaint: { kind: "none" },
      strokeColor: "none",
      strokePaint: { kind: "none" },
      effect: "shadow"
    });
    const withLine = insertNativeArtGraphicObject(withRectangle, { x: 420, y: 180 }, "tool.art.line");
    const lineId = withLine.selection.objectIds[0]!;
    const selected = applyPatches(withLine, [{
      op: "setSelection",
      pageId: withLine.pages[0]!.id,
      objectIds: [rectangleId, lineId]
    }]);
    const grouped = groupSelectedDocumentObjects(selected);

    const result = applyGraphicObjectColorToSelection(
      grouped,
      "stroke",
      "#aa0000",
      graphicObjectIdsUnderSelection(grouped)
    );
    expect(graphicById(result, rectangleId).style).toMatchObject({
      strokeColor: "#aa0000",
      strokePaint: { kind: "solid", color: "#aa0000" }
    });
    expect(graphicById(result, lineId).style.strokeColor).toBe("#aa0000");
  });

  it("recolours a gloss rectangle that has no fill colour", () => {
    const { document, objectId } = rectangleWithStyle("Colourless Gloss Document Colour", {
      fillColor: undefined,
      fillMode: "gloss",
      fillPaint: undefined
    });
    expect(planNativeArtVisual(graphicById(document, objectId)).glossGradient).toBeDefined();

    const result = applyObjectColorToDocumentObjects(document, "#aa0000");
    expect(graphicById(result, objectId).style.fillColor).toBe("#aa0000");
  });

  it.each(["fill", "stroke"] as const)(
    "keeps legacy and stored-paint %s opacity unchanged through colour and solid-paint commands",
    (target) => {
      const opacityKey = target === "fill" ? "fillOpacity" : "strokeOpacity";
      const paintKey = target === "fill" ? "fillPaint" : "strokePaint";
      const colorKey = target === "fill" ? "fillColor" : "strokeColor";
      const sources = [
        {
          name: "legacy opacity",
          style: {
            [colorKey]: "#1d7f68",
            [opacityKey]: 0.5,
            [paintKey]: undefined
          },
          expectedPaintOpacity: 1,
          expectedRenderedOpacity: 0.5
        },
        {
          name: "stored paint opacity",
          style: {
            [colorKey]: "#1d7f68",
            [opacityKey]: 0.5,
            [paintKey]: { kind: "solid" as const, color: "#1d7f68", opacity: 0.4 }
          },
          expectedPaintOpacity: 0.4,
          expectedRenderedOpacity: 0.2
        }
      ];

      for (const source of sources) {
        const { document, objectId } = rectangleWithStyle(`${target} ${source.name}`, source.style);
        expect(renderedSolidOpacity(graphicById(document, objectId), target)).toBeCloseTo(source.expectedRenderedOpacity, 10);

        const recolored = applyGraphicObjectColorToSelection(document, target, "#cc0000");
        const recoloredGraphic = graphicById(recolored, objectId);
        expect(renderedSolidOpacity(recoloredGraphic, target), `${source.name} colour`).toBeCloseTo(source.expectedRenderedOpacity, 10);
        expect(recoloredGraphic.style[paintKey], `${source.name} colour paint`).toMatchObject({
          kind: "solid",
          color: "#cc0000",
          opacity: source.expectedPaintOpacity
        });

        const solid = applyGraphicObjectPaintTypeToSelection(document, target, "solid");
        const solidGraphic = graphicById(solid, objectId);
        expect(renderedSolidOpacity(solidGraphic, target), `${source.name} solid`).toBeCloseTo(source.expectedRenderedOpacity, 10);
        expect(solidGraphic.style[paintKey], `${source.name} solid paint`).toMatchObject({
          kind: "solid",
          opacity: source.expectedPaintOpacity
        });

        if (target === "fill") {
          const glossed = applyGraphicObjectPaintTypeToSelection(document, target, "gloss");
          const glossedGraphic = graphicById(glossed, objectId);
          expect(renderedSolidOpacity(glossedGraphic, target), `${source.name} gloss`).toBeCloseTo(source.expectedRenderedOpacity, 10);
          expect(glossedGraphic.style.fillPaint, `${source.name} gloss paint`).toMatchObject({
            kind: "solid",
            opacity: source.expectedPaintOpacity
          });
        }
      }
    }
  );
});

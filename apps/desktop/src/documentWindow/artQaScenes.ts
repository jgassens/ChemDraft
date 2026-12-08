import { type ChemDraftDocument, type DocumentPatch, type GraphicObject, applyPatches } from "@chemdraft/chem-core";

export type ArtTransformQaDraft = {
  rotationDegrees: string;
  tiltXDegrees: string;
  tiltYDegrees: string;
};

export const ART_TRANSFORM_QA_OBJECT_IDS = ["art_qa_rect", "art_qa_ellipse"] as const;
export const ART_STYLE_QA_OBJECT_IDS = ["art_style_qa_rect", "art_style_qa_ellipse", "art_style_qa_line", "art_style_qa_arc"] as const;

export function artTransformQaSceneDocument(document: ChemDraftDocument, draft: ArtTransformQaDraft): ChemDraftDocument {
  const page = document.pages[0];
  if (!page) {
    return document;
  }

  const rotationDegrees = artTransformQaDegrees(draft.rotationDegrees, 28);
  const tiltXDegrees = artTransformQaDegrees(draft.tiltXDegrees, 35);
  const tiltYDegrees = artTransformQaDegrees(draft.tiltYDegrees, -20);
  const objects = [
    artTransformQaObject({
      id: ART_TRANSFORM_QA_OBJECT_IDS[0],
      kind: "rect",
      x: Math.min(page.width - 112, Math.max(page.margin.left + 238, 190)),
      y: Math.min(page.height - 120, Math.max(page.margin.top + 520, 430)),
      width: 96,
      height: 56,
      rotationDegrees,
      tiltXDegrees,
      tiltYDegrees
    }),
    artTransformQaObject({
      id: ART_TRANSFORM_QA_OBJECT_IDS[1],
      kind: "ellipse",
      x: Math.min(page.width - 92, Math.max(page.margin.left + 100, 120)),
      y: Math.min(page.height - 120, Math.max(page.margin.top + 515, 430)),
      width: 72,
      height: 72,
      rotationDegrees,
      tiltXDegrees,
      tiltYDegrees
    })
  ];
  const patches: DocumentPatch[] = objects.flatMap((object): DocumentPatch[] => {
    const existing = page.objects.find((candidate) => candidate.id === object.id);
    if (!existing) {
      return [{ op: "addObject", pageId: page.id, object }];
    }
    if (existing.type !== "graphic") {
      return [
        { op: "removeObject", objectId: object.id },
        { op: "addObject", pageId: page.id, object }
      ];
    }
    return [{ op: "updateObject", objectId: object.id, changes: object }];
  });

  return applyPatches(
    document,
    [
      ...patches,
      { op: "setSelection", pageId: page.id, objectIds: [ART_TRANSFORM_QA_OBJECT_IDS[0]] }
    ]
  );
}

export function artTransformQaSelectionDocument(document: ChemDraftDocument, draft: ArtTransformQaDraft): ChemDraftDocument {
  const page = document.pages.find((candidate) => candidate.id === document.selection.pageId) ?? document.pages[0];
  if (!page) {
    return document;
  }

  const selectedGraphics = page.objects.filter((object): object is GraphicObject =>
    object.type === "graphic" && document.selection.objectIds.includes(object.id)
  );
  if (selectedGraphics.length === 0) {
    return document;
  }

  return applyPatches(
    document,
    selectedGraphics.map((object) => {
      const currentTiltX = typeof object.style.tiltXDegrees === "number" ? object.style.tiltXDegrees : 0;
      const currentTiltY = typeof object.style.tiltYDegrees === "number" ? object.style.tiltYDegrees : 0;
      return {
        op: "updateObject",
        objectId: object.id,
        changes: {
          rotation: artTransformQaDegrees(draft.rotationDegrees, object.rotation),
          style: {
            ...object.style,
            tiltXDegrees: artTransformQaDegrees(draft.tiltXDegrees, currentTiltX),
            tiltYDegrees: artTransformQaDegrees(draft.tiltYDegrees, currentTiltY)
          }
        }
      };
    })
  );
}

export function artStyleQaSceneDocument(document: ChemDraftDocument): ChemDraftDocument {
  const page = document.pages[0];
  if (!page) {
    return document;
  }

  const baseX = Math.min(page.width - 360, Math.max(page.margin.left + 145, 135));
  const baseY = Math.min(page.height - 250, Math.max(page.margin.top + 820, 560));
  const objects = [
    artStyleQaObject({
      id: ART_STYLE_QA_OBJECT_IDS[0],
      kind: "rect",
      x: baseX,
      y: baseY,
      width: 84,
      height: 48,
      fillColor: "#f8faf9",
      strokeColor: "#1d7f68",
      strokeWidth: 2,
      data: { cornerRadiusPx: 8, artToolId: "qa-style-rounded-rect" }
    }),
    artStyleQaObject({
      id: ART_STYLE_QA_OBJECT_IDS[1],
      kind: "ellipse",
      x: baseX + 120,
      y: baseY - 6,
      width: 58,
      height: 58,
      fillColor: "#1648ff",
      strokeColor: "#111111",
      strokeWidth: 2,
      data: { artToolId: "qa-style-ellipse" }
    }),
    artStyleQaObject({
      id: ART_STYLE_QA_OBJECT_IDS[2],
      kind: "line",
      x: baseX + 215,
      y: baseY + 12,
      width: 92,
      height: 30,
      fillColor: "none",
      strokeColor: "#b3261e",
      strokeWidth: 3,
      data: {
        lineStart: { x: baseX + 215, y: baseY + 42 },
        lineEnd: { x: baseX + 307, y: baseY + 12 },
        artToolId: "qa-style-line"
      }
    }),
    artStyleQaObject({
      id: ART_STYLE_QA_OBJECT_IDS[3],
      kind: "path",
      x: baseX + 90,
      y: baseY + 95,
      width: 64,
      height: 64,
      fillColor: "none",
      strokeColor: "#111111",
      strokeWidth: 3,
      data: {
        artPathKind: "arc",
        arcStartRadians: Math.PI * 0.15,
        arcSweepRadians: Math.PI * 1.45,
        artToolId: "qa-style-arc"
      }
    })
  ];
  const patches: DocumentPatch[] = objects.flatMap((object): DocumentPatch[] => {
    const existing = page.objects.find((candidate) => candidate.id === object.id);
    if (!existing) {
      return [{ op: "addObject", pageId: page.id, object }];
    }
    if (existing.type !== "graphic") {
      return [
        { op: "removeObject", objectId: object.id },
        { op: "addObject", pageId: page.id, object }
      ];
    }
    return [{ op: "updateObject", objectId: object.id, changes: object }];
  });

  return applyPatches(document, [
    ...patches,
    { op: "setSelection", pageId: page.id, objectIds: [ART_STYLE_QA_OBJECT_IDS[0]] }
  ]);
}

export function artStyleQaStressDocument(document: ChemDraftDocument, runCount: number): ChemDraftDocument {
  const seededDocument = artStyleQaSceneDocument(document);
  const page = seededDocument.pages[0];
  if (!page) {
    return seededDocument;
  }

  const fillColors = ["#1d7f68", "#1648ff", "#b3261e", "#6cb155", "#f8faf9"];
  const strokeColors = ["#111111", "#1d7f68", "#b3261e", "#1648ff", "#4b5563"];
  const strokeWidths = [1, 1.5, 2, 3, 5];
  const strokeDasharrays: Array<string | undefined> = [undefined, "8 6", "14 7", "0 6", "8 5 0 5"];
  const strokeLineCaps: Array<NonNullable<GraphicObject["style"]["strokeLineCap"]>> = ["butt", "round", "square"];
  const strokeLineJoins: Array<NonNullable<GraphicObject["style"]["strokeLineJoin"]>> = ["miter", "round", "bevel"];
  const patches = ART_STYLE_QA_OBJECT_IDS.flatMap((objectId, index): DocumentPatch[] => {
    const object = page.objects.find((candidate): candidate is GraphicObject =>
      candidate.id === objectId && candidate.type === "graphic"
    );
    if (!object) {
      return [];
    }

    const step = runCount + index;
    const fillColor = object.graphicKind === "line" ||
      object.data.artPathKind === "arc" ||
      object.data.artPathKind === "quadratic" ||
      object.data.artPathKind === "wavy"
      ? "none"
      : fillColors[step % fillColors.length];
    const strokeColor = strokeColors[(step * 2) % strokeColors.length];
    const fillOpacity = Number((0.35 + (step % 5) * 0.13).toFixed(2));
    const strokeOpacity = Number((0.42 + (step % 4) * 0.15).toFixed(2));
    return [{
      op: "updateObject",
      objectId,
      changes: {
        style: {
          ...object.style,
          opacity: Number((0.68 + (step % 3) * 0.12).toFixed(2)),
          fillColor,
          strokeColor,
          fillOpacity,
          strokeOpacity,
          fillPaint: fillColor === "none"
            ? { kind: "none" }
            : { kind: "solid", color: fillColor, opacity: fillOpacity },
          strokePaint: { kind: "solid", color: strokeColor, opacity: strokeOpacity },
          strokeWidth: strokeWidths[step % strokeWidths.length],
          strokeDasharray: strokeDasharrays[step % strokeDasharrays.length],
          strokeLineCap: strokeLineCaps[step % strokeLineCaps.length],
          strokeLineJoin: strokeLineJoins[(step + 1) % strokeLineJoins.length],
          strokeMiterLimit: 4 + step % 5
        }
      }
    }];
  });

  return applyPatches(seededDocument, [
    ...patches,
    { op: "setSelection", pageId: page.id, objectIds: [ART_STYLE_QA_OBJECT_IDS[0]] }
  ]);
}

function artStyleQaObject({
  id,
  kind,
  x,
  y,
  width,
  height,
  fillColor,
  strokeColor,
  strokeWidth,
  data
}: {
  id: string;
  kind: GraphicObject["graphicKind"];
  x: number;
  y: number;
  width: number;
  height: number;
  fillColor: string;
  strokeColor: string;
  strokeWidth: number;
  data: GraphicObject["data"];
}): GraphicObject {
  return {
    id,
    type: "graphic",
    x,
    y,
    width,
    height,
    rotation: 0,
    graphicKind: kind,
    style: {
      source: "chemdraft-art-style-qa",
      strokeColor,
      fillColor,
      strokeWidth,
      strokePaint: { kind: "solid", color: strokeColor, opacity: 1 },
      fillPaint: fillColor === "none" ? { kind: "none" } : { kind: "solid", color: fillColor, opacity: 1 }
    },
    data,
    compatibility: {
      sourceFormat: "chemdraft-native",
      warnings: [],
      unknown: {}
    }
  };
}

function artTransformQaObject({
  id,
  kind,
  x,
  y,
  width,
  height,
  rotationDegrees,
  tiltXDegrees,
  tiltYDegrees
}: {
  id: string;
  kind: "ellipse" | "rect";
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDegrees: number;
  tiltXDegrees: number;
  tiltYDegrees: number;
}): GraphicObject {
  return {
    id,
    type: "graphic",
    x,
    y,
    width,
    height,
    rotation: rotationDegrees,
    graphicKind: kind,
    style: {
      source: "chemdraft-art-transform-qa",
      strokeColor: "#111111",
      fillColor: "none",
      strokeWidth: 3,
      tiltXDegrees,
      tiltYDegrees
    },
    data: kind === "rect" ? { cornerRadiusPx: 9, artToolId: "qa-rounded-rect" } : { artToolId: "qa-ellipse" },
    compatibility: {
      sourceFormat: "chemdraft-native",
      warnings: [],
      unknown: {}
    }
  };
}

function artTransformQaDegrees(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

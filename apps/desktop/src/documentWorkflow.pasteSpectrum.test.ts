// @vitest-environment jsdom

import {
  applyPatch, applyPatches, createCustomPageLayout, readDocument, serializeDocument,
  type ChemDraftDocument, type DocumentObject, type GraphicObject, type GroupObject, type TextObject
} from "@chemdraft/chem-core";
import { DocumentObjectSchema as Released111ObjectSchema } from "../../../packages/chem-core/src/__fixtures__/v1.1.1/schemas";
import { planNativeArtVisual } from "@chemdraft/art-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyGraphicObjectColorToSelection, applyGraphicObjectNoneToSelection, applyGraphicObjectStrokeStyleToSelection,
  applyObjectColorToDocumentObjects, createPhase4Document, exportPhase4Cdxml, exportPhase4Pdf, exportPhase4Svg,
  fitSpectrumSelectionToPage, parseSelectionClipboardPayload, pasteSelectionClipboardPayload,
  graphicObjectIdsUnderSelection, selectedGraphicObjectIds, serializeSelectionClipboardPayload, ungroupSelectedDocumentObjects,
  type ChemDraftSelectionClipboardPayload
} from "./documentWorkflow";
import { guardedClipboardPasteDecision } from "./documentWindow/clipboard/clipboardPasteDecision";
import { butanolSpectrum, copyOf, manySignalsSpectrum } from "./plugins/nmrSpectrumCopy.testUtils";

const copied = () => {
  const copy = copyOf(butanolSpectrum());
  return { copy, payload: parseSelectionClipboardPayload(copy.selectionText!)! };
};

function pageOf(width: number, height = 900): ChemDraftDocument {
  const document = createPhase4Document("Spectrum");
  return applyPatch(document, { op: "updatePageLayout", pageId: document.pages[0]!.id, layout: createCustomPageLayout(width, height, "css-px") });
}

const objectsOf = (document: ChemDraftDocument): DocumentObject[] => document.pages[0]!.objects;
const pasted = (page = pageOf(1200)) => {
  const { payload } = copied();
  return pasteSelectionClipboardPayload(page, payload, { x: 600, y: 450 });
};
const select = (document: ChemDraftDocument, ids: string[]): ChemDraftDocument =>
  applyPatch(document, { op: "setSelection", pageId: document.pages[0]!.id, objectIds: ids });
const widthOf = (payload: ChemDraftSelectionClipboardPayload) => payload.bounds.width;

describe("a copied spectrum read back as ChemDraft's own selection", () => {
  it("is read by the existing parser with every object and the group selected", () => {
    const { copy, payload } = copied();
    expect(payload.objects).toHaveLength(copy.selection!.objects.length);
    expect(payload.selectionIds).toEqual(copy.selection!.selectionIds);
    expect(copy.selectionText!.length).toBeLessThan(2_000_000);
  });

  it("pastes as one group of ordinary objects, selected", () => {
    const document = pasted();
    const objects = objectsOf(document);
    const groups = objects.filter((object): object is GroupObject => object.type === "group");
    expect(groups).toHaveLength(1);
    expect(document.selection.objectIds).toEqual([groups[0]!.id]);
    expect(new Set(groups[0]!.childObjectIds).size).toBe(objects.length - 1);
    expect(objects.every((object) => !(object.type === "graphic" && object.graphicKind === "image"))).toBe(true);
  });
});

describe("a clipboard that holds a spectrum copy and its picture", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

  it("is pasted as the objects, not the picture, the way the desktop reads it", () => {
    const { copy } = copied();
    const type = "application/x-chemdraft-selection+json";
    const read = guardedClipboardPasteDecision({
      types: ["image/png", type], textItems: [{ type, text: copy.selectionText! }], imageItems: [{ type: "image/png", bytesBase64: png }]
    });
    expect(read.kind).toBe("decided");
    if (read.kind !== "decided" || read.decision.kind !== "selection") throw new Error("expected a selection");
    expect(read.decision.payload.objects).toHaveLength(copy.selection!.objects.length);
  });

  it("is pasted as the picture without the selection", () => {
    const read = guardedClipboardPasteDecision({ types: ["image/png"], textItems: [], imageItems: [{ type: "image/png", bytesBase64: png }] });
    if (read.kind !== "decided") throw new Error("expected a decision");
    expect(read.decision.kind).not.toBe("selection");
  });
});

describe("a spectrum of 100 signals", () => {
  it("is read from the copy and put on the page object for object", () => {
    const copy = copyOf(manySignalsSpectrum(100));
    const payload = parseSelectionClipboardPayload(copy.selectionText!)!;
    const next = pasteSelectionClipboardPayload(pageOf(1200), payload, { x: 600, y: 450 });
    expect(objectsOf(next)).toHaveLength(payload.objects.length);
  });
});

describe("a spectrum pasted at the size of the picture", () => {
  it("keeps 680 units on a page with room, never enlarged", () => {
    const { payload } = copied();
    expect(widthOf(fitSpectrumSelectionToPage(payload, pageOf(1200).pages[0]!))).toBe(680);
    expect(widthOf(fitSpectrumSelectionToPage(payload, pageOf(3000).pages[0]!))).toBe(680);
  });

  it("is scaled down to exactly the width between the margins of a narrower page", () => {
    const { payload } = copied();
    const page = pageOf(1200).pages[0]!;
    const narrow = { ...page, width: 700, margin: { top: 14, right: 14, bottom: 14, left: 14 } };
    const fitted = fitSpectrumSelectionToPage(payload, narrow);
    expect(fitted.bounds.width).toBeCloseTo(672, 9);
    expect(fitted.bounds.height).toBeCloseTo(payload.bounds.height * 672 / 680, 9);
    const sizeOf = (list: DocumentObject[]) => list.filter((object): object is TextObject => object.type === "text").map((object) => object.style.fontSizePx as number);
    sizeOf(fitted.objects).forEach((size, index) => expect(size).toBeCloseTo(sizeOf(payload.objects)[index]! * 672 / 680, 2));
  });

  it("leaves any other selection alone", () => {
    const { payload } = copied();
    const other = { ...payload, objects: payload.objects.map((object) => object.type === "group" ? { ...object, id: "group_001" } : object),
      selectionIds: ["group_001"] };
    const page = { ...pageOf(1200).pages[0]!, width: 400 };
    expect(fitSpectrumSelectionToPage(other, page)).toBe(other);
  });
});

describe("a pasted spectrum edited with the art commands", () => {
  const ungrouped = () => ungroupSelectedDocumentObjects(pasted());
  const graphicOf = (document: ChemDraftDocument, id: string) => objectsOf(document).find((object) => object.id === id) as GraphicObject;
  const curveOf = (document: ChemDraftDocument) =>
    objectsOf(document).find((object): object is GraphicObject => object.type === "graphic" && object.data.artPathKind === "polyline" && object.style.fillColor === "none")!;

  it("recolors one part: line color, width and dash of the curve, and fill of the area under it", () => {
    let document = ungrouped();
    const curve = curveOf(document);
    document = select(document, [curve.id]);
    const ids = selectedGraphicObjectIds(document);
    document = applyGraphicObjectColorToSelection(document, "stroke", "#aa0000", ids);
    document = applyGraphicObjectStrokeStyleToSelection(document, { strokeWidth: 3, strokeDasharray: "2 2" }, ids);
    const after = objectsOf(document).find((object) => object.id === curve.id) as GraphicObject;
    expect([after.style.strokeColor, after.style.strokeWidth, after.style.strokeDasharray]).toEqual(["#aa0000", 3, "2 2"]);
    const fill = objectsOf(document).find((object): object is GraphicObject => object.type === "graphic" && object.data.pathClosed === true)!;
    document = select(document, [fill.id]);
    document = applyGraphicObjectColorToSelection(document, "fill", "#00aa00", selectedGraphicObjectIds(document));
    expect((objectsOf(document).find((object) => object.id === fill.id) as GraphicObject).style.fillColor).toBe("#00aa00");
    document = applyGraphicObjectNoneToSelection(document, "fill", [fill.id]);
    expect((objectsOf(document).find((object) => object.id === fill.id) as GraphicObject).style.fillColor).toBe("none");
  });

  it("recolors the text of a label and deletes one label alone", () => {
    let document = ungrouped();
    const label = objectsOf(document).find((object): object is TextObject => object.type === "text" && object.rotation === -90)!;
    document = applyObjectColorToDocumentObjects(document, "#112233", [label.id]);
    expect((objectsOf(document).find((object) => object.id === label.id) as TextObject).style.color).toBe("#112233");
    const count = objectsOf(document).length;
    document = applyPatch(document, { op: "removeObject", objectId: label.id });
    expect(objectsOf(document)).toHaveLength(count - 1);
  });

  it("recolors the text of the whole group; the line commands of the toolbar reach the art parts inside it", () => {
    const document = pasted();
    const texts = (list: DocumentObject[]) => list.filter((object): object is TextObject => object.type === "text");
    const recolored = applyObjectColorToDocumentObjects(document, "#112233");
    expect(texts(objectsOf(recolored)).every((object) => object.style.color === "#112233")).toBe(true);
    // The group itself is no graphic; its art parts are the targets, text is not.
    expect(selectedGraphicObjectIds(document)).toEqual([]);
    const graphics = objectsOf(document).filter((object): object is GraphicObject => object.type === "graphic");
    expect(graphics.length).toBeGreaterThan(0);
    const targets = graphicObjectIdsUnderSelection(document);
    expect(targets).toEqual(graphics.map((object) => object.id));
    // Line color and fill reach those parts; an open line (the curve) takes no fill.
    const stroked = applyGraphicObjectColorToSelection(document, "stroke", "#aa0000", targets);
    const filled = applyGraphicObjectColorToSelection(document, "fill", "#00aa00", targets);
    const curve = curveOf(document);
    expect(graphicOf(stroked, curve.id).style.strokeColor).toBe("#aa0000");
    expect(graphicOf(filled, curve.id).style).toEqual(curve.style);
    expect(objectsOf(stroked).map((object) => object.id)).toEqual(objectsOf(document).map((object) => object.id));
    expect(texts(objectsOf(stroked))).toEqual(texts(objectsOf(document)));
  });

  it("does not outline the fill-only area for a group line color, but does for a direct selection", () => {
    const document = pasted();
    const area = objectsOf(document).find((object): object is GraphicObject =>
      object.type === "graphic" && object.data.pathClosed === true
    )!;
    const stroked = applyGraphicObjectColorToSelection(
      document,
      "stroke",
      "#aa0000",
      graphicObjectIdsUnderSelection(document)
    );

    expect(planNativeArtVisual(graphicOf(stroked, area.id)).stroke.paint.kind).toBe("none");
    expect(graphicOf(stroked, curveOf(document).id).style.strokeColor).toBe("#aa0000");

    const directlySelected = select(document, [area.id]);
    const directlyStroked = applyGraphicObjectColorToSelection(directlySelected, "stroke", "#aa0000", [area.id]);
    expect(planNativeArtVisual(graphicOf(directlyStroked, area.id)).stroke.paint).toMatchObject({
      kind: "solid",
      color: "#aa0000"
    });
  });
});

describe("a pasted spectrum saved, reopened and exported", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 }) });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  });

  it("is equal after saving as a .chemdraft file and reopening", () => {
    const document = pasted();
    const reopened = readDocument(JSON.parse(serializeDocument(document))).document;
    expect(objectsOf(reopened)).toEqual(objectsOf(document));
  });

  it("keeps a recolored spectrum's outline and opacity after saving and reopening", async () => {
    const document = pasted();
    const area = objectsOf(document).find((object): object is GraphicObject =>
      object.type === "graphic" && object.data.pathClosed === true
    )!;
    const curve = objectsOf(document).find((object): object is GraphicObject =>
      object.type === "graphic" && object.data.artPathKind === "polyline" && object.style.fillColor === "none"
    )!;
    const styled = applyPatches(document, [
      {
        op: "updateObject",
        objectId: area.id,
        changes: {
          style: {
            ...area.style,
            fillColor: undefined,
            fillMode: undefined,
            fillOpacity: 0.5,
            fillPaint: { kind: "solid", color: "#1d7f68", opacity: 1 },
            strokeColor: "none",
            strokePaint: { kind: "none" }
          }
        }
      },
      {
        op: "updateObject",
        objectId: curve.id,
        changes: {
          style: {
            ...curve.style,
            strokeOpacity: 0.5,
            strokePaint: undefined
          }
        }
      }
    ]);
    const targetIds = graphicObjectIdsUnderSelection(styled);
    const stroked = applyGraphicObjectColorToSelection(styled, "stroke", "#aa0000", targetIds);
    const recolored = applyGraphicObjectColorToSelection(stroked, "fill", "#00aa00", targetIds);
    const reopened = readDocument(JSON.parse(serializeDocument(recolored))).document;

    const svg = await exportPhase4Svg(reopened, { includeWarnings: false });
    const exported = new DOMParser().parseFromString(svg.contents, "image/svg+xml");
    const exportedArea = exported.querySelector(`[data-object-id="${area.id}"]`)!;
    const exportedCurve = exported.querySelector(`[data-object-id="${curve.id}"]`)!;
    expect(exportedArea.getAttribute("fill")).toBe("#00aa00");
    expect(exportedArea.getAttribute("fill-opacity")).toBe("0.5");
    expect(exportedArea.getAttribute("stroke")).toBe("none");
    expect(exportedCurve.getAttribute("stroke")).toBe("#aa0000");
    expect(exportedCurve.getAttribute("stroke-opacity")).toBe("0.5");
  });

  it("passes the schema of the oldest released format as a pasted object", () => {
    for (const object of objectsOf(pasted())) expect(Released111ObjectSchema.safeParse(JSON.parse(JSON.stringify(object))).success, object.id).toBe(true);
  });

  it("exports as SVG, PDF and CDXML with its texts in them", async () => {
    const document = pasted();
    const svg = await exportPhase4Svg(document, { includeWarnings: false });
    expect(svg.contents).toContain("est.");
    expect(svg.contents).toContain("predicted equivalent nuclei");
    const pdf = await exportPhase4Pdf(document);
    expect(pdf.bytes.length).toBeGreaterThan(1000);
    const cdxml = exportPhase4Cdxml(document);
    expect(cdxml.contents).toContain("est.");
    expect(cdxml.contents).toContain("predicted equivalent nuclei");
  });

  it("serializes under the clipboard's own rules", () => {
    const { payload } = copied();
    expect(JSON.parse(serializeSelectionClipboardPayload(payload)).kind).toBe("chemdraft-selection");
  });
});

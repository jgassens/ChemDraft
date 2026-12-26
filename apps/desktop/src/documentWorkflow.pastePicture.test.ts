import { describe, expect, it } from "vitest";
import {
  applyPatch, createCustomPageLayout, createImageGraphicObject, type ChemDraftDocument, type GraphicObject
} from "@chemdraft/chem-core";
import { applyClipboardPastePayload, createPhase4Document } from "./documentWorkflow";
import { bytesToBase64 } from "./imageDrop/prepareDroppedImage";
import { testPng } from "./imageDrop/pngTestImages";

const point = { x: 400, y: 300 };

function pageOf(width: number, left: number, right: number): ChemDraftDocument {
  const document = createPhase4Document("Pictures");
  return applyPatch(document, { op: "updatePageLayout", pageId: document.pages[0]!.id,
    layout: createCustomPageLayout(width, 900, "css-px", { top: 10, right, bottom: 10, left }) });
}

const picture = (width: number, height: number) =>
  bytesToBase64(testPng({ width, height, colourType: 0, bitDepth: 1 }));

/** `ownCopy` marks the picture as the one ChemDraft itself copied. */
function paste(document: ChemDraftDocument, data: string, ownCopy = true): GraphicObject {
  const result = applyClipboardPastePayload(document,
    { kind: "image", image: { type: "image/png", bytesBase64: data, ...(ownCopy ? { ownCopy } : {}) }, warnings: [] }, point);
  return result.document.pages[0]!.objects.find(object => object.id === result.selectedObjectId) as GraphicObject;
}

describe("the width of a pasted picture", () => {
  it("leaves a wide picture from elsewhere at its size and place", () => {
    const data = picture(3000, 1000);
    const object = paste(pageOf(816, 72, 72), data, false);
    expect(object).toEqual(createImageGraphicObject(
      { id: object.id, mimeType: "image/png", dataBase64: data, center: point }));
    expect(object.width).toBe(3000);
  });

  it("makes a wider one exactly the printable width, in its proportions, and keeps its data", () => {
    const data = picture(3000, 1000);
    const object = paste(pageOf(816, 72, 72), data);
    expect(object.width).toBe(672);
    expect(object.height).toBe(224);
    expect(object.x).toBe(72);
    expect(object.y + object.height / 2).toBe(point.y);
    expect(object).toMatchObject({ data: { image: { dataBase64: data, pixelWidth: 3000, pixelHeight: 1000 } } });
  });

  it("leaves one that fits unchanged to the last digit", () => {
    const data = picture(671, 333);
    const document = pageOf(816, 72, 72);
    const object = paste(document, data);
    expect(object).toEqual(createImageGraphicObject(
      { id: object.id, mimeType: "image/png", dataBase64: data, center: point }));
  });

  it("uses the page's own left and right margins", () => {
    const object = paste(pageOf(800, 13, 137), picture(1300, 650));
    expect([object.x, object.width, object.height]).toEqual([13, 650, 325]);
  });

  it("uses the full page width when the margins leave nothing", () => {
    const object = paste(pageOf(800, 500, 400), picture(1600, 400));
    expect([object.x, object.width, object.height]).toEqual([0, 800, 200]);
  });
});

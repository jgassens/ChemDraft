// @vitest-environment jsdom
//
// The display memory limit on the canvas (chem-core's pictureDisplayBudget.ts): past 1.5 GiB of decoded
// picture surface, later pictures are drawn as placeholder boxes, earlier ones as pictures, and one
// notice says how many are not shown. The document itself (its data, selection, saving and export)
// is untouched.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createImageGraphicObject, serializeDocument, type ChemDraftDocument, type GraphicObject } from "@chemdraft/chem-core";
import { MainWindow } from "../../MainWindow";
import { createPhase4Document, exportPhase4Svg } from "../../documentWorkflow";
import { createArtTransformDragPreviewProxies } from "./artTransformPreviewSvg";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pageRect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;

/**
 * A PNG of `width` × `height` pixels whose file is a few dozen bytes: the picture checks read its chunk
 * framing, never its pixels. `pixelsPerMeter` keeps a large picture's frame small on the page.
 */
function png(width: number, height: number, bitDepth: number, colorType: number, pixelsPerMeter?: number): string {
  const chunks: { type: string; data: number[] }[] = [];
  const u32 = (value: number) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  chunks.push({ type: "IHDR", data: [...u32(width), ...u32(height), bitDepth, colorType, 0, 0, 0] });
  if (pixelsPerMeter) chunks.push({ type: "pHYs", data: [...u32(pixelsPerMeter), ...u32(pixelsPerMeter), 1] });
  if (colorType === 3) chunks.push({ type: "PLTE", data: [0, 0, 0, 255, 255, 255] });
  chunks.push({ type: "IDAT", data: [1, 2, 3] });
  chunks.push({ type: "IEND", data: [] });
  const bytes = [137, 80, 78, 71, 13, 10, 26, 10];
  for (const chunk of chunks) {
    bytes.push(...u32(chunk.data.length), ...[...chunk.type].map(character => character.charCodeAt(0)), ...chunk.data, 0, 0, 0, 0);
  }
  return Buffer.from(bytes).toString("base64");
}

function picture(id: string, index: number, width: number, height: number, bitDepth: number, colorType: number, pixelsPerMeter?: number): GraphicObject {
  return createImageGraphicObject({ id, mimeType: "image/png", dataBase64: png(width, height, bitDepth, colorType, pixelsPerMeter),
    center: { x: 80 + (index % 6) * 110, y: 120 + Math.floor(index / 6) * 120 } });
}

/** Seven 8192 × 8192 pictures (1-bit and palette PNGs, 256 MiB each on screen): six fill 1.5 GiB exactly. */
function largePictureDocument(): ChemDraftDocument {
  const document = createPhase4Document("Many large pictures");
  document.pages[0]!.objects = Array.from({ length: 7 }, (_, index) =>
    picture(`big-${index}`, index, 8192, 8192, index % 2 ? 8 : 1, index % 2 ? 3 : 0, 3_000_000));
  return document;
}

describe("display memory limit on the canvas", { timeout: 30_000 }, () => {
  let container: HTMLDivElement;
  let root: Root;
  const captureMethods = {
    setPointerCapture: Element.prototype.setPointerCapture,
    releasePointerCapture: Element.prototype.releasePointerCapture,
    hasPointerCapture: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("Image", class { src = ""; async decode() {} });
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    Object.assign(Element.prototype, captureMethods);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(initialDocument: ChemDraftDocument) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument, initialActiveToolCommandId: "tool.select", initialCrosshairsVisible: false,
      initialPaletteMode: "hidden", initialRulersVisible: false, nativePalette: true
    })));
    container.querySelector<HTMLElement>(".page")!.getBoundingClientRect = () => pageRect;
    const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
    canvas.getBoundingClientRect = () => pageRect;
    Object.defineProperties(canvas, { clientWidth: { value: 792 }, clientHeight: { value: 612 } });
  }

  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  /** The painted copy of one object: its ordered SVG run on the page surface. */
  const visual = (id: string) => container.querySelector(`[data-page-svg-object-visual="${id}"]`)!;
  const notices = () => container.querySelectorAll("[data-picture-display-limit-notice]");

  function pointer(target: EventTarget, type: string, x: number, y: number) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    target.dispatchEvent(event);
  }

  it("draws pictures past the limit as placeholder boxes at their frames, earlier ones as pictures, with one notice", async () => {
    const original = largePictureDocument();
    const pictures = original.pages[0]!.objects as GraphicObject[];
    expect(pictures.every(object => object.data.image!.dataBase64.length < 200)).toBe(true);
    const before = structuredClone(original);
    await render(original);

    for (const object of pictures.slice(0, 6)) {
      const image = visual(object.id).querySelector(".graphic-glyph-image")!;
      expect(image.getAttribute("href")).toBe(`data:image/png;base64,${object.data.image!.dataBase64}`);
      expect(visual(object.id).querySelector("[data-picture-display]")).toBeNull();
    }
    const skipped = pictures[6]!;
    const placeholder = visual(skipped.id).querySelector(".graphic-glyph-picture-placeholder")!;
    expect(visual(skipped.id).querySelector(".graphic-glyph-image")).toBeNull();
    expect(placeholder.closest("[data-picture-display]")!.getAttribute("data-picture-display")).toBe("memory-limit");
    // The box fills the picture's own frame.
    expect(placeholder.getAttribute("width")).toBe(String(skipped.width));
    expect(placeholder.getAttribute("height")).toBe(String(skipped.height));
    const frame = placeholder.closest("svg")!.parentElement!.closest("svg")!;
    expect([frame.getAttribute("x"), frame.getAttribute("y")]).toEqual([String(skipped.x), String(skipped.y)]);
    expect(visual(skipped.id).textContent).toContain("Picture not shown (memory limit)");

    expect(notices()).toHaveLength(1);
    expect(notices()[0]!.textContent).toMatch(/^1 picture is not shown because of the display memory limit/);

    // Only the painted copy can show a picture: the invisible edit-chrome copy carries no pixels at all.
    expect(container.querySelectorAll(".graphic-glyph-image")).toHaveLength(6);
    expect(container.querySelectorAll('.document-object-overlay [data-picture-display="none"]')).toHaveLength(7);

    // The document is unchanged: every picture and its data stay, and saving writes them all.
    expect(snapshot()).toEqual(before);
    expect(serializeDocument(snapshot())).toBe(serializeDocument(before));

    // A placeholder still takes the picture's hits: clicking it selects the picture.
    await act(async () => {
      pointer(placeholder, "pointerdown", skipped.x + 5, skipped.y + 5);
      pointer(container.querySelector(".page")!, "pointerup", skipped.x + 5, skipped.y + 5);
    });
    expect(snapshot().selection.objectIds).toEqual([skipped.id]);
    expect(snapshot().pages).toEqual(before.pages);
  });

  it("exports every picture, the ones the canvas does not show included", async () => {
    const document = largePictureDocument();
    const svg = (await exportPhase4Svg(document)).contents;
    for (const object of document.pages[0]!.objects as GraphicObject[]) {
      expect(svg).toContain(object.data.image!.dataBase64);
    }
  });

  it("drags a picture the canvas does not show as its bounds, and a shown one as its picture", () => {
    const document = largePictureDocument();
    const proxies = createArtTransformDragPreviewProxies(document, ["big-6", "big-0"], 1)!;
    expect(proxies["big-6"]).toMatchObject({ kind: "bounds" });
    expect(proxies["big-6"]!.imageUrl).toBeUndefined();
    expect(proxies["big-0"]).toMatchObject({ kind: "svg-image" });
  });

  it("shows every picture of an ordinary multi-picture figure, with no notice", async () => {
    const document = createPhase4Document("Ordinary figure");
    // Twelve 4000 × 3000 photographs: about 550 MiB on screen together, far below the limit.
    document.pages[0]!.objects = Array.from({ length: 12 }, (_, index) => picture(`photo-${index}`, index, 4000, 3000, 8, 6, 60_000));
    const before = structuredClone(document);
    await render(document);
    for (const object of document.pages[0]!.objects) {
      expect(visual(object.id).querySelector(".graphic-glyph-image")).not.toBeNull();
    }
    expect(container.querySelector('[data-picture-display="memory-limit"]')).toBeNull();
    expect(notices()).toHaveLength(0);
    expect(snapshot()).toEqual(before);
  });
});

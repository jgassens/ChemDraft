// @vitest-environment jsdom
// The Art Toolbar's line color, fill, width and dash with a whole group selected: they reach the art parts
// inside it exactly as when those parts are selected one by one, change nothing else, make one Undo entry,
// and leave the group selected.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatch, applyPatches, type ChemDraftDocument, type GraphicObject, type GroupObject } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import {
  applyGraphicObjectColorToSelection, applyGraphicObjectEyedropperToSelection, applyGraphicObjectStrokeStyleToSelection,
  createNativeArtGraphicObject,
  createNativeSingleBondMolecule, createPhase4Document, groupSelectedDocumentObjects, insertNativeTextObject,
  selectDocumentObjects
} from "./documentWorkflow";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pageRect = {
  x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({})
} as DOMRect;

interface Scene {
  drawing: ChemDraftDocument;
  moleculeId: string;
  arrowId: string;
  rectId: string;
  groupId: string;
}

function artScene(): Scene {
  let drawing = createPhase4Document("Group style");
  const pageId = drawing.pages[0]!.id;
  const molecule = createNativeSingleBondMolecule(drawing, { x: 100, y: 100 });
  const arrow = createNativeArtGraphicObject(drawing, { x: 300, y: 120 }, "tool.art.reactionArrow")!;
  const rect = createNativeArtGraphicObject(drawing, { x: 500, y: 140 }, "tool.art.rect")!;
  drawing = applyPatches(drawing, [molecule, arrow, rect].map((object) => ({ op: "addObject" as const, pageId, object })));
  drawing = groupSelectedDocumentObjects(selectDocumentObjects(drawing, pageId, [molecule.id, arrow.id, rect.id]));
  const group = drawing.pages[0]!.objects.find((object): object is GroupObject => object.type === "group")!;
  return { drawing, moleculeId: molecule.id, arrowId: arrow.id, rectId: rect.id, groupId: group.id };
}

interface WideScene {
  drawing: ChemDraftDocument;
  groupId: string;
  rectIds: [string, string];
  outsideId: string;
  pictureId: string;
}

/** Two rectangles and a picture in a group, plus a styled rectangle outside it; the group is selected. */
function wideScene(): WideScene {
  let drawing = createPhase4Document("Group eyedropper");
  const pageId = drawing.pages[0]!.id;
  const rectA = { ...createNativeArtGraphicObject(drawing, { x: 100, y: 100 }, "tool.art.rect")!, id: "rect_a" };
  const rectB = { ...createNativeArtGraphicObject(drawing, { x: 300, y: 100 }, "tool.art.rect")!, id: "rect_b" };
  const outside = { ...createNativeArtGraphicObject(drawing, { x: 500, y: 100 }, "tool.art.rect")!, id: "rect_outside" };
  const picture: GraphicObject = {
    ...createNativeArtGraphicObject(drawing, { x: 300, y: 300 }, "tool.art.rect")!, id: "picture_1", graphicKind: "image",
    data: { image: { mimeType: "image/svg+xml", dataBase64: btoa('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), pixelWidth: 10, pixelHeight: 10 } }
  };
  drawing = applyPatches(drawing, [rectA, rectB, outside, picture].map((object) => ({ op: "addObject" as const, pageId, object })));
  // The outside rectangle is the one whose style the eyedropper takes.
  drawing = applyGraphicObjectStrokeStyleToSelection(
    applyGraphicObjectColorToSelection(drawing, "stroke", "#aa0000", [outside.id]), { strokeWidth: 4, strokeDasharray: "8 6" }, [outside.id]);
  drawing = applyGraphicObjectColorToSelection(drawing, "fill", "#00aa00", [outside.id]);
  drawing = groupSelectedDocumentObjects(selectDocumentObjects(drawing, pageId, [rectA.id, rectB.id, picture.id]));
  const group = drawing.pages[0]!.objects.find((object): object is GroupObject => object.type === "group")!;
  return { drawing, groupId: group.id, rectIds: [rectA.id, rectB.id], outsideId: outside.id, pictureId: picture.id };
}

describe("the Art Toolbar with a group selected", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
  });

  const mount = async (drawing: ChemDraftDocument, initialActiveToolCommandId?: string) => {
    await act(async () => root.render(<MainWindow initialDocument={drawing} nativePalette={false}
      initialActiveToolCommandId={initialActiveToolCommandId}
      initialRulersVisible={false} initialCrosshairsVisible={false} />));
    const page = container.querySelector<HTMLElement>(".page");
    if (page) page.getBoundingClientRect = () => pageRect;
  };
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const objectOf = (id: string) => snapshot().pages[0]!.objects.find((object) => object.id === id)!;
  const command = async (id: string) => { await act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); }); };
  const artToolbar = () => container.querySelector<HTMLElement>('[aria-label="Art Toolbar"]')!;
  const strokeWidth = () => artToolbar().querySelector<HTMLSelectElement>('select[aria-label="Stroke width"]');
  const canUndo = () => container.querySelector("main")?.getAttribute("data-can-undo");
  const canRedo = () => container.querySelector("main")?.getAttribute("data-can-redo");
  const selectOption = async (select: HTMLSelectElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };

  it("takes a width from one toolbar click, as one Undo, and keeps the group selected", async () => {
    const { drawing, moleculeId, arrowId, rectId, groupId } = artScene();
    await mount(drawing);
    const before = structuredClone(snapshot());
    expect(before.selection.objectIds).toEqual([groupId]);
    const width = strokeWidth();
    expect(width, "the width control is shown for a group with art").not.toBeNull();
    expect(width!.disabled).toBe(false);

    await selectOption(width!, "object.stroke.width.5");

    const after = structuredClone(snapshot());
    expect(after.selection.objectIds).toEqual([groupId]);
    expect((objectOf(arrowId) as GraphicObject).style.strokeWidth).toBe(5);
    expect((objectOf(rectId) as GraphicObject).style.strokeWidth).toBe(5);
    // The same result as the part selected alone, through the same code.
    const pageId = drawing.pages[0]!.id;
    const alone = (id: string) => applyGraphicObjectStrokeStyleToSelection(
      applyPatch(drawing, { op: "setSelection", pageId, objectIds: [id] }), { strokeWidth: 5 }, [id]);
    expect((objectOf(rectId) as GraphicObject).style).toEqual((alone(rectId).pages[0]!.objects.find((o) => o.id === rectId) as GraphicObject).style);
    expect((objectOf(arrowId) as GraphicObject).style).toEqual((alone(arrowId).pages[0]!.objects.find((o) => o.id === arrowId) as GraphicObject).style);
    // Nothing else moved: the molecule, the group and every position and size.
    expect(objectOf(moleculeId)).toEqual(before.pages[0]!.objects.find((o) => o.id === moleculeId));
    expect(objectOf(groupId)).toEqual(before.pages[0]!.objects.find((o) => o.id === groupId));
    expect(after.pages[0]!.objects.map(({ style: _style, ...rest }) => rest))
      .toEqual(before.pages[0]!.objects.map(({ style: _style, ...rest }) => rest));

    expect(canUndo()).toBe("true");
    await command("edit.undo");
    expect(snapshot().pages).toEqual(before.pages);
    expect(snapshot().selection.objectIds).toEqual([groupId]);
    expect(canUndo()).toBe("false");
    expect(canRedo()).toBe("true");
    await command("edit.redo");
    expect(snapshot().pages).toEqual(after.pages);
    expect(snapshot().selection.objectIds).toEqual([groupId]);
  });

  it("takes line color, fill and dash the way the same parts do one by one, each as one Undo", async () => {
    const { drawing, moleculeId, arrowId, rectId, groupId } = artScene();
    await mount(drawing);
    const pageId = drawing.pages[0]!.id;
    const start = structuredClone(snapshot());

    await command("object.style.target.stroke");
    await command("object.color.custom.aa0000");
    await command("object.stroke.dash.dashed");
    await command("object.style.target.fill");
    await command("object.color.custom.00aa00");
    expect(snapshot().selection.objectIds).toEqual([groupId]);

    let expected = applyPatch(drawing, { op: "setSelection", pageId, objectIds: [arrowId] });
    for (const id of [arrowId, rectId]) {
      expected = applyPatch(expected, { op: "setSelection", pageId, objectIds: [id] });
      expected = applyGraphicObjectColorToSelection(expected, "stroke", "#aa0000", [id]);
      expected = applyGraphicObjectStrokeStyleToSelection(expected, { strokeDasharray: "8 6" }, [id]);
      expected = applyGraphicObjectColorToSelection(expected, "fill", "#00aa00", [id]);
    }
    for (const id of [arrowId, rectId]) {
      expect((objectOf(id) as GraphicObject).style).toEqual((expected.pages[0]!.objects.find((o) => o.id === id) as GraphicObject).style);
    }
    expect((objectOf(rectId) as GraphicObject).style).toMatchObject({ strokeColor: "#aa0000", fillColor: "#00aa00", strokeDasharray: "8 6" });
    expect((objectOf(arrowId) as GraphicObject).style.fillColor).not.toBe("#00aa00");
    expect(objectOf(moleculeId)).toEqual(start.pages[0]!.objects.find((o) => o.id === moleculeId));

    // The toolbar now shows the common values.
    expect(strokeWidth()!.disabled).toBe(false);
    for (let step = 0; step < 4; step += 1) await command("edit.undo");
    expect(snapshot().pages).toEqual(start.pages);
    expect(snapshot().selection.objectIds).toEqual([groupId]);
  });

  it("leaves the controls disabled for a group of molecules and text only", async () => {
    let drawing = createPhase4Document("No art");
    const pageId = drawing.pages[0]!.id;
    const molecule = createNativeSingleBondMolecule(drawing, { x: 100, y: 100 });
    drawing = applyPatch(drawing, { op: "addObject", pageId, object: molecule });
    drawing = insertNativeTextObject(drawing, { x: 300, y: 100 }, "label");
    const text = drawing.pages[0]!.objects.find((object) => object.type === "text")!;
    drawing = groupSelectedDocumentObjects(selectDocumentObjects(drawing, pageId, [molecule.id, text.id]));
    await mount(drawing);
    const before = structuredClone(snapshot());
    // As with nothing selected: the width control is not offered, and the paint controls are disabled.
    expect(strokeWidth()).toBeNull();
    for (const label of ["Fill paint type", "Open object color picker", "No fill", "Swap fill and stroke"]) {
      const control = artToolbar().querySelector<HTMLButtonElement | HTMLSelectElement>(`[aria-label="${label}"]`);
      expect(control, label).not.toBeNull();
      expect(control!.disabled, label).toBe(true);
    }
    await command("object.stroke.width.5");
    expect(snapshot().pages).toEqual(before.pages);
    expect(canUndo()).toBe("false");
  });
  // A pointer event the way the browser delivers it to an object or a control.
  const pointer = async (target: Element, type: "pointerdown" | "pointermove" | "pointerup", clientX: number, clientY = 0,
    modifiers: MouseEventInit = {}) => {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX, clientY, ...modifiers
    });
    Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 7 }, pointerType: { value: "mouse" } });
    await act(async () => { target.dispatchEvent(event); });
  };
  const objectElement = (id: string) => container.querySelector<HTMLElement>(`[data-object-id="${id}"]`)!;
  const clickObject = async (id: string, modifiers: MouseEventInit = {}) => {
    const object = objectOf(id) as GraphicObject;
    await pointer(objectElement(id), "pointerdown", object.x + object.width / 2, object.y + object.height / 2, modifiers);
  };
  const strokeOf = (id: string) => (objectOf(id) as GraphicObject).style;

  it("repeats a style change on Redo, one change at a time, with the group still selected", async () => {
    const { drawing, rectId, arrowId, groupId } = artScene();
    await mount(drawing);
    const start = structuredClone(snapshot());
    await command("object.stroke.width.5");
    const afterWidth = structuredClone(snapshot());
    await command("object.stroke.dash.dashed");
    const afterDash = structuredClone(snapshot());
    expect(strokeOf(rectId)).toMatchObject({ strokeWidth: 5, strokeDasharray: "8 6" });

    await command("edit.undo");
    await command("edit.undo");
    expect(snapshot().pages).toEqual(start.pages);
    await command("edit.redo");
    expect(snapshot().pages).toEqual(afterWidth.pages);
    expect(snapshot().selection.objectIds).toEqual([groupId]);
    await command("edit.redo");
    expect(snapshot().pages).toEqual(afterDash.pages);
    expect(snapshot().selection.objectIds).toEqual([groupId]);
    expect(strokeOf(arrowId)).toMatchObject({ strokeWidth: 5, strokeDasharray: "8 6" });
    expect(canRedo()).toBe("false");
  });

  it("leaves a picture in the group alone for line color, fill, width and dash", async () => {
    const { drawing, groupId, rectIds, pictureId } = wideScene();
    await mount(drawing);
    const before = structuredClone(snapshot());
    expect(before.selection.objectIds).toEqual([groupId]);
    const picture = structuredClone(objectOf(pictureId));

    await command("object.style.target.stroke");
    await command("object.color.custom.0000aa");
    await command("object.stroke.width.5");
    await command("object.stroke.dash.dashed");
    await command("object.style.target.fill");
    await command("object.color.custom.aa00aa");

    for (const id of rectIds) {
      expect(strokeOf(id)).toMatchObject({ strokeColor: "#0000aa", strokeWidth: 5, strokeDasharray: "8 6", fillColor: "#aa00aa" });
    }
    expect(objectOf(pictureId)).toEqual(picture);
    expect(objectOf(groupId)).toEqual(before.pages[0]!.objects.find((o) => o.id === groupId));
    expect(snapshot().selection.objectIds).toEqual([groupId]);
  });

  describe("a live drag", () => {
    const sliderBox = { left: 0, right: 200, width: 200, top: 0, bottom: 20, height: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;

    it("of a slider previews, then commits as one Undo entry", async () => {
      const { drawing, rectIds, groupId } = wideScene();
      await mount(drawing);
      const start = structuredClone(snapshot());
      const slider = artToolbar().querySelector<HTMLInputElement>('input[aria-label="Object opacity"]')!;
      expect(slider.disabled).toBe(false);
      slider.getBoundingClientRect = () => sliderBox;

      await pointer(slider, "pointerdown", 100);
      expect(strokeOf(rectIds[0]).opacity).toBe(0.5);
      expect(canUndo(), "a preview is no history entry yet").toBe("false");
      await pointer(slider, "pointermove", 60);
      expect(strokeOf(rectIds[0]).opacity).toBe(0.3);
      expect(strokeOf(rectIds[1]).opacity).toBe(0.3);
      await pointer(slider, "pointerup", 60);
      expect(strokeOf(rectIds[1]).opacity).toBe(0.3);
      expect(snapshot().selection.objectIds).toEqual([groupId]);
      const committed = structuredClone(snapshot());

      expect(canUndo()).toBe("true");
      await command("edit.undo");
      expect(snapshot().pages).toEqual(start.pages);
      expect(canUndo(), "the whole drag was one entry").toBe("false");
      await command("edit.redo");
      expect(snapshot().pages).toEqual(committed.pages);
    });

    it("of the color chooser previews, then commits as one Undo entry", async () => {
      const { drawing, rectIds, groupId } = wideScene();
      await mount(drawing);
      const start = structuredClone(snapshot());
      await command("object.style.target.stroke");
      await act(async () => { artToolbar().querySelector<HTMLButtonElement>('button[aria-label="Open object color picker"]')!.click(); });
      const wheel = container.querySelector<HTMLInputElement>('input[aria-label="System color wheel"]')!;
      const pick = async (color: string, type: "input" | "change") => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(wheel, color);
        wheel.dispatchEvent(new Event(type, { bubbles: true }));
      });

      await pick("#112233", "input");
      await pick("#334455", "input");
      expect(strokeOf(rectIds[0]).strokeColor).toBe("#334455");
      expect(strokeOf(rectIds[1]).strokeColor).toBe("#334455");
      expect(canUndo(), "a preview is no history entry yet").toBe("false");
      await pick("#334455", "change");
      expect(strokeOf(rectIds[1]).strokeColor).toBe("#334455");
      expect(snapshot().selection.objectIds).toEqual([groupId]);
      const committed = structuredClone(snapshot());

      expect(canUndo()).toBe("true");
      await command("edit.undo");
      expect(snapshot().pages).toEqual(start.pages);
      expect(canUndo(), "the whole drag was one entry").toBe("false");
      await command("edit.redo");
      expect(snapshot().pages).toEqual(committed.pages);
    });

    it("of the color chooser, canceled with Escape, restores the document exactly", async () => {
      const { drawing, groupId } = wideScene();
      await mount(drawing);
      const start = structuredClone(snapshot());
      await command("object.style.target.stroke");
      await act(async () => { artToolbar().querySelector<HTMLButtonElement>('button[aria-label="Open object color picker"]')!.click(); });
      const wheel = container.querySelector<HTMLInputElement>('input[aria-label="System color wheel"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(wheel, "#445566");
        wheel.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(snapshot().pages).not.toEqual(start.pages);

      await act(async () => { window.document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
      expect(snapshot().pages).toEqual(start.pages);
      expect(snapshot().selection.objectIds).toEqual([groupId]);
      expect(canUndo()).toBe("false");
      expect(canRedo()).toBe("false");
    });
  });

  describe("the eyedropper with the group selected", () => {
    const withTool = async (drawing: ChemDraftDocument) => {
      await mount(drawing, "tool.art.eyedropper");
      await command("object.style.target.stroke");
    };
    /** What the same click does when the group's art parts are selected one by one. */
    const oneByOne = (drawing: ChemDraftDocument, sourceId: string, partIds: string[]) => {
      const pageId = drawing.pages[0]!.id;
      return applyGraphicObjectEyedropperToSelection(
        applyPatch(drawing, { op: "setSelection", pageId, objectIds: partIds }), sourceId, "stroke", {}, partIds.filter((id) => id !== sourceId));
    };

    it("marks the art parts of the selected group as targets, and nothing outside it", async () => {
      const { drawing, groupId, rectIds, outsideId } = wideScene();
      await withTool(drawing);
      expect(snapshot().selection.objectIds).toEqual([groupId]);
      // The marking is part of the object's chrome, which is drawn in the page's interaction layer.
      const marked = (id: string) => container.querySelector<HTMLElement>(`[data-object-chrome="${id}"] [data-graphic-eyedropper-target]`) !== null;
      for (const id of rectIds) expect(marked(id), `${id} is a target of the click`).toBe(true);
      expect(marked(outsideId), "a graphic outside the group is only the source").toBe(false);
    });

    it("copies a clicked graphic's style to the art parts in the group, as one Undo, and keeps the group selected", async () => {
      const { drawing, groupId, rectIds, outsideId, pictureId } = wideScene();
      await withTool(drawing);
      const before = structuredClone(snapshot());
      await clickObject(outsideId);

      const expected = oneByOne(drawing, outsideId, [...rectIds, pictureId]);
      for (const id of rectIds) {
        expect(strokeOf(id)).toEqual((expected.pages[0]!.objects.find((o) => o.id === id) as GraphicObject).style);
        expect(strokeOf(id)).toMatchObject({ strokeColor: "#aa0000", strokeWidth: 4, strokeDasharray: "8 6" });
      }
      expect(snapshot().selection.objectIds, "the click does not replace the group selection").toEqual([groupId]);
      expect(objectOf(outsideId)).toEqual(before.pages[0]!.objects.find((o) => o.id === outsideId));
      expect(objectOf(pictureId)).toEqual(before.pages[0]!.objects.find((o) => o.id === pictureId));

      await command("edit.undo");
      expect(snapshot().pages).toEqual(before.pages);
      expect(snapshot().selection.objectIds).toEqual([groupId]);
      expect(canUndo(), "one click was one entry").toBe("false");
    });

    it("treats a click on a part inside the selected group as a click on one of several selected parts", async () => {
      const { drawing, groupId, rectIds, outsideId } = wideScene();
      const [rectA, rectB] = rectIds;
      const styled = applyGraphicObjectColorToSelection(drawing, "stroke", "#00aaaa", [rectA]);
      await withTool(styled);
      const before = structuredClone(snapshot());
      await clickObject(rectA);

      const expected = oneByOne(styled, rectA, [rectA, rectB]);
      expect(strokeOf(rectB)).toEqual((expected.pages[0]!.objects.find((o) => o.id === rectB) as GraphicObject).style);
      expect(strokeOf(rectB).strokeColor).toBe("#00aaaa");
      expect(objectOf(rectA)).toEqual(before.pages[0]!.objects.find((o) => o.id === rectA));
      expect(objectOf(outsideId)).toEqual(before.pages[0]!.objects.find((o) => o.id === outsideId));
      expect(snapshot().selection.objectIds).toEqual([groupId]);
      await command("edit.undo");
      expect(snapshot().pages).toEqual(before.pages);
    });

    it("selects the clicked graphic when the group holds no art, as with nothing selected", async () => {
      let drawing = createPhase4Document("No art in group");
      const pageId = drawing.pages[0]!.id;
      const molecule = createNativeSingleBondMolecule(drawing, { x: 100, y: 100 });
      const rect = createNativeArtGraphicObject(drawing, { x: 500, y: 140 }, "tool.art.rect")!;
      drawing = applyPatches(drawing, [molecule, rect].map((object) => ({ op: "addObject" as const, pageId, object })));
      drawing = insertNativeTextObject(drawing, { x: 300, y: 100 }, "label");
      const text = drawing.pages[0]!.objects.find((object) => object.type === "text")!;
      drawing = groupSelectedDocumentObjects(selectDocumentObjects(drawing, pageId, [molecule.id, text.id]));
      await mount(drawing, "tool.art.eyedropper");
      const before = structuredClone(snapshot());
      await clickObject(rect.id);
      expect(snapshot().selection.objectIds).toEqual([rect.id]);
      expect(snapshot().pages).toEqual(before.pages);
    });
  });
});

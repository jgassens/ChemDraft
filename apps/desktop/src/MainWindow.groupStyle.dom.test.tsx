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
  applyGraphicObjectColorToSelection, applyGraphicObjectStrokeStyleToSelection, createNativeArtGraphicObject,
  createNativeSingleBondMolecule, createPhase4Document, groupSelectedDocumentObjects, insertNativeTextObject,
  selectDocumentObjects
} from "./documentWorkflow";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

  const mount = async (drawing: ChemDraftDocument) => {
    await act(async () => root.render(<MainWindow initialDocument={drawing} nativePalette={false}
      initialRulersVisible={false} initialCrosshairsVisible={false} />));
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
});

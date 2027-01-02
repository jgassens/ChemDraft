// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "./MainWindow";
import { createPhase4Document, insertNativeTextObject, selectDocumentObjects } from "./documentWorkflow";
import { saveKeybindingSettings } from "./keybindingSettings";
import { DOM_COMMAND_EVENT } from "./window-manager";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

describe.each(["macos", "windows"] as const)("existing text editing (%s)", platform => {
  let container: HTMLDivElement;
  let root: Root;
  let objectId: string;
  const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;
  let captureDescriptors: Array<PropertyDescriptor | undefined>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    Object.defineProperty(navigator, "platform", { configurable: true, value: platform === "macos" ? "MacIntel" : "Win32" });
    captureDescriptors = captureMethods.map(name => Object.getOwnPropertyDescriptor(Element.prototype, name));
    for (const name of captureMethods) {
      Object.defineProperty(Element.prototype, name, { configurable: true, value: () => false });
    }
    saveKeybindingSettings({ scheme: "chemdraw" });
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    captureMethods.forEach((name, index) => {
      const descriptor = captureDescriptors[index];
      if (descriptor) Object.defineProperty(Element.prototype, name, descriptor);
      else Reflect.deleteProperty(Element.prototype, name);
    });
    Reflect.deleteProperty(navigator, "platform");
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
  });

  async function mount(tool = "tool.select", selected = false, withSecondText = false, empty = false) {
    let doc = createPhase4Document("Text editing");
    if (!empty) {
      doc = insertNativeTextObject(doc, { x: 200, y: 200 }, "Reaction conditions");
      objectId = doc.pages[0].objects.find(object => object.type === "text")!.id;
      if (withSecondText) doc = insertNativeTextObject(doc, { x: 400, y: 300 }, "Other label");
      doc = selectDocumentObjects(doc, doc.pages[0].id, selected ? [objectId] : []);
    }
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: doc, initialActiveToolCommandId: tool, initialCrosshairsVisible: false,
      initialRulersVisible: false, initialPaletteMode: "hidden", nativePalette: true
    })));
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => rect;
    }
  }

  async function menu(commandId: string) {
    await act(async () => {
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } }));
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  const editor = () => container.querySelector<HTMLTextAreaElement>(".text-object-editor");
  function glyph() {
    // Document-order SVG layers paint the glyph; the HTML overlay and top interaction chrome
    // are pointer-transparent. Before editing, elementFromPoint on the visible text hits this
    // text/tspan subtree, whose owning group enables pointer events. Never dispatch to the overlay.
    const text = container.querySelector<SVGElement>(`.page-svg-visual-layer [data-page-svg-object-visual="${objectId}"] text`)!;
    expect(text).not.toBeNull();
    const target = text.querySelector<SVGElement>("tspan") ?? text;
    target.setAttribute("tabindex", "-1");
    return target;
  }

  async function mouse(target: Element, type: string, detail: number) {
    let prevented = false;
    await act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
        buttons: type.endsWith("down") ? 1 : 0, clientX: 220, clientY: 208, detail });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
      prevented = event.defaultPrevented;
    });
    return prevented;
  }

  async function click(target: HTMLElement | SVGElement, count: number) {
    // Mouse pointerdown.detail is zero in real browsers. Model the companion mousedown's
    // default focus action explicitly: untrusted bridge/jsdom events do not perform it.
    const prevented = await mouse(target, "pointerdown", 0);
    if (!prevented) {
      const mousePrevented = await mouse(target, "mousedown", count);
      if (!mousePrevented) await act(async () => target.focus());
    }
    expect(snapshot().document.selection.objectIds).toEqual([objectId]);
    await mouse(target, "pointerup", 0);
    expect(snapshot().document.selection.objectIds).toEqual([objectId]);
    await mouse(target, "mouseup", count);
    await mouse(target, "click", count);
    expect(snapshot().document.selection.objectIds).toEqual([objectId]);
    expect(container.querySelector('[role="status"]')?.textContent).not.toBe("No selection");
  }

  it("keeps resized text wrapped after release, blur, Undo and Redo", async () => {
    await mount("tool.text", true);
    await click(glyph(), 1);
    const before = snapshot().document;
    const text = before.pages[0]!.objects.find(object => object.id === objectId)!;
    const page = container.querySelector<HTMLElement>(".page")!;
    const handle = container.querySelector<HTMLElement>('[data-text-resize-edge="right"]')!;
    const pointer = async (target: Element, type: string, x: number) => {
      await act(async () => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
          buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: text.y + 10 });
        Object.defineProperties(event, { pointerId: { value: 17 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
        target.dispatchEvent(event);
      });
    };
    const renderedLines = () => container.querySelectorAll(
      `.page-svg-visual-layer [data-page-svg-object-visual="${objectId}"] text > tspan[x]`).length;
    await pointer(handle, "pointerdown", text.x + text.width);
    await pointer(page, "pointermove", text.x + 70);
    const previewLines = renderedLines();
    expect(container.querySelectorAll(".text-object-edit-preview text > tspan[x]").length).toBe(previewLines);
    expect(previewLines).toBeGreaterThan(1);
    await pointer(page, "pointerup", text.x + 70);
    await act(async () => { editor()?.blur(); });
    const resized = snapshot().document.pages[0]!.objects.find(object => object.id === objectId)!;
    expect(resized).toMatchObject({ text: "Reaction conditions", width: 70, style: { textBoxSizingMode: "fixed-width" } });
    expect(renderedLines()).toBe(previewLines);
    await act(async () => { await window.__CHEMDRAFT_AGENT__!.command("edit.undo"); });
    expect(snapshot().document.pages[0]!.objects).toEqual(before.pages[0]!.objects);
    expect(renderedLines()).toBe(1);
    await act(async () => { await window.__CHEMDRAFT_AGENT__!.command("edit.redo"); });
    expect(renderedLines()).toBe(previewLines);
  });

  function expectEditing(objectCount = 1) {
    expect(editor()?.value).toBe("Reaction conditions");
    expect(editor()?.closest("[data-object-id]")?.getAttribute("data-object-id")).toBe(objectId);
    expect(document.activeElement).toBe(editor());
    expect(editor()?.selectionStart).toBe("Reaction conditions".length);
    expect(editor()?.selectionEnd).toBe("Reaction conditions".length);
    expect(snapshot().document.pages[0].objects).toHaveLength(objectCount);
  }

  it.each(["tool.select", "tool.text"])("double-clicks the painted glyph with %s without clearing selection", async tool => {
    await mount(tool);
    const target = glyph();
    await click(target, 1);
    await click(target, 2);
    await mouse(target, "dblclick", 2);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expectEditing();
  });

  it("Text-tool single-click edits existing text and survives the default focus action", async () => {
    await mount("tool.text");
    await click(glyph(), 1);
    expectEditing();
  });

  it("shows only the live edit preview, leaving other labels visible and restoring saved text on blur", async () => {
    await mount("tool.text", false, true);
    const visual = () => container.querySelector<SVGGElement>(`[data-page-svg-object-visual="${objectId}"]`)!;
    const otherId = snapshot().document.pages[0].objects.find(object => object.id !== objectId)!.id;
    const otherVisual = () => container.querySelector<SVGGElement>(`[data-page-svg-object-visual="${otherId}"]`)!;
    expect(visual().getAttribute("visibility")).not.toBe("hidden");
    await click(glyph(), 1);
    expectEditing(2);
    expect(visual().getAttribute("visibility")).toBe("hidden");
    expect(visual().style.pointerEvents).toBe("none");
    expect(otherVisual().getAttribute("visibility")).not.toBe("hidden");
    expect(otherVisual().textContent).toContain("Other label");
    expect(container.querySelectorAll(".text-object-edit-preview")).toHaveLength(1);
    expect(container.querySelector(".text-object-edit-preview")?.textContent).toBe("Reaction conditions");

    const input = editor()!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Updated conditions");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector(".text-object-edit-preview")?.textContent).toBe("Updated conditions");
    expect(visual().getAttribute("visibility")).toBe("hidden");
    await act(async () => input.blur());
    expect(editor()).toBeNull();
    expect(container.querySelector(".text-object-edit-preview")).toBeNull();
    expect(visual().getAttribute("visibility")).not.toBe("hidden");
    expect(visual().style.pointerEvents).toBe("auto");
    expect(visual().textContent).toContain("Updated conditions");
    expect(snapshot().document.pages[0].objects).toHaveLength(2);
  });

  it("keeps editing through the second glyph press after Text restores Select", async () => {
    await mount();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true, cancelable: true })); });
    expect(snapshot().activeToolCommandId).toBe("tool.text");
    const target = glyph();
    await click(target, 1);
    expect(snapshot().activeToolCommandId).toBe("tool.select");
    const firstEditor = editor();
    // The glyph is pointer-transparent while editing, so the real second press hits the editor.
    await mouse(firstEditor!, "pointerdown", 0);
    await mouse(firstEditor!, "mousedown", 2);
    await mouse(firstEditor!, "pointerup", 0);
    await mouse(firstEditor!, "mouseup", 2);
    expect(editor()).toBe(firstEditor);
    await mouse(firstEditor!, "dblclick", 2);
    // The second press lands on the open editor, which puts the caret where it was pressed, on
    // the rendered line (docs/plans/textbox-behavior.md C2). Before 1.2.3 jsdom left it at the
    // end only because it has no native textarea hit-testing; a browser moved it too.
    const caretOffset = firstEditor!.selectionStart;
    expect(caretOffset).toBeLessThan("Reaction conditions".length);
    expect(firstEditor!.selectionEnd).toBe(caretOffset);
    await act(async () => firstEditor!.setSelectionRange(19, 19));
    expectEditing();
  });

  it("moving the edit from text A to text B restores A's drawing and hides only B's", async () => {
    await mount("tool.text", false, true);
    const idA = objectId;
    const idB = snapshot().document.pages[0].objects.find(object => object.id !== idA)!.id;
    const visual = (id: string) => container.querySelector<SVGGElement>(`[data-page-svg-object-visual="${id}"]`)!;
    await click(glyph(), 1);
    expectEditing(2);
    expect(visual(idA).getAttribute("visibility")).toBe("hidden");
    await act(async () => editor()!.blur());
    objectId = idB;
    const textB = visual(idB).querySelector<SVGElement>("text")!;
    textB.setAttribute("tabindex", "-1");
    await click(textB.querySelector<SVGElement>("tspan") ?? textB, 1);
    expect(editor()?.closest("[data-object-id]")?.getAttribute("data-object-id")).toBe(idB);
    expect(visual(idB).getAttribute("visibility")).toBe("hidden");
    expect(visual(idA).getAttribute("visibility")).not.toBe("hidden");
    expect(visual(idA).style.pointerEvents).toBe("auto");
    expect(visual(idA).textContent).toContain("Reaction conditions");
  });

  it("shows the saved drawing with the document's text after Undo and Redo once an edit ends", async () => {
    await mount("tool.select");
    const visual = () => container.querySelector<SVGGElement>(`[data-page-svg-object-visual="${objectId}"]`)!;
    const target = glyph();
    await click(target, 1);
    await click(target, 2);
    await mouse(target, "dblclick", 2);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const input = editor()!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Updated conditions");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Ending the edit with a press on empty canvas is the commit path that records history.
    for (const type of ["pointerdown", "pointerup"]) {
      await act(async () => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
          buttons: type === "pointerdown" ? 1 : 0, clientX: 500, clientY: 450 });
        Object.defineProperties(event, { pointerId: { value: 9 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
        container.querySelector(".page")!.dispatchEvent(event);
      });
    }
    expect(editor()).toBeNull();
    expect(visual().textContent).toContain("Updated conditions");
    // Typing replaces the present document without a history entry, so Undo/Redo may be no-ops
    // here; either way the saved drawing must be visible and match the document's text.
    const expectSavedDrawing = () => {
      expect(editor()).toBeNull();
      expect(container.querySelector(".text-object-edit-preview")).toBeNull();
      expect(visual().getAttribute("visibility")).not.toBe("hidden");
      expect(visual().style.pointerEvents).toBe("auto");
      const saved = snapshot().document.pages[0].objects.find(object => object.id === objectId) as { text?: string };
      expect(visual().textContent).toContain(saved.text);
    };
    await menu("edit.undo");
    expectSavedDrawing();
    await menu("edit.redo");
    expectSavedDrawing();
    expect(visual().textContent).toContain("Updated conditions");
  });

  it.each(["command", "T"])("creates a second text after activating Text by %s with text selected", async activation => {
    await mount("tool.select", true);
    const originalText = snapshot().document.pages[0].objects[0];
    await act(async () => {
      if (activation === "command") await window.__CHEMDRAFT_AGENT__!.command("tool.text");
      else window.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true, cancelable: true }));
    });
    expect(snapshot().activeToolCommandId).toBe("tool.text");
    expect(editor()).toBeNull();
    expect(snapshot().document.selection.objectIds).toEqual([objectId]);
    await act(async () => {
      const event = new MouseEvent("pointerdown", { bubbles: true, cancelable: true,
        button: 0, buttons: 1, clientX: 400, clientY: 350 });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      container.querySelector(".page")!.dispatchEvent(event);
    });
    const newEditor = editor()!;
    expect(newEditor).not.toBeNull();
    expect(newEditor.value).toBe("Text");
    // The new box is open in its own editor; untouched, it is not in the document yet (emptyTextBox.dom.test.tsx).
    const newId = newEditor.closest("[data-object-id]")?.getAttribute("data-object-id");
    expect(newId).toBeTruthy();
    expect(newId).not.toBe(objectId);
    expect(snapshot().document.pages[0].objects.filter(object => object.type === "text")).toEqual([originalText]);
    expect(document.activeElement).toBe(newEditor);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(newEditor, "New conditions");
      newEditor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const texts = snapshot().document.pages[0].objects.filter(object => object.type === "text");
    expect(texts).toHaveLength(2);
    expect(texts.find(object => object.id === objectId)).toEqual(originalText);
    expect(texts.find(object => object.id !== objectId)).toMatchObject({ type: "text", id: newId, text: "New conditions" });
    expect(editor()).toBe(newEditor);
    await act(async () => { newEditor.blur(); });
    const objects = snapshot().document.pages[0].objects;
    expect(objects).toHaveLength(2);
    expect(objects.find(object => object.id === objectId)).toEqual(originalText);
    expect(objects.find(object => object.id !== objectId)).toMatchObject({ type: "text", text: "New conditions" });
  });

  it("keeps one undo entry per text box after editing an earlier one (Alpha, Beta, edit Alpha)", async () => {
    await mount("tool.select", false, false, true);
    const texts = () => snapshot().document.pages[0].objects.filter(object => object.type === "text") as Array<{ id: string; text: string }>;
    const pagePress = async (x: number, y: number) => act(async () => {
      const event = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: x, clientY: y });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      container.querySelector(".page")!.dispatchEvent(event);
    });
    const type = async (value: string) => {
      const field = editor()!;
      expect(field).not.toBeNull();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const textTool = async () => {
      await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true, cancelable: true })); });
      expect(snapshot().activeToolCommandId).toBe("tool.text");
    };
    const undo = async () => act(async () => {
      const options = { key: "z", code: "KeyZ", bubbles: true, cancelable: true,
        metaKey: platform === "macos", ctrlKey: platform === "windows" };
      window.dispatchEvent(new KeyboardEvent("keydown", options));
      window.dispatchEvent(new KeyboardEvent("keyup", options));
    });
    const find = (id: string) => texts().find(object => object.id === id);

    // Place and type 'Alpha', then end the edit by clicking empty page.
    await textTool();
    await pagePress(200, 200);
    await type("Alpha");
    await pagePress(100, 500);
    expect(editor()).toBeNull();
    const alphaId = texts()[0].id;

    // Place and type 'Beta', then end the edit by clicking empty page.
    await textTool();
    await pagePress(400, 350);
    await type("Beta");
    await pagePress(100, 500);
    expect(editor()).toBeNull();
    const betaId = texts().find(object => object.id !== alphaId)!.id;
    expect(texts().map(object => object.text).sort()).toEqual(["Alpha", "Beta"]);

    // Edit 'Alpha' into 'Alpha123': double-click, type, click empty page.
    objectId = alphaId;
    const target = glyph();
    await click(target, 1);
    await click(target, 2);
    await mouse(target, "dblclick", 2);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(editor()?.value).toBe("Alpha");
    await type("Alpha123");
    await pagePress(100, 500);
    expect(editor()).toBeNull();
    expect(find(alphaId)?.text).toBe("Alpha123");

    // Undo 1: the edit alone is reverted; Beta stays.
    await undo();
    expect(find(betaId)?.text).toBe("Beta");
    expect(find(alphaId)?.text).toBe("Alpha");

    // Undo 2: Beta is gone; Alpha remains.
    await undo();
    expect(find(betaId)).toBeUndefined();
    expect(find(alphaId)?.text).toBe("Alpha");

    // Undo 3: Alpha is gone.
    await undo();
    expect(texts()).toHaveLength(0);
  });
});

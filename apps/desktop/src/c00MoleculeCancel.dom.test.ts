// @vitest-environment jsdom

import { type ChemDraftDocument } from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MainWindow } from "./MainWindow";
import { applyNativeTemplateToolAtPoint, createPhase4Document } from "./documentWorkflow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pageRect = {
  x: 0,
  y: 0,
  left: 0,
  top: 0,
  right: 792,
  bottom: 612,
  width: 792,
  height: 612,
  toJSON: () => ({})
} as DOMRect;

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe("C-00 molecule-only resize/rotate cancellation", () => {
  let container: HTMLDivElement;
  let root: Root;
  let originalResizeObserver: typeof ResizeObserver | undefined;
  let originalRequestAnimationFrame: typeof requestAnimationFrame | undefined;
  let originalCancelAnimationFrame: typeof cancelAnimationFrame | undefined;
  const captures = new Map<number, Element>();
  const originalCaptureMethods = {
    set: Element.prototype.setPointerCapture,
    release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    originalResizeObserver = globalThis.ResizeObserver;
    originalRequestAnimationFrame = globalThis.requestAnimationFrame;
    originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
    globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;
    globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 0);
    globalThis.cancelAnimationFrame = (handle: number) => window.clearTimeout(handle);
    captures.clear();
    Element.prototype.setPointerCapture = function(pointerId) { captures.set(pointerId, this); };
    Element.prototype.releasePointerCapture = function(pointerId) { captures.delete(pointerId); };
    Element.prototype.hasPointerCapture = function(pointerId) { return captures.get(pointerId) === this; };
    window.history.replaceState(null, "", "/?agentBridge=1&artStyleQa=0");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    Element.prototype.setPointerCapture = originalCaptureMethods.set;
    Element.prototype.releasePointerCapture = originalCaptureMethods.release;
    Element.prototype.hasPointerCapture = originalCaptureMethods.has;
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    if (originalResizeObserver) globalThis.ResizeObserver = originalResizeObserver;
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
    if (originalRequestAnimationFrame) globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
    if (originalCancelAnimationFrame) globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
    else Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
  });

  async function renderMainWindow(initialDocument: ChemDraftDocument) {
    await act(async () => {
      root.render(createElement(MainWindow, {
        initialDocument,
        initialActiveToolCommandId: "tool.select",
        initialCrosshairsVisible: false,
        initialPaletteMode: "hidden",
        initialRulersVisible: false,
        nativePalette: true
      }));
    });
    pageElement().getBoundingClientRect = () => pageRect;
    await act(async () => { await Promise.resolve(); });
  }

  function pageElement(): HTMLElement {
    const page = container.querySelector<HTMLElement>(".page");
    if (!page) throw new Error("Expected rendered page.");
    return page;
  }

  function dispatchPointer(
    target: EventTarget,
    type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
    point: { x: number; y: number },
    pointerId: number
  ) {
    const event = new MouseEvent(type, {
      bubbles: true,
      button: 0,
      buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
      cancelable: true,
      clientX: point.x,
      clientY: point.y,
      detail: 1
    });
    Object.defineProperties(event, {
      isPrimary: { value: true },
      pointerId: { value: pointerId },
      pointerType: { value: "mouse" }
    });
    target.dispatchEvent(event);
    if (type === "pointerup" || type === "pointercancel") captures.delete(pointerId);
  }

  async function holdShiftForRotationHandles() {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Shift", shiftKey: true }));
    });
  }

  function snapshotDocument() {
    const bridge = window.__CHEMDRAFT_AGENT__;
    if (!bridge) throw new Error("Expected agent bridge.");
    return bridge.snapshot().document;
  }

  async function command(id: string) {
    await act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });
  }

  function canHistory(direction: "undo" | "redo") {
    return container.querySelector(`[data-can-${direction}="true"]`) !== null;
  }

  async function historyStacks() {
    const past: ChemDraftDocument[] = [];
    const future: ChemDraftDocument[] = [];
    while (canHistory("undo")) {
      await command("edit.undo");
      past.push(snapshotDocument());
    }
    for (let i = 0; i < past.length; i++) await command("edit.redo");
    while (canHistory("redo")) {
      await command("edit.redo");
      future.push(snapshotDocument());
    }
    for (let i = 0; i < future.length; i++) await command("edit.undo");
    return { past, future };
  }

  it.each([
    ["resize", "escape"], ["resize", "pointercancel"],
    ["rotate", "escape"], ["rotate", "pointercancel"]
  ] as const)("a molecule-only %s gesture is rolled back by %s", async (gesture, cancel) => {
    const seeded = applyNativeTemplateToolAtPoint(createPhase4Document("C-00 molecule cancel"),
      { x: 300, y: 300 }, "benzene");
    await renderMainWindow(seeded);
    if (gesture === "rotate") await holdShiftForRotationHandles();
    for (let i = 0; i < 5; i++) await command("layout.rotate90");
    await command("edit.undo");
    const historyBefore = await historyStacks();
    expect(historyBefore.past.length).toBeGreaterThan(0);
    expect(historyBefore.future.length).toBeGreaterThan(0);
    const before = snapshotDocument();
    expect(before.selection.objectIds.length).toBe(1);
    const molecule = before.pages[0]!.objects.find(object => object.type === "molecule");
    expect(molecule).toBeDefined();
    expect(before.selection.objectIds).toEqual([molecule!.id]);
    expect(before.pages[0]!.objects.filter(object => object.type !== "molecule")).toEqual([]);

    const handle = gesture === "resize"
      ? container.querySelector<HTMLButtonElement>('[data-object-resize-corner="bottom-right"]')
      : container.querySelector<HTMLButtonElement>('[data-selection-rotate-handle="true"]');
    if (!handle) throw new Error(`Expected ${gesture} handle.`);
    const rect = handle.getBoundingClientRect();
    const start = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const end = { x: start.x + 80, y: start.y + 50 };
    const pointerId = 91;

    await act(async () => { dispatchPointer(handle, "pointerdown", start, pointerId); });
    await act(async () => {
      dispatchPointer(pageElement(), "pointermove", end, pointerId);
      await new Promise(resolve => window.setTimeout(resolve, 10));
    });
    // Prove the gesture-specific drag is live: its own readout is shown and the preview changed the document.
    const readoutSelector = gesture === "resize"
      ? '[data-object-resize-readout="true"]'
      : '[data-rotate-readout="true"]';
    expect(container.querySelector(readoutSelector)).not.toBeNull();
    expect(snapshotDocument()).not.toEqual(before);

    await act(async () => {
      if (cancel === "escape") {
        window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }));
      } else {
        dispatchPointer(pageElement(), "pointercancel", end, pointerId);
      }
      await new Promise(resolve => window.setTimeout(resolve, 10));
    });
    expect(snapshotDocument()).toEqual(before);
    expect(snapshotDocument().selection).toEqual(before.selection);
    expect(canHistory("undo")).toBe(true);
    expect(canHistory("redo")).toBe(true);
    expect(container.querySelector('[data-art-transform-preview="true"]')).toBeNull();
    expect(container.querySelector('[data-object-move-preview="true"]')).toBeNull();

    await act(async () => {
      dispatchPointer(pageElement(), "pointermove", { x: end.x + 30, y: end.y + 30 }, pointerId);
      dispatchPointer(pageElement(), "pointerup", end, pointerId);
      await new Promise(resolve => window.setTimeout(resolve, 10));
    });
    expect(snapshotDocument()).toEqual(before);
    expect(canHistory("undo")).toBe(true);
    expect(canHistory("redo")).toBe(true);
    expect(await historyStacks()).toEqual(historyBefore);
  });
});

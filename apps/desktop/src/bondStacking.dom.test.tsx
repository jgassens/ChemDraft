// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject, Point } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import { createPhase4Document, insertNativeSingleBondMolecule } from "./documentWorkflow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const molecules = (document: ChemDraftDocument) =>
  document.pages[0].objects.filter((object): object is MoleculeObject => object.type === "molecule");

describe("existing-bond drags match bond clicks", () => {
  let root: Root;
  let container: HTMLDivElement;
  let descriptors: Array<PropertyDescriptor | undefined>;
  const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0));
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
    descriptors = captureMethods.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    for (const name of captureMethods) Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true, value: name === "hasPointerCapture" ? () => false : () => {}
    });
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
    captureMethods.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, name);
    });
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
  });

  const current = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";

  async function mount(tool: string, key: string) {
    const initialDocument = insertNativeSingleBondMolecule(createPhase4Document("Existing bond drag"), { x: 240, y: 240 });
    await act(async () => root.render(createElement(MainWindow, {
      key,
      initialDocument,
      initialActiveToolCommandId: tool,
      initialCrosshairsVisible: false,
      initialRulersVisible: false,
      initialPaletteMode: "hidden",
      nativePalette: true
    })));
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => rect;
    }
  }

  async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point, target: Element) {
    await act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: point.x,
        clientY: point.y
      });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
  }

  async function exercise(tool: string, gesture: "click" | "drag") {
    await mount(tool, `${tool}-${gesture}`);
    const before = molecules(current());
    const molecule = before[0]!;
    const source = molecule.atoms[0]!;
    const targetAtom = molecule.atoms[1]!;
    const midpoint = { x: (source.x + targetAtom.x) / 2, y: (source.y + targetAtom.y) / 2 };
    const wrapper = container.querySelector<HTMLElement>(`[data-object-id="${molecule.id}"]`)!;
    await pointer("pointerdown", gesture === "click" ? midpoint : source, wrapper);
    if (gesture === "drag") {
      await pointer("pointermove", targetAtom, wrapper);
      expect(container.querySelector(".native-freeform-target-atom")).not.toBeNull();
      expect(container.querySelector(".native-freeform-endpoint")).toBeNull();
      await pointer("pointerup", targetAtom, wrapper);
    } else {
      await pointer("pointerup", midpoint, wrapper);
    }
    const after = molecules(current());
    const statusText = status();
    await act(async () => { await window.__CHEMDRAFT_AGENT__!.command("edit.undo"); });
    const restored = molecules(current());
    const undoStatus = status();
    expect(restored).toEqual(before);
    expect(container.querySelector('[data-can-undo="true"]')).toBeNull();
    return { after, statusText, undoStatus };
  }

  it.each(["tool.bond", "tool.doubleBond", "tool.wedgeBond", "tool.hashedBond"])(
    "%s has the click's drawing, status and undo entry",
    async tool => {
      const clicked = await exercise(tool, "click");
      const dragged = await exercise(tool, "drag");
      expect(dragged.after).toEqual(clicked.after);
      expect(dragged.statusText).toBe(clicked.statusText);
      expect(dragged.undoStatus).toBe(clicked.undoStatus);
    }
  );
});

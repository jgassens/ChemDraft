// @vitest-environment jsdom
// A quit asked for while the rotate box has the floating windows hidden. The quit request ends the
// open entry the way it ends every entry (it is rolled back, never kept: a quit snapshot keeps only
// what the person committed), so the windows come back once, before the "Save changes?" question.
// Canceling the quit changes nothing more, and the next box hides and restores as usual.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { createSmilesMolecule } from "@chemdraft/document-workflow-core";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { setNativePromptProvider, type NativePromptOptions } from "./nativePrompt";
import { saveAskToSaveBeforeQuit } from "./quitSettings";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "./window-manager";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  /** Rust's counter: the first acquisition hides the windows, the last release restores them. */
  depth: 0,
  lowest: 0,
  windows: [] as string[],
  promptQuit: undefined as undefined | ((id: number) => Promise<void>),
  cancelQuit: vi.fn(async (_id: number) => "cancelled"),
  confirmQuit: vi.fn()
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), isTauri: () => true, invoke: native.invoke
}));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./plugins/rdkitAppLoader", () => ({ loadRdkitWithAppLoader: (load: () => Promise<unknown>) => load() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
vi.mock("./window-manager", async original => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => true,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => {},
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {},
  listenForQuitFlushRequest: async () => () => {},
  listenForQuitPromptRequest: async (handler: (id: number) => Promise<void>) => {
    native.promptQuit = handler; return () => { native.promptQuit = undefined; };
  },
  listenForQuitSettings: async () => () => {},
  setQuitPromptEnabled: async () => {},
  prepareQuitPrompt: async () => true,
  resumeQuitAfterPrompt: async () => true,
  reportQuitPromptShowing: async () => true,
  cancelQuit: native.cancelQuit,
  confirmPromptedQuit: native.confirmQuit
}));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rotationPopover = "[data-rotation-input-popover]";

describe.each(["macos", "windows"] as const)("a canceled quit with the rotate box open (%s)", platform => {
  let container: HTMLDivElement;
  let root: Root;
  let pendingPrompt: { prompt: NativePromptOptions; resolve: (id: string) => void } | undefined;
  let restorePrompt: () => void;
  const formRect = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");

  function drawing(): ChemDraftDocument {
    const doc = createPhase4Document("Quit with a box");
    const molecule = createSmilesMolecule(doc, { x: 200, y: 200 }, depictSmiles2D("CCO"), "CCO") as MoleculeObject;
    molecule.id = "rotate-me";
    doc.pages[0].objects = [molecule];
    doc.selection.objectIds = [molecule.id];
    return doc;
  }
  beforeEach(async () => {
    native.invoke.mockReset().mockImplementation(async (command: string, args?: unknown) => {
      if (command === "document_canvas_occlusion") {
        return { documentFrame: { x: 0, y: 0, width: 1000, height: 700 }, webviewOffset: [0, 0], screenUnitsPerCssPixel: 1,
          clientSize: [window.innerWidth, window.innerHeight], coveringRects: [{ x: 280, y: 190, width: 100, height: 50 }], positionsKnown: true };
      }
      if (command === "suspend_toolset_windows") {
        if ((args as { suspended: boolean }).suspended) { if (native.depth++ === 0) native.windows.push("hide"); }
        else { native.lowest = Math.min(native.lowest, native.depth - 1); if (--native.depth === 0) native.windows.push("restore"); }
      }
      return null;
    });
    native.depth = 0;
    native.lowest = 0;
    native.windows = [];
    native.cancelQuit.mockClear();
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const [left, top, width, height] = this.matches(rotationPopover) ? [300, 200, 120, 28] : [0, 0, 0, 0];
      return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) };
    };
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    for (const method of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) {
      Object.defineProperty(Element.prototype, method, { configurable: true, value: () => false });
    }
    pendingPrompt = undefined;
    restorePrompt = setNativePromptProvider(prompt => new Promise(resolve => { pendingPrompt = { prompt, resolve }; }));
    saveAskToSaveBeforeQuit(true);
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root.render(<MainWindow initialDocument={drawing()} initialActiveToolCommandId="tool.select"
      initialPaletteMode="hidden" initialCrosshairsVisible={false} initialRulersVisible={false} nativePalette={false}
      shortcutPlatform={platform} />));
  });
  afterEach(async () => {
    restorePrompt();
    await act(async () => root.unmount());
    container.remove();
    if (formRect) Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", formRect);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const method of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) Reflect.deleteProperty(Element.prototype, method);
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
  });

  const command = (commandId: string) => act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
  const settle = (ms = 0) => act(async () => { await new Promise(done => setTimeout(done, ms)); });
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  const field = () => container.querySelector<HTMLInputElement>('[aria-label="Z rotation degrees"]');
  async function openBox() {
    await command("layout.rotateMolecule");
    expect(container.querySelector(rotationPopover)).not.toBeNull();
    await act(async () => { await vi.waitFor(() => expect(native.depth).toBe(1)); });
  }

  it("the quit request ends the box (windows back once), the cancel adds nothing, and the next box works", async () => {
    await command("layout.rotate90"); // the document has unsaved work, so quitting asks
    const afterRotate90 = structuredClone(snapshot().document);
    await openBox();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), "30");
      field()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(native.windows).toEqual(["hide"]);
    await act(async () => { await native.promptQuit!(1); });
    await settle(30);
    expect(pendingPrompt?.prompt.title).toBe("Save changes before quitting?");
    expect(container.querySelector(rotationPopover)).toBeNull();
    // The entry's hold is gone and the question's own suspension (a message box nests on the same
    // counter) holds the windows: one level, never released twice.
    expect(native.depth).toBe(1);
    // Cancel the quit: the entry stays rolled back, and the windows come back once.
    await act(async () => { pendingPrompt!.resolve("cancel"); });
    await settle(30);
    expect(native.cancelQuit).toHaveBeenCalledTimes(1);
    expect(native.confirmQuit).not.toHaveBeenCalled();
    expect(snapshot().document).toEqual(afterRotate90);
    expect(native.depth).toBe(0);
    expect(native.windows.at(-1)).toBe("restore");
    const transitions = native.windows.length;
    // The document window is usable again: a new box hides and restores once more.
    await openBox();
    expect(native.windows).toHaveLength(transitions + 1);
    await act(async () => container.querySelector(rotationPopover)!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await settle(30);
    expect(native.depth).toBe(0);
    expect(native.windows.at(-1)).toBe("restore");
    expect(native.windows).toHaveLength(transitions + 2);
    // The counter never went below zero: nothing was released twice.
    expect(native.lowest).toBeGreaterThanOrEqual(0);
  });
});

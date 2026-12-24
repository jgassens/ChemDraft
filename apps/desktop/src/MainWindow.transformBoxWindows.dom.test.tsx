// @vitest-environment jsdom
// The typed rotate box in the real document window, with floating windows over it. The windows hide
// while the box is open and come back, exactly once, on every way the entry ends. A window the person
// opens first ends the entry (the typed value kept, one Undo step) and waits for the windows to be back.
// Typing, Enter, Escape and Undo are as on main; the existing suites of both boxes pin that.
//
// jsdom has no layout and no native side. The box has a fixed place. The page starts in browser mode
// and tests enable native menus, toolbar events and focus as needed.
//
// The native restore is a promise the test holds. A window opener must not run before it settles, so the
// mock records "restore started" when the call arrives and "restore finished" only when the held promise
// has settled, next to each opener's own command: an opener that does not wait shows up in that order.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { createSmilesMolecule } from "@chemdraft/document-workflow-core";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { createToolsetToggleCommandId } from "@chemdraft/toolset-registry";
import { MainWindow } from "./MainWindow";
import { moleculeStructureBondStrokeWidthCommandId, PAGE_CUSTOM_SIZE_COMMAND_ID, PREFERENCES_COMMAND_ID } from "./commands";
import { createPhase4Document, nativeMoleculeTransformState } from "./documentWorkflow";
import { PLUGIN_DIAGNOSTICS_COMMAND_ID } from "./plugins/pluginMenuModel";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { readFileSync } from "node:fs";
import { TOGGLE_OPEN_WARNINGS_COMMAND_ID } from "./openWarnings";
import {
  DEFAULT_TOOLSET_ID, DOM_COMMAND_EVENT, PALETTE_COMMAND_COMMIT_EVENT, PALETTE_SETTLE_REQUEST_EVENT,
  PALETTE_SETTLE_TIMEOUT_MS, PALETTE_SETTLED_EVENT, TOOLSET_CUSTOMIZE_MODE_EVENT
} from "./window-manager";

const native = vi.hoisted(() => ({
  tauri: false,
  desktop: false,
  invoke: vi.fn(),
  emit: vi.fn(),
  focus: vi.fn(async () => {}),
  onHide: undefined as (() => void) | undefined,
  /** What the native side reads: a floating window over the box, or none. */
  covering: true,
  /** The restore (`suspend_toolset_windows`, `suspended: false`) answers only once this settles. */
  restoreGate: undefined as Promise<void> | undefined,
  /** Lets the held restore answer; undefined when none is held. */
  releaseRestore: undefined as (() => void) | undefined,
  /** A toolbar window opens or closes (`*_toolset_window`) only once this settles, as a real window answers late. */
  toolsetGate: undefined as Promise<void> | undefined,
  /** What `open_toolset_window` answers: the window opens, answers `open: false`, or rejects. */
  openToolset: "opens" as "opens" | "refuses" | "rejects",
  /** The order things happened in: "hide", "restore started", "restore finished", and each opener's command. */
  log: [] as string[]
}));
/**
 * The commands that show a floating window: a hosted dialog, Preferences, a plugin panel, a toolbar. The
 * plugin panel command also publishes a snapshot to a panel that is already open (`publication`); only an
 * opening (`request`) is an opener.
 */
const OPENER_COMMANDS = ["dialog_open", "toggle_preferences_window", "open_plugin_panel_window", "open_toolset_window", "close_toolset_window",
  "file_warnings_open"];
const isOpening = (command: string, args?: { request?: unknown }) =>
  OPENER_COMMANDS.includes(command) && (command !== "open_plugin_panel_window" || args?.request !== undefined);
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), isTauri: () => native.tauri, invoke: native.invoke,
  Channel: class { onmessage: unknown }
}));
vi.mock("./window-manager", async original => ({
  ...await original<typeof import("./window-manager")>(), isDesktopRuntime: () => native.desktop, focusCurrentWindowAndWebview: native.focus
}));
vi.mock("@tauri-apps/api/event", async original => ({
  ...await original<typeof import("@tauri-apps/api/event")>(), emit: native.emit,
  listen: async (name: string, receive: (event: { payload: string }) => void) => {
    const listener = (event: Event) => receive({ payload: (event as CustomEvent<string>).detail });
    window.addEventListener(name, listener);
    return () => window.removeEventListener(name, listener);
  }
}));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./plugins/rdkitAppLoader", () => ({ loadRdkitWithAppLoader: (load: () => Promise<unknown>) => load() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rotationPopover = "[data-rotation-input-popover]";

describe.each(["macos", "windows"] as const)("floating windows over the rotate box (%s)", platform => {
  let container: HTMLDivElement;
  let root: Root | undefined;
  const pointerMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;
  const pointerDescriptors = pointerMethods.map(method => Object.getOwnPropertyDescriptor(Element.prototype, method));
  const formRect = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");

  function drawing(): ChemDraftDocument {
    const doc = createPhase4Document("Numeric entry");
    const molecule = createSmilesMolecule(doc, { x: 200, y: 200 }, depictSmiles2D("CCO"), "CCO") as MoleculeObject;
    molecule.id = "rotate-me";
    doc.pages[0].objects = [molecule];
    doc.selection.objectIds = [molecule.id];
    return doc;
  }

  beforeEach(() => {
    native.tauri = false;
    native.desktop = false;
    native.onHide = undefined;
    native.emit.mockReset();
    native.focus.mockReset();
    native.covering = true;
    native.restoreGate = undefined;
    native.releaseRestore = undefined;
    native.toolsetGate = undefined;
    native.openToolset = "opens";
    native.log = [];
    native.invoke.mockReset().mockImplementation(async (command: string, args?: {
      suspended?: boolean; toolsetId?: string; request?: unknown; items?: Array<{ label?: string; id?: string }>
    }) => {
      if (command === "popup_canvas_context_menu") return args?.items?.find(item => item.label === "Rotate molecule…")?.id;
      if (command === "document_canvas_occlusion") {
        return { documentFrame: { x: 0, y: 0, width: 1000, height: 700 }, webviewOffset: [0, 0], screenUnitsPerCssPixel: 1,
          clientSize: [window.innerWidth, window.innerHeight], // the client area is the page: no menu bar inside it
          // A toolbar over the box, which is drawn at client (300, 200) and 120 x 28.
          coveringRects: native.covering ? [{ x: 280, y: 190, width: 100, height: 50 }] : [], positionsKnown: true };
      }
      if (command === "suspend_toolset_windows") {
        if (args?.suspended) {
          native.log.push("hide");
          native.onHide?.();
        }
        else {
          native.log.push("restore started");
          await native.restoreGate; // undefined: the windows are back at once
          native.log.push("restore finished");
        }
      } else if (isOpening(command, args)) {
        native.log.push(command);
      }
      if (command === "dialog_open") return { hostId: "opaque", windowLabel: "fixture-window" };
      if (command === "window_logical_position") return { x: 10, y: 20 }; // the native warnings list anchors to it
      if (command.endsWith("_toolset_window")) {
        await native.toolsetGate;
        if (command === "open_toolset_window" && native.openToolset === "rejects") throw new Error("The Main toolbar window could not be created");
        return { toolsetId: args?.toolsetId, open: command.startsWith("open") && native.openToolset !== "refuses", focused: false };
      }
      return null;
    });
    // The box has a place on the screen; everything else keeps jsdom's empty layout.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const [left, top, width, height] = this.matches(rotationPopover) ? [300, 200, 120, 28] : [0, 0, 0, 0];
      return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) };
    };
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    for (const method of pointerMethods) {
      Object.defineProperty(Element.prototype, method, { configurable: true,
        value: method === "hasPointerCapture" ? () => false : () => {} });
    }
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    // A restore still held would leave the shared hold waiting for it, and every later test with it.
    native.releaseRestore?.();
    if (root) await act(async () => root!.unmount());
    root = undefined;
    container.remove();
    native.tauri = false;
    vi.useRealTimers();
    if (formRect) Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", formRect);
    delete window.__CHEMDRAFT_AGENT__;
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    pointerMethods.forEach((method, index) => {
      const descriptor = pointerDescriptors[index];
      if (descriptor) Object.defineProperty(Element.prototype, method, descriptor);
      else Reflect.deleteProperty(Element.prototype, method);
    });
  });

  async function mount(nativePalette = false) {
    await act(async () => root!.render(<MainWindow initialDocument={drawing()} initialActiveToolCommandId="tool.select"
      initialPaletteMode="hidden" initialRulersVisible={false} initialCrosshairsVisible={false}
      nativePalette={nativePalette} shortcutPlatform={platform as ShortcutPlatform} />));
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
  }
  const bridge = () => window.__CHEMDRAFT_AGENT__!;
  const molecule = () => bridge().snapshot().document.pages[0].objects.find(object => object.id === "rotate-me") as MoleculeObject;
  const canUndo = () => container.querySelector("main")?.getAttribute("data-can-undo");
  const command = (commandId: string) => act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
  const settle = (ms = 0) => act(async () => { await new Promise(done => setTimeout(done, ms)); });
  const field = () => container.querySelector<HTMLInputElement>('[aria-label="Z rotation degrees"]');
  /** The calls the hold and the window openers make; the page's unrelated native chatter is left out. */
  const names = () => native.invoke.mock.calls.map(([name, args]) =>
    name === "suspend_toolset_windows" ? ((args as { suspended: boolean }).suspended ? "hide" : "restore") : name as string)
    .filter(name => ["hide", "restore", "document_canvas_occlusion", "toggle_preferences_window", "open_toolset_window", "close_toolset_window"].includes(name));
  const count = (name: string) => names().filter(entry => entry === name).length;
  /** From now on the windows come back only when the returned function is called. */
  function holdRestore(): () => void {
    native.restoreGate = new Promise<void>(done => { native.releaseRestore = done; });
    return native.releaseRestore!;
  }
  /**
   * Runs `open`, a command that opens a floating window, while a box is open and the windows are hidden,
   * with the native restore held. The box ends and the windows are asked to come back, and nothing opens
   * (`opens` are its native commands) until the restore has answered; once it has, the window opens.
   */
  async function openWhileRestoreIsHeld(open: () => Promise<void>, opens: readonly string[]) {
    const release = holdRestore();
    await open();
    await settle(30);
    expect(container.querySelector(rotationPopover)).toBeNull();
    expect(native.log).toContain("restore started");
    expect(native.log).not.toContain("restore finished");
    expect(native.log.filter(entry => opens.includes(entry))).toEqual([]);
    release();
    await settle(30);
    const finished = native.log.indexOf("restore finished");
    expect(finished).toBeGreaterThan(-1);
    expect(native.log.findIndex(entry => opens.includes(entry))).toBeGreaterThan(finished);
  }

  async function type(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), value);
      field()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  /** Rotate Molecule…, with a native side present and a toolbar over the box. */
  async function openHiddenBox() {
    native.tauri = true;
    await command("layout.rotateMolecule");
    expect(container.querySelector(rotationPopover)).not.toBeNull();
    // The reading and the hide are asynchronous, and the first one loads the Tauri module.
    await act(async () => { await vi.waitFor(() => expect(count("hide")).toBe(1)); });
    expect(count("restore")).toBe(0);
  }
  const submit = () => act(async () => { container.querySelector(rotationPopover)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  const escape = () => act(async () => { container.querySelector(rotationPopover)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });

  describe("Rotate molecule and the toolbar keyboard", () => {
    const requests = () => native.emit.mock.calls.filter(([event]) => event === PALETTE_SETTLE_REQUEST_EVENT);
    const answer = (id: string) => window.dispatchEvent(new CustomEvent(PALETTE_SETTLED_EVENT, { detail: id }));
    const rotate = () => command("layout.rotateMolecule");
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const sendWidth = () => window.dispatchEvent(new CustomEvent(PALETTE_COMMAND_COMMIT_EVENT, { detail: {
      commandId: moleculeStructureBondStrokeWidthCommandId(3),
      moleculeTargets: { moleculeObjectIds: ["rotate-me"], atomTargets: [], atomLabelTargets: [], bondTargets: [], ringTargets: [] }
    } }));
    async function startWaiting() {
      await rotate();
      await advance(0);
      expect(field()).toBeNull();
      expect(requests()).toHaveLength(1);
      return requests()[0]![1] as string;
    }

    beforeEach(async () => {
      vi.useFakeTimers();
      await mount(true);
      native.desktop = true;
      native.tauri = true;
      vi.spyOn(document, "hasFocus").mockReturnValue(false);
    });

    it.each([true, false])("keeps the box open after a waiting Line width, then undoes 45 before the width (covered: %s)", async covering => {
      native.covering = covering;
      const before = molecule();
      let focusedAtRaise = false;
      native.focus.mockImplementationOnce(async () => { focusedAtRaise = document.activeElement === field(); });
      let dirty = true;
      const settleWidth = () => {
        if (!dirty) return;
        dirty = false;
        native.log.push(field() ? "width while open" : "width before opening");
        sendWidth();
      };
      // On the old path the menu left the keyboard in Settings. Hiding it caused the blur and the first commit.
      native.onHide = settleWidth;
      native.emit.mockImplementation(async (event, id) => {
        if (event !== PALETTE_SETTLE_REQUEST_EVENT) return;
        settleWidth();
        answer(id);
      });
      const scale = (bridge().snapshot().viewport as { scale: number }).scale;
      await act(async () => {
        const object = container.querySelector(".native-molecule-object")!;
        const rightClick = { bubbles: true, cancelable: true, button: 2, clientX: before.atoms[0].x * scale, clientY: before.atoms[0].y * scale };
        object.dispatchEvent(new MouseEvent("pointerdown", rightClick));
        object.dispatchEvent(new MouseEvent("contextmenu", rightClick));
      });
      await advance(0);
      expect(molecule().style.bondStrokeWidthPx).toBe(3);
      expect(field()?.value).toBe("0");
      expect(native.log).toEqual(covering ? ["width before opening", "hide"] : ["width before opening"]);
      expect(native.focus).toHaveBeenCalledExactlyOnceWith({ onlyIfAppActive: true });
      expect(focusedAtRaise).toBe(true);
      expect(document.activeElement).toBe(field());
      expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([0, 1]);
      const withWidth = molecule();
      await type("45");
      await advance(300);
      expect(field()!.selectionStart).toBe(2);
      expect(native.focus).toHaveBeenCalledTimes(1);
      await act(async () => { field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
      expect(field()).toBeNull();
      expect(nativeMoleculeTransformState(molecule()).rotationDegrees).toBe(45);
      expect(molecule().style.bondStrokeWidthPx).toBe(3);
      await command("edit.undo");
      expect(molecule()).toEqual(withWidth);
      await command("edit.undo");
      expect(molecule()).toEqual(before);
      expect(canUndo()).toBe("false");
    });

    it("opens at the deadline and ignores a late answer after Escape", async () => {
      const id = await startWaiting();
      expect(PALETTE_SETTLE_TIMEOUT_MS).toBeLessThanOrEqual(250);
      await advance(PALETTE_SETTLE_TIMEOUT_MS - 1);
      expect(field()).toBeNull();
      await advance(1);
      expect(field()?.value).toBe("0");
      await escape();
      await act(async () => { answer(id); });
      expect(field()).toBeNull();
      expect(native.focus).toHaveBeenCalledTimes(1);
    });

    it.each(["focused document", "browser"])("opens in the same task without asking or raising the window (%s)", async mode => {
      if (mode === "browser") native.desktop = native.tauri = false;
      else vi.mocked(document.hasFocus).mockReturnValue(true);
      act(() => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "layout.rotateMolecule" } })); });
      expect(field()?.value).toBe("0");
      await advance(0);
      expect(requests()).toHaveLength(0);
      expect(native.focus).not.toHaveBeenCalled();
    });

    it("ignores another choice and an unrelated answer while waiting", async () => {
      const id = await startWaiting();
      vi.mocked(document.hasFocus).mockReturnValue(true);
      await rotate();
      await act(async () => { answer("another-request"); });
      expect(field()).toBeNull();
      expect(requests()).toHaveLength(1);
      await act(async () => { sendWidth(); });
      expect(molecule().style.bondStrokeWidthPx).toBe(3);
      expect(field()).toBeNull();
      await act(async () => { answer(id); });
      expect(field()?.value).toBe("0");
      expect(native.focus).toHaveBeenCalledTimes(1);
    });

    it.each(["tab", "selection", "stretch box"])("does not open over a changed %s", async change => {
      const id = await startWaiting();
      if (change === "tab") {
        await command("document.new");
        await command("document.previousTab");
        expect(molecule().id).toBe("rotate-me");
      } else if (change === "selection") {
        await act(async () => {
          bridge().pointerDown({ page: { x: 500, y: 450 } });
          bridge().pointerUp({ page: { x: 500, y: 450 } });
        });
        await advance(1);
        expect(bridge().snapshot().document.selection.objectIds).toEqual([]);
      } else {
        await act(async () => { container.querySelector(".object-resize-handle")!
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
        expect(container.querySelector("[data-scale-input-popover]")).not.toBeNull();
      }
      await act(async () => { answer(id); });
      expect(field()).toBeNull();
      expect(native.focus).not.toHaveBeenCalled();
    });

    it("leaves a new primary press alone and applies its number on release", async () => {
      const id = await startWaiting();
      const strip = container.querySelector(".document-tab-strip")!;
      await act(async () => {
        strip.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 }));
        sendWidth();
        answer(id);
      });
      expect(molecule().style.bondStrokeWidthPx).not.toBe(3);
      expect(field()).toBeNull();
      await act(async () => { strip.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 })); });
      await advance(0);
      expect(molecule().style.bondStrokeWidthPx).toBe(3);
      expect(field()).toBeNull();
    });
  });

  it("the box opens with the keyboard in it and takes typing before any native answer", async () => {
    await mount();
    native.tauri = true;
    native.invoke.mockImplementation(() => new Promise(() => undefined)); // Rust never answers
    await command("layout.rotateMolecule");
    await settle(300);
    expect(document.activeElement).toBe(field());
    await type("45");
    expect(field()!.value).toBe("45");
    await submit(); // Enter is as on main, whatever the native side does
    expect(container.querySelector(rotationPopover)).toBeNull();
  });

  it("not covered: no window is touched, from the box opening to its closing", async () => {
    await mount();
    native.tauri = true;
    native.covering = false;
    await command("layout.rotateMolecule");
    await settle();
    await type("30");
    await submit();
    await settle();
    expect(names()).toEqual(["document_canvas_occlusion"]);
  });

  describe.each([
    ["Enter", () => submit()],
    ["Escape", () => escape()],
    ["a click on the page", async () => { await act(async () => { await bridge().click({ page: { x: 500, y: 450 } }); }); }],
    ["a new selection", async () => {
      const first = molecule();
      await act(async () => { await bridge().click({ atom: { objectId: first.id, atomId: first.atoms[1].id } }); });
    }],
    ["another command", () => command("layout.rotate90")],
    ["a tool change", () => command("tool.bond")],
    ["a new document tab (switching the document)", () => command("document.new")]
  ] as [string, () => Promise<void>][])("the windows come back, once, on %s", (_way, leave) => {
    it("hides when the box opens and restores exactly once when it ends", async () => {
      await mount();
      await openHiddenBox();
      await type("30");
      await leave();
      await settle(30);
      expect(container.querySelector(rotationPopover)).toBeNull();
      expect(count("hide")).toBe(1);
      expect(count("restore")).toBe(1);
      // Nothing else follows: no second hide, no second restore, whatever is done next.
      await command("edit.selectAll");
      await settle(30);
      expect([count("hide"), count("restore")]).toEqual([1, 1]);
    });
  });

  it("Undo ends the entry the way it does on main, and the windows come back once", async () => {
    await mount();
    await command("layout.rotate90"); // something that was there before the entry
    const beforeEntry = molecule();
    await openHiddenBox();
    await type("30");
    // With the keyboard in the box, Undo is the field's own typing undo, as on main; a menu choice made
    // after the keyboard left the box keeps the entry and steps back over it. Both happen in one task:
    // for 250 ms after opening, the box takes the keyboard back on timers, and one that ran between the
    // two steps would hand Undo to the field again.
    await act(async () => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "edit.undo" } }));
    });
    // Wait for what is expected rather than for a time: the restore answers when the native mock does.
    await act(async () => {
      await vi.waitFor(() => {
        expect(container.querySelector(rotationPopover)).toBeNull();
        expect([count("hide"), count("restore")]).toEqual([1, 1]);
      });
    });
    expect(molecule()).toEqual(beforeEntry);
  });

  it("closing the document window restores once (unmounting with the box open)", async () => {
    await mount();
    await openHiddenBox();
    await act(async () => root!.unmount());
    root = undefined;
    await settle(30);
    expect([count("hide"), count("restore")]).toEqual([1, 1]);
  });

  it("the page going away restores once, and unmounting after it adds nothing", async () => {
    await mount();
    await openHiddenBox();
    window.dispatchEvent(new Event("pagehide"));
    await settle(30);
    expect(count("restore")).toBe(1);
    await submit();
    await settle(30);
    expect([count("hide"), count("restore")]).toEqual([1, 1]);
  });

  it("a menu command that opens no window leaves the box and the hidden windows alone, as on main", async () => {
    await mount();
    await openHiddenBox();
    await type("30");
    await command("view.toggleRulers");
    await settle(30);
    expect(container.querySelector(rotationPopover)).not.toBeNull();
    expect(field()!.value).toBe("30");
    expect([count("hide"), count("restore")]).toEqual([1, 0]);
  });

  describe("a window the person opens while the box is open", () => {
    it("Preferences: the entry is kept as one Undo step, the windows are back, then the window opens", async () => {
      await mount();
      const before = molecule();
      expect(canUndo()).toBe("false");
      await openHiddenBox();
      await type("30");
      native.desktop = true; // the Preferences command opens a native window
      await openWhileRestoreIsHeld(() => command(PREFERENCES_COMMAND_ID), ["toggle_preferences_window"]);
      native.desktop = false;
      // The windows came back before Preferences was asked for, and each exactly once.
      expect(names().filter(name => name !== "document_canvas_occlusion")).toEqual(["hide", "restore", "toggle_preferences_window"]);
      expect(native.log).toEqual(["hide", "restore started", "restore finished", "toggle_preferences_window"]);
      // The typed value was kept, as a click on the page keeps it: one Undo step.
      expect(container.querySelector(rotationPopover)).toBeNull();
      expect(molecule()).not.toEqual(before);
      expect(canUndo()).toBe("true");
      await command("edit.undo");
      expect(molecule()).toEqual(before);
      expect(canUndo()).toBe("false");
    });

    it("Preferences with nothing hidden still ends the entry first", async () => {
      await mount();
      const before = molecule();
      native.tauri = true;
      native.covering = false;
      await command("layout.rotateMolecule");
      await settle();
      await type("30");
      native.desktop = true;
      await command(PREFERENCES_COMMAND_ID);
      await settle(30);
      native.desktop = false;
      expect(names().filter(name => name !== "document_canvas_occlusion")).toEqual(["toggle_preferences_window"]);
      expect(container.querySelector(rotationPopover)).toBeNull();
      expect(molecule()).not.toEqual(before);
      await command("edit.undo");
      expect(molecule()).toEqual(before);
    });

    it("a toolbar shown (or closed) from the menu: the entry is kept, the windows are back, then the toolbar toggles", async () => {
      await mount(true);
      const before = molecule();
      await openHiddenBox();
      await type("30");
      native.desktop = true;
      // The window manager checks the runtime itself (not through the mocked export) before it opens a toolbar.
      vi.stubGlobal("__TAURI_INTERNALS__", {});
      await openWhileRestoreIsHeld(() => command(createToolsetToggleCommandId(DEFAULT_TOOLSET_ID)),
        ["open_toolset_window", "close_toolset_window"]);
      native.desktop = false;
      Reflect.deleteProperty(globalThis, "__TAURI_INTERNALS__");
      const calls = names().filter(name => name !== "document_canvas_occlusion");
      expect(calls.slice(0, 2)).toEqual(["hide", "restore"]);
      expect(calls[2]).toMatch(/^(open|close)_toolset_window$/);
      expect(native.log.slice(0, 3)).toEqual(["hide", "restore started", "restore finished"]);
      expect(container.querySelector(rotationPopover)).toBeNull();
      expect(molecule()).not.toEqual(before);
      await command("edit.undo");
      expect(molecule()).toEqual(before);
    });

    // The toolbar is shown first (an open toolbar toggles off the next time); the page then has one.
    async function showToolbar() {
      vi.spyOn(document, "hasFocus").mockReturnValue(true); // Showing a toolbar leaves the keyboard in the document.
      native.desktop = true;
      vi.stubGlobal("__TAURI_INTERNALS__", {});
      await command(createToolsetToggleCommandId(DEFAULT_TOOLSET_ID));
      await settle(30);
      native.invoke.mockClear();
      native.log = [];
    }
    const hideToolbarRuntime = () => { native.desktop = false; Reflect.deleteProperty(globalThis, "__TAURI_INTERNALS__"); };

    it("closing a toolbar from the menu with nothing hidden leaves the box alone, as on main", async () => {
      await mount(true);
      await showToolbar();
      native.tauri = true;
      native.covering = false;
      await command("layout.rotateMolecule");
      await settle();
      await type("30");
      await command(createToolsetToggleCommandId(DEFAULT_TOOLSET_ID));
      await settle(60);
      hideToolbarRuntime();
      expect(names().filter(name => name !== "document_canvas_occlusion")).toEqual(["close_toolset_window"]);
      expect(container.querySelector(rotationPopover)).not.toBeNull();
      expect(field()!.value).toBe("30");
    });

    it("closing a toolbar from the menu while the windows are hidden ends the box first, so the close takes", async () => {
      await mount(true);
      await showToolbar();
      await openHiddenBox();
      await type("30");
      await openWhileRestoreIsHeld(() => command(createToolsetToggleCommandId(DEFAULT_TOOLSET_ID)), ["close_toolset_window"]);
      hideToolbarRuntime();
      expect(names().filter(name => name !== "document_canvas_occlusion")).toEqual(["hide", "restore", "close_toolset_window"]);
      expect(native.log).toEqual(["hide", "restore started", "restore finished", "close_toolset_window"]);
      expect(container.querySelector(rotationPopover)).toBeNull();
    });

    // Customize Toolbars and Customize Main Toolbar open nothing native themselves, but they work on the toolbar
    // windows, which a box over them has hidden: a toolbar unchecked in the dialog would come back when the box
    // closes, and customize mode would start on a Main toolbar nobody can see.
    function recordCustomizeMode() {
      const record = (event: Event) =>
        native.log.push((event as CustomEvent<{ active: boolean }>).detail.active ? "customize on" : "customize off");
      window.addEventListener(TOOLSET_CUSTOMIZE_MODE_EVENT, record);
      return () => window.removeEventListener(TOOLSET_CUSTOMIZE_MODE_EVENT, record);
    }
    const customizeDialog = () => container.querySelector('[role="dialog"][aria-label="Customize Toolbars"]');

    it("Customize Toolbars while the windows are hidden: the box ends, the windows are back, then the dialog opens", async () => {
      await mount(true);
      await showToolbar();
      await openHiddenBox();
      await type("30");
      const release = holdRestore();
      await command("view.customizeToolbars");
      await settle(30);
      expect(container.querySelector(rotationPopover)).toBeNull();
      expect(native.log).toContain("restore started");
      expect(customizeDialog()).toBeNull(); // not before the windows are back
      release();
      await settle(30);
      expect(customizeDialog()).not.toBeNull();
      expect(native.log).toEqual(["hide", "restore started", "restore finished"]);
      hideToolbarRuntime();
    });

    it("Customize Main Toolbar while the windows are hidden: the box ends, the windows are back, then customize mode starts", async () => {
      await mount(true);
      await showToolbar();
      const stop = recordCustomizeMode();
      await openHiddenBox();
      await type("30");
      await openWhileRestoreIsHeld(() => command("view.customizeMainToolbar"), ["customize on"]);
      await settle(30);
      stop();
      hideToolbarRuntime();
      expect(native.log).toEqual(["hide", "restore started", "restore finished", "customize on"]);
    });

    it("Customize Main Toolbar with Main closed: it opens after the windows are back, and customize mode stays on", async () => {
      await mount(true); // no toolbar is showing
      const stop = recordCustomizeMode();
      await openHiddenBox();
      await type("30");
      native.desktop = true;
      vi.stubGlobal("__TAURI_INTERNALS__", {});
      // Main's window answers late, as a real one does: the page renders with customize mode on and Main
      // not yet shown, and that render must not read "Main is not visible yet" as "Main was closed".
      let opened!: () => void;
      native.toolsetGate = new Promise<void>(done => { opened = done; });
      await openWhileRestoreIsHeld(() => command("view.customizeMainToolbar"), ["open_toolset_window", "customize on"]);
      await settle(30);
      expect(native.log.filter(entry => entry.startsWith("customize"))).toEqual(["customize on"]);
      opened();
      await settle(30);
      stop();
      hideToolbarRuntime();
      expect(native.log.filter(entry => entry.startsWith("customize"))).toEqual(["customize on"]);
      expect(native.log).toContain("open_toolset_window");
    });

    // When Main cannot be opened, customize mode must not stay on for a toolbar nobody can see. Main's window
    // answers late, as a real one does, so the page renders with customize mode on and Main not yet shown (the
    // page does not read that as "Main was closed"); only the answer, `open: false` or a rejection, ends it.
    // The state is read from what the next choice of the command does: from "on" it would turn customize mode off.
    // Only a rejection depends on `.catch(leave)`. After `open: false` the page's own exit effect (customize mode on,
    // Main not showing, no opening in flight) ends it the same way, so that case cannot tell `leave()` from the effect.
    const mainToggle = createToolsetToggleCommandId(DEFAULT_TOOLSET_ID);
    const customizeBroadcasts = () => native.log.filter(entry => entry.startsWith("customize"));
    const mainIsChecked = () => native.invoke.mock.calls.some(([name, args]) =>
      name === "set_menu_checked" && args?.commandId === mainToggle && args?.checked === true);
    /** Waits for a condition, giving the page a turn (and React its flush) before each look. */
    const until = (condition: () => void) => vi.waitFor(async () => { await settle(); condition(); }, { timeout: 3000 });
    /** Chooses Customize Main Toolbar; Main's window answers only once the returned function is called. */
    async function chooseWithMainAnswerHeld(): Promise<() => void> {
      let answer!: () => void;
      native.toolsetGate = new Promise<void>(done => { answer = done; });
      const asked = count("open_toolset_window");
      await command("view.customizeMainToolbar");
      await until(() => expect(count("open_toolset_window")).toBe(asked + 1));
      await settle(); // the window is asked for and has not answered: the page renders with customize mode on
      return answer;
    }

    it.each([
      ["open_toolset_window answers with open: false", "refuses"],
      ["open_toolset_window rejects", "rejects"]
    ] as const)("Customize Main Toolbar with Main closed, and %s: customize mode ends off, and the next try with a window that opens turns it on and keeps it on", async (_how, failure) => {
      await mount(true); // no toolbar is showing
      const stop = recordCustomizeMode();
      native.desktop = true;
      vi.stubGlobal("__TAURI_INTERNALS__", {});
      try {
        native.openToolset = failure;
        const fail = await chooseWithMainAnswerHeld();
        expect(customizeBroadcasts()).toEqual(["customize on"]);
        fail();
        await until(() => expect(customizeBroadcasts()).toEqual(["customize on", "customize off"]));
        expect(mainIsChecked()).toBe(false);
        // Again, with a window that does open: this turns customize mode on (from "on" it would turn it off).
        native.openToolset = "opens";
        const open = await chooseWithMainAnswerHeld();
        expect(customizeBroadcasts()).toEqual(["customize on", "customize off", "customize on"]);
        open();
        await until(() => expect(mainIsChecked()).toBe(true));
        await settle(); // whatever the page still has queued after Main showed
        expect(count("open_toolset_window")).toBe(2);
        expect(customizeBroadcasts()).toEqual(["customize on", "customize off", "customize on"]); // on, and still on
      } finally {
        stop(); // a failed run must not leave its listener for the next test
        hideToolbarRuntime();
      }
    }, 20_000);

    it("turning customize mode off needs nothing: the box stays open", async () => {
      await mount(true);
      await showToolbar();
      native.tauri = true;
      native.covering = false;
      await command("view.customizeMainToolbar"); // on, with no box
      await settle(30);
      await command("layout.rotateMolecule");
      await settle();
      await type("30");
      native.invoke.mockClear();
      await command("view.customizeMainToolbar"); // off
      await settle(30);
      hideToolbarRuntime();
      expect(container.querySelector(rotationPopover)).not.toBeNull();
      expect(field()!.value).toBe("30");
      expect([count("hide"), count("restore")]).toEqual([0, 0]);
    });

    it("customizing in-page toolbars (no native windows) leaves the box alone", async () => {
      await mount(false);
      await openHiddenBox();
      await command("view.customizeToolbars");
      await settle(30);
      expect(container.querySelector(rotationPopover)).not.toBeNull();
      expect([count("hide"), count("restore")]).toEqual([1, 0]);
    });

    // The warnings count opens a native list on the desktop, which Rust dismisses while the floating windows are
    // hidden for a box. So opening it ends the box first and waits; closing it and the browser build's in-page
    // list are no window opening.
    const invalidElement = readFileSync("packages/fixtures/cdxml/invalid-element.cdxml", "utf8");
    const warningsButton = () => container.querySelector<HTMLElement>("[data-open-warnings-button]");
    async function openFileWithWarnings() {
      await act(async () => {
        window.location.hash = `#${new URLSearchParams({ openDocumentText: invalidElement, displayName: "invalid-element.cdxml" }).toString()}`;
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      await vi.waitFor(() => expect(warningsButton()).not.toBeNull());
      await command("edit.selectAll");
    }
    const nativeList = () => {
      native.desktop = true; // the list is a native window on the desktop
      vi.stubGlobal("__TAURI_INTERNALS__", {}); // the window manager checks the runtime itself for its anchor
    };

    it("the native warnings list: the box ends, the windows are back, then the list opens", async () => {
      await mount();
      await openFileWithWarnings();
      await openHiddenBox();
      await type("30");
      nativeList();
      await openWhileRestoreIsHeld(() => command(TOGGLE_OPEN_WARNINGS_COMMAND_ID), ["file_warnings_open"]);
      native.desktop = false;
      Reflect.deleteProperty(globalThis, "__TAURI_INTERNALS__");
      expect(native.log).toEqual(["hide", "restore started", "restore finished", "file_warnings_open"]);
    });

    it("clicking the warnings count is the same command", async () => {
      await mount();
      await openFileWithWarnings();
      await openHiddenBox();
      nativeList();
      await openWhileRestoreIsHeld(async () => { await act(async () => { warningsButton()!.click(); }); }, ["file_warnings_open"]);
      native.desktop = false;
      Reflect.deleteProperty(globalThis, "__TAURI_INTERNALS__");
    });

    it("closing the native list leaves the box and the hidden windows alone", async () => {
      await mount();
      await openFileWithWarnings();
      nativeList();
      await command(TOGGLE_OPEN_WARNINGS_COMMAND_ID); // open it, with no box
      await vi.waitFor(() => expect(native.log).toContain("file_warnings_open"));
      await openHiddenBox();
      await type("30");
      await command(TOGGLE_OPEN_WARNINGS_COMMAND_ID); // close it
      await settle(30);
      native.desktop = false;
      Reflect.deleteProperty(globalThis, "__TAURI_INTERNALS__");
      expect(container.querySelector(rotationPopover)).not.toBeNull();
      expect(field()!.value).toBe("30");
      expect([count("hide"), count("restore")]).toEqual([1, 0]);
    });

    it("the in-page list of the browser build leaves the box alone", async () => {
      await mount();
      await openFileWithWarnings();
      await openHiddenBox();
      await command(TOGGLE_OPEN_WARNINGS_COMMAND_ID); // not the desktop: no native list, no window opening
      await settle(30);
      expect(container.querySelector(rotationPopover)).not.toBeNull();
      expect(container.querySelector("[data-open-warnings-list]")).not.toBeNull();
      expect([count("hide"), count("restore")]).toEqual([1, 0]);
    });

    it("an in-page toolbar (no native windows) leaves the box alone", async () => {
      await mount(false);
      await openHiddenBox();
      await command(createToolsetToggleCommandId(DEFAULT_TOOLSET_ID));
      await settle(30);
      expect(container.querySelector(rotationPopover)).not.toBeNull();
      expect([count("hide"), count("restore")]).toEqual([1, 0]);
    });
  });

  // The native restore answers only when the test lets it. Every opener asks for the windows back first
  // (endTransformEntriesBeforeWindowOpens) and must wait for the answer: a window opened while they are
  // still hidden is held back with them and stays invisible.
  describe.each([
    { opener: "a hosted dialog", opens: ["dialog_open"], hostedDialogs: true, nativePalette: false,
      open: () => command(PAGE_CUSTOM_SIZE_COMMAND_ID) },
    { opener: "Preferences", opens: ["toggle_preferences_window"], hostedDialogs: false, nativePalette: false,
      open: () => command(PREFERENCES_COMMAND_ID) },
    { opener: "a plugin panel", opens: ["open_plugin_panel_window"], hostedDialogs: false, nativePalette: false,
      open: () => command(PLUGIN_DIAGNOSTICS_COMMAND_ID) },
    { opener: "a toolbar from the menu", opens: ["open_toolset_window", "close_toolset_window"], hostedDialogs: false,
      nativePalette: true, open: () => command(createToolsetToggleCommandId(DEFAULT_TOOLSET_ID)) }
  ])("$opener while the windows are coming back", ({ opens, hostedDialogs, nativePalette, open }) => {
    it("opens nothing until the restore has answered, and opens once it has", async () => {
      // The hosted-dialog host is made when the page starts on a native side.
      native.desktop = hostedDialogs;
      await mount(nativePalette);
      await openHiddenBox();
      await type("30");
      native.desktop = true;
      // The window manager checks the runtime itself (not through the mocked export) before it opens a toolbar.
      if (nativePalette) vi.stubGlobal("__TAURI_INTERNALS__", {});
      await openWhileRestoreIsHeld(open, opens);
      // The hold hid the windows once and gave them back once, whatever the opener did.
      expect(native.log.filter(entry => entry === "hide")).toHaveLength(1);
      expect(native.log.filter(entry => entry === "restore started")).toHaveLength(1);
      native.desktop = hostedDialogs;
    });
  });
});

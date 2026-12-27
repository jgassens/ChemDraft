// @vitest-environment jsdom
import { defaultModel3dSettings } from "@chemdraft/chem-core";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommandSpec } from "../../commands";
import { createDesktopShortcutRegistry } from "../../keyboardShortcuts";
import { pluginPanelWindowId } from "../../plugins/panelBridge";
import { installPluginPanelInputFocus } from "../../plugins/pluginPanelInputFocus";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import {
  listenForWorkshop3dPanelActions, publishWorkshop3dPanelSnapshot, type Workshop3dPanelAction, type Workshop3dPanelTargetState
} from "./panelBridge";
import { WORKSHOP3D_PANEL_STORE_EVENT } from "./Workshop3dPanel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({
  invoke: vi.fn(async (name: string, args?: Record<string, unknown>): Promise<unknown> =>
    name === "register_plugin_panel_input_focus" ? "page" : name === "set_plugin_panel_input_focus" ? args?.editing : undefined),
  route: vi.fn(async (_commandId: string) => undefined),
  catalog: [
    { id: "edit.undo", title: "Undo", icon: "undo", shortcut: "CmdOrCtrl+Z" },
    { id: "edit.redo", title: "Redo", icon: "redo", shortcut: "CmdOrCtrl+Shift+Z" },
    { id: "edit.selectAll", title: "Select All", icon: "select", shortcut: "CmdOrCtrl+A" },
    { id: "clipboard.cut", title: "Cut", icon: "cut", shortcut: "CmdOrCtrl+X" },
    { id: "clipboard.copy", title: "Copy", icon: "copy", shortcut: "CmdOrCtrl+C" },
    { id: "clipboard.paste", title: "Paste", icon: "paste", shortcut: "CmdOrCtrl+V" },
    { id: "document.save", title: "Save", icon: "save", shortcut: "CmdOrCtrl+S" },
    { id: "tool.bond", title: "Bond", icon: "bond", shortcut: "b" },
    // The drawing's own arrow keys: they move what is selected.
    { id: "selection.nudge.right", title: "Nudge right", icon: "select", shortcut: "ArrowRight" },
    { id: "selection.nudge.left", title: "Nudge left", icon: "select", shortcut: "ArrowLeft" }
  ] as CommandSpec[]
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: host.invoke }));
vi.mock("../../plugins/pluginPanelPointerFeed", () => ({ installPluginPanelPointerFeed: () => () => undefined }));
// Another plugin's panel: only its window's edit-history route is under test here.
vi.mock("../../plugins/PluginPanelWindow", () => ({
  PluginPanelWindow: () => createElement("aside", { className: "plugin-panel-shell" },
    createElement("input", { type: "range", "aria-label": "Report setting" }))
}));
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => true,
  startPaletteWindowDrag: async () => undefined,
  routeToolsetCommand: host.route,
  // The document's live command catalog, as the panel receives it.
  listenForToolsetCommandSpecs: async (listener: (commands: CommandSpec[]) => void) => {
    listener(host.catalog);
    return () => undefined;
  }
}));

const PLATFORMS = ["macos", "windows", "linux"] as const;
const NAVIGATOR_PLATFORM: Record<ShortcutPlatform, string> = { macos: "MacIntel", windows: "Win32", linux: "Linux x86_64" };

function state(): Workshop3dPanelTargetState {
  return {
    tabId: "tab", selectedId: "m", live: { phase: "rest", show: "3d", hidesDrawing: true, held: false },
    settings: { ...defaultModel3dSettings }, size: 1, show: "3d", modelStatus: "current", status: "", selectToolActive: true
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  });
}

/** jsdom cannot make a trusted event. The real handlers see the real event, marked as the system's. */
function trusted(event: Event): Event {
  return new Proxy(event, {
    get(target, property) {
      if (property === "isTrusted") return true;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    }
  });
}

function trustBodyListeners(): void {
  const wrappers = new Map<unknown, EventListener>();
  const body = document.body;
  vi.spyOn(body, "addEventListener").mockImplementation(((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
    let actual = listener;
    if ((type === "keydown" || type === "pointerdown") && typeof listener === "function") {
      actual = wrappers.get(listener) ?? ((event: Event) => listener.call(body, trusted(event)));
      wrappers.set(listener, actual);
    }
    EventTarget.prototype.addEventListener.call(body, type, actual, options);
  }) as typeof body.addEventListener);
  vi.spyOn(body, "removeEventListener").mockImplementation(((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
    EventTarget.prototype.removeEventListener.call(body, type, wrappers.get(listener) ?? listener, options);
  }) as typeof body.removeEventListener);
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let stopActions: (() => void) | undefined;

afterEach(async () => {
  const mounted = root;
  if (mounted) await act(async () => mounted.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  stopActions?.();
  stopActions = undefined;
  document.body.replaceChildren();
  document.getSelection()?.removeAllRanges();
  delete (navigator as { platform?: string }).platform;
  delete (document as { execCommand?: unknown }).execCommand;
  host.invoke.mockClear();
  host.route.mockClear();
  vi.restoreAllMocks();
});

/** Mounts the real App at a panel window's address, as the native panel window loads it. */
async function mountPanelWindow(platform: ShortcutPlatform, pluginId = "core.workshop3d", panelId = "settings") {
  Object.defineProperty(navigator, "platform", { configurable: true, get: () => NAVIGATOR_PLATFORM[platform] });
  window.history.replaceState(null, "", `/?window=pluginPanel&panelId=${pluginPanelWindowId(pluginId, panelId)}`);
  trustBodyListeners();
  // A text field's own undo is the webview's; jsdom has none.
  const execCommand = vi.fn((_command: string) => true);
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  const actions: Workshop3dPanelAction[] = [];
  stopActions = listenForWorkshop3dPanelActions(action => { actions.push(action); });
  const { App } = await import("../../App");
  container = document.createElement("div");
  document.body.append(container);
  const mounted = createRoot(container);
  root = mounted;
  await act(async () => mounted.render(createElement(App)));
  for (let attempt = 0; attempt < 40 && !container.querySelector("aside"); attempt += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }
  if (pluginId === "core.workshop3d") {
    await act(async () => { await publishWorkshop3dPanelSnapshot({ revision: 1, state: state() }); });
    // No check box in the panel today: one is added beside the others to hold it to the same rule.
    const box = document.createElement("input");
    box.type = "checkbox";
    box.setAttribute("aria-label", "Check box");
    container.querySelector(".workshop3d-fields")!.append(box);
  }
  await flush();
  host.invoke.mockClear();

  /** What reached the document: panel shortcut forwards, and Save from the menu's key equivalent. */
  const menuSaves: string[] = [];
  const forwarded = () => host.invoke.mock.calls
    .filter(([name, args]) => name === "plugin_panel_event_forward" && args?.event === "chemdraft://plugin-panel-shortcut")
    .map(([, args]) => (args!.payload as { commandId: string }).commandId);
  const delivered = () => [...forwarded(), ...menuSaves, ...host.route.mock.calls.map(([commandId]) => commandId)];
  const menuCommand = async (commandId: string) => {
    await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
    await flush();
  };
  const point = async (target: Element) => {
    await act(async () => {
      target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
      target.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }));
    });
    if (target instanceof HTMLElement && target !== document.body) target.focus();
    await flush();
  };
  const main = platform === "macos" ? { metaKey: true } : { ctrlKey: true };
  /** One key press. On macOS, a key the page left alone goes on to the menu's key equivalent. */
  const press = async (target: Element, key: string, init: KeyboardEventInit = main) => {
    const event = new KeyboardEvent("keydown", { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      bubbles: true, cancelable: true, ...init });
    await act(async () => { target.dispatchEvent(event); });
    if (platform === "macos" && event.metaKey && !event.defaultPrevented) {
      const lower = key.toLowerCase();
      const command = lower === "z" ? (event.shiftKey ? "edit.redo" : "edit.undo") : lower === "a" ? "edit.selectAll" :
        lower === "s" ? "document.save" : undefined;
      // Save goes to the document window; Undo, Redo and Select All to the key window, this one.
      if (command === "document.save") menuSaves.push(command);
      else if (command) await menuCommand(command);
    }
    await flush();
    return event;
  };
  const release = async (target: Element, key: string, init: KeyboardEventInit = {}) => {
    await act(async () => { target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, ...init })); });
  };
  const q = <T extends Element>(selector: string) => container!.querySelector<T>(selector)!;
  return { actions, execCommand, forwarded, delivered, menuCommand, point, press, release, main, q };
}

const REDO: Record<ShortcutPlatform, [string, KeyboardEventInit][]> = {
  macos: [["z", { metaKey: true, shiftKey: true }]],
  windows: [["z", { ctrlKey: true, shiftKey: true }], ["y", { ctrlKey: true }]],
  linux: [["z", { ctrlKey: true, shiftKey: true }], ["y", { ctrlKey: true }]]
};

describe.each(PLATFORMS)("the 3D Workshop's own window on %s", (platform) => {
  const places = [
    ["a slider", "[data-setting='depthFade']"],
    ["a list", "[data-setting='style']"],
    ["a check box", "input[type='checkbox']"],
    ["no control", "body"]
  ] as const;

  it.each(places)("sends Undo, Redo and Save from %s to the document exactly once", async (_name, selector) => {
    const panel = await mountPanelWindow(platform);
    const target = selector === "body" ? document.body : panel.q(selector);
    await panel.point(selector === "body" ? panel.q(".workshop3d-hint") : target);
    expect(document.activeElement).toBe(target);

    expect((await panel.press(target, "z")).defaultPrevented).toBe(true);
    expect(panel.delivered()).toEqual(["edit.undo"]);
    for (const [key, init] of REDO[platform]) {
      host.invoke.mockClear();
      expect((await panel.press(target, key, init)).defaultPrevented).toBe(true);
      expect(panel.delivered()).toEqual(["edit.redo"]);
    }
    host.invoke.mockClear();
    expect((await panel.press(target, "s")).defaultPrevented).toBe(true);
    expect(panel.delivered()).toEqual(["document.save"]);
    expect(panel.execCommand).not.toHaveBeenCalled();
    expect(host.route).not.toHaveBeenCalled();
  });

  it.each(places)("keeps Cut, Copy, Paste and Select All on %s from the drawing, unless no control is focused", async (_name, selector) => {
    const panel = await mountPanelWindow(platform);
    const target = selector === "body" ? document.body : panel.q(selector);
    await panel.point(selector === "body" ? panel.q(".workshop3d-hint") : target);
    for (const [key, commandId] of [["x", "clipboard.cut"], ["c", "clipboard.copy"], ["v", "clipboard.paste"], ["a", "edit.selectAll"]]) {
      host.invoke.mockClear();
      const event = await panel.press(target, key!);
      if (selector === "body") {
        // With nothing focused the drawing's shortcuts work as they always have, once each.
        expect(event.defaultPrevented).toBe(true);
        expect(panel.delivered()).toEqual([commandId]);
      } else {
        // The key stays with the control; on macOS the menu's Select All reaches this window and stops there.
        expect(event.defaultPrevented).toBe(false);
        expect(panel.delivered()).toEqual([]);
      }
    }
    expect(host.route).not.toHaveBeenCalled();
  });

  it.each(places)("sends Edit ▸ Undo and Redo from the menu, with %s focused, over the panel's route", async (_name, selector) => {
    const panel = await mountPanelWindow(platform);
    const target = selector === "body" ? document.body : panel.q(selector);
    await panel.point(selector === "body" ? panel.q(".workshop3d-hint") : target);
    await panel.menuCommand("edit.undo");
    expect(panel.forwarded()).toEqual(["edit.undo"]);
    await panel.menuCommand("edit.redo");
    expect(panel.forwarded()).toEqual(["edit.undo", "edit.redo"]);
    // The plain command: the native side adds the document-history marker for these itself.
    expect(host.invoke).toHaveBeenLastCalledWith("plugin_panel_event_forward", {
      event: "chemdraft://plugin-panel-shortcut",
      payload: { commandId: "edit.redo", key: undefined, metaKey: false, ctrlKey: false, altKey: false }
    });
    expect(host.route).not.toHaveBeenCalled();
    expect(panel.execCommand).not.toHaveBeenCalled();
  });

  it("leaves Undo, Redo, copy, paste and select all in the size field to the field", async () => {
    const panel = await mountPanelWindow(platform);
    const size = panel.q<HTMLInputElement>("[aria-label='Size in percent']");
    await panel.point(size);
    expect(document.activeElement).toBe(size);
    for (const key of ["z", "c", "v", "a"]) expect((await panel.press(size, key)).defaultPrevented).toBe(false);
    for (const [key, init] of REDO[platform]) expect((await panel.press(size, key, init)).defaultPrevented).toBe(false);
    expect(panel.delivered()).toEqual([]);
    // macOS sends ⌘Z and ⇧⌘Z through the menu to this window, where they undo the field's text.
    if (platform === "macos") expect(panel.execCommand.mock.calls).toEqual([["undo"], ["redo"]]);
    else expect(panel.execCommand).not.toHaveBeenCalled();
    await panel.menuCommand("edit.undo");
    expect(panel.delivered()).toEqual([]);
    expect(panel.execCommand).toHaveBeenLastCalledWith("undo");
  });

  it("keeps keys without Ctrl or Cmd with the control", async () => {
    const panel = await mountPanelWindow(platform);
    const slider = panel.q<HTMLInputElement>("[data-setting='depthFade']");
    await panel.point(slider);
    for (const [key, init] of [["ArrowRight", {}], ["b", {}], ["Delete", {}], ["z", { altKey: true }], ["z", { shiftKey: true }]] as const) {
      expect((await panel.press(slider, key, init)).defaultPrevented).toBe(false);
    }
    // AltGr types a character: Windows reports it as Ctrl+Alt.
    const altGr = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(altGr, "getModifierState", { configurable: true, value: (key: string) => key === "AltGraph" });
    await act(async () => { slider.dispatchEvent(altGr); });
    await flush();
    expect(altGr.defaultPrevented).toBe(false);
    expect(panel.delivered()).toEqual([]);
  });

  it("stores a slider moved by a held arrow key once when Undo is pressed during the move", async () => {
    const panel = await mountPanelWindow(platform);
    const slider = panel.q<HTMLInputElement>("[data-setting='perspective']");
    await panel.point(slider);
    const before = panel.actions.length;
    await panel.press(slider, "ArrowRight", {});
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "61");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(panel.actions.slice(before).map(action => action.kind)).toEqual(["preview"]);
    // The arrow is still down: its move is only shown, so Undo takes back the step stored before it.
    expect((await panel.press(slider, "z")).defaultPrevented).toBe(true);
    expect(panel.delivered()).toEqual(["edit.undo"]);
    await panel.release(slider, "z", panel.main);
    await panel.release(slider, "ArrowRight");
    const stored = panel.actions.slice(before).filter(action => action.kind === "setting");
    // Letting go of the keys stores the move once, as a step of its own after the Undo.
    expect(stored).toEqual([expect.objectContaining({ key: "perspective", value: 0.61 })]);
    expect(panel.delivered()).toEqual(["edit.undo"]);
  });
});

describe.each(PLATFORMS)("the show row of the 3D Workshop's window on %s", (platform) => {
  const shows = (actions: Workshop3dPanelAction[]) => actions.flatMap(action => action.kind === "show" ? [action.show] : []);
  /** A click as the browser gives it: `detail` counts a pointer's clicks, and is 0 for Enter or Space. */
  async function click(button: Element, detail: number) {
    await act(async () => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail })); });
    await flush();
  }

  it("gives the keyboard back after a pointer's choice: the next arrow moves the drawing", async () => {
    const panel = await mountPanelWindow(platform);
    const twoD = panel.q<HTMLButtonElement>("[data-mode='2d']");
    // The press gives the button the keyboard, as every web engine does for a button with a tab index.
    await panel.point(twoD);
    expect(document.activeElement).toBe(twoD);
    await click(twoD, 1);
    expect(shows(panel.actions)).toEqual(["2d"]);
    expect(document.activeElement).toBe(document.body);
    expect((await panel.press(document.activeElement!, "ArrowRight", {})).defaultPrevented).toBe(true);
    expect(panel.delivered()).toEqual(["selection.nudge.right"]);
    expect(shows(panel.actions)).toEqual(["2d"]);
  });

  it.each(["Enter", "Space"])("keeps the keyboard after a choice by %s: the next arrow changes the choice", async () => {
    const panel = await mountPanelWindow(platform);
    const twoD = panel.q<HTMLButtonElement>("[data-mode='2d']");
    twoD.focus();
    await click(twoD, 0);
    expect(document.activeElement).toBe(twoD);
    expect((await panel.press(twoD, "ArrowRight", {})).defaultPrevented).toBe(true);
    expect(shows(panel.actions)).toEqual(["2d", "3d"]);
    expect(document.activeElement).toBe(panel.q("[data-mode='3d']"));
    expect(panel.delivered()).toEqual([]);
  });
});

describe.each(PLATFORMS)("a press on a slider of the 3D Workshop's window on %s", (platform) => {
  function pointer(type: string) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1 });
    Object.defineProperties(event, { pointerId: { value: 4 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    return event;
  }
  /** After the browser's own handling of a press or release (a task later). */
  const settled = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await flush();
  };
  /**
   * A press as WebKit gives it: a range input is not focused, and the default action of the press puts the focus on
   * `body` (a field focused before loses it). Chromium focuses the slider itself; that case is the one above.
   */
  function pressAsWebKit(slider: HTMLElement) {
    slider.dispatchEvent(pointer("pointerdown"));
    (document.activeElement as HTMLElement | null)?.blur();
  }
  async function webkitPress(slider: HTMLElement) {
    await act(async () => { pressAsWebKit(slider); });
  }
  async function release(over: Element) {
    await act(async () => { over.dispatchEvent(pointer("pointerup")); });
    await settled();
  }
  async function slide(slider: HTMLInputElement, value: number) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, String(value));
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const stores = (actions: Workshop3dPanelAction[]) => actions.filter(action => action.kind === "setting");

  it.each(["on the slider", "beside it"] as const)(
    "gives the slider the keyboard, released %s: the next arrow moves the slider, one step, and the drawing gets nothing", async where => {
      const panel = await mountPanelWindow(platform);
      // Pressed beside every control, an arrow is the drawing's: it moves the molecule.
      await panel.point(panel.q(".workshop3d-hint"));
      expect((await panel.press(document.body, "ArrowRight", {})).defaultPrevented).toBe(true);
      expect(panel.delivered()).toEqual(["selection.nudge.right"]);
      host.invoke.mockClear();

      const slider = panel.q<HTMLInputElement>("[data-setting='depthFade']");
      const focus = vi.spyOn(HTMLElement.prototype, "focus");
      await webkitPress(slider);
      await release(where === "on the slider" ? slider : panel.q(".workshop3d-hint"));
      expect(document.activeElement).toBe(slider);
      // Never scrolls the panel to the slider.
      expect(focus.mock.calls.filter((_, index) => focus.mock.contexts[index] === slider))
        .toEqual(expect.arrayContaining([[{ preventScroll: true }]]));
      const before = panel.actions.length;
      const arrow = await panel.press(document.activeElement!, "ArrowRight", {});
      expect(arrow.defaultPrevented).toBe(false);
      await slide(slider, 31);
      await panel.release(slider, "ArrowRight");
      expect(stores(panel.actions.slice(before))).toEqual([expect.objectContaining({ key: "depthFade", value: 0.31 })]);
      expect(panel.delivered()).toEqual([]);
    });

  it("still sends Undo and Redo by keys after a press to the drawing", async () => {
    const panel = await mountPanelWindow(platform);
    const slider = panel.q<HTMLInputElement>("[data-setting='perspective']");
    await webkitPress(slider);
    await release(slider);
    expect(document.activeElement).toBe(slider);
    expect((await panel.press(slider, "z")).defaultPrevented).toBe(true);
    expect(panel.delivered()).toEqual(["edit.undo"]);
    for (const [key, init] of REDO[platform]) {
      host.invoke.mockClear();
      expect((await panel.press(slider, key, init)).defaultPrevented).toBe(true);
      expect(panel.delivered()).toEqual(["edit.redo"]);
    }
  });

  it("takes Escape after a press off the slider first, and the next Escape closes the panel", async () => {
    const panel = await mountPanelWindow(platform);
    const slider = panel.q<HTMLInputElement>("[data-setting='depthFade']");
    await webkitPress(slider);
    await slide(slider, 45);
    await release(slider);
    expect(stores(panel.actions)).toEqual([expect.objectContaining({ value: 0.45 })]);
    expect((await panel.press(slider, "Escape", {})).defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(slider);
    await settled();
    expect(host.invoke.mock.calls.some(([name]) => name === "hide_plugin_panel_window")).toBe(false);
    await panel.press(document.body, "Escape", {});
    await vi.waitFor(() => expect(host.invoke.mock.calls.some(([name]) => name === "hide_plugin_panel_window")).toBe(true));
    expect(stores(panel.actions)).toHaveLength(1);
    expect(panel.delivered()).toEqual([]);
  });

  it.each([["stores", "150", { kind: "size", size: 1.5 }], ["refuses", "900", undefined]] as const)(
    "%s a typed Size once when a slider is pressed, as when the focus leaves it any other way", async (_way, typed, sent) => {
      const panel = await mountPanelWindow(platform);
      const size = panel.q<HTMLInputElement>("[aria-label='Size in percent']");
      await panel.point(size);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(size, typed);
        size.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const slider = panel.q<HTMLInputElement>("[data-setting='depthFade']");
      await webkitPress(slider);
      await release(slider);
      expect(document.activeElement).toBe(slider);
      expect(panel.actions.filter(action => action.kind === "size")).toEqual(sent ? [expect.objectContaining(sent)] : []);
      expect(panel.q(".workshop3d-size-block").textContent).toContain(sent ? "" : "Size is 25 to 800%.");
      if (sent) expect(panel.q(".workshop3d-size-block [role='alert']")).toBeNull();
    });

  it("never gives the slider the keyboard after another control was pressed or the panel closed", async () => {
    const panel = await mountPanelWindow(platform);
    const slider = panel.q<HTMLInputElement>("[data-setting='depthFade']");
    const list = panel.q<HTMLSelectElement>("[data-setting='style']");
    // The press gives the slider the keyboard a task later. What is to cancel that comes in the press's own task: in
    // between two `act` calls a busy computer can run the timer first, and then nothing is left to cancel.
    await act(async () => {
      pressAsWebKit(slider);
      list.dispatchEvent(pointer("pointerdown"));
      list.focus();
    });
    await settled();
    expect(document.activeElement).toBe(list);

    await act(async () => {
      pressAsWebKit(slider);
      window.dispatchEvent(new Event(WORKSHOP3D_PANEL_STORE_EVENT));
    });
    await settled();
    expect(document.activeElement).toBe(document.body);
  });
});

describe.each(PLATFORMS)("other plugin panels on %s", (platform) => {
  it("still hand Edit ▸ Undo to the toolset route, never to the panel shortcut", async () => {
    const panel = await mountPanelWindow(platform, "org.example.report", "results");
    const slider = panel.q<HTMLInputElement>("[aria-label='Report setting']");
    slider.focus();
    await panel.menuCommand("edit.undo");
    expect(host.route).toHaveBeenCalledExactlyOnceWith("edit.undo:forceDocumentHistory");
    expect(panel.forwarded()).toEqual([]);
  });

  function mountShell(html: string, nonTextControlShortcuts?: boolean) {
    const shell = document.createElement("aside");
    shell.innerHTML = html;
    document.body.append(shell);
    const listen = vi.spyOn(shell, "addEventListener");
    const forward = vi.fn();
    const registry = createDesktopShortcutRegistry(host.catalog, platform);
    const cleanup = installPluginPanelInputFocus(shell, async (editing) => editing, platform, async () => () => undefined,
      { resolve: (event) => registry.resolve(event), forward }, undefined,
      nonTextControlShortcuts === undefined ? undefined : { nonTextControlShortcuts });
    const down = listen.mock.calls.find(([type]) => type === "pointerdown")![1] as EventListener;
    const keyDown = listen.mock.calls.find(([type]) => type === "keydown")![1] as EventListener;
    const key = (target: Element, value: string) => {
      const event = new KeyboardEvent("keydown", { key: value, code: `Key${value.toUpperCase()}`, cancelable: true,
        metaKey: platform === "macos", ctrlKey: platform !== "macos" });
      keyDown(trusted(Object.defineProperty(event, "target", { value: target })));
      return event;
    };
    return { shell, forward, cleanup, press: (target: Element) => down(trusted(Object.defineProperty(
      new MouseEvent("pointerdown", { button: 0 }), "target", { value: target }))), key };
  }

  it.each([undefined, false])("leave Ctrl or Cmd keys on a slider, list or check box alone (option %s)", async (option) => {
    const { shell, forward, cleanup, press, key } = mountShell(
      `<input type="range"><select><option>a</option></select><input type="checkbox">`, option);
    try {
      press(shell);
      await flush();
      for (const control of shell.querySelectorAll("input, select")) {
        for (const value of ["z", "s"]) expect(key(control, value).defaultPrevented).toBe(false);
      }
      expect(forward).not.toHaveBeenCalled();
    } finally { cleanup(); }
  });

  it("keep a selected report's keys: Undo there ends the selection and goes nowhere", async () => {
    const { shell, forward, cleanup, press, key } = mountShell(`<div class="plugin-report"><p>Result text</p></div>`);
    try {
      press(shell);
      await flush();
      const text = shell.querySelector("p")!;
      const range = document.createRange();
      range.selectNodeContents(text);
      document.getSelection()!.addRange(range);
      expect(key(text, "z").defaultPrevented).toBe(true);
      expect(forward).not.toHaveBeenCalled();
      expect(document.getSelection()!.isCollapsed).toBe(true);
      // With no selection, the next press reaches the document, as it always has.
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "z", code: "KeyZ" }));
      key(text, "z");
      expect(forward).toHaveBeenCalledExactlyOnceWith("edit.undo");
    } finally { cleanup(); }
  });
});

// @vitest-environment jsdom
// The Size field and the keyboard: Return commits the size once and gives the keyboard back, so that the next key (Delete,
// Backspace, an element key) is the drawing's and the model's, and never goes into the field. In the page (the panel's own
// form) and in the panel window of its own, under the real keyboard lease, whose Return handling never sees a key the field
// already handled (`data-palette-return-releases` is installed only by the palettes' windows, so it is no help here).
import { defaultModel3dSettings } from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listenForWorkshop3dPanelActions, publishWorkshop3dPanelSnapshot, type Workshop3dPanelAction, type Workshop3dPanelTargetState } from "./panelBridge";
import { Workshop3dPanelControls } from "./Workshop3dPanel";
import { Workshop3dPanelWindow } from "./Workshop3dPanelWindow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  invoke: vi.fn(async (name: string, _args?: unknown): Promise<unknown> =>
    name === "register_plugin_panel_input_focus" ? "page" : name === "set_plugin_panel_input_focus" ? true : undefined)
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../../plugins/pluginPanelPointerFeed", () => ({ installPluginPanelPointerFeed: () => () => undefined }));
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => true,
  startPaletteWindowDrag: async () => undefined,
  listenForToolsetCommandSpecs: async () => () => undefined
}));
vi.mock("../../window-manager/tauriEvents", async original => ({
  ...await original<typeof import("../../window-manager/tauriEvents")>(),
  listenTauriEvent: async () => () => undefined,
  listenCurrentWindowEvent: async () => () => undefined
}));

function state(): Workshop3dPanelTargetState {
  return {
    tabId: "tab", selectedId: "m", live: { phase: "rest", show: "3d", hidesDrawing: true, held: false },
    settings: { ...defaultModel3dSettings }, size: 1, show: "3d", modelStatus: "current", status: "", selectToolActive: true
  };
}

async function flush() {
  await act(async () => { for (let turn = 0; turn < 40; turn += 1) await Promise.resolve(); });
}

describe("the Size field gives the keyboard back at Return", () => {
  let container: HTMLDivElement;
  let root: Root;
  let sizes: number[];
  let stop: (() => void) | undefined;
  /** What a window-level key handler (the drawing's) is given. */
  let reached: KeyboardEvent[];
  const toWindow = (event: KeyboardEvent) => { reached.push(event); };

  beforeEach(() => {
    sizes = [];
    reached = [];
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    window.addEventListener("keydown", toWindow);
  });
  afterEach(async () => {
    window.removeEventListener("keydown", toWindow);
    await act(async () => root.unmount());
    stop?.();
    stop = undefined;
    container.remove();
    native.invoke.mockClear();
  });

  const field = () => container.querySelector<HTMLInputElement>("input[aria-label='Size in percent']")!;
  const typed = async (text: string) => act(async () => {
    field().focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  const enter = () => act(async () => {
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  /** A key as the browser sends it to the focused element (or the body when none is). */
  const press = (name: string) => act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });

  function expectKeyboardBack() {
    expect(document.activeElement).not.toBe(field());
    expect(document.activeElement === document.body || !(document.activeElement instanceof HTMLInputElement)).toBe(true);
  }

  it("in the page: commits the typed size once and leaves the field, so that Delete and a letter reach the window, not the field", async () => {
    await act(async () => { root.render(createElement(Workshop3dPanelControls, {
      state: state(), onAction: action => { if (action.kind === "size") sizes.push(action.size); }
    })); });
    await typed("150");
    await enter();
    expect(sizes).toEqual([1.5]);
    expectKeyboardBack();
    await press("Delete");
    await press("n");
    expect(reached.map(event => event.key)).toEqual(["Enter", "Delete", "n"]);
    expect(reached.at(-1)!.target).toBe(document.body);
    // A blur after the Return commits nothing more.
    await act(async () => { field().blur(); });
    expect(sizes).toEqual([1.5]);
  });

  it("in the panel window: the same, under the real keyboard lease", async () => {
    const actions: Workshop3dPanelAction[] = [];
    stop = listenForWorkshop3dPanelActions(action => { actions.push(action); });
    await act(async () => { root.render(createElement(Workshop3dPanelWindow)); });
    await act(async () => { await publishWorkshop3dPanelSnapshot({ revision: 1, state: state() }); });
    await flush();
    await typed("150");
    await enter();
    await flush();
    expect(actions.filter(action => action.kind === "size").map(action => (action as { size: number }).size)).toEqual([1.5]);
    expectKeyboardBack();
  });

  it("leaves the field at Escape with the typed draft dropped, as before", async () => {
    await act(async () => { root.render(createElement(Workshop3dPanelControls, {
      state: state(), onAction: action => { if (action.kind === "size") sizes.push(action.size); }
    })); });
    await typed("150");
    await act(async () => { field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(field().value).toBe("100");
    expect(sizes).toEqual([]);
  });
});

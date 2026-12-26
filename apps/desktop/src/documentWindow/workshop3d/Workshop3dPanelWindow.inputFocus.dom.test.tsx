// @vitest-environment jsdom
// The panel's sliders under the real keyboard lease (`installPluginPanelInputFocus`): its native deactivation, the keys
// it lets through and the Escape it keeps.
import { defaultModel3dSettings } from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NativePanelFocusEvent } from "../../plugins/pluginPanelInputFocus";
import { listenForWorkshop3dPanelActions, publishWorkshop3dPanelSnapshot, type Workshop3dPanelAction, type Workshop3dPanelTargetState } from "./panelBridge";
import { Workshop3dPanelWindow } from "./Workshop3dPanelWindow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  invoke: vi.fn(async (name: string, _args?: unknown): Promise<unknown> =>
    name === "register_plugin_panel_input_focus" ? "page" : name === "set_plugin_panel_input_focus" ? true : undefined),
  focus: undefined as undefined | ((event: { payload: NativePanelFocusEvent }) => void)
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
  listenCurrentWindowEvent: async (name: string, handler: (event: { payload: NativePanelFocusEvent }) => void) => {
    if (name === "chemdraft://plugin-panel-focus") native.focus = handler;
    return () => undefined;
  }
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

describe("the native 3D Workshop panel's sliders under the real keyboard lease", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actions: Workshop3dPanelAction[];
  let stop: () => void;
  let leasePress: EventListener;

  beforeEach(async () => {
    actions = [];
    stop = listenForWorkshop3dPanelActions(action => { actions.push(action); });
    const attach = vi.spyOn(document.body, "addEventListener");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(Workshop3dPanelWindow)); });
    leasePress = attach.mock.calls.find(([type, , capture]) => type === "pointerdown" && capture === true)![1] as EventListener;
    attach.mockRestore();
    await act(async () => { await publishWorkshop3dPanelSnapshot({ revision: 1, state: state() }); });
    await flush();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    stop();
    container.remove();
    native.invoke.mockClear();
  });

  const slider = () => container.querySelector<HTMLInputElement>("[data-setting='depthFade']")!;
  const settings = () => actions.filter(action => action.kind === "setting");
  function pointer(type: string) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1
    });
    Object.defineProperties(event, { pointerId: { value: 2 }, pointerType: { value: "pen" }, isPrimary: { value: true } });
    return event;
  }
  async function move(value: number) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), String(value));
      slider().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  /** A drag step as a browser gives it: a movement with the button down, then the slider's `input`. */
  async function drag(value: number) {
    await act(async () => { slider().dispatchEvent(pointer("pointermove")); });
    await move(value);
  }
  async function key(type: "keydown" | "keyup", name: string) {
    const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, key: name, code: name });
    await act(async () => { slider().dispatchEvent(event); });
    return event;
  }
  /** A press as the webview gives it: the lease hears a trusted press, which jsdom cannot make. */
  async function press() {
    leasePress({ target: slider(), button: 0, isPrimary: true, isTrusted: true } as unknown as Event);
    await act(async () => { slider().focus(); slider().dispatchEvent(pointer("pointerdown")); });
    await flush();
  }
  const generation = () => (native.invoke.mock.calls.filter(([name]) => name === "set_plugin_panel_input_focus").at(-1)![1] as {
    generation: number;
  }).generation;

  it("stores once at the native deactivation in mid-drag; the pointer still down previews, and its release stores", async () => {
    await press();
    await drag(40);
    await drag(65);
    expect(settings()).toEqual([]);
    await act(async () => native.focus!({ payload: { kind: "deactivated", generation: generation() } }));
    await flush();
    expect(settings()).toEqual([expect.objectContaining({ key: "depthFade", value: 0.65 })]);
    // The same pen, still down, moves on: it holds the slider again.
    await drag(80);
    expect(actions.at(-1)).toMatchObject({ kind: "preview", value: 0.8 });
    await act(async () => { slider().dispatchEvent(pointer("pointerup")); });
    await flush();
    expect(settings().map(action => action.value)).toEqual([0.65, 0.8]);
  });

  it("lets a held arrow through to the slider and stores it once at that key's own key-up", async () => {
    await press();
    await act(async () => { slider().dispatchEvent(pointer("pointerup")); });
    for (const value of [31, 32, 33]) {
      expect((await key("keydown", "ArrowRight")).defaultPrevented).toBe(false);
      await move(value);
    }
    await key("keyup", "Shift");
    await act(async () => { slider().dispatchEvent(new Event("change", { bubbles: true })); });
    await flush();
    expect(settings()).toEqual([]);
    await key("keyup", "ArrowRight");
    await flush();
    expect(settings()).toEqual([expect.objectContaining({ key: "depthFade", value: 0.33 })]);
  });

  it("gives Escape in mid-drag to the slider: it stores once, and the panel stays open", async () => {
    await press();
    await move(70);
    expect((await key("keydown", "Escape")).defaultPrevented).toBe(true);
    await flush();
    expect(settings()).toEqual([expect.objectContaining({ key: "depthFade", value: 0.7 })]);
    expect(native.invoke.mock.calls.some(([name]) => name === "hide_plugin_panel_window")).toBe(false);
    await act(async () => { slider().dispatchEvent(pointer("pointerup")); });
    await flush();
    expect(settings()).toHaveLength(1);
  });
});

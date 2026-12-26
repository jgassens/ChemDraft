// @vitest-environment jsdom
import { defaultModel3dSettings } from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  listenForWorkshop3dPanelActions, publishWorkshop3dPanelSnapshot, sendWorkshop3dPanelAction, workshop3dPanelActionsSent,
  type Workshop3dPanelAction, type Workshop3dPanelTargetState
} from "./panelBridge";
import { Workshop3dPanelWindow } from "./Workshop3dPanelWindow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({ invoke: vi.fn(async (_name: string, _args?: unknown) => undefined) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../../plugins/pluginPanelInputFocus", () => ({
  installPluginPanelInputFocus: () => () => undefined, listenPanelDeactivation: () => () => undefined
}));
vi.mock("../../plugins/pluginPanelPointerFeed", () => ({ installPluginPanelPointerFeed: () => () => undefined }));
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => true,
  startPaletteWindowDrag: async () => undefined
}));

function state(overrides: Partial<Workshop3dPanelTargetState> = {}): Workshop3dPanelTargetState {
  return {
    tabId: "tab", selectedId: "m", live: { phase: "rest", show: "3d", hidesDrawing: true, held: false },
    settings: { ...defaultModel3dSettings }, size: 1, show: "3d", modelStatus: "current", status: "", selectToolActive: true, ...overrides
  };
}

describe("the native 3D Workshop panel side", () => {
  let container: HTMLDivElement;
  let root: Root;
  let revision: number;
  let actions: Workshop3dPanelAction[];
  let stop: () => void;
  beforeEach(async () => {
    revision = 0;
    actions = [];
    stop = listenForWorkshop3dPanelActions(action => { actions.push(action); });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(Workshop3dPanelWindow)); });
    await publish(state());
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    stop();
    container.remove();
    native.invoke.mockClear();
    vi.unstubAllGlobals();
  });
  async function publish(next: Workshop3dPanelTargetState) {
    await act(async () => { await publishWorkshop3dPanelSnapshot({ revision: ++revision, state: next }); });
  }
  const panel = () => container.querySelector<HTMLElement>("[data-workshop3d-panel='native']")!;
  function sliderPointer(type: string, pointerId = 1) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1 });
    Object.defineProperties(event, { pointerId: { value: pointerId }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    return event;
  }
  async function change(element: Element, value: string) {
    await act(async () => {
      const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
      if (!(element instanceof HTMLSelectElement)) element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("sends plain actions for every setting, the show switch, renewal, and closing", async () => {
    for (const [key, value] of [["style", "stick"], ["look", "flat"], ["hydrogens", "none"], ["atomLabels", "all"], ["background", "card"]] as const) {
      await change(panel().querySelector(`[data-setting='${key}']`)!, value);
      expect(actions.at(-1)).toMatchObject({ kind: "setting", key, value });
    }
    await act(async () => panel().querySelector<HTMLButtonElement>("[data-mode='both']")!.click());
    expect(actions.at(-1)).toMatchObject({ kind: "show", show: "both", tabId: "tab", moleculeId: "m" });
    await publish(state({ modelStatus: "outdated", modelReason: "the drawing changed" }));
    expect(panel().textContent).toContain("This 3D model is out of date.");
    await act(async () => panel().querySelector<HTMLButtonElement>(".workshop3d-renew")!.click());
    expect(actions.at(-1)).toMatchObject({ kind: "renew" });
    await act(async () => panel().querySelector<HTMLButtonElement>("[aria-label='Close 3D Workshop']")!.click());
    expect(native.invoke.mock.calls.some(([name]) => name === "hide_plugin_panel_window")).toBe(true);
  });

  it("previews a moving slider and sends its setting when it is let go, also by the closing window", async () => {
    const slider = panel().querySelector<HTMLInputElement>("[data-setting='perspective']")!;
    const move = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, value);
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sent = actions.length;
    await act(async () => { slider.dispatchEvent(sliderPointer("pointerdown")); });
    await move("40");
    await move("65");
    // The thumb stays where the hand is, though the document's snapshot has not caught up.
    expect(slider.value).toBe("65");
    await act(async () => { slider.dispatchEvent(sliderPointer("pointerup")); });
    expect(actions.slice(sent)).toEqual([
      expect.objectContaining({ kind: "preview", key: "perspective", value: 0.4 }),
      expect.objectContaining({ kind: "preview", key: "perspective", value: 0.65 }),
      expect.objectContaining({ kind: "setting", key: "perspective", value: 0.65, tabId: "tab", moleculeId: "m" })
    ]);
    await move("70");
    await act(async () => panel().querySelector<HTMLButtonElement>("[aria-label='Close 3D Workshop']")!.click());
    expect(actions.at(-1)).toMatchObject({ kind: "setting", key: "perspective", value: 0.7 });
  });

  it("keeps a drag begun before its own last value came back, whatever state arrived first", async () => {
    const slider = () => panel().querySelector<HTMLInputElement>("[data-setting='perspective']")!;
    const move = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), value);
      slider().dispatchEvent(new Event("input", { bubbles: true }));
    });
    const stored = (perspective: number, status = "") => state({ settings: { ...defaultModel3dSettings, perspective }, status });
    await publish(stored(0.3));
    await act(async () => { slider().dispatchEvent(sliderPointer("pointerdown")); });
    await move("60");
    expect(actions.at(-1)).toMatchObject({ kind: "preview", value: 0.6, from: 0.3 });
    await act(async () => { slider().dispatchEvent(sliderPointer("pointerup")); });
    expect(actions.at(-1)).toMatchObject({ kind: "setting", key: "perspective", value: 0.6 });
    // A state the document sent before it had stored 60.
    await publish(stored(0.3, "Something else changed."));
    await act(async () => { slider().dispatchEvent(sliderPointer("pointerdown")); });
    await move("80");
    // By the time this preview arrives, the document holds the 60 sent before it.
    expect(actions.at(-1)).toMatchObject({ kind: "preview", value: 0.8, from: 0.6 });
    await publish(stored(0.6, "Something else changed."));
    expect(slider().value).toBe("80");
    await act(async () => { slider().dispatchEvent(sliderPointer("pointerup")); });
    expect(actions.at(-1)).toMatchObject({ kind: "setting", key: "perspective", value: 0.8 });
  });

  it("sends actions one after another, leaves out a waiting preview a newer value replaced, and goes on after a failure", async () => {
    const forwarded: unknown[] = [];
    let release = () => {};
    native.invoke.mockImplementation(async (name: string, args?: unknown) => {
      const payload = (args as { payload?: Workshop3dPanelAction } | undefined)?.payload;
      if (name !== "plugin_panel_event_forward" || !payload) return undefined;
      forwarded.push(payload.kind === "preview" || payload.kind === "setting" ? `${payload.kind} ${payload.key} ${payload.value}` : payload.kind);
      if (forwarded.length === 1) await new Promise<void>(resolve => { release = resolve; });
      if (payload.kind === "renew") throw new Error("the window went away");
      return undefined;
    });
    try {
      const target = { tabId: "tab", moleculeId: "m" };
      const first = sendWorkshop3dPanelAction({ ...target, kind: "preview", key: "depthFade", value: 0.1, from: 0.3 });
      await act(async () => { await Promise.resolve(); });
      const sends = [
        first,
        sendWorkshop3dPanelAction({ ...target, kind: "preview", key: "depthFade", value: 0.2, from: 0.3 }),
        sendWorkshop3dPanelAction({ ...target, kind: "preview", key: "perspective", value: 0.5, from: 0.3 }),
        sendWorkshop3dPanelAction({ ...target, kind: "preview", key: "depthFade", value: 0.3, from: 0.3 }),
        sendWorkshop3dPanelAction({ ...target, kind: "renew" }),
        sendWorkshop3dPanelAction({ ...target, kind: "setting", key: "depthFade", value: 0.4 })
      ];
      let drained = false;
      void workshop3dPanelActionsSent().then(() => { drained = true; });
      await act(async () => { await Promise.resolve(); });
      // The first is on its way: nothing overtakes it.
      expect(forwarded).toEqual(["preview depthFade 0.1"]);
      expect(drained).toBe(false);
      await act(async () => { release(); await Promise.allSettled(sends); });
      expect(forwarded).toEqual(["preview depthFade 0.1", "preview perspective 0.5", "renew", "setting depthFade 0.4"]);
      expect((await Promise.allSettled(sends)).map(result => result.status))
        .toEqual(["fulfilled", "fulfilled", "fulfilled", "fulfilled", "rejected", "fulfilled"]);
      expect(drained).toBe(true);
    } finally {
      release();
      native.invoke.mockImplementation(async () => undefined);
    }
  });

  it("sends a slider that another molecule replaces with the old molecule's name", async () => {
    const slider = panel().querySelector<HTMLInputElement>("[data-setting='depthFade']")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "90");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await publish(state({ selectedId: "other" }));
    expect(actions.at(-1)).toMatchObject({ kind: "setting", key: "depthFade", value: 0.9, tabId: "tab", moleculeId: "m" });
    expect(panel().querySelector<HTMLInputElement>("[data-setting='depthFade']")!.value)
      .toBe(String(Math.round(defaultModel3dSettings.depthFade * 100)));
  });

  it("validates typed sizes, and applies valid sizes and 100%", async () => {
    for (const value of ["0", "", "5000", "text"]) {
      const input = panel().querySelector<HTMLInputElement>("[aria-label='Size in percent']")!;
      const before = actions.length;
      await change(input, value);
      await act(async () => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
      expect(actions.slice(before).filter(action => action.kind === "size")).toEqual([]);
      expect(panel().textContent).toContain("Size is 25 to 800%.");
    }
    const input = panel().querySelector<HTMLInputElement>("[aria-label='Size in percent']")!;
    await change(input, "150");
    await act(async () => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(actions.at(-1)).toMatchObject({ kind: "size", size: 1.5 });
    expect(input.value).toBe("100");
    await publish(state({ size: 1.5 }));
    await act(async () => panel().querySelector<HTMLButtonElement>(".workshop3d-100")!.click());
    expect(actions.at(-1)).toMatchObject({ kind: "size", size: 1 });
  });

  it("answers an older document revision with the panel's high-water mark", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: native.invoke });
    await publish(state({ settings: { ...defaultModel3dSettings, style: "stick" } }));
    const current = revision;
    await act(async () => {
      await publishWorkshop3dPanelSnapshot({ revision: current - 1, state: state() });
    });
    expect(panel().querySelector<HTMLSelectElement>("[data-setting='style']")!.value).toBe("stick");
    expect(native.invoke.mock.calls.some(([name, args]) => name === "plugin_panel_event_forward" &&
      (args as { event?: string; payload?: { after?: number } }).event === "chemdraft://workshop3d-panel-request" &&
      (args as { payload: { after: number } }).payload.after === current)).toBe(true);
  });

  it("keeps a typed size through settling sizes and discards it to the latest model size", async () => {
    const input = () => panel().querySelector<HTMLInputElement>("[aria-label='Size in percent']")!;
    await change(input(), "150");
    await publish(state({ size: 1.01 }));
    expect(input().value).toBe("150");
    await publish(state({ size: 1.02 }));
    expect(input().value).toBe("150");
    await act(async () => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(input().value).toBe("102");
    expect(actions.filter(action => action.kind === "size")).toEqual([]);
  });

  it("drops a size draft when disabled and shows the model's size or nothing", async () => {
    const input = () => panel().querySelector<HTMLInputElement>("[aria-label='Size in percent']")!;
    await change(input(), "150");
    await publish(state({ live: { phase: "2d", show: "2d", hidesDrawing: false, held: false }, size: undefined, show: "2d" }));
    expect(input().disabled).toBe(true);
    expect(input().value).toBe("");
    await publish(state({ live: { phase: "2d", show: "2d", hidesDrawing: false, held: false }, size: 1.02, show: "2d" }));
    expect(input().value).toBe("102");
    await publish(state({ size: 1.03 }));
    expect(input().value).toBe("103");
  });

  it("puts live work, display-only and Workshop reasons before tool and 2D guidance", async () => {
    await publish(state({
      live: { phase: "preparing", show: "2d", hidesDrawing: false, held: false }, status: "Answer the open dialog first."
    }));
    expect(panel().querySelector("[data-workshop3d-status]")?.textContent).toBe("Making the 3D shape…");
    await publish(state({
      live: { phase: "rest", show: "3d", hidesDrawing: true, held: false, displayOnly: true, pullRefused: "no engine" },
      size: undefined, status: "This 3D model can be shown but not changed here: detail."
    }));
    expect(panel().querySelector("[data-workshop3d-status]")?.textContent).toBe("Atoms can't be pulled: no engine");
    await publish(state({
      live: { phase: "rest", show: "3d", hidesDrawing: true, held: false, displayOnly: true },
      size: undefined, status: "This 3D model can be shown but not changed here: detail."
    }));
    expect(panel().querySelector("[data-workshop3d-status]")?.textContent).toBe("This model can be shown but not changed here.");
    await publish(state({
      live: { phase: "2d", show: "2d", hidesDrawing: false, held: false }, size: undefined, show: "3d", status: "Answer the open dialog first."
    }));
    expect(panel().querySelector("[data-workshop3d-status]")?.textContent).toBe("Answer the open dialog first.");
    await publish(state({
      live: { phase: "2d", show: "2d", hidesDrawing: false, held: false }, size: undefined, show: "3d", status: "", selectToolActive: false
    }));
    expect(panel().querySelector("[data-workshop3d-status]")?.textContent).toBe("Choose the Select tool to change how the model looks.");
    await publish(state({
      live: { phase: "2d", show: "2d", hidesDrawing: false, held: false }, size: undefined, show: "2d", selectToolActive: false
    }));
    expect(panel().querySelector("[data-workshop3d-status]")?.textContent).toBe("Choose 3D or Both to change how the model looks.");
  });

  it("shows selection, unreadable, settling, and no-engine states", async () => {
    await publish(state({ selectedId: undefined }));
    expect(panel().textContent).toContain("Select a molecule");
    await publish(state({ modelStatus: "unreadable", modelReason: "bad settings" }));
    expect(panel().textContent).toContain("This 3D model can't be read: bad settings");
    await publish(state({ live: { phase: "settling", show: "3d", hidesDrawing: true, held: false } }));
    expect(panel().textContent).toContain("The shape is settling…");
    await publish(state({ live: { phase: "rest", show: "3d", hidesDrawing: true, held: false, pullRefused: "the engine is not running" } }));
    expect(panel().textContent).toContain("Atoms can't be pulled: the engine is not running");
  });
});

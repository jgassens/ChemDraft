// @vitest-environment jsdom
// The panel's sliders without pointer capture: WebKit (macOS and WebKitGTK) moves no thumb while a range input holds
// the capture, so the slider listens on the window for its pointer's release instead. A release anywhere, seen or
// lost, ends the gesture with one store, and no listener outlives the gesture or the panel.
import { defaultModel3dSettings } from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  listenForWorkshop3dPanelActions, publishWorkshop3dPanelSnapshot, type Workshop3dPanelAction, type Workshop3dPanelTargetState
} from "./panelBridge";
import { Workshop3dBrowserPanel } from "./Workshop3dPanel";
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

function state(): Workshop3dPanelTargetState {
  return {
    tabId: "tab", selectedId: "m", live: { phase: "rest", show: "3d", hidesDrawing: true, held: false },
    settings: { ...defaultModel3dSettings }, size: 1, show: "3d", modelStatus: "current", status: "", selectToolActive: true
  };
}

const POINTER_TYPES = ["pointermove", "pointerup", "pointercancel", "pointerdown"];

/** The window's capture-phase pointer listeners now attached, by type. */
function windowPointerListeners(add: ReturnType<typeof vi.spyOn>, remove: ReturnType<typeof vi.spyOn>): number {
  const key = (call: unknown[]) => POINTER_TYPES.includes(call[0] as string) && call[2] === true;
  return add.mock.calls.filter(key).length - remove.mock.calls.filter(key).length;
}

function pointer(type: string, { pointerId = 1, isPrimary = true, buttons = type === "pointerdown" || type === "pointermove" ? 1 : 0,
  pointerType = "mouse" } = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: type === "pointermove" ? -1 : 0, buttons });
  Object.defineProperties(event, { pointerId: { value: pointerId }, pointerType: { value: pointerType }, isPrimary: { value: isPrimary } });
  return event;
}

describe("the 3D Workshop panel's sliders", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actions: Workshop3dPanelAction[];
  let stop: () => void;
  let capture: ReturnType<typeof vi.fn>;
  let add: ReturnType<typeof vi.spyOn>;
  let remove: ReturnType<typeof vi.spyOn>;
  const captureMethod = Object.getOwnPropertyDescriptor(Element.prototype, "setPointerCapture");

  beforeEach(async () => {
    actions = [];
    stop = listenForWorkshop3dPanelActions(action => { actions.push(action); });
    capture = vi.fn();
    Element.prototype.setPointerCapture = capture as unknown as Element["setPointerCapture"];
    add = vi.spyOn(window, "addEventListener");
    remove = vi.spyOn(window, "removeEventListener");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(Workshop3dPanelWindow)); });
    await act(async () => { await publishWorkshop3dPanelSnapshot({ revision: 1, state: state() }); });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    stop();
    container.remove();
    native.invoke.mockClear();
    vi.restoreAllMocks();
    if (captureMethod) Object.defineProperty(Element.prototype, "setPointerCapture", captureMethod);
    else Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  });

  const slider = () => container.querySelector<HTMLInputElement>("[data-setting='depthFade']")!;
  const hint = () => container.querySelector<HTMLElement>(".workshop3d-hint")!;
  const stores = () => actions.filter(action => action.kind === "setting");
  const previews = () => actions.filter(action => action.kind === "preview");
  const on = (target: EventTarget, type: string, init?: Parameters<typeof pointer>[1]) =>
    act(async () => { target.dispatchEvent(pointer(type, init)); });
  /** A drag step as a browser gives it: a movement with the button down, and the slider's `input`. */
  async function drag(value: number, over: EventTarget = slider(), pointerId = 1) {
    await on(over, "pointermove", { pointerId });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), String(value));
      slider().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const listening = () => windowPointerListeners(add, remove);

  it("never captures the pointer on the range input, and previews while it moves", async () => {
    await on(slider(), "pointerdown");
    await drag(40);
    await drag(55);
    expect(capture).not.toHaveBeenCalled();
    expect(previews().map(action => action.value)).toEqual([0.4, 0.55]);
    expect(stores()).toEqual([]);
    expect(slider().value).toBe("55");
    await on(slider(), "pointerup");
    expect(stores()).toEqual([expect.objectContaining({ key: "depthFade", value: 0.55, from: 0.3 })]);
  });

  it.each([
    ["another element of the panel", () => hint()],
    ["the document itself", () => document],
    ["the page outside the panel", () => document.body]
  ] as const)("stores once at a release over %s, and listens no more", async (_name, over) => {
    expect(listening()).toBe(0);
    await on(slider(), "pointerdown");
    expect(listening()).toBe(4);
    // The drag goes on beside the slider: the native range input keeps it.
    await drag(70, over());
    await on(over(), "pointerup");
    expect(stores()).toEqual([expect.objectContaining({ value: 0.7 })]);
    expect(listening()).toBe(0);
    await on(over(), "pointermove", { buttons: 0 });
    await on(slider(), "pointerup");
    expect(stores()).toHaveLength(1);
  });

  it("stores once at a cancel anywhere", async () => {
    await on(slider(), "pointerdown");
    await drag(20);
    await on(document.body, "pointercancel");
    expect(stores()).toEqual([expect.objectContaining({ value: 0.2 })]);
    expect(listening()).toBe(0);
  });

  it("finds a release lost outside the window at the next movement without the button, once back", async () => {
    await on(slider(), "pointerdown");
    await drag(65);
    // Released outside the window: no pointerup ever comes. Back over the panel, the button is up.
    await on(hint(), "pointermove", { buttons: 0 });
    expect(stores()).toEqual([expect.objectContaining({ value: 0.65 })]);
    expect(listening()).toBe(0);
  });

  it("finds a lost release at the next primary press elsewhere, and at the next press of the slider", async () => {
    await on(slider(), "pointerdown");
    await drag(45);
    await on(hint(), "pointerdown");
    expect(stores()).toEqual([expect.objectContaining({ value: 0.45 })]);
    expect(listening()).toBe(0);
    await on(slider(), "pointerdown");
    await drag(50);
    // Pressed again before any release: the first drag is a step of its own, the second one follows.
    await on(slider(), "pointerdown", { pointerId: 2 });
    expect(stores().map(action => action.value)).toEqual([0.45, 0.5]);
    await drag(60, slider(), 2);
    await on(document.body, "pointerup", { pointerId: 2 });
    expect(stores().map(action => action.value)).toEqual([0.45, 0.5, 0.6]);
    expect(listening()).toBe(0);
  });

  it("ignores a second pointer that is not primary (a palm), whose press and release end nothing", async () => {
    await on(slider(), "pointerdown", { pointerType: "pen" });
    await drag(40);
    await on(slider(), "pointerdown", { pointerId: 8, isPrimary: false, pointerType: "touch" });
    await on(hint(), "pointerdown", { pointerId: 9, isPrimary: false, pointerType: "touch" });
    await on(document.body, "pointerup", { pointerId: 8, isPrimary: false });
    await on(document.body, "pointerup", { pointerId: 9, isPrimary: false });
    await drag(80);
    expect(stores()).toEqual([]);
    await on(document.body, "pointerup");
    expect(stores()).toEqual([expect.objectContaining({ value: 0.8 })]);
    expect(listening()).toBe(0);
  });

  it("stores once when the panel is closed in mid-drag, and hears that pointer no more", async () => {
    await on(slider(), "pointerdown");
    await drag(75);
    await act(async () => container.querySelector<HTMLButtonElement>("[aria-label='Close 3D Workshop']")!.click());
    expect(stores()).toEqual([expect.objectContaining({ value: 0.75 })]);
    expect(listening()).toBe(0);
    await on(document.body, "pointermove");
    await on(document.body, "pointerup");
    expect(stores()).toHaveLength(1);
  });

  it("takes every listener down with the panel's page in mid-drag", async () => {
    await on(slider(), "pointerdown");
    await drag(35);
    expect(listening()).toBe(4);
    await act(async () => root.unmount());
    expect(listening()).toBe(0);
    root = createRoot(container);
  });

  it("drops the gesture of an opening before: its listeners go, and the new opening's slider starts anew", async () => {
    await on(slider(), "pointerdown");
    await drag(35);
    await act(async () => { await publishWorkshop3dPanelSnapshot({ revision: 2, state: { ...state(), opened: 5 } }); });
    await on(document.body, "pointermove");
    expect(listening()).toBe(0);
    await on(document.body, "pointerup");
    expect(stores()).toEqual([]);
  });
});

describe("the browser panel's sliders", () => {
  it("leave no window listener behind when the panel closes in mid-drag", async () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onAction = vi.fn();
    await act(async () => {
      root.render(createElement(Workshop3dBrowserPanel, { state: state(), onAction, onClose: () => undefined }));
    });
    const slider = container.querySelector<HTMLInputElement>("[data-setting='perspective']")!;
    await act(async () => { slider.dispatchEvent(pointer("pointerdown")); });
    expect(windowPointerListeners(add, remove)).toBe(4);
    await act(async () => root.unmount());
    expect(windowPointerListeners(add, remove)).toBe(0);
    await act(async () => { window.dispatchEvent(pointer("pointerup")); });
    expect(onAction).not.toHaveBeenCalled();
    container.remove();
    vi.restoreAllMocks();
  });
});

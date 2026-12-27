// @vitest-environment jsdom
import { defaultModel3dSettings } from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  listenForWorkshop3dPanelActions, publishWorkshop3dPanelSnapshot, sendWorkshop3dPanelAction, workshop3dPanelActionsSent,
  type Workshop3dPanelAction, type Workshop3dPanelTargetState
} from "./panelBridge";
import { PLUGIN_PANEL_CLOSED_EVENT } from "../../plugins/panelBridge";
import { Workshop3dPanelWindow, WORKSHOP3D_PANEL_CLOSE_WAIT_MS } from "./Workshop3dPanelWindow";
import { Workshop3dBrowserPanel } from "./Workshop3dPanel";
import { useWorkshop3dPanel } from "./useWorkshop3dPanel";
import type { Workshop3dController } from "./useWorkshop3d";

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

  /** The perspective slider, moved as a browser moves it; a store's answer is a state naming its number. */
  const perspective = () => panel().querySelector<HTMLInputElement>("[data-setting='perspective']")!;
  const slide = (value: number) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(perspective(), String(value));
    perspective().dispatchEvent(new Event("input", { bubbles: true }));
  });
  const onPerspective = (type: string, init: { pointerId?: number; pointerType?: string; isPrimary?: boolean; buttons?: number } = {}) =>
    act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, buttons: init.buttons ?? (type === "pointerdown" ? 1 : 0)
      });
      Object.defineProperties(event, {
        pointerId: { value: init.pointerId ?? 1 }, pointerType: { value: init.pointerType ?? "mouse" }, isPrimary: { value: init.isPrimary ?? true }
      });
      perspective().dispatchEvent(event);
    });
  const perspectiveKey = (type: "keydown" | "keyup", key: string, init: KeyboardEventInit = {}) =>
    act(async () => { perspective().dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, key, ...init })); });
  const stores = () => actions.filter((action): action is Extract<Workshop3dPanelAction, { kind: "setting" }> =>
    action.kind === "setting" && action.key === "perspective");
  const answered = (perspective: number, handled: number, opened = 1) =>
    publish(state({ settings: { ...defaultModel3dSettings, perspective }, handled, opened }));

  it("knows its own answers by number: stores 40 and 50, a drag to 70, then both answers, and 70 is stored once", async () => {
    await answered(0.3, 0);
    // Assistive technology: each change is stored at once.
    await slide(40);
    await slide(50);
    expect(stores().map(({ value, from }) => [value, from])).toEqual([[0.4, 0.3], [0.5, 0.4]]);
    const [first, second] = stores().map(store => store.seq!);
    expect(second).toBe(first! + 1);
    await onPerspective("pointerdown");
    await slide(70);
    // From the slider's own last store, which the document holds by the time the preview arrives.
    expect(actions.at(-1)).toMatchObject({ kind: "preview", value: 0.7, from: 0.5 });
    await answered(0.4, first!);
    expect(perspective().value).toBe("70");
    await answered(0.5, second!);
    expect(perspective().value).toBe("70");
    await onPerspective("pointerup");
    expect(stores().slice(2).map(({ value, from }) => [value, from])).toEqual([[0.7, 0.5]]);
    // Until its answer comes, the older state is not shown.
    await answered(0.5, second!);
    expect(perspective().value).toBe("70");
    await answered(0.7, stores().at(-1)!.seq!);
    expect(perspective().value).toBe("70");
    expect(stores()).toHaveLength(3);
  });

  it("after a refused store, previews and stores a drag from the value the document holds", async () => {
    await answered(0.3, 0);
    await slide(60);
    expect(perspective().value).toBe("60");
    await answered(0.3, stores().at(-1)!.seq!);
    expect(perspective().value).toBe("30");
    await onPerspective("pointerdown");
    await slide(50);
    expect(actions.at(-1)).toMatchObject({ kind: "preview", value: 0.5, from: 0.3 });
    await onPerspective("pointerup");
    expect(stores().at(-1)).toMatchObject({ value: 0.5, from: 0.3 });
  });

  it("drops a drag that began before its store was refused or undone, and the next movement starts afresh", async () => {
    await answered(0.3, 0);
    await slide(80);
    await onPerspective("pointerdown");
    await slide(85);
    expect(actions.at(-1)).toMatchObject({ kind: "preview", value: 0.85, from: 0.8 });
    // Stored and undone within one frame: the state that names the store holds the older value.
    await answered(0.3, stores().at(-1)!.seq!);
    expect(perspective().value).toBe("30");
    await slide(90);
    expect(actions.at(-1)).toMatchObject({ kind: "preview", value: 0.9, from: 0.3 });
    await onPerspective("pointerup");
    expect(stores().at(-1)).toMatchObject({ value: 0.9, from: 0.3 });
  });

  it("takes the first state of a new opening whatever its revision, and drops what the slider held", async () => {
    await answered(0.3, 0);
    await onPerspective("pointerdown");
    await slide(60);
    const held = actions.length;
    // A reloaded document publishes its own revisions again, from where the panel asked.
    await act(async () => {
      await publishWorkshop3dPanelSnapshot({ revision, state: state({ settings: { ...defaultModel3dSettings, perspective: 0.2 }, opened: 2, handled: 0 }) });
    });
    expect(perspective().value).toBe("20");
    // The gesture of before is over: its release stores nothing, and its draft is gone.
    await onPerspective("pointerup");
    expect(actions.slice(held)).toEqual([]);
    await act(async () => {
      await publishWorkshop3dPanelSnapshot({ revision: revision - 1, state: state({ settings: { ...defaultModel3dSettings, perspective: 0.2 }, opened: 3, handled: 0 }) });
    });
    await slide(25);
    expect(actions.at(-1)).toMatchObject({ kind: "setting", value: 0.25, from: 0.2, opened: 3 });
  });

  const values = () => stores().map(store => store.value);
  const pen = { pointerId: 2, pointerType: "pen" };

  it("stores again after a lost key-up: ArrowLeft goes down and never up, then a whole Home press is one store", async () => {
    await answered(0.3, 0);
    await perspectiveKey("keydown", "ArrowLeft");
    await slide(29);
    expect(stores()).toEqual([]);
    await perspectiveKey("keydown", "Home");
    await slide(0);
    await perspectiveKey("keyup", "Home");
    expect(stores().map(({ value, from }) => [value, from])).toEqual([[0, 0.3]]);
  });

  it("stores again after a lost release: a whole arrow press stores the drag and then itself, and the drag can go on", async () => {
    await answered(0.3, 0);
    await onPerspective("pointerdown");
    await slide(40);
    // The release never comes. The arrow's press ends the pointer's hold as lost capture does.
    await perspectiveKey("keydown", "ArrowRight");
    expect(values()).toEqual([0.4]);
    await slide(41);
    await perspectiveKey("keyup", "ArrowRight");
    expect(stores().map(({ value, from }) => [value, from])).toEqual([[0.4, 0.3], [0.41, 0.4]]);
    // The same pointer moving on with its button down holds again: one more step.
    await onPerspective("pointermove", { buttons: 1 });
    await slide(50);
    await onPerspective("pointermove", { buttons: 1 });
    await slide(60);
    expect(values()).toEqual([0.4, 0.41]);
    await onPerspective("pointerup");
    expect(values()).toEqual([0.4, 0.41, 0.6]);
  });

  it("stores a whole pen drag once after a mouse press whose release was lost", async () => {
    await answered(0.3, 0);
    await onPerspective("pointerdown");
    await onPerspective("pointerdown", pen);
    await onPerspective("pointermove", { ...pen, buttons: 1 });
    await slide(45);
    await slide(55);
    expect(stores()).toEqual([]);
    await onPerspective("pointerup", pen);
    expect(stores().map(({ value, from }) => [value, from])).toEqual([[0.55, 0.3]]);
    // The mouse's late release ends nothing.
    await onPerspective("pointerup");
    expect(stores()).toHaveLength(1);
  });

  it("stores a mouse drag at a pen's press into it, and the mouse moving on after the pen makes one step more", async () => {
    await answered(0.3, 0);
    await onPerspective("pointerdown");
    await slide(40);
    await onPerspective("pointerdown", pen);
    expect(values()).toEqual([0.4]);
    await slide(50);
    await onPerspective("pointerup", pen);
    expect(values()).toEqual([0.4, 0.5]);
    for (const value of [60, 70, 80]) {
      await onPerspective("pointermove", { buttons: 1 });
      await slide(value);
    }
    expect(values()).toEqual([0.4, 0.5]);
    await onPerspective("pointerup");
    expect(values()).toEqual([0.4, 0.5, 0.8]);
  });

  it("ignores a palm that touches down during a finger's drag", async () => {
    await answered(0.3, 0);
    const finger = { pointerId: 4, pointerType: "touch" };
    const palm = { pointerId: 5, pointerType: "touch", isPrimary: false };
    await onPerspective("pointerdown", finger);
    await slide(40);
    await onPerspective("pointerdown", palm);
    await slide(60);
    await onPerspective("pointerup", palm);
    expect(stores()).toEqual([]);
    await onPerspective("pointerup", finger);
    expect(values()).toEqual([0.6]);
  });

  it("ends a key gesture at the key-up of any slider key, two arrows held may be two steps, and Cmd coming up ends one", async () => {
    await answered(0.3, 0);
    await perspectiveKey("keydown", "ArrowUp");
    await slide(31);
    await perspectiveKey("keydown", "ArrowRight");
    await slide(32);
    await perspectiveKey("keyup", "ArrowUp");
    expect(values()).toEqual([0.32]);
    await perspectiveKey("keydown", "ArrowRight");
    await slide(33);
    await perspectiveKey("keyup", "ArrowRight");
    expect(values()).toEqual([0.32, 0.33]);
    // macOS swallows the arrow's key-up while Cmd is down.
    await perspectiveKey("keydown", "ArrowRight");
    await slide(34);
    await perspectiveKey("keydown", "Meta", { metaKey: true });
    expect(stores()).toHaveLength(2);
    await perspectiveKey("keyup", "Meta");
    expect(values()).toEqual([0.32, 0.33, 0.34]);
  });

  it("ignores a state of an older opening that arrives late", async () => {
    await publish(state({ settings: { ...defaultModel3dSettings, perspective: 0.2 }, opened: 5, handled: 0 }));
    expect(perspective().value).toBe("20");
    await publish(state({ settings: { ...defaultModel3dSettings, perspective: 0.9 }, opened: 4, handled: 0 }));
    expect(perspective().value).toBe("20");
    await slide(25);
    expect(actions.at(-1)).toMatchObject({ kind: "setting", value: 0.25, from: 0.2, opened: 5 });
  });

  it.each(["opened anew", "not opened anew"] as const)(
    "while closing waits for a slow send, %s: hides and reports the panel closed only if not", async reopened => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const release: (() => void)[] = [];
      native.invoke.mockImplementation(async (name: string, args?: unknown) => {
        if (name === "plugin_panel_event_forward" && (args as { event?: string }).event === "chemdraft://workshop3d-panel-action" &&
            release.length === 0) await new Promise<void>(resolve => { release.push(resolve); });
        return undefined;
      });
      const closings = vi.fn();
      window.addEventListener(PLUGIN_PANEL_CLOSED_EVENT, closings);
      try {
        await answered(0.3, 0);
        await slide(40);
        await act(async () => panel().querySelector<HTMLButtonElement>("[aria-label='Close 3D Workshop']")!.click());
        // The document runs the command again before the send returns: a new opening shows the panel.
        if (reopened === "opened anew") await answered(0.4, 0, 2);
        await act(async () => { await vi.advanceTimersByTimeAsync(WORKSHOP3D_PANEL_CLOSE_WAIT_MS + 10); });
        const hidden = native.invoke.mock.calls.some(([name]) => name === "hide_plugin_panel_window");
        expect([hidden, closings.mock.calls.length > 0]).toEqual(reopened === "opened anew" ? [false, false] : [true, true]);
      } finally {
        window.removeEventListener(PLUGIN_PANEL_CLOSED_EVENT, closings);
        release.splice(0).forEach(resolve => resolve());
        native.invoke.mockImplementation(async () => undefined);
        await act(async () => { await workshop3dPanelActionsSent(); });
        vi.useRealTimers();
      }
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

  const sizeBox = () => panel().querySelector<HTMLInputElement>("[aria-label='Size in percent']")!;

  it("scrolls the panel for a wheel over the focused Size box, and changes no number, draft or focus", async () => {
    const scroller = panel().querySelector<HTMLElement>(".workshop3d-native-content")!;
    const top = scrollable(scroller, 100);
    await change(sizeBox(), "150");
    sizeBox().focus();
    const sent = actions.length;
    // Not passive, and prevented: the browser would step the number instead of scrolling.
    expect(wheel(sizeBox(), { deltaY: 100 }).defaultPrevented).toBe(true);
    expect(top()).toBe(200);
    // By lines and by pages, as `deltaMode` says.
    wheel(sizeBox(), { deltaY: -3, deltaMode: WheelEvent.DOM_DELTA_LINE });
    expect(top()).toBe(152);
    wheel(sizeBox(), { deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_PAGE });
    expect(top()).toBe(452);
    // A pinch on a trackpad (a wheel with Ctrl) scrolls nothing anywhere in the panel, and steps nothing.
    expect(wheel(sizeBox(), { deltaY: 100, ctrlKey: true }).defaultPrevented).toBe(true);
    expect(top()).toBe(452);
    expect(sizeBox().value).toBe("150");
    expect(document.activeElement).toBe(sizeBox());
    expect(actions.slice(sent)).toEqual([]);
  });

  it("leaves a wheel that can't be canceled to the browser, so the panel does not scroll twice", () => {
    const top = scrollable(panel().querySelector<HTMLElement>(".workshop3d-native-content")!, 100);
    sizeBox().focus();
    wheel(sizeBox(), { deltaY: 100, cancelable: false });
    expect(top()).toBe(100);
  });

  it("leaves a wheel over the Size box to the browser while the keyboard is elsewhere, and listens no more once gone", async () => {
    const box = sizeBox();
    expect(wheel(box, { deltaY: 100 }).defaultPrevented).toBe(false);
    const remove = vi.spyOn(box, "removeEventListener");
    await publish(state({ selectedId: undefined }));
    expect(box.isConnected).toBe(false);
    expect(remove.mock.calls.map(([type]) => type)).toContain("wheel");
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

  it("asks as a new page first, after a state reached it unasked, and with its revision after that", async () => {
    const asks = () => native.invoke.mock.calls.flatMap(([name, args]) => {
      const sent = args as { event?: string; payload?: { after?: number } } | undefined;
      return name === "plugin_panel_event_forward" && sent?.event === "chemdraft://workshop3d-panel-request" ? [sent.payload!.after] : [];
    });
    // The state published in `beforeEach` came before any request of this page.
    expect(panel().querySelector("[data-setting='style']")).not.toBeNull();
    expect(asks()).toEqual([]);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(asks()).toEqual([0, revision]);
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
    expect(panel().querySelector("[data-workshop3d-status]")?.textContent).toBe("Atoms can't be pulled. Dragging turns the model. No engine.");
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
    // What matters first; the reason after it, as a sentence of its own with one full stop.
    expect(panel().textContent).toContain("Atoms can't be pulled. Dragging turns the model. The engine is not running.");
    await publish(state({ live: { phase: "rest", show: "3d", hidesDrawing: true, held: false, pullRefused: "the 3D engine stopped." } }));
    expect(panel().querySelector("[data-workshop3d-status]")?.textContent)
      .toBe("Atoms can't be pulled. Dragging turns the model. The 3D engine stopped.");
  });
});

/** jsdom lays nothing out and keeps `scrollTop` at 0: the element is given one that holds what it is set to. */
function scrollable(element: HTMLElement, start: number): () => number {
  let top = start;
  Object.defineProperty(element, "scrollTop", { configurable: true, get: () => top, set: (next: number) => { top = next; } });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: 300 });
  return () => top;
}

function wheel(target: Element, init: WheelEventInit): WheelEvent {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("the browser 3D Workshop panel", () => {
  it("scrolls its body for a wheel over the focused Size box", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onAction = vi.fn();
    await act(async () => {
      root.render(createElement(Workshop3dBrowserPanel, { state: state(), onAction, onClose: () => undefined }));
    });
    const input = container.querySelector<HTMLInputElement>("[aria-label='Size in percent']")!;
    const top = scrollable(container.querySelector<HTMLElement>(".workshop3d-body")!, 40);
    input.focus();
    expect(wheel(input, { deltaY: -25 }).defaultPrevented).toBe(true);
    expect(top()).toBe(15);
    expect(input.value).toBe("100");
    expect(onAction).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    container.remove();
  });
});

describe("the browser 3D Workshop panel's show row", () => {
  it.each([[1, "gives back"], [0, "keeps"]] as const)("sends a choice once and, for a click of detail %s, %s the keyboard", async (detail, way) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onAction = vi.fn();
    await act(async () => {
      root.render(createElement(Workshop3dBrowserPanel, { state: state(), onAction, onClose: () => undefined }));
    });
    const twoD = container.querySelector<HTMLButtonElement>("[data-mode='2d']")!;
    twoD.focus();
    await act(async () => { twoD.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail })); });
    expect(onAction.mock.calls.filter(([action]) => action.kind === "show")).toEqual([[expect.objectContaining({ show: "2d" })]]);
    expect(document.activeElement).toBe(way === "keeps" ? twoD : document.body);
    await act(async () => root.unmount());
    container.remove();
  });
});

describe("the document side's request for the 3D Workshop's window", () => {
  /** Opens the panel from a document window whose canvas starts `canvasTop` pixels down its page. */
  async function requested(canvasTop: number | undefined) {
    native.invoke.mockClear();
    const canvas = document.createElement("section");
    canvas.className = "canvas-region";
    if (canvasTop !== undefined) {
      canvas.getBoundingClientRect = () => ({ top: canvasTop }) as DOMRect;
      document.body.append(canvas);
    }
    const workshop = {
      open: vi.fn(), subscribe: () => () => undefined,
      panel: { snapshot: () => state(), storePreview: vi.fn(), dropPreview: vi.fn() }
    } as unknown as Workshop3dController;
    let command!: () => void;
    function Host() {
      command = useWorkshop3dPanel({ workshop, tabId: "tab", setStatus: () => undefined, drawView: () => undefined }).command;
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => { root.render(createElement(Host)); });
    await act(async () => { command(); });
    const opened = () => native.invoke.mock.calls.flatMap(([name, args]) => {
      const request = (args as { request?: Record<string, unknown> } | undefined)?.request;
      return name === "open_plugin_panel_window" && request ? [request] : [];
    });
    await vi.waitFor(() => expect(opened()).toHaveLength(1));
    await act(async () => root.unmount());
    canvas.remove();
    return opened()[0]!;
  }

  it("names the height of the page's bars beside the first place it asks for", async () => {
    expect(await requested(71)).toMatchObject({
      firstPlacement: "besideMain",
      firstPlacementBars: { top: 71, pageWidth: window.innerWidth, pageHeight: window.innerHeight }
    });
  });

  it("sends no bars where the page shows no canvas", async () => {
    const request = await requested(undefined);
    expect(request).toMatchObject({ firstPlacement: "besideMain" });
    expect(request).not.toHaveProperty("firstPlacementBars");
  });
});

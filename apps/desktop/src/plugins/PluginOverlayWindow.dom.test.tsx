// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectShortcutPlatform } from "@chemdraft/shortcut-engine";
import { OVERLAY_BUSY_MESSAGE } from "./pluginCanvasOverlayControls";
import type { PluginPanelActionResult } from "./pluginPanelActionTypes";
import { overlayWindowId, OVERLAY_ACTION_EVENT, OVERLAY_ANSWER_TIMEOUT_MS, OVERLAY_NO_ANSWER } from "./overlayWindowBridge";
import { firstPaintEnvironment, PluginOverlayWindow } from "./PluginOverlayWindow";
import { overlayBridgeHarness, testOverlay } from "../testSupport/overlayWindowHarness";
import { MemoryStorage } from "../testSupport/memoryStorage";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = { pluginId: "org.example.a", overlayId: "overlay.a.chat" };
let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("sessionStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const wait = (ms = 70) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

function setup() {
  const harness = overlayBridgeHarness([{ pluginId: A.pluginId, overlay: testOverlay(A.overlayId) }]);
  const stopHost = harness.host.start();
  const acknowledge = vi.fn();
  const forwardShortcut = vi.fn(async () => undefined);
  const hideWindow = vi.fn(async () => undefined);
  const render = async () => {
    root = createRoot(container);
    await act(async () => root!.render(<PluginOverlayWindow windowId={overlayWindowId(A)} transport={harness.chatTransport(A)}
      acknowledgeFirstPaint={acknowledge} forwardShortcut={forwardShortcut} hideWindow={hideWindow} />));
  };
  return { ...harness, stopHost, acknowledge, forwardShortcut, hideWindow, render };
}

const textarea = () => container.querySelector<HTMLTextAreaElement>(".plugin-canvas-overlay-composer textarea")!;
async function type(text: string) {
  await act(async () => {
    const field = textarea();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const send = () => act(async () => { container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-send")!.click(); });

describe("PluginOverlayWindow", () => {
  it("draws nothing and acknowledges no paint until the first complete state, then fills the window", async () => {
    const { host, runtime, acknowledge, render, stopHost } = setup();
    runtime.setTranscript(A.overlayId, [{ role: "assistant", text: "Hello from the plugin" }]);
    await render();
    expect(container.innerHTML).toBe("");
    expect(acknowledge).not.toHaveBeenCalled();
    await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
    await wait(0);
    const box = container.querySelector(".plugin-canvas-overlay");
    expect(box?.getAttribute("data-window")).toBe("true");
    expect(box?.querySelector(".plugin-canvas-overlay-resize")).toBeNull();
    expect(container.textContent).toContain("Hello from the plugin");
    expect(acknowledge).toHaveBeenCalledTimes(1);
    // An open that asked for the keyboard put it in the text box.
    expect(document.activeElement).toBe(textarea());
    stopHost();
  });

  it("sends through the document and keeps a refused draft (the plugin is busy)", async () => {
    const { host, context, render, stopHost } = setup();
    await render();
    await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
    await wait(0);
    context.dispatch = vi.fn(async () => ({ ok: false as const, message: OVERLAY_BUSY_MESSAGE }));
    await type("Draw benzene");
    await send();
    await wait(0);
    expect(context.dispatch).toHaveBeenCalledWith(A.pluginId, A.overlayId, expect.objectContaining({ control: "prompt", text: "Draw benzene" }));
    expect(textarea().value).toBe("Draw benzene");
    context.dispatch = vi.fn(async () => ({ ok: true as const }));
    await send();
    await wait(0);
    expect(textarea().value).toBe("");
    stopHost();
  });

  it("Minus and Escape hide the window and tell the document", async () => {
    const { host, render, hideWindow, forwarded, stopHost } = setup();
    await render();
    await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
    await wait(0);
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-collapse")!.click());
    await act(async () => textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(hideWindow).toHaveBeenCalledTimes(2);
    const collapses = forwarded.filter(entry => entry.event === OVERLAY_ACTION_EVENT && (entry.payload.action as { kind: string }).kind === "collapse");
    expect(collapses).toHaveLength(2);
    stopHost();
  });

  it("clears the draft and the error when a Send it gave up on was accepted after all, unless the draft changed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { host, context, render, stopHost } = setup();
      await render();
      await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const accepts: (() => void)[] = [];
      context.dispatch = vi.fn(() => new Promise<PluginPanelActionResult>(resolve => { accepts.push(() => resolve({ ok: true })); }));
      const sendLate = async (text: string) => {
        await type(text);
        await send();
        await act(async () => { await vi.advanceTimersByTimeAsync(OVERLAY_ANSWER_TIMEOUT_MS); });
        expect(textarea().value).toBe(text);
        expect(container.textContent).toContain(OVERLAY_NO_ANSWER);
      };
      await sendLate("Draw benzene");
      await act(async () => { accepts[0]!(); await vi.advanceTimersByTimeAsync(0); });
      expect(textarea().value).toBe("");
      expect(container.textContent).not.toContain(OVERLAY_NO_ANSWER);
      // A draft the user changed meanwhile stays.
      await sendLate("Draw toluene");
      await type("Draw toluene, please");
      await act(async () => { accepts[1]!(); await vi.advanceTimersByTimeAsync(0); });
      expect(textarea().value).toBe("Draw toluene, please");
      stopHost();
    } finally { vi.useRealTimers(); }
  });

  it("keeps a copy of the draft that survives a reload of the page", async () => {
    const { host, render, stopHost } = setup();
    await render();
    await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
    await wait(0);
    await type("half a question");
    await act(async () => root!.unmount());
    root = undefined;
    await render();
    await wait(0);
    expect(textarea().value).toBe("half a question");
    stopHost();
  });

  it("hands Undo in an untouched box to the drawing, and keeps it for typed text", async () => {
    const { host, render, forwardShortcut, stopHost } = setup();
    await render();
    await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
    await wait(0);
    const undo = () => act(async () => textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "z",
      ...(detectShortcutPlatform() === "macos" ? { metaKey: true } : { ctrlKey: true }), bubbles: true, cancelable: true })));
    await undo();
    expect(forwardShortcut).toHaveBeenCalledWith("edit.undo");
    await type("typed");
    forwardShortcut.mockClear();
    await undo();
    expect(forwardShortcut).not.toHaveBeenCalled();
    stopHost();
  });

  it("applies a draft restore once into an empty box and reports it", async () => {
    const { host, runtime, context, render, stopHost } = setup();
    await render();
    await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
    await wait(0);
    await act(async () => { runtime.setRestore(A.overlayId, "Draw benzene"); });
    await wait();
    expect(textarea().value).toBe("Draw benzene");
    expect(runtime.getCanvasOverlayDraftRestore(A.overlayId)).toBeUndefined();
    expect(context.finishRestore).toHaveBeenCalledWith(A.overlayId, true);
    await type("");
    await wait();
    expect(textarea().value).toBe("");
    stopHost();
  });

  it("does not wait for animation frames a hidden window never gets", async () => {
    vi.useFakeTimers();
    try {
      const callback = vi.fn();
      firstPaintEnvironment({ requestAnimationFrame: () => 0, setTimeout: ((run: () => void, ms: number) => setTimeout(run, ms)) as unknown as Window["setTimeout"] })
        .requestAnimationFrame!(callback);
      vi.advanceTimersByTime(49);
      expect(callback).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(callback).toHaveBeenCalledTimes(1);
      // A frame that does come runs it once.
      const frames: (() => void)[] = [];
      const second = vi.fn();
      firstPaintEnvironment({ requestAnimationFrame: run => { frames.push(run as () => void); return 0; },
        setTimeout: ((run: () => void, ms: number) => setTimeout(run, ms)) as unknown as Window["setTimeout"] }).requestAnimationFrame!(second);
      frames[0]!();
      vi.advanceTimersByTime(60);
      expect(second).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});

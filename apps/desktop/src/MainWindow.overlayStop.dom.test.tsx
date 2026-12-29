// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginCommandContext } from "@chemdraft/plugin-api";
import { MainWindow } from "./MainWindow";
import { OVERLAY_BUSY_MESSAGE } from "./plugins/pluginCanvasOverlayControls";
import { createNativeTextObject } from "@chemdraft/document-workflow-core";
import { createPhase4Document } from "./documentWorkflow";
import { dialogEnvelope, type DialogMessage } from "./dialogs/dialogProtocol";
import type { DialogDelivery } from "./dialogs/dialogTransport";
import { UnsupportedExternalToolsEngine } from "./externalTools/externalToolsEngine";
import { deferred } from "./testSupport/deferred";
import { MemoryStorage } from "./testSupport/memoryStorage";

const native = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  invoke: vi.fn(),
  runtime: undefined as import("./plugins/createPluginRuntime").DesktopPluginRuntime | undefined,
  engine: undefined as import("./externalTools/externalToolsEngine").ExternalToolsEngine | undefined,
  receive: undefined as ((delivery: DialogDelivery) => void) | undefined,
  openDialog: vi.fn(async (_snapshot: DialogMessage) => ({ hostId: "host", windowLabel: "dialog-main-toolInstall-1" })),
  closeDialog: vi.fn(async () => undefined)
}));
vi.mock("./dialogs/dialogTransport", () => ({ nativeDialogTransport: {
  subscribe: async (receive: (delivery: DialogDelivery) => void) => { native.receive = receive; return () => undefined; },
  open: native.openDialog, publish: async () => undefined, close: native.closeDialog
} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke, isTauri: () => false }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    const listeners = native.listeners.get(name) ?? new Set();
    listeners.add(handler);
    native.listeners.set(name, listeners);
    return () => listeners.delete(handler);
  },
  emit: async () => undefined
}));
// The box in the page (the web build's) on the desktop runtime: these tests drive the box itself, so they turn the
// native chat window off (`overlayWindows={false}`); MainWindow.overlayWindow.dom.test.tsx covers the window.
// These tests drive the box in the page (the web build's) on the desktop runtime, so they turn the native chat
// window off (`overlayWindows={false}`); MainWindow.overlayWindow.dom.test.tsx covers the window.
vi.mock("./window-manager", async importOriginal => ({
  ...await importOriginal<typeof import("./window-manager")>(),
  isDesktopRuntime: () => true
}));
vi.mock("./plugins/pluginStagingFs", async importOriginal => ({
  ...await importOriginal<typeof import("./plugins/pluginStagingFs")>(),
  isTauriHost: () => false
}));
vi.mock("./plugins/createPluginRuntime", async importOriginal => {
  const actual = await importOriginal<typeof import("./plugins/createPluginRuntime")>();
  return {
    ...actual,
    createPluginRuntime: (options: import("./plugins/createPluginRuntime").DesktopPluginRuntimeOptions) => {
      native.runtime = actual.createPluginRuntime({ ...options, defaultPanelSurface: "window", externalToolsEngine: native.engine });
      return native.runtime;
    }
  };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  native.runtime = undefined;
  native.engine = undefined;
  native.receive = undefined;
  native.openDialog.mockClear();
  native.closeDialog.mockClear();
  vi.stubGlobal("localStorage", new MemoryStorage());
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  native.invoke.mockImplementation(async () => undefined);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  native.listeners.clear();
  native.invoke.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function overlay(): HTMLDivElement {
  const widget = container.querySelector<HTMLDivElement>(".plugin-canvas-overlay");
  expect(widget).not.toBeNull();
  return widget!;
}

function button(label: string): HTMLButtonElement {
  const matches = [...overlay().querySelectorAll<HTMLButtonElement>("button")].filter(item => item.textContent === label);
  expect(matches, `Expected one ${label} button`).toHaveLength(1);
  return matches[0]!;
}

describe("overlay Stop is bound to the request it stops", () => {
  it("expires a stalled Stop for request A on fallback, so it neither updates request B's overlay nor blocks B's Stop", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<MainWindow overlayWindows={false} initialDocument={createPhase4Document("Overlay Stop")}
      initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} />));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pluginId = "org.chemdraft.assistant";
    const commandId = "plugin.assistant.send";
    const stopId = "plugin.assistant.stop";
    const overlayId = "overlay.assistant.chat";
    const runs = [deferred<void>(), deferred<void>()];
    const lateStopA = deferred<void>();
    const lateStopAUpdate = vi.fn();
    let sends = 0, stops = 0;
    const text = (body: string) => ({ overlayId, sections: [{ kind: "text" as const, body }] });
    const send = vi.fn(async ({ overlays }: PluginCommandContext) => {
      const run = sends++;
      await overlays!.setContent(text(`Request ${run === 0 ? "A" : "B"} running`));
      await runs[run]!.promise;
    });
    const stop = vi.fn(async ({ overlays }: PluginCommandContext) => {
      if (stops++ === 0) {
        // Stop for A stalls past the fallback, then tries to report.
        await lateStopA.promise;
        try { await overlays!.setContent(text("Stop A late update")); lateStopAUpdate("applied"); }
        catch { lateStopAUpdate("refused"); }
        return;
      }
      runs[1]!.resolve();
    });
    const invokeMenu = () => window.dispatchEvent(new CustomEvent("chemdraft:native-command", { detail: { commandId } }));
    try {
      await act(async () => {
        native.runtime!.registerPlugin({
          id: pluginId, name: "Assistant", version: "1", apiVersion: "^0.1.29", entry: "index.js", permissions: ["ui.canvas", "ui.menu"],
          contributes: {
            commands: [{ id: commandId, title: "Send" }, { id: stopId, title: "Stop" }],
            menus: [{ id: "menu.assistant.send", title: "Send", location: "plugins", commandId }],
            canvasOverlays: [{ id: overlayId, title: "Assistant", commandId, icon: "data:image/png;base64,YQ==",
              prompt: { kind: "prompt", id: "prompt", label: "Ask", commandId } }]
          }
        }, { commandHandlers: { [commandId]: send, [stopId]: stop } });
      });
      await act(async () => overlay().querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());

      // Request A, then Stop A, whose plugin command stalls past the five-second fallback.
      await act(async () => invokeMenu());
      expect(send).toHaveBeenCalledOnce();
      await act(async () => button("Stop").click());
      expect(stop).toHaveBeenCalledOnce();
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      // The fallback ended request A: the host Stop is gone until the next request.
      expect([...overlay().querySelectorAll("button")].filter(item => item.textContent === "Stop")).toEqual([]);

      // Request B starts while Stop A is still pending.
      await act(async () => invokeMenu());
      expect(send).toHaveBeenCalledTimes(2);
      expect(overlay().textContent).toContain("Request B running");

      // B's Stop reaches the plugin even though Stop A never settled.
      await act(async () => button("Stop").click());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(stop).toHaveBeenCalledTimes(2);

      // Stop A finally reports: it may not touch B's overlay.
      await act(async () => { lateStopA.resolve(); await vi.advanceTimersByTimeAsync(0); });
      expect(lateStopAUpdate).toHaveBeenCalledWith("refused");
      expect(overlay().textContent).not.toContain("Stop A late update");
      expect(overlay().textContent).toContain("Request B running");
    } finally {
      await act(async () => {
        runs.forEach(run => run.resolve());
        lateStopA.resolve();
        if (native.runtime!.host.getPlugin(pluginId)) native.runtime!.unregisterPlugin(pluginId);
      });
    }
  });
});

describe("overlay Stop while Send waits on the permission question", () => {
  it("closes the question at once, before the plugin's Stop command does anything, and lets Send ask nothing more", async () => {
    const engine = new UnsupportedExternalToolsEngine();
    vi.spyOn(engine, "status").mockResolvedValue({ tool: "claude", publisher: "Anthropic", state: "installed", pinnedVersion: "2",
      pinnedDownloadBytes: 100, freeDiskBytes: null, canInstall: true, consented: false, probedAt: "now", installId: "installed:a" });
    const consentSet = vi.spyOn(engine, "consentSet").mockResolvedValue();
    const runStart = vi.spyOn(engine, "runStart").mockResolvedValue({ runId: "run", pid: 1, cwd: "/tmp", startedAt: "now" });
    native.engine = engine;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<MainWindow overlayWindows={false} initialDocument={createPhase4Document("Stop at the question")}
      initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} />));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pluginId = "org.chemdraft.assistant";
    const commandId = "plugin.assistant.send";
    const stopId = "plugin.assistant.stop";
    const overlayId = "overlay.assistant.chat";
    const stalledStop = deferred<void>();
    const refusals: unknown[] = [];
    const send = vi.fn(async ({ tools }: PluginCommandContext) => {
      const run = () => tools!.run({ tool: "claude", conversationId: "conversation_1", prompt: "p", systemPrompt: "s" })
        .catch((error: unknown) => { refusals.push(error); });
      await run();
      await run();
    });
    const stop = vi.fn(async () => stalledStop.promise);
    try {
      await act(async () => {
        native.runtime!.registerPlugin({
          id: pluginId, name: "Assistant", version: "1", apiVersion: "^0.1.29", entry: "index.js",
          permissions: ["ui.canvas", "ui.menu", "assistant.run", "native.execute"],
          contributes: {
            commands: [{ id: commandId, title: "Send" }, { id: stopId, title: "Stop" }],
            menus: [{ id: "menu.assistant.send", title: "Send", location: "plugins", commandId }],
            canvasOverlays: [{ id: overlayId, title: "Assistant", commandId, icon: "data:image/png;base64,YQ==",
              prompt: { kind: "prompt", id: "prompt", label: "Ask", commandId } }]
          }
        }, { commandHandlers: { [commandId]: send, [stopId]: stop } });
      });
      await act(async () => overlay().querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
      await act(async () => window.dispatchEvent(new CustomEvent("chemdraft:native-command", { detail: { commandId } })));
      await vi.waitFor(() => expect(native.openDialog).toHaveBeenCalledOnce());
      const question = native.openDialog.mock.calls[0]![0];
      const answer = async (type: "ready" | "action", data: object) => act(async () => {
        const windowLabel = "dialog-main-toolInstall-1";
        native.receive!({ senderWindowId: windowLabel, windowLabel,
          message: { ...dialogEnvelope(question), requestId: crypto.randomUUID(), type, data } });
      });
      await answer("ready", {});
      expect(native.closeDialog).not.toHaveBeenCalled();

      // No timer is advanced from here on: nothing waits for the fallback.
      await act(async () => button("Stop").click());
      expect(stop).toHaveBeenCalledOnce();
      expect(native.closeDialog).toHaveBeenCalledOnce();
      await answer("action", { action: "allow" });
      expect(consentSet).not.toHaveBeenCalled();
      expect(runStart).not.toHaveBeenCalled();
      // Send got both refusals and ended by itself; the second call asked nothing.
      expect(refusals).toMatchObject([
        { code: "cancelled", message: "The request was stopped." },
        { code: "cancelled", message: "The request was stopped." }
      ]);
      expect(native.openDialog).toHaveBeenCalledOnce();
      expect([...overlay().querySelectorAll("button")].filter(item => item.textContent === "Stop")).toEqual([]);
    } finally {
      await act(async () => {
        stalledStop.resolve();
        if (native.runtime!.host.getPlugin(pluginId)) native.runtime!.unregisterPlugin(pluginId);
      });
    }
  });
});

describe("an overlay command that is also an analyzer", () => {
  // A ^0.1.28 plugin may name one command as both its overlay's command and an analyzer. 1.2.4
  // serialized every analyzer run of a plugin, so a later run neither overlaps an earlier one nor
  // loses its report to it; the overlay's pending state and Stop stay keyed by the command.
  const pluginId = "org.example.dual";
  const sendId = "plugin.dual.send";
  const otherId = "plugin.dual.other";
  const overlayId = "overlay.dual.chat";

  async function mount(handlers: Record<string, (context: PluginCommandContext) => Promise<unknown>>) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<MainWindow overlayWindows={false} initialDocument={createPhase4Document("Dual")}
      initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} />));
    await act(async () => {
      native.runtime!.registerPlugin({
        id: pluginId, name: "Dual", version: "1", apiVersion: "^0.1.28", entry: "index.js", permissions: ["ui.canvas", "ui.menu"],
        contributes: {
          commands: [{ id: sendId, title: "Send" }, { id: otherId, title: "Other analysis" }],
          menus: [
            { id: "menu.dual.send", title: "Send", location: "plugins", commandId: sendId },
            { id: "menu.dual.other", title: "Other analysis", location: "plugins", commandId: otherId }
          ],
          analyzers: [
            { id: "analyzer.dual.send", title: "Send analysis", commandId: sendId },
            { id: "analyzer.dual.other", title: "Other analysis", commandId: otherId }
          ],
          canvasOverlays: [{ id: overlayId, title: "Dual", commandId: sendId, icon: "data:image/png;base64,YQ==",
            prompt: { kind: "prompt", id: "prompt", label: "Ask", commandId: sendId } }]
        }
      }, { commandHandlers: handlers });
    });
    await act(async () => overlay().querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
  }
  const invokeMenu = (commandId: string) =>
    window.dispatchEvent(new CustomEvent("chemdraft:native-command", { detail: { commandId } }));
  const stopButtons = () => [...overlay().querySelectorAll("button")].filter(item => item.textContent === "Stop");
  const statusText = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const refusal = (message: string) => ({ ok: false, error: { code: "test.refused", message } });

  it("accepts a new Send immediately after stopping a queued Send and waits for the running analyzer", async () => {
    const otherRun = deferred<void>();
    const send = vi.fn(async (_context: PluginCommandContext) => {});
    await mount({ [sendId]: send, [otherId]: () => otherRun.promise });
    try {
      await act(async () => invokeMenu(otherId));
      await act(async () => invokeMenu(sendId));
      await act(async () => button("Stop").click());
      expect(stopButtons()).toEqual([]);

      const textarea = overlay().querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "replacement");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => button("Send").click());
      expect(stopButtons()).toHaveLength(1);
      expect(send).not.toHaveBeenCalled();

      await act(async () => otherRun.resolve());
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0]![0].input).toMatchObject({ text: "replacement" });
      expect(stopButtons()).toEqual([]);
    } finally {
      await act(async () => { otherRun.resolve(); native.runtime!.unregisterPlugin(pluginId); });
    }
  });

  it("shows the running analyzer's result when the queued overlay request was stopped", async () => {
    const otherRun = deferred<ReturnType<typeof refusal>>();
    const send = vi.fn(async () => {});
    await mount({ [sendId]: send, [otherId]: () => otherRun.promise });
    try {
      await act(async () => invokeMenu(otherId));
      await act(async () => invokeMenu(sendId));
      await act(async () => button("Stop").click());
      await act(async () => otherRun.resolve(refusal("original analyzer result")));
      expect(statusText()).toContain("original analyzer result");
      expect(container.querySelector(".analyzer-notice")?.textContent).toContain("original analyzer result");
      expect(send).not.toHaveBeenCalled();
    } finally {
      await act(async () => { otherRun.resolve(refusal("done")); native.runtime!.unregisterPlugin(pluginId); });
    }
  });

  it("queues a second analyzer run of the plugin behind the overlay request, and the older result never overwrites the newer", async () => {
    const sendRun = deferred<ReturnType<typeof refusal>>();
    const otherRun = deferred<void>();
    const send = vi.fn(async () => sendRun.promise);
    const other = vi.fn(async () => otherRun.promise);
    await mount({ [sendId]: send, [otherId]: other });
    try {
      await act(async () => invokeMenu(sendId));
      expect(send).toHaveBeenCalledOnce();
      expect(stopButtons()).toHaveLength(1);

      // The plugin's other analyzer waits for the running overlay request.
      await act(async () => invokeMenu(otherId));
      expect(other).not.toHaveBeenCalled();
      expect(stopButtons()).toHaveLength(1);

      // The older run settles after the newer was requested: its result is stale and not shown.
      await act(async () => sendRun.resolve(refusal("stale analyzer result")));
      expect(other).toHaveBeenCalledOnce();
      expect(statusText()).not.toContain("stale analyzer result");
      expect(container.querySelector(".analyzer-notice")).toBeNull();
      // The overlay request is over, so its Stop is gone even while the other analyzer runs.
      expect(stopButtons()).toEqual([]);
      await act(async () => otherRun.resolve());
    } finally {
      await act(async () => {
        sendRun.resolve(refusal("done"));
        otherRun.resolve();
        if (native.runtime!.host.getPlugin(pluginId)) native.runtime!.unregisterPlugin(pluginId);
      });
    }
  });

  it("keeps a queued overlay request pending and stoppable, and busy against a repeat, while another analyzer runs", async () => {
    const otherRun = deferred<void>();
    const sendRun = deferred<void>();
    const send = vi.fn(async () => sendRun.promise);
    const other = vi.fn(async () => otherRun.promise);
    await mount({ [sendId]: send, [otherId]: other });
    try {
      await act(async () => invokeMenu(otherId));
      expect(other).toHaveBeenCalledOnce();
      expect(stopButtons()).toEqual([]);

      await act(async () => invokeMenu(sendId));
      expect(send).not.toHaveBeenCalled();
      expect(stopButtons()).toHaveLength(1);
      await act(async () => invokeMenu(sendId));
      expect(statusText()).toContain(OVERLAY_BUSY_MESSAGE);

      await act(async () => otherRun.resolve());
      expect(send).toHaveBeenCalledOnce();
      await act(async () => sendRun.resolve());
      expect(stopButtons()).toEqual([]);
    } finally {
      await act(async () => {
        otherRun.resolve();
        sendRun.resolve();
        if (native.runtime!.host.getPlugin(pluginId)) native.runtime!.unregisterPlugin(pluginId);
      });
    }
  });
});

describe.each(["macos", "windows", "linux"] as const)("Undo from the overlay's text box after an answer (%s)", platform => {
  // Hand-found: after "Changed 2 objects; Undo reverses this." the caret stays in the emptied text box, and
  // Edit > Undo or the Undo key did nothing there, because the focused textarea answered with its own (empty) history.
  const pluginId = "org.chemdraft.assistant";
  const sendId = "plugin.assistant.send";
  const overlayId = "overlay.assistant.chat";
  const mod = platform === "macos" ? { metaKey: true } : { ctrlKey: true };
  const redoKey = platform === "macos" ? { key: "z", shiftKey: true, ...mod } : { key: "y", ...mod };
  const prompt = () => overlay().querySelector("textarea")!;
  const objectCount = () => window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!.objects.length;
  const statusText = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const typeInPrompt = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(prompt(), value);
    prompt().dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
  const press = async (init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    await act(async () => { prompt().dispatchEvent(event); await Promise.resolve(); });
    return event;
  };
  const chooseMenuItem = async (commandId: string) => act(async () => {
    window.dispatchEvent(new CustomEvent("chemdraft:native-command", { detail: { commandId } }));
    await Promise.resolve();
  });
  let execCommand: ReturnType<typeof vi.fn>;
  /** While set, the next Send waits for it before writing its answer. */
  let gate: Promise<void> | undefined;

  beforeEach(async () => {
    gate = undefined;
    window.history.replaceState(null, "", "/?agentBridge=1");
    execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    const drawing = createPhase4Document("Overlay undo");
    const note = createNativeTextObject(drawing, { x: 200, y: 200 }, "Note");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<MainWindow overlayWindows={false} initialDocument={drawing} initialPaletteMode="hidden"
      initialRulersVisible={false} nativePalette={false} shortcutPlatform={platform} />));
    let sends = 0;
    const send = async ({ documents }: PluginCommandContext) => {
      const object = sends++ === 0 ? note : { ...note, id: `${note.id}-${sends}` };
      if (gate) await gate;
      await documents.applyPatch!({ reason: "Add a note", patch: { op: "addObject", pageId: drawing.pages[0]!.id, object } });
    };
    await act(async () => {
      native.runtime!.registerPlugin({
        id: pluginId, name: "Assistant", version: "1", apiVersion: "^0.1.29", entry: "index.js",
        permissions: ["ui.canvas", "document.write"],
        contributes: {
          commands: [{ id: sendId, title: "Send" }],
          canvasOverlays: [{ id: overlayId, title: "Assistant", commandId: sendId, icon: "data:image/png;base64,YQ==",
            prompt: { kind: "prompt", id: "prompt", label: "Ask", commandId: sendId } }]
        }
      }, { commandHandlers: { [sendId]: send } });
    });
    await act(async () => overlay().querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
    // The request is typed and sent; the answer draws on the page and the box is emptied.
    prompt().focus();
    await typeInPrompt("Add a note");
    expect(prompt().dataset.promptClean).toBe("false");
    await press({ key: "Enter" });
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(objectCount()).toBe(1);
    expect(prompt().value).toBe("");
    expect(prompt().dataset.promptClean).toBe("true");
    expect(document.activeElement).toBe(prompt());
  });

  afterEach(() => {
    if (native.runtime?.host.getPlugin(pluginId)) native.runtime.unregisterPlugin(pluginId);
    Reflect.deleteProperty(document, "execCommand");
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
  });

  it("the Undo and Redo keys reverse and restore the answer, once each, and the caret stays in the box", async () => {
    const undo = await press({ key: "z", ...mod });
    expect(undo.defaultPrevented).toBe(true);
    expect(objectCount()).toBe(0);
    expect(statusText()).toContain("Undid");
    const redo = await press(redoKey);
    expect(redo.defaultPrevented).toBe(true);
    expect(objectCount()).toBe(1);
    expect(statusText()).toContain("Redid");
    expect(document.activeElement).toBe(prompt());
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("Edit > Undo and Redo reverse and restore the answer, then say Nothing to undo", async () => {
    await chooseMenuItem("edit.undo");
    expect(objectCount()).toBe(0);
    await chooseMenuItem("edit.redo");
    expect(objectCount()).toBe(1);
    await chooseMenuItem("edit.undo");
    await chooseMenuItem("edit.undo");
    expect(objectCount()).toBe(0);
    expect(statusText()).toContain("Nothing to undo");
    expect(document.activeElement).toBe(prompt());
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("while a request runs, Undo from the emptied box leaves the drawing and the request alone; after it, one Undo removes the answer", async () => {
    const running = deferred<void>();
    gate = running.promise;
    await typeInPrompt("Add another note");
    await press({ key: "Enter" });
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    // Send was acknowledged and the box emptied, but the request has not answered yet.
    expect(prompt().value).toBe("");
    expect(overlay().querySelector(".plugin-canvas-overlay-stop")).not.toBeNull();
    expect(prompt().dataset.promptClean).toBe("false");
    const key = await press({ key: "z", ...mod });
    expect(key.defaultPrevented).toBe(false);
    await chooseMenuItem("edit.undo");
    expect(objectCount()).toBe(1);
    // The request's answer still lands.
    await act(async () => { running.resolve(); for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(objectCount()).toBe(2);
    expect(overlay().querySelector(".plugin-canvas-overlay-stop")).toBeNull();
    expect(prompt().dataset.promptClean).toBe("true");
    await chooseMenuItem("edit.undo");
    expect(objectCount()).toBe(1);
    expect(document.activeElement).toBe(prompt());
  });

  it("once the user types, even after deleting it all, Undo is the box's own and the page is untouched", async () => {
    await typeInPrompt("draft");
    await typeInPrompt("");
    const key = await press({ key: "z", ...mod });
    expect(key.defaultPrevented).toBe(false);
    await chooseMenuItem("edit.undo");
    expect(execCommand.mock.calls).toEqual([["undo"]]);
    expect(objectCount()).toBe(1);
  });
});

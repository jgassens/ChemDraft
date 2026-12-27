// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginCommandContext } from "@chemdraft/plugin-api";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { MemoryStorage } from "./testSupport/memoryStorage";
import {
  OVERLAY_ACTION_EVENT, OVERLAY_GONE, OVERLAY_RELOADED, OVERLAY_RESULT_EVENT, OVERLAY_STATE_EVENT, OVERLAY_SYNC_EVENT, OVERLAY_TOO_LATE,
  overlayWindowLabel
} from "./plugins/overlayWindowBridge";
import { PLUGIN_PANEL_WINDOW_CLOSED_EVENT } from "./plugins/panelBridge";

const native = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  invoke: vi.fn(),
  runtime: undefined as import("./plugins/createPluginRuntime").DesktopPluginRuntime | undefined
}));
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
// Linked dependencies can put tauriEvents' dynamic native import outside Vitest's mock graph (as in
// plugins/overlayChat.integration.dom.test.tsx): only the native attachment of `listenTauriEvent` is replaced.
vi.mock("./window-manager/tauriEvents", async importOriginal => {
  const actual = await importOriginal<typeof import("./window-manager/tauriEvents")>();
  const listenTauriEvent: typeof actual.listenTauriEvent = (name, handler) => actual.safeTauriListen(name, async wrapped => {
    const listeners = native.listeners.get(name) ?? new Set();
    const receive = ({ payload }: { payload: unknown }) => wrapped({ event: name, id: 1, payload: payload as never });
    listeners.add(receive);
    native.listeners.set(name, listeners);
    return () => listeners.delete(receive);
  }, handler).attached;
  return { ...actual, listenTauriEvent };
});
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
      native.runtime = actual.createPluginRuntime({ ...options, defaultPanelSurface: "window" });
      return native.runtime;
    }
  };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;

const pluginId = "org.example.assistant";
const overlayId = "overlay.assistant.chat";
const commandId = "plugin.assistant.send";
const label = overlayWindowLabel({ pluginId, overlayId });

beforeEach(() => {
  native.runtime = undefined;
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  native.invoke.mockImplementation(async () => undefined);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  native.listeners.clear();
  native.invoke.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => {
  await vi.dynamicImportSettled();
  await new Promise(resolve => setTimeout(resolve, 0));
});
const deliver = (event: string, payload: unknown) => act(async () => {
  for (const listener of native.listeners.get(event) ?? []) listener({ payload });
  await new Promise(resolve => setTimeout(resolve, 0));
});
const calls = (command: string) => native.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args as Record<string, unknown>);
const publications = (event: string) => calls("open_plugin_panel_window")
  .map(args => args.publication as { targetLabel: string; event: string; payload: Record<string, unknown> } | undefined)
  .filter((publication): publication is NonNullable<typeof publication> => publication?.event === event);
const icon = () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!;

async function renderWithAssistant(overlayWindows?: boolean) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<MainWindow initialDocument={createPhase4Document("Overlay window")}
    initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false}
    {...(overlayWindows === undefined ? {} : { overlayWindows })} />));
  const send = vi.fn(async (_context: PluginCommandContext) => undefined);
  await act(async () => {
    native.runtime!.registerPlugin({
      id: pluginId, name: "Assistant", version: "1", apiVersion: "^0.1.29", entry: "index.js", permissions: ["ui.canvas"],
      contributes: {
        commands: [{ id: commandId, title: "Send" }],
        canvasOverlays: [{ id: overlayId, title: "Assistant", commandId, icon: "data:image/png;base64,YQ==",
          prompt: { kind: "prompt", id: "prompt", label: "Ask", commandId } }]
      }
    }, { commandHandlers: { [commandId]: send } });
  });
  await settle();
  return { send };
}

describe("a plugin's chat box in its own window (desktop)", () => {
  it("keeps the icon in the drawing, never draws the box there, and opens the window with the keyboard", async () => {
    await renderWithAssistant();
    expect(container.querySelector(".plugin-canvas-overlay-chat")).toBeNull();
    await act(async () => icon().click());
    await settle();
    expect(calls("open_plugin_overlay_window")).toEqual([{ pluginId, overlayId, title: "Assistant", focus: true, fromPlugin: false }]);
    // The complete state went to that window first, and asked for the keyboard in the text box.
    const [state] = publications(OVERLAY_STATE_EVENT);
    expect(state).toMatchObject({ targetLabel: label, payload: { pluginId, overlayId, revision: 1, complete: true, focus: true } });
    expect(icon().hidden).toBe(false);
    expect(icon().getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector(".plugin-canvas-overlay-chat")).toBeNull();
    // A second click brings the open window to the front, again with the keyboard.
    await act(async () => icon().click());
    await settle();
    expect(calls("open_plugin_overlay_window")).toHaveLength(2);
    expect(calls("open_plugin_overlay_window")[1]).toMatchObject({ focus: true });
  });

  it("collapsing in the window hides it and gives the keyboard back to the drawing; a native close does too", async () => {
    await renderWithAssistant();
    await act(async () => icon().click());
    await settle();
    const epoch = publications(OVERLAY_STATE_EVENT)[0]!.payload.epoch;
    (document.activeElement as HTMLElement | null)?.blur();
    await deliver(OVERLAY_ACTION_EVENT, { pluginId, overlayId, id: "c1", epoch, sentAt: Date.now(), action: { kind: "collapse" }, sourceLabel: label });
    expect(calls("hide_plugin_panel_from_main")).toEqual([{ label }]);
    expect(document.activeElement).toBe(container.querySelector(".canvas-region"));
    expect(icon().getAttribute("aria-expanded")).toBe("false");
    expect(publications(OVERLAY_RESULT_EVENT).at(-1)).toMatchObject({ targetLabel: label, payload: { id: "c1", result: { ok: true } } });
    await act(async () => icon().click());
    await settle();
    (document.activeElement as HTMLElement | null)?.blur();
    await deliver(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, label);
    expect(icon().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(container.querySelector(".canvas-region"));
  });

  it("runs Send from the window through the document's checks, and refuses stale or foreign actions", async () => {
    const { send } = await renderWithAssistant();
    await act(async () => icon().click());
    await settle();
    const epoch = publications(OVERLAY_STATE_EVENT)[0]!.payload.epoch as number;
    const request = { kind: "request", request: { sectionId: "prompt", control: "prompt", text: "Draw benzene" } };
    await deliver(OVERLAY_ACTION_EVENT, { pluginId, overlayId, id: "old", epoch: epoch - 1, sentAt: Date.now(), action: request, sourceLabel: label });
    const other = overlayWindowLabel({ pluginId: "org.example.other", overlayId });
    await deliver(OVERLAY_ACTION_EVENT, { pluginId, overlayId, id: "foreign", epoch, sentAt: Date.now(), action: request, sourceLabel: other });
    expect(send).not.toHaveBeenCalled();
    const results = publications(OVERLAY_RESULT_EVENT);
    expect(results.find(entry => entry.payload.id === "old")).toMatchObject({ targetLabel: label, payload: { result: { ok: false, message: OVERLAY_RELOADED } } });
    expect(results.find(entry => entry.payload.id === "foreign")).toMatchObject({ targetLabel: other, payload: { result: { ok: false, message: OVERLAY_GONE } } });
    await deliver(OVERLAY_ACTION_EVENT, { pluginId, overlayId, id: "s1", epoch, sentAt: Date.now(), action: request, sourceLabel: label });
    await settle();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0].input).toMatchObject({ text: "Draw benzene", overlayId, source: "overlay" });
    expect(publications(OVERLAY_RESULT_EVENT).find(entry => entry.payload.id === "s1")).toMatchObject({ payload: { result: { ok: true } } });
    // A Send the chat already gave up on (made over 10 s ago) is refused, so the user's second Send is the only one.
    await deliver(OVERLAY_ACTION_EVENT, { pluginId, overlayId, id: "late", epoch, sentAt: Date.now() - 10_001, action: request, sourceLabel: label });
    await settle();
    expect(send).toHaveBeenCalledOnce();
    expect(publications(OVERLAY_RESULT_EVENT).find(entry => entry.payload.id === "late"))
      .toMatchObject({ targetLabel: label, payload: { result: { ok: false, message: OVERLAY_TOO_LATE } } });
  });

  it("marks the plugin's own open, which Rust lets take the keyboard only from the document or its window", async () => {
    const { send } = await renderWithAssistant();
    send.mockImplementation(async context => { await context.overlays!.open({ overlayId, focus: true }); });
    await act(async () => { await native.runtime!.host.invokeCommand(commandId); });
    await settle();
    expect(calls("open_plugin_overlay_window")).toEqual([{ pluginId, overlayId, title: "Assistant", focus: true, fromPlugin: true }]);
  });

  it("answers the window's request for everything only from its own label", async () => {
    await renderWithAssistant();
    await act(async () => icon().click());
    await settle();
    const before = publications(OVERLAY_STATE_EVENT).length;
    await deliver(OVERLAY_SYNC_EVENT, { pluginId, overlayId, sourceLabel: "plugin-panel-v1x61x62" });
    expect(publications(OVERLAY_STATE_EVENT)).toHaveLength(before);
    await deliver(OVERLAY_SYNC_EVENT, { pluginId, overlayId, sourceLabel: label });
    expect(publications(OVERLAY_STATE_EVENT)).toHaveLength(before + 1);
    expect(publications(OVERLAY_STATE_EVENT).at(-1)!.payload).toMatchObject({ complete: true });
  });

  it("hides the window when the plugin goes away", async () => {
    await renderWithAssistant();
    await act(async () => icon().click());
    await settle();
    await act(async () => native.runtime!.unregisterPlugin(pluginId));
    await settle();
    expect(calls("hide_plugin_panel_from_main")).toEqual([{ label }]);
  });

  it("leaves the web build's box in the page", async () => {
    await renderWithAssistant(false);
    await act(async () => icon().click());
    await settle();
    expect(calls("open_plugin_overlay_window")).toEqual([]);
    expect(container.querySelector(".plugin-canvas-overlay-chat")?.hasAttribute("hidden")).toBe(false);
    expect(container.querySelector(".plugin-canvas-overlay")?.getAttribute("data-expanded")).toBe("true");
  });
});

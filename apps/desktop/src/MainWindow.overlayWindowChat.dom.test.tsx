// @vitest-environment jsdom
// The desktop's chat window end to end: the document (MainWindow, its plugin runtime and the window host) and the
// real chat page (PluginOverlayWindow), joined as Rust joins them: private publications into the window, forwarded
// events stamped with its label, and a page that starts only after the open was asked for. The same expectations as
// the in-page box's integration tests (overlayChat, overlayStop, overlayTranscript, detachedPanel), sent through the
// window: Send, Stop, both lists, a header button, a card's button that replaces the content, Open panel, a
// permission question in a card, and Undo after Send.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNativeTextObject } from "@chemdraft/document-workflow-core";
import { detectShortcutPlatform } from "@chemdraft/shortcut-engine";
import type { PluginCommandContext, PluginManifest } from "@chemdraft/plugin-api";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { deferred } from "./testSupport/deferred";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { overlayWindowId, overlayWindowLabel, type OverlayChatTransport } from "./plugins/overlayWindowBridge";
import { PluginOverlayWindow } from "./plugins/PluginOverlayWindow";

const native = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  invoke: vi.fn(),
  openPanelWindow: vi.fn(async () => undefined),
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
vi.mock("./plugins/panelBridge", async importOriginal => ({
  ...await importOriginal<typeof import("./plugins/panelBridge")>(),
  openPluginPanelWindow: native.openPanelWindow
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

// The Assistant's own id: the document's Stop runs its Stop command (`assistantOverlayStopCommand`).
const pluginId = "org.chemdraft.assistant";
const overlayId = "overlay.assistant.chat";
const sendId = "plugin.assistant.send";
const stopId = "plugin.assistant.stop";
const settingsId = "plugin.assistant.settings";
const effortId = "plugin.assistant.effort";
const allowId = "plugin.assistant.allow";
const setupId = "plugin.assistant.setup";
const label = overlayWindowLabel({ pluginId, overlayId });
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

let root: Root | undefined;
let chatRoot: Root | undefined;
let container: HTMLDivElement;
let chat: HTMLDivElement;
const chatListeners = new Map<string, Set<(payload: unknown) => void>>();
/** Rust's `plugin-panel-shortcut` route: the command reaches the document as a menu command would. */
const forwardShortcut = vi.fn(async (commandId: string) => {
  const forced = ["edit.undo", "edit.redo", "edit.selectAll"].includes(commandId) ? `${commandId}:forceDocumentHistory` : commandId;
  window.dispatchEvent(new CustomEvent("chemdraft:native-command", { detail: { commandId: forced } }));
});
const hideWindow = vi.fn(async () => undefined);
const chatTransport: OverlayChatTransport = {
  forward: async (event, payload) => {
    const stamped = { ...copy(payload) as Record<string, unknown>, sourceLabel: label };
    for (const listener of native.listeners.get(event) ?? []) listener({ payload: stamped });
  },
  onEvent: (event, handler) => {
    const set = chatListeners.get(event) ?? new Set();
    set.add(handler);
    chatListeners.set(event, set);
    return () => { set.delete(handler); };
  }
};

beforeEach(() => {
  native.runtime = undefined;
  native.openPanelWindow.mockClear();
  forwardShortcut.mockClear();
  hideWindow.mockClear();
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("sessionStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  native.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    const publication = args?.publication as { targetLabel: string; event: string; payload: unknown } | undefined;
    // Rust evaluates a publication in its target window only.
    if (command === "open_plugin_panel_window" && publication?.targetLabel === label) {
      for (const handler of chatListeners.get(publication.event) ?? []) handler(copy(publication.payload));
    }
    return undefined;
  });
});

afterEach(async () => {
  await act(async () => {
    if (native.runtime?.host.getPlugin(pluginId)) native.runtime.unregisterPlugin(pluginId);
    chatRoot?.unmount();
    root?.unmount();
  });
  root = undefined;
  chatRoot = undefined;
  chatListeners.clear();
  document.body.innerHTML = "";
  native.listeners.clear();
  native.invoke.mockReset();
  Reflect.deleteProperty(document, "execCommand");
  window.history.replaceState(null, "", "/");
  delete window.__CHEMDRAFT_AGENT__;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => {
  await vi.dynamicImportSettled();
  for (let index = 0; index < 3; index += 1) await new Promise(resolve => setTimeout(resolve, 0));
});
/** Long enough for a coalesced state message (one every 50 ms). */
const stream = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 70)); });
const opens = () => native.invoke.mock.calls.filter(([command]) => command === "open_plugin_overlay_window");
const textarea = () => chat.querySelector<HTMLTextAreaElement>(".plugin-canvas-overlay-composer textarea")!;
function chatButton(name: string): HTMLButtonElement {
  const matches = [...chat.querySelectorAll<HTMLButtonElement>("button")]
    .filter(item => item.textContent === name || item.getAttribute("aria-label") === name);
  expect(matches, `Expected one ${name} button`).toHaveLength(1);
  return matches[0]!;
}
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea(), text);
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function manifest(): PluginManifest {
  return {
    id: pluginId, name: "Assistant", version: "1", apiVersion: "^0.1.33", entry: "index.js",
    permissions: ["ui.canvas", "ui.panel", "document.write"],
    contributes: {
      commands: [{ id: sendId, title: "Send" }, { id: stopId, title: "Stop" }, { id: settingsId, title: "Settings" },
        { id: effortId, title: "Effort" }, { id: allowId, title: "Allow" }, { id: setupId, title: "Setup" }],
      panels: [{ id: "panel.assistant.main", title: "Assistant panel" }],
      canvasOverlays: [{ id: overlayId, title: "Assistant", commandId: sendId, icon: "data:image/png;base64,YQ==",
        headerActions: [{ id: "setup", label: "Setup", icon: "settings", commandId: settingsId }],
        prompt: { kind: "prompt", id: "prompt", label: "Ask", commandId: sendId,
          select: { id: "ai", label: "AI", value: "a", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] } } }]
    }
  } as PluginManifest;
}

/** The document with the plugin, its icon clicked; the window's page starts after that open, as in reality. */
async function openChat(handlers: Record<string, (context: PluginCommandContext) => unknown>, drawing = createPhase4Document("Chat window")) {
  window.history.replaceState(null, "", "/?agentBridge=1");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  // The drawing is in its own window: keys pressed in the chat window never reach its key listeners.
  const onWindow = vi.spyOn(window, "addEventListener");
  const onDocument = vi.spyOn(document, "addEventListener");
  await act(async () => root!.render(<MainWindow initialDocument={drawing} initialPaletteMode="hidden"
    initialRulersVisible={false} nativePalette={false} />));
  for (const [target, spy] of [[window, onWindow], [document, onDocument]] as const) {
    for (const [type, listener, options] of spy.mock.calls) {
      if (type === "keydown" || type === "keyup") target.removeEventListener(type, listener as EventListener, options);
    }
    spy.mockRestore();
  }
  await act(async () => { native.runtime!.registerPlugin(manifest(), { commandHandlers: handlers as never }); });
  if (handlers[setupId]) await act(async () => { await native.runtime!.host.invokeCommand(setupId); });
  await settle();
  await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
  await settle();
  expect(opens()).toHaveLength(1);
  chat = document.createElement("div");
  document.body.append(chat);
  chatRoot = createRoot(chat);
  await act(async () => chatRoot!.render(<PluginOverlayWindow windowId={overlayWindowId({ pluginId, overlayId })}
    transport={chatTransport} acknowledgeFirstPaint={() => undefined} forwardShortcut={forwardShortcut} hideWindow={hideWindow} />));
  await settle();
  // The drawing never shows the box on the desktop.
  expect(container.querySelector(".plugin-canvas-overlay-chat")).toBeNull();
}

describe("the chat in its own window, through the document", () => {
  it("opens with the keyboard in the text box, sends, and Undo from the emptied box reverses the answer", async () => {
    const drawing = createPhase4Document("Chat window");
    const note = createNativeTextObject(drawing, { x: 200, y: 200 }, "Note");
    const send = vi.fn(async ({ documents, input }: PluginCommandContext) => {
      expect(input).toMatchObject({ source: "overlay", overlayId, control: "prompt", text: "Add a note", selected: "a" });
      await documents.applyPatch!({ reason: "Add a note", patch: { op: "addObject", pageId: drawing.pages[0]!.id, object: note } });
    });
    await openChat({ [sendId]: send }, drawing);
    expect(document.activeElement).toBe(textarea());
    const objects = () => window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!.objects.length;
    await type("Add a note");
    await act(async () => textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    await settle();
    expect(send).toHaveBeenCalledOnce();
    expect(objects()).toBe(1);
    expect(textarea().value).toBe("");
    // Once the window has heard that the request ended, the untouched box hands Undo to the drawing.
    await stream();
    expect(textarea().dataset.promptClean).toBe("true");
    Object.defineProperty(document, "execCommand", { configurable: true, value: vi.fn(() => true) });
    const macos = detectShortcutPlatform() === "macos";
    await act(async () => textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true,
      ...(macos ? { metaKey: true } : { ctrlKey: true }) })));
    await settle();
    expect(forwardShortcut).toHaveBeenCalledWith("edit.undo");
    expect(objects()).toBe(0);
  });

  it("shows Stop while the request runs, and Stop runs the plugin's Stop", async () => {
    const running = deferred<void>();
    const stop = vi.fn(async () => { running.resolve(); });
    await openChat({ [sendId]: () => running.promise, [stopId]: stop });
    await type("Draw benzene");
    await act(async () => chatButton("Send").click());
    await settle();
    await stream();
    await act(async () => chatButton("Stop").click());
    await settle();
    expect(stop).toHaveBeenCalledOnce();
    await stream();
    expect([...chat.querySelectorAll("button")].some(item => item.textContent === "Stop")).toBe(false);
  });

  it("sends both lists' picks, a header button and a card's button that replaces the content", async () => {
    const inputs: unknown[] = [];
    const settings = vi.fn(async ({ input, overlays }: PluginCommandContext) => {
      inputs.push(input);
      await overlays!.setContent({ overlayId, sections: [{ kind: "card", id: "next", title: "Choose a provider",
        buttons: [{ id: "use", label: "Use this one", commandId: settingsId }] }] });
    });
    const effort = vi.fn(({ input }: PluginCommandContext) => { inputs.push(input); });
    const replace = vi.fn(async ({ input, overlays }: PluginCommandContext) => {
      inputs.push(input);
      await overlays!.setContent({ overlayId, sections: [{ kind: "text", body: "Provider chosen" }] });
    });
    // The second list is live: the plugin publishes it.
    const setup = async ({ overlays }: PluginCommandContext) => {
      await overlays!.setContent({ overlayId, sections: [], prompt: { secondSelect: { id: "effort", label: "Effort", value: "high",
        commandId: effortId, options: [{ value: "low", label: "Low" }, { value: "high", label: "High" }] } } });
    };
    await openChat({ [setupId]: setup, [sendId]: ({ input }) => { inputs.push(input); }, [settingsId]: ctx =>
      (ctx.input as { controlId?: string } | undefined)?.controlId === "use" ? replace(ctx) : settings(ctx), [effortId]: effort });
    const [first, second] = [...chat.querySelectorAll<HTMLSelectElement>(".plugin-canvas-overlay-select")];
    await choose(first!, "b");
    await settle();
    expect(inputs.at(-1)).toMatchObject({ source: "overlay", overlayId, control: "select", controlId: "ai", selected: "b" });
    await choose(second!, "low");
    await settle();
    expect(inputs.at(-1)).toMatchObject({ control: "select", controlId: "effort", selected: "low" });
    await act(async () => chatButton("Setup").click());
    await settle();
    expect(inputs.at(-1)).toEqual({ source: "overlay", overlayId, sectionId: "header", control: "button", controlId: "setup" });
    await stream();
    await act(async () => chatButton("Use this one").click());
    await settle();
    await stream();
    expect(inputs.at(-1)).toMatchObject({ sectionId: "next", control: "button", controlId: "use" });
    expect(chat.textContent).toContain("Provider chosen");
    expect(chat.textContent).not.toContain("Choose a provider");
  });

  it("answers a permission question in a card, and opens the plugin's panel", async () => {
    const allowed = vi.fn();
    const send = vi.fn(async ({ overlays }: PluginCommandContext) => {
      await overlays!.setContent({ overlayId, sections: [{ kind: "card", id: "permission", title: "Allow the assistant to edit the drawing?",
        buttons: [{ id: "allow", label: "Allow", commandId: allowId, payload: { allow: true } }, { id: "deny", label: "Not now", commandId: allowId }] }] });
    });
    await openChat({ [sendId]: send, [allowId]: async ({ input, overlays }) => {
      allowed(input);
      await overlays!.setContent({ overlayId, sections: [{ kind: "text", body: "Allowed." }] });
    } });
    await type("Edit it");
    await act(async () => chatButton("Send").click());
    await settle();
    await stream();
    expect(chat.textContent).toContain("Allow the assistant to edit the drawing?");
    await act(async () => chatButton("Allow").click());
    await settle();
    await stream();
    expect(allowed).toHaveBeenCalledWith(expect.objectContaining({ sectionId: "permission", controlId: "allow", payload: { allow: true } }));
    expect(chat.textContent).toContain("Allowed.");
    await act(async () => chatButton("Open Assistant panel").click());
    await settle();
    expect(container.querySelector("[data-status-message]")?.textContent ?? "").toContain("Assistant panel");
  });
});

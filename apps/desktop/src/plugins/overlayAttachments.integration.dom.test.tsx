// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginCommandContext } from "@chemdraft/plugin-api";
import { getAssistantHistoryPort } from "../assistant/historyPort";
import type { ExternalToolRunStart } from "../externalTools/externalToolsEngine";
import { DOCUMENT_FILE_DRAG_EVENT, DOCUMENT_FILE_DROP_EVENT } from "../imageDrop/dropPosition";
import { MainWindow } from "../MainWindow";
import { MemoryStorage } from "../testSupport/memoryStorage";
import type { DesktopPluginRuntime, DesktopPluginRuntimeOptions } from "./createPluginRuntime";

// The full path of a file: dropped on the window, sent with the request, and handed to Rust. Only the
// native boundary is replaced: window events, file reads and the tool runner.
const native = vi.hoisted(() => ({
  desktop: true,
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  files: new Map<string, Uint8Array>(),
  runStart: vi.fn(),
  runtime: undefined as DesktopPluginRuntime | undefined
}));
vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
vi.mock("../window-manager/tauriEvents", async original => {
  const listen = async (name: string, handler: (event: { payload: unknown }) => void) => {
    const handlers = native.listeners.get(name) ?? new Set();
    handlers.add(handler);
    native.listeners.set(name, handlers);
    return () => { handlers.delete(handler); };
  };
  return { ...await original<typeof import("../window-manager/tauriEvents")>(), listenTauriEvent: listen, listenCurrentWindowEvent: listen };
});
// These tests drive the box in the page (the web build's) on the desktop runtime, so they turn the native chat
// window off (`overlayWindows={false}`); MainWindow.overlayWindow.dom.test.tsx covers the window.
vi.mock("../window-manager", async original => ({ ...await original<typeof import("../window-manager")>(), isDesktopRuntime: () => native.desktop }));
vi.mock("@tauri-apps/api/core", async original => ({ ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-fs", async original => ({
  ...await original<typeof import("@tauri-apps/plugin-fs")>(),
  stat: async (path: string) => ({ size: native.files.get(path)!.length, isDirectory: false }),
  readFile: async (path: string) => native.files.get(path)!,
  open: async (path: string) => {
    let offset = 0;
    return {
      read: async (buffer: Uint8Array) => {
        const part = native.files.get(path)!.subarray(offset, offset + buffer.length);
        buffer.set(part);
        offset += part.length;
        return part.length || null;
      },
      close: async () => undefined
    };
  }
}));
vi.mock("./createPluginRuntime", async original => {
  const actual = await original<typeof import("./createPluginRuntime")>();
  const engine = {
    status: async () => ({ tool: "claude", publisher: "Anthropic", state: "installed", installId: "installed:a", pinnedVersion: "1",
      pinnedDownloadBytes: 1, freeDiskBytes: 1, canInstall: true, consented: true, probedAt: "now" }),
    runStart: native.runStart, runCancel: vi.fn(async () => undefined)
  };
  return { ...actual, createPluginRuntime: (options: DesktopPluginRuntimeOptions) => {
    native.runtime = actual.createPluginRuntime({ ...options, externalToolsEngine: engine as never });
    return native.runtime;
  } };
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pluginId = "org.test.chat";
const overlayId = "overlay.chat.main";
const commandId = "plugin.chat.send";
const text = (value: string) => new TextEncoder().encode(value);
let container: HTMLDivElement;
let root: Root;
let handler: ReturnType<typeof vi.fn<(context: PluginCommandContext) => Promise<unknown>>>;
let over: ".plugin-canvas-overlay textarea" | ".page";
const query = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector)!;
const chipNames = () => [...container.querySelectorAll(".plugin-canvas-overlay-file bdi")].map(name => name.getAttribute("title"));
const emit = (name: string, payload: unknown) => act(async () => { for (const listener of native.listeners.get(name) ?? []) listener({ payload }); });
const tabs = () => query(".document-tab-list").textContent;
const pageDocument = () => getAssistantHistoryPort().read("initial")!;
const store = () => native.runtime!.attachments.get(overlayId)!;
const ready = () => act(async () => vi.waitFor(() => {
  expect(store().getSnapshot().items.length).toBeGreaterThan(0);
  expect(store().getSnapshot().blocked).toBeUndefined();
}, { timeout: 10_000 }));
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(query("textarea"), value);
  query("textarea").dispatchEvent(new InputEvent("input", { bubbles: true }));
});
const send = () => act(async () => query<HTMLButtonElement>(".plugin-canvas-overlay-send").click());
const runRequest = { tool: "claude" as const, conversationId: "conversation", prompt: "p", systemPrompt: "s" };

async function mount(desktop: boolean, declares = true) {
  native.desktop = desktop;
  await act(async () => root.render(<MainWindow overlayWindows={false} initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} />));
  await act(async () => native.runtime!.registerPlugin({ id: pluginId, name: "Chat", version: "0.1.0", apiVersion: "^0.1.10", entry: "test.js",
    permissions: ["ui.canvas", "assistant.run", "native.execute"], contributes: {
      commands: [{ id: commandId, title: "Send" }],
      canvasOverlays: [{ id: overlayId, title: "Assistant", icon: "data:image/png;base64,AA==", commandId,
        ...(declares ? { attachments: { kinds: ["image", "pdf", "document", "text", "structure"] } } : {}),
        prompt: { kind: "prompt", id: "message", commandId, label: "Your request" } }]
    } }, { commandHandlers: { [commandId]: handler } }));
  await act(async () => query<HTMLButtonElement>(".plugin-canvas-overlay-icon").click());
}

beforeEach(() => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  native.listeners.clear();
  native.files.clear();
  native.runStart.mockReset().mockResolvedValue({ runId: "run", pid: 1, cwd: "/tmp", startedAt: "now" });
  native.files.set("/files/notes.txt", text("melting point 41 C"));
  native.files.set("/files/drawing.cdxml", text('<?xml version="1.0"?><CDXML><page id="1"><fragment id="2"><n id="3" p="50 50"/><n id="4" p="80 50"/><b id="5" B="3" E="4"/></fragment></page></CDXML>'));
  handler = vi.fn(async context => {
    await context.tools!.run({ ...runRequest, attachmentIds: context.input!.attachments?.map(file => file.id) });
  });
  over = ".plugin-canvas-overlay textarea";
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => container.querySelector(over) });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.deleteProperty(document, "elementFromPoint");
  vi.unstubAllGlobals();
});

describe("files from the Assistant window to Rust", { timeout: 60_000 }, () => {
  it("sends natively dropped files with the request, in Rust's shape, and tells the plugin only what they are", async () => {
    await mount(true);
    const before = pageDocument();
    const tabsBefore = tabs();
    await emit(DOCUMENT_FILE_DRAG_EVENT, { phase: "over", position: { x: 5, y: 5 }, units: "css" });
    expect(query(".plugin-canvas-overlay-drop")).not.toBeNull();
    await emit(DOCUMENT_FILE_DROP_EVENT, { paths: ["/files/notes.txt", "/files/drawing.cdxml"], position: { x: 5, y: 5 }, units: "css" });
    expect(query(".plugin-canvas-overlay-drop")).toBeNull();
    await ready();
    expect(chipNames()).toEqual(["notes.txt", "drawing.cdxml"]);
    expect(pageDocument()).toBe(before);
    expect(tabs()).toBe(tabsBefore);

    await type("Read these");
    await send();
    await vi.waitFor(() => expect(native.runStart).toHaveBeenCalledOnce());
    const request = native.runStart.mock.calls[0]![0] as ExternalToolRunStart;
    expect(request).toEqual({ ...runRequest, pluginId, attachments: [
      { kind: "text", name: "notes.txt", text: expect.stringContaining("melting point 41 C") },
      { kind: "text", name: "drawing.cdxml", text: expect.stringContaining("<CDXML>") }
    ] });
    const input = handler.mock.calls[0]![0].input!;
    expect(input.attachments).toEqual([
      { id: expect.any(String), name: "notes.txt", kind: "text", byteSize: expect.any(Number) },
      { id: expect.any(String), name: "drawing.cdxml", kind: "structure", byteSize: expect.any(Number) }
    ]);
    expect(JSON.stringify(input)).not.toMatch(/melting|\/files\//);
    expect(chipNames()).toEqual([]);
    await act(async () => vi.waitFor(() => expect(store().heldFiles).toBe(0)));
  });

  it("does the same for a browser drop", async () => {
    await mount(false);
    const before = pageDocument();
    const event = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    Object.defineProperty(event, "dataTransfer", { value: { files: [new File([text("c1ccccc1")], "benzene.txt")], types: ["Files"] } });
    // jsdom's File has no arrayBuffer.
    (event as DragEvent).dataTransfer!.files[0]!.arrayBuffer ??= async () => text("c1ccccc1").buffer as ArrayBuffer;
    await act(async () => { query("textarea").dispatchEvent(event); });
    await ready();
    expect(pageDocument()).toBe(before);
    await type("Draw it");
    await send();
    await vi.waitFor(() => expect(native.runStart).toHaveBeenCalledOnce());
    expect(native.runStart.mock.calls[0]![0].attachments).toEqual([{ kind: "text", name: "benzene.txt", text: expect.stringContaining("c1ccccc1") }]);
  });

  it("brings the files back with a restored draft, under new ids, and keeps ones added meanwhile", async () => {
    let finish!: () => void;
    handler.mockImplementationOnce(async context => {
      await new Promise<void>(resolve => { finish = resolve; });
      await context.overlays!.setContent({ overlayId, sections: [], prompt: { restoreDraft: context.input!.text! } });
    });
    await mount(true);
    await emit(DOCUMENT_FILE_DROP_EVENT, { paths: ["/files/notes.txt"], position: { x: 5, y: 5 }, units: "css" });
    await ready();
    await type("Read this");
    await send();
    expect(query<HTMLTextAreaElement>("textarea").value).toBe("");
    expect(chipNames()).toEqual([]);
    await emit(DOCUMENT_FILE_DROP_EVENT, { paths: ["/files/drawing.cdxml"], position: { x: 5, y: 5 }, units: "css" });
    await ready();
    await act(async () => finish());
    await act(async () => vi.waitFor(() => expect(query<HTMLTextAreaElement>("textarea").value).toBe("Read this")));
    expect(chipNames()).toEqual(["notes.txt", "drawing.cdxml"]);
    const first = handler.mock.calls[0]![0].input!.attachments![0]!.id;
    await vi.waitFor(() => expect(container.querySelector(".plugin-canvas-overlay-send")).not.toBeNull());
    await send();
    await vi.waitFor(() => expect(native.runStart).toHaveBeenCalledOnce());
    expect(native.runStart.mock.calls[0]![0].attachments).toHaveLength(2);
    expect(handler.mock.calls[1]![0].input!.attachments!.map(file => file.id)).not.toContain(first);
  });

  it("leaves drops on the page, and on a window that takes no files, as they were", async () => {
    await mount(true);
    over = ".page";
    await emit(DOCUMENT_FILE_DROP_EVENT, { paths: ["/files/drawing.cdxml"], position: { x: 5, y: 5 }, units: "css" });
    await act(async () => vi.waitFor(() => expect(tabs()).toContain("drawing"), { timeout: 10_000 }));
    expect(chipNames()).toEqual([]);
    await act(async () => root.unmount());
    root = createRoot(container);
    vi.stubGlobal("localStorage", new MemoryStorage());
    await mount(true, false);
    over = ".plugin-canvas-overlay textarea";
    await emit(DOCUMENT_FILE_DRAG_EVENT, { phase: "over", position: { x: 5, y: 5 }, units: "css" });
    expect(query(".plugin-canvas-overlay-drop")).toBeNull();
    expect(tabs()).not.toContain("drawing");
    await emit(DOCUMENT_FILE_DROP_EVENT, { paths: ["/files/drawing.cdxml"], position: { x: 5, y: 5 }, units: "css" });
    await act(async () => vi.waitFor(() => expect(tabs()).toContain("drawing"), { timeout: 10_000 }));
    await type("Draw");
    await send();
    await vi.waitFor(() => expect(native.runStart).toHaveBeenCalledOnce());
    expect(native.runStart.mock.calls[0]![0]).toEqual({ ...runRequest, pluginId });
    expect(handler.mock.calls[0]![0].input).toEqual({ source: "overlay", overlayId, sectionId: "message", control: "prompt", text: "Draw" });
  });
});

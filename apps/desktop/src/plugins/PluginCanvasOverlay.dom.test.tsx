// @vitest-environment jsdom
import { act, createRef, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginCanvasOverlayContributionSchema } from "@chemdraft/plugin-api";
import type { PluginOverlayTranscriptEntry } from "@chemdraft/plugin-api";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { canvasOverlayDockSlots, PluginCanvasOverlay } from "./PluginCanvasOverlay";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { createPluginRuntime, type DesktopPluginRuntime } from "./createPluginRuntime";
import { isCleanPromptComposer, resolveEditHistoryRoute } from "../editHistoryRouting";
import { OverlayAttachments } from "../assistantFiles/overlayAttachments";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const overlay = PluginCanvasOverlayContributionSchema.parse({
  id: "overlay.widget.prompt", title: "Assistant", icon: "data:image/png;base64,AA==",
  commandId: "plugin.widget.submit", defaultCorner: "bottom-right",
  prompt: { kind: "prompt", id: "message", commandId: "plugin.widget.submit", label: "Message", maxLength: 20,
    select: { id: "provider", label: "Provider", value: "codex", options: [
      { value: "codex", label: "Codex" }, { value: "claude", label: "Claude" }
    ] } }
});
const storageKey = `chemdraft:canvas-overlay:main:${overlay.id}`;
const collapsedKey = `${storageKey}:collapsed`;
const expandedKey = `${storageKey}:expanded`;
const sizeKey = `${storageKey}:size`;
const savedSize = (width: number, height: number) => JSON.stringify({ version: 1, width, height });
let container: HTMLDivElement;
let root: Root;
let viewport: HTMLDivElement;
let statusRow: HTMLDivElement;
let rulerLeft: HTMLDivElement;
let rulerTop: HTMLDivElement;
let drawing: HTMLButtonElement;
let action: ReturnType<typeof vi.fn<PluginPanelActionHandler>>;
let openPanel: ReturnType<typeof vi.fn>;
let gestureActive: boolean;
let status: string;
let withPanel: boolean;
let showPanelLink: boolean | undefined;
let panelTitle: string | undefined;
let platform: ShortcutPlatform;
let maxLength: number;
let requestPending: boolean;
let documentState: object;
let contentSource: ComponentProps<typeof PluginCanvasOverlay>["contentSource"];
let overlayExtra: Partial<typeof overlay>;
let attachments: OverlayAttachments | undefined;
// The second list's own command: it may not be the overlay's, which Send runs.
const effortCommandId = "plugin.widget.effort";
class CanvasOverlayStatusSource {
  private readonly statuses = new Map<string, string>();
  private readonly listeners = new Set<() => void>();

  getCanvasOverlayStatuses = (): ReadonlyMap<string, string> => this.statuses;
  subscribeCanvasOverlayStatus = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  setStatus(overlayId: string, value: string): void {
    this.statuses.set(overlayId, value);
    this.emit();
  }
  unregister(overlayId: string): void {
    this.statuses.delete(overlayId);
    this.emit();
  }
  get subscriberCount(): number { return this.listeners.size; }
  private emit(): void { this.listeners.forEach(listener => listener()); }
}
let statusSource: CanvasOverlayStatusSource;
class CanvasOverlayTranscriptSource {
  private readonly transcripts = new Map<string, readonly PluginOverlayTranscriptEntry[]>();
  private readonly listeners = new Set<() => void>();
  getCanvasOverlayTranscripts = () => this.transcripts;
  subscribeCanvasOverlayTranscript = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  set(entries: PluginOverlayTranscriptEntry[]) {
    this.transcripts.set(overlay.id, entries);
    this.listeners.forEach(listener => listener());
  }
  get subscriberCount() { return this.listeners.size; }
}
let transcriptSource: CanvasOverlayTranscriptSource;
let contentRuntime: DesktopPluginRuntime;
const viewportRef = createRef<HTMLElement>();
const overlayLayerRef = createRef<HTMLElement>();
const statusRowRef = createRef<HTMLElement>();
let viewportWidth: number;
let viewportHeight: number;

function pointer(target: Element | Document, type: string, x: number, y: number, buttons = type === "pointerdown" || type === "pointermove" ? 1 : 0): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: 1 });
  target.dispatchEvent(event);
  return event;
}
function enterText(value: string, isComposing = false): void {
  const textarea = container.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
  textarea.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing }));
}
async function render(windowId = "main"): Promise<void> {
  await act(async () => root.render(<PluginCanvasOverlay overlay={{ ...overlay, ...overlayExtra, showPanelLink, prompt: { ...overlay.prompt, maxLength } }} viewportRef={viewportRef}
    overlayLayerRef={overlayLayerRef} statusRowRef={statusRowRef}
    gestureActive={gestureActive} status={status} onAction={action} windowId={windowId} shortcutPlatform={platform}
    documentState={documentState}
    onStop={requestPending ? () => { requestPending = false; } : undefined}
    statusSource={statusSource}
    attachments={attachments}
    transcriptSource={transcriptSource}
    contentSource={contentSource ?? contentRuntime} openSource={contentRuntime}
    onOpenPanel={withPanel ? openPanel : undefined} panelTitle={panelTitle} onFocusDrawing={() => drawing.focus()} />));
}
async function expand(): Promise<void> {
  await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
}
function widget(): HTMLDivElement { return container.querySelector(".plugin-canvas-overlay")!; }

describe("PluginCanvasOverlay", () => {
  beforeEach(async () => {
    maxLength = 20; contentSource = undefined; requestPending = false; documentState = {}; overlayExtra = {};
    showPanelLink = undefined; attachments = undefined;
    contentRuntime = createPluginRuntime({ getActiveDocument: () => undefined });
    contentRuntime.registerPlugin({ id: "widget", name: "Widget", version: "0", apiVersion: "^0.1.33", entry: "test.js",
      permissions: ["ui.canvas"], contributes: { canvasOverlays: [overlay],
        commands: [{ id: overlay.commandId, title: "Open" }, { id: effortCommandId, title: "Effort" }] }
    }, { commandHandlers: { [overlay.commandId]: ctx => ctx.overlays!.open({ overlayId: overlay.id, focus: ctx.input?.text === "focus" }),
      [effortCommandId]: () => undefined } });
    vi.stubGlobal("localStorage", new MemoryStorage()); gestureActive = false; status = ""; withPanel = false; panelTitle = undefined; platform = "macos";
    statusSource = new CanvasOverlayStatusSource();
    transcriptSource = new CanvasOverlayTranscriptSource();
    action = vi.fn<PluginPanelActionHandler>().mockResolvedValue({ ok: true }); openPanel = vi.fn();
    viewportWidth = 600; viewportHeight = 400;
    window.innerHeight = 1200;
    window.innerWidth = 1600;
    viewport = document.createElement("div"); viewportRef.current = viewport; overlayLayerRef.current = viewport;
    statusRow = document.createElement("div"); statusRowRef.current = statusRow;
    rulerLeft = document.createElement("div"); rulerLeft.className = "ruler-left";
    rulerTop = document.createElement("div"); rulerTop.className = "ruler-top";
    container = document.createElement("div"); drawing = document.createElement("button"); drawing.textContent = "Drawing";
    viewport.append(rulerLeft, rulerTop, container, drawing, statusRow); document.body.append(viewport); drawing.focus(); root = createRoot(container);
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, get: () => viewportWidth - 16 },
      clientHeight: { configurable: true, get: () => viewportHeight }
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this === viewport) return { x: 0, y: 0, left: 0, top: 0, right: viewportWidth, bottom: viewportHeight,
        width: viewportWidth, height: viewportHeight, toJSON() {} };
      if (this === statusRow) return { x: 0, y: viewportHeight - 24, left: 0, top: viewportHeight - 24,
        right: viewportWidth, bottom: viewportHeight, width: viewportWidth, height: 24, toJSON() {} };
      if (this === rulerLeft) return { x: 0, y: 0, left: 0, top: 0, right: 32, bottom: viewportHeight,
        width: 32, height: viewportHeight, toJSON() {} };
      if (this === rulerTop) return { x: 0, y: 0, left: 0, top: 0, right: viewportWidth - 16, bottom: 32,
        width: viewportWidth - 16, height: 32, toJSON() {} };
      const width = this.dataset.expanded === "true" ? Number.parseFloat(this.style.width) || 390 : 36;
      const height = this.dataset.expanded === "true" ? Math.min(Number.parseFloat(this.style.height) || 540,
        Number.parseFloat(this.style.maxHeight) || Infinity) : 36;
      return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON() {} };
    });
    await render();
  });
  afterEach(async () => { await act(async () => root.unmount()); contentRuntime.unregisterPlugin("widget"); viewport.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it.each([false, true])("restores an empty composer after batched content replacements, exactly once and without sending (empty: %s)", async empty => {
    await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    await act(async () => {
      await Promise.all([
        api.setContent({ overlayId: overlay.id, sections: [], prompt: { restoreDraft: "Draw aspirin" } }),
        api.setContent({ overlayId: overlay.id, sections: empty ? [] : [{ kind: "text", body: "Ready" }] })
      ]);
    });
    expect(container.querySelector("textarea")!.value).toBe("Draw aspirin");
    expect(action).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    root = createRoot(container); await render(); await expand();
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [] }));
    expect(container.querySelector("textarea")!.value).toBe("");
    expect(action).not.toHaveBeenCalled();
  });

  it("drops a pending restoration when the user types before Send settles, even if they erase that typing", async () => {
    await expand();
    let finish!: (result: { ok: true }) => void;
    action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => enterText("Original request"));
    await act(async () => container.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [], prompt: { restoreDraft: "Original request" } }));
    await act(async () => enterText("New draft"));
    await act(async () => enterText(""));
    await act(async () => finish({ ok: true }));
    expect(container.querySelector("textarea")!.value).toBe("");
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [] }));
    expect(container.querySelector("textarea")!.value).toBe("");
    expect(action).toHaveBeenCalledTimes(1); // Only the user's original Send.
  });

  describe("a clean text box hands Undo and Redo to the drawing", () => {
    const prompt = () => container.querySelector("textarea")!;
    const route = () => resolveEditHistoryRoute("undo", { activeElement: prompt(), canUndo: true, canRedo: true });
    const expectClean = (clean: boolean) => {
      expect(prompt().dataset.promptClean).toBe(clean ? "true" : "false");
      expect(isCleanPromptComposer(prompt())).toBe(clean);
      expect(route()).toBe(clean ? "document" : "text");
    };
    const send = async () => {
      await act(async () => prompt().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    };

    it("is clean when freshly opened, and stays the box's own once typed in, also after deleting all of it", async () => {
      await expand();
      expectClean(true);
      await act(async () => enterText("Draw"));
      expectClean(false);
      // Typed and then deleted: Cmd+Z / Ctrl+Z must be able to bring the text back.
      await act(async () => enterText(""));
      expect(prompt().value).toBe("");
      expectClean(false);
    });

    it("is clean again after a sent request empties it, but not when the user typed while it was sent", async () => {
      await expand();
      await act(async () => enterText("Draw"));
      await send();
      expect(action).toHaveBeenCalledOnce();
      expect(prompt().value).toBe("");
      expectClean(true);
      let finish!: (result: { ok: true }) => void;
      action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await act(async () => enterText("Again"));
      await send();
      await act(async () => enterText("Again!"));
      await act(async () => enterText("Again"));
      await act(async () => finish({ ok: true }));
      expect(prompt().value).toBe("");
      expectClean(false);
    });

    it("is not clean with a draft the app put back, nor after a refused request", async () => {
      await expand();
      const api = contentRuntime.host.createCommandContext("widget").overlays!;
      await act(async () => api.setContent({ overlayId: overlay.id, sections: [], prompt: { restoreDraft: "Draw aspirin" } }));
      expect(prompt().value).toBe("Draw aspirin");
      expectClean(false);
      action.mockResolvedValueOnce({ ok: false, message: "Refused." });
      await send();
      expect(prompt().value).toBe("Draw aspirin");
      expectClean(false);
    });

    it("is clean again when the app clears the conversation, unless the box holds text", async () => {
      await act(async () => transcriptSource.set([{ role: "assistant", text: "Reply" }]));
      await expand();
      await act(async () => enterText("x"));
      await act(async () => enterText(""));
      expectClean(false);
      await act(async () => transcriptSource.set([]));
      expectClean(true);
      await act(async () => transcriptSource.set([{ role: "assistant", text: "Reply" }]));
      await act(async () => enterText("Keep"));
      await act(async () => transcriptSource.set([]));
      expect(prompt().value).toBe("Keep");
      expectClean(false);
    });

    it("counts composed input as typing", async () => {
      await expand();
      await act(async () => enterText("か", true));
      await act(async () => enterText("", true));
      expectClean(false);
    });
  });

  it.each(["macos", "windows"] as const)("keeps the window below palettes, moves it by the header and restores the default size on double click on %s", async targetPlatform => {
    platform = targetPlatform;
    await act(async () => root.unmount());
    window.localStorage.setItem(sizeKey, savedSize(600, 2000));
    window.localStorage.setItem(expandedKey, JSON.stringify({ version: 1, userPlaced: true, x: 150, y: 32, bottom: 0 }));
    root = createRoot(container); await render(); await expand();
    // 552 px of drawing area wide; 272 px tall below the palette clearance.
    expect([widget().style.width, widget().style.height]).toEqual(["552px", "272px"]);
    expect([widget().style.left, widget().style.top]).toEqual(["32px", "104px"]);
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(600, 2000));
    const header = container.querySelector(".plugin-canvas-overlay-header")!;
    await act(async () => { pointer(header, "pointerdown", 180, 120); pointer(header, "pointermove", 180, -2000); pointer(header, "pointerup", 180, -2000); });
    expect([widget().style.left, widget().style.top, widget().style.height]).toEqual(["32px", "104px", "272px"]);
    await act(async () => header.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(390, 540));
    expect([widget().style.width, widget().style.height]).toEqual(["390px", "272px"]);
    expect([widget().style.left, widget().style.top]).toEqual(["32px", "104px"]);
    viewportHeight = 300;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().style.height).toBe("172px");
    expect(widget().style.top).toBe("104px");
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(390, 540));
    viewportHeight = 400;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().style.height).toBe("272px");
    await act(async () => root.unmount()); root = createRoot(container); await render(); await expand();
    expect(widget().style.height).toBe("272px");
  });

  it.each(["macos", "windows"] as const)("preserves over-limit overlay drafts and explains both refused send paths on %s", async targetPlatform => {
    platform = targetPlatform; maxLength = 4000; await render(); await expand();
    const textarea = container.querySelector("textarea")!;
    expect(textarea.hasAttribute("maxlength")).toBe(false);
    await act(async () => enterText("x".repeat(4256)));
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-report-action-primary")!.click());
    expect(action).not.toHaveBeenCalled();
    expect(textarea.value).toBe("x".repeat(4256));
    expect(container.textContent).toContain("4,256 / 4,000");
    expect(container.querySelector("[role=alert]")?.textContent)
      .toBe("Your request is 4,256 characters; the limit is 4,000. Shorten it to send.");
  });

  it("keeps its size when long plugin content arrives, scrolling the conversation and keeping the composer", async () => {
    viewportHeight = 800; await render(); await expand();
    expect(widget().style.height).toBe("540px");
    await act(async () => { await contentRuntime.host.createCommandContext("widget").overlays!.setContent({ overlayId: overlay.id,
      sections: [{ kind: "text", body: "Long setup explanation. ".repeat(150) }] }); });
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().style.height).toBe("540px");
    const conversation = container.querySelector(".plugin-canvas-overlay-conversation")!;
    expect(conversation.contains(container.querySelector(".plugin-canvas-overlay-content"))).toBe(true);
    expect(conversation.contains(container.querySelector("textarea"))).toBe(false);
    const grip = container.querySelector('.plugin-canvas-overlay-resize[data-edge="top"]')!;
    await act(async () => { pointer(grip, "pointerdown", 300, 236); pointer(grip, "pointermove", 300, 336); pointer(grip, "pointerup", 300, 336); });
    expect(widget().style.height).toBe("440px");
    await act(async () => container.querySelector(".plugin-canvas-overlay-header")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(widget().style.height).toBe("540px");
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(390, 540));
  });

  it.each(["macos", "windows"] as const)("refuses concurrent or plugin-disabled sends inline without losing focus or drafts on %s", async targetPlatform => {
    platform = targetPlatform; await render(); await expand();
    const textarea = container.querySelector("textarea")!;
    const send = container.querySelector<HTMLButtonElement>(".plugin-report-action-primary")!;
    const enter = () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    let finish!: (result: { ok: true }) => void;
    action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => enterText("First"));
    await act(async () => enter());
    await act(async () => enterText("Next"));
    await act(async () => enter());
    expect(container.querySelector("[role=alert]")).toBeNull(); // Send has yet to be acknowledged.
    await act(async () => send.click());
    expect(action).toHaveBeenCalledOnce();
    expect(textarea.value).toBe("Next");
    expect(textarea.disabled).toBe(false);
    expect(document.activeElement).toBe(textarea);
    await act(async () => finish({ ok: true }));
    expect(textarea.value).toBe("Next");
    expect(container.querySelector("[role=alert]")).toBeNull();
    // The plugin owns live prompt state; host content must update the one composer in place.
    await act(async () => contentRuntime.host.createCommandContext("widget").overlays!.setContent({
      overlayId: overlay.id, sections: [], prompt: { disabled: true }
    }));
    expect(container.querySelectorAll("textarea")).toHaveLength(1);
    expect(container.querySelector("textarea")).toBe(textarea);
    await act(async () => enter());
    await act(async () => send.click());
    expect(action).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("This prompt is unavailable.");
    expect(container.querySelector(".plugin-canvas-overlay-header .plugin-report-action")).toBeNull();
    expect(textarea.value).toBe("Next");
    expect(textarea.disabled).toBe(false);
    await act(async () => contentRuntime.host.createCommandContext("widget").overlays!.setContent({
      overlayId: overlay.id, sections: []
    }));
    expect(container.querySelector("[role=alert]")).toBeNull();
    await act(async () => enter());
    expect(action).toHaveBeenCalledTimes(2);
    expect(textarea.value).toBe("");
  });

  it.each(["macos", "windows"] as const)("shows Stop while the host is busy and clears the busy hint when Stop makes it idle on %s", async targetPlatform => {
    platform = targetPlatform; await render(); await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    const textarea = container.querySelector("textarea")!;
    await act(async () => enterText("Next request"));
    for (const reason of ["Stop", "document changed"]) {
      requestPending = true; await render();
      await act(async () => api.setContent({ overlayId: overlay.id, sections: [], prompt: { disabled: true } }));
      await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      expect(container.querySelector("[role=alert]")?.textContent).toBe("Wait for the current request to finish, or press Stop.");
      const stop = container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-composer .plugin-report-action")!;
      expect(stop.textContent).toBe("Stop");
      // Stop takes Send's place; the header carries no request controls.
      expect(container.querySelector(".plugin-canvas-overlay-send")).toBeNull();
      expect(container.querySelector(".plugin-canvas-overlay-header .plugin-report-action")).toBeNull();
      if (reason === "Stop") {
        await act(async () => stop.click());
        await render();
        expect(stop.isConnected).toBe(false);
      } else { documentState = {}; await render(); }
      expect(container.querySelector("[role=alert]")).toBeNull();
      expect(textarea.value).toBe("Next request");
      expect(action).not.toHaveBeenCalled();
    }
  });

  it.each(["macos", "windows"] as const)("returns action focus unless the user clicks outside the overlay on %s", async targetPlatform => {
    platform = targetPlatform; await render(); await expand();
    await act(async () => { await contentRuntime.host.createCommandContext("widget").overlays!.setContent({ overlayId: overlay.id, sections: [
      { kind: "actions", id: "primary", buttons: [{ id: "new", label: "New conversation", commandId: overlay.commandId }] },
      { kind: "actions", id: "secondary", buttons: [{ id: "setup", label: "Setup", commandId: overlay.commandId }] }
    ] }); });
    for (const selector of [".plugin-canvas-overlay-primary-actions button", ".plugin-canvas-overlay-content button"]) {
      const button = container.querySelector<HTMLButtonElement>(selector)!;
      let finish!: (result: { ok: true }) => void;
      action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await act(async () => { button.focus(); button.click(); });
      expect(document.activeElement).toBe(button);
      await act(async () => { drawing.focus(); finish({ ok: true }); });
      expect(document.activeElement).toBe(container.querySelector("textarea"));
      action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await act(async () => { button.focus(); button.click(); pointer(drawing, "pointerdown", 0, 0); drawing.focus(); });
      await act(async () => finish({ ok: true }));
      expect(document.activeElement).toBe(drawing);
    }
    const send = container.querySelector<HTMLButtonElement>(".plugin-report-action-primary")!;
    await act(async () => enterText("Next request"));
    await act(async () => { send.focus(); send.click(); });
    expect(document.activeElement).toBe(container.querySelector("textarea"));
  });

  it.each(["macos", "windows"] as const)("keeps focus on a mounted action button through content updates on %s", async targetPlatform => {
    platform = targetPlatform; await render(); await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    const update = (body: string) => api.setContent({ overlayId: overlay.id, sections: [
      { kind: "actions", id: "primary", buttons: [{ id: "stop", label: "Stop", commandId: overlay.commandId }] },
      { kind: "text", body }
    ] });
    await act(async () => update("Running"));
    const button = container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-primary-actions button")!;
    container.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    button.focus(); // jsdom does not perform Tab's default focus navigation.
    await act(async () => update("Still running"));
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(action).not.toHaveBeenCalled();

    let finish!: (result: { ok: true }) => void;
    action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => button.click());
    await act(async () => update("Stopping"));
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    await act(async () => finish({ ok: true }));
    expect(document.activeElement).toBe(container.querySelector("textarea"));
  });

  it.each(["macos", "windows"] as const)("does not restore focus when an unactivated action button is removed on %s", async targetPlatform => {
    platform = targetPlatform; await render(); await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [
      { kind: "actions", id: "primary", buttons: [{ id: "stop", label: "Stop", commandId: overlay.commandId }] }
    ] }));
    const button = container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-primary-actions button")!;
    button.focus();
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [{ kind: "text", body: "Run ended" }] }));
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(document.body);
    expect(action).not.toHaveBeenCalled();
  });

  it.each(["macos", "windows"] as const)("restores focus after an action button is removed, respecting deliberate focus moves on %s", async targetPlatform => {
    platform = targetPlatform; await render(); await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    const otherInput = document.createElement("input"); viewport.append(otherInput);
    const canvas = document.createElement("div"); viewport.append(canvas);
    for (const destination of [undefined, otherInput, drawing, canvas]) {
      await act(async () => api.setContent({ overlayId: overlay.id, sections: [
        { kind: "actions", id: "primary", buttons: [{ id: "stop", label: "Stop", commandId: overlay.commandId }] }
      ] }));
      let finish!: (result: { ok: true }) => void;
      action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const button = container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-primary-actions button")!;
      await act(async () => { button.focus(); button.click(); });
      if (destination) {
        destination.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        destination.focus();
        if (destination === canvas) button.blur(); // A nonfocusable canvas leaves focus on body.
      }
      await act(async () => api.setContent({ overlayId: overlay.id, sections: [{ kind: "text", body: "Run ended" }] }));
      expect(button.isConnected).toBe(false);
      const expected = destination === canvas ? document.body : destination ?? container.querySelector("textarea");
      expect(document.activeElement).toBe(expected);
      await act(async () => finish({ ok: true }));
      expect(document.activeElement).toBe(expected);
    }
  });

  it.each(["macos", "windows"] as const)("restores removed actions despite a programmatic canvas focus grab on %s", async targetPlatform => {
    platform = targetPlatform; await render(); await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    for (const label of ["Finish setup", "New conversation", "Stop"]) {
      for (const focusesButton of [true, false]) {
        await act(async () => api.setContent({ overlayId: overlay.id, sections: [
          { kind: "actions", id: "primary", buttons: [{ id: "action", label, commandId: overlay.commandId }] }
        ] }));
        let finish!: (result: { ok: true }) => void;
        action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const button = container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-primary-actions button")!;
        await act(async () => {
          pointer(button, "pointerdown", 0, 0);
          if (focusesButton) button.focus(); // macOS pointer activation need not focus a button.
          button.click();
        });
        await act(async () => {
          void api.setContent({ overlayId: overlay.id, sections: [{ kind: "text", body: "Ready" }] });
          drawing.focus(); // Host/native focus fallback, with no user intent to leave.
        });
        expect(button.isConnected).toBe(false);
        expect(document.activeElement).toBe(container.querySelector("textarea"));
        await act(async () => { drawing.focus(); finish({ ok: true }); });
        expect(document.activeElement).toBe(container.querySelector("textarea"));
      }
    }
  });

  it.each(["macos", "windows"] as const)("respects keyboard focus moves during actions and after completion on %s", async targetPlatform => {
    platform = targetPlatform; await render(); await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    for (const finishBeforeTab of [false, true]) {
      const sections = [{ kind: "actions" as const, id: "primary", buttons: [
        { id: "new", label: "New conversation", commandId: overlay.commandId },
        { id: "setup", label: "Setup", commandId: overlay.commandId }
      ] }];
      await act(async () => api.setContent({ overlayId: overlay.id, sections }));
      let finish!: (result: { ok: true }) => void;
      action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const [button, destination] = container.querySelectorAll<HTMLButtonElement>(".plugin-canvas-overlay-primary-actions button");
      await act(async () => { button!.focus(); button!.click(); });
      if (finishBeforeTab) await act(async () => finish({ ok: true }));
      await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
        destination!.focus();
        void api.setContent({ overlayId: overlay.id, sections: [sections[0]!, { kind: "text", body: "Updated" }] });
      });
      if (!finishBeforeTab) await act(async () => finish({ ok: true }));
      expect(document.activeElement).toBe(destination);
    }
  });

  it.each(["macos", "windows"] as const)("defaults to 390 × 540 and resets within the viewport cap on %s", async targetPlatform => {
    platform = targetPlatform;
    await act(async () => root.unmount());
    window.localStorage.removeItem(sizeKey);
    viewportHeight = 800; root = createRoot(container); await render(); await expand();
    expect([widget().style.width, widget().style.height]).toEqual(["390px", "540px"]);
    expect(widget().style.maxHeight).toBe("672px");
    expect(container.querySelector(".plugin-canvas-overlay-transcript")).toBeNull();
    await act(async () => transcriptSource.set([{ role: "assistant", text: "Reply" }]));
    expect(container.querySelector('[role="log"]')!.compareDocumentPosition(container.querySelector("textarea")!)
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const grip = container.querySelector('.plugin-canvas-overlay-resize[data-edge="top"]')!;
    await act(async () => { pointer(grip, "pointerdown", 300, 236); pointer(grip, "pointermove", 300, 2000); pointer(grip, "pointerup", 300, 2000); });
    expect(widget().style.height).toBe("320px");
    await act(async () => container.querySelector(".plugin-canvas-overlay-header")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(widget().style.height).toBe("540px");
  });

  it("resumes following replies after the reader submits their own prompt", async () => {
    await expand();
    await act(async () => transcriptSource.set([{ role: "assistant", text: "Previous" }]));
    const log = container.querySelector<HTMLElement>(".plugin-canvas-overlay-conversation")!;
    expect(log.contains(container.querySelector('[role="log"]'))).toBe(true);
    let scrollHeight = 200;
    Object.defineProperties(log, { scrollHeight: { get: () => scrollHeight }, clientHeight: { value: 48 } });
    await act(async () => { log.scrollTop = 20; log.dispatchEvent(new Event("scroll")); });
    await act(async () => enterText("Next question"));
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-report-action-primary")!.click());
    expect(log.scrollTop).toBe(200);
    scrollHeight = 350;
    await act(async () => transcriptSource.set([{ role: "assistant", text: "Newest reply" }]));
    expect(log.scrollTop).toBe(350);
    await act(async () => { log.scrollTop = 20; log.dispatchEvent(new Event("scroll")); });
    await act(async () => transcriptSource.set([{ role: "assistant", text: "Streaming further" }]));
    expect(log.scrollTop).toBe(20);
  });

  it("renders safe inline Markdown in transcript and content without making HTML or URLs executable", async () => {
    await expand();
    const text = '**Bold** *italic* `code` [source](https://example.org/page) <img src=x onerror=alert(1)> [bad](javascript:alert)';
    await act(async () => transcriptSource.set([{ role: "assistant", text }]));
    await act(async () => { await contentRuntime.host.createCommandContext("widget").overlays!.setContent({ overlayId: overlay.id, sections: [{ kind: "text", body: text }] }); });
    for (const selector of ['[role="log"]', '.plugin-canvas-overlay-content']) {
      const element = container.querySelector(selector)!;
      expect([...element.querySelectorAll("strong")].some(node => node.textContent === "Bold")).toBe(true);
      expect(element.querySelector("em")?.textContent).toBe("italic");
      expect(element.querySelector("code")?.textContent).toBe("code");
      expect(element.textContent).toContain("source (https://example.org/page)");
      expect(element.textContent).toContain("<img src=x onerror=alert(1)>");
      expect(element.querySelector("img,script,a")).toBeNull();
    }
  });

  it("keeps the first plugin actions outside scrolling content even when preceded by a long explanation", async () => {
    await expand();
    await act(async () => { await contentRuntime.host.createCommandContext("widget").overlays!.setContent({ overlayId: overlay.id, sections: [
      { kind: "text", body: "Long setup explanation. ".repeat(150) },
      { kind: "actions", id: "primary", buttons: [{ id: "install", label: "Install", commandId: overlay.commandId }] },
      { kind: "actions", id: "secondary", buttons: [{ id: "help", label: "Help", commandId: overlay.commandId }] }
    ] }); });
    const scroll = container.querySelector<HTMLElement>(".plugin-canvas-overlay-content")!;
    const pinned = container.querySelector<HTMLElement>(".plugin-canvas-overlay-primary-actions")!;
    expect(pinned?.textContent).toContain("Install");
    expect(scroll.contains(pinned)).toBe(false);
    expect(scroll.textContent).toContain("Help");
    expect(scroll.textContent).not.toContain("Install");
    await act(async () => pinned.querySelector("button")!.click());
    expect(action).toHaveBeenCalledWith({ sectionId: "primary", control: "button", controlId: "install" });
  });

  it("dispatches exactly one prompt for Enter, concurrent send, and key repeat, and refuses empty sends", async () => {
    await expand(); await act(async () => enterText("Draw benzene"));
    const textarea = container.querySelector("textarea")!;
    const send = container.querySelector<HTMLButtonElement>(".plugin-report-action-primary")!;
    let finish!: (result: { ok: true }) => void;
    action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { textarea.dispatchEvent(enter); send.click(); textarea.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(enter.defaultPrevented).toBe(true);
    expect(action).toHaveBeenCalledOnce();
    await act(async () => finish({ ok: true }));
    await act(async () => enterText("Next request"));
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true })));
    expect(action).toHaveBeenCalledOnce();
    expect(textarea.value).toBe("Next request");
    await act(async () => enterText(""));
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(action).toHaveBeenCalledOnce();
    await act(async () => enterText("   "));
    await act(async () => send.click());
    expect(action).toHaveBeenCalledOnce();
  });

  it.each(["macos", "windows"] as const)("opens without focus by default and focuses only on request on %s", async targetPlatform => {
    platform = targetPlatform; await render();
    await act(async () => { await contentRuntime.invokeCommand(overlay.commandId); });
    expect(widget().dataset.expanded).toBe("true");
    expect(document.activeElement).toBe(drawing);
    const focus = () => contentRuntime.invokeCommand(overlay.commandId, { input: {
      source: "overlay", overlayId: overlay.id, sectionId: "message", control: "prompt", text: "focus"
    } });
    await act(async () => { await focus(); });
    expect(document.activeElement).toBe(container.querySelector("textarea"));
    gestureActive = true; await render(); drawing.focus();
    await act(async () => { await focus(); });
    expect(document.activeElement).toBe(drawing);
    gestureActive = false; await render();
    expect(document.activeElement).toBe(container.querySelector("textarea"));
    drawing.focus();
    await act(async () => { await focus(); });
    expect(document.activeElement).toBe(container.querySelector("textarea"));
    await act(async () => container.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(widget().dataset.expanded).toBe("false");
    await render(); // A retained request must not reopen a user-collapsed overlay.
    expect(widget().dataset.expanded).toBe("false");
    await act(async () => { await focus(); });
    expect(document.activeElement).toBe(container.querySelector("textarea"));
  });

  it("renders report content after the transcript in the conversation, without resizing, and keeps the draft", async () => {
    viewportHeight = 800;
    await act(async () => root.unmount());
    window.localStorage.setItem(sizeKey, savedSize(400, 500));
    root = createRoot(container); await render();
    await expand();
    await act(async () => enterText("Draft"));
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    await act(async () => { await api.setContent({ overlayId: overlay.id, sections: [
      { kind: "text", body: "Choose an AI" }, { kind: "keyValue", rows: [{ label: "Status", value: "Ready" }] },
      { kind: "actions", id: "setup", buttons: [{ id: "install", label: "Install", commandId: overlay.commandId }] },
      { kind: "image", alt: "Preview", dataUri: "data:image/png;base64,YQ==" }
    ] }); });
    const content = container.querySelector<HTMLElement>(".plugin-canvas-overlay-content")!;
    expect(content.querySelector(".plugin-report")?.textContent).toContain("Choose an AI");
    expect(content.querySelector("img")?.alt).toBe("Preview");
    await act(async () => transcriptSource.set([{ role: "assistant", text: "Reply" }]));
    expect(content.previousElementSibling?.getAttribute("role")).toBe("log");
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().style.height).toBe("500px");
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(400, 500));
    expect(document.activeElement).toBe(container.querySelector("textarea"));
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-primary-actions button")!.click());
    expect(action).toHaveBeenCalledWith({ sectionId: "setup", control: "button", controlId: "install" });
    await act(async () => { await api.setContent({ overlayId: overlay.id, sections: [] }); });
    expect(widget().style.height).toBe("500px");
    expect(container.querySelector(".plugin-canvas-overlay-content")).toBeNull();
    expect(container.querySelector("textarea")!.value).toBe("Draft");
  });

  it.each(["macos", "windows"] as const)("shrinks to 320, grows upward, clamps and remembers height on %s", async targetPlatform => {
    platform = targetPlatform; viewportHeight = 900; await render(); await expand();
    expect(widget().style.height).toBe("540px");
    expect(container.querySelector("textarea")!.rows).toBe(2);
    const handle = container.querySelector('.plugin-canvas-overlay-resize[data-edge="top"]')!;
    const bottom = Number.parseFloat(widget().style.top) + 540;
    await act(async () => { pointer(handle, "pointerdown", 300, 336); pointer(handle, "pointermove", 300, 436); });
    expect(widget().style.height).toBe("440px");
    expect(Number.parseFloat(widget().style.top) + 440).toBe(bottom);
    await act(async () => pointer(handle, "pointermove", 300, 2000));
    expect(widget().style.height).toBe("320px");
    await act(async () => pointer(handle, "pointermove", 300, -1000));
    expect(widget().style.top).toBe("104px"); expect(widget().style.height).toBe("772px");
    await act(async () => pointer(handle, "pointerup", 300, -1000));
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(390, 772));
    await act(async () => container.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await expand(); expect(widget().style.height).toBe("772px");
    await act(async () => root.unmount()); root = createRoot(container); await render(); await expand();
    expect(widget().style.height).toBe("772px");
    await act(async () => root.unmount()); root = createRoot(container); await render("second-window"); await expand();
    expect(widget().style.height).toBe("540px");
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(390, 772));
    await act(async () => root.unmount()); root = createRoot(container); await render(); await expand();
    viewportHeight = 300;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().style.maxHeight).toBe("172px"); expect(widget().style.top).toBe("104px");
    expect(widget().getBoundingClientRect().height).toBe(172);
    viewportHeight = 900;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().getBoundingClientRect().height).toBe(772);
  });

  it("renders roles and errors, follows only a reader at the bottom, and keeps focus and drafts", async () => {
    await expand(); await act(async () => enterText("Reply"));
    expect(container.querySelector(".plugin-canvas-overlay-transcript")).toBeNull();
    await act(async () => transcriptSource.set([{ role: "user", text: "Question" }]));
    const textarea = container.querySelector("textarea")!;
    const log = container.querySelector<HTMLElement>(".plugin-canvas-overlay-conversation")!;
    let scrollHeight = 200;
    Object.defineProperties(log, { scrollHeight: { get: () => scrollHeight }, clientHeight: { value: 48 } });
    await act(async () => transcriptSource.set([
      { role: "user", text: "Question" }, { role: "tool", text: "Working" },
      { role: "notice", text: "Notice" }, { role: "assistant", text: "Latest reply" }, { role: "error", text: "Failed" }
    ]));
    expect(log.scrollTop).toBe(200);
    expect(log.textContent).toContain("Latest reply");
    expect(log.querySelector('[data-role="error"]')?.classList.contains("plugin-canvas-overlay-entry")).toBe(true);
    expect([...log.querySelectorAll("[data-role] > strong")].map(label => label.textContent))
      .toEqual(["You: ", "Step: ", "Note: ", "Assistant: ", "Problem: "]);
    expect(log.querySelectorAll('[data-role="tool"] svg')).toHaveLength(1);
    expect(log.querySelector('[data-role="user"] strong')?.classList.contains("visually-hidden")).toBe(true);
    expect(document.activeElement).toBe(textarea); expect(textarea.value).toBe("Reply");
    await act(async () => { log.scrollTop = 20; log.dispatchEvent(new Event("scroll")); });
    scrollHeight = 300;
    await act(async () => transcriptSource.set([{ role: "assistant", text: "More" }]));
    expect(log.scrollTop).toBe(20);
    await act(async () => { log.scrollTop = 252; log.dispatchEvent(new Event("scroll")); });
    scrollHeight = 400;
    await act(async () => transcriptSource.set([{ role: "assistant", text: "Newest" }]));
    expect(log.scrollTop).toBe(400);
    await act(async () => transcriptSource.set([]));
    expect(container.querySelector(".plugin-canvas-overlay-transcript")).toBeNull();
    expect(transcriptSource.subscriberCount).toBe(1);
    await act(async () => root.unmount()); expect(transcriptSource.subscriberCount).toBe(0);
    root = createRoot(container); await render("second-window"); await expand();
    expect(widget().style.height).toBe("272px");
  });

  it("starts collapsed at the declared corner, expands on click, and Esc restores drawing focus and preserves the draft", async () => {
    expect(document.activeElement).toBe(drawing);
    // The 16 px scrollbar, 24 px status strip, and measured rulers are outside the drawing area.
    expect(widget().style.left).toBe("536px"); expect(widget().style.top).toBe("328px");
    expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("Assistant");
    expect(widget().dataset.expanded).toBe("false"); await expand();
    const textarea = container.querySelector("textarea")!;
    expect(document.activeElement).toBe(textarea); expect(widget().dataset.expanded).toBe("true");
    await act(async () => enterText("Keep this"));
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(widget().dataset.expanded).toBe("false"); expect(document.activeElement).toBe(drawing);
    await expand(); expect(textarea.value).toBe("Keep this");
  });

  it("keeps composition focus on Escape until compositionend, including across a render", async () => {
    await expand();
    const textarea = container.querySelector("textarea")!;
    await act(async () => {
      textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      enterText("あ", true);
    });
    await render();
    // A conversion Escape stays with the IME; a later non-composing Escape escapes.
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true, keyCode: 229 })));
    expect(widget().dataset.expanded).toBe("true");
    expect(document.activeElement).toBe(textarea);
    expect(textarea.value).toBe("あ");
    await act(async () => textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "あ" })));
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(widget().dataset.expanded).toBe("false");
    expect(document.activeElement).toBe(drawing);
  });

  // Composition handling is shared across platforms. MainWindow's integration suite
  // supplies shortcutPlatform for both platforms; the reload-chord test covers its branch here.
  describe("composition guard", () => {
    it.each(["Enter", " ", "Escape", "Process", "F5"])("leaves composing %s keydowns and keyups uncancelled and propagating", async key => {
      await expand();
      const textarea = container.querySelector("textarea")!;
      await act(async () => {
        enterText("あ");
        textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      });
      for (const flags of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) {
        for (const type of ["keydown", "keyup"]) {
          const event = new KeyboardEvent(type, { key, ...flags, bubbles: true, cancelable: true });
          const prevent = vi.spyOn(event, "preventDefault");
          const stop = vi.spyOn(event, "stopPropagation");
          const stopImmediate = vi.spyOn(event, "stopImmediatePropagation");
          const reached = vi.fn((observed: Event) => {
            expect(observed).toBe(event);
            expect(observed.defaultPrevented).toBe(false);
            expect(observed.cancelBubble).toBe(false);
          });
          textarea.addEventListener(type, reached);
          document.addEventListener(type, reached);
          window.addEventListener(type, reached);
          // A second listener at the same node also proves stopImmediatePropagation is absent.
          const last = vi.fn();
          window.addEventListener(type, last);
          try {
            await act(async () => { expect(textarea.dispatchEvent(event)).toBe(true); });
            expect(reached).toHaveBeenCalledTimes(3);
            expect(last).toHaveBeenCalledOnce();
            expect(prevent).not.toHaveBeenCalled();
            expect(stop).not.toHaveBeenCalled();
            expect(stopImmediate).not.toHaveBeenCalled();
            expect(event.defaultPrevented).toBe(false);
          } finally {
            textarea.removeEventListener(type, reached);
            document.removeEventListener(type, reached);
            window.removeEventListener(type, reached);
            window.removeEventListener(type, last);
          }
          expect(widget().dataset.composing).toBe("true");
          expect(widget().dataset.expanded).toBe("true");
          expect(document.activeElement).toBe(textarea);
          expect(action).not.toHaveBeenCalled();
        }
      }
      await act(async () => textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "あ" })));
      await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
      expect(action).toHaveBeenCalledExactlyOnceWith({ sectionId: overlay.prompt.id, control: "prompt", text: "あ", selected: "codex" });
    });

    it("passively releases an orphan on plain Escape and collapses without consuming either Escape", async () => {
      await expand();
      const textarea = container.querySelector("textarea")!;
      await act(async () => textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
      const reached = vi.fn();
      window.addEventListener("keydown", reached);
      try {
        const imeEscape = new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, isComposing: true, bubbles: true, cancelable: true });
        await act(async () => textarea.dispatchEvent(imeEscape));
        expect(widget().dataset.expanded).toBe("true");
        expect(widget().dataset.composing).toBe("true");
        const escape = new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true, cancelable: true });
        // No compositionend: the ordinary key passively releases the orphan before collapse.
        await act(async () => textarea.dispatchEvent(escape));
        expect(reached.mock.calls.map(([event]) => event)).toEqual([imeEscape, escape]);
        expect(imeEscape.defaultPrevented).toBe(false);
        expect(escape.defaultPrevented).toBe(false);
        expect(widget().dataset.composing).toBeUndefined();
        expect(widget().dataset.expanded).toBe("false");
        expect(document.activeElement).toBe(drawing);
        expect(action).not.toHaveBeenCalled();
      } finally { window.removeEventListener("keydown", reached); }
    });

    it.each([
      { order: "before end", isComposing: true }, { order: "after end", isComposing: true },
      { order: "before end", isComposing: false }, { order: "after end", isComposing: false },
      { order: "after input", isComposing: true }, { order: "after input", isComposing: false }
    ])("clears a WebKit commit immediately (229 $order, isComposing=$isComposing)", async ({ order, isComposing }) => {
      await expand();
      const textarea = container.querySelector("textarea")!;
      viewport.setAttribute("tabindex", "-1");
      await act(async () => {
        textarea.focus();
        textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        const commitKey = () => textarea.dispatchEvent(new KeyboardEvent("keydown", {
          bubbles: true, cancelable: true, key: "Enter", keyCode: 229, isComposing
        }));
        if (order === "before end") commitKey();
        textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "あ" }));
        if (order === "after end") commitKey();
        textarea.dispatchEvent(new InputEvent("input", { bubbles: true, data: "あ", inputType: "insertText" }));
        if (order === "after input") commitKey();
        textarea.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter", keyCode: 13 }));
      });
      expect(widget().dataset.composing).toBeUndefined();
      expect(viewport.getAttribute("tabindex")).toBe("-1");
      expect(document.activeElement).toBe(textarea);
      expect(action).not.toHaveBeenCalled();
    });

    it.each(["compositionstart", "compositionupdate", "input.isComposing", "keydown.isComposing"])("protects a new %s after commit, keeping a focused candidate window guarded", async signal => {
      await expand();
      const textarea = container.querySelector("textarea")!;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      try {
        await act(async () => {
          textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "あ" }));
        });
        // Only explicit composition events may re-arm inside the trailing grace window.
        if (signal.endsWith(".isComposing")) await act(async () => vi.advanceTimersByTime(251));
        await act(async () => {
          if (signal === "input.isComposing") textarea.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
          else if (signal === "keydown.isComposing") textarea.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Process", isComposing: true }));
          else textarea.dispatchEvent(new CompositionEvent(signal, { bubbles: true, data: "い" }));
        });
        expect(widget().dataset.composing).toBe("true");
        await act(async () => vi.advanceTimersByTime(12000));
        expect(document.activeElement).toBe(textarea);
        expect(widget().dataset.composing).toBe("true");
        await act(async () => textarea.blur());
        expect(widget().dataset.composing).toBeUndefined();
        expect(action).not.toHaveBeenCalled();
      } finally { vi.useRealTimers(); }
    });

    it.each(["input", "keydown"])("ignores trailing composing %s during a monotonic grace window", async signal => {
      await expand();
      const textarea = container.querySelector("textarea")!;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
      const trailing = () => textarea.dispatchEvent(signal === "input"
        ? new InputEvent("input", { bubbles: true, isComposing: true })
        : new KeyboardEvent("keydown", { bubbles: true, key: "Process", isComposing: true }));
      try {
        await act(async () => {
          textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
          // A wall-clock jump must not shorten the grace window.
          vi.setSystemTime(Date.now() + 60000);
          trailing();
        });
        expect(widget().dataset.composing).toBeUndefined();
        await act(async () => { vi.advanceTimersByTime(249); trailing(); });
        expect(widget().dataset.composing).toBeUndefined();
        await act(async () => { vi.advanceTimersByTime(2); trailing(); });
        expect(widget().dataset.composing).toBe("true");
      } finally { vi.useRealTimers(); }
    });

    it("never arms on keyCode 229 alone, including after commit grace", async () => {
      await expand();
      const textarea = container.querySelector("textarea")!;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      try {
        const modeKey = () => textarea.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Process", keyCode: 229 }));
        await act(async () => modeKey());
        expect(widget().dataset.composing).toBeUndefined();
        await act(async () => {
          textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
          vi.advanceTimersByTime(251);
          modeKey();
        });
        expect(widget().dataset.composing).toBeUndefined();
      } finally { vi.useRealTimers(); }
    });

    it.each(["prompt blur", "compositionend", "compositioncancel", "normal keydown", "normal input", "Escape"])("clears a focused orphan on %s without submitting the draft", async terminal => {
      await expand();
      const textarea = container.querySelector("textarea")!;
      viewport.setAttribute("tabindex", "-1");
      await act(async () => enterText("Keep draft"));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      try {
        for (const signal of ["compositionstart", "input", "keydown"]) {
          await act(async () => vi.advanceTimersByTime(251));
          await act(async () => {
            if (signal === "compositionstart") textarea.dispatchEvent(new CompositionEvent(signal, { bubbles: true }));
            else if (signal === "input") textarea.dispatchEvent(new InputEvent(signal, { bubbles: true, isComposing: true }));
            else textarea.dispatchEvent(new KeyboardEvent(signal, { bubbles: true, key: "Process", isComposing: true }));
            vi.advanceTimersByTime(12000);
          });
          expect(widget().dataset.composing).toBe("true");
          expect(viewport.hasAttribute("tabindex")).toBe(false);
          await act(async () => {
            if (terminal === "prompt blur") container.querySelector("select")!.focus();
            else if (terminal === "normal input") textarea.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: false }));
            else if (terminal === "normal keydown" || terminal === "Escape") textarea.dispatchEvent(new KeyboardEvent("keydown", {
              bubbles: true, key: terminal === "Escape" ? "Escape" : "b", isComposing: false, keyCode: 0
            }));
            else textarea.dispatchEvent(new CompositionEvent(terminal, { bubbles: true }));
          });
          expect(widget().dataset.composing).toBeUndefined();
          expect(viewport.getAttribute("tabindex")).toBe("-1");
          expect(textarea.value).toBe("Keep draft");
          expect(action).not.toHaveBeenCalled();
          await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
          expect(widget().dataset.expanded).toBe("false");
          expect(document.activeElement).toBe(drawing);
          await expand();
        }
      } finally { vi.useRealTimers(); }
    });

    it("expires an unfocused orphan when blur was lost", async () => {
      await expand();
      const textarea = container.querySelector("textarea")!;
      viewport.setAttribute("tabindex", "-1");
      vi.useFakeTimers();
      try {
        await act(async () => textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
        const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
        try { await act(async () => vi.advanceTimersByTime(10000)); }
        finally { active.mockRestore(); }
        expect(widget().dataset.composing).toBeUndefined();
        expect(viewport.getAttribute("tabindex")).toBe("-1");
        expect(action).not.toHaveBeenCalled();
      } finally { vi.useRealTimers(); }
    });

    it.each([null, "-1", "0"])("restores the canvas tabindex %s on unmount, including after a render", async tabIndex => {
      if (tabIndex !== null) viewport.setAttribute("tabindex", tabIndex);
      await expand();
      const textarea = container.querySelector("textarea")!;
      await act(async () => textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
      await render();
      expect(viewport.hasAttribute("tabindex")).toBe(false);
      await act(async () => root.unmount());
      expect(viewport.getAttribute("tabindex")).toBe(tabIndex);
      root = createRoot(container);
      await render();
    });
  });

  it("moves from the header without resizing, remembers the position, and restores it on remount", async () => {
    await expand(); const header = container.querySelector(".plugin-canvas-overlay-header")!;
    expect([widget().style.left, widget().style.top]).toEqual(["194px", "104px"]);
    await act(async () => { pointer(header, "pointerdown", 310, 120); pointer(header, "pointermove", 312, 121); });
    expect(window.localStorage.getItem(expandedKey)).toBeNull(); // Below the drag threshold.
    await act(async () => pointer(header, "pointermove", -1000, -1000));
    expect([widget().style.left, widget().style.top]).toEqual(["32px", "104px"]);
    await act(async () => pointer(header, "pointermove", 210, 120));
    expect([widget().style.left, widget().style.top, widget().style.height]).toEqual(["94px", "104px", "272px"]);
    await act(async () => pointer(header, "pointerup", 210, 120));
    expect(JSON.parse(window.localStorage.getItem(expandedKey)!)).toEqual({ version: 1, userPlaced: true, x: 94, y: 104, bottom: 0, height: 272 });
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(390, 540));
    await act(async () => root.unmount()); root = createRoot(container); await render();
    expect(widget().style.left).toBe("536px"); expect(widget().style.top).toBe("328px");
    await expand();
    expect(widget().style.left).toBe("94px"); expect(widget().style.top).toBe("104px");
  });

  it("re-clamps a remembered position on load and when the visible drawing area resizes", async () => {
    await act(async () => root.unmount());
    const saved = JSON.stringify({ version: 1, userPlaced: true, x: 900, y: 900 });
    window.localStorage.setItem(collapsedKey, saved);
    root = createRoot(container); await render();
    expect(widget().style.left).toBe("548px"); expect(widget().style.top).toBe("340px");
    viewportWidth = 500; viewportHeight = 300;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().style.left).toBe("448px"); expect(widget().style.top).toBe("240px");
    expect(window.localStorage.getItem(collapsedKey)).toBe(saved);
    viewportWidth = 1200; viewportHeight = 1100;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().style.left).toBe("900px"); expect(widget().style.top).toBe("900px");
  });

  it.each(["macos", "windows"] as const)("clips to a 405px window without replacing remembered height on %s", async targetPlatform => {
    platform = targetPlatform;
    await act(async () => root.unmount());
    viewportHeight = 900;
    window.localStorage.setItem(sizeKey, savedSize(390, 600));
    root = createRoot(container); await render(); await expand();
    expect(widget().style.height).toBe("600px");
    await act(async () => enterText("Still reachable"));
    const textarea = container.querySelector("textarea")!;
    await act(async () => { window.innerHeight = 405; window.dispatchEvent(new Event("resize")); });
    expect(widget().style.height).toBe("301px");
    expect(Number.parseFloat(widget().style.top) + Number.parseFloat(widget().style.height)).toBeLessThanOrEqual(405);
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(390, 600));
    expect(document.activeElement).toBe(textarea);
    expect(textarea.value).toBe("Still reachable");
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Collapse Assistant"]')!.click());
    expect(Number.parseFloat(widget().style.top) + 36).toBeLessThanOrEqual(405);
    await expand();
    await act(async () => { window.innerHeight = 1200; window.dispatchEvent(new Event("resize")); });
    expect(widget().style.height).toBe("600px");
  });

  it("fits on canvas ResizeObserver notifications without a window resize and restores height on grow", async () => {
    await act(async () => root.unmount());
    const observers = new Set<{ callback: () => void; targets: Set<Element> }>();
    vi.stubGlobal("ResizeObserver", class {
      targets = new Set<Element>();
      constructor(readonly callback: () => void) { observers.add(this); }
      observe(target: Element) { this.targets.add(target); }
      disconnect() { observers.delete(this); }
    });
    viewportHeight = 900;
    window.localStorage.setItem(sizeKey, savedSize(390, 600));
    root = createRoot(container); await render(); await expand();
    const notifyCanvas = () => { for (const observer of [...observers]) if (observer.targets.has(viewport)) observer.callback(); };
    await act(async () => { viewportHeight = 350; notifyCanvas(); });
    expect(widget().style.height).toBe("222px");
    expect(Number.parseFloat(widget().style.top) + 222).toBeLessThanOrEqual(326);
    expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(390, 600));
    await act(async () => { viewportHeight = 900; notifyCanvas(); });
    expect(widget().style.height).toBe("600px");
  });

  it("reuses fit subscriptions through resize moves and reads the latest height", async () => {
    await act(async () => root.unmount());
    const callbacks: (() => void)[] = [];
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { callbacks.push(callback); }
      observe() {}
      unobserve() {}
      disconnect = disconnect;
    });
    const matchMedia = vi.fn(() => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal("matchMedia", matchMedia);
    viewportHeight = 900;
    root = createRoot(container); await render(); await expand();
    const count = callbacks.length;
    const queries = matchMedia.mock.calls.length;
    const disconnections = disconnect.mock.calls.length;
    const grip = container.querySelector(".plugin-canvas-overlay-resize")!;
    await act(async () => pointer(grip, "pointerdown", 300, 500));
    for (const y of [450, 400, 350]) await act(async () => pointer(grip, "pointermove", 300, y));
    await act(async () => pointer(grip, "pointerup", 300, 350));
    expect(callbacks).toHaveLength(count);
    expect(matchMedia).toHaveBeenCalledTimes(queries);
    expect(disconnect).toHaveBeenCalledTimes(disconnections);
    expect(widget().style.height).toBe("690px");
    await act(async () => { viewportHeight = 350; callbacks.forEach(callback => callback()); });
    expect(widget().style.height).toBe("222px");
    await act(async () => { viewportHeight = 900; callbacks.forEach(callback => callback()); });
    expect(widget().style.height).toBe("690px");
  });

  it("fits on DPR changes, re-arms the resolution query, and removes its listener on teardown", async () => {
    await act(async () => root.unmount());
    const queries: { query: string; listeners: Set<() => void> }[] = [];
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("matchMedia", (query: string) => {
      const listeners = new Set<() => void>(); queries.push({ query, listeners });
      return { addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener) };
    });
    viewportHeight = 900;
    window.localStorage.setItem(sizeKey, savedSize(390, 600));
    root = createRoot(container); await render(); await expand();
    const previous = queries.at(-1)!;
    expect(previous.query).toBe("(resolution: 1dppx)");
    await act(async () => {
      vi.stubGlobal("devicePixelRatio", 1.5); viewportHeight = 350;
      [...previous.listeners].forEach(listener => listener());
    });
    expect(widget().style.height).toBe("222px");
    expect(previous.listeners.size).toBe(0);
    expect(queries.at(-1)!.query).toBe("(resolution: 1.5dppx)");
    await act(async () => { viewportHeight = 900; [...queries.at(-1)!.listeners].forEach(listener => listener()); });
    expect(widget().style.height).toBe("600px");
    await act(async () => root.unmount());
    expect(queries.every(query => query.listeners.size === 0)).toBe(true);
    root = createRoot(container); await render();
  });

  it.each(["window", "viewport", "DPR"])("restores both docked modes after shrink/grow via %s without saving the clamps", async source => {
    await act(async () => root.unmount());
    const observers: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { observers.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const resolutions = new Set<() => void>();
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: (_: string, callback: () => void) => resolutions.add(callback),
      removeEventListener: (_: string, callback: () => void) => resolutions.delete(callback)
    }));
    const notify = () => {
      if (source === "window") window.dispatchEvent(new Event("resize"));
      else if (source === "viewport") observers.forEach(callback => callback());
      else [...resolutions].forEach(callback => callback());
    };
    viewportWidth = 1000; viewportHeight = 900;
    root = createRoot(container); await render();
    const iconPosition = [widget().style.left, widget().style.top];
    await expand();
    const boxPosition = [widget().style.left, widget().style.top];
    const writes = vi.spyOn(window.localStorage, "setItem");
    await act(async () => {
      if (source === "window") { window.innerWidth = 230; window.innerHeight = 305; }
      else { viewportWidth = 230; viewportHeight = 305; }
      notify();
    });
    expect(Number.parseFloat(widget().style.left)).toBeGreaterThanOrEqual(32);
    expect(Number.parseFloat(widget().style.top)).toBeGreaterThanOrEqual(104);
    expect(Number.parseFloat(widget().style.top) + Number.parseFloat(widget().style.height)).toBeLessThanOrEqual(305);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Collapse Assistant"]')!.click());
    expect(Number.parseFloat(widget().style.left) + 36).toBeLessThanOrEqual(230);
    expect(Number.parseFloat(widget().style.top) + 36).toBeLessThanOrEqual(305);
    await act(async () => {
      window.innerWidth = 1600; window.innerHeight = 1200; viewportWidth = 1000; viewportHeight = 900; notify();
    });
    expect([widget().style.left, widget().style.top]).toEqual(iconPosition);
    await expand();
    expect([widget().style.left, widget().style.top]).toEqual(boxPosition);
    expect(writes.mock.calls.filter(([key]) => key === collapsedKey || key === expandedKey)).toEqual([]);
    expect(window.localStorage.getItem(collapsedKey)).toBeNull();
    expect(window.localStorage.getItem(expandedKey)).toBeNull();
  });

  it("remembers a drag made while small, follows its nearest edges on grow, and keeps them through a size reset", async () => {
    viewportWidth = 1000; viewportHeight = 900;
    await act(async () => window.dispatchEvent(new Event("resize")));
    viewportWidth = 500; viewportHeight = 350;
    await act(async () => window.dispatchEvent(new Event("resize")));
    const icon = container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!;
    await act(async () => {
      pointer(icon, "pointerdown", 450, 290); pointer(icon, "pointermove", 410, 270); pointer(icon, "pointerup", 410, 270);
    });
    expect(widget().style.left).toBe("396px"); expect(widget().style.top).toBe("258px");
    const savedIcon = window.localStorage.getItem(collapsedKey);
    const savedBox = window.localStorage.getItem(expandedKey);
    expect(JSON.parse(savedIcon!)).toEqual({ version: 1, userPlaced: true, x: 396, y: 258, right: 52, bottom: 32 });
    expect(JSON.parse(savedBox!)).toEqual({ version: 1, userPlaced: true, x: 94, y: 104, right: 0, bottom: 0, height: 222 });
    viewportWidth = 1000; viewportHeight = 900;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().style.left).toBe("896px"); expect(widget().style.top).toBe("808px");
    expect(window.localStorage.getItem(collapsedKey)).toBe(savedIcon);
    expect(window.localStorage.getItem(expandedKey)).toBe(savedBox);
    await act(async () => root.unmount()); root = createRoot(container); await render();
    expect(widget().style.left).toBe("896px"); expect(widget().style.top).toBe("808px");
    await expand();
    expect(widget().style.left).toBe("594px"); expect(widget().style.top).toBe("336px");
    const grip = container.querySelector('.plugin-canvas-overlay-resize[data-edge="top"]')!;
    await act(async () => {
      pointer(grip, "pointerdown", 700, 336); pointer(grip, "pointermove", 700, 436); pointer(grip, "pointerup", 700, 436);
    });
    expect(widget().style.height).toBe("440px");
    expect(JSON.parse(window.localStorage.getItem(expandedKey)!)).toEqual({ version: 1, userPlaced: true, x: 594, y: 436, right: 0, bottom: 0, height: 440 });
    const header = container.querySelector(".plugin-canvas-overlay-header")!;
    await act(async () => header.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    // The default size returns; the bottom-right corner it was anchored by stays put.
    expect(widget().style.height).toBe("540px");
    expect(widget().style.left).toBe("594px"); expect(widget().style.top).toBe("336px");
    expect(JSON.parse(window.localStorage.getItem(expandedKey)!)).toEqual({ version: 1, userPlaced: true, x: 594, y: 336, right: 0, bottom: 0, height: 540 });
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Collapse Assistant"]')!.click());
    expect(widget().style.left).toBe("896px"); expect(widget().style.top).toBe("808px");
    expect(JSON.parse(window.localStorage.getItem(collapsedKey)!)).toEqual(JSON.parse(savedIcon!));
    await act(async () => root.unmount()); root = createRoot(container); await render();
    expect(widget().style.left).toBe("896px"); expect(widget().style.top).toBe("808px");
  });

  it.each(["top-left", "top-right", "bottom-left", "bottom-right"] as const)("stacks two clickable launchers in plugin-id order at %s through shrink/grow and expansion", async defaultCorner => {
    const plugins = ["org.zebra", "org.alpha"].map(pluginId => ({ pluginId,
      overlay: { ...overlay, id: `${pluginId}.overlay`, title: pluginId, defaultCorner } }));
    const renderPlugins = async (items = plugins) => {
      await act(async () => root.render(<>{canvasOverlayDockSlots(items).map(({ pluginId, overlay, dockIndex, dockCount }) =>
        <PluginCanvasOverlay key={pluginId} overlay={overlay} dockIndex={dockIndex} dockCount={dockCount} viewportRef={viewportRef}
          overlayLayerRef={overlayLayerRef} statusRowRef={statusRowRef} gestureActive={false}
          onAction={action} onFocusDrawing={() => drawing.focus()} />)}</>));
    };
    expect(canvasOverlayDockSlots(plugins).map(({ pluginId, dockIndex }) => [pluginId, dockIndex]))
      .toEqual([["org.alpha", 0], ["org.zebra", 1]]);
    await renderPlugins();
    const positions = () => Array.from(container.querySelectorAll<HTMLElement>(".plugin-canvas-overlay"))
      .map(element => ({ x: Number.parseFloat(element.style.left), y: Number.parseFloat(element.style.top) }));
    const checkLaunchers = async () => {
      const [a, b] = positions();
      expect(Math.abs(a!.x - b!.x) >= 36 || Math.abs(a!.y - b!.y) >= 36).toBe(true);
      for (const point of [a!, b!]) {
        expect(point.x).toBeGreaterThanOrEqual(32); expect(point.y).toBeGreaterThanOrEqual(32);
        expect(point.x + 36).toBeLessThanOrEqual(viewportWidth - 16);
        expect(point.y + 36).toBeLessThanOrEqual(viewportHeight - 24);
      }
      for (const element of container.querySelectorAll<HTMLElement>(".plugin-canvas-overlay")) {
        await act(async () => element.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
        expect(element.dataset.expanded).toBe("true");
        await act(async () => element.querySelector<HTMLButtonElement>('[aria-label^="Collapse "]')!.click());
        expect(element.dataset.expanded).toBe("false");
      }
    };
    const docked = positions();
    await checkLaunchers();
    for (const [width, height] of [[260, 190], [120, 190], [120, 128], [90, 128]]) { // Tight gaps, then wrapped slots.
      viewportWidth = width!; viewportHeight = height!;
      await act(async () => window.dispatchEvent(new Event("resize")));
      await checkLaunchers();
    }
    viewportWidth = 600; viewportHeight = 400;
    await act(async () => window.dispatchEvent(new Event("resize")));
    await renderPlugins([...plugins].reverse());
    expect(positions()).toEqual(docked);
    await checkLaunchers();
    const [first, second] = container.querySelectorAll<HTMLElement>(".plugin-canvas-overlay");
    await act(async () => {
      const icon = first!.querySelector(".plugin-canvas-overlay-icon")!;
      pointer(icon, "pointerdown", 100, 100); pointer(icon, "pointermove", 180, 180); pointer(icon, "pointerup", 180, 180);
    });
    expect(window.localStorage.getItem("chemdraft:canvas-overlay:main:org.alpha.overlay:collapsed")).not.toBeNull();
    expect(window.localStorage.getItem("chemdraft:canvas-overlay:main:org.zebra.overlay:collapsed")).toBeNull();
    expect([Number.parseFloat(second!.style.left), Number.parseFloat(second!.style.top)]).toEqual([docked[1]!.x, docked[1]!.y]);
  });

  it.each(["not JSON", "null", "[]", '{"version":1,"userPlaced":false,"x":100,"y":200}',
    '{"version":1,"userPlaced":true,"x":"bad","y":200}', '{"version":1,"userPlaced":true,"x":100,"y":200,"bottom":"bad"}',
    '{"version":2,"userPlaced":true,"x":100,"y":200}', '{"version":1,"userPlaced":true,"x":1e400,"y":200}'])
    ("falls back to docked for malformed position storage: %s", async saved => {
      await act(async () => root.unmount());
      window.localStorage.setItem(collapsedKey, saved); window.localStorage.setItem(expandedKey, saved);
      root = createRoot(container); await render();
      expect(widget().style.left).toBe("536px"); expect(widget().style.top).toBe("328px");
      await expand(); expect(widget().style.left).toBe("194px"); expect(widget().style.top).toBe("104px");
      expect(window.localStorage.getItem(collapsedKey)).toBeNull(); expect(window.localStorage.getItem(expandedKey)).toBeNull();
    });

  it.each(["pointerup", "pointercancel", "lostpointercapture", "blur", "hover", "collapse", "hide"])("keeps grip capture across fast moves and ends resizing on %s", async ending => {
    viewportHeight = 900; await render(); await expand();
    const grip = container.querySelector<HTMLElement>(".plugin-canvas-overlay-resize")!;
    let captured = false;
    const setCapture = vi.fn(() => { captured = true; });
    const releaseCapture = vi.fn(() => { captured = false; });
    Object.assign(grip, { setPointerCapture: setCapture, hasPointerCapture: () => captured, releasePointerCapture: releaseCapture });
    await act(async () => pointer(grip, "pointerdown", 300, 500));
    expect(setCapture).toHaveBeenCalledWith(1);
    await act(async () => pointer(document, "pointermove", 1500, 300));
    expect(widget().style.height).toBe("740px");
    expect(container.querySelector(".plugin-canvas-overlay-resize")).toBe(grip);
    expect(captured).toBe(true);
    await act(async () => pointer(document, "pointermove", -1000, 350));
    expect(widget().style.height).toBe("690px");
    await act(async () => {
      if (ending === "blur") window.dispatchEvent(new Event("blur"));
      else if (ending === "hover") pointer(document, "pointermove", 1400, 100, 0);
      else if (ending === "collapse") container.querySelector<HTMLButtonElement>('[aria-label="Collapse Assistant"]')!.click();
      else if (ending === "hide") { gestureActive = true; await render(); }
      else if (ending === "lostpointercapture") { captured = false; pointer(grip, ending, 1400, 350); }
      else pointer(document, ending, 1400, 350);
    });
    expect(captured).toBe(false);
    const height = widget().style.height;
    await act(async () => pointer(grip, "pointermove", -1000, 150));
    expect(widget().style.height).toBe(height);
  });

  it.each(["macos", "windows"] as const)("cancels header/grip multi-click selection while preserving prompt and transcript selection on %s", async targetPlatform => {
    platform = targetPlatform; await render(); await expand();
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    const mouseDown = vi.fn();
    widget().addEventListener("mousedown", mouseDown);
    for (const selector of [".plugin-canvas-overlay-title", ".plugin-canvas-overlay-header button", ".plugin-canvas-overlay-resize"]) {
      const target = container.querySelector(selector)!;
      for (const detail of [2, 3]) {
        await act(async () => {
          const down = pointer(target, "pointerdown", 300, 150);
          // Header buttons keep their focus semantics; resize chrome cancels pointerdown.
          expect(down.defaultPrevented).toBe(!target.matches("button"));
          // No compatibility mousedown follows the cancelled pointerdown.
          const start = new Event("selectstart", { bubbles: true, cancelable: true });
          target.dispatchEvent(start);
          expect(start.defaultPrevented).toBe(true);
          // Model the browser default: only an uncancelled selectstart creates a range.
          if (!start.defaultPrevented) {
            const range = document.createRange(); range.selectNodeContents(widget()); selection.addRange(range);
          }
          pointer(target, "pointerup", 300, 150);
          target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail }));
        });
        expect(selection.toString()).toBe("");
      }
      // Backstop for engines that already extended selection across the overlay.
      const range = document.createRange(); range.selectNodeContents(widget()); selection.addRange(range);
      expect(selection.toString()).not.toBe("");
      await act(async () => target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })));
      expect(selection.rangeCount).toBe(0);
    }
    expect(mouseDown).not.toHaveBeenCalled();
    await act(async () => enterText("Select this prompt"));
    const textarea = container.querySelector("textarea")!;
    const down = new Event("selectstart", { bubbles: true, cancelable: true });
    textarea.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    textarea.focus(); textarea.setSelectionRange(0, 6);
    expect(document.activeElement).toBe(textarea);
    expect(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)).toBe("Select");
    await act(async () => transcriptSource.set([{ role: "assistant", text: "Selectable reply" }]));
    const reply = container.querySelector(".plugin-canvas-overlay-entry span")!;
    const replyDown = new Event("selectstart", { bubbles: true, cancelable: true });
    reply.dispatchEvent(replyDown);
    expect(replyDown.defaultPrevented).toBe(false);
    const range = document.createRange(); range.selectNodeContents(reply);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    await act(async () => reply.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })));
    expect(window.getSelection()!.toString()).toBe("Selectable reply");
    for (const selector of [".plugin-canvas-overlay-title", ".plugin-canvas-overlay-resize"]) {
      await act(async () => container.querySelector(selector)!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })));
      expect(window.getSelection()!.toString()).toBe("Selectable reply");
      expect(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)).toBe("Select");
      expect(document.activeElement).toBe(textarea);
    }
    window.getSelection()!.removeAllRanges();
  });

  it.each([storageKey, collapsedKey, expandedKey])("discards an old unmarked off-corner position at %s once and re-docks", async key => {
    await act(async () => root.unmount());
    window.localStorage.setItem(key, JSON.stringify({ x: 120, y: 180 }));
    root = createRoot(container); await render();
    expect(widget().style.left).toBe("536px"); expect(widget().style.top).toBe("328px");
    await expand(); expect(widget().style.left).toBe("194px"); expect(widget().style.top).toBe("104px");
    expect(window.localStorage.getItem(key)).toBeNull();
    await act(async () => root.unmount()); root = createRoot(container); await render(); await expand();
    expect(widget().style.left).toBe("194px"); expect(widget().style.top).toBe("104px");
  });

  it("keeps marked user placements per mode and scopes them to the window", async () => {
    await act(async () => root.unmount());
    const saved = JSON.stringify({ version: 1, userPlaced: true, x: 120, y: 140 });
    window.localStorage.setItem(collapsedKey, saved);
    window.localStorage.setItem(expandedKey, saved);
    root = createRoot(container); await render();
    expect(widget().style.left).toBe("120px"); expect(widget().style.top).toBe("140px");
    await expand(); expect(widget().style.left).toBe("120px"); expect(widget().style.top).toBe("104px");
    expect(window.localStorage.getItem(collapsedKey)).toBe(saved);
    expect(window.localStorage.getItem(expandedKey)).toBe(saved);
    await act(async () => root.unmount()); root = createRoot(container); await render("second-window");
    await expand(); expect(widget().style.left).toBe("194px"); expect(widget().style.top).toBe("104px");
    expect(window.localStorage.getItem(expandedKey)).toBe(saved);
  });

  it("drags the collapsed icon beyond a threshold, suppresses the drag click, and anchors expansion nearby", async () => {
    const icon = container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!;
    await act(async () => {
      pointer(icon, "pointerdown", 550, 340);
      pointer(icon, "pointermove", 250, 140);
      pointer(icon, "pointerup", 250, 140);
      icon.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    });
    expect(widget().dataset.expanded).toBe("false");
    expect(widget().style.left).toBe("236px"); expect(widget().style.top).toBe("128px");
    expect(JSON.parse(window.localStorage.getItem(collapsedKey)!)).toEqual({ version: 1, userPlaced: true, x: 236, y: 128 });
    await act(async () => {
      pointer(icon, "pointerdown", 250, 140); pointer(icon, "pointermove", 252, 141);
      pointer(icon, "pointerup", 252, 141); icon.click();
    });
    expect(widget().dataset.expanded).toBe("true");
    // The 390 px window fits beside the icon's place as far as the drawing area allows.
    expect(widget().style.left).toBe("194px"); expect(widget().style.top).toBe("104px");
    const header = container.querySelector(".plugin-canvas-overlay-header")!;
    await act(async () => { pointer(header, "pointerdown", 250, 140); pointer(header, "pointermove", 46, 44); pointer(header, "pointerup", 46, 44); });
    expect(JSON.parse(window.localStorage.getItem(expandedKey)!)).toEqual({ version: 1, userPlaced: true, x: 32, y: 104, bottom: 0, height: 272 });
    // Moving the window never moves the icon's own place.
    expect(JSON.parse(window.localStorage.getItem(collapsedKey)!)).toEqual({ version: 1, userPlaced: true, x: 236, y: 128 });
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Collapse Assistant"]')!.click());
    expect(widget().style.left).toBe("236px"); expect(widget().style.top).toBe("128px");
    await act(async () => root.unmount()); root = createRoot(container); await render();
    expect(widget().style.left).toBe("236px"); expect(widget().style.top).toBe("128px");
    await expand(); expect(widget().style.left).toBe("32px"); expect(widget().style.top).toBe("104px");
  });

  it("fits both docked modes on resize, including the hidden icon, without persisting a position", async () => {
    await expand();
    viewportWidth = 260; viewportHeight = 250;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(widget().style.maxWidth).toBe("212px");
    expect(widget().style.maxHeight).toBe("122px");
    expect(widget().style.left).toBe("32px"); expect(widget().style.top).toBe("104px");
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Collapse Assistant"]')!.click());
    expect(widget().style.left).toBe("196px"); expect(widget().style.top).toBe("178px");
    expect(window.localStorage.getItem(collapsedKey)).toBeNull();
    expect(window.localStorage.getItem(expandedKey)).toBeNull();
  });

  it("stops overlay pointer events but lets keyboard events propagate", async () => {
    const pointerSeen = vi.fn(); viewport.addEventListener("pointerdown", pointerSeen);
    const keySeen = vi.fn(); viewport.addEventListener("keydown", keySeen);
    await expand();
    await act(async () => pointer(container.querySelector("textarea")!, "pointerdown", 10, 10));
    await act(async () => container.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })));
    expect(pointerSeen).not.toHaveBeenCalled();
    expect(keySeen).toHaveBeenCalledOnce();
  });

  it("blocks webview reload chords while the prompt owns focus", async () => {
    platform = "windows"; await render(); await expand();
    for (const init of [{ key: "F5" }, { key: "r", ctrlKey: true }, { key: "r", ctrlKey: true, shiftKey: true }]) {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      await act(async () => container.querySelector("textarea")!.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
    }
    platform = "macos"; await render();
    const event = new KeyboardEvent("keydown", { key: "F5", bubbles: true, cancelable: true });
    await act(async () => container.querySelector("textarea")!.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
  });

  it("hides for a canvas gesture and shows the status without taking focus on updates", async () => {
    await expand(); drawing.focus(); gestureActive = true; await render(); expect(widget().hidden).toBe(true);
    gestureActive = false; status = "Drawing 3 structures…"; await render(); expect(widget().hidden).toBe(false);
    expect(container.querySelector("[role=status]")?.textContent).toBe(status); expect(document.activeElement).toBe(drawing);
  });

  it("re-renders status-source updates without a parent render", async () => {
    expect(container.querySelector("[role=status]")?.textContent).toBe("");
    await act(async () => statusSource.setStatus(overlay.id, "Drawing 3 structures…"));
    expect(container.querySelector("[role=status]")?.textContent).toBe("Drawing 3 structures…");
  });

  it("clears an old status when its plugin unregisters before an overlay id is reused", async () => {
    await act(async () => statusSource.setStatus(overlay.id, "Working…"));
    expect(container.querySelector("[role=status]")?.textContent).toBe("Working…");
    await act(async () => statusSource.unregister(overlay.id));
    expect(container.querySelector("[role=status]")?.textContent).toBe("");
  });

  it("unsubscribes from the status source when unmounted", async () => {
    expect(statusSource.subscriberCount).toBe(1);
    await act(async () => root.unmount());
    expect(statusSource.subscriberCount).toBe(0);
    root = createRoot(container);
    await render();
  });

  it("sends Enter with the choice, leaves Shift+Enter and IME alone, and keeps refused drafts", async () => {
    action.mockResolvedValueOnce({ ok: false, message: "Finish the pending confirmation." });
    await expand(); const textarea = container.querySelector("textarea")!;
    await act(async () => enterText("Draw aspirin"));
    for (const init of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...init })));
    }
    expect(action).not.toHaveBeenCalled();
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(action).toHaveBeenCalledWith({ sectionId: overlay.prompt.id, control: "prompt", text: "Draw aspirin", selected: "codex" });
    expect(textarea.value).toBe("Draw aspirin"); expect(textarea.disabled).toBe(false);
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Finish the pending confirmation.");
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(textarea.value).toBe("");
  });

  it("includes a changed choice in Send and catches action rejection inline", async () => {
    await expand(); const select = container.querySelector("select")!;
    await act(async () => { select.value = "claude"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(action).toHaveBeenLastCalledWith({ sectionId: overlay.prompt.id, control: "select", controlId: "provider", selected: "claude" });
    action.mockRejectedValueOnce(new Error("No host")); await act(async () => enterText("Try again"));
    await act(async () => container.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(action).toHaveBeenLastCalledWith({ sectionId: overlay.prompt.id, control: "prompt", text: "Try again", selected: "claude" });
    expect(container.querySelector("[role=alert]")?.textContent).toBe("The action could not be completed.");
    expect(container.querySelector("textarea")!.value).toBe("Try again");
  });

  it("only shows the panel link for a contributed panel and invokes its open path", async () => {
    await expand(); expect(container.querySelector(".plugin-canvas-overlay-panel")).toBeNull(); withPanel = true; panelTitle = "Assistant panel"; await render();
    expect(container.querySelector(".plugin-canvas-overlay-panel")?.textContent).toBe("Open Assistant panel");
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-panel")!.click());
    expect(openPanel).toHaveBeenCalledOnce();
    showPanelLink = false; await render();
    expect(container.querySelector(".plugin-canvas-overlay-panel")).toBeNull();
  });

  it("uses a generic panel label when no title is supplied", async () => {
    withPanel = true; await render(); await expand();
    expect(container.querySelector(".plugin-canvas-overlay-panel")?.textContent).toBe("Open panel");
  });

  describe("window geometry", () => {
    const frame = () => [widget().style.left, widget().style.top, widget().style.width, widget().style.height];
    const drag = async (selector: string, from: [number, number], ...moves: [number, number][]) => {
      const target = container.querySelector(selector)!;
      await act(async () => {
        pointer(target, "pointerdown", ...from);
        for (const move of moves) pointer(target, "pointermove", ...move);
        pointer(target, "pointerup", ...(moves.at(-1) ?? from));
      });
    };
    const edge = (name: string) => `.plugin-canvas-overlay-resize[data-edge="${name}"]`;
    beforeEach(() => { viewportWidth = 1000; viewportHeight = 900; });

    it("resizes from the left, right and top edges and both top corners, keeping the opposite edges, within the limits", async () => {
      await render(); await expand();
      expect(frame()).toEqual(["594px", "336px", "390px", "540px"]);
      await drag(".plugin-canvas-overlay-header", [700, 340], [206, 340]);
      expect(frame()).toEqual(["100px", "336px", "390px", "540px"]);
      const right = container.querySelector(edge("right"))!;
      await act(async () => { pointer(right, "pointerdown", 490, 600); pointer(right, "pointermove", 590, 600); });
      expect(frame()).toEqual(["100px", "336px", "490px", "540px"]);
      await act(async () => pointer(right, "pointermove", 2000, 600));
      expect(frame()).toEqual(["100px", "336px", "640px", "540px"]);
      await act(async () => { pointer(right, "pointermove", -2000, 600); pointer(right, "pointerup", -2000, 600); });
      expect(frame()).toEqual(["100px", "336px", "320px", "540px"]);
      // The left edge keeps the right edge (420 px) and stops at the drawing area.
      const left = container.querySelector(edge("left"))!;
      await act(async () => { pointer(left, "pointerdown", 100, 600); pointer(left, "pointermove", 0, 600); });
      expect(frame()).toEqual(["32px", "336px", "388px", "540px"]);
      await act(async () => { pointer(left, "pointermove", 150, 600); pointer(left, "pointerup", 150, 600); });
      expect(frame()).toEqual(["100px", "336px", "320px", "540px"]);
      // The top edge keeps the bottom edge (876 px) and stays below the palettes.
      const top = container.querySelector(edge("top"))!;
      await act(async () => { pointer(top, "pointerdown", 200, 336); pointer(top, "pointermove", 200, 236); });
      expect(frame()).toEqual(["100px", "236px", "320px", "640px"]);
      await act(async () => pointer(top, "pointermove", 200, -2000));
      expect(frame()).toEqual(["100px", "104px", "320px", "772px"]);
      await act(async () => { pointer(top, "pointermove", 200, 2000); pointer(top, "pointerup", 200, 2000); });
      expect(frame()).toEqual(["100px", "556px", "320px", "320px"]);
      await drag(edge("top-left"), [100, 556], [60, 516]);
      expect(frame()).toEqual(["60px", "516px", "360px", "360px"]);
      await drag(edge("top-right"), [420, 516], [470, 466]);
      expect(frame()).toEqual(["60px", "466px", "410px", "410px"]);
      expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(410, 410));
      expect(JSON.parse(window.localStorage.getItem(expandedKey)!)).toEqual({ version: 1, userPlaced: true, x: 60, y: 466, bottom: 0, height: 410 });
      await act(async () => root.unmount()); root = createRoot(container); await render(); await expand();
      expect(frame()).toEqual(["60px", "466px", "410px", "410px"]);
    });

    it("fits a small drawing area without rewriting the remembered size, even when a resize reaches the limit", async () => {
      await act(async () => root.unmount());
      window.localStorage.setItem(sizeKey, savedSize(600, 700));
      root = createRoot(container); await render(); await expand();
      expect(frame()).toEqual(["384px", "176px", "600px", "700px"]);
      viewportWidth = 500; viewportHeight = 400;
      await act(async () => window.dispatchEvent(new Event("resize")));
      expect(frame()).toEqual(["32px", "104px", "452px", "272px"]);
      expect([widget().style.maxWidth, widget().style.maxHeight]).toEqual(["452px", "272px"]);
      // Too short for the 320 px minimum: the top edge cannot resize; the left edge is at the area's side.
      await drag(edge("top"), [100, 104], [100, 50]);
      await drag(edge("top-left"), [32, 104], [0, 50]);
      await drag(edge("left"), [32, 200], [-100, 200]);
      expect(frame()).toEqual(["32px", "104px", "452px", "272px"]);
      expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(600, 700));
      viewportWidth = 1000; viewportHeight = 900;
      await act(async () => window.dispatchEvent(new Event("resize")));
      expect(frame()).toEqual(["384px", "176px", "600px", "700px"]);
    });

    it.each([[2000, 100, "640px", "320px"], [100, 5000, "320px", "772px"], [-5, 0, "390px", "540px"]])
    ("clamps a remembered %i × %i to the width limits, the minimum height and the drawing area", async (width, height, shownWidth, shownHeight) => {
      await act(async () => root.unmount());
      window.localStorage.setItem(sizeKey, savedSize(width, height));
      root = createRoot(container); await render(); await expand();
      expect([widget().style.width, widget().style.height]).toEqual([shownWidth, shownHeight]);
    });

    it("gives a remembered old height the new default once, and never lets it shrink the window", async () => {
      await act(async () => root.unmount());
      window.localStorage.setItem(`${storageKey}:height`, "280");
      window.localStorage.setItem(expandedKey, JSON.stringify({ version: 1, userPlaced: true, x: 200, y: 300, height: 280 }));
      root = createRoot(container); await render(); await expand();
      expect([widget().style.width, widget().style.height]).toEqual(["390px", "540px"]);
      expect(widget().style.left).toBe("200px");
      expect(window.localStorage.getItem(`${storageKey}:height`)).toBeNull();
      expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(390, 540));
      await act(async () => root.unmount()); root = createRoot(container); await render(); await expand();
      expect(widget().style.height).toBe("540px");
    });

    it("resizes width and height from the keyboard, keeping the opposite edges", async () => {
      await render(); await expand();
      const top = container.querySelector<HTMLElement>(edge("top"))!;
      const left = container.querySelector<HTMLElement>(edge("left"))!;
      expect([top.getAttribute("role"), top.getAttribute("aria-label"), top.tabIndex]).toEqual(["separator", "Resize height", 0]);
      expect([left.getAttribute("role"), left.getAttribute("aria-label"), left.tabIndex]).toEqual(["separator", "Resize width", 0]);
      expect(container.querySelector(edge("right"))!.getAttribute("aria-hidden")).toBe("true");
      const key = async (target: HTMLElement, init: KeyboardEventInit) => {
        const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
        await act(async () => { target.focus(); target.dispatchEvent(event); });
        return event;
      };
      expect((await key(top, { key: "ArrowUp" })).defaultPrevented).toBe(true);
      expect(frame()).toEqual(["594px", "326px", "390px", "550px"]);
      await key(top, { key: "ArrowDown", shiftKey: true });
      expect(frame()).toEqual(["594px", "376px", "390px", "500px"]);
      expect(top.getAttribute("aria-valuenow")).toBe("500");
      await key(left, { key: "ArrowLeft" });
      expect(frame()).toEqual(["584px", "376px", "400px", "500px"]);
      await key(left, { key: "ArrowRight", shiftKey: true });
      expect(frame()).toEqual(["634px", "376px", "350px", "500px"]);
      expect(left.getAttribute("aria-valuenow")).toBe("350");
      expect((await key(left, { key: "ArrowUp" })).defaultPrevented).toBe(false);
      expect(window.localStorage.getItem(sizeKey)).toBe(savedSize(350, 500));
      expect(document.activeElement).toBe(left);
    });
  });

  it("grows the composer with its draft to 190 px, then scrolls inside, and never past the window", async () => {
    await expand();
    const textarea = container.querySelector("textarea")!;
    expect(textarea.rows).toBe(2);
    let scrollHeight = 120;
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, get: () => scrollHeight });
    await act(async () => enterText("Two\nor three lines"));
    expect(textarea.style.height).toBe("120px");
    scrollHeight = 400;
    await act(async () => enterText("A long request ".repeat(40)));
    expect(textarea.style.height).toBe("190px");
    // A short window: the text box takes only the room the conversation can give, keeping 64 px of it.
    let conversationHeight = 164;
    Object.defineProperty(container.querySelector(".plugin-canvas-overlay-conversation")!, "offsetHeight",
      { configurable: true, get: () => conversationHeight });
    Object.defineProperty(textarea, "offsetHeight", { configurable: true, value: 56 });
    await act(async () => enterText("A longer request ".repeat(40)));
    expect(textarea.style.height).toBe("156px");
    conversationHeight = 32;
    await act(async () => enterText("The longest request ".repeat(40)));
    expect(textarea.style.height).toBe("56px");
    expect(textarea.disabled).toBe(false);
  });

  it("keeps the conversation's scroll place while the composer measures its draft", async () => {
    await expand();
    await act(async () => transcriptSource.set([{ role: "assistant", text: "A long reply" }]));
    const conversation = container.querySelector<HTMLElement>(".plugin-canvas-overlay-conversation")!;
    const textarea = container.querySelector("textarea")!;
    // Measuring at the two-line height makes the conversation taller, so the browser clamps its offset.
    let top = 0;
    const visible = () => textarea.style.height === "auto" ? 300 : 200;
    Object.defineProperties(conversation, {
      scrollHeight: { configurable: true, value: 500 }, clientHeight: { configurable: true, get: visible },
      scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, 500 - visible())); } }
    });
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, get: () => { top = Math.min(top, 500 - visible()); return 160; } });
    top = 300;
    await act(async () => enterText("At the bottom"));
    expect(top).toBe(300);
    top = 250;
    await act(async () => enterText("Reading further up"));
    expect(top).toBe(250);
  });

  it("starts setup content at its top and suggestions just above the composer, then follows a conversation", async () => {
    await expand();
    const conversation = container.querySelector<HTMLElement>(".plugin-canvas-overlay-conversation")!;
    Object.defineProperty(conversation, "scrollHeight", { configurable: true, value: 900 });
    const body = container.querySelector<HTMLElement>(".plugin-canvas-overlay-conversation-body")!;
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [{ kind: "card", id: "claude", title: "Claude Code" }] }));
    expect(conversation.scrollTop).toBe(0);
    expect(body.dataset.suggestions).toBeUndefined();
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [{ kind: "actions", id: "ideas", layout: "list",
      buttons: [{ id: "caffeine", label: "Draw caffeine", commandId: overlay.commandId }] }] }));
    expect(body.dataset.suggestions).toBe("true");
    await act(async () => transcriptSource.set([{ role: "user", text: "Draw caffeine" }]));
    expect(body.dataset.suggestions).toBeUndefined();
    expect(conversation.scrollTop).toBe(900);
    await act(async () => transcriptSource.set([]));
    expect(conversation.scrollTop).toBe(0);
  });

  describe("sections below a conversation", () => {
    // A 100 px window onto a transcript and sections of the heights given, 14 px apart.
    let transcript: number;
    let sections: number[];
    let top: number;
    let conversation: HTMLElement;
    const end = () => Math.max(0, total() - 100);
    const total = () => transcript + sections.reduce((sum, height) => sum + 14 + height, 0);
    const start = (index: number) => transcript + sections.slice(0, index).reduce((sum, height) => sum + 14 + height, 0);
    const api = () => contentRuntime.host.createCommandContext("widget").overlays!;
    const setContent = (...content: Parameters<ReturnType<typeof api>["setContent"]>[0]["sections"]) =>
      act(async () => api().setContent({ overlayId: overlay.id, sections: content }));
    const text = (title: string, body = "Text") => ({ kind: "text" as const, title, body });
    const card = (id: string, status = "Ready") => ({ kind: "card" as const, id, title: id, status: { text: status, tone: "ok" as const } });
    const scrollTo = (value: number) => act(async () => { conversation.scrollTop = value; conversation.dispatchEvent(new Event("scroll")); });
    const say = (...lines: string[]) => act(async () => transcriptSource.set(lines.map(line => ({ role: "assistant", text: line }))));

    beforeEach(async () => {
      transcript = 300; sections = []; top = 0;
      await expand();
      conversation = container.querySelector<HTMLElement>(".plugin-canvas-overlay-conversation")!;
      Object.defineProperties(conversation, {
        scrollHeight: { configurable: true, get: total }, clientHeight: { configurable: true, value: 100 },
        scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, end())); } }
      });
      const measure = HTMLElement.prototype.getBoundingClientRect;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this === conversation) return new DOMRect(0, 50, 300, 100);
        const index = this.parentElement?.matches(".plugin-canvas-overlay-content > .plugin-report")
          ? [...this.parentElement.children].indexOf(this) : -1;
        return index < 0 ? measure.call(this) : new DOMRect(0, 50 + start(index) + 14 - top, 300, sections[index]!);
      });
      await say("Answer");
      expect(top).toBe(200);
    });
    afterEach(() => vi.restoreAllMocks());

    it("show from their start when they are taller than the window, and stay there through updates", async () => {
      sections = [40, 80, 80];
      await setContent(text("Choose your AI"), card("one"), card("two"));
      expect(top).toBe(300);
      // The browser reports the placement as a scroll; an update of the same cards or the text box moves nothing.
      await scrollTo(top);
      await setContent(text("Choose your AI"), card("one", "Signing in"), card("two"));
      expect(top).toBe(300);
      await act(async () => enterText("Draw"));
      expect(top).toBe(300);
      // A step above them keeps them in view.
      transcript = 330;
      await say("Answer", "Step");
      expect(top).toBe(330);
      sections = [];
      await setContent();
      expect(top).toBe(230);
      transcript = 400;
      await say("Answer", "Step", "More");
      expect(top).toBe(300);
    });

    it("show whole with the end of the conversation above them when they fit", async () => {
      sections = [40];
      await setContent(card("problem"));
      expect(top).toBe(254);
    });

    it("start at the first new one when others were there", async () => {
      sections = [40];
      await setContent(card("one"));
      sections = [40, 200];
      await setContent(card("one"), card("two"));
      expect(top).toBe(354);
    });

    it("do not move a reader who scrolled up, or on through the sections", async () => {
      await scrollTo(20);
      sections = [40, 200];
      await setContent(text("Choose your AI"), card("one"));
      expect(top).toBe(20);
      await scrollTo(end());
      await setContent();
      await setContent(text("Choose your AI"), card("one"));
      expect(top).toBe(300);
      await scrollTo(350);
      await setContent(text("Choose your AI"), card("one", "Signing in"));
      expect(top).toBe(350);
    });

    it("follow an answer that grows inside a section to its end", async () => {
      sections = [40];
      await setContent(text("Answer", "One"));
      sections = [400];
      await setContent(text("Answer", "One and much more"));
      expect(top).toBe(end());
    });
  });

  it("fits the text box when a refusal leaves the conversation no height", async () => {
    await expand();
    const textarea = container.querySelector("textarea")!;
    Object.defineProperties(textarea, { scrollHeight: { configurable: true, value: 400 }, offsetHeight: { configurable: true, value: 56 } });
    await act(async () => enterText("A long request"));
    expect(textarea.style.height).toBe("56px");
  });

  it("keeps focus on a used checkbox, and restores it to the prompt when the card goes away", async () => {
    await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    const card = (checked: boolean) => ({ overlayId: overlay.id, sections: [{ kind: "card" as const, id: "claude", title: "Claude Code",
      toggle: { id: "use-claude", commandId: overlay.commandId, checked } }] });
    await act(async () => api.setContent(card(false)));
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    action.mockImplementationOnce(async () => { await api.setContent(card(true)); return { ok: true }; });
    await act(async () => { checkbox.focus(); checkbox.click(); });
    expect(checkbox.checked).toBe(true);
    expect(document.activeElement).toBe(checkbox);
    action.mockImplementationOnce(async () => { await api.setContent({ overlayId: overlay.id, sections: [] }); return { ok: true }; });
    await act(async () => checkbox.click());
    expect(checkbox.isConnected).toBe(false);
    expect(document.activeElement).toBe(container.querySelector("textarea"));
  });

  it("falls back to the live select's value when it drops the option chosen earlier", async () => {
    await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    const live = (...values: string[]) => ({ overlayId: overlay.id, sections: [], prompt: { select: {
      id: "ai", label: "AI", value: "codex", options: values.map(value => ({ value, label: value })) } } });
    await act(async () => api.setContent(live("codex", "claude")));
    const select = container.querySelector("select")!;
    await act(async () => { select.value = "claude"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(select.value).toBe("claude");
    await act(async () => api.setContent(live("codex")));
    expect(container.querySelector("select")!.value).toBe("codex");
    await act(async () => enterText("Draw water"));
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-send")!.click());
    expect(action).toHaveBeenLastCalledWith({ sectionId: "message", control: "prompt", text: "Draw water", selected: "codex" });
  });

  it("replaces Send with Stop while a request can be stopped, keeping the text box editable", async () => {
    await expand();
    await act(async () => enterText("Next request"));
    expect(container.querySelector(".plugin-canvas-overlay-send")?.textContent).toBe("Send");
    expect(container.querySelector(".plugin-canvas-overlay-stop")).toBeNull();
    requestPending = true; await render();
    const textarea = container.querySelector("textarea")!;
    const stop = container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-stop")!;
    expect(stop.textContent).toBe("Stop");
    expect(container.querySelector(".plugin-canvas-overlay-send")).toBeNull();
    expect(stop.parentElement!.classList.contains("plugin-canvas-overlay-composer-row")).toBe(true);
    // Stop takes Send's place at the end of the row's last line.
    expect(stop.parentElement!.lastElementChild).toBe(stop);
    expect(textarea.disabled).toBe(false);
    expect(container.querySelector("select")!.disabled).toBe(true);
    await act(async () => stop.click());
    await render();
    expect(stop.isConnected).toBe(false);
    expect(document.activeElement).toBe(textarea);
    expect(container.querySelector(".plugin-canvas-overlay-send")).not.toBeNull();
    expect(textarea.value).toBe("Next request");
  });

  it("draws the icon, a one-line title and declared header actions as labelled icon buttons, running or not", async () => {
    await expand();
    expect([...container.querySelectorAll(".plugin-canvas-overlay-header-action")].map(button => button.getAttribute("aria-label")))
      .toEqual(["Collapse Assistant"]);
    overlayExtra = { headerActions: [
      { id: "new-chat", label: "New chat", icon: "new", commandId: overlay.commandId },
      { id: "setup", label: "Setup", icon: "settings", commandId: overlay.commandId }
    ] };
    await render();
    const header = container.querySelector(".plugin-canvas-overlay-header")!;
    expect(header.querySelector("img")!.getAttribute("src")).toBe(overlay.icon);
    expect(header.querySelector("h2")!.textContent).toBe("Assistant");
    const buttons = [...header.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map(button => [button.getAttribute("aria-label"), button.title]))
      .toEqual([["New chat", "New chat"], ["Setup", "Setup"], ["Collapse Assistant", "Collapse"]]);
    expect(buttons.every(button => button.querySelector("svg") && button.textContent === "")).toBe(true);
    await act(async () => buttons[1]!.click());
    expect(action).toHaveBeenLastCalledWith({ sectionId: "header", control: "button", controlId: "setup" });
    requestPending = true; await render();
    expect(buttons[0]!.disabled).toBe(false);
    await act(async () => buttons[0]!.click());
    expect(action).toHaveBeenLastCalledWith({ sectionId: "header", control: "button", controlId: "new-chat" });
    expect(document.activeElement).toBe(container.querySelector("textarea"));
    // Header buttons keep their own click: pressing one neither moves nor resets the window.
    const before = [widget().style.left, widget().style.top];
    expect(pointer(buttons[0]!, "pointerdown", 0, 0).defaultPrevented).toBe(false);
    await act(async () => buttons[0]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect([widget().style.left, widget().style.top]).toEqual(before);
  });

  it("draws cards with a real checkbox labelled by the title that dispatches like a button", async () => {
    await expand();
    let finish!: (result: { ok: true }) => void;
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [
      { kind: "card", id: "claude", title: "Claude Code", body: "Made by Anthropic.", status: { text: "Ready", tone: "ok" },
        toggle: { id: "use-claude", commandId: overlay.commandId, payload: { provider: "claude" }, checked: true },
        buttons: [{ id: "sign-in", label: "Sign in", commandId: overlay.commandId }] },
      { kind: "card", id: "codex", title: "Codex", toggle: { id: "use-codex", commandId: overlay.commandId, checked: false, disabled: true } },
      { kind: "card", id: "problem", tone: "error", title: "Claude Code has reached its usage limit",
        body: "Nothing on the page changed.", buttons: [{ id: "switch", label: "Switch to Codex", commandId: overlay.commandId, tone: "primary" }] }
    ] }));
    const cards = [...container.querySelectorAll<HTMLElement>(".plugin-canvas-overlay-conversation .plugin-canvas-overlay-card")];
    expect(cards).toHaveLength(3);
    const checkbox = cards[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(true);
    expect(document.getElementById(checkbox.getAttribute("aria-labelledby")!)!.textContent).toBe("Claude Code");
    expect(checkbox.getAttribute("aria-describedby")!.split(" ").map(id => document.getElementById(id)!.textContent))
      .toEqual(["Made by Anthropic.", "Ready"]);
    expect(cards[0]!.querySelector('[data-tone="ok"]')!.textContent).toBe("Ready");
    expect(cards[1]!.querySelector("input")!.disabled).toBe(true);
    expect(cards[2]!.getAttribute("role")).toBe("alert");
    expect(cards[2]!.dataset.tone).toBe("error");
    expect(cards[0]!.getAttribute("role")).toBeNull();
    action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => checkbox.click());
    expect(action).toHaveBeenLastCalledWith({ sectionId: "claude", control: "button", controlId: "use-claude" });
    expect(checkbox.checked).toBe(false); // The change shows until the plugin answers.
    await act(async () => finish({ ok: true }));
    expect(checkbox.checked).toBe(true); // The plugin's content decides.
    await act(async () => cards[0]!.querySelector<HTMLButtonElement>("button")!.click());
    expect(action).toHaveBeenLastCalledWith({ sectionId: "claude", control: "button", controlId: "sign-in" });
    await act(async () => cards[2]!.querySelector<HTMLButtonElement>("button")!.click());
    expect(action).toHaveBeenLastCalledWith({ sectionId: "problem", control: "button", controlId: "switch" });
  });

  it("draws list actions full width in the conversation and pins no row for a plugin with header actions", async () => {
    await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    const sections = [
      { kind: "actions" as const, id: "ideas", layout: "list" as const, buttons: [
        { id: "caffeine", label: "Draw caffeine", commandId: overlay.commandId },
        { id: "suzuki", label: "Draw the Suzuki coupling of bromobenzene and phenylboronic acid", commandId: overlay.commandId }] },
      { kind: "actions" as const, id: "row", buttons: [{ id: "more", label: "More", commandId: overlay.commandId }] }
    ];
    await act(async () => api.setContent({ overlayId: overlay.id, sections }));
    const conversation = container.querySelector(".plugin-canvas-overlay-conversation")!;
    const list = conversation.querySelector(".plugin-report-actions-list")!;
    expect([...list.querySelectorAll("button")].map(button => button.textContent)).toEqual(["Draw caffeine", sections[0].buttons[1]!.label]);
    // An older plugin's first row stays pinned above the composer; a list never pins.
    expect(container.querySelector(".plugin-canvas-overlay-primary-actions")!.textContent).toBe("More");
    await act(async () => list.querySelector("button")!.click());
    expect(action).toHaveBeenLastCalledWith({ sectionId: "ideas", control: "button", controlId: "caffeine" });
    overlayExtra = { headerActions: [{ id: "new-chat", label: "New chat", icon: "new", commandId: overlay.commandId }] };
    await render();
    expect(container.querySelector(".plugin-canvas-overlay-primary-actions")).toBeNull();
    expect(conversation.querySelectorAll(".plugin-report-actions")).toHaveLength(2);
  });

  it("applies the live select, hint and placeholder, falling back to the declaration when omitted", async () => {
    await expand();
    const api = contentRuntime.host.createCommandContext("widget").overlays!;
    const textarea = container.querySelector("textarea")!;
    expect(container.querySelector<HTMLSelectElement>("select")!.getAttribute("aria-label")).toBe("Provider");
    expect(container.querySelector(".plugin-canvas-overlay-hint")).toBeNull();
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [], prompt: {
      select: { id: "ai", label: "AI", value: "codex", options: [{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }] },
      hint: "Your page goes to OpenAI under your account.", placeholder: "Ask for a drawing or a change"
    } }));
    const select = container.querySelector<HTMLSelectElement>("select")!;
    expect([select.getAttribute("aria-label"), select.value]).toEqual(["AI", "codex"]);
    expect(select.closest(".plugin-canvas-overlay-composer-start")).not.toBeNull();
    expect(container.querySelector(".plugin-canvas-overlay-hint")!.textContent).toBe("Your page goes to OpenAI under your account.");
    expect(textarea.placeholder).toBe("Ask for a drawing or a change");
    await act(async () => enterText("Draw water"));
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(action).toHaveBeenLastCalledWith({ sectionId: "message", control: "prompt", text: "Draw water", selected: "codex" });
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [], prompt: { select: null } }));
    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelector(".plugin-canvas-overlay-hint")).toBeNull();
    expect(textarea.placeholder).toBe("");
    await act(async () => api.setContent({ overlayId: overlay.id, sections: [] }));
    expect(container.querySelector("select")!.getAttribute("aria-label")).toBe("Provider");
    expect(container.querySelectorAll("textarea")).toHaveLength(1);
    expect(container.querySelector("textarea")).toBe(textarea);
  });

  it("ends the conversation with one live status line, with a spinner only while a request runs", async () => {
    await expand();
    await act(async () => statusSource.setStatus(overlay.id, "Claude Code is ready."));
    const status = container.querySelector<HTMLElement>("[role=status]")!;
    expect(container.querySelector(".plugin-canvas-overlay-conversation")!.lastElementChild).toBe(status);
    expect(status.querySelector(".plugin-canvas-overlay-spinner")).toBeNull();
    requestPending = true;
    await act(async () => statusSource.setStatus(overlay.id, "")); await render();
    expect(status.textContent).toBe("Working…"); // A running request is never a bare spinner.
    await act(async () => statusSource.setStatus(overlay.id, "Drawing…"));
    expect(container.querySelectorAll("[role=status]")).toHaveLength(1);
    expect(container.querySelector("[role=status]")).toBe(status);
    expect(status.querySelector(".plugin-canvas-overlay-spinner")!.getAttribute("aria-hidden")).toBe("true");
    expect(status.textContent).toBe("Drawing…");
    requestPending = false; await render();
    expect(status.querySelector(".plugin-canvas-overlay-spinner")).toBeNull();
    expect(status.textContent).toBe("Drawing…");
  });

  it("works outside Tauri when storage is unavailable or malformed", async () => {
    await act(async () => root.unmount());
    window.localStorage.setItem(collapsedKey, '{"x":"bad","y":null}');
    window.localStorage.setItem(expandedKey, "not JSON");
    window.localStorage.setItem(`${storageKey}:height`, '"invalid"');
    root = createRoot(container); await render(); expect(widget().style.left).toBe("536px");
    await expand(); expect(widget().style.height).toBe("272px");
    await act(async () => root.unmount());
    vi.spyOn(window.localStorage, "getItem").mockImplementation(() => { throw new Error("Storage blocked"); });
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("Storage blocked"); });
    root = createRoot(container); await render(); await expand(); const header = container.querySelector(".plugin-canvas-overlay-header")!;
    await act(async () => { pointer(header, "pointerdown", 0, 0); pointer(header, "pointermove", 10, 10); pointer(header, "pointerup", 10, 10); });
    expect(widget().hidden).toBe(false);
  });

  describe("a second list beside the first", () => {
    const first = { id: "ai", label: "AI", value: "claude", options: [{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }] };
    const secondSelect = { id: "effort", label: "Effort", value: "high", commandId: effortCommandId,
      options: [{ value: "medium", label: "Medium effort" }, { value: "high", label: "High effort" }, { value: "max", label: "Extra high effort" }] };
    const api = () => contentRuntime.host.createCommandContext("widget").overlays!;
    const show = (prompt: Record<string, unknown> | undefined) => act(async () =>
      api().setContent({ overlayId: overlay.id, sections: [], ...(prompt ? { prompt } : {}) } as never));
    const lists = () => [...container.querySelectorAll<HTMLSelectElement>("select")];
    const names = () => lists().map(list => list.getAttribute("aria-label"));
    const effort = () => container.querySelector<HTMLSelectElement>('select[aria-label="Effort"]')!;
    const alert = () => container.querySelector("[role=alert]")?.textContent ?? null;
    const choose = (list: HTMLSelectElement, value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(list, value);
      list.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const pressSend = () => act(async () => container.querySelector("textarea")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const effortRequest = (selected: string) => ({ sectionId: "message", control: "button", controlId: "effort", selected });
    /** The next action stays running until the test ends it. */
    function hold() {
      let resolve!: (result: Awaited<ReturnType<PluginPanelActionHandler>>) => void;
      let reject!: (error: Error) => void;
      action.mockImplementationOnce(() => new Promise((done, failed) => { resolve = done; reject = failed; }));
      return {
        finish: (result: Awaited<ReturnType<PluginPanelActionHandler>> = { ok: true }) => act(async () => resolve(result)),
        fail: () => act(async () => reject(new Error("gone")))
      };
    }

    it("is drawn right after the first, in the same style, in the order +, lists, Send", async () => {
      attachments = new OverlayAttachments({ kinds: ["image"], prepare: () => new Promise(() => undefined) });
      await render();
      await expand();
      await show({ select: first, secondSelect });
      expect(names()).toEqual(["AI", "Effort"]);
      expect(effort().previousElementSibling).toBe(lists()[0]);
      expect(lists().map(list => list.className)).toEqual(["plugin-canvas-overlay-select", "plugin-canvas-overlay-select"]);
      expect(effort().title).toBe("Effort");
      expect(effort().value).toBe("high");
      expect([...effort().options].map(option => option.textContent)).toEqual(secondSelect.options.map(option => option.label));
      const row = container.querySelector(".plugin-canvas-overlay-composer-row")!;
      expect([...row.querySelectorAll("button, select")].map(control => control.getAttribute("aria-label") ?? control.textContent))
        .toEqual(["Add images or documents", "AI", "Effort", "Send"]);
      // Tab follows that order; only the hidden file input of the + button says anything about it.
      expect(row.querySelectorAll('[tabindex]:not(input[type="file"][hidden])')).toHaveLength(0);
      // One wrapping line of controls: the group around + and the lists draws no box of its own, and Send
      // comes last, so it ends the last line (the widths themselves are checked in the app).
      const [start, send, ...rest] = [...row.children];
      expect(rest).toEqual([]);
      expect(start!.className).toBe("plugin-canvas-overlay-composer-start");
      expect([...start!.querySelectorAll("button, select")].map(control => control.getAttribute("aria-label")))
        .toEqual(["Add images or documents", "AI", "Effort"]);
      expect(send!.textContent).toBe("Send");
    });

    it("measures the text box again when the row gains a list and wraps onto a second line", async () => {
      await expand();
      await show({ select: first });
      const textarea = container.querySelector("textarea")!;
      let conversationHeight = 164;
      Object.defineProperty(container.querySelector(".plugin-canvas-overlay-conversation")!, "offsetHeight",
        { configurable: true, get: () => conversationHeight });
      Object.defineProperties(textarea, { scrollHeight: { configurable: true, value: 400 }, offsetHeight: { configurable: true, value: 56 } });
      await act(async () => enterText("A long request ".repeat(40)));
      expect(textarea.style.height).toBe("156px");
      // The effort list does not fit beside the AI list: the row takes a second line from the conversation.
      conversationHeight = 128;
      await show({ select: first, secondSelect });
      expect(textarea.style.height).toBe("120px");
      conversationHeight = 164;
      await show({ select: first });
      expect(textarea.style.height).toBe("156px");
    });

    it("hands the row's real height to the box, and measures again only when what the lists show changes", async () => {
      await expand();
      await show({ select: first });
      const row = container.querySelector<HTMLElement>(".plugin-canvas-overlay-composer-row")!;
      const box = container.querySelector<HTMLElement>(".plugin-canvas-overlay-composer-box")!;
      let rowHeight = 42;
      let measured = 0;
      Object.defineProperty(row, "offsetHeight", { configurable: true, get: () => { measured += 1; return rowHeight; } });
      // The effort list does not fit beside the AI list: the row wraps, and the box's least height follows it.
      rowHeight = 78;
      await show({ select: first, secondSelect });
      expect(box.style.getPropertyValue("--plugin-canvas-overlay-row-height")).toBe("78px");
      // The same lists in new objects change nothing, so nothing is measured again.
      const before = measured;
      await show({ select: { ...first, options: first.options.map(option => ({ ...option })) }, secondSelect: { ...secondSelect } });
      expect(measured).toBe(before);
      // A longer name may move the row back to one line.
      rowHeight = 42;
      await show({ select: first, secondSelect: { ...secondSelect, options: [{ value: "high", label: "High" }] } });
      expect(measured).toBeGreaterThan(before);
      expect(box.style.getPropertyValue("--plugin-canvas-overlay-row-height")).toBe("42px");
    });

    it("is drawn without a first list, keeps the declared first list when content omits it, and goes when left out or null", async () => {
      await expand();
      await show({ select: null, secondSelect });
      expect(names()).toEqual(["Effort"]);
      await show({ secondSelect });
      expect(names()).toEqual(["Provider", "Effort"]);
      await show({ secondSelect: null });
      expect(names()).toEqual(["Provider"]);
      await show({ secondSelect });
      expect(names()).toEqual(["Provider", "Effort"]);
      await show({ hint: "No effort here" });
      expect(names()).toEqual(["Provider"]);
      await show({ secondSelect });
      expect(names()).toEqual(["Provider", "Effort"]);
      await show(undefined);
      expect(names()).toEqual(["Provider"]);
    });

    it("dispatches at once and leaves Send's input alone, even while the pick's command runs", async () => {
      await expand();
      await show({ select: first, secondSelect });
      const textarea = container.querySelector("textarea")!;
      const pick = hold();
      await choose(effort(), "max");
      expect(action).toHaveBeenCalledExactlyOnceWith(effortRequest("max"));
      expect(effort().value).toBe("max");
      expect(lists()[0]!.value).toBe("claude");
      // Choosing is not typing: the empty box still hands Undo to the drawing.
      expect(textarea.dataset.promptClean).toBe("true");
      // Send can be pressed right after a pick, and carries the first list's value only.
      await act(async () => enterText("Draw water"));
      await pressSend();
      expect(action).toHaveBeenLastCalledWith({ sectionId: "message", control: "prompt", text: "Draw water", selected: "claude" });
      expect(effort().value).toBe("max");
      await pick.finish();
      await choose(lists()[0]!, "codex");
      expect(action).toHaveBeenLastCalledWith({ sectionId: "message", control: "select", controlId: "ai", selected: "codex" });
      await act(async () => enterText("Draw water"));
      await pressSend();
      expect(action).toHaveBeenLastCalledWith({ sectionId: "message", control: "prompt", text: "Draw water", selected: "codex" });
    });

    it("sends no selected value when only the second list is shown", async () => {
      await expand();
      await show({ select: null, secondSelect });
      expect(names()).toEqual(["Effort"]);
      const pick = hold();
      await choose(effort(), "max");
      expect(effort().value).toBe("max");
      await act(async () => enterText("Draw water"));
      await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-send")!.click());
      expect(action).toHaveBeenLastCalledWith({ sectionId: "message", control: "prompt", text: "Draw water" });
      await pick.finish();
    });

    it("shows the pick while its command runs, whatever content says, then the latest content's value", async () => {
      await expand();
      await show({ select: first, secondSelect });
      // The plugin's value did not change, as after a save that failed.
      let pick = hold();
      await choose(effort(), "max");
      await show({ select: first, secondSelect });
      expect(effort().value).toBe("max");
      await pick.finish();
      expect(effort().value).toBe("high");
      // The plugin's value changed while the command ran.
      pick = hold();
      await choose(effort(), "max");
      await show({ select: first, secondSelect: { ...secondSelect, value: "medium" } });
      expect(effort().value).toBe("max");
      await pick.finish();
      expect(effort().value).toBe("medium");
    });

    it("never shows the pick on a list with another id, or without the picked option", async () => {
      await expand();
      await show({ select: first, secondSelect });
      const pick = hold();
      await choose(effort(), "max");
      // Another AI's list offers the same levels.
      await show({ select: first, secondSelect: { ...secondSelect, id: "effort-codex", value: "medium" } });
      expect(effort().value).toBe("medium");
      // The plugin's value is not the first option, which a select with an unknown value would fall back to.
      await show({ select: first, secondSelect: { ...secondSelect, options: secondSelect.options.slice(0, 2) } });
      expect(effort().value).toBe("high");
      await pick.finish();
      await show({ select: first, secondSelect });
      expect(effort().value).toBe("high");
    });

    it("lets the last pick count, whichever command ends first", async () => {
      await expand();
      await show({ select: first, secondSelect });
      let earlier = hold();
      await choose(effort(), "max");
      let later = hold();
      await choose(effort(), "medium");
      expect(effort().value).toBe("medium");
      await earlier.finish({ ok: false, message: "Too late to matter." });
      expect(effort().value).toBe("medium");
      expect(alert()).toBeNull();
      await later.finish();
      expect(effort().value).toBe("high");
      earlier = hold();
      await choose(effort(), "max");
      later = hold();
      await choose(effort(), "medium");
      await later.finish();
      expect(effort().value).toBe("high");
      await earlier.fail();
      expect(effort().value).toBe("high");
      expect(alert()).toBeNull();
    });

    it("keeps showing the pick through a collapse and expand, until its command ends", async () => {
      await expand();
      await show({ select: first, secondSelect });
      const pick = hold();
      await choose(effort(), "max");
      await act(async () => effort().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(widget().dataset.expanded).toBe("false");
      await expand();
      expect(widget().dataset.expanded).toBe("true");
      expect(effort().value).toBe("max");
      await pick.finish();
      expect(effort().value).toBe("high");
    });

    it("shows a replacing plugin's own value when the earlier pick's command is then rejected", async () => {
      await expand();
      await show({ select: first, secondSelect });
      const pick = hold();
      await choose(effort(), "max");
      await act(async () => {
        contentRuntime.unregisterPlugin("widget");
        contentRuntime.registerPlugin({ id: "widget", name: "Widget", version: "1", apiVersion: "^0.1.33", entry: "test.js",
          permissions: ["ui.canvas"], contributes: { canvasOverlays: [overlay],
            commands: [{ id: overlay.commandId, title: "Open" }, { id: effortCommandId, title: "Effort" }] }
        }, { commandHandlers: { [overlay.commandId]: () => undefined, [effortCommandId]: () => undefined } });
      });
      // The new plugin's list has the same id and offers the earlier pick.
      await show({ select: first, secondSelect: { ...secondSelect, value: "medium" } });
      await pick.fail();
      expect(effort().value).toBe("medium");
    });

    it("moves no focus when the pick's command ends", async () => {
      await expand();
      await show({ select: first, secondSelect });
      effort().focus();
      const pick = hold();
      await choose(effort(), "max");
      await pick.finish();
      expect(document.activeElement).toBe(effort());
    });

    it("goes back to the plugin's value and says why when the choice is refused", async () => {
      await expand();
      await show({ select: first, secondSelect });
      action.mockResolvedValueOnce({ ok: false, message: "Not now." });
      await choose(effort(), "max");
      expect(effort().value).toBe("high");
      expect(alert()).toBe("Not now.");
      action.mockRejectedValueOnce(new Error("gone"));
      await choose(effort(), "max");
      expect(effort().value).toBe("high");
      expect(alert()).toBe("The action could not be completed.");
      const pick = hold();
      await choose(effort(), "max");
      expect(effort().value).toBe("max");
      expect(alert()).toBeNull();
      await pick.finish();
      expect(effort().value).toBe("high");
      expect(alert()).toBeNull();
    });

    it("is usable exactly when the first list is", async () => {
      await expand();
      await show({ select: first, secondSelect });
      const disabled = () => lists().map(list => list.disabled);
      expect(disabled()).toEqual([false, false]);
      requestPending = true; await render();
      expect(disabled()).toEqual([true, true]);
      requestPending = false; await render();
      await show({ select: first, secondSelect, disabled: true });
      expect(disabled()).toEqual([true, true]);
      await show({ select: first, secondSelect });
      const request = hold();
      await act(async () => enterText("Draw"));
      await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-send")!.click());
      expect(disabled()).toEqual([true, true]);
      await request.finish();
      expect(disabled()).toEqual([false, false]);
    });

    it("stays as it was after a refused update and after one that arrives too late", async () => {
      await expand();
      await show({ select: first, secondSelect });
      let pick = hold();
      await choose(effort(), "max");
      for (const change of [{ id: "message" }, { commandId: "plugin.other.run" }, { commandId: overlay.commandId }]) {
        await expect(api().setContent({ overlayId: overlay.id, sections: [],
          prompt: { secondSelect: { ...secondSelect, value: "medium", ...change } } }))
          .rejects.toThrow(/Duplicate|own commands|command of its own/);
      }
      expect(names()).toEqual(["AI", "Effort"]);
      expect(effort().value).toBe("max");
      await pick.finish();
      expect(effort().value).toBe("high");

      let late!: ReturnType<typeof api>;
      await act(async () => {
        contentRuntime.unregisterPlugin("widget");
        contentRuntime.registerPlugin({ id: "widget", name: "Widget", version: "0", apiVersion: "^0.1.33", entry: "test.js",
          permissions: ["ui.canvas"], contributes: { canvasOverlays: [overlay],
            commands: [{ id: overlay.commandId, title: "Open" }, { id: effortCommandId, title: "Effort" }] }
        }, { commandHandlers: { [overlay.commandId]: async ctx => {
          late = ctx.overlays!;
          await late.setContent({ overlayId: overlay.id, sections: [], prompt: { select: first, secondSelect } });
          await new Promise(() => undefined);
        }, [effortCommandId]: () => undefined } });
      });
      const stop = new AbortController();
      let command!: Promise<unknown>;
      await act(async () => {
        command = contentRuntime.host.invokeCommand(overlay.commandId, { signal: stop.signal }).catch((error: unknown) => error);
      });
      await act(async () => { stop.abort(new Error("Stopped")); await command; });
      expect(effort().value).toBe("high");
      pick = hold();
      await choose(effort(), "max");
      await expect(late.setContent({ overlayId: overlay.id, sections: [], prompt: { secondSelect: null } }))
        .rejects.toThrow("Stopped");
      expect(names()).toEqual(["AI", "Effort"]);
      // The user's choice too: nothing the late call carried was applied.
      expect(effort().value).toBe("max");
      await pick.finish();
      expect(effort().value).toBe("high");
    });
  });
});

// @vitest-environment jsdom
// The chat window's keys (`overlayChatKeys`): the panels' shortcut bridge, fed the live command catalog, with the
// chat's own rule. Events reach the bridge as trusted ones, as in a real window.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginCanvasOverlayContributionSchema } from "@chemdraft/plugin-api";
import type { CommandSpec } from "../commands";
import { detectDesktopShortcutPlatform } from "../keyboardShortcuts";
import { OVERLAY_ACTION_EVENT, overlayWindowId } from "./overlayWindowBridge";
import { overlayChatKeys, PluginOverlayWindow } from "./PluginOverlayWindow";
import { overlayBridgeHarness } from "../testSupport/overlayWindowHarness";
import { MemoryStorage } from "../testSupport/memoryStorage";

const native = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: unknown) => undefined),
  notify: undefined as ((commands: CommandSpec[]) => void) | undefined
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../palettePendingKeys", async original => ({
  ...await original<typeof import("../palettePendingKeys")>(), listenPaletteClickPending: async () => () => undefined
}));
vi.mock("../window-manager", async original => ({
  ...await original<typeof import("../window-manager")>(),
  isDesktopRuntime: () => true,
  listenForToolsetCommandSpecs: async (listener: (commands: CommandSpec[]) => void) => {
    native.notify = listener;
    return () => undefined;
  }
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = { pluginId: "org.example.a", overlayId: "overlay.a.chat" };
const overlay = PluginCanvasOverlayContributionSchema.parse({
  id: A.overlayId, title: "Assistant", icon: "data:image/png;base64,AA==", commandId: "plugin.a.send", defaultCorner: "bottom-right",
  prompt: { kind: "prompt", id: "message", commandId: "plugin.a.send", label: "Message", maxLength: 200,
    select: { id: "ai", label: "AI", value: "a", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] } }
});
const platform = detectDesktopShortcutPlatform();
const mod = platform === "macos" ? { metaKey: true, ctrlKey: false } : { ctrlKey: true, metaKey: false };
const catalog: CommandSpec[] = [
  { id: "tool.bond", title: "Bond", icon: "bond", shortcut: "B" },
  { id: "selection.nudgeRight", title: "Nudge", icon: "bond", shortcut: "ArrowRight" },
  { id: "clipboard.copy", title: "Copy", icon: "copy", shortcut: "CmdOrCtrl+C" },
  { id: "clipboard.cut", title: "Cut", icon: "copy", shortcut: "CmdOrCtrl+X" },
  { id: "clipboard.paste", title: "Paste", icon: "paste", shortcut: "CmdOrCtrl+V" },
  { id: "edit.selectAll", title: "Select All", icon: "select", shortcut: "CmdOrCtrl+A" },
  { id: "edit.undo", title: "Undo", icon: "undo", shortcut: "CmdOrCtrl+Z" },
  { id: "layout.group", title: "Group", icon: "group", shortcut: "CmdOrCtrl+G" }
];

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("sessionStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  native.invoke.mockClear();
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

/** The window's page started only after the open was asked for, as in reality. */
async function openThenStartPage(commands: CommandSpec[] = catalog) {
  const harness = overlayBridgeHarness([{ pluginId: A.pluginId, overlay }]);
  const stopHost = harness.host.start();
  harness.runtime.setTranscript(A.overlayId, [{ role: "assistant", text: "Benzene has six carbons." }]);
  harness.host.openFromIcon(A.pluginId, A.overlayId);
  await settle();
  const listen = vi.spyOn(document.body, "addEventListener");
  const forwardShortcut = vi.fn(async () => undefined);
  const hideWindow = vi.fn(async () => undefined);
  root = createRoot(container);
  await act(async () => root!.render(<PluginOverlayWindow windowId={overlayWindowId(A)} transport={harness.chatTransport(A)}
    acknowledgeFirstPaint={() => undefined} forwardShortcut={forwardShortcut} hideWindow={hideWindow} />));
  await settle();
  await act(async () => native.notify!(commands));
  const handler = (type: string) => listen.mock.calls.filter(([name]) => name === type).at(-1)![1] as (event: unknown) => void;
  // A click in the window, which the bridge needs on Linux before it forwards anything.
  handler("pointerdown")({ target: container.querySelector(".plugin-canvas-overlay-conversation"), button: 0, isTrusted: true });
  await settle();
  /** A trusted key press at `target` (the body: nothing focused). */
  const press = (init: { key: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }, target: Element = document.body) => {
    const event = { target, isTrusted: true, defaultPrevented: false, isComposing: false, altKey: false, shiftKey: false,
      metaKey: false, ctrlKey: false, code: `Key${init.key.toUpperCase()}`, repeat: false, ...init,
      preventDefault: vi.fn(), stopPropagation: vi.fn() };
    handler("keydown")(event);
    return event;
  };
  const shortcuts = () => native.invoke.mock.calls.filter(([command, args]) => command === "plugin_panel_event_forward"
    && (args as { event: string }).event === "chemdraft://plugin-panel-shortcut").map(([, args]) => (args as { payload: { commandId: string } }).payload.commandId);
  return { ...harness, stopHost, press, shortcuts, forwardShortcut, hideWindow };
}

describe("the chat window's keys", () => {
  it("puts the keyboard in the text box on the first open, though its page started after the open", async () => {
    const { stopHost } = await openThenStartPage();
    expect(document.activeElement).toBe(container.querySelector(".plugin-canvas-overlay-composer textarea"));
    stopHost();
  });

  it("keeps Copy and Cut of selected conversation text in the window: they never reach the drawing", async () => {
    const { press, shortcuts, stopHost } = await openThenStartPage();
    (document.activeElement as HTMLElement).blur();
    document.getSelection()!.selectAllChildren(container.querySelector(".plugin-canvas-overlay-entry")!);
    for (const key of ["c", "x", "v", "a"]) {
      const event = press({ key, ...mod });
      // Not cancelled either: the window's own Copy (the system's edit command) runs.
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    expect(press({ key: "Insert", ctrlKey: true }).preventDefault).not.toHaveBeenCalled();
    await settle();
    expect(shortcuts()).toEqual([]);
    stopHost();
  });

  it("never sends plain keys, arrows, Delete, Enter or Tab to the drawing with nothing focused", async () => {
    const { press, shortcuts, stopHost } = await openThenStartPage();
    (document.activeElement as HTMLElement).blur();
    for (const key of ["b", "B", "ArrowRight", "ArrowLeft", "Enter", "Tab", "Delete", "Backspace"]) press({ key, code: key });
    press({ key: "ArrowRight", code: "ArrowRight", ...mod });
    await settle();
    expect(shortcuts()).toEqual([]);
    // Other Cmd/Ctrl shortcuts still go to the drawing, as from a panel window, and Undo keeps its route.
    // One at a time: the bridge loads the native API on each press.
    press({ key: "z", ...mod });
    await settle();
    press({ key: "g", ...mod });
    await settle();
    expect(shortcuts()).toEqual(["edit.undo", "layout.group"]);
    stopHost();
  });

  it("keeps Edit > Select All in the window: it selects the conversation, never the drawing", async () => {
    const { forwardShortcut, stopHost } = await openThenStartPage();
    (document.activeElement as HTMLElement).blur();
    await act(async () => window.dispatchEvent(new CustomEvent("chemdraft:native-command", { detail: { commandId: "edit.selectAll" } })));
    expect(forwardShortcut).not.toHaveBeenCalled();
    expect(document.getSelection()!.toString()).toContain("Benzene has six carbons.");
    // Edit > Undo with nothing focused still goes to the drawing.
    await act(async () => window.dispatchEvent(new CustomEvent("chemdraft:native-command", { detail: { commandId: "edit.undo" } })));
    expect(forwardShortcut).toHaveBeenCalledWith("edit.undo");
    stopHost();
  });

  it("Escape collapses with nothing focused, never during composition, and only leaves a focused list", async () => {
    const { forwarded, hideWindow, stopHost } = await openThenStartPage();
    const collapses = () => forwarded.filter(entry => entry.event === OVERLAY_ACTION_EVENT
      && (entry.payload.action as { kind: string }).kind === "collapse").length;
    const escape = (target: Element, init: KeyboardEventInit = {}) =>
      act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init })); });
    const list = container.querySelector<HTMLSelectElement>(".plugin-canvas-overlay-select")!;
    list.focus();
    await escape(list);
    expect(document.activeElement).not.toBe(list);
    expect(hideWindow).not.toHaveBeenCalled();
    await escape(document.body, { isComposing: true });
    expect(hideWindow).not.toHaveBeenCalled();
    await escape(document.body);
    await settle();
    expect(hideWindow).toHaveBeenCalledOnce();
    expect(collapses()).toBe(1);
    stopHost();
  });

  it("carries out the user's own Paste shortcut in the text box: the document's clipboard text is typed there", async () => {
    // Paste rebound to Cmd/Ctrl+Shift+V in Preferences: the live catalog carries it to the window's shortcut bridge.
    const rebound = catalog.map(command => command.id === "clipboard.paste" ? { ...command, shortcut: "CmdOrCtrl+Shift+V" } : command);
    const { context, press, shortcuts, stopHost } = await openThenStartPage(rebound);
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    try {
      vi.mocked(context.pasteText).mockResolvedValueOnce("CCO");
      const field = container.querySelector<HTMLTextAreaElement>(".plugin-canvas-overlay-composer textarea")!;
      expect(document.activeElement).toBe(field);
      const event = press({ key: "V", shiftKey: true, ...mod }, field);
      expect(event.preventDefault).toHaveBeenCalled();
      await settle();
      await settle();
      expect(context.pasteText).toHaveBeenCalledOnce();
      expect(execCommand).toHaveBeenCalledWith("insertText", false, "CCO");
      // The system chord stays the web view's own paste, and neither reaches the drawing.
      expect(press({ key: "v", ...mod }, field).preventDefault).not.toHaveBeenCalled();
      await settle();
      expect(context.pasteText).toHaveBeenCalledOnce();
      expect(shortcuts()).toEqual([]);
    } finally { Reflect.deleteProperty(document, "execCommand"); }
    stopHost();
  });

  it("states the rule in one place", () => {
    const key = (event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey?: boolean; shiftKey?: boolean }) =>
      ({ altKey: false, shiftKey: false, ...event });
    expect(overlayChatKeys.keepsCommand("clipboard.copy")).toBe(true);
    expect(overlayChatKeys.keepsCommand("edit.undo")).toBe(false);
    expect(overlayChatKeys.keepsKey(key({ key: "q", metaKey: false, ctrlKey: false }), "tool.bond")).toBe(true);
    expect(overlayChatKeys.keepsKey(key({ key: "Escape", metaKey: true, ctrlKey: false }), undefined)).toBe(true);
    // A Copy rebound to another chord is still the window's.
    expect(overlayChatKeys.keepsKey(key({ key: "k", metaKey: true, ctrlKey: true }), "clipboard.copy")).toBe(true);
    expect(overlayChatKeys.keepsKey(key({ key: "g", metaKey: false, ctrlKey: true }), "layout.group")).toBe(false);
    expect(overlayChatKeys.keepsKey(key({ key: "z", metaKey: true, ctrlKey: false }), "edit.undo")).toBe(false);
  });

  it("keeps only the system's own C, X, V and A chords: with Alt or Shift they go to the drawing as from a panel", () => {
    const chord = (key: string, extra: { altKey?: boolean; shiftKey?: boolean; metaKey?: boolean } = {}) =>
      ({ key, ctrlKey: !extra.metaKey, metaKey: false, altKey: false, shiftKey: false, ...extra });
    for (const key of ["c", "x", "v", "a", "C", "V"]) {
      expect(overlayChatKeys.keepsKey(chord(key), undefined), key).toBe(true);
      expect(overlayChatKeys.keepsKey(chord(key, { metaKey: true }), undefined), key).toBe(true);
    }
    // Windows and Linux: Ctrl+Alt+C, Ctrl+Alt+Shift+C and Ctrl+Alt+Shift+V are other shortcuts.
    expect(overlayChatKeys.keepsKey(chord("c", { altKey: true }), "layout.centre")).toBe(false);
    expect(overlayChatKeys.keepsKey(chord("C", { altKey: true, shiftKey: true }), "layout.centre")).toBe(false);
    expect(overlayChatKeys.keepsKey(chord("V", { altKey: true, shiftKey: true }), "view.something")).toBe(false);
    expect(overlayChatKeys.keepsKey(chord("A", { shiftKey: true }), "edit.selectNone")).toBe(false);
    // Ctrl/Shift+Insert stay the system's.
    expect(overlayChatKeys.keepsKey(chord("Insert"), undefined)).toBe(true);
    expect(overlayChatKeys.keepsKey({ ...chord("Insert"), ctrlKey: false, shiftKey: true }, undefined)).toBe(true);
    // A command bound to one of those chords that is the chat's own stays the chat's.
    expect(overlayChatKeys.keepsKey(chord("v", { altKey: true }), "clipboard.paste")).toBe(true);
  });
});

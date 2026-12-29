// The one route a panel window and a plugin's chat window use to hand a shortcut to the document.

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forwardPluginPanelEditHistoryCommand, forwardPluginPanelShortcut, PLUGIN_PANEL_SHORTCUT_EVENT } from "./panelShortcutForward";

const native = vi.hoisted(() => ({ invoke: vi.fn(async (_command: string, _args?: unknown) => undefined) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));

beforeEach(() => native.invoke.mockClear());

describe("forwardPluginPanelShortcut", () => {
  it("sends a key press with its key and modifiers", async () => {
    await forwardPluginPanelShortcut("edit.undo", { key: "z", metaKey: true, ctrlKey: false, altKey: false });
    expect(native.invoke).toHaveBeenCalledTimes(1);
    expect(native.invoke).toHaveBeenCalledWith("plugin_panel_event_forward", { event: "chemdraft://plugin-panel-shortcut",
      payload: { commandId: "edit.undo", key: "z", metaKey: true, ctrlKey: false, altKey: false } });
    expect(PLUGIN_PANEL_SHORTCUT_EVENT).toBe("chemdraft://plugin-panel-shortcut");
  });

  it("sends no key for a menu click; the native side reads a missing key as empty", async () => {
    await forwardPluginPanelShortcut("edit.redo");
    const payload = (native.invoke.mock.calls[0]![1] as { payload: Record<string, unknown> }).payload;
    // Tauri sends its arguments as JSON, where an undefined key is left out.
    expect(JSON.parse(JSON.stringify(payload))).toEqual({ commandId: "edit.redo", metaKey: false, ctrlKey: false, altKey: false });
  });

  it("sends a menu's Undo, Redo and Select All without the document-history marker", async () => {
    await forwardPluginPanelEditHistoryCommand("edit.undo:forceDocumentHistory");
    expect((native.invoke.mock.calls[0]![1] as { payload: { commandId: string } }).payload.commandId).toBe("edit.undo");
  });

  it("is the one forward of a shortcut: the chat window uses it and the overlay bridge has no copy", () => {
    const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
    const chat = read("./PluginOverlayWindow.tsx");
    expect(chat).toContain('import { forwardPluginPanelShortcut } from "./panelShortcutForward";');
    expect(chat).toContain("forwardShortcut = forwardPluginPanelShortcut");
    for (const file of ["./overlayWindowBridge.ts", "./PluginOverlayWindow.tsx"]) {
      expect(read(file)).not.toContain("plugin-panel-shortcut\"");
    }
  });
});

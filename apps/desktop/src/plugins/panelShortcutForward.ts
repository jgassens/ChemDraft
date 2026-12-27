import { stripForcedDocumentHistorySuffix } from "../editHistoryRouting";

/** The one route a panel window may use to hand a command to the document (capabilities/plugin-panel.json). */
export const PLUGIN_PANEL_SHORTCUT_EVENT = "chemdraft://plugin-panel-shortcut";

/** The key is sent so the native side can apply its palette key guard; a menu click sends none. */
export async function forwardPluginPanelShortcut(
  commandId: string, event?: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">
): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("plugin_panel_event_forward", {
    event: PLUGIN_PANEL_SHORTCUT_EVENT, payload: { commandId,
      key: event?.key, metaKey: event?.metaKey ?? false, ctrlKey: event?.ctrlKey ?? false, altKey: event?.altKey ?? false }
  });
}

/**
 * Edit ▸ Undo, Redo and Select All from the menu, in the 3D Workshop's panel window. Panels may not route
 * toolset commands, so the command goes the way the panel's own shortcuts go. The native side adds the
 * document-history marker to these commands itself, so the plain command is sent.
 */
export function forwardPluginPanelEditHistoryCommand(commandId: string): Promise<void> {
  return forwardPluginPanelShortcut(stripForcedDocumentHistorySuffix(commandId));
}

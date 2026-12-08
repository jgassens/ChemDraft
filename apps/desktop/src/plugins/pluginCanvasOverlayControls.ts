import type { PluginCanvasOverlayContribution, PluginManifest, PluginOverlayContentSection, PluginPanelSection } from "@chemdraft/plugin-api";

export const OVERLAY_BUSY_MESSAGE = "Wait for the current request to finish, or press Stop.";
export const OVERLAY_PROMPT_DISABLED_MESSAGE = "This prompt is unavailable. Check the controls above.";
export const ASSISTANT_STOP_COMMAND_ID = "plugin.assistant.stop";

/** Allow the installed Assistant to clear its worker-side run state before host cancellation. */
export function assistantOverlayStopCommand(manifest: PluginManifest | undefined): string | undefined {
  if (manifest?.id === "org.chemdraft.assistant" &&
    manifest.contributes.commands.some(command => command.id === ASSISTANT_STOP_COMMAND_ID)) {
    return ASSISTANT_STOP_COMMAND_ID;
  }
  return undefined;
}

// The host synthesizes the internal prompt section from setContent's prompt override.
// Public content sections never admit a second composer or plugin-supplied prompt controls.
export type CanvasOverlayDraftRestore = { readonly text: string };
type CanvasOverlayPrompt = Extract<PluginPanelSection, { kind: "prompt" }>;
export type CanvasOverlayContentSection = PluginOverlayContentSection | CanvasOverlayPrompt;

export function canvasOverlayPrompt(overlay: PluginCanvasOverlayContribution, content: readonly CanvasOverlayContentSection[]): CanvasOverlayPrompt {
  const live = content.find(section => section.kind === "prompt" && section.id === overlay.prompt.id);
  return { ...(live?.kind === "prompt" ? live : overlay.prompt), commandId: overlay.commandId };
}

/** The overlay command is Send. Its opener is the owned, unambiguous same-title Plugins menu. */
export function pluginCanvasOverlayOpenCommand(manifest: PluginManifest, overlayId: string): string | undefined {
  const overlay = manifest.contributes.canvasOverlays?.find(item => item.id === overlayId);
  if (!overlay) return undefined;
  const title = (value: string) => value.trim().replace(/(?:…|\.{3})$/, "").trim();
  const candidates = new Set(manifest.contributes.menus.filter(menu => menu.location === "plugins"
    && title(menu.title) === title(overlay.title) && menu.commandId !== overlay.commandId
    && manifest.contributes.commands.some(command => command.id === menu.commandId)).map(menu => menu.commandId));
  return candidates.size === 1 ? [...candidates][0] : undefined;
}

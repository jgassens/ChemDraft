import { PluginCanvasOverlayHeaderSectionId, type PluginCanvasOverlayContribution, type PluginManifest, type PluginOverlayContentSection, type PluginOverlaySecondSelect, type PluginPanelReport, type PluginPanelSection } from "@chemdraft/plugin-api";

export const OVERLAY_BUSY_MESSAGE = "Wait for the current request to finish, or press Stop.";
export const OVERLAY_PROMPT_DISABLED_MESSAGE = "This prompt is unavailable. Check the controls above.";
/** The icon's opening could not start the plugin (its opener failed). */
export const OVERLAY_INITIALIZATION_ERROR = "The assistant could not be opened. Collapse and reopen it to try again.";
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
/** `secondSelect` exists only here: no manifest or panel report can declare one. */
export type CanvasOverlayPrompt = Extract<PluginPanelSection, { kind: "prompt" }> & { secondSelect?: PluginOverlaySecondSelect };
export type CanvasOverlayContentSection = PluginOverlayContentSection | CanvasOverlayPrompt;

export function canvasOverlayPrompt(overlay: PluginCanvasOverlayContribution, content: readonly CanvasOverlayContentSection[]): CanvasOverlayPrompt {
  const live = content.find(section => section.kind === "prompt" && section.id === overlay.prompt.id);
  return { ...(live?.kind === "prompt" ? live : overlay.prompt), commandId: overlay.commandId };
}

type ActionsSection = Extract<PluginPanelSection, { kind: "actions" }>;

/** Every overlay control as panel sections, for the shared action resolver: the live prompt,
 * header actions as section "header", and each card as an actions section whose toggle is a button. */
export function canvasOverlayActionReport(overlay: PluginCanvasOverlayContribution,
  content: readonly CanvasOverlayContentSection[]): PluginPanelReport {
  const header: ActionsSection[] = overlay.headerActions?.length ? [{ kind: "actions", id: PluginCanvasOverlayHeaderSectionId,
    buttons: overlay.headerActions.map(action => ({ id: action.id, label: action.label, commandId: action.commandId,
      disabled: false, tone: "default" })) }] : [];
  const sections = content.flatMap((section): PluginPanelSection[] => {
    if (section.kind === "prompt") return [];
    if (section.kind !== "card") return [section];
    const buttons: ActionsSection["buttons"] = [
      ...(section.toggle ? [{ id: section.toggle.id, label: section.title, commandId: section.toggle.commandId,
        ...(section.toggle.payload === undefined ? {} : { payload: section.toggle.payload }),
        disabled: section.toggle.disabled ?? false, tone: "default" as const }] : []),
      ...(section.buttons ?? [])];
    return buttons.length ? [{ kind: "actions", id: section.id, buttons }] : [];
  });
  return { title: overlay.title, sections: [canvasOverlayPrompt(overlay, content), ...header, ...sections] };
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

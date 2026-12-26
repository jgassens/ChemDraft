import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";

/**
 * Linux and Windows plugin panel: a select's list is a popup opened as the press that asked for it
 * is still being handled. On Linux it is a popup window of the application, and the native side holds
 * that loss back while it is open (`held_step` in palette_key_guard_state.rs). On Windows (WebView2)
 * the native side also skips refocusing the web view for a select press
 * (`plugin_panel_refocuses_webview` in lib.rs). The page's part, on both: a refused acquisition
 * (`clearInteraction`) blurs the focused control, and blurring a select closes its list, so a
 * select pressed a moment ago is left focused. Nothing here changes who owns the keyboard; the
 * refusal stands, and the next press asks again. macOS is not protected: AppKit tracks its own menu.
 */
export const SELECT_MENU_GRACE_MS = 2_000;

/** A select that opens a popup list: not disabled, not a list box (`multiple` or `size` over 1). */
export function opensDropdownMenu(control: Element | null | undefined): control is HTMLSelectElement {
  return control instanceof HTMLSelectElement && !control.disabled && !control.multiple && control.size <= 1;
}

/** Whether `active`, the focused control, is a select pressed at `pressedAt` whose list may be open. */
export function keepsSelectMenuOpen(
  platform: ShortcutPlatform, active: Element | null, pressedAt: number | undefined, now: number
): boolean {
  return (platform === "linux" || platform === "windows") && pressedAt !== undefined && opensDropdownMenu(active) &&
    now - pressedAt < SELECT_MENU_GRACE_MS;
}

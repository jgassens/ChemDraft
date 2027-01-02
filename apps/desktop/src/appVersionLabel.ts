// The detection keyboardShortcuts.ts wraps as detectDesktopShortcutPlatform(), taken from the engine
// directly so the About window does not load the whole command registry.
import { detectShortcutPlatform, type ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { WEB_DEMO } from "./webDemo/flag";

/**
 * The plain version as the running build shows it on every platform. Mirrors `display_version` in src-tauri/src/lib.rs.
 */
export function versionLabel(version: string): string {
  return version;
}

/**
 * The document window title. macOS, Windows and the browser keep "Name — ChemDraft"; the Linux
 * desktop build names its plain version ("Name — ChemDraft 1.2.3"), as Rust's main_window_title
 * does before a document is open. Pass "web" for the browser build. The public browser demo says so.
 */
export function documentWindowTitle(
  documentName: string,
  dirty: boolean,
  worktreeLabel: string,
  version: string,
  platform: ShortcutPlatform | "web" = detectShortcutPlatform(),
  productName = "ChemDraft"
): string {
  if (WEB_DEMO) return `${documentName}${dirty ? " •" : ""} — ChemDraft browser demo`;
  const product = platform === "linux" ? productName + " " + versionLabel(version) : productName;
  return `${documentName}${dirty ? " •" : ""} — ${product}${worktreeLabel ? ` — ${worktreeLabel}` : ""}`;
}

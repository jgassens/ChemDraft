/**
 * How each window's page answers a file drag (`installDropNavigationGuard`, installed by main.tsx before React).
 * The document window takes files outside modal dialogs. A plugin's chat window (`?window=pluginOverlay`) answers as
 * the document page does while its overlay takes files: on WebKitGTK the page's answer reaches the drag's source, so
 * a chat that takes files must not say "none". Every other window (palettes, popovers, dialogs) refuses files.
 * Kept small: main.tsx imports it statically.
 */

import type { DropGuardOptions } from "./dropNavigationGuard";

let chatTakesFiles = false;

/** Set by the chat window's page from its state: whether its overlay takes files (an `attachments` part). */
export function setOverlayWindowTakesFiles(takes: boolean): void {
  chatTakesFiles = takes;
}

export function overlayWindowTakesFiles(): boolean {
  return chatTakesFiles;
}

/** The drop guard's options for a page, by its `?window=` kind (null for the document window). */
export function windowDropOptions(
  windowKind: string | null, blockedByModalDialog: (target: EventTarget | null) => boolean,
  takesFiles: () => boolean = overlayWindowTakesFiles
): DropGuardOptions {
  if (windowKind === null) return { acceptsFiles: target => !blockedByModalDialog(target) };
  if (windowKind === "pluginOverlay") return { acceptsFiles: () => takesFiles() };
  return {};
}

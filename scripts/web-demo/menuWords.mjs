/**
 * The words no menu of the browser demo may hold: what the demo leaves out
 * (apps/desktop/src/webDemo/hiddenCommands.ts). scripts/smoke-web-demo.mjs applies them to every menu item it
 * opens. A function of its argument, so that scripts/build-web-demo.test.ts can feed it.
 */

/** Refused anywhere in an item's text, in any case. An item's text may carry its shortcut after its name. */
export const FORBIDDEN_MENU_WORDS = ["Preferences", "Plugins", "Insert Table", "Customize", "3D Debugger", "Tour"];

/**
 * "Settings" is refused only as the whole name of an item, because View > Toolbars has "Drawn Structure Settings", a
 * panel that works. The name may end in "…" or "...", and a shortcut may follow it ("Settings…⌘," or "Settings…Ctrl+,").
 */
const SETTINGS_ITEM = /^Settings\s*(?:…|\.{3})?\s*(?:(?:(?:[⌘⌃⌥⇧]|Ctrl|Cmd|Alt|Option|Shift|Meta)\+?)+\S*|F\d{1,2})?$/i;

/** The forbidden word that a menu item's text holds, or undefined. */
export function forbiddenMenuWord(text) {
  const trimmed = text.trim();
  if (SETTINGS_ITEM.test(trimmed)) return "Settings";
  return FORBIDDEN_MENU_WORDS.find(word => trimmed.toLowerCase().includes(word.toLowerCase()));
}

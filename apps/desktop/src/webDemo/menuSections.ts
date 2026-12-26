import type { AppMenuItem, AppMenuSection } from "../appMenu";
import { detectUndoKeyHost, SAFARI_MAC_UNDO_KEYS, type UndoKeyHost } from "./text";

const cache = new WeakMap<readonly AppMenuSection[], AppMenuSection[]>();

function withKeys(item: AppMenuItem): AppMenuItem {
  if (item.kind === "submenu") return { ...item, items: item.items.map(withKeys) };
  if (item.kind !== "command") return item;
  if (item.id === "edit.undo") return { ...item, shortcut: SAFARI_MAC_UNDO_KEYS.undo };
  if (item.id === "edit.redo") return { ...item, shortcut: SAFARI_MAC_UNDO_KEYS.redo };
  return item;
}

/**
 * The demo's menu sections. Unchanged (the same object) unless this is Safari on a Mac, where Cmd+Z never reaches the
 * page: there only the Undo and Redo items name the Ctrl keys the page takes. The copy is cached per input.
 */
export function webDemoMenuSections(
  sections: AppMenuSection[],
  host: UndoKeyHost = detectUndoKeyHost()
): AppMenuSection[] {
  if (!host.mac || !host.safari) return sections;
  let out = cache.get(sections);
  if (!out) {
    out = sections.map(section => ({ ...section, items: section.items.map(withKeys) }));
    cache.set(sections, out);
  }
  return out;
}

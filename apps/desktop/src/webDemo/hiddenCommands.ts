/**
 * What the browser demo leaves out: commands that cannot work, or are broken, in a browser page.
 * AGENTS.md section 10: they are removed from every menu, toolbar and shortcut, never shown disabled.
 *
 * The ids are literals on purpose: shared files import this module, and it must import nothing from
 * the app (see `flag.ts`). `webDemo.test.ts` checks each one against the app's own command.
 */
export const WEB_DEMO_HIDDEN_COMMAND_IDS = [
  "table.insertDialog",
  "view.customizeToolbars",
  "view.customizeMainToolbar",
  "view.togglePreferences",
  "view.openKeyboardPreferences",
  "view.toggle3dDebugger",
  "plugins.manage",
  "plugins.showUpdates",
  "plugins.vibeCodeStarter",
  "plugins.saveVibeCodeStarter",
  // Analyze > Bundled Plugins...
  "plugin.runtime.showDiagnostics",
  // Online structure search would send a structure to another site.
  "search.pubchem",
  "search.reaxys",
  "help.showTour",
  "help.tour.openSample",
  "app.checkForUpdates",
  // Name to Structure belongs to a plugin the demo cannot install.
  "plugin.opsinNameToStructure.convert",
  // Reaction conditions need the desktop dialog window.
  "arrow.conditions",
  // The 3D Workshop is off in the demo, so no molecule shows a live model to draw from.
  "structure.model3d.drawView"
] as const;

let hidden: ReadonlySet<string> | undefined;

/** The demo list as a set, made on first use so that this module does nothing when it is loaded. */
export function webDemoHiddenCommandIds(): ReadonlySet<string> {
  return hidden ??= new Set(WEB_DEMO_HIDDEN_COMMAND_IDS);
}

let combined: WeakMap<ReadonlySet<string>, ReadonlySet<string>> | undefined;

/** `base` plus the demo list. Always the same set for the same `base`, so React state and memos stay quiet. */
export function withWebDemoHiddenCommandIds(base: ReadonlySet<string> = webDemoHiddenCommandIds()): ReadonlySet<string> {
  if (WEB_DEMO_HIDDEN_COMMAND_IDS.every(id => base.has(id))) return base;
  combined ??= new WeakMap();
  let all = combined.get(base);
  if (!all) {
    all = new Set([...base, ...webDemoHiddenCommandIds()]);
    combined.set(base, all);
  }
  return all;
}

interface MenuEntry {
  readonly kind: string;
  readonly commandId?: string;
  readonly items?: readonly MenuEntry[];
}

/**
 * Menu items without the hidden commands, without submenus that lost all their items, and without a
 * leading, trailing or doubled separator. Works for the menu bar and for the canvas right-click menu.
 */
export function withoutHiddenMenuItems<T extends { readonly kind: string }>(
  items: readonly T[], hiddenIds: ReadonlySet<string>
): T[] {
  const kept: T[] = [];
  for (const item of items) {
    const entry: MenuEntry = item;
    if (entry.kind === "separator") {
      if (kept.length > 0 && kept[kept.length - 1]!.kind !== "separator") kept.push(item);
    } else if (entry.kind === "submenu") {
      const children = withoutHiddenMenuItems(entry.items ?? [], hiddenIds);
      if (children.length > 0) kept.push({ ...item, items: children });
    } else if (entry.commandId === undefined || !hiddenIds.has(entry.commandId)) {
      kept.push(item);
    }
  }
  if (kept[kept.length - 1]?.kind === "separator") kept.pop();
  return kept;
}

/**
 * The menu bar as the demo shows it: every item filtered, empty menus (Tools, Plugins) gone, and no
 * shortcut hint beside New, because the browser keeps Cmd/Ctrl+N for a new browser window.
 */
export function webDemoMenuSections<S extends { items: { readonly kind: string }[] }>(
  sections: readonly S[], unavailable: ReadonlySet<string> | undefined
): S[] {
  const hiddenIds = withWebDemoHiddenCommandIds(unavailable);
  return sections
    .map(section => ({
      ...section,
      items: withoutHiddenMenuItems(section.items, hiddenIds).map(item =>
        (item as MenuEntry).commandId === "document.new"
          ? { ...item, shortcut: undefined, accelerator: undefined } : item)
    }))
    .filter(section => section.items.length > 0);
}

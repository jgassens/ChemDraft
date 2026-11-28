import {
  applyToolsetLayoutState,
  toolsetItemCustomizationId,
  type ToolsetDefinition,
  type ToolsetItemDefinition,
  type ToolsetLayoutState,
  type UserToolsetOverride
} from "@chemdraft/toolset-registry";
import type { ToolbarProfileName } from "./toolbarProfileName";

const MAIN_TOOLSET_ID = "core.main";
const MAIN_ITEMS_GROUP_ID = "core.main.items";

/**
 * The Main toolbar of the `molecule-drawing` profile, in display order. Everything else on Main is hidden.
 * The Document Zoom widget is four cells wide on the first row (Zoom Out, the two-cell percentage menu,
 * Zoom In); the four cells under it hold Select, Lasso, Eraser and Charges, so the zoom group is four
 * buttons wide with no empty cell beside or below Zoom In. Then a divider, Undo over Redo in one column
 * of their own (students who do not know Cmd+Z find them beside the view controls, apart from both the
 * selection and the drawing tools), a second divider, and the drawing tools, which fill both rows column
 * by column (only the last column may end with an empty cell).
 */
export const MOLECULE_DRAWING_MAIN_ITEM_IDS = [
  "widget.core.documentZoom",
  "tool.select",
  "tool.lasso",
  "tool.eraser",
  "tool.charge",
  "core.main.divider.1",
  "edit.undo",
  "edit.redo",
  "core.main.divider.2",
  "tool.bond",
  "tool.wedgeBond",
  "tool.hashedBond",
  "tool.dashedBond",
  "tool.boldBond",
  "tool.doubleBond",
  "tool.chain",
  "tool.benzene",
  "structure.cleanup2d"
] as const;

/** Added to Main from this toolset (with its flyout), since the shipped Main has no Chain button. */
const CHAIN_SOURCE_TOOLSET_ID = "core.structure";
const CHAIN_COMMAND_ID = "tool.chain";

/**
 * Shell commands (commands.ts, not in any toolset) the profile adds to Main as buttons, as the Customize
 * gallery adds them. Title, icon and shortcut mirror the shell command; on screen the live command (via
 * the palette's command overrides) supplies enablement, so each is disabled when there is nothing to
 * undo or redo.
 */
const SHELL_COMMAND_ITEMS: readonly { commandId: string; title: string; icon: string; shortcut: string }[] = [
  { commandId: "edit.undo", title: "Undo", icon: "undo", shortcut: "Cmd+Z" },
  { commandId: "edit.redo", title: "Redo", icon: "redo", shortcut: "Shift+Cmd+Z" }
];
/** The shell command ids the profile adds; the profile's own layout must accept them as known commands. */
export const MOLECULE_DRAWING_SHELL_COMMAND_IDS: ReadonlySet<string> = new Set(SHELL_COMMAND_ITEMS.map(item => item.commandId));
const ADDED_ITEM_IDS: ReadonlySet<string> = new Set([CHAIN_COMMAND_ID, ...MOLECULE_DRAWING_SHELL_COMMAND_IDS]);

function shellCommandItem<TIcon extends string, TAssetName extends string>(
  { commandId, title, icon, shortcut }: (typeof SHELL_COMMAND_ITEMS)[number]
): ToolsetItemDefinition<TIcon, TAssetName> {
  return {
    id: commandId,
    commandId,
    kind: "button",
    title,
    label: title,
    icon: icon as TIcon,
    shortcutDisplay: shortcut,
    primary: { type: "command", commandId },
    submenu: null,
    tooltip: { title, shortcut },
    layout: { colSpan: 1, rowSpan: 1 }
  };
}

/**
 * The profile as ordinary toolbar customization: Main's hidden items, item order and the Chain, Undo
 * and Redo additions, and every other core toolset hidden. Plugin and user toolsets are untouched.
 */
export function toolbarProfileLayoutState<TIcon extends string, TAssetName extends string>(
  profile: ToolbarProfileName,
  toolsets: readonly ToolsetDefinition<TIcon, TAssetName>[]
): ToolsetLayoutState<TIcon, TAssetName> {
  switch (profile) {
    case "molecule-drawing":
      return moleculeDrawingLayoutState(toolsets);
  }
}

/**
 * The toolset visibility the profile sets, by toolset id (empty without a profile). These are defaults:
 * a saved layout must never record them as the user's choice (see `mergeVisibilityIntoLayoutState`).
 */
export function toolbarProfileVisibility<TIcon extends string, TAssetName extends string>(
  profile: ToolbarProfileName | undefined,
  toolsets: readonly ToolsetDefinition<TIcon, TAssetName>[]
): ReadonlyMap<string, boolean> {
  if (profile === undefined) return new Map();
  return new Map(toolbarProfileLayoutState(profile, toolsets).toolsetOverrides
    .filter((override): override is UserToolsetOverride & { visible: boolean } => override.visible !== undefined)
    .map(override => [override.toolsetId, override.visible]));
}

/**
 * The toolsets a build starts from: `toolsets` itself without a profile, else the profile applied
 * through the same layout machinery as user customization. A user's saved layout applies on top.
 */
export function applyToolbarProfile<TIcon extends string, TAssetName extends string>(
  toolsets: ToolsetDefinition<TIcon, TAssetName>[],
  profile: ToolbarProfileName | undefined
): ToolsetDefinition<TIcon, TAssetName>[] {
  if (profile === undefined) return toolsets;
  return applyToolsetLayoutState<TIcon, TAssetName>(toolsets, toolbarProfileLayoutState(profile, toolsets), {
    additionalCommandIds: MOLECULE_DRAWING_SHELL_COMMAND_IDS,
    onUnknownCommand: "throw"
  });
}

function moleculeDrawingLayoutState<TIcon extends string, TAssetName extends string>(
  toolsets: readonly ToolsetDefinition<TIcon, TAssetName>[]
): ToolsetLayoutState<TIcon, TAssetName> {
  const main = toolsets.find(toolset => toolset.id === MAIN_TOOLSET_ID);
  const mainGroup = main?.groups.find(group => group.id === MAIN_ITEMS_GROUP_ID);
  if (!main || !mainGroup) {
    throw new Error(`Toolbar profile "molecule-drawing" needs the "${MAIN_ITEMS_GROUP_ID}" group of "${MAIN_TOOLSET_ID}".`);
  }
  const chain = toolsets.find(toolset => toolset.id === CHAIN_SOURCE_TOOLSET_ID)?.groups
    .flatMap(group => group.items)
    .find(item => toolsetItemCustomizationId(item) === CHAIN_COMMAND_ID);
  if (!chain) {
    throw new Error(`Toolbar profile "molecule-drawing" needs "${CHAIN_COMMAND_ID}" in "${CHAIN_SOURCE_TOOLSET_ID}".`);
  }

  const mainIds = main.groups.flatMap(group => group.items.map(toolsetItemCustomizationId))
    .filter((id): id is string => id !== undefined);
  const kept = new Set<string>(MOLECULE_DRAWING_MAIN_ITEM_IDS);
  const missing = MOLECULE_DRAWING_MAIN_ITEM_IDS.filter(id => !ADDED_ITEM_IDS.has(id) && !mainIds.includes(id));
  if (missing.length > 0) {
    throw new Error(`Toolbar profile "molecule-drawing" names Main items the manifest no longer has: ${missing.join(", ")}.`);
  }

  const mainOverride: UserToolsetOverride = {
    toolsetId: MAIN_TOOLSET_ID,
    itemAdditions: [
      { groupId: MAIN_ITEMS_GROUP_ID, item: structuredClone(chain) },
      ...SHELL_COMMAND_ITEMS.map(item => ({ groupId: MAIN_ITEMS_GROUP_ID, item: shellCommandItem<TIcon, TAssetName>(item) }))
    ],
    itemOrder: { [MAIN_ITEMS_GROUP_ID]: [...MOLECULE_DRAWING_MAIN_ITEM_IDS] },
    hiddenCommandIds: mainIds.filter(id => !kept.has(id))
  };
  const hiddenToolsets: UserToolsetOverride[] = toolsets
    .filter(toolset => toolset.source === "core" && toolset.id !== MAIN_TOOLSET_ID)
    .map(toolset => ({ toolsetId: toolset.id, visible: false }));

  return { version: 1, toolsetOverrides: [mainOverride, ...hiddenToolsets], userToolsets: [] };
}

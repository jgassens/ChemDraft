import {
  ToolsetRegistry,
  isValidToolsetCommandId
} from "@chemdraft/toolset-registry";
import type { CommandDefinition } from "@chemdraft/plugin-host";
import { interactive3dName } from "../appMenu";
import { allPaletteCommands, structureInteractive3dCommandId, type CommandSpec } from "../commands";
import { createDesktopToolsetRegistry, desktopToolsets, desktopToolsetRegistry, PLUGIN_COMMAND_WITHOUT_HANDLER, type DesktopToolsetDefinition, type DesktopToolsetRegistry } from "../toolsets";
import { SHELL_COMMAND_IDS } from "../shellCommandIds";
import { WEB_DEMO } from "../webDemo/flag";

// The old window had no toolbar picture of its own, so the demo drops the Workshop's too.
function demoCommands(commands: CommandSpec[]): CommandSpec[] {
  return commands.map(command => command.id === structureInteractive3dCommandId
    ? { ...command, title: interactive3dName(), assetName: undefined } : command);
}

/** The demo's toolbars, including buttons a saved layout added, under the old window's name. */
function demoRegistry(registry: DesktopToolsetRegistry): DesktopToolsetRegistry {
  const title = interactive3dName();
  return new ToolsetRegistry(registry.listToolsets().map((toolset): DesktopToolsetDefinition => ({
    ...toolset,
    groups: toolset.groups.map(group => ({
      ...group,
      items: group.items.map(item => item.commandId === structureInteractive3dCommandId
        ? { ...item, title, label: title, assetName: undefined, tooltip: { ...item.tooltip, title } } : item)
    }))
  })));
}

/**
 * The data brain for toolbars: it composes the effective toolset set from three inputs —
 * the core manifest, live plugin contributions, and the user's saved layout state — into
 * immutable ToolsetRegistry snapshots. Consumers (MainWindow's toolsetRegistry state, the
 * palettes, the menu model) follow `onDidChange` and read the latest `registry()`.
 *
 * Unknown commands in persisted layout state are pruned rather than thrown, so a layout
 * that references a since-removed plugin command degrades with a warning instead of
 * crashing startup.
 */
export interface ToolbarCatalog {
  registry(): DesktopToolsetRegistry;
  /** Core ∪ plugin toolsets BEFORE the user's layout state — what the Customize editor re-applies its
   *  draft on top of. */
  baseToolsets(): readonly DesktopToolsetDefinition[];
  baseCommands(): readonly CommandSpec[];
  setPluginToolsets(toolsets: readonly DesktopToolsetDefinition[], commandsWithHandlers?: readonly CommandDefinition[]): void;
  setLayoutState(state: unknown): void;
  warnings(): readonly string[];
  onDidChange(listener: () => void): () => void;
}

export function createToolbarCatalog(): ToolbarCatalog {
  let pluginToolsets: readonly DesktopToolsetDefinition[] = [];
  let baseCommands = allPaletteCommands(desktopToolsetRegistry);
  if (WEB_DEMO) baseCommands = demoCommands(baseCommands);
  let additionalCommandIds = SHELL_COMMAND_IDS;
  let layoutState: unknown;
  let warningList: readonly string[] = [];
  const listeners = new Set<() => void>();

  const build = (state: unknown): DesktopToolsetRegistry => {
    const warnings: string[] = [];
    const registry = createDesktopToolsetRegistry(state, additionalCommandIds, pluginToolsets, warning => {
      warnings.push(warning);
      console.warn(warning);
    });
    warningList = warnings;
    return WEB_DEMO ? demoRegistry(registry) : registry;
  };

  let snapshot = build(layoutState);

  const rebuild = (state: unknown) => {
    snapshot = build(state);
    layoutState = state;
    listeners.forEach((listener) => listener());
  };

  return {
    registry: () => snapshot,
    baseToolsets: () => [...desktopToolsets, ...pluginToolsets],
    baseCommands: () => baseCommands,
    setPluginToolsets(toolsets, commandsWithHandlers = []) {
      pluginToolsets = [...toolsets];
      const paletteCommands = allPaletteCommands(new ToolsetRegistry([...desktopToolsets, ...pluginToolsets]));
      const commandsById = new Map(paletteCommands.map(command => [command.id, command]));
      const pluginCommands = commandsWithHandlers.filter(command => command.source === "plugin" && isValidToolsetCommandId(command.id));
      const pluginCommandIds = new Set(pluginCommands.map(command => command.id));
      for (const command of paletteCommands) {
        if (command.source === "plugin" && !pluginCommandIds.has(command.id)) {
          commandsById.set(command.id, { ...command, enabled: false, disabledReason: PLUGIN_COMMAND_WITHOUT_HANDLER });
        }
      }
      for (const command of pluginCommands) {
        const presentation = commandsById.get(command.id);
        commandsById.set(command.id, {
          ...command,
          ...presentation,
          icon: presentation?.icon ?? "plugin",
          enabled: command.enabled,
          disabledReason: command.enabled === false ? presentation?.disabledReason ?? "Plugin command unavailable" : undefined
        });
      }
      baseCommands = [...commandsById.values()];
      if (WEB_DEMO) baseCommands = demoCommands(baseCommands);
      additionalCommandIds = new Set([...SHELL_COMMAND_IDS, ...pluginCommandIds]);
      rebuild(layoutState);
    },
    setLayoutState(state) {
      rebuild(state);
    },
    warnings: () => warningList,
    onDidChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

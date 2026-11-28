import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CommandSpec } from "./commands";
import { createLayerActions, createQuickActions } from "./commands";
import { createPhase4Document } from "./documentWorkflow";
import { withStandaloneDrawingToolCommands } from "./drawingTools";
import { applyKeybindingSchemeToCommands } from "./keybindingScheme";
import { createDesktopShortcutRegistry } from "./keyboardShortcuts";
import { mainWindowShortcutCommands } from "./MainWindow";
import { SHELL_COMMAND_IDS } from "./shellCommandIds";
import { toolbarProfileLayoutState } from "./toolbars/toolbarProfile";
import { createDesktopToolsetRegistry, desktopToolsets, getToolsetCommandSpecs } from "./toolsets";

type Platform = "macos" | "windows" | "linux";
type KeyPress = { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };

const UNDO: Record<Platform, KeyPress> = {
  macos: { key: "z", metaKey: true },
  windows: { key: "z", ctrlKey: true },
  linux: { key: "z", ctrlKey: true }
};
const REDO: Record<Platform, KeyPress[]> = {
  macos: [{ key: "z", metaKey: true, shiftKey: true }],
  windows: [{ key: "z", ctrlKey: true, shiftKey: true }, { key: "y", ctrlKey: true }],
  linux: [{ key: "z", ctrlKey: true, shiftKey: true }, { key: "y", ctrlKey: true }]
};

/**
 * MainWindow's production path: the history-aware quick actions plus toolCommandSpecs from a live
 * registry whose Main carries Undo and Redo buttons, through mainWindowShortcutCommands and
 * createDesktopShortcutRegistry. A key press "dispatches" the command the registry resolves.
 */
function dispatcherFor(toolCommandSpecs: readonly CommandSpec[], history: { canUndo: boolean; canRedo: boolean }, platform: Platform) {
  const document = createPhase4Document("History shortcuts");
  const commands = mainWindowShortcutCommands({
    quickActions: createQuickActions(document, undefined, history),
    layerActions: createLayerActions(document),
    toolCommandSpecs
  }, undefined, platform);
  const registry = createDesktopShortcutRegistry(commands, { platform });
  const invoked: string[] = [];
  return {
    registry,
    invoked,
    press(press: KeyPress) {
      const commandId = registry.resolve(press);
      if (commandId) invoked.push(commandId);
    },
    bindingsOf(commandId: string) {
      return registry.list().filter(shortcut => shortcut.commandId === commandId);
    }
  };
}

function expectHistoryShortcuts(toolCommandSpecs: readonly CommandSpec[]) {
  // The precondition the finding is about: the toolbar copies are enabled and carry the shortcuts.
  for (const id of ["edit.undo", "edit.redo"]) {
    const toolbarCopy = toolCommandSpecs.find(command => command.id === id);
    expect(toolbarCopy).toBeDefined();
    expect(toolbarCopy!.enabled).not.toBe(false);
    expect(toolbarCopy!.shortcut ?? toolbarCopy!.defaultShortcut).toBeTruthy();
  }
  for (const platform of ["macos", "windows", "linux"] as const) {
    const empty = dispatcherFor(toolCommandSpecs, { canUndo: false, canRedo: false }, platform);
    expect(empty.bindingsOf("edit.undo")).toEqual([]);
    expect(empty.bindingsOf("edit.redo")).toEqual([]);
    empty.press(UNDO[platform]);
    REDO[platform].forEach(press => empty.press(press));
    expect(empty.invoked).toEqual([]);

    const live = dispatcherFor(toolCommandSpecs, { canUndo: true, canRedo: true }, platform);
    // One binding per chord: the quick-action copy only (Ctrl+Y is the redo alternate off macOS).
    expect(live.bindingsOf("edit.undo")).toHaveLength(1);
    expect(live.bindingsOf("edit.redo")).toHaveLength(REDO[platform].length);
    live.press(UNDO[platform]);
    expect(live.invoked).toEqual(["edit.undo"]);
    for (const press of REDO[platform]) {
      live.invoked.length = 0;
      live.press(press);
      expect(live.invoked).toEqual(["edit.redo"]);
    }
  }
}

describe("undo/redo shortcuts with Undo and Redo on a toolbar", () => {
  it("follow history when the buttons were added from the Customize gallery", () => {
    // The molecule-drawing profile's additions applied as an ordinary saved customization.
    const registry = createDesktopToolsetRegistry(
      toolbarProfileLayoutState("molecule-drawing", desktopToolsets), SHELL_COMMAND_IDS, [], () => undefined, desktopToolsets
    );
    expectHistoryShortcuts(applyKeybindingSchemeToCommands(withStandaloneDrawingToolCommands(getToolsetCommandSpecs(registry))));
  });

  describe("in the molecule-drawing (game) build", () => {
    let game: typeof import("./toolsets");
    let gameShell: typeof import("./shellCommandIds");
    let gameDrawingTools: typeof import("./drawingTools");
    beforeAll(async () => {
      vi.stubEnv("CHEMDRAFT_TOOLBAR_PROFILE", "molecule-drawing");
      Object.assign(import.meta.env, { CHEMDRAFT_TOOLBAR_PROFILE: "molecule-drawing" });
      vi.resetModules();
      game = await import("./toolsets");
      gameShell = await import("./shellCommandIds");
      gameDrawingTools = await import("./drawingTools");
    });
    afterAll(() => {
      vi.unstubAllEnvs();
      Reflect.deleteProperty(import.meta.env, "CHEMDRAFT_TOOLBAR_PROFILE");
      vi.resetModules();
    });

    it("follow history with the profile's Undo and Redo buttons", () => {
      const registry = game.createDesktopToolsetRegistry(undefined, gameShell.SHELL_COMMAND_IDS, [], () => undefined);
      expectHistoryShortcuts(applyKeybindingSchemeToCommands(
        gameDrawingTools.withStandaloneDrawingToolCommands(game.getToolsetCommandSpecs(registry))
      ));
    });
  });
});

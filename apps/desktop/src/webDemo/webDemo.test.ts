// What the browser demo leaves out, and that the ordinary build keeps every one of those things.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToolsetRegistry } from "@chemdraft/toolset-registry";
import {
  buildAppMenuModel, flattenAppMenuCommands, PLUGIN_MANAGER_COMMAND_ID, PLUGIN_UPDATES_COMMAND_ID,
  type AppMenuContext, type AppMenuItem, type AppMenuSection, type PluginAppMenuItem
} from "../appMenu";
import { APP_CHECK_FOR_UPDATES_COMMAND_ID } from "../appUpdates";
import { documentWindowTitle } from "../appVersionLabel";
import { buildObjectCanvasMenu, pageCanvasMenu, type CanvasMenuItem } from "../canvasContextMenuModel";
import {
  allShellCommands, KEYBOARD_PREFERENCES_COMMAND_ID, structureInteractive3dCommandId, type CommandSpec
} from "../commands";
import { VIBE_CODE_SAVE_COMMAND_ID } from "../commands/vibeCodeStarter";
import { createPhase4Document } from "../documentWorkflow";
import { shouldUseLegacyInteractive3dWorkspace } from "../documentWindow/browserGates";
import { createDefaultToolsetPositions, defaultToolsetPosition } from "../documentWindow/toolsetPositions";
import { buildPluginMenuItems, PLUGIN_DIAGNOSTICS_COMMAND_ID } from "../plugins/pluginMenuModel";
import { NAME_TO_STRUCTURE_COMMAND_ID } from "../plugins/officialPluginMenus";
import { sessionUnavailableCommandIds } from "../sessionUnavailableCommands";
import { createTableCommands } from "../tableCommands";
import { createToolbarCatalog } from "../toolbars/toolbarCatalog";
import {
  desktopToolsetRegistry, getToolbarsMenuModel, getToolsetPaletteGroups, sessionAvailableRegistry, type DesktopToolsetDefinition, type DesktopToolsetRegistry
} from "../toolsets";
import { webDemoMenuBarInvoke } from "./menuBarPaste";
import { SHOW_TOUR_COMMAND, TOUR_SAMPLE_COMMAND } from "../tour/tourCommands";
import { WEB_DEMO_HIDDEN_COMMAND_IDS, withWebDemoHiddenCommandIds, withoutHiddenMenuItems } from "./hiddenCommands";
import { webDemoAsksAfterDownload } from "./closeAfterDownload";
import { webDemoKeptDialogWords, webDemoStamp, webDemoVersionText } from "./text";

const demo = vi.hoisted(() => ({ on: false }));
vi.mock("./flag", () => ({ get WEB_DEMO() { return demo.on; } }));
// The desktop runtime offers online structure search; a browser never does. Say "desktop" here, so
// that the walk below proves the demo's own list hides it, not the missing desktop.
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), isTauri: () => true
}));

const platforms = ["macos", "windows", "linux"] as const;
const hiddenIds: readonly string[] = WEB_DEMO_HIDDEN_COMMAND_IDS;
const normalOnly = <T,>(read: () => T): T => { const on = demo.on; demo.on = false; try { return read(); } finally { demo.on = on; } };

const massAnalysis = {
  pluginId: "org.chemdraft.mass-fragment",
  contribution: { id: "menu.massFragment.analyze", commandId: "plugin.massFragment.analyzeSelectedStructure",
    title: "Analyze Mass / m/z", location: "analyze" }
} as unknown as Parameters<typeof buildPluginMenuItems>[0][number];
const nameToStructure: PluginAppMenuItem = {
  location: "structure",
  command: { kind: "command", id: "menu.official.name", commandId: NAME_TO_STRUCTURE_COMMAND_ID, label: "Convert Name to Structure…", enabled: true }
};

/** Everything the menu bar can show, so that a hidden item has every chance to appear. */
function fullContext(platform: AppMenuContext["platform"]): AppMenuContext {
  return {
    platform, rulersVisible: true, crosshairsVisible: false, canUndo: true, canRedo: true, hasSelection: true,
    hasSelectedMolecule: true, structureSearchEnabled: true, hasSearchableStructure: true, availablePluginUpdateCount: 2,
    canConvertTextToAtomLabel: true, canClearIsotope: true, toolbars: getToolbarsMenuModel(),
    pluginMenuItems: [...buildPluginMenuItems([massAnalysis]), nameToStructure],
    unavailableCommandIds: sessionUnavailableCommandIds(undefined, false)
  };
}
const menuIds = (sections: readonly AppMenuSection[]) => flattenAppMenuCommands(sections).map(item => item.commandId);

function toolbarIds(registry: DesktopToolsetRegistry): string[] {
  return registry.listToolsets().flatMap(toolset => toolset.groups.flatMap(group => group.items.flatMap(item => [
    ...(item.primary?.type === "command" ? [item.primary.commandId] : item.commandId ? [item.commandId] : []),
    ...(item.submenu?.items.map(entry => entry.commandId) ?? [])
  ])));
}

/** The shipped toolbars with every hidden command added, as a button and as a flyout entry. */
function crowdedRegistry(): DesktopToolsetRegistry {
  return new ToolsetRegistry(desktopToolsetRegistry.listToolsets().map((toolset): DesktopToolsetDefinition => {
    if (toolset.id !== "core.main") return toolset;
    const [first, ...others] = toolset.groups;
    const flyoutOwner = toolset.groups.flatMap(group => group.items).find(item => item.submenu?.items.length)!;
    const button = first!.items.find(item => item.primary?.type === "command" && !item.submenu)!;
    return { ...toolset, groups: [{ ...first!, items: [
      ...first!.items,
      ...hiddenIds.map(id => ({ ...button, id: `test.${id}`, commandId: id, primary: { type: "command" as const, commandId: id } })),
      { ...flyoutOwner, id: "test.flyout", submenu: { ...flyoutOwner.submenu!,
        items: [...flyoutOwner.submenu!.items, ...hiddenIds.map(id => ({ ...flyoutOwner.submenu!.items[0]!, commandId: id }))] } }
    ] }, ...others] };
  })) as DesktopToolsetRegistry;
}

const spec = (id: string): CommandSpec => ({ id, title: id, icon: "select", source: "core", enabled: true });
/** A right-click menu given every hidden command through each list it accepts. */
const canvasMenu = () => {
  const specs = hiddenIds.map(spec);
  return buildObjectCanvasMenu({ arrowActions: specs, bracketActions: specs, bondStereoActions: specs,
    layoutActions: [...specs, spec("layout.arrange.row")], tableActions: createTableCommands(createPhase4Document()),
    objectIndex: 0, objectCount: 2, targetKind: "object" });
};
const canvasIds = (items: readonly CanvasMenuItem[]): string[] => items.flatMap(item =>
  item.kind === "command" ? [item.commandId] : item.kind === "submenu" ? canvasIds(item.items) : []);

/** Places where a separator has nothing on one side, at any depth. */
function strayseparators(items: readonly { kind: string; items?: unknown }[]): number {
  const here = items.filter((item, index) => item.kind === "separator" &&
    (index === 0 || index === items.length - 1 || items[index + 1]!.kind === "separator")).length;
  return here + items.reduce((sum, item) => sum +
    (item.kind === "submenu" ? strayseparators(item.items as readonly { kind: string }[]) : 0), 0);
}

beforeEach(() => { demo.on = true; });
afterEach(() => { demo.on = false; vi.unstubAllGlobals(); });

describe("the hidden command list", () => {
  it.each(hiddenIds)("%s is a real command of the normal build", id => {
    const real = new Set(normalOnly(() => [
      ...allShellCommands(createPhase4Document(), undefined, { structureSearchEnabled: true }).map(command => command.id),
      ...platforms.flatMap(platform => menuIds(buildAppMenuModel(fullContext(platform)))),
      // Registered by the window or by a plugin, and in no list above.
      KEYBOARD_PREFERENCES_COMMAND_ID, VIBE_CODE_SAVE_COMMAND_ID, TOUR_SAMPLE_COMMAND, APP_CHECK_FOR_UPDATES_COMMAND_ID,
      NAME_TO_STRUCTURE_COMMAND_ID
    ]));
    expect(real).toContain(id);
  });

  it("names no command twice", () => {
    expect(new Set(hiddenIds).size).toBe(hiddenIds.length);
  });

  it("covers what the demo cannot offer", () => {
    expect(hiddenIds).toEqual(expect.arrayContaining([
      SHOW_TOUR_COMMAND, TOUR_SAMPLE_COMMAND, PLUGIN_MANAGER_COMMAND_ID, PLUGIN_UPDATES_COMMAND_ID,
      PLUGIN_DIAGNOSTICS_COMMAND_ID, KEYBOARD_PREFERENCES_COMMAND_ID
    ]));
    // The demo has the 3D Workshop, so it has Draw 3D View too.
    expect(hiddenIds.filter(id => id.includes("model3d") || id === structureInteractive3dCommandId)).toEqual([]);
  });

  it("is all the demo leaves out, with the 3D Workshop kept, and stays the same set", () => {
    const ids = sessionUnavailableCommandIds(undefined, false);
    expect(ids).toEqual(new Set(hiddenIds));
    expect(sessionUnavailableCommandIds(undefined, false)).toBe(ids);
    expect(withWebDemoHiddenCommandIds(ids)).toBe(ids);
  });
});

describe("each surface without the hidden commands", () => {
  it.each(platforms)("menu bar on %s", platform => {
    const shown = menuIds(buildAppMenuModel(fullContext(platform)));
    // Also without the session's set: the menu filters by the demo's own list.
    const alone = menuIds(buildAppMenuModel({ ...fullContext(platform), unavailableCommandIds: undefined }));
    for (const id of hiddenIds) {
      expect(shown).not.toContain(id);
      expect(alone).not.toContain(id);
    }
    expect(shown).toContain(structureInteractive3dCommandId);
    expect(shown).toEqual(expect.arrayContaining([
      "document.new", "document.save", "export.open", "clipboard.copyAs.png", "template.insertDialog",
      "analyze.molecularProperties", "plugin.massFragment.analyzeSelectedStructure", "help.reportBug", "help.about"
    ]));
  });

  it("command list", () => {
    const ids = (unavailableCommandIds?: ReadonlySet<string>) => allShellCommands(createPhase4Document(), undefined,
      { structureSearchEnabled: true, unavailableCommandIds }).map(command => command.id);
    for (const id of hiddenIds) {
      expect(ids()).not.toContain(id);
      expect(ids(sessionUnavailableCommandIds(undefined, false))).not.toContain(id);
    }
    expect(ids()).toContain("document.save");
  });

  it("toolbars and their flyouts", () => {
    const registry = crowdedRegistry();
    expect(toolbarIds(registry)).toEqual(expect.arrayContaining([...hiddenIds]));
    const shown = toolbarIds(sessionAvailableRegistry(registry, sessionUnavailableCommandIds(undefined, false)));
    for (const id of hiddenIds) expect(shown).not.toContain(id);
    expect(shown).toEqual(expect.arrayContaining(["tool.select", "tool.bond"]));
  });

  it("offers the 3D Workshop on the Main toolbar and in the Structure menu, with no desktop shell", () => {
    const unavailable = sessionUnavailableCommandIds(undefined, false);
    const registry = sessionAvailableRegistry(desktopToolsetRegistry, unavailable);
    const main = new ToolsetRegistry(registry.listToolsets().filter(toolset => toolset.id === "core.main")) as DesktopToolsetRegistry;
    expect(toolbarIds(main)).toContain(structureInteractive3dCommandId);
    for (const platform of platforms) {
      const structure = buildAppMenuModel(fullContext(platform)).filter(section => section.id === "structure");
      expect(menuIds(structure), platform).toContain(structureInteractive3dCommandId);
    }
  });

  it("canvas right-click menus", () => {
    const shown = canvasIds([...canvasMenu(), ...pageCanvasMenu]);
    for (const id of hiddenIds) expect(shown).not.toContain(id);
    expect(shown).toEqual(expect.arrayContaining(["clipboard.copy", "clipboard.copyAs.png", "layout.bringToFront"]));
    expect(strayseparators(canvasMenu())).toBe(0);
  });
});

describe("the demo menu bar", () => {
  it.each(platforms)("has no empty menu, submenu or stray separator on %s", platform => {
    const sections = buildAppMenuModel(fullContext(platform));
    const empty = (items: readonly AppMenuItem[]): boolean => items.some(item =>
      item.kind === "submenu" && (item.items.length === 0 || empty(item.items)));
    for (const section of sections) {
      expect(section.items.length, section.id).toBeGreaterThan(0);
      expect(strayseparators(section.items), section.id).toBe(0);
      expect(empty(section.items), section.id).toBe(false);
    }
    const ids = sections.map(section => section.id);
    expect(ids).toEqual([...(platform === "macos" ? ["app"] : []), "file", "edit", "insert", "view", "structure", "analyze", "help"]);
  });

  it.each(platforms)("shows no shortcut beside New on %s, because the browser keeps that key", platform => {
    const context = fullContext(platform);
    for (const model of [context, { ...context, keybindingOverrides: { commands: { "document.new": ["Cmd+J"] } } as AppMenuContext["keybindingOverrides"] }]) {
      const items = flattenAppMenuCommands(buildAppMenuModel(model));
      expect(items.find(item => item.commandId === "document.new")).toMatchObject({ shortcut: undefined, accelerator: undefined });
      expect(items.find(item => item.commandId === "document.save")!.shortcut).toBeTruthy();
    }
  });

  it("cleans separators at every depth and drops submenus that lost all their items", () => {
    const line = { kind: "separator" }, item = (commandId: string) => ({ kind: "command", commandId });
    expect(withoutHiddenMenuItems([
      line, item("a"), line, item("x"), line, { kind: "submenu", items: [item("x"), line] }, line,
      { kind: "submenu", items: [item("x"), line, item("b")] }, line, item("x")
    ], new Set(["x"]))).toEqual([item("a"), line, { kind: "submenu", items: [item("b")] }]);
  });
});

describe("the 3D Workshop's command in the demo", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("has no way to the old window in a released build, demo or not", () => {
    vi.stubEnv("DEV", false);
    vi.stubGlobal("localStorage", { getItem: () => "enabled" });
    for (const on of [true, false]) {
      demo.on = on;
      expect(shouldUseLegacyInteractive3dWorkspace(), String(on)).toBe(false);
    }
  });

  it.each([true, false])("is named in the menu, palette, toolbars and tooltips, with its picture (demo %s)", on => {
    demo.on = on;
    const name = "3D Workshop";
    for (const platform of platforms) {
      expect(flattenAppMenuCommands(buildAppMenuModel(fullContext(platform)))
        .find(item => item.commandId === structureInteractive3dCommandId)!.label, platform).toBe(`${name}…`);
    }
    // As MainWindow composes them: the catalog's registry and commands, then the shell's command list.
    const catalog = createToolbarCatalog();
    const check = () => {
      const commands = allShellCommands(createPhase4Document(), undefined,
        { registry: catalog.registry(), paletteCommands: catalog.baseCommands() });
      const byId = new Map(commands.map(command => [command.id, command]));
      expect(byId.get(structureInteractive3dCommandId)!.title).toBe(name);
      const buttons = catalog.registry().listToolsets()
        .flatMap(toolset => getToolsetPaletteGroups(toolset.id, catalog.registry(), byId))
        .flatMap(group => group.items)
        .filter(item => item.primary.type === "command" && item.primary.command.id === structureInteractive3dCommandId);
      expect(buttons.length).toBeGreaterThan(0);
      for (const button of buttons) {
        expect([button.label, button.tooltip.title, button.assetName]).toEqual([name, name, "Custom_3D_Workshop"]);
      }
    };
    check();
    // Plugins arriving and a saved layout both rebuild the catalog.
    catalog.setPluginToolsets([]);
    catalog.setLayoutState(undefined);
    check();
  });
});

describe("titles and labels", () => {
  it("names the demo in the window title on every platform", () => {
    for (const platform of [...platforms, "web"] as const) {
      expect(documentWindowTitle("Aspirin", false, "some-worktree [branch]", "1.2.6", platform)).toBe("Aspirin — ChemDraft browser demo");
      expect(documentWindowTitle("Aspirin", true, "", "1.2.6", platform)).toBe("Aspirin • — ChemDraft browser demo");
    }
  });

  it("puts the label after the version until it is empty", () => {
    vi.stubGlobal("__WEB_DEMO_LABEL__", "preview");
    expect(webDemoVersionText("1.2.6")).toBe("ChemDraft 1.2.6 preview");
    expect(webDemoStamp("1.2.6")).toBe("ChemDraft 1.2.6 preview · browser demo");
    vi.stubGlobal("__WEB_DEMO_LABEL__", "");
    expect(webDemoVersionText("1.2.6")).toBe("ChemDraft 1.2.6");
    expect(webDemoStamp("1.2.6")).toBe("ChemDraft 1.2.6 · browser demo");
  });

  it("starts the Main toolbar at the left edge below the ruler and leaves the others where they were", () => {
    const positions = createDefaultToolsetPositions(desktopToolsetRegistry);
    expect(positions["core.main"]).toEqual({ x: 8, y: 104 });
    expect(defaultToolsetPosition("core.main", desktopToolsetRegistry)).toEqual({ x: 8, y: 104 });
    const normal = normalOnly(() => createDefaultToolsetPositions(desktopToolsetRegistry));
    expect({ ...positions, "core.main": undefined }).toEqual({ ...normal, "core.main": undefined });
  });
});

describe("the ordinary build", () => {
  beforeEach(() => { demo.on = false; });

  it("leaves out nothing, in a browser or on the desktop", () => {
    for (const desktop of [false, true]) expect(sessionUnavailableCommandIds(undefined, desktop).size).toBe(0);
  });

  it("keeps the 3D Workshop on the toolbar and the menu in a browser", () => {
    const unavailable = sessionUnavailableCommandIds(undefined, false);
    expect(toolbarIds(sessionAvailableRegistry(desktopToolsetRegistry, unavailable))).toContain(structureInteractive3dCommandId);
    for (const platform of platforms) {
      expect(menuIds(buildAppMenuModel(fullContext(platform))), platform).toContain(structureInteractive3dCommandId);
    }
  });

  it.each(platforms)("keeps every menu item, menu and shortcut hint on %s", platform => {
    const sections = buildAppMenuModel(fullContext(platform));
    // The rest of the list is not in the menu bar: they are keys, buttons or commands of another window.
    const elsewhere = [KEYBOARD_PREFERENCES_COMMAND_ID, VIBE_CODE_SAVE_COMMAND_ID, TOUR_SAMPLE_COMMAND, APP_CHECK_FOR_UPDATES_COMMAND_ID, "arrow.conditions"];
    expect(menuIds(sections)).toEqual(expect.arrayContaining(hiddenIds.filter(id => !elsewhere.includes(id))));
    expect(sections.map(section => section.id)).toEqual(expect.arrayContaining(["tools", "plugins"]));
    expect(flattenAppMenuCommands(sections).find(item => item.commandId === "document.new")!.shortcut).toBeTruthy();
  });

  it("keeps the toolbars, the right-click menu and the positions", () => {
    const registry = crowdedRegistry();
    expect(sessionAvailableRegistry(registry, sessionUnavailableCommandIds(undefined, true))).toBe(registry);
    expect(canvasIds(canvasMenu())).toEqual(expect.arrayContaining([...hiddenIds]));
    expect(defaultToolsetPosition("core.main", desktopToolsetRegistry)).toEqual({ x: 34, y: 116 });
    expect(createDefaultToolsetPositions(desktopToolsetRegistry)["core.main"]).toEqual({ x: 34, y: 116 });
    expect(documentWindowTitle("Aspirin", true, "tree", "1.2.6", "web")).toBe("Aspirin • — ChemDraft — tree");
  });
});

describe("Paste from the menu bar", () => {
  /** A drawing area at 10, 60 in the window: a 2px border, then 800 by 600. */
  const area = { clientLeft: 2, clientTop: 2, clientWidth: 800, clientHeight: 600,
    getBoundingClientRect: () => ({ left: 10, top: 60 }) } as unknown as Element;
  function choose(commandId: string, rulers: number) {
    const pointer: { current: { x: number; y: number } | undefined } = { current: { x: 100, y: 40 } };
    let during: typeof pointer.current;
    webDemoMenuBarInvoke(() => { during = pointer.current; }, pointer, { current: area }, rulers)(commandId);
    return { during, after: pointer.current };
  }

  it("takes the pointer to be in the middle of what shows clear of the rulers, and then puts it back", () => {
    expect(choose("clipboard.paste", 0)).toEqual({ during: { x: 412, y: 362 }, after: { x: 100, y: 40 } });
    expect(choose("clipboard.paste", 32)).toEqual({ during: { x: 428, y: 378 }, after: { x: 100, y: 40 } });
  });

  it("leaves the pointer alone for every other command", () => {
    expect(choose("clipboard.copy", 32)).toEqual({ during: { x: 100, y: 40 }, after: { x: 100, y: 40 } });
  });
});

describe("asking after a download", () => {
  const drawn = { pages: [{ objects: [] }, { objects: [{}] }] };
  const empty = { pages: [{ objects: [] }] };

  it("asks only for a tab that was saved with a download and has an object on some page", () => {
    expect(webDemoAsksAfterDownload(new Set(["a"]), "a", drawn)).toBe(true);
    expect(webDemoAsksAfterDownload(new Set(["a"]), "a", empty)).toBe(false);
    expect(webDemoAsksAfterDownload(new Set(["a"]), "b", drawn)).toBe(false);
    expect(webDemoAsksAfterDownload(new Set(), "a", drawn)).toBe(false);
    expect(webDemoAsksAfterDownload(new Set(["a"]), "a", undefined)).toBe(false);
  });

  it("says that the page cannot tell, and names the file the download had", () => {
    const words = webDemoKeptDialogWords("Caffeine.chemdraft");
    expect(words).toEqual({
      title: "Close this drawing?",
      text: "ChemDraft cannot tell whether your browser kept Caffeine.chemdraft. Check your downloads before you close it.",
      saveAgain: "Save again", close: "Close"
    });
  });
});

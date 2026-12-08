// 1.2.3: View ▸ Zoom In / Zoom Out / Actual Size, backed by the toolbar zoom widget's own commands.
// Owner decision (RC9): the items ship with the keys the commands already had, and no new default
// keys. Cmd/Ctrl+=, Cmd/Ctrl+- and Cmd/Ctrl+0 are deferred to 1.2.4.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { buildAppMenuModel, flattenAppMenuCommands, nativeRoutedCommandIds, type AppMenuCommand } from "./appMenu";
import { createLayerActions, createQuickActions } from "./commands";
import { keyboardShortcutActions } from "./customKeyboardShortcuts";
import { ACTUAL_SIZE_COMMAND_ID, ZOOM_MENU_COMMAND_IDS } from "./documentZoom";
import { createPhase4Document } from "./documentWorkflow";
import { withStandaloneDrawingToolCommands } from "./drawingTools";
import { applyKeybindingSchemeToCommands } from "./keybindingScheme";
import { createDesktopShortcutRegistry, createMainWindowShortcutCommands } from "./keyboardShortcuts";
import { desktopToolsetRegistry, getToolsetCommandSpecs } from "./toolsets";

const PLATFORMS = ["macos", "windows"] as const;

function viewMenu(platform: ShortcutPlatform) {
  const sections = buildAppMenuModel({
    rulersVisible: true, crosshairsVisible: true, canUndo: true, canRedo: true,
    hasSelection: true, hasSelectedMolecule: true, toolbars: [], platform
  });
  return { sections, view: sections.find(section => section.id === "view")! };
}

function registryFor(platform: ShortcutPlatform) {
  const document = createPhase4Document("Zoom menu");
  const commands = createMainWindowShortcutCommands({
    quickActions: createQuickActions(document, undefined, { canUndo: true, canRedo: true }),
    layerActions: createLayerActions(document),
    toolCommandSpecs: applyKeybindingSchemeToCommands(withStandaloneDrawingToolCommands(getToolsetCommandSpecs(desktopToolsetRegistry)))
  }, undefined, platform);
  return createDesktopShortcutRegistry(commands, { platform, includeDisabled: true });
}

const mod = (platform: ShortcutPlatform) => platform === "macos" ? { metaKey: true } : { ctrlKey: true };

describe.each(PLATFORMS)("View menu zoom items on %s", (platform) => {
  it("opens the View menu with Zoom In, Zoom Out and Actual Size on the zoom widget's commands", () => {
    const { sections, view } = viewMenu(platform);
    const [zoomIn, zoomOut, actualSize, separator] = view.items;
    expect([zoomIn, zoomOut, actualSize].map(item => (item as AppMenuCommand).commandId)).toEqual(ZOOM_MENU_COMMAND_IDS);
    expect(ZOOM_MENU_COMMAND_IDS).toEqual(["view.zoomIn", "view.zoomOut", "view.zoomPercent.100"]);
    expect(ACTUAL_SIZE_COMMAND_ID).toBe("view.zoomPercent.100");
    expect([zoomIn, zoomOut, actualSize].map(item => (item as AppMenuCommand).label)).toEqual(["Zoom In", "Zoom Out", "Actual Size"]);
    expect(separator.kind).toBe("separator");
    // The keys the commands already had; Actual Size has none.
    expect((zoomIn as AppMenuCommand).accelerator).toBe("Shift+Cmd+>");
    expect((zoomOut as AppMenuCommand).accelerator).toBe("Shift+Cmd+<");
    expect((actualSize as AppMenuCommand).accelerator).toBeUndefined();
    const routed = nativeRoutedCommandIds(sections);
    for (const id of ZOOM_MENU_COMMAND_IDS) {
      expect(routed.includes(id), id).toBe(true);
      expect(flattenAppMenuCommands(sections).filter(item => item.commandId === id)).toHaveLength(1);
    }
  });

  it("keeps the classic zoom keys working", () => {
    const registry = registryFor(platform);
    expect(registry.resolve({ key: ">", code: "Period", shiftKey: true, ...mod(platform) })).toBe("view.zoomIn");
    expect(registry.resolve({ key: "<", code: "Comma", shiftKey: true, ...mod(platform) })).toBe("view.zoomOut");
  });

  it("binds no default to Cmd/Ctrl+=, Cmd/Ctrl+- or Cmd/Ctrl+0 (deferred to 1.2.4)", () => {
    const registry = registryFor(platform);
    for (const press of [
      { key: "=", code: "Equal" },
      { key: "+", code: "Equal", shiftKey: true },
      { key: "-", code: "Minus" },
      { key: "0", code: "Digit0" }
    ]) {
      expect(registry.resolve({ ...press, ...mod(platform) }), press.key).toBeUndefined();
    }
    const rows = keyboardShortcutActions(platform);
    for (const id of ZOOM_MENU_COMMAND_IDS) {
      const defaults = rows.find(row => row.id === id && row.scope === "commands")?.defaults ?? [];
      expect(defaults.some(key => /^(?:Cmd|Ctrl|Mod)\+(?:=|-|0|\+)$/.test(key) || /Shift\+(?:Cmd|Ctrl|Mod)\+=$/.test(key)), `${id}: ${defaults}`)
        .toBe(false);
    }
    expect(rows.some(row => row.id === ACTUAL_SIZE_COMMAND_ID)).toBe(false);
  });
});

describe("native View menu zoom items (lib.rs)", () => {
  const lib = readFileSync(fileURLToPath(new URL("../src-tauri/src/lib.rs", import.meta.url)), "utf8");
  const viewMenuSource = lib.split("fn create_view_menu<R: Runtime>(")[1]!.split("\n}\n")[0]!;

  it("builds the three items, in menu order, on every platform", () => {
    expect(lib).toContain('const ZOOM_IN_COMMAND_ID: &str = "view.zoomIn";');
    expect(lib).toContain('const ZOOM_OUT_COMMAND_ID: &str = "view.zoomOut";');
    expect(lib).toContain('const ACTUAL_SIZE_COMMAND_ID: &str = "view.zoomPercent.100";');
    expect(viewMenuSource).toContain("native_menu_shortcut(app, ZOOM_IN_COMMAND_ID, scheme.zoom_in())");
    expect(viewMenuSource).toContain("native_menu_shortcut(app, ZOOM_OUT_COMMAND_ID, scheme.zoom_out())");
    expect(viewMenuSource).not.toContain("cfg(");
    const order = ["&zoom_in,", "&zoom_out,", "&actual_size,", "&zoom_separator,", "&show_rulers,"].map(item => viewMenuSource.indexOf(item));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("gives Zoom In/Out their classic keys and Actual Size none", () => {
    expect(lib).toMatch(/fn zoom_in\(self\) -> &'static str \{\s*match self \{\s*Self::ChemDraw => "Shift\+CmdOrCtrl\+\.",/);
    expect(lib).toMatch(/fn zoom_out\(self\) -> &'static str \{\s*match self \{\s*Self::ChemDraw => "Shift\+CmdOrCtrl\+,",/);
    expect(lib).not.toMatch(/"CmdOrCtrl\+(?:=|-|0)"/);
    const actualSize = viewMenuSource.split("ACTUAL_SIZE_COMMAND_ID,")[1]!.split(")?;")[0]!;
    expect(actualSize).toContain("None::<&str>");
  });
});

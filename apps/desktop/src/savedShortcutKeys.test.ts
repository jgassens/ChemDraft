// A key the user saved before an update gave that key to a new command: the saved key keeps working and
// the new command has no key until the user gives it one. Shift+D over a bond, which became the Dative
// arrow's key, is the case. What Preferences shows for it is in PreferencesWindow.dom.test.tsx.
import { afterEach, describe, expect, it } from "vitest";
import { actionShortcutKeys, editShortcut, type ShortcutOverrides } from "@chemdraft/shortcut-engine";
import { createPhase4Document } from "./documentWorkflow";
import { allShellCommands } from "./commands";
import { customHoverShortcutTables, keyboardShortcutActions, mergeStoredShortcutOverrides } from "./customKeyboardShortcuts";
import { applyKeybindingSchemeToCommands } from "./keybindingScheme";
import { createDesktopShortcutRegistry, createMainWindowShortcutCommands } from "./keyboardShortcuts";
import { withStandaloneDrawingToolCommands } from "./drawingTools";
import { getToolsetCommandSpecs } from "./toolsets";

// A file of synchronous tests that never pauses can fail reporting on a slow machine.
afterEach(() => new Promise<void>(resolve => setImmediate(resolve)));

const dative = "bond.setHoveredBondDisplay.dative";
const dashed = "bond.setHoveredBondDisplay.dashed";
const hashed = "bond.setHoveredBondDisplay.hashed";

describe.each(["macos", "windows", "linux"] as const)("Shift+D saved before the Dative key existed, on %s", platform => {
  const actions = keyboardShortcutActions(platform);
  const action = (id: string) => actions.find(row => row.id === id)!;

  it("is the Dative arrow for a user without a key there", () => {
    expect(actionShortcutKeys(action(dative))).toEqual(["D"]);
    expect(customHoverShortcutTables(undefined, platform).bond.get("D")).toBe(dative);
    expect(customHoverShortcutTables({ bond: { [hashed]: ["k"] } }, platform).bond.get("D")).toBe(dative);
  });

  it("over a bond keeps the user's command, and the Dative command has no key", () => {
    const own: ShortcutOverrides = { bond: { [hashed]: ["D"] } };
    const { bond, atom } = customHoverShortcutTables(own, platform);
    expect([bond.get("D"), bond.get("d")]).toEqual([hashed, dashed]);
    expect([...bond.values()]).not.toContain(dative);
    expect(atom).toEqual(customHoverShortcutTables(undefined, platform).atom);
    // No conflict to settle: recording the same key again changes nothing.
    expect(editShortcut(actions, own, action(hashed), { kind: "assign", key: "D" }, platform)).toEqual({ kind: "updated", overrides: own });
    // Once the user gives it a key it has that one.
    const given = editShortcut(actions, own, action(dative), { kind: "assign", key: "k" }, platform);
    if (given.kind !== "updated") throw new Error("Expected an assigned key");
    const table = customHoverShortcutTables(given.overrides, platform).bond;
    expect([table.get("D"), table.get("k")]).toEqual([hashed, dative]);
  });

  it("on a tool keeps choosing the tool with the pointer over a bond", () => {
    const own: ShortcutOverrides = { commands: { "tool.eraser": ["Shift+D"] } };
    expect(customHoverShortcutTables(own, platform).bond.get("D")).toBeUndefined();
    const commands = createMainWindowShortcutCommands(
      { quickActions: [], layerActions: [], toolCommandSpecs: withStandaloneDrawingToolCommands(getToolsetCommandSpecs()) }, own, platform);
    const press = { key: "D", code: "KeyD", shiftKey: true, ctrlKey: false, altKey: false, metaKey: false };
    expect(createDesktopShortcutRegistry(commands, { platform, overrides: own }).resolve(press)).toBe("tool.eraser");
    // The tool's built-in keys still give way to the hover keys, as they always did.
    expect(customHoverShortcutTables({ commands: { "tool.bond": ["x"] } }, platform).atom.get("x")).toBe("atom.setHoveredLabel.X");
  });

  it("no menu, tooltip or toolbar entry shows a key for the Dative command or the Dative Bond tool", () => {
    for (const own of [undefined, { bond: { [hashed]: ["D"] } }]) {
      const shown = applyKeybindingSchemeToCommands(allShellCommands(createPhase4Document("Keys")), own, platform)
        .filter(command => command.id === dative || command.id === "tool.dativeBond");
      expect(shown.map(command => command.id)).toContain("tool.dativeBond");
      for (const command of shown) expect([command.shortcut, command.defaultShortcut, command.shortcutLabel].filter(Boolean), command.id).toEqual([]);
    }
  });

  it("is kept when the two stores of the user's keys are combined", () => {
    const own: ShortcutOverrides = { bond: { [hashed]: ["D"] } };
    expect(mergeStoredShortcutOverrides({ commands: { "tool.eraser": ["F6"] } }, own, platform))
      .toEqual({ overrides: { commands: { "tool.eraser": ["F6"] }, ...own }, dropped: 0 });
  });
});

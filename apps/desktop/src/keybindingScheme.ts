/**
 * ChemDraft's one built-in shortcut set (keybindingSettings.ts): the command registry's keys with
 * the overrides below applied, plus the context-sensitive hover keys.
 */

import { createHoverShortcutRegistry, type ShortcutOverrides, type ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { atomLabelCommandId, fragmentAtomDrawingHotkeys, fragmentBondDrawingHotkeys, numericAtomDrawingHotkeys, numericBondDrawingHotkeys, type CommandSpec } from "./commands";
import { formatShortcutLabel } from "./toolsets";

/**
 * The built-in set's changes to the command registry's own `shortcut`s. `null` unbinds a registry
 * key the set leaves free: the command keeps its menu, toolbar and Customize entries and can be
 * given a key in Preferences > Keyboard. The table is a full replacement per command — the shortcut
 * engine treats two commands on one chord as a conflict and disables both, so every registry key
 * that would collide with a key below must be cleared here.
 */
export const DEFAULT_COMMAND_SHORTCUT_OVERRIDES: Readonly<Record<string, string | null>> = {
  // --- Tool switching (classic desktop hotkeys) ---
  "tool.select": "Space", // marquee selection
  "tool.lasso": null, // no classic lasso hotkey (Alt toggles marquee/lasso)
  "tool.bond": "X",
  "tool.chain": "Shift+X",
  "tool.benzene": "J",
  "tool.bracket": "Shift+T",
  "tool.reactionArrow": "E",
  // The registry's E-for-eraser must not shadow the set's E (the arrow tool above; and over an
  // atom, e/E place ethyl/ester labels — neither means erase).
  "tool.eraser": null,
  "tool.cyclopentane": null, // frees R; no classic cyclopentane hotkey
  "tool.plus": null, // +/- act on the hovered atom only, never switch tools
  "tool.minus": null,

  // Carbonyl and fragment keys are resolved by the hover ladder.
  "atom.addCarbonylToHoveredAtom": null,

  // --- Menu chords that differ from the registry's keys ---
  "export.open": "Ctrl+Cmd+E",
  "view.zoomIn": "Shift+Cmd+>", // Magnify
  "view.zoomOut": "Shift+Cmd+<", // Reduce
  "view.toggleRulers": "Cmd+;",
  "view.toggleCrosshairs": "Alt+Cmd+X",
  // The classic Object menu has only front/back on Cmd+[ / Cmd+] (yes, that
  // orientation), with no bindings for the one-step variants.
  "layout.bringToFront": "Cmd+[",
  "layout.sendToBack": "Cmd+]",
  "layout.bringForward": null,
  "layout.sendBackward": null,
  // "Rotate 180° horizontal/vertical" in classic terms.
  "layout.flipHorizontal": "Shift+Cmd+H",
  "layout.flipVertical": "Shift+Cmd+V"
};

/**
 * Rewrite command shortcuts to the built-in set, then the user's custom keys. Hand-written
 * `shortcutLabel`s are dropped on overridden commands so tooltips fall back to
 * formatting the replacement chord instead of showing the stale key.
 */
export function applyKeybindingSchemeToCommands(
  commands: readonly CommandSpec[],
  overrides?: ShortcutOverrides,
  platform?: ShortcutPlatform
): CommandSpec[] {
  return commands.map((command) => {
    const keys = overrides?.commands?.[command.id] ?? overrides?.atom?.[command.id] ?? overrides?.bond?.[command.id];
    const override = keys ? keys[0] ?? null : Object.hasOwn(DEFAULT_COMMAND_SHORTCUT_OVERRIDES, command.id)
      ? DEFAULT_COMMAND_SHORTCUT_OVERRIDES[command.id] : undefined;
    if (override === undefined) return command;
    return {
      ...command,
      // Empty string — NOT undefined — is the "unbound" sentinel. Transformed specs are later
      // merged over manifest-derived bases with `override.field ?? base.field` semantics
      // (toolsets.ts), where undefined resurrects the stale registry key in tooltips; "" survives
      // those merges, reads as "no shortcut" everywhere downstream (registry, tooltips, flyouts),
      // and clears both fields the shortcut engine falls back through.
      shortcut: override ?? "",
      defaultShortcut: override ?? "",
      shortcutLabel: override ? formatShortcutLabel(override, platform) ?? override : ""
    };
  });
}

function atomElementCommand(element: string): string {
  return `atom.setHoveredElement.${element}`;
}

/**
 * The built-in keys pressed while hovering an atom. Case-sensitive: the set
 * distinguishes e.g. `b` (Br) from `B` (boron) and `c` (C) from `C` (Cl).
 * Only keys with a ChemDraft equivalent appear here.
 */
const DEFAULT_ATOM_HOTKEYS: Readonly<Record<string, string>> = {
  ...numericAtomDrawingHotkeys,
  ...fragmentAtomDrawingHotkeys,
  v: fragmentAtomDrawingHotkeys.g,
  // "3/a" on the cheat sheet: both attach a benzene ring at the atom.
  a: numericAtomDrawingHotkeys["3"],
  "+": "atom.addPositiveChargeToHoveredAtom",
  "-": "atom.addNegativeChargeToHoveredAtom",
  ".": "atom.addRadicalToHoveredAtom",
  h: atomElementCommand("H"),
  c: atomElementCommand("C"),
  n: atomElementCommand("N"),
  w: atomElementCommand("N"),
  o: atomElementCommand("O"),
  q: atomElementCommand("O"),
  f: atomElementCommand("F"),
  p: atomElementCommand("P"),
  s: atomElementCommand("S"),
  i: atomElementCommand("I"),
  B: atomElementCommand("B"),
  b: atomElementCommand("Br"),
  C: atomElementCommand("Cl"),
  l: atomElementCommand("Cl"),
  L: atomElementCommand("Li"),
  S: atomElementCommand("Si"),
  // Nickname labels, derived behaviorally from classic desktop hotkey behavior: each
  // places the label VERBATIM as a superatom-style text label (see `nativeNicknameLabels` for
  // the chemistry caveats, and for why `A`→Ac is deliberately absent). The hover ladder runs
  // before the registry, so `e` here wins over the arrow tool exactly while an atom is hovered
  // — the classic split — and `x` likewise yields the X label over an atom while
  // switching to the bond tool anywhere else.
  d: atomLabelCommandId("D"),
  e: atomLabelCommandId("Et"),
  E: atomLabelCommandId("CO2Me"),
  F: atomLabelCommandId("CF3"),
  H: atomLabelCommandId("Cbz"),
  m: atomLabelCommandId("Me"),
  M: atomLabelCommandId("MgBr"),
  N: atomLabelCommandId("NO2"),
  O: atomLabelCommandId("OMe"),
  P: atomLabelCommandId("Ph"),
  Q: atomLabelCommandId("Fmoc"),
  r: atomLabelCommandId("R"),
  x: atomLabelCommandId("X"),
  y: atomLabelCommandId("Boc"),
  Z: atomLabelCommandId("N3"),
  "!": atomLabelCommandId("?")
};

/**
 * The built-in keys pressed while hovering a bond. The classic tapered-hash and
 * even-hash keys both map onto ChemDraft's single hashed style.
 */
const DEFAULT_BOND_HOTKEYS: Readonly<Record<string, string>> = {
  ...numericBondDrawingHotkeys,
  ...fragmentBondDrawingHotkeys,
  v: fragmentBondDrawingHotkeys.g,
  // "a" fuses benzene onto a bond.
  a: "bond.fuseRingAtHoveredBond.benzene",
  w: "bond.setHoveredBondDisplay.wedge",
  h: "bond.setHoveredBondDisplay.hashed",
  H: "bond.setHoveredBondDisplay.hashed",
  W: "bond.setHoveredBondDisplay.hashed",
  b: "bond.setHoveredBondDisplay.bold",
  // d draws the dashed single bond; D the dative arrow (over an atom, D is no key of the set).
  d: "bond.setHoveredBondDisplay.dashed",
  D: "bond.setHoveredBondDisplay.dative"
};

/** Resolve a built-in hover hotkey to a command id, or undefined. */
export function defaultHoverHotkeyCommand(
  targetKind: "atom" | "bond",
  key: string
): string | undefined {
  const table = defaultHoverShortcuts(targetKind);
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

/** The built-in hover keys for one target kind, before the user's custom keys. */
export function defaultHoverShortcuts(target: "atom" | "bond"): Readonly<Record<string, string>> {
  return target === "atom" ? DEFAULT_ATOM_HOTKEYS : DEFAULT_BOND_HOTKEYS;
}

export function createHoverShortcutTables(overrides?: ShortcutOverrides) {
  const table = (scope: "atom" | "bond") =>
    createHoverShortcutRegistry(defaultHoverShortcuts(scope), overrides?.[scope]);
  return { atom: table("atom"), bond: table("bond") };
}

export type HoverShortcutTables = ReturnType<typeof createHoverShortcutTables>;

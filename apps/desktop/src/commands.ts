import { allCustomSwatchCommandIds, loadCustomSwatches, parseCustomSwatchCommandId, type CustomSwatchState } from "./customColorSwatches";
import {
  MinimalPageSizePresetIds,
  NativeStylePresets,
  type NativeStylePresetId,
  findPageSizePreset,
  type ChemDraftDocument,
  type GraphicEffect,
  type GraphicMarker,
  type MoleculeObject,
  type NativeAtomLabelAlignment,
  type NativeAtomLabelPlacement,
  type NativeBondLineCap,
  type NativeBondSpacingMode,
  type NativeTextStyle,
  type NativeTextFontStyle,
  type TextSpan
} from "@chemdraft/chem-core";
import {
  waveSettingRanges,
  type WaveSetting,
  MARKER_SIZE_MAX_PX,
  MARKER_SIZE_STEP_PX,
  SHAFT_MARK_SIZE_MAX_PX,
  SHAFT_MARK_SIZE_MIN_PX
} from "@chemdraft/art-engine";
import { ArrangementLayouts, ArrangementGridAlignments, type ArrangementLayout, type ArrangementGridAlignment } from "@chemdraft/layout-engine";
import { arrowAttachmentFrame } from "@chemdraft/layout-engine";
import { compoundLayoutCommandDisabledReason, type CompoundLayoutSettings, loadCompoundLayoutSettings } from "./compoundLayoutSettings";
import { structureSearchCommands, structureSearchDocument } from "./structureSearch";
import { loadStructureSearchEnabled } from "./structureSearchSettings";
import type { CommandDefinition } from "@chemdraft/plugin-host";
import { withStandaloneDrawingToolCommands } from "./drawingTools";
import { documentZoomActions } from "./documentZoom";
import {
  nativeHotkeyElements,
  selectedTextToAtomLabelDisabledReason,
  selectedGroupObjectIds,
  selectedArrangementObjectIds,
  selectedArtBooleanEligibleObjectIds,
  singleMoleculeTransformSelection,
  type NativeHotkeyElement
} from "./documentWorkflow";
import {
  desktopToolsetRegistry,
  getToolsetCommandGroups,
  getToolsetCommandSpecs,
  getToolsetToggleActions,
  type DesktopToolsetRegistry
} from "./toolsets";
import type { IconName } from "./icons";
import type { ToolbarAssetName } from "./toolbarAssets";
import { SPIN3D_DEBUGGER_COMMAND_ID } from "./conformerDebug";
import { NO_OPEN_WARNINGS_REASON, TOGGLE_OPEN_WARNINGS_COMMAND_ID } from "./openWarnings";
import { createTableCommands, type ActiveTableCell } from "./tableCommands";
import { createBracketCommands } from "./bracketCommands";
export { tableRuleWidthCommandId, parseTableRuleWidthCommandId } from "./tableCommands";
import { templateDialogAction, templateInsertActions } from "./templateCommands";
import { atomProblemCommands, type TiltMarksOf } from "./atomProblemCommands";
import { vibeCodeStarterCommand } from "./commands/vibeCodeStarter";
import { dativeBondSearchTerms, hydrogenBondSearchTerms } from "./bondToolCommands";
import { WEB_DEMO } from "./webDemo/flag";
import { withWebDemoHiddenCommandIds } from "./webDemo/hiddenCommands";
export { bondDrawingToolCommandId } from "./bondToolCommands";
export { templateInsertCommandId } from "./templateCommands";

export interface CommandAvailability {
  canUndo?: boolean;
  canRedo?: boolean;
  hasMultipleTabs?: boolean;
  /**
   * A lasso/marquee fragment is selected. Such a selection lives outside
   * `document.selection.objectIds` (it names atoms and bonds, not objects), so Cut/Copy have to
   * be told about it or the Edit menu greys out the very commands that now work on it.
   */
  hasMoleculeFragmentSelection?: boolean;
  /** The open document was opened with warnings that the status line can list. */
  hasOpenWarnings?: boolean;
}

export interface ShellCommandOptions {
  structureSearchEnabled?: boolean;
  hasSearchableStructure?: boolean;
  customSwatches?: CustomSwatchState;
  activeTableCell?: ActiveTableCell;
  compoundLayoutsEnabled?: boolean;
  compoundLayoutSettings?: CompoundLayoutSettings;
  availability?: CommandAvailability;
  /** The marks of the tilted molecules, whose (!) opens the problem window. */
  tiltMarksOf?: TiltMarksOf;
  registry?: DesktopToolsetRegistry;
  /** The uncustomized command catalog. The live registry still supplies toolbar launchers. */
  paletteCommands?: readonly CommandSpec[];
  /**
   * Commands this build cannot run for the whole session (`sessionUnavailableCommandIds`).
   * They are left out, never listed disabled.
   */
  unavailableCommandIds?: ReadonlySet<string>;
}

export interface CommandSpec extends CommandDefinition {
  /** Words besides the title that find the command in a search of the commands, such as a toolbar's Customize gallery. */
  searchTerms?: readonly string[];
  icon: IconName;
  assetName?: ToolbarAssetName;
  shortcut?: string;
  shortcutLabel?: string;
  disabledReason?: string;
  /** Context-menu checkmark, for mutually exclusive display choices. */
  checked?: boolean;
}

export type SelectionNudgeDirection = "left" | "right" | "up" | "down";

export function selectionNudgeCommandId(direction: SelectionNudgeDirection, large = false): string {
  return `selection.nudge.${direction}${large ? ".large" : ""}`;
}

export const selectionNudgeActions: readonly CommandSpec[] =
  (["left", "right", "up", "down"] as const).flatMap(direction =>
    [false, true].map(large => ({
      id: selectionNudgeCommandId(direction, large),
      title: `Nudge ${direction}${large ? " 10 units" : ""}`,
      icon: "select" as const,
      source: "core" as const,
      shortcut: `${large ? "Shift+" : ""}Arrow${direction[0].toUpperCase()}${direction.slice(1)}`
    })));

export function isSelectionNudgeCommand(commandId: string): boolean {
  return selectionNudgeActions.some(action => action.id === commandId);
}

export function createSelectionNudgeActions(hasSelection: boolean): CommandSpec[] {
  return selectionNudgeActions.map(action => ({ ...action,
    enabled: hasSelection,
    disabledReason: hasSelection ? undefined : "Select objects or molecule parts to nudge"
  }));
}

export function activateDocumentTabCommandId(id: string): string {
  return `document.activateTab.${id}`;
}

export function closeDocumentTabCommandId(id: string): string {
  return `document.closeTab.${id}`;
}

export function createDocumentTabActions(hasMultipleTabs: boolean): CommandSpec[] {
  const availability = {
    enabled: hasMultipleTabs,
    disabledReason: hasMultipleTabs ? undefined : "Only one document is open"
  };
  return [
    { id: "document.closeTab", title: "Close Document Tab", icon: "close", shortcut: "CmdOrCtrl+W", source: "core", ...availability },
    { id: "document.nextTab", title: "Next Document Tab", icon: "nextTab", shortcut: "Ctrl+Tab", source: "core", ...availability },
    { id: "document.previousTab", title: "Previous Document Tab", icon: "previousTab", shortcut: "Ctrl+Shift+Tab", source: "core", ...availability }
  ];
}

export function createQuickActions(
  document: ChemDraftDocument,
  selectedMolecule: MoleculeObject | undefined,
  availability: CommandAvailability = {}
): CommandSpec[] {
  const hasClipboardSelection =
    document.selection.objectIds.length > 0 || availability.hasMoleculeFragmentSelection === true;
  const textLabelDisabledReason = selectedTextToAtomLabelDisabledReason(document);
  return [
    ...createDocumentTabActions(availability.hasMultipleTabs === true),
    { id: "document.new", title: "New Document", icon: "new", shortcut: "Cmd+N", source: "core" },
    { id: "document.open", title: "Open Native Document", icon: "open", shortcut: "Cmd+O", source: "core" },
    { id: "document.save", title: "Save Native Document", icon: "save", shortcut: "Cmd+S", source: "core" },
    { id: "document.saveAs", title: "Save Native Document As", icon: "save", shortcut: "Shift+Cmd+S", source: "core" },
    { id: "edit.undo", title: "Undo", icon: "undo", shortcut: "Cmd+Z", source: "core", enabled: availability.canUndo === true },
    { id: "edit.redo", title: "Redo", icon: "redo", shortcut: "Shift+Cmd+Z", source: "core", enabled: availability.canRedo === true },
    { id: "edit.selectAll", title: "Select All", icon: "select", shortcut: "Cmd+A", source: "core" },
    {
      id: convertTextToAtomLabelCommandId,
      title: "Convert Text to Atom Label",
      icon: "atom",
      source: "core",
      enabled: textLabelDisabledReason === undefined,
      disabledReason: textLabelDisabledReason
    },
    { id: "clipboard.cut", title: "Cut", icon: "copy", shortcut: "Cmd+X", source: "core", enabled: hasClipboardSelection },
    { id: "clipboard.copy", title: "Copy", icon: "copy", shortcut: "Cmd+C", source: "core", enabled: hasClipboardSelection },
    { id: "clipboard.paste", title: "Paste", icon: "paste", shortcut: "Cmd+V", source: "core" },
    { id: "view.zoomOut", title: "Zoom Out", icon: "zoomOut", shortcut: "Cmd+-", source: "core" },
    { id: "view.zoomIn", title: "Zoom In", icon: "zoomIn", shortcut: "Cmd++", source: "core" },
    ...documentZoomActions,
    { id: "view.toggleToolPalette", title: "Toggle Tool Palette", icon: "palette", source: "core" },
    { id: "export.open", title: "Export...", icon: "export", shortcut: "Shift+Cmd+E", source: "core" },
    templateDialogAction,
    {
      id: "analyze.molecularProperties",
      title: "Molecular Inspector…",
      icon: "atom",
      source: "core"
      // Deliberately NOT gated on a selection. The window has its own empty state, and a menu item
      // that is greyed out reads as "this feature is broken" rather than "select something first".
      // With a structure selected it also runs the analysis; without one it just opens.
    },
    {
      id: "chemistry.validateSelection",
      title: "Validate Selected Structure",
      icon: "atom",
      source: "core",
      enabled: selectedMolecule !== undefined
    }
  ];
}

export const paletteGroups = getToolsetCommandGroups("core.main");

export const structureCleanupCommandId = "structure.cleanup2d";
export const convertTextToAtomLabelCommandId = "text.convertToAtomLabel";
export const structureSpin3dCommandId = "structure.spin3d";
export const structureInteractive3dCommandId = "structure.openInteractive3d";
/** Draw 3D View: a new drawing from the angle the selected molecule's stored 3D model stands at now. */
export const structureDrawModel3dViewCommandId = "structure.model3d.drawView";
export const structureCleanup3dCommandId = "structure.cleanup3d";
export const structureRotate3dCommandId = "structure.rotate3d";
export const ringInspectorToolsetId = "core.ringInspector";
export const toggleRingInspectorCommandId = "view.toggleRingInspector";
export const drawnStructureSettingsToolsetId = "core.drawnStructureSettings";
/** The analysis surface: one palette for every analysis of the selected structure. */
export const molecularInspectorToolsetId = "core.molecularInspector";
export const toggleDrawnStructureSettingsCommandId = "view.toggleDrawnStructureSettings";
export const artToolsetId = "core.art";
export const textToolsetId = "core.text";
export const drawnStructureSettingsTemplateImportCommandId = "drawnStructureSettings.template.import";
export const drawnStructureSettingsTemplateExportCommandId = "drawnStructureSettings.template.export";

export function nativeStylePresetCommandId(presetId: NativeStylePresetId): string {
  return `style.preset.apply.${presetId}`;
}

export const nativeStylePresetActions: CommandSpec[] = NativeStylePresets.map(preset => ({
  id: nativeStylePresetCommandId(preset.id), title: preset.name,
  icon: "style", source: "core", category: "object-style",
  description: "Apply to selected molecules and text, or to the document and new-object defaults when nothing is selected"
}));

export function nativeStylePresetIdForCommand(commandId: string): NativeStylePresetId | undefined {
  return NativeStylePresets.find(preset => nativeStylePresetCommandId(preset.id) === commandId)?.id;
}
export const artBooleanOperationCommandIds = {
  union: "art.boolean.union",
  subtract: "art.boolean.subtract",
  intersect: "art.boolean.intersect",
  split: "art.boolean.split"
} as const;

/**
 * Edit ▸ Copy As — serialize the selection (or the page) to the clipboard in a specific format.
 * Only formats the shipped engines can actually produce are listed (per the command-registry
 * rule: no permanently-disabled stubs). SLN, HELM, FASTA, and 3MF await their engines.
 */
export const copyAsActions: CommandSpec[] = [
  { id: "clipboard.copyAs.smiles", title: "Copy As SMILES", icon: "export", shortcut: "Alt+Cmd+C", source: "core", category: "edit" },
  { id: "clipboard.copyAs.inchi", title: "Copy As InChI", icon: "export", source: "core", category: "edit" },
  { id: "clipboard.copyAs.inchiKey", title: "Copy As InChI Key", icon: "export", source: "core", category: "edit" },
  { id: "clipboard.copyAs.cdxml", title: "Copy As CDXML Text", icon: "export", shortcut: "Cmd+D", source: "core", category: "edit" },
  { id: "clipboard.copyAs.mol", title: "Copy As MOL Text", icon: "export", shortcut: "Alt+Cmd+O", source: "core", category: "edit" },
  { id: "clipboard.copyAs.molV2000", title: "Copy As MOL V2000 Text", icon: "export", shortcut: "Alt+Shift+Cmd+O", source: "core", category: "edit" },
  { id: "clipboard.copyAs.svg", title: "Copy As SVG", icon: "export", source: "core", category: "edit" },
  { id: "clipboard.copyAs.png", title: "Copy As PNG", icon: "export", source: "core", category: "edit" }
];

/** The Copy As entries as (commandId, menu label) pairs for menu models. */
export const copyAsMenuItems: ReadonlyArray<{ commandId: string; label: string }> = [
  { commandId: "clipboard.copyAs.smiles", label: "SMILES" },
  { commandId: "clipboard.copyAs.inchi", label: "InChI" },
  { commandId: "clipboard.copyAs.inchiKey", label: "InChI Key" },
  { commandId: "clipboard.copyAs.cdxml", label: "CDXML Text" },
  { commandId: "clipboard.copyAs.mol", label: "MOL Text" },
  { commandId: "clipboard.copyAs.molV2000", label: "MOL V2000 Text" },
  { commandId: "clipboard.copyAs.svg", label: "SVG" },
  { commandId: "clipboard.copyAs.png", label: "PNG" }
];

export const fragmentSproutCommands = [
  ["cyclopropyl", "Cyclopropyl"], ["cyclobutyl", "Cyclobutyl"],
  ["alkyne", "Alkyne"], ["cyclopentadienyl", "Cyclopentadienyl"], ["phenyl", "Phenyl"]
] as const;

export type FragmentSproutKind = typeof fragmentSproutCommands[number][0];

export function fragmentSproutCommandId(kind: FragmentSproutKind): string {
  return `atom.sproutFragmentAtHoveredAtom.${kind}`;
}

export function fragmentSproutKindForCommand(commandId: string): FragmentSproutKind | undefined {
  return fragmentSproutCommands.find(([kind]) => fragmentSproutCommandId(kind) === commandId)?.[0];
}

// Hover actions take precedence over tool shortcuts while a target is under the pointer.
// Case-sensitive keys must stay free of tool/command shortcuts in BOTH presets.
// In particular, v selects in the default preset and j selects benzene in the alternate preset.
export const fragmentAtomDrawingHotkeys: Readonly<Record<string, string>> = {
  g: fragmentSproutCommandId("cyclopropyl"),
  u: fragmentSproutCommandId("cyclobutyl"),
  z: fragmentSproutCommandId("alkyne"),
  G: fragmentSproutCommandId("cyclopentadienyl"),
  J: fragmentSproutCommandId("phenyl")
};

export const fragmentBondDrawingHotkeys: Readonly<Record<string, string>> = {
  g: "bond.fuseRingAtHoveredBond.cyclopropane",
  u: "bond.fuseRingAtHoveredBond.cyclobutane",
  z: "bond.fuseDieneAtHoveredBond"
};

export const editActions: CommandSpec[] = [
  ...fragmentSproutCommands.map(([kind, label]): CommandSpec => ({
    id: fragmentSproutCommandId(kind), title: `Sprout ${label} at Hovered Atom`,
    icon: "bond", source: "core", category: "edit", description: `Attach a ${label} fragment to the hovered atom`
  })),
  { id: "bond.fuseRingAtHoveredBond.cyclopropane", title: "Fuse 3-Membered Ring at Hovered Bond",
    icon: "ring3", source: "core", category: "edit", description: "Fuse a cyclopropane onto the hovered bond" },
  { id: "bond.fuseDieneAtHoveredBond", title: "Fuse Cyclopentadiene at Hovered Bond",
    icon: "ring", source: "core", category: "edit", description: "Fuse a cyclopentadiene onto the hovered bond" },

  {
    id: "atom.addSingleBondToHoveredAtom",
    title: "Add Single Bond to Hovered Atom",
    icon: "bond",
    source: "core",
    shortcut: "1",
    category: "edit",
    description: "Grow a native single bond from the hovered atom"
  },
  {
    id: "bond.setHoveredBondOrder.single",
    title: "Set Hovered Bond to Single",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Set the hovered native bond to a single bond"
  },
  {
    id: "bond.setHoveredBondOrder.double",
    title: "Set Hovered Bond to Double",
    icon: "bond",
    source: "core",
    shortcut: "2",
    category: "edit",
    description: "Set the hovered native bond to a double bond; on a double bond, step its second line left, center, right"
  },
  {
    id: "bond.setHoveredBondOrder.triple",
    title: "Set Hovered Bond to Triple",
    icon: "bond",
    source: "core",
    shortcut: "3",
    category: "edit",
    description: "Set the hovered native bond to a triple bond"
  },
  {
    id: "atom.attachRingToHoveredAtom.benzene",
    title: "Attach Benzene at Hovered Atom",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Attach a benzene ring at the hovered atom, using a phenyl bond if sharing a carbon vertex would exceed its valence"
  },
  {
    id: "atom.attachRingToHoveredAtom.cyclohexane",
    title: "Attach Cyclohexane at Hovered Atom",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Attach a cyclohexane ring sharing the hovered atom"
  },
  {
    id: "atom.attachRingToHoveredAtom.cyclopentane",
    title: "Attach Cyclopentane at Hovered Atom",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Attach a cyclopentane ring sharing the hovered atom"
  },
  {
    id: "atom.sproutStereoBondAtHoveredAtom.wedge",
    title: "Add Wedge Bond to Hovered Atom",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Grow a bold wedge (up) bond from the hovered atom"
  },
  {
    id: "atom.sproutStereoBondAtHoveredAtom.hashed",
    title: "Add Hashed Bond to Hovered Atom",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Grow a hashed (down) bond from the hovered atom"
  },
  {
    id: "atom.sproutMethylideneAtHoveredAtom",
    title: "Add Methylidene to Hovered Atom",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Grow an exocyclic C=CH2 from the hovered carbon atom"
  },
  {
    id: "atom.sproutGemDimethylAtHoveredAtom",
    title: "Add gem-Dimethyl or Isopropyl to Hovered Atom",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Add two methyls directly with two free carbon valences, or isopropyl through one bond with one; leave fully substituted carbon unchanged"
  },
  {
    id: "atom.addCyclicBondToHoveredAtom",
    title: "Add Cyclic Bond to Hovered Atom",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Grow a bond that keeps turning to close a ring, or continue a terminal alkyne in a straight line"
  },
  {
    id: "bond.fuseRingAtHoveredBond.benzene",
    title: "Fuse Benzene at Hovered Bond",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Fuse a benzene ring onto the hovered bond"
  },
  {
    id: "bond.fuseRingAtHoveredBond.cyclobutane",
    title: "Fuse 4-Membered Ring at Hovered Bond",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Fuse a cyclobutane ring onto the hovered bond"
  },
  {
    id: "bond.fuseRingAtHoveredBond.cyclopentane",
    title: "Fuse 5-Membered Ring at Hovered Bond",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Fuse a cyclopentane ring onto the hovered bond"
  },
  {
    id: "bond.fuseRingAtHoveredBond.cyclohexane",
    title: "Fuse 6-Membered Ring at Hovered Bond",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Fuse a cyclohexane ring onto the hovered bond"
  },
  {
    id: "bond.fuseRingAtHoveredBond.cycloheptane",
    title: "Fuse 7-Membered Ring at Hovered Bond",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Fuse a cycloheptane ring onto the hovered bond"
  },
  {
    id: "bond.fuseRingAtHoveredBond.cyclooctane",
    title: "Fuse 8-Membered Ring at Hovered Bond",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Fuse a cyclooctane ring onto the hovered bond"
  },
  {
    id: "bond.fuseRingAtHoveredBond.chairCyclohexaneA",
    title: "Fuse Chair Cyclohexane at Hovered Bond",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Fuse a chair cyclohexane onto the hovered bond"
  },
  {
    id: "bond.fuseRingAtHoveredBond.chairCyclohexaneB",
    title: "Fuse Flipped Chair Cyclohexane at Hovered Bond",
    icon: "ring",
    source: "core",
    category: "edit",
    description: "Fuse the flipped chair cyclohexane onto the hovered bond"
  },
  {
    id: "bond.setHoveredBondDisplay.wedge",
    title: "Set Hovered Bond Display: Wedge",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Display the hovered native bond as a wedge stereo bond"
  },
  {
    id: "bond.setHoveredBondDisplay.hashed",
    title: "Set Hovered Bond Display: Hashed",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Display the hovered native bond as a hashed stereo bond"
  },
  {
    id: "bond.setHoveredBondDisplay.dashed",
    title: "Set Hovered Bond Display: Dashed",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Draw the hovered native bond as a dashed single bond, which counts as a real bond"
  },
  {
    id: "bond.setHoveredBondDisplay.dative",
    title: "Set Hovered Bond Display: Dative",
    icon: "dativeBond",
    source: "core",
    category: "edit",
    searchTerms: dativeBondSearchTerms,
    description: "Draw the hovered native bond as a dative arrow from donor to acceptor, or turn the arrow round"
  },
  {
    id: "bond.setHoveredBondDisplay.hydrogen",
    title: "Set Hovered Bond Display: Hydrogen",
    icon: "hydrogenBond",
    source: "core",
    category: "edit",
    searchTerms: hydrogenBondSearchTerms,
    description: "Make the hovered native bond a hydrogen bond, which is no chemical bond"
  },
  {
    id: "bond.setHoveredBondDisplay.bold",
    title: "Set Hovered Bond Display: Bold",
    icon: "bond",
    source: "core",
    category: "edit",
    description: "Display the hovered native bond as a bold bond"
  },
  {
    id: "atom.addCarbonylToHoveredAtom",
    title: "Add Carbonyl or Oxo to Hovered Atom",
    icon: "bond",
    source: "core",
    shortcut: "K",
    category: "edit",
    description: "Add C=O at carbon, or add =O directly at sulfur or phosphorus"
  },
  {
    id: "atom.addPositiveChargeToHoveredAtom",
    title: "Add Positive Charge to Hovered Atom",
    icon: "charge",
    source: "core",
    category: "edit",
    description: "Place a positive charge near the hovered atom"
  },
  {
    id: "atom.addNegativeChargeToHoveredAtom",
    title: "Add Negative Charge to Hovered Atom",
    icon: "charge",
    source: "core",
    category: "edit",
    description: "Place a negative charge near the hovered atom"
  },
  {
    id: "atom.addRadicalToHoveredAtom",
    title: "Add Radical to Hovered Atom",
    icon: "charge",
    source: "core",
    category: "edit",
    description: "Place a radical dot near the hovered atom"
  },
  {
    id: "edit.deleteHoveredNativeTarget",
    title: "Delete Selection or Hovered Atom/Bond",
    icon: "select",
    source: "core",
    shortcut: "Backspace",
    category: "edit",
    description: "Delete the selected object, or the hovered native atom or bond"
  },
  {
    id: "edit.forwardDeleteHoveredNativeTarget",
    title: "Forward Delete Selection or Hovered Atom/Bond",
    icon: "select",
    source: "core",
    shortcut: "Delete",
    category: "edit",
    description: "Delete the selected object, or the hovered native atom or bond"
  }
];

/** ChemDraw's numeric drawing hotkeys over a hovered ATOM (shared by both keybinding schemes). */
export const numericAtomDrawingHotkeys: Readonly<Record<string, string>> = {
  "0": "atom.addCyclicBondToHoveredAtom",
  "1": "atom.addSingleBondToHoveredAtom",
  "2": "atom.addCarbonylToHoveredAtom",
  "3": "atom.attachRingToHoveredAtom.benzene",
  "4": "atom.sproutStereoBondAtHoveredAtom.wedge",
  "5": "atom.sproutStereoBondAtHoveredAtom.hashed",
  "6": "atom.attachRingToHoveredAtom.cyclohexane",
  "7": "atom.attachRingToHoveredAtom.cyclopentane",
  "8": "atom.sproutMethylideneAtHoveredAtom",
  "9": "atom.sproutGemDimethylAtHoveredAtom"
};

/** ChemDraw's numeric drawing hotkeys over a hovered BOND (shared by both keybinding schemes). */
export const numericBondDrawingHotkeys: Readonly<Record<string, string>> = {
  "1": "bond.setHoveredBondOrder.single",
  "2": "bond.setHoveredBondOrder.double",
  "3": "bond.setHoveredBondOrder.triple",
  "4": "bond.fuseRingAtHoveredBond.cyclobutane",
  "5": "bond.fuseRingAtHoveredBond.cyclopentane",
  "6": "bond.fuseRingAtHoveredBond.cyclohexane",
  "7": "bond.fuseRingAtHoveredBond.cycloheptane",
  "8": "bond.fuseRingAtHoveredBond.cyclooctane",
  "9": "bond.fuseRingAtHoveredBond.chairCyclohexaneA",
  "0": "bond.fuseRingAtHoveredBond.chairCyclohexaneB"
};

export function atomElementCommandId(element: NativeHotkeyElement): string {
  return `atom.setHoveredElement.${element}`;
}

/**
 * ChemDraw-parity nickname labels placed by hover hotkeys. Each sets the hovered atom's label
 * VERBATIM: the document keeps "OMe". The chemistry reads the group the label names from the
 * template library's abbreviation table (`nativeAtomLabelReading`), so the badge checks its free
 * valence and the formula and exports count its real atoms. R, X and ? are placeholders; D is
 * deuterium. "Ac" is deliberately ABSENT: it normalizes to actinium, and elements win over the
 * abbreviation table, so `A` stays unmapped.
 */
export const nativeNicknameLabels = [
  "D", "Et", "CO2Me", "CF3", "Cbz", "Me", "MgBr", "NO2", "OMe", "Ph", "Fmoc", "R", "X", "Boc", "N3", "?"
] as const;
export type NativeNicknameLabel = typeof nativeNicknameLabels[number];

export function atomLabelCommandId(label: NativeNicknameLabel): string {
  // The visible unknown label is punctuation, but toolbar customization persists command IDs
  // through a schema that permits only alphanumeric tokens between separators.
  const token = label === "?" ? "unknown" : label;
  return `atom.setHoveredLabel.${token}`;
}

export const nicknameLabelByCommandId: ReadonlyMap<string, NativeNicknameLabel> = new Map(
  nativeNicknameLabels.map((label) => [atomLabelCommandId(label), label])
);

export const atomNicknameLabelActions: CommandSpec[] = [...nicknameLabelByCommandId].map(([id, label]) => ({
  id,
  title: `Label Hovered Atom: ${label}`,
  icon: "atom",
  source: "core",
  category: "edit",
  description: `Set the hovered native atom's label to ${label}`
}));

export const atomElementActions: CommandSpec[] = nativeHotkeyElements.map((element) => ({
  id: atomElementCommandId(element),
  title: `Set Hovered Atom: ${element}`,
  icon: "atom",
  source: "core",
  category: "edit",
  description: `Set the hovered native atom to ${element}`
}));

/** Opens the Preferences window (Spin 3D refinement mode, future app settings). */
export const PREFERENCES_COMMAND_ID = "view.togglePreferences";
export const KEYBOARD_PREFERENCES_COMMAND_ID = "view.openKeyboardPreferences";

export const viewActions: CommandSpec[] = [
  {
    id: PREFERENCES_COMMAND_ID,
    title: "Preferences…",
    icon: "inspector",
    source: "core",
    shortcut: "Cmd+,",
    category: "view",
    description: "Open or close the Preferences window"
  },
  {
    id: SPIN3D_DEBUGGER_COMMAND_ID,
    title: "Toggle 3D Debugger",
    icon: "inspector",
    source: "core",
    category: "view",
    description: "Open or close the 3D spin debugger window"
  },
  {
    id: toggleRingInspectorCommandId,
    title: "Toggle Rings Toolbar",
    icon: "inspector",
    source: "core",
    category: "view",
    description: "Open or close the Rings toolbar"
  },
  {
    id: toggleDrawnStructureSettingsCommandId,
    title: "Toggle Drawn Structure Settings",
    icon: "inspector",
    source: "core",
    category: "view",
    description: "Open or close Drawn Structure Settings"
  },
  {
    id: "view.toggleRulers",
    title: "Toggle Rulers",
    icon: "grid",
    source: "core",
    shortcut: "Cmd+R",
    category: "view",
    description: "Show or hide document rulers"
  },
  {
    id: "view.toggleCrosshairs",
    title: "Toggle Crosshairs",
    icon: "align",
    source: "core",
    shortcut: "Shift+Cmd+R",
    category: "view",
    description: "Show or hide document crosshairs"
  }
];

export const pageSizeActions: CommandSpec[] = MinimalPageSizePresetIds.map((presetId) => {
  const preset = findPageSizePreset(presetId);
  return {
    id: `page.setSize.${presetId}`,
    title: `Set Page Size: ${preset.title}`,
    icon: "grid",
    source: "core",
    category: "page",
    description: `Set the active page size to ${preset.title}`
  };
});

/** Opens the custom page-size dialog (File ▸ Page Setup ▸ Custom Size…). */
export const PAGE_CUSTOM_SIZE_COMMAND_ID = "page.setSizeCustom";

export const pageCustomSizeAction: CommandSpec = {
  id: PAGE_CUSTOM_SIZE_COMMAND_ID,
  title: "Set Page Size: Custom…",
  icon: "grid",
  source: "core",
  category: "page",
  description: "Enter a custom page width and height in inches or millimeters"
};

export const pageOrientationActions: CommandSpec[] = [
  {
    id: "page.setOrientation.portrait",
    title: "Set Page Orientation: Portrait",
    icon: "grid",
    source: "core",
    category: "page",
    description: "Set the active page orientation to portrait"
  },
  {
    id: "page.setOrientation.landscape",
    title: "Set Page Orientation: Landscape",
    icon: "grid",
    source: "core",
    category: "page",
    description: "Set the active page orientation to landscape"
  }
];

export const textFontCommands = [
  { id: "text.font.system", title: "Font: System Sans", fontFamily: "Arial, Helvetica, sans-serif" },
  { id: "text.font.times", title: "Font: Times", fontFamily: "Times New Roman, Times, serif" },
  { id: "text.font.courier", title: "Font: Courier", fontFamily: "Courier New, Courier, monospace" },
  { id: "text.font.georgia", title: "Font: Georgia", fontFamily: "Georgia, serif" }
] as const;

export const textSizeCommands = [
  { id: "text.size.10", title: "Size: 10 pt", fontSizePx: 13.333 },
  { id: "text.size.12", title: "Size: 12 pt", fontSizePx: 16 },
  { id: "text.size.14", title: "Size: 14 pt", fontSizePx: 18.667 },
  { id: "text.size.18", title: "Size: 18 pt", fontSizePx: 24 },
  { id: "text.size.20", title: "Size: 20 pt", fontSizePx: 26.667 },
  { id: "text.size.24", title: "Size: 24 pt", fontSizePx: 32 }
] as const;

export const textColorCommands = [
  { id: "text.color.black", title: "Color: Black", color: "#111111" },
  { id: "text.color.white", title: "Color: White", color: "#ffffff" },
  { id: "text.color.blue", title: "Color: Blue", color: "#1f5fbf" },
  { id: "text.color.red", title: "Color: Red", color: "#b3261e" },
  { id: "text.color.green", title: "Color: Green", color: "#1d7f68" },
  { id: "text.color.gray", title: "Color: Gray", color: "#52616b" },
  { id: "text.color.cyan", title: "Color: Cyan", color: "#087ea4" },
  { id: "text.color.magenta", title: "Color: Magenta", color: "#9b287b" },
  { id: "text.color.yellow", title: "Color: Yellow", color: "#d9a400" },
  { id: "text.color.orange", title: "Color: Orange", color: "#c75c12" },
  { id: "text.color.purple", title: "Color: Purple", color: "#6046a8" }
] as const;

export const objectColorCommands = [
  { id: "object.color.black", title: "Object Color: Black", color: "#111111" },
  { id: "object.color.white", title: "Object Color: White", color: "#ffffff" },
  { id: "object.color.blue", title: "Object Color: Blue", color: "#1f5fbf" },
  { id: "object.color.red", title: "Object Color: Red", color: "#b3261e" },
  { id: "object.color.green", title: "Object Color: Green", color: "#1d7f68" },
  { id: "object.color.gray", title: "Object Color: Gray", color: "#52616b" },
  { id: "object.color.cyan", title: "Object Color: Cyan", color: "#087ea4" },
  { id: "object.color.magenta", title: "Object Color: Magenta", color: "#9b287b" },
  { id: "object.color.yellow", title: "Object Color: Yellow", color: "#d9a400" },
  { id: "object.color.orange", title: "Object Color: Orange", color: "#c75c12" },
  { id: "object.color.purple", title: "Object Color: Purple", color: "#6046a8" }
] as const satisfies readonly {
  id: `object.color.${string}`;
  title: string;
  color: string;
}[];

export const objectStyleTargetCommands = [
  { id: "object.style.target.fill", title: "Target Fill", target: "fill" },
  { id: "object.style.target.stroke", title: "Target Stroke", target: "stroke" }
] as const satisfies readonly { id: string; title: string; target: "fill" | "stroke" }[];

export const objectStyleNoneCommands = [
  { id: "object.style.fill.none", title: "No Fill", target: "fill" },
  { id: "object.style.stroke.none", title: "No Stroke", target: "stroke" }
] as const satisfies readonly { id: string; title: string; target: "fill" | "stroke" }[];

export const objectStyleSwapCommand = {
  id: "object.style.swapFillStroke",
  title: "Swap Fill and Stroke"
} as const;

export const objectGradientReverseCommand = {
  id: "object.gradient.reverseStops",
  title: "Reverse Gradient Stops"
} as const;

export const objectGradientRotateCommand = {
  id: "object.gradient.rotateStops",
  title: "Rotate Gradient Stops"
} as const;

export const objectGradientAddStopCommand = {
  id: "object.gradient.addStop",
  title: "Add Gradient Stop"
} as const;

export const objectGradientDeleteStopCommand = {
  id: "object.gradient.deleteStop",
  title: "Delete Gradient Stop"
} as const;

export const distributeModeCommandIds = {
  centers: "layout.distribute.mode.centers",
  spacing: "layout.distribute.mode.spacing"
} as const;

export const arrangementLayoutLabels: Record<ArrangementLayout, string> = {
  circle: "Circle", oval: "Oval", grid: "Grid", row: "Row", column: "Column"
};
export function arrangementCommandId(layout: ArrangementLayout, gridAlignment: ArrangementGridAlignment = "center"): string {
  return `layout.arrange.${layout}${layout === "grid" && gridAlignment !== "center" ? `.${gridAlignment}` : ""}`;
}
export function arrangementLayoutForCommand(commandId: string): ArrangementLayout | undefined {
  if (commandId === arrangementCommandId("grid", "left") || commandId === arrangementCommandId("grid", "right")) return "grid";
  return ArrangementLayouts.find((layout) => arrangementCommandId(layout) === commandId);
}
export function arrangementGridAlignmentForCommand(commandId: string): ArrangementGridAlignment | undefined {
  return ArrangementGridAlignments.find((alignment) => arrangementCommandId("grid", alignment) === commandId);
}
export function arrangementIconName(layout: ArrangementLayout, gridAlignment: ArrangementGridAlignment = "center"): IconName {
  if (layout === "grid") return gridAlignment === "left" ? "arrangeGridLeft" : gridAlignment === "right" ? "arrangeGridRight" : "arrangeGridCenter";
  return { circle: "arrange", oval: "arrangeOval", row: "arrangeRow", column: "arrangeColumn" }[layout] as IconName;
}

export type ObjectPaintType = "none" | "solid" | "linear-gradient" | "radial-gradient" | "gloss";

export const objectPaintTypeCommands = [
  { id: "object.paint.type.none", title: "Paint Type: None", paintType: "none", label: "None" },
  { id: "object.paint.type.solid", title: "Paint Type: Solid", paintType: "solid", label: "Solid" },
  { id: "object.paint.type.linearGradient", title: "Paint Type: Linear Gradient", paintType: "linear-gradient", label: "Linear" },
  { id: "object.paint.type.radialGradient", title: "Paint Type: Radial Gradient", paintType: "radial-gradient", label: "Radial" },
  { id: "object.paint.type.gloss", title: "Paint Type: Gloss", paintType: "gloss", label: "Gloss" }
] as const satisfies readonly {
  id: string;
  title: string;
  paintType: ObjectPaintType;
  label: string;
}[];

export type ObjectEffectKind = GraphicEffect["kind"] | "none";
export type ObjectAdjustableEffectKind = Exclude<ObjectEffectKind, "none">;

export const objectEffectCommands = [
  { id: "object.effect.none", title: "Clear Art Effects", effectKind: "none", label: "Clear" },
  { id: "object.effect.shadow", title: "Art Effect: Shadow", effectKind: "shadow", label: "Shadow" },
  { id: "object.effect.glow", title: "Art Effect: Glow", effectKind: "glow", label: "Glow" },
  { id: "object.effect.sketch", title: "Art Effect: Sketch", effectKind: "sketch", label: "Sketch" }
] as const satisfies readonly {
  id: string;
  title: string;
  effectKind: ObjectEffectKind;
  label: string;
}[];

export const objectStrokeWidthCommands = [
  { id: "object.stroke.width.1", title: "Stroke Width: 1 px", strokeWidth: 1 },
  { id: "object.stroke.width.1_5", title: "Stroke Width: 1.5 px", strokeWidth: 1.5 },
  { id: "object.stroke.width.2", title: "Stroke Width: 2 px", strokeWidth: 2 },
  { id: "object.stroke.width.3", title: "Stroke Width: 3 px", strokeWidth: 3 },
  { id: "object.stroke.width.5", title: "Stroke Width: 5 px", strokeWidth: 5 }
] as const satisfies readonly { id: string; title: string; strokeWidth: number }[];

export const objectStrokeDashCommands = [
  { id: "object.stroke.dash.solid", title: "Solid Stroke", strokeDasharray: undefined },
  { id: "object.stroke.dash.dashed", title: "Dashed Stroke", strokeDasharray: "8 6" },
  { id: "object.stroke.dash.long", title: "Long Dash Stroke", strokeDasharray: "14 7" },
  { id: "object.stroke.dash.dotted", title: "Dotted Stroke", strokeDasharray: "0 6", strokeLineCap: "round" },
  { id: "object.stroke.dash.dashDot", title: "Dash-Dot Stroke", strokeDasharray: "8 5 0 5", strokeLineCap: "round" }
] as const satisfies readonly {
  id: string;
  title: string;
  strokeDasharray?: string;
  strokeLineCap?: "round";
}[];

export type ObjectMarkerHandleId = "markerStart" | "markerEnd";

const objectMarkerKindEntries = [
  { key: "none", kind: "none", label: "None" },
  { key: "filledArrow", kind: "filled-arrow", label: "Filled" },
  { key: "openArrow", kind: "open-arrow", label: "Open" },
  { key: "halfArrow", kind: "half-arrow", label: "Half" },
  { key: "bar", kind: "bar", label: "Bar" },
  { key: "dot", kind: "dot", label: "Dot" },
  { key: "diamond", kind: "diamond", label: "Diamond" },
  { key: "chevron", kind: "chevron", label: "Chevron" }
] as const satisfies readonly { key: string; kind: GraphicMarker["kind"]; label: string }[];

/** Arrowhead (markerEnd) and tail (markerStart) kind presets — a closed enum crossed with the two
 *  ends, so a static array like the other stroke-family commands. Rendered as select options in the
 *  arrow style widget; never manifest items. */
export const objectMarkerKindCommands = (["markerEnd", "markerStart"] as const).flatMap((markerId) =>
  objectMarkerKindEntries.map((entry) => ({
    id: `object.marker.${markerId === "markerEnd" ? "end" : "start"}.kind.${entry.key}`,
    title: `${markerId === "markerEnd" ? "Arrowhead" : "Arrow Tail"}: ${entry.label}`,
    markerId,
    kind: entry.kind,
    label: entry.label
  }))
) satisfies readonly {
  id: string;
  title: string;
  markerId: ObjectMarkerHandleId;
  kind: GraphicMarker["kind"];
  label: string;
}[];

export function objectMarkerKindCommandId(markerId: ObjectMarkerHandleId, kind: GraphicMarker["kind"]): string {
  const entry = objectMarkerKindEntries.find((candidate) => candidate.kind === kind) ?? objectMarkerKindEntries[0];
  return `object.marker.${markerId === "markerEnd" ? "end" : "start"}.kind.${entry.key}`;
}

export function objectMarkerKindForCommand(
  commandId: string
): { markerId: ObjectMarkerHandleId; kind: GraphicMarker["kind"] } | undefined {
  const command = objectMarkerKindCommands.find((candidate) => candidate.id === commandId);
  return command ? { markerId: command.markerId, kind: command.kind } : undefined;
}

export const objectStrokeLineCapCommands = [
  { id: "object.stroke.cap.butt", title: "Line Ends: Flat", strokeLineCap: "butt" },
  { id: "object.stroke.cap.round", title: "Line Ends: Round", strokeLineCap: "round" },
  { id: "object.stroke.cap.square", title: "Line Ends: Square", strokeLineCap: "square" }
] as const satisfies readonly { id: string; title: string; strokeLineCap: "butt" | "round" | "square" }[];

export const objectStrokeLineJoinCommands = [
  { id: "object.stroke.join.miter", title: "Corners: Sharp", strokeLineJoin: "miter" },
  { id: "object.stroke.join.round", title: "Corners: Round", strokeLineJoin: "round" },
  { id: "object.stroke.join.bevel", title: "Corners: Bevel", strokeLineJoin: "bevel" }
] as const satisfies readonly { id: string; title: string; strokeLineJoin: "miter" | "round" | "bevel" }[];

export const customTextColorCommandPrefix = "text.color.custom.";
export const customObjectColorCommandPrefix = "object.color.custom.";
export const customObjectOpacityCommandPrefix = "object.opacity.custom.";
export const customObjectFillOpacityCommandPrefix = "object.fillOpacity.custom.";
export const customObjectStrokeOpacityCommandPrefix = "object.strokeOpacity.custom.";
export const customObjectGradientStopColorCommandPrefix = "object.gradient.stopColor.";
export const customObjectGradientStopOpacityCommandPrefix = "object.gradient.stopOpacity.";
export const customObjectGradientStopOffsetCommandPrefix = "object.gradient.stopOffset.";
export const customObjectGradientDeleteStopCommandPrefix = "object.gradient.deleteStop.";
export const customObjectEffectColorCommandPrefix = "object.effect.color.";
export const customObjectEffectOpacityCommandPrefix = "object.effect.opacity.";
export const customObjectEffectSizeCommandPrefix = "object.effect.size.";
export const customObjectEffectDisableCommandPrefix = "object.effect.disable.";
export const customMoleculeRingFillColorCommandPrefix = "molecule.ring.fill.color:";
export const customMoleculeRingFillNoneCommandPrefix = "molecule.ring.fill.none:";
export const customMoleculeRingFillOpacityCommandPrefix = "molecule.ring.fill.opacity:";
export const customMoleculeRingEffectCommandPrefix = "molecule.ring.effect:";
export const customMoleculeRingEffectColorCommandPrefix = "molecule.ring.effect.color:";
export const customMoleculeRingEffectOpacityCommandPrefix = "molecule.ring.effect.opacity:";
export const customMoleculeRingEffectSizeCommandPrefix = "molecule.ring.effect.size:";
export const customMoleculeRingEffectDisableCommandPrefix = "molecule.ring.effect.disable:";
export const customMoleculeStructureChainAngleCommandPrefix = "molecule.structure.chainAngle:";
export const customMoleculeStructureBondLengthCommandPrefix = "molecule.structure.bondLength:";
export const customMoleculeStructureBondStrokeWidthCommandPrefix = "molecule.structure.bondStrokeWidth:";
export const customMoleculeStructureBondBoldWidthCommandPrefix = "molecule.structure.bondBoldWidth:";
export const customMoleculeStructureBondColorCommandPrefix = "molecule.structure.bondColor:";
export const customMoleculeStructureBondLineCapCommandPrefix = "molecule.structure.bondLineCap:";
export const customMoleculeStructureBondSpacingModeCommandPrefix = "molecule.structure.bondSpacingMode:";
export const customMoleculeStructureBondSpacingPercentCommandPrefix = "molecule.structure.bondSpacingPercent:";
export const customMoleculeStructureMultipleBondGapCommandPrefix = "molecule.structure.multipleBondGap:";
export const customMoleculeStructureDoubleBondInsetCommandPrefix = "molecule.structure.doubleBondInset:";
export type DoubleBondPosition = "left" | "center" | "right" | "automatic";
export type BondStereoValue = "either" | "geometry" | "flipped";
export function moleculeBondStereoCommandId(value: BondStereoValue): string {
  return `molecule.bondStereo:${value}`;
}
export function moleculeBondStereoForCommand(id: string): { value: BondStereoValue } | undefined {
  return (["either", "geometry", "flipped"] as const).map(value => ({ value }))
    .find(({ value }) => moleculeBondStereoCommandId(value) === id);
}
export function createBondStereoActions(state: {
  eitherDisabledReason?: string; geometryDisabledReason?: string; descriptor?: "E" | "Z";
}): CommandSpec[] {
  return (["either", "geometry"] as const).map(value => {
    const disabledReason = value === "either" ? state.eitherDisabledReason : state.geometryDisabledReason;
    return {
      id: moleculeBondStereoCommandId(value),
      title: value === "either" ? "Mark E/Z as unspecified" : `Use drawn geometry${state.descriptor ? ` (${state.descriptor})` : ""}`,
      icon: "bond", source: "core", category: "molecule", enabled: !disabledReason, disabledReason
    };
  });
}
/** Exposed by the open-bond popover, leaving the inspector's existing actions intact. */
export function createFlippedBondStereoAction(state: { descriptor?: "E" | "Z" }, disabledReason?: string): CommandSpec {
  return {
    id: moleculeBondStereoCommandId("flipped"),
    title: `Use the other geometry${state.descriptor ? ` (${state.descriptor === "E" ? "Z" : "E"})` : ""}`,
    icon: "bond", source: "core", category: "molecule", enabled: !disabledReason, disabledReason
  };
}
export function moleculeDoubleBondPositionCommandId(value: DoubleBondPosition): string {
  return `molecule.structure.doubleBondPosition:${value}`;
}
export function moleculeDoubleBondPositionForCommand(commandId: string): { value: DoubleBondPosition } | undefined {
  return (["left", "center", "right", "automatic"] as const)
    .map((value) => ({ value }))
    .find(({ value }) => moleculeDoubleBondPositionCommandId(value) === commandId);
}
export function createDoubleBondPositionActions(targetCount: number): CommandSpec[] {
  return (["left", "center", "right", "automatic"] as const).map((value) => ({
    id: moleculeDoubleBondPositionCommandId(value),
    title: `Double-bond position: ${value}`,
    source: "core",
    icon: "bond",
    enabled: targetCount > 0,
    disabledReason: targetCount > 0 ? undefined : "Select a double bond"
  }));
}
export const customMoleculeStructureBondMarginWidthCommandPrefix = "molecule.structure.bondMarginWidth:";
export const customMoleculeStructureBondHashSpacingCommandPrefix = "molecule.structure.bondHashSpacing:";
export const customMoleculeStructureOverlapClearanceCommandPrefix = "molecule.structure.overlapClearance:";
export const customMoleculeStructureAtomQueryIndicatorsCommandPrefix = "molecule.structure.atomIndicators.query:";
export const customMoleculeStructureAtomStereochemistryCommandPrefix = "molecule.structure.atomIndicators.stereochemistry:";
export const customMoleculeStructureAtomEnhancedStereochemistryCommandPrefix = "molecule.structure.atomIndicators.enhancedStereochemistry:";
export const customMoleculeStructureAtomNumbersCommandPrefix = "molecule.structure.atomIndicators.atomNumbers:";
export const customMoleculeStructureBondQueryIndicatorsCommandPrefix = "molecule.structure.bondIndicators.query:";
export const customMoleculeStructureBondStereochemistryCommandPrefix = "molecule.structure.bondIndicators.stereochemistry:";
export const customMoleculeStructureBondReactionIndicatorsCommandPrefix = "molecule.structure.bondIndicators.reaction:";
export const customMoleculeAtomLabelFontFamilyCommandPrefix = "molecule.atomLabel.fontFamily:";
export const customMoleculeAtomLabelFontFaceCommandPrefix = "molecule.atomLabel.fontFace:";
export const customMoleculeAtomLabelFontSizeCommandPrefix = "molecule.atomLabel.fontSize:";
export const customMoleculeAtomLabelColorCommandPrefix = "molecule.atomLabel.color:";
// Text objects can be set to any installed system font family, carried as a dynamic
// command id (family name percent-encoded) rather than one of the fixed presets.
export const customTextFontFamilyCommandPrefix = "text.font.family:";
export const customMoleculeAtomLabelBackgroundColorCommandPrefix = "molecule.atomLabel.backgroundColor:";
export const customMoleculeAtomLabelPaddingCommandPrefix = "molecule.atomLabel.padding:";
export const customMoleculeAtomLabelBondClearanceCommandPrefix = "molecule.atomLabel.bondClearance:";
export const customMoleculeAtomLabelAlignmentCommandPrefix = "molecule.atomLabel.alignment:";
export const customMoleculeAtomLabelPlacementCommandPrefix = "molecule.atomLabel.placement:";
export const customMoleculeAtomLabelShowTerminalCarbonsCommandPrefix = "molecule.atomLabel.showTerminalCarbons:";
export const customMoleculeAtomLabelHideImplicitHydrogensCommandPrefix = "molecule.atomLabel.hideImplicitHydrogens:";
// Arrowhead size rides a dynamic id like the molecule numerics; it sets every non-none head on the
// selection, matching the canvas handle's symmetric default. Range/step come from the art engine so
// the command and the handle drag can never disagree about the snap.
export const customObjectMarkerSizeCommandPrefix = "object.marker.size:";

export const objectMarkerNumberRanges = {
  markerSizePx: { min: MARKER_SIZE_STEP_PX, max: MARKER_SIZE_MAX_PX, step: MARKER_SIZE_STEP_PX }
} as const;

// No-reaction cross size rides its own dynamic id. "Auto" (no stored size) derives from the
// stroke width in the art engine, so it keeps proportion with the shaft; the explicit sizes
// share the engine's clamp bounds.
export const customObjectShaftMarkSizeCommandPrefix = "object.shaftMark.size:";
export const objectShaftMarkSizeAutoCommandId = "object.shaftMark.sizeAuto";

export const objectShaftMarkNumberRanges = {
  sizePx: { min: SHAFT_MARK_SIZE_MIN_PX, max: SHAFT_MARK_SIZE_MAX_PX, step: 1 }
} as const;

export const moleculeStructureNumberRanges = {
  chainAngleDegrees: { min: 1, max: 179, step: 1 },
  bondLengthPx: { min: 8, max: 120, step: 0.5 },
  bondStrokeWidthPx: { min: 0.25, max: 12, step: 0.25 },
  bondBoldWidthPx: { min: 0.25, max: 32, step: 0.25 },
  bondSpacingPercent: { min: 1, max: 100, step: 1 },
  multipleBondGapPx: { min: 0.5, max: 24, step: 0.25 },
  doubleBondInsetPx: { min: 0, max: 24, step: 0.25 },
  bondMarginWidthPx: { min: 0, max: 32, step: 0.25 },
  bondHashSpacingPx: { min: 2, max: 32, step: 0.25 },
  bondOverlapClearancePx: { min: 0, max: 32, step: 0.5 }
} as const;

export const moleculeAtomLabelNumberRanges = {
  fontSizePx: { min: 6, max: 96, step: 0.5 },
  paddingPx: { min: 0, max: 16, step: 0.25 },
  bondClearancePx: { min: 0, max: 32, step: 0.5 }
} as const;

export function textCustomColorCommandId(color: string): string {
  return `${customTextColorCommandPrefix}${normalizeHexColor(color)?.slice(1) ?? "111111"}`;
}

export function objectCustomColorCommandId(color: string): string {
  return `${customObjectColorCommandPrefix}${normalizeHexColor(color)?.slice(1) ?? "111111"}`;
}

export function objectOpacityCommandId(opacity: number): string {
  return `${customObjectOpacityCommandPrefix}${opacityPercent(opacity)}`;
}

export function objectFillOpacityCommandId(opacity: number): string {
  return `${customObjectFillOpacityCommandPrefix}${opacityPercent(opacity)}`;
}

export function objectStrokeOpacityCommandId(opacity: number): string {
  return `${customObjectStrokeOpacityCommandPrefix}${opacityPercent(opacity)}`;
}

export function objectGradientStopColorCommandId(stopIndex: number, color: string): string {
  const normalized = normalizeHexColor(color) ?? "#111111";
  return `${customObjectGradientStopColorCommandPrefix}${normalizeStopIndex(stopIndex)}.${normalized.slice(1)}`;
}

export function objectGradientStopOpacityCommandId(stopIndex: number, opacity: number): string {
  return `${customObjectGradientStopOpacityCommandPrefix}${normalizeStopIndex(stopIndex)}.${opacityPercent(opacity)}`;
}

export function objectGradientStopOffsetCommandId(stopIndex: number, offset: number): string {
  return `${customObjectGradientStopOffsetCommandPrefix}${normalizeStopIndex(stopIndex)}.${unitPercent(offset)}`;
}

export function objectGradientDeleteStopCommandId(stopIndex: number): string {
  return `${customObjectGradientDeleteStopCommandPrefix}${normalizeStopIndex(stopIndex)}`;
}

export function objectEffectColorCommandId(effectKind: ObjectAdjustableEffectKind, color: string): string {
  const normalized = normalizeHexColor(color) ?? "#111111";
  return `${customObjectEffectColorCommandPrefix}${effectKind}.${normalized.slice(1)}`;
}

export function objectEffectOpacityCommandId(effectKind: ObjectAdjustableEffectKind, opacity: number): string {
  return `${customObjectEffectOpacityCommandPrefix}${effectKind}.${opacityPercent(opacity)}`;
}

export function objectEffectSizeCommandId(effectKind: ObjectAdjustableEffectKind, size: number): string {
  return `${customObjectEffectSizeCommandPrefix}${effectKind}.${unitPercent(size)}`;
}

export function objectEffectDisableCommandId(effectKind: ObjectAdjustableEffectKind): string {
  return `${customObjectEffectDisableCommandPrefix}${effectKind}`;
}

export function moleculeRingFillColorCommandId(ringKey: string, color: string): string {
  const normalized = normalizeHexColor(color) ?? "#111111";
  return `${customMoleculeRingFillColorCommandPrefix}${encodeMoleculeRingKey(ringKey)}:${normalized.slice(1)}`;
}

export function moleculeRingFillNoneCommandId(ringKey: string): string {
  return `${customMoleculeRingFillNoneCommandPrefix}${encodeMoleculeRingKey(ringKey)}`;
}

export function moleculeRingFillOpacityCommandId(ringKey: string, opacity: number): string {
  return `${customMoleculeRingFillOpacityCommandPrefix}${encodeMoleculeRingKey(ringKey)}:${opacityPercent(opacity)}`;
}

export function moleculeRingEffectCommandId(ringKey: string, effectKind: ObjectEffectKind): string {
  return `${customMoleculeRingEffectCommandPrefix}${encodeMoleculeRingKey(ringKey)}:${effectKind}`;
}

export function moleculeRingEffectColorCommandId(
  ringKey: string,
  effectKind: ObjectAdjustableEffectKind,
  color: string
): string {
  const normalized = normalizeHexColor(color) ?? "#111111";
  return `${customMoleculeRingEffectColorCommandPrefix}${encodeMoleculeRingKey(ringKey)}:${effectKind}:${normalized.slice(1)}`;
}

export function moleculeRingEffectOpacityCommandId(
  ringKey: string,
  effectKind: ObjectAdjustableEffectKind,
  opacity: number
): string {
  return `${customMoleculeRingEffectOpacityCommandPrefix}${encodeMoleculeRingKey(ringKey)}:${effectKind}:${opacityPercent(opacity)}`;
}

export function moleculeRingEffectSizeCommandId(
  ringKey: string,
  effectKind: ObjectAdjustableEffectKind,
  size: number
): string {
  return `${customMoleculeRingEffectSizeCommandPrefix}${encodeMoleculeRingKey(ringKey)}:${effectKind}:${unitPercent(size)}`;
}

export function moleculeRingEffectDisableCommandId(ringKey: string, effectKind: ObjectAdjustableEffectKind): string {
  return `${customMoleculeRingEffectDisableCommandPrefix}${encodeMoleculeRingKey(ringKey)}:${effectKind}`;
}

export function moleculeStructureChainAngleCommandId(value: number): string {
  return `${customMoleculeStructureChainAngleCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureBondLengthCommandId(value: number): string {
  return `${customMoleculeStructureBondLengthCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureBondStrokeWidthCommandId(value: number): string {
  return `${customMoleculeStructureBondStrokeWidthCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureBondBoldWidthCommandId(value: number): string {
  return `${customMoleculeStructureBondBoldWidthCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureBondColorCommandId(color: string): string {
  const normalized = normalizeHexColor(color) ?? "#000000";
  return `${customMoleculeStructureBondColorCommandPrefix}${normalized.slice(1)}`;
}

export function moleculeStructureBondLineCapCommandId(value: NativeBondLineCap): string {
  return `${customMoleculeStructureBondLineCapCommandPrefix}${value}`;
}

export function moleculeStructureBondSpacingModeCommandId(value: NativeBondSpacingMode): string {
  return `${customMoleculeStructureBondSpacingModeCommandPrefix}${value}`;
}

export function moleculeStructureBondSpacingPercentCommandId(value: number): string {
  return `${customMoleculeStructureBondSpacingPercentCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureMultipleBondGapCommandId(value: number): string {
  return `${customMoleculeStructureMultipleBondGapCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureDoubleBondInsetCommandId(value: number): string {
  return `${customMoleculeStructureDoubleBondInsetCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureBondMarginWidthCommandId(value: number): string {
  return `${customMoleculeStructureBondMarginWidthCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureBondHashSpacingCommandId(value: number): string {
  return `${customMoleculeStructureBondHashSpacingCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureOverlapClearanceCommandId(value: number): string {
  return `${customMoleculeStructureOverlapClearanceCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeStructureAtomQueryIndicatorsCommandId(value: boolean): string {
  return `${customMoleculeStructureAtomQueryIndicatorsCommandPrefix}${value ? "true" : "false"}`;
}

export function moleculeStructureAtomStereochemistryCommandId(value: boolean): string {
  return `${customMoleculeStructureAtomStereochemistryCommandPrefix}${value ? "true" : "false"}`;
}

export function moleculeStructureAtomEnhancedStereochemistryCommandId(value: boolean): string {
  return `${customMoleculeStructureAtomEnhancedStereochemistryCommandPrefix}${value ? "true" : "false"}`;
}

export function moleculeStructureAtomNumbersCommandId(value: boolean): string {
  return `${customMoleculeStructureAtomNumbersCommandPrefix}${value ? "true" : "false"}`;
}

export function moleculeStructureBondQueryIndicatorsCommandId(value: boolean): string {
  return `${customMoleculeStructureBondQueryIndicatorsCommandPrefix}${value ? "true" : "false"}`;
}

export function moleculeStructureBondStereochemistryCommandId(value: boolean): string {
  return `${customMoleculeStructureBondStereochemistryCommandPrefix}${value ? "true" : "false"}`;
}

export function moleculeStructureBondReactionIndicatorsCommandId(value: boolean): string {
  return `${customMoleculeStructureBondReactionIndicatorsCommandPrefix}${value ? "true" : "false"}`;
}

export function moleculeAtomLabelFontFamilyCommandId(fontFamily: string): string {
  return `${customMoleculeAtomLabelFontFamilyCommandPrefix}${encodeURIComponent(fontFamily.trim())}`;
}

export function textFontFamilyCommandId(fontFamily: string): string {
  return `${customTextFontFamilyCommandPrefix}${encodeURIComponent(fontFamily.trim())}`;
}

export function moleculeAtomLabelFontFaceCommandId(weight: number, style: NativeTextFontStyle): string {
  return `${customMoleculeAtomLabelFontFaceCommandPrefix}${Math.round(weight)}:${style}`;
}

export function moleculeAtomLabelFontSizeCommandId(value: number): string {
  return `${customMoleculeAtomLabelFontSizeCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeAtomLabelColorCommandId(color: string): string {
  const normalized = normalizeHexColor(color) ?? "#000000";
  return `${customMoleculeAtomLabelColorCommandPrefix}${normalized.slice(1)}`;
}

export function moleculeAtomLabelBackgroundColorCommandId(color: string): string {
  const normalized = color === "transparent" ? "transparent" : normalizeHexColor(color)?.slice(1) ?? "ffffff";
  return `${customMoleculeAtomLabelBackgroundColorCommandPrefix}${normalized}`;
}

// Resolves the command for the atom-label Background mode select. Selecting
// "solid" must never leave the value transparent (the old one-way trap), so it
// restores the current color, else the last solid color seen, else white.
export function moleculeAtomLabelBackgroundCommandId(
  mode: string,
  currentValue: string | null | undefined,
  lastSolidColor: string | null | undefined
): string {
  if (mode === "transparent") {
    return moleculeAtomLabelBackgroundColorCommandId("transparent");
  }
  const solid =
    normalizeHexColor(currentValue ?? undefined) ??
    normalizeHexColor(lastSolidColor ?? undefined) ??
    "#ffffff";
  return moleculeAtomLabelBackgroundColorCommandId(solid);
}

export function moleculeAtomLabelPaddingCommandId(value: number): string {
  return `${customMoleculeAtomLabelPaddingCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeAtomLabelBondClearanceCommandId(value: number): string {
  return `${customMoleculeAtomLabelBondClearanceCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function moleculeAtomLabelAlignmentCommandId(value: NativeAtomLabelAlignment): string {
  return `${customMoleculeAtomLabelAlignmentCommandPrefix}${value}`;
}

export function moleculeAtomLabelPlacementCommandId(value: NativeAtomLabelPlacement): string {
  return `${customMoleculeAtomLabelPlacementCommandPrefix}${value}`;
}

export function moleculeAtomLabelShowTerminalCarbonsCommandId(value: boolean): string {
  return `${customMoleculeAtomLabelShowTerminalCarbonsCommandPrefix}${value ? "true" : "false"}`;
}

export function moleculeAtomLabelHideImplicitHydrogensCommandId(value: boolean): string {
  return `${customMoleculeAtomLabelHideImplicitHydrogensCommandPrefix}${value ? "true" : "false"}`;
}

export function moleculeRingFillColorForCommand(commandId: string): { ringKey: string; color: string } | undefined {
  const parsed = parseMoleculeRingCommand(commandId, customMoleculeRingFillColorCommandPrefix, 2);
  if (!parsed) {
    return undefined;
  }

  const color = normalizeHexColor(parsed.parts[1] ? `#${parsed.parts[1]}` : undefined);
  return color ? { ringKey: parsed.ringKey, color } : undefined;
}

export function moleculeRingFillNoneForCommand(commandId: string): { ringKey: string } | undefined {
  const parsed = parseMoleculeRingCommand(commandId, customMoleculeRingFillNoneCommandPrefix, 1);
  return parsed ? { ringKey: parsed.ringKey } : undefined;
}

export function moleculeRingFillOpacityForCommand(commandId: string): { ringKey: string; opacity: number } | undefined {
  const parsed = parseMoleculeRingCommand(commandId, customMoleculeRingFillOpacityCommandPrefix, 2);
  return parsed
    ? { ringKey: parsed.ringKey, opacity: opacityFromCommandSuffix(parsed.parts[1] ?? "100") }
    : undefined;
}

export function moleculeRingEffectForCommand(commandId: string): { ringKey: string; effectKind: ObjectEffectKind } | undefined {
  const parsed = parseMoleculeRingCommand(commandId, customMoleculeRingEffectCommandPrefix, 2);
  const effectKind = objectEffectKind(parsed?.parts[1]);
  return parsed && effectKind ? { ringKey: parsed.ringKey, effectKind } : undefined;
}

export function moleculeRingEffectColorForCommand(
  commandId: string
): { ringKey: string; effectKind: ObjectAdjustableEffectKind; color: string } | undefined {
  const parsed = parseMoleculeRingCommand(commandId, customMoleculeRingEffectColorCommandPrefix, 3);
  const effectKind = objectAdjustableEffectKind(parsed?.parts[1]);
  const color = normalizeHexColor(parsed?.parts[2] ? `#${parsed.parts[2]}` : undefined);
  return parsed && effectKind && color
    ? { ringKey: parsed.ringKey, effectKind, color }
    : undefined;
}

export function moleculeRingEffectOpacityForCommand(
  commandId: string
): { ringKey: string; effectKind: ObjectAdjustableEffectKind; opacity: number } | undefined {
  const parsed = parseMoleculeRingCommand(commandId, customMoleculeRingEffectOpacityCommandPrefix, 3);
  const effectKind = objectAdjustableEffectKind(parsed?.parts[1]);
  return parsed && effectKind
    ? { ringKey: parsed.ringKey, effectKind, opacity: opacityFromCommandSuffix(parsed.parts[2] ?? "100") }
    : undefined;
}

export function moleculeRingEffectSizeForCommand(
  commandId: string
): { ringKey: string; effectKind: ObjectAdjustableEffectKind; size: number } | undefined {
  const parsed = parseMoleculeRingCommand(commandId, customMoleculeRingEffectSizeCommandPrefix, 3);
  const effectKind = objectAdjustableEffectKind(parsed?.parts[1]);
  return parsed && effectKind
    ? { ringKey: parsed.ringKey, effectKind, size: unitFromCommandSuffix(parsed.parts[2] ?? "0", 0) }
    : undefined;
}

export function moleculeRingEffectDisableForCommand(
  commandId: string
): { ringKey: string; effectKind: ObjectAdjustableEffectKind } | undefined {
  const parsed = parseMoleculeRingCommand(commandId, customMoleculeRingEffectDisableCommandPrefix, 2);
  const effectKind = objectAdjustableEffectKind(parsed?.parts[1]);
  return parsed && effectKind ? { ringKey: parsed.ringKey, effectKind } : undefined;
}

export function moleculeStructureChainAngleForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeStructureChainAngleCommandPrefix, moleculeStructureNumberRanges.chainAngleDegrees);
}

export function moleculeStructureBondLengthForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeStructureBondLengthCommandPrefix, moleculeStructureNumberRanges.bondLengthPx);
}

export function objectWaveCommandId(setting: WaveSetting, value: number): string {
  return `object.wave.${setting}:${canonicalCommandNumber(value)}`;
}

export function objectWaveForCommand(commandId: string): { setting: WaveSetting; value: number } | undefined {
  for (const setting of Object.keys(waveSettingRanges) as WaveSetting[]) {
    const range = waveSettingRanges[setting];
    const parsed = numberCommandValue(commandId, `object.wave.${setting}:`, range);
    if (parsed && Number.isInteger((parsed.value - range.min) / range.step) &&
      commandId === objectWaveCommandId(setting, parsed.value)) return { setting, value: parsed.value };
  }
  return undefined;
}

/** Every slider step has its own registry command; the gallery omits these exhaustive values. */
export const objectWaveCommands = (Object.keys(waveSettingRanges) as WaveSetting[]).flatMap(setting => {
  const { min, max, step } = waveSettingRanges[setting];
  return Array.from({ length: (max - min) / step + 1 }, (_, index) => {
    const value = min + index * step;
    return {
      id: objectWaveCommandId(setting, value),
      title: `Wave ${setting}: ${value}${setting === "smoothness" ? "%" : " px"}`
    };
  });
});

export function objectMarkerSizeCommandId(value: number): string {
  return `${customObjectMarkerSizeCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function objectMarkerSizeForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customObjectMarkerSizeCommandPrefix, objectMarkerNumberRanges.markerSizePx);
}

export function objectShaftMarkSizeCommandId(value: number): string {
  return `${customObjectShaftMarkSizeCommandPrefix}${canonicalCommandNumber(value)}`;
}

export function objectShaftMarkSizeForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customObjectShaftMarkSizeCommandPrefix, objectShaftMarkNumberRanges.sizePx);
}

export function moleculeStructureBondStrokeWidthForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeStructureBondStrokeWidthCommandPrefix, moleculeStructureNumberRanges.bondStrokeWidthPx);
}

export function moleculeStructureBondBoldWidthForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeStructureBondBoldWidthCommandPrefix, moleculeStructureNumberRanges.bondBoldWidthPx);
}

export function moleculeStructureBondColorForCommand(commandId: string): { color: string } | undefined {
  const color = colorCommandValue(commandId, customMoleculeStructureBondColorCommandPrefix);
  return color ? { color } : undefined;
}

export function moleculeStructureBondLineCapForCommand(commandId: string): { value: NativeBondLineCap } | undefined {
  if (!commandId.startsWith(customMoleculeStructureBondLineCapCommandPrefix)) {
    return undefined;
  }
  const value = commandId.slice(customMoleculeStructureBondLineCapCommandPrefix.length);
  return value === "butt" || value === "round" || value === "square" ? { value } : undefined;
}

export function moleculeStructureBondSpacingModeForCommand(commandId: string): { value: NativeBondSpacingMode } | undefined {
  if (!commandId.startsWith(customMoleculeStructureBondSpacingModeCommandPrefix)) {
    return undefined;
  }
  const value = commandId.slice(customMoleculeStructureBondSpacingModeCommandPrefix.length);
  return value === "absolute" || value === "percent" ? { value } : undefined;
}

export function moleculeStructureBondSpacingPercentForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(
    commandId,
    customMoleculeStructureBondSpacingPercentCommandPrefix,
    moleculeStructureNumberRanges.bondSpacingPercent
  );
}

export function moleculeStructureMultipleBondGapForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeStructureMultipleBondGapCommandPrefix, moleculeStructureNumberRanges.multipleBondGapPx);
}

export function moleculeStructureDoubleBondInsetForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeStructureDoubleBondInsetCommandPrefix, moleculeStructureNumberRanges.doubleBondInsetPx);
}

export function moleculeStructureBondMarginWidthForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeStructureBondMarginWidthCommandPrefix, moleculeStructureNumberRanges.bondMarginWidthPx);
}

export function moleculeStructureBondHashSpacingForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeStructureBondHashSpacingCommandPrefix, moleculeStructureNumberRanges.bondHashSpacingPx);
}

export function moleculeStructureOverlapClearanceForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeStructureOverlapClearanceCommandPrefix, moleculeStructureNumberRanges.bondOverlapClearancePx);
}

export function moleculeStructureAtomQueryIndicatorsForCommand(commandId: string): { value: boolean } | undefined {
  return booleanCommandValue(commandId, customMoleculeStructureAtomQueryIndicatorsCommandPrefix);
}

export function moleculeStructureAtomStereochemistryForCommand(commandId: string): { value: boolean } | undefined {
  return booleanCommandValue(commandId, customMoleculeStructureAtomStereochemistryCommandPrefix);
}

export function moleculeStructureAtomEnhancedStereochemistryForCommand(commandId: string): { value: boolean } | undefined {
  return booleanCommandValue(commandId, customMoleculeStructureAtomEnhancedStereochemistryCommandPrefix);
}

export function moleculeStructureAtomNumbersForCommand(commandId: string): { value: boolean } | undefined {
  return booleanCommandValue(commandId, customMoleculeStructureAtomNumbersCommandPrefix);
}

export function moleculeStructureBondQueryIndicatorsForCommand(commandId: string): { value: boolean } | undefined {
  return booleanCommandValue(commandId, customMoleculeStructureBondQueryIndicatorsCommandPrefix);
}

export function moleculeStructureBondStereochemistryForCommand(commandId: string): { value: boolean } | undefined {
  return booleanCommandValue(commandId, customMoleculeStructureBondStereochemistryCommandPrefix);
}

export function moleculeStructureBondReactionIndicatorsForCommand(commandId: string): { value: boolean } | undefined {
  return booleanCommandValue(commandId, customMoleculeStructureBondReactionIndicatorsCommandPrefix);
}

export function moleculeAtomLabelFontFamilyForCommand(commandId: string): { fontFamily: string } | undefined {
  if (!commandId.startsWith(customMoleculeAtomLabelFontFamilyCommandPrefix)) {
    return undefined;
  }
  const encoded = commandId.slice(customMoleculeAtomLabelFontFamilyCommandPrefix.length);
  let decoded: string;
  try {
    decoded = decodeURIComponent(encoded).trim();
  } catch {
    return undefined;
  }
  return decoded.length > 0 && decoded.length <= 256 && !/[\u0000-\u001f\u007f]/.test(decoded)
    ? { fontFamily: decoded }
    : undefined;
}

export function textFontFamilyForCommand(commandId: string): { fontFamily: string } | undefined {
  if (!commandId.startsWith(customTextFontFamilyCommandPrefix)) {
    return undefined;
  }
  const encoded = commandId.slice(customTextFontFamilyCommandPrefix.length);
  let decoded: string;
  try {
    decoded = decodeURIComponent(encoded).trim();
  } catch {
    return undefined;
  }
  const hasControlCharacter = [...decoded].some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
  return decoded.length > 0 && decoded.length <= 256 && !hasControlCharacter
    ? { fontFamily: decoded }
    : undefined;
}

export function moleculeAtomLabelFontFaceForCommand(commandId: string): { weight: number; style: NativeTextFontStyle } | undefined {
  if (!commandId.startsWith(customMoleculeAtomLabelFontFaceCommandPrefix)) {
    return undefined;
  }
  const parts = commandId.slice(customMoleculeAtomLabelFontFaceCommandPrefix.length).split(":");
  if (parts.length !== 2) {
    return undefined;
  }
  const weight = Number(parts[0]);
  const style = parts[1];
  return Number.isInteger(weight) && weight >= 1 && weight <= 1000 && (style === "normal" || style === "italic")
    ? { weight, style }
    : undefined;
}

export function moleculeAtomLabelFontSizeForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeAtomLabelFontSizeCommandPrefix, moleculeAtomLabelNumberRanges.fontSizePx);
}

export function moleculeAtomLabelColorForCommand(commandId: string): { color: string } | undefined {
  const color = colorCommandValue(commandId, customMoleculeAtomLabelColorCommandPrefix);
  return color ? { color } : undefined;
}

export function moleculeAtomLabelBackgroundColorForCommand(commandId: string): { color: string } | undefined {
  if (!commandId.startsWith(customMoleculeAtomLabelBackgroundColorCommandPrefix)) {
    return undefined;
  }
  const value = commandId.slice(customMoleculeAtomLabelBackgroundColorCommandPrefix.length);
  if (value === "transparent") {
    return { color: "transparent" };
  }
  const color = normalizeHexColor(value ? `#${value}` : undefined);
  return color ? { color } : undefined;
}

export function moleculeAtomLabelPaddingForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeAtomLabelPaddingCommandPrefix, moleculeAtomLabelNumberRanges.paddingPx);
}

export function moleculeAtomLabelBondClearanceForCommand(commandId: string): { value: number } | undefined {
  return numberCommandValue(commandId, customMoleculeAtomLabelBondClearanceCommandPrefix, moleculeAtomLabelNumberRanges.bondClearancePx);
}

export function moleculeAtomLabelAlignmentForCommand(commandId: string): { value: NativeAtomLabelAlignment } | undefined {
  if (!commandId.startsWith(customMoleculeAtomLabelAlignmentCommandPrefix)) {
    return undefined;
  }
  const value = commandId.slice(customMoleculeAtomLabelAlignmentCommandPrefix.length);
  return value === "automatic" || value === "left" || value === "center" || value === "right" ? { value } : undefined;
}

export function moleculeAtomLabelPlacementForCommand(commandId: string): { value: NativeAtomLabelPlacement } | undefined {
  if (!commandId.startsWith(customMoleculeAtomLabelPlacementCommandPrefix)) {
    return undefined;
  }
  const value = commandId.slice(customMoleculeAtomLabelPlacementCommandPrefix.length);
  return value === "automatic" || value === "above" || value === "below" ? { value } : undefined;
}

export function moleculeAtomLabelShowTerminalCarbonsForCommand(commandId: string): { value: boolean } | undefined {
  return booleanCommandValue(commandId, customMoleculeAtomLabelShowTerminalCarbonsCommandPrefix);
}

export function moleculeAtomLabelHideImplicitHydrogensForCommand(commandId: string): { value: boolean } | undefined {
  return booleanCommandValue(commandId, customMoleculeAtomLabelHideImplicitHydrogensCommandPrefix);
}

function numberCommandValue(
  commandId: string,
  prefix: string,
  range: { min: number; max: number }
): { value: number } | undefined {
  if (!commandId.startsWith(prefix)) {
    return undefined;
  }
  const suffix = commandId.slice(prefix.length);
  if (!/^-?(?:\d+|\d*\.\d+)$/.test(suffix)) {
    return undefined;
  }
  const value = Number(suffix);
  if (!Number.isFinite(value) || Object.is(value, -0) || value < range.min || value > range.max) {
    return undefined;
  }
  return { value };
}

function colorCommandValue(commandId: string, prefix: string): string | undefined {
  if (!commandId.startsWith(prefix)) {
    return undefined;
  }
  const suffix = commandId.slice(prefix.length);
  return normalizeHexColor(suffix ? `#${suffix}` : undefined);
}

function booleanCommandValue(commandId: string, prefix: string): { value: boolean } | undefined {
  if (!commandId.startsWith(prefix)) {
    return undefined;
  }
  const suffix = commandId.slice(prefix.length);
  if (suffix === "true") {
    return { value: true };
  }
  if (suffix === "false") {
    return { value: false };
  }
  return undefined;
}

function canonicalCommandNumber(value: number): string {
  const normalized = Object.is(value, -0) ? 0 : value;
  return Number.isFinite(normalized)
    ? Number(normalized.toFixed(3)).toString()
    : "0";
}

export function objectOpacityForCommand(commandId: string): { key: "opacity" | "fillOpacity" | "strokeOpacity"; value: number } | undefined {
  if (commandId.startsWith(customObjectOpacityCommandPrefix)) {
    return { key: "opacity", value: opacityFromCommandSuffix(commandId.slice(customObjectOpacityCommandPrefix.length)) };
  }
  if (commandId.startsWith(customObjectFillOpacityCommandPrefix)) {
    return { key: "fillOpacity", value: opacityFromCommandSuffix(commandId.slice(customObjectFillOpacityCommandPrefix.length)) };
  }
  if (commandId.startsWith(customObjectStrokeOpacityCommandPrefix)) {
    return { key: "strokeOpacity", value: opacityFromCommandSuffix(commandId.slice(customObjectStrokeOpacityCommandPrefix.length)) };
  }
  return undefined;
}

export function objectGradientStopColorForCommand(commandId: string): { stopIndex: number; color: string } | undefined {
  if (!commandId.startsWith(customObjectGradientStopColorCommandPrefix)) {
    return undefined;
  }

  const [stopIndexText, colorText] = commandId.slice(customObjectGradientStopColorCommandPrefix.length).split(".");
  const stopIndex = normalizeStopIndex(Number(stopIndexText));
  const color = normalizeHexColor(colorText ? `#${colorText}` : undefined);
  return color ? { stopIndex, color } : undefined;
}

export function objectGradientStopOpacityForCommand(commandId: string): { stopIndex: number; opacity: number } | undefined {
  if (!commandId.startsWith(customObjectGradientStopOpacityCommandPrefix)) {
    return undefined;
  }

  const [stopIndexText, opacityText] = commandId.slice(customObjectGradientStopOpacityCommandPrefix.length).split(".");
  return {
    stopIndex: normalizeStopIndex(Number(stopIndexText)),
    opacity: opacityFromCommandSuffix(opacityText ?? "100")
  };
}

export function objectGradientStopOffsetForCommand(commandId: string): { stopIndex: number; offset: number } | undefined {
  if (!commandId.startsWith(customObjectGradientStopOffsetCommandPrefix)) {
    return undefined;
  }

  const [stopIndexText, offsetText] = commandId.slice(customObjectGradientStopOffsetCommandPrefix.length).split(".");
  return {
    stopIndex: normalizeStopIndex(Number(stopIndexText)),
    offset: unitFromCommandSuffix(offsetText ?? "0", 0)
  };
}

export function objectGradientDeleteStopIndexForCommand(commandId: string): number | undefined {
  if (!commandId.startsWith(customObjectGradientDeleteStopCommandPrefix)) {
    return undefined;
  }

  return normalizeStopIndex(Number(commandId.slice(customObjectGradientDeleteStopCommandPrefix.length)));
}

export function objectEffectColorForCommand(commandId: string): { effectKind: ObjectAdjustableEffectKind; color: string } | undefined {
  if (!commandId.startsWith(customObjectEffectColorCommandPrefix)) {
    return undefined;
  }

  const [effectKindText, colorText] = commandId.slice(customObjectEffectColorCommandPrefix.length).split(".");
  const effectKind = objectAdjustableEffectKind(effectKindText);
  const color = normalizeHexColor(colorText ? `#${colorText}` : undefined);
  return effectKind && color ? { effectKind, color } : undefined;
}

export function objectEffectOpacityForCommand(commandId: string): { effectKind: ObjectAdjustableEffectKind; opacity: number } | undefined {
  if (!commandId.startsWith(customObjectEffectOpacityCommandPrefix)) {
    return undefined;
  }

  const [effectKindText, opacityText] = commandId.slice(customObjectEffectOpacityCommandPrefix.length).split(".");
  const effectKind = objectAdjustableEffectKind(effectKindText);
  return effectKind
    ? { effectKind, opacity: opacityFromCommandSuffix(opacityText ?? "100") }
    : undefined;
}

export function objectEffectSizeForCommand(commandId: string): { effectKind: ObjectAdjustableEffectKind; size: number } | undefined {
  if (!commandId.startsWith(customObjectEffectSizeCommandPrefix)) {
    return undefined;
  }

  const [effectKindText, sizeText] = commandId.slice(customObjectEffectSizeCommandPrefix.length).split(".");
  const effectKind = objectAdjustableEffectKind(effectKindText);
  return effectKind
    ? { effectKind, size: unitFromCommandSuffix(sizeText ?? "0", 0) }
    : undefined;
}

export function objectEffectDisableForCommand(commandId: string): ObjectAdjustableEffectKind | undefined {
  if (!commandId.startsWith(customObjectEffectDisableCommandPrefix)) {
    return undefined;
  }

  return objectAdjustableEffectKind(commandId.slice(customObjectEffectDisableCommandPrefix.length));
}

export function textColorForCommand(commandId: string): string | undefined {
  const color = textColorCommands.find((command) => command.id === commandId);
  if (color) {
    return color.color;
  }

  const customColor = commandId.startsWith(customTextColorCommandPrefix)
    ? `#${commandId.slice(customTextColorCommandPrefix.length)}`
    : undefined;

  return normalizeHexColor(customColor);
}

export function objectColorForCommand(commandId: string): string | undefined {
  const color = objectColorCommands.find((command) => command.id === commandId);
  if (color) {
    return color.color;
  }

  const customColor = commandId.startsWith(customObjectColorCommandPrefix)
    ? `#${commandId.slice(customObjectColorCommandPrefix.length)}`
    : undefined;

  return normalizeHexColor(customColor);
}

export function objectPaintTypeForCommand(commandId: string): ObjectPaintType | undefined {
  return objectPaintTypeCommands.find((command) => command.id === commandId)?.paintType;
}

export function objectEffectForCommand(commandId: string): ObjectEffectKind | undefined {
  return objectEffectCommands.find((command) => command.id === commandId)?.effectKind;
}

function objectAdjustableEffectKind(value: string | undefined): ObjectAdjustableEffectKind | undefined {
  return value === "shadow" || value === "glow" || value === "sketch" ? value : undefined;
}

function objectEffectKind(value: string | undefined): ObjectEffectKind | undefined {
  return value === "none" || value === "shadow" || value === "glow" || value === "sketch" ? value : undefined;
}

function encodeMoleculeRingKey(ringKey: string): string {
  return encodeURIComponent(ringKey);
}

function decodeMoleculeRingKey(encodedRingKey: string | undefined): string | undefined {
  if (!encodedRingKey) {
    return undefined;
  }

  try {
    return decodeURIComponent(encodedRingKey);
  } catch {
    return undefined;
  }
}

function parseMoleculeRingCommand(
  commandId: string,
  prefix: string,
  minParts: number
): { ringKey: string; parts: string[] } | undefined {
  if (!commandId.startsWith(prefix)) {
    return undefined;
  }

  const parts = commandId.slice(prefix.length).split(":");
  if (parts.length < minParts) {
    return undefined;
  }

  const ringKey = decodeMoleculeRingKey(parts[0]);
  return ringKey ? { ringKey, parts } : undefined;
}

export function objectPaintTypeCommandId(paintType: ObjectPaintType): string {
  return objectPaintTypeCommands.find((command) => command.paintType === paintType)?.id ??
    objectPaintTypeCommands[1].id;
}

export function normalizeHexColor(color: string | undefined): string | undefined {
  const normalized = color?.trim().replace(/^#/, "").toLowerCase();
  if (!normalized) {
    return undefined;
  }

  if (/^[0-9a-f]{3}$/.test(normalized)) {
    return `#${normalized.split("").map((character) => `${character}${character}`).join("")}`;
  }

  return /^[0-9a-f]{6}$/.test(normalized) ? `#${normalized}` : undefined;
}

function opacityPercent(opacity: number): number {
  return unitPercent(opacity);
}

function unitPercent(value: number, fallback = 1): number {
  return Math.round(Math.max(0, Math.min(1, Number.isFinite(value) ? value : fallback)) * 100);
}

function opacityFromCommandSuffix(value: string): number {
  return unitFromCommandSuffix(value, 1);
}

function unitFromCommandSuffix(value: string, fallback: number): number {
  const parsed = Number(value);
  return Math.max(0, Math.min(1, Number.isFinite(parsed) ? parsed / 100 : fallback));
}

function normalizeStopIndex(stopIndex: number): number {
  return Math.max(0, Math.round(Number.isFinite(stopIndex) ? stopIndex : 0));
}

export const textLetterSpacingCommands = [
  { id: "text.spacing.tight", title: "Letter Spacing: Tight", letterSpacingPx: -0.4 },
  { id: "text.spacing.normal", title: "Letter Spacing: Normal", letterSpacingPx: 0 },
  { id: "text.spacing.wide", title: "Letter Spacing: Wide", letterSpacingPx: 0.8 }
] as const;

export const textLineHeightCommands = [
  { id: "text.lineHeight.tight", title: "Line Height: Tight", lineHeight: 1 },
  { id: "text.lineHeight.normal", title: "Line Height: Normal", lineHeight: 1.2 },
  { id: "text.lineHeight.loose", title: "Line Height: Loose", lineHeight: 1.55 }
] as const;

export const textParagraphSpacingCommands = [
  { id: "text.paragraph.none", title: "Paragraph Spacing: None", paragraphSpacingPx: 0 },
  { id: "text.paragraph.small", title: "Paragraph Spacing: Small", paragraphSpacingPx: 4 },
  { id: "text.paragraph.medium", title: "Paragraph Spacing: Medium", paragraphSpacingPx: 8 }
] as const;

export const textAlignmentCommands = [
  { id: "text.align.left", title: "Align Text Left", textAlign: "left" },
  { id: "text.align.center", title: "Align Text Center", textAlign: "center" },
  { id: "text.align.right", title: "Align Text Right", textAlign: "right" },
  { id: "text.align.justify", title: "Justify Text", textAlign: "justify" }
] as const satisfies readonly { id: string; title: string; textAlign: NativeTextStyle["textAlign"] }[];

export const textScriptCommands = [
  { id: "text.script.normal", title: "Baseline Text", script: "normal" },
  { id: "text.script.subscript", title: "Subscript Text", script: "subscript" },
  { id: "text.script.superscript", title: "Superscript Text", script: "superscript" }
] as const satisfies readonly { id: string; title: string; script: TextSpan["script"] }[];

export const textToolbarActions: CommandSpec[] = [
  ...textFontCommands.map(({ id, title }) => ({ id, title, icon: "text", source: "core", category: "text" } satisfies CommandSpec)),
  ...textSizeCommands.map(({ id, title }) => ({ id, title, icon: "text", source: "core", category: "text" } satisfies CommandSpec)),
  ...textColorCommands.map(({ id, title }) => ({ id, title, icon: "style", source: "core", category: "text" } satisfies CommandSpec)),
  ...textLetterSpacingCommands.map(({ id, title }) => ({ id, title, icon: "align", source: "core", category: "text" } satisfies CommandSpec)),
  ...textLineHeightCommands.map(({ id, title }) => ({ id, title, icon: "align", source: "core", category: "text" } satisfies CommandSpec)),
  ...textParagraphSpacingCommands.map(({ id, title }) => ({ id, title, icon: "align", source: "core", category: "text" } satisfies CommandSpec)),
  ...textAlignmentCommands.map(({ id, title }) => ({ id, title, icon: "align", source: "core", category: "text" } satisfies CommandSpec)),
  { id: "text.bold", title: "Bold Text", icon: "text", source: "core", category: "text" },
  { id: "text.italic", title: "Italic Text", icon: "text", source: "core", category: "text" },
  { id: "text.underline", title: "Underline Text", icon: "text", source: "core", category: "text" },
  ...textScriptCommands.map(({ id, title }) => ({ id, title, icon: "text", source: "core", category: "text" } satisfies CommandSpec))
];

export function electronMarkStyleCommandId(property: "size" | "thickness", percent: number): string {
  return `object.electronMark.${property}:${Math.max(0, Math.min(100, Math.round(percent)))}`;
}

export const electronMarkStyleCommands = (["size", "thickness"] as const).flatMap(property =>
  Array.from({ length: 101 }, (_, percent) => ({
    id: electronMarkStyleCommandId(property, percent),
    property,
    value: property === "size" ? 8 + percent : 0.5 + percent * 0.05,
    title: `Electron mark ${property} ${property === "size" ? 8 + percent : (0.5 + percent * 0.05).toFixed(2)} px`,
    icon: "style" as const,
    source: "core" as const,
    category: "object-style"
  }))
);

export const objectStyleActions: CommandSpec[] = [
  ...objectWaveCommands.map(({ id, title }) => ({
    id, title, icon: "style", source: "core", category: "object-style"
  } satisfies CommandSpec)),
  ...electronMarkStyleCommands,
  ...objectStyleTargetCommands.map(({ id, title }) => ({
    id,
    title,
    icon: "style",
    source: "core",
    category: "object-style"
  } satisfies CommandSpec)),
  ...objectStyleNoneCommands.map(({ id, title }) => ({
    id,
    title,
    icon: "style",
    source: "core",
    category: "object-style"
  } satisfies CommandSpec)),
  {
    id: objectStyleSwapCommand.id,
    title: objectStyleSwapCommand.title,
    icon: "style",
    source: "core",
    category: "object-style"
  },
  {
    id: objectGradientReverseCommand.id,
    title: objectGradientReverseCommand.title,
    icon: "style",
    source: "core",
    category: "object-style"
  },
  {
    id: objectGradientRotateCommand.id,
    title: objectGradientRotateCommand.title,
    icon: "style",
    source: "core",
    category: "object-style"
  },
  {
    id: objectGradientAddStopCommand.id,
    title: objectGradientAddStopCommand.title,
    icon: "style",
    source: "core",
    category: "object-style"
  },
  {
    id: objectGradientDeleteStopCommand.id,
    title: objectGradientDeleteStopCommand.title,
    icon: "style",
    source: "core",
    category: "object-style"
  },
  ...objectPaintTypeCommands.map(({ id, title }) => ({
    id,
    title,
    icon: "style",
    source: "core",
    category: "object-style"
  } satisfies CommandSpec)),
  ...objectEffectCommands.map(({ id, title }) => ({
    id,
    title,
    icon: "style",
    source: "core",
    category: "object-style"
  } satisfies CommandSpec)),
  ...objectColorCommands.map(({ id, title }) => ({
    id,
    title,
    icon: "style",
    source: "core",
    category: "object-style"
  } satisfies CommandSpec)),
  ...objectStrokeWidthCommands.map(({ id, title }) => ({
    id,
    title,
    icon: "style",
    source: "core",
    category: "object-style"
  } satisfies CommandSpec)),
  ...objectStrokeDashCommands.map(({ id, title }) => ({
    id,
    title,
    icon: "style",
    source: "core",
    category: "object-style"
  } satisfies CommandSpec)),
  ...objectStrokeLineCapCommands.map(({ id, title }) => ({
    id,
    title,
    icon: "style",
    source: "core",
    category: "object-style"
  } satisfies CommandSpec)),
  ...objectStrokeLineJoinCommands.map(({ id, title }) => ({
    id,
    title,
    icon: "style",
    source: "core",
    category: "object-style"
  } satisfies CommandSpec))
];

export function textScriptForCommand(commandId: string): TextSpan["script"] | undefined {
  return textScriptCommands.find((command) => command.id === commandId)?.script;
}

export function textStylePatchForCommand(
  commandId: string,
  currentStyle?: NativeTextStyle
): Partial<NativeTextStyle> | undefined {
  const font = textFontCommands.find((command) => command.id === commandId);
  if (font) {
    return { fontFamily: font.fontFamily };
  }

  const customFont = textFontFamilyForCommand(commandId);
  if (customFont) {
    return { fontFamily: customFont.fontFamily };
  }

  const size = textSizeCommands.find((command) => command.id === commandId);
  if (size) {
    return { fontSizePx: size.fontSizePx };
  }

  const color = textColorForCommand(commandId);
  if (color) {
    return { color };
  }

  const spacing = textLetterSpacingCommands.find((command) => command.id === commandId);
  if (spacing) {
    return { letterSpacingPx: spacing.letterSpacingPx };
  }

  const lineHeight = textLineHeightCommands.find((command) => command.id === commandId);
  if (lineHeight) {
    return { lineHeight: lineHeight.lineHeight };
  }

  const paragraph = textParagraphSpacingCommands.find((command) => command.id === commandId);
  if (paragraph) {
    return { paragraphSpacingPx: paragraph.paragraphSpacingPx };
  }

  const alignment = textAlignmentCommands.find((command) => command.id === commandId);
  if (alignment) {
    return { textAlign: alignment.textAlign };
  }

  if (commandId === "text.bold") {
    return { fontWeight: (currentStyle?.fontWeight ?? 400) >= 600 ? 400 : 700 };
  }

  if (commandId === "text.italic") {
    return { fontStyle: currentStyle?.fontStyle === "italic" ? "normal" : "italic" };
  }

  if (commandId === "text.underline") {
    return { textDecoration: currentStyle?.textDecoration === "underline" ? "none" : "underline" };
  }

  return undefined;
}

/** Opens the list of warnings the open document was opened with; disabled when it had none. */
export function createOpenWarningsAction(availability: CommandAvailability = {}): CommandSpec {
  return {
    id: TOGGLE_OPEN_WARNINGS_COMMAND_ID,
    title: "Show Open Warnings",
    icon: "inspector",
    source: "core",
    category: "view",
    description: "Open or close the list of warnings from opening this document",
    disabledReason: availability.hasOpenWarnings ? undefined : NO_OPEN_WARNINGS_REASON
  };
}

export function createLayerActions(document: ChemDraftDocument, layoutsEnabled = loadCompoundLayoutSettings().enabled,
  settings: CompoundLayoutSettings = loadCompoundLayoutSettings()): CommandSpec[] {
  const arrowPage = document.pages.find(page => page.id === document.selection.pageId) ?? document.pages[0];
  const arrow = document.selection.objectIds.length === 1 ? arrowPage.objects.find(object => object.id === document.selection.objectIds[0]) : undefined;
  const parent = arrow?.type === "text" && arrow.arrowAttachment?.kind === "conditions"
    ? arrowPage.objects.find(object => object.id === arrow.arrowAttachment!.parentObjectId) : arrow;
  const hasArrow = !!parent && !!arrowAttachmentFrame(arrowPage, parent);
  const hasSelection = document.selection.objectIds.length > 0;
  // A molecule selected with only the marks its rotation carries is that one molecule: the rotation
  // turns each of them with its atom (`singleMoleculeTransformSelection`, the cascade's own owner rule).
  const rotationIds = singleMoleculeTransformSelection(document).objectIds;
  const selectedForRotation = rotationIds.length === 1
    ? document.pages.flatMap(page => page.objects).find(object => object.id === rotationIds[0]) : undefined;
  const hasRotatableMolecule = selectedForRotation?.type === "molecule" && selectedForRotation.atoms.length > 0;
  const hasMultiSelection = document.selection.objectIds.length >= 2;
  const hasDistributableSelection = document.selection.objectIds.length >= 3;
  const hasSelectedGroup = selectedGroupObjectIds(document).length > 0;
  const hasArrangementSelection = selectedArrangementObjectIds(document).length >= 2;
  const hasBooleanSelection = selectedArtBooleanEligibleObjectIds(document).length >= 2;
  return [
    { id: "arrow.conditions", title: "Reaction conditions…", icon: "export", source: "core", category: "layout",
      enabled: hasArrow && !compoundLayoutCommandDisabledReason("arrow.conditions", { ...settings, enabled: layoutsEnabled }),
      disabledReason: compoundLayoutCommandDisabledReason("arrow.conditions", { ...settings, enabled: layoutsEnabled }) ?? (hasArrow ? undefined : "Select one arrow") },
    { id: "layout.adjustArrangementSpacing", title: "Adjust arrangement spacing…", icon: "align", source: "core", category: "layout",
      enabled: layoutsEnabled && hasArrangementSelection, disabledReason: layoutsEnabled ? "Select at least two objects or groups" : "Enable Compound layout tools in Settings" },
    ...ArrangementLayouts.flatMap((layout) => (layout === "grid" ? ArrangementGridAlignments : ["center"] as const).map((gridAlignment): CommandSpec => ({
      id: arrangementCommandId(layout, gridAlignment),
      title: `Arrange in ${layout === "oval" ? "an" : "a"} ${arrangementLayoutLabels[layout]}${layout === "grid" ? ` (${gridAlignment === "center" ? "Centered" : gridAlignment === "left" ? "Left" : "Right"})` : ""}`,
      icon: arrangementIconName(layout, gridAlignment),
      source: "core",
      category: "layout",
      enabled: layoutsEnabled && hasArrangementSelection,
      disabledReason: layoutsEnabled ? "Select at least two objects or groups" : "Enable Compound layout tools in Settings",
      description: `Arrange the selection in ${layout}`
    }))),
    {
      id: "layout.alignLeft",
      title: "Align Left",
      icon: "align",
      assetName: "Custom_Left",
      shortcut: "Option+Shift+Cmd+L",
      shortcutLabel: "⌥⇧⌘L",
      source: "core",
      category: "layout",
      enabled: hasMultiSelection,
      disabledReason: "Select at least two objects",
      description: "Align selected document objects to the left edge of the selection"
    },
    {
      id: "layout.alignCenter",
      title: "Align Center",
      icon: "align",
      assetName: "Custom_Center",
      shortcut: "Option+Shift+Cmd+C",
      shortcutLabel: "⌥⇧⌘C",
      source: "core",
      category: "layout",
      enabled: hasMultiSelection,
      disabledReason: "Select at least two objects",
      description: "Align selected document objects to the horizontal center of the selection"
    },
    {
      id: "layout.alignRight",
      title: "Align Right",
      icon: "align",
      assetName: "Custom_Right",
      shortcut: "Option+Shift+Cmd+R",
      shortcutLabel: "⌥⇧⌘R",
      source: "core",
      category: "layout",
      enabled: hasMultiSelection,
      disabledReason: "Select at least two objects",
      description: "Align selected document objects to the right edge of the selection"
    },
    {
      id: "layout.alignTop",
      title: "Align Top",
      icon: "align",
      assetName: "Custom_Top",
      shortcut: "Option+Shift+Cmd+T",
      shortcutLabel: "⌥⇧⌘T",
      source: "core",
      category: "layout",
      enabled: hasMultiSelection,
      disabledReason: "Select at least two objects",
      description: "Align selected document objects to the top edge of the selection"
    },
    {
      id: "layout.alignMiddle",
      title: "Align Middle",
      icon: "align",
      assetName: "Custom_Middle",
      shortcut: "Option+Shift+Cmd+M",
      shortcutLabel: "⌥⇧⌘M",
      source: "core",
      category: "layout",
      enabled: hasMultiSelection,
      disabledReason: "Select at least two objects",
      description: "Align selected document objects to the vertical middle of the selection"
    },
    {
      id: "layout.alignBottom",
      title: "Align Bottom",
      icon: "align",
      assetName: "Custom_Bottom",
      shortcut: "Option+Shift+Cmd+B",
      shortcutLabel: "⌥⇧⌘B",
      source: "core",
      category: "layout",
      enabled: hasMultiSelection,
      disabledReason: "Select at least two objects",
      description: "Align selected document objects to the bottom edge of the selection"
    },
    {
      id: "layout.distributeHorizontal",
      title: "Distribute Horizontally",
      icon: "align",
      assetName: "Custom_Horizontal",
      shortcut: "Option+Shift+Cmd+H",
      shortcutLabel: "⌥⇧⌘H",
      source: "core",
      category: "layout",
      enabled: hasDistributableSelection,
      disabledReason: "Select at least three objects",
      description: "Distribute selected document objects evenly from left to right"
    },
    {
      id: "layout.distributeVertical",
      title: "Distribute Vertically",
      icon: "align",
      assetName: "Custom_Vertical",
      shortcut: "Option+Shift+Cmd+V",
      shortcutLabel: "⌥⇧⌘V",
      source: "core",
      category: "layout",
      enabled: hasDistributableSelection,
      disabledReason: "Select at least three objects",
      description: "Distribute selected document objects evenly from top to bottom"
    },
    {
      id: distributeModeCommandIds.centers,
      title: "Distribute by Centers",
      icon: "align",
      source: "core",
      category: "layout",
      description: "Use center-to-center spacing for distribute buttons"
    },
    {
      id: distributeModeCommandIds.spacing,
      title: "Distribute Equal Gaps",
      icon: "align",
      source: "core",
      category: "layout",
      description: "Use equal empty space between object bounds for distribute buttons"
    },
    {
      id: "layout.group",
      title: "Group",
      icon: "group",
      assetName: "Custom_Group",
      shortcut: "Cmd+G",
      shortcutLabel: "⌘G",
      source: "core",
      category: "layout",
      enabled: hasMultiSelection,
      disabledReason: "Select at least two objects",
      description: "Treat selected document objects as one grouped selection"
    },
    {
      id: "layout.ungroup",
      title: "Ungroup",
      icon: "group",
      assetName: "Custom_Ungroup",
      shortcut: "Shift+Cmd+G",
      shortcutLabel: "⇧⌘G",
      source: "core",
      category: "layout",
      enabled: hasSelectedGroup,
      disabledReason: "Select a group",
      description: "Restore a grouped selection to its child objects"
    },
    {
      id: "layout.bringToFront",
      title: "Bring to Front",
      icon: "group",
      assetName: "Custom_Front",
      shortcut: "Shift+Cmd+]",
      shortcutLabel: "⇧⌘]",
      source: "core",
      category: "layout",
      enabled: hasSelection,
      description: "Move the selected document object to the front layer"
    },
    {
      id: "layout.bringForward",
      title: "Bring Forward",
      icon: "group",
      assetName: "Custom_Front",
      shortcut: "Cmd+]",
      shortcutLabel: "⌘]",
      source: "core",
      category: "layout",
      enabled: hasSelection,
      description: "Move the selected document object one layer forward"
    },
    {
      id: "layout.sendBackward",
      title: "Send Backward",
      icon: "group",
      assetName: "Custom_Back",
      shortcut: "Cmd+[",
      shortcutLabel: "⌘[",
      source: "core",
      category: "layout",
      enabled: hasSelection,
      description: "Move the selected document object one layer backward"
    },
    {
      id: "layout.sendToBack",
      title: "Send to Back",
      icon: "group",
      assetName: "Custom_Back",
      shortcut: "Shift+Cmd+[",
      shortcutLabel: "⇧⌘[",
      source: "core",
      category: "layout",
      enabled: hasSelection,
      description: "Move the selected document object to the back layer"
    },
    {
      id: "layout.flipHorizontal",
      title: "Flip Horizontally",
      icon: "align",
      assetName: "Custom_Flip_Horizontal",
      source: "core",
      category: "layout",
      enabled: hasSelection,
      description: "Mirror the selected document objects left to right"
    },
    {
      id: "layout.flipVertical",
      title: "Flip Vertically",
      icon: "align",
      assetName: "Custom_Flip_Vertical",
      source: "core",
      category: "layout",
      enabled: hasSelection,
      description: "Mirror the selected document objects top to bottom"
    },
    {
      id: "layout.rotateMolecule",
      title: "Rotate Molecule…",
      icon: "align",
      assetName: "Custom_Rotation",
      source: "core",
      category: "layout",
      enabled: hasRotatableMolecule,
      disabledReason: hasRotatableMolecule ? undefined : "Select one whole molecule with editable atoms",
      description: "Enter an in-plane angle while preserving molecular geometry"
    },
    {
      id: "layout.rotate90",
      title: "Rotate 90° Clockwise",
      icon: "align",
      assetName: "Custom_Rotation",
      source: "core",
      category: "layout",
      enabled: hasSelection,
      description: "Rotate the selected document objects 90 degrees clockwise around the selection center"
    },
    {
      id: "layout.duplicate",
      title: "Duplicate",
      icon: "group",
      assetName: "Art_Bring_Forward",
      source: "core",
      category: "layout",
      enabled: hasSelection,
      description: "Duplicate the selected document objects and select the copies"
    },
    {
      id: artBooleanOperationCommandIds.union,
      title: "Union",
      icon: "group",
      source: "core",
      category: "art",
      enabled: hasBooleanSelection,
      disabledReason: "Select at least two closed art shapes",
      description: "Merge selected closed art shapes into one path"
    },
    {
      id: artBooleanOperationCommandIds.subtract,
      title: "Subtract",
      icon: "group",
      source: "core",
      category: "art",
      enabled: hasBooleanSelection,
      disabledReason: "Select at least two closed art shapes",
      description: "Subtract later selected closed art shapes from the first"
    },
    {
      id: artBooleanOperationCommandIds.intersect,
      title: "Intersect",
      icon: "group",
      source: "core",
      category: "art",
      enabled: hasBooleanSelection,
      disabledReason: "Select at least two closed art shapes",
      description: "Keep only the overlap of selected closed art shapes"
    },
    {
      id: artBooleanOperationCommandIds.split,
      title: "Split",
      icon: "group",
      source: "core",
      category: "art",
      enabled: hasBooleanSelection,
      disabledReason: "Select at least two closed art shapes",
      description: "Split selected closed art shapes into non-overlapping pieces"
    }
  ];
}

export const toolbarCustomizationActions: CommandSpec[] = [
  {
    id: "view.customizeToolbars",
    title: "Customize Toolbars",
    icon: "palette",
    source: "core",
    category: "view",
    enabled: true,
    description: "Open the toolbar customization editor"
  },
  {
    id: "view.customizeMainToolbar",
    title: "Customize Main Toolbar",
    icon: "palette",
    source: "core",
    category: "view",
    enabled: true,
    description: "Customize the Main toolbar in place — drag to reorder, add, or remove items"
  }
];

export function allPaletteCommands(
  registry: DesktopToolsetRegistry = desktopToolsetRegistry
): CommandSpec[] {
  return withStandaloneDrawingToolCommands(getToolsetCommandSpecs(registry));
}

export function allShellCommands(
  document: ChemDraftDocument,
  selectedMolecule?: MoleculeObject,
  options: ShellCommandOptions = {}
): CommandSpec[] {
  const registry = options.registry ?? desktopToolsetRegistry;
  const paletteCommands = options.paletteCommands ?? allPaletteCommands();
  const unavailable = WEB_DEMO ? withWebDemoHiddenCommandIds(options.unavailableCommandIds) : options.unavailableCommandIds;
  return dedupeCommands([
    ...createSelectionNudgeActions(document.selection.objectIds.length > 0 || options.availability?.hasMoleculeFragmentSelection === true),
    ...atomProblemCommands(document, options.tiltMarksOf).map(command => command.spec),
    ...createCustomSwatchActions(options.customSwatches ?? loadCustomSwatches(), document.selection.objectIds.length > 0 || options.availability?.hasMoleculeFragmentSelection === true),
    ...createTableCommands(document, options.activeTableCell),
    ...createBracketCommands(document),
    ...createQuickActions(document, selectedMolecule, options.availability),
    ...createLayerActions(document, options.compoundLayoutsEnabled, options.compoundLayoutSettings),
    // Generated launchers must beat a persisted toolbar occurrence under first-wins dedupe. The
    // latter may carry the title from before a user/plugin toolbar was renamed.
    ...getToolsetToggleActions(registry),
    ...structureSearchCommands(
      options.structureSearchEnabled ?? loadStructureSearchEnabled(),
      options.hasSearchableStructure ?? structureSearchDocument(document) !== undefined
    ),
    ...paletteCommands,
    ...copyAsActions,
    ...editActions,
    ...atomElementActions,
    ...atomNicknameLabelActions,
    ...viewActions,
    createOpenWarningsAction(options.availability),
    ...pageSizeActions,
    ...templateInsertActions,
    pageCustomSizeAction,
    ...pageOrientationActions,
    ...textToolbarActions,
    ...objectStyleActions,
    ...nativeStylePresetActions,
    ...toolbarCustomizationActions,
    vibeCodeStarterCommand
  ]).filter(command => !unavailable?.has(command.id));
}

/** Finite value-encoded family. Only the two-slot widgets are offered by the toolbar gallery. */
export function createCustomSwatchActions(state: CustomSwatchState, hasSelection: boolean): CommandSpec[] {
  return allCustomSwatchCommandIds().map(id => {
    const { swatch, slot, action } = parseCustomSwatchCommandId(id)!;
    const color = state[swatch][`slot${slot}`];
    const disabledReason = action === "apply" ? !color ? "Set this custom color first" : !hasSelection ? "Select an object to change its color" : undefined
      : action === "clear" && !color ? "This custom color is empty" : undefined;
    const verb = { apply: "Apply", edit: "Edit", clear: "Clear" }[action];
    return { id, title: `${verb} Custom Color ${swatch}, Slot ${slot}${action === "edit" ? "…" : ""}`,
      source: "core", icon: "style", category: "color", enabled: disabledReason === undefined, disabledReason };
  });
}

function dedupeCommands(commands: CommandSpec[]): CommandSpec[] {
  const byId = new Map<string, CommandSpec>();
  commands.forEach((command) => {
    if (!byId.has(command.id)) {
      byId.set(command.id, command);
    }
  });

  return [...byId.values()];
}

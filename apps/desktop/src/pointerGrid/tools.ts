/**
 * The tools the pointer grid drives, taken from the app's own registry (`coreDrawingToolDefinitions`, every tool that
 * acts on the canvas with the pointer) and checked against the shipped toolbar manifest. Tools left out are listed
 * here by id with a reason each; `tools.test.ts` fails when the registry gains a pointer tool that is neither covered
 * nor listed, and when a listed exclusion goes stale.
 *
 * Press tiers keep the run inside its time budget. Every covered tool is hovered (and FRESH-resolved) at every point.
 * Presses: the first tool of each pointer family (in registry order) presses at every point ("all"), except that an
 * art family's first tool presses at the core targeted points only; every other tool presses at the core targeted
 * points ("core"), except art tools that are not first in their family, which press at one sentinel point per kind
 * (first atom centre, bond, label run, digit, sign, object, blank: "sentinel"). Art tools draw new art and act on no
 * molecule part, so their presses mostly repeat "new graphic". A family is what the app itself branches on: the
 * ring-template, bond, chain, charge-mark, mechanism-arrow and symbol-glyph tools by the same exported functions
 * MainWindow derives them with; every other tool by its registry kind and usage hint.
 */
import { coreDrawingToolDefinitions, type DrawingToolDefinition } from "../drawingTools";
import { canonicalCommandId } from "../renamedCommands";
import { nativeBondStyleForToolCommand, symbolGlyphForToolCommand } from "../documentWorkflow";
import { nativeTemplateForToolCommand } from "../ringTemplates";
import { chargeValueForToolCommand, mechanismArrowKindForToolCommand } from "../documentWindow/commands/toolCommandSpecs";

const COMPAT_PRESET = "compat-only style preset (isCompatOnlyArtVariantCommandId): the base tool's pointer code with a canned style, on no shipped toolbar; its base tool is covered";

/** Registry pointer tools the grid does not drive, each with its reason. */
export const EXCLUDED_POINTER_TOOLS: Readonly<Record<string, string>> = {
  "tool.art.circleDashed": COMPAT_PRESET,
  "tool.art.circleGloss": COMPAT_PRESET,
  "tool.art.circleFilled": COMPAT_PRESET,
  "tool.art.circleShadow": COMPAT_PRESET,
  "tool.art.ellipseDashed": COMPAT_PRESET,
  "tool.art.ellipseGloss": COMPAT_PRESET,
  "tool.art.ellipseFilled": COMPAT_PRESET,
  "tool.art.ellipseShadow": COMPAT_PRESET,
  "tool.art.roundedRectDashed": COMPAT_PRESET,
  "tool.art.roundedRectGloss": COMPAT_PRESET,
  "tool.art.roundedRectFilled": COMPAT_PRESET,
  "tool.art.roundedRectShadow": COMPAT_PRESET,
  "tool.art.rectDashed": COMPAT_PRESET,
  "tool.art.rectGloss": COMPAT_PRESET,
  "tool.art.rectFilled": COMPAT_PRESET,
  "tool.art.rectShadow": COMPAT_PRESET,
  "tool.art.lineDashed": COMPAT_PRESET,
  "tool.art.lineBold": COMPAT_PRESET,
  "tool.art.arc270Dashed": COMPAT_PRESET,
  "tool.art.arc180Dashed": COMPAT_PRESET,
  "tool.art.arc120Dashed": COMPAT_PRESET,
  "tool.art.arc90Dashed": COMPAT_PRESET
};

/** Shipped toolbar `tool.*` commands that are not canvas pointer tools. */
export const NON_POINTER_TOOL_COMMANDS: Readonly<Record<string, string>> = {
  "tool.settings": "opens the tool settings; it never becomes the active canvas tool"
};

/** The grid shards per drawing: covered tools are dealt to the parts by registry position (index % GRID_PARTS). */
export const GRID_PARTS = 2;

export interface GridTool {
  commandId: string;
  family: string;
  /** True for the first tool of its family in registry order. */
  representative: boolean;
  pressTier: "all" | "core" | "sentinel";
}

export function pointerFamily(definition: DrawingToolDefinition): string {
  const id = canonicalCommandId(definition.commandId);
  if (nativeTemplateForToolCommand(id)) return "ring-template";
  if (nativeBondStyleForToolCommand(id)) return "bond";
  if (id === "tool.chain" || id === "tool.chainFlexible") return "chain";
  if (chargeValueForToolCommand(id)) return "charge-mark";
  if (mechanismArrowKindForToolCommand(id)) return "mechanism-arrow";
  if (symbolGlyphForToolCommand(id)) return "symbol-glyph";
  const hint = definition.usageHint ? `${definition.usageHint.action}|${definition.usageHint.optionalActions}` : id;
  return `${definition.kind}:${hint}`;
}

/** Every registry pointer tool the grid covers, in registry order. */
export function gridTools(definitions: readonly DrawingToolDefinition[] = coreDrawingToolDefinitions): GridTool[] {
  const seenFamilies = new Set<string>();
  return definitions
    .filter(definition => !Object.hasOwn(EXCLUDED_POINTER_TOOLS, definition.commandId))
    .map(definition => {
      const family = pointerFamily(definition);
      const representative = !seenFamilies.has(family);
      seenFamilies.add(family);
      const art = definition.kind === "art";
      const pressTier: GridTool["pressTier"] = representative && !art ? "all" : representative || !art ? "core" : "sentinel";
      return { commandId: definition.commandId, family, representative, pressTier };
    });
}

/** Registry pointer tools that are neither driven by the grid nor excluded (empty when coverage is complete). */
export function uncoveredPointerTools(definitions: readonly DrawingToolDefinition[] = coreDrawingToolDefinitions): string[] {
  const covered = new Set(gridTools(definitions).map(tool => tool.commandId));
  return definitions.map(definition => definition.commandId)
    .filter(id => !covered.has(id) && !Object.hasOwn(EXCLUDED_POINTER_TOOLS, id));
}

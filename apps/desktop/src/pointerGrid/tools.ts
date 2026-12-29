/**
 * The tools the pointer grid drives, taken from the app's own registry (`coreDrawingToolDefinitions`, every tool that
 * acts on the canvas with the pointer) and checked against the shipped toolbar manifest. Tools left out are listed
 * here by id with a reason each; `tools.test.ts` fails when the registry gains a pointer tool that is neither covered
 * nor listed, and when a listed exclusion goes stale.
 *
 * Every covered tool hovers, FRESH-resolves and presses at every TARGETED point. The regular grid is sampled: the first
 * tool of each pointer family (in registry order) hovers at every grid point, and presses there unless it is an art tool
 * (art tools draw new art and act on no molecule part); every other tool hovers at every `GRID_SAMPLE_STRIDE`th grid
 * point, each tool starting at its own offset so that together they cover the whole grid. A family is what the app itself
 * branches on: the ring-template, bond, chain, charge-mark, mechanism-arrow and symbol-glyph tools by the same exported
 * functions MainWindow derives them with; every other tool by its registry kind and usage hint.
 */
import { coreDrawingToolDefinitions, type DrawingToolDefinition } from "../drawingTools";
import { canonicalCommandId } from "../renamedCommands";
import { nativeBondStyleForToolCommand, symbolGlyphForToolCommand } from "../documentWorkflow";
import { nativeTemplateForToolCommand } from "../ringTemplates";
import { chargeValueForToolCommand, mechanismArrowKindForToolCommand } from "../documentWindow/commands/toolCommandSpecs";
import type { NamedPoint } from "./points";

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

/** The drawings also measured with the ring inspector open: those with rings. */
export const RING_DRAWINGS = ["benzene-chain", "fused-rings"] as const;

/** The harness's budget: the whole folder in under about six minutes at --maxWorkers=4. A shard is a small part of that,
 * and fails when it takes longer than this; a slower shared CI host is allowed twice as long. */
export const SHARD_TIMEOUT_MS = 150_000 * (process.env.CI ? 2 : 1);

export const GRID_SAMPLE_STRIDE = 4;

export interface GridTool {
  commandId: string;
  family: string;
  /** True for the first tool of its family in registry order: it hovers at every grid point. */
  representative: boolean;
  /** Whether it also presses at the grid points it hovers. */
  pressGrid: boolean;
  /** Which grid points a tool that is not representative takes (index % GRID_SAMPLE_STRIDE). */
  gridOffset: number;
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
    .map((definition, index) => {
      const family = pointerFamily(definition);
      const representative = !seenFamilies.has(family);
      seenFamilies.add(family);
      const pressGrid = representative && definition.kind !== "art";
      return { commandId: definition.commandId, family, representative, pressGrid, gridOffset: index % GRID_SAMPLE_STRIDE };
    });
}

/** What a tool's own press acts on: a lit atom, a lit bond, or neither (it draws something new wherever it is pressed,
 * or does nothing on a click), and whether it may refuse such a part (chemistry it will not draw, a bond already as the
 * tool would make it). Where it acts on the lit kind, a press that makes something new, or that does nothing although the
 * tool never refuses, disagrees with the highlight. */
export interface ToolRule { actsOn: ReadonlyArray<"atom" | "bond">; mayRefuse: boolean }

export function toolRule(commandId: string): ToolRule {
  const id = canonicalCommandId(commandId);
  if (["tool.select", "tool.lasso", "tool.art.directEdit", "tool.eraser"].includes(id)) return { actsOn: ["atom", "bond"], mayRefuse: false };
  if (id === "tool.text") return { actsOn: ["atom"], mayRefuse: false };
  if (nativeTemplateForToolCommand(id) || nativeBondStyleForToolCommand(id)) return { actsOn: ["atom", "bond"], mayRefuse: true };
  if (id === "tool.atom" || id === "tool.chain" || id === "tool.chainFlexible" || chargeValueForToolCommand(id) || mechanismArrowKindForToolCommand(id)) {
    return { actsOn: ["atom"], mayRefuse: true };
  }
  return { actsOn: [], mayRefuse: true };
}

/** Which of a drawing's points a tool hovers, and whether it presses there; null where the tool does not take the point.
 * `gridIndex` counts the grid points in order. */
export function pointPlan(tool: GridTool, point: Pick<NamedPoint, "tier">, gridIndex: number): { press: boolean } | null {
  if (point.tier === "targeted") return { press: true };
  if (tool.representative) return { press: tool.pressGrid };
  return gridIndex % GRID_SAMPLE_STRIDE === tool.gridOffset ? { press: false } : null;
}

/** Registry pointer tools that are neither driven by the grid nor excluded (empty when coverage is complete). */
export function uncoveredPointerTools(definitions: readonly DrawingToolDefinition[] = coreDrawingToolDefinitions): string[] {
  const covered = new Set(gridTools(definitions).map(tool => tool.commandId));
  return definitions.map(definition => definition.commandId)
    .filter(id => !covered.has(id) && !Object.hasOwn(EXCLUDED_POINTER_TOOLS, id));
}

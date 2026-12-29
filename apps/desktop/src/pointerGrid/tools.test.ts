/**
 * The pointer grid covers every pointer tool in the app's registry: a tool added to `coreDrawingToolDefinitions` (or a
 * `tool.*` command added to the shipped toolbars) that the grid neither drives nor lists as excluded fails here, and
 * so does an exclusion that no longer names a registry tool.
 */
import { describe, expect, it } from "vitest";
import { coreDrawingToolDefinitions, isCompatOnlyArtVariantCommandId, isDrawingToolCommand } from "../drawingTools";
import { canonicalCommandId } from "../renamedCommands";
import { desktopToolsetRegistry, getToolsetCommandSpecs } from "../toolsets";
import { EXCLUDED_POINTER_TOOLS, GRID_PARTS, GRID_SAMPLE_STRIDE, NON_POINTER_TOOL_COMMANDS, RING_DRAWINGS, gridTools, pointPlan, uncoveredPointerTools } from "./tools";
import { readBaseline, UPDATE_BASELINE, type PointRecord } from "./baseline";
import { pointerGridDrawings } from "./drawings";

const shippedCommandIds = new Set(getToolsetCommandSpecs(desktopToolsetRegistry).map(command => command.id));

describe("pointer-grid tool coverage", () => {
  it("drives or explicitly excludes every registry pointer tool", () => {
    expect(uncoveredPointerTools(), "registry pointer tools the pointer grid neither drives nor excludes").toEqual([]);
    expect(gridTools().length + Object.keys(EXCLUDED_POINTER_TOOLS).length).toBe(coreDrawingToolDefinitions.length);
  });

  it("has every covered tool recorded in the checked-in grid baselines, and no other", () => {
    // A pointer tool the registry gains is driven by the grid at once, so it is missing from the baselines until they
    // are regenerated on purpose (POINTER_GRID_UPDATE=1): this fails, naming it, and so does every grid shard.
    if (UPDATE_BASELINE) return;
    const recorded = new Set<string>();
    for (const drawing of pointerGridDrawings) {
      for (let part = 0; part < GRID_PARTS; part++) {
        const name = `grid-${drawing.name}-${part + 1}of${GRID_PARTS}`;
        const baseline = readBaseline(name);
        expect(baseline, `${name} baseline missing`).toBeDefined();
        const tools = new Set(baseline!.records.map(record => record.tool));
        expect([...tools], name).toEqual(gridTools().filter((_, index) => index % GRID_PARTS === part).map(tool => tool.commandId));
        tools.forEach(tool => recorded.add(tool));
      }
    }
    const covered = gridTools().map(tool => tool.commandId);
    expect(covered.filter(id => !recorded.has(id)), "covered tools missing from the baselines").toEqual([]);
    expect([...recorded].filter(id => !covered.includes(id)), "baseline tools no longer covered").toEqual([]);
  });

  it("lists no stale or doubly listed exclusion", () => {
    const registry = new Set<string>(coreDrawingToolDefinitions.map(definition => definition.commandId));
    const covered = new Set(gridTools().map(tool => tool.commandId));
    for (const [id, reason] of Object.entries(EXCLUDED_POINTER_TOOLS)) {
      expect(registry.has(id), `${id} is excluded but not in the registry`).toBe(true);
      expect(covered.has(id), `${id} is both covered and excluded`).toBe(false);
      expect(reason.length).toBeGreaterThan(20);
    }
  });

  it("excludes compat-only style presets only, and drives each one's base tool", () => {
    const covered = new Set(gridTools().map(tool => tool.commandId));
    for (const id of Object.keys(EXCLUDED_POINTER_TOOLS)) {
      expect(isCompatOnlyArtVariantCommandId(id, shippedCommandIds), `${id} is not a compat-only preset`).toBe(true);
      const base = id.replace(/(Dashed|Filled|Gloss|Shadow|Bold)$/, "");
      expect(covered.has(base), `${id}: its base tool ${base} is not driven`).toBe(true);
    }
  });

  it("covers every shipped toolbar tool command that is a canvas pointer tool", () => {
    const missing = [...shippedCommandIds]
      .filter(id => id.startsWith("tool."))
      .map(id => canonicalCommandId(id))
      .filter(id => !Object.hasOwn(NON_POINTER_TOOL_COMMANDS, id))
      .filter(id => !isDrawingToolCommand(id) || !(gridTools().some(tool => tool.commandId === id) || Object.hasOwn(EXCLUDED_POINTER_TOOLS, id)));
    expect(missing, "shipped tool.* commands neither driven, excluded, nor listed as non-pointer").toEqual([]);
    for (const id of Object.keys(NON_POINTER_TOOL_COMMANDS)) {
      expect(shippedCommandIds.has(id), `${id} is listed as a non-pointer tool command but no longer shipped`).toBe(true);
      expect(isDrawingToolCommand(id), `${id} is listed as a non-pointer tool command but is a drawing tool`).toBe(false);
    }
  });

  it("presses every targeted point with every tool, and samples the grid without leaving a point out", () => {
    const tools = gridTools();
    const families = new Set(tools.map(tool => tool.family));
    expect(tools.filter(tool => tool.representative).length).toBe(families.size);
    const targeted = { name: "bond-visible m1:b1", tier: "targeted" as const, x: 0, y: 0 };
    const grid = { name: "grid 0,0", tier: "grid" as const, x: 0, y: 0 };
    for (const tool of tools) expect(pointPlan(tool, targeted, 0), tool.commandId).toEqual({ press: true });
    // Every grid point is hovered by every representative tool, and by others between them in each shard.
    for (let part = 0; part < GRID_PARTS; part++) {
      const shard = tools.filter((_, index) => index % GRID_PARTS === part);
      expect(shard.some(tool => tool.representative)).toBe(true);
    }
    for (let index = 0; index < 2 * GRID_SAMPLE_STRIDE; index++) {
      expect(tools.some(tool => !tool.representative && pointPlan(tool, grid, index) !== null), `grid point ${index}`).toBe(true);
      for (const tool of tools.filter(tool => tool.representative)) expect(pointPlan(tool, grid, index)).not.toBeNull();
    }
    // The tools that act on molecule parts press at the grid too: selection, bond, atom, ring, charge and arrow families.
    for (const id of ["tool.select", "tool.lasso", "tool.eraser", "tool.bond", "tool.chain", "tool.atom", "tool.cyclopropane", "tool.text", "tool.charge", "tool.mechanismArrow"]) {
      expect(tools.find(tool => tool.commandId === id)?.pressGrid, id).toBe(true);
    }
  });

  it("measures every drawing with a ring with the ring inspector open too", () => {
    const ringed = pointerGridDrawings.filter(drawing => drawing.claims.some(claim => claim.kind === "ring")).map(drawing => drawing.name);
    expect([...RING_DRAWINGS]).toEqual(ringed);
    if (UPDATE_BASELINE) return;
    for (const name of RING_DRAWINGS) {
      const records = Array.from({ length: GRID_PARTS }, (_, part) => readBaseline(`rings-${name}-${part + 1}of${GRID_PARTS}`)!.records)
        .flat() as PointRecord[];
      expect([...new Set(records.map(record => record.tool))].sort(), name).toEqual(gridTools().map(tool => tool.commandId).sort());
      expect(records.some(record => record.catcher.startsWith("ring ")), `${name}: no ring catcher measured`).toBe(true);
      expect(records.some(record => record.press?.startsWith("ring ")), `${name}: no press names a ring`).toBe(true);
    }
  });
});

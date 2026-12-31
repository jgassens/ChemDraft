/**
 * Records one drawing: for every given tool, at every targeted point and at its sample of the grid (see tools.ts),
 * CATCHER and VISIBLE from the plan geometry, HOVER from the DOM after a real pointer move there, FRESH from the app's
 * resolvers on a new copy of the document, and PRESS from what a press and release there did. With `ringInspector` the
 * window is mounted with the ring inspector open, so ring interiors catch the pointer; only targeted points are taken.
 */
import { judge, type GridPointInfo, type PointRecord, type UnobservablePoint } from "./baseline";
import type { PointerGridDrawing } from "./drawings";
import { MountedWindow } from "./harness";
import { outcomeOf } from "./outcomes";
import { drawingPoints, incidentParts } from "./points";
import { gridTools, pointPlan, type GridTool } from "./tools";

/** Grid spacing in page px. */
export const GRID_SPACING_PX = 10;

/** A mounted window's memory grows with every press and undo, and is given back when it is unmounted: a long run takes a
 * new window every so many tools. */
const TOOLS_PER_WINDOW = 8;

export interface Recording {
  records: PointRecord[];
  points: GridPointInfo[];
  notes: string[];
  unobservable: UnobservablePoint[];
}

export async function recordGrid(drawing: PointerGridDrawing, tools: readonly GridTool[] = gridTools(),
  options: { ringInspector?: boolean; spacing?: number } = {}): Promise<Recording> {
  const window = new MountedWindow();
  const document = drawing.build();
  const section = options.ringInspector ? "rings" : "grid";
  const notes = new Set<string>();
  const unobservable: UnobservablePoint[] = [];
  const points = new Map<string, GridPointInfo>();
  const records: PointRecord[] = [];
  let measured: ReturnType<typeof drawingPoints>;
  // Setting up is inside the `try` too: a window that fails to mount, or a drawing the namer refuses, is still unmounted.
  try {
    await window.mount(document, "tool.select", { ringInspector: options.ringInspector });
    const model = window.planModel();
    for (const note of model.approximations) notes.add(note);
    measured = drawingPoints(document, options.spacing ?? GRID_SPACING_PX)
      .filter(point => !options.ringInspector || point.tier === "targeted")
      .filter(point => {
        const reason = model.uncertain(point);
        if (reason) unobservable.push({ point: point.name, x: point.x, y: point.y, reason });
        return reason === undefined;
      });
    for (const [toolIndex, tool] of tools.entries()) {
      if (toolIndex > 0 && toolIndex % TOOLS_PER_WINDOW === 0) await window.renew();
      await window.useTool(tool.commandId);
      let gridIndex = 0;
      for (const point of measured) {
        const taken = pointPlan(tool, point, point.tier === "grid" ? gridIndex++ : 0);
        if (!taken) continue;
        const remounted = window.remounts;
        const model = window.planModel();
        if (options.ringInspector && !window.ringCatchersLive()) throw new Error(`pointer-grid: the ring inspector closed (${tool.commandId})`);
        const plan = model.plan(point);
        const target = window.element(plan.target);
        const visible = model.ink(point);
        const info: GridPointInfo = {
          point: point.name, x: point.x, y: point.y, catcher: plan.part, surface: plan.surface, visible, front: window.front(target),
          incident: incidentParts(window.document(), visible), inside: window.ringsAround(point)
        };
        const known = points.get(point.name);
        if (!known) points.set(point.name, info);
        else if (JSON.stringify(known) !== JSON.stringify(info)) {
          throw new Error(`pointer-grid: ${point.name} is not the same point under ${tool.commandId}: ${JSON.stringify(known)} / ${JSON.stringify(info)}`);
        }
        await window.pointer("pointermove", point, target);
        const hover = window.readHover();
        const fresh = window.fresh(point, target);
        const pressed = taken.press ? await window.press(point) : undefined;
        const record = judge({
          section, drawing: drawing.name, tool: tool.commandId, ...info, hover, fresh,
          ...(pressed ? { press: pressed.press, outcome: outcomeOf(pressed.press, info.front) } : {}), disagree: []
        });
        if (pressed?.refusal && (record.outcome === "new" || record.outcome === "none")) record.refusal = pressed.refusal;
        if (pressed?.restore === "remount") record.restoreFailed = true;
        if (pressed?.pictureUnmodelled) record.pictureUnmodelled = pressed.pictureUnmodelled;
        if (window.remounts > remounted) record.remounts = window.remounts - remounted;
        records.push(record);
      }
    }
  } finally {
    await window.unmount();
  }
  const counted = records.reduce((sum, record) => sum + (record.remounts ?? 0), 0);
  if (counted !== window.remounts) throw new Error(`pointer-grid: ${window.remounts} remounts, ${counted} recorded`);
  // In the drawing's point order, whichever tool saw each first.
  const ordered = measured.flatMap(point => points.get(point.name) ?? []);
  return { records, points: ordered, notes: [...notes].sort(), unobservable };
}

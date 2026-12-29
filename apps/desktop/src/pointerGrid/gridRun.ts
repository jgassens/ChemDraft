/**
 * Records one drawing's grid: for every covered tool and every point, PLAN and INK from the plan geometry, HOVER
 * from the DOM after a real pointer move there, FRESH from the app's resolvers on the current document, and PRESS
 * (at the points the tool's press tier covers) from what a press and release there did.
 */
import { disagreements, type PointRecord, type UnobservablePoint } from "./baseline";
import type { PointerGridDrawing } from "./drawings";
import { MountedWindow } from "./harness";
import { drawingPoints, type NamedPoint } from "./points";
import { gridTools, type GridTool } from "./tools";

/** Grid spacing in page px, chosen so the whole harness stays inside its five-minute budget at --maxWorkers=4. */
export const GRID_SPACING_PX = 10;

const SENTINEL_KINDS = ["atom-centre", "bond-visible", "label-run", "digit", "sign", "object-centre", "blank"];

/** The first core point of each sentinel kind. */
export function sentinelPoints(points: readonly NamedPoint[]): Set<string> {
  const names = new Set<string>();
  for (const kind of SENTINEL_KINDS) {
    const first = points.find(point => point.tier === "core" && point.name.split(" ")[0] === kind);
    if (first) names.add(first.name);
  }
  return names;
}

export function pressesAt(tool: GridTool, point: NamedPoint, sentinels: ReadonlySet<string>): boolean {
  if (tool.pressTier === "all") return true;
  if (tool.pressTier === "core") return point.tier === "core";
  return sentinels.has(point.name);
}

export async function recordGrid(drawing: PointerGridDrawing, tools: readonly GridTool[] = gridTools()): Promise<{ records: PointRecord[]; notes: string[]; unobservable: UnobservablePoint[] }> {
  const window = new MountedWindow();
  const document = drawing.build();
  await window.mount(document, "tool.select");
  const model = window.planModel();
  const unobservable: UnobservablePoint[] = [];
  const points = drawingPoints(document, GRID_SPACING_PX).filter(point => {
    const reason = model.uncertain(point);
    if (reason) unobservable.push({ point: point.name, x: point.x, y: point.y, reason });
    return reason === undefined;
  });
  const sentinels = sentinelPoints(points);
  const records: PointRecord[] = [];
  const notes = new Set<string>();
  try {
    for (const tool of tools) {
      await window.useTool(tool.commandId);
      for (const point of points) {
        const model = window.planModel();
        model.approximations.forEach(note => notes.add(note));
        const plan = model.plan(point);
        const target = window.element(plan.target);
        await window.pointer("pointermove", point, target);
        const hover = window.readHover();
        const fresh = window.fresh(point, target);
        const pressed = pressesAt(tool, point, sentinels) ? await window.press(point) : undefined;
        const record: PointRecord = {
          section: "grid", drawing: drawing.name, tool: tool.commandId, point: point.name, x: point.x, y: point.y,
          plan: plan.part, ink: model.ink(point), hover, ...(pressed ? { press: pressed.press } : {}), fresh, disagree: []
        };
        record.disagree = disagreements(record);
        if (pressed?.restore === "remount") record.restore = "remount";
        records.push(record);
      }
    }
  } finally {
    await window.unmount();
  }
  return { records, notes: [...notes].sort(), unobservable };
}

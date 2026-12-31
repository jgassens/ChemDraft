/**
 * One grid shard: a drawing and every `parts`-th covered tool, recorded and compared with its baseline file
 * (`baseline/grid-<drawing>-<part>of<parts>.jsonl`), or the same with the ring inspector open
 * (`baseline/rings-<drawing>-<part>of<parts>.jsonl`). The shard files only pick the drawing and the part, so that vitest runs the shards
 * in parallel workers.
 */
import { afterAll, beforeAll, it, vi } from "vitest";
import { checkBaseline, formatDifferences } from "./baseline";
import { drawingByName } from "./drawings";
import { recordGrid } from "./gridRun";
import { installGlobals, setClockAdvance, uninstallGlobals } from "./harness";
import { SHARD_TIMEOUT_MS } from "./budget";
import { GRID_PARTS, gridTools, type GridTool } from "./tools";

function registerShard(name: string, drawingName: string, tools: () => GridTool[], ringInspector: boolean) {
  beforeAll(() => {
    installGlobals(vi);
    setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
  });
  afterAll(() => uninstallGlobals(vi));
  it(`${name}: hover, fresh, press, catcher and visible answers match the baseline`, async () => {
    const { records, points, notes, unobservable } = await recordGrid(drawingByName(drawingName), tools(), { ringInspector });
    const differences = checkBaseline(name, records, { points, notes, unobservable });
    if (differences.length) throw new Error(formatDifferences(name, differences));
  }, SHARD_TIMEOUT_MS);
}

export function registerGridSuite(drawingName: string, part: number) {
  registerShard(`grid-${drawingName}-${part + 1}of${GRID_PARTS}`, drawingName,
    () => gridTools().filter((_, index) => index % GRID_PARTS === part), false);
}

export function registerRingSuite(drawingName: string, part: number) {
  registerShard(`rings-${drawingName}-${part + 1}of${GRID_PARTS}`, drawingName,
    () => gridTools().filter((_, index) => index % GRID_PARTS === part), true);
}

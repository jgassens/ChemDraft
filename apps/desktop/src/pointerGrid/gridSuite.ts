/**
 * One grid shard: a drawing and every `parts`-th covered tool, recorded and compared with its baseline file
 * (`baseline/grid-<drawing>-<part>of<parts>.jsonl`). The shard files only pick the drawing and the part, so that
 * vitest runs the shards in parallel workers.
 */
import { afterAll, beforeAll, it, vi } from "vitest";
import { checkBaseline, formatDifferences } from "./baseline";
import { drawingByName } from "./drawings";
import { recordGrid } from "./gridRun";
import { installGlobals, setClockAdvance } from "./harness";
import { GRID_PARTS, gridTools } from "./tools";

export function registerGridSuite(drawingName: string, part: number) {
  beforeAll(() => {
    installGlobals(vi);
    setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
  });
  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const name = `grid-${drawingName}-${part + 1}of${GRID_PARTS}`;
  it(`${name}: hover, press, fresh and plan answers match the baseline`, async () => {
    const tools = gridTools().filter((_, index) => index % GRID_PARTS === part);
    const { records, notes } = await recordGrid(drawingByName(drawingName), tools);
    const differences = checkBaseline(name, records, { compact: true, notes });
    if (differences.length) throw new Error(formatDifferences(name, differences));
  }, 900_000);
}

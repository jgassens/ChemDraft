/**
 * The totals are added up here from the baseline files, once all of them are in place; none are checked in. This fails
 * when a shard's file is missing or left over, or when a file's summary line is not what its records add up to.
 * `POINTER_GRID_TOTALS=1` prints the totals by section (disagreements, press outcomes and event routing, apart).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BASELINE_DIR, compareKeys, parseBaselineText, sortKeys, summarize, UPDATE_BASELINE, type BaselineRecord } from "./baseline";
import { pointerGridDrawings } from "./drawings";
import { FAST_GRID_CASES, fastDrawingNames } from "./fastCase";
import { GRID_PARTS, RING_DRAWINGS } from "./tools";

const expected = [
  "after-change",
  "selection",
  ...pointerGridDrawings.flatMap(drawing => Array.from({ length: GRID_PARTS }, (_, part) => `grid-${drawing.name}-${part + 1}of${GRID_PARTS}`)),
  ...RING_DRAWINGS.flatMap(name => Array.from({ length: GRID_PARTS }, (_, part) => `rings-${name}-${part + 1}of${GRID_PARTS}`))
].map(name => `${name}.jsonl`).sort(compareKeys);

/** Select, Lasso, Direct Edit and Eraser: the tools that act on the part the pointer lights. */
const SELECTING_TOOLS = ["tool.select", "tool.lasso", "tool.art.directEdit", "tool.eraser"];

// An updating run writes the files while this one would read them: it is checked by the next plain run.
it.skipIf(UPDATE_BASELINE)("the baseline files are all there, each adds up, and so do the totals", () => {
  const files = readdirSync(BASELINE_DIR).sort(compareKeys);
  expect(files).toEqual(expected);
  const sections: Record<string, { records: BaselineRecord[]; unobservable: Set<string> }> = {};
  const everyRecord: BaselineRecord[] = [];
  for (const file of files) {
    const { summary, records, unobservable } = parseBaselineText(readFileSync(join(BASELINE_DIR, file), "utf8"));
    expect(summary, file).toEqual(summarize(records, unobservable.length));
    const section = sections[records[0]!.section] ??= { records: [], unobservable: new Set() };
    section.records.push(...records);
    everyRecord.push(...records);
    // The shards of a drawing list the same points.
    for (const point of unobservable) section.unobservable.add(`${records[0]!.drawing} ${point.point}`);
  }
  const totals = sortKeys(Object.fromEntries(Object.entries(sections).map(([name, { records, unobservable }]) => {
    const { byDrawing: _byDrawing, byTool: _byTool, summary: _summary, ...counts } = summarize(records, unobservable.size);
    return [name, counts];
  })));
  if (process.env.POINTER_GRID_TOTALS === "1") process.stdout.write(`${JSON.stringify(totals, null, 1)}\n`);
  expect(Object.keys(totals)).toEqual(["after-change", "grid", "rings", "selection"]);

  // The tools whose press acts on the lit atom or bond must act on exactly what lights: no disagreement between what they hover,
  // re-resolve and press, nothing lit that the press refuses, and no press that cannot say which bond it used, in any section.
  // Asserted here by name, so that rewriting a baseline (`POINTER_GRID_UPDATE=1`) can never bless a regression for them.
  for (const tool of SELECTING_TOOLS) {
    const own = summarize(everyRecord.filter(record => record.tool === tool));
    expect(own.pointRecords, `${tool} has records`).toBeGreaterThan(0);
    expect(own.disagreements, `${tool} disagreements`).toEqual({});
    expect(own.litButRefused, `${tool} lit but refused`).toBe(0);
    expect(own.unresolved, `${tool} unresolved`).toBe(0);
  }
});

it("every drawing the fast case names exists", () => {
  expect(fastDrawingNames()).toEqual(FAST_GRID_CASES.map(testCase => testCase.drawing));
  for (const name of fastDrawingNames()) expect(pointerGridDrawings.map(drawing => drawing.name)).toContain(name);
});

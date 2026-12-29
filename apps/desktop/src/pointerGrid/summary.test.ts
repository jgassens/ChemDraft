/**
 * `baseline/summary.json` adds up every baseline file's disagreements by section, kind, drawing and tool, split by
 * whether a text, arrow or charge mark is in front (the canvas lights nothing for those by design). It is written with the
 * baselines; this fails when it does not match them, which can also mean that two updating files finished at the same
 * moment: run any one of them again with POINTER_GRID_UPDATE=1.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { serializeTotals, TOTALS_PATH, UPDATE_BASELINE } from "./baseline";

it.skipIf(UPDATE_BASELINE)("the totals match the baseline files", () => {
  expect(readFileSync(TOTALS_PATH, "utf8")).toBe(serializeTotals());
});

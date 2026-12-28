// Renew the reviewed baseline after an intentional layout change with:
// CHEMDRAFT_UPDATE_BOND_VISIBILITY=1 pnpm vitest run tools/bond-visibility/bondVisibility.test.ts --maxWorkers=4
// Measurements come from planPageSvgRender, the final plan used by canvas and export-engine/src/svg.ts.
// Atom-label occlusion uses the matching AtomLabelPlans' glyph-ink boxes (run boxes only where glyph
// metrics are unavailable); separate charge/radical marks use their final vector circles and strokes.

import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { compareBaseline, formatBaseline, UPDATE_COMMAND, UPDATE_ENV } from "./baseline";
import { buildCases } from "./cases";
import { measureCases } from "./measure";

const baselineUrl = new URL("baseline.jsonl", import.meta.url);

describe("bond visibility baseline for 1.2.7", () => {
  it("matches the recorded final-plan measurements and names every changed detailed case", () => {
    const started = performance.now();
    const cases = buildCases();
    const measurements = measureCases(cases);
    const current = formatBaseline(measurements, cases.length);
    if (process.env[UPDATE_ENV] === "1") {
      writeFileSync(baselineUrl, current, "utf8");
    }
    const recorded = readFileSync(baselineUrl, "utf8");
    const changes = compareBaseline(recorded, current);
    const breaks = measurements.filter((item) => item.status === "break").length;
    console.log(`bond-visibility: ${cases.length} drawings, ${measurements.length} bonds, ${breaks} rule breaks, ${(performance.now() - started).toFixed(0)} ms`);
    expect(changes, changes.length === 0 ? "" : [
      "Bond visibility baseline changed (old -> new):",
      ...changes.slice(0, 60),
      ...(changes.length > 60 ? [`... ${changes.length - 60} more changes`] : []),
      `Review the layout change, then renew with: ${UPDATE_COMMAND}`
    ].join("\n")).toEqual([]);
  });
});

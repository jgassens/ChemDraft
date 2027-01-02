// Renew the reviewed baseline after an intentional layout change with:
// CHEMDRAFT_UPDATE_BOND_VISIBILITY=1 pnpm vitest run tools/bond-visibility/bondVisibility.test.ts --maxWorkers=4
// Measurements come from planPageSvgRender, the final plan used by canvas and export-engine/src/svg.ts.
// Atom-label occlusion uses the matching AtomLabelPlans' glyph-ink boxes (run boxes only where glyph
// metrics are unavailable), with bracket ink where the app's bond shortening uses it; separate charge/radical
// marks use their final vector circles and strokes.

import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { Acs1996StylePreset, ChemDraftSyntheticStylePreset } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { compareBaseline, formatBaseline, UPDATE_COMMAND, UPDATE_ENV } from "./baseline";
import { buildCases, type DrawingCase } from "./cases";
import { dativeSpanLines, measureCases, renderedFixture, type BondMeasurement, type Line } from "./measure";

const baselineUrl = new URL("baseline.jsonl", import.meta.url);

let measured: { cases: DrawingCase[]; measurements: BondMeasurement[]; ms: number } | undefined;
function measuredCases(): { cases: DrawingCase[]; measurements: BondMeasurement[]; ms: number } {
  if (!measured) {
    const started = performance.now();
    const cases = buildCases();
    measured = { cases, measurements: measureCases(cases), ms: performance.now() - started };
  }
  return measured;
}

describe("bond visibility baseline for 1.2.7", () => {
  it("draws every fixture as its name says: label runs, bond kinds and separate marks, in the final plan", () => {
    const { cases } = measuredCases();
    expect(new Set(cases.map((item) => item.id)).size, "fixture ids are unique").toBe(cases.length);
    const wrong: string[] = [];
    for (const item of cases) {
      const drawn = renderedFixture(item);
      const label = drawn.labels.a;
      if (label === undefined || !item.expect.label.includes(label)) {
        wrong.push(`${item.id}: label renders ${label ?? "nothing"}, expected ${item.expect.label.join(" or ")}`);
      }
      const others = Object.keys(drawn.labels).filter((atomId) => atomId !== "a");
      if (others.length) wrong.push(`${item.id}: carbon neighbours ${others.join(", ")} draw labels`);
      for (const [bondId, kind] of Object.entries(item.expect.bonds)) {
        if (drawn.bonds[bondId] !== kind) wrong.push(`${item.id} / ${bondId}: drawn as ${drawn.bonds[bondId]}, expected ${kind}`);
      }
      if (drawn.marks.charge !== item.expect.marks.charge || drawn.marks.radical !== item.expect.marks.radical) {
        wrong.push(`${item.id}: marks ${JSON.stringify(drawn.marks)}, expected ${JSON.stringify(item.expect.marks)}`);
      }
    }
    expect(wrong, wrong.join("\n")).toEqual([]);
  });

  it("draws every bond at its style's bond length", () => {
    const { cases } = measuredCases();
    const wrong = cases.flatMap((item) => {
      const expected = Number(item.molecule.style.bondLengthPx);
      return item.molecule.bonds.flatMap((bond) => {
        const from = item.molecule.atoms.find((atom) => atom.id === bond.fromAtomId)!;
        const to = item.molecule.atoms.find((atom) => atom.id === bond.toAtomId)!;
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        return Math.abs(length - expected) > 1e-9 ? [`${item.id} / ${bond.id}: ${length} px, style ${expected} px`] : [];
      });
    });
    expect([Acs1996StylePreset, ChemDraftSyntheticStylePreset].map((preset) => preset.drawing.bondLengthPx)).toEqual([19.2, 22]);
    expect(wrong, wrong.join("\n")).toEqual([]);
  });

  it("measures separate marks over a bond: dropping mark occlusion changes those bonds", () => {
    // Placed marks (the app's helpers) keep clear of the bond, so they measure the same with or without mark
    // occlusion; the two "separate-over-bond" fixtures sit on their bond and must not.
    const { cases, measurements } = measuredCases();
    const markCases = cases.filter((item) => item.expect.marks.charge + item.expect.marks.radical > 0);
    const without = new Map(measureCases(markCases, { markOcclusion: false }).map((item) => [`${item.caseId} / ${item.bondId}`, item]));
    const sensitive = measurements.filter((item) => {
      const other = without.get(`${item.caseId} / ${item.bondId}`);
      return other !== undefined && other.visiblePt - item.visiblePt > 0.2;
    }).map((item) => item.caseId);
    expect(sensitive.sort()).toEqual([
      "NH[.]/end/default/separate-over-bond/045",
      "O[-]/end/default/separate-over-bond/090"
    ]);
  });

  it("counts a dative bond's shaft pieces once each and its arrowhead once, also where a crossing gap splits the shaft", () => {
    // No fixture splits a dative shaft today; a synthetic one along x: a shaft from 0 to 10 and a head reaching on to 13.
    const span = (lines: readonly Line[]) => lines.reduce((sum, line) => sum + Math.hypot(line.b.x - line.a.x, line.b.y - line.a.y), 0);
    const head = [[{ x: 9, y: -1 }, { x: 13, y: 0 }, { x: 9, y: 1 }]];
    const whole: Line[] = [{ a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }];
    const split: Line[] = [{ a: { x: 0, y: 0 }, b: { x: 4, y: 0 } }, { a: { x: 6, y: 0 }, b: { x: 10, y: 0 } }];
    expect(span(dativeSpanLines(whole, head))).toBeCloseTo(13, 9);
    // Each piece as drawn (4 and 4: the gap is no ink) and the head beyond the shaft once (3); extending every piece to the tip
    // counted 13 + 7.
    expect(span(dativeSpanLines(split, head))).toBeCloseTo(11, 9);
    expect(dativeSpanLines(split, head)).toHaveLength(3);
    // A head at the start is counted before the shaft's first end, once.
    const atStart = [[{ x: 1, y: -1 }, { x: -3, y: 0 }, { x: 1, y: 1 }]];
    expect(span(dativeSpanLines(split, atStart))).toBeCloseTo(11, 9);
    // Without a head, the shaft pieces alone.
    expect(span(dativeSpanLines(split, []))).toBeCloseTo(8, 9);
  });

  it("records every bond closely enough that a 0.2 pt change to any one of them changes the file and names it", () => {
    const { cases, measurements } = measuredCases();
    const recorded = formatBaseline(measurements, cases.length);
    const missed: string[] = [];
    measurements.forEach((item, index) => {
      for (const delta of [0.2, -0.2]) {
        const moved = measurements.map((other, at) => at === index ? { ...other, visiblePt: Math.max(0, other.visiblePt + delta) } : other);
        if (moved[index]!.visiblePt === item.visiblePt) continue;
        const changes = compareBaseline(recorded, formatBaseline(moved, cases.length));
        if (!changes.some((line) => line.startsWith(`${item.caseId} / ${item.bondId}: `))) {
          missed.push(`${item.caseId} / ${item.bondId} ${item.status} ${delta > 0 ? "+" : ""}${delta} pt: ${changes.join(" | ") || "no change"}`);
        }
      }
    });
    expect(missed, missed.join("\n")).toEqual([]);
  });

  it("matches the recorded final-plan measurements and names every changed case", () => {
    const { cases, measurements, ms } = measuredCases();
    const current = formatBaseline(measurements, cases.length);
    if (process.env[UPDATE_ENV] === "1") {
      writeFileSync(baselineUrl, current, "utf8");
    }
    const recorded = readFileSync(baselineUrl, "utf8");
    const changes = compareBaseline(recorded, current);
    const breaks = measurements.filter((item) => item.status === "break").length;
    const near = measurements.filter((item) => item.status === "near").length;
    const worst = [...measurements].sort((left, right) => (left.visiblePt - left.requiredPt) - (right.visiblePt - right.requiredPt)
      || left.caseId.localeCompare(right.caseId)).slice(0, 10);
    console.log([
      `bond-visibility: ${cases.length} drawings, ${measurements.length} bonds, ${breaks} rule breaks, ${near} near, ${ms.toFixed(0)} ms`,
      ...worst.map((item) => `  ${item.caseId} / ${item.bondId}: visible ${item.visiblePt.toFixed(2)} pt of ${item.fullPt.toFixed(1)}, required ${item.requiredPt.toFixed(2)}`)
    ].join("\n"));
    expect(changes, changes.length === 0 ? "" : [
      "Bond visibility baseline changed (old -> new):",
      ...changes.slice(0, 60),
      ...(changes.length > 60 ? [`... ${changes.length - 60} more changes`] : []),
      `Review the layout change, then renew with: ${UPDATE_COMMAND}`
    ].join("\n")).toEqual([]);
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  createSpectrumEnvelope, curveWidths, EXPORT_SPECTRUM_GEOMETRY, multipletLines, plotWidthOf, sampleStyledEnvelope,
  screenSpectrumGeometry, SpectrumDrawing, traceResolution, type SpectrumGeometry
} from "./LinkedFigureSpectrum";
import { nmrSpectrumGeometry } from "./nmrSpectrumGeometry";
import type { DisplaySpectrumPeak } from "./spectrumExport";

const MHZ = 300;
const VIEW = { min: -0.5, max: 5.5 };
const peak = (ppm: number, intensity: number, jHz: number, partnerCount: number): DisplaySpectrumPeak => ({
  key: `p${ppm}`, sourceId: `s${ppm}`, ppm, intensity, label: String(ppm), atomIndices: [], variant: "primary",
  couplings: [{ jHz, partnerCount }]
});
// 2-butanol-like: a sextet, a doublet and a triplet.
const PEAKS = [peak(3.64, 1, 6.5, 5), peak(1.15, 3, 6.3, 1), peak(0.95, 3, 7.4, 2)];

/** The drawing as it was: 680 units scaled to the window, a half width floor of half a unit and
 * sampling by the rule that took no account of the window. Written out here, apart from the code. */
function oldTrace() {
  const plot = 644;
  const ppmPerUnit = (VIEW.max - VIEW.min) / plot;
  const halfWidthPpm = Math.max(0.9 / MHZ, 0.5 * ppmPerUnit);
  const step = Math.max(0.25, Math.min(1, halfWidthPpm / ppmPerUnit / 3));
  return { halfWidthPpm, stepPpm: step * ppmPerUnit };
}

function sampleTrace(geometry: SpectrumGeometry, halfWidthPpm: number, step: number) {
  const lines = PEAKS.flatMap((p) => multipletLines(p, MHZ).map((line) => ({
    ppm: line.ppm, amp: p.intensity * line.rel, peakId: p.sourceId, style: "trusted" as const
  })));
  return sampleStyledEnvelope(lines, VIEW, true, halfWidthPpm, step, createSpectrumEnvelope(lines, halfWidthPpm), geometry);
}

interface Detail { maxima: number; deepestValley: number; shallowestValley: number }

/** Maxima of one multiplet's region of the trace and how deep, relative to the lower of the two maxima
 * beside it, each valley between them goes. */
function detail(sample: { xs: number[]; totals: number[] }, geometry: SpectrumGeometry, fromPpm: number, toPpm: number): Detail {
  const left = geometry.margin.left;
  const plot = plotWidthOf(geometry);
  const ppmAt = (x: number) => VIEW.min + (1 - (x - left) / plot) * (VIEW.max - VIEW.min);
  const heights = sample.xs.flatMap((x, i) => ppmAt(x) >= fromPpm && ppmAt(x) <= toPpm ? [sample.totals[i]] : []);
  const extremes: { kind: "max" | "min"; value: number }[] = [];
  for (let i = 1; i < heights.length - 1; i += 1) {
    if (heights[i] > heights[i - 1] && heights[i] >= heights[i + 1]) extremes.push({ kind: "max", value: heights[i] });
    else if (heights[i] < heights[i - 1] && heights[i] <= heights[i + 1]) extremes.push({ kind: "min", value: heights[i] });
  }
  const depths: number[] = [];
  extremes.forEach((extreme, index) => {
    if (extreme.kind !== "min") return;
    const before = extremes[index - 1], after = extremes[index + 1];
    if (before?.kind !== "max" || after?.kind !== "max") return;
    depths.push(1 - extreme.value / Math.min(before.value, after.value));
  });
  return {
    maxima: extremes.filter((e) => e.kind === "max").length,
    deepestValley: Math.max(0, ...depths), shallowestValley: depths.length ? Math.min(...depths) : 0
  };
}

// Each multiplet's own stretch of the axis; the doublet and the triplet, 0.2 ppm apart, do not overlap.
const WINDOWS = [[3.35, 3.95], [1.05, 1.25], [0.85, 1.05]] as const;

describe("trace detail at a narrow window", () => {
  const old = oldTrace();
  const oldGeometry = EXPORT_SPECTRUM_GEOMETRY;
  const oldSample = sampleTrace(oldGeometry, old.halfWidthPpm, old.stepPpm / ((VIEW.max - VIEW.min) / plotWidthOf(oldGeometry)));

  it("draws multiplets with as many maxima and valleys as deep as the old drawing, at 380 px and narrower and wider", () => {
    for (const width of [200, 260, 380, 500, 680, 1000, 1600]) {
      const geometry = screenSpectrumGeometry(width);
      const { halfWidthPpm, sampleStep } = traceResolution(plotWidthOf(geometry), VIEW.max - VIEW.min, MHZ);
      const sample = sampleTrace(geometry, halfWidthPpm, sampleStep);
      for (const [from, to] of WINDOWS) {
        const before = detail(oldSample, oldGeometry, from, to);
        const now = detail(sample, geometry, from, to);
        expect(before.maxima).toBeGreaterThanOrEqual(2);
        expect(now.maxima, `${width}px ${from}-${to}`).toBeGreaterThanOrEqual(before.maxima);
        // A hair of tolerance for the two grids landing on different samples of the same curve.
        expect(now.shallowestValley, `${width}px ${from}-${to}`).toBeGreaterThanOrEqual(before.shallowestValley - 0.01);
        expect(now.deepestValley, `${width}px ${from}-${to}`).toBeGreaterThanOrEqual(before.deepestValley - 0.01);
      }
    }
  });

  it("separates the six lines of the sextet at 380 px", () => {
    const geometry = screenSpectrumGeometry(380);
    const { halfWidthPpm, sampleStep } = traceResolution(plotWidthOf(geometry), VIEW.max - VIEW.min, MHZ);
    const found = detail(sampleTrace(geometry, halfWidthPpm, sampleStep), geometry, 3.35, 3.95);
    expect(found.maxima).toBe(6);
    expect(found.shallowestValley).toBeGreaterThan(0.3);
  });

  it("holds the least peak width and sampling to the old drawing in ppm, however narrow the window", () => {
    for (const width of [160, 260, 380, 500, 644 + 36]) {
      const plot = width - 36;
      const { halfWidthPpm, sampleStep } = traceResolution(plot, VIEW.max - VIEW.min, MHZ);
      expect(halfWidthPpm).toBeLessThanOrEqual(old.halfWidthPpm * (1 + 1e-9));
      expect(sampleStep * (VIEW.max - VIEW.min) / plot).toBeLessThanOrEqual(old.stepPpm * (1 + 1e-9));
    }
  });

  it("is what it was in the export, and no coarser than it was in a wider window", () => {
    const exported = traceResolution(plotWidthOf(EXPORT_SPECTRUM_GEOMETRY), VIEW.max - VIEW.min, MHZ);
    expect(exported.halfWidthPpm).toBeCloseTo(old.halfWidthPpm, 12);
    expect(exported.sampleStep).toBeCloseTo(0.25, 12);
    for (const plot of [800, 1200, 2000]) {
      const wide = traceResolution(plot, VIEW.max - VIEW.min, MHZ);
      // The floor of half a pixel, as the screen drew it, finer than the old drawing scaled up; the
      // physical line width of 0.9 Hz is the larger of the two at this field.
      expect(wide.halfWidthPpm).toBeCloseTo(Math.max(0.9 / MHZ, 0.5 * (VIEW.max - VIEW.min) / plot), 12);
      expect(wide.sampleStep).toBeCloseTo(Math.max(0.25, Math.min(1, wide.halfWidthPpm / ((VIEW.max - VIEW.min) / plot) / 3)), 12);
    }
    // A nucleus with no known frequency still gets the floor alone.
    expect(traceResolution(344, 12, undefined).halfWidthPpm).toBeCloseTo(0.5 * 12 / 644, 12);
  });
});

describe("the line of the trace", () => {
  it("thins with a narrow window, to a limit, and is never heavier than before", () => {
    expect(curveWidths(680)).toEqual({ normal: 1.25, active: 1.75 });
    expect(curveWidths(1400)).toEqual({ normal: 1.25, active: 1.75 });
    // What the scaled drawing came to on the screen, down to the lower limit.
    expect(curveWidths(560).normal).toBeCloseTo(1.25 * 560 / 680, 6);
    expect(curveWidths(560).active).toBeCloseTo(1.75 * 560 / 680, 6);
    expect(curveWidths(380).normal).toBe(0.75);
    expect(curveWidths(160).normal).toBe(0.75);
    expect(curveWidths(160).active).toBeGreaterThanOrEqual(0.75);
    expect(curveWidths(160).active).toBeGreaterThan(curveWidths(160).normal);
  });

  const props = {
    nucleus: "1H", peaks: PEAKS, view: VIEW, reversed: true, observeMHz: MHZ, alternativeSuffix: " alt",
    note: "note", activePeakIds: new Set<string>()
  };

  it("is set on the figure in the window and not on the export, whose markup stays as it was", () => {
    const screen = renderToStaticMarkup(createElement(SpectrumDrawing, { ...props, geometry: screenSpectrumGeometry(380) }));
    expect(screen.slice(0, screen.indexOf(">"))).not.toContain("style=");
    expect([...screen.matchAll(/class="lf-curve" [^>]*stroke-width="([\d.]+)"/g)].map((m) => m[1])).toEqual(["0.75"]);
    const hovered = renderToStaticMarkup(createElement(SpectrumDrawing, {
      ...props, activePeakIds: new Set(["s3.64"]), geometry: screenSpectrumGeometry(380)
    }));
    expect(hovered).toMatch(/class="lf-curve is-active" [^>]*stroke-width="1.05"/);
    const exported = renderToStaticMarkup(createElement(SpectrumDrawing, { ...props, geometry: EXPORT_SPECTRUM_GEOMETRY }));
    expect(exported).toMatch(/<path class="lf-curve" d="[^"]*"><\/path>/);
    expect(exported).not.toMatch(/<path class="lf-curve[^>]*stroke-width/);
  });

  it("keeps the hit areas of the peaks as wide as before", () => {
    const screen = renderToStaticMarkup(createElement(SpectrumDrawing, { ...props, geometry: screenSpectrumGeometry(380) }));
    const widths = [...screen.matchAll(/class="lf-hit"[^>]*width="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(widths).toHaveLength(3);
    for (const width of widths) expect(width).toBeGreaterThanOrEqual(12);
  });
});

describe("the samples of the NMR look", () => {
  const view = { min: 0, max: 10 };
  const lines = [2.0137, 5.5551, 5.5551, 9.9999, 12].map((ppm) => ({ ppm, amp: 1, peakId: "p", style: "trusted" as const }));
  const sample = (geometry: SpectrumGeometry, range = view) =>
    sampleStyledEnvelope(lines, range, true, 0.01, 0.25, createSpectrumEnvelope(lines, 0.01), geometry);
  const look = nmrSpectrumGeometry(524);
  // The same page without the look: what the even steps alone give.
  const steps: SpectrumGeometry = { ...look, nmr: undefined };
  const xOf = (ppm: number) => 12 + (1 - ppm / 10) * 500;

  it("include the exact place of every line inside the view, in order and each once", () => {
    const { xs, totals } = sample(look);
    const envelope = createSpectrumEnvelope(lines, 0.01);
    for (const ppm of [2.0137, 5.5551, 9.9999]) {
      const at = xs.indexOf(xOf(ppm));
      expect(at, String(ppm)).toBeGreaterThanOrEqual(0);
      expect(totals[at]).toBe(envelope(ppm).total);
    }
    expect(xs.every((x, index) => index === 0 || x > xs[index - 1]!)).toBe(true);
    expect(xs).toHaveLength(sample(steps).xs.length + 3);
  });

  it("are the even steps alone where no line is in the view", () => {
    for (const range of [{ min: 6, max: 7 }, { min: 3, max: 3 }]) expect(sample(look, range)).toEqual(sample(steps, range));
  });
});

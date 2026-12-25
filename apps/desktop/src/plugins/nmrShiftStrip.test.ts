import { describe, expect, it } from "vitest";
import { estimateAnnotationTextWidth } from "@chemdraft/layout-engine";

import { layoutShiftStrip, omissionOrder, type StripGeometry, type StripLabelRequest } from "./nmrShiftStrip";
import { stripProblems } from "./nmrStripChecks";

const SIZE = 15.5;
const geometry = (width: number, maxHeight = 480): StripGeometry => ({
  left: 10, right: width - 10, labelWidth: SIZE * 1.2, pitch: 22, topPad: 6, maxHeight
});
function requests(ppms: readonly number[], width: number, range: [number, number], flags: readonly boolean[] = []): StripLabelRequest[] {
  const [lo, hi] = range;
  return ppms.map((ppm, index) => {
    const text = flags[index] ? `${ppm.toFixed(2)} est.` : ppm.toFixed(2);
    return { key: `p${index}`, x: 10 + (1 - (ppm - lo) / (hi - lo)) * (width - 20), text, length: estimateAnnotationTextWidth(text, SIZE) + 2, estimated: flags[index] === true };
  });
}
const peaksOf = (labels: readonly StripLabelRequest[]) => new Map(labels.map((label) => [label.key, label.x]));
function seeded(seed: number): () => number {
  let state = seed;
  return () => { state = (state * 1664525 + 1013904223) % 4294967296; return state / 4294967296; };
}

describe("the strip of shift labels", () => {
  it("keeps a lone label above its peak with a straight line", () => {
    const labels = requests([-5.38], 300, [-60, 20]);
    const layout = layoutShiftStrip(labels, geometry(300));
    expect(layout.omitted).toEqual([]);
    expect(layout.rows).toBe(1);
    expect(layout.placed[0]!.x).toBeCloseTo(labels[0]!.x, 1);
    expect(stripProblems(layout.placed, peaksOf(labels), geometry(300), layout.height)).toEqual([]);
  });

  for (const width of [300, 380, 700, 1200]) {
    it(`labels twenty quinine shifts at ${width} px, in one row where they fit`, () => {
      const ppms = [55.60, 158.37, 121.82, 131.36, 145.50, 126.50, 149.40, 117.45, 145.96, 71.78, 65.29, 28.38, 27.15, 43.76, 54.28, 48.86, 24.37, 140.50, 115.07, 103.58];
      const labels = requests(ppms, width, [0, 220]);
      const layout = layoutShiftStrip(labels, geometry(width));
      expect(layout.omitted).toEqual([]);
      expect(layout.placed).toHaveLength(20);
      expect(stripProblems(layout.placed, peaksOf(labels), geometry(width), layout.height)).toEqual([]);
    });

    it(`labels sixty 13C peaks between 10 and 60 ppm at ${width} px, none missing`, () => {
      const random = seeded(7);
      const ppms = Array.from({ length: 60 }, () => 10 + random() * 50);
      const labels = requests(ppms, width, [0, 70]);
      const layout = layoutShiftStrip(labels, geometry(width, 680));
      expect(layout.omitted).toEqual([]);
      expect(layout.placed).toHaveLength(60);
      expect(stripProblems(layout.placed, peaksOf(labels), geometry(width, 680), layout.height)).toEqual([]);
    });

    it(`labels ten peaks within 0.5 ppm at ${width} px`, () => {
      const ppms = Array.from({ length: 10 }, (_, index) => 7.2 + index * 0.05);
      const labels = requests(ppms, width, [0, 12]);
      const layout = layoutShiftStrip(labels, geometry(width));
      expect(layout.omitted).toEqual([]);
      expect(stripProblems(layout.placed, peaksOf(labels), geometry(width), layout.height)).toEqual([]);
    });

    it(`labels forty peaks within 20 ppm of 13C at ${width} px`, () => {
      const random = seeded(11);
      const ppms = Array.from({ length: 40 }, () => 14 + random() * 28);
      const labels = requests(ppms, width, [0, 220]);
      const layout = layoutShiftStrip(labels, geometry(width, 680));
      expect(layout.omitted).toEqual([]);
      expect(stripProblems(layout.placed, peaksOf(labels), geometry(width, 680), layout.height)).toEqual([]);
    });
  }

  it("counts the height limit from the sixty-first label on", () => {
    const even = (count: number) => requests(Array.from({ length: count }, (_, index) => 10 + index * 50 / (count - 1)), 262, [0, 70]);
    const low = geometry(262, 300);
    expect(layoutShiftStrip(even(60), low).omitted).toEqual([]);
    expect(layoutShiftStrip(even(60), low).height).toBeGreaterThan(300);
    const more = layoutShiftStrip(even(61), low);
    expect(more.omitted.length).toBeGreaterThan(0);
    expect(more.height).toBeLessThanOrEqual(300);
  });

  it("leaves labels out by the rule when a hundred peaks cannot fit the tallest strip", () => {
    const random = seeded(3);
    const ppms = Array.from({ length: 100 }, () => 10 + random() * 50);
    const flags = ppms.map((_, index) => index % 9 === 0);
    const labels = requests(ppms, 300, [0, 70], flags);
    const layout = layoutShiftStrip(labels, geometry(300, 480));
    expect(layout.omitted.length).toBeGreaterThan(0);
    expect(layout.placed.length + layout.omitted.length).toBe(100);
    // An estimate is never left out while a predicted value keeps its label.
    const estimated = new Set(labels.filter((label) => label.estimated).map((label) => label.key));
    const lostEstimate = layout.omitted.some((key) => estimated.has(key));
    const keptPredicted = layout.placed.some((label) => !estimated.has(label.key));
    expect(lostEstimate && keptPredicted).toBe(false);
    expect(layout.height).toBeLessThanOrEqual(480);
    expect(stripProblems(layout.placed, peaksOf(labels), geometry(300, 480), layout.height)).toEqual([]);
  });

  it("is quick for a hundred peaks", () => {
    const random = seeded(5);
    const ppms = Array.from({ length: 100 }, () => 10 + random() * 150);
    const labels = requests(ppms, 380, [0, 220]);
    const start = performance.now();
    layoutShiftStrip(labels, geometry(380, 480));
    expect(performance.now() - start).toBeLessThan(120);
  });

  it("leaves out repeated text first, then the nearest label, and an estimate only after every predicted value", () => {
    const make = (key: string, x: number, text: string, estimated = false): StripLabelRequest => ({ key, x, text, length: 30, estimated });
    const order = omissionOrder([
      make("a", 10, "1.00"), make("b", 40, "2.00"), make("c", 42, "5.00", true), make("d", 100, "2.00"), make("e", 130, "3.00")
    ]);
    // The two "2.00" labels repeat each other, so one of them goes first.
    expect(["b", "d"]).toContain(order[0]);
    // The estimate is last.
    expect(order[order.length - 1]).toBe("c");
  });
});

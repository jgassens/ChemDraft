// @vitest-environment jsdom

import { estimateAnnotationTextWidth, measureTextRun } from "@chemdraft/layout-engine";
import { describe, expect, it } from "vitest";

import { createSpectrumEnvelope, drawNmrSpectrumAtExportSize, drawSpectrumForExport, multipletLines, traceResolution } from "../LinkedFigureSpectrum";
import { NMR_MOST_STRIP_HEIGHT_PX, NMR_STRIP_LABEL_SIZE_PX, NMR_TEXT_SIZE_PX } from "../nmrLook";
import type { PlacedStripLabel } from "../nmrShiftStrip";
import { NMR_EXPORT_SPECTRUM_GEOMETRY, nmrSpectrumGeometry } from "../nmrSpectrumGeometry";
import { estimateListLines, ESTIMATE_LINE_MEASURE_SHARE, ESTIMATE_LINE_PITCH, highestCurveBetween, MOST_ESTIMATE_LINES, rulerMarks } from "../nmrSpectrumPlan";
import { stripProblems } from "../nmrStripChecks";
import { spectrumPeaksForMode } from "../spectrumExport";

interface Peak { id: string; ppm: number; label: string; estimated?: boolean; intensity?: number; alternativePpm?: number; couplings?: { jHz: number; partnerCount: number }[] }

/** The width of the spectrum in a window: less the frame, the box's border and its padding, and the scroll bar's place. */
const plotWidths = { "300 px": 262, "300 px with a scroll bar": 245, "380 px": 342, "1200 px": 766 };

function draw(peaks: readonly Peak[], view: { min: number; max: number }, width: number, nucleus = "13C", mode: "primary" | "both" = "primary") {
  const svg = drawSpectrumForExport({
    nucleus, peaks: spectrumPeaksForMode(peaks.map((peak) => ({ intensity: 1, atomIndices: [0], ...peak })), mode), view, reversed: true,
    observeMHz: nucleus === "1H" ? 300 : 75.43, alternativeSuffix: mode === "both" ? "ₕ" : "", note: "", activePeakIds: new Set()
  }, nmrSpectrumGeometry(width));
  // The axis runs over the drawing less 12 px at each side, high ppm at the left.
  const placeOf = (ppm: number) => 12 + (view.max - ppm) / (view.max - view.min) * (width - 24);
  const places = new Map(peaks.map((peak) => [peak.id, placeOf(peak.ppm)]));
  const placed = [...svg.querySelectorAll("g.lf-peak")].flatMap((group): PlacedStripLabel[] => {
    const text = group.querySelector(".nmr-strip-label"), line = group.querySelector(".nmr-leader");
    if (!text || !line) return [];
    const number = (name: string) => Number(text.getAttribute(`data-strip-${name}`));
    const leader = line.getAttribute("points")!.split(" ").map((pair) => { const [x, y] = pair.split(",").map(Number); return { x: x!, y: y! }; });
    return [{ key: group.getAttribute("data-peak-id")!, x: number("x"), bottom: number("bottom"), length: number("length"), row: number("row"), leader, endX: leader.at(-1)!.x }];
  });
  const height = Number(svg.getAttribute("height"));
  const problems = stripProblems(placed, places, {
    left: 12, right: width - 12, labelWidth: NMR_STRIP_LABEL_SIZE_PX * 1.2, pitch: 22, topPad: 6, maxHeight: NMR_MOST_STRIP_HEIGHT_PX
  }, height);
  const curve = [...svg.querySelectorAll("path.lf-curve")].flatMap((path) => [...path.getAttribute("d")!.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((match) => ({ x: Number(match[1]), y: Number(match[2]) })));
  return { svg, placed, places, problems, curve };
}
/** Height of the true curve at a shift, on the drawing `draw` made: the envelope of its single lines, scaled so that
 * the top of the tallest one stands where the drawing has it. */
function curveYAt(drawn: ReturnType<typeof draw>, peaks: readonly Peak[], view: { min: number; max: number }, width: number) {
  const { halfWidthPpm } = traceResolution(width - 24, view.max - view.min, 75.43);
  const envelope = createSpectrumEnvelope(peaks.map((peak) => ({ ppm: peak.ppm, amp: peak.intensity ?? 1, peakId: peak.id, style: "trusted" as const })), halfWidthPpm);
  const baseY = Number(drawn.svg.querySelector(".lf-axis")!.getAttribute("y1"));
  const tallest = Math.max(...peaks.map((peak) => envelope(peak.ppm).total));
  const scale = (baseY - Math.min(...drawn.curve.map((point) => point.y))) / tallest;
  return (ppm: number) => baseY - envelope(ppm).total * scale;
}
const carbons = (ppms: readonly number[], estimated = false): Peak[] =>
  ppms.map((ppm, index) => ({ id: `c${index}`, ppm, label: `${ppm.toFixed(2)}${estimated ? " est." : ""}`, estimated }));

describe("the line of a shift label", () => {
  it.each(Object.entries(plotWidths))("ends at its own peak, just above the curve there, for peaks closer than the lines: a window of %s", (_, width) => {
    // Ten peaks a fifth of a pixel apart.
    const view = { min: 0, max: 100 };
    const step = 0.2 * 100 / (width - 24);
    const peaks = carbons(Array.from({ length: 10 }, (_, index) => 50 + index * step));
    const drawn = draw(peaks, view, width);
    const { placed, places, problems } = drawn;
    const curveY = curveYAt(drawn, peaks, view, width);
    expect(placed).toHaveLength(10);
    expect(problems).toEqual([]);
    for (const label of placed) {
      const end = label.leader.at(-1)!;
      expect(Math.abs(end.x - places.get(label.key)!)).toBeLessThan(0.11);
      const gap = curveY(peaks.find((peak) => peak.id === label.key)!.ppm) - end.y;
      expect(gap).toBeGreaterThan(2);
      expect(gap).toBeLessThan(3);
    }
  });

  it("comes down to a weak peak beside a strong one", () => {
    const view = { min: 0, max: 70 };
    const peaks: Peak[] = [{ id: "weak", ppm: 50, label: "50.00", intensity: 1 }, { id: "strong", ppm: 50.5, label: "50.50", intensity: 10 }];
    const drawn = draw(peaks, view, 262);
    const curveY = curveYAt(drawn, peaks, view, 262);
    for (const peak of peaks) {
      const end = drawn.placed.find((label) => label.key === peak.id)!.leader.at(-1)!;
      expect(curveY(peak.ppm) - end.y, peak.id).toBeGreaterThan(2);
      expect(curveY(peak.ppm) - end.y, peak.id).toBeLessThan(3);
    }
  });
});

describe("the line of a shift label above a multiplet", () => {
  const WIDTH = 342;
  const PLOT = WIDTH - 24;
  const MHZ = 300;
  /** Where the curve is at `x`, between the points the drawing has. */
  const curveAt = (curve: { x: number; y: number }[], x: number): number => {
    const after = curve.findIndex((point) => point.x >= x);
    if (after <= 0) return curve[Math.max(after, 0)]!.y;
    const before = curve[after - 1]!;
    const next = curve[after]!;
    return next.x === before.x ? next.y : before.y + (next.y - before.y) * (x - before.x) / (next.x - before.x);
  };
  /** The highest the curve gets from `from` to `to`, as a y (the least one). */
  const topWithin = (curve: { x: number; y: number }[], from: number, to: number): number =>
    Math.min(curveAt(curve, from), curveAt(curve, to), ...curve.filter((point) => point.x >= from && point.x <= to).map((point) => point.y));
  const multiplet = (id: string, ppm: number, couplings: Peak["couplings"], intensity = 1): Peak => ({ id, ppm, label: ppm.toFixed(2), intensity, couplings });
  /** Draws 1H peaks in a view and says, for each, where its line ends and how high the curve gets in its own width. */
  function ends(peaks: readonly Peak[], view: { min: number; max: number }) {
    const drawn = draw(peaks, view, WIDTH, "1H");
    const xOf = (ppm: number) => 12 + (view.max - ppm) / (view.max - view.min) * PLOT;
    return peaks.map((peak) => {
      const xs = multipletLines(peak, MHZ).map((line) => xOf(line.ppm));
      const from = Math.min(xOf(peak.ppm), ...xs), to = Math.max(xOf(peak.ppm), ...xs);
      const end = drawn.placed.find((label) => label.key === peak.id)!.leader.at(-1)!;
      const lowestEnd = drawn.placed.find((label) => label.key === peak.id)!.leader;
      return { id: peak.id, end, lowestEnd, from, to, top: topWithin(drawn.curve, from, to), curveAtCenter: curveAt(drawn.curve, xOf(peak.ppm)), center: xOf(peak.ppm), drawn };
    });
  }
  const view = { min: 1, max: 1.6 };

  it.each([
    ["doublet", [{ jHz: 7, partnerCount: 1 }]], ["triplet", [{ jHz: 7, partnerCount: 2 }]], ["quartet", [{ jHz: 7, partnerCount: 3 }]]
  ])("ends a little above the highest line of a %s, and crosses no part of the curve in the signal's width", (_, couplings) => {
    const [result] = ends([multiplet("m", 1.3, couplings)], view);
    const { end, top, from, to, center } = result!;
    expect(to - from).toBeGreaterThan(8);
    expect(Math.abs(end.x - center)).toBeLessThan(0.11);
    expect(top - end.y).toBeGreaterThan(2);
    expect(top - end.y).toBeLessThan(3);
    // Whatever the drawing has between the two outermost lines lies under the line's end.
    expect(result!.drawn.curve.filter((point) => point.x >= from && point.x <= to).every((point) => point.y > end.y)).toBe(true);
  });

  it("ends a doublet above its lines, where today it would end in the valley between them", () => {
    const [result] = ends([multiplet("d", 1.3, [{ jHz: 7, partnerCount: 1 }])], view);
    // At its own center a doublet's curve is lower than at its lines, so the old end was lower than this one.
    expect(result!.curveAtCenter - result!.top).toBeGreaterThan(3);
    expect(result!.end.y).toBeLessThan(result!.curveAtCenter - 5);
  });

  it("leaves the end of a singlet where it was: just above the curve at its own x", () => {
    const [result] = ends([multiplet("s", 1.3, undefined)], view);
    expect(result!.curveAtCenter - result!.end.y).toBeGreaterThan(2);
    expect(result!.curveAtCenter - result!.end.y).toBeLessThan(3);
    expect(result!.from).toBe(result!.to);
  });

  it("gives a weak singlet beside a strong peak its own end when the strong one is outside its width", () => {
    const peaks = [multiplet("weak", 1.3, undefined, 1), multiplet("strong", 1.36, [{ jHz: 7, partnerCount: 1 }], 10)];
    const [weak, strong] = ends(peaks, view);
    // High shifts are at the left, so the strong one is to the left of the weak one.
    expect(strong!.to).toBeLessThan(weak!.from);
    expect(weak!.curveAtCenter - weak!.end.y).toBeGreaterThan(2);
    expect(weak!.curveAtCenter - weak!.end.y).toBeLessThan(3);
    expect(strong!.top - strong!.end.y).toBeGreaterThan(2);
    expect(strong!.top - strong!.end.y).toBeLessThan(3);
    expect(strong!.end.y).toBeLessThan(weak!.end.y);
  });

  it("takes the summed curve for two multiplets that overlap", () => {
    const peaks = [multiplet("a", 1.3, [{ jHz: 7, partnerCount: 3 }]), multiplet("b", 1.312, [{ jHz: 7, partnerCount: 2 }], 2)];
    const results = ends(peaks, view);
    expect(results[0]!.to).toBeGreaterThan(results[1]!.from);
    for (const result of results) {
      expect(result.top - result.end.y, result.id).toBeGreaterThan(2);
      expect(result.top - result.end.y, result.id).toBeLessThan(3);
      expect(result.drawn.curve.filter((point) => point.x >= result.from && point.x <= result.to).every((point) => point.y > result.end.y)).toBe(true);
    }
  });

  it("uses the part of a multiplet that is inside a zoomed view", () => {
    // The view's high edge, at the left, is 1.31 and cuts the quartet: its lines are at 1.269, 1.292, 1.316 and 1.339.
    const peaks = [multiplet("q", 1.304, [{ jHz: 7, partnerCount: 3 }])];
    const [result] = ends(peaks, { min: 1.1, max: 1.31 });
    const { end, from, to, center, drawn } = result!;
    expect(from).toBeLessThan(12);
    expect(to).toBeLessThan(12 + PLOT);
    expect(Number.isFinite(end.y)).toBe(true);
    expect(Math.abs(end.x - center)).toBeLessThan(0.11);
    // What counts is the part inside the plot: the end is a little above its highest point and above all of it.
    const top = topWithin(drawn.curve, 12, to);
    expect(top - end.y).toBeGreaterThan(2);
    expect(top - end.y).toBeLessThan(3);
    expect(drawn.curve.filter((point) => point.x <= to).every((point) => point.y > end.y)).toBe(true);
  });
});

describe("the line of a shift label against the drawn curve and the plot's edge", () => {
  const pointsOf = (svg: Element) => [...svg.querySelectorAll("path.lf-curve")].flatMap((path) => [...path.getAttribute("d")!.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((match) => ({ x: Number(match[1]), y: Number(match[2]) })));
  const yAt = (curve: { x: number; y: number }[], x: number): number => {
    const after = curve.findIndex((point) => point.x >= x);
    if (after <= 0) return curve[Math.max(after, 0)]!.y;
    const before = curve[after - 1]!, next = curve[after]!;
    return next.x === before.x ? next.y : before.y + (next.y - before.y) * (x - before.x) / (next.x - before.x);
  };
  /** How far above the curve a line ends (the plan's LEADER_END_GAP, which it does not export). */
  const LEADER_END_GAP = 2.5;
  function drawIt(peaks: Peak[], view: { min: number; max: number }, width: number | "export", mhz: number, reversed: boolean) {
    const geometry = width === "export" ? NMR_EXPORT_SPECTRUM_GEOMETRY : nmrSpectrumGeometry(width);
    const left = geometry.margin.left, right = geometry.width - geometry.margin.right;
    const plot = right - left;
    const props = {
      nucleus: "1H", peaks: spectrumPeaksForMode(peaks.map((peak) => ({ intensity: 1, atomIndices: [0], ...peak })), "primary"), view, reversed,
      observeMHz: mhz, alternativeSuffix: "", note: "", activePeakIds: new Set<string>()
    };
    const svg = width === "export" ? drawNmrSpectrumAtExportSize(props) : drawSpectrumForExport(props, geometry);
    const xOf = (ppm: number) => left + (reversed ? view.max - ppm : ppm - view.min) / (view.max - view.min) * plot;
    const curve = pointsOf(svg);
    const end = (id: string) => {
      const line = svg.querySelector(`g.lf-peak[data-peak-id="${id}"] .nmr-leader`)!;
      return line.getAttribute("points")!.split(" ").map((pair) => { const [x, y] = pair.split(",").map(Number); return { x: x!, y: y! }; }).at(-1)!;
    };
    const topWithin = (from: number, to: number) => Math.min(yAt(curve, from), yAt(curve, to), ...curve.filter((point) => point.x >= from && point.x <= to).map((point) => point.y));
    const span = (peak: Peak) => {
      const xs = [xOf(peak.ppm), ...multipletLines(peak, mhz).map((line) => xOf(line.ppm))];
      return { from: Math.min(...xs), to: Math.max(...xs) };
    };
    return { end, topWithin, span, xOf, left, right };
  }

  it.each([true, false])("is not lifted by a peak just out of view (high shifts at the left: %s)", (reversed) => {
    const view = { min: 1, max: 6 };
    // The doublet is at the edge that the strong peak lies just beyond; the other case mirrors it.
    const doublet: Peak = { id: "d", ppm: reversed ? 1.008 : 5.992, label: "x", intensity: 1, couplings: [{ jHz: 7, partnerCount: 1 }] };
    const hidden: Peak = { id: "h", ppm: reversed ? 0.998 : 6.002, label: "y", intensity: 3 };
    const drawn = drawIt([doublet, hidden], view, "export", 300, reversed);
    const { from, to } = drawn.span(doublet);
    // The doublet reaches past the plot's edge, so only the part inside counts.
    expect(from < drawn.left || to > drawn.right).toBe(true);
    const inside = drawn.topWithin(Math.max(from, drawn.left), Math.min(to, drawn.right));
    const gap = inside - drawn.end("d").y;
    // The line ends its gap above the highest drawn point inside the plot, give or take the rounding.
    expect(gap).toBeGreaterThanOrEqual(LEADER_END_GAP - 0.1);
    expect(gap).toBeLessThanOrEqual(LEADER_END_GAP + 0.2);
  });

  it("stays out of the curve on the steep side of a much stronger neighbor, by the numbers written", () => {
    const view = { min: 0, max: 10 };
    const weak: Peak = { id: "w", ppm: 3.3977, label: "3.40", intensity: 1, couplings: [{ jHz: 2.4, partnerCount: 1 }] };
    const strong: Peak = { id: "s", ppm: 3.4055, label: "3.41", intensity: 6 };
    const drawn = drawIt([weak, strong], view, 342, 600, false);
    const { from, to } = drawn.span(weak);
    const end = drawn.end("w");
    // The search reaches a little past the signal's width, so the line may stand higher; it never ends lower than the gap.
    const gap = drawn.topWithin(from, to) - end.y;
    expect(gap).toBeGreaterThanOrEqual(LEADER_END_GAP - 0.1);
  });
});

describe("the highest curve within a width", () => {
  const xs = [0, 1, 2, 3, 4, 5, 6];
  const totals = [0, 2, 1, 5, 1, 3, 0];
  it("takes the samples inside the range and the curve at both ends", () => {
    expect(highestCurveBetween(xs, totals, 1.5, 2.5)).toBe(3);
    expect(highestCurveBetween(xs, totals, 2.5, 3.5)).toBe(5);
    expect(highestCurveBetween(xs, totals, 3.2, 3.8)).toBeCloseTo(5 - 4 * 0.2, 10);
    expect(highestCurveBetween(xs, totals, 3.8, 3.2)).toBeCloseTo(5 - 4 * 0.2, 10);
  });
  it("is the height at the point for a range with no width", () => {
    expect(highestCurveBetween(xs, totals, 3, 3)).toBe(5);
    expect(highestCurveBetween(xs, totals, 2.5, 2.5)).toBe(3);
  });
  it("takes only the part inside the curve, and the height at its start for a range outside it", () => {
    expect(highestCurveBetween(xs, totals, -5, 1.2)).toBeCloseTo(2, 10);
    expect(highestCurveBetween(xs, totals, 4.5, 20)).toBeCloseTo(3, 10);
    expect(highestCurveBetween(xs, totals, 8, 9)).toBe(0);
    expect(highestCurveBetween([], [], 1, 2)).toBe(0);
  });
  it("finds the range without walking the whole curve", () => {
    const long = Array.from({ length: 100000 }, (_, index) => index);
    let reads = 0;
    const counted = new Proxy(long, { get: (target, key) => { if (typeof key === "string" && /^\d+$/.test(key)) reads += 1; return Reflect.get(target, key); } });
    expect(highestCurveBetween(counted, long, 50000.5, 50003.5)).toBeCloseTo(50003.5, 10);
    expect(reads).toBeLessThan(200);
  });
});

describe("peaks of equal count", () => {
  it.each([262, 700, 1300, 1900])("are drawn equally high, at %s px", (width) => {
    const view = { min: 0, max: 180 };
    // Shifts that fall anywhere between the even steps of the trace, far enough apart not to add to each other.
    const peaks = carbons([157.71, 147.52, 141.83, 131.44, 126.67, 121.19, 114.38, 101.41, 71.93, 60.07, 55.68, 43.21, 27.79, 21.46]);
    const { curve, places } = draw(peaks, view, width);
    const tops = peaks.map((peak) => Math.min(...curve.filter((point) => Math.abs(point.x - places.get(peak.id)!) <= 1.2).map((point) => point.y)));
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(width < 700 ? 1.2 : 0.3);
  });
});

describe("up to sixty peaks", () => {
  const even = Array.from({ length: 60 }, (_, index) => 10 + index * 50 / 59);
  const close = Array.from({ length: 60 }, (_, index) => 30 + index * 0.05);
  it.each(Object.entries(plotWidths).flatMap(([name, width]) => [
    { name, width, what: "even", ppms: even, estimated: false }, { name, width, what: "even, estimated", ppms: even, estimated: true },
    { name, width, what: "close", ppms: close, estimated: false }, { name, width, what: "close, estimated", ppms: close, estimated: true }
  ]))("all have their label: $what, a window of $name", ({ width, ppms, estimated }) => {
    const { svg, placed, problems } = draw(carbons(ppms, estimated), { min: 0, max: 70 }, width);
    expect(placed).toHaveLength(60);
    expect(problems).toEqual([]);
    expect(svg.querySelector(".nmr-omitted-note")).toBeNull();
  });

  it("is where the limit of the strip's height starts", () => {
    const more = draw(carbons(Array.from({ length: 61 }, (_, index) => 10 + index * 50 / 60)), { min: 0, max: 70 }, 262);
    expect(more.placed.length).toBeLessThan(61);
    expect(more.svg.querySelector(".nmr-omitted-note")!.textContent).toBe(`${61 - more.placed.length} peaks not labeled (0 estimated)`);
    expect(more.svg.querySelectorAll("g.lf-peak")).toHaveLength(61);
    expect(more.problems).toEqual([]);
  });
});

describe("a peak whose label is empty", () => {
  // The lines of an H–D multiplet as the plugin sends them: only the last one has the label.
  const lines = (estimated: boolean): Peak[] => ["", "", "3.30 (quint; H–D est.)"].map((label, index) => ({ id: `r-line-${index}`, ppm: 3.3, label, estimated }));
  it.each([false, true])("has no place in the strip, no line and no keyboard stop, but its peak is drawn (estimated: %s)", (estimated) => {
    const { svg, placed } = draw([...lines(estimated), { id: "other", ppm: 1.2, label: "1.20" }], { min: 0, max: 5 }, 342, "1H");
    expect(placed.map((label) => label.key).sort()).toEqual(["other", "r-line-2"]);
    expect(svg.querySelectorAll("g.lf-peak")).toHaveLength(4);
    expect(svg.querySelectorAll("g.lf-peak .lf-hit")).toHaveLength(4);
    expect([...svg.querySelectorAll('g.lf-peak[tabindex="0"]')].map((group) => group.getAttribute("data-peak-id")).sort()).toEqual(["other", "r-line-2"]);
    for (const group of svg.querySelectorAll("g.lf-peak:not([tabindex])")) expect(group.getAttribute("aria-label")).toBeNull();
    expect(svg.querySelector(".nmr-omitted-note")).toBeNull();
  });

  it.each([false, true])("gets none from its comparison value either (estimated: %s)", (estimated) => {
    const peaks = [...lines(estimated), { id: "other", ppm: 1.2, label: "1.20" }].map((peak) => ({ ...peak, alternativePpm: peak.ppm + 0.4 }));
    const { svg, placed } = draw(peaks, { min: 0, max: 5 }, 342, "1H", "both");
    const labeled = ["other", "other~alternative", "r-line-2", "r-line-2~alternative"];
    expect(placed.map((label) => label.key).sort()).toEqual(labeled);
    expect(svg.querySelectorAll("g.lf-peak")).toHaveLength(8);
    expect([...svg.querySelectorAll('g.lf-peak[tabindex="0"]')].map((group) => group.getAttribute("data-peak-id")).sort()).toEqual(labeled);
    expect(svg.querySelectorAll(".nmr-leader")).toHaveLength(4);
    for (const group of svg.querySelectorAll("g.lf-peak:not([tabindex])")) {
      expect(group.getAttribute("aria-label")).toBeNull();
      expect(group.textContent).toBe("");
    }
  });

  it("still prints the comparison value in the copied and exported figure", () => {
    const peaks = lines(false).map((peak) => ({ intensity: 1, atomIndices: [0], ...peak, alternativePpm: 3.7 }));
    const svg = drawSpectrumForExport({
      nucleus: "1H", peaks: spectrumPeaksForMode(peaks.slice(0, 1), "both"), view: { min: 0, max: 5 }, reversed: true,
      observeMHz: 300, alternativeSuffix: "ₕ", note: "", activePeakIds: new Set()
    });
    expect([...svg.querySelectorAll(".lf-peak-label")].map((label) => label.textContent)).toContain("3.70ₕ");
  });

  it("does not count towards the sixty that are always labeled", () => {
    const peaks = [...Array.from({ length: 30 }, (_, index) => ({ id: `e${index}`, ppm: 20 + index, label: "" })), ...carbons(Array.from({ length: 60 }, (_, index) => 10 + index * 50 / 59))];
    const { placed, svg } = draw(peaks, { min: 0, max: 70 }, 262);
    expect(placed).toHaveLength(60);
    expect(svg.querySelector(".nmr-omitted-note")).toBeNull();
  });
});

it("an estimate's range is the tooltip of its short label", () => {
  const { svg } = draw([{ id: "oh", ppm: 4.2, label: "est. 4.2 (1.8 to 10.4)", estimated: true }, { id: "b", ppm: 1, label: "1.00" }], { min: 0, max: 5 }, 342, "1H");
  expect(svg.querySelector('[data-peak-id="oh"] > title')!.textContent).toBe("est. 4.2 (1.8 to 10.4)");
  expect(svg.querySelector('[data-peak-id="oh"] .nmr-strip-label')!.textContent).toBe("4.2 est.");
  expect(svg.querySelector('[data-peak-id="b"] > title')).toBeNull();
});

describe("the picture names the estimates it leaves without a label", () => {
  const PLOT = 680 - 24;
  const width = (text: string) => estimateAnnotationTextWidth(text, NMR_TEXT_SIZE_PX);
  const list = (shifts: { ppm: number; marker?: string }[]) => estimateListLines(shifts, PLOT, width);
  const ppms = (count: number, from = 1, step = 0.07) => Array.from({ length: count }, (_, index) => ({ ppm: from + index * step }));

  it("names nothing when no estimate is left out", () => {
    expect(list([])).toEqual([]);
  });

  it("names a few on one line: two decimals, ascending, each value once", () => {
    expect(list([{ ppm: 1.31 }, { ppm: 1.2301 }, { ppm: 1.234 }, { ppm: 0.5 }])).toEqual(["Estimated, not labeled: 0.50, 1.23, 1.31 ppm"]);
    // A comparison value keeps its marker, and is a value of its own beside the primary one.
    expect(list([{ ppm: 2.5, marker: "ₕ" }, { ppm: 2.5 }, { ppm: 2.5, marker: "ₕ" }])).toEqual(["Estimated, not labeled: 2.50, 2.50ₕ ppm"]);
  });

  it("breaks a long list between values, none of its lines wider than the plot, and keeps every value", () => {
    const lines = list(ppms(60));
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.length).toBeLessThanOrEqual(MOST_ESTIMATE_LINES);
    for (const line of lines) expect(width(line), line).toBeLessThanOrEqual(PLOT);
    expect(lines[0]!.startsWith("Estimated, not labeled: ")).toBe(true);
    expect(lines.slice(1).every((line) => !line.includes("Estimated"))).toBe(true);
    expect(lines.slice(0, -1).every((line) => line.endsWith(","))).toBe(true);
    expect(lines.at(-1)!.endsWith(" ppm")).toBe(true);
    const named = lines.join(" ").replace("Estimated, not labeled: ", "").replace(/ ppm$/, "").split(", ").map((value) => value.replace(/,$/, ""));
    expect(named).toEqual(ppms(60).map(({ ppm }) => ppm.toFixed(2)));
  });

  it("stops at twelve lines and says how many values it left out", () => {
    for (const count of [400, 1000]) {
      const lines = list(ppms(count, 0, 0.011));
      expect(lines).toHaveLength(MOST_ESTIMATE_LINES);
      for (const line of lines) expect(width(line), line).toBeLessThanOrEqual(PLOT);
      const last = lines.at(-1)!;
      const left = Number(/and (\d+) more$/.exec(last)![1]);
      const shown = lines.join(" ").replace("Estimated, not labeled: ", "").match(/\d+\.\d\d(?=[,\s])/g)!.length;
      expect(shown + left).toBe(new Set(ppms(count, 0, 0.011).map(({ ppm }) => ppm.toFixed(2))).size);
    }
  });

  it("does not cut a list that fits in exactly twelve lines", () => {
    // Find a count whose list takes twelve lines and none more.
    let count = 20;
    while (list(ppms(count)).length < MOST_ESTIMATE_LINES) count += 1;
    const lines = list(ppms(count));
    expect(lines).toHaveLength(MOST_ESTIMATE_LINES);
    expect(lines.at(-1)).not.toContain("more");
  });

  // A measure that is not the planner's: 0.66 text sizes per digit, 0.34 per comma, period or space (a fifth wider than
  // Helvetica, as a system font can be) and 0.58 per letter.
  const wide = (text: string) => [...text].reduce((total, character) => total + (/[,. ]/.test(character) ? 0.34 : /\d/.test(character) ? 0.66 : 0.58), 0) * NMR_TEXT_SIZE_PX;

  it("breaks the lines so that a wider font still fits the 680 picture", () => {
    const shifts = Array.from({ length: 150 }, (_, index) => ({ ppm: 205.2 + index * 0.01 }));
    const share = PLOT * ESTIMATE_LINE_MEASURE_SHARE;
    const lines = estimateListLines(shifts, share, width);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(width(line), line).toBeLessThanOrEqual(share);
      expect(wide(line), line).toBeLessThanOrEqual(680);
    }
    // Broken at the plot's full width, the same list overflows the picture in the wider font.
    expect(Math.max(...estimateListLines(shifts, PLOT, width).map(wide))).toBeGreaterThan(680);
  });

  /** A crowd of estimates in one window of the export: they cannot all have a label in the strip. */
  const crowd = (count: number, mode: "primary" | "both" = "primary", offset = 0): Peak[] =>
    carbons(Array.from({ length: count }, (_, index) => 5 + ((index * 37) % 190) + index * 0.0137 + offset), true)
      .map((peak) => ({ ...peak, alternativePpm: mode === "both" ? peak.ppm + 0.05 : undefined }));
  const picture = (peaks: readonly Peak[], mode: "primary" | "both" = "primary", forPicture = true) => {
    const props = {
      nucleus: "13C", peaks: spectrumPeaksForMode(peaks.map((peak) => ({ intensity: 1, atomIndices: [0], ...peak })), mode), view: { min: 0, max: 200 }, reversed: true,
      observeMHz: 75.43, alternativeSuffix: "ₕ", note: "", activePeakIds: new Set<string>()
    };
    return forPicture ? drawNmrSpectrumAtExportSize(props) : drawSpectrumForExport(props, nmrSpectrumGeometry(680, false));
  };
  const heightOf = (svg: Element) => Number(svg.getAttribute("viewBox")!.split(" ")[3]);
  const listed = (svg: Element) => [...svg.querySelectorAll(".nmr-estimated-list")];

  it("adds the lines under the one that counts the left-out peaks, and grows by exactly those lines", () => {
    const peaks = crowd(260);
    const svg = picture(peaks);
    const note = svg.querySelector(".nmr-omitted-note")!;
    const lines = listed(svg);
    expect(note.textContent).toMatch(/^\d+ peaks not labeled \(\d+ estimated\)$/);
    expect(lines.length).toBeGreaterThan(0);
    // The screen's drawing of the same peaks has the same note and no list, and the picture is taller by the lines.
    const screen = picture(peaks, "primary", false);
    expect(screen.querySelector(".nmr-omitted-note")!.textContent).toBe(note.textContent);
    expect(screen.querySelector(".nmr-estimated-list")).toBeNull();
    expect(heightOf(svg) - heightOf(screen)).toBe(lines.length * ESTIMATE_LINE_PITCH);
    // Centered, one step apart, under the note, none wider than the plot.
    const noteY = Number(note.getAttribute("y"));
    lines.forEach((line, index) => {
      expect(Number(line.getAttribute("x"))).toBe(340);
      expect(line.getAttribute("text-anchor")).toBe("middle");
      expect(Number(line.getAttribute("y"))).toBe(noteY + (index + 1) * ESTIMATE_LINE_PITCH);
      expect(width(line.textContent!), line.textContent!).toBeLessThanOrEqual(PLOT);
    });
    expect(Number(lines.at(-1)!.getAttribute("y"))).toBeLessThan(heightOf(svg));
    // What it names is the estimated peaks the picture draws without a label, and nothing else.
    const unlabeled = [...svg.querySelectorAll("g.lf-peak.is-estimated")].filter((group) => !group.querySelector(".nmr-strip-label"))
      .map((group) => peaks.find((peak) => peak.id === group.getAttribute("data-peak-id"))!.ppm.toFixed(2));
    expect(unlabeled.length).toBe(Number(/\((\d+) estimated\)/.exec(note.textContent!)![1]));
    if (lines.length < MOST_ESTIMATE_LINES) {
      const named = lines.map((line) => line.textContent!).join(" ").replace("Estimated, not labeled: ", "").replace(/ ppm$/, "").split(/,? /).filter(Boolean);
      expect(named).toEqual([...new Set(unlabeled)].sort((a, b) => Number(a) - Number(b)));
    }
  });

  it("names a few left-out estimates on a single line", () => {
    // The fewest estimated peaks that outrun the strip: one or two are left out.
    let count = 20;
    while (picture(crowd(count)).querySelector(".nmr-omitted-note") === null) count += 1;
    const svg = picture(crowd(count));
    const left = Number(/\((\d+) estimated\)/.exec(svg.querySelector(".nmr-omitted-note")!.textContent!)![1]);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(3);
    expect(listed(svg)).toHaveLength(1);
    expect(listed(svg)[0]!.textContent).toMatch(/^Estimated, not labeled: \d+\.\d\d(, \d+\.\d\d)* ppm$/);
  });

  it("adds nothing when no estimate is left out, though other peaks are", () => {
    const quiet = carbons(Array.from({ length: 260 }, (_, index) => 5 + ((index * 37) % 190) + index * 0.0137));
    const svg = picture(quiet);
    expect(svg.querySelector(".nmr-omitted-note")!.textContent).toMatch(/\(0 estimated\)$/);
    expect(listed(svg)).toHaveLength(0);
    expect(heightOf(svg)).toBe(heightOf(picture(quiet, "primary", false)));
  });

  it("stops at twelve lines for a great crowd, and counts the rest", () => {
    const svg = picture(crowd(1500, "both"), "both");
    const lines = listed(svg);
    expect(lines).toHaveLength(MOST_ESTIMATE_LINES);
    expect(lines.at(-1)!.textContent).toMatch(/ and \d+ more$/);
    for (const line of lines) {
      expect(width(line.textContent!)).toBeLessThanOrEqual(PLOT * ESTIMATE_LINE_MEASURE_SHARE);
      expect(wide(line.textContent!)).toBeLessThanOrEqual(680);
    }
    // The comparison values carry their marker, as on the labels.
    expect(lines.map((line) => line.textContent).join(" ")).toContain("ₕ");
  });
});

describe("the ticks under the axis", () => {
  const lengths = (view: { min: number; max: number }, step: number, pxPerStep: number) =>
    rulerMarks(view, step, (ppm) => (ppm - view.min) / step * pxPerStep).map((mark) => mark.length);

  it("leaves out the quarters, then the halves, where they would be closer than 4 px (a zoomed view)", () => {
    const view = { min: 1, max: 1.04 };
    expect(lengths(view, 0.02, 16)).toEqual([12, 3, 6, 3, 12, 3, 6, 3, 12]);
    expect(lengths(view, 0.02, 15)).toEqual([12, 6, 12, 6, 12]);
    expect(lengths(view, 0.02, 7)).toEqual([12, 12, 12]);
  });

  it.each(["1H", "13C"])("hang from the axis at the numbers, halves and quarters, up to its ends and no grid line (%s)", (nucleus) => {
    const view = nucleus === "1H" ? { min: 0.5, max: 4.7 } : { min: 3, max: 207 };
    const { svg } = draw(carbons([view.min + 1]), view, 400, nucleus);
    const axis = svg.querySelector(".lf-axis")!;
    const baseY = Number(axis.getAttribute("y1"));
    const ticks = [...svg.querySelectorAll(".nmr-axis-tick")].map((line) => ({
      x: Number(line.getAttribute("x1")), y: Number(line.getAttribute("y1")), length: Number(line.getAttribute("y2")) - Number(line.getAttribute("y1")),
      upright: line.getAttribute("x1") === line.getAttribute("x2")
    }));
    expect(svg.querySelectorAll(".nmr-grid")).toHaveLength(0);
    expect(ticks.every((tick) => tick.upright && tick.y === baseY && tick.x >= 12 && tick.x <= 388)).toBe(true);
    expect([...new Set(ticks.map((tick) => tick.length))].sort((a, b) => a - b)).toEqual([3, 6, 12]);
    const numbers = [...svg.querySelectorAll(".nmr-tick-label")];
    for (const number of numbers) {
      expect(ticks.find((tick) => Math.abs(tick.x - Number(number.getAttribute("x"))) < 0.11)?.length, number.textContent!).toBe(12);
      expect(Number(number.getAttribute("y")) - baseY).toBe(27);
    }
    // Ticks go on beyond the outermost numbers, as far as the axis does.
    const xs = numbers.map((number) => Number(number.getAttribute("x")));
    expect(Math.min(...ticks.map((tick) => tick.x))).toBeLessThan(Math.min(...xs));
    expect(Math.max(...ticks.map((tick) => tick.x))).toBeGreaterThan(Math.max(...xs));
  });
});

describe("the room for a long label", () => {
  const peaks: Peak[] = [{ id: "a", ppm: 7.26, label: "7.26 est.", estimated: true }, { id: "b", ppm: 7.2, label: "7.20" }, { id: "c", ppm: 1.1, label: "1.10" }];
  const at = (width: number, splitNames?: ReadonlyMap<string, string>) => drawSpectrumForExport({
    nucleus: "1H", peaks: spectrumPeaksForMode(peaks.map((peak) => ({ intensity: 1, atomIndices: [0], ...peak })), "primary"), view: { min: 0, max: 8 },
    reversed: true, observeMHz: 100, alternativeSuffix: "", note: "", activePeakIds: new Set(), splitNames
  }, nmrSpectrumGeometry(width));

  it.each(Object.values(plotWidths))("makes the strip taller and not the plot shorter at %s px", (width) => {
    const bare = at(width), named = at(width, new Map([["a", "dddd"], ["b", "dddd"]]));
    const label = named.querySelector('[data-peak-id="a"] .nmr-strip-label')!;
    expect(label.textContent).toBe("7.26 (dddd) est.");
    const hit = (svg: SVGSVGElement, name: string) => Number(svg.querySelector('[data-peak-id="a"] .lf-hit')!.getAttribute(name));
    expect(hit(named, "height")).toBe(hit(bare, "height"));
    expect(hit(named, "y")).toBeGreaterThan(hit(bare, "y"));
    expect(Number(named.getAttribute("height")) - Number(bare.getAttribute("height"))).toBeCloseTo(hit(named, "y") - hit(bare, "y"), 5);
    for (const text of named.querySelectorAll(".nmr-strip-label")) {
      const length = Number(text.getAttribute("data-strip-length"));
      expect(length).toBeGreaterThanOrEqual(measureTextRun(text.textContent!, { fontSizePx: NMR_STRIP_LABEL_SIZE_PX, fontWeight: 600 }));
      expect(Number(text.getAttribute("data-strip-bottom")) - length).toBeGreaterThanOrEqual(6 - 0.01);
    }
    const placed = [...named.querySelectorAll("g.lf-peak")].map((group): PlacedStripLabel => {
      const text = group.querySelector(".nmr-strip-label")!;
      const number = (name: string) => Number(text.getAttribute(`data-strip-${name}`));
      const leader = group.querySelector(".nmr-leader")!.getAttribute("points")!.split(" ").map((pair) => { const [x, y] = pair.split(",").map(Number); return { x: x!, y: y! }; });
      return { key: group.getAttribute("data-peak-id")!, x: number("x"), bottom: number("bottom"), length: number("length"), row: number("row"), leader, endX: leader.at(-1)!.x };
    });
    const places = new Map(peaks.map((peak) => [peak.id, 12 + (8 - peak.ppm) / 8 * (width - 24)]));
    expect(stripProblems(placed, places, { left: 12, right: width - 12, labelWidth: NMR_STRIP_LABEL_SIZE_PX * 1.2, pitch: 22, topPad: 6, maxHeight: NMR_MOST_STRIP_HEIGHT_PX }, Number(named.getAttribute("height")))).toEqual([]);
  });
});

/** A 1H drawing in the NMR look with the splitting each peak's label says. */
function drawWithSplits(peaks: readonly Peak[], geometry: ReturnType<typeof nmrSpectrumGeometry>, splitNames?: ReadonlyMap<string, string>) {
  return drawSpectrumForExport({
    nucleus: "1H", peaks: spectrumPeaksForMode(peaks.map((peak) => ({ intensity: 1, atomIndices: [0], ...peak })), "primary"), view: { min: 0, max: 8 },
    reversed: true, observeMHz: 100, alternativeSuffix: "", note: "", activePeakIds: new Set(), splitNames
  }, geometry);
}

describe("a splitting takes no label away", () => {
  const labeled = (svg: Element) => new Set([...svg.querySelectorAll("g.lf-peak")]
    .filter((group) => group.querySelector(".nmr-strip-label")).map((group) => group.getAttribute("data-peak-id")!));
  const spread = (count: number, estimated: boolean, ppmOf = (index: number) => 0.5 + index * 7 / count): Peak[] =>
    Array.from({ length: count }, (_, index) => ({ id: `s${index}`, ppm: ppmOf(index), label: ppmOf(index).toFixed(2), estimated }));
  // Every third number stands twice, with splittings that tell the two apart.
  const twins = (index: number) => 0.5 + (index - (index % 3 === 1 ? 1 : 0)) * 0.03;

  it.each([
    ["70 signals in a window of 380 px", spread(70, false), nmrSpectrumGeometry(342)],
    ["90 estimates in the exported picture", spread(90, true, (index) => 0.5 + index * 2 / 90), NMR_EXPORT_SPECTRUM_GEOMETRY],
    ["more than fit even without, some numbers twice", spread(200, false, twins), nmrSpectrumGeometry(342)]
  ])("%s", (_, peaks, geometry) => {
    for (const split of ["m", "dddd"]) {
      const names = new Map(peaks.map((peak, index) => [peak.id, index % 2 ? split : "d"]));
      const named = labeled(drawWithSplits(peaks, geometry, names));
      expect([...labeled(drawWithSplits(peaks, geometry))].filter((id) => !named.has(id)), split).toEqual([]);
    }
  });
});

describe("the pointer areas of signals that overlap", () => {
  const quintet = [{ jHz: 7, partnerCount: 4 }];
  const signal = (id: string, ppm: number, couplings: Peak["couplings"] = quintet): Peak => ({ id, ppm, label: ppm.toFixed(2), couplings });
  const WIDTH = 342;
  const xOf = (ppm: number) => 12 + (8 - ppm) / 8 * (WIDTH - 24);
  function areas(peaks: readonly Peak[]) {
    const rects = [...drawWithSplits(peaks, nmrSpectrumGeometry(WIDTH)).querySelectorAll(".lf-hit")].map((rect) => {
      const from = Number(rect.getAttribute("x"));
      return { id: rect.parentElement!.getAttribute("data-peak-id")!, from, to: from + Number(rect.getAttribute("width")) };
    });
    // What is drawn later lies on top.
    const at = (x: number) => rects.filter((rect) => x >= rect.from && x <= rect.to).at(-1)?.id;
    const of = (id: string) => rects.filter((rect) => rect.id === id);
    return { at, of };
  }
  const alone = (peak: Peak) => areas([peak]).of(peak.id);

  it("meet in the middle between the two centers", () => {
    const { at, of } = areas([signal("a", 1.52), signal("b", 1.32)]);
    const middle = (xOf(1.52) + xOf(1.32)) / 2;
    expect([at(xOf(1.52)), at(xOf(1.32)), at(middle - 0.2), at(middle + 0.2)]).toEqual(["a", "b", "a", "b"]);
    // High shifts are at the left. Only the sides that overlapped moved.
    expect(of("a")[0]!.from).toBe(alone(signal("a", 1.52))[0]!.from);
    expect(of("b")[0]!.to).toBeCloseTo(alone(signal("b", 1.32))[0]!.to, 6);
  });

  it.each([
    ["three in a row", [signal("a", 1.52), signal("b", 1.42), signal("c", 1.32)]],
    ["a single line inside a wide multiplet", [signal("a", 1.5, [{ jHz: 14, partnerCount: 6 }]), signal("b", 1.45, [])]],
    ["the wide one drawn last", [signal("b", 1.45, []), signal("a", 1.5, [{ jHz: 14, partnerCount: 6 }])]],
    ["centers less than a tenth of a pixel apart", [signal("a", 1.5), signal("b", 1.501)]]
  ])("leave every center to its own signal: %s", (_, peaks) => {
    const { at, of } = areas(peaks);
    for (const peak of peaks) expect(at(xOf(peak.ppm)), peak.id).toBe(peak.id);
    // The outer ends of the whole group stay where they were.
    for (const peak of peaks) {
      const [own] = alone(peak);
      for (const x of [own!.from + 0.01, own!.to - 0.01]) expect(at(x), `${peak.id} ${x}`).toBeDefined();
    }
  });

  it("keep the wide signal's far side, beyond a narrow one inside it", () => {
    const wide = signal("a", 1.5, [{ jHz: 14, partnerCount: 6 }]), narrow = signal("b", 1.45, []);
    const { at, of } = areas([wide, narrow]);
    const [whole] = alone(wide), [inside] = alone(narrow);
    expect(of("a")).toHaveLength(2);
    expect([at(inside!.to + 0.2), at(whole!.to - 0.2)]).toEqual(["a", "a"]);
  });

  it("stay as they are for equal shifts, where the later one is on top, and where nothing overlaps", () => {
    const same = [signal("a", 1.5), signal("b", 1.5)];
    for (const peak of same) expect(areas(same).of(peak.id)).toEqual(alone(peak));
    expect(areas(same).at(xOf(1.5))).toBe("b");
    const apart = [signal("a", 6), signal("b", 2)];
    for (const peak of apart) expect(areas(apart).of(peak.id)).toEqual(alone(peak));
  });
});

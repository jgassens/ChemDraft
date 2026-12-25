// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { createSpectrumEnvelope, drawSpectrumForExport, traceResolution } from "../LinkedFigureSpectrum";
import { NMR_MOST_STRIP_HEIGHT_PX, NMR_STRIP_LABEL_SIZE_PX } from "../nmrLook";
import type { PlacedStripLabel } from "../nmrShiftStrip";
import { nmrSpectrumGeometry } from "../nmrSpectrumGeometry";
import { stripProblems } from "../nmrStripChecks";
import { spectrumPeaksForMode } from "../spectrumExport";

interface Peak { id: string; ppm: number; label: string; estimated?: boolean; intensity?: number; alternativePpm?: number }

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

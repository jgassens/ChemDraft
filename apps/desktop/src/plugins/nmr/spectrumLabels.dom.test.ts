// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { drawSpectrumForExport } from "../LinkedFigureSpectrum";
import { NMR_MOST_STRIP_HEIGHT_PX, NMR_STRIP_LABEL_SIZE_PX } from "../nmrLook";
import type { PlacedStripLabel } from "../nmrShiftStrip";
import { nmrSpectrumGeometry } from "../nmrSpectrumGeometry";
import { stripProblems } from "../nmrStripChecks";
import { spectrumPeaksForMode } from "../spectrumExport";

interface Peak { id: string; ppm: number; label: string; estimated?: boolean; intensity?: number }

/** The width of the spectrum in a window: less the frame, the box's border and its padding, and the scroll bar's place. */
const plotWidths = { "300 px": 262, "300 px with a scroll bar": 245, "380 px": 342, "1200 px": 766 };

function draw(peaks: readonly Peak[], view: { min: number; max: number }, width: number, nucleus = "13C") {
  const svg = drawSpectrumForExport({
    nucleus, peaks: spectrumPeaksForMode(peaks.map((peak) => ({ intensity: 1, atomIndices: [0], ...peak })), "primary"), view, reversed: true,
    observeMHz: nucleus === "1H" ? 300 : 75.43, alternativeSuffix: "", note: "", activePeakIds: new Set()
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
const carbons = (ppms: readonly number[], estimated = false): Peak[] =>
  ppms.map((ppm, index) => ({ id: `c${index}`, ppm, label: `${ppm.toFixed(2)}${estimated ? " est." : ""}`, estimated }));

describe("the line of a shift label", () => {
  it.each(Object.entries(plotWidths))("ends at its own peak, just above the curve there, for peaks closer than the lines: a window of %s", (_, width) => {
    // Ten peaks a fifth of a pixel apart.
    const view = { min: 0, max: 100 };
    const step = 0.2 * 100 / (width - 24);
    const { placed, places, problems, curve } = draw(carbons(Array.from({ length: 10 }, (_, index) => 50 + index * step)), view, width);
    expect(placed).toHaveLength(10);
    expect(problems).toEqual([]);
    for (const label of placed) {
      const end = label.leader.at(-1)!;
      expect(Math.abs(end.x - places.get(label.key)!)).toBeLessThan(0.11);
      const top = Math.min(...curve.filter((point) => Math.abs(point.x - end.x) <= 1.5).map((point) => point.y));
      expect(top - end.y).toBeGreaterThan(0);
      expect(top - end.y).toBeLessThan(5);
    }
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

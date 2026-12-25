import { estimateAnnotationTextWidth } from "@chemdraft/layout-engine";

import type { SpectrumGeometry } from "./LinkedFigureSpectrum";
import { isUnlabeledPeak, NMR_TEXT_SIZE_PX, stripLabelParts, stripLabelText, type StripLabelParts } from "./nmrLook";
import { layoutShiftStrip, MOST_ROWS, type StripLabelRequest } from "./nmrShiftStrip";
import { NMR_PLOT_HEADROOM, type SpectrumRoom } from "./nmrSpectrumGeometry";

/**
 * Where everything of the NMR look's spectrum stands, computed from numbers alone: the strip of shift
 * labels with their lines, the curves' area under it, and the axis. Pure, so it can be tested without a
 * page, and the same for the screen and for the picture at the export's size.
 */

export interface NmrPlanPeak {
  key: string;
  /** Where the peak is on the page. */
  x: number;
  /** From the leftmost to the rightmost line of the signal on the page. A peak without them is one line at `x`. */
  minX?: number;
  maxX?: number;
  /** The label as the plugin wrote it, with the alternative's suffix where it has one. A peak without a label of its
   * own takes no place in the strip and is not counted as left out. */
  text: string;
  /** The splitting the Shifts table names for the peak; the label says it. */
  split?: string;
  estimated: boolean;
  /** The shift in ppm, and the marker of the method on a comparison value. A picture names its unlabeled estimates by
   * them; a peak without a shift is not named. */
  ppm?: number;
  marker?: string;
}

export interface NmrPlacedLabel {
  parts: StripLabelParts;
  /** The label as one string. */
  text: string;
  /** Center across, and where the text starts (its bottom). */
  x: number;
  bottom: number;
  length: number;
  row: number;
  /** From just under the label to just above the highest point of the curve within the signal's own width, at the
   * peak's own x. */
  leader: { x: number; y: number }[];
}

export interface NmrPlan {
  /** The whole drawing. */
  height: number;
  /** From the top to the top of the curves' area, strip and bending zone included. */
  stripHeight: number;
  plotTop: number;
  baseY: number;
  /** Pixels per unit of the envelope. */
  heightScale: number;
  rows: number;
  labels: Map<string, NmrPlacedLabel>;
  /** Peaks drawn without a label, and how many of them are estimates. */
  omitted: number;
  omittedEstimated: number;
  /** The ppm numbers that fit beside the word "ppm". */
  ticks: { tick: number; x: number; labelX: number }[];
  ppm: { x: number; y: number };
  /** Baseline of the line under the spectrum that counts the peaks left without a label. */
  noteY?: number;
  /** For a picture: the lines naming the estimated peaks left without a label, each with its baseline, centered. */
  estimateLines?: { y: number; text: string }[];
}

const NOTE_BAND = 24;
/** Smallest room kept at the top when no peak has a label. */
const LEAST_TOP = 4;
/** A leader ends this far above the curve. */
const LEADER_END_GAP = 2.5;
/** The most that writing a coordinate with one decimal moves it. */
const WRITTEN_ROUNDING = 0.05;

/** The step between the lines that name the unlabeled estimates, and the most such lines a picture takes. */
export const ESTIMATE_LINE_PITCH = 16;
export const MOST_ESTIMATE_LINES = 12;
/** See `planNmrSpectrum`: the share of the plot's width a line of left-out estimates may measure. */
export const ESTIMATE_LINE_MEASURE_SHARE = 0.88;
const ESTIMATE_LINE_PREFIX = "Estimated, not labeled: ";

/**
 * The lines of "Estimated, not labeled: 1.23, 1.31 ppm": each value once (two decimals, with the method marker of a
 * comparison value), ascending, broken between values into lines no wider than `maxWidth` by `measure`. More than
 * `MOST_ESTIMATE_LINES` lines are cut: the last line then ends "and N more" with the number of values left out.
 */
export function estimateListLines(
  shifts: readonly { ppm: number; marker?: string }[], maxWidth: number, measure: (text: string) => number
): string[] {
  const named = new Map<string, number>();
  for (const { ppm, marker } of shifts) {
    const text = `${ppm.toFixed(2)}${marker ?? ""}`;
    if (!named.has(text)) named.set(text, ppm);
  }
  const values = [...named].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([text]) => text);
  if (values.length === 0) return [];
  const fits = (text: string): boolean => measure(text) <= maxWidth;
  const lineOf = (row: number, part: readonly string[], end: string): string => `${row === 0 ? ESTIMATE_LINE_PREFIX : ""}${part.join(", ")}${end}`;
  // A line takes values while it fits with the comma that follows them; it always takes one.
  const rows: string[][] = [];
  for (const value of values) {
    const row = rows.at(-1);
    if (row && fits(lineOf(rows.length - 1, [...row, value], ","))) row.push(value);
    else rows.push([value]);
  }
  // The last line also carries the unit.
  const last = rows.at(-1)!;
  if (last.length > 1 && !fits(lineOf(rows.length - 1, last, " ppm"))) rows.push([last.pop()!]);
  if (rows.length <= MOST_ESTIMATE_LINES) return rows.map((row, index) => lineOf(index, row, index === rows.length - 1 ? " ppm" : ","));
  const shown = rows.slice(0, MOST_ESTIMATE_LINES - 1);
  // The twelfth line starts from the row that already fits; values come off its end only to make room for "and N more".
  const finalRow = [...rows[MOST_ESTIMATE_LINES - 1]!];
  let left = values.length - shown.reduce((count, row) => count + row.length, 0) - finalRow.length;
  while (finalRow.length > 1 && !fits(lineOf(MOST_ESTIMATE_LINES - 1, finalRow, ` ppm, and ${left} more`))) {
    finalRow.pop();
    left += 1;
  }
  return [
    ...shown.map((row, index) => lineOf(index, row, ",")),
    lineOf(MOST_ESTIMATE_LINES - 1, finalRow, ` ppm, and ${left} more`)
  ];
}

/** A tick under the axis: where it hangs and how far down. */
export interface RulerMark { x: number; length: number }

/** Length of the ticks at a number, halfway between two numbers, and at a quarter. */
const TICK_LENGTHS = { number: 12, half: 6, quarter: 3 };
/** Ticks closer than this are left out. */
const LEAST_TICK_SPACING = 4;
const MOST_TICKS = 2000;

/**
 * The ticks of an axis that shows `view` and has its numbers `step` ppm apart, placed by `xOf`: at every number,
 * halfway between two and at the quarters, over the whole axis and never past its ends. The quarters are left out
 * where they would be closer than 4 px, and then the halves.
 */
export function rulerMarks(view: { min: number; max: number }, step: number, xOf: (ppm: number) => number): RulerMark[] {
  const spacing = Math.abs(xOf(step) - xOf(0));
  const parts = spacing / 4 >= LEAST_TICK_SPACING ? 4 : spacing / 2 >= LEAST_TICK_SPACING ? 2 : 1;
  const first = Math.ceil(view.min / step * parts - 1e-6);
  const last = Math.floor(view.max / step * parts + 1e-6);
  if (!Number.isFinite(first) || !Number.isFinite(last) || !(step > 0) || last - first > MOST_TICKS) return [];
  const [left, right] = [xOf(view.min), xOf(view.max)].sort((a, b) => a - b) as [number, number];
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => {
    const quarter = (first + index) * (4 / parts);
    return {
      x: Math.min(right, Math.max(left, xOf((first + index) * step / parts))),
      length: quarter % 4 === 0 ? TICK_LENGTHS.number : quarter % 2 === 0 ? TICK_LENGTHS.half : TICK_LENGTHS.quarter
    };
  });
}

export function omittedPeaksNote(omitted: number, estimated: number): string {
  return `${omitted} ${omitted === 1 ? "peak" : "peaks"} not labeled (${estimated} estimated)`;
}

/** The height of the drawn curve at `x`, in the heights of the envelope: its sample there, or the straight piece
 * between the two samples around it. */
export function curveHeightAt(xs: readonly number[], totals: readonly number[], x: number): number {
  let low = 0;
  let high = xs.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (xs[middle]! < x) low = middle + 1;
    else high = middle;
  }
  if (low >= xs.length) return totals.at(-1) ?? 0;
  if (low === 0 || xs[low] === x) return totals[low]!;
  const share = (x - xs[low - 1]!) / (xs[low]! - xs[low - 1]!);
  return totals[low - 1]! + (totals[low]! - totals[low - 1]!) * share;
}

/**
 * The highest the drawn curve gets from `from` to `to` (either order), in the heights of the envelope: the interpolated
 * curve at both ends and every sample between them. Only the part of the range inside the sampled curve counts. Found
 * by a binary search to the first sample, then a walk over the samples inside the range alone, so a call costs the
 * samples of the signal's width and not of the whole curve. A range that has no part inside the curve gives the height at
 * `from`.
 */
export function highestCurveBetween(xs: readonly number[], totals: readonly number[], from: number, to: number): number {
  if (xs.length === 0) return 0;
  const first = xs[0]!;
  const last = xs[xs.length - 1]!;
  const low = Math.max(Math.min(from, to), first);
  const high = Math.min(Math.max(from, to), last);
  if (!(low <= high)) return curveHeightAt(xs, totals, from);
  let top = Math.max(curveHeightAt(xs, totals, low), curveHeightAt(xs, totals, high));
  let start = 0;
  let end = xs.length;
  while (start < end) {
    const middle = (start + end) >> 1;
    if (xs[middle]! < low) start = middle + 1;
    else end = middle;
  }
  for (let index = start; index < xs.length && xs[index]! <= high; index += 1) top = Math.max(top, totals[index]!);
  return top;
}

/** The height of the drawing: its usual one, or the room it may grow into. */
function grownHeight(usual: number, room: SpectrumRoom | undefined): number {
  return Math.max(usual, Math.floor(Math.max(room?.beside ?? 0, room?.screen ?? 0)));
}

function signalReach(peak: NmrPlanPeak): { from: number; to: number } {
  const from = peak.minX !== undefined && Number.isFinite(peak.minX) ? Math.min(peak.minX, peak.x) : peak.x;
  const to = peak.maxX !== undefined && Number.isFinite(peak.maxX) ? Math.max(peak.maxX, peak.x) : peak.x;
  return { from, to };
}

/** From a signal to the edge of its pointer area, on each side. */
const POINTER_ROOM = 6;

export interface PointerArea { x: number; width: number }

/**
 * Where the pointer finds each signal: across its width and a little beyond. Where the areas of two signals overlap, the
 * part on each side of the middle between their centers goes to the signal of that side, so every center highlights its
 * own signal. A wide signal may so keep a second piece beyond a narrow one. Signals of one shift do not divide: the one
 * drawn later lies on top.
 */
export function pointerAreas(signals: readonly { x: number; minX: number; maxX: number }[]): PointerArea[][] {
  const tenth = (value: number): number => Math.round(value * 10) / 10;
  const whole = signals.map(({ minX, maxX }) => ({ x: tenth(minX - POINTER_ROOM), width: tenth(maxX - minX + 2 * POINTER_ROOM) }));
  return whole.map((area, index) => {
    const center = signals[index]!.x;
    let pieces: PointerArea[] = [area];
    whole.forEach((other, at) => {
      const otherCenter = signals[at]!.x;
      if (otherCenter === center) return;
      // What this signal gives up: the part of the overlap on the other one's side of the middle.
      const middle = (center + otherCenter) / 2;
      const from = Math.max(area.x, other.x, otherCenter > center ? middle : -Infinity);
      const to = Math.min(area.x + area.width, other.x + other.width, otherCenter < center ? middle : Infinity);
      if (to <= from) return;
      pieces = pieces.flatMap((piece) => {
        const end = piece.x + piece.width;
        if (to <= piece.x || from >= end) return [piece];
        return [{ x: piece.x, width: from - piece.x }, { x: to, width: end - to }].filter(({ width }) => width > 1e-9);
      });
    });
    return pieces;
  });
}

export function planNmrSpectrum(input: {
  geometry: SpectrumGeometry;
  peaks: readonly NmrPlanPeak[];
  xs: readonly number[];
  totals: readonly number[];
  normalizationMax: number;
  ticks: readonly { tick: number; x: number; labelX: number }[];
}): NmrPlan {
  const { geometry, peaks } = input;
  const extras = geometry.nmr!;
  const { margin } = geometry;
  const size = extras.labelSize;
  const byKey = new Map(peaks.map((peak) => [peak.key, peak]));
  const lengthOf = (text: string): number => Math.ceil(estimateAnnotationTextWidth(text, size)) + 2;
  let longestSplit = 0;
  const requests: StripLabelRequest[] = peaks.filter((peak) => !isUnlabeledPeak(peak.text)).map((peak) => {
    const text = stripLabelText(peak.text, peak.estimated);
    const length = lengthOf(stripLabelText(peak.text, peak.estimated, peak.split));
    longestSplit = Math.max(longestSplit, length - lengthOf(text));
    return { key: peak.key, x: peak.x, text, length, estimated: stripLabelParts(peak.text, peak.estimated).estimated };
  });
  // The strip has at most MOST_ROWS rows, and a splitting makes none of them longer than by `longestSplit`: with that
  // much more for each row, every label that fits without the splittings still fits with them.
  const maxHeight = extras.maxStripHeight + MOST_ROWS * longestSplit;
  const layout = layoutShiftStrip(requests, {
    left: margin.left, right: geometry.width - margin.right, labelWidth: size * 1.2, pitch: 22, topPad: extras.topPad, maxHeight
  });
  const stripHeight = layout.placed.length === 0 ? LEAST_TOP : Math.ceil(layout.height);
  const plotTop = stripHeight;
  const omitted = layout.omitted.length;
  const estimatedKeys = new Set(requests.filter((request) => request.estimated).map((request) => request.key));
  const omittedEstimatedKeys = layout.omitted.filter((key) => estimatedKeys.has(key));
  const omittedEstimated = omittedEstimatedKeys.length;
  // A picture names the estimates it leaves out; the screen's pointer shows them. The lines are broken by the
  // planner's own (Helvetica-based) widths, but the system font that draws them can be about a fifth wider, so they
  // break at no more than this share of the plot's width and the wider text still stays inside the picture.
  const named = extras.forPicture === true && omittedEstimated > 0
    ? estimateListLines(
      omittedEstimatedKeys.flatMap((key) => {
        const peak = byKey.get(key)!;
        return peak.ppm === undefined || !Number.isFinite(peak.ppm) ? [] : [{ ppm: peak.ppm, marker: peak.marker }];
      }),
      (geometry.width - margin.left - margin.right) * ESTIMATE_LINE_MEASURE_SHARE,
      (text) => estimateAnnotationTextWidth(text, NMR_TEXT_SIZE_PX)
    )
    : [];
  const under = margin.bottom + (omitted > 0 ? NOTE_BAND : 0) + named.length * ESTIMATE_LINE_PITCH;
  const height = grownHeight(plotTop + extras.plotHeight + under, extras.room);
  const plotHeight = height - plotTop - under;
  const baseY = plotTop + plotHeight;
  const heightScale = (plotHeight - NMR_PLOT_HEADROOM) / (input.normalizationMax || 1);
  const labels = new Map<string, NmrPlacedLabel>();
  for (const placed of layout.placed) {
    const peak = byKey.get(placed.key)!;
    const parts = stripLabelParts(peak.text, peak.estimated, peak.split);
    // The highest the curve gets within the signal's own width, from its leftmost to its rightmost line, so the line
    // stops above a multiplet's lines and never ends in the valley between them. A strong peak that stands outside
    // that width does not count: a weak peak beside a strong one keeps its own line. A single line has no width, and
    // its end is the curve at the peak itself.
    const reach = signalReach(peak);
    // Only the plot counts, so a peak just out of view does not lift the line. The curve and the line are written with
    // one decimal, so the search is wider by that rounding at each side and the curve may stand that much higher.
    const plotLeft = margin.left;
    const plotRight = geometry.width - margin.right;
    // A single line has no width and stays at the curve at the peak itself.
    const wide = reach.to > reach.from ? WRITTEN_ROUNDING : 0;
    const from = Math.max(plotLeft, reach.from - wide);
    const to = Math.min(plotRight, reach.to + wide);
    const curveY = baseY - highestCurveBetween(input.xs, input.totals, from, to) * heightScale - wide;
    const leader = placed.leader.slice(0, -1);
    leader.push({ x: placed.endX, y: plotTop });
    leader.push({ x: placed.endX, y: Math.max(plotTop, Math.floor((curveY - LEADER_END_GAP) * 10) / 10) });
    labels.set(placed.key, {
      parts, text: stripLabelText(peak.text, peak.estimated, peak.split), x: placed.x, bottom: placed.bottom, length: placed.length, row: placed.row, leader
    });
  }
  // The ppm numbers leave the word "ppm" at the end of the axis alone.
  const ppmWidth = estimateAnnotationTextWidth("ppm", extras.ppmSize);
  const ppmRight = geometry.width - margin.right;
  const ppmLeft = ppmRight - ppmWidth;
  const ticks = input.ticks.filter(({ tick, labelX }) => labelX + estimateAnnotationTextWidth(String(tick), extras.ppmSize) / 2 + 8 <= ppmLeft);
  const axisBottom = baseY + margin.bottom;
  return {
    height, stripHeight, plotTop, baseY, heightScale, rows: layout.rows, labels,
    omitted, omittedEstimated, ticks, ppm: { x: ppmRight, y: baseY + geometry.tickText.y },
    ...(omitted > 0 ? { noteY: axisBottom + 14 } : {}),
    ...(named.length > 0 ? { estimateLines: named.map((text, index) => ({ y: axisBottom + 14 + (index + 1) * ESTIMATE_LINE_PITCH, text })) } : {})
  };
}

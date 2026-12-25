import { estimateAnnotationTextWidth } from "@chemdraft/layout-engine";

import type { SpectrumGeometry } from "./LinkedFigureSpectrum";
import { isUnlabeledPeak, MOST_GROWTH_BESIDE_STRUCTURE, stripLabelParts, stripLabelText, type StripLabelParts } from "./nmrLook";
import { layoutShiftStrip, type StripLabelRequest } from "./nmrShiftStrip";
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
  /** The label as the plugin wrote it, with the alternative's suffix where it has one. A peak without a label of its
   * own takes no place in the strip and is not counted as left out. */
  text: string;
  estimated: boolean;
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
  /** From just under the label to just above the curve at the peak's own x. */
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
}

const NOTE_BAND = 24;
/** Smallest room kept at the top when no peak has a label. */
const LEAST_TOP = 4;
/** A leader ends this far above the curve. */
const LEADER_END_GAP = 2.5;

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

/** The height of the drawing: its usual one, or the room it may grow into. */
function grownHeight(usual: number, room: SpectrumRoom | undefined): number {
  const beside = Math.min(room?.beside ?? 0, usual * MOST_GROWTH_BESIDE_STRUCTURE);
  return Math.max(usual, Math.floor(Math.max(beside, room?.screen ?? 0)));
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
  const requests: StripLabelRequest[] = peaks.filter((peak) => !isUnlabeledPeak(peak.text)).map((peak) => {
    const text = stripLabelText(peak.text, peak.estimated);
    return { key: peak.key, x: peak.x, text, length: Math.ceil(estimateAnnotationTextWidth(text, size)) + 2, estimated: stripLabelParts(peak.text, peak.estimated).estimated };
  });
  const layout = layoutShiftStrip(requests, {
    left: margin.left, right: geometry.width - margin.right, labelWidth: size * 1.2, pitch: 22, topPad: extras.topPad, maxHeight: extras.maxStripHeight
  });
  const stripHeight = layout.placed.length === 0 ? LEAST_TOP : Math.ceil(layout.height);
  const plotTop = stripHeight;
  const omitted = layout.omitted.length;
  const under = margin.bottom + (omitted > 0 ? NOTE_BAND : 0);
  const height = grownHeight(plotTop + extras.plotHeight + under, extras.room);
  const plotHeight = height - plotTop - under;
  const baseY = plotTop + plotHeight;
  const heightScale = (plotHeight - NMR_PLOT_HEADROOM) / (input.normalizationMax || 1);
  const byKey = new Map(peaks.map((peak) => [peak.key, peak]));
  const labels = new Map<string, NmrPlacedLabel>();
  for (const placed of layout.placed) {
    const peak = byKey.get(placed.key)!;
    const parts = stripLabelParts(peak.text, peak.estimated);
    // The curve at the peak itself, not the highest near it: a weak peak beside a strong one keeps its own line.
    const curveY = baseY - curveHeightAt(input.xs, input.totals, peak.x) * heightScale;
    const leader = placed.leader.slice(0, -1);
    leader.push({ x: placed.endX, y: plotTop });
    leader.push({ x: placed.endX, y: Math.max(plotTop, curveY - LEADER_END_GAP) });
    labels.set(placed.key, {
      parts, text: stripLabelText(peak.text, peak.estimated), x: placed.x, bottom: placed.bottom, length: placed.length, row: placed.row, leader
    });
  }
  const estimatedKeys = new Set(requests.filter((request) => request.estimated).map((request) => request.key));
  const omittedEstimated = layout.omitted.filter((key) => estimatedKeys.has(key)).length;
  // The ppm numbers leave the word "ppm" at the end of the axis alone.
  const ppmWidth = estimateAnnotationTextWidth("ppm", extras.ppmSize);
  const ppmRight = geometry.width - margin.right;
  const ppmLeft = ppmRight - ppmWidth;
  const ticks = input.ticks.filter(({ tick, labelX }) => labelX + estimateAnnotationTextWidth(String(tick), extras.ppmSize) / 2 + 8 <= ppmLeft);
  const axisBottom = baseY + margin.bottom;
  return {
    height, stripHeight, plotTop, baseY, heightScale, rows: layout.rows, labels,
    omitted, omittedEstimated, ticks, ppm: { x: ppmRight, y: baseY + geometry.tickText.y },
    ...(omitted > 0 ? { noteY: axisBottom + 14 } : {})
  };
}

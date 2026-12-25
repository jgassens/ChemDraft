import type { PointerEventHandler, Ref } from "react";

import type { SpectrumGeometry } from "./LinkedFigureSpectrum";
import { NMR_EXPORT_LOOK } from "./nmrExportLook";
import { estimateRange, isUnlabeledPeak, NMR_TEXT_SIZE_PX, type ConfidenceTier } from "./nmrLook";
import { omittedPeaksNote, pointerAreas, type NmrPlan, type RulerMark } from "./nmrSpectrumPlan";

/**
 * The drawing of the spectrum in the NMR Prediction window's look: a white page, ticks hanging from the
 * axis, a very light fill under the curve, and above the plot the strip of shift labels,
 * upright, each with a thin line down to its peak. `SpectrumDrawing` computes the curves and the
 * plan (`planNmrSpectrum`); this only draws them, so the screen and a picture at the export's size
 * are one drawing with different numbers.
 */

export interface NmrSpectrumPeakDrawing {
  key: string;
  sourceId: string;
  variant: "primary" | "alternative";
  estimated: boolean;
  /** The text of the peak's label, as the plugin wrote it. */
  text: string;
  /** What a screen reader says of the peak: that text, with the splitting where the label has one. */
  spoken: string;
  /** The color of the label: the peak's confidence. A second value and a peak without a confidence have none. */
  tier: ConfidenceTier | undefined;
  /** The signal's center, on the page. */
  x: number;
  /** Left and right ends of the multiplet, on the page. */
  minX: number;
  maxX: number;
  inPlot: boolean;
}

/** A point of a curve on the page, written with one decimal. */
export interface SpectrumPoint { x: number; y: number }

export interface NmrSpectrumBodyProps {
  geometry: SpectrumGeometry;
  plan: NmrPlan;
  axisTicks: readonly RulerMark[];
  peaks: readonly NmrSpectrumPeakDrawing[];
  activePeakIds: ReadonlySet<string>;
  /** `points` are the points `d` is written from; a copy as objects takes them, never `d`. */
  curvePaths: readonly { key: string; className: string; d: string; points?: readonly SpectrumPoint[] }[];
  activeCurvePath: string;
  fillPath: string;
  fillPoints?: readonly SpectrumPoint[];
  curveWidth: { normal: number; active: number } | undefined;
  svgLabel: string;
  observeFrequency: string | undefined;
  svgRef: Ref<SVGSVGElement> | undefined;
  onHoverPeak: ((peakId: string | null) => void) | undefined;
  onPointerDown: PointerEventHandler<SVGSVGElement> | undefined;
  onPointerMove: PointerEventHandler<SVGSVGElement> | undefined;
  onPointerEnd: PointerEventHandler<SVGSVGElement> | undefined;
}

/** From the baseline to the middle of a line of text, in text sizes. A number, not a baseline keyword, which not every
 * program that opens the saved picture follows. */
const CENTER_OF_DIGITS_EM = 0.35;

const round = (value: number): number => Math.round(value * 10) / 10;
/** A coordinate as the drawing writes it, with one decimal. A copy as objects writes the same numbers. */
export const nmrWrittenNumber = round;

/** Where the baseline of an upright label stands across it, from the label's own line: the one value the drawing and a copy as objects share. */
export const nmrLabelBaselineOffset = (labelSize: number): number => round(labelSize * CENTER_OF_DIGITS_EM);

export function NmrSpectrumBody({
  geometry, plan, axisTicks, peaks, activePeakIds, curvePaths, activeCurvePath, fillPath, curveWidth, svgLabel, observeFrequency,
  svgRef, onHoverPeak, onPointerDown, onPointerMove, onPointerEnd
}: NmrSpectrumBodyProps) {
  const { margin } = geometry;
  const extras = geometry.nmr!;
  const plotRight = geometry.width - margin.right;
  const drawnPeaks = peaks.filter((peak) => peak.inPlot);
  const areas = pointerAreas(drawnPeaks);
  return (
    <svg
      ref={svgRef}
      className="lf-spectrum nmr-spectrum"
      {...(geometry.actualSize ? { width: geometry.width, height: plan.height } : undefined)}
      viewBox={`0 0 ${geometry.width} ${plan.height}`}
      data-observe-frequency-mhz={observeFrequency}
      data-strip-rows={plan.rows}
      role="img"
      aria-label={svgLabel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerLeave={onPointerEnd}
    >
      <rect className="nmr-spectrum-page" x={0} y={0} width={geometry.width} height={plan.height} fill="#ffffff" />
      {fillPath ? <path className="nmr-curve-fill" d={fillPath} /> : null}
      <line className="lf-axis" x1={margin.left} y1={plan.baseY} x2={plotRight} y2={plan.baseY} />
      {axisTicks.map(({ x, length }) => (
        <line key={x} className="nmr-axis-tick" x1={round(x)} y1={plan.baseY} x2={round(x)} y2={plan.baseY + length} />
      ))}
      {curvePaths.map(({ key, className, d }) => <path key={key} className={className} d={d} strokeWidth={curveWidth?.normal} />)}
      {activeCurvePath ? <path className="lf-curve is-active" d={activeCurvePath} strokeWidth={curveWidth?.active} /> : null}
      {drawnPeaks.map((peak, index) => {
        const label = plan.labels.get(peak.key);
        const active = activePeakIds.has(peak.sourceId);
        // A line of a multiplet whose label stands on another of its lines: drawn and pointed at, but no stop of its own.
        const unlabeled = isUnlabeledPeak(peak.text);
        const peakClass = `lf-peak${active ? " is-active" : ""}${peak.estimated ? " is-estimated" : ""}`;
        const labelClass = `lf-peak-label nmr-strip-label${peak.estimated ? " is-estimated" : ""}${peak.variant === "alternative" ? " is-alternative" : ""}${peak.tier ? ` is-${peak.tier}` : ""}`;
        return (
          <g
            key={peak.key}
            className={peakClass}
            data-peak-id={peak.key}
            data-variant={peak.variant}
            {...(unlabeled ? {} : { tabIndex: 0, "aria-label": `${peak.spoken} ppm` })}
            onFocus={() => onHoverPeak?.(peak.sourceId)}
            onBlur={() => onHoverPeak?.(null)}
            onMouseEnter={() => onHoverPeak?.(peak.sourceId)}
            onMouseLeave={() => onHoverPeak?.(null)}
          >
            {/* The range an estimate's label leaves out is its tooltip. */}
            {estimateRange(peak.text) ? <title>{peak.text}</title> : null}
            {label ? (
              <>
                <polyline className="nmr-leader" fill="none" stroke={NMR_EXPORT_LOOK.leader.color} strokeWidth={NMR_EXPORT_LOOK.leader.width} pointerEvents="none"
                  points={label.leader.map((point) => `${round(point.x)},${round(point.y)}`).join(" ")} />
                <text
                  className={labelClass}
                  transform={`translate(${label.x} ${label.bottom}) rotate(-90)`}
                  x={0} y={nmrLabelBaselineOffset(extras.labelSize)}
                  data-strip-x={label.x} data-strip-bottom={label.bottom} data-strip-length={label.length} data-strip-row={label.row}
                  style={{ fontSize: extras.labelSize }} textAnchor="start"
                >
                  {/* The weight is also an attribute: the PDF writer's font preparation reads the attribute, not the class. */}
                  <tspan className="nmr-strip-number" fontWeight={NMR_EXPORT_LOOK.weights.number}>{label.parts.number}</tspan>
                  {label.parts.split ? <tspan className="nmr-strip-split">{` (${label.parts.split})`}</tspan> : null}
                  {label.parts.estimated ? <tspan className="nmr-strip-est"> est.</tspan> : null}
                  {label.parts.rest ? <tspan className="nmr-strip-rest">{label.parts.rest}</tspan> : null}
                </text>
              </>
            ) : null}
            {/* Wider transparent hit area covering the whole multiplet, so it is easy to hover; see `pointerAreas`. */}
            {areas[index]!.map(({ x, width }) => <rect key={x} className="lf-hit" x={x} y={plan.plotTop} width={width} height={plan.baseY - plan.plotTop} />)}
          </g>
        );
      })}
      {plan.ticks.map(({ tick, labelX }) => (
        <text key={`t${tick}`} className="lf-tick-label nmr-tick-label" x={labelX} y={plan.baseY + geometry.tickText.y}
          style={{ fontSize: extras.ppmSize }} textAnchor="middle">{tick}</text>
      ))}
      <text className="lf-axis-caption nmr-ppm" x={plan.ppm.x} y={plan.ppm.y} style={{ fontSize: extras.ppmSize }} textAnchor="end">ppm</text>
      {plan.noteY !== undefined ? (
        <text className="nmr-omitted-note" x={geometry.width / 2} y={plan.noteY} style={{ fontSize: NMR_TEXT_SIZE_PX }} textAnchor="middle">
          {omittedPeaksNote(plan.omitted, plan.omittedEstimated)}
        </text>
      ) : null}
      {(plan.estimateLines ?? []).map(({ y, text }, index) => (
        <text key={`e${index}`} className="nmr-estimated-list" x={geometry.width / 2} y={y} style={{ fontSize: NMR_TEXT_SIZE_PX }} textAnchor="middle">{text}</text>
      ))}
    </svg>
  );
}

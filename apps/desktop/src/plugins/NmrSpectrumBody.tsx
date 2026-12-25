import type { PointerEventHandler, Ref } from "react";

import type { SpectrumGeometry } from "./LinkedFigureSpectrum";
import { estimateRange, isUnlabeledPeak, NMR_TEXT_SIZE_PX } from "./nmrLook";
import { omittedPeaksNote, type NmrPlan } from "./nmrSpectrumPlan";

/**
 * The drawing of the spectrum in the NMR Prediction window's look: a white page, faint grid lines at
 * the ppm numbers, a very light fill under the curve, and above the plot the strip of shift labels,
 * upright, each with a thin line down to its peak. `SpectrumDrawing` computes the curves and the
 * plan (`planNmrSpectrum`); this only draws them, so the screen and a picture at the export's size
 * are one drawing with different numbers.
 */

export interface NmrSpectrumPeakDrawing {
  key: string;
  sourceId: string;
  variant: "primary" | "alternative";
  estimated: boolean;
  /** The text of the peak's label, for the accessible name. */
  text: string;
  /** Left and right ends of the multiplet, on the page. */
  minX: number;
  maxX: number;
  inPlot: boolean;
}

export interface NmrSpectrumBodyProps {
  geometry: SpectrumGeometry;
  plan: NmrPlan;
  peaks: readonly NmrSpectrumPeakDrawing[];
  activePeakIds: ReadonlySet<string>;
  curvePaths: readonly { key: string; className: string; d: string }[];
  activeCurvePath: string;
  fillPath: string;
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

export function NmrSpectrumBody({
  geometry, plan, peaks, activePeakIds, curvePaths, activeCurvePath, fillPath, curveWidth, svgLabel, observeFrequency,
  svgRef, onHoverPeak, onPointerDown, onPointerMove, onPointerEnd
}: NmrSpectrumBodyProps) {
  const { margin } = geometry;
  const extras = geometry.nmr!;
  const plotRight = geometry.width - margin.right;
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
      {plan.ticks.map(({ tick, x }) => (
        <line key={`g${tick}`} className="nmr-grid" x1={x} y1={plan.plotTop} x2={x} y2={plan.baseY} />
      ))}
      {fillPath ? <path className="nmr-curve-fill" d={fillPath} /> : null}
      <line className="lf-axis" x1={margin.left} y1={plan.baseY} x2={plotRight} y2={plan.baseY} />
      {curvePaths.map(({ key, className, d }) => <path key={key} className={className} d={d} strokeWidth={curveWidth?.normal} />)}
      {activeCurvePath ? <path className="lf-curve is-active" d={activeCurvePath} strokeWidth={curveWidth?.active} /> : null}
      {peaks.map((peak) => {
        if (!peak.inPlot) return null;
        const label = plan.labels.get(peak.key);
        const active = activePeakIds.has(peak.sourceId);
        // A line of a multiplet whose label stands on another of its lines: drawn and pointed at, but no stop of its own.
        const unlabeled = isUnlabeledPeak(peak.text);
        const peakClass = `lf-peak${active ? " is-active" : ""}${peak.estimated ? " is-estimated" : ""}`;
        const labelClass = `lf-peak-label nmr-strip-label${peak.estimated ? " is-estimated" : ""}${peak.variant === "alternative" ? " is-alternative" : ""}`;
        return (
          <g
            key={peak.key}
            className={peakClass}
            data-peak-id={peak.key}
            data-variant={peak.variant}
            {...(unlabeled ? {} : { tabIndex: 0, "aria-label": `${peak.text} ppm` })}
            onFocus={() => onHoverPeak?.(peak.sourceId)}
            onBlur={() => onHoverPeak?.(null)}
            onMouseEnter={() => onHoverPeak?.(peak.sourceId)}
            onMouseLeave={() => onHoverPeak?.(null)}
          >
            {/* The range an estimate's label leaves out is its tooltip. */}
            {estimateRange(peak.text) ? <title>{peak.text}</title> : null}
            {label ? (
              <>
                <polyline className="nmr-leader" fill="none" stroke="#9aa2a8" strokeWidth={1} pointerEvents="none"
                  points={label.leader.map((point) => `${round(point.x)},${round(point.y)}`).join(" ")} />
                <text
                  className={labelClass}
                  transform={`translate(${label.x} ${label.bottom}) rotate(-90)`}
                  x={0} y={round(extras.labelSize * CENTER_OF_DIGITS_EM)}
                  data-strip-x={label.x} data-strip-bottom={label.bottom} data-strip-length={label.length} data-strip-row={label.row}
                  style={{ fontSize: extras.labelSize }} textAnchor="start"
                >
                  {/* The weight is also an attribute: the PDF writer's font preparation reads the attribute, not the class. */}
                  <tspan className="nmr-strip-number" fontWeight={700}>{label.parts.number}</tspan>
                  {label.parts.estimated ? <tspan className="nmr-strip-est"> est.</tspan> : null}
                  {label.parts.rest ? <tspan className="nmr-strip-rest">{label.parts.rest}</tspan> : null}
                </text>
              </>
            ) : null}
            {/* Wider transparent hit area covering the whole multiplet, so it is easy to hover. */}
            <rect className="lf-hit" x={round(peak.minX - 6)} y={plan.plotTop} width={round(peak.maxX - peak.minX + 12)} height={plan.baseY - plan.plotTop} />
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

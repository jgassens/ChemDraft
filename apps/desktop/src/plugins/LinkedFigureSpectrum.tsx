import { useMemo, type PointerEventHandler, type Ref } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { annotationLabelBoxesOverlap, estimateAnnotationTextWidth, type AnnotationLabelBox } from "@chemdraft/layout-engine";
import type { PluginLinkedFigurePeak } from "@chemdraft/plugin-api";

import type { DisplaySpectrumPeak } from "./spectrumExport";
import type { NmrGeometryExtras } from "./nmrSpectrumGeometry";
import { NMR_EXPORT_SPECTRUM_GEOMETRY } from "./nmrSpectrumGeometry";
import { NmrSpectrumBody, type NmrSpectrumBodyProps, type SpectrumPoint } from "./NmrSpectrumBody";
import { confidenceTier, estimateRange, stripLabelParts, stripLabelText } from "./nmrLook";
import { planNmrSpectrum, rulerMarks, type NmrPlan } from "./nmrSpectrumPlan";

/** The one text size of a plugin report on the screen, in CSS pixels, for the code that measures
 * text. App.css has the same number as `--plugin-report-text-size`; a test ties the two. */
export const REPORT_TEXT_SIZE_PX = 12;

/** Where the parts of the spectrum go and how large its text is, in units of its viewBox. */
export interface SpectrumGeometry {
  width: number;
  height: number;
  margin: { top: number; right: number; bottom: number; left: number };
  /** Text sizes; `y` is the baseline below the axis, or in the drawing for the caption. */
  tickText: { size: number; y: number };
  captionText: { size: number; y: number };
  peakText: { size: number };
  labelRows: { first: number; count: number };
  /** Tallest the drawing may grow to, to give every peak label a row. Without it the height is fixed. */
  tallest?: number;
  /** Room kept free on each side of a peak label. */
  labelGap: number;
  /** Least room between two ppm numbers. Without it the axis has its usual step whatever fits. */
  tickGap?: number;
  /** Where the line above the spectrum starts, when the drawing contains it. */
  note?: { x: number; y: number };
  /** Set the width and height attributes too, so that one unit is one CSS pixel. */
  actualSize: boolean;
  /** Present for the spectrum of the NMR Prediction window: drawn in that window's look (`NmrSpectrumBody`). */
  nmr?: NmrGeometryExtras;
}

const LABEL_ROW_PITCH = 18;
const LABEL_HEADROOM = 26; // above the tallest peak, for its label
const EDGE_CLEARANCE = 4;
/** Size of the note's text and the step to its second line, in units of the export. */
const NOTE_TEXT_SIZE = 9.5;
const NOTE_LINE_PITCH = 11;
/** Most estimated peaks the second line names one by one. */
const MOST_NAMED_ESTIMATES = 6;

/** The copied and exported figure, whatever the size of the window. */
export const EXPORT_SPECTRUM_GEOMETRY: SpectrumGeometry = {
  width: 680, height: 240,
  margin: { top: 18, right: 18, bottom: 30, left: 18 },
  tickText: { size: 11, y: 12 }, captionText: { size: 11, y: 237 }, peakText: { size: 13 },
  labelRows: { first: 18, count: 10 }, labelGap: 2,
  note: { x: 18, y: 11 }, actualSize: false
};

/** Tallest the figure on the screen grows to for the rows its peak labels need. */
const MAX_SCREEN_HEIGHT = 600;

/** The figure on the screen at its real size: only the plot takes up a change of width, and the
 * height grows, up to a limit, with the rows the labels of crowded peaks need. */
export function screenSpectrumGeometry(width: number, height?: number): SpectrumGeometry {
  const size = REPORT_TEXT_SIZE_PX;
  const usual = Math.round(clamp(width * 240 / 680, 220, 440));
  const drawnHeight = height ?? usual;
  const margin = { top: 18, right: 18, bottom: 38, left: 18 };
  const lowestRow = drawnHeight - margin.bottom - size * 1.25 - 2;
  return {
    width, height: drawnHeight, margin,
    tickText: { size, y: 16 }, captionText: { size, y: drawnHeight - 6 }, peakText: { size },
    labelRows: { first: margin.top, count: Math.floor((lowestRow - margin.top) / LABEL_ROW_PITCH) + 1 },
    tallest: Math.max(usual, MAX_SCREEN_HEIGHT),
    // Wider than in the export: the screen's text font can be a little wider than the estimate.
    labelGap: 6, tickGap: 10, actualSize: true
  };
}

export function plotWidthOf({ width, margin }: SpectrumGeometry): number {
  return width - margin.left - margin.right;
}

/** Width of the plot in the copied and exported figure, which is also what the trace's detail is held to. */
const REFERENCE_PLOT_WIDTH = plotWidthOf(EXPORT_SPECTRUM_GEOMETRY);
/** Width of the line, in pixels, of the trace in the figure and when its peak is hovered. */
const CURVE_WIDTH_PX = 1.25;
const ACTIVE_CURVE_WIDTH_PX = 1.75;
/** Thinnest the line of the trace gets in a narrow window and still reads well. */
const LEAST_CURVE_WIDTH_PX = 0.75;

/** How finely the trace is drawn for a plot of `plotWidth` pixels over `rangePpm`. The figure used to
 * be a 680-unit drawing scaled to the window, so its least peak width and its sampling were fixed in
 * units of that drawing. Counted in ppm they are held to that at any narrower window, so the lines of a
 * multiplet stay apart; a wider plot keeps the pixel values it has always had. */
export function traceResolution(plotWidth: number, rangePpm: number, observeMHz: number | undefined): {
  halfWidthPpm: number; sampleStep: number;
} {
  const ppmPerPx = rangePpm / plotWidth;
  // In a plot narrower than the old drawing the floor is half a unit of that drawing, less than half a pixel.
  const floorPpm = MIN_HALF_WIDTH_PX * rangePpm / Math.max(plotWidth, REFERENCE_PLOT_WIDTH);
  // An unknown nucleus has no Hz-to-ppm conversion: draw the pixel-floor line width, not a 1H guess.
  const halfWidthPpm = Math.max(observeMHz === undefined ? 0 : LINE_HALF_WIDTH_HZ / observeMHz, floorPpm);
  // Oversample finely enough that a peak this sharp is caught (about 3 samples across its half-width), but no
  // finer than a quarter pixel (a quarter unit of the old drawing in a narrow window) so zoomed-in views stay cheap.
  const unitsPerPx = Math.min(1, plotWidth / REFERENCE_PLOT_WIDTH);
  const sampleStep = Math.max(0.25 * unitsPerPx, Math.min(1 * unitsPerPx, halfWidthPpm / ppmPerPx / 3));
  return { halfWidthPpm, sampleStep };
}

/** The widths of the trace's line on the screen: what the old scaled drawing came to, between a lower
 * limit and the line of a full-size figure. The export keeps its own style. */
export function curveWidths(width: number): { normal: number; active: number } {
  const scale = width / EXPORT_SPECTRUM_GEOMETRY.width;
  return {
    normal: clamp(CURVE_WIDTH_PX * scale, LEAST_CURVE_WIDTH_PX, CURVE_WIDTH_PX),
    active: clamp(ACTIVE_CURVE_WIDTH_PX * scale, LEAST_CURVE_WIDTH_PX * ACTIVE_CURVE_WIDTH_PX / CURVE_WIDTH_PX, ACTIVE_CURVE_WIDTH_PX)
  };
}

export interface SpectrumDrawingProps {
  nucleus: string;
  peaks: readonly DisplaySpectrumPeak[];
  /** Range of the axis in ppm. */
  view: { min: number; max: number };
  reversed: boolean;
  /** Observe frequency of the nucleus; undefined when the nucleus has no known ratio to 1H. */
  observeMHz: number | undefined;
  alternativeSuffix: string;
  /** The line above the spectrum, for a geometry that has a place for it. */
  note: string;
  activePeakIds: ReadonlySet<string>;
  /** The splitting each peak's label says, by the peak's key, as the Shifts table names it (the NMR look only). */
  splitNames?: ReadonlyMap<string, string>;
}

interface SpectrumInteraction {
  svgRef: Ref<SVGSVGElement>;
  onHoverPeak: (peakId: string | null) => void;
  onPointerDown: PointerEventHandler<SVGSVGElement>;
  onPointerMove: PointerEventHandler<SVGSVGElement>;
  onPointerEnd: PointerEventHandler<SVGSVGElement>;
}

/** What a peak's label says. A comparison value carries the marker of its method. In the NMR window's look a line
 * without a label of its own gets none from its comparison value either; every other figure prints the value. */
export function peakText(peak: Pick<DisplaySpectrumPeak, "variant" | "label" | "ofUnlabeledLine">, alternativeSuffix: string, nmrLook = false): string {
  if (nmrLook && peak.ofUnlabeledLine) return "";
  return peak.variant === "alternative" ? `${peak.label}${alternativeSuffix}` : peak.label;
}

/** The spectrum, for the screen and for the export: only `geometry` differs between them. */
export function SpectrumDrawing({
  nucleus, peaks: renderPeaks, view, reversed, observeMHz, alternativeSuffix, note, activePeakIds, splitNames, geometry: requested, interaction, onPlan
}: SpectrumDrawingProps & {
  geometry: SpectrumGeometry; interaction?: SpectrumInteraction;
  /** Told what the NMR look draws, as the values `NmrSpectrumBody` takes. A copy as objects reads the plan from here. */
  onPlan?: (body: NmrSpectrumBodyProps) => void;
}) {
  // The sampled curve depends on the plot's width alone; the height may grow below to give labels rows.
  const geometry = requested;
  const { margin } = geometry;
  const plotWidth = plotWidthOf(geometry);
  const xOf = (ppm: number): number => {
    const frac = (ppm - view.min) / (view.max - view.min || 1);
    return margin.left + (reversed ? 1 - frac : frac) * plotWidth;
  };

  // ---- realistic (summed pseudo-Voigt) spectrum -----------------------------------------------
  const { halfWidthPpm, sampleStep } = traceResolution(plotWidth, view.max - view.min, observeMHz);
  const renderPeakLayouts = useMemo(
    () =>
      renderPeaks.map((peak) => ({
        peak,
        lines: multipletLines(peak, observeMHz)
      })),
    [renderPeaks, observeMHz]
  );
  const spectrumLines = useMemo(
    () => {
      const lines = renderPeakLayouts.flatMap(({ peak, lines }) =>
        lines.map((line) => ({
          ppm: line.ppm,
          amp: Math.max(0.001, peak.intensity) * line.rel,
          peakId: peak.sourceId,
          style: curveStyleForPeak(peak)
        }))
      ).filter((line) => Number.isFinite(line.ppm) && Number.isFinite(line.amp));
      let maxAmplitude = 0;
      for (const line of lines) maxAmplitude = Math.max(maxAmplitude, line.amp);
      // A common scale cancels in normalization; avoid overflowing the sum of finite amplitudes.
      if (maxAmplitude > Number.MAX_VALUE / Math.max(1, lines.length)) {
        for (const line of lines) line.amp /= maxAmplitude;
      }
      return lines;
    },
    [renderPeakLayouts]
  );
  const envelope = useMemo(() => createSpectrumEnvelope(spectrumLines, halfWidthPpm), [spectrumLines, halfWidthPpm]);
  const sampled = useMemo(
    () => sampleStyledEnvelope(spectrumLines, view, reversed, halfWidthPpm, sampleStep, envelope, geometry),
    [spectrumLines, view.min, view.max, reversed, halfWidthPpm, sampleStep, envelope, geometry]
  );
  const hasVisibleLine = spectrumLines.some((line) => line.ppm >= view.min && line.ppm <= view.max);
  let offscreenScaleReference = 1e-9;
  for (const line of spectrumLines) offscreenScaleReference = Math.max(offscreenScaleReference, line.amp);
  const normalizationMax = hasVisibleLine ? sampled.max : offscreenScaleReference;
  // Label height comes from the true curve value at the peak's center ppm (independent of sampling).
  const nmrLook = geometry.nmr !== undefined;
  const labelPlan = useMemo(() => {
    // The NMR look places its labels in its own strip (`planNmrSpectrum`), after the curves are known.
    if (nmrLook) return { labels: new Map<string, AnnotationLabelBox>(), apexes: new Map<string, number>(), geometry, leftOut: [] as number[] };
    const requests = renderPeakLayouts.flatMap(({ peak, lines }) => {
      const x = xOf(peak.ppm);
      if (x < margin.left - 1 || x > margin.left + plotWidth + 1) return [];
      let apex = 0;
      for (const line of lines) apex = Math.max(apex, envelope(line.ppm).total);
      return [{
        key: peak.key,
        text: peakText(peak, alternativeSuffix),
        x, apex, intensity: peak.intensity, ppm: peak.ppm, estimated: peak.estimated === true
      }];
    });
    const plan = fitPeakLabels(requests, geometry, normalizationMax);
    if (!geometry.note) return { ...plan, leftOut: [] as number[] };
    // The note names the estimated peaks that crowding left without a label. Its second line takes
    // the room of the first label row, so the rows move down below it, and what is left out is
    // counted again for that placement.
    if (leftOutEstimates(requests, plan.labels).length === 0) return { ...plan, leftOut: [] as number[] };
    const lowered = fitPeakLabels(requests, withSecondNoteLine(geometry), normalizationMax);
    return { ...lowered, leftOut: leftOutEstimates(requests, lowered.labels) };
  }, [nmrLook, renderPeakLayouts, envelope, normalizationMax, alternativeSuffix, view.min, view.max, reversed, geometry]);
  const { labels: peakLabels, apexes, geometry: drawn, leftOut } = labelPlan;
  const leftOutNote = leftOutEstimatesNote(leftOut);
  const { ticks, step: tickStep } = placeTicks(view, xOf, drawn);
  // The span of each signal, worked out once for the plan and for the drawing.
  const spans = useMemo(
    () => new Map(renderPeakLayouts.map(({ peak, lines }) => [peak.key, signalSpan(xOf(peak.ppm), lines.map((line) => xOf(line.ppm)))])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [renderPeakLayouts, view.min, view.max, reversed, geometry]
  );
  const nmrPlan: NmrPlan | undefined = useMemo(() => {
    if (!nmrLook) return undefined;
    const peaks = renderPeakLayouts.flatMap(({ peak }) => {
      const x = xOf(peak.ppm);
      if (x < margin.left - 1 || x > margin.left + plotWidth + 1) return [];
      const { minX, maxX } = spans.get(peak.key)!;
      return [{
        key: peak.key, x, minX, maxX, text: peakText(peak, alternativeSuffix, true), split: splitNames?.get(peak.key), estimated: peak.estimated === true,
        ppm: peak.ppm, marker: peak.variant === "alternative" ? alternativeSuffix : ""
      }];
    });
    return planNmrSpectrum({ geometry, peaks, xs: sampled.xs, totals: sampled.totals, normalizationMax, ticks });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nmrLook, renderPeakLayouts, spans, sampled, normalizationMax, alternativeSuffix, splitNames, view.min, view.max, reversed, geometry]);
  const plotHeight = nmrPlan ? nmrPlan.baseY - nmrPlan.plotTop : drawn.height - margin.top - margin.bottom;
  const baseY = nmrPlan ? nmrPlan.baseY : margin.top + plotHeight;
  const heightScale = nmrPlan ? nmrPlan.heightScale : (plotHeight - LABEL_HEADROOM) / normalizationMax;
  const spectrumCurvePaths = useMemo(
    () => styledSpectrumPaths(sampled, heightScale, baseY),
    [sampled, heightScale, baseY]
  );
  const activeCurvePath = useMemo(() => {
    if (activePeakIds.size === 0) return "";
    const lines = spectrumLines.filter((line) => activePeakIds.has(line.peakId));
    const s = sampleEnvelope(lines, view, reversed, halfWidthPpm, sampleStep, geometry);
    return spectrumPathFrom(s.xs, s.totals, heightScale, baseY);
  }, [spectrumLines, activePeakIds, view.min, view.max, reversed, halfWidthPpm, sampleStep, heightScale, geometry, baseY]);
  // On the screen the width comes from here, as an attribute, and the sheet has none for the trace; the
  // export has no attribute and its own sheet draws 1.25.
  const curveWidth = drawn.actualSize ? curveWidths(drawn.width) : undefined;

  if (nmrPlan) {
    const peaks = renderPeakLayouts.map(({ peak }) => {
      const centerX = xOf(peak.ppm);
      const { minX, maxX } = spans.get(peak.key)!;
      const estimated = peak.estimated === true;
      const text = peakText(peak, alternativeSuffix, true);
      const split = stripLabelParts(text, estimated, splitNames?.get(peak.key)).split;
      return {
        key: peak.key, sourceId: peak.sourceId, variant: peak.variant, estimated, text,
        // An estimate's range is read with its text, which the short label leaves out.
        spoken: !split ? text : estimateRange(text) ? `${text}, ${split}` : stripLabelText(text, estimated, split),
        tier: peak.variant === "primary" ? confidenceTier(peak) : undefined,
        x: centerX, minX, maxX, inPlot: centerX >= margin.left - 1 && centerX <= margin.left + plotWidth + 1
      };
    });
    const totalPoints = spectrumPointsFrom(sampled.xs, sampled.totals, heightScale, baseY);
    // The area under the curve: along it, then back along the baseline.
    const fillPoints = totalPoints.length > 0
      ? [...totalPoints, { x: round(sampled.xs[sampled.xs.length - 1]!), y: round(baseY) }, { x: round(sampled.xs[0]!), y: round(baseY) }]
      : [];
    const fillPath = spectrumPathOf(fillPoints);
    const body: NmrSpectrumBodyProps = {
      geometry: drawn, plan: nmrPlan, axisTicks: rulerMarks(view, tickStep, xOf), peaks, activePeakIds,
      curvePaths: spectrumCurvePaths.map(({ key, style, d, points }) => ({ key, className: curveClassName(style), d, points })),
      activeCurvePath, fillPath, fillPoints, curveWidth,
      svgLabel: `Predicted ${formatNucleus(nucleus)} spectrum; scroll to zoom, drag to pan`,
      observeFrequency: observeMHz === undefined ? undefined : formatObserveFrequency(observeMHz),
      svgRef: interaction?.svgRef, onHoverPeak: interaction?.onHoverPeak, onPointerDown: interaction?.onPointerDown,
      onPointerMove: interaction?.onPointerMove, onPointerEnd: interaction?.onPointerEnd
    };
    onPlan?.(body);
    return <NmrSpectrumBody {...body} />;
  }
  return (
    <svg
      ref={interaction?.svgRef}
      className="lf-spectrum"
      {...(drawn.actualSize ? { width: drawn.width, height: drawn.height } : undefined)}
      viewBox={`0 0 ${drawn.width} ${drawn.height}`}
      data-observe-frequency-mhz={observeMHz === undefined ? undefined : formatObserveFrequency(observeMHz)}
      role="img"
      aria-label={`Predicted ${formatNucleus(nucleus)} spectrum; scroll to zoom, drag to pan`}
      onPointerDown={interaction?.onPointerDown}
      onPointerMove={interaction?.onPointerMove}
      onPointerUp={interaction?.onPointerEnd}
      onPointerLeave={interaction?.onPointerEnd}
    >
      <line className="lf-axis" x1={margin.left} y1={baseY} x2={margin.left + plotWidth} y2={baseY} />
      {drawn.note ? <text className="lf-spectrum-note" x={drawn.note.x} y={drawn.note.y}>{note}</text> : null}
      {drawn.note && leftOutNote ? (
        <text className="lf-spectrum-note" x={drawn.note.x} y={drawn.note.y + NOTE_LINE_PITCH}>{leftOutNote}</text>
      ) : null}
      {ticks.map(({ tick, x, labelX }) => (
        <g key={`t${tick}`}>
          <line className="lf-tick" x1={x} y1={baseY} x2={x} y2={baseY + 4} />
          <text className="lf-tick-label" x={labelX} y={baseY + drawn.tickText.y} style={{ fontSize: drawn.tickText.size }} textAnchor="middle">
            {tick}
          </text>
        </g>
      ))}
      {/* Curve layers share one normalization but retain provenance styling. */}
      {spectrumCurvePaths.map(({ key, style, d }) => (
        <path key={key} className={curveClassName(style)} d={d} strokeWidth={curveWidth?.normal} />
      ))}
      {activeCurvePath ? <path className="lf-curve is-active" d={activeCurvePath} strokeWidth={curveWidth?.active} /> : null}
      {renderPeakLayouts.map(({ peak, lines }) => {
        const label = peakLabels.get(peak.key);
        if (!label) return null;
        const apexY = baseY - (apexes.get(peak.key) ?? 0) * heightScale;
        return <line key={peak.key} className="lf-label-leader"
          x1={xOf(peak.ppm)} y1={apexY} x2={label.x + label.width / 2}
          y2={apexY < label.y ? label.y : label.y + label.height}
          stroke="#8a8f98" strokeWidth={0.6} pointerEvents="none" />;
      })}
      {renderPeakLayouts.map(({ peak, lines }) => {
        const centerX = xOf(peak.ppm);
        if (centerX < margin.left - 1 || centerX > margin.left + plotWidth + 1) return null;
        const active = activePeakIds.has(peak.sourceId);
        // Confidence never restyles the spectrum trace; it reads from the structure labels and
        // table instead (user direction, ADR-0025). Rule estimates stay visually distinct.
        const peakClass = `lf-peak${active ? " is-active" : ""}${peak.estimated ? " is-estimated" : ""}`;
        const labelClass = `lf-peak-label${peak.estimated ? " is-estimated" : ""}${peak.variant === "alternative" ? " is-alternative" : ""}`;
        let minX = centerX;
        let maxX = centerX;
        for (const line of lines) {
          const x = xOf(line.ppm);
          if (!Number.isFinite(x)) continue;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
        }
        const label = peakLabels.get(peak.key);
        const text = peakText(peak, alternativeSuffix);
        return (
          <g
            key={peak.key}
            className={peakClass}
            data-peak-id={peak.key}
            data-variant={peak.variant}
            data-line-count={lines.length}
            tabIndex={0}
            aria-label={`${text} ppm`}
            onFocus={() => interaction?.onHoverPeak(peak.sourceId)}
            onBlur={() => interaction?.onHoverPeak(null)}
            onMouseEnter={() => interaction?.onHoverPeak(peak.sourceId)}
            onMouseLeave={() => interaction?.onHoverPeak(null)}
          >
            {label ? (
              <>
                <rect className="lf-label-background" x={label.x} y={label.y}
                  width={label.width} height={label.height} fill="#fff" pointerEvents="none" />
                <text
                  className={labelClass} x={label.x + label.width / 2}
                  y={label.y + drawn.peakText.size}
                  style={{ fontSize: drawn.peakText.size }} textAnchor="middle"
                >
                  {text}
                </text>
              </>
            ) : null}
            {/* Wider transparent hit area covering the whole multiplet, so it is easy to hover. */}
            <rect className="lf-hit" x={round(minX - 6)} y={margin.top} width={round(maxX - minX + 12)} height={plotHeight} />
          </g>
        );
      })}
      <text className="lf-axis-caption" x={margin.left + plotWidth / 2} y={drawn.captionText.y} style={{ fontSize: drawn.captionText.size }} textAnchor="middle">
        δ (ppm){reversed ? " · high → low" : ""}
      </text>
    </svg>
  );
}

/** The spectrum in the NMR window's look at the size of the copied and exported picture: what Copy and Export
 * (SVG, PNG, PDF) draw for a figure in that look, from the same numbers as the screen. */
export function drawNmrSpectrumAtExportSize(props: SpectrumDrawingProps): SVGSVGElement {
  return drawSpectrumForExport(props, NMR_EXPORT_SPECTRUM_GEOMETRY);
}

/** The same drawing, with what it was drawn from: the values `NmrSpectrumBody` took, which a copy as objects is made of. */
export function drawNmrSpectrumForCopy(props: SpectrumDrawingProps): { svg: SVGSVGElement; plan: NmrSpectrumBodyProps | undefined } {
  let plan: NmrSpectrumBodyProps | undefined;
  const svg = drawSpectrumForExport(props, NMR_EXPORT_SPECTRUM_GEOMETRY, (body) => { plan = body; });
  return { svg, plan };
}

/** The spectrum drawn for the clipboard or a file. It is made at once, inside the click: a browser
 * accepts a clipboard write only then. */
export function drawSpectrumForExport(
  props: SpectrumDrawingProps, geometry: SpectrumGeometry = EXPORT_SPECTRUM_GEOMETRY, onPlan?: (body: NmrSpectrumBodyProps) => void
): SVGSVGElement {
  const host = document.createElement("div");
  const root = createRoot(host);
  flushSync(() => root.render(<SpectrumDrawing {...props} geometry={geometry} onPlan={onPlan} />));
  const svg = host.querySelector("svg")!.cloneNode(true) as SVGSVGElement;
  root.unmount();
  return svg;
}

interface PeakLabelRequest {
  key: string; text: string; x: number; intensity: number; ppm: number;
  /** The peak is an estimate. */
  estimated: boolean;
  /** Height of the peak's apex, in the units of the envelope. */
  apex: number;
}

/** The ppm values, ascending, of the estimated peaks in the plot that have no label. */
function leftOutEstimates(requests: readonly PeakLabelRequest[], labels: ReadonlyMap<string, AnnotationLabelBox>): number[] {
  return requests.filter((request) => request.estimated && !labels.has(request.key)).map((request) => request.ppm)
    .sort((a, b) => a - b);
}

/** The same geometry with its label rows below a second line of the note. */
function withSecondNoteLine(geometry: SpectrumGeometry): SpectrumGeometry {
  return { ...geometry, labelRows: { ...geometry.labelRows, first: geometry.labelRows.first + NOTE_LINE_PITCH } };
}

/** The second line of the exported note: which estimated peaks have no label, or how many. It names
 * them while there are few and the line fits the picture, and counts them otherwise. */
function leftOutEstimatesNote(ppms: readonly number[]): string | undefined {
  if (ppms.length === 0) return undefined;
  const values = [...new Set(ppms.map((ppm) => ppm.toFixed(2)))];
  const named = `· estimated, not labeled: ${values.join(", ")} ppm`;
  const fits = estimateAnnotationTextWidth(named, NOTE_TEXT_SIZE) <= EXPORT_SPECTRUM_GEOMETRY.width -
    EXPORT_SPECTRUM_GEOMETRY.margin.left - EXPORT_SPECTRUM_GEOMETRY.margin.right;
  return ppms.length <= MOST_NAMED_ESTIMATES && fits ? named : `· ${ppms.length} estimated peaks not labeled`;
}

/** Where the apex of a peak is in a geometry of its own height, when `normalizationMax` fills the plot. */
const apexYOf = (geometry: SpectrumGeometry, apex: number, normalizationMax: number): number => {
  const plotHeight = geometry.height - geometry.margin.top - geometry.margin.bottom;
  return geometry.margin.top + plotHeight - apex * ((plotHeight - LABEL_HEADROOM) / normalizationMax);
};

/** The labels of the peaks in the rows the geometry reserves for them. A geometry that may grow
 * (`tallest`) is made taller, a row at a time as the labels need them, until every label that could
 * fit the plot's width has a row or the limit is reached. */
function fitPeakLabels(requests: readonly PeakLabelRequest[], base: SpectrumGeometry, normalizationMax: number): {
  geometry: SpectrumGeometry; labels: Map<string, AnnotationLabelBox>; apexes: Map<string, number>;
} {
  const apexes = new Map(requests.map((request) => [request.key, request.apex]));
  const widthOf = (request: PeakLabelRequest) => estimateAnnotationTextWidth(request.text, base.peakText.size);
  const fitting = requests.filter((request) => widthOf(request) <= plotWidthOf(base));
  let geometry = base;
  for (;;) {
    const labels = placePeakLabels(requests.map((request) => ({ ...request, apexY: apexYOf(geometry, request.apex, normalizationMax) })), geometry);
    const missing = fitting.filter((request) => !labels.has(request.key)).length;
    const tallest = base.tallest ?? base.height;
    if (missing === 0 || geometry.height >= tallest) return { geometry, labels, apexes };
    // Each missing label needs at most one more row.
    geometry = screenSpectrumGeometry(base.width, Math.min(tallest, geometry.height + missing * LABEL_ROW_PITCH));
  }
}

/** Keep labels near their ppm and stagger vertically, within the rows the geometry reserves for them. */
function placePeakLabels(peaks: (PeakLabelRequest & { apexY: number })[], geometry: SpectrumGeometry): Map<string, AnnotationLabelBox> {
  const { margin, peakText: { size }, labelRows, labelGap } = geometry;
  const placed = new Map<string, AnnotationLabelBox>();
  const sorted = [...peaks].sort((a, b) =>
    b.intensity - a.intensity || a.ppm - b.ppm || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
  const rows = Array.from({ length: labelRows.count }, (_, index) => labelRows.first + index * LABEL_ROW_PITCH);
  const occupiedRows = rows.map(() => [] as AnnotationLabelBox[]);
  for (const peak of sorted) {
    const width = estimateAnnotationTextWidth(peak.text, size);
    if (width > plotWidthOf(geometry)) continue;
    const desiredTop = peak.apexY - 6 - size;
    const candidates = rows.map((y, index) => ({ y, index }))
      .sort((a, b) => Math.abs(a.y - desiredTop) - Math.abs(b.y - desiredTop) || a.y - b.y);
    for (const { y, index } of candidates) {
      const box = {
        x: clamp(peak.x - width / 2, margin.left, geometry.width - margin.right - width),
        y, width, height: size * 1.25
      };
      const clearance = { ...box, x: box.x - labelGap, y: box.y - 1, width: width + labelGap * 2, height: box.height + 2 };
      // Row spacing exceeds the label height plus clearance, so only this row can collide.
      const occupied = occupiedRows[index];
      if (occupied.some((other) => annotationLabelBoxesOverlap(clearance, other))) continue;
      placed.set(peak.key, box);
      occupied.push(box);
      break;
    }
  }
  return placed;
}

const MAX_MULTIPLET_LINES = 32;

// The trace is a summed line-profile envelope (not raw sticks) so it reads as an actual spectrum. The
// half-width must stay *narrower than a typical coupling* (7 Hz) or multiplets collapse into singlets:
// it is a physical ~0.9 Hz linewidth (ppm width = Hz / field) with only a small pixel floor, and the
// curve is oversampled (sub-pixel) so sharp peaks never fall between samples. The profile itself is a
// pseudo-Voigt — a Lorentzian core with a Gaussian-dominated base — because a pure Lorentzian's 1/(1+d²)
// tail leaves an identical wide flare at the base of every peak at this vertical scale.
const LINE_HALF_WIDTH_HZ = 0.9;
const MIN_HALF_WIDTH_PX = 0.5; // floor so a peak stays ≥ ~1px FWHM at full view without merging multiplets
const LORENTZIAN_FRACTION = 0.3; // pseudo-Voigt mix: 30% Lorentzian core, 70% Gaussian base

type CurveStyle = "trusted" | "estimated" | "alternative";
const CURVE_STYLES: readonly CurveStyle[] = ["trusted", "estimated", "alternative"];

interface SpectrumLine {
  ppm: number;
  amp: number;
  peakId: string;
  style: CurveStyle;
}

function curveStyleForPeak(peak: DisplaySpectrumPeak): CurveStyle {
  if (peak.variant === "alternative") return "alternative";
  // Confidence deliberately does not restyle the trace (ADR-0025); only method provenance does.
  return peak.estimated ? "estimated" : "trusted";
}

function curveClassName(style: CurveStyle): string {
  if (style === "trusted") return "lf-curve";
  // Orange identifies the provider's alternative estimate and keeps it separate from the primary.
  if (style === "alternative") return "lf-curve is-alternative";
  return `lf-curve is-${style}`;
}

/** From the leftmost to the rightmost line of a signal on the page, the signal's own center included. The window, the
 * picture, the pointer area and the label's line all take the signal's width from here. */
export function signalSpan(centerX: number, lineXs: readonly number[]): { minX: number; maxX: number } {
  let minX = centerX;
  let maxX = centerX;
  for (const x of lineXs) {
    if (!Number.isFinite(x)) continue;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  }
  return { minX, maxX };
}

/** First-order multiplet line positions (ppm) + relative heights for a peak. Sub-pixel at full view;
 *  they spread apart as you zoom in. Falls back to a single line when the pattern is too dense. */
export function multipletLines(
  peak: { ppm: number; couplings?: PluginLinkedFigurePeak["couplings"] },
  spectrometerMHz: number | undefined
): { ppm: number; rel: number }[] {
  if (!Number.isFinite(peak.ppm)) return [];
  // Without an observe frequency, J in Hz has no ppm spacing; show the resonance unsplit.
  if (spectrometerMHz === undefined) return [{ ppm: peak.ppm, rel: 1 }];
  const couplings = (peak.couplings ?? []).filter((coupling) =>
    Number.isFinite(coupling.jHz) && Number.isFinite(coupling.partnerCount)
  );
  const lineCount = couplings.reduce((n, coupling) => n * (coupling.partnerCount + 1), 1);
  if (couplings.length === 0 || lineCount > MAX_MULTIPLET_LINES) {
    return [{ ppm: peak.ppm, rel: 1 }];
  }
  let lines: { ppm: number; weight: number }[] = [{ ppm: peak.ppm, weight: 1 }];
  for (const coupling of couplings) {
    const offset = coupling.jHz / spectrometerMHz;
    const n = coupling.partnerCount;
    const next: { ppm: number; weight: number }[] = [];
    for (const line of lines) {
      for (let k = 0; k <= n; k += 1) {
        next.push({ ppm: line.ppm + (k - n / 2) * offset, weight: line.weight * binomial(n, k) });
      }
    }
    lines = next;
  }
  let maxWeight = 0;
  for (const line of lines) maxWeight = Math.max(maxWeight, line.weight);
  return lines.filter((line) => Number.isFinite(line.ppm)).map((line) => ({ ppm: line.ppm, rel: line.weight / maxWeight }));
}

function binomial(n: number, k: number): number {
  let result = 1;
  for (let i = 0; i < k; i += 1) {
    result = (result * (n - i)) / (i + 1);
  }
  return result;
}

/** Pseudo-Voigt line profile (normalized to 1 at d=0, 0.5 at d=±1): Lorentzian core, Gaussian base. */
function lineShape(d: number): number {
  const lorentzian = 1 / (1 + d * d);
  const gaussian = Math.exp(-Math.LN2 * d * d);
  return LORENTZIAN_FRACTION * lorentzian + (1 - LORENTZIAN_FRACTION) * gaussian;
}

interface EnvelopeHeight {
  total: number;
  byStyle: Record<CurveStyle, number>;
}

/** Index lines in ppm order, combining coincident lines into bins. Nearby sparse bins retain the
 * exact profile; narrow dense bins use its convergent series so clustered lines stay cheap too.
 * Distant bins use Lorentzian moments: unlike a cutoff, this preserves the long tails. At a
 * radius/distance <= 1/8, 20 moments leave less than double-precision rounding error; the Gaussian
 * beyond eight half-widths contributes less than 6e-20 of its amplitude. */
export function createSpectrumEnvelope(lines: readonly SpectrumLine[], halfWidthPpm: number): (ppm: number) => EnvelopeHeight {
  const finite = lines.filter((line) => Number.isFinite(line.ppm) && Number.isFinite(line.amp));
  const styles = CURVE_STYLES.filter((style) => finite.some((line) => line.style === style));
  const empty = (): EnvelopeHeight => ({ total: 0, byStyle: { trusted: 0, estimated: 0, alternative: 0 } });
  if (!Number.isFinite(halfWidthPpm) || halfWidthPpm <= 0) return empty;
  // Keep the original summation order for small figures, including their last rounding bit.
  if (finite.length <= 64) return (ppm) => {
    const result = empty();
    if (!Number.isFinite(ppm)) return result;
    for (const line of finite) {
      const height = line.amp * lineShape((ppm - line.ppm) / halfWidthPpm);
      result.total += height;
      result.byStyle[line.style] += height;
    }
    return result;
  };
  interface Bin {
    ppm: number;
    byStyle: Record<CurveStyle, number>;
  }
  interface Node {
    center: number;
    radius: number;
    moments: Record<CurveStyle, Float64Array>;
    start: number;
    end: number;
    children?: Node[];
  }
  const byPpm = new Map<number, Bin>();
  for (const line of finite) {
    let bin = byPpm.get(line.ppm);
    if (!bin) {
      bin = { ppm: line.ppm, byStyle: empty().byStyle };
      byPpm.set(line.ppm, bin);
    }
    bin.byStyle[line.style] += line.amp;
  }
  const bins = [...byPpm.values()].sort((a, b) => a.ppm - b.ppm);
  const momentCount = 20;
  const build = (start: number, end: number): Node => {
    const center = bins[start].ppm / 2 + bins[end - 1].ppm / 2;
    const radius = Math.max(center - bins[start].ppm, bins[end - 1].ppm - center);
    const moments = {
      trusted: new Float64Array(momentCount), estimated: new Float64Array(momentCount), alternative: new Float64Array(momentCount)
    };
    for (let index = start; index < end; index += 1) {
      const bin = bins[index];
      const offset = radius === 0 ? 0 : (bin.ppm - center) / radius;
      let power = 1;
      for (let degree = 0; degree < momentCount; degree += 1) {
        for (const style of styles) moments[style][degree] += bin.byStyle[style] * power;
        power *= offset;
      }
    }
    const node: Node = { center, radius, moments, start, end };
    if (end - start > 8 && radius > halfWidthPpm / 8) {
      const middle = Math.floor((start + end) / 2);
      node.children = [build(start, middle), build(middle, end)];
    }
    return node;
  };
  const root = build(0, bins.length);
  return (ppm) => {
    const result = empty();
    if (!Number.isFinite(ppm)) return result;
    const visit = (node: Node): void => {
      const distance = ppm - node.center;
      const far = Math.abs(distance) - node.radius > 8 * halfWidthPpm;
      if (node.radius <= halfWidthPpm / 8 || (far && node.radius <= Math.abs(distance) / 8)) {
        const d = distance / halfWidthPpm;
        const radius = node.radius / halfWidthPpm;
        const denominator = 1 + d * d;
        if (!Number.isFinite(denominator)) return;
        let real = d / denominator;
        let imaginary = -1 / denominator;
        const ratioReal = radius * real;
        const ratioImaginary = radius * imaginary;
        let gaussian = far ? 0 : Math.exp(-Math.LN2 * d * d);
        let previousGaussian = 0;
        const linear = 2 * Math.LN2 * d * radius;
        const quadratic = -2 * Math.LN2 * radius * radius;
        for (let degree = 0; degree < momentCount; degree += 1) {
          const profile = -LORENTZIAN_FRACTION * imaginary + (1 - LORENTZIAN_FRACTION) * gaussian;
          for (const style of styles) {
            result.byStyle[style] += profile * node.moments[style][degree];
          }
          const nextGaussian = (linear * gaussian + quadratic * previousGaussian) / (degree + 1);
          previousGaussian = gaussian;
          gaussian = nextGaussian;
          const nextReal = real * ratioReal - imaginary * ratioImaginary;
          imaginary = real * ratioImaginary + imaginary * ratioReal;
          real = nextReal;
        }
      } else if (node.children) {
        for (const child of node.children) visit(child);
      } else {
        for (let index = node.start; index < node.end; index += 1) {
          const bin = bins[index];
          const height = lineShape((ppm - bin.ppm) / halfWidthPpm);
          for (const style of styles) result.byStyle[style] += bin.byStyle[style] * height;
        }
      }
    };
    visit(root);
    for (const style of styles) result.total += result.byStyle[style];
    return result;
  };
}

/** Sample the summed line-profile envelope of `lines` across the plot at `step` px (sub-pixel so sharp
 *  peaks never fall between samples). Returns the pre-scale heights + their max, so the caller can
 *  normalize the tallest visible peak to fill the plot. */
function sampleEnvelope(
  lines: readonly { ppm: number; amp: number }[],
  view: { min: number; max: number },
  reversed: boolean,
  halfWidthPpm: number,
  step: number,
  geometry: SpectrumGeometry
): { xs: number[]; totals: number[]; max: number } {
  return sampleStyledEnvelope(
    lines.map((line) => ({ ...line, peakId: "", style: "trusted" })), view, reversed, halfWidthPpm, step, undefined, geometry
  );
}

interface StyledEnvelopeSample {
  xs: number[];
  totals: number[];
  max: number;
  byStyle: Record<CurveStyle, number[]>;
}

/** Sample all provenance styles in one traversal. This avoids repeating the line-profile work once
 * per curve layer while allowing estimated and alternative traces to retain distinct styling.
 * The NMR look also samples at the exact place of every line in the view: the tip of a narrow peak would
 * otherwise fall between two even steps, and equal peaks would not be drawn equally high. */
export function sampleStyledEnvelope(
  lines: readonly SpectrumLine[],
  view: { min: number; max: number },
  reversed: boolean,
  halfWidthPpm: number,
  step: number,
  envelope = createSpectrumEnvelope(lines, halfWidthPpm),
  geometry: SpectrumGeometry = EXPORT_SPECTRUM_GEOMETRY
): StyledEnvelopeSample {
  const left = geometry.margin.left;
  const plotWidth = plotWidthOf(geometry);
  const xs: number[] = [];
  const totals: number[] = [];
  const byStyle: Record<CurveStyle, number[]> = {
    trusted: [],
    estimated: [],
    alternative: []
  };
  if (![view.min, view.max, step].every(Number.isFinite) || step <= 0) return { xs, totals, max: 1e-9, byStyle };
  let max = 1e-9;
  const span = view.max - view.min || 1;
  const places: SamplePlace[] = [];
  for (let x = left; x <= left + plotWidth + step; x += step) {
    const frac = (x - left) / plotWidth;
    places.push({ x, ppm: view.min + (reversed ? 1 - frac : frac) * span });
  }
  for (const { x, ppm } of geometry.nmr ? withLinePlaces(places, lines, view, reversed, left, plotWidth) : places) {
    const { total, byStyle: styleTotals } = envelope(ppm);
    xs.push(x);
    totals.push(total);
    for (const style of CURVE_STYLES) byStyle[style].push(styleTotals[style]);
    if (total > max) max = total;
  }
  return { xs, totals, max, byStyle };
}

interface SamplePlace { x: number; ppm: number }

/** `steps` with the place of every line inside the view added, in order across the page, no place twice. A
 * line's own shift is kept where a step falls on it. A view without a line, or without a width, gives `steps`. */
function withLinePlaces(
  steps: SamplePlace[], lines: readonly { ppm: number }[], view: { min: number; max: number },
  reversed: boolean, left: number, plotWidth: number
): SamplePlace[] {
  if (!(view.max > view.min)) return steps;
  const exact = lines.filter((line) => line.ppm >= view.min && line.ppm <= view.max).map(({ ppm }) => {
    const frac = (ppm - view.min) / (view.max - view.min);
    return { x: left + (reversed ? 1 - frac : frac) * plotWidth, ppm };
  });
  if (exact.length === 0) return steps;
  const lineSet = new Set<SamplePlace>(exact);
  const merged: SamplePlace[] = [];
  for (const place of [...steps, ...exact].sort((a, b) => a.x - b.x)) {
    const last = merged.at(-1);
    if (!last || place.x - last.x > 1e-6) merged.push(place);
    else if (lineSet.has(place)) merged[merged.length - 1] = place;
  }
  return merged;
}

/** Keep the trace as the true summed envelope, but split it into contiguous provenance-styled
 * segments according to the dominant contribution at each sample. This mutes uncertain regions
 * without turning overlapping peaks into physically incorrect independent envelopes. */
function styledSpectrumPaths(
  sampled: StyledEnvelopeSample,
  heightScale: number,
  baseY: number
): { key: string; style: CurveStyle; d: string; points: SpectrumPoint[] }[] {
  if (sampled.xs.length === 0) return [];
  const dominantStyleAt = (index: number): CurveStyle => {
    let dominant: CurveStyle = "trusted";
    let height = -1;
    for (const style of CURVE_STYLES) {
      if (sampled.byStyle[style][index] > height) {
        dominant = style;
        height = sampled.byStyle[style][index];
      }
    }
    return dominant;
  };

  const paths: { key: string; style: CurveStyle; d: string; points: SpectrumPoint[] }[] = [];
  let style = dominantStyleAt(0);
  let start = 0;
  for (let index = 1; index < sampled.xs.length; index += 1) {
    const nextStyle = dominantStyleAt(index);
    if (nextStyle === style) continue;
    const points = spectrumPointsFrom(sampled.xs.slice(start, index + 1), sampled.totals.slice(start, index + 1), heightScale, baseY);
    paths.push({ key: `${style}-${paths.length}`, style, d: spectrumPathOf(points), points });
    start = index;
    style = nextStyle;
  }
  const lastPoints = spectrumPointsFrom(sampled.xs.slice(start), sampled.totals.slice(start), heightScale, baseY);
  paths.push({ key: `${style}-${paths.length}`, style, d: spectrumPathOf(lastPoints), points: lastPoints });
  return paths;
}

/** Build an SVG polyline `d` from sampled heights at a given value→pixel `scale`, along the baseline. */
function spectrumPathFrom(xs: readonly number[], totals: readonly number[], scale: number, baseY: number): string {
  return spectrumPathOf(spectrumPointsFrom(xs, totals, scale, baseY));
}

/** The points of a path as it is written, with one decimal. A copy of the spectrum as objects takes these same points. */
function spectrumPointsFrom(xs: readonly number[], totals: readonly number[], scale: number, baseY: number): SpectrumPoint[] {
  return xs.map((x, i) => ({ x: round(x), y: round(baseY - totals[i]! * scale) }));
}

function spectrumPathOf(points: readonly SpectrumPoint[]): string {
  return points.map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join("");
}

function axisTicks(min: number, max: number, step = niceStep((max - min) / 6)): number[] {
  const ticks: number[] = [];
  if (![min, max, step].every(Number.isFinite) || step <= 0) return ticks;
  for (let tick = Math.ceil(min / step) * step; tick <= max + 1e-9; tick += step) {
    const rounded = Math.round(tick * 100) / 100;
    if (Number.isFinite(rounded)) ticks.push(rounded);
    if (tick + step === tick) break;
  }
  return ticks;
}

interface PlacedTick { tick: number; x: number; labelX: number }

/** The ppm numbers of the axis, and the step between them. Where the geometry fits them, the step
 * grows until no two numbers touch, and a number at the end of the axis moves in rather than being
 * cut off. */
function placeTicks(view: { min: number; max: number }, xOf: (ppm: number) => number, geometry: SpectrumGeometry): { ticks: PlacedTick[]; step: number } {
  const { margin, tickText, tickGap } = geometry;
  const plotWidth = plotWidthOf(geometry);
  const place = (ticks: readonly number[]): PlacedTick[] => ticks.flatMap((tick) => {
    const x = xOf(tick);
    if (x < margin.left - 1 || x > margin.left + plotWidth + 1) return [];
    if (tickGap === undefined) return [{ tick, x, labelX: x }];
    const half = estimateAnnotationTextWidth(String(tick), tickText.size) / 2 + EDGE_CLEARANCE;
    return [{ tick, x, labelX: clamp(x, half, geometry.width - half) }];
  });
  if (tickGap === undefined) return { ticks: place(axisTicks(view.min, view.max)), step: niceStep((view.max - view.min) / 6) };
  const span = view.max - view.min;
  const intervals = clamp(Math.floor(plotWidth / 110), 6, 10);
  let step = niceStep(span / intervals);
  let ticks: PlacedTick[] = [];
  let ticksStep = step;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    // Numbers have at most two decimals, so a finer step would not be a round one.
    if (Math.abs(step * 100 - Math.round(step * 100)) < 1e-6) {
      ticks = place(axisTicks(view.min, view.max, step));
      ticksStep = step;
      const byX = [...ticks].sort((a, b) => a.labelX - b.labelX);
      const room = (a: PlacedTick, b: PlacedTick): number => b.labelX - a.labelX -
        (estimateAnnotationTextWidth(String(a.tick), tickText.size) + estimateAnnotationTextWidth(String(b.tick), tickText.size)) / 2;
      if (byX.every((tick, index) => index === 0 || room(byX[index - 1], tick) >= tickGap)) return { ticks, step };
    }
    step = niceStep(step * 1.01);
  }
  return { ticks: ticks.slice(0, 1), step: ticksStep };
}

function niceStep(rough: number): number {
  const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(rough, 1e-6))));
  return (
    [1, 2, 2.5, 5, 10].map((multiple) => multiple * magnitude).find((candidate) => candidate >= rough) ?? 10 * magnitude
  );
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

const SUPERSCRIPT_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";

/** Render a '<mass><element>' code with a superscript mass number (31P → ³¹P); anything else as is. */
export function formatNucleus(nucleus: string): string {
  const match = /^(\d+)([A-Z][a-z]?)$/.exec(nucleus);
  if (!match) return nucleus;
  return `${[...match[1]].map((digit) => SUPERSCRIPT_DIGITS[Number(digit)]).join("")}${match[2]}`;
}

export function formatObserveFrequency(frequencyMHz: number): string {
  return Number.isInteger(frequencyMHz) ? String(frequencyMHz) : frequencyMHz.toFixed(2);
}

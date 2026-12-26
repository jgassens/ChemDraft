import type { DocumentObject, GraphicObject, GroupObject, TextObject, TextSpan } from "@chemdraft/chem-core";
import { textStyleToObjectStyle } from "@chemdraft/chem-core";
import { nativeTextObjectSizeForText } from "@chemdraft/document-workflow-core";

import { nmrLabelBaselineOffset, nmrWrittenNumber, type NmrSpectrumBodyProps, type SpectrumPoint } from "./NmrSpectrumBody";
import { joinCurvePieces, simplifyCurve } from "./nmrCurveSimplify";
import { NMR_EXPORT_LOOK } from "./nmrExportLook";
import { NMR_AXIS_TICK_COLOR, NMR_CONFIDENCE_COLORS, NMR_TEXT_SIZE_PX } from "./nmrLook";
import { omittedPeaksNote } from "./nmrSpectrumPlan";
import { NMR_SPECTRUM_GROUP_ID, type NmrSpectrumSelection } from "./nmrSpectrumSelection";
import type { SpectrumNoteLayout } from "./spectrumExport";

/**
 * A copied spectrum as ordinary ChemDraft objects: what the picture draws, made of lines, paths and texts in one
 * group, so a paste can be taken apart, recolored and edited like anything else on the page. They are built from the
 * values the picture is drawn from (`NmrSpectrumBodyProps`, `SpectrumNoteLayout`) and the same colors and sizes
 * (`NMR_EXPORT_LOOK`), never from the picture, and use only object kinds and fields every version of ChemDraft reads.
 * The pointer's highlight is not copied.
 */

/** What a curve may move from the drawn line when points are left out, in units of the picture (pixels at its size). */
export const CURVE_TOLERANCE = 0.05;

const SOURCE = "chemdraft-native-art";
const nativeCompatibility = () => ({ sourceFormat: "chemdraft-native", warnings: [], unknown: {} });
const short = (value: number): number => Math.round(value * 100) / 100;

interface LineLook {
  color: string;
  width: number;
  dash?: string;
  opacity?: number;
  join?: "miter" | "round" | "bevel";
}

function frameOf(points: readonly SpectrumPoint[], pad: number): { x: number; y: number; width: number; height: number } {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return { x: short(x), y: short(y), width: short(Math.max(...xs) + pad - x), height: short(Math.max(...ys) + pad - y) };
}

/** Lines end square-cut, as the picture's do; the art engine would otherwise round them. */
const strokeStyle = (look: LineLook) => ({
  strokeColor: look.color, strokeWidth: look.width, fillColor: "none", strokeLineCap: "butt" as const,
  ...(look.dash ? { strokeDasharray: look.dash } : {}),
  ...(look.opacity !== undefined ? { opacity: look.opacity } : {}),
  ...(look.join ? { strokeLineJoin: look.join } : {})
});

class SpectrumObjectBuilder {
  readonly objects: DocumentObject[] = [];
  private count = 0;

  constructor(private readonly dy: number) {}

  private id(kind: string): string {
    this.count += 1;
    return `${NMR_SPECTRUM_GROUP_ID}-${kind}-${this.count}`;
  }

  private shifted(point: SpectrumPoint): SpectrumPoint {
    return { x: short(point.x), y: short(point.y + this.dy) };
  }

  /** A path of points, open and drawn with a line, or closed and filled. */
  polyline(points: readonly SpectrumPoint[], look: LineLook, fill?: { color: string; opacity: number }): void {
    if (points.length < 2) return;
    const nodes = points.map((point) => this.shifted(point));
    const object: GraphicObject = {
      id: this.id("path"), type: "graphic", rotation: 0,
      ...frameOf(nodes, Math.max(2, look.width)),
      style: {
        source: SOURCE, artToolCommandId: "tool.art.polyline",
        ...(fill
          // "none" as a color alone falls back to a dark line in the art engine, so the paint says it too.
          // The fill paint is full strength and fillOpacity alone makes the area pale: without a paint, a color change
          // would write one with that opacity in it, and the two would multiply.
          ? {
            strokeColor: "none", strokePaint: { kind: "none" as const }, strokeWidth: look.width, strokeLineCap: "butt" as const,
            fillColor: fill.color, fillOpacity: fill.opacity, fillMode: "solid",
            fillPaint: { kind: "solid" as const, color: fill.color, opacity: 1 }
          }
          : strokeStyle(look))
      },
      compatibility: nativeCompatibility(), graphicKind: "path",
      data: { artPathKind: "polyline", pathNodes: nodes.map((point) => ({ point })), pathClosed: fill !== undefined, artToolId: "polyline" }
    };
    this.objects.push(object);
  }

  line(from: SpectrumPoint, to: SpectrumPoint, look: LineLook): void {
    const [start, end] = [this.shifted(from), this.shifted(to)];
    this.objects.push({
      id: this.id("line"), type: "graphic", rotation: 0, ...frameOf([start, end], Math.max(2, look.width)),
      style: { source: SOURCE, artToolCommandId: "tool.art.line", ...strokeStyle(look) },
      compatibility: nativeCompatibility(), graphicKind: "path",
      data: { artPathKind: "line", lineStart: start, lineEnd: end, artToolId: "line" }
    });
  }

  /**
   * Separate short lines as one path of art. A path with gaps has no kind that moves, resizes and exports everywhere (a
   * stored outline does not follow its frame when it is resized, and CDXML leaves it out), so the path is one polyline:
   * each tick is drawn down and back up along itself, and the path goes from one tick to the next along `joinAt`, the
   * line the ticks hang from, which the axis is drawn over.
   */
  comb(ticks: readonly { x: number; from: number; to: number }[], look: LineLook): void {
    this.polyline(ticks.flatMap(({ x, from, to }) => [{ x, y: from }, { x, y: to }, { x, y: from }]), { ...look, join: "bevel" });
  }

  /**
   * A text, with its baseline starting at `at`. `anchor` says how the text stands at that point, as an SVG text does;
   * `turn` -90 sets it upward, which is how the strip of shift labels reads.
   */
  text(input: {
    text: string; spans?: TextSpan[]; at: SpectrumPoint; size: number; color: string;
    anchor?: "start" | "middle" | "end"; turn?: -90 | 0; weight?: number;
  }): void {
    const align = input.anchor === "middle" ? "center" : input.anchor === "end" ? "right" : "left";
    const share = align === "center" ? 0.5 : align === "right" ? 1 : 0;
    const objectStyle = {
      ...textStyleToObjectStyle({ fontSizePx: input.size, color: input.color, textAlign: align, ...(input.weight ? { fontWeight: input.weight } : {}) }),
      textBoxSizingMode: "auto"
    };
    const spans = input.spans ?? [{ text: input.text, script: "normal" as const, style: {} }];
    const { width, height } = nativeTextObjectSizeForText(input.text, objectStyle, { maxWidth: 100_000, spans });
    const at = this.shifted(input.at);
    // The box is turned about its center, so the baseline's start is put where it lands after the turn.
    const [x, y] = input.turn === -90
      ? [at.x - width / 2 - input.size + height / 2, at.y - height / 2 - width / 2]
      : [at.x - share * width, at.y - input.size];
    const object: TextObject = {
      id: this.id("text"), type: "text", x: short(x), y: short(y), width, height, rotation: input.turn ?? 0,
      style: objectStyle, compatibility: nativeCompatibility(), text: input.text, spans
    };
    this.objects.push(object);
  }
}

/**
 * The spans of a shift label: the number bold, the rest regular. The splitting is regular too: the PDF writer has no
 * face between 400 and 700, and Arial has none either, so the page looks as the picture does.
 */
function labelSpans(parts: { number: string; split?: string; estimated?: boolean; rest?: string }, text: string, hasTier: boolean): TextSpan[] {
  const { weights, label } = NMR_EXPORT_LOOK;
  const spans: TextSpan[] = [{ text: parts.number, script: "normal", style: { fontWeight: weights.number } }];
  if (parts.split) spans.push({ text: ` (${parts.split})`, script: "normal", style: { fontWeight: weights.rest } });
  // "est." is gray on a label without a confidence, and takes the label's color on the others.
  if (parts.estimated) spans.push({ text: " est.", script: "normal", style: { fontWeight: weights.rest, ...(hasTier ? {} : { color: label.estimatedColor }) } });
  if (parts.rest) spans.push({ text: parts.rest, script: "normal", style: { fontWeight: weights.rest } });
  // The spans always say what the label says; if they ever did not, the label would be one plain span.
  return spans.map((span) => span.text).join("") === text ? spans : [{ text, script: "normal", style: { fontWeight: weights.rest } }];
}

/**
 * The objects of a copied spectrum in one group, at the size of the picture, from its own corner, with the group
 * selected: ChemDraft's selection format, which a paste takes as it takes any copied selection.
 */
export function buildNmrSpectrumSelection(body: NmrSpectrumBodyProps, note: SpectrumNoteLayout): NmrSpectrumSelection {
  const { geometry, plan } = body;
  const extras = geometry.nmr!;
  const look = NMR_EXPORT_LOOK;
  const make = new SpectrumObjectBuilder(note.added);
  const plotRight = geometry.width - geometry.margin.right;

  if (body.fillPoints && body.fillPoints.length > 2) {
    // The area is the curve and the two corners on the baseline; only the curve loses points.
    const fillPoints = [...simplifyCurve(body.fillPoints.slice(0, -2), CURVE_TOLERANCE), ...body.fillPoints.slice(-2)];
    make.polyline(fillPoints, { color: look.fill.color, width: look.curve.width }, { color: look.fill.color, opacity: look.fill.opacity });
  }
  // The ticks come before the axis: the path that joins them runs along the baseline, and the axis is drawn over it.
  make.comb(body.axisTicks.map(({ x, length }) => ({ x: nmrWrittenNumber(x), from: plan.baseY, to: plan.baseY + length })),
    { color: NMR_AXIS_TICK_COLOR, width: look.tickWidth });
  make.line({ x: geometry.margin.left, y: plan.baseY }, { x: plotRight, y: plan.baseY }, look.axis);
  // The window draws the curve in pieces so that a signal can be pointed at; on the page it is one curve per color.
  const pieces = body.curvePaths.map((piece) => ({ alternative: /(^|\s)is-alternative(\s|$)/.test(piece.className), points: piece.points ?? [] }));
  for (const curve of joinCurvePieces(pieces)) {
    make.polyline(simplifyCurve(curve.points, CURVE_TOLERANCE), curve.alternative
      ? { color: look.alternativeCurve.color, width: look.curve.width, dash: look.alternativeCurve.dash, opacity: look.alternativeCurve.opacity, join: look.curve.join }
      : { color: look.curve.color, width: look.curve.width, join: look.curve.join });
  }
  for (const peak of body.peaks.filter((entry) => entry.inPlot)) {
    const label = plan.labels.get(peak.key);
    if (!label) continue;
    make.polyline(label.leader.map(({ x, y }) => ({ x: nmrWrittenNumber(x), y: nmrWrittenNumber(y) })), { color: look.leader.color, width: look.leader.width, join: "miter" });
    const color = peak.tier ? NMR_CONFIDENCE_COLORS[peak.tier]
      : peak.variant === "alternative" ? look.label.alternativeColor : look.label.color;
    make.text({
      text: label.text, spans: labelSpans(label.parts, label.text, peak.tier !== undefined),
      at: { x: label.x + nmrLabelBaselineOffset(extras.labelSize), y: label.bottom }, size: extras.labelSize, color, turn: -90
    });
  }
  for (const { tick, labelX } of plan.ticks) {
    make.text({ text: String(tick), at: { x: labelX, y: plan.baseY + geometry.tickText.y }, size: extras.ppmSize, color: look.tickLabelColor, anchor: "middle" });
  }
  make.text({ text: "ppm", at: plan.ppm, size: extras.ppmSize, color: look.tickLabelColor, anchor: "end" });
  if (plan.noteY !== undefined) {
    make.text({ text: omittedPeaksNote(plan.omitted, plan.omittedEstimated), at: { x: geometry.width / 2, y: plan.noteY },
      size: NMR_TEXT_SIZE_PX, color: look.omittedNoteColor, anchor: "middle" });
  }
  for (const { y, text } of plan.estimateLines ?? []) {
    make.text({ text, at: { x: geometry.width / 2, y }, size: NMR_TEXT_SIZE_PX, color: look.omittedNoteColor, anchor: "middle" });
  }
  // The note's baselines are in the picture's own frame, which starts `added` above the drawing, as the builder's own do.
  for (const line of note.lines) {
    make.text({ text: line.text, at: { x: note.x, y: line.y }, size: look.note.size, color: look.note.color });
  }

  const width = geometry.width;
  const height = plan.height + note.added;
  const group: GroupObject = {
    id: NMR_SPECTRUM_GROUP_ID, type: "group", x: 0, y: 0, width, height, rotation: 0, style: {},
    childObjectIds: make.objects.map((object) => object.id)
  };
  return {
    kind: "chemdraft-selection", version: 1, objects: [...make.objects, group], selectionIds: [group.id],
    bounds: { x: 0, y: 0, width, height, centerX: width / 2, centerY: height / 2 }
  };
}

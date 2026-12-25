import {
  annotationBondLines,
  annotationFrame,
  annotationHeteroLabels,
  estimateAnnotationTextWidth,
  fixedTextAnnotationWidth,
  layoutAtomAnnotationLabels,
  placeAnnotationsBesideAtoms,
  routeAtomAnnotationLeaders,
  type AnnotationLabelBox,
  type AnnotationHeteroLabel
} from "@chemdraft/layout-engine";

import { REPORT_TEXT_SIZE_PX } from "./LinkedFigureSpectrum";
import type { HostLinkedFigureStructure } from "./types";

/**
 * The annotated structure of a linked figure: its layout (pure) and its drawing. The layout keeps one
 * text size, the report's by default; the NMR Prediction window gives its own sizes, hydrogens on O, N,
 * S and P that its report is certain of, and may turn a long molecule upright to fit the width.
 */

export interface AtomShiftLabelPart {
  label: string;
  variant: "primary" | "alternative";
}

export interface LaidOutAtom {
  index: number;
  element: string;
  sx: number;
  sy: number;
  /** The atom letter with its hydrogens, where the report states them (`StructureLayoutOptions.hydrogens`). */
  hetero?: AnnotationHeteroLabel;
}

export interface LaidOutBond {
  lines: { x1: number; y1: number; x2: number; y2: number }[];
  /** SVG dash pattern of a dative bond, drawn as one dashed line; undefined for any other bond. */
  dash?: string;
  /** Moves the dash pattern to start where the first atom's label background ends. */
  dashOffset?: number;
}

export interface StructureLayoutOptions {
  /** Size of every text of the layout; the report's one size where left out. */
  fontSize?: number;
  /** Size the shift labels are drawn at, where it is a little under `fontSize`. */
  shiftFontSize?: number;
  /** The hydrogens each atom carries, by atom index, where the report is certain of them. Only O, N, S and P show them. */
  hydrogens?: ReadonlyMap<number, number>;
  /** A molecule that would have to shrink to fit the width stands upright instead, if that keeps its bonds longer. */
  allowUpright?: boolean;
  /** Each label stands right beside its atom, without a line, wherever there is room (`placeAnnotationsBesideAtoms`). */
  besideAtoms?: boolean;
}

/** Radius at full scale of the opaque disc behind a heteroatom label; it covers the bond's end. */
export const ATOM_BACKGROUND_RADIUS = 8;

/** Radius at full scale of the area around an atom that answers to the pointer. */
export const HOVER_RADIUS = 13;
export const LEAST_STRUCTURE_HEIGHT = 120;

/** Scale of the halo, background and hover area of an atom: an atom letter keeps its size, and what
 * lies around it too, while those of a bare vertex shrink with short bonds. */
export function vertexScale(atom: { element: string }, layout: { atomFontSize: number; fitScale: number }): number {
  return atom.element === "C" ? layout.fitScale : layout.atomFontSize / 15;
}

/** The hydrogens that are drawn: a count on an O, N, S or P atom. */
function drawnHydrogens(atom: { index: number; element: string }, options: StructureLayoutOptions): number | undefined {
  const count = options.hydrogens?.get(atom.index);
  return count !== undefined && count >= 1 && (atom.element === "O" || atom.element === "N" || atom.element === "S" || atom.element === "P")
    ? count : undefined;
}

/** What stands in the layout for an atom letter with hydrogens: as wide as the letter and its hydrogens will be. */
function provisionalLetters(atom: { index: number; element: string }, options: StructureLayoutOptions): string {
  const count = drawnHydrogens(atom, options);
  return count === undefined ? atom.element : `${atom.element}H${count > 1 ? count : ""}`;
}

export function annotatedStructure(
  structure: HostLinkedFigureStructure, shifts: ReadonlyMap<number, AtomShiftLabelPart[]>, options: StructureLayoutOptions = {}
) {
  return {
    atoms: structure.atoms.map((atom) => {
      const annotationParts = shifts.get(atom.index)?.map((part) => part.label);
      return { ...atom, element: provisionalLetters(atom, options), annotationParts, annotation: annotationParts?.join(" / ") };
    }),
    bonds: structure.bonds
  };
}

/** The width a structure is laid out for in a frame `width` wide (a layout is kept while a window is resized within it). */
export function structureLayoutWidth(
  structure: HostLinkedFigureStructure, shifts: ReadonlyMap<number, AtomShiftLabelPart[]>, width: number, options: StructureLayoutOptions = {}
): number {
  const placed = orientedStructure(structure, shifts, width, options);
  return fixedTextAnnotationWidth({
    ...annotatedStructure(placed.structure, shifts, options), width, fixedFontSize: options.fontSize ?? REPORT_TEXT_SIZE_PX
  });
}

/** The structure as it will be drawn: upright where that is chosen and keeps the bonds longer. */
function orientedStructure(
  structure: HostLinkedFigureStructure, shifts: ReadonlyMap<number, AtomShiftLabelPart[]>, width: number, options: StructureLayoutOptions
): { structure: HostLinkedFigureStructure; upright: boolean } {
  if (!options.allowUpright || structure.atoms.length < 2) return { structure, upright: false };
  const fontSize = options.fontSize ?? REPORT_TEXT_SIZE_PX;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { x, y } of structure.atoms) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const spanX = maxX - minX, spanY = maxY - minY;
  if (!(spanX > spanY * 1.25) || !(spanY >= 0)) return { structure, upright: false };
  const byIndex = new Map(structure.atoms.map((atom) => [atom.index, atom]));
  const lengths = structure.bonds.flatMap(({ from, to }) => {
    const a = byIndex.get(from), b = byIndex.get(to);
    return a && b ? [Math.hypot(a.x - b.x, a.y - b.y)] : [];
  }).filter((length) => length > 0).sort((a, b) => a - b);
  const unit = lengths[Math.floor(lengths.length / 2)] ?? 0;
  if (!(unit > 0)) return { structure, upright: false };
  // Bond length (in text sizes) each orientation allows in this width, beside the labels.
  const widths = structure.atoms.flatMap((atom) => {
    const parts = shifts.get(atom.index);
    return parts ? [estimateAnnotationTextWidth(parts.map((part) => part.label).join(" / "), fontSize)] : [];
  }).sort((one, other) => one - other);
  const labelRoom = options.besideAtoms
    // Labels beside their atoms take the usual label's width at the ends, not the one long label's: a small molecule
    // stays as it is drawn, whichever nucleus is shown.
    ? (widths[Math.floor(widths.length / 2)] ?? 0) + 16
    : (widths.at(-1) ?? 0) + 40;
  const room = Math.max(1, width - 2 * labelRoom);
  const flat = Math.min(4 * fontSize, room * unit / Math.max(spanX, 1e-9));
  const standing = Math.min(4 * fontSize, room * unit / Math.max(spanY, unit * 0.5));
  if (!(standing > flat * 1.3)) return { structure, upright: false };
  // A quarter turn about the middle keeps the drawing a rotation, never a reflection.
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return {
    upright: true,
    structure: { ...structure, atoms: structure.atoms.map((atom) => ({ ...atom, x: cx + (atom.y - cy), y: cy - (atom.x - cx) })) }
  };
}

/** Lay out declarative structure geometry with the shared annotation layout, its text at one size. */
export function layoutStructure(
  source: HostLinkedFigureStructure,
  shifts: ReadonlyMap<number, AtomShiftLabelPart[]>,
  routeLeaders: boolean,
  width: number,
  options: StructureLayoutOptions = {}
) {
  const fontSize = options.fontSize ?? REPORT_TEXT_SIZE_PX;
  const { structure } = orientedStructure(source, shifts, width, options);
  const placement = layoutAtomAnnotationLabels({
    ...annotatedStructure(structure, shifts, options), width, fixedFontSize: fontSize
  });
  const realElement = new Map(structure.atoms.map((atom) => [atom.index, atom.element]));
  const hetero = annotationHeteroLabels({
    atoms: placement.atoms.map((atom) => {
      const element = realElement.get(atom.index) ?? atom.element;
      const count = drawnHydrogens({ index: atom.index, element }, options);
      return { index: atom.index, x: atom.x, y: atom.y, element, ...(count !== undefined ? { hydrogens: count } : {}) };
    }),
    bonds: structure.bonds, fontSize
  });
  const atoms: LaidOutAtom[] = placement.atoms.map((atom) => ({
    index: atom.index, element: realElement.get(atom.index) ?? atom.element, sx: atom.x, sy: atom.y,
    ...(hetero.has(atom.index) ? { hetero: hetero.get(atom.index)! } : {})
  }));
  const byIndex = new Map(atoms.map((atom) => [atom.index, atom]));
  const bondLinesOf = new Map<HostLinkedFigureStructure["bonds"][number], LaidOutBond["lines"]>();
  const bonds: LaidOutBond[] = structure.bonds.flatMap((bond) => {
    const a = byIndex.get(bond.from);
    const b = byIndex.get(bond.to);
    if (!a || !b) return [];
    const lines = annotationBondLines({ x: a.sx, y: a.sy }, { x: b.sx, y: b.sy }, bond.dative ? 1 : bond.order, placement.fitScale);
    bondLinesOf.set(bond, lines);
    if (!bond.dative) return [{ lines }];
    const covered = (atom: LaidOutAtom) => atom.element === "C" ? 0 : ATOM_BACKGROUND_RADIUS * vertexScale(atom, placement);
    return [{ lines, ...dativeDash(lines[0], placement.fitScale, covered(a), covered(b)) }];
  });
  const shiftSize = options.shiftFontSize ?? placement.labelFontSize;
  const labelByIndex = new Map(placement.labels.map((label) => {
    const parts = shifts.get(label.index) ?? [];
    // The first and last part of each line, in one pass however many parts there are.
    const runs = new Map<number, { start: number; end: number }>();
    label.partLines.forEach((line, index) => {
      const run = runs.get(line);
      if (run) run.end = index + 1;
      else runs.set(line, { start: index, end: index + 1 });
    });
    const lines = [...runs.values()].map(({ start, end }) => {
      const text = parts.slice(start, end).map((part) => part.label).join(" / ");
      return { start, end, width: estimateAnnotationTextWidth(text, shiftSize) };
    });
    return [label.index, { ...label, lines }] as const;
  }));
  if (options.besideAtoms) {
    const ink = atoms.map((atom) => letterInk(atom, fontSize));
    const beside = placeAnnotationsBesideAtoms({
      atoms: atoms.map((atom, position) => ({ index: atom.index, x: atom.sx, y: atom.sy, letters: ink[position]! })),
      bonds: structure.bonds.map((bond) => ({ from: bond.from, to: bond.to, lines: bondLinesOf.get(bond) ?? [] })),
      labels: [...labelByIndex.values()].map((label) => ({
        index: label.index, width: Math.max(...label.lines.map((line) => line.width)), lineCount: label.lines.length
      })),
      fontSize: shiftSize, range: placement.range
    });
    for (const { index, x, y, width: labelWidth, height } of beside) Object.assign(labelByIndex.get(index)!, { x, y, width: labelWidth, height });
    const leaders = beside.flatMap(({ index, leader }) => (leader.length > 0 ? [{ index, points: leader }] : []));
    return { ...placement, atoms, bonds, labelByIndex, leaders, extents: extentsOf(leaders, ink.flat()) };
  }
  const routedLeaders = routeLeaders ? routeAtomAnnotationLeaders({
    ...placement, bonds: structure.bonds, bondLines: bonds.flatMap(bond => bond.lines)
  }) : undefined;
  for (const leader of routedLeaders ?? []) Object.assign(labelByIndex.get(leader.index)!, leader.label);
  const leaders = routedLeaders ?? placement.labels.map(label => ({
    index: label.index,
    points: [
      { x: byIndex.get(label.index)!.sx, y: byIndex.get(label.index)!.sy },
      { x: label.leaderX, y: label.leaderY }
    ]
  }));
  return { ...placement, atoms, bonds, labelByIndex, leaders, extents: extentsOf(leaders) };

  // Relocated labels and all detours belong to the frame, so a valid route is never clipped.
  function extentsOf(lines: readonly { points: readonly { x: number; y: number }[] }[], letters: readonly AnnotationLabelBox[] = []) {
    return {
      points: lines.flatMap((leader) => leader.points),
      boxes: [...labelByIndex.values(), ...letters, ...placement.atoms.map((atom) => {
        const half = Math.max(HOVER_RADIUS * vertexScale(atom, placement),
          atom.element === "C" ? 0 : estimateAnnotationTextWidth(atom.element, placement.atomFontSize) / 2);
        return { x: atom.x - half, y: atom.y - half, width: half * 2, height: half * 2 };
      })]
    };
  }
}

/** Height of capitals and digits, in text sizes. */
const CAP_HEIGHT_EM = 0.73;

/** The ink of what is written at an atom, on the page: its letter, or the letter and its hydrogens. */
function letterInk(atom: LaidOutAtom, fontSize: number): AnnotationLabelBox[] {
  if (atom.element === "C") return [];
  const runs = atom.hetero?.runs ?? [{ text: atom.element, x: 0, y: 0, textAnchor: "middle" as const, fontSize }];
  return runs.map((run) => {
    const width = estimateAnnotationTextWidth(run.text, run.fontSize);
    const start = run.textAnchor === "middle" ? run.x - width / 2 : run.textAnchor === "end" ? run.x - width : run.x;
    const height = run.fontSize * CAP_HEIGHT_EM;
    return { x: atom.sx + start, y: atom.sy + run.y - height / 2, width, height };
  });
}

export type StructureLayout = ReturnType<typeof layoutStructure>;

/** The SVG frame of a laid-out structure. */
export function structureFrame(layout: StructureLayout, width: number): ReturnType<typeof annotationFrame> {
  return annotationFrame({ ...layout.extents, width, minHeight: LEAST_STRUCTURE_HEIGHT });
}

/**
 * A dative bond's dash pattern: scaled with the figure like the bond gaps (3 units at full scale),
 * and fitted to the part of the line left visible between the label backgrounds at its ends
 * (`start` and `end` long), starting at the first one's edge. At most a sixth of that part, and
 * never so long that two dashes do not fit, so even a short bond shows at least two.
 */
function dativeDash(line: { x1: number; y1: number; x2: number; y2: number } | undefined, fitScale: number,
  start: number, end: number): { dash: string; dashOffset?: number } {
  const length = line ? Math.hypot(line.x2 - line.x1, line.y2 - line.y1) : 0;
  const round = (value: number) => Math.round(value * 100) / 100;
  const visible = length - start - end;
  if (!(visible >= 0.1)) {
    // Nothing useful is visible: the whole line's pattern, as drawn without backgrounds.
    const dash = Math.max(0.3, Math.min(3 * fitScale, length / 6));
    return { dash: `${round(dash)} ${round(dash * 0.8)}` };
  }
  // Two dashes and the gap between them take 2.8 dashes.
  const dash = round(Math.max(Math.min(0.3, visible / 2.8), Math.min(3 * fitScale, visible / 6)));
  const gap = round(dash * 0.8);
  const period = dash + gap;
  return { dash: `${dash} ${gap}`, ...(start > 0 && { dashOffset: round((period - start % period) % period) }) };
}

export interface StructureDrawingProps {
  layout: StructureLayout;
  frame: ReturnType<typeof annotationFrame>;
  atomShift: ReadonlyMap<number, AtomShiftLabelPart[]>;
  atomQuality: ReadonlyMap<number, "good" | "medium" | "rough">;
  activeAtoms: ReadonlySet<number>;
  onHoverAtom: (index: number | null) => void;
  /** Size the shift labels are drawn at, where it is not the layout's own. */
  shiftFontSize?: number;
}

/** The structure's SVG. */
export function StructureDrawing({ layout, frame, atomShift, atomQuality, activeAtoms, onHoverAtom, shiftFontSize }: StructureDrawingProps) {
  const shiftSize = shiftFontSize ?? layout.labelFontSize;
  return (
    <svg className="lf-structure" width={frame.width} height={frame.height}
      viewBox={`${frame.x} ${frame.y} ${frame.width} ${frame.height}`} role="img" aria-label="Predicted structure with shifts">
      {layout.leaders.map((leader) => (
        <polyline key={leader.index} className="lf-label-leader"
          points={leader.points.map(point => `${point.x},${point.y}`).join(" ")}
          fill="none" stroke="#8a8f98" strokeWidth={0.6} pointerEvents="none" />
      ))}
      {layout.bonds.map((bond, index) => (
        <g className={bond.dash ? "lf-bond is-dative" : "lf-bond"} key={`b${index}`}>
          {bond.lines.map((line, lineIndex) => (
            <line key={lineIndex} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} strokeDasharray={bond.dash}
              strokeDashoffset={bond.dashOffset} />
          ))}
        </g>
      ))}
      {layout.atoms.map((atom) => {
        const active = activeAtoms.has(atom.index);
        const shift = atomShift.get(atom.index);
        const annotation = layout.labelByIndex.get(atom.index);
        const isHetero = atom.element !== "C";
        const scale = vertexScale(atom, layout);
        return (
          <g
            key={`a${atom.index}`}
            className={active ? "lf-atom is-active" : "lf-atom"}
            data-atom-index={atom.index}
            onMouseEnter={() => onHoverAtom(atom.index)}
            onMouseLeave={() => onHoverAtom(null)}
          >
            {active ? <circle className="lf-atom-halo" cx={atom.sx} cy={atom.sy} r={12 * scale} /> : null}
            {isHetero ? (
              <>
                {atom.hetero ? (
                  <rect className="lf-atom-bg" x={atom.sx + atom.hetero.left - 2} y={atom.sy - layout.atomFontSize * 0.7}
                    width={atom.hetero.right - atom.hetero.left + 4} height={layout.atomFontSize * 1.4} rx={3} />
                ) : (
                  <circle className="lf-atom-bg" cx={atom.sx} cy={atom.sy} r={ATOM_BACKGROUND_RADIUS * scale} />
                )}
                {atom.hetero ? atom.hetero.runs.map((run, runIndex) => (
                  <text key={runIndex} className="lf-atom-label" x={atom.sx + run.x} y={atom.sy + run.y} data-atom-run={run.script}
                    style={{ fontSize: run.fontSize }} textAnchor={run.textAnchor} dy="0.35em">{run.text}</text>
                )) : (
                  <text className="lf-atom-label" x={atom.sx} y={atom.sy} style={{ fontSize: layout.atomFontSize }} textAnchor="middle" dominantBaseline="central">
                    {atom.element}
                  </text>
                )}
              </>
            ) : null}
            {shift && annotation ? (
              <>
                <rect className="lf-label-background" x={annotation.x} y={annotation.y}
                  width={annotation.width} height={annotation.height} fill="#fff" pointerEvents="none" />
                {annotation.lines.map((line, lineIndex) => (
                  <text
                    key={lineIndex}
                    className={`lf-shift-label${atomQuality.has(atom.index) ? ` is-${atomQuality.get(atom.index)}` : ""}`}
                    x={annotation.x}
                    y={annotation.y + shiftSize * (1 + lineIndex * 1.25)}
                    style={{ fontSize: shiftSize, fontFamily: "Arial, Helvetica, sans-serif" }}
                    textLength={line.width}
                    lengthAdjust="spacingAndGlyphs"
                    textAnchor="start"
                  >
                    {shift.slice(line.start, line.end).map((part, index) => (
                      <tspan
                        key={`${part.variant}-${part.label}-${index}`}
                        className={part.variant === "alternative" ? "lf-shift-alternative" : undefined}
                      >
                        {index > 0 ? " / " : ""}
                        {part.label}
                      </tspan>
                    ))}
                  </text>
                ))}
              </>
            ) : null}
            {/* Transparent hover target covering the vertex. */}
            <circle className="lf-hit" cx={atom.sx} cy={atom.sy} r={HOVER_RADIUS * scale} />
          </g>
        );
      })}
    </svg>
  );
}

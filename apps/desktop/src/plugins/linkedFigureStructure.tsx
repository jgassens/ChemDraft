import { type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import {
  annotationBondLines,
  annotationFrame,
  annotationLetterInk,
  estimateAnnotationTextWidth,
  fixedTextAnnotationWidth,
  layoutAnnotationSkeleton,
  layoutAtomAnnotationLabels,
  nativeFigureDrawingStyle,
  orientAnnotationAtoms,
  placeAnnotationsBesideAtoms,
  planNativeFigureMolecule,
  routeAtomAnnotationLeaders,
  type AnnotationLabelBox,
  type AnnotationHeteroLabel,
  type NativeFigureAtomLabel,
  type NativeFigureBond
} from "@chemdraft/layout-engine";

import { REPORT_TEXT_SIZE_PX } from "./LinkedFigureSpectrum";
import { parseReportedAtomLabel } from "./reportStructureGeometry";
import type { HostLinkedFigureBond, HostLinkedFigureStructure } from "./types";

/**
 * The annotated structure of a linked figure: its layout (pure) and its drawing. The layout keeps one
 * text size, the report's by default; the NMR Prediction window gives its own sizes, hydrogens on O, N,
 * S and P that its report is certain of, and may turn a long molecule upright to fit the width.
 */

export interface AtomShiftLabelPart {
  label: string;
  variant: "primary" | "alternative";
}

export type AtomLabelBackground =
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "rect"; x: number; y: number; width: number; height: number };

export interface LaidOutAtom {
  index: number;
  element: string;
  sx: number;
  sy: number;
  /** The atom's label as the shared figure plan lays it out (`planNativeFigureMolecule`): its letter with the
   * hydrogens the report states (`StructureLayoutOptions.hydrogens`), a mass number, a charge, a group. Painted as
   * planned, and the bonds end against these same runs. Not set for a bare carbon. */
  hetero?: AnnotationHeteroLabel;
  backgrounds?: AtomLabelBackground[];
  radicalDots?: { x: number; y: number; r: number }[];
}

export interface LaidOutBond {
  lines: { x1: number; y1: number; x2: number; y2: number }[];
  paths?: { d: string }[];
  polygons?: { points: string }[];
  strokeWidth?: number;
  stereo?: "either";
  /** SVG dash pattern of a dative bond's lines; undefined for any other bond. */
  dash?: string;
  /** Moves the dash pattern to start at the visible part after the first atom's label background. */
  dashOffset?: number;
  /** Painted after the atom backgrounds and before the letters. */
  clearOfLetters?: true;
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

/** What stands in the layout for an atom letter with hydrogens, only to estimate the skeleton's width: as wide as the letter and its hydrogens will be. */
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
  const oriented = orientedStructure(structure, shifts, width, options);
  return fixedTextAnnotationWidth({
    ...annotatedStructure(oriented, shifts, options), width, fixedFontSize: options.fontSize ?? REPORT_TEXT_SIZE_PX
  });
}

/** The structure as it will be drawn: upright where that is allowed and keeps the bonds longer. */
function orientedStructure(
  structure: HostLinkedFigureStructure, shifts: ReadonlyMap<number, AtomShiftLabelPart[]>, width: number, options: StructureLayoutOptions
): HostLinkedFigureStructure {
  if (!options.allowUpright) return structure;
  const fontSize = options.fontSize ?? REPORT_TEXT_SIZE_PX;
  const atoms = orientAnnotationAtoms({
    atoms: structure.atoms, bonds: structure.bonds, width, fontSize, besideAtoms: options.besideAtoms === true,
    labelWidths: structure.atoms.flatMap((atom) => {
      const parts = shifts.get(atom.index);
      return parts ? [estimateAnnotationTextWidth(parts.map((part) => part.label).join(" / "), fontSize)] : [];
    })
  });
  return atoms === structure.atoms ? structure : { ...structure, atoms: [...atoms] };
}

/**
 * The figure as a native molecule at the positions it is drawn: what `planNativeFigureMolecule` plans. A letter
 * with hydrogens the report states carries that count, every other letter is a literal one (no hydrogen is drawn
 * that the report does not state), and a bare carbon draws no label.
 */
function nativeFigureMolecule(atoms: readonly LaidOutAtom[], bonds: readonly HostLinkedFigureBond[], options: StructureLayoutOptions) {
  const nativeAtoms = atoms.map((atom) => {
    const identity = parseReportedAtomLabel(atom.element);
    const hydrogens = drawnHydrogens(atom, options);
    return {
      id: `a${atom.index}`, element: identity?.element ?? atom.element, x: atom.sx, y: atom.sy,
      formalCharge: identity?.charge ?? 0, ...(identity?.mass !== undefined ? { isotope: identity.mass } : {}),
      ...(identity?.radical ? { markRadicals: identity.radical } : {}),
      labelVisible: atom.element !== "C",
      ...(hydrogens !== undefined ? { hydrogenCount: hydrogens } : { labelLiteral: true })
    };
  });
  const nativeBonds: MoleculeBond[] = bonds.map((bond, index) => ({
    id: `b${index}`, fromAtomId: `a${bond.from}`, toAtomId: `a${bond.to}`,
    order: bond.order === 2 ? "double" : bond.order === 3 ? "triple" : "single",
    ...(bond.stereo ? { stereo: bond.stereo } : {}),
    ...(bond.dative || bond.bondStyle || bond.doubleBondSide ? {
      display: {
        ...(bond.bondStyle ? { bondStyle: bond.bondStyle } : bond.dative ? { bondStyle: "dashed" as const } : {}),
        ...(bond.doubleBondSide ? { doubleBondSide: bond.doubleBondSide } : {})
      }
    } : {})
  }));
  return {
    id: "figure", type: "molecule", x: 0, y: 0, width: 400, height: 400, rotation: 0, structureFormat: "smiles", structure: "",
    atoms: nativeAtoms, bonds: nativeBonds, superatoms: [], rGroups: [], style: {}
  } as unknown as MoleculeObject;
}

/** What the window draws of one bond that takes the shared plan: its ink as lines, polygons and paths. */
function laidOutBondFromPlan(
  bond: HostLinkedFigureBond, planned: NativeFigureBond, defaultStrokeWidth: number
): { laidOut: LaidOutBond; outline: NativeFigureBond["outline"] } {
  const inks = planned.inks;
  const lines = inks.flatMap((ink) => ink.lines.map(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 })));
  const paths = inks.flatMap((ink) => ink.paths.map(({ d }) => ({ d })));
  const polygons = inks.flatMap((ink) => ink.polygons.map(({ points }) => ({ points })));
  const strokeWidth = inks.flatMap((ink) => [...ink.lines, ...ink.paths]).at(0)?.strokeWidth ?? defaultStrokeWidth;
  return {
    outline: planned.outline,
    laidOut: {
      lines, strokeWidth, clearOfLetters: true,
      ...(bond.stereo ? { stereo: bond.stereo } : {}),
      ...(paths.length > 0 ? { paths } : {}),
      ...(polygons.length > 0 ? { polygons } : {})
    }
  };
}

function atomLabelBackgrounds(
  atom: LaidOutAtom, layout: { atomFontSize: number; fitScale: number }
): AtomLabelBackground[] {
  if (atom.element === "C" && !atom.hetero) return [];
  const ink = annotationLetterInk({ x: atom.sx, y: atom.sy, element: atom.element }, atom.hetero, layout.atomFontSize);
  if (atom.hetero && labelIsWide(atom.hetero, atom.element)) {
    return ink.map((box) => ({
      kind: "rect", x: box.x - 2, y: box.y - 1, width: box.width + 4, height: box.height + 2
    }));
  }
  const radius = (atom.hetero?.label ?? atom.element).length === 1 ? ATOM_BACKGROUND_RADIUS * vertexScale(atom, layout)
    : ink.reduce((widest, box) => Math.max(widest,
      ...[[box.x, box.y], [box.x + box.width, box.y], [box.x, box.y + box.height], [box.x + box.width, box.y + box.height]]
        .map(([x, y]) => Math.hypot(x! - atom.sx, y! - atom.sy))
    ), ATOM_BACKGROUND_RADIUS * vertexScale(atom, layout));
  return [{ kind: "circle", cx: atom.sx, cy: atom.sy, r: radius }];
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
  const structure = orientedStructure(source, shifts, width, options);
  const layoutInput = { ...annotatedStructure(structure, shifts, options), width, fixedFontSize: fontSize };
  // Labels beside their atoms are placed below, on the skeleton alone.
  const usual = options.besideAtoms ? undefined : layoutAtomAnnotationLabels(layoutInput);
  const placement = usual ?? layoutAnnotationSkeleton(layoutInput);
  const realElement = new Map(structure.atoms.map((atom) => [atom.index, atom.element]));
  const bare: LaidOutAtom[] = placement.atoms.map((atom) => ({
    index: atom.index, element: realElement.get(atom.index) ?? atom.element, sx: atom.x, sy: atom.y
  }));
  // Labels and bonds are planned once, together, at the window's own positions and text size; its text keeps
  // one size while the bonds shrink, so this plans at that size instead of scaling a finished picture.
  const nativeStyle = nativeFigureDrawingStyle(45 * placement.fitScale, fontSize);
  const native = nativeFigureMolecule(bare, structure.bonds, options);
  const figure = planNativeFigureMolecule(native, nativeStyle);
  const atoms: LaidOutAtom[] = bare.map((atom) => {
    const planned: NativeFigureAtomLabel | undefined = atom.element === "C" && !figure.labels.has(`a${atom.index}`)
      ? undefined : figure.labels.get(`a${atom.index}`);
    const labelled = planned ? {
      ...atom,
      hetero: {
        index: atom.index, label: planned.label, runs: planned.runs, left: planned.bounds.x, right: planned.bounds.x + planned.bounds.width
      }
    } : atom;
    const radicalDots = figure.radicalDots.filter((dot) => dot.atomId === `a${atom.index}`).map(({ x, y, r }) => ({ x, y, r }));
    return {
      ...labelled,
      backgrounds: atomLabelBackgrounds(labelled, placement),
      ...(radicalDots.length > 0 ? { radicalDots } : {})
    };
  });
  const byIndex = new Map(atoms.map((atom) => [atom.index, atom]));
  const bondLinesOf = new Map<HostLinkedFigureStructure["bonds"][number], LaidOutBond["lines"]>();
  const collisionPoints: { x: number; y: number }[] = [];
  const bonds: LaidOutBond[] = structure.bonds.flatMap((bond, bondIndex) => {
    const a = byIndex.get(bond.from);
    const b = byIndex.get(bond.to);
    if (!a || !b) return [];
    const planned = figure.bonds.get(`b${bondIndex}`);
    if (planned && !bond.dative && (bond.bondStyle || bond.stereo === "either")) {
      const { laidOut, outline } = laidOutBondFromPlan(bond, planned, nativeStyle.bondStrokeWidthPx);
      bondLinesOf.set(bond, outline);
      for (const line of outline) collisionPoints.push({ x: line.x1, y: line.y1 }, { x: line.x2, y: line.y2 });
      return [laidOut];
    }
    const lines = annotationBondLines({ x: a.sx, y: a.sy }, { x: b.sx, y: b.sy }, bond.dative ? 1 : bond.order, placement.fitScale);
    const backgrounds = [...a.backgrounds ?? [], ...b.backgrounds ?? []];
    const whole = lines.every((line) => {
      const pieces = visibleIntervals(line, backgrounds);
      return pieces.length === 1 && pieces[0]![1] - pieces[0]![0] >= 2;
    });
    if (!whole && planned) {
      const { laidOut, outline } = laidOutBondFromPlan(bond, planned, nativeStyle.bondStrokeWidthPx);
      bondLinesOf.set(bond, outline);
      for (const line of outline) collisionPoints.push({ x: line.x1, y: line.y1 }, { x: line.x2, y: line.y2 });
      return [{
        ...laidOut,
        ...(bond.dative ? { lines: laidOut.lines.slice(0, 1), ...dativeDash(laidOut.lines[0], placement.fitScale, 0, 0) } : {})
      }];
    }
    bondLinesOf.set(bond, lines);
    if (!bond.dative) return [{ lines }];
    const line = lines[0];
    const visible = line ? visibleIntervals(line, [...a.backgrounds ?? [], ...b.backgrounds ?? []])
      .reduce((sum, [from, to]) => sum + to - from, 0) : 0;
    return [{ lines, ...dativeDash(line, placement.fitScale,
      backgroundReach(line, a.backgrounds ?? [], true), line ? Math.hypot(line.x2 - line.x1, line.y2 - line.y1) - visible : 0) }];
  });
  const shiftSize = options.shiftFontSize ?? placement.labelFontSize;
  const labelByIndex = new Map((usual?.labels ?? placement.labels.map((label) => ({ ...label, x: 0, y: 0 }))).map((label) => {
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
  if (!usual) {
    const ink = atoms.map((atom) => [
      ...annotationLetterInk({ x: atom.sx, y: atom.sy, element: atom.element }, atom.hetero, fontSize),
      ...(atom.radicalDots ?? []).map((dot) => ({ x: dot.x - dot.r, y: dot.y - dot.r, width: dot.r * 2, height: dot.r * 2 }))
    ]);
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
    ...usual, bonds: structure.bonds, bondLines: bonds.flatMap(bond => bond.lines)
  }) : undefined;
  for (const leader of routedLeaders ?? []) Object.assign(labelByIndex.get(leader.index)!, leader.label);
  const leaders = routedLeaders ?? usual.labels.map(label => ({
    index: label.index,
    points: [
      { x: byIndex.get(label.index)!.sx, y: byIndex.get(label.index)!.sy },
      { x: label.leaderX, y: label.leaderY }
    ]
  }));
  return { ...placement, atoms, bonds, labelByIndex, leaders, extents: extentsOf(leaders, atoms.flatMap((atom) =>
    (atom.radicalDots ?? []).map((dot) => ({ x: dot.x - dot.r, y: dot.y - dot.r, width: dot.r * 2, height: dot.r * 2 })))) };

  // Relocated labels and all detours belong to the frame, so a valid route is never clipped.
  function extentsOf(lines: readonly { points: readonly { x: number; y: number }[] }[], letters: readonly AnnotationLabelBox[] = []) {
    return {
      points: [...lines.flatMap((leader) => leader.points), ...collisionPoints],
      boxes: [...labelByIndex.values(), ...letters, ...placement.atoms.map((atom) => {
        const half = Math.max(HOVER_RADIUS * vertexScale(atom, placement),
          atom.element === "C" ? 0 : estimateAnnotationTextWidth(atom.element, placement.atomFontSize) / 2);
        return { x: atom.x - half, y: atom.y - half, width: half * 2, height: half * 2 };
      })]
    };
  }
}

export type StructureLayout = ReturnType<typeof layoutStructure>;

/** The SVG frame of a laid-out structure. */
export function structureFrame(layout: StructureLayout, width: number): ReturnType<typeof annotationFrame> {
  return annotationFrame({ ...layout.extents, width, minHeight: LEAST_STRUCTURE_HEIGHT });
}

type BondLine = { x1: number; y1: number; x2: number; y2: number };

function backgroundInterval(line: BondLine, background: AtomLabelBackground): [number, number] | undefined {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  if (!(length > 0)) return undefined;
  const ux = (line.x2 - line.x1) / length, uy = (line.y2 - line.y1) / length;
  if (background.kind === "circle") {
    const dx = background.cx - line.x1, dy = background.cy - line.y1;
    const along = dx * ux + dy * uy, across = dx * uy - dy * ux;
    if (Math.abs(across) >= background.r) return undefined;
    const half = Math.sqrt(background.r * background.r - across * across);
    return [along - half, along + half];
  }
  let near = -Infinity, far = Infinity;
  for (const [at, min, max, step] of [
    [line.x1, background.x, background.x + background.width, ux],
    [line.y1, background.y, background.y + background.height, uy]
  ] as const) {
    if (Math.abs(step) < 1e-12) {
      if (at < min || at > max) return undefined;
      continue;
    }
    const first = (min - at) / step, second = (max - at) / step;
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
  }
  return far >= near ? [near, far] : undefined;
}

function backgroundReach(
  line: BondLine | undefined, backgrounds: readonly AtomLabelBackground[], fromStart: boolean
): number {
  if (!line) return 0;
  const directed = fromStart ? line : { x1: line.x2, y1: line.y2, x2: line.x1, y2: line.y1 };
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  return backgrounds.reduce((reach, background) => {
    const interval = backgroundInterval(directed, background);
    return interval && interval[1] > 0 ? Math.max(reach, Math.min(length, interval[1])) : reach;
  }, 0);
}

function visibleIntervals(line: BondLine, backgrounds: readonly AtomLabelBackground[]): [number, number][] {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  let pieces: [number, number][] = [[0, length]];
  for (const background of backgrounds) {
    const interval = backgroundInterval(line, background);
    if (!interval) continue;
    const [a, b] = interval;
    pieces = pieces.flatMap(([p, q]): [number, number][] => [[p, Math.min(q, a)], [Math.max(p, b), q]]);
  }
  return pieces.filter(([p, q]) => q - p > 0.05);
}

/**
 * A dative bond's dash pattern: scaled with the figure like the bond gaps (3 units at full scale),
 * and fitted to the part of the line left visible between the label backgrounds at its ends
 * (`start` at the first edge and `covered` long in total), starting at the first one's edge. At most a sixth of that
 * part, and never so long that two dashes do not fit, so even a short bond shows at least two.
 */
function dativeDash(line: { x1: number; y1: number; x2: number; y2: number } | undefined, fitScale: number,
  start: number, covered: number): { dash: string; dashOffset?: number } {
  const length = line ? Math.hypot(line.x2 - line.x1, line.y2 - line.y1) : 0;
  const round = (value: number) => Math.round(value * 100) / 100;
  const visible = length - covered;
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

/**
 * A label that is more than its element symbol (hydrogens, a mass number, a charge, a group): its background follows
 * its runs. A bare symbol, even of two letters (Cl, Pd), keeps its disc.
 */
function labelIsWide(label: AnnotationHeteroLabel, element: string): boolean {
  return label.runs.length > 1 || label.label !== element;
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

function BondShape({ bond }: { bond: LaidOutBond }) {
  return (
    <g className={bond.dash ? "lf-bond is-dative" : "lf-bond"}>
      {bond.polygons?.map((polygon, polygonIndex) => (
        <polygon key={`p${polygonIndex}`} points={polygon.points} fill="var(--cd-text-primary)" stroke="none" />
      ))}
      {bond.paths?.map((path, pathIndex) => (
        <path key={`w${pathIndex}`} d={path.d} fill="none" stroke="var(--cd-text-primary)" strokeWidth={bond.strokeWidth} />
      ))}
      {bond.lines.map((line, lineIndex) => (
        <line key={lineIndex} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} strokeWidth={bond.strokeWidth}
          strokeDasharray={bond.dash} strokeDashoffset={bond.dashOffset} />
      ))}
    </g>
  );
}

/**
 * The structure's SVG, painted in layers so no label background can cover a bond that ends clear of its
 * letters by itself: leaders, plain bonds, the atoms' highlights and backgrounds, those clear bonds, then
 * the letters, shift labels and hover targets. Bonds take no pointer events, so hovering works everywhere.
 */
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
      {layout.bonds.map((bond, index) => bond.clearOfLetters ? null : <BondShape key={`b${index}`} bond={bond} />)}
      {layout.atoms.map((atom) => {
        const isHetero = atom.element !== "C";
        const active = activeAtoms.has(atom.index);
        if (!isHetero && !active) return null;
        const scale = vertexScale(atom, layout);
        return (
          <g key={`g${atom.index}`} className="lf-atom-back" onMouseEnter={() => onHoverAtom(atom.index)} onMouseLeave={() => onHoverAtom(null)}>
            {active ? <circle className="lf-atom-halo" cx={atom.sx} cy={atom.sy} r={12 * scale} /> : null}
            {isHetero ? atom.backgrounds?.map((background, backgroundIndex) => background.kind === "circle" ? (
              <circle key={backgroundIndex} className="lf-atom-bg" cx={background.cx} cy={background.cy} r={background.r} />
            ) : (
              <rect key={backgroundIndex} className="lf-atom-bg" x={background.x} y={background.y}
                width={background.width} height={background.height} rx={3} />
            )) : null}
          </g>
        );
      })}
      <g className="lf-bonds-clear" pointerEvents="none">
        {layout.bonds.map((bond, index) => bond.clearOfLetters ? <BondShape key={`b${index}`} bond={bond} /> : null)}
      </g>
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
            {isHetero ? (
              atom.hetero ? atom.hetero.runs.map((run, runIndex) => (
                <text key={runIndex} className="lf-atom-label" x={atom.sx + run.x} y={atom.sy + run.y} data-atom-run={run.script}
                  style={{ fontSize: run.fontSize }} textAnchor={run.textAnchor} dy="0.35em">{run.text}</text>
              )) : (
                <text className="lf-atom-label" x={atom.sx} y={atom.sy} style={{ fontSize: layout.atomFontSize }} textAnchor="middle" dominantBaseline="central">
                  {atom.element}
                </text>
              )
            ) : null}
            {atom.radicalDots?.map((dot, dotIndex) => (
              <circle key={`r${dotIndex}`} className="lf-radical-dot" cx={dot.x} cy={dot.y} r={dot.r} fill="var(--cd-text-primary)" />
            ))}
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

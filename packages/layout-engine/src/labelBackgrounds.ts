import { annotationLetterInk, type AnnotationHeteroLabel } from "./annotationHeteroLabels";

/**
 * The opaque areas behind atom labels of an annotated structure, and how they cut the bonds that end
 * at them. Bonds stop at these areas, so the figure draws the same ends the layout measured.
 */

export type AtomLabelBackground =
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "rect"; x: number; y: number; width: number; height: number };

/** The scale facts of a laid-out structure that its atom backgrounds depend on. */
export interface AtomLabelBackgroundScale {
  atomFontSize: number;
  fitScale: number;
}

/** What the backgrounds of one atom are made from: its place, its element and the label planned for it. */
export interface AtomLabelBackgroundSource {
  element: string;
  sx: number;
  sy: number;
  hetero?: AnnotationHeteroLabel;
}

export interface BackgroundLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Radius at full scale of the opaque disc behind a heteroatom label; it covers the bond's end. */
const ATOM_BACKGROUND_RADIUS = 8;

/** Scale of the halo, background and hover area of an atom: an atom letter keeps its size, and what
 * lies around it too, while those of a bare vertex shrink with short bonds. */
export function vertexScale(atom: { element: string }, layout: AtomLabelBackgroundScale): number {
  return atom.element === "C" ? layout.fitScale : layout.atomFontSize / 15;
}

/**
 * A label that is more than its element symbol (hydrogens, a mass number, a charge, a group): its background follows
 * its runs. A bare symbol, even of two letters (Cl, Pd), keeps its disc.
 */
function labelIsWide(label: AnnotationHeteroLabel, element: string): boolean {
  return label.runs.length > 1 || label.label !== element;
}

export function atomLabelBackgrounds(atom: AtomLabelBackgroundSource, layout: AtomLabelBackgroundScale): AtomLabelBackground[] {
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

/** The stretch of a line, as distances from its start, that one background covers. */
export function backgroundInterval(line: BackgroundLine, background: AtomLabelBackground): [number, number] | undefined {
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

/** How far the backgrounds cover a line from its start (or from its end when `fromStart` is false). */
export function backgroundReach(
  line: BackgroundLine | undefined, backgrounds: readonly AtomLabelBackground[], fromStart: boolean
): number {
  if (!line) return 0;
  const directed = fromStart ? line : { x1: line.x2, y1: line.y2, x2: line.x1, y2: line.y1 };
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  return backgrounds.reduce((reach, background) => {
    const interval = backgroundInterval(directed, background);
    return interval && interval[1] > 0 ? Math.max(reach, Math.min(length, interval[1])) : reach;
  }, 0);
}

/** The parts of a line, as distances from its start, that no background covers. */
export function visibleIntervals(line: BackgroundLine, backgrounds: readonly AtomLabelBackground[]): [number, number][] {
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

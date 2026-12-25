import { measureTextRun } from "./textMetrics";

export interface AnnotationLabelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnnotationAtom {
  index: number;
  x: number;
  y: number;
  element: string;
  annotation?: string;
  /** The annotation's parts, for a layout with a fixed text size: it may set them in several lines. */
  annotationParts?: readonly string[];
}

/** Centered bond strokes for declarative annotation figures, scaled with the fitted drawing. */
export function annotationBondLines(
  a: { x: number; y: number },
  b: { x: number; y: number },
  order: number,
  fitScale = 1
): { x1: number; y1: number; x2: number; y2: number }[] {
  if (![a.x, a.y, b.x, b.y, order, fitScale].every(Number.isFinite)) return [];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;
  const gap = 3 * fitScale;
  const count = order >= 1 && order <= 3 ? order : 1;
  const offsets = count === 1 ? [0] : count === 2 ? [-gap / 2, gap / 2] : [-gap, 0, gap];
  const round = (value: number): number => Math.round(value * 10) / 10;
  return offsets.map((offset) => ({
    x1: round(a.x + nx * offset),
    y1: round(a.y + ny * offset),
    x2: round(b.x + nx * offset),
    y2: round(b.y + ny * offset)
  })).filter((line) => Object.values(line).every(Number.isFinite));
}

/** Arial/Helvetica bold advance, shared with the explicit SVG textLength on annotations.
 * A character-count reservation is unsuitable for leader endpoints: its empty trailing space
 * can be as wide as the actual text. Keep measurement and drawing on this same contract. */
export function estimateAnnotationTextWidth(text: string, fontSize: number): number {
  return measureTextRun(text, { fontSizePx: fontSize, fontWeight: 600 });
}

export function annotationLabelBoxesOverlap(a: AnnotationLabelBox, b: AnnotationLabelBox): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width &&
    a.y < b.y + b.height && b.y < a.y + a.height;
}

interface AnnotationLayoutInput {
  atoms: readonly AnnotationAtom[];
  bonds: readonly { from: number; to: number }[];
  width: number;
  height: number;
  padding?: number;
}

interface FittedAnnotationLayout {
  atoms: AnnotationAtom[];
  labels: (AnnotationLabelBox & { index: number; text: string; leaderX: number; leaderY: number })[];
  labelFontSize: number;
  atomFontSize: number;
  fitScale: number;
}

/** A layout whose text keeps one size. Its height follows from the molecule and its labels. */
export interface FixedTextAnnotationLayout extends FittedAnnotationLayout {
  /** Each label adds the line each of its parts is set in, counted from 0. */
  labels: (FittedAnnotationLayout["labels"][number] & { partLines: number[] })[];
  /** Horizontal limits of the labels; the router takes the same ones. */
  range: AnnotationRange;
}

/** Horizontal limits a label must keep to. */
export interface AnnotationRange { left: number; right: number }

/** Place annotations clear of vertices, element labels and bonds, then fit the complete drawing.
 * Text and geometry share the final scale, so fitting cannot introduce new collisions.
 *
 * With `fixedFontSize` the text keeps that size instead: the skeleton is scaled to suit the text
 * and the width, labels keep within the width, and the drawing is as tall as it needs to be
 * (`height` is not used). */
export function layoutAtomAnnotationLabels(input: AnnotationLayoutInput & { fixedFontSize?: undefined }): FittedAnnotationLayout;
export function layoutAtomAnnotationLabels(input: Omit<AnnotationLayoutInput, "height"> & { fixedFontSize: number }): FixedTextAnnotationLayout;
export function layoutAtomAnnotationLabels(
  input: Omit<AnnotationLayoutInput, "height"> & { height?: number; fixedFontSize?: number }
): FittedAnnotationLayout | FixedTextAnnotationLayout {
  return input.fixedFontSize === undefined
    ? layoutFittedAnnotations({ ...input, height: input.height ?? NaN })
    : layoutFixedTextAnnotations({ ...input, fixedFontSize: input.fixedFontSize });
}

function layoutFittedAnnotations(input: AnnotationLayoutInput): FittedAnnotationLayout {
  const padding = Number.isFinite(input.padding) ? input.padding! : 8;
  const finiteAtoms = input.atoms.filter((atom) =>
    Number.isFinite(atom.index) && Number.isFinite(atom.x) && Number.isFinite(atom.y)
  );
  if (finiteAtoms.length === 0 || !Number.isFinite(input.width) || !Number.isFinite(input.height)) {
    return { atoms: [], labels: [], labelFontSize: 14, atomFontSize: 15, fitScale: 1 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const atom of finiteAtoms) {
    minX = Math.min(minX, atom.x);
    minY = Math.min(minY, atom.y);
    maxX = Math.max(maxX, atom.x);
    maxY = Math.max(maxY, atom.y);
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const scale = Math.min((input.width - 68) / (spanX || 1), (input.height - 68) / (spanY || 1));
  const atoms = finiteAtoms.map((atom) => ({
    ...atom,
    x: (input.width - spanX * scale) / 2 + (atom.x - minX) * scale,
    y: (input.height - spanY * scale) / 2 + (atom.y - minY) * scale
  })).filter((atom) => Number.isFinite(atom.x) && Number.isFinite(atom.y));
  if (atoms.length === 0) return { atoms: [], labels: [], labelFontSize: 14, atomFontSize: 15, fitScale: 1 };
  const byIndex = new Map(atoms.map((atom) => [atom.index, atom]));
  const insideRing = annotationRingInteriorIndex(atoms, input.bonds);
  const bonds = input.bonds.flatMap((bond) => {
    const a = byIndex.get(bond.from);
    const b = byIndex.get(bond.to);
    return a && b ? [{ a, b }] : [];
  });
  const lengths = bonds.map(({ a, b }) => Math.hypot(a.x - b.x, a.y - b.y))
    .filter((length) => length > 0).sort((a, b) => a - b);
  const fontSize = Math.max(6.5, Math.min(14, (lengths[Math.floor(lengths.length / 2)] ?? 40) * 0.34));
  const atomBoxes = atoms.map((atom) => ({
    x: atom.x - Math.max(13, estimateAnnotationTextWidth(atom.element, 15) / 2 + 2),
    y: atom.y - 13,
    width: Math.max(26, estimateAnnotationTextWidth(atom.element, 15) + 4),
    height: 26
  }));
  const { labels, left, top, right, bottom } = placeAnnotations({
    atoms, bonds, insideRing, atomBoxes, scale: 1,
    center: { x: input.width / 2, y: input.height / 2 },
    sizeOf: (atom) => atom.annotation
      ? { width: estimateAnnotationTextWidth(atom.annotation, fontSize), height: fontSize * 1.25 } : undefined
  });
  const width = right - left;
  const height = bottom - top;
  const fitScale = Math.min(1, (input.width - padding * 2) / width, (input.height - padding * 2) / height);
  const project = (x: number, y: number) => ({
    x: (input.width - width * fitScale) / 2 + (x - left) * fitScale,
    y: (input.height - height * fitScale) / 2 + (y - top) * fitScale
  });
  return {
    atoms: atoms.map((atom) => ({ ...atom, ...project(atom.x, atom.y) })),
    labels: labels.map(({ atom: _atom, ...label }) => {
      const atom = byIndex.get(label.index)!;
      const leader = project(
        Math.max(label.x, Math.min(label.x + label.width, atom.x)),
        Math.max(label.y, Math.min(label.y + label.height, atom.y))
      );
      return {
        ...label, ...project(label.x, label.y), width: label.width * fitScale, height: label.height * fitScale,
        leaderX: leader.x, leaderY: leader.y
      };
    }),
    labelFontSize: fontSize * fitScale,
    atomFontSize: 15 * fitScale,
    fitScale
  };
}

interface PlacedAnnotation extends AnnotationLabelBox { index: number; text: string; atom: AnnotationAtom }

/** Put each label in the nearest free slot around its atom, clear of vertices, bonds, rings and
 * other labels; one without a free slot goes to a shelf. `scale` is the size of the clearances
 * relative to 15-unit atom labels. */
function placeAnnotations({ atoms, bonds, insideRing, atomBoxes, scale, center, sizeOf, range }: {
  atoms: readonly AnnotationAtom[];
  bonds: readonly { a: AnnotationAtom; b: AnnotationAtom }[];
  insideRing: (box: AnnotationLabelBox) => boolean;
  atomBoxes: readonly AnnotationLabelBox[];
  scale: number;
  center: { x: number; y: number };
  sizeOf: (atom: AnnotationAtom) => { width: number; height: number } | undefined;
  /** Keep labels between these limits, with shelves of several labels above and below. */
  range?: AnnotationRange;
}) {
  const atomIndex = obstacleIndex(atomBoxes, (box) => box);
  const bondIndex = obstacleIndex(bonds, ({ a, b }) => ({
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y)
  }));
  // Include exterior slots in the grid as well: the initial frame is no longer a hard boundary.
  // Keep extents incrementally for both shelf placement and the complete drawing's final fit.
  const labelCells = new Map<string, AnnotationLabelBox[]>();
  const cellKeys = (box: AnnotationLabelBox): string[] => {
    const keys: string[] = [];
    const left = Math.floor(box.x / 32);
    const right = Math.floor((box.x + box.width) / 32);
    const top = Math.floor(box.y / 32);
    const bottom = Math.floor((box.y + box.height) / 32);
    for (let x = left; x <= right; x += 1) {
      for (let y = top; y <= bottom; y += 1) keys.push(`${x},${y}`);
    }
    return keys;
  };
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  const include = (box: AnnotationLabelBox): void => {
    left = Math.min(left, box.x);
    top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  };
  for (const box of atomBoxes) include(box);
  const labels: PlacedAnnotation[] = [];
  const add = (atom: AnnotationAtom, box: AnnotationLabelBox): void => {
    labels.push({ ...box, index: atom.index, text: atom.annotation ?? "", atom });
    include(box);
    for (const key of cellKeys(box)) {
      const cell = labelCells.get(key) ?? [];
      cell.push(box);
      labelCells.set(key, cell);
    }
  };
  const unplaced: { atom: AnnotationAtom; width: number; height: number }[] = [];
  for (const atom of atoms) {
    const size = sizeOf(atom);
    if (!size) continue;
    const { width, height } = size;
    const angle = Math.atan2(atom.y - center.y, atom.x - center.x);
    let box: AnnotationLabelBox | undefined;
    for (let ring = 0; ring < 5 && !box; ring += 1) {
      for (let step = 0; step < 16; step += 1) {
        const direction = angle + step * Math.PI / 8;
        const radius = 16 * scale + ring * (height + 5 * scale);
        const x = atom.x + Math.cos(direction) * (radius + width / 2) - width / 2;
        const candidate = {
          x: range ? Math.max(range.left, Math.min(range.right - width, x)) : x,
          y: atom.y + Math.sin(direction) * (radius + height / 2) - height / 2,
          width,
          height
        };
        const clearance = {
          x: candidate.x - 3 * scale, y: candidate.y - 3 * scale, width: width + 6 * scale, height: height + 6 * scale
        };
        // Prefer nearby exterior slots even beyond the initial frame; the complete drawing is
        // fitted below. Constraining slots to that frame used to push numbers inside rings.
        if (!insideRing(clearance) && !atomIndex(clearance, (other) => annotationLabelBoxesOverlap(clearance, other)) &&
            !cellKeys(clearance).some((key) => labelCells.get(key)?.some((other) => annotationLabelBoxesOverlap(clearance, other))) &&
            !bondIndex(clearance, ({ a, b }) => segmentIntersectsBox(a, b, clearance))) {
          box = candidate;
          break;
        }
      }
    }
    if (!box && range) {
      unplaced.push({ atom, width, height });
      continue;
    }
    // An unbounded shelf guarantees even coincident atoms or long comparison labels can be placed.
    add(atom, box ?? { x: atom.x - width / 2, y: bottom + 6, width, height });
  }
  if (range) {
    const upper = unplaced.filter(({ atom }) => atom.y < center.y);
    const lower = unplaced.filter(({ atom }) => atom.y >= center.y);
    for (const { item, box } of shelveAnnotations(upper, range, top - 6 * scale, -1, scale)) add(item.atom, box);
    for (const { item, box } of shelveAnnotations(lower, range, bottom + 6 * scale, 1, scale)) add(item.atom, box);
  }
  return { labels, left, top, right, bottom };
}

/** Rows of labels outward from `edge`, each label as near below or above its atom as its row allows. */
function shelveAnnotations<T extends { atom: AnnotationAtom; width: number; height: number }>(
  items: readonly T[], range: AnnotationRange, edge: number, direction: 1 | -1, scale: number
): { item: T; box: AnnotationLabelBox }[] {
  if (items.length === 0) return [];
  let tallest = 0;
  for (const { height } of items) tallest = Math.max(tallest, height);
  const pitch = tallest + 6 * scale;
  const gap = 6 * scale;
  const rows: { x: number; width: number }[][] = [];
  const nearest = (row: readonly { x: number; width: number }[], wanted: number, width: number): number | undefined => {
    const last = Math.max(range.left, range.right - width);
    let best: number | undefined;
    for (const x of [wanted, ...row.flatMap((other) => [other.x + other.width + gap, other.x - gap - width])]) {
      if (x < range.left - 1e-9 || x > last + 1e-9) continue;
      if (row.some((other) => x < other.x + other.width + gap - 1e-9 && other.x < x + width + gap - 1e-9)) continue;
      if (best === undefined || Math.abs(x - wanted) < Math.abs(best - wanted)) best = x;
    }
    return best;
  };
  return [...items].sort((a, b) => a.atom.x - b.atom.x || a.atom.index - b.atom.index).map((item) => {
    const { width, height } = item;
    const wanted = Math.max(range.left, Math.min(range.right - width, item.atom.x - width / 2));
    let choice = { row: rows.length, x: wanted, cost: rows.length * pitch * 2 };
    // Labels come in order of x, so the last rows are the ones with room.
    for (let row = Math.max(0, rows.length - 12); row < rows.length; row += 1) {
      const x = nearest(rows[row], wanted, width);
      if (x === undefined) continue;
      const cost = Math.abs(x - wanted) + row * pitch * 2;
      if (cost < choice.cost) choice = { row, x, cost };
    }
    (rows[choice.row] ??= []).push({ x: choice.x, width });
    const y = direction > 0 ? edge + choice.row * pitch : edge - choice.row * pitch - height;
    return { item, box: { x: choice.x, y, width, height } };
  });
}

/** Bond length, in text sizes, at which a skeleton looks right beside its labels. */
export const NATURAL_BOND_LENGTH_EM = 4;
/** Shortest bond, in text sizes, accepted to leave room for labels at the sides. */
const SHORT_BOND_LENGTH_EM = 2.4;

/** Tallest drawing a fixed text size may make, in pixels. A skeleton that would be taller is
 * scaled down to this, as a fixed-size frame would scale it. Also keeps every grid index and
 * coordinate far inside the range where whole numbers count exactly. */
const MAX_DRAWING_HEIGHT = 12000;
/** Widest drawing that keeping atom letters apart may ask for. The box of the figure scrolls
 * sideways beyond its own width, so a wider drawing is possible but not without a limit. */
const MAX_LEGIBLE_WIDTH = 3000;
/** Up to this many atom letters are compared in pairs; more are compared along their bonds. */
const MAX_LETTERS_COMPARED_IN_PAIRS = 1500;

/** The least scale (pixels per unit of the source drawing) at which no two atom letters of the
 * fixed size touch, so that bonds between them stay visible. Letters that would touch even at
 * `natural` are left as drawn: no scale a drawing can have separates them. */
function legibleSkeletonScale(
  atoms: readonly AnnotationAtom[], bonds: readonly { from: number; to: number }[], fontSize: number, natural: number
): number {
  const letters = atoms.filter((atom) => atom.element !== "C");
  const widths = new Map(letters.map((atom) => [atom.index, estimateAnnotationTextWidth(atom.element, fontSize)]));
  const gap = fontSize * 0.4;
  const needY = fontSize * 1.25 + gap;
  let needed = 0;
  const compare = (a: AnnotationAtom, b: AnnotationAtom): void => {
    const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
    const needX = (widths.get(a.index)! + widths.get(b.index)!) / 2 + gap;
    // Apart sideways or apart in height, whichever takes less.
    const scale = Math.min(dx > 0 ? needX / dx : Infinity, dy > 0 ? needY / dy : Infinity);
    if (Number.isFinite(scale) && scale <= natural && scale > needed) needed = scale;
  };
  if (letters.length <= MAX_LETTERS_COMPARED_IN_PAIRS) {
    for (let i = 0; i < letters.length; i += 1) {
      for (let j = i + 1; j < letters.length; j += 1) compare(letters[i], letters[j]);
    }
  } else {
    const lettersByIndex = new Map(letters.map((atom) => [atom.index, atom]));
    for (const { from, to } of bonds) {
      const a = lettersByIndex.get(from), b = lettersByIndex.get(to);
      if (a && b && a !== b) compare(a, b);
    }
  }
  return needed;
}

/** What a fixed text size asks of a molecule before its width is known. */
function fixedTextPlan(input: { atoms: readonly AnnotationAtom[]; bonds: readonly { from: number; to: number }[]; fixedFontSize: number }) {
  const { fixedFontSize: fontSize } = input;
  const atoms = input.atoms.filter((atom) => [atom.index, atom.x, atom.y].every(Number.isFinite));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { x, y } of atoms) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const spanX = maxX - minX, spanY = maxY - minY;
  const byIndex = new Map(atoms.map((atom) => [atom.index, atom]));
  const lengths = input.bonds.flatMap(({ from, to }) => {
    const a = byIndex.get(from), b = byIndex.get(to);
    const length = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    return length > 0 && Number.isFinite(length) ? [length] : [];
  }).sort((a, b) => a - b);
  // Without bonds, spread the atoms as evenly as bonded ones.
  const unit = lengths[Math.floor(lengths.length / 2)] ??
    (Math.max(spanX, spanY) / Math.max(1, Math.sqrt(atoms.length) - 1) || 1);
  return {
    atoms, minX, minY, spanX, spanY, unit,
    /** Size of clearances, halos and bond gaps that suits the text; see `placeAnnotations`. */
    textScale: fontSize / 15,
    natural: NATURAL_BOND_LENGTH_EM * fontSize / unit,
    /** Least scale at which atom letters stay apart; never above `natural`. */
    legible: legibleSkeletonScale(atoms, input.bonds, fontSize, NATURAL_BOND_LENGTH_EM * fontSize / unit),
    drawable: atoms.length > 0 && Number.isFinite(spanX) && Number.isFinite(spanY)
  };
}

function wrapAnnotation(atom: AnnotationAtom, fontSize: number, available: number) {
  if (!atom.annotation) return undefined;
  const parts = atom.annotationParts?.length ? atom.annotationParts : [atom.annotation];
  const most = Math.max(available * 0.45, fontSize * 9);
  const lines: string[] = [];
  const partLines = parts.map((part) => {
    const joined = lines.length ? `${lines[lines.length - 1]} / ${part}` : part;
    if (lines.length && estimateAnnotationTextWidth(joined, fontSize) <= most) lines[lines.length - 1] = joined;
    else lines.push(part);
    return lines.length - 1;
  });
  let width = 0;
  for (const line of lines) width = Math.max(width, estimateAnnotationTextWidth(line, fontSize));
  return { partLines, height: lines.length * fontSize * 1.25, width };
}

/** The width a fixed-text layout is made for in a frame `width` wide. A wider frame than the
 * molecule needs changes nothing, and a narrower one changes it in steps, so a layout can be kept
 * while a window is resized. */
export function fixedTextAnnotationWidth(input: {
  atoms: readonly AnnotationAtom[]; bonds: readonly { from: number; to: number }[]; width: number; fixedFontSize: number; padding?: number;
}): number {
  const plan = fixedTextPlan(input);
  if (!plan.drawable || !Number.isFinite(input.width)) return input.width;
  const padding = input.padding ?? 8;
  let widestLabel = 0, widestPart = 0;
  for (const atom of plan.atoms) {
    widestLabel = Math.max(widestLabel, wrapAnnotation(atom, input.fixedFontSize, input.width - padding * 2)?.width ?? 0);
    for (const part of atom.annotationParts ?? (atom.annotation ? [atom.annotation] : [])) {
      widestPart = Math.max(widestPart, estimateAnnotationTextWidth(part, input.fixedFontSize));
    }
  }
  const ample = Math.ceil(plan.spanX * plan.natural + 2 * (widestLabel + padding + 40 * plan.textScale));
  // A single number or word wider than the frame cannot be set in lines: the drawing is then wider.
  const least = Math.ceil(widestPart + padding * 2);
  return Math.max(least, ample <= input.width ? ample : Math.floor(input.width / 16) * 16);
}

type FixedTextInput = Omit<AnnotationLayoutInput, "height"> & { fixedFontSize: number };

/** The scaled skeleton of a drawing with a fixed text size, and how each label is set in lines. */
function fixedTextSkeleton(input: FixedTextInput) {
  const fontSize = input.fixedFontSize;
  const padding = Number.isFinite(input.padding) ? input.padding! : 8;
  const plan = fixedTextPlan(input);
  const { textScale } = plan;
  const emptyRange = { left: padding, right: input.width - padding };
  const sizes = new Map<number, ReturnType<typeof wrapAnnotation>>();
  const empty = { atoms: [] as AnnotationAtom[], sizes, fitScale: textScale, range: emptyRange, textScale, frameWidth: input.width, height: 0, vertexWidth: (): number => 0 };
  if (!plan.drawable || !Number.isFinite(input.width)) return empty;
  const vertexWidth = (atom: AnnotationAtom, scale: number): number =>
    Math.max(26 * scale, atom.element === "C" ? 0 : estimateAnnotationTextWidth(atom.element, fontSize) + 4 * textScale);
  let widestVertex = 0;
  for (const atom of plan.atoms) widestVertex = Math.max(widestVertex, vertexWidth(atom, textScale));
  // The skeleton takes up the change of width: natural bonds where there is room, shorter ones to
  // leave room for labels at the sides, and never wider or, unless the bonds get short, much
  // taller than the frame.
  const short = SHORT_BOND_LENGTH_EM * fontSize / plan.unit;
  const across = (room: number): number => plan.spanX > 0 ? Math.max(0, room) / plan.spanX : Infinity;
  const upright = (width: number): number => plan.spanY > 0 ? Math.max(360, width) / plan.spanY : Infinity;
  // Whatever the frame, the drawing is no taller than this and, to keep atom letters apart, no wider
  // than the box can scroll.
  const tallest = plan.spanY > 0 ? MAX_DRAWING_HEIGHT / plan.spanY : Infinity;
  const legible = Math.max(0, Math.min(
    plan.legible, tallest, across(MAX_LEGIBLE_WIDTH - 2 * padding - widestVertex)
  ));
  const fitTo = (width: number) => {
    const range = { left: padding, right: width - padding };
    const inner = range.right - range.left;
    const wrapped = new Map(plan.atoms.map((atom) => [atom.index, wrapAnnotation(atom, fontSize, inner)]));
    const widths = [...wrapped.values()].flatMap((size) => size ? [size.width] : []).sort((a, b) => a - b);
    const besideLabels = across(inner - 2 * ((widths[Math.floor(widths.length / 2)] ?? 0) + 16 * textScale));
    const scale = Math.min(plan.natural, across(inner - widestVertex), Math.max(short, Math.min(besideLabels, upright(width))));
    return { width, range, sizes: wrapped, scale };
  };
  let fit = fitTo(input.width);
  // Letters that would touch are kept apart by a wider drawing, which the box scrolls sideways.
  if (fit.scale < legible) fit = fitTo(Math.max(input.width, Math.ceil(plan.spanX * legible + widestVertex + 2 * padding)));
  const { range } = fit;
  const frameWidth = fit.width;
  const scale = Math.min(Math.max(fit.scale, legible), tallest);
  const atoms = plan.atoms.map((atom) => ({
    ...atom,
    x: (frameWidth - plan.spanX * scale) / 2 + (atom.x - plan.minX) * scale,
    y: (atom.y - plan.minY) * scale
  })).filter((atom) => Number.isFinite(atom.x) && Number.isFinite(atom.y));
  if (atoms.length === 0) return { ...empty, range };
  // Bond gaps, halos and hover areas shrink with bonds too short for them; the text does not.
  const fitScale = Math.max(0.05, Math.min(textScale, plan.unit * scale / 45));
  return { atoms, sizes: fit.sizes, fitScale, range, textScale, frameWidth, height: plan.spanY * scale, vertexWidth };
}

/** A drawing with a fixed text size before its labels have places: for a caller that places them itself. */
export interface AnnotationSkeleton {
  atoms: AnnotationAtom[];
  /** Each label's text, its size, and the line each of its parts is set in, counted from 0. */
  labels: { index: number; text: string; width: number; height: number; partLines: number[] }[];
  labelFontSize: number;
  atomFontSize: number;
  fitScale: number;
  range: AnnotationRange;
}

/** The atoms and label sizes `layoutAtomAnnotationLabels` works with for a fixed text size, without placing a label. */
export function layoutAnnotationSkeleton(input: FixedTextInput): AnnotationSkeleton {
  const { atoms, sizes, fitScale, range } = fixedTextSkeleton(input);
  return {
    atoms, fitScale, range, labelFontSize: input.fixedFontSize, atomFontSize: input.fixedFontSize,
    labels: atoms.flatMap((atom) => {
      const size = sizes.get(atom.index);
      return size ? [{ index: atom.index, text: atom.annotation ?? "", ...size }] : [];
    })
  };
}

function layoutFixedTextAnnotations(input: FixedTextInput): FixedTextAnnotationLayout {
  const fontSize = input.fixedFontSize;
  const { atoms, sizes, fitScale, range, textScale, frameWidth, height: skeletonHeight, vertexWidth } = fixedTextSkeleton(input);
  if (atoms.length === 0) return { atoms: [], labels: [], labelFontSize: fontSize, atomFontSize: fontSize, fitScale, range };
  const byIndex = new Map(atoms.map((atom) => [atom.index, atom]));
  const placed = placeAnnotations({
    atoms, scale: textScale, range,
    bonds: input.bonds.flatMap(({ from, to }) => {
      const a = byIndex.get(from), b = byIndex.get(to);
      return a && b ? [{ a, b }] : [];
    }),
    insideRing: annotationRingInteriorIndex(atoms, input.bonds),
    atomBoxes: atoms.map((atom) => {
      const width = vertexWidth(atom, fitScale);
      const height = atom.element === "C" ? 26 * fitScale : Math.max(26 * fitScale, fontSize * 1.25);
      return { x: atom.x - width / 2, y: atom.y - height / 2, width, height };
    }),
    center: { x: frameWidth / 2, y: skeletonHeight / 2 },
    sizeOf: (atom) => sizes.get(atom.index)
  });
  return {
    atoms,
    labels: placed.labels.map(({ atom, ...label }) => ({
      ...label,
      partLines: sizes.get(atom.index)!.partLines,
      leaderX: Math.max(label.x, Math.min(label.x + label.width, atom.x)),
      leaderY: Math.max(label.y, Math.min(label.y + label.height, atom.y))
    })),
    labelFontSize: fontSize, atomFontSize: fontSize, fitScale, range
  };
}

/** The SVG frame of an annotation figure at its real size: the drawing in the middle of `width`,
 * with its own height. Only a drawing that cannot be narrower makes the frame wider. */
export function annotationFrame(input: {
  points: readonly { x: number; y: number }[];
  boxes: readonly AnnotationLabelBox[];
  width: number;
  padding?: number;
  minHeight?: number;
}): AnnotationLabelBox {
  const padding = input.padding ?? 8;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const include = (x: number, y: number): void => {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  };
  for (const { x, y } of input.points) include(x, y);
  for (const box of input.boxes) {
    include(box.x, box.y);
    include(box.x + box.width, box.y + box.height);
  }
  if (!(right >= left)) return { x: 0, y: 0, width: input.width, height: input.minHeight ?? 0 };
  // Leaders may bend a little way into the padding.
  const width = Math.max(input.width, Math.ceil(right - left));
  const height = Math.max(input.minHeight ?? 0, Math.ceil(bottom - top + padding * 2));
  return { x: (left + right - width) / 2, y: (top + bottom - height) / 2, width, height };
}

/** Index the bounded faces of the drawn bond graph. No chemistry/ring perception is needed:
 * the empty interior of each visible ring is a placement obstacle, including fused rings.
 * Walking directed edges in angular order also handles branches on a ring boundary. */
export function annotationRingInteriorIndex(atoms: readonly AnnotationAtom[], bonds: readonly { from: number; to: number }[]) {
  const byIndex = new Map(atoms.map(atom => [atom.index, atom]));
  const neighbors = new Map(atoms.map(atom => [atom.index, new Set<number>()]));
  for (const { from, to } of bonds) {
    if (from === to || !byIndex.has(from) || !byIndex.has(to)) continue;
    neighbors.get(from)!.add(to);
    neighbors.get(to)!.add(from);
  }
  const ordered = new Map(atoms.map(atom => [atom.index, [...neighbors.get(atom.index)!].sort((a, b) => {
    const pa = byIndex.get(a)!, pb = byIndex.get(b)!;
    return Math.atan2(pa.y - atom.y, pa.x - atom.x) - Math.atan2(pb.y - atom.y, pb.x - atom.x);
  })]));
  const visited = new Set<string>();
  const faces: AnnotationAtom[][] = [];
  for (const [from, adjacent] of ordered) for (const to of adjacent) {
    if (visited.has(`${from}/${to}`)) continue;
    const face: AnnotationAtom[] = [];
    let a = from, b = to;
    while (!visited.has(`${a}/${b}`)) {
      visited.add(`${a}/${b}`);
      face.push(byIndex.get(a)!);
      const next = ordered.get(b)!;
      const c = next[(next.indexOf(a) + next.length - 1) % next.length];
      a = b;
      b = c;
    }
    const area = face.reduce((sum, point, i) => {
      const next = face[(i + 1) % face.length];
      return sum + point.x * next.y - next.x * point.y;
    }, 0);
    // The unbounded face has the opposite winding. Degenerate chains enclose no area.
    if (area > 1e-7) faces.push(face);
  }
  const index = obstacleIndex(faces, face => {
    let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
    for (const p of face) {
      x = Math.min(x, p.x);
      y = Math.min(y, p.y);
      right = Math.max(right, p.x);
      bottom = Math.max(bottom, p.y);
    }
    return { x, y, width: right - x, height: bottom - y };
  });
  return (box: AnnotationLabelBox): boolean => index(box, face => {
    const corners = [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y },
      { x: box.x + box.width, y: box.y + box.height }, { x: box.x, y: box.y + box.height }];
    return corners.some(point => {
      let inside = false;
      for (let i = 0, j = face.length - 1; i < face.length; j = i++) {
        const a = face[i], b = face[j];
        if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
      }
      return inside;
    });
  });
}

/** Bounding hierarchy for static obstacles. Exact predicates and candidate order stay unchanged. */
export function obstacleIndex<T>(items: readonly T[], boundsOf: (item: T) => AnnotationLabelBox) {
  interface Node {
    left: number; top: number; right: number; bottom: number;
    items?: { item: T; box: AnnotationLabelBox }[];
    children?: Node[];
  }
  const build = (entries: { item: T; box: AnnotationLabelBox }[]): Node => {
    const node: Node = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const { box } of entries) {
      node.left = Math.min(node.left, box.x);
      node.top = Math.min(node.top, box.y);
      node.right = Math.max(node.right, box.x + box.width);
      node.bottom = Math.max(node.bottom, box.y + box.height);
    }
    if (entries.length <= 8) node.items = entries;
    else {
      const axis = node.right - node.left >= node.bottom - node.top ? "x" : "y";
      entries.sort((a, b) => a.box[axis] - b.box[axis]);
      const middle = Math.floor(entries.length / 2);
      node.children = [build(entries.slice(0, middle)), build(entries.slice(middle))];
    }
    return node;
  };
  const root = build(items.map((item) => ({ item, box: boundsOf(item) })));
  return (box: AnnotationLabelBox, intersects: (item: T) => boolean): boolean => {
    const visit = (node: Node): boolean => {
      if (box.x > node.right || box.y > node.bottom ||
          box.x + box.width < node.left || box.y + box.height < node.top) return false;
      return node.items ? node.items.some(({ item }) => intersects(item)) : node.children!.some(visit);
    };
    return visit(root);
  };
}

export function segmentIntersectsBox(a: { x: number; y: number }, b: { x: number; y: number }, box: AnnotationLabelBox): boolean {
  let low = 0;
  let high = 1;
  for (const [start, delta, min, max] of [
    [a.x, b.x - a.x, box.x, box.x + box.width],
    [a.y, b.y - a.y, box.y, box.y + box.height]
  ]) {
    if (delta === 0) {
      if (start < min || start > max) return false;
    } else {
      const t1 = (min - start) / delta;
      const t2 = (max - start) / delta;
      low = Math.max(low, Math.min(t1, t2));
      high = Math.min(high, Math.max(t1, t2));
      if (low > high) return false;
    }
  }
  return true;
}

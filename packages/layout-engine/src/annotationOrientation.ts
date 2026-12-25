import { NATURAL_BOND_LENGTH_EM } from "./atomAnnotationLabels";

/** Room a label at the side takes beside its text, in pixels: right beside its atom, or at the end of a line. */
const ROOM_BESIDE_ATOM = 16;
const ROOM_WITH_LINE = 40;
/** A drawing less wide than this many times its height is never turned. */
const LEAST_WIDE = 1.25;
/** Turned, its bonds must get at least this much longer. */
const LEAST_GAIN = 1.3;

/**
 * The atoms of an annotation figure as they will be drawn: a molecule that would have to shrink to fit `width`
 * stands upright instead, where that keeps its bonds longer. A quarter turn about the middle, so the drawing
 * stays a rotation, never a reflection. An unturned molecule comes back as the same array.
 */
export function orientAnnotationAtoms<Atom extends { index: number; x: number; y: number }>(input: {
  atoms: readonly Atom[];
  bonds: readonly { from: number; to: number }[];
  /** The width of each label's text on one line. */
  labelWidths: readonly number[];
  width: number;
  fontSize: number;
  /** The labels stand right beside their atoms (`placeAnnotationsBesideAtoms`). */
  besideAtoms?: boolean;
}): readonly Atom[] {
  const { atoms, fontSize } = input;
  if (atoms.length < 2) return atoms;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { x, y } of atoms) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const spanX = maxX - minX, spanY = maxY - minY;
  if (!(spanX > spanY * LEAST_WIDE) || !(spanY >= 0)) return atoms;
  const byIndex = new Map(atoms.map((atom) => [atom.index, atom]));
  const lengths = input.bonds.flatMap(({ from, to }) => {
    const a = byIndex.get(from), b = byIndex.get(to);
    return a && b ? [Math.hypot(a.x - b.x, a.y - b.y)] : [];
  }).filter((length) => length > 0).sort((a, b) => a - b);
  const unit = lengths[Math.floor(lengths.length / 2)] ?? 0;
  if (!(unit > 0)) return atoms;
  // Labels beside their atoms take the usual label's width at the ends, not the one long label's: a small molecule
  // stays as it is drawn, whichever nucleus is shown.
  const widths = [...input.labelWidths].sort((one, other) => one - other);
  const labelRoom = input.besideAtoms
    ? (widths[Math.floor(widths.length / 2)] ?? 0) + ROOM_BESIDE_ATOM
    : (widths.at(-1) ?? 0) + ROOM_WITH_LINE;
  const room = Math.max(1, input.width - 2 * labelRoom);
  // The bond length each way of lying allows in this width.
  const natural = NATURAL_BOND_LENGTH_EM * fontSize;
  const flat = Math.min(natural, room * unit / Math.max(spanX, 1e-9));
  const standing = Math.min(natural, room * unit / Math.max(spanY, unit * 0.5));
  if (!(standing > flat * LEAST_GAIN)) return atoms;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return atoms.map((atom) => ({ ...atom, x: cx + (atom.y - cy), y: cy - (atom.x - cx) }));
}

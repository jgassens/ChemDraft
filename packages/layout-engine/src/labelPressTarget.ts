// The drawn label under a point. The boxes come from the renderer's own label plans
// (`nativeAtomLabelPressBoxes` in index.ts, beside the plans, to avoid a runtime cycle).
import type { LayoutBounds, LayoutPoint } from "./index";

/** One atom's drawn label in page coordinates. */
export interface AtomLabelPressBox {
  atomId: string;
  /** The atom's center, which decides between two labels that overlap. */
  atom: LayoutPoint;
  /** The box of each drawn run, the charge sign's among them, down to the bottom of its capitals. */
  letters: readonly LayoutBounds[];
  /** From the first run to the last at the height of the letters: what lies between two runs is the label's too. */
  space?: LayoutBounds;
  /** The whole box of each run that hangs below its capitals (a bracket, a y): what `letters` leaves out of it is space too. */
  hanging?: readonly LayoutBounds[];
}

/** A molecule's labels, with the box around all of them so a point far from every one is settled at once. */
export interface AtomLabelPressBoxes {
  bounds?: LayoutBounds;
  labels: readonly AtomLabelPressBox[];
}

export interface AtomLabelHit {
  atomId: string;
  /** From the point to the atom's center. */
  distance: number;
  /** Whether a letter is drawn there, or the point is only in the label's space: between two runs, or under the capitals. */
  drawn: boolean;
}

export function atomLabelPressBoxes(labels: readonly AtomLabelPressBox[]): AtomLabelPressBoxes {
  if (labels.length === 0) return { labels };
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  // The space reaches no farther than the runs it lies between.
  for (const { letters, hanging = [] } of labels) {
    for (const box of [...letters, ...hanging]) {
      left = Math.min(left, box.x);
      top = Math.min(top, box.y);
      right = Math.max(right, box.x + box.width);
      bottom = Math.max(bottom, box.y + box.height);
    }
  }
  return { bounds: { x: left, y: top, width: right - left, height: bottom - top }, labels };
}

/**
 * The atom whose drawn label holds `point`. Of two labels there, the one `isBetterAtomLabelHit` prefers. An atom that
 * `takesPart` refuses, by its center, is left out before that.
 */
export function atomLabelAtPoint(
  { bounds, labels }: AtomLabelPressBoxes,
  point: LayoutPoint,
  takesPart?: (atom: LayoutPoint) => boolean
): AtomLabelHit | undefined {
  if (!bounds || !boxHolds(bounds, point)) return undefined;
  let best: AtomLabelHit | undefined;
  for (const { atomId, atom, letters, space, hanging } of labels) {
    const drawn = letters.some((box) => boxHolds(box, point));
    const held = drawn || space && boxHolds(space, point) || hanging?.some((box) => boxHolds(box, point));
    if (!held || takesPart && !takesPart(atom)) continue;
    const hit = { atomId, distance: Math.hypot(point.x - atom.x, point.y - atom.y), drawn };
    if (!best || isBetterAtomLabelHit(hit, best)) best = hit;
  }
  return best;
}

/** Whether `hit` beats `other`, a label behind it: a drawn letter before a space, then the nearer center, then the one in front. */
export function isBetterAtomLabelHit(hit: AtomLabelHit, other: AtomLabelHit): boolean {
  return hit.drawn === other.drawn ? hit.distance <= other.distance : hit.drawn;
}

function boxHolds(box: LayoutBounds, point: LayoutPoint): boolean {
  return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
}

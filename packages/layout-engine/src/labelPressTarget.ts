// The drawn label under a point. The boxes come from the renderer's own label plans
// (`nativeAtomLabelPressBoxes` in index.ts, beside the plans, to avoid a runtime cycle).
import type { LayoutBounds, LayoutPoint } from "./index";

/** One atom's drawn label in page coordinates. */
export interface AtomLabelPressBox {
  atomId: string;
  /** The atom's center, which decides between two labels that overlap. */
  atom: LayoutPoint;
  /**
   * The label's depth weight (0 far, 1 near; undefined is the middle, 0.5), which orders the paint: a nearer label is drawn
   * over a farther one, so it is the one a press reads where both hold the point. Of two with the same weight the nearer
   * center decides, then the later in `labels` (the order they are painted in).
   */
  depth?: number;
  /** The box of each drawn run, the charge sign's among them, down to the bottom of its capitals. */
  letters: readonly LayoutBounds[];
  /** Of each line that has one, from its first run to its last at the height of its letters: what lies between two runs is the label's too. */
  space?: readonly LayoutBounds[];
  /**
   * Of a label whose hydrogens stand on a line of their own: the blank between the two lines, as wide as the two letters
   * that face each other (the element and its H) and no wider.
   */
  gap?: LayoutBounds;
  /** The whole box of each run that hangs below its capitals (a bracket, a y): what `letters` leaves out of it is space too. */
  hanging?: readonly LayoutBounds[];
  /**
   * Of a charged label whose hydrogens stand where no bond ends at them (layout-engine's `hydrogenSideAnchor`), which puts
   * its sign right beside a bond: the ink of the sign. Its box, the last of `letters`, is the run's whole layout box, with
   * blank round the ink. Every other sign has the whole of its box.
   */
  signInk?: LayoutBounds;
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
  /** Whether a letter is drawn there, or the point is only in the label's space: between two runs, between two lines, or under the capitals. */
  drawn: boolean;
}

/** The weight a label without one is painted at (`orderedAtomLabels` in index.ts sorts by it). */
const NEUTRAL_LABEL_DEPTH = 0.5;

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
 * The atom whose drawn label holds `point`. Of two labels there, a drawn letter before a space, then the nearer label (the
 * one painted over the other where the depth cue stacks them), then `isBetterAtomLabelHit`'s. An atom that `takesPart`
 * refuses, by its center, is left out before that.
 */
export function atomLabelAtPoint(
  { bounds, labels }: AtomLabelPressBoxes,
  point: LayoutPoint,
  takesPart?: (atom: LayoutPoint) => boolean
): AtomLabelHit | undefined {
  if (!bounds || !boxHolds(bounds, point)) return undefined;
  let best: AtomLabelHit | undefined;
  let bestDepth = NEUTRAL_LABEL_DEPTH;
  for (const { atomId, atom, depth = NEUTRAL_LABEL_DEPTH, letters, space, gap, hanging } of labels) {
    const drawn = letters.some((box) => boxHolds(box, point));
    const held = drawn || space?.some((box) => boxHolds(box, point)) || gap && boxHolds(gap, point) || hanging?.some((box) => boxHolds(box, point));
    if (!held || takesPart && !takesPart(atom)) continue;
    const hit = { atomId, distance: Math.hypot(point.x - atom.x, point.y - atom.y), drawn };
    // A label painted over another is what shows there, wherever the two centers are.
    const beats = !best || (hit.drawn === best.drawn && depth !== bestDepth ? depth > bestDepth : isBetterAtomLabelHit(hit, best));
    if (beats) [best, bestDepth] = [hit, depth];
  }
  return best;
}

/**
 * How far `point` is from the ink of `atomId`'s charge sign, where no more of the label than the blank of the sign's box
 * holds it: there a bond drawn nearer than the ink has the point (`nativeBondLineDistance`), as a sign that stands beside
 * a bond has that blank over it. Undefined on the ink, on another letter, off the box, and for a sign without `signInk`.
 */
export function chargeSignBlankDistance({ labels }: AtomLabelPressBoxes, atomId: string, point: LayoutPoint): number | undefined {
  const label = labels.find((candidate) => candidate.atomId === atomId);
  if (!label?.signInk) return undefined;
  const { letters, signInk: ink } = label;
  if (letters.findIndex((box) => boxHolds(box, point)) !== letters.length - 1) return undefined;
  const distance = Math.hypot(Math.max(ink.x - point.x, 0, point.x - ink.x - ink.width), Math.max(ink.y - point.y, 0, point.y - ink.y - ink.height));
  return distance > 0 ? distance : undefined;
}

/** Whether `hit` beats `other`, a label behind it: a drawn letter before a space, then the nearer center, then the one in front. */
export function isBetterAtomLabelHit(hit: AtomLabelHit, other: AtomLabelHit): boolean {
  return hit.drawn === other.drawn ? hit.distance <= other.distance : hit.drawn;
}

function boxHolds(box: LayoutBounds, point: LayoutPoint): boolean {
  return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
}

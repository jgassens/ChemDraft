/**
 * The snap of a held atom onto another, in screen pixels: picture only. On within 14 px, or half the way to the
 * next atom that could be meant, whichever is less; off again from one and a half times that, so it does not
 * flutter at the edge. Only atoms the caller marks `possible` (not the held one, not bonded to it, with a free
 * place; worked out once at the press) can snap, and not one that a `blocking` atom is nearer the pointer than. A snapped
 * target gives way as soon as another possible atom that could be snapped to by itself is clearly nearer the pointer.
 */
export const SNAP_ON_PX = 14;
export const SNAP_OFF_FACTOR = 1.5;
/** Two possible atoms closer than this on the screen are on top of each other: which one is meant can't be told. */
export const SNAP_OVERLAP_PX = 4;
/** A held target gives way to another atom that could be snapped to by itself once that one is this much nearer the pointer. */
export const SNAP_SWITCH_PX = 2;

/**
 * `blocking`: an atom that can't take the bond but is the one meant where it is the nearest to the pointer: a possible atom
 * farther from the pointer than a blocking one is not snapped to.
 */
export interface SnapAtom { index: number; x: number; y: number; possible: boolean; blocking?: boolean }
export interface SnapState { target?: number; reason?: string }

export function snap(previous: SnapState, pointer: { x: number; y: number }, atoms: readonly SnapAtom[]): SnapState {
  const possible = atoms.filter(atom => atom.possible);
  const away = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
  /** The on distance of an atom, and whether another possible atom lies on it. */
  const reach = (atom: SnapAtom) => {
    const next = Math.min(Infinity, ...possible.filter(other => other !== atom).map(other => away(atom, other)));
    return { on: Math.min(SNAP_ON_PX, next / 2), covered: next < SNAP_OVERLAP_PX };
  };
  const blocked = (atom: SnapAtom) => atoms.some(other => other.blocking && away(pointer, other) < away(pointer, atom));
  const held = possible.find(atom => atom.index === previous.target);
  /** Whether the atom would be snapped to by itself, from the pointer where it is. */
  const snappable = (atom: SnapAtom) => { const { on, covered } = reach(atom); return !covered && away(pointer, atom) <= on && !blocked(atom); };
  const surpassed = (atom: SnapAtom) => possible.some(other => other !== atom && away(pointer, other) <= away(pointer, atom) - SNAP_SWITCH_PX && snappable(other));
  if (held && !reach(held).covered && away(pointer, held) <= reach(held).on * SNAP_OFF_FACTOR && !blocked(held) && !surpassed(held)) return { target: held.index };
  const near = possible.filter(atom => away(pointer, atom) <= SNAP_ON_PX).sort((a, b) => away(pointer, a) - away(pointer, b))[0];
  if (!near || blocked(near)) return {};
  const { on, covered } = reach(near);
  if (covered) return { reason: "two atoms lie on top of each other here: turn the model to tell them apart" };
  return away(pointer, near) <= on ? { target: near.index } : {};
}

/**
 * Which atom a held atom is dropped on, in screen pixels: picture and drop both. One function answers both which atom the
 * held one is snapped to while dragging and which one a release is on, so the picture and the drop can't disagree, and no
 * drop on an atom that can take the bond is ever refused. Of the possible atoms whose drawn ball covers the pointer the one in
 * FRONT there is meant (the one the eye sees); where no ball covers it, the nearest possible atom within 14 px. Only atoms the
 * caller marks `possible` (not the held one, not bonded to it, with a free place) can be snapped to, and not one that a
 * `blocking` atom is nearer the pointer than. A snapped target that no ball covers the pointer for gives way as soon as another
 * possible atom is clearly nearer the pointer.
 */
export const SNAP_ON_PX = 14;
export const SNAP_OFF_FACTOR = 1.5;
/** A held target gives way to another atom within the snap once that one is this much nearer the pointer. */
export const SNAP_SWITCH_PX = 2;

/**
 * `blocking`: an atom that can't take the bond but is the one meant where it is the nearest to the pointer: a possible atom
 * farther from the pointer than a blocking one is not snapped to. `front`: where the atom's drawn ball covers the pointer, the
 * depth of its front surface there (larger is nearer the viewer; `frontAt`); undefined where no ball covers it, or where the
 * atom is drawn flat, which has no front.
 */
export interface SnapAtom { index: number; x: number; y: number; possible: boolean; blocking?: boolean; front?: number }
export interface SnapState { target?: number }

const away = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The atom of `atoms` meant at `pointer`, whatever it can take: of those whose ball covers it the one in front (the nearer to
 * the pointer where two are level), else the nearest within the snap. None where there is none.
 */
export function atomOver(pointer: { x: number; y: number }, atoms: readonly SnapAtom[]): SnapAtom | undefined {
  const covering = atoms.filter(atom => atom.front !== undefined);
  if (covering.length) {
    return covering.sort((a, b) => b.front! - a.front! || away(pointer, a) - away(pointer, b) || a.index - b.index)[0];
  }
  return atoms.filter(atom => away(pointer, atom) <= SNAP_ON_PX).sort((a, b) => away(pointer, a) - away(pointer, b) || a.index - b.index)[0];
}

export function snap(previous: SnapState, pointer: { x: number; y: number }, atoms: readonly SnapAtom[]): SnapState {
  const blocked = (atom: SnapAtom) => atoms.some(other => other.blocking && away(pointer, other) < away(pointer, atom));
  const open = atoms.filter(atom => atom.possible && !blocked(atom));
  // What the eye sees there first: a ball that covers the pointer, in front.
  const seen = atomOver(pointer, open.filter(atom => atom.front !== undefined));
  if (seen) return { target: seen.index };
  // A snapped target stays while within the off distance, unless another atom is clearly nearer the pointer.
  const held = open.find(atom => atom.index === previous.target);
  const surpassed = (atom: SnapAtom) => open.some(other => other !== atom && away(pointer, other) <= SNAP_ON_PX && away(pointer, other) <= away(pointer, atom) - SNAP_SWITCH_PX);
  if (held && away(pointer, held) <= SNAP_ON_PX * SNAP_OFF_FACTOR && !surpassed(held)) return { target: held.index };
  const near = atomOver(pointer, open);
  return near ? { target: near.index } : {};
}

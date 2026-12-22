// Which atoms of a structure-editor save are atoms of the drawing before it. The editor returns no
// atom identity, so this decides from what the save shows, and says "not known" rather than guess:
//
//  1. Position. The save is laid over the drawing by a shift and a uniform scale found from the atoms
//     themselves (a vote over shifts that bring same-element atoms together, then a least-squares
//     refit), so an added, deleted or moved atom does not disturb it. Atoms that land on each other
//     are the same atom; an element change on such an atom is still that atom. Two shifts that fit
//     equally well with different pairings (a bare chain with an end atom removed) decide nothing.
//  2. Order. The editor keeps its surviving atoms in order and appends new ones, so between two atoms
//     position has paired, a run of atoms position could not pair is paired by order when the drawing
//     and the save hold the same elements there, and is gone when the save holds nothing there. This
//     is used only when the paired atoms keep their order, which the editor does not promise: it
//     regroups atoms by connected piece when it reads a file.
//  3. Neither: not known. The caller drops what depends on the atom instead of moving it.

export interface EditorMatchAtom {
  readonly element: string;
  readonly x: number;
  readonly y: number;
}

export interface EditorAtomMatch {
  /** Previous atom index → saved atom index, for an atom the save still holds. */
  readonly pairs: ReadonlyMap<number, number>;
  /** Previous atoms the save no longer holds, for certain. */
  readonly deleted: ReadonlySet<number>;
}

const LOOSE_TOLERANCE = 0.35;
const TIGHT_TOLERANCE = 0.25;
const MAX_REFERENCES = 12;
const MAX_SHIFTS_PER_REFERENCE = 64;
const MIN_SCALE = 0.7;
const MAX_SCALE = 1.4;
/** A shift and scale is believed when it pairs this share of the smaller drawing, and at least two atoms. */
const MIN_SUPPORT_SHARE = 0.6;

interface Fit { scale: number; tx: number; ty: number }

export function matchEditorSavedAtoms(
  previous: readonly EditorMatchAtom[],
  saved: readonly EditorMatchAtom[],
  bondLength: number
): EditorAtomMatch {
  const unknown: EditorAtomMatch = { pairs: new Map(), deleted: new Set() };
  const byPosition = pairByPosition(previous, saved, bondLength);
  if (!byPosition) return unknown;

  const pairs = new Map<number, number>();
  const claimed = new Set<number>();
  for (const [savedIndex, previousIndex] of byPosition) {
    pairs.set(previousIndex, savedIndex);
    claimed.add(savedIndex);
  }
  const unpaired = previous.flatMap((_, index) => pairs.has(index) ? [] : [index]);
  const deleted = new Set<number>();
  if (claimed.size === saved.length) {
    unpaired.forEach((index) => deleted.add(index));
    return { pairs, deleted };
  }

  // Order: only while the paired atoms keep their order in both lists.
  const anchors = [...pairs].sort((a, b) => a[0] - b[0]);
  if (anchors.some((anchor, index) => index > 0 && anchor[1] <= anchors[index - 1]![1])) return { pairs, deleted };
  const bounds = [[-1, -1], ...anchors, [previous.length, saved.length]] as const;
  for (let run = 1; run < bounds.length; run += 1) {
    const previousRun = range(bounds[run - 1]![0] + 1, bounds[run]![0]).filter((index) => !pairs.has(index));
    const savedRun = range(bounds[run - 1]![1] + 1, bounds[run]![1]).filter((index) => !claimed.has(index));
    if (previousRun.length === 0) continue;
    if (savedRun.length === 0) {
      previousRun.forEach((index) => deleted.add(index));
    } else if (previousRun.length === savedRun.length &&
      previousRun.every((index, at) => previous[index]!.element === saved[savedRun[at]!]!.element)) {
      previousRun.forEach((index, at) => pairs.set(index, savedRun[at]!));
    }
  }
  return { pairs, deleted };
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from) }, (_, offset) => from + offset);
}

/** Saved index → previous index, or undefined when no shift and scale is believed. */
function pairByPosition(
  previous: readonly EditorMatchAtom[],
  saved: readonly EditorMatchAtom[],
  bondLength: number
): Map<number, number> | undefined {
  if (previous.length < 2 || saved.length < 2 || !(bondLength > 0)) return undefined;
  const cell = bondLength;
  const grid = new Map<string, number[]>();
  previous.forEach((atom, index) => {
    const key = `${Math.floor(atom.x / cell)},${Math.floor(atom.y / cell)}`;
    (grid.get(key) ?? grid.set(key, []).get(key)!).push(index);
  });

  const assign = (fit: Fit, tolerance: number, sameElement: boolean, taken?: Map<number, number>) => {
    const candidates: Array<[number, number, number]> = [];
    const takenPrevious = new Set(taken?.values());
    saved.forEach((atom, savedIndex) => {
      if (taken?.has(savedIndex)) return;
      const x = fit.scale * atom.x + fit.tx;
      const y = fit.scale * atom.y + fit.ty;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (const previousIndex of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
            const other = previous[previousIndex]!;
            if (takenPrevious.has(previousIndex) || (sameElement && other.element !== atom.element)) continue;
            const distance = Math.hypot(other.x - x, other.y - y);
            if (distance <= tolerance * bondLength) candidates.push([distance, savedIndex, previousIndex]);
          }
        }
      }
    });
    candidates.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const result = new Map(taken);
    const usedPrevious = new Set(takenPrevious);
    for (const [, savedIndex, previousIndex] of candidates) {
      if (result.has(savedIndex) || usedPrevious.has(previousIndex)) continue;
      result.set(savedIndex, previousIndex);
      usedPrevious.add(previousIndex);
    }
    return result;
  };

  const refit = (pairs: ReadonlyMap<number, number>): Fit | undefined => {
    if (pairs.size < 2) return undefined;
    let qx = 0, qy = 0, px = 0, py = 0;
    for (const [savedIndex, previousIndex] of pairs) {
      qx += saved[savedIndex]!.x; qy += saved[savedIndex]!.y;
      px += previous[previousIndex]!.x; py += previous[previousIndex]!.y;
    }
    qx /= pairs.size; qy /= pairs.size; px /= pairs.size; py /= pairs.size;
    let numerator = 0, denominator = 0;
    for (const [savedIndex, previousIndex] of pairs) {
      const dqx = saved[savedIndex]!.x - qx, dqy = saved[savedIndex]!.y - qy;
      numerator += dqx * (previous[previousIndex]!.x - px) + dqy * (previous[previousIndex]!.y - py);
      denominator += dqx * dqx + dqy * dqy;
    }
    if (!(denominator > 1e-9)) return undefined;
    const scale = numerator / denominator;
    return scale >= MIN_SCALE && scale <= MAX_SCALE ? { scale, tx: px - scale * qx, ty: py - scale * qy } : undefined;
  };

  // The shifts to try: each of a few reference saved atoms laid on each same-element previous atom.
  const elementCount = new Map<string, number>();
  saved.forEach((atom) => elementCount.set(atom.element, (elementCount.get(atom.element) ?? 0) + 1));
  const references = saved.map((atom, index) => ({ index, count: elementCount.get(atom.element)! }))
    .sort((a, b) => a.count - b.count || a.index - b.index).slice(0, MAX_REFERENCES);
  const outcomes = new Map<string, Map<number, number>>();
  for (const { index: savedIndex } of references) {
    const reference = saved[savedIndex]!;
    // The save is laid over the drawing by its own center, so the right shift is small: only the
    // nearest same-element atoms are tried, which bounds the work on a large drawing.
    const candidates = previous.filter((atom) => atom.element === reference.element)
      .sort((a, b) => Math.hypot(a.x - reference.x, a.y - reference.y) - Math.hypot(b.x - reference.x, b.y - reference.y))
      .slice(0, MAX_SHIFTS_PER_REFERENCE);
    candidates.forEach((atom) => {
      let fit: Fit | undefined = { scale: 1, tx: atom.x - reference.x, ty: atom.y - reference.y };
      let pairs = assign(fit, LOOSE_TOLERANCE, true);
      for (let round = 0; round < 3 && fit; round += 1) {
        fit = refit(pairs);
        if (fit) pairs = assign(fit, round === 2 ? TIGHT_TOLERANCE : LOOSE_TOLERANCE, true);
      }
      if (!fit) return;
      outcomes.set([...pairs].sort((a, b) => a[0] - b[0]).map(([s, p]) => `${s}:${p}`).join(" "), pairs);
    });
  }
  if (outcomes.size === 0) return undefined;
  const best = Math.max(...[...outcomes.values()].map((pairs) => pairs.size));
  const leaders = [...outcomes.values()].filter((pairs) => pairs.size === best);
  const required = Math.max(2, Math.ceil(MIN_SUPPORT_SHARE * Math.min(previous.length, saved.length)));
  if (best < required || leaders.length !== 1) return undefined;

  // The atoms that did not pair by element may still be the same atom with another element.
  const fit = refit(leaders[0]!);
  return fit ? assign(fit, TIGHT_TOLERANCE, false, leaders[0]!) : undefined;
}

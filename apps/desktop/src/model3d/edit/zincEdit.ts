/**
 * What an edit in 3D has to know of zinc: which atoms and bonds are its own and stay as they are, how long a bond to it
 * is, and whether a shape still has the zinc it had. A molecule without zinc has no `zincs` in its graph, and nothing
 * here is asked further. Which complexes there are is `model3d/zinc.ts`'s to say.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { at, cross, dist, dot, editGraph, sub, unit, type EditGraph } from "./geometry";

/**
 * Angstrom: how long a bond to zinc may be, by the partner's element. A quarter of an Angstrom, as for every other
 * bond, around the lengths the engine aims at (O 1.96 to 2.16, N 2.00 to 2.20, Cl 2.25, S 2.29, I 2.55), and for O and N
 * down to the 1.83 of an engine without zinc's measured lengths, with a tenth to spare.
 */
const ZINC_BOND: Readonly<Record<string, readonly [number, number]>> = {
  O: [1.71, 2.41], N: [1.73, 2.45], Cl: [2.0, 2.5], S: [2.04, 2.54], I: [2.3, 2.8]
};
/** As near as an atom may come that zinc does not hold: to 2.45, and one bonded to a partner, or a hydrogen, to 2. */
const APART = 2.45;
const BESIDE = 2;
/** What a distance may shrink by that was there before the edit and is short already. */
const SLACK = 0.1;

/** The range of a bond to zinc between two elements, or undefined: no zinc, or a partner without one. */
export const zincBondRange = (a: string, b: string): readonly [number, number] | undefined =>
  a === "Zn" ? ZINC_BOND[b] : b === "Zn" ? ZINC_BOND[a] : undefined;

/** Why the bond between `a` and `b` can't change its order, or undefined: none does at an atom that holds the zinc. */
export function zincBondRefusal({ zincs, neighbors }: EditGraph, a: number, b: number): string | undefined {
  if (!zincs) return undefined;
  if (zincs.includes(a) || zincs.includes(b)) return "a bond to the zinc can't change its order";
  return zincs.some(zinc => neighbors[zinc]!.includes(a) || neighbors[zinc]!.includes(b)) ? "one of its atoms holds the zinc" : undefined;
}

/**
 * Why an atom can't get a bond, or undefined: the zinc and the atoms bound to it stay as they are. From the drawing
 * alone, so that a hover can ask it too.
 */
export function zincAtomRefusal({ atoms, bonds }: MoleculeObject, atomId: string): string | undefined {
  const zincs = new Set(atoms.filter(atom => atom.element === "Zn").map(atom => atom.id));
  if (!zincs.size) return undefined;
  const index = atoms.findIndex(atom => atom.id === atomId);
  if (index < 0) return undefined;
  const name = `${atoms[index]!.element}${index + 1}`;
  if (zincs.has(atomId)) return `${name} is the zinc`;
  return bonds.some(({ order, fromAtomId: a, toAtomId: b }) => order !== "hydrogen" &&
    ((a === atomId && zincs.has(b)) || (b === atomId && zincs.has(a)))) ? `${name} holds the zinc` : undefined;
}

export const ZINC_CHANGED = "the atoms around the zinc would change";
export const ZINC_HYDROGEN = "an atom that holds the zinc would lose a hydrogen";

/** The handedness of four atoms, seen from the last: 1 or -1 for clear corners, near 0 when they lie in one plane. */
function hand(shape: ArrayLike<number>, [a, b, c, d]: readonly number[]): number {
  const [u, v, w] = [a!, b!, c!].map(i => unit(sub(at(shape, i), at(shape, d!))));
  return dot(cross(u!, v!), w!);
}
/** Below this a handedness can't be told, as in the ledger; of five or six partners only four that stand clearly count. */
const UNTOLD = 0.06;
const CLEAR = 0.3;

const fours = (list: readonly number[]) => list.flatMap((a, i) => list.slice(i + 1).flatMap((b, j) =>
  list.slice(i + j + 2).flatMap((c, k) => list.slice(i + j + k + 3).map(d => [a, b, c, d]))));

/**
 * Why `shape` (of `graph`, an edit's result) does not have the zinc the shape `before` had, or undefined: a partner
 * out of its range, another atom come as near as a partner, or four partners turned over. What was out of range before
 * the edit may stay so, and no more. The first `drawnCount` atoms are those of `before`. A donor's own four groups are
 * in the ledger, as every atom's are.
 */
export function zincChange(graph: EditGraph, shape: ArrayLike<number>, before: ArrayLike<number>, drawnCount: number): string | undefined {
  for (const zinc of graph.zincs ?? []) {
    const partners = graph.neighbors[zinc]!;
    for (const partner of partners) {
      const [least, most] = zincBondRange("Zn", graph.elements[partner]!) ?? [0, 0];
      const [now, was] = [dist(shape, zinc, partner), dist(before, zinc, partner)];
      if (!(now >= Math.min(least, was) && now <= Math.max(most, was))) return ZINC_CHANGED;
    }
    for (const [i, element] of graph.elements.entries()) {
      if (i === zinc || partners.includes(i)) continue;
      const beside = element === "H" || graph.neighbors[i]!.some(near => partners.includes(near));
      const least = beside ? BESIDE : Math.max(APART, zincBondRange("Zn", element)?.[1] ?? 0);
      const was = i < drawnCount ? dist(before, zinc, i) - SLACK : Infinity;
      if (!(dist(shape, zinc, i) >= Math.min(least, was))) return ZINC_CHANGED;
    }
    const told = partners.length === 4 ? UNTOLD : CLEAR;
    for (const four of fours(partners)) {
      const was = hand(before, four);
      if (Math.abs(was) > told && !(hand(shape, four) * Math.sign(was) > UNTOLD)) return ZINC_CHANGED;
    }
  }
  return undefined;
}

/**
 * For a settle that goes on after an edit stored `kept`: why a frame of the drawn atoms, which is all such a settle's
 * checks are given, has not the zinc `kept` had, or undefined. No function where there is no zinc.
 */
export function zincKept(graph: EditGraph, kept: Float64Array, drawnCount: number): ((drawn: Float64Array) => string | undefined) | undefined {
  if (!graph.zincs) return undefined;
  const drawn = editGraph(graph.elements.slice(0, drawnCount), graph.bonds.filter(({ a, b }) => a < drawnCount && b < drawnCount));
  const before = kept.slice(0, 3 * drawnCount);
  return frame => zincChange(drawn, frame, before, drawnCount);
}

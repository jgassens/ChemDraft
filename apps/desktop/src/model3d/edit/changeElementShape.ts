/**
 * The start shape of an atom that becomes another element: its bonds outside rings get their new length, by moving the
 * smaller side along the bond, and its hydrogens stand where the new element has them. Every other atom keeps its place
 * within its side to the digit: the engine does the rest.
 */
import { add, at, cross, dot, hydrogenLength, norm, orderOf, sub, unit, type EditGraph, type Vec3 } from "./geometry";
import { across, assembled, filledShape, nearest, openPlaces, planeBeyond, slid, staggered, type OrderStart } from "./setBondOrderShape";

export interface ElementShapeInput {
  /** The model's graph with the new element, its atoms and hydrogens numbered as before the change. */
  graph: EditGraph;
  /** The drawn atoms' number; the added hydrogens follow. */
  drawnCount: number;
  /** The atom, an engine index, and the hydrogens it has as the new element. */
  atom: number;
  count: number;
}

const near = ({ graph, drawnCount, atom }: ElementShapeInput, drawn: boolean) =>
  graph.neighbors[atom]!.filter(i => i < drawnCount === drawn).sort((i, j) => i - j);

/** The opening with the bonds of the atom at their new lengths. */
export const elementHeavy = (input: ElementShapeInput, full: Float64Array): Float64Array => near(input, true).reduce(
  (shape, j) => slid({ graph: input.graph, full: shape, a: input.atom, b: j, order: orderOf(input.graph, input.atom, j)! }).full, full);

const multiple = (graph: EditGraph, i: number, but?: number) =>
  graph.neighbors[i]!.filter(j => j !== but && ["double", "aromatic"].includes(orderOf(graph, i, j)!)).length;

/** The places the new element has for hydrogens beside the atom's drawn neighbors, by plain geometry; undefined where only the angle between them is known. */
function places(input: ElementShapeInput, full: Float64Array): Vec3[] | undefined {
  const { graph, atom, count } = input;
  const heavy = near(input, true);
  const length = hydrogenLength(graph.elements[atom]!);
  const from = at(full, atom);
  if (!heavy.length) return undefined;
  const rays = heavy.map(j => unit(sub(at(full, j), from)));
  const out: Vec3 = [-rays[0]![0], -rays[0]![1], -rays[0]![2]];
  const straight = heavy.length === 1 && (orderOf(graph, atom, heavy[0]!) === "triple" || multiple(graph, atom) > 1);
  if (straight) return [add(from, out, length)];
  // Boron is flat, and so is an atom at a double bond, but for a sulfur (a pyramid), or a nitrogen or oxygen beside one.
  const flat = (multiple(graph, atom) > 0 && (heavy.length === 1 || !["S", "Se"].includes(graph.elements[atom]!))) || graph.elements[atom] === "B" ||
    (["N", "O"].includes(graph.elements[atom]!) && heavy.some(j => multiple(graph, j, atom) > 0));
  if (heavy.length === 1) {
    const own = near(input, false);
    const plane = flat ? planeBeyond(graph, full, atom, heavy[0]!, out) ?? (own.length ? across(sub(at(full, own[0]!), from), out) : undefined) : undefined;
    return plane && [1, -1].map(k => add(from, add(add([0, 0, 0], out, 0.5), plane, k * Math.sqrt(0.75)), length));
  }
  // Three neighbors nearly in a plane with it (an amide's nitrogen before): the way out is across that plane.
  const sum = rays.reduce<Vec3>((all, ray) => sub(all, ray), [0, 0, 0]);
  const normal = heavy.length === 3 && norm(sum) < 0.5 ? unit(cross(sub(rays[1]!, rays[0]!), sub(rays[2]!, rays[0]!))) : undefined;
  return openPlaces(full, atom, heavy, Math.max(count, 2), flat, normal && (dot(normal, sum) < 0 ? [-normal[0], -normal[1], -normal[2]] : normal), length);
}

/** Four directions of a lone atom's hydrogens. */
const LONE: readonly Vec3[] = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(v => unit(v as Vec3));

/**
 * The start on `full`, the shape of `elementHeavy`. New hydrogens go where RDKit has them (`given`, all of the atom's), or
 * by plain geometry without its answer. Of those there, the ones whose loss leaves the atom nearest to its new shape go.
 */
export function elementStart(input: ElementShapeInput, full: Float64Array, given: readonly Vec3[]): OrderStart {
  const { graph, drawnCount, atom, count } = input;
  const from = at(full, atom), length = hydrogenLength(graph.elements[atom]!);
  const [heavy, own] = [near(input, true), near(input, false)];
  const ends = { graph, drawnCount, ends: [atom] };
  if (count > own.length) {
    const open = given.length === count ? [...given]
      : places(input, full) ?? (heavy.length ? openPlaces(full, atom, heavy, count, false, undefined, length) : LONE.map(v => add(from, v, length)));
    const next = heavy.length === 1 ? graph.neighbors[heavy[0]!]!.filter(i => i !== atom) : [];
    // Between two tetrahedral atoms: staggered.
    const turn = count === 3 && next.length === 3;
    return filledShape(ends, full, [turn ? staggered(full, atom, heavy[0]!, open, next.map(i => at(full, i))) : open.slice(0, count)]);
  }
  const spots = count && count < own.length ? places(input, full) : undefined;
  // More places than hydrogens: the lone one takes the place that is nearest to one there.
  const tries = !spots ? [] : spots.length === count ? [spots] : count === 1 ? spots.map(spot => [spot]) : [];
  const best = tries.map(each => ({ spots: each, ...nearest(full, own, each) })).reduce<{ spots: Vec3[]; chosen: number[]; cost: number } | undefined>(
    (x, y) => x && x.cost <= y.cost + 1e-9 ? x : y, undefined);
  const stays = new Map(best ? best.chosen.map((h, k) => [h, best.spots[k]!] as const)
    : own.slice(0, count).map(h => [h, add(from, unit(sub(at(full, h), from)), length)] as const));
  return assembled(ends, full, stays, own.filter(h => !stays.has(h)).map(h => h - drawnCount), []);
}

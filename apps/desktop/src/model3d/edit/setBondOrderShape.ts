/**
 * The start shape of a bond whose order changes: the new length, by moving the smaller side along the bond; a new
 * double bond outside a ring turned flat, by the smaller side; and at the two ends the hydrogens where a flat, straight
 * or tetrahedral atom has them. Every other atom keeps its place within its side to the digit: the engine does the rest.
 */
import {
  add, at, BOND_TOLERANCE, bondLength, cross, editBondLength, dihedral, dist, dot, norm, orderOf, ringThrough, sideOf, sub, turned, unit, withoutDativeToZinc, type EditGraph, type Vec3
} from "./geometry";

export type BondOrderValue = "single" | "double" | "triple";
/** 1 (cis) or -1 (trans), read between two reference neighbors, the first of each end's list. */
export type SideSign = 1 | -1;

export interface OrderStart {
  drawn: Float64Array;
  /** The hydrogens that stay, in their old order, then the new ones. */
  hydrogens: number[][];
  parents: number[];
  /** The hydrogens given up, by their index among the added ones. */
  gone: number[];
}

/** The direction of `v` across `axis` (a unit vector); undefined where they are nearly in line. */
export function across(v: Vec3, axis: Vec3): Vec3 | undefined {
  const off = add(v, axis, -dot(v, axis));
  return norm(off) < 0.1 * (norm(v) || 1) ? undefined : unit(off);
}

/** Whether the atoms i, j and k lie nearly in a line. */
export const inLine = (shape: ArrayLike<number>, i: number, j: number, k: number) =>
  !across(sub(at(shape, i), at(shape, j)), unit(sub(at(shape, k), at(shape, j))));

/** Up to this many degrees two neighbors are on one side of the bond, and from 180 less this on opposite ones. */
const ONE_SIDE = 75;
/** A new double bond in a ring this flat (degrees) needs no folding. */
const FLAT = 30;

/**
 * Which side the neighbors `left` of `a` and `right` of `b` show across the bond in a shape (three numbers for each
 * atom), for the first of each: cis or trans when every pair says the same, the two on one end being opposite each
 * other. Undefined when one lies in between, or two pairs disagree.
 */
export function shownSide(shape: ArrayLike<number>, a: number, b: number, left: readonly number[], right: readonly number[]): SideSign | undefined {
  if (left.length > 2 || right.length > 2) return undefined;
  // A neighbor in line with the bond is on neither side.
  if (left.some(p => inLine(shape, p, a, b)) || right.some(q => inLine(shape, q, b, a))) return undefined;
  const readings = new Set(left.flatMap((p, i) => right.map((q, j) => {
    const angle = Math.abs(dihedral(shape, p, a, b, q)) * 180 / Math.PI;
    return (angle <= ONE_SIDE ? 1 : angle >= 180 - ONE_SIDE ? -1 : NaN) * (i === j ? 1 : -1);
  })));
  const side = [...readings][0];
  return readings.size === 1 && side ? side as SideSign : undefined;
}

/**
 * The direction across `axis` in which the end `end` of a double bond to `next` holds its own neighbors as a flat atom,
 * on the side of the first one at the far end: that end's plane, turned by a quarter for each more double bond between.
 */
export function planeBeyond(graph: EditGraph, full: Float64Array, end: number, next: number, axis: Vec3): Vec3 | undefined {
  const run = [end, next];
  let quarter = false;
  for (;;) {
    const [atom, previous] = [run.at(-1)!, run.at(-2)!];
    const [p, q] = graph.neighbors[atom]!.filter(i => i !== previous);
    if (p === undefined || run.includes(p)) return undefined;
    if (q === undefined && orderOf(graph, atom, p) === "double") {
      run.push(p);
      quarter = !quarter;
      continue;
    }
    // With two there, the line between them: either one alone can be parallel to `axis`.
    const direction = across(sub(at(full, p), at(full, q ?? atom)), axis);
    return direction && quarter ? cross(axis, direction) : direction;
  }
}

/**
 * The direction across `axis` (a unit vector along the bond) in which the first of `heavy`, the drawn neighbors of
 * `end`, lies in the plane that `end` gets as a flat atom: with two, the one that puts both equally near. An end that
 * becomes straight (two double bonds) stands a quarter from the plane its first one gives it. Undefined where nothing
 * says it.
 */
function planeDirection(graph: EditGraph, full: Float64Array, end: number, axis: Vec3, heavy: readonly number[]): Vec3 | undefined {
  const ray = (from: number, to: number) => across(unit(sub(at(full, to), at(full, from))), axis);
  const [p, q] = heavy;
  if (p === undefined || heavy.length > 2) return undefined;
  if (q !== undefined) {
    const [first, second] = [ray(end, p), ray(end, q)];
    return first && second && across(sub(first, second), axis);
  }
  if (orderOf(graph, end, p) !== "double") return ray(end, p);
  const plane = planeBeyond(graph, full, end, p, axis);
  return plane && cross(axis, plane);
}

/**
 * `full` with the ends of each of `runs`, two or more double bonds in a row, standing to each other as in `start`: a
 * quarter apart or in one plane. The force field has nothing that holds them, and lets them drift.
 */
export function squaredRuns(graph: EditGraph, runs: readonly (readonly number[])[], start: Float64Array, full: Float64Array): Float64Array {
  let out = full;
  for (const run of runs) {
    const [a, b] = [run[0]!, run.at(-1)!];
    const p = graph.neighbors[a]!.find(i => i !== run[1]), q = graph.neighbors[b]!.find(i => i !== run.at(-2));
    if (p === undefined || q === undefined || ringThrough(graph, a, run[1]!).length) continue;
    const had = dihedral(start, p, a, b, q);
    const angle = run.length % 2 ? Math.sign(had) * Math.PI / 2 : Math.abs(had) < Math.PI / 2 ? 0 : Math.PI;
    const [sideA, sideB] = [sideOf(graph, a, run[1]!), sideOf(graph, b, run.at(-2)!)];
    out = turned(out, sideA.length < sideB.length ? { axis: [b, a], moving: sideA } : { axis: [a, b], moving: sideB }, angle - dihedral(out, p, a, b, q));
  }
  return out;
}

/** Every ordered choice of `count` of `own`. */
function* choices(own: readonly number[], count: number): Generator<number[]> {
  if (!count) return yield [];
  for (const h of own) for (const rest of choices(own.filter(i => i !== h), count - 1)) yield [h, ...rest];
}

/** The hydrogens of `own` that come nearest to `places`, one for each, and how far they are, squared and summed. */
export function nearest(full: Float64Array, own: readonly number[], places: readonly Vec3[]): { chosen: number[]; cost: number } {
  let best = { chosen: own.slice(0, places.length), cost: Infinity };
  for (const chosen of choices(own, places.length)) {
    const cost = chosen.reduce((sum, h, k) => sum + norm(sub(at(full, h), places[k]!)) ** 2, 0);
    if (cost < best.cost - 1e-9) best = { chosen, cost };
  }
  return best;
}

export interface OrderShapeInput {
  graph: EditGraph;
  /** The drawn atoms' number; the added hydrogens follow. */
  drawnCount: number;
  full: Float64Array;
  /** The changed bond's ends, engine indices. */
  a: number;
  b: number;
  order: BondOrderValue;
  /** The drawn neighbors of each end but the other one, the reference first. */
  left: readonly number[];
  right: readonly number[];
}

/** The smaller side moved along the bond `a`-`b` to the length its order has between the two elements; in a ring, nothing: the engine shortens it. */
export function slid({ graph, full, a, b, order }: { graph: EditGraph; full: Float64Array; a: number; b: number; order: string }): { full: Float64Array; moving: number[] } {
  if (ringThrough(graph, a, b).length) return { full: full.slice(), moving: [] };
  const [sideA, sideB] = [sideOf(graph, a, b), sideOf(graph, b, a)];
  const moving = sideA.length < sideB.length ? sideA : sideB;
  const length = editBondLength(graph.elements[a]!, graph.elements[b]!, order);
  if (length === undefined) return { full: full.slice(), moving };
  const [fixed, end] = moving === sideA ? [b, a] : [a, b];
  const step = add([0, 0, 0], unit(sub(at(full, end), at(full, fixed))), length - dist(full, a, b));
  const out = full.slice();
  for (const i of moving) out.set(add(at(full, i), step), 3 * i);
  return { full: out, moving };
}

/**
 * The torsion in degrees of the ring neighbors across the bond `a`-`b`, through the smallest ring it is in: 0 outside a
 * ring, in a ring of three, whose one other atom is both neighbors, and in a ring past `TRANS_RING`, which may be trans.
 */
export function ringTorsion(graph: EditGraph, full: ArrayLike<number>, a: number, b: number): number {
  const ring = ringThrough(graph, a, b);
  return ring.length < 4 || ring.length > TRANS_RING ? 0 : Math.abs(dihedral(full, ring.at(-2)!, a, b, ring[1]!)) * 180 / Math.PI;
}

/** Whether a double bond in a ring is turned past what the reading calls cis: no frame with that is kept. A ring only zinc closes is none. */
export const ringBent = (graph: EditGraph, full: ArrayLike<number>, a: number, b: number) => ringTorsion(withoutDativeToZinc(graph), full, a, b) > ONE_SIDE;
/** Whether it is turned past flat enough: a ring that can't be flat keeps it, noted as tight. */
export const ringTwisted = (graph: EditGraph, full: ArrayLike<number>, a: number, b: number) => ringTorsion(withoutDativeToZinc(graph), full, a, b) > FLAT;

/** Up to this size a ring with a trans double bond is out of reach: nothing here can hold its side (`transRing`). */
export const TRANS_RING = 12;
/** No atom with a triple bond or two double bonds, and no double bond with a side, in a ring smaller than this. */
export const STRAIGHT_RING = 8;

/**
 * The start for a new double bond in a ring of four to twelve with no side to keep: left to itself, the engine may settle
 * it trans, or turned halfway. The two ends move, with what hangs on them, into one plane with their ring neighbors. A
 * ring of seven or fewer that is flat enough is left alone. Undefined for any other bond, or where an end is held by a
 * second ring.
 */
function foldedCis({ graph, full, a, b, left, right }: OrderShapeInput): Float64Array | undefined {
  const ring = ringThrough(graph, a, b);
  if (ring.length < 4 || ring.length > TRANS_RING) return undefined;
  if (ring.length < STRAIGHT_RING && ringTorsion(graph, full, a, b) <= FLAT) return undefined;
  const inside = (list: readonly number[]) => list.find(i => ring.includes(i))!;
  const [p, q] = [inside(left), inside(right)];
  const hanging = ([[a, p], [b, q]] as const).map(([end, near]) => graph.neighbors[end]!.filter(i => i !== a && i !== b && i !== near).flatMap(i => sideOf(graph, i, end)));
  if (hanging.some(list => list.some(i => ring.includes(i)))) return undefined;
  const [length, sideA, sideB] = [bondLength(graph.elements[a]!, graph.elements[b]!, "double"), dist(full, a, p), dist(full, b, q)];
  const line = unit(sub(at(full, q), at(full, p)));
  const out = across(sub(add(at(full, a), at(full, b)), add(at(full, p), at(full, p))), line);
  const along = (dist(full, p, q) - (length ?? NaN)) / 2;
  if (!out || !(along < 0.95 * Math.min(sideA, sideB))) return undefined;
  const result = full.slice();
  for (const [k, [end, near, side, step]] of ([[a, p, sideA, along], [b, q, sideB, -along]] as const).entries()) {
    const place = add(add(at(full, near), line, step), out, Math.sqrt(side ** 2 - along ** 2));
    const shift = sub(place, at(full, end));
    for (const i of [end, ...hanging[k]!]) result.set(add(at(full, i), shift), 3 * i);
  }
  return result;
}

/**
 * Going up by `lines`: each end gives up that many hydrogens, those whose loss leaves it nearest to its new shape. A new
 * double bond outside a ring is turned to `side`, or to the nearer flat shape without one. With `lost`, those hydrogens
 * go and nothing is turned: the start tried when the turned one runs a bond through a ring.
 */
export function raisedShape(input: OrderShapeInput, lines: number, side: SideSign | undefined, lost?: readonly number[]): OrderStart {
  const { graph, drawnCount: n, a, b, order, left, right } = input;
  const { full: moved, moving } = slid(input);
  let full = (order === "double" && side === undefined && !lost && foldedCis(input)) || moved;
  const axis = unit(sub(at(full, b), at(full, a)));
  const planes = () => [planeDirection(graph, full, a, axis, left), planeDirection(graph, full, b, axis, right)] as const;
  let [planeA, planeB] = planes();
  if (order === "double" && !lost && moving.length && planeA && planeB) {
    const angle = Math.atan2(dot(cross(planeA, planeB), axis), dot(planeA, planeB));
    const flat = side === undefined ? (Math.abs(angle) <= Math.PI / 2 ? 0 : Math.PI) : side === 1 ? 0 : Math.PI;
    full = turned(full, { axis: [a, b], moving }, moving.includes(b) ? flat - angle : angle - flat);
    [planeA, planeB] = planes();
  }
  const own = (end: number) => graph.neighbors[end]!.filter(i => i >= n).sort((i, j) => i - j);
  /** Where the hydrogens that stay on `end` go, `direction` lying in its plane; without a rule, where they are. */
  const places = (end: number, heavy: readonly number[], direction: Vec3 | undefined): Vec3[] => {
    const count = own(end).length - lines;
    const out = unit(sub(at(full, end), at(full, end === a ? b : a)));
    const place = (v: Vec3) => add(at(full, end), v, dist(full, own(end)[0]!, end));
    if (count > 0 && order === "triple" && count + heavy.length === 1) return [place(out)];
    if (count > 0 && order === "double" && direction && count + heavy.length <= 2) {
      if (heavy.length) return [place(unit(add(out, unit(sub(at(full, end), at(full, heavy[0]!))))))];
      const two = [1, -1].map(k => place(add(add([0, 0, 0], out, 0.5), direction, k * Math.sqrt(0.75))));
      // A lone one (=NH) takes the nearer of the two.
      return count === 2 ? two : nearest(full, own(end), [two[0]!]).cost <= nearest(full, own(end), [two[1]!]).cost ? [two[0]!] : [two[1]!];
    }
    return own(end).filter(h => !lost?.includes(h - n)).slice(lost ? 0 : lines).map(h => at(full, h));
  };
  // An end with hydrogens only takes the other end's plane; two such ends the plane of the hydrogen that fits best.
  const shared = planeA ?? planeB;
  const directions = shared ? [shared] : [a, b].flatMap(end => own(end).map(h => across(unit(sub(at(full, h), at(full, end))), axis))).filter(v => v !== undefined);
  const tries = (directions.length ? directions : [undefined]).map(direction =>
    ([[a, left, planeA], [b, right, planeB]] as const).map(([end, heavy, plane]) => {
      const spots = places(end, heavy, heavy.length ? plane : direction);
      return { spots, ...nearest(full, own(end).filter(h => !lost?.includes(h - n)), spots) };
    }));
  const cost = (each: typeof tries[number]) => each[0]!.cost + each[1]!.cost;
  const best = tries.reduce((x, y) => cost(y) < cost(x) - 1e-9 ? y : x);
  const stays = new Map(best.flatMap(({ chosen, spots }) => chosen.map((h, k) => [h, spots[k]!] as const)));
  const gone = [a, b].flatMap(end => own(end).filter(h => !stays.has(h)).map(h => h - n)).sort((i, j) => i - j);
  return assembled({ graph, drawnCount: n, ends: [a, b] }, full, stays, gone, []);
}

/** The atoms of the graph whose hydrogens an edit changes. */
interface Ends { graph: EditGraph; drawnCount: number; ends: readonly number[] }

/**
 * Going down by `lines`: each end gets that many hydrogens back. `placed`: for each end the places of all its
 * hydrogens (RDKit's, or `openPlaces`); those it has take the nearest ones, the new ones the rest.
 */
export const loweredShape = ({ graph, drawnCount, a, b }: OrderShapeInput, full: Float64Array, placed: readonly [readonly Vec3[], readonly Vec3[]]) =>
  filledShape({ graph, drawnCount, ends: [a, b] }, full, placed);

/** `full` with every place of `placed`, a list for each of the ends, taken by a hydrogen: the ones there take the nearest, new ones the rest. */
export function filledShape(input: Ends, full: Float64Array, placed: readonly (readonly Vec3[])[]): OrderStart {
  const { graph, drawnCount: n, ends } = input;
  const stays = new Map<number, Vec3>();
  const fresh: { parent: number; place: Vec3 }[] = [];
  for (const [k, end] of ends.entries()) {
    const own = graph.neighbors[end]!.filter(i => i >= n).sort((i, j) => i - j);
    let best: { taken: number[]; cost: number } = { taken: own.map((_, i) => i), cost: Infinity };
    for (const taken of choices(placed[k]!.map((_, i) => i), own.length)) {
      const cost = own.reduce((sum, h, i) => sum + norm(sub(at(full, h), placed[k]![taken[i]!]!)) ** 2, 0);
      if (cost < best.cost - 1e-9) best = { taken, cost };
    }
    own.forEach((h, i) => stays.set(h, placed[k]![best.taken[i]!]!));
    placed[k]!.forEach((place, i) => { if (!best.taken.includes(i)) fresh.push({ parent: end, place }); });
  }
  return assembled(input, full, stays, [], fresh);
}

/**
 * The hydrogens `places` of an end that has nothing else, turned about its bond by at most 60 degrees until they stand
 * between the other end's neighbors `others`: exactly behind them, the engine finds no way to turn them.
 */
export function staggered(full: Float64Array, end: number, other: number, places: readonly Vec3[], others: readonly Vec3[]): Vec3[] {
  if (!places.length || !others.length) return [...places];
  const shape = Float64Array.from([...at(full, end), ...at(full, other), ...others[0]!, ...places.flat()]);
  const third = 2 * Math.PI / 3;
  const angle = ((dihedral(shape, 3, 0, 1, 2) % third) + third) % third;
  const now = turned(shape, { axis: [1, 0], moving: places.map((_, k) => 3 + k) }, third / 2 - angle);
  return places.map((_, k) => at(now, 3 + k));
}

/** The slid shape the new hydrogens of a lowered bond are placed on. */
export const loweredHeavy = (input: OrderShapeInput) => slid(input).full;

/** The start shape: the hydrogens of the ends that stay at `stays`, without the ones in `gone` (added ones, by index), and the new ones. */
export function assembled({ graph, drawnCount: n, ends }: Ends, full: Float64Array, stays: ReadonlyMap<number, Vec3>, gone: number[],
  fresh: { parent: number; place: Vec3 }[]): OrderStart {
  const kept = graph.elements.slice(n).flatMap((_, h) => gone.includes(h) ? [] : [h]);
  const parentOf = (h: number) => graph.neighbors[n + h]![0]!;
  return {
    drawn: full.slice(0, 3 * n), gone,
    hydrogens: [...kept.map(h => ends.includes(parentOf(h)) ? stays.get(n + h)! : at(full, n + h)), ...fresh.map(({ place }) => place)],
    parents: [...kept.map(parentOf), ...fresh.map(({ parent }) => parent)]
  };
}

/** Angstrom: no placed hydrogen comes nearer than this to an atom that is not its own. */
const APART = 1;

/**
 * Whether the hydrogens `put` (each on an atom of `ends`) are all at a bond's length from their atoms and clear of every
 * other atom of `full`, the ends' own hydrogens (which they replace) apart. RDKit places hydrogens on one point beside a
 * straight chain and counts them right all the same.
 */
export function hydrogensApart(graph: EditGraph, drawnCount: number, full: Float64Array, ends: readonly number[], put: readonly { parent: number; place: Vec3 }[]): boolean {
  const replaced = new Set(ends.flatMap(end => graph.neighbors[end]!.filter(i => i >= drawnCount)));
  return put.every(({ parent, place }, k) => {
    const length = bondLength(graph.elements[parent]!, "H", "single");
    if (length === undefined || Math.abs(norm(sub(place, at(full, parent))) - length) > BOND_TOLERANCE) return false;
    const others = [...put.filter((_, j) => j !== k).map(each => each.place), ...graph.elements.flatMap((_, i) => i === parent || replaced.has(i) ? [] : [at(full, i)])];
    return others.every(point => norm(sub(place, point)) >= APART);
  });
}

/**
 * Without RDKit's: `count` places for hydrogens on `end` beside its drawn neighbors, flat (two in a plane) or
 * tetrahedral. `way`: the way out, where it is known better, but for a flat end with one neighbor, or two not in line,
 * whose way out is away from them: there it is the direction across the double bond in its plane (`planeBeyond`), and
 * the two places stand in that plane. `length`: how far out. An `end` without neighbors gets up to four corners of a
 * tetrahedron, the first along `way`.
 */
export function openPlaces(full: Float64Array, end: number, heavy: readonly number[], count: number, flat: boolean, way?: Vec3, length = 1.09): Vec3[] {
  const rays = heavy.map(i => unit(sub(at(full, i), at(full, end))));
  const out = unit(rays.reduce<Vec3>((sum, ray) => sub(sum, ray), [0, 0, 0]));
  const some = (axis: Vec3) => unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  // Two neighbors in line leave none.
  const lone = !rays.length;
  const straight = norm(rays.reduce<Vec3>((sum, ray) => add(sum, ray), [0, 0, 0])) < 0.1;
  const planar = flat && !straight && (rays.length === 1 || rays.length === 2);
  const lead = planar ? out : way ?? (lone ? [1, 0, 0] as Vec3 : straight ? some(rays[0]!) : out);
  const side = planar && rays.length === 1 ? (way && across(way, out)) ?? some(lead) : rays.length === 2 ? unit(cross(rays[0]!, lead)) : some(lead);
  const round = (from: number, spread: number, k: number): Vec3 => {
    const turn = from + (2 * Math.PI * k) / 3, other = cross(lead, side);
    return add(add(add([0, 0, 0], lead, Math.cos(spread)), side, Math.sin(spread) * Math.cos(turn)), other, Math.sin(spread) * Math.sin(turn));
  };
  const directions: Vec3[] = lone ? [lead, ...[0, 1, 2].map(k => round(0, Math.acos(-1 / 3), k))]
    : rays.length >= 3 || (flat && rays.length === 2) ? [lead]
    : rays.length === 2 ? [1, -1].map(k => add(add([0, 0, 0], lead, Math.sqrt(1 / 3)), side, k * Math.sqrt(2 / 3)))
    : flat ? [1, -1].map(k => add(add([0, 0, 0], lead, 0.5), side, k * Math.sqrt(0.75)))
    : [0, 1, 2].map(k => round(0, Math.acos(1 / 3), k));
  return directions.slice(0, count).map(direction => add(at(full, end), direction, length));
}

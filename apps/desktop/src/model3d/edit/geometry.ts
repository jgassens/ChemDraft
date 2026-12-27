/**
 * Plain 3D geometry for editing a model: the molecule as a graph of every engine atom (drawn atoms, then the
 * added hydrogens), normal bond lengths, the soundness check of a shape, and turning single bonds.
 * Angstrom throughout; no engine, RDKit or page here.
 */
export type Vec3 = [number, number, number];

export interface EditGraph {
  /** Element of each engine atom: the engine's own (a stand-in's element for a group label), then "H". */
  elements: readonly string[];
  /** Bonds between engine atoms with their order; added hydrogens are single bonds to their parents. */
  bonds: readonly { a: number; b: number; order: string }[];
  neighbors: readonly number[][];
}

export function editGraph(elements: readonly string[], bonds: EditGraph["bonds"]): EditGraph {
  const neighbors = elements.map(() => [] as number[]);
  for (const { a, b } of bonds) {
    neighbors[a]!.push(b);
    neighbors[b]!.push(a);
  }
  return { elements, bonds, neighbors };
}

export const at = (shape: ArrayLike<number>, i: number): Vec3 => [shape[3 * i]!, shape[3 * i + 1]!, shape[3 * i + 2]!];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => { const n = norm(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
export const dist = (shape: ArrayLike<number>, i: number, j: number) => norm(sub(at(shape, i), at(shape, j)));

/** Covalent radii (Pyykkö), single, double and triple, in Angstrom; UFF's lengths sit within 0.1 of their sums. */
const RADII: Record<string, [number, number?, number?]> = {
  H: [0.32], D: [0.32], T: [0.32], B: [0.85, 0.78, 0.73], C: [0.75, 0.67, 0.60], N: [0.71, 0.60, 0.54], O: [0.63, 0.57, 0.53],
  F: [0.64], Si: [1.16, 1.07, 1.02], P: [1.11, 1.02, 0.94], S: [1.03, 0.94, 0.95], Cl: [0.99], Ge: [1.21, 1.11], As: [1.21, 1.14],
  Se: [1.16, 1.07], Br: [1.14], Sb: [1.40, 1.33], Te: [1.36, 1.28], I: [1.33]
};

/** The normal length of a bond between two elements; undefined for an element or order without one. */
export function bondLength(a: string, b: string, order: string): number | undefined {
  const k = order === "double" ? 1 : order === "triple" ? 2 : 0;
  const r = (e: string) => RADII[e]?.[k] ?? (k ? undefined : RADII[e]?.[0]);
  const [ra, rb] = [r(a), r(b)];
  if (ra === undefined || rb === undefined) return undefined;
  if (order !== "aromatic") return ra + rb;
  const double = bondLength(a, b, "double");
  return double === undefined ? undefined : (ra + rb + double) / 2;
}

/** How far a bond may be from its normal length, and how close two atoms may come. */
export const BOND_TOLERANCE = 0.25;
const SMALLEST_ANGLE_DEGREES = 50;
const CLOSEST_WITH_HYDROGEN = 1.0;
const CLOSEST_HEAVY = 1.8;

/**
 * Why a shape is not sound, or undefined: a bond far from its normal length, a crushed angle, two atoms on top of
 * each other (hydrogens included), or a bond through a ring of up to eight atoms.
 */
export function soundShape(graph: EditGraph, shape: ArrayLike<number>): string | undefined {
  if (shape.length !== graph.elements.length * 3 || !Array.prototype.every.call(shape, Number.isFinite)) return "the shape has missing or infinite coordinates";
  const name = (i: number) => `${graph.elements[i]}${i + 1}`;
  for (const { a, b, order } of graph.bonds) {
    const normal = bondLength(graph.elements[a]!, graph.elements[b]!, order);
    const length = dist(shape, a, b);
    if (normal !== undefined && Math.abs(length - normal) > BOND_TOLERANCE) {
      return `the bond ${name(a)}-${name(b)} would be ${length.toFixed(2)} Å long instead of about ${normal.toFixed(2)} Å`;
    }
  }
  const cosLimit = Math.cos((SMALLEST_ANGLE_DEGREES * Math.PI) / 180);
  for (const [center, near] of graph.neighbors.entries()) {
    for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) {
      const [u, v] = [sub(at(shape, near[i]!), at(shape, center)), sub(at(shape, near[j]!), at(shape, center))];
      if (dot(u, v) / (norm(u) * norm(v)) > cosLimit) return `the angle at ${name(center)} would be crushed`;
    }
  }
  const close = new Set(graph.neighbors.flatMap((near, i) => [i, ...near, ...near.flatMap(n => graph.neighbors[n]!)].map(j => `${i}:${j}`)));
  const n = graph.elements.length;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const limit = graph.elements[i] === "H" || graph.elements[j] === "H" ? CLOSEST_WITH_HYDROGEN : CLOSEST_HEAVY;
    if (!close.has(`${i}:${j}`) && dist(shape, i, j) < limit) return `${name(i)} and ${name(j)} would lie on top of each other`;
  }
  const threaded = bondThroughRing(graph, shape);
  return threaded ? `the bond ${name(threaded[0])}-${name(threaded[1])} would go through a ring` : undefined;
}

/** Rings of three to eight atoms, each once, as atom lists. */
export function smallRings(graph: EditGraph, largest = 8): number[][] {
  const rings: number[][] = [];
  const walk = (path: number[]) => {
    for (const next of graph.neighbors[path.at(-1)!]!) {
      if (graph.elements[next] === "H") continue;
      if (next === path[0] && path.length >= 3 && path[1]! < path.at(-1)!) rings.push(path);
      else if (path.length < largest && next > path[0]! && !path.includes(next)) walk([...path, next]);
    }
  };
  graph.elements.forEach((element, i) => { if (element !== "H") walk([i]); });
  return rings;
}

/** A bond that passes through the fan of triangles spanning a small ring it has no atom in. */
function bondThroughRing(graph: EditGraph, shape: ArrayLike<number>): [number, number] | undefined {
  for (const ring of smallRings(graph)) {
    const center = ring.reduce<Vec3>((sum, i) => add(sum, at(shape, i), 1 / ring.length), [0, 0, 0]);
    for (const { a, b } of graph.bonds) {
      if (ring.includes(a) || ring.includes(b)) continue;
      if (ring.some((i, k) => pierces(at(shape, a), at(shape, b), center, at(shape, i), at(shape, ring[(k + 1) % ring.length]!)))) return [a, b];
    }
  }
  return undefined;
}

function pierces(p: Vec3, q: Vec3, a: Vec3, b: Vec3, c: Vec3): boolean {
  const d = sub(q, p), e1 = sub(b, a), e2 = sub(c, a), h = cross(d, e2), det = dot(e1, h);
  if (Math.abs(det) < 1e-8) return false;
  const s = sub(p, a), u = dot(s, h) / det, v = dot(d, cross(s, e1)) / det, t = dot(e2, cross(s, e1)) / det;
  return u > -1e-7 && v > -1e-7 && u + v < 1 + 1e-7 && t > 1e-6 && t < 1 - 1e-6;
}

/** The atoms reached from `from` without crossing the bond to `but`. */
export function sideOf(graph: EditGraph, from: number, but: number): number[] {
  const seen = new Set([but, from]);
  const out = [from];
  for (let k = 0; k < out.length; k++) {
    for (const next of graph.neighbors[out[k]!]!) if (!seen.has(next)) { seen.add(next); out.push(next); }
  }
  return out;
}

/** Bonds counted from `from` to every atom; Infinity for another piece. */
export function bondsAway(graph: EditGraph, from: number): number[] {
  const away = graph.elements.map(() => Infinity);
  away[from] = 0;
  const queue = [from];
  for (let k = 0; k < queue.length; k++) {
    for (const next of graph.neighbors[queue[k]!]!) if (away[next] === Infinity) { away[next] = away[queue[k]!]! + 1; queue.push(next); }
  }
  return away;
}

const orderOf = (graph: EditGraph, a: number, b: number) =>
  graph.bonds.find(bond => (bond.a === a && bond.b === b) || (bond.a === b && bond.b === a))?.order;
const hasDouble = (graph: EditGraph, atom: number) => graph.neighbors[atom]!.some(n => ["double", "aromatic"].includes(orderOf(graph, atom, n)!));
const isCarbonyl = (graph: EditGraph, atom: number) =>
  graph.elements[atom] === "C" && graph.neighbors[atom]!.some(n => ["O", "S"].includes(graph.elements[n]!) && orderOf(graph, atom, n) === "double");

/** C(=O)-N bonds, as [carbon, nitrogen]: an amide never turns. */
export function amideBonds(graph: EditGraph): [number, number][] {
  return graph.bonds.flatMap(({ a, b, order }) => order !== "single" ? []
    : isCarbonyl(graph, a) && graph.elements[b] === "N" ? [[a, b] as [number, number]]
    : isCarbonyl(graph, b) && graph.elements[a] === "N" ? [[b, a] as [number, number]] : []);
}

/** For each amide and each atom on its nitrogen: whether it is on the oxygen's side (cis). */
export function amideSides(graph: EditGraph, shape: ArrayLike<number>): boolean[] {
  return amideBonds(graph).flatMap(([c, n]) => {
    const o = graph.neighbors[c]!.find(x => ["O", "S"].includes(graph.elements[x]!) && orderOf(graph, c, x) === "double")!;
    return graph.neighbors[n]!.filter(x => x !== c).map(x => Math.abs(dihedral(shape, o, c, n, x)) < Math.PI / 2);
  });
}

export function dihedral(shape: ArrayLike<number>, a: number, b: number, c: number, d: number): number {
  const b1 = sub(at(shape, b), at(shape, a)), b2 = sub(at(shape, c), at(shape, b)), b3 = sub(at(shape, d), at(shape, c));
  const n1 = cross(b1, b2), n2 = cross(b2, b3);
  return Math.atan2(dot(cross(n1, n2), unit(b2)), dot(n1, n2));
}

/** A bond that may turn, the atoms that turn with it (its smaller side), and the angles it may take. */
export interface TurnableBond { axis: [number, number]; moving: number[]; angles: readonly number[] }

const FREE_ANGLES = Array.from({ length: 23 }, (_, k) => ((k + 1) * 15 * Math.PI) / 180);
/**
 * Single bonds outside rings with heavy atoms beyond both ends, each with its smaller side. Amides never turn;
 * esters and bonds between two double-bonded atoms only by half a turn.
 */
export function turnableBonds(graph: EditGraph, rings: readonly number[][]): TurnableBond[] {
  const amides = new Set(amideBonds(graph).map(pair => [...pair].sort().join("-")));
  const inRing = (a: number, b: number) => rings.some(r => r.some((x, k) => (x === a && r[(k + 1) % r.length] === b) || (x === b && r[(k + 1) % r.length] === a)));
  const heavyBeyond = (atom: number, but: number) => graph.neighbors[atom]!.some(n => n !== but && graph.elements[n] !== "H");
  return graph.bonds.flatMap(({ a, b, order }) => {
    if (order !== "single" || graph.elements[a] === "H" || graph.elements[b] === "H" || inRing(a, b) || amides.has([a, b].sort().join("-"))) return [];
    if (!heavyBeyond(a, b) || !heavyBeyond(b, a)) return [];
    const [sideA, sideB] = [sideOf(graph, a, b), sideOf(graph, b, a)];
    const half = (hasDouble(graph, a) && hasDouble(graph, b)) || ((isCarbonyl(graph, a) && graph.elements[b] === "O") || (isCarbonyl(graph, b) && graph.elements[a] === "O"));
    const turn: TurnableBond = sideA.length <= sideB.length ? { axis: [b, a], moving: sideA, angles: [] } : { axis: [a, b], moving: sideB, angles: [] };
    return [{ ...turn, angles: half ? [Math.PI] : FREE_ANGLES }];
  });
}

/** `shape` with `moving` turned by `angle` about the axis from `axis[0]` to `axis[1]`. */
export function turned(shape: Float64Array, { axis, moving }: Pick<TurnableBond, "axis" | "moving">, angle: number): Float64Array {
  const out = shape.slice();
  const origin = at(shape, axis[1]);
  const k = unit(sub(origin, at(shape, axis[0])));
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  for (const i of moving) {
    const v = sub(at(shape, i), origin);
    // Rodrigues' rotation.
    const rotated = add(add([v[0] * cos, v[1] * cos, v[2] * cos], cross(k, v), sin), k, dot(k, v) * (1 - cos));
    out.set(add(origin, rotated), 3 * i);
  }
  return out;
}

/** Whether an atom of `moving` comes too near one that stays, not counting pairs three bonds apart or fewer. */
function clashes(graph: EditGraph, shape: ArrayLike<number>, moving: readonly number[], ignore: ReadonlySet<number>): boolean {
  const movingSet = new Set(moving);
  let cache = nearCache.get(graph);
  if (!cache) nearCache.set(graph, cache = new Map());
  for (const i of moving) {
    if (ignore.has(i)) continue;
    let near = cache.get(i);
    if (!near) cache.set(i, near = bondsAwayWithin(graph, i, 3));
    for (let j = 0; j < graph.elements.length; j++) {
      if (movingSet.has(j) || ignore.has(j) || near.has(j)) continue;
      const hydrogens = (graph.elements[i] === "H" ? 1 : 0) + (graph.elements[j] === "H" ? 1 : 0);
      if (dist(shape, i, j) < [2.6, 2.1, 1.7][hydrogens]!) return true;
    }
  }
  return false;
}

const nearCache = new WeakMap<EditGraph, Map<number, Set<number>>>();

function bondsAwayWithin(graph: EditGraph, from: number, most: number): Set<number> {
  let front = [from];
  const seen = new Set(front);
  for (let step = 0; step < most; step++) front = front.flatMap(a => graph.neighbors[a]!.filter(n => !seen.has(n) && seen.add(n)));
  return seen;
}

/**
 * Turns the bonds one at a time, twice round, keeping each angle that lowers `cost` without a collision:
 * plain geometry, the rest of the molecule never moves. `ignore` atoms take no part in collisions.
 */
export function turnSearch(
  graph: EditGraph, shape: Float64Array, bonds: readonly TurnableBond[], cost: (shape: Float64Array) => number, ignore: ReadonlySet<number> = new Set()
): Float64Array {
  let best = shape;
  let bestCost = cost(shape);
  for (let round = 0; round < 2; round++) {
    for (const bond of bonds) {
      for (const angle of bond.angles) {
        const next = turned(best, bond, angle);
        const value = cost(next);
        if (value < bestCost - 1e-6 && !clashes(graph, next, bond.moving, ignore)) [best, bestCost] = [next, value];
      }
    }
  }
  return best;
}

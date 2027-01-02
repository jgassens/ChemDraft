/**
 * Plain 3D geometry for editing a model: the molecule as a graph of every engine atom (drawn atoms, then the
 * added hydrogens), normal bond lengths, the soundness check of a shape, and turning single bonds.
 * Angstrom throughout; no engine, RDKit or page here.
 */
import { zincBondLength, zincBondRange } from "./zincEdit";

export type Vec3 = [number, number, number];

export interface EditGraph {
  /** Element of each engine atom: the engine's own (a stand-in's element for a group label), then "H". */
  elements: readonly string[];
  /** Bonds between engine atoms with their order; added hydrogens are single bonds to their parents. */
  bonds: readonly { a: number; b: number; order: string; marked?: boolean; dativeToZinc?: true }[];
  neighbors: readonly number[][];
  /** The zinc atoms; left out where there are none. */
  zincs?: readonly number[];
}

export function editGraph(elements: readonly string[], bonds: EditGraph["bonds"]): EditGraph {
  const neighbors = elements.map(() => [] as number[]);
  for (const { a, b } of bonds) {
    neighbors[a]!.push(b);
    neighbors[b]!.push(a);
  }
  const zincs = elements.flatMap((element, i) => element === "Zn" ? [i] : []);
  return { elements, bonds, neighbors, ...(zincs.length ? { zincs } : {}) };
}

const bare = new WeakMap<EditGraph, EditGraph>();
/**
 * The graph as the drawing's stereo is read, without the dative bonds to zinc: a ring that closes only through one is
 * no ring for cis and trans. The same graph when there are none.
 */
export function withoutDativeToZinc(graph: EditGraph): EditGraph {
  if (!graph.zincs) return graph;
  let made = bare.get(graph);
  if (!made) bare.set(graph, made = graph.bonds.some(bond => bond.dativeToZinc) ? editGraph(graph.elements, graph.bonds.filter(bond => !bond.dativeToZinc)) : graph);
  return made;
}

const ligand = new WeakMap<EditGraph, EditGraph>();
/** The graph without any bond to zinc, dative or ordinary: what a biaryl axis is protected by is the ligand's alone. */
function withoutZincBonds(graph: EditGraph): EditGraph {
  if (!graph.zincs) return graph;
  let made = ligand.get(graph);
  if (!made) ligand.set(graph, made = editGraph(graph.elements, graph.bonds.filter(({ a, b }) => !graph.zincs!.includes(a) && !graph.zincs!.includes(b))));
  return made;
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
  if (!["single", "double", "triple", "aromatic"].includes(order)) return undefined;
  const k = order === "double" ? 1 : order === "triple" ? 2 : 0;
  const r = (e: string) => RADII[e]?.[k];
  const [ra, rb] = [r(a), r(b)];
  if (ra === undefined || rb === undefined) return undefined;
  if (order !== "aromatic") return ra + rb;
  const double = bondLength(a, b, "double");
  return double === undefined ? undefined : (ra + rb + double) / 2;
}

/** `bondLength`, or where a single bond to zinc starts, which has none (`zincBondLength`). */
export const editBondLength = (a: string, b: string, order: string): number | undefined =>
  bondLength(a, b, order) ?? (order === "single" ? zincBondLength(a, b) : undefined);

/** Single-bond covalent radii (Pyykkö) of elements `RADII` lacks, in Angstrom, for a bond whose length is known by no rule here. */
const MORE_RADII: Record<string, number> = {
  Li: 1.33, Be: 1.02, Na: 1.55, Mg: 1.39, Al: 1.26, K: 1.96, Ca: 1.71, Ti: 1.36, V: 1.34, Cr: 1.22, Mn: 1.19, Fe: 1.16, Co: 1.11,
  Ni: 1.10, Cu: 1.12, Zn: 1.18, Ga: 1.24, Rb: 2.10, Sr: 1.85, Ru: 1.25, Rh: 1.25, Pd: 1.20, Ag: 1.28, Cd: 1.36, In: 1.42, Sn: 1.40,
  Cs: 2.32, Ba: 1.96, Pt: 1.23, Au: 1.24, Hg: 1.33, Tl: 1.44, Pb: 1.44, Bi: 1.51
};
/** A radius for an element no table here holds: about a heavier main-group atom's. */
const SOME_RADIUS = 1.3;

/**
 * The length a new single bond starts at: `editBondLength`, or where no rule here knows one, the sum of the two atoms' single
 * covalent radii. A new bond is never refused for its length.
 */
export const newBondLength = (a: string, b: string): number => editBondLength(a, b, "single") ??
  [a, b].reduce((sum, e) => sum + (RADII[e]?.[0] ?? MORE_RADII[e] ?? SOME_RADIUS), 0);

/**
 * Where a new bond leaves an atom that has no hydrogen to give for it, each as a direction from the atom: at a flat atom of
 * three bonds, straight above and below its plane; at one of four or more, opposite each of its bonds, so that the five make
 * a trigonal bipyramid; at one of one or two bonds, or a pyramid of three, where its lone pair points.
 */
export function fullAtomPlaces(shape: ArrayLike<number>, atom: number, neighbors: readonly number[]): Vec3[] {
  const from = at(shape, atom);
  const rays = neighbors.map(i => unit(sub(at(shape, i), from)));
  if (rays.length >= 4) return rays.map(ray => [-ray[0], -ray[1], -ray[2]]);
  const sum = rays.reduce<Vec3>((total, ray) => add(total, ray), [0, 0, 0]);
  if (rays.length === 3 && norm(sum) < 0.5) {
    const up = unit(cross(sub(rays[1]!, rays[0]!), sub(rays[2]!, rays[0]!)));
    return [up, [-up[0], -up[1], -up[2]]];
  }
  if (norm(sum) >= 0.1) return [unit([-sum[0], -sum[1], -sum[2]])];
  return rays.length ? [unit(cross(rays[0]!, Math.abs(rays[0]![0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]))] : [[1, 0, 0]];
}

/**
 * Where `count` hydrogens start on `atom` that took a new bond toward `partner` and keeps `neighbors`: opposite the sum of the
 * rays to all of them (the fourth place of a tetrahedron), fanned about that way where there are several. The engine settles them.
 */
export function raisedHydrogenPlaces(shape: ArrayLike<number>, atom: number, neighbors: readonly number[], partner: Vec3, count: number, length: number): Vec3[] {
  const from = at(shape, atom);
  const rays = [...neighbors.map(i => sub(at(shape, i), from)), sub(partner, from)].map(unit);
  const sum = rays.reduce<Vec3>((total, ray) => add(total, ray), [0, 0, 0]);
  const free: Vec3 = norm(sum) >= 0.3 ? unit([-sum[0], -sum[1], -sum[2]])
    : unit(cross(rays[0]!, Math.abs(rays[0]![0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  if (count === 1) return [add(from, free, length)];
  const v = unit(cross(free, Math.abs(free[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const w = cross(free, v);
  return Array.from({ length: count }, (_, k) => {
    const turn = 2 * Math.PI * k / count;
    const side: Vec3 = [0, 1, 2].map(i => Math.cos(turn) * v[i]! + Math.sin(turn) * w[i]!) as Vec3;
    return add(from, unit(add(free, side, 1.4)), length);
  });
}

/** How far from an atom of `element` a new hydrogen starts: the engine settles it. */
export const hydrogenLength = (element: string) => element === "C" ? 1.09 : bondLength(element, "H", "single") ?? 1.09;

/** How far a bond may be from its normal length, and how close two atoms may come. */
export const BOND_TOLERANCE = 0.25;
// van der Waals radii in Å.
export const VDW: Record<string, number> = {
  H: 1.2, D: 1.2, T: 1.2, B: 1.92, C: 1.7, N: 1.55, O: 1.52, F: 1.47, Si: 2.1, P: 1.8, S: 1.8,
  Cl: 1.75, Ge: 2.11, As: 1.85, Se: 1.9, Br: 1.85, Sb: 2.06, Te: 2.06, I: 1.98, Zn: 1.39
};
const hydrogen = (e: string) => ["H", "D", "T"].includes(e);

export function angleFloor(graph: EditGraph, center: number, a: number, b: number): number {
  // Two-coordinate cumulenes are linear. A sulfone also has two double bonds.
  const orders = graph.neighbors[center]!.map(n => orderOf(graph, center, n));
  if (orders.includes("triple") || (["C", "N"].includes(graph.elements[center]!) && orders.length === 2 && orders.every(order => order === "double"))) return 140;
  // Zinc's chelate angles go down to about 65 degrees, and one atom that holds it with two others to about 60.
  if (graph.zincs && [center, a, b].some(i => graph.zincs!.includes(i))) return 50;
  const near = graph.neighbors[a]!;
  if (near.includes(b)) return 38;
  return near.some(n => n !== center && graph.neighbors[b]!.includes(n)) ? 65 : 80;
}

/** How close two non-bonded atoms may come, or undefined for a bonded pair. The same limits guide pieces apart. */
export function contactLimit(graph: EditGraph, i: number, j: number): number | undefined {
  if (graph.neighbors[i]!.includes(j)) return undefined;
  const [a, b] = [graph.elements[i]!, graph.elements[j]!];
  const near = bondsAwayWithin(graph, i, 3);
  const light = hydrogen(a) || hydrogen(b);
  const two = near.has(j) && graph.neighbors[i]!.some(n => graph.neighbors[n]!.includes(j));
  // The shortest settled 1,4 contacts in the real tests are about 0.8 of the sum.
  const factor = near.has(j) ? (light ? 0.5 : 0.6) : (light ? 0.55 : 0.7);
  return two ? (light ? 1.0 : 1.6) : (VDW[a]! + VDW[b]!) * factor;
}

/**
 * Why a shape is not sound, or undefined: a bond far from its normal length, a crushed angle, two atoms on top of
 * each other (hydrogens included), or a bond through a ring of up to sixteen atoms.
 */
export function soundShape(graph: EditGraph, shape: ArrayLike<number>): string | undefined {
  if (shape.length !== graph.elements.length * 3 || !Array.prototype.every.call(shape, Number.isFinite)) return "the shape has missing or infinite coordinates";
  const name = (i: number) => `${graph.elements[i]}${i + 1}`;
  for (const { a, b, order } of graph.bonds) {
    const normal = bondLength(graph.elements[a]!, graph.elements[b]!, order);
    const length = dist(shape, a, b);
    const range = normal === undefined && order === "single" ? zincBondRange(graph.elements[a]!, graph.elements[b]!) : undefined;
    if (range && length >= range[0] && length <= range[1]) continue;
    if (range) return `the bond ${name(a)}-${name(b)} would be ${length.toFixed(2)} Å long instead of ${range.join(" to ")} Å`;
    if (normal === undefined) return `the bond ${name(a)}-${name(b)} has no known length`;
    if (Math.abs(length - normal) > BOND_TOLERANCE) {
      return `the bond ${name(a)}-${name(b)} would be ${length.toFixed(2)} Å long instead of about ${normal.toFixed(2)} Å`;
    }
  }
  for (const [center, near] of graph.neighbors.entries()) {
    for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) {
      const [u, v] = [sub(at(shape, near[i]!), at(shape, center)), sub(at(shape, near[j]!), at(shape, center))];
      const cosLimit = Math.cos(angleFloor(graph, center, near[i]!, near[j]!) * Math.PI / 180);
      if (dot(u, v) / (norm(u) * norm(v)) > cosLimit) return `the angle at ${name(center)} would be crushed`;
    }
  }
  const threaded = bondThroughRing(graph, shape);
  if (threaded) return `the bond ${name(threaded[0])}-${name(threaded[1])} would go through a ring`;
  for (const i of graph.elements.keys()) {
    for (let j = i + 1; j < graph.elements.length; j++) {
      const limit = contactLimit(graph, i, j);
      if (limit !== undefined && dist(shape, i, j) < limit) return `${name(i)} and ${name(j)} would lie on top of each other`;
    }
  }
  return undefined;
}

/** Whether two atoms of a shape lie on one point (within a tenth of an Angstrom), bonded or not. */
export function onOnePoint(shape: ArrayLike<number>): boolean {
  const count = shape.length / 3;
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) if (dist(shape, i, j) < 0.1) return true;
  return false;
}

/** Shortest path with the direct bond removed. No size cutoff for detecting ring bonds. */
const paths = new WeakMap<EditGraph, Map<string, number[]>>();
export function ringThrough(graph: EditGraph, a: number, b: number): readonly number[] {
  if (graph.neighbors[a]!.length < 2 || graph.neighbors[b]!.length < 2) return [];
  let cache = paths.get(graph);
  if (!cache) paths.set(graph, cache = new Map());
  const key = [a, b].sort().join("-");
  const known = cache.get(key);
  if (known) return known;
  const queue = [a], previous = new Map([[a, a]]);
  for (let k = 0; k < queue.length && !previous.has(b); k++) {
    const i = queue[k]!;
    for (const j of graph.neighbors[i]!) {
      if ((i === a && j === b) || previous.has(j)) continue;
      previous.set(j, i);
      queue.push(j);
    }
  }
  const path: number[] = [];
  if (previous.has(b)) {
    for (let i = b; i !== a; i = previous.get(i)!) path.push(i);
    path.push(a);
  }
  cache.set(key, path);
  return path;
}

export function smallRings(graph: EditGraph, largest = 16): number[][] {
  const rings = new Map<string, number[]>();
  for (const { a, b } of graph.bonds) {
    const path = ringThrough(graph, a, b);
    if (!path.length || path.length > largest) continue;
    const edges = path.map((x, i) => [x, path[(i + 1) % path.length]!].sort().join("-"));
    rings.set(edges.sort().join(), [...path]);
  }
  return [...rings.values()];
}

/** A bond that passes through the fan of triangles spanning a small ring it has no atom in; only bonds at `atoms` if given. */
export function bondThroughRing(graph: EditGraph, shape: ArrayLike<number>, atoms?: ReadonlySet<number>): [number, number] | undefined {
  for (const ring of smallRings(graph)) {
    const center = ring.reduce<Vec3>((sum, i) => add(sum, at(shape, i), 1 / ring.length), [0, 0, 0]);
    for (const { a, b } of graph.bonds) {
      if (ring.includes(a) || ring.includes(b) || (atoms && !atoms.has(a) && !atoms.has(b))) continue;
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

export const orderOf = (graph: EditGraph, a: number, b: number) =>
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

/** HeldStereo::addBiarylAxis in the pull engine, also protecting explicitly marked axes. */
export function protectedAxis(whole: EditGraph, a: number, b: number): boolean {
  // A ring that closes through zinc turns nothing over, so it is no ring here.
  const graph = withoutZincBonds(whole);
  const places = (end: number, other: number) => {
    const near = graph.neighbors[end]!.filter(n => n !== other);
    const sp2 = hasDouble(graph, end) || (graph.elements[end] === "N" && near.every(n => hasDouble(graph, n)));
    return sp2 && near.length === 2 && near.every(n => ringThrough(graph, end, n).length) ? near : [];
  };
  const near = places(a, b), far = places(b, a);
  if (!near.length || !far.length || ringThrough(graph, a, b).length) return false;
  const crowded = [...near, ...far].filter(i => graph.neighbors[i]!.filter(n => !hydrogen(graph.elements[n]!)).length >= 3);
  return crowded.length >= 3 || graph.bonds.some(bond => bond.marked &&
    (bond.a === a || bond.a === b || bond.b === a || bond.b === b));
}

/** A bond that may turn, the atoms that turn with it (its smaller side), and the angles it may take. */
export interface TurnableBond { axis: [number, number]; moving: number[]; angles: readonly number[] }

const FREE_ANGLES = Array.from({ length: 23 }, (_, k) => ((k + 1) * 15 * Math.PI) / 180);
/**
 * Single bonds outside rings with heavy atoms beyond both ends, each with its smaller side. Amides never turn;
 * esters and bonds between two double-bonded atoms only by half a turn.
 */
export function turnableBonds(graph: EditGraph, _rings?: readonly number[][]): TurnableBond[] {
  const amides = new Set(amideBonds(graph).map(pair => [...pair].sort().join("-")));
  const heavyBeyond = (atom: number, but: number) => graph.neighbors[atom]!.some(n => n !== but && graph.elements[n] !== "H");
  return graph.bonds.flatMap(({ a, b, order }) => {
    if (order !== "single" || graph.elements[a] === "H" || graph.elements[b] === "H" || ringThrough(graph, a, b).length || protectedAxis(graph, a, b) || amides.has([a, b].sort().join("-"))) return [];
    if (!heavyBeyond(a, b) || !heavyBeyond(b, a)) return [];
    const [sideA, sideB] = [sideOf(graph, a, b), sideOf(graph, b, a)];
    const half = (hasDouble(graph, a) && hasDouble(graph, b)) || ((isCarbonyl(graph, a) && graph.elements[b] === "O") || (isCarbonyl(graph, b) && graph.elements[a] === "O"));
    const turn: TurnableBond = sideA.length <= sideB.length ? { axis: [b, a], moving: sideA, angles: [] } : { axis: [a, b], moving: sideB, angles: [] };
    return [{ ...turn, angles: half ? [Math.PI] : FREE_ANGLES }];
  });
}

/** `shape` with `moving` turned by `angle` about the axis from `axis[0]` to `axis[1]`. */
export function turned(shape: Float64Array, { axis, moving }: Pick<TurnableBond, "axis" | "moving">, angle: number): Float64Array {
  return rotated(shape, moving, at(shape, axis[1]), sub(at(shape, axis[1]), at(shape, axis[0])), angle);
}

/** `shape` with `moving` turned about an explicit origin and axis, by Rodrigues' rotation. */
export function rotated(shape: Float64Array, moving: readonly number[], origin: Vec3, axis: Vec3, angle: number): Float64Array {
  const out = shape.slice();
  const k = unit(axis);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  for (const i of moving) {
    const v = sub(at(shape, i), origin);
    const next = add(add([v[0] * cos, v[1] * cos, v[2] * cos], cross(k, v), sin), k, dot(k, v) * (1 - cos));
    out.set(add(origin, next), 3 * i);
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

export function bondsAwayWithin(graph: EditGraph, from: number, most: number): Set<number> {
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
  graph: EditGraph, shape: Float64Array, bonds: readonly TurnableBond[], cost: (shape: Float64Array) => number, ignore: ReadonlySet<number> = new Set(),
  deadline = Infinity
): Float64Array {
  let best = shape;
  let bestCost = cost(shape);
  for (let round = 0; round < 2; round++) {
    for (const bond of bonds) {
      for (const angle of bond.angles) {
        if (performance.now() >= deadline) return best;
        const next = turned(best, bond, angle);
        const value = cost(next);
        if (value < bestCost - 1e-6 && !clashes(graph, next, bond.moving, ignore)) [best, bestCost] = [next, value];
      }
    }
  }
  return best;
}

/**
 * A class for each atom, from `seeds` (what each atom is by itself) and, round after round, its neighbors' classes and
 * the orders of its bonds: atoms in different classes are different for certain, atoms in one class may still be. The
 * bonds of a conjugated ring count alike, whichever way its double bonds are drawn.
 */
export function atomClasses(graph: EditGraph, seeds: readonly string[]): number[] {
  const near = graph.neighbors.map(() => [] as { j: number; order: string }[]);
  for (const { a, b, order } of graph.bonds) {
    const ring = ringThrough(graph, a, b).length;
    const kind = ring > 0 && ring < 8 && hasDouble(graph, a) && hasDouble(graph, b) ? "ring" : order;
    near[a]!.push({ j: b, order: kind });
    near[b]!.push({ j: a, order: kind });
  }
  const numbered = (texts: readonly string[]) => {
    const known = new Map<string, number>();
    return texts.map(text => known.get(text) ?? (known.set(text, known.size), known.size - 1));
  };
  let classes = numbered(seeds);
  for (let count = 0; ;) {
    const next = numbered(classes.map((own, i) => `${own} ${near[i]!.map(({ j, order }) => `${order}${classes[j]}`).sort().join()}`));
    classes = next;
    const now = new Set(next).size;
    if (now === count) return classes;
    count = now;
  }
}

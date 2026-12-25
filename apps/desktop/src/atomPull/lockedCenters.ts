/**
 * Ring-junction centers that cannot turn over without a bond breaking, held to the side they had when
 * the pull session opened. The drawing's stereo check holds what the drawing defines; this holds what
 * it cannot: RDKit reads no stereo on the bridgehead nitrogens of Tröger's base, so neither does the
 * drawing, and the engine lets any nitrogen turn inside out. A center the drawing leaves open is held
 * too: Spin 3D showed one side, and a pull must not make the other compound (trans-fused
 * bicyclo[2.1.0]pentane from the cis one) without a word.
 *
 * A junction is an atom with exactly three ring bonds. It is held unless it is a nitrogen with three
 * bonds at a fused junction (quinolizidine), which inverts at room temperature. A nitrogen at a bridged
 * junction (its three ring neighbors reach another junction by three separate paths, as in Tröger's
 * base or quinuclidine) cannot. With four ligands (hydrogens included) its side is the orientation of
 * the four, which changes only when one passes through the plane of the other three, wherever the
 * center sits (a bicyclo[2.1.0]pentane bridgehead has all four bonds to one side). With three it is the
 * side of the atom against their plane. An sp2 junction has no side to lose and is left alone: one
 * with a double, triple or aromatic bond, or an amide-type nitrogen (bonded to an atom with a multiple
 * bond to N, O or S). Its pyramid flips at random during a pull, and holding it refused real frames of
 * morphine, strychnine and paclitaxel. So is one flat at the start.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { chemicalBonds } from "@chemdraft/chem-core";

/** As the drawing's check reads a clear center (Spin3dStereoReference, `minSignedVolume`). */
const CLEAR_VOLUME = 0.06;

export interface LockedCenter {
  atom: number;
  /** Its three or four ligands, ascending. */
  ligands: readonly number[];
  /** The side at the start (`side`). */
  sign: 1 | -1;
}

/**
 * The held junctions of `molecule` in `shape`: x, y, z of the drawn atoms, then of the added
 * hydrogens, each bonded to its drawn atom in `hydrogenParents`.
 */
export function lockedCenters(molecule: MoleculeObject, hydrogenParents: readonly number[], shape: ArrayLike<number>): LockedCenter[] {
  const indexById = new Map(molecule.atoms.map((atom, index) => [atom.id, index]));
  const drawnCount = molecule.atoms.length;
  const adjacency = Array.from({ length: drawnCount + hydrogenParents.length }, (): number[] => []);
  hydrogenParents.forEach((parent, h) => {
    adjacency[parent]!.push(drawnCount + h);
    adjacency[drawnCount + h]!.push(parent);
  });
  const edges: [number, number][] = [];
  // Per atom, the elements across its multiple bonds.
  const multiple = Array.from({ length: drawnCount }, (): string[] => []);
  for (const bond of chemicalBonds(molecule.bonds)) {
    const a = indexById.get(bond.fromAtomId);
    const b = indexById.get(bond.toAtomId);
    if (a === undefined || b === undefined || a === b) continue;
    adjacency[a]!.push(b);
    adjacency[b]!.push(a);
    edges.push([a, b]);
    if (bond.order !== "single") {
      multiple[a]!.push(molecule.atoms[b]!.element.trim());
      multiple[b]!.push(molecule.atoms[a]!.element.trim());
    }
  }
  const flat = (atom: number) => multiple[atom]!.length > 0 || molecule.atoms[atom]!.element.trim() === "N" &&
    adjacency[atom]!.some(other => other < drawnCount && multiple[other]!.some(element => element === "N" || element === "O" || element === "S"));
  const ringBond = ringBonds(adjacency, edges);
  const ringNeighbors = adjacency.map((neighbors, atom) => neighbors.filter(other => ringBond.has(key(atom, other))));
  const junctions = ringNeighbors.flatMap((neighbors, atom) => neighbors.length === 3 ? [atom] : []);
  const held: LockedCenter[] = [];
  for (const atom of junctions) {
    if (atom >= drawnCount || flat(atom)) continue;
    const ligands = [...adjacency[atom]!].sort((a, b) => a - b);
    if (ligands.length !== 3 && ligands.length !== 4) continue;
    const element = molecule.atoms[atom]!.element.trim();
    if (element === "N" && ligands.length === 3 && !bridged(atom, junctions, adjacency)) continue;
    const volume = side(shape, atom, ligands);
    if (Math.abs(volume) < CLEAR_VOLUME) continue;
    held.push({ atom, ligands, sign: volume > 0 ? 1 : -1 });
  }
  return held;
}

/** Why `shape` (drawn atoms, then added hydrogens) turns a held junction over, or undefined. */
export function lockedCenterChange(molecule: MoleculeObject, centers: readonly LockedCenter[], shape: ArrayLike<number>): string | undefined {
  for (const center of centers) {
    if (side(shape, center.atom, center.ligands) * center.sign < 0) {
      return `the ring junction at ${molecule.atoms[center.atom]?.element.trim() ?? "atom "}${center.atom + 1} would turn over`;
    }
  }
  return undefined;
}

/**
 * With the unit vectors u from the atom to its ligands: for three, the volume they span; for four, that
 * of the tetrahedron their tips make (u2 - u1, u3 - u1, u4 - u1).
 */
function side(shape: ArrayLike<number>, atom: number, ligands: readonly number[]): number {
  const unit = (other: number) => {
    const v = [0, 1, 2].map(axis => shape[3 * other + axis]! - shape[3 * atom + axis]!);
    const length = Math.hypot(v[0]!, v[1]!, v[2]!);
    return length > 1e-10 ? v.map(x => x / length) : [0, 0, 0];
  };
  const vectors = ligands.map(unit);
  const [u, v, w] = ligands.length === 4
    ? vectors.slice(1).map(tip => tip.map((x, axis) => x - vectors[0]![axis]!))
    : vectors;
  return u![0]! * (v![1]! * w![2]! - v![2]! * w![1]!) - u![1]! * (v![0]! * w![2]! - v![2]! * w![0]!) +
    u![2]! * (v![0]! * w![1]! - v![1]! * w![0]!);
}

const key = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`;

/** The bonds on a cycle: every bond that is not a bridge of the graph (Tarjan, iterative). */
function ringBonds(adjacency: readonly number[][], edges: readonly [number, number][]): Set<string> {
  const order = new Array<number>(adjacency.length).fill(-1);
  const low = new Array<number>(adjacency.length).fill(0);
  const bridges = new Set<string>();
  let counter = 0;
  for (let root = 0; root < adjacency.length; root++) {
    if (order[root] !== -1) continue;
    const stack: { atom: number; parent: number; next: number }[] = [{ atom: root, parent: -1, next: 0 }];
    order[root] = low[root] = counter++;
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      const neighbors = adjacency[frame.atom]!;
      if (frame.next < neighbors.length) {
        const other = neighbors[frame.next++]!;
        if (other === frame.parent) continue;
        if (order[other] === -1) {
          order[other] = low[other] = counter++;
          stack.push({ atom: other, parent: frame.atom, next: 0 });
        } else {
          low[frame.atom] = Math.min(low[frame.atom]!, order[other]!);
        }
      } else {
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent) {
          low[parent.atom] = Math.min(low[parent.atom]!, low[frame.atom]!);
          if (low[frame.atom]! > order[parent.atom]!) bridges.add(key(parent.atom, frame.atom));
        }
      }
    }
  }
  return new Set(edges.map(([a, b]) => key(a, b)).filter(bond => !bridges.has(bond)));
}

/** Another junction, not bonded to `atom`, reached from it by three paths that share no atom. */
function bridged(atom: number, junctions: readonly number[], adjacency: readonly number[][]): boolean {
  return junctions.some(other => other !== atom && !adjacency[atom]!.includes(other) &&
    vertexDisjointPaths(adjacency, atom, other, 3) >= 3);
}

/** Up to `limit` vertex-disjoint paths from `source` to `sink` (unit capacities, each atom split in two). */
function vertexDisjointPaths(adjacency: readonly number[][], source: number, sink: number, limit: number): number {
  // Node i is "in" 2i and "out" 2i + 1; flow on the split arc says the atom is used.
  const flow = new Map<string, number>();
  const arc = (from: number, to: number) => `${from}>${to}`;
  const residual = (from: number, to: number, capacity: number) => capacity - (flow.get(arc(from, to)) ?? 0) + (flow.get(arc(to, from)) ?? 0);
  const arcsFrom = (node: number): [number, number][] => {
    const atom = node >> 1;
    if ((node & 1) === 0) return [[node + 1, atom === source || atom === sink ? limit : 1], ...adjacency[atom]!.map((other): [number, number] => [2 * other + 1, 0])];
    return [[node - 1, 0], ...adjacency[atom]!.map((other): [number, number] => [2 * other, 1])];
  };
  let paths = 0;
  while (paths < limit) {
    const previous = new Map<number, number>([[2 * source + 1, -1]]);
    const queue = [2 * source + 1];
    while (queue.length && !previous.has(2 * sink)) {
      const node = queue.shift()!;
      for (const [next, capacity] of arcsFrom(node)) {
        if (previous.has(next) || residual(node, next, capacity) <= 0) continue;
        previous.set(next, node);
        queue.push(next);
      }
    }
    if (!previous.has(2 * sink)) break;
    for (let node = 2 * sink; previous.get(node)! !== -1; node = previous.get(node)!) {
      const from = previous.get(node)!;
      const back = flow.get(arc(node, from)) ?? 0;
      if (back > 0) flow.set(arc(node, from), back - 1);
      else flow.set(arc(from, node), (flow.get(arc(from, node)) ?? 0) + 1);
    }
    paths += 1;
  }
  return paths;
}

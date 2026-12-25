/**
 * Centers a pull holds to the side they had when the session opened, beyond what the drawing's stereo
 * check holds. RDKit reads no stereo on the bridgehead nitrogens of Tröger's base, so neither does the
 * drawing, and the engine lets any nitrogen turn inside out. A center the drawing leaves open counts
 * too: Spin 3D showed one side, and a pull must not quietly make the other compound.
 *
 * One rule, from the shape and the ring bonds, however the drawing spells its double bonds: an atom
 * with exactly three ring bonds is held if its four ligands (hydrogens included) make a clear
 * tetrahedron, or if it has three and is clearly pyramidal. So a fused amine such as quinolizidine does
 * not invert in a pull either, and a flat atom, having no side to lose, is left alone. One exception: a
 * nitrogen on an aromatic ring or an alkene turns over freely, so it is left free unless a bridge cages
 * it (Tröger's base). The centers the engine says it does not hold (`unheldStereo`) are held too where
 * they show a clear side.
 *
 * With four ligands the side is the orientation of the four, which changes only when one passes through
 * the plane of the other three, wherever the center sits (a bicyclo[2.1.0]pentane bridgehead has all
 * four bonds to one side). With three it is the side of the atom against their plane.
 */
import { bridgeBondIndices, chemicalBonds, type MoleculeObject } from "@chemdraft/chem-core";
import type { Engine3DUnheldStereo } from "@chemdraft/engine3d-api";

/** As the drawing's check reads a clear center (Spin3dStereoReference, `minSignedVolume`). */
const CLEAR_VOLUME = 0.06;
/**
 * The volume of the three unit vectors from a three-ligand atom above which it is pyramidal: about 0.77
 * for a tetrahedral amine, 0 for a flat atom. Alkyl amines measure 0.65 and up, fused lactams, which
 * turn over freely, up to 0.58. Anilines and enamines lie on both sides, hence the rule for them.
 * See docs/benchmarks/atom-pull.md.
 */
const PYRAMIDAL_VOLUME = 0.62;

export interface LockedCenter {
  atom: number;
  /** Its three or four ligands, ascending. */
  ligands: readonly number[];
  /** The side at the start (`side`). */
  sign: 1 | -1;
  /** An atom with three ring bonds, for the message. */
  junction: boolean;
}

/**
 * The held centers of `molecule` in `shape`: x, y, z of the drawn atoms, then of the added hydrogens,
 * each bonded to its drawn atom in `hydrogenParents`. Linear in the size of the molecule, but for one
 * search of it per ring nitrogen on a double bond.
 */
export function lockedCenters(
  molecule: MoleculeObject, hydrogenParents: readonly number[], shape: ArrayLike<number>,
  unheld: readonly Engine3DUnheldStereo[] = []
): LockedCenter[] {
  const indexById = new Map(molecule.atoms.map((atom, index) => [atom.id, index]));
  const drawnCount = molecule.atoms.length;
  const bonds = chemicalBonds(molecule.bonds).filter(bond =>
    bond.fromAtomId !== bond.toAtomId && indexById.has(bond.fromAtomId) && indexById.has(bond.toAtomId));
  const bridges = bridgeBondIndices(bonds,
    (i, atomId) => bonds[i]!.fromAtomId === atomId ? bonds[i]!.toAtomId : bonds[i]!.fromAtomId, () => true);
  const ligandsOf = Array.from({ length: drawnCount }, (): number[] => []);
  const ringBonds = new Array<number>(drawnCount).fill(0);
  bonds.forEach((bond, i) => {
    const a = indexById.get(bond.fromAtomId)!;
    const b = indexById.get(bond.toAtomId)!;
    ligandsOf[a]!.push(b);
    ligandsOf[b]!.push(a);
    if (bridges.has(i)) return;
    ringBonds[a]! += 1;
    ringBonds[b]! += 1;
  });
  hydrogenParents.forEach((parent, h) => ligandsOf[parent]!.push(drawnCount + h));
  // Read the same in either Kekule structure: an aromatic carbon has its double bond in both.
  const unsaturated = new Set(bonds.flatMap(bond => {
    const ends = [indexById.get(bond.fromAtomId)!, indexById.get(bond.toAtomId)!];
    const pair = ends.every(end => ["C", "N"].includes(molecule.atoms[end]!.element.trim()));
    return pair && (bond.order === "double" || bond.order === "aromatic")
      ? ends.filter(end => molecule.atoms[end]!.element.trim() === "C") : [];
  }));
  const freelyInverting = (atom: number) => molecule.atoms[atom]!.element.trim() === "N" &&
    ligandsOf[atom]!.some(ligand => unsaturated.has(ligand)) && !isBridgehead(ligandsOf, atom, drawnCount);
  const named = new Set(unheld.flatMap(({ kind, atomIds }) =>
    kind === "stereocenter" || kind === "arrangement" ? [indexById.get(atomIds[0]!)] : []));

  return ligandsOf.flatMap((ligands, atom): LockedCenter[] => {
    const junction = ringBonds[atom] === 3;
    if ((!junction && !named.has(atom)) || (ligands.length !== 3 && ligands.length !== 4)) return [];
    if (ligands.length === 3 && !named.has(atom) && freelyInverting(atom)) return [];
    ligands.sort((a, b) => a - b);
    const volume = side(shape, atom, ligands);
    const clear = ligands.length === 4 || named.has(atom) ? CLEAR_VOLUME : PYRAMIDAL_VOLUME;
    return Math.abs(volume) < clear ? [] : [{ atom, ligands, sign: volume > 0 ? 1 : -1, junction }];
  });
}

/**
 * Whether two of the smallest rings through `atom` (which has three drawn neighbors, all by ring bonds)
 * share two bonds or more: a bridged system, not a fused one.
 */
function isBridgehead(ligandsOf: readonly (readonly number[])[], atom: number, drawnCount: number): boolean {
  const near = ligandsOf[atom]!.filter(ligand => ligand < drawnCount);
  if (near.length !== 3) return false;
  // A shortest way from one neighbor to another that doesn't pass `atom`.
  const way = (from: number, to: number) => {
    const before = new Map<number, number>([[from, from], [atom, atom]]);
    const queue = [from];
    for (let head = 0; head < queue.length && !before.has(to); head++) {
      for (const next of ligandsOf[queue[head]!] ?? []) {
        if (next >= drawnCount || before.has(next)) continue;
        before.set(next, queue[head]!);
        queue.push(next);
      }
    }
    const path = [to];
    while (path[0] !== from && before.has(path[0]!)) path.unshift(before.get(path[0]!)!);
    return path;
  };
  const [a, b] = [[0, 1], [0, 2], [1, 2]]
    .map(([i, j]) => way(near[i!]!, near[j!]!))
    .sort((x, y) => x.length - y.length);
  // The two share a neighbor of `atom`; a bridge goes on from it the same way in both.
  const shared = [a![0]!, a!.at(-1)!].find(end => end === b![0] || end === b!.at(-1))!;
  const second = (path: number[]) => path[0] === shared ? path[1] : path.at(-2);
  return second(a!) === second(b!);
}

/** Why `shape` (drawn atoms, then added hydrogens) turns a held center over, or undefined. */
export function lockedCenterChange(molecule: MoleculeObject, centers: readonly LockedCenter[], shape: ArrayLike<number>): string | undefined {
  const turned = centers.find(center => side(shape, center.atom, center.ligands) * center.sign < 0);
  return turned && `the ${turned.junction ? "ring junction" : "center"} at ` +
    `${molecule.atoms[turned.atom]?.element.trim() ?? "atom "}${turned.atom + 1} would turn over`;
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

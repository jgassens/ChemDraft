/**
 * Centers a pull holds to the side they had when the session opened, beyond what the drawing's stereo
 * check holds. RDKit reads no stereo on the bridgehead nitrogens of Tröger's base, so neither does the
 * drawing, and the engine lets any nitrogen turn inside out. A center the drawing leaves open counts
 * too: Spin 3D showed one side, and a pull must not quietly make the other compound.
 *
 * Held, where they show a clear side at the start: atoms with three ring bonds, and the centers the
 * engine says it does not hold (`unheldStereo`). Two elements with three ligands are exceptions to the
 * ring rule. A nitrogen turns over by itself, which makes another conformer of the same compound, so it
 * is held only where its rings forbid that (`ringsForbidTurning`), however the drawing spells its double
 * bonds. A carbon is never held by its rings: a curved aromatic (corannulene) turns its bowl over, which
 * is the same compound too. So a pyramidal carbon with three ligands that is not aromatic (a bridgehead
 * radical or carbanion) is not held by its rings either.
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
 * The volume of the three unit vectors from a three-ligand atom (about 0.77 for a tetrahedral amine, 0
 * for a flat atom) below which it is nearly flat and has no side to lose.
 */
const PYRAMIDAL_VOLUME = 0.35;
/**
 * Bonds from one neighbor of a nitrogen to another, the long way round, in the largest ring looked at
 * (12 atoms). A larger cage leaves room to turn over, and the search stays near the atom.
 */
const LONGEST_WAY = 10;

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
 * each bonded to its drawn atom in `hydrogenParents`. Linear in the size of the molecule.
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
  const named = new Set(unheld.flatMap(({ kind, atomIds }) =>
    kind === "stereocenter" || kind === "arrangement" ? [indexById.get(atomIds[0]!)] : []));

  return ligandsOf.flatMap((ligands, atom): LockedCenter[] => {
    const junction = ringBonds[atom] === 3;
    if ((!junction && !named.has(atom)) || (ligands.length !== 3 && ligands.length !== 4)) return [];
    const byRings = ligands.length === 3 && !named.has(atom);
    const element = molecule.atoms[atom]!.element.trim();
    if (byRings && (element === "C" || (element === "N" && !ringsForbidTurning(ligandsOf, atom)))) return [];
    ligands.sort((a, b) => a - b);
    const volume = side(shape, atom, ligands);
    return Math.abs(volume) < (byRings ? PYRAMIDAL_VOLUME : CLEAR_VOLUME)
      ? [] : [{ atom, ligands, sign: volume > 0 ? 1 : -1, junction }];
  });
}

/**
 * Whether the rings of `atom`, which has three neighbors, all by ring bonds, forbid it to turn over: it
 * lies in a ring of three or four atoms, or it is a bridgehead, where two of its smallest rings share
 * two bonds or more. The ring through two of its neighbors is the smallest that passes the third by (one
 * through the third is only the other two rings merged), and counts if no larger than those two merged.
 * That catches strychnine's amine, whose 5- and 6-rings share one bond but are bridged to each other.
 */
function ringsForbidTurning(ligandsOf: readonly (readonly number[])[], atom: number): boolean {
  const near = ligandsOf[atom]!;
  // The smallest way from `from` to `to`: its bonds, and the atoms it can start with.
  const way = (from: number, to: number) => {
    const without = new Set([atom, near.find(other => other !== from && other !== to)!]);
    const bondsTo = new Map([[to, 0]]);
    let front = [to];
    for (let length = 1; length <= LONGEST_WAY && !bondsTo.has(from); length++) {
      const next: number[] = [];
      for (const at of front) {
        for (const other of ligandsOf[at] ?? []) {
          if (without.has(other) || bondsTo.has(other)) continue;
          bondsTo.set(other, length);
          next.push(other);
        }
      }
      front = next;
    }
    const length = bondsTo.get(from) ?? Infinity;
    return { length, starts: ligandsOf[from]!.filter(other => !without.has(other) && bondsTo.get(other) === length - 1) };
  };
  const ways = near.map(from => near.filter(to => to !== from).map(to => way(from, to)));
  // Each of the three ways is here twice, once from each end.
  const total = ways.flat().reduce((sum, { length }) => sum + length, 0) / 2;
  const counts = ({ length }: { length: number }) => 2 * length <= total;
  return ways.some(([a, b]) => a!.length <= 2 || b!.length <= 2 ||
    (counts(a!) && counts(b!) && a!.starts.some(start => b!.starts.includes(start))));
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

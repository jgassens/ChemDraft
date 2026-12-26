import { chemicalBonds, isDativeBond, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { smallestRingAtomIdsByBondId } from "@chemdraft/layout-engine";
import { expandNativeMoleculeLabelGroups } from "./atoms";

/** The stereo a drawing states, which the native graph writer has no notation for: marked centers and double bonds. */
export function moleculeSmilesStereo(molecule: MoleculeObject): { tetrahedral: number; doubleBonds: number } {
  const heavyAtomIds = new Set(molecule.atoms
    .filter((atom) => !["H", "D", "T"].includes(atom.element))
    .map((atom) => atom.id));
  const hasOtherHeavyNeighbor = (atomId: string, otherEndId: string): boolean =>
    molecule.bonds.some((bond) => !isDativeBond(bond) && (
      (bond.fromAtomId === atomId && bond.toAtomId !== otherEndId && heavyAtomIds.has(bond.toAtomId)) ||
      (bond.toAtomId === atomId && bond.fromAtomId !== otherEndId && heavyAtomIds.has(bond.fromAtomId))
    ));
  const marked = molecule.bonds.filter((bond) => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed");
  return {
    tetrahedral: new Set(marked.map((bond) => bond.fromAtomId)).size,
    doubleBonds: molecule.bonds.filter((bond) => bond.order === "double" &&
      hasOtherHeavyNeighbor(bond.fromAtomId, bond.toAtomId) &&
      hasOtherHeavyNeighbor(bond.toAtomId, bond.fromAtomId)).length
  };
}

const hasStereoMark = (bonds: readonly MoleculeBond[]): boolean =>
  bonds.some(({ display }) => display?.bondStyle === "wedge" || display?.bondStyle === "hashed");

/** The double bonds of `bonds` whose two ends each have a neighbor among `bonds`. */
function sidedDoubleBonds(bonds: readonly MoleculeBond[]): MoleculeBond[] {
  const doubles = bonds.filter((bond) => bond.order === "double");
  if (doubles.length === 0) return [];
  const neighbors = new Map<string, number>();
  for (const bond of bonds) {
    for (const end of [bond.fromAtomId, bond.toAtomId]) neighbors.set(end, (neighbors.get(end) ?? 0) + 1);
  }
  return doubles.filter(({ fromAtomId, toAtomId }) => neighbors.get(fromAtomId)! > 1 && neighbors.get(toAtomId)! > 1);
}

/** A wedge or a hash, or a double bond with a neighbor at both ends: what 2D geometry can state stereochemistry with. */
export const statesStereo = (bonds: readonly MoleculeBond[]): boolean => hasStereoMark(bonds) || sidedDoubleBonds(bonds).length > 0;

/** A double bond in a smaller ring has one possible side, so nobody states it. */
const SMALLEST_RING_WITH_SIDES = 8;

/**
 * `statesStereo` of a molecule with its group labels written out, without the double bonds nobody states a side for. No
 * engine is asked, so a molecule without stereochemistry can pass, but none that has it is missed.
 */
export function drawsStereo(drawn: MoleculeObject): boolean {
  const { atoms, bonds } = expandNativeMoleculeLabelGroups(drawn).molecule;
  if (hasStereoMark(bonds)) return true;
  const sided = sidedDoubleBonds(bonds.filter((bond) => !isDativeBond(bond) && bond.order !== "hydrogen"));
  if (sided.length === 0) return false;
  const rings = smallestRingAtomIdsByBondId({ atoms, bonds });
  return sided.some((bond) => (rings.get(bond.id)?.length ?? SMALLEST_RING_WITH_SIDES) >= SMALLEST_RING_WITH_SIDES);
}

/** Smallest |sin| of the angle between a stereo bond and its reference that still reads as a side.
 * Fixed rather than scaled by the molecule's size, so a near-collinear substituent never counts as
 * kept, however large the drawing. */
const STEREO_SIDE_EPSILON = 1e-3;

/** True when every orientation that 2D geometry gives stereo is clearly the same before and after:
 * each substituent's side of a stereo double bond, and the turn between each pair of neighbours of
 * a wedged or hashed bond's atoms. A similarity fit alone allows a residual that grows with the
 * molecule's extent, which can hide a substituent crossing an axis; this check cannot. No engine is asked. */
export function keepsStereoSides(before: MoleculeObject, after: MoleculeObject): boolean {
  const start = new Map(before.atoms.map(atom => [atom.id, atom]));
  const end = new Map(after.atoms.map(atom => [atom.id, atom]));
  const neighbours = new Map<string, string[]>();
  // A hydrogen-bonded partner is no substituent: stereo sides are read over chemical bonds only.
  const bonds = chemicalBonds(after.bonds);
  for (const bond of bonds) {
    neighbours.set(bond.fromAtomId, [...neighbours.get(bond.fromAtomId) ?? [], bond.toAtomId]);
    neighbours.set(bond.toAtomId, [...neighbours.get(bond.toAtomId) ?? [], bond.fromAtomId]);
  }
  // +1 or -1 for the side of `other` relative to the ray from `centre` to `reference`, 0 if degenerate.
  const side = (atoms: typeof start, centre: string, reference: string, other: string) => {
    const c = atoms.get(centre), r = atoms.get(reference), o = atoms.get(other);
    if (!c || !r || !o) return 0;
    const rx = r.x - c.x, ry = r.y - c.y, ox = o.x - c.x, oy = o.y - c.y;
    const lengths = Math.hypot(rx, ry) * Math.hypot(ox, oy);
    if (!(lengths > 0) || !Number.isFinite(lengths)) return 0;
    const sine = (rx * oy - ry * ox) / lengths;
    return Math.abs(sine) >= STEREO_SIDE_EPSILON ? Math.sign(sine) : 0;
  };
  const kept = (centre: string, reference: string, other: string) => {
    const was = side(start, centre, reference, other);
    return was !== 0 && was === side(end, centre, reference, other);
  };
  for (const bond of bonds) {
    const ends = [bond.fromAtomId, bond.toAtomId] as const;
    if (bond.order === "double") {
      const substituents = ends.map((centre, index) => (neighbours.get(centre) ?? []).filter(id => id !== ends[1 - index]));
      if (substituents.every(list => list.length) && ends.some((centre, index) =>
        substituents[index]!.some(other => !kept(centre, ends[1 - index]!, other)))) return false;
    }
    if (bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed") {
      for (const centre of ends) {
        const around = neighbours.get(centre) ?? [];
        for (let i = 0; i < around.length; i++) {
          for (let j = i + 1; j < around.length; j++) if (!kept(centre, around[i]!, around[j]!)) return false;
        }
      }
    }
  }
  return true;
}

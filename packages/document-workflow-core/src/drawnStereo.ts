import { isDativeBond, type MoleculeObject } from "@chemdraft/chem-core";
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

/** A double bond in a smaller ring has one possible side, so nobody states it. */
const SMALLEST_RING_WITH_SIDES = 8;

/**
 * Whether the drawing can state stereochemistry: a wedge or a hash, or a double bond with a neighbor at both ends. No
 * engine is asked, so a molecule without stereochemistry can pass, but none that has it is missed.
 */
export function drawsStereo(drawn: MoleculeObject): boolean {
  const { atoms, bonds } = expandNativeMoleculeLabelGroups(drawn).molecule;
  if (bonds.some(({ display }) => display?.bondStyle === "wedge" || display?.bondStyle === "hashed")) return true;
  const doubles = bonds.filter((bond) => bond.order === "double" && !isDativeBond(bond));
  if (doubles.length === 0) return false;
  const neighbors = new Map<string, number>();
  for (const bond of bonds) {
    if (isDativeBond(bond) || bond.order === "hydrogen") continue;
    for (const end of [bond.fromAtomId, bond.toAtomId]) neighbors.set(end, (neighbors.get(end) ?? 0) + 1);
  }
  const sided = doubles.filter(({ fromAtomId, toAtomId }) => neighbors.get(fromAtomId)! > 1 && neighbors.get(toAtomId)! > 1);
  if (sided.length === 0) return false;
  const rings = smallestRingAtomIdsByBondId({ atoms, bonds });
  return sided.some((bond) => (rings.get(bond.id)?.length ?? SMALLEST_RING_WITH_SIDES) >= SMALLEST_RING_WITH_SIDES);
}

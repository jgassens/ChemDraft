/**
 * The Eraser's light: exactly what its click takes (`erasePlan`), drawn in red, one ring on each atom it takes with a smaller one
 * on each hydrogen the model adds to it, and a line on each bond. The live model and a model that is not selected (stored)
 * both call it, each giving the balls it has drawn, so that the same click lights the same way before and after the model
 * goes live.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { LiveModel3dEditMarks } from "../livePaint";
import type { ErasePlan } from "./erase";

export interface Ball { x: number; y: number; radius: number }

/** What a model has drawn, by the atom's number in the molecule. */
export interface DrawnBalls {
  atom(index: number): Ball | undefined;
  /** The hydrogens the model adds to the atom. */
  hydrogens(index: number): readonly Ball[];
}

/** The atoms and bonds a plan takes, by id: an erase that empties the molecule takes all of them. */
export function erasedParts(molecule: MoleculeObject, plan: Exclude<ErasePlan, { status: "refused" }>): { atoms: readonly string[]; bonds: readonly string[] } {
  return plan.status === "empties"
    ? { atoms: molecule.atoms.map(atom => atom.id), bonds: molecule.bonds.map(bond => bond.id) }
    : { atoms: plan.atoms, bonds: plan.bonds };
}

/** The light for `parts`; `px`: page units for a screen pixel. */
export function eraseLight(
  molecule: MoleculeObject, parts: { atoms: readonly string[]; bonds: readonly string[] }, drawn: DrawnBalls, px: number
): LiveModel3dEditMarks {
  const ring = (ball: Ball | undefined, by: number) => ball ? [{ x: ball.x, y: ball.y, radius: ball.radius + by * px }] : [];
  const rings = parts.atoms.flatMap(id => {
    const index = molecule.atoms.findIndex(atom => atom.id === id);
    return [...ring(drawn.atom(index), 3), ...drawn.hydrogens(index).flatMap(ball => ring(ball, 2))];
  });
  const bonds = parts.bonds.flatMap(id => {
    const bond = molecule.bonds.find(each => each.id === id);
    const [from, to] = bond ? [bond.fromAtomId, bond.toAtomId].map(end => drawn.atom(molecule.atoms.findIndex(atom => atom.id === end))) : [];
    return from && to ? [{ from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } }] : [];
  });
  return { rings: [], erase: { rings, bonds } };
}

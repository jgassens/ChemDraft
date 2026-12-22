// Whether a stored source (SMILES or molfile) can be trusted beside a hydrogen bond. A release before
// the hydrogen bond wrote such a source with the bond as a real one, joining the molecules it holds
// apart. The test is the count of separate pieces: the source holds as many as the drawing has
// chemical pieces (hydrogen bonds left out). It proves nothing for a hydrogen bond inside one piece,
// where the old reading added a ring closure and the count stayed the same, so that case is not trusted.

import { isHydrogenBond, molfilePieceCount, type MoleculeObject } from "@chemdraft/chem-core";

import { nativeAdjacency, nativeComponents } from "./graph";

type StoredSourceMolecule = Pick<MoleculeObject, "atoms" | "bonds" | "structure" | "structureFormat">;

/** The chemical pieces of the drawing, and whether every hydrogen bond joins two different ones. */
function chemicalPieces(molecule: Pick<MoleculeObject, "atoms" | "bonds">): { count: number; hydrogenBondsJoinPieces: boolean } {
  const components = nativeComponents(molecule.atoms, nativeAdjacency(molecule.atoms, molecule.bonds));
  const pieceOf = new Map(components.flatMap((component, index) => component.map(id => [id, index] as const)));
  const joins = molecule.bonds.filter(isHydrogenBond).every(bond => {
    const from = pieceOf.get(bond.fromAtomId), to = pieceOf.get(bond.toAtomId);
    return from !== undefined && to !== undefined && from !== to;
  });
  return { count: components.length, hydrogenBondsJoinPieces: joins };
}

/** The number of separate pieces a stored source holds, or undefined when it cannot be told. */
export function storedSourcePieceCount(source: Pick<MoleculeObject, "structure" | "structureFormat">): number | undefined {
  if (source.structure === "") return undefined;
  if (source.structureFormat === "smiles") return /\s/.test(source.structure) ? undefined : source.structure.split(".").length;
  return source.structureFormat === "molfile-v2000" || source.structureFormat === "molfile-v3000"
    ? molfilePieceCount(source.structure) : undefined;
}

/**
 * Whether the stored source of a molecule holding hydrogen bonds is right: it has as many separate
 * pieces as the drawing has chemical pieces, and every hydrogen bond joins two of them. A molecule
 * with no hydrogen bond has nothing to be wrong about: true.
 */
export function storedSourceHoldsChemicalPieces(molecule: StoredSourceMolecule): boolean {
  if (!molecule.bonds.some(isHydrogenBond)) return true;
  const { count, hydrogenBondsJoinPieces } = chemicalPieces(molecule);
  return hydrogenBondsJoinPieces && storedSourcePieceCount(molecule) === count;
}

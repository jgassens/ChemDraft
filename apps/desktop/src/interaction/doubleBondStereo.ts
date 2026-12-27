import type { MoleculeObject } from "@chemdraft/chem-core";
import type { perceiveDoubleBondStereoFromMolfile } from "@chemdraft/ocl-adapter";

export type DoubleBondStereoReader = typeof perceiveDoubleBondStereoFromMolfile;

/** OCL owns stereogenicity, including equivalent ligands, rings and aromaticity.
 * Map endpoints through its parser's atom map (explicit Hs may be reordered),
 * rather than assuming that engine and native bond indices match. */
export function perceivedSpecifiedDoubleBondIds(
  molecule: MoleculeObject, molfile: string, reader: DoubleBondStereoReader
): ReadonlySet<string> {
  const perceived = reader(molfile);
  const indices = new Map(molecule.atoms.map((atom, index) => [atom.id, index]));
  return new Set(molecule.bonds.flatMap(bond => {
    if (bond.order !== "double" || bond.stereo === "either") return [];
    const from = indices.get(bond.fromAtomId), to = indices.get(bond.toAtomId);
    if (from === undefined || to === undefined) return [];
    return perceived.some(bond => (bond.from === from && bond.to === to) || (bond.from === to && bond.to === from))
      ? [bond.id] : [];
  }));
}

// Moved unchanged to chem-core so a stored 3D shape can be judged there; re-exported for existing callers.
export { doubleBondStereoState } from "@chemdraft/chem-core";

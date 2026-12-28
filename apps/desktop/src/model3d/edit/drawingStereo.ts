import type { MoleculeObject } from "@chemdraft/chem-core";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { atomPullStandIns } from "../../atomPull/engineInput";
import { stereoGraph, unspecifiedDoubleBondIndices } from "../../chemistry3d/stereo";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { Spin3dStereoReference } from "../../interaction/spin3dStereo";

export interface DrawingStereo {
  check: (drawn: Float64Array) => string | undefined;
  centers: ReadonlySet<string>;
  doubles: ReadonlySet<string>;
  /** The double bonds that can be E or Z, stated in the drawing or not (RDKit's perception: symmetry, small rings). */
  possibleDoubles?: () => ReadonlySet<string>;
}

export function drawingStereo(rdkit: RdkitMinimalModule, molecule: MoleculeObject): DrawingStereo {
  const reference = new Spin3dStereoReference(rdkit, molecule);
  // Removing wedges reveals which ones actually stated a side.
  const bonds = molecule.bonds.map(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "")
    ? { ...bond, display: { ...bond.display, bondStyle: undefined } } : bond);
  const centers = new Set<string>();
  if (bonds.some((b, i) => b !== molecule.bonds[i])) {
    for (const issue of reference.compare({ ...molecule, bonds })) {
      if (issue.centerIndex !== undefined) centers.add(molecule.atoms[issue.centerIndex]!.id);
    }
  }
  let possible: Set<string> | undefined;
  return {
    check: drawn => reference.checkGeometry(drawn, true), centers, doubles: reference.specifiedDoubleBondIds,
    possibleDoubles: () => possible ??= new Set([...reference.specifiedDoubleBondIds, ...openDoubles(rdkit, molecule)])
  };
}

/** The ids of the double bonds RDKit finds could carry E/Z but the drawing does not state. */
function openDoubles(rdkit: RdkitMinimalModule, molecule: MoleculeObject): string[] {
  const mol = rdkit.get_mol(atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile, JSON.stringify({ removeHs: false }));
  if (!mol) throw new Error("RDKit couldn't read the drawing's double bonds");
  try {
    const bonds = stereoGraph(mol).bonds;
    const ids = molecule.atoms.map(atom => atom.id);
    return unspecifiedDoubleBondIndices(rdkit, mol).flatMap(index => {
      const [a, b] = bonds[index]!.atoms.map(i => ids[i]);
      const bond = molecule.bonds.find(each => each.order === "double" &&
        ((each.fromAtomId === a && each.toAtomId === b) || (each.fromAtomId === b && each.toAtomId === a)));
      return bond ? [bond.id] : [];
    });
  } finally {
    mol.delete();
  }
}

/** Edited atoms have already passed the no-wedge rule. Only growth can add an E/Z ligand. */
export function drawingChange(before: DrawingStereo, after: DrawingStereo, molecule: MoleculeObject,
  edited: string[], growth = false): string | undefined {
  for (const id of before.centers) if (!after.centers.has(id)) return "a wedge would lose its meaning";
  for (const id of after.centers) {
    if (!before.centers.has(id) && !edited.includes(id)) return "a wedge would gain a meaning";
  }
  for (const id of before.doubles) if (!after.doubles.has(id)) return "a double bond would lose its stated side";
  for (const id of after.doubles) {
    if (before.doubles.has(id)) continue;
    const bond = molecule.bonds.find(b => b.id === id);
    if (!growth || !bond || ![bond.fromAtomId, bond.toAtomId].includes(edited[0]!)) return "a double bond would gain a stated side";
  }
  return undefined;
}

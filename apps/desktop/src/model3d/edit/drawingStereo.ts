import type { MoleculeObject } from "@chemdraft/chem-core";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { Spin3dStereoReference } from "../../interaction/spin3dStereo";

export interface DrawingStereo {
  check: (drawn: Float64Array) => string | undefined;
  centers: ReadonlySet<string>;
  doubles: ReadonlySet<string>;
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
  return { check: drawn => reference.checkGeometry(drawn, true), centers, doubles: reference.specifiedDoubleBondIds };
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

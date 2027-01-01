import type { MoleculeObject } from "@chemdraft/chem-core";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { atomPullStandIns } from "../../atomPull/engineInput";
import { stereoGraph, unspecifiedDoubleBondIndices } from "../../chemistry3d/stereo";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { overfullChange, withReadableValences } from "../fullAtoms";
import { withoutZincDativeBonds } from "../zinc";
import { model3dStereoReference } from "../zincStereo";

export interface DrawingStereo {
  check: (drawn: Float64Array) => string | undefined;
  centers: ReadonlySet<string>;
  doubles: ReadonlySet<string>;
  /** The double bonds that can be E or Z, stated in the drawing or not (RDKit's perception: symmetry, small rings). */
  possibleDoubles?: () => ReadonlySet<string>;
  /** What another drawing of the same atoms and bonds states otherwise, or undefined: the same compound. */
  differs?: (molecule: MoleculeObject) => string | undefined;
}

export function drawingStereo(rdkit: RdkitMinimalModule, drawn: MoleculeObject): DrawingStereo {
  const reference = model3dStereoReference(rdkit, drawn);
  // A zinc complex as the reference reads it, everywhere below: without its dative bonds to zinc; an overfull atom RDKit refuses as its stand-in.
  const molecule = reference.source;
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
    possibleDoubles: () => possible ??= new Set([...reference.specifiedDoubleBondIds, ...openDoubles(rdkit, molecule)]),
    differs: other => overfullChange(drawn, other) ?? reference.compare(withoutZincDativeBonds(withReadableValences(rdkit, other)))[0]?.message
  };
}

/** The ids of the double bonds RDKit finds could carry E/Z but the drawing does not state. `molecule` is the reference's
 * reading: an overfull atom RDKit refuses is its stand-in already. */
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

/**
 * Why a double bond's side would not read after the change as it did, or undefined. A ring closing or a new order keeps
 * every double bond's side as it was. A growth (`grown`: which double bonds could be E or Z before it and can after it)
 * keeps one that could already be E/Z as it read, stated or not, unless the growth made its two groups equal (nothing is
 * left to state); one that can be E/Z only through the new carbon must show its side, and the strict check makes sure it
 * is the model's. Wedges are not asked about: a mark stays as drawn, and where it states a side the strict check holds it
 * to the model's.
 */
export function drawingChange(before: DrawingStereo, after: DrawingStereo,
  grown?: { could: ReadonlySet<string>; can: ReadonlySet<string> }): string | undefined {
  const could = grown?.could ?? new Set([...before.doubles, ...after.doubles]);
  for (const id of could) {
    if (grown && !grown.can.has(id)) continue;
    if (before.doubles.has(id) && !after.doubles.has(id)) return "a double bond would lose its stated side";
    if (!before.doubles.has(id) && after.doubles.has(id)) return "a double bond would gain a stated side";
  }
  for (const id of grown?.can ?? []) if (!could.has(id) && !after.doubles.has(id)) return NEW_SIDE_UNSEEN;
  return undefined;
}

/**
 * What a drop's drawing no longer states, for its note: `centersEnded`, the centers stated before (`before`, the reading of the drawing
 * then) that the final drawing (`after`) does not state, and `sidesEnded`, the double bonds whose side was stated and can't be E or Z now
 * (two equal groups). Not named here: a center whose own mark went (`marked`, by atom: the note names that mark), and the sides in
 * `except` (opened, turned cis, or cis in a new small ring: they have words of their own).
 */
export function statedEnded(before: DrawingStereo, after: DrawingStereo, marked: ReadonlySet<string>, except: ReadonlySet<string>):
  { centersEnded: string[]; sidesEnded: string[] } {
  const possible = after.possibleDoubles?.() ?? after.doubles;
  return {
    centersEnded: [...before.centers].filter(id => !after.centers.has(id) && !marked.has(id)),
    sidesEnded: [...before.doubles].filter(id => !except.has(id) && !after.doubles.has(id) && !possible.has(id))
  };
}

export const NEW_SIDE_UNSEEN = "the new double bond's side would not show in the drawing";

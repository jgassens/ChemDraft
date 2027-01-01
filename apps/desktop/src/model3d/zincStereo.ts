/**
 * The stereo reference 3D Workshop holds a model to. A zinc complex is read without its dative bonds to zinc
 * (`withoutZincDativeBonds`), the only reading Spin 3D's check can take, once it is proven that nothing drawn is lost
 * by it; every other molecule is read as Spin 3D reads it.
 */
import { moleculeToMolfileV3000, type MoleculeObject } from "@chemdraft/chem-core";
import { expandNativeMoleculeLabelGroups } from "@chemdraft/document-workflow-core";
import { nativeBondOrderResolution, nativeElementFromAtomLabel, nativeSingleHeavyElementLabelValence } from "@chemdraft/layout-engine";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { stereoGraph } from "../chemistry3d/stereo";
import { Spin3dStereoReference, placeholderIdentity } from "../interaction/spin3dStereo";
import { withReadableValences } from "./fullAtoms";
import { withoutZincDativeBonds } from "./zinc";

/**
 * Spin 3D's stereo reference for `molecule`; for a zinc complex, of the molecule without its dative bonds to zinc. An
 * overfull atom RDKit refuses is read as its stand-in (`withReadableValences`), and named as drawn.
 */
export function model3dStereoReference(rdkit: RdkitMinimalModule, molecule: MoleculeObject): Spin3dStereoReference {
  const readable = withReadableValences(rdkit, molecule);
  const bare = withoutZincDativeBonds(readable);
  if (bare !== readable) assertZincBondsHoldNoStereo(rdkit, readable, bare, molecule);
  return new Spin3dStereoReference(rdkit, bare, molecule);
}

/**
 * Throws unless every stereocenter and double bond whose stereo RDKit reads in the whole molecule, written as V3000 with
 * its dative bonds as coordination bonds (type 9), has it in `bare`, the same atoms without those bonds, too. Both are
 * read as Spin 3D reads a drawing (groups written out, one-element labels spelled, Kekulé orders of the whole), and
 * each different placeholder label ("R", "X", a charged "R") as its own R-group, as Spin 3D's reading does, so that two
 * different ones are never the same ligand. Stereo only `bare` has is allowed: the reference then holds more than it must, never less.
 */
function assertZincBondsHoldNoStereo(rdkit: RdkitMinimalModule, molecule: MoleculeObject, bare: MoleculeObject, named: MoleculeObject): void {
  const expanded = expandNativeMoleculeLabelGroups(molecule);
  const { placeholderAtoms } = expanded;
  // A placeholder is any atom the writer sends as a dummy: a group it can't write out ("Ar") or a label it can't spell ("R", "X").
  // Narrower than the writer's: a label it sends as a dummy though it names an element ("cl", an NH4 with too many bonds)
  // isn't in it; the writer numbers those by their label.
  const dummy = (atom: MoleculeObject["atoms"][number]) => placeholderAtoms.has(atom.id) ||
    (nativeElementFromAtomLabel(atom.element) === undefined && !nativeSingleHeavyElementLabelValence(atom.element));
  const dummies = expanded.molecule.atoms.filter(dummy);
  // Every kind of placeholder (label and what else the drawing says of it) is its own R-group number.
  const kinds = [...new Set(dummies.map(placeholderIdentity))];
  const whole = dummies.length === 0 ? expanded.molecule : { ...expanded.molecule, atoms: expanded.molecule.atoms.map(atom =>
    dummy(atom) ? { ...atom, element: `R${kinds.indexOf(placeholderIdentity(atom)) + 1}`, isotope: undefined } : atom) };
  const kept = new Set(bare.bonds.map(bond => bond.id));
  const without = { ...whole, bonds: whole.bonds.filter(bond => kept.has(bond.id) || !molecule.bonds.some(drawn => drawn.id === bond.id)) };
  const options = {
    fromDocFrame: true,
    spellLabel: nativeSingleHeavyElementLabelValence,
    kekuleBondOrders: nativeBondOrderResolution(whole.atoms, whole.bonds).kekuleOrders,
    placeholderAtoms,
    ...(dummies.length === 0 ? {} : { abbreviations: "rgroup" as const })
  };
  const withBonds = specifiedStereo(rdkit, moleculeToMolfileV3000(whole, options).contents, whole);
  const withoutBonds = specifiedStereo(rdkit, moleculeToMolfileV3000(without, options).contents, whole);
  const name = (index: number) => `${named.atoms[index]?.element ?? whole.atoms[index]!.element}${index + 1}`;
  const dependent = "depends on the dative bonds to zinc, which 3D Workshop can't verify yet";
  for (const center of withBonds.centers) {
    if (!withoutBonds.centers.has(center)) throw new Error(`the stereocenter at ${name(center)} ${dependent}`);
  }
  for (const [id, [a, b]] of withBonds.bonds) {
    if (!withoutBonds.bonds.has(id)) throw new Error(`the ${name(a)}=${name(b)} double bond's E/Z ${dependent}`);
  }
}

/** The atoms RDKit reads as specified stereocenters, and the double bonds (by id, with their ends) it reads as E/Z. */
function specifiedStereo(rdkit: RdkitMinimalModule, molfile: string, molecule: MoleculeObject) {
  const mol = rdkit.get_mol(molfile, JSON.stringify({ removeHs: false }));
  if (!mol) throw new Error("RDKit couldn't read the zinc complex to verify its stereochemistry");
  try {
    const graph = stereoGraph(mol);
    if (graph.atoms.length !== molecule.atoms.length) throw new Error("RDKit returned a different atom count during stereo verification");
    const centers = new Set(graph.atoms.flatMap((atom, index) => atom.stereo === "cw" || atom.stereo === "ccw" ? [index] : []));
    const indexById = new Map(molecule.atoms.map((atom, index) => [atom.id, index]));
    const key = (a: number, b: number) => `${Math.min(a, b)}:${Math.max(a, b)}`;
    const stereoBonds = new Set(graph.bonds.flatMap(bond => bond.stereo === "cis" || bond.stereo === "trans" ? [key(...bond.atoms)] : []));
    const bonds = new Map(molecule.bonds.flatMap((bond): [string, [number, number]][] => {
      const ends: [number, number] = [indexById.get(bond.fromAtomId)!, indexById.get(bond.toAtomId)!];
      return bond.order === "double" && stereoBonds.has(key(...ends)) ? [[bond.id, ends]] : [];
    }));
    return { centers, bonds };
  } finally {
    mol.delete();
  }
}

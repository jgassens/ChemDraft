/**
 * Overfull atoms: an atom with more lines than its element and charge can have (five at a carbon, three at a neutral
 * oxygen, two at a fluorine), which the flat drawing draws and badges when the user makes such a bond. RDKit refuses
 * the valence, so everything that reads a drawing's stereo reads it through `withReadableValences`.
 */
import type { MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { nativeAtomValidationState } from "@chemdraft/document-workflow-core";
import { nativeAtomMaxValence, nativeAtomValenceForCharge, nativeBondOrderResolution, type NativeElementSymbol } from "@chemdraft/layout-engine";
import { placeholderIdentity } from "../interaction/spin3dStereo";

/**
 * The ids of the overfull atoms, each with the lines it has (its bond orders added up), by what the app says of the
 * atom (`nativeAtomValidationState`, the badge's own rule): an atom of an element with a valence of its own, refused
 * for having more than its charge allows. A label ("OH", "Ph"), a metal and an atom refused for anything else (an
 * aromatic ring that doesn't resolve, a stated hydrogen count) are not overfull.
 */
export function overfullAtoms(molecule: MoleculeObject): ReadonlyMap<string, number> {
  const found = new Map<string, number>();
  const resolution = nativeBondOrderResolution(molecule.atoms, molecule.bonds);
  for (const atom of molecule.atoms) {
    const element = atom.element as NativeElementSymbol;
    const lines = resolution.bondOrderUsage.get(atom.id) ?? 0;
    // The badge's own rule decides; only an atom that uses more than its charge leaves room for is asked.
    if (nativeAtomMaxValence[element] === undefined ||
        lines + (atom.markRadicals ?? 0) <= nativeAtomValenceForCharge(element, atom.formalCharge)) continue;
    const state = nativeAtomValidationState(atom, molecule.bonds, atom.formalCharge, molecule.atoms, resolution);
    if (state.valid || state.element !== atom.element || state.unresolvedAromatic || state.tautomerGuessed ||
        state.statedHydrogens || state.unrecognizedLabel) continue;
    found.set(atom.id, lines);
  }
  return found;
}

/** The first mass number a stand-in takes: none drawn is near it. */
const FIRST_STAND_IN_MASS = 1000;

/**
 * `molecule` for reading only, with each overfull atom written as RDKit takes it: P for an odd number of lines, S for
 * an even one (each holds that many with no hydrogen; a stated count of none says so to the reader), neutral and with
 * no radical. Its mass number tells the kinds of overfull atom apart (element, charge, isotope, radicals, as
 * `placeholderIdentity` tells placeholders apart): one number for each kind, above every mass drawn, so two different
 * ones never read alike, and none reads like a drawn P or S. Its wedges and hashes are left out: an overfull atom is
 * never a stereocenter. Same atoms in the same order, same ids and coordinates; a molecule with no overfull atom is
 * returned as the same object.
 */
export function withReadableValences(molecule: MoleculeObject): MoleculeObject {
  const full = overfullAtoms(molecule);
  if (full.size === 0) return molecule;
  const kinds = [...new Set(molecule.atoms.filter(atom => full.has(atom.id)).map(placeholderIdentity))].sort();
  const first = Math.max(FIRST_STAND_IN_MASS, ...molecule.atoms.map(atom => (atom.isotope ?? 0) + 1));
  const standIn = (atom: MoleculeAtom): MoleculeAtom => {
    const {
      labelLiteral: _literal, labelAsGroup: _group, schemeAbbreviation: _scheme, markRadicals: _radicals, ...rest
    } = atom;
    return { ...rest, element: full.get(atom.id)! % 2 ? "P" : "S", formalCharge: 0, hydrogenCount: 0,
      isotope: first + kinds.indexOf(placeholderIdentity(atom)) };
  };
  return {
    ...molecule,
    atoms: molecule.atoms.map(atom => full.has(atom.id) ? standIn(atom) : atom),
    bonds: molecule.bonds.map(bond => full.has(bond.fromAtomId) && ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "")
      ? { ...bond, display: { ...bond.display, bondStyle: undefined } } : bond)
  };
}

/**
 * Why `other`, a drawing of the same atoms and bonds, has another overfull atom than `molecule`, or a different one in
 * the same place, or undefined. Their readings can't say it: each kind is a stand-in there.
 */
export function overfullChange(molecule: MoleculeObject, other: MoleculeObject): string | undefined {
  const kinds = (each: MoleculeObject) => {
    const full = overfullAtoms(each);
    return each.atoms.filter(atom => full.has(atom.id)).map(atom => `${atom.id} ${placeholderIdentity(atom)}`).sort().join("\n");
  };
  return kinds(molecule) === kinds(other) ? undefined : "an atom with more bonds than it can have would change";
}

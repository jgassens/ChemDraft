/**
 * Overfull atoms: an atom with more lines than its element and charge can have (five at a carbon, three at a neutral
 * oxygen, two at a fluorine), which the flat drawing draws and badges when the user makes such a bond. RDKit refuses
 * the valence of most of them, so everything that reads a drawing's stereo reads it through `withReadableValences`; an
 * overfull atom RDKit reads as it stands (a sulfoxonium's S+ with five lines) is left exactly as drawn.
 */
import type { MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { nativeAtomChargeSupportsValence, nativeAtomValidationState } from "@chemdraft/document-workflow-core";
import {
  nativeAtomMaxValence, nativeBondOrderResolution, nativeBondValenceContribution, type NativeElementSymbol
} from "@chemdraft/layout-engine";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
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
        nativeAtomChargeSupportsValence(element, lines + (atom.markRadicals ?? 0), atom.formalCharge)) continue;
    const state = nativeAtomValidationState(atom, molecule.bonds, atom.formalCharge, molecule.atoms, resolution);
    if (state.valid || state.element !== atom.element || state.unresolvedAromatic || state.tautomerGuessed ||
        state.statedHydrogens || state.unrecognizedLabel) continue;
    found.set(atom.id, lines);
  }
  return found;
}

/** The first mass number a stand-in takes: none drawn is near it. */
const FIRST_STAND_IN_MASS = 1000;

/** The most lines RDKit reads at a P or S with no hydrogen; above it the stand-in is a transition metal, for which it has no limit (measured; zinc is left to its own rules). */
const MOST_LINES_OF_SULFUR = 6;
const UNLIMITED_STAND_IN = "Fe";

/** What RDKit answered, by module and kind of atom (`probeKey`): each kind is asked once. */
const answers = new WeakMap<RdkitMinimalModule, Map<string, boolean>>();

/** The MDL radical code of a drawn count of unpaired electrons, as the molfile writer gives it (none above two). */
const radicalCode = (radicals: number): number => radicals === 1 ? 2 : radicals === 2 ? 3 : 0;

/**
 * Whether RDKit reads `atom` as it stands, asked of RDKit itself: a tiny molfile holds the atom (element, charge,
 * radicals) and one carbon at each of its lines, bonded by the order the line has. Only the kind of atom matters (its
 * element, charge, radicals and bond orders; neighbors and place do not), and each kind is asked once per module.
 * `orders`: the order of each bond that takes a line of the atom (a bond that takes none, a dative one, is left out).
 */
function rdkitReadsAtom(rdkit: RdkitMinimalModule, atom: MoleculeAtom, orders: readonly number[]): boolean {
  if (orders.some(order => order !== 1 && order !== 2 && order !== 3)) return false;
  const radicals = radicalCode(atom.markRadicals ?? 0);
  const key = JSON.stringify([atom.element, atom.formalCharge, radicals, [...orders].sort()]);
  let known = answers.get(rdkit);
  if (!known) answers.set(rdkit, known = new Map());
  const cached = known.get(key);
  if (cached !== undefined) return cached;
  const n3 = (value: number) => String(value).padStart(3);
  const place = `${"0.0000".padStart(10)}${"0.0000".padStart(10)}${"0.0000".padStart(10)}`;
  const line = (symbol: string) => `${place} ${symbol.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`;
  const molfile = [
    "", "  fullAtoms", "", `${n3(orders.length + 1)}${n3(orders.length)}  0  0  0  0  0  0  0  0999 V2000`,
    line(atom.element), ...orders.map(() => line("C")),
    ...orders.map((order, i) => `${n3(1)}${n3(i + 2)}${n3(order)}  0`),
    ...(atom.formalCharge ? [`M  CHG  1   1${String(atom.formalCharge).padStart(4)}`] : []),
    ...(radicals ? [`M  RAD  1   1${String(radicals).padStart(4)}`] : []),
    "M  END"
  ].join("\n");
  let reads = false;
  try {
    const mol = rdkit.get_mol(molfile, JSON.stringify({ removeHs: false }));
    if (mol) {
      reads = true;
      mol.delete();
    }
  } catch {
    // RDKit throwing on the molfile is the same as refusing it.
  }
  known.set(key, reads);
  return reads;
}

/**
 * The overfull atoms of `molecule` that RDKit refuses as they stand, by id with the lines each has: the atoms
 * `withReadableValences` stands in for. An overfull atom RDKit reads (an S+ with five lines) is not among them.
 */
function refusedAtoms(rdkit: RdkitMinimalModule, molecule: MoleculeObject): ReadonlyMap<string, number> {
  const full = overfullAtoms(molecule);
  if (full.size === 0) return full;
  const incident = nativeBondOrderResolution(molecule.atoms, molecule.bonds).bondsByAtom;
  const atoms = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  return new Map([...full].filter(([id]) => {
    const orders = (incident.get(id) ?? []).map(nativeBondValenceContribution).filter(value => value !== 0);
    return !rdkitReadsAtom(rdkit, atoms.get(id)!, orders);
  }));
}

/**
 * `molecule` for reading only, with each overfull atom that RDKit refuses as it stands (`refusedAtoms`) written as RDKit
 * takes it: P for an odd number of lines, S for an even one (each holds that many with no hydrogen; a stated count of
 * none says so to the reader), neutral and with no radical; for more than six lines, where RDKit reads neither, an iron
 * atom, which it puts no limit on and gives no hydrogen (no count stated). An overfull atom RDKit reads is left as drawn, wedges too,
 * also when another atom of the molecule is stood in for. A stand-in's mass number tells the kinds of overfull atom
 * apart (element, charge, isotope, radicals, as `placeholderIdentity` tells placeholders apart): one number for each
 * kind, above every mass drawn, so two different ones never read alike, and none reads like a drawn P or S. Its wedges
 * and hashes are left out: a stood-in atom is never a stereocenter. Same atoms in the same order, same ids and
 * coordinates; a molecule with no overfull atom is returned as the same object, and RDKit is asked nothing for it.
 */
export function withReadableValences(rdkit: RdkitMinimalModule, molecule: MoleculeObject): MoleculeObject {
  const full = refusedAtoms(rdkit, molecule);
  if (full.size === 0) return molecule;
  const kinds = [...new Set(molecule.atoms.filter(atom => full.has(atom.id)).map(placeholderIdentity))].sort();
  const first = Math.max(FIRST_STAND_IN_MASS, ...molecule.atoms.map(atom => (atom.isotope ?? 0) + 1));
  const standIn = (atom: MoleculeAtom): MoleculeAtom => {
    const {
      labelLiteral: _literal, labelAsGroup: _group, schemeAbbreviation: _scheme, markRadicals: _radicals, hydrogenCount: _count, ...rest
    } = atom;
    const [lines, isotope] = [full.get(atom.id)!, first + kinds.indexOf(placeholderIdentity(atom))];
    return lines > MOST_LINES_OF_SULFUR ? { ...rest, element: UNLIMITED_STAND_IN, formalCharge: 0, isotope }
      : { ...rest, element: lines % 2 ? "P" : "S", formalCharge: 0, hydrogenCount: 0, isotope };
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

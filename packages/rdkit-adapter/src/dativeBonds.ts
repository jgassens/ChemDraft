/**
 * Dative bonds the engine cannot count.
 *
 * RDKit adds a dative bond to the acceptor's valence. That is harmless on a transition metal, but it
 * costs a nonmetal or a main-group metal such as aluminum a hydrogen (H3N to BH3 reads BH5N) or makes
 * the structure unreadable (ether to BF3). Such a bond is left out of what the engine reads;
 * `analysis.ts` then declines every method that depends on how the atoms are connected and says which
 * bond was left out.
 *
 * What the input holds is not guessed from its text. When the ordinary reading shows such a bond, or
 * fails, the engine reads the input again with no valence check, and that reading says which dative bonds
 * there are, whatever the syntax, and what charge, isotope, radical and hydrogens each atom has. The
 * structure is then handed back as the engine's own JSON, where every atom states its hydrogens, so
 * nothing is left for it to infer. What cannot be settled is declined with a reason.
 */
import { isMetalSymbol, molfileWithoutHydrogenBonds } from "@chemdraft/chem-core";

import {
  NO_BONDS_LEFT_OUT, elementSymbol, rdkitAtoms, rdkitHasIndeterminateBonds, type LeftOutBonds, type RdkitBondJson, type RdkitJson
} from "./composition";
import { subsetRdkitJson } from "./interpretations";

/** The code of the run's warning and of each decline a left-out bond causes. */
export const DATIVE_BOND_LEFT_OUT_CODE = "structure.dative_bond_left_out";
/** The code of a run that declines every method over a dative bond. */
export const DATIVE_BOND_UNSUPPORTED_CODE = "structure.dative_bond_unsupported";

/** RDKit's bond type number for a dative bond in its JSON; the donor is the first atom. */
const RDKIT_JSON_DATIVE = 17;

/**
 * The metals RDKit gives a fixed valence that a dative bond can use up. Measured, not derived: every
 * metal of `isMetalSymbol` was drawn with one to four NH3 or dimethyl ether donors on its common
 * chlorides, alkyls and ions, and is listed when keeping the bond made the engine's formula differ from
 * the drawing or the structure unreadable. Every other metal was right with the bond kept, so it keeps
 * it. The sweep in apps/desktop/src/dativeAnalysis.test.ts holds the list to that.
 */
export const MISCOUNTED_METALS: ReadonlySet<string> =
  new Set(["Be", "Al", "Ga", "In", "Sn", "Cs", "Ba", "Pb", "Bi", "Po", "Fr"]);

/** Whether the engine miscounts a dative bond to this element. A placeholder (0) has no valence to spend. */
function acceptorIsMiscounted(atomicNumber: number): boolean {
  const symbol = elementSymbol(atomicNumber);
  return atomicNumber > 0 && (MISCOUNTED_METALS.has(symbol) || !isMetalSymbol(symbol));
}

/**
 * The elements a drawing gives hydrogens that nobody stated: those of `nativeAtomValenceElectrons` in
 * packages/layout-engine/src/valence.ts. The engine also gives them to some other metals (InCl reads InClH2).
 */
const DRAWN_WITH_HYDROGENS: ReadonlySet<string> =
  new Set(["H", "B", "C", "N", "O", "F", "Al", "Si", "P", "S", "Cl", "Ge", "As", "Se", "Br", "Sn", "Te", "I"]);

export interface EngineInput {
  /** What the engine reads; the caller's own text when nothing was left out. */
  value: string;
  /** "N1 to B2", donor first, atoms numbered from 1 in input order. */
  leftOut: string[];
  bonds: LeftOutBonds;
  /** Whether what the engine read from `value` has the input's own atoms. */
  agrees(parsed: RdkitJson): boolean;
}

interface UnsanitizedMol {
  get_num_atoms(): number;
  get_json(): string;
  get_v3Kmolblock(): string;
  delete(): void;
}
interface ParsingEngine {
  get_mol(structure: string, detailsJson?: string): unknown;
}

type Atom = ReturnType<typeof rdkitAtoms>[number];
type Bond = RdkitBondJson & { bo: number };

const isDative = ({ bo }: Bond): boolean => bo === RDKIT_JSON_DATIVE;
const bondsOf = (json: RdkitJson): Bond[] =>
  json.molecules[0]!.bonds.map((bond) => ({ ...bond, bo: bond.bo ?? json.defaults?.bond?.bo ?? 1 }));
const miscountedBonds = (atoms: readonly Atom[], bonds: readonly Bond[]): Bond[] =>
  bonds.filter((bond) => isDative(bond) && acceptorIsMiscounted(atoms[bond.atoms[1]]!.z));
/** "B2": the atom's symbol and its number, from 1 in input order. */
const atomName = (atoms: readonly Atom[], index: number): string => {
  const { z, isotope } = atoms[index]!;
  return `${z === 1 && isotope === 2 ? "D" : z === 1 && isotope === 3 ? "T" : elementSymbol(z)}${index + 1}`;
};

/**
 * What the engine reads, or the sentence that says why no method may answer. `asRead` is the engine's
 * ordinary reading of `value`, undefined when it could not read it.
 */
export function engineInput(value: string, engine: ParsingEngine, asRead: RdkitJson | undefined, maxHeavyAtoms = Infinity): EngineInput | string {
  const asWritten: EngineInput = { value, leftOut: [], bonds: NO_BONDS_LEFT_OUT, agrees: () => true };
  const molfile = isMolfile(value);
  // Of a molfile the ordinary reading says whether it holds such a bond. Of a SMILES it does not, because it
  // folds away an [H] at the bond's end, but a SMILES writes the bond as an arrow or in a CXSMILES extension.
  if (molfile ? asRead && !needsCloserLook(asRead, value) : !/->|<-|[|{]/.test(value)) return asWritten;
  // Over the limit nothing more is read: the run refuses the structure for its size.
  if (asRead && rdkitAtoms(asRead).filter(({ z }) => z !== 1).length > maxHeavyAtoms) return asWritten;
  // The engine reads a signed molfile number ("CHG=+1") as 0, also when the line is continued at its sign.
  const text = molfileWithoutHydrogenBonds(withoutContinuations(value)
    .replace(/(=|\s)\+(?=\d)/g, (_sign, before: string) => before === "=" ? before : `${before} `));
  const json = unsanitized(text, engine, (mol) => JSON.parse(mol.get_json()) as RdkitJson);
  // Neither reading worked: the input is unreadable, and the run says so. A failure here alone proves nothing.
  if (!json) return asRead ? MISCOUNTED_DATIVE_BOND_MESSAGE : asWritten;
  const atoms = rdkitAtoms(json), allBonds = bondsOf(json), dative = miscountedBonds(atoms, allBonds), stated = statesHydrogens(text);
  if (dative.length === 0) return (molfile && asRead && hydrogenFault(rdkitAtoms(asRead), allBonds, stated)) || asWritten;

  const leftOut = dative.map(({ atoms: [donor, acceptor] }) => `${atomName(atoms, donor)} to ${atomName(atoms, acceptor)}`);
  // The donated pair decides whether a marked electron stays unpaired, and the engine does not check that it fits.
  const radical = atoms.findIndex(({ nRad }) => nRad > 0);
  if (radical >= 0) return `The radical marked on ${atomName(atoms, radical)} cannot be counted beside ${subject(leftOut)}. No values are given.`;
  // An aromatic ring with no Kekulé form reads as order 0 too, and writing one is fatal to the engine.
  if (stated.length !== atoms.length || rdkitHasIndeterminateBonds(json) || hasAtomQuery(json)) return MISCOUNTED_DATIVE_BOND_MESSAGE;
  // The engine keeps a stated count, except in a chiral bracket ("[Si@H]"), which it works out from the bonds.
  const asStated = molfile ? atoms.map(({ impHs }) => impHs) : hydrogens(text.replace(/@+(?:[A-Z]{2}\d+)?/g, ""), engine);
  const ordinary = ordinaryHydrogens(text, engine);
  const acceptors = new Set(dative.map((bond) => bond.atoms[1])), ends = new Set(dative.flatMap((bond) => bond.atoms));
  // An acceptor said to state none must have the count that follows from its bonds; else something unread states one.
  if (!asStated || !ordinary || [...acceptors].some((end) => !stated[end] && atoms[end]!.impHs !== ordinary.withBond[end])) return MISCOUNTED_DATIVE_BOND_MESSAGE;
  // A drawn hydrogen is one atom; left alone it would read as H2.
  const drawnBare = ({ z }: Atom, index: number) =>
    z === 1 ? allBonds.some((bond) => isDative(bond) && bond.atoms.includes(index)) : !DRAWN_WITH_HYDROGENS.has(elementSymbol(z));
  const counted = atoms.map((atom, index) => ({ ...atom, impHs: stated[index] ? asStated[index]!
    // A donor's count never includes the bond.
    : drawnBare(atom, index) ? 0 : acceptors.has(index) ? ordinary.withoutBond[index]! : atom.impHs }));
  const fault = molfile && hydrogenFault(counted, allBonds, stated);
  if (fault) return fault;

  const bonds = allBonds.filter((bond) => !dative.includes(bond))
    // A double bond's stereo may name the atom that is no longer its neighbor.
    .map((bond) => bond.atoms.some((atom) => ends.has(atom)) ? { bo: bond.bo, atoms: bond.atoms } : bond);
  return {
    value: subsetRdkitJson({ ...json, molecules: [{ atoms: counted, bonds }] }, counted.map((_atom, index) => index)),
    leftOut,
    bonds: {
      ends: dative.map((bond) => bond.atoms),
      unfoldedHydrogens: molfile ? [] : atoms.flatMap(({ z, isotope }, index) => z === 1 && !isotope ? [index] : [])
    },
    agrees(parsed) {
      const read = rdkitAtoms(parsed);
      // The engine may move a charge inside a group (a nitro written N(=O)=O), so only the total must hold.
      const charge = (list: typeof read) => list.reduce((sum, { chg }) => sum + chg, 0);
      return read.length === counted.length && charge(read) === charge(counted) && read.every(({ z, impHs, isotope }, index) =>
        z === counted[index]!.z && impHs === counted[index]!.impHs && isotope === counted[index]!.isotope) &&
        // The engine turns an ordinary bond of an overfull atom to a metal into a dative one (S- in C-S-Au), and only
        // then counts its hydrogens, so a count taken with that bond in place is not the ordinary one.
        bondsOf(parsed).every((bond, index) => !isDative(bond) || isDative(bonds[index]!) || counted[bond.atoms[0]]!.impHs === 0 || stated[bond.atoms[0]]);
    }
  };
}

/** Whether a molfile's ordinary reading shows a dative bond whose hydrogens may be miscounted. */
function needsCloserLook(asRead: RdkitJson, text: string): boolean {
  const atoms = rdkitAtoms(asRead), bonds = bondsOf(asRead);
  return miscountedBonds(atoms, bonds).length > 0 ||
    (bonds.some(isDative) && hydrogenFault(atoms, bonds, statesHydrogens(text)) !== undefined);
}

/**
 * Why the engine's hydrogens are not the drawing's, in a molfile with a dative bond. The drawing takes one
 * off a thiol, a selenol or a pyrrole-type nitrogen that binds a metal (`dativeDeprotonationCount` in
 * packages/layout-engine/src/index.ts, matched here), gives none to a drawn hydrogen atom or to most
 * metals, and counts tin(II) as tin(IV). A count the input states stands, except on tin(II). Tin is tin(II)
 * when its bonds, charge and stated hydrogens add up to two. Where only the engine's own hydrogens bring them
 * there, the sentence says the two count differently, not that the tin is tin(II).
 */
function hydrogenFault(atoms: readonly Atom[], bonds: readonly Bond[], stated: readonly boolean[]): string | undefined {
  const dative = bonds.filter(isDative);
  if (dative.length === 0) return undefined;
  const added = (index: number) => atoms[index]!.impHs > 0 && !(stated.length === atoms.length && stated[index]);
  const ordinary = (index: number) => bonds.filter((bond) => !isDative(bond) && bond.atoms.includes(index));
  const other = ({ atoms: [from, to] }: Bond, index: number) => from === index ? to : from;
  for (const [index, { z, chg, impHs }] of atoms.entries()) {
    const symbol = elementSymbol(z), name = atomName(atoms, index);
    if (symbol === "Sn") {
      const valence = ordinary(index).reduce((sum, { bo }) => sum + bo, chg);
      if (valence + (added(index) ? 0 : impHs) === 2) {
        return `${name} is tin(II), which cannot be calculated in a structure with a dative bond yet. No values are given.`;
      }
      // Only the engine's own hydrogens bring it to two (bare Sn, SnCl): the input does not say it is tin(II).
      if (added(index) && valence + impHs === 2) return `The engine and the drawing count the hydrogens on ${name} differently. No values are given.`;
    }
    if (!added(index)) continue;
    if (!DRAWN_WITH_HYDROGENS.has(symbol)) return `The engine counts hydrogens on ${name} that the structure does not state. No values are given.`;
    const partners = dative.filter((bond) => bond.atoms.includes(index)).map((bond) => other(bond, index));
    if (partners.length === 0) continue;
    const metal = partners.find((partner) => isMetalSymbol(elementSymbol(atoms[partner]!.z))), own = ordinary(index);
    const losesHydrogen = metal !== undefined && chg === 0 && own.every(({ bo }) => bo === 1) && (
      ((symbol === "S" || symbol === "Se") && own.length === 1) ||
      (symbol === "N" && own.length === 2 && own.every((bond) => ordinary(other(bond, index)).some(({ bo }) => bo === 2))));
    if (losesHydrogen || symbol === "H") {
      return `The engine counts a hydrogen on ${name} that its dative bond to ${atomName(atoms, metal ?? partners[0]!)} rules out. No values are given.`;
    }
  }
  return undefined;
}

/**
 * Reads something off the input as written: every atom kept, no valence check, nothing inferred. Without
 * `fastFindRings: false` this reading recurses once per atom and overflows a worker's stack from about 350.
 */
function unsanitized<T>(text: string, engine: ParsingEngine, read: (mol: UnsanitizedMol) => T): T | undefined {
  const mol = engine.get_mol(text, JSON.stringify({ sanitize: false, removeHs: false, fastFindRings: false })) as UnsanitizedMol | null;
  if (!mol) return undefined;
  try {
    // Writing an empty structure is fatal to the engine.
    return mol.get_num_atoms() === 0 ? undefined : read(mol);
  } finally {
    mol.delete();
  }
}

const isMolfile = (text: string): boolean => text.includes("M  END");
const withoutContinuations = (molfile: string): string => molfile.replace(/-\r?\nM {2}V30 /g, "");

/**
 * Whether the input itself states each atom's hydrogens, in atom order: a SMILES bracket or a molfile
 * valence other than 0. This is the one thing the engine does not report.
 */
function statesHydrogens(text: string): boolean[] {
  if (!isMolfile(text)) {
    return [...text.trim().split(/\s/)[0]!.matchAll(/\[[^\]]*\]|Br|Cl|[A-Za-z*]/g)].map(([atom]) => atom.startsWith("["));
  }
  const lines = withoutContinuations(text).split(/\r?\n/);
  if (!lines[3]!.includes("V3000")) {
    const block = lines.slice(4, 4 + Number(lines[3]!.slice(0, 3)));
    // The engine skips the atom block's own radical code, 4, so such an input settles nothing.
    return block.some((line) => Number(line.slice(36, 39)) === 4) ? [] : block.map((line) => Number(line.slice(48, 51)) !== 0);
  }
  const block = (keyword: string) => lines.findIndex((line) => new RegExp(`^M {2}V30 +${keyword} +ATOM\\b`, "i").test(line));
  return lines.slice(block("BEGIN") + 1, block("END"))
    .map((line) => Number([...line.matchAll(/\sVAL=(\S+)/gi)].at(-1)?.[1] ?? 0) !== 0);
}

const hydrogens = (text: string, engine: ParsingEngine): number[] | undefined =>
  unsanitized(text, engine, (mol) => rdkitAtoms(JSON.parse(mol.get_json()) as RdkitJson).map(({ impHs }) => impHs));

/** Each atom's hydrogens when none is stated, with its dative bonds and with them as bonds of no weight. */
function ordinaryHydrogens(text: string, engine: ParsingEngine): { withBond: number[]; withoutBond: number[] } | undefined {
  const molfile = unsanitized(text, engine, (mol) => mol.get_v3Kmolblock());
  if (!molfile) return undefined;
  const plain = withoutContinuations(molfile).replace(/ VAL=-?\d+/g, "");
  const withBond = hydrogens(plain, engine), withoutBond = hydrogens(plain.replace(/^(M {2}V30 \d+) 9 /gm, "$1 10 "), engine);
  return withBond && withoutBond && { withBond, withoutBond };
}

/** A placeholder ("*", "R#") matches any atom and states nothing; every other query may state a count. */
function hasAtomQuery(json: RdkitJson): boolean {
  const extensions = (json.molecules[0]!.extensions ?? []) as { atomQueries?: ({ descr?: string } | null)[] }[];
  return extensions.some(({ atomQueries }) =>
    atomQueries?.some((query) => query?.descr !== undefined && query.descr !== "AtomNull"));
}

// --- what the run says ---------------------------------------------------------------------------

const subject = (bonds: readonly string[]): string =>
  bonds.length === 1 ? `the dative bond from ${bonds[0]}` : `${bonds.length} dative bonds`;
const were = (bonds: readonly string[]): string => bonds.length === 1 ? "was" : "were";

export function leftOutBondWarning(bonds: readonly string[]): string {
  const text = `${subject(bonds)} ${were(bonds)} left out of the calculation, because the engine would count ` +
    `${bonds.length === 1 ? "it as an ordinary bond" : "them as ordinary bonds"}. ` +
    "Values that depend on how the atoms are connected, and the number of unpaired electrons, are not given.";
  return text[0]!.toUpperCase() + text.slice(1);
}

export function leftOutBondDecline(bonds: readonly string[]): string {
  return `Not given, because this value depends on how the atoms are connected and ${subject(bonds)} ` +
    `${were(bonds)} left out of the calculation.`;
}

export function leftOutBondConvention(bonds: readonly string[]): string {
  return `${subject(bonds)} ${were(bonds)} left out of the calculation; this value follows from the atoms alone`;
}

export const MISCOUNTED_DATIVE_BOND_MESSAGE =
  "The structure has a dative bond that the engine would count as an ordinary bond, and the bond could not be " +
  "left out of the calculation. No values are given.";

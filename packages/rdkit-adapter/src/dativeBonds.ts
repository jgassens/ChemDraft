/**
 * Dative bonds the engine cannot count.
 *
 * RDKit adds a dative bond to the acceptor's valence. That is harmless on a transition metal, but it
 * costs a nonmetal or a main-group metal such as aluminum a hydrogen (H3N to BH3 reads BH5N) or makes
 * the structure unreadable (ether to BF3). Such a bond is left out of what the engine reads;
 * `analysis.ts` then declines every method that depends on how the atoms are connected and says which
 * bond was left out.
 *
 * This is the narrow case, and everything else is read exactly as written, as if this module did not
 * exist (`engineInput` returns the input itself, with nothing left out and no decline). The rule:
 *   1. Format: a SMILES whose structure, the text before the first space, has an arrow (`->` or `<-`), or a V3000
 *      molfile whose ordinary reading shows such a bond or fails. V2000 text, and a bond written only in a CXSMILES
 *      extension of a structure without an arrow, are read as written. An arrow in a name or a label counts for nothing.
 *   2. Acceptor: a nonmetal, or Be, Al, Ga, In, or Sn when its ordinary bond orders and charge add up to
 *      four (tin(IV)). Every other metal keeps its bond.
 *   3. Donor: any real atom, a metal too, but not a placeholder. In a molfile also not a thiol, a selenol or a
 *      pyrrole-type nitrogen that a dative bond joins to a metal, whichever way the arrow points.
 *   4. No unpaired-electron mark anywhere in the input.
 *   5. No atom of a SMILES written aromatic (in lower case) outside a ring, anywhere in the input. The ring's other atoms
 *      may be written either way, but an aromatic atom with no aromatic bond must have all its bonds and hydrogens.
 * A dative bond to a metal that 2 does not name stays in what the engine reads, and a miscounted one beside it is
 * still left out. A miscounted bond that fails 3, tin that is not tin(IV), and anything that fails 4 or 5 hand the
 * whole input back.
 *
 * What the input holds is not guessed from its text. When the rule may apply, the engine reads the input again
 * with no valence check, and that reading says which dative bonds there are, whatever the syntax, and what
 * charge, isotope, radical and hydrogens each atom has. The structure is then handed back as the engine's own
 * JSON, where every atom states its hydrogens, so nothing is left for it to infer. Inside the rule, what
 * cannot be settled is declined with a reason.
 */
import { bridgeBondIndices, isMetalSymbol, molfileWithoutHydrogenBonds, type MoleculeBond } from "@chemdraft/chem-core";

import {
  NO_BONDS_LEFT_OUT, elementSymbol, rdkitAtoms, rdkitHasIndeterminateBonds, type LeftOutBonds, type RdkitBondJson, type RdkitJson
} from "./composition";
import { ensureRdkit } from "./conformer";
import { subsetRdkitJson } from "./interpretations";

/** The code of the run's warning and of each decline a left-out bond causes. */
export const DATIVE_BOND_LEFT_OUT_CODE = "structure.dative_bond_left_out";
/** The code of a run that declines every method over a dative bond. */
export const DATIVE_BOND_UNSUPPORTED_CODE = "structure.dative_bond_unsupported";

/** RDKit's bond type number for a dative bond in its JSON; the donor is the first atom. */
const RDKIT_JSON_DATIVE = 17;

/**
 * The metals whose dative bond the engine can miscount, and so may be left out. Every other metal keeps its
 * bond. Of these, tin is left out only as tin(IV): with its bonds and charge adding up to less than four it is
 * tin(II), whose hydrogens the engine and the drawing count differently, and the input is read as written.
 */
export const MISCOUNTED_METALS: ReadonlySet<string> = new Set(["Be", "Al", "Ga", "In", "Sn"]);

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

interface EngineMol {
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

/** RDKit's bond order in its JSON for a bond it cannot give one: an aromatic bond with no Kekulé form, or a query bond. */
const RDKIT_JSON_NO_ORDER = 0;

const isDative = ({ bo }: Bond): boolean => bo === RDKIT_JSON_DATIVE;
const bondsOf = (json: RdkitJson): Bond[] =>
  json.molecules[0]!.bonds.map((bond) => ({ ...bond, bo: bond.bo ?? json.defaults?.bond?.bo ?? 1 }));
const miscountedBonds = (atoms: readonly Atom[], bonds: readonly Bond[]): Bond[] =>
  bonds.filter((bond) => isDative(bond) && acceptorIsMiscounted(atoms[bond.atoms[1]]!.z));
const ordinaryBonds = (bonds: readonly Bond[], index: number): Bond[] =>
  bonds.filter((bond) => !isDative(bond) && bond.atoms.includes(index));
const otherEnd = ({ atoms: [from, to] }: Bond, index: number): number => from === index ? to : from;
/** "B2": the atom's symbol and its number, from 1 in input order. */
const atomName = (atoms: readonly Atom[], index: number): string => {
  const { z, isotope } = atoms[index]!;
  return `${z === 1 && isotope === 2 ? "D" : z === 1 && isotope === 3 ? "T" : elementSymbol(z)}${index + 1}`;
};

/** Tin whose ordinary bonds and charge add up to less than four is tin(II), which the engine counts apart from the drawing. */
const isTinBelowFour = (atoms: readonly Atom[], bonds: readonly Bond[], index: number): boolean =>
  elementSymbol(atoms[index]!.z) === "Sn" &&
  ordinaryBonds(bonds, index).reduce((sum, { bo }) => sum + bo, atoms[index]!.chg) < 4;

/**
 * A thiol, a selenol or a pyrrole-type nitrogen that states no hydrogens. A drawing takes one hydrogen off such an
 * atom when a dative bond joins it to a metal (`dativeDeprotonationCount` in packages/layout-engine/src/index.ts), and
 * the engine does not, so no reading of the molfile can say what the drawing means. The test is wider than the
 * drawing's: a charge or a double bond does not take the atom out of it, because the input is handed back either way.
 */
function losesHydrogenToMetal(atoms: readonly Atom[], bonds: readonly Bond[], stated: readonly boolean[], index: number): boolean {
  if (stated[index]) return false;
  const symbol = elementSymbol(atoms[index]!.z), own = ordinaryBonds(bonds, index);
  // Each neighbor of a pyrrole nitrogen carries a double bond, unless the ring is written aromatic and has no Kekulé form.
  const carriesDouble = (bond: Bond) => ordinaryBonds(bonds, otherEnd(bond, index)).some(({ bo }) => bo === 2);
  return ((symbol === "S" || symbol === "Se") && own.length === 1) || (symbol === "N" && own.length === 2 &&
    (own.every(({ bo }) => bo === RDKIT_JSON_NO_ORDER) || own.every((bond) => bond.bo === 1 && carriesDouble(bond))));
}

/**
 * What the engine reads, or the sentence that says why no method may answer. `asRead` is the engine's
 * ordinary reading of `value`, undefined when it could not read it.
 */
export function engineInput(value: string, engine: ParsingEngine, asRead: RdkitJson | undefined, maxHeavyAtoms = Infinity): EngineInput | string {
  const asWritten: EngineInput = { value, leftOut: [], bonds: NO_BONDS_LEFT_OUT, agrees: () => true };
  const molfile = isMolfile(value);
  // Only a V3000 molfile and a SMILES with an arrow in its structure are looked at. Of a molfile the ordinary reading says
  // whether it holds such a bond. Of a SMILES it does not, because it folds away an [H] at the bond's end.
  if (molfile ? !isV3000(value) || (asRead && !needsCloserLook(asRead)) : !/->|<-/.test(smilesStructure(value))) return asWritten;
  // Over the limit nothing more is read: the run refuses the structure for its size.
  if (asRead && rdkitAtoms(asRead).filter(({ z }) => z !== 1).length > maxHeavyAtoms) return asWritten;
  // The engine reads a signed molfile number ("CHG=+1") as 0, also when the line is continued at its sign.
  const text = molfileWithoutHydrogenBonds(withoutContinuations(value)
    .replace(/(=|\s)\+(?=\d)/g, (_sign, before: string) => before === "=" ? before : `${before} `));
  const json = unsanitized(text, engine, (mol) => JSON.parse(mol.get_json()) as RdkitJson);
  // Neither reading worked: the input is unreadable, and the run says so. A failure here alone proves nothing.
  if (!json) return asRead ? MISCOUNTED_DATIVE_BOND_MESSAGE : asWritten;
  const atoms = rdkitAtoms(json), allBonds = bondsOf(json), dative = miscountedBonds(atoms, allBonds), stated = statesHydrogens(text);
  const isMetalAt = (index: number): boolean => atoms[index]!.z > 0 && isMetalSymbol(elementSymbol(atoms[index]!.z));
  const outside = ({ atoms: [donor, acceptor] }: Bond): boolean => atoms[donor]!.z === 0 || isTinBelowFour(atoms, allBonds, acceptor) ||
    (molfile && ((isMetalAt(acceptor) && losesHydrogenToMetal(atoms, allBonds, stated, donor)) ||
      (isMetalAt(donor) && losesHydrogenToMetal(atoms, allBonds, stated, acceptor))));
  // Where the rule does not apply the engine read the input as written, so it still does. A marked electron is
  // outside it because the donated pair decides whether that electron stays unpaired. Writing an aromatic atom
  // outside a ring out is fatal to the engine.
  if (dative.length === 0 || dative.some(outside) || atoms.some(({ nRad }) => nRad > 0) ||
    hasAromaticAtomOutsideRing(json, allBonds)) return asWritten;

  const leftOut = dative.map(({ atoms: [donor, acceptor] }) => `${atomName(atoms, donor)} to ${atomName(atoms, acceptor)}`);
  const acceptors = new Set(dative.map((bond) => bond.atoms[1])), ends = new Set(dative.flatMap((bond) => bond.atoms));
  // An acceptor in an aromatic ring cannot be read without its bond, and writing such a molecule out is fatal to the engine.
  if ([...aromaticAtoms(json)].some((atom) => acceptors.has(atom))) return MISCOUNTED_DATIVE_BOND_MESSAGE;
  // An aromatic ring with no Kekulé form reads as order 0 too, and writing one is fatal to the engine.
  if (stated.length !== atoms.length || rdkitHasIndeterminateBonds(json) || hasAtomQuery(json)) return MISCOUNTED_DATIVE_BOND_MESSAGE;
  if (hasUnfilledAromaticAtom(json, atoms, allBonds, engine)) return asWritten;
  // The engine keeps a stated count, except in a chiral bracket ("[Si@H]"), which it works out from the bonds.
  const asStated = molfile ? atoms.map(({ impHs }) => impHs) : hydrogens(text.replace(/@+(?:[A-Z]{2}\d+)?/g, ""), engine);
  // Only an acceptor that states no count needs the count that follows from its bonds, which takes a molfile written out.
  const unstated = [...acceptors].filter((end) => !stated[end]);
  const ordinary = unstated.length > 0 ? ordinaryHydrogens(text, engine) : { withBond: [], withoutBond: [] };
  // An acceptor said to state none must have the count that follows from its bonds; else something unread states one.
  if (!asStated || !ordinary || unstated.some((end) => atoms[end]!.impHs !== ordinary.withBond[end])) return MISCOUNTED_DATIVE_BOND_MESSAGE;
  // A drawn hydrogen is one atom; left alone it would read as H2.
  const drawnBare = ({ z }: Atom, index: number) =>
    z === 1 ? allBonds.some((bond) => isDative(bond) && bond.atoms.includes(index)) : !DRAWN_WITH_HYDROGENS.has(elementSymbol(z));
  const counted = atoms.map((atom, index) => ({ ...atom, impHs: stated[index] ? asStated[index]!
    // A donor's count never includes the bond.
    : drawnBare(atom, index) ? 0 : acceptors.has(index) ? ordinary.withoutBond[index]! : atom.impHs }));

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

/**
 * Whether a SMILES from which an analysis left a dative bond out is a radical. The engine's reading of the text as
 * written, dative bonds left in, decides: it is a radical exactly when an atom of that reading has an unpaired
 * electron. Where the engine cannot read it (ether to BF3), `radicalElectronCount`, the analysis's own count, decides,
 * and when that is null, whether a nonmetal donor has an odd number of unpaired electrons without the bond. The
 * donated pair is two of a carbene's, so an even number is no radical there.
 */
export async function isRadicalWithLeftOutBond(smiles: string, radicalElectronCount: number | null): Promise<boolean> {
  const engine = await ensureRdkit();
  const asWritten = readAtoms(smiles, engine);
  if (asWritten) return asWritten.some(({ nRad }) => nRad > 0);
  if (radicalElectronCount !== null) return radicalElectronCount > 0;
  const input = engineInput(smiles, engine, undefined);
  if (typeof input === "string" || input.leftOut.length === 0) return false;
  const atoms = readAtoms(input.value, engine);
  return atoms !== undefined && input.bonds.ends.some(([donor]) =>
    atoms[donor]!.nRad % 2 !== 0 && !isMetalSymbol(elementSymbol(atoms[donor]!.z)));
}

/** Whether a molfile's ordinary reading shows a dative bond that may be miscounted. */
const needsCloserLook = (asRead: RdkitJson): boolean => miscountedBonds(rdkitAtoms(asRead), bondsOf(asRead)).length > 0;

/** The atoms of the engine's ordinary reading, undefined when it cannot read the text. */
function readAtoms(text: string, engine: ParsingEngine): Atom[] | undefined {
  const mol = engine.get_mol(text) as EngineMol | null;
  if (!mol) return undefined;
  try {
    return mol.get_num_atoms() === 0 ? undefined : rdkitAtoms(JSON.parse(mol.get_json()) as RdkitJson);
  } finally {
    mol.delete();
  }
}

/**
 * Reads something off the input as written: every atom kept, no valence check, nothing inferred. Without
 * `fastFindRings: false` this reading recurses once per atom and overflows a worker's stack from about 350.
 */
function unsanitized<T>(text: string, engine: ParsingEngine, read: (mol: EngineMol) => T): T | undefined {
  const mol = engine.get_mol(text, JSON.stringify({ sanitize: false, removeHs: false, fastFindRings: false })) as EngineMol | null;
  if (!mol) return undefined;
  try {
    // Writing an empty structure is fatal to the engine.
    return mol.get_num_atoms() === 0 ? undefined : read(mol);
  } finally {
    mol.delete();
  }
}

/** The structure of a SMILES, without the name or the CXSMILES extension after its first space. */
const smilesStructure = (text: string): string => text.trim().split(/\s/)[0]!;
const isMolfile = (text: string): boolean => text.includes("M  END");
/** A molfile's counts line, its fourth, ends in the version. */
const isV3000 = (molfile: string): boolean => /V3000\s*$/.test(molfile.split(/\r?\n/)[3] ?? "");
const withoutContinuations = (molfile: string): string => molfile.replace(/-\r?\nM {2}V30 /g, "");

/**
 * Whether the input itself states each atom's hydrogens, in atom order: a SMILES bracket or a V3000 molfile
 * valence other than 0. This is the one thing the engine does not report.
 */
function statesHydrogens(text: string): boolean[] {
  if (!isMolfile(text)) {
    return [...smilesStructure(text).matchAll(/\[[^\]]*\]|Br|Cl|[A-Za-z*]/g)].map(([atom]) => atom.startsWith("["));
  }
  const lines = withoutContinuations(text).split(/\r?\n/);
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

/** The atoms and bonds the input draws aromatic, which the engine lists apart from the bonds, in the molecule's own numbering. */
const representation = (json: RdkitJson) =>
  ((json.molecules[0]!.extensions ?? []) as { name?: string; aromaticAtoms?: number[]; aromaticBonds?: number[] }[]).filter(({ name }) => name === "rdkitRepresentation");
const aromaticAtoms = (json: RdkitJson): number[] => representation(json).flatMap((extension) => extension.aromaticAtoms ?? []);

/** Whether an atom is drawn aromatic and lies in no ring. The ring's other atoms may be written either way, and a dative bond closes none. */
function hasAromaticAtomOutsideRing(json: RdkitJson, bonds: readonly Bond[]): boolean {
  const aromatic = aromaticAtoms(json);
  if (aromatic.length === 0) return false;
  const links = bonds.filter((bond) => !isDative(bond))
    .map(({ atoms: [from, to] }, index): MoleculeBond => ({ id: `${index}`, fromAtomId: `${from}`, toAtomId: `${to}`, order: "single" }));
  const bridges = bridgeBondIndices(links, (index, atom) => links[index]!.fromAtomId === atom ? links[index]!.toAtomId : links[index]!.fromAtomId, () => true);
  const inRing = new Set(links.flatMap(({ fromAtomId, toAtomId }, index) => bridges.has(index) ? [] : [fromAtomId, toAtomId]));
  return aromatic.some((atom) => !inRing.has(`${atom}`));
}

/**
 * Whether an atom drawn aromatic, none of whose bonds is, has too few bonds and hydrogens ("[c]1CCCC1"), or the engine
 * cannot read it as an ordinary atom. The engine then finds no Kekulé form, but unlike a ring of aromatic bonds no bond
 * of order 0 says so, and writing the structure out is fatal. Read as ordinary atoms it cannot fail that way, and the
 * atom that lacks a bond shows as unpaired electrons.
 */
function hasUnfilledAromaticAtom(json: RdkitJson, atoms: readonly Atom[], bonds: readonly Bond[], engine: ParsingEngine): boolean {
  const inAromaticBond = new Set(representation(json).flatMap(({ aromaticBonds = [] }) => aromaticBonds.flatMap((bond) => bonds[bond]!.atoms)));
  const alone = aromaticAtoms(json).filter((atom) => !inAromaticBond.has(atom));
  if (alone.length === 0) return false;
  const plain = { ...json, molecules: [{ atoms: [...atoms], bonds: bonds.filter((bond) => !isDative(bond)).map(({ bo, atoms: ends }) => ({ bo, atoms: ends })) }] };
  const read = readAtoms(subsetRdkitJson(plain, atoms.map((_atom, index) => index)), engine);
  // The ordinary reading rewrites a nitrogen drawn with five bonds as N+ and O-; with a hydrogen on it ("[nH]1(=O)CCCC1") it is one of these too.
  return !read || alone.some((atom) => read[atom]!.nRad > 0 || (atoms[atom]!.impHs > 0 && read[atom]!.chg !== atoms[atom]!.chg));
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
    "Values that depend on how the atoms are connected, and the number of unpaired electrons on the atoms " +
    `of ${bonds.length === 1 ? "the bond" : "the bonds"}, are not given.`;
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

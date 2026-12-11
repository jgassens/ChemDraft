/**
 * A text-only reading of whether a SMILES carries, or may carry, an unpaired electron. It is used
 * only when RDKit cannot report the input's radical counts (RDKit failed to load or could not parse
 * the input), so that the OpenChemLib fallback, which drops radicals it does not perceive (a CXSMILES
 * radical field, [Cu], [N], [B], ...), is never used for such an input.
 *
 * Unbracketed organic-subset atoms take implicit hydrogens up to a standard valence and are always
 * closed-shell. A bracket atom states its hydrogens, so it is closed-shell only when its bond orders
 * plus hydrogens reach an allowed valence for its element and charge. Anything this reading cannot
 * judge (a transition metal, an unrecognised bracket) is reported as a possible radical.
 */

export interface SmilesRadicalCandidate {
  /** Where the radical is, with its preposition: `on atom 3 ([Cu])` or `in its CXSMILES radical field`. */
  where: string;
  /** True when the input certainly carries a radical; false when one cannot be ruled out. */
  certain: boolean;
}

/** Valence electrons of the main-group elements this reading models. */
const VALENCE_ELECTRONS: Record<string, number> = {
  H: 1, Li: 1, Na: 1, K: 1, Rb: 1, Cs: 1,
  Be: 2, Mg: 2, Ca: 2, Sr: 2, Ba: 2,
  B: 3, Al: 3, Ga: 3, In: 3, Tl: 3,
  C: 4, Si: 4, Ge: 4, Sn: 4, Pb: 4,
  N: 5, P: 5, As: 5, Sb: 5, Bi: 5,
  O: 6, S: 6, Se: 6, Te: 6,
  F: 7, Cl: 7, Br: 7, I: 7,
  He: 8, Ne: 8, Ar: 8, Kr: 8, Xe: 8
};
/** Second-row elements never expand their octet. */
const SECOND_ROW = new Set(["Li", "Be", "B", "C", "N", "O", "F", "Ne"]);
/** Elements whose valence model is reliable enough to call a mismatch a radical outright. */
const CERTAIN = new Set(["H", "B", "C", "N", "O", "F", "Si", "P", "S", "Cl", "Se", "Br", "I"]);
const AROMATIC = new Map([["b", "B"], ["c", "C"], ["n", "N"], ["o", "O"], ["p", "P"], ["s", "S"], ["se", "Se"], ["as", "As"], ["te", "Te"]]);
const BOND_ORDERS: Record<string, number> = { "-": 1, "=": 2, "#": 3, "$": 4, "/": 1, "\\": 1, "~": 1 };

interface ScannedAtom {
  token: string;
  bracket: boolean;
  aromatic: boolean;
  element?: string;
  hydrogens: number;
  charge: number;
  bondSum: number;
  aromaticBonds: number;
}

const BRACKET = /^\[(\d+)?(se|as|te|[bcnops]|[A-Z][a-z]?|\*)(@(?:@|TH[12]|AL[12]|SP[123]|TB\d{1,2}|OH\d{1,2})?)?(H\d*)?([+-]+\d*)?(?::\d+)?\]$/;

function bracketAtom(token: string): ScannedAtom {
  const match = BRACKET.exec(token);
  if (!match) return { token, bracket: true, aromatic: false, hydrogens: 0, charge: 0, bondSum: 0, aromaticBonds: 0 };
  const symbol = match[2]!;
  const aromatic = AROMATIC.has(symbol);
  const hydrogens = match[4] === undefined ? 0 : match[4].length === 1 ? 1 : Number(match[4].slice(1));
  const chargeText = match[5];
  let charge = 0;
  if (chargeText !== undefined) {
    const sign = chargeText[0] === "+" ? 1 : -1;
    const digits = chargeText.replace(/[+-]/g, "");
    charge = sign * (digits ? Number(digits) : chargeText.length);
  }
  return {
    token, bracket: true, aromatic,
    element: symbol === "*" ? undefined : AROMATIC.get(symbol) ?? symbol,
    hydrogens, charge, bondSum: 0, aromaticBonds: 0
  };
}

/** The valences a closed-shell atom of this element and charge may have, or undefined if not modelled. */
function allowedValences(element: string, charge: number): number[] | undefined {
  if (element === "H") return charge === 0 ? [1] : Math.abs(charge) === 1 ? [0] : undefined;
  const electrons = VALENCE_ELECTRONS[element];
  if (electrons === undefined) return undefined;
  const effective = electrons - charge;
  if (effective < 0 || effective > 8) return undefined;
  if (effective <= 4) return [effective];
  const base = 8 - effective;
  if (SECOND_ROW.has(element)) return [base];
  const valences: number[] = [];
  for (let valence = base; valence <= effective; valence += 2) valences.push(valence);
  return valences;
}

/** Report the first atom or extension that carries, or may carry, a radical; undefined if none can. */
export function smilesRadicalCandidate(input: string): SmilesRadicalCandidate | undefined {
  const trimmed = input.trim();
  const space = trimmed.search(/\s/);
  const smiles = space === -1 ? trimmed : trimmed.slice(0, space);
  const extension = space === -1 ? "" : trimmed.slice(space).trim();
  // CXSMILES radical fields are written ^1:… to ^7:… inside the leading |…| block.
  const block = /^\|([^|]*)\|/.exec(extension)?.[1];
  if (block !== undefined && /(?:^|,)\^[1-7]:/.test(block)) return { where: "in its CXSMILES radical field", certain: true };

  const atoms: ScannedAtom[] = [];
  const stack: Array<number | undefined> = [];
  const rings = new Map<string, { atom: number; bond?: string }>();
  let previous: number | undefined;
  let pendingBond: string | undefined;
  const connect = (left: number, right: number, bond: string | undefined) => {
    const a = atoms[left]!;
    const b = atoms[right]!;
    if (bond === ":" || (bond === undefined && a.aromatic && b.aromatic)) {
      for (const atom of [a, b]) { atom.bondSum += 1; atom.aromaticBonds += 1; }
      return;
    }
    const order = bond === undefined ? 1 : BOND_ORDERS[bond] ?? 1;
    a.bondSum += order;
    b.bondSum += order;
  };
  const addAtom = (atom: ScannedAtom) => {
    atoms.push(atom);
    const index = atoms.length - 1;
    if (previous !== undefined) connect(previous, index, pendingBond);
    previous = index;
    pendingBond = undefined;
  };
  for (let index = 0; index < smiles.length;) {
    const character = smiles[index]!;
    if (character === "(") { stack.push(previous); index += 1; continue; }
    if (character === ")") { previous = stack.pop(); index += 1; continue; }
    if (character === ".") { previous = undefined; pendingBond = undefined; index += 1; continue; }
    if (character in BOND_ORDERS || character === ":") { pendingBond = character; index += 1; continue; }
    if (/\d/.test(character) || character === "%") {
      let label: string;
      if (character !== "%") { label = character; index += 1; }
      else if (smiles[index + 1] === "(") {
        const close = smiles.indexOf(")", index);
        if (close === -1) return undefined;
        label = smiles.slice(index + 2, close);
        index = close + 1;
      } else { label = smiles.slice(index + 1, index + 3); index += 3; }
      if (previous === undefined) return undefined;
      const open = rings.get(label);
      if (open) {
        rings.delete(label);
        connect(open.atom, previous, pendingBond ?? open.bond);
      } else {
        rings.set(label, { atom: previous, ...(pendingBond === undefined ? {} : { bond: pendingBond }) });
      }
      pendingBond = undefined;
      continue;
    }
    if (character === "[") {
      const close = smiles.indexOf("]", index);
      if (close === -1) return undefined;
      addAtom(bracketAtom(smiles.slice(index, close + 1)));
      index = close + 1;
      continue;
    }
    const organic = /^(?:Cl|Br|[BCNOPSFI]|[bcnops]|\*)/.exec(smiles.slice(index))?.[0];
    // Unknown syntax is left to the engines, which refuse what they cannot read.
    if (organic === undefined) return undefined;
    addAtom({ token: organic, bracket: false, aromatic: /^[a-z]/.test(organic), hydrogens: 0, charge: 0, bondSum: 0, aromaticBonds: 0 });
    index += organic.length;
  }

  for (const [index, atom] of atoms.entries()) {
    if (!atom.bracket || atom.token === "[*]") continue;
    const where = `on atom ${index + 1} (${atom.token})`;
    const allowed = atom.element === undefined ? undefined : allowedValences(atom.element, atom.charge);
    if (!allowed) return { where, certain: false };
    const valence = atom.bondSum + atom.hydrogens;
    // An aromatic atom's ring bonds may also carry its share of a double bond.
    const candidates = atom.aromaticBonds > 0 ? [valence, valence + 1] : [valence];
    if (candidates.some(candidate => allowed.includes(candidate))) continue;
    // Too few bonds for the element, or an odd number of electrons left unbonded, is an unpaired electron.
    const effective = atom.element === "H" ? 1 - atom.charge : VALENCE_ELECTRONS[atom.element!]! - atom.charge;
    const certain = CERTAIN.has(atom.element!) && atom.aromaticBonds === 0
      ? valence < Math.max(...allowed) || (effective - valence) % 2 !== 0
      : CERTAIN.has(atom.element!) && valence < Math.max(...allowed);
    return { where, certain };
  }
  return undefined;
}

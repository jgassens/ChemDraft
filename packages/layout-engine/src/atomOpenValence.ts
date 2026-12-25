// How many hydrogens one atom of a molecule has room for. `nativeOpenValenceCount` (valence.ts) answers
// from numbers alone and fills P and S to RDKit's allowed valences; which atoms do NOT get that filling
// depends on the atom's bonds, and is decided here and nowhere else.

import { isDativeBond, isMetalSymbol, type MoleculeAtom } from "@chemdraft/chem-core";

import { nativeAtomLabelReading, nativeLabelGroupAttachment } from "./labelGrammar";
import { nativeOpenValenceCount, type NativeBondOrderResolution, type NativeElementSymbol } from "./valence";

/**
 * Whether the atom a bond to this label reaches is known to be no metal (chem-core's `isMetalSymbol`,
 * the dative rules' test): an element's own, a spelled hydride's, or a group's attachment atom, so a
 * group reads the same before and after it is written out as atoms. Nothing is read from the letters of
 * a text the label grammar cannot resolve ("Linker", "R", "M"). A condensed formula has no attachment
 * atom the grammar knows, so it is taken only when none of its elements is a metal ("OCH3", not
 * "CH3Hg" or "CO2Na").
 */
function isKnownNonMetal(atom: MoleculeAtom): boolean {
  const reading = nativeAtomLabelReading(atom.element,
    { bonded: true, typed: atom.labelLiteral === true, labelAsGroup: atom.labelAsGroup === true });
  const symbol = reading.kind === "group" ? nativeLabelGroupAttachment(reading.group).element
    : "element" in reading ? reading.element : undefined;
  if (reading.kind === "formula") return ![...reading.counts.keys()].some(isMetalSymbol);
  return symbol !== undefined && !isMetalSymbol(symbol);
}

/**
 * Whether an atom keeps the octet count: a bond reaches an atom not known to be no metal, or it is the
 * donor of a dative bond (the bond's first atom, as an arrow points and as V3000 writes it). Its lone
 * pairs may be spoken for, so no hydrogen is filled in past the octet: Ph3P–Pd is P, not PH.
 */
function keepsOctetFilling(atomId: string, resolution: NativeBondOrderResolution): boolean {
  return (resolution.bondsByAtom.get(atomId) ?? []).some((bond) => {
    const partner = resolution.atomById.get(bond.fromAtomId === atomId ? bond.toAtomId : bond.fromAtomId);
    return (partner !== undefined && !isKnownNonMetal(partner)) || (isDativeBond(bond) && bond.fromAtomId === atomId);
  });
}

let octetFillingOnly = false;

/**
 * Runs `derive` with every atom filled to the octet alone, as release 1.2.5 and earlier counted. For one
 * caller: the open refresh, which recognizes the record those releases stored by deriving it again.
 * `derive` must be synchronous.
 */
export function withOctetFillingOnly<T>(derive: () => T): T {
  const before = octetFillingOnly;
  octetFillingOnly = true;
  try {
    return derive();
  } finally {
    octetFillingOnly = before;
  }
}

/**
 * `nativeOpenValenceCount` for an atom of a molecule, whose bonds `resolution` indexes. The element,
 * bond sum, charge and radicals are the caller's, which may ask about a charge or sum the atom does not
 * have yet. The atom is read only where the two fillings differ.
 */
export function nativeAtomOpenValenceCount(
  atom: Pick<MoleculeAtom, "id">,
  resolution: NativeBondOrderResolution,
  element: NativeElementSymbol,
  valenceUsed: number,
  formalCharge: number,
  radicals = 0
): number {
  const filled = nativeOpenValenceCount(element, valenceUsed, formalCharge, radicals);
  const octet = nativeOpenValenceCount(element, valenceUsed, formalCharge, radicals, true);
  return filled !== octet && (octetFillingOnly || keepsOctetFilling(atom.id, resolution)) ? octet : filled;
}

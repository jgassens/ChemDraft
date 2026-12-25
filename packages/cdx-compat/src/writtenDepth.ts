import type { MoleculeObject } from "@chemdraft/chem-core";

/**
 * Depth (`atom.z`) that only a tilt in ChemDraft made never goes into a visible CDXML or CDX file.
 *
 * Depth is not drawn. A reader that finds an xyz on any atom takes R, S, E and Z from the coordinates, counts missing
 * depth as 0, ignores the wedges and has no tolerance, so on a tilted flat drawing the last digit written made the hand.
 * The tilt therefore marks a molecule that had no other depth, and a marked molecule is written as the flat drawing it is.
 * Every other molecule is written with the depth it has: one opened from a file with depth, and one that an older
 * version tilted, which nothing tells apart from the first.
 */
export const cdxmlFileDepthKey = "cdxmlFileDepth";

type Compatibility = MoleculeObject["compatibility"];

const isMarked = (compatibility: Compatibility): boolean =>
  JSON.stringify(compatibility?.unknown[cdxmlFileDepthKey]) === '{"drawn":true}';

/** Whether any atom has depth, or any node that the import kept for an abbreviation (as JSON: older records have another shape). */
const hasDepth = ({ atoms, compatibility }: MoleculeObject): boolean =>
  atoms.some(atom => atom.z !== undefined) || /"xyz":/.test(JSON.stringify(compatibility?.unknown.cdxmlAbbreviations) ?? "");

/** `compatibility` with the marker or without it; the same object when that changes nothing. */
function withMarker(compatibility: Compatibility, marked: boolean): Compatibility {
  if (marked === isMarked(compatibility)) return compatibility;
  const { [cdxmlFileDepthKey]: _old, ...unknown } = compatibility?.unknown ?? {};
  return { warnings: [], ...compatibility, unknown: marked ? { ...unknown, [cdxmlFileDepthKey]: { drawn: true } } : unknown };
}

/** `tilted`, a tilt of `before`, marked when `before` had no depth. The marker of an earlier tilt is still on it. */
export const markDrawnDepth = (before: MoleculeObject, tilted: MoleculeObject): MoleculeObject =>
  hasDepth(before) ? tilted : { ...tilted, compatibility: withMarker(tilted.compatibility, true) };

/** `compatibility` of `host` after `absorbed` was joined to it: marked only while a tilt made all the depth of both. */
export function joinedDrawnDepth(host: MoleculeObject, absorbed: MoleculeObject, compatibility: Compatibility): Compatibility {
  const both = [host, absorbed], marked = both.filter(molecule => isMarked(molecule.compatibility));
  return withMarker(compatibility, marked.length > 0 && both.every(molecule => marked.includes(molecule) || !hasDepth(molecule)));
}

/** A marked molecule without its depth; any other as it is. */
export const withoutDrawnDepth = (molecule: MoleculeObject): MoleculeObject => isMarked(molecule.compatibility)
  ? { ...molecule, atoms: molecule.atoms.map(({ z: _z, ...atom }) => atom) } : molecule;

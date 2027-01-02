import type { MoleculeObject } from "@chemdraft/chem-core";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";

/** What an edit means to change, and nothing else. */
export interface DeclaredChange {
  /** New atoms: plain, neutral carbons. */
  addedCarbons: readonly string[];
  /** New plain single bonds, by atom id, either way round. */
  addedBonds: readonly (readonly [string, string])[];
}

/** Fields the app derives again with every edit: bounds, the stored chemical text and its summary. */
const DERIVED = new Set(["x", "y", "width", "height", "structure", "structureFormat", "chemistry", "atoms", "bonds"]);

/** A value as text: key order and keys holding undefined don't count. */
export const stable = (value: unknown): string => Array.isArray(value) ? `[${value.map(stable).join()}]`
  : value && typeof value === "object"
    ? `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join()}}`
    : String(JSON.stringify(value));
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

/**
 * Why `after` differs from `before` by more than `declared`, or undefined. Every field of every old atom and bond must
 * be as it was (element, charge, isotope, radicals, stated hydrogens, wedges, place on the page...), and the
 * hydrogens each atom has must drop by exactly one per new bond at it.
 */
export function declaredChange(before: MoleculeObject, after: MoleculeObject, declared: DeclaredChange): string | undefined {
  for (const molecule of [before, after]) {
    if (new Set(molecule.atoms.map(atom => atom.id)).size !== molecule.atoms.length) return "the molecule has duplicate atom ids";
    if (new Set(molecule.bonds.map(bond => bond.id)).size !== molecule.bonds.length) return "the molecule has duplicate bond ids";
  }
  const oldIds = new Set(before.atoms.map(atom => atom.id));
  if (after.atoms.filter(atom => oldIds.has(atom.id)).some((atom, i) => atom.id !== before.atoms[i]?.id)) return "the old atoms changed order";
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!DERIVED.has(key) && !same(before[key as keyof MoleculeObject], after[key as keyof MoleculeObject])) return `the molecule's ${key} changed`;
  }
  const afterAtoms = new Map(after.atoms.map(atom => [atom.id, atom]));
  for (const atom of before.atoms) {
    const now = afterAtoms.get(atom.id);
    if (!now) return `${atom.element} ${atom.id} is gone`;
    if (!same(atom, now)) return `${atom.element} ${atom.id} changed`;
  }
  const added = after.atoms.filter(atom => !before.atoms.some(old => old.id === atom.id));
  if (added.length !== declared.addedCarbons.length || added.some(atom => !declared.addedCarbons.includes(atom.id))) return "other atoms were added";
  if (added.some(({ id, x, y, ...rest }) => !same(rest, { element: "C", formalCharge: 0 }) || !Number.isFinite(x + y) || !id)) return "a new atom is not a plain carbon";
  const afterBonds = new Map(after.bonds.map(bond => [bond.id, bond]));
  for (const bond of before.bonds) if (!same(bond, afterBonds.get(bond.id))) return `the bond ${bond.id} changed`;
  const newBonds = after.bonds.filter(bond => !before.bonds.some(old => old.id === bond.id));
  const declaredKeys = declared.addedBonds.map(ends => [...ends].sort().join("|")).sort();
  if (newBonds.map(bond => [bond.fromAtomId, bond.toAtomId].sort().join("|")).sort().join() !== declaredKeys.join()) return "other bonds were added";
  if (newBonds.some(({ id, fromAtomId, toAtomId, ...rest }) => !same(rest, { order: "single" }) || !id || !fromAtomId || !toAtomId)) return "a new bond is not a plain single bond";
  const [was, now] = [drawnHydrogenCounts(before), drawnHydrogenCounts(after)];
  for (const [i, atom] of before.atoms.entries()) {
    const lost = declared.addedBonds.flat().filter(id => id === atom.id).length;
    if (was[i] === undefined || now[after.atoms.findIndex(a => a.id === atom.id)] !== was[i]! - lost) return `the hydrogens on ${atom.element} ${atom.id} changed`;
  }
  return undefined;
}

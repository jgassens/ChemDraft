import type { MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";

/** What an edit means to change, and nothing else. */
export interface DeclaredChange {
  /** New atoms: plain, neutral carbons. */
  addedCarbons: readonly string[];
  /** New plain single bonds, by atom id, either way round. */
  addedBonds: readonly (readonly [string, string])[];
  /**
   * One bond's new order (`setBondOrder`): `either` when its side is stated as unknown, and the other bonds whose wedge,
   * hashed or wavy mark goes because the atom at its narrow end gained or lost its meaning as a center.
   */
  changedBond?: { id: string; order: "single" | "double" | "triple"; either: boolean; marksGone: readonly string[] };
}

/** Fields the app derives again with every edit: bounds, the stored chemical text and its summary. */
const DERIVED = new Set(["x", "y", "width", "height", "structure", "structureFormat", "chemistry", "atoms", "bonds"]);

/** A value as text: key order and keys holding undefined don't count. */
export const stable = (value: unknown): string => Array.isArray(value) ? `[${value.map(stable).join()}]`
  : value && typeof value === "object"
    ? `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join()}}`
    : String(JSON.stringify(value));
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

const LINES: Record<string, number> = { single: 1, double: 2, triple: 3 };
const MARKS = ["wedge", "hashed", "wavy"];
/** The styles a bond of an order can carry; any other one goes with an order change (as the app's order edit drops it). */
const carries = (style: string, order: string) =>
  ["wedge", "hashed", "wavy", "dashed-single"].includes(style) ? order === "single" : style === "dashed-second-line" ? order === "double" : true;

/**
 * Why `after` differs from `before` by more than `declared`, or undefined. Every field of every old atom and bond must
 * be as it was (element, charge, isotope, radicals, stated hydrogens, wedges, place on the page...), and the
 * hydrogens each atom has must drop by exactly one per new bond at it, and by one per line a changed bond gains there.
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
  const changed = declared.changedBond;
  const marked = new Set(changed?.marksGone ?? []);
  for (const bond of before.bonds) {
    const now = afterBonds.get(bond.id);
    const problem = bond.id === changed?.id ? orderChange(bond, now, changed) : marked.has(bond.id) ? markGone(bond, now) : !same(bond, now) && "";
    if (problem !== undefined && problem !== false) return `the bond ${bond.id} changed${problem && `: ${problem}`}`;
  }
  if (changed && !before.bonds.some(bond => bond.id === changed.id)) return "the changed bond is not in the molecule";
  if ([...marked].some(id => id === changed?.id || !before.bonds.some(bond => bond.id === id))) return "a mark said to go is not on another bond";
  const newBonds = after.bonds.filter(bond => !before.bonds.some(old => old.id === bond.id));
  const declaredKeys = declared.addedBonds.map(ends => [...ends].sort().join("|")).sort();
  if (newBonds.map(bond => [bond.fromAtomId, bond.toAtomId].sort().join("|")).sort().join() !== declaredKeys.join()) return "other bonds were added";
  if (newBonds.some(({ id, fromAtomId, toAtomId, ...rest }) => !same(rest, { order: "single" }) || !id || !fromAtomId || !toAtomId)) return "a new bond is not a plain single bond";
  const old = changed && before.bonds.find(bond => bond.id === changed.id)!;
  const gained = old ? LINES[changed!.order]! - LINES[old.order]! : 0;
  const [was, now] = [drawnHydrogenCounts(before), drawnHydrogenCounts(after)];
  for (const [i, atom] of before.atoms.entries()) {
    const lost = declared.addedBonds.flat().filter(id => id === atom.id).length + (old && [old.fromAtomId, old.toAtomId].includes(atom.id) ? gained : 0);
    if (was[i] === undefined || now[after.atoms.findIndex(a => a.id === atom.id)] !== was[i]! - lost) return `the hydrogens on ${atom.element} ${atom.id} changed`;
  }
  return undefined;
}

/**
 * Why the changed bond is not `old` with the declared order, or undefined: the same ends and fields, "either" as
 * declared, and of its look only what the new order ends (a style it can't carry; the side of a double bond's second
 * line, which the app sets or drops with the order).
 */
function orderChange(old: MoleculeBond, now: MoleculeBond | undefined, declared: NonNullable<DeclaredChange["changedBond"]>): string | undefined {
  if (!now) return "it is gone";
  if (!LINES[old.order]) return `a ${old.order} bond can't change its order`;
  if (now.order !== declared.order || now.order === old.order) return `its order is ${now.order}, not ${declared.order}`;
  if ((now.stereo === "either") !== declared.either) return declared.either ? "its side is not stated as unknown" : "its side is stated as unknown";
  const { display: was = {}, stereo: _was, order: _from, ...rest } = old;
  const { display: is = {}, stereo: _is, order: _to, ...restNow } = now;
  if (!same(rest, restNow)) return "its ends or other fields changed";
  const sided = old.order === "double" || now.order === "double";
  for (const key of new Set([...Object.keys(was), ...Object.keys(is)]) as Set<keyof typeof was>) {
    if (same(was[key], is[key]) || (sided && (key === "doubleBondSide" || key === "doubleBondSideSource"))) continue;
    if (key === "bondStyle" && is.bondStyle === undefined && !carries(was.bondStyle!, now.order)) continue;
    return `its ${key} changed`;
  }
  return undefined;
}

/** Why `now` is not `old` with only its wedge, hashed or wavy mark gone, or undefined. */
function markGone(old: MoleculeBond, now: MoleculeBond | undefined): string | undefined {
  if (!MARKS.includes(old.display?.bondStyle ?? "")) return "it had no mark to lose";
  const { bondStyle: _style, ...display } = old.display!;
  const plain = { ...old, display: Object.keys(display).length ? display : undefined };
  return same(plain, now) ? undefined : "more than its mark changed";
}

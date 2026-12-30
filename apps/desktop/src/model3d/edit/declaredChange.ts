import { isDativeBond, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { doubleBondRuns } from "./ledger";
import { bondSided, classedGraph, surelyCenter } from "./setBondOrderGroups";

/** What an edit means to change, and nothing else. */
export interface DeclaredChange {
  /** New atoms: plain, neutral carbons, or atoms of `addedElement`. */
  addedCarbons: readonly string[];
  addedElement?: string;
  /** New plain single bonds, by atom id, either way round. */
  addedBonds: readonly (readonly [string, string])[];
  /**
   * One bond's new order (`setBondOrder`): `either` when its side is stated as unknown, and the other bonds whose wedge,
   * hashed or wavy mark goes: at its ends, or (wedge and hashed only) on an atom that was not surely a center, where
   * RDKit found it says other than the model shows (`orderDrawing`). `opened`: other double bonds, without a side
   * until now, that are stated as unknown too, because the model shows none for them: only a bond whose side can be there
   * only since the change, which is read from the two molecules here.
   */
  changedBond?: { id: string; order: "single" | "double" | "triple"; either: boolean; marksGone: readonly string[]; opened?: readonly string[] };
  /**
   * One atom's new element (`changeElement`), its charge kept: its hydrogens are the new element's. `marksGone`: the wedge and
   * hashed bonds whose mark goes, each on an atom that has become a center, where it says other than the model shows. `opened`:
   * as for a changed bond.
   */
  changedElement?: { id: string; element: string; marksGone: readonly string[]; opened?: readonly string[] };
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

/**
 * Why `after` differs from `before` by more than `declared`, or undefined. Every field of every old atom and bond must
 * be as it was (element, charge, isotope, radicals, stated hydrogens, wedges, place on the page...), and the
 * hydrogens each atom has must drop by exactly one per new bond at it, and by one per line a changed bond gains there;
 * only an atom that becomes another element has its own number of them, as the app counts it.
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
    const element = declared.changedElement;
    const problem = element?.id === atom.id ? elementChange(atom, now, element.element) : same(atom, now) ? undefined : "";
    if (problem !== undefined) return `${atom.element} ${atom.id} changed${problem && `: ${problem}`}`;
  }
  const added = after.atoms.filter(atom => !before.atoms.some(old => old.id === atom.id));
  if (added.length !== declared.addedCarbons.length || added.some(atom => !declared.addedCarbons.includes(atom.id))) return "other atoms were added";
  if (added.some(({ id, x, y, ...rest }) => !same(rest, { element: declared.addedElement ?? "C", formalCharge: 0 }) || !Number.isFinite(x + y) || !id)) {
    return `a new atom is not a plain ${declared.addedElement ?? "carbon"}`;
  }
  const afterBonds = new Map(after.bonds.map(bond => [bond.id, bond]));
  const changed = declared.changedBond;
  const old = changed && before.bonds.find(bond => bond.id === changed.id);
  if (changed && !old) return "the changed bond is not in the molecule";
  if (declared.changedElement && (old || !oldIds.has(declared.changedElement.id))) return "the changed atom is not in the molecule, or a bond changed with it";
  const ends = old ? [old.fromAtomId, old.toAtomId] : [];
  const { marksGone = [], opened: nowOpen = [] } = changed ?? declared.changedElement ?? {};
  for (const bond of before.bonds) {
    const now = afterBonds.get(bond.id);
    const problem = bond === old ? orderChange(bond, now, changed!)
      : marksGone.includes(bond.id) ? markGone(bond, now, ends, before)
      : nowOpen.includes(bond.id) ? opened(bond, now, old, before, after)
      : same(bond, now) ? undefined : "";
    if (problem !== undefined) return `the bond ${bond.id} changed${problem && `: ${problem}`}`;
  }
  if ([...marksGone, ...nowOpen].some(id => id === old?.id || !before.bonds.some(bond => bond.id === id))) {
    return "a mark or side said to go is not on another bond";
  }
  const newBonds = after.bonds.filter(bond => !before.bonds.some(old => old.id === bond.id));
  const declaredKeys = declared.addedBonds.map(ends => [...ends].sort().join("|")).sort();
  if (newBonds.map(bond => [bond.fromAtomId, bond.toAtomId].sort().join("|")).sort().join() !== declaredKeys.join()) return "other bonds were added";
  if (newBonds.some(({ id, fromAtomId, toAtomId, ...rest }) => !same(rest, { order: "single" }) || !id || !fromAtomId || !toAtomId)) return "a new bond is not a plain single bond";
  const gained = old ? LINES[changed!.order]! - LINES[old.order]! : 0;
  const [was, now] = [drawnHydrogenCounts(before), drawnHydrogenCounts(after)];
  for (const [i, atom] of before.atoms.entries()) {
    const count = now[after.atoms.findIndex(a => a.id === atom.id)];
    const lost = declared.addedBonds.flat().filter(id => id === atom.id).length + (ends.includes(atom.id) ? gained : 0);
    if (was[i] === undefined || (atom.id === declared.changedElement?.id ? count === undefined : count !== was[i]! - lost)) return `the hydrogens on ${atom.element} ${atom.id} changed`;
  }
  return undefined;
}

/** Runs `declaredChange` on an edit's own result; a structure that changed more than meant is refused. */
export function checkedEdit(before: MoleculeObject, after: MoleculeObject, declared: DeclaredChange): string | undefined {
  const reason = declaredChange(before, after, declared);
  return reason && `the edit would change more than it should: ${reason}`;
}

/**
 * Why `now` is not the atom `old` as `element`, or undefined: every other field stays, but for what the app's element keys
 * set with it (a carbon's letter shows) or end (a dismissed warning about the old element).
 */
function elementChange(old: MoleculeAtom, now: MoleculeAtom, element: string): string | undefined {
  if (now.element !== element || old.element === element) return `it is ${now.element}, not a new ${element}`;
  const { labelVisible: _letter, warningSuppressed: _dismissed, ...rest } = old;
  return same({ ...rest, element, ...(element === "C" ? { labelVisible: true } : {}) }, now) ? undefined : "more than its element changed";
}

/**
 * Why the changed bond is not `old` with the declared order, or undefined: the same ends and fields, "either" as
 * declared, and of its look only what the app's order edit ends (a style the new order can't carry, a depth) or sets
 * (the side of a double bond's second line).
 */
function orderChange(old: MoleculeBond, now: MoleculeBond | undefined, declared: NonNullable<DeclaredChange["changedBond"]>): string | undefined {
  if (!now) return "it is gone";
  if (!LINES[old.order] || isDativeBond(old)) return "it has no order that can change";
  if (now.order !== declared.order || now.order === old.order) return `its order is ${now.order}, not ${declared.order}`;
  if ((now.stereo === "either") !== declared.either) return declared.either ? "its side is not stated as unknown" : "its side is stated as unknown";
  const { display: was = {}, stereo: _was, order: _from, ...rest } = old;
  const { display: is = {}, stereo: _is, order: _to, ...restNow } = now;
  if (!same(rest, restNow)) return "its ends or other fields changed";
  const ends = (style = "") => ["dashed", "dashed-single"].includes(style) || (style === "dashed-second-line" ? now.order !== "double" : MARKS.includes(style) && now.order !== "single");
  for (const key of new Set([...Object.keys(was), ...Object.keys(is)]) as Set<keyof typeof was>) {
    const gone = is[key] === undefined;
    const allowed = same(was[key], is[key]) || (key === "doubleBondSide" || key === "doubleBondSideSource" ? gone || now.order === "double"
      : key === "bondStyle" ? gone && ends(was.bondStyle) : key === "depthWeight" && gone);
    if (!allowed) return `its ${key} changed`;
  }
  return undefined;
}

/**
 * Why `now` is not `old`, a marked bond, with only its mark gone; or undefined. Its narrow end is one of `ends`, or (a wedge
 * or hashed bond) an atom that was not surely a center: one that was keeps what its mark says. Whether another has become
 * a center is RDKit's question, answered once (`orderDrawing`), not again here.
 */
function markGone(old: MoleculeBond, now: MoleculeBond | undefined, ends: readonly string[], before: MoleculeObject): string | undefined {
  const style = old.display?.bondStyle ?? "";
  if (!MARKS.includes(style)) return "it had no mark to lose";
  if (!ends.includes(old.fromAtomId) && (style === "wavy" || surelyCenter(before, old.fromAtomId))) {
    return "its mark is not one of the edited bond's ends, nor a wedge or hashed bond that may have stated nothing before";
  }
  return same(withoutMark(old), now) ? undefined : "more than its mark changed";
}

/**
 * Why `now` is not `old` with its side stated as unknown and nothing else, or undefined: a double bond without a side
 * until now, whose side can be there only since the change, which is why it is said to be unknown.
 */
function opened(old: MoleculeBond, now: MoleculeBond | undefined, changed: MoleculeBond | undefined, before: MoleculeObject, after: MoleculeObject): string | undefined {
  if (old.order !== "double" || old.stereo || !same({ ...old, stereo: "either" }, now)) return "more than its side stated as unknown";
  const [was, is] = [classedGraph(before, true), classedGraph(after, true)];
  const at = (molecule: MoleculeObject, bond: MoleculeBond) => [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
  const [a, b] = at(before, old);
  const both = changed ? [a, b, ...at(before, changed)] : undefined;
  // A run of double bonds that the change broke: it held both bonds.
  const broken = doubleBondRuns(was.graph).some(run => run.length > 2 && both?.every(i => run.includes(i)));
  return broken || (!bondSided(before, was, a, b) && bondSided(after, is, a, b)) ? undefined : "its side was there before the change, or is not there now";
}

/** The bond without its wedge, hashed or wavy style, and everything else as it is. */
export function withoutMark(bond: MoleculeBond): MoleculeBond {
  const { display, ...rest } = bond;
  const { bondStyle: _style, ...kept } = display ?? {};
  return { ...rest, ...(Object.keys(kept).length ? { display: kept } : {}) };
}

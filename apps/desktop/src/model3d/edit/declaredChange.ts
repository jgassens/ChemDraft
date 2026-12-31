import { isDativeBond, isMetalSymbol, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { doubleBondRuns } from "./ledger";
import { bondSided, classedGraph, surelyCenter } from "./setBondOrderGroups";

/** What an edit means to change, and nothing else. */
export interface DeclaredChange {
  /** New atoms: plain, neutral carbons, or atoms of `addedElement` with `addedCharge`. */
  addedCarbons: readonly string[];
  addedElement?: string;
  addedCharge?: number;
  /** New plain single bonds, by atom id, either way round. */
  addedBonds: readonly (readonly [string, string])[];
  /** The new bonds are dative arrows instead, each from the first atom of its pair (the donor) to the second (the metal). */
  addedDative?: true;
  /**
   * One bond's new order (`setBondOrder`): `either` when its side is stated as unknown, and the other bonds whose wedge,
   * hashed or wavy mark goes: at its ends, or (wedge and hashed only) on an atom that was not surely a center, where
   * RDKit found it says other than the model shows (`orderDrawing`). `opened`: other double bonds, without a side
   * until now, that are stated as unknown too, because the model shows none for them: only a bond whose side can be there
   * only since the change, which is read from the two molecules here. `dative`: an ordinary single bond becomes an arrow
   * from its donor to its metal, as the flat drawing's Dative tool draws it; "single" makes a dative bond ordinary again.
   */
  changedBond?: { id: string; order: "single" | "double" | "triple" | "dative"; either: boolean; marksGone: readonly string[]; opened?: readonly string[] };
  /**
   * One atom's new element (`changeElement`), its charge kept, or `charge` where one was typed: its hydrogens are the new
   * element's. The same element with another charge is a change too. `marksGone`: the wedge and hashed bonds whose mark goes,
   * each on an atom that has become a center, where it says other than the model shows. `opened`: as for a changed bond.
   */
  changedElement?: { id: string; element: string; charge?: number; marksGone: readonly string[]; opened?: readonly string[] };
  /**
   * Atoms and bonds the flat drawing's delete took, and surviving stereo marks the model made untrue. `marked`: bonds that
   * gained a wedge or hashed mark to keep a center stated. `staleSides`: double bonds whose stored side is dropped because the
   * erase left them none to state. `unstated`: atoms that were stated stereocenters (a wedge or hashed bond at them) and have no
   * mark of their own now, which no bond left could carry as RDKit reads it, and that did not surely end as centers (a center
   * with two hydrogens, or two groups of one class, did). The erase goes through; the page has to tell that the drawing no
   * longer states the stereochemistry of these atoms, which may still be centers, and that the model keeps the shape they had.
   */
  erased?: {
    atoms: readonly string[]; bonds: readonly string[]; marksGone: readonly string[]; opened?: readonly string[]; marked?: readonly string[];
    staleSides?: readonly string[]; unstated?: readonly string[];
  };
  /** Joining pieces: the held piece's atoms moved in the flat drawing as one rigid body, never mirrored. */
  movedPiece?: { atoms: readonly string[] };
}

/** Whether a bond of `molecule` starts at the atom with one of `marks`: the mark that states it as a center. */
export const ownMark = (molecule: MoleculeObject, id: string, marks: readonly string[] = MARKS) =>
  molecule.bonds.some(bond => bond.fromAtomId === id && marks.includes(bond.display?.bondStyle ?? ""));

/** Fields the app derives again with every edit: bounds, the stored chemical text and its summary. */
const DERIVED = new Set(["x", "y", "width", "height", "structure", "structureFormat", "chemistry", "atoms", "bonds"]);

/** A value as text: key order and keys holding undefined don't count. */
export const stable = (value: unknown): string => Array.isArray(value) ? `[${value.map(stable).join()}]`
  : value && typeof value === "object"
    ? `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join()}}`
    : String(JSON.stringify(value));
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

const LINES: Record<string, number> = { single: 1, double: 2, triple: 3 };
/** The lines a bond counts for its ends' hydrogens: none for a dative one. */
const linesOf = (bond: Pick<MoleculeBond, "order" | "display">) => isDativeBond(bond as MoleculeBond) ? 0 : LINES[bond.order]!;
const DATIVE_DISPLAY = { bondStyle: "dashed", dativeArrow: true };
const MARKS = ["wedge", "hashed", "wavy"];

/**
 * Why `after` differs from `before` by more than `declared`, or undefined. Every field of every old atom and bond must
 * be as it was (element, charge, isotope, radicals, stated hydrogens, wedges, place on the page...), and the
 * hydrogens each atom has must drop by exactly one per new ordinary bond at it, and by one per line a changed bond gains
 * there (a dative bond has none: its donor gets one back); only an atom that becomes another element has its own number
 * of them, as the app counts it, and a metal has none, whatever its bonds.
 */
export function declaredChange(before: MoleculeObject, after: MoleculeObject, declared: DeclaredChange): string | undefined {
  for (const molecule of [before, after]) {
    if (new Set(molecule.atoms.map(atom => atom.id)).size !== molecule.atoms.length) return "the molecule has duplicate atom ids";
    if (new Set(molecule.bonds.map(bond => bond.id)).size !== molecule.bonds.length) return "the molecule has duplicate bond ids";
  }
  const oldIds = new Set(before.atoms.map(atom => atom.id));
  const afterAtoms = new Map(after.atoms.map(atom => [atom.id, atom]));
  const oldOrder = before.atoms.filter(atom => afterAtoms.has(atom.id)).map(atom => atom.id);
  if (after.atoms.filter(atom => oldIds.has(atom.id)).some((atom, i) => atom.id !== oldOrder[i])) return "the old atoms changed order";
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!DERIVED.has(key) && !same(before[key as keyof MoleculeObject], after[key as keyof MoleculeObject])) return `the molecule's ${key} changed`;
  }
  const erased = declared.erased;
  const moving = new Set(declared.movedPiece?.atoms ?? []);
  for (const atom of before.atoms) {
    const now = afterAtoms.get(atom.id);
    if (!now) {
      if (!erased?.atoms.includes(atom.id)) return `${atom.element} ${atom.id} is gone`;
      continue;
    }
    const element = declared.changedElement;
    const placed = moving.has(atom.id) && same({ ...atom, x: 0, y: 0 }, { ...now, x: 0, y: 0 });
    const problem = element?.id === atom.id ? elementChange(atom, now, element.element, element.charge) : same(atom, now) || placed ? undefined : "";
    if (problem !== undefined) return `${atom.element} ${atom.id} changed${problem && `: ${problem}`}`;
  }
  if (erased?.atoms.some(id => !oldIds.has(id) || afterAtoms.has(id))) return "an atom said to be erased was not, or is still there";
  const rigid = declared.movedPiece && rigidPiece(before, after, declared.movedPiece.atoms);
  if (rigid) return rigid;
  const added = after.atoms.filter(atom => !before.atoms.some(old => old.id === atom.id));
  if (added.length !== declared.addedCarbons.length || added.some(atom => !declared.addedCarbons.includes(atom.id))) return "other atoms were added";
  if (added.some(({ id, x, y, ...rest }) => !same(rest, { element: declared.addedElement ?? "C", formalCharge: declared.addedCharge ?? 0 }) || !Number.isFinite(x + y) || !id)) {
    return `a new atom is not a plain ${declared.addedElement ?? "carbon"}`;
  }
  const afterBonds = new Map(after.bonds.map(bond => [bond.id, bond]));
  const changed = declared.changedBond;
  const old = changed && before.bonds.find(bond => bond.id === changed.id);
  if (changed && !old) return "the changed bond is not in the molecule";
  if (declared.changedElement && (old || !oldIds.has(declared.changedElement.id))) return "the changed atom is not in the molecule, or a bond changed with it";
  const ends = old ? [old.fromAtomId, old.toAtomId] : [];
  const { marksGone = [], opened: nowOpen = [] } = erased ?? changed ?? declared.changedElement ?? {};
  for (const bond of before.bonds) {
    const now = afterBonds.get(bond.id);
    if (!now && erased?.bonds.includes(bond.id)) continue;
    const problem = bond === old ? orderChange(bond, now, changed!)
      : erased?.marked?.includes(bond.id) ? erasedMarkAdded(bond, now)
      : erased?.staleSides?.includes(bond.id) ? same({ ...bond, stereo: undefined }, now) ? undefined : "more than its stale side changed"
      : marksGone.includes(bond.id) ? erased ? erasedMarkGone(bond, now) : markGone(bond, now, ends, before)
      : nowOpen.includes(bond.id) ? opened(bond, now, old, before, after)
      : same(bond, now) ? undefined : "";
    if (problem !== undefined) return `the bond ${bond.id} changed${problem && `: ${problem}`}`;
  }
  if (erased?.bonds.some(id => !before.bonds.some(bond => bond.id === id) || afterBonds.has(id))) return "a bond said to be erased was not, or is still there";
  if (erased?.unstated?.some(id => !ownMark(before, id, ["wedge", "hashed"]) || !afterAtoms.has(id) || ownMark(after, id))) {
    return "an atom said to be unstated was not a stated center, is gone, or has a mark of its own";
  }
  if ([...marksGone, ...nowOpen].some(id => id === old?.id || !before.bonds.some(bond => bond.id === id))) {
    return "a mark or side said to go is not on another bond";
  }
  const newBonds = after.bonds.filter(bond => !before.bonds.some(old => old.id === bond.id));
  const declaredKeys = declared.addedBonds.map(ends => [...ends].sort().join("|")).sort();
  if (newBonds.map(bond => [bond.fromAtomId, bond.toAtomId].sort().join("|")).sort().join() !== declaredKeys.join()) return "other bonds were added";
  if (declared.addedDative) {
    const arrow = (bond: MoleculeBond) => declared.addedBonds.some(([donor, metal]) => bond.fromAtomId === donor && bond.toAtomId === metal);
    if (newBonds.some(({ id, fromAtomId, toAtomId, ...rest }) => !same(rest, { order: "single", display: DATIVE_DISPLAY }) || !id || !arrow({ id, fromAtomId, toAtomId, ...rest }))) {
      return "a new bond is not a dative arrow from its donor to its metal";
    }
  } else if (newBonds.some(({ id, fromAtomId, toAtomId, ...rest }) => !same(rest, { order: "single" }) || !id || !fromAtomId || !toAtomId)) return "a new bond is not a plain single bond";
  const gained = old ? (changed!.order === "dative" ? 0 : LINES[changed!.order]!) - linesOf(old) : 0;
  const [was, now] = [drawnHydrogenCounts(before), drawnHydrogenCounts(after)];
  for (const [i, atom] of before.atoms.entries()) {
    if (erased?.atoms.includes(atom.id)) continue;
    const count = now[after.atoms.findIndex(a => a.id === atom.id)];
    const touched = erased && before.bonds.some(bond => erased.bonds.includes(bond.id) && [bond.fromAtomId, bond.toAtomId].includes(atom.id));
    const metal = isMetalSymbol(atom.element) && atom.id !== declared.changedElement?.id;
    const lost = metal ? 0 : (declared.addedDative ? 0 : declared.addedBonds.flat().filter(id => id === atom.id).length) + (ends.includes(atom.id) ? gained : 0);
    const wrong = touched ? count === undefined : was[i] === undefined ||
      (atom.id === declared.changedElement?.id ? count === undefined : count !== was[i]! - lost);
    if (wrong) return `the hydrogens on ${atom.element} ${atom.id} changed`;
  }
  return undefined;
}

/** Runs `declaredChange` on an edit's own result; a structure that changed more than meant is refused. */
export function checkedEdit(before: MoleculeObject, after: MoleculeObject, declared: DeclaredChange): string | undefined {
  const reason = declaredChange(before, after, declared);
  return reason && `the edit would change more than it should: ${reason}`;
}

/**
 * Why `now` is not the atom `old` as `element` with `charge` (its own when left out), or undefined: every other field
 * stays, but for what the app's element keys set with it (a carbon's letter shows) or end (a dismissed warning about the
 * old element, a typed label's mark).
 */
function elementChange(old: MoleculeAtom, now: MoleculeAtom, element: string, charge = old.formalCharge): string | undefined {
  if (now.element !== element || (old.element === element && old.formalCharge === charge)) return `it is ${now.element}, not a new ${element}`;
  const { labelVisible: _letter, warningSuppressed: _dismissed, labelLiteral: _typed, ...rest } = old;
  return same({ ...rest, element, formalCharge: charge, ...(element === "C" ? { labelVisible: true } : {}) }, now) ? undefined : "more than its element changed";
}

/**
 * Why the changed bond is not `old` with the declared order, or undefined: the same ends and fields, "either" as
 * declared, and of its look only what the app's order edit ends (a style the new order can't carry, a depth) or sets
 * (the side of a double bond's second line).
 */
function orderChange(old: MoleculeBond, now: MoleculeBond | undefined, declared: NonNullable<DeclaredChange["changedBond"]>): string | undefined {
  if (!now) return "it is gone";
  if (declared.order === "dative" || isDativeBond(old)) return dativeChange(old, now, declared.order);
  if (!LINES[old.order]) return "it has no order that can change";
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
 * Why `now` is not `old` made a dative arrow (`order` "dative") or a dative bond made an ordinary single one, or undefined:
 * the same ends, either way round, and fields; of its look only the dashes and the arrow, and the side a stereo mark gave.
 */
function dativeChange(old: MoleculeBond, now: MoleculeBond, order: string): string | undefined {
  const toDative = order === "dative";
  if (old.order !== "single" || isDativeBond(old) === toDative || (!toDative && order !== "single")) return "it can't become that";
  if (now.order !== "single" || isDativeBond(now) !== toDative || (toDative && now.display?.bondStyle !== "dashed")) return toDative ? "it is no dative arrow" : "it is still dative";
  if ([old.fromAtomId, old.toAtomId].sort().join() !== [now.fromAtomId, now.toAtomId].sort().join()) return "its ends changed";
  const look = ({ display }: MoleculeBond) => {
    const { bondStyle: _style, dativeArrow: _arrow, ...rest } = display ?? {};
    return rest;
  };
  const { fromAtomId: _a, toAtomId: _b, display: _d, stereo: _s, ...rest } = old;
  const { fromAtomId: _c, toAtomId: _e, display: _f, stereo: _t, ...restNow } = now;
  if (!same(rest, restNow) || now.stereo || (toDative && now.display?.dativeArrow !== true)) return "its fields changed";
  return same(look(old), look(now)) ? undefined : "its look changed";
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

function erasedMarkGone(old: MoleculeBond, now: MoleculeBond | undefined): string | undefined {
  if (!MARKS.includes(old.display?.bondStyle ?? "")) return "it had no mark to lose";
  return same(withoutMark(old), now) ? undefined : "more than its mark changed";
}

function erasedMarkAdded(old: MoleculeBond, now: MoleculeBond | undefined): string | undefined {
  if (!["wedge", "hashed"].includes(now?.display?.bondStyle ?? "")) return "it did not gain a wedge or hashed mark";
  const { display, ...rest } = now!;
  const { bondStyle: _style, depthWeight: _weight, ...kept } = display ?? {};
  const { display: was, ...oldRest } = old;
  const { bondStyle: _oldStyle, depthWeight: _oldWeight, ...oldKept } = was ?? {};
  return same({ ...oldRest, ...(Object.keys(oldKept).length ? { display: oldKept } : {}) },
    { ...rest, ...(Object.keys(kept).length ? { display: kept } : {}) }) ? undefined : "more than a new mark changed";
}

/** Why the named atoms did not move by one rotation and translation in the page's plane. */
function rigidPiece(before: MoleculeObject, after: MoleculeObject, ids: readonly string[]): string | undefined {
  if (!ids.length || new Set(ids).size !== ids.length) return "the moved piece names no atoms, or names one twice";
  const old = new Map(before.atoms.map(atom => [atom.id, atom]));
  const now = new Map(after.atoms.map(atom => [atom.id, atom]));
  if (ids.some(id => !old.has(id) || !now.has(id))) return "the moved piece names an atom that is not there";
  if (ids.length === 1) return undefined;
  const [first, ...rest] = ids.map(id => ({ before: old.get(id)!, after: now.get(id)! }));
  const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
  for (let i = 0; i < rest.length; i++) {
    if (Math.abs(distance(first!.before, rest[i]!.before) - distance(first!.after, rest[i]!.after)) > 1e-6) return "the flat piece did not move rigidly";
    for (let j = i + 1; j < rest.length; j++) {
      if (Math.abs(distance(rest[i]!.before, rest[j]!.before) - distance(rest[i]!.after, rest[j]!.after)) > 1e-6) return "the flat piece did not move rigidly";
    }
  }
  const triple = rest.flatMap((b, i) => rest.slice(i + 1).flatMap(c => {
    const u = { x: b.before.x - first!.before.x, y: b.before.y - first!.before.y };
    const v = { x: c.before.x - first!.before.x, y: c.before.y - first!.before.y };
    return Math.abs(u.x * v.y - u.y * v.x) > 1e-6 ? [{ b, c, u, v }] : [];
  }))[0];
  if (!triple) return undefined;
  const { b, c, u, v } = triple;
  const U = { x: b.after.x - first!.after.x, y: b.after.y - first!.after.y };
  const V = { x: c.after.x - first!.after.x, y: c.after.y - first!.after.y };
  // Equal distances rule out stretching; the signed area tells a turn from a reflection.
  if ((u.x * v.y - u.y * v.x) * (U.x * V.y - U.y * V.x) < 0) return "the flat piece was mirrored";
  return undefined;
}

/** The bond without its wedge, hashed or wavy style, and everything else as it is. */
export function withoutMark(bond: MoleculeBond): MoleculeBond {
  const { display, ...rest } = bond;
  const { bondStyle: _style, ...kept } = display ?? {};
  return { ...rest, ...(Object.keys(kept).length ? { display: kept } : {}) };
}

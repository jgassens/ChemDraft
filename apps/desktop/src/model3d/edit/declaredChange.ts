import { chemicalBonds, isDativeBond, isMetalSymbol, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { doubleBondRuns } from "./ledger";
import { bondSided, classedGraph, hasStatedSide, surelyCenter } from "./setBondOrderGroups";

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
   * `opened`: a side that was stated before is opened only at a bond one of whose ends lost a neighbor; one that was not stated
   * before may be opened at any double bond that stays.
   */
  erased?: {
    atoms: readonly string[]; bonds: readonly string[]; marksGone: readonly string[]; opened?: readonly string[]; marked?: readonly string[];
    staleSides?: readonly string[]; unstated?: readonly string[];
  };
  /** Joining pieces: the held piece's atoms moved in the flat drawing as one rigid body, never mirrored. */
  movedPiece?: { atoms: readonly string[] };
  /**
   * What came with a drop's bond (`closeRing`, `joinPieces`), beside it. `full`: ends of the new bond that had no hydrogen
   * to give: their count stays none, and they hold one bond more than their element can have. `marksGone`: wedge, hashed
   * or wavy bonds whose mark went, and nothing else of them; `marksTurned`: wedge and hashed bonds turned over, one for the
   * other, and nothing else; both only at an end of a new bond, at an atom of the ring it closes (a stated center there that no
   * shape of the drop keeps), or (wedge and hashed) at an atom that was not surely a center before it (`dropMarkCandidates` says
   * which are meant), and never where there is no new bond. `opened`: double bonds without a side until now, whose side can be there only since the bond,
   * or with an end at an end of the new bond (whose side the drawing may no longer show), stated as unknown, and nothing else. The flat drawing's own join also drops a stated hydrogen count at the two ends.
   */
  dropped?: {
    full?: readonly string[]; marksGone?: readonly string[]; marksTurned?: readonly string[]; opened?: readonly string[];
    /**
     * Ends of a new bond whose hydrogens the flat drawing's own valence rules raise (a sulfur's third bond, a phosphorus's
     * fourth; no other element's does): the count each has after the bond, which must be the drawing's own, more than the
     * old one less the hydrogen that gave way.
     */
    raised?: readonly { id: string; hydrogens: number }[];
  };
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
    if (DERIVED.has(key) || same(before[key as keyof MoleculeObject], after[key as keyof MoleculeObject])) continue;
    // The flat drawing's delete prunes the ring styles of the rings it broke (`moleculeWithPrunedRingStyles`), and nothing else of the style.
    if (key === "style" && declared.erased && prunedRingStyles(before.style, after.style)) continue;
    return `the molecule's ${key} changed`;
  }
  const erased = declared.erased;
  const moving = new Set(declared.movedPiece?.atoms ?? []);
  const hintCleared = erased ? atomsWithHintsCleared(before, after, erased.bonds, erased.atoms) : new Set<string>();
  for (const atom of before.atoms) {
    const now = afterAtoms.get(atom.id);
    if (!now) {
      if (!erased?.atoms.includes(atom.id)) return `${atom.element} ${atom.id} is gone`;
      continue;
    }
    const element = declared.changedElement;
    // What the flat drawing's own edit ends at an atom by itself: a stated hydrogen count at an end of a new bond, or (an
    // erase) at an atom that lost a bond or whose aromatic ring was cut (`clearChangedAtomHydrogenHints`).
    const hinted = atom.hydrogenCount !== undefined && now.hydrogenCount === undefined &&
      (declared.addedBonds.some(ends => ends.includes(atom.id)) || (erased !== undefined && hintCleared.has(atom.id)));
    const was = hinted ? withoutHint(atom) : atom;
    const placed = moving.has(atom.id) && same({ ...was, x: 0, y: 0 }, { ...now, x: 0, y: 0 });
    const problem = element?.id === atom.id ? elementChange(atom, now, element.element, element.charge) : same(was, now) || placed ? undefined : "";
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
  const dropped = declared.dropped;
  const { marksGone = [], opened: nowOpen = [] } = erased ?? changed ?? declared.changedElement ?? dropped ?? {};
  const marksTurned = dropped?.marksTurned ?? [];
  // A drop may also state as unknown a side the drawing stated at an end of its new bond: drawn where it is, the new bond
  // can leave the drawing unable to show the side the model keeps.
  const newEnds = new Set(dropped ? declared.addedBonds.flat() : []);
  const reach = new Set([...newEnds, ...(newEnds.size === 2 ? ringAtoms(before, [...newEnds] as [string, string]) : [])]);
  const atNewEnd = (bond: MoleculeBond) => newEnds.has(bond.fromAtomId) || newEnds.has(bond.toAtomId);
  for (const bond of before.bonds) {
    const now = afterBonds.get(bond.id);
    if (!now && erased?.bonds.includes(bond.id)) continue;
    const problem = bond === old ? orderChange(bond, now, changed!)
      : erased?.marked?.includes(bond.id) ? erasedMarkAdded(bond, now)
      : erased?.staleSides?.includes(bond.id) ? same({ ...bond, stereo: undefined }, now) ? undefined : "more than its stale side changed"
      : marksGone.includes(bond.id) ? erased ? erasedMarkGone(bond, now) : dropped ? droppedMarkReach(bond, reach, newEnds, before) ?? erasedMarkGone(bond, now) : markGone(bond, now, ends, before)
      : marksTurned.includes(bond.id) ? droppedMarkReach(bond, reach, newEnds, before) ?? markTurned(bond, now)
      : nowOpen.includes(bond.id) ? erased ? erasedOpened(bond, now, before, erased.bonds) : dropped && atNewEnd(bond) ? openedOnly(bond, now) : opened(bond, now, old, before, after)
      : same(bond, now) ? undefined : "";
    if (problem !== undefined) return `the bond ${bond.id} changed${problem && `: ${problem}`}`;
  }
  if (erased?.bonds.some(id => !before.bonds.some(bond => bond.id === id) || afterBonds.has(id))) return "a bond said to be erased was not, or is still there";
  if (erased?.unstated?.some(id => !ownMark(before, id, ["wedge", "hashed"]) || !afterAtoms.has(id) || ownMark(after, id))) {
    return "an atom said to be unstated was not a stated center, is gone, or has a mark of its own";
  }
  if ([...marksGone, ...marksTurned, ...nowOpen].some(id => id === old?.id || !before.bonds.some(bond => bond.id === id))) {
    return "a mark or side said to go is not on another bond";
  }
  if (marksTurned.some(id => marksGone.includes(id))) return "a mark is said both to go and to turn over";
  const full = dropped?.full ?? [];
  if (full.some(id => !declared.addedBonds.some(ends => ends.includes(id)))) return "an end said to give no hydrogen is no end of a new bond";
  const raised = new Map((dropped?.raised ?? []).map(({ id, hydrogens }) => [id, hydrogens]));
  if ([...raised.keys()].some(id => !declared.addedBonds.some(ends => ends.includes(id)))) return "an atom said to have more hydrogens is no end of a new bond";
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
    const lost = metal || full.includes(atom.id) ? 0
      : (declared.addedDative ? 0 : declared.addedBonds.flat().filter(id => id === atom.id).length) + (ends.includes(atom.id) ? gained : 0);
    // An end that gives none has none to give.
    // A raised end has the count the drawing gives it, which is more than the one it would have had.
    const raise = raised.get(atom.id);
    const wrong = touched ? count === undefined : was[i] === undefined || (full.includes(atom.id) && was[i] !== 0) ||
      (raise !== undefined ? count !== raise || raise <= was[i]! - lost
        : atom.id === declared.changedElement?.id ? count === undefined : count !== was[i]! - lost);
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

/**
 * Why `now` is not `old`, a double bond that stays, with its side stated as unknown and nothing else, or undefined: what an
 * erase may do to any double bond that stays, also one whose side the drawing stated until now.
 */
function openedOnly(old: MoleculeBond, now: MoleculeBond | undefined): string | undefined {
  return old.order === "double" && same({ ...old, stereo: "either" }, now) ? undefined : "more than its side stated as unknown";
}

/**
 * The atoms on the shortest paths between the two `ends` of a new bond in `before`: the ring it closes, ends included; only the
 * ends where they are in two pieces.
 */
function ringAtoms(before: MoleculeObject, ends: readonly [string, string]): Set<string> {
  const next = new Map<string, string[]>();
  for (const bond of chemicalBonds(before.bonds)) {
    next.set(bond.fromAtomId, [...next.get(bond.fromAtomId) ?? [], bond.toAtomId]);
    next.set(bond.toAtomId, [...next.get(bond.toAtomId) ?? [], bond.fromAtomId]);
  }
  const away = (from: string) => {
    const steps = new Map([[from, 0]]);
    for (const [atom, distance] of steps) for (const to of next.get(atom) ?? []) if (!steps.has(to)) steps.set(to, distance + 1);
    return steps;
  };
  const [fromA, fromB] = [away(ends[0]), away(ends[1])];
  const between = fromA.get(ends[1]);
  return new Set(between === undefined ? ends : [...fromA].flatMap(([atom, distance]) => fromB.get(atom) === between - distance ? [atom] : []));
}

/**
 * Why a drop's bond may not change the mark `old`, or undefined: its narrow end is an end of the new bond or an atom of the ring it
 * closes (`reach`: a stated center there that no shape of the drop keeps), or (a wedge or hashed bond) an atom that was not
 * surely a center before; a center that was keeps what its mark says. With no new bond (`newEnds`) nothing is reached.
 */
function droppedMarkReach(old: MoleculeBond, reach: ReadonlySet<string>, newEnds: ReadonlySet<string>, before: MoleculeObject): string | undefined {
  if (reach.has(old.fromAtomId)) return undefined;
  const style = old.display?.bondStyle ?? "";
  return newEnds.size && style !== "wavy" && MARKS.includes(style) && !surelyCenter(before, old.fromAtomId) ? undefined
    : "its mark is not at an end of the new bond or on its ring, nor a wedge or hashed bond that may have stated nothing before";
}

/**
 * Why `now` is not `old`, a double bond that stays, with its side stated as unknown and nothing else, or undefined: what an
 * erase may do to a bond whose side was not stated, anywhere; one whose side was stated, only where an end lost a neighbor
 * (`erasedBonds` are the bonds the erase took).
 */
function erasedOpened(old: MoleculeBond, now: MoleculeBond | undefined, before: MoleculeObject, erasedBonds: readonly string[]): string | undefined {
  const lost = new Set(before.bonds.filter(bond => erasedBonds.includes(bond.id)).flatMap(bond => [bond.fromAtomId, bond.toAtomId]));
  if (hasStatedSide(before, old.id) && ![old.fromAtomId, old.toAtomId].some(id => lost.has(id))) return "its stated side was opened where no end lost a neighbor";
  return openedOnly(old, now);
}

/** Why `now` is not `old`, a wedge or hashed bond, turned over (the one for the other) and nothing else, or undefined. */
function markTurned(old: MoleculeBond, now: MoleculeBond | undefined): string | undefined {
  const style = old.display?.bondStyle;
  if (style !== "wedge" && style !== "hashed") return "it had no wedge or hashed mark to turn over";
  return same({ ...old, display: { ...old.display, bondStyle: style === "wedge" ? "hashed" : "wedge" } }, now) ? undefined : "more than its mark turned over";
}

const withoutHint = (atom: MoleculeAtom): MoleculeAtom => {
  const { hydrogenCount: _count, ...rest } = atom;
  return rest;
};

/**
 * The atoms whose stated hydrogen count the flat drawing's delete may drop (`clearChangedAtomHydrogenHints`): those that
 * lost a bond, and those left with an aromatic bond that is in no ring any more.
 */
function atomsWithHintsCleared(before: MoleculeObject, after: MoleculeObject, bonds: readonly string[], atoms: readonly string[]): Set<string> {
  const gone = new Set(atoms);
  const cleared = new Set(before.bonds.flatMap(bond => bonds.includes(bond.id) || gone.has(bond.fromAtomId) || gone.has(bond.toAtomId)
    ? [bond.fromAtomId, bond.toAtomId] : []));
  const aromatic = after.bonds.filter(bond => bond.order === "aromatic");
  // A bond is in a ring when its ends are still joined without it.
  const joinedWithout = (bond: MoleculeBond) => {
    const seen = new Set([bond.fromAtomId]);
    const queue = [bond.fromAtomId];
    for (let k = 0; k < queue.length; k++) {
      for (const each of chemicalBonds(after.bonds)) {
        if (each === bond || (each.fromAtomId !== queue[k] && each.toAtomId !== queue[k])) continue;
        const next = each.fromAtomId === queue[k] ? each.toAtomId : each.fromAtomId;
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    return seen.has(bond.toAtomId);
  };
  const inRing = new Set(aromatic.filter(joinedWithout).flatMap(bond => [bond.fromAtomId, bond.toAtomId]));
  for (const bond of aromatic) for (const id of [bond.fromAtomId, bond.toAtomId]) if (!inRing.has(id)) cleared.add(id);
  return cleared;
}

/** Whether `after` is `before` with some of its ring styles gone and nothing else. */
function prunedRingStyles(before: MoleculeObject["style"], after: MoleculeObject["style"]): boolean {
  const { ringStyles: was, ...rest } = before as Record<string, unknown>;
  const { ringStyles: is, ...restNow } = after as Record<string, unknown>;
  if (!same(rest, restNow) || !was || typeof was !== "object") return false;
  const kept = (is ?? {}) as Record<string, unknown>;
  return Object.entries(kept).every(([key, value]) => same((was as Record<string, unknown>)[key], value));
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

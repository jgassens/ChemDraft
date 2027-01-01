// Who owns a charge or radical sign. One rule, with no distance in it: a sign counts toward an atom only when it
// is recorded `atomAssociation: "explicit"` with an atom anchor naming a live atom of an eligible molecule, at any
// distance. Every other sign (unresolved, an explicit point, an explicit anchor on an atom that is gone, a bond or
// object anchor, or a sign with no recorded association) counts toward no atom. A sign gets its owner once, when a
// document comes in (`applySignOpeningDecisions`), or by a chemist's action that records one (the charge and
// radical tools, a drop onto an atom); never by where it happens to stand.
import { adoptDerivedDocument, type ChemDraftDocument, type DocumentPage, type ElectronMarkObject,
  type MoleculeObject, type MoleculeBond } from "@chemdraft/chem-core";
import { electronMarkAssociationRadiusPx, electronMarksKeptOffLetters } from "@chemdraft/layout-engine";
import { type PagePoint } from "./shared";

/**
 * The association radius at the default style (25.3 px at the 22 px bond). It only sizes what a placing or dropping
 * gesture reaches and what the opening rule considers; ownership is never decided by it after that. The radius and its
 * per-molecule form live once, in layout-engine (`electronMarkAssociationRadiusPx`).
 */
export const nativeChargeAssociationRadiusPx = electronMarkAssociationRadiusPx();
/** Stacking the charge tool tops out here — beyond ±9 is a typo, not chemistry. */
export const nativeChargeMarkMaxMagnitude = 9;
export const nativeElectronMarkAtomKey = (moleculeId: string, atomId: string) => JSON.stringify([moleculeId, atomId]);

export interface NativeElectronMarkAssignments {
  anchorByMarkId: Map<string, { objectId: string; atomId: string } | undefined>;
  assignedChargeByAtomKey: Map<string, number>;
  assignedRadicalsByAtomKey: Map<string, number>;
}

export interface NativeElectronMarkAssignmentOptions {
  /** Per-call assignment-query override only: these marks count toward no atom in this query. */
  floatingElectronMarkIds?: ReadonlySet<string>;
}

/** The contribution the counting code credits, or undefined for a mark it ignores. */
export function countedElectronMarkContribution(mark: ElectronMarkObject): { charge: number; radicals: number } | undefined {
  if (mark.markKind === "charge") {
    const charge = nativeChargeValue(mark.charge);
    return charge === undefined ? undefined : { charge, radicals: mark.radical === true ? 1 : 0 };
  }
  if (mark.markKind === "radical-dot") return { charge: 0, radicals: 1 };
  if (mark.markKind === "lone-pair") return { charge: 0, radicals: 0 };
  return undefined;
}

/** The atom fields contributed by each mark kind; display-only marks contribute nothing. */
export function electronMarkAtomContribution(mark: ElectronMarkObject): { charge: number; radicals: number } {
  if (mark.markKind === "charge") {
    return { charge: nativeChargeValue(mark.charge) ?? 0, radicals: mark.radical === true ? 1 : 0 };
  }
  return { charge: 0, radicals: mark.markKind === "radical-dot" ? 1 : 0 };
}

/** The atom an explicit mark names; the opening rule still has to find that atom live and eligible. */
export function recordedElectronMarkAnchor(mark: ElectronMarkObject): { objectId: string; atomId: string } | undefined {
  const { anchor } = mark;
  return mark.atomAssociation === "explicit" && anchor.kind === "atom" && anchor.objectId && anchor.atomId
    ? { objectId: anchor.objectId, atomId: anchor.atomId }
    : undefined;
}

function anchoredAtom(mark: ElectronMarkObject): { objectId: string; atomId: string } | undefined {
  const { anchor } = mark;
  return anchor.kind === "atom" && anchor.objectId && anchor.atomId ? { objectId: anchor.objectId, atomId: anchor.atomId } : undefined;
}

/**
 * Whether a mark still waits for its one ownership decision: it carries chemistry (a nonzero counted contribution) and
 * is none of the three final records, an explicit anchor on a live atom (`liveAtom`), an explicit point, or an
 * unresolved sign. Opening settles such a mark; a commit that still meets one records it unresolved
 * (`reconcileNativeChargeMarks`), never giving it an owner by distance.
 */
export function electronMarkAwaitsDecision(
  mark: ElectronMarkObject,
  liveAtom: (objectId: string, atomId: string) => boolean
): boolean {
  const contribution = countedElectronMarkContribution(mark);
  if (!contribution || (contribution.charge === 0 && contribution.radicals === 0)) return false;
  if (mark.atomAssociation === "unresolved") return false;
  if (mark.atomAssociation === "explicit" && mark.anchor.kind === "point") return false;
  const recorded = recordedElectronMarkAnchor(mark);
  return !(recorded && liveAtom(recorded.objectId, recorded.atomId));
}

/**
 * The live atoms of `page` that can own a mark: atoms of eligible molecule graphs, keyed by `nativeElectronMarkAtomKey`.
 * A molecule id that occurs twice on the page, or an atom id twice in its molecule, names nothing live, as in the
 * opening rule (`planSignOpening`), so the answer never depends on which copy comes first.
 */
export function electronMarkOwnerAtomKeys(page: DocumentPage): Set<string> {
  const moleculeCount = new Map<string, number>();
  for (const object of page.objects) moleculeCount.set(object.id, (moleculeCount.get(object.id) ?? 0) + 1);
  const keys = new Set<string>();
  for (const object of page.objects) {
    if (object.type !== "molecule" || moleculeCount.get(object.id) !== 1 || !isEditableNativeMoleculeGraph(object)) continue;
    const atomCount = new Map<string, number>();
    for (const atom of object.atoms) atomCount.set(atom.id, (atomCount.get(atom.id) ?? 0) + 1);
    for (const atom of object.atoms) {
      if (atomCount.get(atom.id) === 1) keys.add(nativeElectronMarkAtomKey(object.id, atom.id));
    }
  }
  return keys;
}

/**
 * Each mark's owner on `page` and what every owner atom receives. A mark counts toward an atom only when it is
 * `atomAssociation: "explicit"` with an atom anchor whose molecule and atom are live and eligible, at any distance;
 * every other mark is recorded with no owner. No distance is read.
 */
export function nativeElectronMarkAssignments(
  page: DocumentPage, options: NativeElectronMarkAssignmentOptions = {}
): NativeElectronMarkAssignments {
  const assignedChargeByAtomKey = new Map<string, number>();
  const assignedRadicalsByAtomKey = new Map<string, number>();
  const anchorByMarkId = new Map<string, { objectId: string; atomId: string } | undefined>();
  const electronMarks = page.objects.filter((object): object is ElectronMarkObject =>
    object.type === "electron-mark" && countedElectronMarkContribution(object) !== undefined);
  if (electronMarks.length === 0) return { anchorByMarkId, assignedChargeByAtomKey, assignedRadicalsByAtomKey };

  const live = electronMarkOwnerAtomKeys(page);
  const floating = options.floatingElectronMarkIds;
  for (const mark of electronMarks) {
    // The first mark of an id decides for that id, as the app's object index resolves an id.
    if (anchorByMarkId.has(mark.id)) continue;
    // A lone pair carries no chemistry, so its atom anchor is its owner whatever its recorded association (it follows,
    // and goes with, that atom); for a charge or radical sign only the explicit record counts.
    const recorded = floating?.has(mark.id) ? undefined
      : mark.markKind === "lone-pair" && mark.atomAssociation !== "unresolved" ? anchoredAtom(mark)
        : recordedElectronMarkAnchor(mark);
    const key = recorded && nativeElectronMarkAtomKey(recorded.objectId, recorded.atomId);
    if (!recorded || !key || !live.has(key)) {
      anchorByMarkId.set(mark.id, undefined);
      continue;
    }
    const contribution = electronMarkAtomContribution(mark);
    assignedChargeByAtomKey.set(key, (assignedChargeByAtomKey.get(key) ?? 0) + contribution.charge);
    assignedRadicalsByAtomKey.set(key, (assignedRadicalsByAtomKey.get(key) ?? 0) + contribution.radicals);
    anchorByMarkId.set(mark.id, { objectId: recorded.objectId, atomId: recorded.atomId });
  }
  return { anchorByMarkId, assignedChargeByAtomKey, assignedRadicalsByAtomKey };
}

/**
 * The positive and the negative charge of each atom's owned signs apart (magnitudes), read from the owners
 * `nativeElectronMarkAssignments` recorded for `page`; an atom with no charge sign has no entry. The edits that judge
 * signs against the saved share on their own (`countedChargeChange`) need them apart.
 */
export function ownedChargeSplitByAtomKey(
  page: DocumentPage, anchorByMarkId: NativeElectronMarkAssignments["anchorByMarkId"]
): Map<string, { positive: number; negative: number }> {
  const split = new Map<string, { positive: number; negative: number }>();
  const seen = new Set<string>();
  for (const object of page.objects) {
    if (object.type !== "electron-mark" || seen.has(object.id)) continue;
    const owner = anchorByMarkId.get(object.id);
    if (!owner) continue;
    seen.add(object.id);
    const { charge } = electronMarkAtomContribution(object);
    if (charge === 0) continue;
    const key = nativeElectronMarkAtomKey(owner.objectId, owner.atomId);
    const entry = split.get(key) ?? { positive: 0, negative: 0 };
    if (charge > 0) entry.positive += charge; else entry.negative -= charge;
    split.set(key, entry);
  }
  return split;
}

/**
 * What an edit to an atom's owned signs does to its charge, given the share it saved. A sign beyond that share
 * (opposite to it, or more than it, or any sign on an atom that saved none) was never counted in the atom's charge
 * (opening kept the saved charge and only recorded the excess), so taking such a sign away gives no charge back; a
 * sign the atom did count, taken away, does. A sign added counts in full. Positive and negative signs are judged apart.
 */
export function countedChargeChange(
  was: { positive: number; negative: number }, now: { positive: number; negative: number }, saved: number
): number {
  const beyond = (total: number, counted: number) => Math.max(0, total - Math.max(0, counted));
  const uncountedPositive = saved > 0 ? beyond(was.positive, saved) : was.positive;
  const uncountedNegative = saved < 0 ? beyond(was.negative, -saved) : was.negative;
  const countedLostPositive = Math.max(0, Math.max(0, was.positive - now.positive) - uncountedPositive);
  const countedLostNegative = Math.max(0, Math.max(0, was.negative - now.negative) - uncountedNegative);
  return (Math.max(0, now.positive - was.positive) - countedLostPositive) -
    (Math.max(0, now.negative - was.negative) - countedLostNegative);
}

/** `countedChargeChange` for unpaired electrons: dots beyond the saved count were never counted. */
export function countedRadicalChange(was: number, now: number, saved: number): number {
  const uncounted = Math.max(0, was - Math.max(0, saved));
  return Math.max(0, now - was) - Math.max(0, Math.max(0, was - now) - uncounted);
}

/** The commit rule. It is the same rule as `nativeElectronMarkAssignments` (explicit owners only); the name stays for
 * its many readers. Returns a fresh result; the page is not changed. */
export function committedElectronMarkAssignments(
  page: DocumentPage, options: NativeElectronMarkAssignmentOptions = {}
): NativeElectronMarkAssignments {
  return nativeElectronMarkAssignments(page, options);
}

/** The commit owner of one mark of `page`, or `undefined` when it has none or is not a member of
 * `page` (by identity: a copy, or a mark of another page reusing the id, has no owner here).
 * Computes the whole page's batch on every call and keeps nothing; a caller asking about several
 * marks of one page should call `committedElectronMarkAssignments` once instead. Two members of one
 * page that share a mark id both get the batch's one entry for that id. */
export function electronMarkOwner(
  page: DocumentPage, mark: ElectronMarkObject
): { objectId: string; atomId: string } | undefined {
  if (!page.objects.includes(mark)) return undefined;
  return committedElectronMarkAssignments(page).anchorByMarkId.get(mark.id);
}

/** Compare owners (`nativeElectronMarkAssignments`): each mark whose owner differs between the pages. */
export function changedElectronMarkAssignments(before: DocumentPage, after: DocumentPage) {
  const isMark = (object: DocumentPage["objects"][number]) => object.type === "electron-mark";
  if (!before.objects.some(isMark) && !after.objects.some(isMark)) return [];
  const previous = nativeElectronMarkAssignments(before).anchorByMarkId;
  const next = nativeElectronMarkAssignments(after).anchorByMarkId;
  return [...new Set([...previous.keys(), ...next.keys()])].flatMap(markId => {
    const from = previous.get(markId), to = next.get(markId);
    return from?.objectId === to?.objectId && from?.atomId === to?.atomId ? [] : [{ markId, from, to }];
  });
}

/** `changedElectronMarkAssignments` by the commit rule: each mark whose commit owner differs between the pages. */
export function changedElectronMarkOwners(before: DocumentPage, after: DocumentPage) {
  const isMark = (object: DocumentPage["objects"][number]) => object.type === "electron-mark";
  if (!before.objects.some(isMark) && !after.objects.some(isMark)) return [];
  const previous = committedElectronMarkAssignments(before).anchorByMarkId;
  const next = committedElectronMarkAssignments(after).anchorByMarkId;
  return [...new Set([...previous.keys(), ...next.keys()])].flatMap(markId => {
    const from = previous.get(markId), to = next.get(markId);
    return from?.objectId === to?.objectId && from?.atomId === to?.atomId ? [] : [{ markId, from, to }];
  });
}

/**
 * A document as it is read, with every mark whose drawn ink overlaps its own atom's label (a plain + or −: its strokes) slid
 * around that atom to the nearest free spot of the circle it stands on, else of the first of the circles 1 px wider each time
 * (as far out as a charge may stand, or its own distance where that is farther) that has one, where that label has its
 * hydrogens where layout-engine's side rule put them (`electronMarksKeptOffLetters`, a group with no `before`). An older
 * drawing, or one from another program, had its label centered on the atom, and its mark stands where the H now is. The owner
 * is the commit rule's (`committedElectronMarkAssignments`, explicit owners only, so a mark with no owner never moves), and a
 * mark whose owner the new place would change stays, an obstacle to the others, which are placed again without it. A page is read again on its own result until no mark moves, so
 * the saved result, read again, moves nothing. Positions only (and a lone pair's rotation): anchor, charge, radicals and label
 * text are as stored. `only` limits it to the marks of those ids (the objects of a paste). The same document comes back when no
 * mark moves, and when the step fails on an odd file: a sign on a letter is no reason to refuse a drawing.
 */
export function withElectronMarksOffMovedHydrogens(document: ChemDraftDocument, only?: ReadonlySet<string>): ChemDraftDocument {
  try {
    const pages = document.pages.map(page => pageWithElectronMarksOffMovedHydrogens(page, only));
    return pages.some((page, index) => page !== document.pages[index]) ? adoptDerivedDocument(document, { ...document, pages }) : document;
  } catch {
    return document;
  }
}

/** How many times a page is read again from its own result, at most (`pageWithElectronMarksOffMovedHydrogens`). */
const ELECTRON_MARKS_READ_MAX_PASSES = 8;

/**
 * `slideElectronMarksOffMovedHydrogens` again on its own result until no mark moves: a mark taken out in one pass may find a
 * spot once the others have moved, and the file saved from this result, read again, must move nothing.
 */
function pageWithElectronMarksOffMovedHydrogens(page: DocumentPage, only?: ReadonlySet<string>): DocumentPage {
  let read = page;
  for (let pass = 0; pass < ELECTRON_MARKS_READ_MAX_PASSES; pass++) {
    const next = slideElectronMarksOffMovedHydrogens(read, only);
    if (next === read) break;
    read = next;
  }
  return read;
}

function slideElectronMarksOffMovedHydrogens(page: DocumentPage, only?: ReadonlySet<string>): DocumentPage {
  const marks = page.objects.filter((object): object is ElectronMarkObject =>
    object.type === "electron-mark" && (!only || only.has(object.id)));
  if (!marks.length) return page;
  const owners = committedElectronMarkAssignments(page).anchorByMarkId;
  const molecules = new Map(page.objects.flatMap(object => object.type === "molecule" ? [[object.id, object] as const] : []));
  const groups = new Map<string, { after: MoleculeObject; atomId: string; marks: ElectronMarkObject[] }>();
  for (const mark of marks) {
    const owner = owners.get(mark.id), after = owner && molecules.get(owner.objectId);
    if (!owner || !after) continue;
    const key = nativeElectronMarkAtomKey(owner.objectId, owner.atomId);
    const group = groups.get(key);
    if (group) group.marks.push(mark);
    else groups.set(key, { after, atomId: owner.atomId, marks: [mark] });
  }
  // Owners are recorded, so a new place cannot change one; the check stays as a guard: a mark that would change its atom
  // stays where it was, an obstacle to the rest, and the rest are placed again without it, until none is left to take out.
  const taken = new Set<string>();
  for (;;) {
    const placements = electronMarksKeptOffLetters({ groups: [...groups.values()].map(group => ({ ...group, marks: group.marks.filter(mark => !taken.has(mark.id)) })),
      objects: page.objects, pageWidth: page.width, pageHeight: page.height, maxCorrected: Infinity });
    if (!placements.size) return page;
    const placed = { ...page, objects: page.objects.map(object => object.type === "electron-mark" && placements.has(object.id) ? { ...object, ...placements.get(object.id) } : object) };
    const changed = changedElectronMarkOwners(page, placed).filter(({ markId }) => placements.has(markId));
    if (!changed.length) return placed;
    for (const { markId } of changed) taken.add(markId);
  }
}

export function isEditableNativeMoleculeGraph(molecule: MoleculeObject): boolean {
  const atomIds = new Set(molecule.atoms.map((atom) => atom.id));
  const supportedBondOrders = new Set<MoleculeBond["order"]>(["single", "double", "triple", "aromatic", "unknown", "hydrogen"]);

  return (
    molecule.atoms.length >= 1 &&
    molecule.atoms.every((atom) =>
      atom.id.trim().length > 0 &&
      atom.element.trim().length > 0 &&
      Number.isFinite(atom.x) &&
      Number.isFinite(atom.y)
    ) &&
    molecule.bonds.every((bond) =>
      bond.id.trim().length > 0 &&
      bond.fromAtomId !== bond.toAtomId &&
      atomIds.has(bond.fromAtomId) &&
      atomIds.has(bond.toAtomId) &&
      supportedBondOrders.has(bond.order)
    )
  );
}

export function nativeChargeMarkCenter(mark: ElectronMarkObject): PagePoint {
  return {
    x: mark.x + mark.width / 2,
    y: mark.y + mark.height / 2
  };
}

/** A drawable mark charge: any nonzero integer up to |9| — 2+ zincs, 3- phosphates. */
export function nativeChargeValue(charge: number | undefined): number | undefined {
  return typeof charge === "number" && Number.isInteger(charge) && charge !== 0 && Math.abs(charge) <= nativeChargeMarkMaxMagnitude
    ? charge
    : undefined;
}

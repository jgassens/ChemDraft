// The one place an edit of owned signs changes an atom's chemistry (1.2.7 sign rule). A sign counts toward an atom only
// when it is explicit on that live atom (`nativeElectronMarkAssignments`); the atom keeps a saved share (`markCharge`,
// `markRadicals`, and `markShareUncovered` for a share no sign covers). Commit normalization never recomputes a share
// from signs. An operation that means to change which atom a sign belongs to, or to add or remove a counted sign (the
// charge and radical tools, deleting a sign, a pointer drop onto, off or between atoms, a plugin or assistant sign edit
// on an atom already drawn), passes the document it started from and the document with its signs edited to
// `applyOwnedSignEdit`, which moves each affected atom's share once, from the starting document. The commit step checks
// every commit with `ownedSignEditRefusals`, so an edit site that changes owners without it fails loudly.
import {
  adoptDerivedDocument,
  type ChemDraftDocument,
  type DocumentPage,
  type MoleculeAtom,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  countedChargeChange,
  countedRadicalChange,
  electronMarkOwnerAtomKeys,
  isEditableNativeMoleculeGraph,
  nativeElectronMarkAssignments,
  nativeElectronMarkAtomKey,
  ownedChargeSplitByAtomKey
} from "./electronMarks";
import { refreshNativeSingleBondGraph } from "./loneHydrogenCache";
import { signOpeningLabelCoveredCharge } from "./signOpeningRule";

/** What an atom's explicit signs hold: positive and negative charge apart (magnitudes), and unpaired electrons. */
interface OwnedSigns { positive: number; negative: number; radicals: number }

const NO_SIGNS: OwnedSigns = { positive: 0, negative: 0, radicals: 0 };

interface LiveAtom { molecule: MoleculeObject; atom: MoleculeAtom; index: number }

/** The explicit signs of every owning atom of `page`, by `nativeElectronMarkAtomKey`. */
function ownedSignsByAtomKey(page: DocumentPage): Map<string, OwnedSigns> {
  const { anchorByMarkId, assignedRadicalsByAtomKey } = nativeElectronMarkAssignments(page);
  const charge = ownedChargeSplitByAtomKey(page, anchorByMarkId);
  const owned = new Map<string, OwnedSigns>();
  for (const key of new Set([...charge.keys(), ...assignedRadicalsByAtomKey.keys()])) {
    const split = charge.get(key) ?? { positive: 0, negative: 0 };
    owned.set(key, { ...split, radicals: assignedRadicalsByAtomKey.get(key) ?? 0 });
  }
  return owned;
}

/** The live atoms of `page` (eligible molecules, ids that occur once), by key. */
function liveAtomsByKey(page: DocumentPage): Map<string, LiveAtom> {
  const live = electronMarkOwnerAtomKeys(page);
  const atoms = new Map<string, LiveAtom>();
  for (const object of page.objects) {
    if (object.type !== "molecule" || !isEditableNativeMoleculeGraph(object)) continue;
    object.atoms.forEach((atom, index) => {
      const key = nativeElectronMarkAtomKey(object.id, atom.id);
      if (live.has(key)) atoms.set(key, { molecule: object, atom, index });
    });
  }
  return atoms;
}

const sameSigns = (left: OwnedSigns, right: OwnedSigns) =>
  left.positive === right.positive && left.negative === right.negative && left.radicals === right.radicals;

/** The part of a charge share no owned sign stands for and the label letters do not show. */
function uncoveredCharge(atom: MoleculeAtom, share: number, ownedNet: number): number {
  const open = share - ownedNet;
  return open - signOpeningLabelCoveredCharge(atom, open);
}

/**
 * What an atom is sent with, per component: its charge is `markCharge` when given, else its `formalCharge` less the charge its
 * label letters show (the part only a sign could stand for); its unpaired electrons are `markRadicals`. A plugin or assistant
 * write decides with it what an inserted atom's signs add (`withSameWriteSignsCounted`), one rule for the atoms a write
 * inserts and the atoms it edits.
 */
export function sentShare(atom: MoleculeAtom): { charge: number; radicals: number } {
  return {
    charge: atom.markCharge ?? atom.formalCharge - signOpeningLabelCoveredCharge(atom, atom.formalCharge),
    radicals: atom.markRadicals ?? 0
  };
}

/** The part of a change of a share that `set` (what the writer set in the same edit) already stands for: same direction, at most `set`. */
const standsFor = (set: number, change: number) =>
  Math.sign(set) === Math.sign(change) ? Math.sign(change) * Math.min(Math.abs(set), Math.abs(change)) : 0;

/**
 * The atom `edited` becomes when its explicit signs change from `was` to `now`, judged from `start` (the atom as the edit
 * found it, the baseline of every component). What the writer set in the same edit (a saved share that differs from
 * `start`'s) is the sent value of that component: the counted change of its signs (`countedChargeChange`,
 * `countedRadicalChange`) first covers an accepted uncovered share of the same kind, then the writer's own value, and only
 * the rest rises. A component whose signs did not change keeps what the writer set. The atom keeps its own (intrinsic)
 * charge as `edited` has it; every other field is `edited`'s. Applied to its own result it gives the same atom.
 */
function atomAfterSignEdit(start: MoleculeAtom, edited: MoleculeAtom, was: OwnedSigns, now: OwnedSigns): MoleculeAtom {
  const saved = { charge: start.markCharge ?? 0, radicals: start.markRadicals ?? 0 };
  const set = { charge: (edited.markCharge ?? 0) - saved.charge, radicals: (edited.markRadicals ?? 0) - saved.radicals };
  const gained = {
    charge: countedChargeChange(was, now, saved.charge),
    radicals: countedRadicalChange(was.radicals, now.radicals, saved.radicals)
  };
  const flag = { ...start.markShareUncovered };
  if (flag.charge === true && gained.charge !== 0) {
    const open = uncoveredCharge(start, saved.charge, was.positive - was.negative);
    if (Math.sign(open) === Math.sign(gained.charge)) {
      gained.charge -= Math.sign(gained.charge) * Math.min(Math.abs(open), Math.abs(gained.charge));
    }
  }
  if (flag.radicals === true && gained.radicals > 0) {
    const open = saved.radicals - was.radicals;
    if (open > 0) gained.radicals -= Math.min(open, gained.radicals);
  }
  const share = {
    charge: saved.charge + set.charge + gained.charge - standsFor(set.charge, gained.charge),
    radicals: Math.max(0, saved.radicals + set.radicals + gained.radicals - standsFor(set.radicals, gained.radicals))
  };
  const intrinsic = edited.formalCharge - (edited.markCharge ?? 0);
  const { markCharge: _charge, markRadicals: _radicals, markShareUncovered: _flag, ...rest } = edited;
  const next: MoleculeAtom = { ...rest, formalCharge: intrinsic + share.charge };
  // A flag stays only while part of its share is still uncovered; the edit never flags a share it did not find flagged.
  if (flag.charge === true && uncoveredCharge(next, share.charge, now.positive - now.negative) === 0) delete flag.charge;
  if (flag.radicals === true && share.radicals - now.radicals <= 0) delete flag.radicals;
  return {
    ...next,
    ...(share.charge === 0 ? {} : { markCharge: share.charge }),
    ...(share.radicals === 0 ? {} : { markRadicals: share.radicals }),
    ...(flag.charge === true || flag.radicals === true ? { markShareUncovered: flag } : {})
  };
}

/** One atom whose explicit signs differ between the pages, and what the sign rule makes of it. */
interface SignEditedAtom { key: string; moleculeId: string; atomId: string; index: number; element: string; expected: MoleculeAtom }

/** The atoms alive on both pages whose explicit signs the edit changed, each with its atom after the edit. */
function signEditedAtoms(startPage: DocumentPage, editedPage: DocumentPage): SignEditedAtom[] {
  const isMark = (page: DocumentPage) => page.objects.some(object => object.type === "electron-mark");
  if (!isMark(startPage) && !isMark(editedPage)) return [];
  const startOwned = ownedSignsByAtomKey(startPage);
  const editedOwned = ownedSignsByAtomKey(editedPage);
  const keys = [...new Set([...startOwned.keys(), ...editedOwned.keys()])]
    .filter(key => !sameSigns(startOwned.get(key) ?? NO_SIGNS, editedOwned.get(key) ?? NO_SIGNS));
  if (!keys.length) return [];
  const startAtoms = liveAtomsByKey(startPage);
  const editedAtoms = liveAtomsByKey(editedPage);
  return keys.flatMap(key => {
    const before = startAtoms.get(key), after = editedAtoms.get(key);
    if (!before || !after) return [];
    return [{
      key, moleculeId: after.molecule.id, atomId: after.atom.id, index: after.index, element: after.atom.element,
      expected: atomAfterSignEdit(before.atom, after.atom, startOwned.get(key) ?? NO_SIGNS, editedOwned.get(key) ?? NO_SIGNS)
    }];
  });
}

const sameChemistry = (left: MoleculeAtom, right: MoleculeAtom) =>
  left.formalCharge === right.formalCharge && (left.markCharge ?? 0) === (right.markCharge ?? 0) &&
  (left.markRadicals ?? 0) === (right.markRadicals ?? 0) &&
  (left.markShareUncovered?.charge === true) === (right.markShareUncovered?.charge === true) &&
  (left.markShareUncovered?.radicals === true) === (right.markShareUncovered?.radicals === true);

/**
 * `edited` with the chemistry of every atom whose explicit signs differ from `start` moved by the sign rule, once, from
 * `start` (immutable: nothing is read from an earlier pass). Only atoms alive in both documents, on the same page, are
 * changed, and only their molecules are refreshed; an atom the edit brought in or removed is left as `edited` has it.
 * Calling it again on its own result with the same `start` changes nothing.
 */
export function applyOwnedSignEdit(start: ChemDraftDocument, edited: ChemDraftDocument): ChemDraftDocument {
  if (start === edited) return edited;
  const startPages = new Map(start.pages.map(page => [page.id, page] as const));
  let changed = false;
  const pages = edited.pages.map(page => {
    const startPage = startPages.get(page.id);
    if (!startPage) return page;
    const updates = new Map<string, Map<string, MoleculeAtom>>();
    for (const entry of signEditedAtoms(startPage, page)) {
      const molecule = updates.get(entry.moleculeId) ?? new Map<string, MoleculeAtom>();
      molecule.set(entry.atomId, entry.expected);
      updates.set(entry.moleculeId, molecule);
    }
    if (!updates.size) return page;
    let pageChanged = false;
    const objects = page.objects.map(object => {
      const atoms = object.type === "molecule" ? updates.get(object.id) : undefined;
      if (object.type !== "molecule" || !atoms) return object;
      if (object.atoms.every(atom => !atoms.has(atom.id) || sameChemistry(atom, atoms.get(atom.id)!))) return object;
      pageChanged = true;
      return refreshNativeSingleBondGraph(object, object.atoms.map(atom => atoms.get(atom.id) ?? atom), object.bonds);
    });
    if (!pageChanged) return page;
    changed = true;
    return { ...page, objects };
  });
  return changed ? adoptDerivedDocument(edited, { ...edited, pages }) : edited;
}

/** What the commit check (`ownedSignEditRefusals`) may let through besides a sign edit made by `applyOwnedSignEdit`. */
export interface OwnedSignEditCheckOptions {
  /** A chemistry edit the commit declares for this molecule: its atoms may gain, lose or move signs, and their charges may change without one. */
  declared(pageId: string, moleculeId: string): boolean;
  /** Molecules rebuilt with atom ids that do not name the same atoms (a structure-editor save): not compared by id. */
  rebuiltMoleculeIds?: readonly string[];
}

/**
 * The commit's fail-closed check, judged against `before`, the immutable input: an atom alive before and after a commit
 * whose explicit signs changed must be in a molecule the operation declares, and carry exactly the chemistry
 * `applyOwnedSignEdit` gives it; an atom whose signs did not change may change its charge, unpaired electrons or share flags
 * only under a declared chemistry edit. Each message names the atom.
 */
export function ownedSignEditRefusals(
  before: ChemDraftDocument, after: ChemDraftDocument, options: OwnedSignEditCheckOptions
): string[] {
  if (before === after) return [];
  const rebuilt = new Set(options.rebuiltMoleculeIds ?? []);
  const beforePages = new Map(before.pages.map(page => [page.id, page] as const));
  const messages: string[] = [];
  const name = (element: string, index: number) => `${element.trim() || "Atom"}${index + 1}`;
  for (const page of after.pages) {
    const beforePage = beforePages.get(page.id);
    if (!beforePage || beforePage.objects === page.objects) continue;
    const signEdited = new Set<string>();
    const afterAtoms = liveAtomsByKey(page);
    for (const entry of signEditedAtoms(beforePage, page)) {
      signEdited.add(entry.key);
      if (rebuilt.has(entry.moleculeId)) continue;
      const actual = afterAtoms.get(entry.key)?.atom;
      if (actual && !sameChemistry(actual, entry.expected)) {
        messages.push(`${name(entry.element, entry.index)}'s charge or radical signs would change without the matching change to its saved charge and unpaired electrons`);
      } else if (!options.declared(page.id, entry.moleculeId)) {
        messages.push(`${name(entry.element, entry.index)}'s charge or radical signs would be added, removed or moved without a sign edit or a chemistry edit`);
      }
    }
    for (const [key, previous] of liveAtomsByKey(beforePage)) {
      if (signEdited.has(key) || rebuilt.has(previous.molecule.id) || options.declared(page.id, previous.molecule.id)) continue;
      const actual = afterAtoms.get(key);
      if (actual && actual.molecule !== previous.molecule && !sameChemistry(actual.atom, previous.atom)) {
        messages.push(`${name(actual.atom.element, actual.index)}'s charge or unpaired electrons would change without a sign edit or a chemistry edit`);
      }
    }
  }
  return messages;
}

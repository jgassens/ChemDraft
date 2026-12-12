/**
 * History math for a write that lands while a drag is held (owner decisions 3 and 3b, 2026-12-04;
 * `installDocumentHistory` in MainWindow.tsx decides when they apply). Pure: no React. Every history it
 * returns is built by the one recorder, `recordHistoryEntry`, never by hand.
 */
import { checkChangedObjectReferences, type ChemDraftDocument, type DocumentHistory, type DocumentObject, type MoleculeObject } from "@chemdraft/chem-core";
import { missingReferences } from "@chemdraft/plugin-host";
import { refreshNativeSingleBondGraph } from "@chemdraft/document-workflow-core";
import { recordHistoryEntry } from "../documentHistoryBudget";

/**
 * The index in `history.past` of the first Undo entry `history` recorded on top of `previous`, when
 * `history` is such a write: it changed the present, left no Redo, and added entries after (what is
 * left of) the past it was given. A navigation, a whole new history and an install that records
 * nothing give `undefined`.
 */
export function firstEntryRecordedOnTop(previous: DocumentHistory, history: DocumentHistory): number | undefined {
  if (history.future.length > 0 || history.present === previous.present) return undefined;
  const known = new Set(previous.past);
  let first = history.past.length;
  while (first > 0 && !known.has(history.past[first - 1]!)) first -= 1;
  if (first === history.past.length || (first === 0 && previous.past.length > 0)) return undefined;
  return first;
}

/**
 * `previous` with `entries` recorded one after another, each entry's step ending on the next entry, the
 * last one's on `present`. Redo is dropped and the past bounded, as by every recorded write.
 */
export function recordEntriesOnto(
  previous: DocumentHistory,
  entries: readonly ChemDraftDocument[],
  present: ChemDraftDocument
): DocumentHistory {
  let next = previous;
  entries.forEach((entry, index) => {
    next = recordHistoryEntry(next, entry, entries[index + 1] ?? present);
  });
  return next;
}

type Plain = Record<string, unknown>;
type Identified = Plain & { id: string };

function isPlain(value: unknown): value is Plain {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentified(value: unknown): value is Identified {
  return isPlain(value) && typeof value.id === "string";
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  if (isPlain(a) && isPlain(b)) {
    const keys = Object.keys(a).filter(key => a[key] !== undefined);
    const other = Object.keys(b).filter(key => b[key] !== undefined);
    return keys.length === other.length && keys.every(key => sameValue(a[key], b[key]));
  }
  return false;
}

/** Whether two documents hold the same content, field by field (a write that changed nothing). */
export function sameDocumentContent(a: ChemDraftDocument, b: ChemDraftDocument): boolean {
  return sameValue(a, b);
}

/** Arrays merged element by element by id (pages, objects, atoms, bonds): every element is identified. */
function isIdentifiedList(list: unknown): list is Identified[] {
  return Array.isArray(list) && list.every(isIdentified);
}

/** Set when the merge meets a write that edited or re-created an element only the press added. */
type MergeState = { conflict?: string };

/**
 * Three-way: `before` the press, `pressed` its preview, `written` a write built on that preview (or on
 * anything else). What the write left as the preview had it is put back as it was before the press; what
 * the press left alone keeps the write's value; where both changed the same field, the write's value
 * stands. An element the press added to an identified list is dropped when the write carried it over
 * unchanged; a write that changed it, or wrote its own element under the same id, conflicts (`state`).
 * One the press removed comes back unless the write's own list lacks it too.
 */
function withoutPress(before: unknown, pressed: unknown, written: unknown, state: MergeState): unknown {
  if (written === pressed) return before;
  if (before === pressed) return written;
  if (sameValue(written, pressed)) return before;
  if (sameValue(before, pressed)) return written;
  if (isIdentifiedList(before) && isIdentifiedList(pressed) && isIdentifiedList(written) &&
    before.length + pressed.length + written.length > 0) return listWithoutPress(before, pressed, written, state);
  if (isPlain(before) && isPlain(pressed) && isPlain(written)) return recordWithoutPress(before, pressed, written, state);
  return written;
}

function listWithoutPress(before: Identified[], pressed: Identified[], written: Identified[], state: MergeState): Identified[] {
  const beforeById = new Map(before.map(item => [item.id, item]));
  const pressedById = new Map(pressed.map(item => [item.id, item]));
  const writtenIds = new Set(written.map(item => item.id));
  const merged: Identified[] = [];
  for (const item of written) {
    const was = beforeById.get(item.id);
    const preview = pressedById.get(item.id);
    if (!was && preview) {
      if (item !== preview && !sameValue(item, preview)) state.conflict ??= item.id;
      continue;
    }
    merged.push(was && preview ? withoutPress(was, preview, item, state) as Identified : item);
  }
  before.forEach((item, index) => {
    if (!pressedById.has(item.id) && !writtenIds.has(item.id)) merged.splice(Math.min(index, merged.length), 0, item);
  });
  return merged.length === written.length && merged.every((item, index) => item === written[index]) ? written : merged;
}

function recordWithoutPress(before: Plain, pressed: Plain, written: Plain, state: MergeState): Plain {
  const merged: Plain = {};
  let same = true;
  for (const key of new Set([...Object.keys(before), ...Object.keys(pressed), ...Object.keys(written)])) {
    const value = withoutPress(before[key], pressed[key], written[key], state);
    if (value !== written[key]) same = false;
    if (value !== undefined) merged[key] = value;
  }
  return same ? written : merged;
}

/** Each page's objects by id. Object ids are unique on a page, not across pages. */
function objectsByPage(document: ChemDraftDocument): Map<string, Map<string, DocumentObject>> {
  return new Map(document.pages.map(page => [page.id, new Map(page.objects.map(object => [object.id, object]))]));
}

function moleculeOn(pages: ReadonlyMap<string, ReadonlyMap<string, DocumentObject>>, pageId: string, id: string): MoleculeObject | undefined {
  const object = pages.get(pageId)?.get(id);
  return object?.type === "molecule" ? object : undefined;
}

/** A molecule's atom-local references beyond `missingReferences`: a label's recorded bond-side neighbour. */
function missingAtomReferences(molecule: MoleculeObject): string[] {
  const atoms = new Set(molecule.atoms.map(atom => atom.id));
  return molecule.atoms.flatMap(atom => atom.labelBondSide && !atoms.has(atom.labelBondSide.atomId) ? [atom.labelBondSide.atomId] : []);
}

function unresolved(object: DocumentObject, objects: ReadonlyMap<string, DocumentObject>): string[] {
  return [...missingReferences(object, objects), ...(object.type === "molecule" ? missingAtomReferences(object) : [])];
}

/**
 * The first reference in `merged` that uses what only the press added, or `undefined`. On each page, every
 * object the merge left differently from `before` is checked: a live object reference (every field the
 * native schema declares one, compatibility links included) naming an object the press added, and any
 * reference that resolved in the write's own document (`written`) but no longer does once the press's
 * atoms, bonds and objects are gone (a bond to a chain atom, a charge on it, a group child, an arrow,
 * bracket or label attachment).
 */
function pressDependency(before: ChemDraftDocument, pressed: ChemDraftDocument, written: ChemDraftDocument,
  merged: ChemDraftDocument): string | undefined {
  const beforePages = objectsByPage(before);
  const pressedPages = objectsByPage(pressed);
  const writtenPages = objectsByPage(written);
  for (const page of merged.pages) {
    const was = beforePages.get(page.id);
    const added = new Set([...pressedPages.get(page.id)?.keys() ?? []].filter(id => !was?.has(id)));
    const objects = new Map(page.objects.map(object => [object.id, object]));
    const wrote = writtenPages.get(page.id) ?? new Map<string, DocumentObject>();
    for (const object of page.objects) {
      if (was?.get(object.id) === object) continue;
      let found: string | undefined;
      if (added.size) checkChangedObjectReferences(undefined, object, id => { if (added.has(id)) found ??= id; });
      if (found !== undefined) return found;
      const missing = unresolved(object, objects);
      if (!missing.length) continue;
      const own = wrote.get(object.id);
      const already = new Set(own ? unresolved(own, wrote) : []);
      const dangling = missing.find(id => !already.has(id));
      if (dangling !== undefined) return dangling;
    }
  }
  return undefined;
}

/** A write taken past a held press: the document to record, or the refusal (the id at fault). */
export type HeldPressMerge = { document: ChemDraftDocument } | { refused: string };

/**
 * `written`, a document a write built on a held press's preview `pressed` (or on anything else), with only
 * what the press itself added or changed since `before` taken out (owner decision 3b: an unreleased press
 * never becomes chemistry, and a write that lands is never undone). Everything the write did stays, on the
 * molecule the press grew too. A molecule whose graph ends up as neither the write's nor the press-free one
 * has its stored structure and chemistry derived again from that graph; the selection keeps only what is
 * left. A write is atomic: when it edits or re-creates (by id) anything the press added, or anything it
 * keeps refers to something the press added, it is refused whole (`refused`), never pruned to fit.
 * The caller admits and normalizes the document as a commit.
 */
export function withoutPressChanges(before: ChemDraftDocument, pressed: ChemDraftDocument, written: ChemDraftDocument): HeldPressMerge {
  const state: MergeState = {};
  let merged = withoutPress(before, pressed, written, state) as ChemDraftDocument;
  if (state.conflict !== undefined) return { refused: state.conflict };
  if (merged === before || merged === written) return { document: merged };
  const dependency = pressDependency(before, pressed, written, merged);
  if (dependency !== undefined) return { refused: dependency };
  const beforePages = objectsByPage(before);
  const writtenPages = objectsByPage(written);
  let pagesChanged = false;
  const pages = merged.pages.map(page => {
    let changed = false;
    const objects = page.objects.map((object): DocumentObject => {
      if (object.type !== "molecule") return object;
      const was = moleculeOn(beforePages, page.id, object.id);
      const wrote = moleculeOn(writtenPages, page.id, object.id);
      if (!was || !wrote || object === was || object === wrote) return object;
      if (object.atoms === wrote.atoms && object.bonds === wrote.bonds) return object;
      changed = true;
      if (sameValue(object.atoms, was.atoms) && sameValue(object.bonds, was.bonds)) {
        const { structure, structureFormat, chemistry } = was;
        const restored: MoleculeObject = { ...object, structure, structureFormat, atoms: was.atoms, bonds: was.bonds };
        if (chemistry === undefined) delete restored.chemistry; else restored.chemistry = chemistry;
        return restored;
      }
      return refreshNativeSingleBondGraph({ ...object, atoms: was.atoms, bonds: was.bonds }, object.atoms, object.bonds);
    });
    if (!changed) return page;
    pagesChanged = true;
    return { ...page, objects };
  });
  if (pagesChanged) merged = { ...merged, pages };
  // The selection is not a reference the write depends on: what the press selected (its own new object)
  // is simply no longer there to select.
  const left = new Set(merged.pages.flatMap(page => page.objects).map(object => object.id));
  const selected = merged.selection.objectIds.filter(id => left.has(id));
  if (selected.length !== merged.selection.objectIds.length) merged = { ...merged, selection: { ...merged.selection, objectIds: selected } };
  return { document: merged };
}

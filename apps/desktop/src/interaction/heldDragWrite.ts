/**
 * History math for a write that lands while a drag is held (owner decisions 3 and 3b, 2026-12-04;
 * `installDocumentHistory` in MainWindow.tsx decides when they apply). Pure: no React. Every history it
 * returns is built by the one recorder, `recordHistoryEntry`, never by hand.
 */
import type { ChemDraftDocument, DocumentHistory, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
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

/** Arrays merged element by element by id (pages, objects, atoms, bonds): every element is identified. */
function isIdentifiedList(list: unknown): list is Identified[] {
  return Array.isArray(list) && list.every(isIdentified);
}

/**
 * Three-way: `before` the press, `pressed` its preview, `written` a write built on that preview. What
 * the write left as the preview had it is put back as it was before the press; what the press left
 * alone keeps the write's value; where both changed the same field, the write's value stands. An
 * element the press added to an identified list is dropped (even one the write then edited: it was never
 * chemistry), one it removed comes back unless the write's own list lacks it too.
 */
function withoutPress(before: unknown, pressed: unknown, written: unknown): unknown {
  if (written === pressed) return before;
  if (before === pressed) return written;
  if (sameValue(written, pressed)) return before;
  if (sameValue(before, pressed)) return written;
  if (isIdentifiedList(before) && isIdentifiedList(pressed) && isIdentifiedList(written) &&
    before.length + pressed.length + written.length > 0) return listWithoutPress(before, pressed, written);
  if (isPlain(before) && isPlain(pressed) && isPlain(written)) return recordWithoutPress(before, pressed, written);
  return written;
}

function listWithoutPress(before: Identified[], pressed: Identified[], written: Identified[]): Identified[] {
  const beforeById = new Map(before.map(item => [item.id, item]));
  const pressedById = new Map(pressed.map(item => [item.id, item]));
  const writtenIds = new Set(written.map(item => item.id));
  const merged: Identified[] = [];
  for (const item of written) {
    const was = beforeById.get(item.id);
    const preview = pressedById.get(item.id);
    if (!was && preview) continue;
    merged.push(was && preview ? withoutPress(was, preview, item) as Identified : item);
  }
  before.forEach((item, index) => {
    if (!pressedById.has(item.id) && !writtenIds.has(item.id)) merged.splice(Math.min(index, merged.length), 0, item);
  });
  return merged.length === written.length && merged.every((item, index) => item === written[index]) ? written : merged;
}

function recordWithoutPress(before: Plain, pressed: Plain, written: Plain): Plain {
  const merged: Plain = {};
  let same = true;
  for (const key of new Set([...Object.keys(before), ...Object.keys(pressed), ...Object.keys(written)])) {
    const value = withoutPress(before[key], pressed[key], written[key]);
    if (value !== written[key]) same = false;
    if (value !== undefined) merged[key] = value;
  }
  return same ? written : merged;
}

function moleculesById(document: ChemDraftDocument): Map<string, MoleculeObject> {
  return new Map(document.pages.flatMap(page => page.objects)
    .filter((object): object is MoleculeObject => object.type === "molecule").map(object => [object.id, object]));
}

/**
 * `written`, a document a write built on a held press's preview `pressed`, with only what the press
 * itself added or changed since `before` taken out (owner decision 3b: an unreleased press never becomes
 * chemistry, and a write that lands is never undone). Everything the write did stays, on the molecule
 * the press grew too. A molecule whose graph ends up as neither the write's nor the press-free one has its
 * stored structure and chemistry derived again from that graph; the selection keeps only what is left.
 * The caller admits and normalizes the result as a commit.
 */
export function withoutPressChanges(before: ChemDraftDocument, pressed: ChemDraftDocument, written: ChemDraftDocument): ChemDraftDocument {
  let merged = withoutPress(before, pressed, written) as ChemDraftDocument;
  if (merged === before || merged === written) return merged;
  const beforeMolecules = moleculesById(before);
  const writtenMolecules = moleculesById(written);
  let pagesChanged = false;
  const pages = merged.pages.map(page => {
    let changed = false;
    const objects = page.objects.map((object): DocumentObject => {
      if (object.type !== "molecule") return object;
      const was = beforeMolecules.get(object.id);
      const wrote = writtenMolecules.get(object.id);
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
  const left = new Set(merged.pages.flatMap(page => page.objects).map(object => object.id));
  const selected = merged.selection.objectIds.filter(id => left.has(id));
  if (selected.length !== merged.selection.objectIds.length) merged = { ...merged, selection: { ...merged.selection, objectIds: selected } };
  return merged;
}

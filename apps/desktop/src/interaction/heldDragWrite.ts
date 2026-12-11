/**
 * History math for a write that lands while a drag is held (owner decisions 3 and 3b, 2026-12-04;
 * `installDocumentHistory` in MainWindow.tsx decides when they apply). Pure: no React, no engine. Every
 * history it returns is built by the one recorder, `recordHistoryEntry`, never by hand.
 */
import type { ChemDraftDocument, DocumentHistory } from "@chemdraft/chem-core";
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

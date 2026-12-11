import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, DocumentHistory } from "@chemdraft/chem-core";
import { recordHistoryEntry } from "../documentHistoryBudget";
import { createPhase4Document } from "../documentWorkflow";
import { firstEntryRecordedOnTop, recordEntriesOnto } from "./heldDragWrite";

function documents(count: number): ChemDraftDocument[] {
  return Array.from({ length: count }, (_, index) => createPhase4Document(`Document ${index}`));
}

describe("firstEntryRecordedOnTop", () => {
  const [a, b, c, d] = documents(4);
  const previous: DocumentHistory = recordHistoryEntry(recordHistoryEntry({ past: [], present: a, future: [] }, a, b), b, c);

  it("finds the entries a write recorded on top of the history it was given", () => {
    expect(firstEntryRecordedOnTop(previous, recordHistoryEntry(previous, c, d))).toBe(2);
  });

  it("finds them on an empty past", () => {
    const empty: DocumentHistory = recordHistoryEntry(previous, c, d);
    const fresh = { ...empty, past: [] };
    expect(firstEntryRecordedOnTop(fresh, recordHistoryEntry(fresh, d, a))).toBe(0);
  });

  it("ignores a navigation, a present replaced in place and a whole new history", () => {
    expect(firstEntryRecordedOnTop(previous, { past: [a], present: b, future: [c] })).toBeUndefined();
    expect(firstEntryRecordedOnTop(previous, { ...previous, present: d })).toBeUndefined();
    expect(firstEntryRecordedOnTop(previous, { past: [d], present: a, future: [] })).toBeUndefined();
    expect(firstEntryRecordedOnTop(previous, previous)).toBeUndefined();
  });
});

describe("recordEntriesOnto", () => {
  it("records each entry in turn, ending on the present", () => {
    const [a, start, preview, written] = documents(4);
    const previous: DocumentHistory = { past: [a], present: preview, future: [] };
    const kept = recordEntriesOnto(previous, [start, preview], written);
    expect(kept.past).toEqual([a, start, preview]);
    expect(kept.past[1]).toBe(start);
    expect(kept.present).toBe(written);
    expect(kept.future).toEqual([]);
  });
});

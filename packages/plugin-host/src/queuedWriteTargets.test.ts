import { describe, expect, it } from "vitest";
import { applyPatch, createEmptyDocument, type ChemDraftDocument, type TextObject } from "@chemdraft/chem-core";
import { queuedWriteChangedTargetIds, queuedWriteTargetChangedMessage, queuedWriteTargetIds, snapshotQueuedWriteTargets } from "./queuedWriteTargets";

const text = (id: string, x: number): TextObject => ({ id, type: "text", x, y: 10, width: 40, height: 12, rotation: 0,
  style: {}, text: id, spans: [] });

function documentWith(...objects: TextObject[]): ChemDraftDocument {
  let document = createEmptyDocument();
  for (const object of objects) document = applyPatch(document, { op: "addObject", pageId: document.pages[0]!.id, object });
  return document;
}

describe("queuedWriteTargetIds", () => {
  it("lists every existing object a patch updates, moves, reorders or removes, through nested batches", () => {
    expect(queuedWriteTargetIds({ op: "batch", patches: [
      { op: "updateObject", objectId: "a", changes: { x: 1 } },
      { op: "batch", patches: [{ op: "moveObject", objectId: "b", x: 1, y: 2 }, { op: "removeObject", objectId: "a" }] },
      { op: "reorderObject", objectId: "c", placement: "front" },
      { op: "removeAnnotation", annotationId: "d" }
    ] })).toEqual(["a", "b", "c", "d"]);
  });

  it("does not count insertions or page-level changes as targets", () => {
    expect(queuedWriteTargetIds({ op: "addObject", pageId: "page", object: text("new", 0) })).toEqual([]);
    expect(queuedWriteTargetIds({ op: "setSelection", objectIds: ["a"] })).toEqual([]);
  });
});

describe("snapshotQueuedWriteTargets", () => {
  it("passes when the targets are unchanged, even as new object instances", () => {
    const queued = documentWith(text("a", 0), text("b", 50));
    const changed = snapshotQueuedWriteTargets([queued], ["a"]);
    expect(changed(structuredClone(queued))).toBeUndefined();
  });

  it("names a target whose content changed, and ignores changes to objects it does not target", () => {
    const queued = documentWith(text("a", 0), text("b", 50));
    const moved = applyPatch(queued, { op: "moveObject", objectId: "b", x: 90, y: 10 });
    expect(snapshotQueuedWriteTargets([queued], ["a"])(moved)).toBeUndefined();
    expect(snapshotQueuedWriteTargets([queued], ["a", "b"])(moved)).toBe("b");
  });

  it("names a target that was removed or added while the write waited", () => {
    const queued = documentWith(text("a", 0));
    const removed = applyPatch(queued, { op: "removeObject", objectId: "a" });
    expect(snapshotQueuedWriteTargets([queued], ["a"])(removed)).toBe("a");
    expect(snapshotQueuedWriteTargets([removed], ["a"])(queued)).toBe("a");
  });

  it("refuses when the target differs from the gesture's start document although the queue-time preview matches", () => {
    // A drag that previews into the live document: the queue-time document already holds the final preview,
    // and the release commits that same object. Only the start document shows the change.
    const start = documentWith(text("a", 0));
    const preview = applyPatch(start, { op: "moveObject", objectId: "a", x: 80, y: 10 });
    const committed = structuredClone(preview);
    expect(snapshotQueuedWriteTargets([preview], ["a"])(committed)).toBeUndefined();
    expect(snapshotQueuedWriteTargets([preview, start], ["a"])(committed)).toBe("a");
  });

  it("treats an absent document as recording nothing", () => {
    const queued = documentWith(text("a", 0));
    expect(snapshotQueuedWriteTargets([queued, undefined, undefined], ["a"])(queued)).toBeUndefined();
  });
});

describe("queuedWriteTargetChangedMessage", () => {
  it("names the changed object and its type, and says nothing was written", () => {
    const document = documentWith(text("a", 0));
    expect(queuedWriteTargetChangedMessage("a", document)).toBe(
      "The text object \"a\" changed while this write waited for the current edit to finish; nothing was written. Run the command again.");
    expect(queuedWriteTargetChangedMessage("gone", document)).toContain("The object \"gone\" changed");
  });
});

describe("queuedWriteChangedTargetIds", () => {
  it("lists the existing objects a commit changes or removes, not its insertions or equal copies", () => {
    const before = documentWith(text("a", 0), text("b", 50), text("c", 90));
    let after = applyPatch(structuredClone(before), { op: "moveObject", objectId: "a", x: 5, y: 10 });
    after = applyPatch(after, { op: "removeObject", objectId: "c" });
    after = applyPatch(after, { op: "addObject", pageId: after.pages[0]!.id, object: text("d", 120) });
    expect(queuedWriteChangedTargetIds(before, after)).toEqual(["a", "c"]);
    expect(queuedWriteChangedTargetIds(before, structuredClone(before))).toEqual([]);
  });
});

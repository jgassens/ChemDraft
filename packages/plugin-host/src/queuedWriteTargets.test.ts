import { describe, expect, it } from "vitest";
import { applyPatch, createEmptyDocument, type ChemDraftDocument, type TextObject } from "@chemdraft/chem-core";
import { createHeldGestureLedger, queuedWriteChangedTargetIds, queuedWriteTargetChangedMessage, queuedWriteTargetIds } from "./queuedWriteTargets";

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

describe("createHeldGestureLedger", () => {
  it("passes when the gesture left the targets unchanged, even as new object instances", () => {
    const ledger = createHeldGestureLedger();
    const start = documentWith(text("a", 0), text("b", 50));
    const record = ledger.hold([start]);
    ledger.release(structuredClone(start));
    expect(ledger.changedTarget(record, start, ["a", "b"])).toBeUndefined();
  });

  it("names a target the gesture changed, and ignores changes to objects it does not target", () => {
    const ledger = createHeldGestureLedger();
    const start = documentWith(text("a", 0), text("b", 50));
    const record = ledger.hold([start]);
    ledger.release(applyPatch(start, { op: "moveObject", objectId: "b", x: 90, y: 10 }));
    expect(ledger.changedTarget(record, undefined, ["a"])).toBeUndefined();
    expect(ledger.changedTarget(record, undefined, ["a", "b"])).toBe("b");
  });

  it("names a target the gesture removed or added", () => {
    const start = documentWith(text("a", 0));
    const removed = applyPatch(start, { op: "removeObject", objectId: "a" });
    const removing = createHeldGestureLedger();
    const first = removing.hold([start]);
    removing.release(removed);
    expect(removing.changedTarget(first, removed, ["a"])).toBe("a");
    const adding = createHeldGestureLedger();
    const second = adding.hold([removed]);
    adding.release(start);
    expect(adding.changedTarget(second, start, ["a"])).toBe("a");
  });

  it("refuses when the gesture changed the target although the preview the write saw matches the commit", () => {
    // A drag that previews into the live document: a write queued now sees the final preview, and the
    // release commits that same object. Only the gesture's start document shows the change.
    const ledger = createHeldGestureLedger();
    const start = documentWith(text("a", 0));
    const committed = structuredClone(applyPatch(start, { op: "moveObject", objectId: "a", x: 80, y: 10 }));
    const record = ledger.hold([start]);
    ledger.release(committed);
    expect(ledger.changedTarget(record, committed, ["a"])).toBe("a");
  });

  it("passes after a gesture cancelled back to its start", () => {
    const ledger = createHeldGestureLedger();
    const start = documentWith(text("a", 0));
    const record = ledger.hold([start]);
    ledger.release(start);
    expect(ledger.changedTarget(record, start, ["a"])).toBeUndefined();
  });

  it("does not count a write that landed earlier through the queue as the gesture's change", () => {
    const ledger = createHeldGestureLedger();
    const start = documentWith(text("a", 0), text("note", 50));
    const first = ledger.hold([start]);
    const second = ledger.hold([start]);
    expect(second).toBe(first);
    const committed = applyPatch(start, { op: "moveObject", objectId: "a", x: 80, y: 10 });
    ledger.release(committed);
    const afterFirstWrite = applyPatch(committed, { op: "moveObject", objectId: "note", x: 90, y: 10 });
    expect(ledger.changedTarget(first, committed, ["note"])).toBeUndefined();
    expect(ledger.changedTarget(second, afterFirstWrite, ["note"])).toBeUndefined();
    expect(ledger.changedTarget(second, afterFirstWrite, ["a"])).toBe("a");
  });

  it("ends a hold whose release was not seen where the write is checked, and starts a new hold after it", () => {
    const ledger = createHeldGestureLedger();
    const start = documentWith(text("a", 0));
    const record = ledger.hold([start]);
    const moved = applyPatch(start, { op: "moveObject", objectId: "a", x: 80, y: 10 });
    expect(ledger.changedTarget(record, moved, ["a"])).toBe("a");
    // The next gesture, even from the same start document, is a new hold with its own end.
    const next = ledger.hold([start]);
    expect(next).not.toBe(record);
    ledger.release(start);
    expect(ledger.changedTarget(next, start, ["a"])).toBeUndefined();
    expect(ledger.changedTarget(record, start, ["a"])).toBe("a");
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

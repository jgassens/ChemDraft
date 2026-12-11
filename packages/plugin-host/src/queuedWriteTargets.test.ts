import { createEmptyDocument, type ChemDraftDocument, type MoleculeObject, type TextObject } from "@chemdraft/chem-core";
import { ProposedDocumentPatchSchema } from "@chemdraft/plugin-api";
import { describe, expect, it, vi } from "vitest";
import { queuedWriteTargetIds, snapshotQueuedWriteTargets, type QueuedWriteTargets } from "./queuedWriteTargets";
import { commitRequestPatch, QUEUED_TARGET_CHANGED, type RequestHistory } from "./requestWrites";

const caption: TextObject = { id: "caption", type: "text", x: 40, y: 40, width: 100, height: 20, rotation: 0, style: {},
  text: "caption", spans: [] };

/** A one-atom molecule whose atom an open label editor is drafting ("NH3" on the way to "NH3+"). */
function labelled(formalCharge: number): MoleculeObject {
  return { id: "mol", type: "molecule", x: 200, y: 200, width: 20, height: 20, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], bonds: [],
    atoms: [{ id: "a", element: "NH3", labelLiteral: true, formalCharge, x: 200, y: 200 }] };
}

function documentWith(molecule: MoleculeObject, text: TextObject = caption): ChemDraftDocument {
  const document = createEmptyDocument();
  document.pages[0]!.objects.push(molecule, text);
  return document;
}

const chargeOf = (document: ChemDraftDocument) =>
  (document.pages[0]!.objects.find(object => object.id === "mol") as MoleculeObject).atoms[0]!.formalCharge;

describe("a request write queued while an atom-label edit is open", () => {
  it("is read and verified only once the write gate admits it, never against the draft", async () => {
    const draft = documentWith(labelled(0));
    const committed = documentWith(labelled(1));
    let current = draft;
    // The desktop gate: while the label editor is open, a write waits; Enter commits, then it runs.
    let editing = true;
    const waiting: Array<() => void> = [];
    const run = vi.fn(<T>(apply: () => T, _targets?: QueuedWriteTargets) => new Promise<T>((resolve, reject) => {
      const go = () => { try { resolve(apply()); } catch (error) { reject(error as Error); } };
      if (editing) waiting.push(go);
      else go();
    }));
    const verified: ChemDraftDocument[] = [];
    const recorded = vi.fn();
    const commit = commitRequestPatch({
      document: { key: "drawing", read: () => current }, selection: [{ pageId: draft.pages[0]!.id, objectId: caption.id }],
      signal: new AbortController().signal, authorize: () => {}, publish: () => {},
      history: {
        verify: async (before, proposed) => { verified.push(before, proposed); return proposed; },
        run: run as unknown as RequestHistory["run"],
        write: (after, _ids, guard) => { guard(after); recorded(after); }
      }
    }, ProposedDocumentPatchSchema.parse({ reason: "Rename", patch: {
      op: "updateObject", objectId: caption.id, changes: { text: "renamed" }
    } }));
    await new Promise(resolve => setTimeout(resolve, 0));
    // Still waiting for the edit: nothing was verified against the half-typed draft.
    expect(verified).toEqual([]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![1]).toMatchObject({ objectIds: [caption.id] });

    current = committed;
    editing = false;
    for (const go of waiting.splice(0)) go();
    await expect(commit).resolves.toMatchObject({ touched: [{ objectId: caption.id }] });
    expect(verified.length).toBeGreaterThan(0);
    expect(verified.every(document => chargeOf(document) === 1)).toBe(true);
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(chargeOf(recorded.mock.calls[0]![0] as ChemDraftDocument)).toBe(1);
  });
});

describe("a request write whose target an edit changed while it waited", () => {
  it("is refused whole, stale, and nothing is verified or written", async () => {
    let current = documentWith(labelled(0));
    let editing = true;
    const waiting: Array<() => void> = [];
    const run = <T>(apply: () => T) => new Promise<T>((resolve, reject) => {
      const go = () => { try { resolve(apply()); } catch (error) { reject(error as Error); } };
      if (editing) waiting.push(go);
      else go();
    });
    const verify = vi.fn(async (_before: ChemDraftDocument, proposed: ChemDraftDocument) => proposed);
    const recorded = vi.fn();
    const commit = commitRequestPatch({
      document: { key: "drawing", read: () => current }, selection: [{ pageId: current.pages[0]!.id, objectId: caption.id }],
      signal: new AbortController().signal, authorize: () => {}, publish: () => {},
      history: { verify, run: run as RequestHistory["run"], write: (after, _ids, guard) => { guard(after); recorded(after); } }
    }, ProposedDocumentPatchSchema.parse({ reason: "Rename", patch: {
      op: "updateObject", objectId: caption.id, changes: { text: "renamed" }
    } }));
    // The edit commits over the caption the write was built from.
    current = documentWith(labelled(0), { ...caption, text: "edited" });
    editing = false;
    for (const go of waiting.splice(0)) go();
    await expect(commit).rejects.toMatchObject({ code: "stale", message: QUEUED_TARGET_CHANGED });
    expect(verify).not.toHaveBeenCalled();
    expect(recorded).not.toHaveBeenCalled();
  });
});

describe("queued write targets", () => {
  it("names every existing object a patch updates, moves, reorders or removes, and no insertion", () => {
    expect(queuedWriteTargetIds({ op: "batch", patches: [
      { op: "updateObject", objectId: "a", changes: {} },
      { op: "moveObject", objectId: "b", x: 1, y: 2 },
      { op: "removeObject", objectId: "c" },
      { op: "removeAnnotation", annotationId: "d" },
      { op: "addObject", pageId: "page", object: caption },
      { op: "updateObject", objectId: "a", changes: {} }
    ] })).toEqual(["a", "b", "c", "d"]);
  });

  it("reports a target an edit changed, and not one it left alone", () => {
    const before = documentWith(labelled(0));
    const check = snapshotQueuedWriteTargets(before, ["mol"]);
    expect(check(documentWith(labelled(0)))).toBe(false);
    expect(check(documentWith(labelled(1)))).toBe(true);
    expect(check(documentWith(labelled(0), { ...caption, text: "other" }))).toBe(false);
    expect(snapshotQueuedWriteTargets(before, ["caption"])(documentWith(labelled(1)))).toBe(false);
  });

  it("also compares an earlier version of a target: a commit equal to its last draft is still a change", () => {
    const pristine = { ...labelled(0), atoms: [{ id: "a", element: "C", formalCharge: 0, x: 200, y: 200 }] };
    const lastDraft = documentWith(labelled(1));
    const check = snapshotQueuedWriteTargets(lastDraft, ["mol"], [pristine]);
    expect(check(documentWith(labelled(1)))).toBe(true);
    expect(snapshotQueuedWriteTargets(lastDraft, ["caption"], [pristine])(documentWith(labelled(1)))).toBe(false);
  });
});

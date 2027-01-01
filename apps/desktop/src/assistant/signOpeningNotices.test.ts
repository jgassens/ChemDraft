// F12 of the review of the 1.2.7 sign rule: a successful assistant write that leaves a sign unresolved, draws one or accepts
// an uncovered share is not silent. The host's verification keeps the opening's lines with the document it verified, and the
// transaction hands them to the history port once the write has landed (never for a refused one).
import { describe, expect, it, vi } from "vitest";
import { admitParsedDocument, createDocumentHistory, createEmptyDocument, applyPatch, type ChemDraftDocument, type DocumentObject } from "@chemdraft/chem-core";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";
import { normalizeCommittedDocument } from "../documentWorkflow";
import { AssistantTransactions } from "./assistantTransaction";
import type { AssistantHistoryPort } from "./historyPort";
import { recheckNormalizedAssistantWrite } from "./normalizedWrite";
import { signOpeningNoticesOf } from "./signOpeningNotices";

// An engine document, as the window holds one: a patch shares every object it leaves alone.
const base = (): ChemDraftDocument => admitParsedDocument(normalizeCommittedDocument(drawing()));
const drawing = (): ChemDraftDocument => {
  const document = createEmptyDocument({ pageId: "p", now: "2026-12-31T00:00:00.000Z" });
  document.pages[0]!.objects = [{
    id: "m", type: "molecule", x: 200, y: 200, width: 0, height: 0, rotation: 0, style: {}, structureFormat: "unknown", structure: "",
    atoms: [{ id: "n", element: "N", x: 200, y: 200, formalCharge: 0 }], bonds: [], superatoms: [], rGroups: []
  } as DocumentObject];
  return document;
};
/** A + the assistant's write adds with no record, naming the page's own N. */
const withLooseSign = (document: ChemDraftDocument) => applyPatch(document, { op: "addObject", pageId: "p", object: {
  id: "plus", type: "electron-mark", markKind: "charge", charge: 1, x: 208, y: 196, width: 8, height: 8, rotation: 0, style: {},
  anchor: { kind: "atom", objectId: "m", atomId: "n" }
} }, { now: phase4Timestamp });

describe("what the opening rule did for an assistant write reaches the history port", () => {
  it("the verified document carries the lines, and the landed write hands them to the port", () => {
    const before = base();
    const patched = withLooseSign(before);
    const normalized = recheckNormalizedAssistantWrite(before, patched, new Set(["plus"]), before, before);
    // The sign names an atom already on the page, which the write did not bring in: it is recorded unresolved, and said so.
    expect(normalized.pages[0]!.objects.find(object => object.id === "plus")).toMatchObject({ atomAssociation: "unresolved" });
    const notices = signOpeningNoticesOf(normalized);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.message).toMatch(/^A charge or radical sign belongs to no atom: /);

    let history = createDocumentHistory(before);
    const keepSignNotices = vi.fn();
    const port: AssistantHistoryPort = {
      read: tab => tab === "tab" ? history.present : undefined,
      push: (_tab, was, after) => { history = { past: [...history.past, was], present: after, future: [] }; },
      amend: (_tab, after) => { history = { ...history, present: after }; },
      select: () => {},
      keepSignNotices,
      onUserEdit: () => () => {},
      undo: () => false
    };
    const transactions = new AssistantTransactions(port);
    const tx = transactions.beginAssistantTransaction({ pluginId: "assistant", runId: "run", label: "Add a charge", tabId: "tab", sendSelection: { objectIds: [] } });
    transactions.writeAssistantTransaction(tx, normalized, ["plus"], normalized);
    expect(keepSignNotices).toHaveBeenCalledTimes(1);
    expect(keepSignNotices).toHaveBeenCalledWith("tab", notices);
  });

  it("a write that brings in no sign says nothing, and a refused write says nothing", () => {
    const before = base();
    const plain = applyPatch(before, { op: "addObject", pageId: "p", object: {
      id: "note", type: "text", text: "note", spans: [], x: 500, y: 500, width: 40, height: 20, rotation: 0, style: {}
    } }, { now: phase4Timestamp });
    const normalized = recheckNormalizedAssistantWrite(before, plain, new Set(["note"]), before, before);
    expect(signOpeningNoticesOf(normalized)).toEqual([]);

    let history = createDocumentHistory(before);
    const keepSignNotices = vi.fn();
    const port: AssistantHistoryPort = {
      read: tab => tab === "tab" ? history.present : undefined,
      push: () => { throw new Error("refused"); },
      amend: () => {},
      select: () => {},
      keepSignNotices,
      onUserEdit: () => () => {},
      undo: () => false
    };
    const transactions = new AssistantTransactions(port);
    const tx = transactions.beginAssistantTransaction({ pluginId: "assistant", runId: "run", label: "Add a charge", tabId: "tab", sendSelection: { objectIds: [] } });
    const signed = recheckNormalizedAssistantWrite(before, withLooseSign(before), new Set(["plus"]), before, before);
    expect(() => transactions.writeAssistantTransaction(tx, signed, ["plus"], signed)).toThrow("refused");
    expect(keepSignNotices).not.toHaveBeenCalled();
    expect(history.past).toHaveLength(0);
  });
});

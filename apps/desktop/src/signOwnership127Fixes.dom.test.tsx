// @vitest-environment jsdom
// Findings of the review of the 1.2.7 sign rule that need the mounted window: F1 (the assistant's history writer normalizes
// a write against the installed document, so a caption added beside an N that saves +1 and shows two + never turns it +2),
// F2 and F4 through the real Duplicate command and the real paste event, and F12 (what the opening rule did for the signs an
// assistant or request write brought in reaches the warnings list).
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPatch, createEmptyDocument, serializeDocument,
  type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MoleculeAtom, type MoleculeObject
} from "@chemdraft/chem-core";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";
import { getAssistantHistoryPort, guardWithWriteBase } from "./assistant/historyPort";
import * as workflow from "./documentWorkflow";
import { withSessionHost } from "./testSupport/sessionAssertions";
import { SESSION_PLATFORMS, type SessionHost } from "./testSupport/sessionDrivers";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
afterEach(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });

const NOW = "2026-12-31T00:00:00.000Z";
const EXCEED_LINE = "N1: its signs show more charge than it saves; the saved charge is kept.";

const n = (id: string, x: number, y: number): MoleculeAtom => ({ id, element: "N", x, y, formalCharge: 1, markCharge: 1 });
const molecule = (id: string, atoms: MoleculeAtom[]): MoleculeObject => ({
  id, type: "molecule", x: atoms[0]!.x, y: atoms[0]!.y, width: 0, height: 0, rotation: 0, style: {},
  structureFormat: "unknown", structure: "", atoms, bonds: [], superatoms: [], rGroups: []
});
const plus = (id: string, moleculeId: string, y: number): ElectronMarkObject => ({
  id, type: "electron-mark", markKind: "charge", charge: 1, x: 196, y: y - 4, width: 8, height: 8, rotation: 0, style: {},
  anchor: { kind: "atom", objectId: moleculeId, atomId: "n" }, atomAssociation: "explicit"
});
const documentOf = (objects: DocumentObject[]): ChemDraftDocument => {
  const document = createEmptyDocument({ pageId: "p", now: NOW });
  document.pages[0]!.objects = objects;
  return document;
};
const caption = (id: string, y = 500): DocumentObject =>
  ({ id, type: "text", text: "note", spans: [], x: 500, y, width: 40, height: 20, rotation: 0, style: {} });

/** An N that saves +1 and shows two explicit + (the file as opening will leave it: the saved charge is kept). */
const excessFile = () => serializeDocument(documentOf([molecule("m", [n("n", 200, 200)]), plus("o1", "m", 185), plus("o2", "m", 215)]));

const objects = (document: ChemDraftDocument) => document.pages[0]!.objects;
const moleculesOf = (document: ChemDraftDocument) => objects(document).filter((object): object is MoleculeObject => object.type === "molecule");
const charges = (document: ChemDraftDocument) => moleculesOf(document).map(({ id, atoms }) =>
  [id, atoms.map(({ formalCharge, markCharge }) => [formalCharge, markCharge])]);

async function open(host: SessionHost, contents: string) {
  const input = host.container.querySelector<HTMLInputElement>('input[aria-label="Open native ChemDraft document"]')!;
  const file = new File([contents], "excess.chemdraft", { type: "application/json" });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await file.text(); });
  for (let round = 0; round < 50 && objects(host.document()).length === 0; round += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  }
}

/** The warnings the window lists, in order. */
async function listedWarnings(host: SessionHost): Promise<string[]> {
  const button = host.container.querySelector<HTMLButtonElement>("[data-open-warnings-button]");
  if (!button) return [];
  if (!host.container.querySelector("[data-open-warnings-list]")) await act(async () => { button.click(); });
  return [...host.container.querySelectorAll<HTMLElement>("[data-open-warnings-list] .open-warnings-message")].map(entry => entry.textContent ?? "");
}

describe.each(SESSION_PLATFORMS)("the window (%s)", platform => {
  const blank = () => workflow.createPhase4Document("Start");

  async function opened(run: (host: SessionHost, installed: ChemDraftDocument) => Promise<void>) {
    await withSessionHost({ document: blank(), platform }, async host => {
      await open(host, excessFile());
      const installed = host.document();
      // Opening kept the saved +1 and both signs.
      expect(charges(installed)).toEqual([["m", [[1, 1]]]]);
      expect(objects(installed).filter(object => object.type === "electron-mark")).toHaveLength(2);
      await run(host, installed);
    });
  }

  it("F1: the history writer keeps the N's +1 when an assistant write adds only a caption (push, then amend)", () => opened(async (host, installed) => {
    const port = getAssistantHistoryPort();
    const tabId = host.activeTabId();
    const withCaption = applyPatch(installed, { op: "addObject", pageId: "p", object: caption("cap1") }, { now: phase4Timestamp });
    await act(async () => { port.push(tabId, installed, withCaption, "Assistant: caption", guardWithWriteBase(port.writeBase?.(tabId))); });
    expect(objects(host.document()).some(object => object.id === "cap1")).toBe(true);
    expect(charges(host.document())).toEqual([["m", [[1, 1]]]]);
    expect(host.canUndo()).toBe(true);
    const more = applyPatch(host.document(), { op: "addObject", pageId: "p", object: caption("cap2", 540) }, { now: phase4Timestamp });
    await act(async () => { port.amend(tabId, more, "Assistant: caption", guardWithWriteBase(port.writeBase?.(tabId))); });
    expect(objects(host.document()).some(object => object.id === "cap2")).toBe(true);
    expect(charges(host.document())).toEqual([["m", [[1, 1]]]]);
  }));

  it("F1: a request write that only adds a caption keeps the +1 too (commitRequest)", () => opened(async (host, installed) => {
    const port = getAssistantHistoryPort();
    const tabId = host.activeTabId();
    const withCaption = applyPatch(installed, { op: "addObject", pageId: "p", object: caption("cap") }, { now: phase4Timestamp });
    await act(async () => { port.commitRequest!(tabId, withCaption, "Plugin: caption", false, () => {}, port.writeBase?.(tabId)); });
    expect(objects(host.document()).some(object => object.id === "cap")).toBe(true);
    expect(charges(host.document())).toEqual([["m", [[1, 1]]]]);
  }));

  it("F12: a request write that brings in a molecule whose signs exceed its saved share lists the opening's line, once", () => opened(async (host, installed) => {
    const port = getAssistantHistoryPort();
    const tabId = host.activeTabId();
    const inserted = applyPatch(installed, { op: "batch", patches: [
      { op: "addObject", pageId: "p", object: molecule("k", [n("n", 400, 300)]) },
      { op: "addObject", pageId: "p", object: plus("k1", "k", 285) },
      { op: "addObject", pageId: "p", object: plus("k2", "k", 315) }
    ] }, { now: phase4Timestamp });
    expect(await listedWarnings(host)).toEqual([EXCEED_LINE]); // the opening's own line, for the drawing opened
    await act(async () => { port.commitRequest!(tabId, inserted, "Plugin: add", false, () => {}, port.writeBase?.(tabId)); });
    // The inserted atom keeps its saved +1 (never +2), and the line about it is listed beside the opening's.
    expect(charges(host.document())).toEqual([["m", [[1, 1]]], ["k", [[1, 1]]]]);
    expect(await listedWarnings(host)).toEqual([EXCEED_LINE, EXCEED_LINE]);
  }));

  it("F2/F12: the real Duplicate command keeps the copy's +1, and the warnings list says the saved charge was kept", () => opened(async host => {
    await host.command("edit.selectAll");
    await host.command("layout.duplicate");
    expect(moleculesOf(host.document())).toHaveLength(2);
    expect(charges(host.document()).map(([, atoms]) => atoms)).toEqual([[[1, 1]], [[1, 1]]]);
    expect(objects(host.document()).filter(object => object.type === "electron-mark")).toHaveLength(4);
    expect(await listedWarnings(host)).toEqual([EXCEED_LINE, EXCEED_LINE]);
    await host.command("edit.undo");
    expect(moleculesOf(host.document())).toHaveLength(1);
  }));

  it("F2: the real paste event keeps the copy's +1, the original's +1 and lists the line", () => opened(async (host, installed) => {
    const selected = { ...installed, selection: { pageId: "p", objectIds: objects(installed).map(object => object.id) } };
    const text = workflow.serializeSelectionClipboardPayload(workflow.createSelectionClipboardPayload(selected)!);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { types: [workflow.CHEMDRAFT_SELECTION_CLIPBOARD_TYPE],
      getData: (type: string) => type === workflow.CHEMDRAFT_SELECTION_CLIPBOARD_TYPE ? text : "" } });
    await act(async () => { window.dispatchEvent(event); });
    for (let round = 0; round < 20; round += 1) await act(async () => { await Promise.resolve(); });
    expect(moleculesOf(host.document())).toHaveLength(2);
    expect(charges(host.document()).map(([, atoms]) => atoms)).toEqual([[[1, 1]], [[1, 1]]]);
    expect(await listedWarnings(host)).toEqual([EXCEED_LINE, EXCEED_LINE]);
  }));
});


import { createRequestHistory } from "./plugins/requestWrites/requestHistory";
import { verifyDesktopRequestWrite } from "./plugins/requestWrites/normalizedWrite";
import { signOpeningNoticesOf } from "./assistant/signOpeningNotices";

describe("G8: the shared assistant request route publishes the decision report", () => {
  it("carries the saved-share warning through verification and the successful write", async () => {
    await withSessionHost({ document: workflow.createPhase4Document("Start"), platform: "macos" }, async host => {
      const pageId = host.document().pages[0]!.id;
      const port = getAssistantHistoryPort();
      const tabId = host.activeTabId();
      const requestDocument = { key: "g8-request", read: host.document };
      const history = createRequestHistory(requestDocument, {
        run: async apply => apply(),
        onEdit: () => () => {},
        commit: (after, label, amend, guard) => port.commitRequest!(tabId, after, label, amend, guard, port.writeBase?.(tabId))
      }, "Shared assistant test");
      const inserted = applyPatch(host.document(), { op: "batch", patches: [
        { op: "addObject", pageId, object: molecule("k", [n("n", 400, 300)]) },
        { op: "addObject", pageId, object: plus("k1", "k", 285) },
        { op: "addObject", pageId, object: plus("k2", "k", 315) }
      ] }, { now: phase4Timestamp });
      const verified = await verifyDesktopRequestWrite(host.document(), inserted, new Set(["k", "k1", "k2"]), new Map([["k", "[NH4+]"]]), new AbortController().signal);
      expect(signOpeningNoticesOf(verified).map(warning => warning.message)).toEqual([EXCEED_LINE]);
      await act(async () => { await history.write(verified, ["k", "k1", "k2"], () => {}); });
      expect(charges(host.document())).toEqual([["k", [[1, 1]]]]);
      expect(await listedWarnings(host)).toEqual([EXCEED_LINE]);
      history.close?.();
    });
  });
});

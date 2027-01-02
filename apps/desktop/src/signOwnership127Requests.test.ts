// B1 (the last fix round): a request write's signs are decided once, and the host and the desktop verify the same decided
// document. The desktop applies the sign rule to the draft before it verifies it (`verifyNormalizedWrite`), so a host that
// compared the plugin's raw draft with the desktop's verified result refused writes the rule legitimately changed. These
// tests run the real plugin-host request write (`PluginHost`, its preflight and commit) over the desktop's own request
// history (`createRequestHistory`) and verifier, the way a plugin's `documents.applyRequestPatch` reaches them.
import { describe, expect, it } from "vitest";
import {
  admitParsedDocument, createEmptyDocument, serializeDocument,
  type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MoleculeAtom, type MoleculeObject
} from "@chemdraft/chem-core";
import { refreshNativeSingleBondGraph } from "@chemdraft/document-workflow-core";
import { PluginApiVersion, type PluginCommandContext, type PluginExpectedStructure, type PluginRequestPatch } from "@chemdraft/plugin-api";
import { PluginHost, preflightRequestPatch, type RequestDocument } from "@chemdraft/plugin-host";
import * as workflow from "./documentWorkflow";
import { createPluginWriteGate } from "./plugins/applyPluginDocumentPatch";
import { decideRequestWrite, verifyDesktopRequestWrite } from "./plugins/requestWrites/normalizedWrite";
import { createRequestHistory } from "./plugins/requestWrites/requestHistory";

const NOW = "2027-01-01T00:00:00.000Z";
const AT = { x: 300, y: 300 };

const atom = (extra: Partial<MoleculeAtom> = {}): MoleculeAtom => ({ id: "a", element: "N", x: AT.x, y: AT.y, formalCharge: 0, ...extra });

const molecule = (id: string, atoms: MoleculeAtom[]): MoleculeObject => {
  const raw: MoleculeObject = { id, type: "molecule", x: AT.x, y: AT.y, width: 0, height: 0, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", atoms, bonds: [], superatoms: [], rGroups: [] };
  return refreshNativeSingleBondGraph(raw, raw.atoms, raw.bonds);
};

const plus = (id: string, anchor: ElectronMarkObject["anchor"]): ElectronMarkObject => ({
  id, type: "electron-mark", markKind: "charge", charge: 1, x: AT.x - 4, y: AT.y - 19, width: 8, height: 8, rotation: 0, style: {},
  anchor, atomAssociation: "explicit"
});

/** A drawing as opening leaves it (the window's install step). */
function opened(objects: DocumentObject[]): ChemDraftDocument {
  const document = createEmptyDocument({ pageId: "p", now: NOW });
  document.pages[0]!.objects = objects;
  const read = workflow.openNativeDocument(serializeDocument(document));
  if (!read.document) throw new Error("The file did not open");
  return workflow.normalizeCommittedDocument(admitParsedDocument(read.document), { preserveElectronMarks: true });
}

const objectsOf = (document: ChemDraftDocument) => document.pages[0]!.objects;
const moleculeOf = (document: ChemDraftDocument, id: string) =>
  objectsOf(document).find((object): object is MoleculeObject => object.type === "molecule" && object.id === id)!;

/** One request write, as a plugin sends it: the host's preflight and verification, then its commit into the history. */
async function requestWrite(start: ChemDraftDocument, selected: string[], patch: PluginRequestPatch, expectedStructures?: PluginExpectedStructure[]) {
  let pinned = start;
  const history: { before: ChemDraftDocument; after: ChemDraftDocument; label: string }[] = [];
  const gate = createPluginWriteGate({ isGestureActive: () => false });
  const requestDocument: RequestDocument = { key: "instance", read: () => pinned, viewport: () => ({ x: 0, y: 0, width: 800, height: 800 }) };
  const host = new PluginHost({
    getActiveDocument: () => pinned,
    getActiveDocumentKey: () => "first",
    captureRequestDocument: () => requestDocument,
    applyDocumentPatch: () => ({ applied: true, objectIds: [] }),
    openRequestHistory: (target, label) => createRequestHistory(target, {
      run: fn => gate.run(fn),
      onEdit: () => () => {},
      commit(after, label, amend, guard) {
        const final = workflow.normalizeCommittedDocument(after);
        guard(final);
        if (amend) history.at(-1)!.after = final;
        else history.push({ before: pinned, after: final, label });
        pinned = final;
      }
    }, label)
  });
  let context!: PluginCommandContext;
  let release!: () => void;
  const command = "plugin.signRequest.run";
  host.registerPlugin({ id: "org.test.signRequest", name: "Sign request", entry: "index.js", version: "0",
    apiVersion: `^${PluginApiVersion}`, permissions: ["document.read", "document.write", "selection.read", "chemistry.compute"],
    contributes: { commands: [{ id: command, title: "Write signs" }] }
  }, { commandHandlers: { [command]: ctx => { context = ctx; return new Promise<void>(resolve => { release = resolve; }); } } });
  const invocation = host.invokeCommand(command, { writeSelection: { objectIds: selected, molecules: [] } });
  try {
    const begun = await context.requests!.begin({ label: "Write signs" });
    if (!begun.ok) throw new Error(begun.error.message);
    const result = await context.documents.applyRequestPatch!({ requestId: begun.value.requestId, patch,
      ...(expectedStructures ? { expectedStructures } : {}) });
    return { result, after: pinned, history };
  } finally {
    release();
    await invocation;
    gate.dispose();
  }
}

describe("B1: a request write whose signs the rule decides passes the host's own check", () => {
  it("inserts a neutral N and a + anchored to it, declaring N+1: accepted, N formalCharge 1", async () => {
    const { result, after, history } = await requestWrite(opened([]), [], { op: "batch", patches: [
      { op: "addObject", pageId: "p", object: molecule("k", [atom({ id: "k-a" })]) },
      { op: "addObject", pageId: "p", object: plus("k-plus", { kind: "atom", objectId: "k", atomId: "k-a" }) }
    ] }, [{ kind: "insertion", opIndex: 0, sourceSmiles: "[NH4+]" }]);
    expect(result).toMatchObject({ ok: true });
    expect(history).toHaveLength(1);
    const n = moleculeOf(after, "k").atoms[0]!;
    expect({ charge: n.formalCharge, markCharge: n.markCharge }).toEqual({ charge: 1, markCharge: 1 });
    expect(objectsOf(after).find(object => object.id === "k-plus")).toMatchObject({ atomAssociation: "explicit" });
  });

  it("adds a + anchored to a selected atom saving +1 flagged uncovered: accepted, formalCharge 1, flag cleared", async () => {
    const start = opened([molecule("m", [atom({ formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } })])]);
    expect(moleculeOf(start, "m").atoms[0]).toMatchObject({ formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } });
    const { result, after, history } = await requestWrite(start, ["m"], { op: "batch", patches: [
      { op: "addObject", pageId: "p", object: plus("written", { kind: "atom", objectId: "m", atomId: "a" }) }
    ] });
    expect(result).toMatchObject({ ok: true });
    expect(history).toHaveLength(1);
    const n = moleculeOf(after, "m").atoms[0]!;
    expect({ charge: n.formalCharge, markCharge: n.markCharge, flag: n.markShareUncovered }).toEqual({ charge: 1, markCharge: 1, flag: undefined });
  });

  it("does not weaken the check: a verified graph that differs from the decided draft in anything but the sign rule is refused", async () => {
    const start = opened([molecule("m", [atom({ formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } })])]);
    // A verifier that moves the atom the write never touched, besides doing what the desktop does.
    const moving: typeof verifyDesktopRequestWrite = async (...args) => {
      const verified = await verifyDesktopRequestWrite(...args);
      return { ...verified, pages: verified.pages.map(page => ({ ...page, objects: page.objects.map(object =>
        object.type === "molecule" ? { ...object, atoms: object.atoms.map(item => ({ ...item, x: item.x + 5 })) } : object) })) };
    };
    const write = (verify: typeof verifyDesktopRequestWrite) => preflightRequestPatch(start,
      { patch: { op: "batch", patches: [{ op: "addObject", pageId: "p", object: plus("written", { kind: "atom", objectId: "m", atomId: "a" }) }] },
        reason: "Write signs", warnings: [], requiresUserApproval: true },
      [{ objectId: "m", pageId: "p" }], verify, new AbortController().signal, { decide: decideRequestWrite });
    await expect(write(verifyDesktopRequestWrite)).resolves.toBeDefined();
    await expect(write(moving)).rejects.toThrow(/would change the authored graph of molecule "m"/);
  });
});

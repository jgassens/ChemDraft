// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import type { AnalysisReport, AnalysisRun } from "@chemdraft/analysis-core";
import { analyzeStructure, type AnalyzeStructureRequest } from "@chemdraft/rdkit-adapter";
import { createAnalysisClient, type AnalysisClient } from "../analysisClient";
import type { AnalysisWorkRequest, AnalysisWorkResponse } from "../analysisWorkerRuntime";
import { MolecularInspectorPane } from "../analysis/MolecularInspectorPane";
import { refreshNativeSingleBondGraph } from "../documentWorkflow";
import { MOLECULAR_INSPECTOR_WINDOW_ID, VALIDATION_RESULT_WINDOW_ID } from "../plugins/panelBridge";
import { installDomRdkitLoader } from "../testSupport/rdkitIdentity";
import { expectHistory, readState, withSessionHost } from "../testSupport/sessionAssertions";
import type { SessionHost } from "../testSupport/sessionDrivers";

// A drawing with a group the engine cannot read as atoms (F-SO2NH-Cl, the chain written with SO2NH as one label) is a
// molecule with a part missing. The engine used to give ClF[1*] and 54.451 for it, which is F plus Cl and reads as the
// whole molecule. The Molecular Inspector and Validate now give no formula and no mass, and name the label. The engine
// is the real one (RDKit in this process); the Inspector goes through the real analysis client with a worker that
// answers each request itself, and its pane is rendered from what the document window published.

const engine = vi.hoisted(() => ({ client: undefined as unknown }));
const panels = vi.hoisted(() => ({ open: vi.fn(async (_request: unknown) => undefined), publish: vi.fn(async (_payload: unknown) => undefined) }));
vi.mock("../analysisClient", async original => ({ ...await original<typeof import("../analysisClient")>(),
  analysisClient: () => engine.client }));
vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("../window-manager", async original => ({ ...await original<typeof import("../window-manager")>(),
  isDesktopRuntime: () => true, listToolsetWindowStates: async () => [], openToolsetWindow: vi.fn(async () => ({ open: true })) }));
vi.mock("../plugins/panelBridge", async original => ({ ...await original<typeof import("../plugins/panelBridge")>(),
  openPluginPanelWindow: panels.open, broadcastAnalysisWindowSnapshot: panels.publish }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- the drawings ------------------------------------------------------------------------------------

/** A typed label is literal; a plain element is the atom the user picked, with the hydrogens its valence leaves. */
const atom = (id: string, element: string): MoleculeAtom =>
  ({ id, element, x: 0, y: 0, formalCharge: 0, ...(/^(?:C|O|F|Cl)$/.test(element) ? {} : { labelLiteral: true }) });

/** A chain of atoms, each bonded to the next by a single bond; the molecule is selected. Several chains are one molecule
 *  with several parts, not bonded to each other. */
function chain(elements: string[], ...more: string[][]): ChemDraftDocument {
  const atoms: MoleculeAtom[] = [], bonds: MoleculeBond[] = [];
  [elements, ...more].forEach((part, tag) => {
    const own = part.map((element, index) => ({ ...atom(`a${tag}_${index}`, element), x: index * 26, y: tag * 200 + (index % 2) * 15 }));
    atoms.push(...own);
    bonds.push(...own.slice(1).map((entry, index): MoleculeBond => ({ id: `b${tag}_${index}`, fromAtomId: own[index]!.id, toAtomId: entry.id, order: "single" })));
  });
  const base: MoleculeObject = {
    id: "mol", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms: [], bonds: []
  };
  const molecule = refreshNativeSingleBondGraph(base, atoms, bonds);
  const empty = createEmptyDocument(), pageId = empty.pages[0]!.id;
  // A stored record that is not the engine's, so a Validate that writes shows in the document and the history.
  const stored = { ...molecule, chemistry: { ...molecule.chemistry!, formula: "stored" } };
  return applyPatch(empty, { op: "batch", patches: [
    { op: "addObject", pageId, object: stored }, { op: "setSelection", pageId, objectIds: ["mol"] }
  ] });
}

const molecules = (document: ChemDraftDocument) =>
  document.pages.flatMap(page => page.objects.filter((object): object is MoleculeObject => object.type === "molecule"));

async function settle(host: SessionHost) {
  for (let round = 0; round < 5; round += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  await host.flushFrames();
}
async function until(host: SessionHost, done: () => boolean) {
  for (let round = 0; round < 400 && !done(); round += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  expect(done()).toBe(true);
  await settle(host);
}

// --- the analysis worker and what the document window published ---------------------------------------

/** What the analysis worker is asked. */
const sent: AnalyzeStructureRequest[] = [];

/** The analysis worker, answering with the real engine and the methods the Inspector's first page reads. */
class FakeWorker {
  readonly #listeners = new Set<(event: { data: AnalysisWorkResponse }) => void>();
  addEventListener(type: string, listener: (event: { data: AnalysisWorkResponse }) => void) {
    if (type === "message") this.#listeners.add(listener);
  }
  terminate() {}
  postMessage(message: AnalysisWorkRequest) {
    if (message.kind !== "analyze" || !message.request) return;
    const request = { ...message.request, methodIds: message.request.methodIds ??
      ["rdkit.composition", "rdkit.average-mass", "rdkit.monoisotopic-mass", "rdkit.mz.M+H", "isospec.isotope-envelope", "rdkit.heavy-atom-count"] };
    sent.push(request);
    void (async () => {
      const run = await analyzeStructure(request);
      for (const listener of this.#listeners) listener({ data: { id: message.id, kind: "run", run } });
    })();
  }
}

function recordingClient(): AnalysisClient & { runs: AnalysisRun[] } {
  const client = createAnalysisClient(() => new FakeWorker() as unknown as Worker)!;
  const runs: AnalysisRun[] = [];
  return { ...client, runs, analyze: async (slot, spec, options) => {
    const run = await client.analyze(slot, spec, options);
    runs.push(run);
    return run;
  } };
}

type Inspector = { kind: string; busy: boolean; stale: boolean; report?: AnalysisReport };
const inspectorStates = () => panels.publish.mock.calls
  .map(([payload]) => payload as { panelId: string; content: Inspector })
  .filter(payload => payload.panelId === MOLECULAR_INSPECTOR_WINDOW_ID).map(payload => payload.content);
const shownReport = () => inspectorStates().filter(state => state.report && !state.busy).at(-1)!.report!;
const validationReports = () => panels.publish.mock.calls
  .map(([payload]) => payload as { panelId: string; content: { report: unknown } })
  .filter(payload => payload.panelId === VALIDATION_RESULT_WINDOW_ID).map(payload => JSON.stringify(payload.content.report));

/** The Inspector's pane, rendered as the window shows it, with what its Copy button hands over. */
function renderPane(report: AnalysisReport): { text: string; copied: () => string[]; unmount: () => void } {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const copies: string[] = [];
  act(() => { root.render(<MolecularInspectorPane report={report} onCopy={text => { copies.push(text); return true; }} />); });
  for (const title of ["Copy All analyses as text", "Copy All analyses as Markdown"]) {
    const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(entry => entry.title === title);
    if (button) act(() => button.click());
  }
  return { text: container.textContent ?? "", copied: () => copies, unmount: () => { act(() => root.unmount()); container.remove(); } };
}

const SO2NH_SENTENCE = "SO2NH isn't read as atoms, so formula and mass can't be given.";
/** The numbers the engine gave for this chain before: the formula with the anonymous atom, and F plus Cl. */
const WRONG = [/54\.45/, /ClF/, /\[1\*\]/];

beforeEach(() => {
  panels.open.mockClear();
  panels.publish.mockClear();
  sent.length = 0;
  installDomRdkitLoader();
  engine.client = recordingClient();
});
afterEach(() => { engine.client = undefined; });

describe("a drawing of F-SO2NH-Cl beside a molecule with R1", () => {
  it("names the atoms of the unread group, in the order of the file it sends, and renames only that part", async () => {
    await withSessionHost({ document: chain(["F", "SO2NH", "Cl"], ["C", "C", "R1", "O"]), platform: "macos" }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      expect(sent[0]).toMatchObject({ uncountedLabels: ["SO2NH"], uncountedAtomIndices: [1] });
      // The file's atom 1 (index 1) is the SO2NH placeholder: the atoms are in the order the drawing holds them.
      expect(sent[0]!.value).toMatch(/M {2}V30 2 R# /);
      const ask = (override?: string) => analyzeStructure({ ...sent[0]!, ...(override ? { interpretationOverride: override as never } : {}) });
      const run = await ask("largest-organic-fragment");
      const named = run.interpretations.flatMap(entry => entry.transformations).flatMap(step => [...step.componentsRemoved, ...step.componentsRetained]);
      expect(named.filter(formula => formula.includes("*"))).toEqual(["C2H6O[1*]"]);
      // What the app's own run and the report on screen name: no partial formula for the other part.
      const appRun = (engine.client as ReturnType<typeof recordingClient>).runs.at(-1)!;
      expect(JSON.stringify(appRun)).not.toMatch(/ClF/);
      expect(JSON.stringify(shownReport())).not.toMatch(/ClF/);
      expect(JSON.stringify(shownReport())).toContain("SO2NH isn't read as atoms");
    });
  }, 60_000);
});

describe.each(["macos", "windows"] as const)("a chain with a group that is not read as atoms (%s)", platform => {
  it("gives the Molecular Inspector no formula and no mass, and names SO2NH", async () => {
    await withSessionHost({ document: chain(["F", "SO2NH", "Cl"]), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      // The app asked the engine with the label named.
      expect(sent[0]).toMatchObject({ uncountedLabels: ["SO2NH"] });
      const run = (engine.client as ReturnType<typeof recordingClient>).runs.at(-1)!;
      for (const id of ["rdkit.composition", "rdkit.average-mass", "rdkit.monoisotopic-mass", "rdkit.mz.M+H", "isospec.isotope-envelope"]) {
        expect(run.results.find(result => result.methodId === id), id).toMatchObject({ status: "unsupported" });
      }
      // What the window shows, and what its Copy buttons hand over.
      const report = shownReport();
      const pane = renderPane(report);
      try {
        expect(pane.text).toContain(SO2NH_SENTENCE);
        expect(pane.copied()).toHaveLength(2);
        for (const shown of [pane.text, JSON.stringify(report), ...pane.copied()]) {
          expect(shown).toContain("SO2NH");
          for (const wrong of WRONG) expect(shown).not.toMatch(wrong);
        }
      } finally { pane.unmount(); }
      // The status line names the label too, and no longer says the formula is kept.
      expect(host.status()).toContain(SO2NH_SENTENCE);
      expect(host.status()).not.toContain("formula and properties kept");
    });
  }, 60_000);

  it("gives Validate no formula and no mass, names SO2NH, and writes nothing", async () => {
    await withSessionHost({ document: chain(["F", "SO2NH", "Cl"]), platform }, async host => {
      const before = readState(host);
      await host.command("chemistry.validateSelection");
      await until(host, () => validationReports().length > 0);
      const after = readState(host);
      expect(validationReports()).toHaveLength(1);
      for (const shown of [validationReports()[0]!, after.status]) {
        expect(shown).toContain(SO2NH_SENTENCE);
        for (const wrong of WRONG) expect(shown).not.toMatch(wrong);
      }
      // A formula that is not given is not a check passed: "Not checked", no row for any number, and no success line.
      const report = JSON.parse(validationReports()[0]!) as { sections: { rows?: { label: string; value: string }[] }[] };
      expect(report.sections.flatMap(section => section.rows ?? [])).toEqual([{ label: "Status", value: "Not checked" }]);
      expect(after.status).toBe(SO2NH_SENTENCE);
      // The stored record, the document and its history are as they were.
      expect(molecules(after.document)[0]!.chemistry?.formula).toBe("stored");
      expect(after.document).toEqual(before.document);
      await expectHistory(host, { past: 0, future: 0 });
    });
  }, 60_000);

  it("judges the selected molecule, not the page: the readable one validates, the unread one is not checked", async () => {
    const unread = chain(["F", "SO2NH", "Cl"]);
    const other = molecules(chain(["C", "C", "O"]))[0]!;
    const readable: MoleculeObject = { ...other, id: "other",
      atoms: other.atoms.map(entry => ({ ...entry, id: `o_${entry.id}`, y: entry.y + 300 })),
      bonds: other.bonds.map(entry => ({ ...entry, id: `o_${entry.id}`, fromAtomId: `o_${entry.fromAtomId}`, toAtomId: `o_${entry.toAtomId}` })) };
    const pageId = unread.pages[0]!.id;
    const both = applyPatch(unread, { op: "addObject", pageId, object: readable });
    await withSessionHost({ document: applyPatch(both, { op: "setSelection", pageId, objectIds: ["other"] }), platform }, async host => {
      await host.command("chemistry.validateSelection");
      await until(host, () => validationReports().length > 0);
      expect(host.status()).toContain("Validated C2H6O");
      expect(validationReports()[0]).not.toContain("SO2NH");
      expect(molecules(host.document()).map(molecule => molecule.chemistry?.formula)).toEqual(["stored", "C2H6O"]);
    });
    panels.publish.mockClear();
    await withSessionHost({ document: applyPatch(both, { op: "setSelection", pageId, objectIds: ["mol"] }), platform }, async host => {
      const before = readState(host);
      await host.command("chemistry.validateSelection");
      await until(host, () => validationReports().length > 0);
      expect(host.status()).toBe(SO2NH_SENTENCE);
      expect(readState(host).document).toEqual(before.document);
    });
  }, 60_000);

  it("names every such label of the chain, once each", async () => {
    await withSessionHost({ document: chain(["C", "CONH", "SO2NH", "CONH", "C"]), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      expect(sent[0]!.uncountedLabels).toEqual(["CONH", "SO2NH"]);
      expect(host.status()).toContain("CONH and SO2NH aren't read as atoms, so formula and mass can't be given.");
    });
  }, 60_000);

  it("keeps a variable group's behavior: a formula and a mass, with the placeholder shown", async () => {
    await withSessionHost({ document: chain(["C", "C", "R1"]), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      expect(sent[0]).not.toHaveProperty("uncountedLabels");
      const run = (engine.client as ReturnType<typeof recordingClient>).runs.at(-1)!;
      expect(run.results.find(result => result.methodId === "rdkit.composition")).toMatchObject({ status: "ok", formula: expect.stringContaining("[1*]") as string });
      expect(run.results.find(result => result.methodId === "rdkit.average-mass")).toMatchObject({ status: "ok" });
      expect(host.status()).toContain("formula and properties kept from the drawing");
      expect(host.status()).not.toContain("isn't read as atoms");
    });
  }, 60_000);

  it("validates a variable group as before", async () => {
    await withSessionHost({ document: chain(["C", "C", "R1"]), platform }, async host => {
      await host.command("chemistry.validateSelection");
      await until(host, () => validationReports().length > 0);
      expect(host.status()).toContain("formula and properties kept from the drawing");
      expect(validationReports()[0]).not.toContain("isn't read as atoms");
      expect(validationReports()[0]).toContain("[1*]");
    });
  }, 60_000);
});

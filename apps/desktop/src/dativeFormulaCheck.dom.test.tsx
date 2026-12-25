// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPatch, createEmptyDocument, isDativeBond, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { emptyAnalysisRun, type AnalysisReport, type AnalysisRun } from "@chemdraft/analysis-core";
import { analyzeStructure, type AnalyzeStructureRequest } from "@chemdraft/rdkit-adapter";
import { sourceInterpretation } from "@chemdraft/rdkit-adapter/constants";
import { createAnalysisClient, type AnalysisClient, type AnalysisClientRequestSpec } from "./analysisClient";
import type { AnalysisWorkRequest, AnalysisWorkResponse } from "./analysisWorkerRuntime";
import { refreshNativeSingleBondGraph } from "./documentWorkflow";
import { MOLECULAR_INSPECTOR_WINDOW_ID, VALIDATION_RESULT_WINDOW_ID } from "./plugins/panelBridge";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { expectHistory, readState, withSessionHost } from "./testSupport/sessionAssertions";
import type { SessionHost } from "./testSupport/sessionDrivers";
import { PALETTE_INSPECTOR_ACTION_EVENT } from "./window-manager";

// Where the engine's formula is not the drawing's over a dative bond, Validate and the Molecular Inspector say so and
// give no values. The engine is the real one (RDKit in this process); the Inspector goes through the real analysis
// client and its scheduler, with a worker that answers each request itself, when the test lets it.

const engine = vi.hoisted(() => ({ client: undefined as unknown, stub: undefined as unknown }));
const panels = vi.hoisted(() => ({ open: vi.fn(async (_request: unknown) => undefined), publish: vi.fn(async (_payload: unknown) => undefined) }));
vi.mock("./analysisClient", async original => ({ ...await original<typeof import("./analysisClient")>(),
  analysisClient: () => engine.stub ?? engine.client }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
// The desktop runtime is on, so the document window reconciles its native toolset windows at startup; mocked as in
// MainWindow.validateSelection.dom.test.ts, which also explains why.
vi.mock("./window-manager", async original => ({ ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => true, listToolsetWindowStates: async () => [], openToolsetWindow: vi.fn(async () => ({ open: true })) }));
vi.mock("./plugins/panelBridge", async original => ({ ...await original<typeof import("./plugins/panelBridge")>(),
  openPluginPanelWindow: panels.open, broadcastAnalysisWindowSnapshot: panels.publish }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- the drawings ------------------------------------------------------------------------------------

type Looks = Pick<MoleculeBond, "order" | "display">;
const ARROW: Looks = { order: "single", display: { bondStyle: "dashed", dativeArrow: true } };
const atom = (id: string, element: string, extra: Partial<MoleculeAtom> = {}): MoleculeAtom => ({ id, element, x: 0, y: 0, formalCharge: 0, ...extra });

/** Atoms spread on a zigzag, bonds as "from-to", dative arrows as "donor-acceptor"; the molecule is selected. */
function drawn(atoms: MoleculeAtom[], bonds: string[], arrows: string[], storedFormula?: string, aromatic: string[] = []): ChemDraftDocument {
  const joined = (pair: string, index: number, looks: Looks): MoleculeBond => {
    const [fromAtomId, toAtomId] = pair.split(/[-=]/) as [string, string];
    return { id: `b${index}`, fromAtomId, toAtomId, ...looks };
  };
  const base: MoleculeObject = {
    id: "mol", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms: [], bonds: []
  };
  const molecule = refreshNativeSingleBondGraph(base, atoms.map((entry, index) => ({ ...entry, x: index * 26, y: index % 2 * 15 })), [
    ...bonds.map((pair, index) => joined(pair, index, { order: pair.includes("=") ? "double" : "single" })),
    ...arrows.map((pair, index) => joined(pair, bonds.length + index, ARROW)),
    ...aromatic.map((pair, index) => joined(pair, bonds.length + arrows.length + index, { order: "aromatic" }))
  ]);
  const empty = createEmptyDocument(), pageId = empty.pages[0]!.id;
  // A stored record that is not the engine's, so a Validate that writes shows in the document and the history.
  const stored = storedFormula === undefined ? molecule : { ...molecule, chemistry: { ...molecule.chemistry!, formula: storedFormula } };
  return applyPatch(empty, { op: "batch", patches: [
    { op: "addObject", pageId, object: stored }, { op: "setSelection", pageId, objectIds: ["mol"] }
  ] });
}

/** Germanium(2+) with ammonia: the drawing counts GeH5N, and the engine counts GeH3N whichever way the bond is read. */
const germanium = (storedFormula?: string) => drawn([atom("n", "N"), atom("m", "Ge", { formalCharge: 2 })], [], ["n-m"], storedFormula);
const GERMANIUM_SENTENCE = "The drawing is GeH5N, but the chemistry engine counted GeH3N. No values are given.";
/** Ammonia borane, which the engine counts as the drawing does once the bond is left out. */
const ammoniaBorane = (storedFormula?: string) => drawn([atom("n", "N"), atom("b", "B")], [], ["n-b"], storedFormula);

/**
 * Drawings the analysis hands back to the engine, which reads each as written. The drawing takes a hydrogen off a thiol,
 * a selenol or a pyrrole nitrogen that gives its pair to a metal, and the engine does not, so it counts one more. With
 * the arrow the other way the two agree: methyl thiolate from gold chloride (gold gives the pair) is CH3AuClS.
 */
const methylThiolateFromGoldChloride = (storedFormula?: string) =>
  drawn([atom("c", "C"), atom("s", "S"), atom("au", "Au"), atom("cl", "Cl")], ["c-s", "au-cl"], ["au-s"], storedFormula);
const handedBack = (): [name: string, document: ChemDraftDocument, drawnFormula: string, engineFormula: string][] => [
  ["a thiol to gold", drawn([atom("c", "C"), atom("s", "S"), atom("au", "Au")], ["c-s"], ["s-au"], "stored"), "CH3AuS", "CH4AuS"],
  ["a selenol to zinc", drawn([atom("c", "C"), atom("s", "Se"), atom("zn", "Zn")], ["c-s"], ["s-zn"], "stored"), "CH3SeZn", "CH4SeZn"],
  ["a pyrrole nitrogen to palladium", drawn([atom("n", "N"), atom("c1", "C"), atom("c2", "C"), atom("c3", "C"), atom("c4", "C"), atom("pd", "Pd")],
    ["n-c1", "c1=c2", "c2-c3", "c3=c4", "c4-n"], ["n-pd"], "stored"), "C4H4NPd", "C4H5NPd"],
  // Placeholders of the engine that are not the drawing's: CH2 typed on a ring of type-4 bonds, and aryl beside argon.
  ["a typed CH2 on an aromatic ring", drawn([atom("c0", "CH2", { labelLiteral: true }), ...[1, 2, 3, 4, 5].map(index => atom(`c${index}`, "C")), atom("n", "N"), atom("b", "B")],
    ["c1-n"], ["n-b"], "stored", [0, 1, 2, 3, 4, 5].map(index => `c${index}-c${(index + 1) % 6}`)), "C6H16BN", "C5H9BN[1*]"],
  ["aryl beside argon", drawn([atom("n", "N"), atom("m", "Ge", { formalCharge: 2 }), atom("r", "Ar", { labelLiteral: true }), atom("x", "Ar")],
    ["n-r"], ["n-m"], "stored"), "ArGeH4N", "H2ArGeN[1*]"]
];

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

// --- Validate ----------------------------------------------------------------------------------------

/** Every report the Validation Result window was given, oldest first, as JSON text. */
const validationReports = () => panels.publish.mock.calls
  .map(([payload]) => payload as { panelId: string; content: { report: unknown } })
  .filter(payload => payload.panelId === VALIDATION_RESULT_WINDOW_ID).map(payload => JSON.stringify(payload.content.report));

beforeEach(() => {
  panels.open.mockClear();
  panels.publish.mockClear();
  installDomRdkitLoader();
});
afterEach(() => {
  engine.stub = undefined;
  engine.client = undefined;
});

describe.each(["macos", "windows"] as const)("Validate beside a dative bond (%s)", platform => {
  it("is not checked where the engine's formula is not the drawing's, and writes nothing", async () => {
    await withSessionHost({ document: germanium("stored"), platform }, async host => {
      const before = readState(host);
      await host.command("chemistry.validateSelection");
      await until(host, () => validationReports().length > 0);
      const after = readState(host);
      expect(after.status).toBe(GERMANIUM_SENTENCE);
      expect(validationReports()).toHaveLength(1);
      expect(validationReports()[0]).toContain("Not checked");
      expect(validationReports()[0]).toContain(GERMANIUM_SENTENCE);
      expect(validationReports()[0]).not.toMatch(/Valid"|GeH3N[^.]/);
      // The stored formula, the document, its changed mark and its history are as they were.
      expect(molecules(after.document)[0]!.chemistry?.formula).toBe("stored");
      expect(after.document).toEqual(before.document);
      expect(after.dirty).toBe(before.dirty);
      await expectHistory(host, { past: 0, future: 0 });
    });
  }, 60_000);

  it("validates and writes where the engine's formula is the drawing's", async () => {
    await withSessionHost({ document: ammoniaBorane("stored"), platform }, async host => {
      await host.command("chemistry.validateSelection");
      await until(host, () => molecules(host.document())[0]!.chemistry?.formula === "BH6N");
      expect(host.status()).toContain("Validated BH6N");
      expect(validationReports()[0]).not.toContain("Not checked");
      await expectHistory(host, { past: 1, future: 0 });
    });
  }, 60_000);

  it("validates and writes a drawing handed back to the engine, where the engine's formula is the drawing's", async () => {
    await withSessionHost({ document: methylThiolateFromGoldChloride("stored"), platform }, async host => {
      await host.command("chemistry.validateSelection");
      await until(host, () => molecules(host.document())[0]!.chemistry?.formula === "CH3AuClS");
      expect(molecules(host.document())[0]!.chemistry?.averageMass).toBeCloseTo(279.52, 2);
      expect(host.status()).toContain("Validated CH3AuClS");
      expect(validationReports()[0]).not.toContain("Not checked");
      await expectHistory(host, { past: 1, future: 0 });
    });
  }, 60_000);

  it.each(handedBack())("is not checked for a drawing handed back to the engine, where it counts more or fewer atoms: %s", async (_name, document, drawnFormula, engineFormula) => {
    const sentence = `The drawing is ${drawnFormula}, but the chemistry engine counted ${engineFormula}. No values are given.`;
    await withSessionHost({ document, platform }, async host => {
      const before = readState(host);
      await host.command("chemistry.validateSelection");
      await until(host, () => validationReports().length > 0);
      const after = readState(host);
      expect(after.status).toBe(sentence);
      expect(validationReports()[0]).toContain("Not checked");
      expect(validationReports()[0]).toContain(sentence);
      expect(molecules(after.document)[0]!.chemistry?.formula).toBe("stored");
      expect(after.document).toEqual(before.document);
      await expectHistory(host, { past: 0, future: 0 });
    });
  }, 60_000);
});

// --- the Molecular Inspector -------------------------------------------------------------------------

/** What the analysis worker is asked, and the replies it holds back while `holding` is set. */
const worker = { sent: [] as AnalyzeStructureRequest[], holding: false, held: [] as (() => Promise<void>)[] };

/** The analysis worker, answering with the real engine and only the methods this check reads. */
class FakeWorker {
  readonly #listeners = new Set<(event: { data: AnalysisWorkResponse }) => void>();
  addEventListener(type: string, listener: (event: { data: AnalysisWorkResponse }) => void) {
    if (type === "message") this.#listeners.add(listener);
  }
  terminate() {}
  postMessage(message: AnalysisWorkRequest) {
    if (message.kind !== "analyze" || !message.request) return;
    const request = { ...message.request, methodIds: message.request.methodIds ?? ["rdkit.composition", "rdkit.average-mass"] };
    worker.sent.push(request);
    const reply = async () => {
      const run = await analyzeStructure(request);
      for (const listener of this.#listeners) listener({ data: { id: message.id, kind: "run", run } });
    };
    if (worker.holding) worker.held.push(reply);
    else void reply();
  }
}
const releaseHeld = async (host: SessionHost) => {
  const replies = worker.held.splice(0);
  await act(async () => { for (const reply of replies) await reply(); });
  await settle(host);
};

/** The real client, which also keeps every run it hands back. */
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
const shownReport = () => JSON.stringify(inspectorStates().filter(state => state.report).at(-1)?.report);
const changeInterpretation = (interpretationId?: string) => act(async () => {
  window.dispatchEvent(new CustomEvent(PALETTE_INSPECTOR_ACTION_EVENT, { detail: { kind: "interpretation", interpretationId } }));
});

describe.each(["macos", "windows"] as const)("the Molecular Inspector beside a dative bond (%s)", platform => {
  let client: ReturnType<typeof recordingClient>;
  beforeEach(() => {
    worker.sent.length = 0;
    worker.held.length = 0;
    worker.holding = false;
    client = recordingClient();
    engine.client = client;
  });

  it("gives no values where the engine's formula is not the drawing's, and says why", async () => {
    await withSessionHost({ document: germanium(), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      const run = client.runs.at(-1)!;
      expect(run.status).toBe("unsupported");
      expect(run.results).toEqual([]);
      expect(run.warnings).toEqual([expect.objectContaining({ code: "structure.dative_bond_unsupported", message: GERMANIUM_SENTENCE })]);
      expect(host.status()).toBe(GERMANIUM_SENTENCE);
      expect(shownReport()).toContain(GERMANIUM_SENTENCE);
      expect(inspectorStates().at(-1)).toMatchObject({ busy: false, stale: false });
    });
  }, 60_000);

  it("shows the drawing's formula and mass for a drawing handed back to the engine, where they are the same", async () => {
    await withSessionHost({ document: methylThiolateFromGoldChloride(), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      const run = client.runs.at(-1)!;
      expect(run.results.find(result => result.kind === "composition")).toMatchObject({ status: "ok", formula: "CH3AuClS" });
      expect(run.results.find(result => result.id === "rdkit.average-mass")).toMatchObject({ status: "ok", value: expect.closeTo(279.52, 2) as number });
      expect(run.warnings).toEqual([]);
      expect(host.status()).not.toContain("the chemistry engine counted");
      expect(shownReport()).toContain("CH3AuClS");
    });
  }, 60_000);

  it.each(handedBack())("gives no values for a drawing handed back to the engine, where it counts more or fewer atoms: %s", async (_name, document, drawnFormula, engineFormula) => {
    const sentence = `The drawing is ${drawnFormula}, but the chemistry engine counted ${engineFormula}. No values are given.`;
    await withSessionHost({ document, platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      const run = client.runs.at(-1)!;
      expect(run.status).toBe("unsupported");
      expect(run.results).toEqual([]);
      expect(run.warnings).toEqual([expect.objectContaining({ code: "structure.dative_bond_unsupported", message: sentence })]);
      // The status line goes on to name the placeholder where the drawing has one.
      expect(host.status().split("; 1 placeholder atom")[0]).toBe(sentence);
      expect(shownReport()).toContain(sentence);
    });
  }, 60_000);

  it("gives the same answer when an interpretation of the drawing is asked for", async () => {
    // An acetate beside the germanium adduct: the run for the largest organic fragment holds the acetate's composition
    // alone, and the disagreement is in the other piece, so the drawing's own composition has to be asked for.
    const document = drawn([atom("c1", "C"), atom("c2", "C"), atom("o1", "O"), atom("o2", "O", { formalCharge: -1 }),
      atom("n", "N"), atom("m", "Ge", { formalCharge: 2 })], ["c1-c2", "c2=o1", "c2-o2"], ["n-m"]);
    await withSessionHost({ document, platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      const sentence = "The drawing is C2H8GeNO2, but the chemistry engine counted C2H6GeNO2. No values are given.";
      expect(client.runs.at(-1)!.warnings[0]).toMatchObject({ code: "structure.dative_bond_unsupported", message: sentence });
      const shown = inspectorStates().length;
      await changeInterpretation("largest-organic-fragment");
      await until(host, () => inspectorStates().length > shown && !inspectorStates().at(-1)!.busy);
      const override = worker.sent.filter(request => request.interpretationOverride === "largest-organic-fragment");
      expect(override).toHaveLength(1);
      // That run's composition is the acetate's, not the drawing's.
      const piece = await analyzeStructure({ ...override[0]!, runId: "piece" });
      expect(piece.results.find(result => result.kind === "composition")).toMatchObject({ formula: "C2H3O2" });
      expect(client.runs.at(-1)!.warnings[0]).toMatchObject({ code: "structure.dative_bond_unsupported", message: sentence });
      expect(host.status()).toBe(sentence);
    });
  }, 60_000);

  it("gives the values where the engine's formula is the drawing's, with or without an interpretation", async () => {
    await withSessionHost({ document: ammoniaBorane(), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      const composition = (run: AnalysisRun) => run.results.find(result => result.kind === "composition");
      expect(composition(client.runs.at(-1)!)).toMatchObject({ status: "ok", formula: "BH6N" });
      expect(client.runs.at(-1)!.warnings.map(({ code }) => code)).toEqual(["structure.dative_bond_left_out"]);
      const shown = inspectorStates().length;
      await changeInterpretation("largest-organic-fragment");
      await until(host, () => inspectorStates().length > shown && !inspectorStates().at(-1)!.busy);
      expect(client.runs.at(-1)!.warnings.map(({ code }) => code)).not.toContain("structure.dative_bond_unsupported");
      expect(host.status()).not.toContain("the chemistry engine counted");
    });
  }, 60_000);

  it("never lets a run that was overtaken replace a newer one, and keeps the busy flag right", async () => {
    await withSessionHost({ document: germanium(), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      // One run asked for an interpretation, held at the engine; a second replaces it while it waits.
      worker.holding = true;
      const first = worker.sent.length;
      await changeInterpretation("largest-organic-fragment");
      await settle(host);
      await changeInterpretation("neutral-form");
      await settle(host);
      expect(worker.held).toHaveLength(2);
      expect(inspectorStates().at(-1)!.busy).toBe(true);
      const shown = inspectorStates().length;
      // The older run's reply comes first and is dropped; the busy flag stays up for the newer one.
      const [older, newer] = worker.held.splice(0);
      await act(async () => { await older!(); });
      await settle(host);
      expect(inspectorStates().slice(shown).filter(state => state.report && !state.busy)).toEqual([]);
      expect(inspectorStates().at(-1)!.busy).toBe(true);
      await act(async () => { await newer!(); });
      // The newer run goes on to ask for the drawing's own composition, which is held in turn.
      for (let round = 0; round < 5 && inspectorStates().at(-1)!.busy; round += 1) await releaseHeld(host);
      expect(inspectorStates().at(-1)!.busy).toBe(false);
      expect(host.status()).toBe(GERMANIUM_SENTENCE);
      expect(worker.sent.length - first).toBeGreaterThanOrEqual(3);
    });
  }, 60_000);

  it("drops a run overtaken while it asks for the drawing's own composition", async () => {
    await withSessionHost({ document: germanium(), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      worker.holding = true;
      const first = worker.sent.length;
      await changeInterpretation("largest-organic-fragment");
      await settle(host);
      // Its own run answers, and the run then asks for the drawing's composition, which is held.
      await releaseHeld(host);
      expect(worker.sent.slice(first).map(request => request.methodIds)).toEqual([["rdkit.composition", "rdkit.average-mass"], ["rdkit.composition"]]);
      expect(worker.held).toHaveLength(1);
      const shown = inspectorStates().length;
      await changeInterpretation(undefined);
      await settle(host);
      await releaseHeld(host);
      await until(host, () => !inspectorStates().at(-1)!.busy);
      // Only the newer run showed anything.
      expect(inspectorStates().slice(shown).filter(state => state.report && !state.busy)).toHaveLength(1);
      expect(host.status()).toBe(GERMANIUM_SENTENCE);
    });
  }, 60_000);
});

// --- a label that is not read as atoms, beside a dative bond --------------------------------------------

// With such a label the engine gives no formula, so the dative check has to ask for what the engine counted apart from
// it: a formula that is not given must never pass for a check that passed.

/** Ammonia borane with a dashed (not arrowed) dative bond, beside F-SO2NH-Cl in the same molecule. */
const dashedAmmoniaBoraneBesideSulfonamide = () => {
  const document = drawn([atom("n", "N"), atom("b", "B"), atom("f", "F"), atom("s", "SO2NH", { labelLiteral: true }), atom("cl", "Cl")],
    ["f-s", "s-cl"], ["n-b"], "stored");
  return { ...document, pages: document.pages.map(page => ({ ...page, objects: page.objects.map(object => object.type !== "molecule" ? object
    : { ...object, bonds: object.bonds.map(bond => isDativeBond(bond) ? { ...bond, display: { bondStyle: "dashed" as const } } : bond) }) })) };
};
const DASHED_SENTENCE = "The drawing is BClFH7N2O2S, but the chemistry engine counted H6BClFN[1*]. No values are given.";
/** Gold giving its pair to a sulfur that carries an unreadable label: the engine and the drawing agree on the rest. */
const goldBesideUnreadLabel = () =>
  drawn([atom("au", "Au"), atom("s", "S"), atom("x", "Foo", { labelLiteral: true })], ["s-x"], ["au-s"], "stored");
const FOO_SENTENCE = "Foo isn't read as atoms, so formula and mass can't be given.";

describe.each(["macos", "windows"] as const)("a label not read as atoms beside a dative bond (%s)", platform => {
  beforeEach(() => {
    worker.sent.length = 0;
    worker.held.length = 0;
    worker.holding = false;
    engine.client = recordingClient();
  });

  it.each([
    ["a dashed bond beside SO2NH, where the formulas differ", dashedAmmoniaBoraneBesideSulfonamide, DASHED_SENTENCE],
    ["a metal beside Foo, where the formulas agree on the rest", goldBesideUnreadLabel, FOO_SENTENCE]
  ])("is not checked by Validate, which writes nothing: %s", async (_name, document, sentence) => {
    await withSessionHost({ document: document(), platform }, async host => {
      const before = readState(host);
      await host.command("chemistry.validateSelection");
      await until(host, () => validationReports().length > 0);
      const after = readState(host);
      expect(after.status).toBe(sentence);
      expect(validationReports()).toHaveLength(1);
      expect(validationReports()[0]).toContain("Not checked");
      expect(validationReports()[0]).toContain(sentence);
      expect(validationReports()[0]).not.toMatch(/Valid"/);
      expect(molecules(after.document)[0]!.chemistry?.formula).toBe("stored");
      expect(after.document).toEqual(before.document);
      expect(after.dirty).toBe(before.dirty);
      await expectHistory(host, { past: 0, future: 0 });
    });
  }, 60_000);

  it("gives the Molecular Inspector no values where the formulas differ, by the dative check's own sentence", async () => {
    await withSessionHost({ document: dashedAmmoniaBoraneBesideSulfonamide(), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      expect(host.status().split("; 1 placeholder atom")[0]).toBe(DASHED_SENTENCE);
      expect(shownReport()).toContain(DASHED_SENTENCE);
    });
  }, 60_000);

  it("gives the Molecular Inspector no formula and no mass, naming the label, where they agree on the rest", async () => {
    await withSessionHost({ document: goldBesideUnreadLabel(), platform }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => inspectorStates().some(state => state.report && !state.busy));
      expect(host.status()).toContain(FOO_SENTENCE);
      expect(host.status()).not.toContain("the chemistry engine counted");
      expect(shownReport()).toContain(FOO_SENTENCE);
      expect(shownReport()).not.toMatch(/AuS\[1|"formula":"/);
    });
  }, 60_000);
});

describe("a client that does not say a run was replaced", () => {
  /** Each call waits for the test; `answer` settles it. */
  const calls: { spec: AnalysisClientRequestSpec; answer: (run: AnalysisRun) => void }[] = [];
  beforeEach(() => {
    calls.length = 0;
    engine.stub = { cancel: vi.fn(), analyze: (_slot: string, spec: AnalysisClientRequestSpec) =>
      new Promise<AnalysisRun>(answer => { calls.push({ spec, answer }); }) };
  });
  const engineRun = (value: string) => analyzeStructure({ format: "molfile-v3000", value, runId: "stub",
    startedAt: "2026-12-24T00:00:00.000Z", methodIds: ["rdkit.composition"] });
  /** A run with nothing in it but the sentence it says, so the status line shows whose answer was taken. */
  const saying = (message: string, status: "unsupported" | "cancelled" = "unsupported") => emptyAnalysisRun({ runId: message,
    startedAt: "2026-12-24T00:00:00.000Z", interpretation: sourceInterpretation("molfile-v3000", "x"), status,
    warnings: [{ code: "test.says", severity: "info", message, affectedResultIds: [] }] });

  it("shows the newer run's answer, and the busy flag stays up until it is in", async () => {
    await withSessionHost({ document: germanium(), platform: "macos" }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => calls.length === 1);
      // The first run is answered; the drawing's formula is not the engine's, so the refusal is asked for.
      const answered = await engineRun(calls[0]!.spec.value);
      await act(async () => { calls[0]!.answer(answered); });
      await until(host, () => calls.length === 2);
      expect(calls[1]!.spec).toMatchObject({ refusalReason: GERMANIUM_SENTENCE, refusalCode: "structure.dative_bond_unsupported" });
      // A newer run starts before the refusal comes back, and then the refusal comes back.
      await changeInterpretation(undefined);
      await until(host, () => calls.length === 3);
      const shown = inspectorStates().length;
      await act(async () => { calls[1]!.answer(saying("older refusal")); });
      await settle(host);
      expect(inspectorStates().slice(shown).filter(state => state.report)).toEqual([]);
      expect(inspectorStates().at(-1)!.busy).toBe(true);
      expect(host.status()).toBe("Analyzing structure…");
      // The newer run's own answer is the one shown, and only then is the flag down.
      await act(async () => { calls[2]!.answer(saying("newer run")); });
      await until(host, () => !inspectorStates().at(-1)!.busy);
      expect(host.status()).toBe("newer run");
      expect(shownReport()).toContain("newer run");
      expect(shownReport()).not.toContain("older refusal");
    });
  }, 60_000);

  it("shows nothing of a run that was cancelled when its answer comes", async () => {
    await withSessionHost({ document: germanium(), platform: "macos" }, async host => {
      await host.command("analyze.molecularProperties");
      await until(host, () => calls.length === 1);
      const shown = inspectorStates().length;
      await act(async () => { calls[0]!.answer(saying("cancelled run", "cancelled")); });
      await settle(host);
      expect(inspectorStates().slice(shown).filter(state => state.report)).toEqual([]);
      expect(host.status()).toBe("Analyzing structure…");
    });
  }, 60_000);
});

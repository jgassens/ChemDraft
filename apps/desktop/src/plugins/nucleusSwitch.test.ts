import type { ChemDraftDocument, MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import type { PluginPanelReport } from "@chemdraft/plugin-api";
import { describe, expect, it, vi } from "vitest";

import {
  DOCUMENT_CLOSED_REASON,
  MOLECULE_CHANGED_REASON,
  MOLECULE_GONE_REASON,
  MOLECULE_UNCLEAR_REASON,
  MOST_ERROR_CHARACTERS,
  NEWER_SPECTRUM_REASON,
  NMR_PREDICTOR_PLUGIN_ID,
  NUCLEUS_COMMANDS,
  OTHER_TAB_REASON,
  WRONG_FIGURE_REASON,
  NucleusSwitchController,
  answerNucleusSwitchRequest,
  moleculeElements,
  nucleusFromPanelAction,
  nucleusOptions,
  parseNucleusSwitchView,
  sameNucleusSwitchView,
  shownNucleus,
  type NucleusCommandInfo,
  type NucleusSwitchDeps,
  type ScopedInvocation
} from "./nucleusSwitch";
import { buildPluginSelectionSnapshot, computeObjectFingerprint, pluginFacingStructure, pluginHandedDrawing } from "./selectionSnapshot";

const PANEL = "panel.nmrPredictor.review";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function atom(id: string, element: string, x: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom {
  return { id, element, x, y: 0, formalCharge: 0, ...extra } as MoleculeAtom;
}

function bond(id: string, from: string, to: string): MoleculeBond {
  return { id, fromAtomId: from, toAtomId: to, order: "single" } as MoleculeBond;
}

/** A carbon chain with `label` typed on the end atom, the way a drawn "CF3" or "PPh3" is stored. */
function labelled(id: string, label: string | undefined): MoleculeObject {
  const atoms = [atom("a1", "C", 0), atom("a2", "C", 20), atom("a3", label ?? "C", 40, label ? { labelLiteral: true } : {})];
  return {
    id, type: "molecule", structureFormat: "smiles", structure: "", atoms,
    bonds: [bond("b1", "a1", "a2"), bond("b2", "a2", "a3")]
  } as unknown as MoleculeObject;
}

function documentOf(...molecules: MoleculeObject[]): ChemDraftDocument {
  return {
    id: "doc1",
    selection: { objectIds: [] },
    pages: [{ id: "p1", objects: molecules }]
  } as unknown as ChemDraftDocument;
}

function figureReport(nucleus: string, objectId = "m1", fingerprint = "fp"): PluginPanelReport {
  return {
    title: "NMR Prediction",
    source: { objectId, sourceFingerprint: fingerprint },
    sections: [{ kind: "linkedFigure", spectrum: { nucleus, domain: { min: 0, max: 10 }, peaks: [] } }]
  } as unknown as PluginPanelReport;
}

/** A spectrum of molecule `m1` as `molecules` draw it on the first page. */
function spectrumOf(molecules: MoleculeObject[], nucleus = "1H"): PluginPanelReport {
  return figureReport(nucleus, "m1", computeObjectFingerprint(documentOf(...molecules), "m1") ?? "fp");
}

const pendingReport = { title: "NMR Prediction", sections: [{ kind: "text", body: "Predicting ¹⁹F shifts for the selected structure…" }] } as unknown as PluginPanelReport;
const failedReport = (message: string) => ({
  title: "NMR Prediction", sections: [{ kind: "text", title: "Prediction failed", body: message }]
}) as unknown as PluginPanelReport;

const allCommands = (): Map<string, NucleusCommandInfo> =>
  new Map(Object.values(NUCLEUS_COMMANDS).map((id) => [id, { pluginId: NMR_PREDICTOR_PLUGIN_ID, enabled: true }]));

interface Harness {
  controller: NucleusSwitchController;
  commands: Map<string, NucleusCommandInfo>;
  state: { document: ChemDraftDocument | undefined; tab: string | undefined; key: string; report: PluginPanelReport; tabs: Map<string, ChemDraftDocument> };
  invocations: { commandId: string; scope: ScopedInvocation; warnings: string[]; result: ReturnType<typeof deferred<unknown>> }[];
  /** A report from the plugin's invocation number `index`, as the runtime would route it. */
  show(index: number, report: PluginPanelReport): boolean;
  /** The figure invocation number `index` answers with: of the molecule it was given. */
  answer(index: number, nucleus: string): PluginPanelReport;
  /** The runtime's answer for a report of the panel: shown on the panel, or held back. */
  shown: PluginPanelReport[];
}

function harness(molecules: MoleculeObject[] = [labelled("m1", undefined)], report = spectrumOf(molecules)): Harness {
  const commands = allCommands();
  const state = { document: documentOf(...molecules) as ChemDraftDocument | undefined, tab: "tab-1" as string | undefined, key: "key-1", report, tabs: new Map<string, ChemDraftDocument>() };
  const invocations: Harness["invocations"] = [];
  const shown: PluginPanelReport[] = [];
  const deps: NucleusSwitchDeps = {
    getDocument: () => state.document,
    getActiveTabId: () => state.tab,
    getActiveDocumentKey: () => state.key,
    getDocumentForTab: (tabId) => (tabId === state.tab ? state.document : state.tabs.get(tabId)),
    getCommand: (id) => commands.get(id),
    getPanel: (pluginId, panelId) => (pluginId === NMR_PREDICTOR_PLUGIN_ID && panelId === PANEL ? { report: state.report } : undefined),
    invoke: (commandId, scope, warnings) => {
      const result = deferred<unknown>();
      invocations.push({ commandId, scope, warnings, result });
      return result.promise;
    }
  };
  const controller = new NucleusSwitchController(deps);
  // As after a command that read the molecule on the first page.
  controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1", pageId: "p1" });
  return {
    controller, commands, state, invocations, shown,
    answer(index, nucleus) {
      const [given] = invocations[index]!.scope.selection([]).molecules;
      return figureReport(nucleus, given!.objectId, given!.sourceFingerprint);
    },
    show(index, next) {
      const admitted = invocations[index]!.scope.admit(NMR_PREDICTOR_PLUGIN_ID, PANEL, next);
      if (admitted) {
        shown.push(next);
        state.report = next;
      }
      return admitted;
    }
  };
}

const start = (h: Harness, nucleus: string) => h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, nucleus);
const twoPages = (first: MoleculeObject, second: MoleculeObject) =>
  ({ id: "doc1", selection: { objectIds: [] }, pages: [{ id: "p1", objects: [first] }, { id: "p2", objects: [second] }] }) as unknown as ChemDraftDocument;
const view = (h: Harness) => h.controller.viewFor(NMR_PREDICTOR_PLUGIN_ID, PANEL, h.state.report);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A typed label alone on the page, as a drawn reagent "PPh3" or "PMe3" is stored. */
function freeLabel(id: string, label: string): MoleculeObject {
  return {
    id, type: "molecule", structureFormat: "smiles", structure: "",
    atoms: [atom("a1", label, 0, { labelLiteral: true })], bonds: []
  } as unknown as MoleculeObject;
}

describe("the nuclei the menu lists", () => {
  it.each([
    ["no label", labelled("m1", undefined), ["1H", "13C"]],
    ["a drawn CF3", labelled("m1", "CF3"), ["1H", "13C", "19F"]],
    ["a drawn OTf", labelled("m1", "OTf"), ["1H", "13C", "19F"]],
    ["a drawn PPh3", freeLabel("m1", "PPh3"), ["1H", "13C", "31P"]],
    ["a drawn PMe3", freeLabel("m1", "PMe3"), ["1H", "13C", "31P"]],
    // The drawing flags this group as invalid valence and counts nothing for it, so no nucleus is offered for it.
    ["a PPh3 bonded to carbon, which the drawing does not count", labelled("m1", "PPh3"), ["1H", "13C"]]
  ])("%s", (_name, molecule, expected) => {
    expect(nucleusOptions(molecule, (id) => allCommands().get(id))).toEqual(expected);
  });

  it("lists F and P together, in the menu's order", () => {
    const molecule = labelled("m1", "CF3");
    molecule.atoms[0] = atom("a1", "P", 0);
    expect(nucleusOptions(molecule, (id) => allCommands().get(id))).toEqual(["1H", "13C", "19F", "31P"]);
  });

  it("reads the elements from the molecule's formula, not from any figure", () => {
    expect([...moleculeElements(labelled("m1", "CF3"))].sort()).toContain("F");
    expect(moleculeElements(labelled("m2", undefined)).has("F")).toBe(false);
  });

  it("leaves out a nucleus whose command an older plugin version does not register", () => {
    const commands = allCommands();
    commands.delete(NUCLEUS_COMMANDS["19F"]);
    expect(nucleusOptions(labelled("m1", "CF3"), (id) => commands.get(id))).toEqual(["1H", "13C"]);
  });

  it("leaves out a command the plugin has disabled", () => {
    const commands = allCommands();
    commands.set(NUCLEUS_COMMANDS["13C"], { pluginId: NMR_PREDICTOR_PLUGIN_ID, enabled: false });
    expect(nucleusOptions(labelled("m1", undefined), (id) => commands.get(id))).toEqual(["1H"]);
  });

  it("does not count another plugin's command that has the same name", () => {
    const commands = new Map<string, NucleusCommandInfo>(
      Object.values(NUCLEUS_COMMANDS).map((id) => [id, { pluginId: "org.example.other", enabled: true }])
    );
    expect(nucleusOptions(labelled("m1", "CF3"), (id) => commands.get(id))).toEqual([]);
  });

  it("offers no menu for another plugin's panel, a report without one figure, or fewer than two nuclei", () => {
    const h = harness([labelled("m1", undefined)]);
    expect(h.controller.viewFor("org.example.other", PANEL, h.state.report)).toBeUndefined();
    expect(h.controller.viewFor(NMR_PREDICTOR_PLUGIN_ID, PANEL, pendingReport)).toBeUndefined();
    const two = { ...h.state.report, sections: [...h.state.report.sections, ...h.state.report.sections] } as PluginPanelReport;
    expect(h.controller.viewFor(NMR_PREDICTOR_PLUGIN_ID, PANEL, two)).toBeUndefined();
    h.commands.delete(NUCLEUS_COMMANDS["13C"]);
    expect(view(h)).toBeUndefined();
  });

  it("shows the nucleus of the figure as the chosen one", () => {
    const h = harness([labelled("m1", "CF3")], spectrumOf([labelled("m1", "CF3")], "19F"));
    expect(view(h)).toEqual({ options: ["1H", "13C", "19F"], selected: "19F", busy: false });
  });
});

describe("window messages", () => {
  it("accepts only the nucleus message, never a command id", () => {
    const message = { sectionId: "nucleus-switch", control: "select", controlId: "nucleus", selected: "19F" };
    expect(nucleusFromPanelAction(message)).toBe("19F");
    expect(nucleusFromPanelAction({ ...message, selected: "17O" })).toBeUndefined();
    expect(nucleusFromPanelAction({ ...message, selected: undefined })).toBeUndefined();
    expect(nucleusFromPanelAction({ ...message, control: "button" })).toBeUndefined();
    expect(nucleusFromPanelAction({ ...message, sectionId: "composer" })).toBeUndefined();
    expect(nucleusFromPanelAction({ ...message, text: "x" })).toBeUndefined();
    expect(nucleusFromPanelAction(null)).toBeUndefined();
    expect(nucleusFromPanelAction("19F")).toBeUndefined();
    const withCommand = { ...message, commandId: "core.document.close" };
    const h = harness([labelled("m1", "CF3")]);
    expect(answerNucleusSwitchRequest(h.controller, { pluginId: NMR_PREDICTOR_PLUGIN_ID, panelId: PANEL }, withCommand)).toEqual({ ok: true });
    expect(h.invocations.map((call) => call.commandId)).toEqual([NUCLEUS_COMMANDS["19F"]]);
  });

  it("takes a report number that is a whole number, and nothing else in its place", () => {
    const message = { sectionId: "nucleus-switch", control: "select", controlId: "nucleus", selected: "19F" };
    expect(nucleusFromPanelAction({ ...message, reportRevision: 3 })).toBe("19F");
    for (const reportRevision of ["3", 1.5, -1, Number.NaN, null, {}]) {
      expect(nucleusFromPanelAction({ ...message, reportRevision }), String(reportRevision)).toBeUndefined();
    }
  });

  it("refuses a choice whose number is not the current report's, or that has none", () => {
    const message = { sectionId: "nucleus-switch", control: "select", controlId: "nucleus", selected: "13C" };
    const h = harness();
    const answer = (request: object, reportRevision: number | undefined) =>
      answerNucleusSwitchRequest(h.controller, { pluginId: NMR_PREDICTOR_PLUGIN_ID, panelId: PANEL }, request, { reportRevision });
    const refused = { ok: false, reason: NEWER_SPECTRUM_REASON };
    expect(answer({ ...message, reportRevision: 3 }, 4)).toEqual(refused);
    expect(answer(message, 4)).toEqual(refused);
    // The current report has not been sent out yet, so no view can be showing it.
    expect(answer({ ...message, reportRevision: 4 }, undefined)).toEqual(refused);
    expect(answer(message, undefined)).toEqual(refused);
    expect(h.invocations).toHaveLength(0);
    expect(answer({ ...message, reportRevision: 4 }, 4)).toEqual({ ok: true });
    expect(h.invocations.map((call) => call.commandId)).toEqual([NUCLEUS_COMMANDS["13C"]]);
  });

  it("drops a malformed menu from a message and keeps a good one", () => {
    const good = { options: ["1H", "19F"], selected: "19F", busy: true, error: "why" };
    expect(parseNucleusSwitchView(good)).toEqual(good);
    for (const bad of [null, "x", {}, { ...good, options: [] }, { ...good, options: ["1H", "99Z"] }, { ...good, selected: "13C" },
      { ...good, busy: "yes" }, { ...good, error: 4 }, { ...good, options: ["1H", "1H"] }]) {
      expect(parseNucleusSwitchView(bad)).toBeUndefined();
    }
  });

  it("refuses a message for a panel that is not this plugin's, closed, or without a menu", () => {
    const h = harness();
    expect(h.controller.start("org.example.other", PANEL, "13C")).toMatchObject({ ok: false });
    expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, "panel.other", "13C")).toMatchObject({ ok: false });
    expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F")).toMatchObject({ ok: false });
    expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "nonsense")).toMatchObject({ ok: false });
    expect(h.invocations).toHaveLength(0);
  });
});

describe("one switch", () => {
  it("runs the plugin's command for the nucleus, keeps the old spectrum, and takes the new one", async () => {
    const h = harness([labelled("m1", "CF3")]);
    const seen: string[] = [];
    h.controller.subscribe(() => seen.push(JSON.stringify(view(h))));
    expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F")).toEqual({ ok: true });
    expect(h.invocations.map((call) => call.commandId)).toEqual([NUCLEUS_COMMANDS["19F"]]);
    expect(view(h)).toMatchObject({ selected: "19F", busy: true });
    // The plugin shows "Predicting…" first: it never reaches the window.
    expect(h.show(0, pendingReport)).toBe(false);
    expect(h.shown).toEqual([]);
    expect(view(h)).toMatchObject({ selected: "19F", busy: true });
    const next = h.answer(0, "19F");
    expect(h.show(0, next)).toBe(true);
    h.invocations[0]!.result.resolve({ ok: true });
    await flush();
    expect(h.shown).toEqual([next]);
    expect(view(h)).toEqual({ options: ["1H", "13C", "19F"], selected: "19F", busy: false });
    expect(seen.length).toBeGreaterThan(1);
  });

  it("gives the invocation a selection that holds just the molecule, whatever else is selected", () => {
    const first = labelled("m1", undefined);
    const second = labelled("m2", undefined);
    const h = harness([first, second]);
    // The document's own selection names the other molecule.
    h.state.document = { ...h.state.document!, selection: { objectIds: ["m2"] } } as ChemDraftDocument;
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    const warnings: string[] = [];
    const snapshot = h.invocations[0]!.scope.selection(warnings);
    expect(snapshot.objectIds).toEqual(["m1"]);
    expect(snapshot.molecules.map((molecule) => molecule.objectId)).toEqual(["m1"]);
    expect(h.state.document!.selection.objectIds).toEqual(["m2"]);
  });

  it("reads the molecule as it was when the choice was made, whatever is changed before the plugin reads", () => {
    const h = harness([labelled("m1", "CF3")]);
    const drawn = computeObjectFingerprint(h.state.document!, "m1");
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    // Edited again, and then deleted, before the plugin reads: the run keeps what was chosen.
    h.state.document = documentOf(labelled("m1", "OTf"));
    expect(h.invocations[0]!.scope.selection([]).molecules.map((entry) => entry.sourceFingerprint)).toEqual([drawn]);
    h.state.document = documentOf(labelled("m2", undefined));
    expect(h.invocations[0]!.scope.selection([]).molecules.map((entry) => [entry.objectId, entry.sourceFingerprint])).toEqual([["m1", drawn]]);
  });

  it("reads the molecule of the document it was started in after another tab opened", () => {
    const h = harness([labelled("m1", undefined)]);
    const drawn = computeObjectFingerprint(h.state.document!, "m1");
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    h.state.tab = "tab-2";
    h.state.key = "key-2";
    h.state.document = { ...documentOf(labelled("m1", "CF3")), id: "doc2" } as ChemDraftDocument;
    const [given] = h.invocations[0]!.scope.selection([]).molecules;
    expect([given!.documentId, given!.sourceFingerprint]).toEqual(["doc1", drawn]);
  });

  it("clears a failure line when the same nucleus is chosen again, without a run", () => {
    const h = harness();
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    h.invocations[0]!.result.resolve({ ok: false, error: { code: "x", message: "No model." } });
    return flush().then(() => {
      expect(view(h)?.error).toBe("No model.");
      expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "1H")).toEqual({ ok: true });
      expect(view(h)?.error).toBeUndefined();
      expect(h.invocations).toHaveLength(1);
    });
  });
});

describe("a switch that does not end in a spectrum", () => {
  it("keeps the old spectrum and says why in the plugin's words when the command fails", async () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    h.show(0, pendingReport);
    h.show(0, failedReport("Fluorine is not predicted here. (PROVIDER_FAILURE)"));
    h.invocations[0]!.result.resolve({ ok: false, error: { code: "PROVIDER_FAILURE", message: "Fluorine is not predicted here." } });
    await flush();
    expect(h.shown).toEqual([]);
    expect(view(h)).toEqual({ options: ["1H", "13C", "19F"], selected: "1H", busy: false, error: "Prediction failed: Fluorine is not predicted here. (PROVIDER_FAILURE)" });
    expect(h.state.report).toEqual(spectrumOf([labelled("m1", "CF3")]));
  });

  it("says why when the command ends without a figure, from the last report it showed", async () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    h.show(0, pendingReport);
    h.show(0, { title: "NMR Prediction", sections: [{ kind: "text", title: "Notices", body: "• No fluorine environment matched." }] } as unknown as PluginPanelReport);
    h.invocations[0]!.result.resolve({ ok: true });
    await flush();
    expect(view(h)).toMatchObject({ selected: "1H", busy: false, error: "Notices: • No fluorine environment matched." });
  });

  it("goes back to the old nucleus and says so when the command throws", async () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    h.invocations[0]!.result.reject(new Error("The plugin's worker stopped."));
    await flush();
    expect(view(h)).toMatchObject({ selected: "1H", busy: false, error: "The plugin's worker stopped." });
  });

  it("is not left busy when the host refuses the command before it runs", async () => {
    const commands = allCommands();
    const document = documentOf(labelled("m1", "CF3"));
    const report = spectrumOf([labelled("m1", "CF3")]);
    const controller = new NucleusSwitchController({
      getDocument: () => document, getActiveTabId: () => "tab-1", getActiveDocumentKey: () => "key-1", getCommand: (id) => commands.get(id),
      getPanel: () => ({ report }),
      invoke: () => { throw new Error("Permission denied."); }
    });
    controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1", pageId: "p1" });
    expect(controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F")).toEqual({ ok: true });
    await flush();
    expect(controller.viewFor(NMR_PREDICTOR_PLUGIN_ID, PANEL, report, document)).toMatchObject({ busy: false, error: "Permission denied." });
  });

  it("dismisses the line by the next choice", async () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    h.invocations[0]!.result.reject(new Error("Nope."));
    await flush();
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    expect(view(h)).toMatchObject({ selected: "13C", busy: true });
    expect(view(h)?.error).toBeUndefined();
  });

  it("dismisses the line by a run from elsewhere, and ends a running switch the same way", async () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    h.invocations[0]!.result.reject(new Error("Nope."));
    await flush();
    expect(view(h)?.error).toBe("Nope.");
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1" });
    expect(view(h)?.error).toBeUndefined();

    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1" });
    expect(view(h)).toMatchObject({ selected: "1H", busy: false });
    // What the ended switch's command shows afterwards is held back; the foreign run's reports are not this one's to hold.
    expect(h.show(0, figureReport("13C"))).toBe(false);
    h.invocations[0]!.result.resolve({ ok: true });
    await flush();
    expect(view(h)?.error).toBeUndefined();
  });

  it("ends when the window closes, and its late reports and failure show nothing", async () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    h.controller.panelClosed(NMR_PREDICTOR_PLUGIN_ID, PANEL);
    expect(h.show(0, figureReport("19F"))).toBe(false);
    h.invocations[0]!.result.resolve({ ok: false, error: { message: "Prediction was cancelled." } });
    await flush();
    expect(view(h)).toMatchObject({ busy: false });
    expect(view(h)?.error).toBeUndefined();
  });
});

describe("two quick choices", () => {
  it("lets the last one win and holds back every report of the first", async () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    expect(view(h)).toMatchObject({ selected: "13C", busy: true });
    expect(h.show(0, figureReport("19F"))).toBe(false);
    expect(h.show(1, pendingReport)).toBe(false);
    // The plugin cancels the first run when the second starts.
    h.invocations[0]!.result.resolve({ ok: false, error: { message: "Prediction was cancelled." } });
    await flush();
    expect(view(h)).toMatchObject({ selected: "13C", busy: true });
    expect(view(h)?.error).toBeUndefined();
    const second = h.answer(1, "13C");
    expect(h.show(1, second)).toBe(true);
    expect(h.shown).toEqual([second]);
    expect(view(h)).toMatchObject({ selected: "13C", busy: false });
  });

  it("gives up a running switch, without a new run, when the shown nucleus is chosen again", () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "1H")).toEqual({ ok: true });
    expect(view(h)).toMatchObject({ selected: "1H", busy: false });
    expect(h.invocations).toHaveLength(1);
    expect(h.show(0, figureReport("19F"))).toBe(false);
  });
});

describe("when the molecule is not there to predict", () => {
  it("refuses when it was deleted, and runs nothing on what is selected now", () => {
    const h = harness([labelled("m1", "CF3")]);
    h.state.document = { ...documentOf(labelled("m2", undefined)), selection: { objectIds: ["m2"] } } as ChemDraftDocument;
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
    expect(h.invocations).toHaveLength(0);
    expect(view(h)).toEqual({ options: ["1H", "13C"], selected: "1H", busy: false });
  });

  it("keeps the menu of a fluorine figure whose molecule is gone, so the refusal has a place", () => {
    const h = harness([labelled("m2", undefined)], figureReport("19F"));
    expect(view(h)).toEqual({ options: ["1H", "13C", "19F"], selected: "19F", busy: false });
    expect(start(h, "1H")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
  });

  it("refuses in another tab, even for a molecule of the same id there, and works again in its own", () => {
    const h = harness([labelled("m1", "CF3")]);
    const own = h.state.document!;
    h.state.tabs.set("tab-1", own);
    h.state.tab = "tab-2";
    h.state.key = "key-2";
    h.state.document = documentOf(labelled("m1", undefined));
    // The menu lists what the spectrum's own molecule has, not the other document's.
    expect(view(h)?.options).toEqual(["1H", "13C", "19F"]);
    expect(start(h, "19F")).toEqual({ ok: false, reason: OTHER_TAB_REASON });
    expect(h.invocations).toHaveLength(0);
    h.state.tab = "tab-1";
    h.state.key = "key-1";
    h.state.document = own;
    expect(start(h, "19F")).toEqual({ ok: true });
  });

  it("says the molecule is gone, not to open its tab, once that tab is closed", () => {
    const h = harness([labelled("m1", undefined)]);
    h.state.tab = "tab-2";
    h.state.key = "key-2";
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
  });

  it("refuses when another file replaced the document in the same tab", () => {
    const h = harness([labelled("m1", undefined)]);
    h.state.key = "key-of-the-new-file";
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
    expect(h.invocations).toHaveLength(0);
  });

  it("refuses when the report names no molecule", () => {
    const h = harness([labelled("m1", undefined)], { ...figureReport("1H"), source: undefined } as PluginPanelReport);
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
    expect(h.invocations).toHaveLength(0);
  });

  it("ends a running switch when the next choice is refused", () => {
    const h = harness([labelled("m1", "CF3")]);
    start(h, "19F");
    const late = h.answer(0, "19F");
    h.state.document = documentOf();
    expect(start(h, "13C")).toMatchObject({ ok: false });
    expect(view(h)).toMatchObject({ selected: "1H", busy: false });
    expect(h.show(0, late)).toBe(false);
  });

  it("takes the report's page when two pages hold the same object id", () => {
    const document = twoPages(labelled("m1", undefined), labelled("m1", "CF3"));
    const [entry] = buildPluginSelectionSnapshot({ ...document, selection: { objectIds: ["m1"], pageId: "p2" } } as ChemDraftDocument).molecules;
    const h = harness([], figureReport("1H", "m1", entry!.sourceFingerprint));
    h.state.document = document;
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1", pageId: "p2" });
    expect(view(h)?.options).toEqual(["1H", "13C", "19F"]);
    expect(start(h, "13C")).toEqual({ ok: true });
    expect(h.invocations[0]!.scope.selection([]).molecules.map((entry) => entry.pageId)).toEqual(["p2"]);
    // Gone from its own page, the one on the other page is not taken for it.
    h.state.document = documentOf(labelled("m1", undefined));
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1", pageId: "p2" });
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
  });

  it("does not take another page's molecule of that id for a deleted one when the page is not known", () => {
    // The report's molecule was on the second page and has been deleted; the first holds another one with its id.
    const reported = twoPages(labelled("m9", undefined), labelled("m1", "CF3"));
    const [gone] = buildPluginSelectionSnapshot({ ...reported, selection: { objectIds: ["m1"], pageId: "p2" } } as ChemDraftDocument).molecules;
    const h = harness([labelled("m1", undefined)], figureReport("1H", "m1", gone!.sourceFingerprint));
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1" });
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
    expect(h.invocations).toHaveLength(0);
  });

  it("does not predict another molecule that was given the id of a deleted one", () => {
    const h = harness([labelled("m1", undefined)]);
    const own = h.state.document!;
    h.state.document = documentOf();
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
    // A molecule placed afterwards gets the id that is free again.
    h.state.document = documentOf(labelled("m1", "CF3"));
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_CHANGED_REASON });
    expect(view(h)?.options).toEqual(["1H", "13C"]);
    expect(h.invocations).toHaveLength(0);
    h.state.document = own;
    expect(start(h, "13C")).toEqual({ ok: true });
  });

  it.each([["known", "p1", MOLECULE_CHANGED_REASON], ["not known", undefined, MOLECULE_GONE_REASON]])(
    "refuses an edited molecule with its page %s, and takes it again after Undo", (_name, pageId, reason) => {
      const h = harness([labelled("m1", undefined)]);
      const own = h.state.document!;
      h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1", pageId });
      h.state.document = documentOf(labelled("m1", "OH"));
      expect(start(h, "13C")).toEqual({ ok: false, reason });
      expect(h.invocations).toHaveLength(0);
      h.state.document = own;
      expect(start(h, "13C")).toEqual({ ok: true });
    });

  it("still takes a molecule that was moved, turned or recolored", () => {
    const h = harness([labelled("m1", undefined)]);
    const before = labelled("m1", undefined);
    // A quarter turn and a shift, with the object's own box and colors.
    h.state.document = documentOf({
      ...before, x: 300, y: 80, rotation: 90, style: { bondColor: "#ff0000", atomLabelColor: "#ff0000" },
      atoms: before.atoms.map((entry) => ({ ...entry, x: 300 - entry.y, y: 80 + entry.x }))
    } as unknown as MoleculeObject);
    expect(start(h, "13C")).toEqual({ ok: true });
  });

  it("keeps the running and the shown nucleus in the menu when the element they need is removed", async () => {
    const h = harness([labelled("m1", "CF3")]);
    const own = h.state.document!;
    start(h, "19F");
    const next = h.answer(0, "19F");
    h.state.document = documentOf(labelled("m1", undefined));
    expect(view(h)).toEqual({ options: ["1H", "13C", "19F"], selected: "19F", busy: true });
    expect(parseNucleusSwitchView(view(h))).toEqual(view(h));
    expect(h.show(0, next)).toBe(true);
    h.invocations[0]!.result.resolve({ ok: true });
    await flush();
    expect(view(h)).toEqual({ options: ["1H", "13C", "19F"], selected: "19F", busy: false });
    // The molecule is no longer the one of that spectrum until the edit is undone.
    expect(start(h, "1H")).toEqual({ ok: false, reason: MOLECULE_CHANGED_REASON });
    h.state.document = own;
    start(h, "1H");
    expect(view(h)).toEqual({ options: ["1H", "13C", "19F"], selected: "1H", busy: true });
  });

  it("tells two pages apart by the report's fingerprint, and refuses when nothing does", () => {
    const document = twoPages(labelled("m1", undefined), labelled("m1", undefined));
    const second = buildPluginSelectionSnapshot({ ...document, selection: { objectIds: ["m1"], pageId: "p2" } } as ChemDraftDocument).molecules[0]!;
    const known = harness([], figureReport("1H", "m1", second.sourceFingerprint));
    known.state.document = document;
    known.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1" });
    expect(start(known, "13C")).toEqual({ ok: true });
    expect(known.invocations[0]!.scope.selection([]).molecules.map((entry) => entry.pageId)).toEqual(["p2"]);
    const unknown = harness([], figureReport("1H"));
    unknown.state.document = document;
    unknown.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1" });
    expect(start(unknown, "13C")).toEqual({ ok: false, reason: MOLECULE_UNCLEAR_REASON });
    expect(unknown.invocations).toHaveLength(0);
  });
});

describe("a molecule that only looks different from the one predicted", () => {
  /** The chain with its second bond drawn bold: the same chemistry under another fingerprint. */
  const bold = (molecule: MoleculeObject): MoleculeObject => ({
    ...molecule,
    bonds: molecule.bonds.map((entry) => (entry.id === "b2" ? { ...entry, display: { bondStyle: "bold" as const } } : entry))
  });
  const origin = { tabId: "tab-1", documentKey: "key-1", pageId: "p1" };
  /** As the Analyze menu does it: the report is taken while the molecule is as predicted. */
  const taken = (molecule = labelled("m1", undefined)) => {
    const h = harness([molecule]);
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, origin, h.state.report);
    return h;
  };

  it("is predicted when it is the chemistry the report was taken from, and not otherwise", () => {
    const h = taken();
    h.state.document = documentOf(bold(labelled("m1", "OH")));
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_CHANGED_REASON });
    expect(h.invocations).toHaveLength(0);
    h.state.document = documentOf(bold(labelled("m1", undefined)));
    expect(start(h, "13C")).toEqual({ ok: true });
    // The run is given the molecule as it is drawn now.
    const [given] = h.invocations[0]!.scope.selection([]).molecules;
    expect(given!.sourceFingerprint).toBe(computeObjectFingerprint(h.state.document, "m1"));
  });

  it("keeps the molecule of an admitted run for the next choice", () => {
    const h = taken();
    h.state.document = documentOf(bold(labelled("m1", undefined)));
    start(h, "13C");
    expect(h.show(0, h.answer(0, "13C"))).toBe(true);
    // Another look again, compared with what the run was given.
    h.state.document = documentOf(labelled("m1", undefined));
    expect(start(h, "1H")).toEqual({ ok: true });
  });

  it("is refused when the report was already out of date as it was taken", () => {
    const h = harness([labelled("m1", undefined)]);
    h.state.document = documentOf(labelled("m1", "OH"));
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, origin, h.state.report);
    h.state.document = documentOf(bold(labelled("m1", undefined)));
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_CHANGED_REASON });
  });

  it("is refused for a report other than the one the molecule was kept for", () => {
    const h = taken();
    h.state.document = documentOf(bold(labelled("m1", undefined)));
    h.state.report = figureReport("1H", "m1", "of another drawing");
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_CHANGED_REASON });
  });

  it("is not looked for on another page, nor where the page is not known", () => {
    const h = harness([labelled("m1", undefined)]);
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1" }, h.state.report);
    h.state.document = documentOf(bold(labelled("m1", undefined)));
    expect(start(h, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
    const known = taken();
    known.state.document = twoPages(labelled("m1", "OH"), bold(labelled("m1", undefined)));
    expect(start(known, "13C")).toEqual({ ok: false, reason: MOLECULE_CHANGED_REASON });
  });
});

describe("the figure a run may show", () => {
  it.each([
    ["another nucleus", (right: PluginPanelReport) => figureReport("1H", right.source!.objectId, right.source!.sourceFingerprint)],
    ["another molecule", (right: PluginPanelReport) => figureReport("13C", "m2", right.source!.sourceFingerprint)],
    ["the same id with another structure", () => figureReport("13C", "m1", "other")],
    ["no molecule", () => ({ ...figureReport("13C"), source: undefined }) as PluginPanelReport]
  ])("is not one of %s: the run ends with a line", async (_name, wrong) => {
    const h = harness([labelled("m1", undefined), labelled("m2", undefined)]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    const right = h.answer(0, "13C");
    expect(h.show(0, wrong(right))).toBe(false);
    expect(view(h)).toEqual({ options: ["1H", "13C"], selected: "1H", busy: false, error: WRONG_FIGURE_REASON });
    h.invocations[0]!.result.resolve({ ok: true });
    await flush();
    expect(view(h)?.error).toBe(WRONG_FIGURE_REASON);
    expect(h.shown).toEqual([]);
  });

  it("does not come any more once the molecule's document was closed", async () => {
    const h = harness([labelled("m1", undefined)]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    const late = h.answer(0, "13C");
    h.controller.documentClosed("key-of-another-tab");
    expect(view(h)).toMatchObject({ busy: true });
    h.state.tab = "tab-2";
    h.state.key = "key-2";
    h.controller.documentClosed("key-1");
    expect(view(h)).toMatchObject({ selected: "1H", busy: false, error: DOCUMENT_CLOSED_REASON });
    expect(h.show(0, late)).toBe(false);
    h.invocations[0]!.result.resolve({ ok: true });
    await flush();
    expect(view(h)?.error).toBe(DOCUMENT_CLOSED_REASON);
    expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
  });
});

describe("selection warnings and the end of a run", () => {
  it("tells the status line what the molecule's snapshot could not carry once the spectrum is shown", async () => {
    const h = harness([labelled("m1", undefined)]);
    const status = vi.fn();
    h.controller.setStatusSink(status);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    h.invocations[0]!.warnings.push("A bond was flattened.", "A bond was flattened.");
    h.show(0, h.answer(0, "13C"));
    h.invocations[0]!.result.resolve({ ok: true });
    await flush();
    expect(status).toHaveBeenCalledWith("A bond was flattened.");
  });

  const message = (...sections: unknown[]) => ({ title: "NMR Prediction", sections }) as unknown as PluginPanelReport;

  const endedWith = async (reports: PluginPanelReport[], result: unknown) => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    for (const report of reports) h.show(0, report);
    if (result instanceof Error) h.invocations[0]!.result.reject(result);
    else h.invocations[0]!.result.resolve(result);
    await flush();
    return view(h)?.error;
  };

  const pendingWithSource = message(
    { kind: "text", body: "Predicting ¹⁹F shifts for the selected structure…" }, { kind: "keyValue", title: "Source", rows: [{ label: "Object", value: "m1" }] }
  );

  it("explains an empty report with every text, notice and key-value line, in order", async () => {
    expect(await endedWith([], { ok: true })).toBe("The prediction finished without a spectrum.");
    expect(await endedWith([message({ kind: "keyValue", rows: [] })], { ok: true })).toBe("The prediction finished without a spectrum.");
    expect(await endedWith([message(
      { kind: "keyValue", title: "Prediction", rows: [{ label: "Method", value: "HOSE" }, { label: "Resonances", value: "0" }] },
      { kind: "text", body: "No ¹⁹F shift is shown." },
      { kind: "text", title: "Notices", body: "• First.\n• Second." },
      { kind: "text", body: "See the notices." }
    )], { ok: true })).toBe("Prediction\nMethod: HOSE\nResonances: 0\nNo ¹⁹F shift is shown.\nNotices: • First.\n• Second.\nSee the notices.");
    expect(shownNucleus(figureReport("99Z"))).toBeUndefined();
  });

  it("does not take the sign of work under way for an explanation", async () => {
    expect(await endedWith([pendingWithSource], { ok: true })).toBe("The prediction finished without a spectrum.");
    expect(await endedWith([pendingWithSource, message({ kind: "text", body: "Done." })], { ok: true })).toBe("Done.");
  });

  it("keeps a key-value line of a final report that still says it is predicting", async () => {
    const final = message(
      { kind: "text", body: "Predicting ¹⁹F shifts for the selected structure…" },
      { kind: "keyValue", title: "Source", rows: [{ label: "Object", value: "m1" }] },
      { kind: "keyValue", rows: [{ label: "Model", value: "Calibration file missing" }] }
    );
    expect(await endedWith([pendingWithSource, final], { ok: true })).toBe("Model: Calibration file missing");
    expect(await endedWith([final], { ok: false, error: { message: "No prediction." } })).toBe("Model: Calibration file missing\nNo prediction.");
  });

  it("keeps a held warning when the figure that follows is not the one asked for", async () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    h.show(0, message({ kind: "text", body: "Predicting ¹⁹F shifts…" }, { kind: "text", title: "Notices", body: "• Label R1 was ignored." }));
    expect(h.show(0, h.answer(0, "1H"))).toBe(false);
    const line = `Notices: • Label R1 was ignored.\n${WRONG_FIGURE_REASON}`;
    expect(view(h)).toMatchObject({ selected: "1H", busy: false, error: line });
    h.invocations[0]!.result.resolve({ ok: true });
    await flush();
    expect(view(h)?.error).toBe(line);
  });

  it("adds the warnings of earlier messages that the last one does not repeat", async () => {
    expect(await endedWith([
      message({ kind: "text", body: "Predicting ¹⁹F shifts…" }, { kind: "text", title: "Notices", body: "• Label R1 was ignored.\n• The model is missing." }),
      message({ kind: "text", title: "Prediction failed", body: "The model is missing." }, { kind: "keyValue", rows: [{ label: "Object", value: "m1" }] })
    ], { ok: true })).toBe("Prediction failed: The model is missing.\nObject: m1\nNotices: • Label R1 was ignored.\n• The model is missing.");
  });

  it("keeps the explanation and the error message, and neither twice", async () => {
    const failed = failedReport("The model is missing. (NO_MODEL)");
    expect(await endedWith([failed], { ok: false, error: { code: "NO_MODEL", message: "Reinstall the plugin." } }))
      .toBe("Prediction failed: The model is missing. (NO_MODEL)\nReinstall the plugin.");
    expect(await endedWith([failed], { ok: false, error: { code: "NO_MODEL", message: "The model is missing." } }))
      .toBe("Prediction failed: The model is missing. (NO_MODEL)");
    expect(await endedWith([failedReport("The model is missing.")], { ok: false, error: { message: "The model is missing. Reinstall the plugin." } }))
      .toBe("The model is missing. Reinstall the plugin.");
    expect(await endedWith([failed], new Error("The worker stopped."))).toBe("Prediction failed: The model is missing. (NO_MODEL)\nThe worker stopped.");
    expect(await endedWith([pendingReport], { ok: false })).toBe("The prediction did not finish.");
    expect(await endedWith([pendingReport], { ok: true })).toBe("The prediction finished without a spectrum.");
  });

  it("passes a long explanation whole to the window, and marks one beyond any real length as cut", async () => {
    const long = Array.from({ length: 200 }, (_, index) => `• Atom ${index + 1} has no reference environment within the database.`).join("\n");
    const error = (await endedWith([message({ kind: "text", title: "Notices", body: long })], { ok: true }))!;
    expect(error).toBe(`Notices: ${long}`);
    expect(parseNucleusSwitchView({ options: ["1H", "13C"], selected: "1H", busy: false, error })?.error).toBe(error);
    const cutOff = (await endedWith([message({ kind: "text", body: "x".repeat(MOST_ERROR_CHARACTERS + 1) })], { ok: true }))!;
    expect(cutOff).toHaveLength(MOST_ERROR_CHARACTERS);
    expect(cutOff.endsWith("x…")).toBe(true);
    expect(parseNucleusSwitchView({ options: ["1H", "13C"], selected: "1H", busy: false, error: cutOff })?.error).toBe(cutOff);
  });
});

describe("the hydrogens of the figure's letters", () => {
  /** 2-butanol as drawn (C1, C2, O on C2, C3, C4), and the figure the plugin makes of its molfile, in the same order. */
  const drawn = (change: (atoms: MoleculeAtom[]) => MoleculeAtom[] = (atoms) => atoms): MoleculeObject => ({
    id: "m1", type: "molecule", structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    atoms: change([
      { ...atom("a1", "C", 0), y: 10 }, { ...atom("a2", "C", 20), y: 0 }, { ...atom("a3", "O", 20), y: -20 }, { ...atom("a4", "C", 40), y: 10 }, { ...atom("a5", "C", 60), y: 0 }
    ]),
    bonds: [bond("b1", "a1", "a2"), bond("b2", "a2", "a3"), bond("b3", "a2", "a4"), bond("b4", "a4", "a5")]
  }) as unknown as MoleculeObject;
  const report = (molecule: MoleculeObject, elements = ["C", "C", "O", "C", "C"]): PluginPanelReport => {
    const document = documentOf(molecule);
    return {
      title: "NMR Prediction", source: { objectId: "m1", sourceFingerprint: computeObjectFingerprint(document, "m1") },
      sections: [{
        kind: "linkedFigure", spectrum: { nucleus: "13C", domain: { min: 0, max: 100 }, peaks: [] },
        structure: {
          atoms: elements.map((element, index) => ({ index, element, x: index * 10, y: index % 2 })),
          bonds: [{ from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1 }, { from: 1, to: 3, order: 1 }, { from: 3, to: 4, order: 1 }]
        }
      }]
    } as unknown as PluginPanelReport;
  };
  const hydrogens = (molecule: MoleculeObject, shown = report(molecule)) => view(harness([molecule], shown))?.hydrogens;

  it("are read off the document's own molecule for a ¹³C report", () => {
    expect(hydrogens(drawn())).toEqual([[2, 1]]);
  });

  it("are the ones a typed label spells: one for OH, none for a typed O", () => {
    const typed = (label: string) => drawn((atoms) => atoms.map((entry) => (entry.id === "a3" ? { ...entry, element: label, labelLiteral: true } : entry)));
    expect(hydrogens(typed("OH"))).toEqual([[2, 1, "OH"]]);
    expect(hydrogens(typed("O"))).toBeUndefined();
  });

  it("stay with the shown report after a real edit, while a moved one still has them", () => {
    const before = drawn();
    const shown = report(before);
    expect(hydrogens(before, shown)).toEqual([[2, 1]]);
    const changed = drawn((atoms) => atoms.map((entry) => (entry.id === "a3" ? { ...entry, formalCharge: -1 } : entry)));
    expect(hydrogens(changed, shown)).toEqual([[2, 1]]);
    expect(hydrogens(drawn((atoms) => atoms.map((entry) => ({ ...entry, x: entry.x + 300 }))), shown)).toEqual([[2, 1]]);
  });

  it("keeps OH and wedges after an added atom, a deletion and a bold restyle", () => {
    const wedged = drawn();
    wedged.bonds = wedged.bonds.map((entry) => entry.id === "b2" ? { ...entry, display: { bondStyle: "wedge" as const } } : entry);
    const shown = report(wedged);
    const section = shown.sections[0]!;
    if (section.kind !== "linkedFigure") throw new Error("figure missing");
    const handed = pluginHandedDrawing(wedged, pluginFacingStructure(wedged).structure)!;
    section.structure!.atoms = section.structure!.atoms.map((atom, index) => ({ ...atom, x: handed.atoms[index]!.x, y: handed.atoms[index]!.y }));
    const h = harness([wedged], shown);
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1", pageId: "p1" }, shown);
    const proven = view(h);
    expect(proven?.hydrogens).toEqual([[2, 1]]);
    expect(proven?.bondStyles).toEqual([expect.objectContaining({ from: 1, to: 2, bondStyle: "wedge" })]);
    const added = { ...wedged, atoms: [...wedged.atoms, { ...atom("a6", "C", 100), y: 20 }] } as MoleculeObject;
    const bold = { ...wedged, bonds: wedged.bonds.map((entry) => entry.id === "b1" ? { ...entry, display: { bondStyle: "bold" as const } } : entry) } as MoleculeObject;
    for (const document of [documentOf(added), documentOf(), documentOf(bold)]) {
      h.state.document = document;
      expect(view(h)?.hydrogens).toEqual(proven?.hydrogens);
      expect(view(h)?.bondStyles).toEqual(proven?.bondStyles);
    }
  });

  it("are not given where the figure cannot be proven to be the drawing", () => {
    expect(hydrogens(drawn(), report(drawn(), ["C", "C", "S", "C", "C"]))).toBeUndefined();
    expect(hydrogens(drawn(), { ...report(drawn()), source: undefined } as PluginPanelReport)).toBeUndefined();
  });

  it("are read on the report's own page when another page holds the same object id", () => {
    const molecule = drawn();
    const document = { ...documentOf(), pages: [{ id: "p1", objects: [labelled("m1", undefined)] }, { id: "p2", objects: [molecule] }] } as unknown as ChemDraftDocument;
    const [entry] = buildPluginSelectionSnapshot({ ...document, selection: { objectIds: ["m1"], pageId: "p2" } } as ChemDraftDocument).molecules;
    const h = harness([], { ...report(molecule), source: { objectId: "m1", sourceFingerprint: entry!.sourceFingerprint } });
    h.state.document = document;
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { tabId: "tab-1", documentKey: "key-1" });
    expect(view(h)?.hydrogens).toEqual([[2, 1]]);
  });

  it("travel with the menu, and a malformed list is dropped without the menu", () => {
    const menu = { options: ["1H", "13C"], selected: "13C", busy: false };
    expect(parseNucleusSwitchView({ ...menu, hydrogens: [[2, 1], [5, 2]] })).toEqual({ ...menu, hydrogens: [[2, 1], [5, 2]] });
    for (const wrong of [[], [[2]], [[2, 0]], [[2, "1"]], [[-1, 1]], [[2, 1], [2, 1]], "2:1", { 2: 1 }]) {
      expect(parseNucleusSwitchView({ ...menu, hydrogens: wrong }), JSON.stringify(wrong)).toEqual(menu);
    }
    // The text of a typed label travels as a third entry; anything else in its place drops the list.
    expect(parseNucleusSwitchView({ ...menu, hydrogens: [[2, 1, "OH"], [5, 2]] })).toEqual({ ...menu, hydrogens: [[2, 1, "OH"], [5, 2]] });
    for (const wrong of [[[2, 1, 1]], [[2, 1, ""]], [[2, 1, "O H"]], [[2, 1, "<b>"]], [[2, 1, "OH", 1]], [[2, 1, "A".repeat(13)]], [[2, 1, null]]]) {
      expect(parseNucleusSwitchView({ ...menu, hydrogens: wrong }), JSON.stringify(wrong)).toEqual(menu);
    }
    expect(sameNucleusSwitchView(parseNucleusSwitchView({ ...menu, hydrogens: [[2, 1, "OH"]] }), parseNucleusSwitchView({ ...menu, hydrogens: [[2, 1, "HO"]] }))).toBe(false);
    const one = parseNucleusSwitchView({ ...menu, hydrogens: [[2, 1]] });
    expect(sameNucleusSwitchView(one, parseNucleusSwitchView({ ...menu, hydrogens: [[2, 1]] }))).toBe(true);
    expect(sameNucleusSwitchView(one, parseNucleusSwitchView(menu))).toBe(false);
    const bondStyles = [{ from: 1, to: 2, bondStyle: "wedge" }, { from: 3, to: 4, stereo: "either" }];
    expect(parseNucleusSwitchView({ ...menu, bondStyles })).toEqual({ ...menu, bondStyles });
    expect(parseNucleusSwitchView({ ...menu, bondStyles: [...bondStyles, { from: 2, to: 1, bondStyle: "hashed" }] })).toEqual(menu);
    expect(parseNucleusSwitchView({ ...menu, bondStyles: [{ from: 1, to: 2, bondStyle: "solid" }] })).toEqual(menu);
  });
});

describe("Run again in the window", () => {
  const again = (h: Harness) => h.controller.runAgain(NMR_PREDICTOR_PLUGIN_ID, PANEL);

  it("runs the shown nucleus's command on the shown molecule and admits its spectrum", () => {
    const h = harness([labelled("m1", undefined), labelled("m2", "CF3")]);
    h.state.document = { ...h.state.document!, selection: { objectIds: ["m2"] } } as ChemDraftDocument;
    expect(again(h)).toBe(true);
    expect(h.invocations.map((entry) => entry.commandId)).toEqual([NUCLEUS_COMMANDS["1H"]]);
    expect(h.invocations[0]!.scope.selection([]).molecules.map((entry) => entry.objectId)).toEqual(["m1"]);
    expect(view(h)).toMatchObject({ selected: "1H", busy: true });
    expect(h.show(0, h.answer(0, "1H"))).toBe(true);
    expect(view(h)).toMatchObject({ selected: "1H", busy: false });
  });

  it("ends a running switch, and choosing the shown nucleus in the menu then changes nothing", () => {
    const h = harness();
    start(h, "13C");
    expect(again(h)).toBe(true);
    expect(h.invocations[0]!.scope.current()).toBe(false);
    expect(start(h, "1H")).toEqual({ ok: true });
    expect(h.invocations[1]!.scope.current()).toBe(true);
    expect(h.invocations).toHaveLength(2);
    expect(view(h)).toMatchObject({ selected: "1H", busy: true });
  });

  it("leaves it to the plain command when the molecule changed or is gone, or the window draws no single spectrum", () => {
    const changed = harness();
    changed.state.document = documentOf(labelled("m1", "CF3"));
    const gone = harness();
    gone.state.document = documentOf();
    const closed = harness();
    closed.controller.documentClosed("key-1");
    const noFigure = harness();
    noFigure.state.report = failedReport("No model.");
    for (const h of [changed, gone, closed, noFigure]) {
      expect(again(h)).toBe(false);
      expect(h.invocations).toEqual([]);
    }
    expect(harness().controller.runAgain("org.example.other", PANEL)).toBe(false);
  });

  it("refuses from another tab with the menu's line, anew at every click, and ends a running switch", () => {
    const h = harness();
    start(h, "13C");
    h.state.tabs.set("tab-1", h.state.document!);
    h.state.tab = "tab-2";
    h.state.document = documentOf(labelled("m9", undefined));
    expect(again(h)).toBe(true);
    const first = view(h)!;
    expect(first).toMatchObject({ error: OTHER_TAB_REASON, busy: false });
    expect(h.invocations[0]!.scope.current()).toBe(false);
    expect(again(h)).toBe(true);
    expect(sameNucleusSwitchView(first, view(h))).toBe(false);
    expect(parseNucleusSwitchView(view(h))).toEqual(view(h));
    expect(h.invocations).toHaveLength(1);
  });

  it("drops the other-tab line as soon as the spectrum's own tab is in front, and keeps every other line", () => {
    const h = harness();
    const own = h.state.document!;
    h.state.tabs.set("tab-1", own);
    h.state.tab = "tab-2";
    h.state.document = documentOf(labelled("m9", undefined));
    expect(again(h)).toBe(true);
    expect(view(h)).toMatchObject({ error: OTHER_TAB_REASON, otherTab: true });
    h.state.tab = "tab-1";
    h.state.document = own;
    expect(view(h)?.error).toBeUndefined();
    // Leaving again does not bring back a line nobody asked for.
    h.state.tab = "tab-2";
    h.state.document = documentOf(labelled("m9", undefined));
    expect(view(h)?.error).toBeUndefined();
    h.state.tab = "tab-1";
    h.state.document = own;
    h.controller.runAgainFailed(NMR_PREDICTOR_PLUGIN_ID, PANEL, h.state.report, "Select one molecule.");
    expect(view(h)?.error).toBe("Select one molecule.");
  });

  it("shows why the plain command failed only while the window still draws the report that was clicked", () => {
    const h = harness();
    const clicked = h.state.report;
    h.controller.runAgainFailed(NMR_PREDICTOR_PLUGIN_ID, PANEL, clicked, "Select one molecule.");
    expect(view(h)!.error).toBe("Select one molecule.");
    start(h, "13C");
    // A newer choice is running: the late failure says nothing about it.
    h.controller.runAgainFailed(NMR_PREDICTOR_PLUGIN_ID, PANEL, clicked, "Late.");
    expect(view(h)).toMatchObject({ busy: true });
    expect(view(h)!.error).toBeUndefined();
    start(h, "1H");
    h.state.report = spectrumOf([labelled("m1", undefined)]);
    h.controller.runAgainFailed(NMR_PREDICTOR_PLUGIN_ID, PANEL, clicked, "Late.");
    expect(view(h)!.error).toBeUndefined();
  });

  it("also names the deleted predicted molecule when Run again has nothing selected", () => {
    const h = harness();
    h.state.document = documentOf();
    expect(again(h)).toBe(false);
    h.controller.runAgainFailed(NMR_PREDICTOR_PLUGIN_ID, PANEL, h.state.report, "Select one molecule.");
    expect(view(h)?.error).toBe(`Select one molecule. ${MOLECULE_GONE_REASON}`);
  });

  it("gives both red messages one advice", () => {
    for (const reason of [MOLECULE_CHANGED_REASON, MOLECULE_GONE_REASON, MOLECULE_UNCLEAR_REASON]) {
      expect(reason.endsWith(". Select the molecule and click Run again.")).toBe(true);
    }
    expect(MOLECULE_CHANGED_REASON).toBe("This molecule has changed since the spectrum was predicted. Select the molecule and click Run again.");
  });
});

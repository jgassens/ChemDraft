import type { ChemDraftDocument, MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import type { PluginPanelReport } from "@chemdraft/plugin-api";
import { describe, expect, it, vi } from "vitest";

import {
  NMR_PREDICTOR_PLUGIN_ID,
  NUCLEUS_COMMANDS,
  NucleusSwitchController,
  answerNucleusSwitchRequest,
  moleculeElements,
  nucleusFromPanelAction,
  nucleusOptions,
  parseNucleusSwitchView,
  reportExplanation,
  sameNucleusSwitchView,
  shownNucleus,
  type NucleusCommandInfo,
  type NucleusSwitchDeps,
  type ScopedInvocation
} from "./nucleusSwitch";
import { computeObjectFingerprint } from "./selectionSnapshot";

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

const pendingReport = { title: "NMR Prediction", sections: [{ kind: "text", body: "Predicting ¹⁹F shifts for the selected structure…" }] } as unknown as PluginPanelReport;
const failedReport = (message: string) => ({
  title: "NMR Prediction", sections: [{ kind: "text", title: "Prediction failed", body: message }]
}) as unknown as PluginPanelReport;

const allCommands = (): Map<string, NucleusCommandInfo> =>
  new Map(Object.values(NUCLEUS_COMMANDS).map((id) => [id, { pluginId: NMR_PREDICTOR_PLUGIN_ID, enabled: true }]));

interface Harness {
  controller: NucleusSwitchController;
  commands: Map<string, NucleusCommandInfo>;
  state: { document: ChemDraftDocument | undefined; tab: string | undefined; report: PluginPanelReport };
  invocations: { commandId: string; scope: ScopedInvocation; warnings: string[]; result: ReturnType<typeof deferred<unknown>> }[];
  /** A report from the plugin's invocation number `index`, as the runtime would route it. */
  show(index: number, report: PluginPanelReport): boolean;
  /** The runtime's answer for a report of the panel: shown on the panel, or held back. */
  shown: PluginPanelReport[];
}

function harness(molecules: MoleculeObject[] = [labelled("m1", undefined)], report = figureReport("1H")): Harness {
  const commands = allCommands();
  const state = { document: documentOf(...molecules) as ChemDraftDocument | undefined, tab: "tab-1" as string | undefined, report };
  const invocations: Harness["invocations"] = [];
  const shown: PluginPanelReport[] = [];
  const deps: NucleusSwitchDeps = {
    getDocument: () => state.document,
    getActiveTabId: () => state.tab,
    getCommand: (id) => commands.get(id),
    getPanel: (pluginId, panelId) => (pluginId === NMR_PREDICTOR_PLUGIN_ID && panelId === PANEL ? { report: state.report } : undefined),
    invoke: (commandId, scope, warnings) => {
      const result = deferred<unknown>();
      invocations.push({ commandId, scope, warnings, result });
      return result.promise;
    }
  };
  const controller = new NucleusSwitchController(deps);
  controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, "tab-1");
  return {
    controller, commands, state, invocations, shown,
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
    const h = harness([labelled("m1", "CF3")], figureReport("19F"));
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
    const next = figureReport("19F", "m1", "fp2");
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

  it("predicts the molecule's present state, and the stale source is replaced by the new report's", () => {
    const h = harness([labelled("m1", undefined)]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    const edited = labelled("m1", "CF3");
    h.state.document = documentOf(edited);
    const snapshot = h.invocations[0]!.scope.selection([]);
    expect(snapshot.molecules).toHaveLength(1);
    expect(snapshot.molecules[0]!.sourceFingerprint).not.toBe("fp");
  });

  it("hands the plugin no molecule when it was deleted while the run started, never another one", () => {
    const h = harness([labelled("m1", undefined), labelled("m2", undefined)]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    h.state.document = documentOf(labelled("m2", undefined));
    expect(h.invocations[0]!.scope.selection([])).toEqual({ objectIds: [], molecules: [] });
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
    expect(view(h)).toEqual({ options: ["1H", "13C", "19F"], selected: "1H", busy: false, error: "Fluorine is not predicted here." });
    expect(h.state.report).toEqual(figureReport("1H"));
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
    const controller = new NucleusSwitchController({
      getDocument: () => document, getActiveTabId: () => "tab-1", getCommand: (id) => commands.get(id),
      getPanel: () => ({ report: figureReport("1H") }),
      invoke: () => { throw new Error("Permission denied."); }
    });
    controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, "tab-1");
    expect(controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F")).toEqual({ ok: true });
    await flush();
    expect(controller.viewFor(NMR_PREDICTOR_PLUGIN_ID, PANEL, figureReport("1H"), document)).toMatchObject({ busy: false, error: "Permission denied." });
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
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, "tab-1");
    expect(view(h)?.error).toBeUndefined();

    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    h.controller.noteForeignReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, "tab-1");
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
    const second = figureReport("13C");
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
  it("answers with Run again's command when it was deleted, scoping nothing", () => {
    const h = harness([labelled("m1", "CF3")]);
    h.state.document = documentOf();
    // The menu is still offered for the shown figure from the plugin's commands alone.
    expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C")).toEqual({ ok: true, runAgain: NUCLEUS_COMMANDS["13C"] });
    expect(h.invocations).toHaveLength(0);
    expect(view(h)).toMatchObject({ busy: false });
  });

  it("answers with Run again's command when the report belongs to another tab than the active one", () => {
    const h = harness([labelled("m1", undefined)]);
    h.state.tab = "tab-2";
    expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C")).toEqual({ ok: true, runAgain: NUCLEUS_COMMANDS["13C"] });
    expect(h.invocations).toHaveLength(0);
  });

  it("answers with Run again's command when the report names no molecule", () => {
    const report = { ...figureReport("1H"), source: undefined } as PluginPanelReport;
    const h = harness([labelled("m1", undefined)], report);
    expect(h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C")).toEqual({ ok: true, runAgain: NUCLEUS_COMMANDS["13C"] });
  });

  it("ends a running switch when the same choice falls back to Run again", () => {
    const h = harness([labelled("m1", "CF3")]);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
    h.state.document = documentOf();
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    expect(h.show(0, figureReport("19F"))).toBe(false);
  });
});

describe("selection warnings and the end of a run", () => {
  it("tells the status line what the molecule's snapshot could not carry once the spectrum is shown", async () => {
    const h = harness([labelled("m1", undefined)]);
    const status = vi.fn();
    h.controller.setStatusSink(status);
    h.controller.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "13C");
    h.invocations[0]!.warnings.push("A bond was flattened.", "A bond was flattened.");
    h.show(0, figureReport("13C"));
    h.invocations[0]!.result.resolve({ ok: true });
    await flush();
    expect(status).toHaveBeenCalledWith("A bond was flattened.");
  });

  it("explains an empty report with its titled text first", () => {
    expect(reportExplanation(undefined)).toBeUndefined();
    expect(reportExplanation({ title: "t", sections: [{ kind: "keyValue", rows: [] }] } as unknown as PluginPanelReport)).toBeUndefined();
    expect(reportExplanation({ title: "t", sections: [
      { kind: "text", body: "Generic." }, { kind: "text", title: "Notices", body: "• Specific." }
    ] } as unknown as PluginPanelReport)).toBe("Notices: • Specific.");
    expect(shownNucleus(figureReport("99Z"))).toBeUndefined();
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
    expect(hydrogens(typed("OH"))).toEqual([[2, 1]]);
    expect(hydrogens(typed("O"))).toBeUndefined();
  });

  it("are not given once the molecule was changed, while a moved one still has them", () => {
    const before = drawn();
    const shown = report(before);
    const changed = drawn((atoms) => atoms.map((entry) => (entry.id === "a3" ? { ...entry, formalCharge: -1 } : entry)));
    expect(hydrogens(changed, shown)).toBeUndefined();
    expect(hydrogens(before, shown)).toEqual([[2, 1]]);
    expect(hydrogens(drawn((atoms) => atoms.map((entry) => ({ ...entry, x: entry.x + 300 }))), shown)).toEqual([[2, 1]]);
  });

  it("are not given where the figure cannot be proven to be the drawing", () => {
    expect(hydrogens(drawn(), report(drawn(), ["C", "C", "S", "C", "C"]))).toBeUndefined();
    expect(hydrogens(drawn(), { ...report(drawn()), source: undefined } as PluginPanelReport)).toBeUndefined();
  });

  it("travel with the menu, and a malformed list is dropped without the menu", () => {
    const menu = { options: ["1H", "13C"], selected: "13C", busy: false };
    expect(parseNucleusSwitchView({ ...menu, hydrogens: [[2, 1], [5, 2]] })).toEqual({ ...menu, hydrogens: [[2, 1], [5, 2]] });
    for (const wrong of [[], [[2]], [[2, 0]], [[2, "1"]], [[-1, 1]], [[2, 1], [2, 1]], "2:1", { 2: 1 }]) {
      expect(parseNucleusSwitchView({ ...menu, hydrogens: wrong }), JSON.stringify(wrong)).toEqual(menu);
    }
    const one = parseNucleusSwitchView({ ...menu, hydrogens: [[2, 1]] });
    expect(sameNucleusSwitchView(one, parseNucleusSwitchView({ ...menu, hydrogens: [[2, 1]] }))).toBe(true);
    expect(sameNucleusSwitchView(one, parseNucleusSwitchView(menu))).toBe(false);
  });
});

import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import type { PluginCommandContext, PluginManifest, PluginPanelReport } from "@chemdraft/plugin-api";
import { describe, expect, it } from "vitest";

import {
  applyMoleculeDoubleBondPosition, applyNativeBondDisplayStyleTarget, flipDocumentObjectsAroundPoint, rotateDocumentObjectsAroundPoint,
  type NativeBondOrderTarget
} from "../documentWorkflow";
import { createPluginRuntime, type DesktopPluginRuntime } from "./createPluginRuntime";
import { MOLECULE_CHANGED_REASON, MOLECULE_GONE_REASON, NMR_PREDICTOR_PLUGIN_ID, NUCLEUS_COMMANDS, OTHER_TAB_REASON, WRONG_FIGURE_REASON, type ScopedInvocation } from "./nucleusSwitch";
import { buildPluginSelectionSnapshot } from "./selectionSnapshot";

const PANEL = "panel.nmrPredictor.review";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function molecule(id: string, label?: string): MoleculeObject {
  const atoms: MoleculeAtom[] = [
    { id: "a1", element: "C", x: 0, y: 0, formalCharge: 0 },
    { id: "a2", element: "C", x: 20, y: 0, formalCharge: 0 },
    { id: "a3", element: label ?? "C", x: 40, y: 0, formalCharge: 0, ...(label ? { labelLiteral: true } : {}) }
  ] as MoleculeAtom[];
  const bonds = [
    { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single" },
    { id: "b2", fromAtomId: "a2", toAtomId: "a3", order: "single" }
  ] as MoleculeBond[];
  return { id, type: "molecule", structureFormat: "smiles", structure: "", atoms, bonds, x: 0, y: 0, width: 40, height: 1 } as unknown as MoleculeObject;
}

function documentOf(selected: string[], ...molecules: MoleculeObject[]): ChemDraftDocument {
  return applyPatch(createEmptyDocument({ id: "doc1", pageId: "p1" }), {
    op: "batch",
    patches: [
      ...molecules.map((object) => ({ op: "addObject" as const, pageId: "p1", object })),
      { op: "setSelection" as const, objectIds: selected }
    ]
  });
}

function figure(nucleus: string, selected: { objectId: string; sourceFingerprint: string }): PluginPanelReport {
  return {
    title: "NMR Prediction",
    source: { objectId: selected.objectId, sourceFingerprint: selected.sourceFingerprint },
    sections: [{ kind: "linkedFigure", spectrum: { nucleus, domain: { min: 0, max: 10 }, reversed: true, peaks: [] } }]
  } as unknown as PluginPanelReport;
}

type Handler = (context: PluginCommandContext) => Promise<unknown>;

function manifest(id = NMR_PREDICTOR_PLUGIN_ID, commandIds: string[] = Object.values(NUCLEUS_COMMANDS), apiVersion = "^0.1.25"): PluginManifest {
  return {
    id, name: "NMR", version: "0.5.0", apiVersion, entry: "worker.js",
    permissions: ["selection.read", "ui.panel"],
    contributes: {
      commands: commandIds.map((command) => ({ id: command, title: command })),
      panels: [{ id: PANEL, title: "NMR Prediction" }]
    }
  } as unknown as PluginManifest;
}

interface Setup {
  runtime: DesktopPluginRuntime;
  /** `tabs` holds the documents of the open tabs that are not the active one. */
  state: { document: ChemDraftDocument; tab: string; tabs: Map<string, ChemDraftDocument> };
  reads: { command: string; objectIds: readonly string[] }[];
}

function setup(initial: ChemDraftDocument, handlers: Partial<Record<keyof typeof NUCLEUS_COMMANDS, Handler>>, id = NMR_PREDICTOR_PLUGIN_ID, skip: string[] = [], apiVersion?: string): Setup {
  const state = { document: initial, tab: "tab-1", tabs: new Map<string, ChemDraftDocument>() };
  const reads: Setup["reads"] = [];
  const runtime = createPluginRuntime({
    getActiveDocument: () => state.document,
    getActiveDocumentTab: () => ({ id: state.tab }),
    getActiveDocumentKey: () => `key of ${state.tab}`,
    getDocumentForTab: (tabId) => (tabId === state.tab ? state.document : state.tabs.get(tabId)),
    getSelection: (warnings) => buildPluginSelectionSnapshot(state.document, warnings),
    // As the document window captures it: the ids at the start, read from the live document.
    captureSelection: (start) => ({
      objectIds: start.selection.objectIds,
      read: (live, pages, warnings) => buildPluginSelectionSnapshot({ ...live, selection: start.selection }, warnings, undefined, [], pages)
    }),
    defaultPanelSurface: "window"
  });
  const commandHandlers: Record<string, Handler> = {};
  for (const [nucleus, handler] of Object.entries(handlers) as [keyof typeof NUCLEUS_COMMANDS, Handler][]) {
    const commandId = NUCLEUS_COMMANDS[nucleus];
    commandHandlers[commandId] = async (context) => {
      const result = await handler(context);
      return result;
    };
  }
  const registered = Object.values(NUCLEUS_COMMANDS).filter((command) => !skip.includes(command));
  // A command without a handler is disabled by the host, so every registered one has one.
  for (const commandId of registered) commandHandlers[commandId] ??= async () => ({ ok: true });
  runtime.registerPlugin(manifest(id, registered, apiVersion), { commandHandlers });
  return { runtime, state, reads };
}

/** The handler of a predictor command: read the selection, say "Predicting…", then do `finish`. */
function predictor(nucleus: string, finish: (context: PluginCommandContext, selected: { objectId: string; sourceFingerprint: string }[]) => Promise<unknown>, wait?: Promise<void>): Handler {
  return async (context) => {
    await wait;
    const selection = await context.selection!.getSelection();
    const selected = selection.molecules.map((entry) => ({ objectId: entry.objectId, sourceFingerprint: entry.sourceFingerprint }));
    if (selected.length === 0) return { ok: false, error: { code: "NO_SELECTION", message: "Select one molecule before predicting an NMR spectrum." } };
    await context.panels!.showReport(PANEL, { title: "NMR Prediction", sections: [{ kind: "text", body: `Predicting ${nucleus}…` }] } as PluginPanelReport);
    return finish(context, selected);
  };
}

const shownReport = (runtime: DesktopPluginRuntime) => runtime.panels.getDetachedPanels()[0]?.report;
const shownNucleusOf = (runtime: DesktopPluginRuntime) => {
  const section = shownReport(runtime)?.sections.find((candidate) => candidate.kind === "linkedFigure");
  return section?.kind === "linkedFigure" ? section.spectrum.nucleus : undefined;
};

describe("a nucleus switch through the runtime", () => {
  it("gives only that invocation the molecule's selection; another command reads the real one, and the document is untouched", async () => {
    const document = documentOf(["m2"], molecule("m1", "CF3"), molecule("m2"));
    const gate = deferred();
    const seen: { who: string; ids: readonly string[] }[] = [];
    const h = setup(document, {
      "19F": async (context) => {
        await gate.promise;
        seen.push({ who: "switch", ids: (await context.selection!.getSelection()).objectIds });
        return { ok: true };
      },
      "13C": async (context) => {
        seen.push({ who: "other", ids: (await context.selection!.getSelection()).objectIds });
        return { ok: true };
      }
    });
    const scope: ScopedInvocation = {
      selection: (warnings) => buildPluginSelectionSnapshot({ ...document, selection: { ...document.selection, objectIds: ["m1"], pageId: "p1" } }, warnings),
      admit: () => true,
      current: () => true
    };
    const running = h.runtime.invokeCommand(NUCLEUS_COMMANDS["19F"], { scope });
    await flush();
    // Another command reads while the scoped one is in flight.
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["13C"]);
    gate.resolve();
    await running;
    // And another invocation of the same command afterwards, unscoped, reads the real selection again.
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["19F"]);
    expect(seen).toEqual([
      { who: "other", ids: ["m2"] },
      { who: "switch", ids: ["m1"] },
      { who: "switch", ids: ["m2"] }
    ]);
    expect(h.state.document).toBe(document);
    expect(h.state.document.selection.objectIds).toEqual(["m2"]);
  });

  it("predicts the shown molecule in the same window, holding the old spectrum until the new one", async () => {
    const document = documentOf([], molecule("m1", "CF3"), molecule("m2"));
    const gate = deferred();
    const h = setup(document, {
      "1H": predictor("1H", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, figure("1H", selected!)); return { ok: true };
      }),
      "19F": predictor("19F", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, figure("19F", selected!)); return { ok: true };
      }, gate.promise)
    });
    // First spectrum: the 1H command run on m1 (selected for this run only).
    h.state.document = documentOf(["m1"], molecule("m1", "CF3"), molecule("m2"));
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    expect(shownNucleusOf(h.runtime)).toBe("1H");
    const firstReport = shownReport(h.runtime);
    // The user selects something else and then nothing.
    h.state.document = documentOf(["m2"], molecule("m1", "CF3"), molecule("m2"));
    const panel = h.runtime.panels.getDetachedPanels()[0]!;
    expect(h.runtime.nucleusSwitch.viewFor(panel.pluginId, panel.panelId, panel.report, h.state.document)?.options).toEqual(["1H", "13C", "19F"]);
    expect(h.runtime.nucleusSwitch.start(panel.pluginId, panel.panelId, "19F")).toEqual({ ok: true });
    await flush();
    expect(h.runtime.nucleusSwitch.viewFor(panel.pluginId, panel.panelId, panel.report, h.state.document)).toMatchObject({ selected: "19F", busy: true });
    gate.resolve();
    await flush();
    await flush();
    expect(shownNucleusOf(h.runtime)).toBe("19F");
    expect(shownReport(h.runtime)).not.toBe(firstReport);
    expect((shownReport(h.runtime)!.source)!.objectId).toBe("m1");
    const done = h.runtime.panels.getDetachedPanels()[0]!;
    expect(h.runtime.nucleusSwitch.viewFor(done.pluginId, done.panelId, done.report, h.state.document)).toMatchObject({ selected: "19F", busy: false });
    expect(h.state.document.selection.objectIds).toEqual(["m2"]);
  });

  it("keeps the old spectrum and shows the plugin's words when the command fails or throws", async () => {
    const document = documentOf(["m1"], molecule("m1", "CF3"));
    let mode: "fail" | "throw" = "fail";
    const h = setup(document, {
      "1H": predictor("1H", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, figure("1H", selected!)); return { ok: true };
      }),
      "19F": predictor("19F", async (context) => {
        if (mode === "throw") throw new Error("The NMR worker crashed.");
        await context.panels!.showReport(PANEL, { title: "NMR Prediction", sections: [{ kind: "text", title: "Prediction failed", body: "No model. (X)" }] } as PluginPanelReport);
        return { ok: false, error: { code: "X", message: "No model." } };
      })
    });
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    const panel = h.runtime.panels.getDetachedPanels()[0]!;
    const before = panel.report;
    const view = () => h.runtime.nucleusSwitch.viewFor(panel.pluginId, panel.panelId, panel.report, h.state.document);
    h.runtime.nucleusSwitch.start(panel.pluginId, panel.panelId, "19F");
    await flush();
    expect(view()).toMatchObject({ selected: "1H", busy: false, error: "Prediction failed: No model. (X)" });
    expect(h.runtime.panels.getDetachedPanels()[0]!.report).toBe(before);
    mode = "throw";
    h.runtime.nucleusSwitch.start(panel.pluginId, panel.panelId, "19F");
    await flush();
    expect(view()).toMatchObject({ selected: "1H", busy: false, error: "The NMR worker crashed." });
    expect(h.runtime.panels.getDetachedPanels()[0]!.report).toBe(before);
  });

  it("lets a command from elsewhere end the switch and behave as it always did", async () => {
    const document = documentOf(["m1"], molecule("m1", "CF3"));
    const gate = deferred();
    const h = setup(document, {
      "1H": predictor("1H", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, figure("1H", selected!)); return { ok: true };
      }),
      "13C": predictor("13C", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, figure("13C", selected!)); return { ok: true };
      }),
      "19F": predictor("19F", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, figure("19F", selected!)); return { ok: true };
      }, gate.promise)
    });
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    const panel = h.runtime.panels.getDetachedPanels()[0]!;
    h.runtime.nucleusSwitch.start(panel.pluginId, panel.panelId, "19F");
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["13C"]);
    expect(shownNucleusOf(h.runtime)).toBe("13C");
    gate.resolve();
    await flush();
    await flush();
    // The switch's late spectrum does not replace the one the user asked for since.
    expect(shownNucleusOf(h.runtime)).toBe("13C");
    const now = h.runtime.panels.getDetachedPanels()[0]!;
    expect(h.runtime.nucleusSwitch.viewFor(now.pluginId, now.panelId, now.report, h.state.document)).toMatchObject({ selected: "13C", busy: false });
  });

  it("ends the switch when another command of the plugin starts, even one that shows no report", async () => {
    const document = documentOf(["m1"], molecule("m1", "CF3"));
    const gate = deferred();
    const h = setup(document, {
      "1H": predictor("1H", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, figure("1H", selected!)); return { ok: true };
      }),
      "13C": async () => ({ ok: false, error: { code: "NO_SELECTION", message: "Select one molecule." } }),
      "19F": predictor("19F", async () => ({ ok: true }), gate.promise)
    });
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    const panel = h.runtime.panels.getDetachedPanels()[0]!;
    const view = () => h.runtime.nucleusSwitch.viewFor(panel.pluginId, panel.panelId, panel.report, document);
    h.runtime.nucleusSwitch.start(panel.pluginId, panel.panelId, "19F");
    expect(view()).toMatchObject({ busy: true });
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["13C"]);
    expect(view()).toMatchObject({ selected: "1H", busy: false });
    gate.resolve();
    await flush();
    expect(view()?.error).toBeUndefined();
  });

  it("offers nothing for a plugin of another id that registers the same command names", () => {
    const document = documentOf(["m1"], molecule("m1", "CF3"));
    const h = setup(document, {}, "org.example.imposter");
    const report = figure("1H", { objectId: "m1", sourceFingerprint: "x" });
    expect(h.runtime.nucleusSwitch.viewFor(NMR_PREDICTOR_PLUGIN_ID, PANEL, report, document)).toBeUndefined();
    expect(h.runtime.nucleusSwitch.viewFor("org.example.imposter", PANEL, report, document)).toBeUndefined();
  });

  it("leaves out the fluorine entry for an older plugin that has no such command", async () => {
    const document = documentOf(["m1"], molecule("m1", "CF3"));
    const h = setup(document, {
      "1H": predictor("1H", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, figure("1H", selected!)); return { ok: true };
      })
    }, NMR_PREDICTOR_PLUGIN_ID, [NUCLEUS_COMMANDS["19F"], NUCLEUS_COMMANDS["31P"]]);
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    const panel = h.runtime.panels.getDetachedPanels()[0]!;
    expect(h.runtime.nucleusSwitch.viewFor(panel.pluginId, panel.panelId, panel.report, document)?.options).toEqual(["1H", "13C"]);
  });

  const predictors = (gate?: Promise<void>): Parameters<typeof setup>[1] => Object.fromEntries((["1H", "13C", "19F"] as const).map((nucleus) => [
    nucleus, predictor(nucleus, async (context, [selected]) => {
      await context.panels!.showReport(PANEL, figure(nucleus, selected!));
      return { ok: true };
    }, nucleus === "1H" ? undefined : gate)
  ]));
  const panelOf = (h: Setup) => h.runtime.panels.getDetachedPanels()[0]!;
  const choose = (h: Setup, nucleus: string) => h.runtime.nucleusSwitch.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, nucleus);
  const viewOf = (h: Setup) => h.runtime.nucleusSwitch.viewFor(NMR_PREDICTOR_PLUGIN_ID, PANEL, panelOf(h).report);

  describe.each(["^0.1.25", "^0.1.29"])("for a predictor of API %s", (apiVersion) => {
    it("predicts the shown molecule while another one is selected", async () => {
      const h = setup(documentOf(["m1"], molecule("m1", "CF3"), molecule("m2")), predictors(), undefined, [], apiVersion);
      await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
      h.state.document = applyPatch(h.state.document, { op: "setSelection", objectIds: ["m2"] });
      expect(choose(h, "19F")).toEqual({ ok: true });
      await flush();
      expect(shownNucleusOf(h.runtime)).toBe("19F");
      expect(shownReport(h.runtime)!.source!.objectId).toBe("m1");
      // The same command from the menu still reads what is selected.
      await h.runtime.invokeCommand(NUCLEUS_COMMANDS["19F"]);
      expect(shownReport(h.runtime)!.source!.objectId).toBe("m2");
    });

    it("reads the molecule the choice was made for after a switch to a tab with one of the same id", async () => {
      const gate = deferred();
      const own = documentOf(["m1"], molecule("m1", "CF3"));
      const h = setup(own, predictors(gate.promise), undefined, [], apiVersion);
      await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
      const source = shownReport(h.runtime)!.source;
      expect(choose(h, "13C")).toEqual({ ok: true });
      h.state.tabs.set("tab-1", own);
      h.state.tab = "tab-2";
      h.state.document = documentOf(["m1"], molecule("m1"));
      gate.resolve();
      await flush();
      expect(shownNucleusOf(h.runtime)).toBe("13C");
      expect(shownReport(h.runtime)!.source).toEqual(source);
      // The spectrum still belongs to the first tab.
      expect(choose(h, "1H")).toEqual({ ok: false, reason: OTHER_TAB_REASON });
      expect(shownNucleusOf(h.runtime)).toBe("13C");
    });

    it("remembers the page the molecule was read on when another page has the same object id", async () => {
      const first = documentOf(["m1"], molecule("m1"));
      const page = first.pages[0]!;
      const document = {
        ...first, pages: [page, { ...page, id: "p2", objects: [molecule("m1", "CF3")] }], selection: { ...first.selection, pageId: "p2" }
      } as ChemDraftDocument;
      const h = setup(document, predictors(), undefined, [], apiVersion);
      await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
      expect(viewOf(h)?.options).toEqual(["1H", "13C", "19F"]);
      // Changed since: the molecule of that id on the other page is not taken for it.
      const edited = { ...document, pages: [page, { ...page, id: "p2", objects: [molecule("m1", "OTf")] }], selection: { ...first.selection, pageId: "p1" } } as ChemDraftDocument;
      h.state.document = edited;
      expect(choose(h, "13C")).toEqual({ ok: false, reason: MOLECULE_CHANGED_REASON });
      // Undone, with the other page active: the molecule is read on its own page.
      h.state.document = { ...document, selection: { ...first.selection, pageId: "p1" } };
      expect(choose(h, "13C")).toEqual({ ok: true });
      await flush();
      const wanted = buildPluginSelectionSnapshot(document).molecules[0]!;
      expect(shownNucleusOf(h.runtime)).toBe("13C");
      expect(shownReport(h.runtime)!.source!.sourceFingerprint).toBe(wanted.sourceFingerprint);
    });
  });

  it("knows the tab a command read its molecule in, not the one it was started in", async () => {
    const gate = deferred();
    const h = setup(documentOf(["m1"], molecule("m1")), predictors(gate.promise));
    const running = h.runtime.invokeCommand(NUCLEUS_COMMANDS["13C"]);
    h.state.tabs.set("tab-1", h.state.document);
    h.state.tab = "tab-2";
    h.state.document = documentOf(["m1"], molecule("m1", "CF3"));
    gate.resolve();
    await running;
    const source = shownReport(h.runtime)!.source;
    expect(choose(h, "19F")).toEqual({ ok: true });
    await flush();
    expect(shownNucleusOf(h.runtime)).toBe("19F");
    expect(shownReport(h.runtime)!.source).toEqual(source);
  });

  it("draws the newest run's figure on the positions it was chosen at, though an older run reads later", async () => {
    /** C-C-F, with the fluorine where `end` says. */
    const fluoride = (end: { x: number; y: number }): MoleculeObject => {
      const object = molecule("m1", "F");
      const atoms = object.atoms.map((entry) => (entry.id === "a3" ? { ...entry, element: "F", labelLiteral: undefined, ...end } : entry));
      return { ...object, atoms: atoms as MoleculeAtom[] };
    };
    const drawn = (nucleus: string, selected: { objectId: string; sourceFingerprint: string }): PluginPanelReport => {
      const report = figure(nucleus, selected);
      return { ...report, sections: [{
        ...report.sections[0]!,
        structure: {
          atoms: ["C", "C", "F"].map((element, index) => ({ index, element, x: index * 7, y: 0 })),
          bonds: [{ from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1 }]
        }
      }] } as PluginPanelReport;
    };
    const older = deferred();
    const newer = deferred();
    const h = setup(documentOf(["m1"], fluoride({ x: 40, y: 0 })), {
      "1H": predictor("1H", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, drawn("1H", selected!)); return { ok: true };
      }),
      "19F": predictor("19F", async () => ({ ok: true }), older.promise),
      "13C": predictor("13C", async (context, [selected]) => {
        await newer.promise;
        await context.panels!.showReport(PANEL, drawn("13C", selected!));
        return { ok: true };
      })
    });
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    expect(choose(h, "19F")).toEqual({ ok: true });
    h.state.document = documentOf(["m1"], fluoride({ x: 20, y: 20 }));
    expect(choose(h, "13C")).toEqual({ ok: true });
    await flush();
    older.resolve();
    await flush();
    newer.resolve();
    await flush();
    expect(shownNucleusOf(h.runtime)).toBe("13C");
    const section = shownReport(h.runtime)!.sections[0]!;
    const atoms = section.kind === "linkedFigure" ? section.structure!.atoms : [];
    // The fluorine sits below the middle carbon, as it did when 13C was chosen.
    expect(atoms[2]!.x).toBeCloseTo(atoms[1]!.x, 3);
    expect(Math.abs(atoms[2]!.y - atoms[1]!.y)).toBeGreaterThan(1);
  });

  it("never predicts a molecule that was given the id of the deleted one, and works again after Undo", async () => {
    const own = documentOf(["m1"], molecule("m1", "CF3"));
    const h = setup(own, predictors());
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    const before = shownReport(h.runtime);
    h.state.document = documentOf([], molecule("m1"));
    expect(choose(h, "13C")).toEqual({ ok: false, reason: MOLECULE_CHANGED_REASON });
    await flush();
    expect(shownReport(h.runtime)).toBe(before);
    h.state.document = own;
    expect(choose(h, "13C")).toEqual({ ok: true });
    await flush();
    expect(shownNucleusOf(h.runtime)).toBe("13C");
    expect(shownReport(h.runtime)!.source).toEqual(before!.source);
  });

  it.each(["horizontal", "vertical"] as const)("follows the molecule through the app's turn, %s flip and restyles", async (axis) => {
    const own = documentOf(["m1"], molecule("m1", "CF3"));
    const h = setup(own, predictors());
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    const center = { x: 20, y: 0 };
    const edits: ((document: ChemDraftDocument) => ChemDraftDocument)[] = [
      (document) => rotateDocumentObjectsAroundPoint(document, ["m1"], center, 31),
      (document) => flipDocumentObjectsAroundPoint(document, ["m1"], center, axis),
      (document) => applyNativeBondDisplayStyleTarget(document, { objectId: "m1", kind: "bond", bondId: "b1" } as NativeBondOrderTarget, "bold")
    ];
    // Each choice is made on the report of the one before, after one more change of looks.
    for (const [index, edit] of edits.entries()) {
      const edited = edit(h.state.document);
      expect(edited).not.toBe(h.state.document);
      h.state.document = edited;
      const nucleus = index % 2 === 0 ? "13C" : "1H";
      expect(choose(h, nucleus)).toEqual({ ok: true });
      await flush();
      expect(shownNucleusOf(h.runtime)).toBe(nucleus);
    }
  });

  it("refuses a changed molecule and keeps the shown report, then takes the molecule again once it is as predicted", async () => {
    const drawn = molecule("m1", "CF3");
    const withDouble: MoleculeObject = { ...drawn, bonds: drawn.bonds.map((bond) => bond.id === "b1" ? { ...bond, order: "double" } : bond) };
    const h = setup(documentOf(["m1"], withDouble), predictors());
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    const before = shownReport(h.runtime);
    // Only the side of the double bond's second line, which the fingerprint counts.
    const restyled = applyMoleculeDoubleBondPosition(h.state.document, [{ objectId: "m1", bondId: "b1" }], "left");
    const charged = applyPatch(restyled, {
      op: "updateObject", objectId: "m1",
      changes: { atoms: withDouble.atoms.map((entry) => entry.id === "a3" ? { ...entry, isotope: 13, element: "C", labelLiteral: false } : entry) }
    });
    h.state.document = charged;
    expect(choose(h, "13C")).toEqual({ ok: false, reason: MOLECULE_CHANGED_REASON });
    await flush();
    expect(shownReport(h.runtime)).toBe(before);
    h.state.document = restyled;
    expect(choose(h, "13C")).toEqual({ ok: true });
    await flush();
    expect(shownNucleusOf(h.runtime)).toBe("13C");
  });

  it.each([
    ["only looks different (a bold bond)", true, (document: ChemDraftDocument) =>
      applyNativeBondDisplayStyleTarget(document, { objectId: "m1", kind: "bond", bondId: "b1" } as NativeBondOrderTarget, "bold")],
    ["was really edited", false, (document: ChemDraftDocument) => applyPatch(document, {
      op: "updateObject", objectId: "m1",
      changes: { atoms: molecule("m1", "OH").atoms! }
    })]
  ])("Run again after a molecule that %s during the first prediction", async (_name, same, edit) => {
    const gate = deferred();
    const read = deferred();
    const h = setup(documentOf(["m1"], molecule("m1"), molecule("m2")), {
      "1H": predictor("1H", async (context, [selected]) => {
        read.resolve();
        await gate.promise;
        await context.panels!.showReport(PANEL, figure("1H", selected!));
        return { ok: true };
      })
    });
    const first = h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    await read.promise;
    const edited = edit(h.state.document);
    expect(edited).not.toBe(h.state.document);
    h.state.document = applyPatch(edited, { op: "setSelection", objectIds: ["m2"] });
    gate.resolve();
    await first;
    const before = shownReport(h.runtime)!;
    // True: the window's molecule is predicted. False: the caller runs the command on the selection.
    expect(h.runtime.nucleusSwitch.runAgain(NMR_PREDICTOR_PLUGIN_ID, PANEL)).toBe(same);
    await flush();
    if (same) expect(shownReport(h.runtime)!.source!.objectId).toBe("m1");
    else expect(shownReport(h.runtime)).toBe(before);
  });

  it("leaves the old spectrum when its molecule is gone or the predictor answers with another figure", async () => {
    const h = setup(documentOf(["m1"], molecule("m1", "CF3"), molecule("m2")), {
      ...predictors(),
      "19F": predictor("19F", async (context, [selected]) => {
        await context.panels!.showReport(PANEL, figure("1H", selected!));
        return { ok: true };
      })
    });
    await h.runtime.invokeCommand(NUCLEUS_COMMANDS["1H"]);
    const before = shownReport(h.runtime);
    choose(h, "19F");
    await flush();
    expect(viewOf(h)).toMatchObject({ selected: "1H", busy: false, error: WRONG_FIGURE_REASON });
    h.state.document = documentOf(["m2"], molecule("m2"));
    expect(choose(h, "13C")).toEqual({ ok: false, reason: MOLECULE_GONE_REASON });
    await flush();
    expect(shownReport(h.runtime)).toBe(before);
  });
});

import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import type { PluginCommandContext, PluginManifest, PluginPanelReport } from "@chemdraft/plugin-api";
import { describe, expect, it } from "vitest";

import { createPluginRuntime, type DesktopPluginRuntime } from "./createPluginRuntime";
import { NMR_PREDICTOR_PLUGIN_ID, NUCLEUS_COMMANDS, type ScopedInvocation } from "./nucleusSwitch";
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

function manifest(id = NMR_PREDICTOR_PLUGIN_ID, commandIds: string[] = Object.values(NUCLEUS_COMMANDS)): PluginManifest {
  return {
    id, name: "NMR", version: "0.5.0", apiVersion: "^0.1.25", entry: "worker.js",
    permissions: ["selection.read", "ui.panel"],
    contributes: {
      commands: commandIds.map((command) => ({ id: command, title: command })),
      panels: [{ id: PANEL, title: "NMR Prediction" }]
    }
  } as unknown as PluginManifest;
}

interface Setup {
  runtime: DesktopPluginRuntime;
  state: { document: ChemDraftDocument; tab: string };
  reads: { command: string; objectIds: readonly string[] }[];
}

function setup(initial: ChemDraftDocument, handlers: Partial<Record<keyof typeof NUCLEUS_COMMANDS, Handler>>, id = NMR_PREDICTOR_PLUGIN_ID, skip: string[] = []): Setup {
  const state = { document: initial, tab: "tab-1" };
  const reads: Setup["reads"] = [];
  const runtime = createPluginRuntime({
    getActiveDocument: () => state.document,
    getActiveDocumentTab: () => ({ id: state.tab }),
    getSelection: (warnings) => buildPluginSelectionSnapshot(state.document, warnings),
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
  runtime.registerPlugin(manifest(id, registered), { commandHandlers });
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
      admit: () => true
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
    expect(view()).toMatchObject({ selected: "1H", busy: false, error: "No model." });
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
});


// @vitest-environment jsdom

import { applyPatch, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import type { PluginCommandContext, PluginPanelReport } from "@chemdraft/plugin-api";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPhase4Document } from "../documentWorkflow";
import { MainWindow } from "../MainWindow";
import type { DesktopPluginRuntime } from "./createPluginRuntime";
import {
  PLUGIN_PANEL_ACTION_RESULT_EVENT,
  PLUGIN_PANEL_REPORT_EVENT,
  pluginPanelWindowLabel,
  requestPluginPanelRerun,
  type PluginPanelReportPayload
} from "./panelBridge";
import {
  DOCUMENT_CLOSED_REASON, MOLECULE_GONE_REASON, NEWER_SPECTRUM_REASON, NMR_PREDICTOR_PLUGIN_ID, NUCLEUS_COMMANDS, OTHER_TAB_REASON
} from "./nucleusSwitch";
import { buildPluginSelectionSnapshot } from "./selectionSnapshot";

const captured = vi.hoisted(() => ({
  runtime: undefined as DesktopPluginRuntime | undefined,
  /** The document window's listener for panel actions, to call as the native bridge would for a panel window. */
  action: undefined as Parameters<typeof import("./panelBridge").listenForPluginPanelActions>[0] | undefined
}));
vi.mock("./panelBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./panelBridge")>();
  return { ...actual, listenForPluginPanelActions: (handler: Parameters<typeof actual.listenForPluginPanelActions>[0]) => {
    captured.action = handler;
    return actual.listenForPluginPanelActions(handler);
  } };
});
vi.mock("./createPluginRuntime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./createPluginRuntime")>();
  return { ...actual, createPluginRuntime: (options: import("./createPluginRuntime").DesktopPluginRuntimeOptions) => {
    const runtime = actual.createPluginRuntime(options);
    captured.runtime = runtime;
    return runtime;
  } };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PANEL = "panel.nmrPredictor.review";
let root: Root | undefined;
let container: HTMLElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  captured.runtime = undefined;
  captured.action = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function installDomMocks(): void {
  const frame = (callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 0);
  window.requestAnimationFrame ??= frame;
  window.cancelAnimationFrame ??= (handle: number) => window.clearTimeout(handle);
  class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
  window.ResizeObserver ??= TestResizeObserver as typeof ResizeObserver;
  globalThis.ResizeObserver ??= TestResizeObserver as typeof ResizeObserver;
  const prototype = window.HTMLElement.prototype as HTMLElement & { setPointerCapture?: () => void; releasePointerCapture?: () => void; hasPointerCapture?: () => boolean };
  prototype.setPointerCapture ??= vi.fn();
  prototype.releasePointerCapture ??= vi.fn();
  prototype.hasPointerCapture ??= vi.fn(() => true);
}

function molecule(id: string, label?: string): MoleculeObject {
  const atoms = [
    { id: "a1", element: "C", x: 0, y: 0, formalCharge: 0 },
    { id: "a2", element: "C", x: 20, y: 0, formalCharge: 0 },
    { id: "a3", element: label ?? "C", x: 40, y: 0, formalCharge: 0, ...(label ? { labelLiteral: true } : {}) }
  ] as MoleculeAtom[];
  const bonds = [
    { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single" },
    { id: "b2", fromAtomId: "a2", toAtomId: "a3", order: "single" }
  ] as MoleculeBond[];
  return { id, type: "molecule", structureFormat: "smiles", structure: "", atoms, bonds, x: 200, y: 200, width: 40, height: 1 } as unknown as MoleculeObject;
}

async function renderWith(initial: ChemDraftDocument): Promise<void> {
  installDomMocks();
  container = document.body.appendChild(document.createElement("div"));
  await act(async () => {
    root = createRoot(container!);
    root.render(createElement(MainWindow, { initialDocument: initial, initialPaletteMode: "hidden", initialRulersVisible: false, nativePalette: false }));
    await Promise.resolve();
  });
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

function figure(nucleus: keyof typeof NUCLEUS_COMMANDS, selected: { objectId: string; sourceFingerprint: string }): PluginPanelReport {
  return {
    title: "NMR Prediction",
    rerunCommandId: NUCLEUS_COMMANDS[nucleus],
    source: { objectId: selected.objectId, sourceFingerprint: selected.sourceFingerprint },
    sections: [{ kind: "linkedFigure", title: `Predicted ${nucleus} NMR`, spectrum: { nucleus, domain: { min: 0, max: 10 }, reversed: true, peaks: [] } }]
  } as unknown as PluginPanelReport;
}

function registerPredictor(gates: { release?: Promise<void>; fail?: boolean } = {}): { reads: string[][] } {
  const reads: string[][] = [];
  const predict = (nucleus: keyof typeof NUCLEUS_COMMANDS, options: { wait?: () => Promise<void>; failWith?: () => string | undefined } = {}) =>
    async (context: PluginCommandContext) => {
      await options.wait?.();
      const selection = await context.selection!.getSelection();
      reads.push([...selection.molecules.map((entry) => entry.objectId)]);
      const [selected] = selection.molecules;
      if (!selected) return { ok: false, error: { code: "NO_SELECTION", message: "Select one molecule before predicting an NMR spectrum." } };
      await context.panels!.showReport(PANEL, { title: "NMR Prediction", sections: [{ kind: "text", body: `Predicting ${nucleus}…` }] } as PluginPanelReport);
      const failure = options.failWith?.();
      if (failure) {
        await context.panels!.showReport(PANEL, { title: "NMR Prediction", sections: [{ kind: "text", title: "Prediction failed", body: failure }] } as PluginPanelReport);
        return { ok: false, error: { code: "PROVIDER_FAILURE", message: failure } };
      }
      await context.panels!.showReport(PANEL, figure(nucleus, selected));
      return { ok: true };
    };
  act(() => {
    captured.runtime!.registerPlugin({
      id: NMR_PREDICTOR_PLUGIN_ID, name: "NMR predictor", version: "0.5.0", apiVersion: "^0.1.25", entry: "index.js",
      permissions: ["selection.read", "ui.panel"],
      contributes: {
        commands: Object.values(NUCLEUS_COMMANDS).map((id) => ({ id, title: id })),
        panels: [{ id: PANEL, title: "NMR Prediction" }]
      }
    } as never, { commandHandlers: {
      [NUCLEUS_COMMANDS["1H"]]: predict("1H"),
      [NUCLEUS_COMMANDS["13C"]]: predict("13C"),
      [NUCLEUS_COMMANDS["19F"]]: predict("19F", { wait: () => gates.release ?? Promise.resolve(), failWith: () => (gates.fail ? "No fluorine model. (X)" : undefined) }),
      [NUCLEUS_COMMANDS["31P"]]: predict("31P")
    } });
  });
  return { reads };
}

const select = () => container!.querySelector<HTMLSelectElement>(".nucleus-menu select");
const figureTitle = () => container!.querySelector(".nmr-figure h4")?.textContent;

async function choose(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select()!, value);
    select()!.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
}

function documentWith(selection: string[]): ChemDraftDocument {
  const base = createPhase4Document("Nucleus switch");
  const pageId = base.pages[0]!.id;
  return applyPatch(base, {
    op: "batch",
    patches: [
      { op: "addObject", pageId, object: molecule("m1", "CF3") },
      { op: "addObject", pageId, object: { ...molecule("m2"), x: 320 } },
      { op: "setSelection", objectIds: selection }
    ]
  });
}

describe("MainWindow nucleus switch (in-page panel)", () => {
  it("switches the nucleus of the shown molecule in the same panel while the selection is something else", async () => {
    await renderWith(documentWith(["m1"]));
    let release!: () => void;
    const { reads } = registerPredictor({ release: new Promise<void>((resolve) => { release = resolve; }) });
    await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
    await flush();
    expect(figureTitle()).toBe("Predicted 1H NMR");
    // 19F is offered because the molecule carries a drawn CF3; 31P is not, nothing there has P.
    expect([...select()!.options].map((option) => option.value)).toEqual(["1H", "13C", "19F"]);
    select()!.focus();
    await choose("19F");
    await flush();
    // The old spectrum stays, the menu shows the new choice, and a status says it is running.
    expect(figureTitle()).toBe("Predicted 1H NMR");
    expect(select()!.value).toBe("19F");
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toContain("Predicting");
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    await flush();
    expect(figureTitle()).toBe("Predicted 19F NMR");
    expect(select()!.value).toBe("19F");
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toBe("");
    expect(document.activeElement).toBe(select());
    // The plugin read the one molecule, and the app's own selection never changed.
    expect(reads.at(-1)).toEqual(["m1"]);
    expect(captured.runtime!.panels.getOpenPanel()!.report.source!.objectId).toBe("m1");
  });

  it("says why in the panel when the plugin fails, and the old spectrum and nucleus stay", async () => {
    await renderWith(documentWith(["m1"]));
    registerPredictor({ fail: true });
    await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
    await flush();
    await choose("19F");
    await flush();
    await flush();
    expect(figureTitle()).toBe("Predicted 1H NMR");
    expect(select()!.value).toBe("1H");
    expect(container!.querySelector('[role="alert"]')!.textContent).toBe("Prediction failed: No fluorine model. (X)");
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toBe("");
    // The next choice dismisses the line.
    await choose("13C");
    await flush();
    await flush();
    expect(container!.querySelector('[role="alert"]')).toBeNull();
    expect(figureTitle()).toBe("Predicted 13C NMR");
  });

  it("refuses with a line in the window when the molecule is no longer in the document", async () => {
    await renderWith(documentWith(["m2"]));
    const { reads } = registerPredictor();
    act(() => { captured.runtime!.panels.showReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, figure("1H", { objectId: "gone", sourceFingerprint: "x" })); });
    await flush();
    expect([...select()!.options].map((option) => option.value)).toEqual(["1H", "13C"]);
    await choose("13C");
    await flush();
    await flush();
    // The molecule that is selected now is not predicted in its place.
    expect(reads).toEqual([]);
    expect(figureTitle()).toBe("Predicted 1H NMR");
    expect(select()!.value).toBe("1H");
    expect(container!.querySelector('[role="alert"]')!.textContent).toBe(MOLECULE_GONE_REASON);
  });

  it("refuses after the molecule is deleted, and predicts it again after Undo", async () => {
    await renderWith(documentWith(["m1"]));
    const { reads } = registerPredictor();
    await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
    await flush();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
    await flush();
    await choose("13C");
    await flush();
    expect(container!.querySelector('[role="alert"]')!.textContent).toBe(MOLECULE_GONE_REASON);
    expect(reads).toEqual([["m1"]]);
    await act(async () => { await captured.runtime!.invokeCommand("edit.undo"); });
    await flush();
    await choose("13C");
    await flush();
    await flush();
    expect(figureTitle()).toBe("Predicted 13C NMR");
    expect(reads).toEqual([["m1"], ["m1"]]);
  });

  it("keeps the menu working after the app's Flip and Rotate commands", async () => {
    await renderWith(documentWith(["m1"]));
    const { reads } = registerPredictor();
    await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
    await flush();
    for (const [command, nucleus] of [["layout.flipHorizontal", "13C"], ["layout.flipVertical", "1H"], ["layout.rotate90", "13C"]] as const) {
      await act(async () => { await captured.runtime!.invokeCommand(command); });
      await flush();
      await choose(nucleus);
      await flush();
      await flush();
      expect(container!.querySelector('[role="alert"]')).toBeNull();
      expect(figureTitle()).toBe(`Predicted ${nucleus} NMR`);
    }
    expect(reads).toEqual([["m1"], ["m1"], ["m1"], ["m1"]]);
  });

  it("refuses from another tab, and ends the switch when the molecule's tab closes", async () => {
    await renderWith(documentWith(["m1"]));
    let release!: () => void;
    const { reads } = registerPredictor({ release: new Promise<void>((resolve) => { release = resolve; }) });
    const invoke = (commandId: string) => act(async () => { await captured.runtime!.invokeCommand(commandId); });
    const line = () => container!.querySelector('[role="alert"]')?.textContent;
    await invoke(NUCLEUS_COMMANDS["1H"]);
    await flush();
    await invoke("document.new");
    await flush();
    await choose("13C");
    await flush();
    // The line over the report says why, so the menu draws no box of its own and goes back to the spectrum shown.
    expect(line()).toBeUndefined();
    expect(container!.querySelector('[data-testid="plugin-panel-stale"]')!.textContent).toBe(OTHER_TAB_REASON);
    expect(select()!.value).toBe("1H");
    expect(reads).toEqual([["m1"]]);
    await invoke("document.previousTab");
    await flush();
    await choose("19F");
    await flush();
    expect(line()).toBeUndefined();
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toContain("Predicting");
    await invoke("document.closeTab");
    await flush();
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toBe("");
    expect(line()).toBe(DOCUMENT_CLOSED_REASON);
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    await flush();
    expect(figureTitle()).toBe("Predicted 1H NMR");
  });

  it("sends a native window the options and the state with the report, and a new revision for a menu-only change", async () => {
    await renderWith(documentWith(["m1"]));
    let release!: () => void;
    registerPredictor({ release: new Promise<void>((resolve) => { release = resolve; }) });
    const sent: PluginPanelReportPayload[] = [];
    const record = (event: Event) => sent.push((event as CustomEvent<PluginPanelReportPayload>).detail);
    window.addEventListener(PLUGIN_PANEL_REPORT_EVENT, record);
    try {
      await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
      await flush();
      act(() => captured.runtime!.panels.detachPanel(NMR_PREDICTOR_PLUGIN_ID, PANEL));
      await flush();
      const first = sent.at(-1)!;
      expect(first.nucleusSwitch).toEqual({ options: ["1H", "13C", "19F"], selected: "1H", busy: false });
      expect(first.reportRevision).toBe(first.revision);

      const started = captured.runtime!.nucleusSwitch.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F");
      expect(started).toEqual({ ok: true });
      await flush();
      const busy = sent.at(-1)!;
      expect(busy.revision).toBeGreaterThan(first.revision);
      expect(busy.report).toBe(first.report);
      expect(busy.reportRevision).toBe(first.reportRevision);
      expect(busy.nucleusSwitch).toEqual({ options: ["1H", "13C", "19F"], selected: "19F", busy: true });

      await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 20)); });
      await flush();
      const done = sent.at(-1)!;
      expect(done.report).not.toBe(first.report);
      expect(done.reportRevision).toBe(done.revision);
      expect(done.nucleusSwitch).toEqual({ options: ["1H", "13C", "19F"], selected: "19F", busy: false });
    } finally {
      window.removeEventListener(PLUGIN_PANEL_REPORT_EVENT, record);
    }
  });

  /** The figure another Analyze run would answer with, for molecule `objectId` of `shown`. */
  const figureFor = (shown: ChemDraftDocument, objectId: string) => {
    const [entry] = buildPluginSelectionSnapshot({ ...shown, selection: { ...shown.selection, objectIds: [objectId] } }).molecules;
    return figure("1H", entry!);
  };

  it("does not predict a newer report's molecule for a choice made on the one still on the screen", async () => {
    const shown = documentWith(["m1"]);
    await renderWith(shown);
    const { reads } = registerPredictor();
    await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
    await flush();
    // The next report is in place, and the panel has not drawn it yet.
    await act(async () => {
      captured.runtime!.panels.showReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, figureFor(shown, "m2"));
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select()!, "13C");
      select()!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(reads).toEqual([["m1"]]);
    // The new report is not blamed for the choice made on the old one.
    expect(container!.querySelector('[role="alert"]')).toBeNull();
    expect(select()!.value).toBe("1H");
    await choose("13C");
    await flush();
    expect(reads).toEqual([["m1"], ["m2"]]);
  });

  it("refuses a panel window's choice unless it carries the number of the current report", async () => {
    const shown = documentWith(["m1"]);
    await renderWith(shown);
    const { reads } = registerPredictor();
    const sent: PluginPanelReportPayload[] = [];
    const record = (event: Event) => sent.push((event as CustomEvent<PluginPanelReportPayload>).detail);
    const results = new Map<string, unknown>();
    const answered = (event: Event) => {
      const { id, result } = (event as CustomEvent<{ id: string; result: unknown }>).detail;
      results.set(id, result);
    };
    window.addEventListener(PLUGIN_PANEL_REPORT_EVENT, record);
    window.addEventListener(PLUGIN_PANEL_ACTION_RESULT_EVENT, answered);
    const send = (id: string, reportRevision?: number) => captured.action!(id, {
      panelId: PANEL, sectionId: "nucleus-switch", control: "select", controlId: "nucleus", selected: "13C",
      ...(reportRevision === undefined ? {} : { reportRevision })
    }, pluginPanelWindowLabel({ pluginId: NMR_PREDICTOR_PLUGIN_ID, panelId: PANEL }));
    const refused = { ok: false, reason: NEWER_SPECTRUM_REASON };
    try {
      await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
      await flush();
      act(() => captured.runtime!.panels.detachPanel(NMR_PREDICTOR_PLUGIN_ID, PANEL));
      await flush();
      const first = sent.at(-1)!.reportRevision!;
      await act(async () => {
        captured.runtime!.panels.showReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, figureFor(shown, "m2"));
        // The document window holds the new report and has not sent it to the window.
        send("before-broadcast", first);
      });
      await flush();
      const second = sent.at(-1)!.reportRevision!;
      expect(second).toBeGreaterThan(first);
      await act(async () => { send("old", first); send("none"); });
      expect(results).toEqual(new Map([["before-broadcast", refused], ["old", refused], ["none", refused]]));
      expect(reads).toEqual([["m1"]]);
      await act(async () => { send("current", second); });
      await flush();
      expect(results.get("current")).toEqual({ ok: true });
      expect(reads).toEqual([["m1"], ["m2"]]);
    } finally {
      window.removeEventListener(PLUGIN_PANEL_REPORT_EVENT, record);
      window.removeEventListener(PLUGIN_PANEL_ACTION_RESULT_EVENT, answered);
    }
  });

  it("shows no menu for a report without a figure", async () => {
    await renderWith(documentWith(["m1"]));
    registerPredictor();
    act(() => { captured.runtime!.panels.showReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { title: "Other", sections: [{ kind: "text", body: "No figure." }] } as PluginPanelReport); });
    await flush();
    expect(select()).toBeNull();
  });
});

const OTHER_ID = "org.example.other";
const OTHER_PANEL = "panel.other.report";
const OTHER_COMMAND = "plugin.other.run";
const NO_SELECTION = "Select one molecule before predicting an NMR spectrum.";
const RUN_AGAIN_NO_SELECTION = "Select one molecule before predicting an NMR spectrum. The molecule of this spectrum is no longer in the open document. Select the molecule and click Run again.";

const runAgainButton = () => container!.querySelector<HTMLButtonElement>(".plugin-panel-run-again");
const problem = () => container!.querySelector('[role="alert"]')?.textContent;
const statusLine = () => container!.textContent!;

/** A panel of the predictor showing the spectrum of `objectId`, with `selection` selected. */
async function showSpectrumOf(objectId: string, selection: string[], gates?: Parameters<typeof registerPredictor>[0]) {
  const shown = documentWith(selection);
  await renderWith(shown);
  const predictor = registerPredictor(gates);
  const [entry] = buildPluginSelectionSnapshot({ ...shown, selection: { ...shown.selection, objectIds: [objectId] } }).molecules;
  act(() => { captured.runtime!.panels.showReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, figure("1H", entry!)); });
  await flush();
  return { ...predictor, shown, report: captured.runtime!.panels.getOpenPanel()!.report };
}

/** The same, with the molecule of the spectrum no longer there. */
async function showSpectrumOfGoneMolecule(selection: string[]) {
  await renderWith(documentWith(selection));
  const predictor = registerPredictor();
  act(() => { captured.runtime!.panels.showReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, figure("1H", { objectId: "gone", sourceFingerprint: "x" })); });
  await flush();
  return { ...predictor, report: captured.runtime!.panels.getOpenPanel()!.report };
}

/** Registers another plugin with a panel; its command records what it read and fails with nothing selected. */
function registerOther(): { reads: string[][] } {
  const reads: string[][] = [];
  act(() => {
    captured.runtime!.registerPlugin({
      id: OTHER_ID, name: "Other", version: "1.0.0", apiVersion: "^0.1.25", entry: "index.js",
      permissions: ["selection.read", "ui.panel"],
      contributes: { commands: [{ id: OTHER_COMMAND, title: "Run" }], panels: [{ id: OTHER_PANEL, title: "Other" }] }
    } as never, { commandHandlers: {
      [OTHER_COMMAND]: async (context: PluginCommandContext) => {
        const selection = await context.selection!.getSelection();
        reads.push(selection.molecules.map((entry) => entry.objectId));
        return selection.molecules.length ? { ok: true } : { ok: false, error: { code: "NO_SELECTION", message: "Pick something." } };
      }
    } });
  });
  return { reads };
}

const otherReport = (source: { objectId: string; sourceFingerprint: string }) =>
  ({ ...figure("1H", source), title: "Other", rerunCommandId: OTHER_COMMAND }) as PluginPanelReport;

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => { button.click(); await Promise.resolve(); });
  await flush();
  await flush();
}

describe("MainWindow Run again (in-page panel)", () => {
  it.each([["another molecule selected", ["m2"]], ["nothing selected", []]])(
    "predicts the window's unchanged molecule with %s", async (_name, selection) => {
      const { reads, report } = await showSpectrumOf("m1", selection as string[]);
      await click(runAgainButton()!);
      expect(reads).toEqual([["m1"]]);
      const next = captured.runtime!.panels.getOpenPanel()!.report;
      expect(next).not.toBe(report);
      expect(next.source!.objectId).toBe("m1");
      expect(figureTitle()).toBe("Predicted 1H NMR");
      expect(problem()).toBeUndefined();
    });

  it("predicts the selection when the window's molecule is gone", async () => {
    const { reads } = await showSpectrumOfGoneMolecule(["m2"]);
    await click(runAgainButton()!);
    expect(reads).toEqual([["m2"]]);
    expect(captured.runtime!.panels.getOpenPanel()!.report.source!.objectId).toBe("m2");
    expect(problem()).toBeUndefined();
  });

  it("says in the window why nothing was predicted, and again after the message was closed", async () => {
    const { reads, report } = await showSpectrumOfGoneMolecule([]);
    for (let time = 1; time <= 2; time += 1) {
      await click(runAgainButton()!);
      expect(reads).toHaveLength(time);
      expect(problem()).toBe(RUN_AGAIN_NO_SELECTION);
      expect(statusLine()).toContain(`Plugin command failed: ${NO_SELECTION}`);
      expect(captured.runtime!.panels.getOpenPanel()!.report).toBe(report);
      await click(container!.querySelector<HTMLButtonElement>(".nmr-problem-close")!);
      expect(problem()).toBeUndefined();
    }
  });

  it("refuses from another tab and says why once, in the line over the report", async () => {
    await renderWith(documentWith(["m1"]));
    const { reads } = registerPredictor();
    await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
    await flush();
    await act(async () => { await captured.runtime!.invokeCommand("document.new"); });
    await flush();
    await click(runAgainButton()!);
    expect(problem()).toBeUndefined();
    expect(container!.querySelector('[data-testid="plugin-panel-stale"]')!.textContent).toBe(OTHER_TAB_REASON);
    expect(reads).toEqual([["m1"]]);
    expect(figureTitle()).toBe("Predicted 1H NMR");
  });

  it("ends a running switch and predicts the nucleus on the screen", async () => {
    await renderWith(documentWith(["m1"]));
    let release!: () => void;
    const { reads } = registerPredictor({ release: new Promise<void>((resolve) => { release = resolve; }) });
    await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
    await flush();
    await choose("19F");
    await flush();
    await click(runAgainButton()!);
    expect(reads).toEqual([["m1"], ["m1"]]);
    expect(select()!.value).toBe("1H");
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toBe("");
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    await flush();
    expect(figureTitle()).toBe("Predicted 1H NMR");
  });

  it("runs nothing for a click on a report that has been replaced", async () => {
    const { reads, report } = await showSpectrumOf("m1", ["m2"]);
    await act(async () => {
      captured.runtime!.panels.showReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { ...report });
      runAgainButton()!.click();
    });
    await flush();
    expect(reads).toEqual([]);
  });

  it("runs nothing when another plugin's report replaced the clicked panel just before the click", async () => {
    const { reads, shown } = await showSpectrumOf("m1", ["m2"]);
    const other = registerOther();
    const [entry] = buildPluginSelectionSnapshot({ ...shown, selection: { ...shown.selection, objectIds: ["m1"] } }).molecules;
    await act(async () => {
      captured.runtime!.panels.showReport(OTHER_ID, OTHER_PANEL, otherReport(entry!));
      runAgainButton()!.click();
    });
    await flush();
    expect(reads).toEqual([]);
    expect(other.reads).toEqual([]);
  });

  it("keeps another plugin's Run again the plain command on the selection, with no line in its window", async () => {
    const shown = documentWith(["m2"]);
    await renderWith(shown);
    const other = registerOther();
    const [entry] = buildPluginSelectionSnapshot({ ...shown, selection: { ...shown.selection, objectIds: ["m1"] } }).molecules;
    act(() => { captured.runtime!.panels.showReport(OTHER_ID, OTHER_PANEL, otherReport(entry!)); });
    await flush();
    await click(runAgainButton()!);
    expect(other.reads).toEqual([["m2"]]);
  });
});

describe("MainWindow Run again (panel window)", () => {
  const sent: PluginPanelReportPayload[] = [];
  const record = (event: Event) => sent.push((event as CustomEvent<PluginPanelReportPayload>).detail);
  const identity = { pluginId: NMR_PREDICTOR_PLUGIN_ID, panelId: PANEL };
  afterEach(() => window.removeEventListener(PLUGIN_PANEL_REPORT_EVENT, record));

  async function detach(pluginId = NMR_PREDICTOR_PLUGIN_ID, panelId = PANEL): Promise<number> {
    sent.length = 0;
    window.addEventListener(PLUGIN_PANEL_REPORT_EVENT, record);
    act(() => captured.runtime!.panels.detachPanel(pluginId, panelId));
    await flush();
    return sent.at(-1)!.reportRevision!;
  }

  const rerun = async (request: Parameters<typeof requestPluginPanelRerun>[0]) => {
    await act(async () => { await requestPluginPanelRerun(request); });
    await flush();
    await flush();
  };

  it.each([["another molecule selected", ["m2"]], ["nothing selected", []]])(
    "predicts the window's unchanged molecule with %s", async (_name, selection) => {
      const { reads } = await showSpectrumOf("m1", selection as string[]);
      const revision = await detach();
      await rerun({ ...identity, reportRevision: revision });
      expect(reads).toEqual([["m1"]]);
      expect(sent.at(-1)!.report.source!.objectId).toBe("m1");
      expect(sent.at(-1)!.reportRevision).toBeGreaterThan(revision);
      expect(sent.at(-1)!.nucleusSwitch!.error).toBeUndefined();
    });

  it("predicts the selection when the window's molecule is gone, and says why when it cannot", async () => {
    const selected = await showSpectrumOfGoneMolecule(["m2"]);
    await rerun({ ...identity, reportRevision: await detach() });
    expect(selected.reads).toEqual([["m2"]]);
    expect(sent.at(-1)!.report.source!.objectId).toBe("m2");

    act(() => root?.unmount());
    container?.remove();
    const nothing = await showSpectrumOfGoneMolecule([]);
    const revision = await detach();
    await rerun({ ...identity, reportRevision: revision });
    expect(nothing.reads).toEqual([[]]);
    expect(sent.at(-1)!.nucleusSwitch!.error).toBe(RUN_AGAIN_NO_SELECTION);
    expect(sent.at(-1)!.report).toBe(nothing.report);
    expect(sent.at(-1)!.reportRevision).toBe(revision);
  });

  it("refuses from another tab, and ends a running switch in its own tab", async () => {
    await renderWith(documentWith(["m1"]));
    let release!: () => void;
    const { reads } = registerPredictor({ release: new Promise<void>((resolve) => { release = resolve; }) });
    await act(async () => { await captured.runtime!.invokeCommand(NUCLEUS_COMMANDS["1H"]); });
    await flush();
    const revision = await detach();
    act(() => { captured.runtime!.nucleusSwitch.start(NMR_PREDICTOR_PLUGIN_ID, PANEL, "19F"); });
    await flush();
    await rerun({ ...identity, reportRevision: revision });
    expect(reads).toEqual([["m1"], ["m1"]]);
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    await flush();
    expect(sent.at(-1)!.nucleusSwitch).toMatchObject({ selected: "1H", busy: false });
    const before = reads.length;
    await act(async () => { await captured.runtime!.invokeCommand("document.new"); });
    await flush();
    await rerun({ ...identity, reportRevision: sent.at(-1)!.reportRevision! });
    expect(reads).toHaveLength(before);
    expect(sent.at(-1)!.nucleusSwitch!.error).toBe(OTHER_TAB_REASON);
  });

  it("runs nothing unless the click carries the number of the current report", async () => {
    const { reads, report } = await showSpectrumOf("m1", ["m2"]);
    const first = await detach();
    await act(async () => {
      captured.runtime!.panels.showReport(NMR_PREDICTOR_PLUGIN_ID, PANEL, { ...report });
      // The document window holds the new report and has not sent it to the window.
      await requestPluginPanelRerun({ ...identity, reportRevision: first });
    });
    await flush();
    await rerun({ ...identity, reportRevision: first });
    await rerun(identity);
    expect(reads).toEqual([]);
    await rerun({ ...identity, reportRevision: sent.at(-1)!.reportRevision! });
    expect(reads).toEqual([["m1"]]);
  });

  it("runs another plugin's command on the selection, its message as it always was", async () => {
    const shown = documentWith(["m2"]);
    await renderWith(shown);
    const other = registerOther();
    const [entry] = buildPluginSelectionSnapshot({ ...shown, selection: { ...shown.selection, objectIds: ["m1"] } }).molecules;
    act(() => { captured.runtime!.panels.showReport(OTHER_ID, OTHER_PANEL, otherReport(entry!)); });
    await flush();
    await detach(OTHER_ID, OTHER_PANEL);
    await rerun({ pluginId: OTHER_ID, panelId: OTHER_PANEL });
    expect(other.reads).toEqual([["m2"]]);
    expect(sent.at(-1)!.nucleusSwitch).toBeUndefined();
  });
});

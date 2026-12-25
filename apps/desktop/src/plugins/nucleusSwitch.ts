import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { nativeSingleBondGraphMetadata } from "@chemdraft/document-workflow-core";
import { nativeElementFromAtomLabel, parseCondensedLabelFormula } from "@chemdraft/layout-engine";
import type { PluginPanelReport, PluginSelectionSnapshot } from "@chemdraft/plugin-api";

import { documentHydrogenCounts } from "./nmrDocumentHydrogens";
import { buildPluginSelectionSnapshot } from "./selectionSnapshot";
import {
  isSwitchNucleus, nucleusFromPanelAction, reportHasFigure, shownNucleus, SWITCH_NUCLEI,
  type NucleusSwitchView, type SwitchNucleus
} from "./nucleusSwitchView";

export * from "./nucleusSwitchView";

/**
 * Switching the nucleus inside the NMR Prediction window.
 *
 * The released predictor has one command per nucleus. A choice in the window runs that command for
 * the molecule the window shows, on the app's side only: the invocation gets a selection snapshot
 * that holds just that molecule (`ScopedInvocation.selection`), and the reports it shows are
 * filtered by the invocation (`ScopedInvocation.admit`), so the old spectrum stays until the new
 * one arrives. Nothing here reaches the plugin API, the document's selection or its history.
 */

export const NMR_PREDICTOR_PLUGIN_ID = "org.chemdraft.nmr.predictor";

/** The predictor's own command for each nucleus (its manifest, version 0.5.0). */
export const NUCLEUS_COMMANDS: Readonly<Record<SwitchNucleus, string>> = {
  "1H": "plugin.nmrPredictor.predictWithProtonExperimental",
  "13C": "plugin.nmrPredictor.predictSelectedStructure",
  "19F": "plugin.nmrPredictor.predictFluorine",
  "31P": "plugin.nmrPredictor.predictPhosphorus"
};

/** The element a nucleus needs in the molecule (1H and 13C are always there to ask for). */
const NUCLEUS_ELEMENT: Readonly<Record<SwitchNucleus, string | undefined>> = {
  "1H": undefined,
  "13C": undefined,
  "19F": "F",
  "31P": "P"
};

/** The molecule an object id names, and its page. */
export function findMoleculeById(
  document: ChemDraftDocument | undefined,
  objectId: string
): { molecule: MoleculeObject; pageId: string } | undefined {
  for (const page of document?.pages ?? []) {
    for (const object of page.objects) {
      if (object.type === "molecule" && object.id === objectId) return { molecule: object, pageId: page.id };
    }
  }
  return undefined;
}

const elementCache = new WeakMap<MoleculeObject, ReadonlySet<string>>();

/**
 * The elements of the molecule as drawn, its label groups read as what they stand for: the formula
 * the drawing means (a typed "CF3", "PPh3", "OTf" or "PMe3" counts its F or P), never the letters of
 * a figure. Cached per molecule object, since the answer is read after every document change.
 */
export function moleculeElements(molecule: MoleculeObject): ReadonlySet<string> {
  const cached = elementCache.get(molecule);
  if (cached) return cached;
  const elements = new Set<string>();
  const addFormula = (formula: string | undefined) => {
    for (const token of formula?.matchAll(/\[\d+([A-Z][a-z]?)\]|([A-Z][a-z]?)/g) ?? []) elements.add((token[1] ?? token[2])!);
  };
  if (molecule.atoms?.length) {
    try {
      addFormula(nativeSingleBondGraphMetadata(molecule.atoms, molecule.bonds).formula);
    } catch {
      // The atoms below still say which elements are drawn.
    }
    for (const atom of molecule.atoms) {
      const element = nativeElementFromAtomLabel(atom.element);
      if (element) elements.add(element);
      else for (const label of parseCondensedLabelFormula(atom.element)?.keys() ?? []) elements.add(label);
    }
  } else {
    addFormula(molecule.chemistry?.formula);
  }
  elementCache.set(molecule, elements);
  return elements;
}

/** What the host knows of a command the menu would run. */
export interface NucleusCommandInfo {
  readonly pluginId?: string;
  readonly enabled: boolean;
}

/** Whether `commandId` is this plugin's own registered, enabled command (another plugin's same-named one is not). */
function offeredByPredictor(getCommand: (commandId: string) => NucleusCommandInfo | undefined, commandId: string): boolean {
  const command = getCommand(commandId);
  return command !== undefined && command.pluginId === NMR_PREDICTOR_PLUGIN_ID && command.enabled;
}

/**
 * The nuclei the menu lists: 1H and 13C, 19F when the molecule has F, 31P when it has P, each only
 * when the installed predictor registers its command and has it enabled.
 */
export function nucleusOptions(
  molecule: MoleculeObject | undefined,
  getCommand: (commandId: string) => NucleusCommandInfo | undefined
): SwitchNucleus[] {
  const elements = molecule ? moleculeElements(molecule) : new Set<string>();
  return SWITCH_NUCLEI.filter((nucleus) => {
    const element = NUCLEUS_ELEMENT[nucleus];
    return (element === undefined || elements.has(element)) && offeredByPredictor(getCommand, NUCLEUS_COMMANDS[nucleus]);
  });
}

/**
 * A run of one nucleus's command with its own view of the world. The app hands it to
 * `DesktopPluginRuntime.invokeCommand`; it is scoped to that one invocation, as selection warnings are.
 */
export interface ScopedInvocation {
  /** The selection this invocation reads, in place of the document's. Called for each read, with the invocation's warning collector. */
  selection(warnings: string[]): PluginSelectionSnapshot;
  /** Whether a report this invocation shows for a panel may reach the window. */
  admit(pluginId: string, panelId: string, report: PluginPanelReport): boolean;
}

/** Where a panel report came from: a scoped switch, or any other command (with the tab it was started in). */
export interface ReportOrigin {
  readonly scope?: ScopedInvocation;
  readonly tabId?: string;
}

export interface NucleusSwitchDeps {
  getDocument(): ChemDraftDocument | undefined;
  getActiveTabId(): string | undefined;
  getCommand(commandId: string): NucleusCommandInfo | undefined;
  /** The panel as the user sees it, open in the page or in its own window. */
  getPanel(pluginId: string, panelId: string): { readonly report: PluginPanelReport } | undefined;
  /** Runs a command of the plugin with a scope; resolves with the command's result and rejects when it throws. */
  invoke(commandId: string, scope: ScopedInvocation, selectionWarnings: string[]): Promise<unknown>;
}

export type NucleusSwitchStart =
  | { readonly ok: true }
  /** The molecule is gone or in another tab: the caller does what Run again does with this command. */
  | { readonly ok: true; readonly runAgain: string }
  | { readonly ok: false; readonly reason: string };

interface Run {
  readonly id: number;
  readonly nucleus: SwitchNucleus;
  readonly tabId: string | undefined;
  readonly held: PluginPanelReport[];
  /** Set once the run's spectrum has been shown. */
  shown: boolean;
}

interface PanelState {
  running?: Run;
  error?: string;
  /** The tab whose document the shown report was computed in. */
  tabId?: string;
}

const EMPTY_SELECTION: PluginSelectionSnapshot = Object.freeze({ objectIds: [], molecules: [] });

function panelKey(pluginId: string, panelId: string): string {
  return `${pluginId.length}:${pluginId}${panelId}`;
}

function failureMessage(result: unknown): string | undefined {
  if (result !== null && typeof result === "object" && (result as { ok?: unknown }).ok === false) {
    const error = (result as { error?: { message?: unknown; code?: unknown } }).error;
    if (typeof error?.message === "string" && error.message) return error.message;
    if (typeof error?.code === "string" && error.code) return error.code;
    return "The prediction did not finish.";
  }
  return undefined;
}

/** The plugin's own words in a report that ended without a figure: its titled text sections, else its text. */
export function reportExplanation(report: PluginPanelReport | undefined): string | undefined {
  if (!report) return undefined;
  const texts = report.sections.flatMap((section) => section.kind === "text" && section.body.trim() ? [section] : []);
  const titled = texts.filter((section) => section.title?.trim());
  const chosen = titled.length > 0 ? titled : texts;
  if (chosen.length === 0) return undefined;
  const lines = chosen.map((section) => {
    const body = section.body.trim();
    const title = section.title?.trim();
    return title && !body.startsWith(title) ? `${title}: ${body}` : body;
  });
  return lines.join("\n").slice(0, 1000);
}

/**
 * Switches the nucleus of an NMR Prediction panel, in the document window where the plugin runtime
 * lives. One instance per runtime. The views read {@link viewFor}; the windows send a choice that
 * ends in {@link start}; the runtime asks {@link admit}-style questions through each run's scope.
 */
export class NucleusSwitchController {
  private readonly states = new Map<string, PanelState>();
  private readonly listeners = new Set<() => void>();
  private nextRun = 0;
  private statusSink: ((message: string) => void) | undefined;

  constructor(private readonly deps: NucleusSwitchDeps) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Where selection warnings from a run go once it has ended. */
  setStatusSink(sink: ((message: string) => void) | undefined): void {
    this.statusSink = sink;
  }

  /**
   * The menu for a panel, or undefined where there is none: another plugin's panel, a report without
   * exactly one figure, fewer than two nuclei to choose from, or a figure of a nucleus not offered.
   */
  viewFor(
    pluginId: string,
    panelId: string,
    report: PluginPanelReport,
    document: ChemDraftDocument | undefined = this.deps.getDocument()
  ): NucleusSwitchView | undefined {
    if (pluginId !== NMR_PREDICTOR_PLUGIN_ID) return undefined;
    const shown = shownNucleus(report);
    if (!shown) return undefined;
    const molecule = report.source ? findMoleculeById(document, report.source.objectId)?.molecule : undefined;
    const options = nucleusOptions(molecule, (commandId) => this.deps.getCommand(commandId));
    if (options.length < 2 || !options.includes(shown)) return undefined;
    const state = this.states.get(panelKey(pluginId, panelId));
    const hydrogens = documentHydrogenCounts(document, report);
    return {
      options,
      selected: state?.running?.nucleus ?? shown,
      busy: state?.running !== undefined,
      ...(state?.error ? { error: state.error } : {}),
      ...(hydrogens ? { hydrogens } : {})
    };
  }

  /**
   * A choice from the menu of the panel `pluginId`/`panelId`. Starts the plugin's command for that
   * nucleus on the molecule the shown report is about. Where that molecule is gone, or belongs to
   * another tab than the active one, nothing is scoped and the caller runs the command as Run again does.
   */
  start(pluginId: string, panelId: string, nucleus: unknown): NucleusSwitchStart {
    if (pluginId !== NMR_PREDICTOR_PLUGIN_ID) return { ok: false, reason: "This panel has no nucleus menu." };
    if (!isSwitchNucleus(nucleus)) return { ok: false, reason: "That nucleus is not one the predictor offers." };
    const panel = this.deps.getPanel(pluginId, panelId);
    if (!panel) return { ok: false, reason: "This panel is no longer open." };
    const view = this.viewFor(pluginId, panelId, panel.report);
    if (!view) return { ok: false, reason: "This panel has no nucleus menu." };
    if (!view.options.includes(nucleus)) return { ok: false, reason: "That nucleus is not offered for this molecule." };
    const key = panelKey(pluginId, panelId);
    const state = this.states.get(key) ?? {};
    // Choosing what already runs changes nothing. Choosing what is shown while another nucleus runs
    // gives up that run (its reports are held back) without predicting what is already on screen.
    // Either way an old failure line goes.
    const alreadyShown = nucleus === shownNucleus(panel.report);
    if (nucleus === state.running?.nucleus || alreadyShown) {
      let changed = false;
      if (alreadyShown && state.running) {
        delete state.running;
        changed = true;
      }
      if (state.error !== undefined) {
        delete state.error;
        changed = true;
      }
      if (changed) this.notify();
      return { ok: true };
    }
    const commandId = NUCLEUS_COMMANDS[nucleus];
    // The last choice wins: whatever was running no longer matters, and its reports are held back.
    delete state.running;
    delete state.error;
    this.states.set(key, state);

    const source = panel.report.source;
    const located = source ? findMoleculeById(this.deps.getDocument(), source.objectId) : undefined;
    const activeTab = this.deps.getActiveTabId();
    const sameTab = state.tabId === undefined || activeTab === undefined || state.tabId === activeTab;
    if (!source || !located || !sameTab) {
      this.notify();
      return { ok: true, runAgain: commandId };
    }

    const run: Run = { id: ++this.nextRun, nucleus, tabId: activeTab, held: [], shown: false };
    state.running = run;
    const warnings: string[] = [];
    const scope: ScopedInvocation = {
      selection: (collector) => this.moleculeSnapshot(source.objectId, collector),
      admit: (reportPluginId, reportPanelId, report) => this.admitScoped(key, run, reportPluginId, reportPanelId, report)
    };
    this.notify();
    let invocation: Promise<unknown>;
    try {
      invocation = this.deps.invoke(commandId, scope, warnings);
    } catch (error) {
      invocation = Promise.reject(error);
    }
    void invocation.then(
      (result) => this.finish(key, run, warnings, { result }),
      (error: unknown) => this.finish(key, run, warnings, { error })
    );
    return { ok: true };
  }

  /**
   * A report a command that was not a switch shows for a panel (the Analyze menu, Run again): it
   * behaves as it always did, and it ends a switch and clears a failure line.
   */
  noteForeignReport(pluginId: string, panelId: string, tabId: string | undefined): void {
    const key = panelKey(pluginId, panelId);
    const state = this.states.get(key);
    if (pluginId === NMR_PREDICTOR_PLUGIN_ID) this.states.set(key, { tabId });
    if (state?.running || state?.error) this.notify();
  }

  /**
   * A command of the plugin that is not a switch is about to run (the Analyze menu, Run again). It
   * ends a switch and clears a failure line at once, even if it ends up showing no report.
   */
  noteForeignInvocation(pluginId: string): void {
    if (pluginId !== NMR_PREDICTOR_PLUGIN_ID) return;
    let changed = false;
    for (const [key, state] of this.states) {
      if (!key.startsWith(`${pluginId.length}:${pluginId}`) || (!state.running && state.error === undefined)) continue;
      delete state.running;
      delete state.error;
      changed = true;
    }
    if (changed) this.notify();
  }

  /** The window or panel closed: the switch ends and nothing of it is kept. */
  panelClosed(pluginId: string, panelId: string): void {
    if (this.states.delete(panelKey(pluginId, panelId))) this.notify();
  }

  pluginRemoved(pluginId: string): void {
    let changed = false;
    for (const key of [...this.states.keys()]) {
      if (key.startsWith(`${pluginId.length}:${pluginId}`)) {
        this.states.delete(key);
        changed = true;
      }
    }
    if (changed) this.notify();
  }

  private moleculeSnapshot(objectId: string, warnings: string[]): PluginSelectionSnapshot {
    const document = this.deps.getDocument();
    const located = findMoleculeById(document, objectId);
    // A molecule that is gone is an empty selection, which the plugin refuses in its own words;
    // another molecule is never put in its place.
    if (!document || !located) return EMPTY_SELECTION;
    return buildPluginSelectionSnapshot(
      { ...document, selection: { ...document.selection, objectIds: [objectId], pageId: located.pageId } },
      warnings
    );
  }

  private isCurrent(key: string, run: Run): boolean {
    return this.states.get(key)?.running === run;
  }

  private admitScoped(key: string, run: Run, pluginId: string, panelId: string, report: PluginPanelReport): boolean {
    if (key !== panelKey(pluginId, panelId) || !this.isCurrent(key, run)) return false;
    if (!reportHasFigure(report)) {
      run.held.push(report);
      return false;
    }
    const state = this.states.get(key)!;
    delete state.running;
    delete state.error;
    state.tabId = run.tabId;
    run.shown = true;
    this.notify();
    return true;
  }

  private finish(
    key: string,
    run: Run,
    warnings: readonly string[],
    outcome: { result: unknown } | { error: unknown }
  ): void {
    // What the snapshot could not carry faithfully is said when the run ended in its own spectrum or its own failure.
    const current = this.isCurrent(key, run);
    if ((run.shown || current) && warnings.length > 0) this.statusSink?.([...new Set(warnings)].join(" "));
    if (!current) return;
    const state = this.states.get(key)!;
    delete state.running;
    if ("error" in outcome) {
      state.error = outcome.error instanceof Error && outcome.error.message ? outcome.error.message : "The prediction could not run.";
    } else {
      state.error = failureMessage(outcome.result) ??
        reportExplanation(run.held[run.held.length - 1]) ??
        "The prediction finished without a spectrum.";
    }
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/**
 * Answers a window's request for another nucleus (the panel-action message of
 * `requestPluginPanelNucleusSwitch`) in the document window. The command is the controller's own
 * table's, never the message's.
 */
export function answerNucleusSwitchRequest(
  controller: NucleusSwitchController,
  identity: { readonly pluginId: string; readonly panelId: string },
  request: unknown
): NucleusSwitchStart {
  const nucleus = nucleusFromPanelAction(request);
  if (!nucleus) return { ok: false, reason: "This choice was not understood." };
  return controller.start(identity.pluginId, identity.panelId, nucleus);
}

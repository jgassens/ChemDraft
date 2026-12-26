import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { nativeSingleBondGraphMetadata } from "@chemdraft/document-workflow-core";
import { nativeElementFromAtomLabel, parseCondensedLabelFormula } from "@chemdraft/layout-engine";
import type { PluginPanelReport, PluginSelectionSnapshot } from "@chemdraft/plugin-api";

import { captureDocumentFigureDetails, knownDocumentFigureDetails } from "./nmrDocumentFigure";
import { NMR_PREDICTOR_PLUGIN_ID, OTHER_TAB_REASON, RUN_AGAIN_ADVICE } from "./pluginReportWording";
import { buildPluginSelectionSnapshot, sameChemistry, selectedMoleculeSource } from "./selectionSnapshot";
import {
  isSwitchNucleus, limitSwitchError, MOST_ERROR_CHARACTERS, nucleusFromPanelAction, reportHasFigure, shownNucleus, SWITCH_NUCLEI,
  type NucleusSwitchView, type SwitchNucleus
} from "./nucleusSwitchView";

export * from "./nucleusSwitchView";
export { NMR_PREDICTOR_PLUGIN_ID, OTHER_TAB_REASON };

/**
 * Switching the nucleus inside the NMR Prediction window, and running it again.
 *
 * The released predictor has one command per nucleus. A choice in the window runs that command for
 * the molecule the window shows, on the app's side only: the invocation gets a selection snapshot
 * that holds just that molecule, taken when the choice is made (`ScopedInvocation.selection`), and
 * the reports it shows are filtered by the invocation (`ScopedInvocation.admit`), so the old
 * spectrum stays until the one asked for arrives. A molecule that cannot be found for certain, or
 * whose chemistry is no longer what the report was predicted from ({@link sameChemistry}; the
 * fingerprint alone also changes with a flip or a restyle), is refused; another one is never
 * predicted in its place.
 * "Run again" takes the same path for the nucleus on the screen ({@link NucleusSwitchController.runAgain});
 * only where the window's molecule has changed or is gone does the plain command run on the selection.
 * Nothing here reaches the plugin API, the document's selection or its history.
 */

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

interface LocatedMolecule {
  readonly document: ChemDraftDocument;
  readonly molecule: MoleculeObject;
  readonly pageId: string;
}

/**
 * The molecule object a shown report was predicted from. Document molecules are immutable, so the
 * reference keeps it as it was.
 */
export interface PredictedFrom {
  readonly documentId: string;
  readonly sourceFingerprint: string;
  readonly molecule: MoleculeObject;
}

/** Every molecule an object id names, page by page: two pages may hold the same id. */
function moleculesById(document: ChemDraftDocument, objectId: string): LocatedMolecule[] {
  return document.pages.flatMap((page) => page.objects.flatMap((object) =>
    object.type === "molecule" && object.id === objectId ? [{ document, molecule: object, pageId: page.id }] : []));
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
  /** The selection this invocation reads, in place of the document's: the same one for each read. Called with the invocation's warning collector. */
  selection(warnings: string[]): PluginSelectionSnapshot;
  /** The document that selection was taken from, so the figure is drawn on the positions it had there. */
  readonly document?: ChemDraftDocument;
  /** Whether a report this invocation shows for a panel may reach the window. */
  admit(pluginId: string, panelId: string, report: PluginPanelReport): boolean;
  /** Whether this run is still the one its panel waits for; a later choice or command ends that. */
  current(): boolean;
}

/** Where the molecule of a spectrum is: its tab, that tab's document (the key changes when another file replaces it) and its page. */
export interface SpectrumOrigin {
  readonly tabId?: string;
  readonly documentKey?: string;
  readonly pageId?: string;
}

/** One molecule a command read: where it was, and the object it was then. */
export interface MoleculeRead extends SpectrumOrigin {
  readonly predictedFrom?: PredictedFrom;
}

/** Where a panel report came from: a scoped switch, or any other command, with the document it was started in and the molecules it read. */
export interface ReportOrigin extends SpectrumOrigin {
  readonly scope?: ScopedInvocation;
  /** By {@link reportSourceKey}. */
  readonly reads?: ReadonlyMap<string, MoleculeRead>;
}

/** Names the molecule a report says it is about, and the one a selection read gave out. */
export function reportSourceKey(source: { readonly objectId: string; readonly sourceFingerprint: string }): string {
  return JSON.stringify([source.objectId, source.sourceFingerprint]);
}

export interface NucleusSwitchDeps {
  getDocument(): ChemDraftDocument | undefined;
  getActiveTabId(): string | undefined;
  getActiveDocumentKey?(): string | undefined;
  /** The document of an open tab, active or not; undefined once the tab is closed. */
  getDocumentForTab?(tabId: string): ChemDraftDocument | undefined;
  getCommand(commandId: string): NucleusCommandInfo | undefined;
  /** The panel as the user sees it, open in the page or in its own window. */
  getPanel(pluginId: string, panelId: string): { readonly report: PluginPanelReport } | undefined;
  /** Runs a command of the plugin with a scope; resolves with the command's result and rejects when it throws. */
  invoke(commandId: string, scope: ScopedInvocation, selectionWarnings: string[]): Promise<unknown>;
}

export type NucleusSwitchStart =
  | { readonly ok: true }
  /** Nothing was started; the window shows the reason and the menu stays on the nucleus shown. */
  | { readonly ok: false; readonly reason: string };

export const MOLECULE_GONE_REASON = `The molecule of this spectrum is no longer in the open document. ${RUN_AGAIN_ADVICE}`;
export const MOLECULE_CHANGED_REASON = `This molecule has changed since the spectrum was predicted. ${RUN_AGAIN_ADVICE}`;
export const MOLECULE_UNCLEAR_REASON = `The document has more than one molecule this spectrum could belong to. ${RUN_AGAIN_ADVICE}`;
export const WRONG_FIGURE_REASON =
  "The predictor answered with a spectrum of another nucleus or another molecule, so it is not shown.";
export const DOCUMENT_CLOSED_REASON = "The document of this spectrum was closed, so the prediction was stopped.";
export const NEWER_SPECTRUM_REASON = "This window has a newer spectrum. Choose the nucleus again.";
const NOT_OFFERED_REASON = "That nucleus is not offered for this molecule.";

interface Run {
  readonly id: number;
  readonly nucleus: SwitchNucleus;
  readonly origin: SpectrumOrigin;
  /** What the figure must say it is about. */
  readonly source: { readonly objectId: string; readonly sourceFingerprint: string | undefined };
  readonly held: PluginPanelReport[];
  /** The molecule the run was given. */
  readonly molecule: { readonly documentId: string; readonly molecule: MoleculeObject };
  /** Set once the run's spectrum has been shown. */
  shown: boolean;
}

interface PanelState {
  running?: Run;
  error?: string;
  /** Set where Run again wrote the line: a new number for each, so that the same words count as news. */
  errorNumber?: number;
  /** Where the shown report's molecule is; absent when no command of the plugin is known to have shown it. */
  origin?: SpectrumOrigin;
  /** Absent when the molecule did not have the report's fingerprint as the report was taken. */
  predictedFrom?: PredictedFrom;
  /** The document of the shown report was closed or replaced. */
  documentClosed?: boolean;
}

function panelKey(pluginId: string, panelId: string): string {
  return `${pluginId.length}:${pluginId}${panelId}`;
}

/** What a failed result says for itself: its message, else its code. */
function failureMessage(result: unknown): string | undefined {
  const error = (result as { error?: { message?: unknown; code?: unknown } }).error;
  if (typeof error?.message === "string" && error.message.trim()) return error.message.trim();
  return typeof error?.code === "string" && error.code.trim() ? error.code.trim() : undefined;
}

function isFailedResult(result: unknown): boolean {
  return result !== null && typeof result === "object" && (result as { ok?: unknown }).ok === false;
}

/** One titled part of what the plugin wrote. A `list` has its title on a line of its own. */
interface Passage {
  readonly title: string | undefined;
  readonly body: string;
  readonly list?: boolean;
}

/** The predictor's untitled "Predicting ¹⁹F shifts…": a sign of work under way, which explains nothing once the run has ended. */
function isProgress(section: PluginPanelReport["sections"][number]): boolean {
  return section.kind === "text" && !section.title?.trim() && /^Predicting\b[^\n]*(…|\.{3})$/.test(section.body.trim());
}

const WARNING_TITLE = /warn|notice|caution/i;

function passage(title: string | undefined, lines: readonly (string | undefined)[], list = false): Passage[] {
  const body = lines.flatMap((line) => (line?.trim() ? [line.trim()] : [])).join("\n");
  return body ? [{ title: title?.trim() || undefined, body, list }] : [];
}

/** The words of one section, in its order. Controls and pictures have none but their captions. */
function sectionPassages(section: PluginPanelReport["sections"][number]): Passage[] {
  switch (section.kind) {
    case "text": return isProgress(section) ? [] : passage(section.title, [section.body]);
    case "keyValue": return passage(section.title, section.rows.map((row) => `${row.label}: ${row.value}`), true);
    case "table": return section.rows.length === 0 ? []
      : passage(section.title, [section.columns, ...section.rows].map((cells) => cells.join(" | ")), true);
    case "chemicalName": return passage(section.title, [`${section.label}: ${section.name}`, ...section.warnings.map((warning) => warning.message)], true);
    case "image":
    case "svg": return passage(section.title, [section.caption]);
    default: return [];
  }
}

/** What an earlier message of the run warned about: its texts, and any other section that calls itself a warning. */
function warningPassages(report: PluginPanelReport): Passage[] {
  return report.sections.flatMap((section) => {
    if (section.kind === "text" || WARNING_TITLE.test((section as { title?: string }).title ?? "")) return sectionPassages(section);
    if (section.kind === "chemicalName") return passage(section.title, section.warnings.map((warning) => warning.message));
    if (section.kind === "keyValue") {
      return passage(section.title, section.rows.flatMap((row) => (WARNING_TITLE.test(row.label) ? [`${row.label}: ${row.value}`] : [])), true);
    }
    return [];
  });
}

function onOneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Whether `whole` (see {@link onOneLine}) says `part` already, as whole words and whatever the line breaks. */
function says(whole: string, part: string): boolean {
  const wanted = onOneLine(part);
  const word = /[\p{L}\p{N}]/u;
  for (let at = whole.indexOf(wanted); at >= 0; at = whole.indexOf(wanted, at + 1)) {
    const joinsBefore = at > 0 && word.test(whole[at - 1]!) && word.test(wanted[0] ?? "");
    const end = at + wanted.length;
    const joinsAfter = end < whole.length && word.test(whole[end]!) && word.test(wanted[wanted.length - 1] ?? "");
    if (!joinsBefore && !joinsAfter) return true;
  }
  return false;
}

function writePassages(passages: readonly Passage[]): string {
  return passages.map(({ title, body, list }) =>
    title && !body.startsWith(title) ? `${title}${list ? "\n" : ": "}${body}` : body).join("\n");
}

/** The predictor's "Source" lines, which only name what was asked about. */
function isSourceEcho(section: PluginPanelReport["sections"][number]): boolean {
  return section.kind === "keyValue" && section.title?.trim() === "Source";
}

function explanationPassages(report: PluginPanelReport | undefined, earlier: readonly PluginPanelReport[]): Passage[] {
  // In a message that otherwise only says the work is under way, the echo of the request explains no failure either.
  const working = report?.sections.some(isProgress) &&
    report.sections.every((section) => section.kind === "keyValue" || isProgress(section));
  const passages = !report ? [] : report.sections.flatMap((section) =>
    working && isSourceEcho(section) ? warningPassages({ ...report, sections: [section] }) : sectionPassages(section));
  for (const warning of earlier.flatMap(warningPassages)) {
    const said = onOneLine(writePassages(passages));
    if (said.length > MOST_ERROR_CHARACTERS) break;
    const lines = warning.body.split("\n").filter((line) => !says(said, line));
    passages.push(...passage(warning.title, lines, warning.list));
  }
  return passages;
}

/**
 * The plugin's own words from the reports a run held back, and the error it ended with, as one text that says
 * nothing twice: every text, notice and key-value line of the last report in its order, then the warnings of the
 * earlier ones that it does not repeat, then the error.
 */
function failureText(held: readonly PluginPanelReport[], message: string | undefined): string | undefined {
  const passages = explanationPassages(held[held.length - 1], held.slice(0, -1));
  const explanation = writePassages(passages);
  if (!message) return explanation || undefined;
  if (says(onOneLine(explanation), message)) return explanation;
  const said = onOneLine(message);
  const rest = writePassages(passages.filter(({ body }) => !says(said, body)));
  return rest ? `${rest}\n${message}` : message;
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
  private nextError = 0;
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
    const state = this.states.get(panelKey(pluginId, panelId));
    const located = this.locate(state, report, document);
    const getCommand = (commandId: string) => this.deps.getCommand(commandId);
    const molecule = typeof located === "string" ? undefined : located.molecule;
    const offered = nucleusOptions(molecule, getCommand);
    // The nucleus on the screen and the one being predicted stay listed, whatever has happened to the molecule
    // since: the menu names one of them, and says why a choice is refused.
    const running = state?.running?.nucleus;
    const options = SWITCH_NUCLEI.filter((nucleus) => offered.includes(nucleus) || nucleus === shown || nucleus === running);
    if (options.length < 2) return undefined;
    if (typeof located !== "string") {
      const kept = state?.predictedFrom;
      const original = kept && report.source?.objectId === kept.molecule.id &&
        report.source.sourceFingerprint === kept.sourceFingerprint ? kept.molecule : located.molecule;
      captureDocumentFigureDetails(original, report);
    }
    const details = knownDocumentFigureDetails(report);
    // The line for another tab is only true while that tab is in front; it goes with the bar's sentence.
    if (state?.error === limitSwitchError(OTHER_TAB_REASON) && !this.inAnotherTab(state)) {
      delete state.error;
      delete state.errorNumber;
    }
    return {
      options,
      selected: state?.running?.nucleus ?? shown,
      busy: state?.running !== undefined,
      ...(this.inAnotherTab(state) ? { otherTab: true } : {}),
      ...(state?.error ? { error: state.error, ...(state.errorNumber ? { errorNumber: state.errorNumber } : {}) } : {}),
      ...(details?.hydrogens ? { hydrogens: details.hydrogens } : {}),
      ...(details?.bondStyles ? { bondStyles: details.bondStyles } : {})
    };
  }

  /**
   * A choice from the menu of the panel `pluginId`/`panelId`. Starts the plugin's command for that
   * nucleus on the molecule the shown report is about. Where that molecule is gone, has changed,
   * cannot be told from another, or is in another tab than the active one, nothing runs and the
   * reason is for the window to show.
   */
  start(pluginId: string, panelId: string, nucleus: unknown): NucleusSwitchStart {
    if (pluginId !== NMR_PREDICTOR_PLUGIN_ID) return { ok: false, reason: "This panel has no nucleus menu." };
    if (!isSwitchNucleus(nucleus)) return { ok: false, reason: "That nucleus is not one the predictor offers." };
    const panel = this.deps.getPanel(pluginId, panelId);
    if (!panel) return { ok: false, reason: "This panel is no longer open." };
    const view = this.viewFor(pluginId, panelId, panel.report);
    if (!view) return { ok: false, reason: "This panel has no nucleus menu." };
    const key = panelKey(pluginId, panelId);
    const state = this.states.get(key) ?? {};
    // Choosing what already runs changes nothing. Choosing what is shown while another nucleus runs
    // gives up that run (its reports are held back) without predicting what is already on screen.
    // Either way an old failure line goes.
    const alreadyShown = nucleus === shownNucleus(panel.report);
    if (nucleus === state.running?.nucleus || alreadyShown) {
      let changed = false;
      if (alreadyShown && state.running && state.running.nucleus !== nucleus) {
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
    const document = this.deps.getDocument();
    const located = this.locate(state, panel.report, document);
    const refusal = this.inAnotherTab(state) ? OTHER_TAB_REASON : typeof located === "string" ? located : undefined;
    if (!refusal && !view.options.includes(nucleus)) return { ok: false, reason: NOT_OFFERED_REASON };
    // The last choice wins: whatever was running no longer matters, and its reports are held back.
    delete state.running;
    delete state.error;
    this.states.set(key, state);

    if (refusal || typeof located === "string") {
      this.notify();
      return { ok: false, reason: refusal ?? MOLECULE_GONE_REASON };
    }

    return this.predict(key, state, located, nucleus);
  }

  /**
   * "Run again" in the window: the nucleus on the screen for the molecule the shown report is about,
   * whatever is selected, also while another nucleus is being predicted. True when that is dealt with:
   * the run started, or the window says why not. False where this window has no such molecule any
   * more (it changed or is gone, or the report draws no single spectrum): the caller then runs the
   * plain command on the selection.
   */
  runAgain(pluginId: string, panelId: string): boolean {
    if (pluginId !== NMR_PREDICTOR_PLUGIN_ID) return false;
    const panel = this.deps.getPanel(pluginId, panelId);
    const nucleus = panel && shownNucleus(panel.report);
    if (!panel || !nucleus) return false;
    const key = panelKey(pluginId, panelId);
    const state = this.states.get(key) ?? {};
    if (this.inAnotherTab(state)) {
      this.showProblem(key, state, OTHER_TAB_REASON);
      return true;
    }
    const located = this.locate(state, panel.report, this.deps.getDocument());
    if (typeof located === "string") return false;
    if (!offeredByPredictor((commandId) => this.deps.getCommand(commandId), NUCLEUS_COMMANDS[nucleus])) {
      this.showProblem(key, state, NOT_OFFERED_REASON);
      return true;
    }
    delete state.running;
    delete state.error;
    this.states.set(key, state);
    const started = this.predict(key, state, located, nucleus);
    if (!started.ok) this.showProblem(key, state, started.reason);
    return true;
  }

  /**
   * The plain command Run again fell back to has failed: the window says why, as long as it still
   * draws `report`, the one that was clicked, and nothing newer has been chosen. A plugin that showed
   * a report of its own has said it there.
   */
  runAgainFailed(pluginId: string, panelId: string, report: PluginPanelReport, message: string): void {
    const key = panelKey(pluginId, panelId);
    const state = this.states.get(key) ?? {};
    if (pluginId !== NMR_PREDICTOR_PLUGIN_ID || state.running || this.deps.getPanel(pluginId, panelId)?.report !== report) return;
    const gone = this.locate(state, report, this.deps.getDocument()) === MOLECULE_GONE_REASON;
    this.showProblem(key, state, gone && !message.includes(MOLECULE_GONE_REASON) ? `${message} ${MOLECULE_GONE_REASON}` : message);
  }

  /** A line in the window for Run again; whatever was running ends. */
  private showProblem(key: string, state: PanelState, reason: string): void {
    delete state.running;
    state.error = limitSwitchError(reason);
    state.errorNumber = ++this.nextError;
    this.states.set(key, state);
    this.notify();
  }

  /** Runs the predictor's command for `nucleus` on `located`, scoped to that one molecule. */
  private predict(key: string, state: PanelState, located: LocatedMolecule, nucleus: SwitchNucleus): NucleusSwitchStart {
    const commandId = NUCLEUS_COMMANDS[nucleus];
    // The molecule is fixed here: whatever the user opens, edits or selects before the plugin reads, it reads this.
    const objectId = located.molecule.id;
    const lost: string[] = [];
    let snapshot: PluginSelectionSnapshot;
    try {
      snapshot = buildPluginSelectionSnapshot(
        { ...located.document, selection: { ...located.document.selection, objectIds: [objectId], pageId: located.pageId } }, lost
      );
    } catch (error) {
      this.notify();
      return { ok: false, reason: error instanceof Error && error.message ? error.message : "The prediction could not run." };
    }
    const run: Run = {
      id: ++this.nextRun, nucleus, held: [], shown: false,
      origin: { tabId: this.deps.getActiveTabId(), documentKey: this.deps.getActiveDocumentKey?.(), pageId: located.pageId },
      source: { objectId, sourceFingerprint: snapshot.molecules[0]?.sourceFingerprint },
      molecule: { documentId: located.document.id, molecule: located.molecule }
    };
    state.running = run;
    const warnings: string[] = [];
    const scope: ScopedInvocation = {
      document: located.document,
      selection: (collector) => {
        collector.push(...lost.filter((warning) => !collector.includes(warning)));
        return snapshot;
      },
      admit: (reportPluginId, reportPanelId, report) => this.admitScoped(key, run, reportPluginId, reportPanelId, report),
      current: () => this.isCurrent(key, run)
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
  noteForeignReport(pluginId: string, panelId: string, origin: MoleculeRead, report?: PluginPanelReport): void {
    const key = panelKey(pluginId, panelId);
    const state = this.states.get(key);
    if (pluginId === NMR_PREDICTOR_PLUGIN_ID) {
      // The molecule may have been restyled since the plugin read it, so the object of that read comes first.
      const predictedFrom = origin.predictedFrom ?? this.predictedFrom(origin, report);
      this.states.set(key, { origin, predictedFrom });
      if (report && predictedFrom) captureDocumentFigureDetails(predictedFrom.molecule, report);
    }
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

  /** A document was closed, or another file replaced it in its tab: a switch for one of its molecules ends. */
  documentClosed(documentKey: string): void {
    let changed = false;
    for (const state of this.states.values()) {
      if (state.running?.origin.documentKey === documentKey) {
        delete state.running;
        state.error = DOCUMENT_CLOSED_REASON;
        changed = true;
      }
      if (state.origin?.documentKey === documentKey && !state.documentClosed) {
        state.documentClosed = true;
        changed = true;
      }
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

  /** Whether the shown report's document is open in a tab that is not the active one. */
  private inAnotherTab(state: PanelState | undefined): boolean {
    const tabId = state?.origin?.tabId;
    const active = this.deps.getActiveTabId();
    if (state?.documentClosed || tabId === undefined || active === undefined || tabId === active) return false;
    return !this.deps.getDocumentForTab || this.deps.getDocumentForTab(tabId) !== undefined;
  }

  /** The document a report from `origin` is about, as it is now; undefined when it is not to be had. */
  private documentOf(origin: SpectrumOrigin | undefined, active: ChemDraftDocument | undefined): ChemDraftDocument | undefined {
    const activeTab = this.deps.getActiveTabId();
    if (origin?.tabId !== undefined && activeTab !== undefined && origin.tabId !== activeTab) {
      return this.deps.getDocumentForTab?.(origin.tabId);
    }
    if (origin?.documentKey !== undefined && origin.documentKey !== this.deps.getActiveDocumentKey?.()) return undefined;
    return active;
  }

  /** The molecule `report` was predicted from, if the document still has it under the report's fingerprint. */
  private predictedFrom(origin: SpectrumOrigin, report: PluginPanelReport | undefined): PredictedFrom | undefined {
    const source = report?.source;
    const document = source && this.documentOf(origin, this.deps.getDocument());
    if (!source || !document) return undefined;
    for (const { pageId } of moleculesById(document, source.objectId)) {
      if (origin.pageId !== undefined && pageId !== origin.pageId) continue;
      const molecule = selectedMoleculeSource(document, { documentId: document.id, pageId, ...source });
      if (molecule) return { documentId: document.id, sourceFingerprint: source.sourceFingerprint, molecule };
    }
    return undefined;
  }

  /**
   * The molecule the report is about, in the document it was read from, or why it cannot be had.
   * Object ids are used again, so only a molecule that still has the report's fingerprint is taken,
   * or, on the page the command read it on, one with the chemistry the report was predicted from.
   * Where that page is known, only that page is looked at.
   */
  private locate(state: PanelState | undefined, report: PluginPanelReport, active: ChemDraftDocument | undefined): LocatedMolecule | string {
    const source = report.source;
    const origin = state?.origin;
    if (!source || state?.documentClosed) return MOLECULE_GONE_REASON;
    const document = this.documentOf(origin, active);
    if (!document) return MOLECULE_GONE_REASON;
    const found = moleculesById(document, source.objectId)
      .filter(({ pageId }) => origin?.pageId === undefined || pageId === origin.pageId);
    // The fingerprint names the page, so no two pages can both match it.
    const same = found.find(({ pageId }) => selectedMoleculeSource(document, { documentId: document.id, pageId, ...source }));
    if (same) return same;
    if (origin?.pageId !== undefined) {
      if (found.length === 0) return MOLECULE_GONE_REASON;
      const kept = state?.predictedFrom;
      const alike = kept && kept.sourceFingerprint === source.sourceFingerprint && kept.molecule.id === source.objectId &&
        kept.documentId === document.id ? found.find(({ molecule }) => sameChemistry(kept.molecule, molecule)) : undefined;
      return alike ?? MOLECULE_CHANGED_REASON;
    }
    return found.length > 1 ? MOLECULE_UNCLEAR_REASON : MOLECULE_GONE_REASON;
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
    delete state.errorNumber;
    // Only the figure that was asked for: this nucleus, of the molecule as the run was given it.
    const taken = shownNucleus(report) === run.nucleus && report.source?.objectId === run.source.objectId &&
      report.source.sourceFingerprint === run.source.sourceFingerprint;
    if (taken) {
      state.origin = run.origin;
      state.predictedFrom = { ...run.molecule, sourceFingerprint: report.source!.sourceFingerprint };
      captureDocumentFigureDetails(run.molecule.molecule, report);
      delete state.documentClosed;
      run.shown = true;
    } else {
      // What the run had warned about is still true and is said with the refusal.
      state.error = limitSwitchError(failureText(run.held, WRONG_FIGURE_REASON) ?? WRONG_FIGURE_REASON);
    }
    this.notify();
    return taken;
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
    delete state.errorNumber;
    const threw = "error" in outcome;
    const failed = threw || isFailedResult(outcome.result);
    const message = !threw ? (failed ? failureMessage(outcome.result) : undefined)
      : outcome.error instanceof Error && outcome.error.message.trim() ? outcome.error.message.trim() : undefined;
    state.error = limitSwitchError(failureText(run.held, message) ??
      (threw ? "The prediction could not run." : failed ? "The prediction did not finish." : "The prediction finished without a spectrum."));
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
 *
 * `current` holds the number the document window gave the report the panel has now (undefined while no
 * view has been given it). A choice must carry that number: one made on an earlier report would predict
 * another report's molecule. Both views of a panel, the one in the page and the separate window, always
 * send it. Only a caller that numbers no reports leaves `current` out, and its messages need no number:
 * the controller driven without a view, where no other report can be on a screen.
 */
export function answerNucleusSwitchRequest(
  controller: NucleusSwitchController,
  identity: { readonly pluginId: string; readonly panelId: string },
  request: unknown,
  current?: { readonly reportRevision: number | undefined }
): NucleusSwitchStart {
  const nucleus = nucleusFromPanelAction(request);
  if (!nucleus) return { ok: false, reason: "This choice was not understood." };
  if (current && (current.reportRevision === undefined ||
      (request as { reportRevision?: unknown }).reportRevision !== current.reportRevision)) {
    return { ok: false, reason: NEWER_SPECTRUM_REASON };
  }
  return controller.start(identity.pluginId, identity.panelId, nucleus);
}

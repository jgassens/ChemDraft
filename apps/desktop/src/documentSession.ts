/**
 * Working-document autosave ("document session").
 *
 * The envelope carries every open tab, its file association and view, and the active tab index so a
 * relaunch resumes the working drawings — including unsaved changes — with no explicit save involved.
 * Version-1 fields remain at the top level for compatibility with old single-document sessions.
 *
 * The outer envelope also names the app that wrote it (`savedByVersion`, the plain version such as
 * "1.2.6") and, for an app update's restart, carries `updateRestart`. Both are additive outer fields
 * under the same `DOCUMENT_SESSION_VERSION` 1: ChemDraft 1.2.5 and older read only `version`, `tabs`,
 * `activeTabIndex` and `unrestoredTabs` of the outer envelope (in `parseDocumentSessionEnvelope` and in
 * `document_session.rs`) and ignore any other, so they still open a session with them. The new rule
 * runs on the other side: a session that does not name the running version (`sessionIsFromOtherVersion`)
 * comes back once at startup even with "Start with a fresh document" on, because an app that did not write
 * the mark (a Sparkle update, a hand install, 1.2.5) cannot say it restarted for an update.
 * MainWindow writes it (debounced) on every document/file-state change and restores it at startup;
 * `document-session.json` in the app data dir is the Rust-persisted storage.
 *
 * Blankness is an explicit flag captured from the live document's object count at save time —
 * serialized bytes are NOT comparable across launches (fresh documents get new ids/timestamps),
 * so hash equality can never recognize "this is just an empty canvas".
 *
 * Size: the file holds each document once. The active tab's top-level compatibility copy stays in
 * memory but is not written (`buildDocumentTabsSession`), and a tab's document is its native JSON
 * (`createDocumentSessionSource`), not the saved file's CDXML envelope, which carries that JSON
 * base64-encoded again. Both once applied to every picture's data: two dropped 1.7 MB photos made a
 * 49.9 MB session that every later edit rewrote. MainWindow's `writeDocumentSessionNow` writes each
 * tab that way. Sessions written either way still restore.
 *
 * A tab restored from native JSON is labelled as its own document, not a legacy JSON file
 * (`restoredSessionTabSourceLabel`).
 *
 * Everything here is pure so the envelope contract is unit-testable; the effects live in
 * MainWindow.
 */

import type { ViewportState } from "@chemdraft/viewport-engine";
import {
  ChemDraftDocumentSchema, isEngineDocument, parseDocument, prepareNativeDocumentForSerializationWithWarnings,
  type ChemDraftDocument
} from "@chemdraft/chem-core";
import { sha256Utf8Hex } from "@chemdraft/cdx-compat";
import { withoutEditWarnings, type OpenWarningsReport } from "./openWarnings";
import { runningAppVersion } from "./appVersion";

export const DOCUMENT_SESSION_VERSION = 1;
export const DOCUMENT_SESSION_SAVE_DEBOUNCE_MS = 800;

export interface DocumentSessionEnvelope {
  version: typeof DOCUMENT_SESSION_VERSION;
  /**
   * The full document, in a form `openNativeDocument` reads: its native JSON
   * (`createDocumentSessionSource`), or, in sessions written before that, the CDXML envelope File >
   * Save writes.
   */
  contents: string;
  /**
   * SHA-256 of the native document JSON (`contents` itself, or the JSON a CDXML envelope embeds);
   * kept for debugging and future retention policies.
   */
  payloadHash: string;
  /** True when the document had no drawable objects on any page at save time. */
  blank: boolean;
  /** Absolute path of the associated file, when the document has ever been saved/opened. */
  path?: string;
  /** Transient native restore result: access could not be renewed; preserve the path but use Save As. */
  restoreSavePathError?: string;
  /** Name shown in the restore status line (file basename, or the document's save filename). */
  displayName: string;
  /** True when the session holds edits that were never written to `path`. */
  dirty: boolean;
  /** ISO timestamp of the autosave, for debugging and future retention policies. */
  savedAt: string;
  /** Additive multi-tab extension. Top-level fields still describe the active document. */
  tabs?: DocumentSessionEnvelope[];
  activeTabIndex?: number;
  /** Raw envelopes we could not restore; retained verbatim on every autosave. */
  unrestoredTabs?: unknown[];
  /**
   * Outer envelope only: written for the restart an app update makes, so the next launch reopens every
   * tab even with "Start with a fresh document" on. Only a session written while that restart is under
   * way has it, so it lasts one launch.
   */
  updateRestart?: true;
  /**
   * Outer envelope only: the plain version of the app that wrote this session ("1.2.6"). Every written
   * session has it (`documentTabsSessionFile` takes it from `runningAppVersion()`); this field is what a
   * parsed session read back, and is absent when the file has none or not a string (1.2.5 and older).
   */
  savedByVersion?: string;
  /** Once edited or saved, an Untitled can never be replaced by Open. */
  pristine?: boolean;
  view?: DocumentSessionView;
  openWarnings?: OpenWarningsReport;
  saveWarnings?: OpenWarningsReport;
  /** Original file headers: the feature-based Save writer may omit them from contents. */
  nativeDocumentVersions?: Pick<ChemDraftDocument, "formatVersion" | "minAppVersion">;
}

const sessionNativeVersionsSchema = ChemDraftDocumentSchema.pick({ formatVersion: true, minAppVersion: true });

export interface DocumentSessionView {
  viewport: ViewportState;
  scrollLeft: number;
  scrollTop: number;
}

/** A readable outer session can contain no readable document envelopes. It still carries all
 * recovery data, without inventing an active document from the outer compatibility fields. */
export interface UnrestoredDocumentTabsSession {
  version: typeof DOCUMENT_SESSION_VERSION;
  tabs: [];
  activeTabIndex: 0;
  unrestoredTabs: unknown[];
  updateRestart?: true;
  savedByVersion?: string;
}

type ParsedDocumentSession = DocumentSessionEnvelope | UnrestoredDocumentTabsSession;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
function parseSessionView(raw: unknown): DocumentSessionView | undefined {
  if (!record(raw) || !record(raw.viewport) || !record(raw.viewport.rulerUnit)) return undefined;
  const viewport = raw.viewport;
  const unit = viewport.rulerUnit as Record<string, unknown>;
  const numberKeys = ["scale", "translateX", "translateY", "scrollOriginX", "scrollOriginY",
    "pageOriginX", "pageOriginY", "minZoom", "maxZoom"] as const;
  if (!numberKeys.every((key) => finite(viewport[key])) ||
      (viewport.minZoom as number) <= 0 || (viewport.maxZoom as number) < (viewport.minZoom as number) ||
      !finite(raw.scrollLeft) || !finite(raw.scrollTop) ||
      !["inch", "centimeter", "pixel"].includes(unit.kind as string) ||
      typeof unit.label !== "string" || !finite(unit.pixelsPerUnit) || unit.pixelsPerUnit <= 0 ||
      !finite(unit.subdivisions) || unit.subdivisions <= 0) return undefined;
  return {
    viewport: { ...viewport, scale: Math.min(viewport.maxZoom as number, Math.max(viewport.minZoom as number, viewport.scale as number)) } as unknown as ViewportState,
    scrollLeft: Math.max(0, raw.scrollLeft), scrollTop: Math.max(0, raw.scrollTop)
  };
}

function parseSessionWarnings(raw: unknown): OpenWarningsReport | undefined {
  const stringList = (value: unknown) => value === undefined ||
    (Array.isArray(value) && value.every((entry) => typeof entry === "string"));
  if (!record(raw) || typeof raw.displayName !== "string" || typeof raw.sourceLabel !== "string" ||
      !Array.isArray(raw.warnings) || !raw.warnings.every((warning) => record(warning) &&
        typeof warning.code === "string" && typeof warning.message === "string" &&
        (warning.sourceObjectId === undefined || typeof warning.sourceObjectId === "string") &&
        stringList(warning.atomIds) && stringList(warning.bondIds))) return undefined;
  // Every operation other than save denotes an open report in legacy sessions.
  // An edit's notice belongs to the window it was made in: a session never brings it back as a warning of the file's open.
  return withoutEditWarnings({ displayName: raw.displayName, sourceLabel: raw.sourceLabel, warnings: raw.warnings,
    ...(raw.operation === "save" ? { operation: "save" } : {}) });
}

/**
 * The session as it is written (`toJSON`, which the Tauri IPC's `JSON.stringify` honours): each tab
 * once, with only the outer fields a reader needs to find them. Every release since 1.0.0, and the
 * native restore (`document_session.rs`), reads `tabs` and never the top-level copy of the active tab.
 * `savedByVersion` is always written, from the build-time version of the running app, so no written
 * session lacks it; `updateRestart` only while an app update's restart is under way. A reader that does
 * not know an outer field ignores it (1.2.5 does), so neither changes `DOCUMENT_SESSION_VERSION`.
 */
function documentTabsSessionFile(this: DocumentSessionEnvelope) {
  return {
    version: this.version,
    savedByVersion: runningAppVersion(),
    savedAt: this.savedAt,
    tabs: this.tabs,
    activeTabIndex: this.activeTabIndex,
    ...(this.unrestoredTabs !== undefined ? { unrestoredTabs: this.unrestoredTabs } : {}),
    ...(this.updateRestart ? { updateRestart: this.updateRestart } : {})
  };
}

/**
 * The multi-tab session. In memory its top level also describes the active tab, as version-1
 * readers expect; when serialized it holds each document once (`documentTabsSessionFile`). The
 * written form reads `unrestoredTabs` and `updateRestart` when it is serialized, so assigning them
 * afterwards is kept, and it names the running app's version (`savedByVersion`) by itself.
 */
export function buildDocumentTabsSession(
  tabs: DocumentSessionEnvelope[], activeTabIndex: number
): DocumentSessionEnvelope {
  const active = tabs[activeTabIndex];
  if (!active) throw new Error("The active document tab is missing");
  const session: DocumentSessionEnvelope = { ...active, tabs, activeTabIndex };
  // Not enumerable: a spread copy (the parsed session) is an ordinary envelope again.
  Object.defineProperty(session, "toJSON", { value: documentTabsSessionFile });
  return session;
}

/**
 * The work a session stores, to compare with a later one: every tab's drawing, file, unsaved state and
 * reports, the tab order, the active tab and the kept drawings. Not the view position or a time stamp:
 * including an open draft stamps the document's `updatedAt` anew each time a session is built. The outer
 * fields `savedByVersion` and `updateRestart` are not work either: every session an app writes carries the
 * same version, and the update flow sets the mark for all its writes alike.
 */
export function documentSessionWork({ tabs = [], activeTabIndex, unrestoredTabs }: DocumentSessionEnvelope): string {
  const contents = tabs.map(tab => tab.contents.replace(/"updatedAt":"[^"]*"/, '"updatedAt":""'));
  const rest = tabs.map(({ contents: _contents, payloadHash: _hash, savedAt: _savedAt, view: _view, ...tab }) => tab);
  return [JSON.stringify([activeTabIndex, unrestoredTabs, rest]), ...contents].join("\n");
}

/**
 * Whether a session was written by another ChemDraft than the one running: its `savedByVersion` is missing
 * (1.2.5 and older, also the old single-document form), is not a string, or is not the running app's plain
 * version, by exact text ("1.2.6", never the build stamp). An older or a newer version both count. Pure, so
 * one rule serves every platform and every kind of update: Sparkle never writes `updateRestart`, and people
 * install by hand.
 */
export function sessionIsFromOtherVersion(savedByVersion: unknown, runningVersion: string): boolean {
  return typeof savedByVersion !== "string" || savedByVersion !== runningVersion;
}

/**
 * A tab with nothing in it worth bringing back: blank, no file, no unsaved changes, and never edited
 * (`pristine` true or missing). Only a startup's bring-back of another version's session leaves such tabs out.
 */
export function sessionTabIsUntouchedBlank(tab: Pick<DocumentSessionEnvelope, "blank" | "path" | "dirty" | "pristine">): boolean {
  return tab.blank && tab.path === undefined && !tab.dirty && tab.pristine !== false;
}

/**
 * The status of the tab shown when the saved tabs came back because another version wrote them. It replaces
 * the "Restored last session — name" part only; `keptNotice` (`unrestoredTabsNotice`) and `extra` (the
 * restored file's save-path notice) still follow, as their own sentences.
 */
export function restoredAfterUpdateStatus(keptNotice = "", extra?: string): string {
  const kept = keptNotice.replace(/^; /, "");
  return `${RESTORED_AFTER_UPDATE_STATUS}${kept ? ` ${kept[0]!.toUpperCase()}${kept.slice(1)}.` : ""}${extra ? ` ${extra}` : ""}`;
}
export const RESTORED_AFTER_UPDATE_STATUS = "Your drawings from before the update are back.";

/** What the session keeps of one document: its contents and the hash of its native JSON. */
export interface DocumentSessionContents {
  contents: string;
  payloadHash: string;
}

export interface DocumentSessionSource extends DocumentSessionContents {
  /** The serializer's suggested filename, when the source is a save payload; the envelope does not use it. */
  filename?: string;
}

const sessionContentsCache = new WeakMap<ChemDraftDocument, DocumentSessionContents>();

/**
 * One tab's document as the session keeps it: its native JSON, which `openNativeDocument` reads like
 * any ChemDraft JSON file, as every release since 1.0.0 does, and that JSON's SHA-256. It is the very
 * JSON a saved file embeds, so it restores the same document. Not the saved file's CDXML envelope,
 * which carries that JSON base64-encoded again: picture data would be encoded twice, a third larger,
 * and every autosave would also pay for the CDXML writer and the second encoding. An engine document
 * never changes, so its contents are built once and shared by every later autosave.
 */
export function createDocumentSessionSource(document: ChemDraftDocument): DocumentSessionContents {
  const cached = sessionContentsCache.get(document);
  if (cached) return cached;
  const engine = isEngineDocument(document);
  const validated = engine ? document : parseDocument(document);
  const contents = JSON.stringify(prepareNativeDocumentForSerializationWithWarnings(validated).value);
  const source = Object.freeze({ contents, payloadHash: sha256Utf8Hex(contents) });
  if (engine) sessionContentsCache.set(document, source);
  return source;
}

/**
 * What a restored tab's open report says the tab was read as, when the session's own form decides it.
 * A tab written as native JSON (`createDocumentSessionSource`) reads back as "legacy-json", the source
 * a JSON file has; it is the tab's own ChemDraft document, not a legacy file. Undefined otherwise: a
 * session written before (the save payload's CDXML envelope) and a resolved visible-layer conflict
 * keep the label File > Open gives them.
 */
export function restoredSessionTabSourceLabel(source: string, statusSourceLabel?: string): string | undefined {
  return source === "legacy-json" && statusSourceLabel === undefined ? SESSION_TAB_SOURCE_LABEL : undefined;
}
export const SESSION_TAB_SOURCE_LABEL = "ChemDraft document";

/** No drawable objects on any page. Structural parameter type so this module stays free of the
 *  document schema import. */
export function documentIsBlank(document: {
  pages: ReadonlyArray<{ objects: ReadonlyArray<unknown> }>;
}): boolean {
  return document.pages.every((page) => page.objects.length === 0);
}

export function buildDocumentSessionEnvelope(
  payload: DocumentSessionSource,
  fileState: { path?: string; dirty: boolean },
  displayName: string,
  blank: boolean,
  savedAt: Date = new Date()
): DocumentSessionEnvelope {
  return {
    version: DOCUMENT_SESSION_VERSION,
    contents: payload.contents,
    payloadHash: payload.payloadHash,
    blank,
    ...(fileState.path !== undefined ? { path: fileState.path } : {}),
    displayName,
    dirty: fileState.dirty,
    savedAt: savedAt.toISOString()
  };
}

// Keep the original envelope even when optional display metadata was normalized by the parser.
const rawSessionTabs = new WeakMap<DocumentSessionEnvelope, unknown>();
export function rawDocumentSessionTab(tab: DocumentSessionEnvelope): unknown {
  return rawSessionTabs.get(tab) ?? tab;
}

/** Retry carried envelopes through the current parser without normalizing away recovery data. */
export function documentSessionRestoreCandidates(envelope: ParsedDocumentSession): unknown[] {
  const tabs = envelope.tabs ?? ("contents" in envelope ? [envelope] : []);
  return [...tabs.map(rawDocumentSessionTab), ...(envelope.unrestoredTabs ?? [])];
}

export function unrestoredTabDisplayName(raw: unknown, index: number): string {
  return record(raw) && typeof raw.displayName === "string" && raw.displayName.trim()
    ? raw.displayName : `Kept drawing ${index + 1}`;
}

export function unrestoredTabsNotice(count: number): string {
  return count
    ? `; ${count} ${count === 1 ? "drawing is" : "drawings are"} kept for later`
    : "";
}

/** Saved bytes need not be readable by this version in order to rescue them. */
export function unrestoredTabContents(raw: unknown): string {
  if (!record(raw) || typeof raw.contents !== "string") {
    throw new Error("The saved tab has no document text; it remains in the session");
  }
  return raw.contents;
}

/** Validate each tab independently, retaining unreadable envelopes for the next autosave. */
export function parseDocumentSessionEnvelope(raw: unknown, nested: true): DocumentSessionEnvelope | undefined;
export function parseDocumentSessionEnvelope(raw: unknown, nested?: false): ParsedDocumentSession | undefined;
export function parseDocumentSessionEnvelope(raw: unknown, nested = false): ParsedDocumentSession | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const candidate = raw as Record<string, unknown>;
  if (candidate.tabs !== undefined) {
    if (nested || candidate.version !== DOCUMENT_SESSION_VERSION || !Array.isArray(candidate.tabs) ||
        candidate.tabs.length === 0 || !Number.isInteger(candidate.activeTabIndex) ||
        typeof candidate.activeTabIndex !== "number" || candidate.activeTabIndex < 0 ||
        candidate.activeTabIndex >= candidate.tabs.length ||
        (candidate.unrestoredTabs !== undefined && !Array.isArray(candidate.unrestoredTabs))) return undefined;
    const tabs: DocumentSessionEnvelope[] = [];
    const unrestoredTabs: unknown[] = [...(candidate.unrestoredTabs as unknown[] ?? [])];
    let activeTabIndex = 0;
    candidate.tabs.forEach((rawTab, index) => {
      const tab = parseDocumentSessionEnvelope(rawTab, true);
      if (tab) {
        if (index === candidate.activeTabIndex) activeTabIndex = tabs.length;
        tabs.push(tab);
      } else unrestoredTabs.push(rawTab);
    });
    // Exactly `true`, or it is no mark: a damaged one restores as an ordinary session.
    const updateRestart = candidate.updateRestart === true ? { updateRestart: true as const } : {};
    // The file's own version, kept apart from the running app's: absent when missing or not a string.
    const savedByVersion = typeof candidate.savedByVersion === "string" ? { savedByVersion: candidate.savedByVersion } : {};
    if (!tabs.length) return {
      version: DOCUMENT_SESSION_VERSION, tabs: [], activeTabIndex: 0, unrestoredTabs, ...updateRestart, ...savedByVersion
    };
    return { ...buildDocumentTabsSession(tabs, activeTabIndex),
      ...(unrestoredTabs.length ? { unrestoredTabs } : {}), ...updateRestart, ...savedByVersion };
  }
  if (
    candidate.version !== DOCUMENT_SESSION_VERSION ||
    typeof candidate.contents !== "string" ||
    candidate.contents.length === 0 ||
    typeof candidate.payloadHash !== "string" ||
    typeof candidate.blank !== "boolean" ||
    typeof candidate.displayName !== "string" ||
    typeof candidate.dirty !== "boolean" ||
    typeof candidate.savedAt !== "string" ||
    (candidate.path !== undefined && typeof candidate.path !== "string")
  ) {
    return undefined;
  }
  const view = candidate.view === undefined ? undefined : parseSessionView(candidate.view);
  const warnings = candidate.openWarnings === undefined ? undefined : parseSessionWarnings(candidate.openWarnings);
  const saveWarnings = parseSessionWarnings(candidate.saveWarnings);
  const nativeDocumentVersions = sessionNativeVersionsSchema.safeParse(candidate.nativeDocumentVersions);
  if (candidate.pristine !== undefined && typeof candidate.pristine !== "boolean") return undefined;
  if (candidate.unrestoredTabs !== undefined && !Array.isArray(candidate.unrestoredTabs)) return undefined;
  const parsed: DocumentSessionEnvelope = {
    version: DOCUMENT_SESSION_VERSION,
    // Only the outer envelope (or the old single-document form, which is its own) names a version; a tab's
    // own copy would otherwise reach the outer one through the active tab's top-level copy.
    ...(!nested && typeof candidate.savedByVersion === "string" ? { savedByVersion: candidate.savedByVersion } : {}),
    contents: candidate.contents,
    payloadHash: candidate.payloadHash,
    blank: candidate.blank,
    ...(candidate.path !== undefined ? { path: candidate.path } : {}),
    ...(typeof candidate.restoreSavePathError === "string" ? { restoreSavePathError: candidate.restoreSavePathError } : {}),
    displayName: candidate.displayName,
    dirty: candidate.dirty,
    savedAt: candidate.savedAt,
    ...(Array.isArray(candidate.unrestoredTabs) ? { unrestoredTabs: candidate.unrestoredTabs } : {}),
    ...(typeof candidate.pristine === "boolean" ? { pristine: candidate.pristine } : {}),
    ...(view ? { view } : {}),
    ...(warnings ? { openWarnings: warnings } : {}),
    ...(saveWarnings ? { saveWarnings } : {}),
    ...(nativeDocumentVersions.success ? { nativeDocumentVersions: nativeDocumentVersions.data } : {})
  };
  rawSessionTabs.set(parsed, raw);
  return parsed;
}

/** Keep the file association and drawing even when the native restore could not reauthorize it. */
export function restoredDocumentFileState(session: DocumentSessionEnvelope): {
  path?: string; dirty: boolean; restoreSavePathError?: string;
} {
  return { path: session.path, dirty: session.dirty,
    ...(session.path && session.restoreSavePathError ? { restoreSavePathError: session.restoreSavePathError } : {}) };
}

export function restoredSavePathNotice(file: { path?: string; restoreSavePathError?: string }): string | undefined {
  return file.path && file.restoreSavePathError
    ? `Cannot save to the restored file "${file.path}": ${file.restoreSavePathError}. Choose a location with Save As.`
    : undefined;
}

/** An old single-document empty canvas restores nothing — otherwise every fresh launch would announce
 *  "Restored last session" over the identical blank it starts with anyway. A blank canvas still
 *  restores when it IS a file (reopen it) or carries unsaved edits (e.g. the user erased
 *  everything and that erasure is the unsaved state). Multiple tabs keep pristine Untitled tabs. */
export function shouldRestoreDocumentSession(envelope: ParsedDocumentSession): boolean {
  return (envelope.tabs?.length ?? 0) > 1 || (envelope.unrestoredTabs?.length ?? 0) > 0 ||
    ("contents" in envelope && (envelope.path !== undefined || envelope.dirty || !envelope.blank || envelope.pristine === false));
}

/**
 * Why a flush that must not silently skip (the app updater's, whose installer ends the process)
 * cannot run now, or undefined when it can proceed — either because saving is open, or because
 * skipping it loses nothing (a clean blank canvas, or a file saved with no edits since).
 */
export function strictSessionFlushRefusal(state: {
  hydrated: boolean;
  saveEnabled: boolean;
  blank: boolean;
  fileState: { path?: string; dirty: boolean };
}): string | undefined {
  if (state.hydrated && state.saveEnabled) {
    return undefined;
  }
  if (!state.fileState.dirty && (state.blank || state.fileState.path !== undefined)) {
    return undefined;
  }
  return state.hydrated
    ? "autosave is off for this session, so the drawing could not be saved automatically. Save it with File ▸ Save, then check for updates again."
    : "the last session is still loading. Try again in a moment.";
}

/**
 * The messages between a plugin's open chat box in its own native window (`PluginOverlayWindow`,
 * `/?window=pluginOverlay`) and the document window, which keeps the plugin runtime and every check
 * (docs/architecture/plugin-overlay-window.md). Both ends live here: the chat's `OverlayWindowClient`
 * and the document's `OverlayWindowHost`. Only the desktop loads this file; the web build keeps the box in
 * the page and never imports it.
 *
 * Document → chat: numbered state messages, published privately into the one chat window (Rust evaluates
 * them only there). `epoch` is new for each document page load and `revision` rises by one per message
 * and window label for as long as the document page lives (also across a plugin disabled and enabled). The
 * first message after an open, and the answer to "send me everything", is complete; the others carry only
 * the parts that changed, at most one every 50 ms, and none while the window is not open. One state message
 * is on its way at a time: what changes meanwhile goes out, newest only, when it is through. A chat that
 * sees a gap in `revision`, or a part from another `epoch`, asks for a complete one. There is no other
 * recovery. Answers to actions never wait behind state messages.
 *
 * Chat → document: one event for actions with an id and one for "send me everything", both through
 * `plugin_panel_event_forward`, which stamps the caller's label. The document accepts them only from the
 * label of a registered overlay, and answers every action with its id, also on an error.
 *
 * Files: the document window keeps the request's files (`OverlayAttachments`) and reads every file and the
 * clipboard. The chat gets their snapshot (names, kinds, states, small previews, notices, the drop look) as one
 * more part of the state message, sent only when it changed, and asks for changes by actions (`files`). A file
 * dropped on the chat window goes from Rust to the document's page only, with the chat's label stamped by Rust
 * (file_drop.rs). No file bytes, paths or clipboard content reach the chat, except the text a paste found.
 */

import type { PluginCanvasOverlayContribution, PluginOverlayTranscriptEntry } from "@chemdraft/plugin-api";
import { invoke } from "@tauri-apps/api/core";
import type { AssistantFileKind } from "../assistantFiles/assistantFileTypes";
import type { NativeAttachmentPaste } from "../assistantFiles/attachmentPaste";
import type { AttachmentSource } from "../assistantFiles/attachmentSources";
import {
  PICK_FAILURE, type OverlayAttachmentItem, type OverlayAttachments, type OverlayAttachmentsSnapshot
} from "../assistantFiles/overlayAttachments";
import type { OverlayAttachmentsAnswer, OverlayAttachmentsRequest } from "../assistantFiles/overlayAttachmentsPort";
import { listenTauriEvent } from "../window-manager/tauriEvents";
import { endTransformEntriesBeforeWindowOpens } from "../transformEntryHold";
import { PLUGIN_PANEL_WINDOW_CLOSED_EVENT } from "./panelBridge";
import { OVERLAY_INITIALIZATION_ERROR, type CanvasOverlayContentSection, type CanvasOverlayDraftRestore } from "./pluginCanvasOverlayControls";
import type { PluginPanelActionRequest, PluginPanelActionResult } from "./pluginPanelActionTypes";

/** Document → chat (private publication; lib.rs `plugin_panel_publication_script`). */
export const OVERLAY_STATE_EVENT = "chemdraft://plugin-overlay-state";
export const OVERLAY_RESULT_EVENT = "chemdraft://plugin-overlay-result";
/** Chat → document (`plugin_panel_event_forward`, which adds `sourceLabel`). */
export const OVERLAY_ACTION_EVENT = "chemdraft://plugin-overlay-action";
export const OVERLAY_SYNC_EVENT = "chemdraft://plugin-overlay-sync";
/** Rust → the document's page only (file_drop.rs `chat_event_script`): a drop on a chat window, and its drag. */
export const OVERLAY_FILE_DROP_EVENT = "chemdraft://plugin-overlay-file-drop";
export const OVERLAY_FILE_DRAG_EVENT = "chemdraft://plugin-overlay-file-drag";

/** The least time between two state messages to one window. */
export const OVERLAY_STATE_INTERVAL_MS = 50;
/** How long the chat waits for an answer, except for a button's (answered when its command ends). */
export const OVERLAY_ANSWER_TIMEOUT_MS = 10_000;
/** A state publication or an open that has not returned by then is taken as lost: a complete state follows. */
export const OVERLAY_PUBLISH_TIMEOUT_MS = 4_000;
/** How long a chat waits for the windows hidden by a number box to come back. */
export const OVERLAY_RESTORE_TIMEOUT_MS = 1_000;

export const OVERLAY_NO_ANSWER = "ChemDraft did not answer. Your message is still in the box; try again.";
export const OVERLAY_NOT_RECEIVED = "ChemDraft could not receive this action; try again.";
export const OVERLAY_RELOADED = "The drawing window reloaded before it answered; try again.";
export const OVERLAY_GONE = "This overlay is no longer available.";
export const OVERLAY_TOO_LATE = "This message reached ChemDraft after the chat had stopped waiting, so it was not sent. Send it again.";
export const OVERLAY_NO_FILES = "This chat does not take files.";
/** A paste asked for by a chat whose window is not open: the clipboard is not read for it. */
export const OVERLAY_PASTE_CLOSED = "The chat window is closed, so the clipboard was not read.";

const PANEL_LABEL_PREFIX = "plugin-panel-";
const MAX_ACTION_ID = 200;
const MAX_ID = 256;
const MAX_FILE_KEY = 64;
const MAX_PATH = 32_768;

export type OverlayIdentity = { pluginId: string; overlayId: string };
/** A draft restore crosses as a token, so the chat can report which one it took. */
export type OverlayDraftRestore = { token: number; text: string };
/** Everything else the chat shows: one part, sent whole when any of it changes. */
export type OverlayChatRest = {
  overlay: PluginCanvasOverlayContribution;
  panelTitle?: string;
  /** The "Open panel" link is shown. */
  panelLink: boolean;
  requestPending: boolean;
  stopCommandId?: string;
  /** Changes on a document edit or switch. */
  documentKey: number;
  draftRestore?: OverlayDraftRestore;
  /** Why the icon's opening could not start the plugin: the chat's disabled state. */
  initializationError?: string;
};
/** The rest as a partial message carries it: the overlay's icon only when the icon itself changed. */
export type OverlayChatRestUpdate = Omit<OverlayChatRest, "overlay"> & {
  overlay: Omit<PluginCanvasOverlayContribution, "icon"> & { icon?: string };
};
/** The request's files as the chat shows them: no bytes and no paths. */
export type OverlayChatAttachments = { kinds: readonly AssistantFileKind[]; snapshot: OverlayAttachmentsSnapshot };
export type OverlayChatParts = {
  status?: string;
  transcript?: readonly PluginOverlayTranscriptEntry[];
  content?: readonly CanvasOverlayContentSection[];
  rest?: OverlayChatRestUpdate;
  /** Null: the overlay takes no files. A partial message leaves it out when it did not change. */
  attachments?: OverlayChatAttachments | null;
};
export type OverlayStateMessage = OverlayIdentity & {
  epoch: number;
  revision: number;
  complete: boolean;
  /** An open that asked for the keyboard: the chat puts it in the text box. */
  focus?: boolean;
  parts: OverlayChatParts;
};
export type OverlayAction =
  | { kind: "request"; request: PluginPanelActionRequest }
  | { kind: "stop" }
  | { kind: "collapse" }
  | { kind: "openPanel" }
  | { kind: "draftRestored"; token: number; applied: boolean }
  /** The chat put the keyboard in its text box for the message of this revision. */
  | { kind: "focusTaken"; revision: number }
  | { kind: "files"; request: OverlayAttachmentsRequest };
/** `sentAt`: when the chat sent it (ms since the epoch), so the document refuses a Send the chat gave up on. */
export type OverlayActionMessage = OverlayIdentity & { id: string; epoch: number; sentAt: number; action: OverlayAction };
/** `text`: what a paste found, for the chat to type into its text box. */
export type OverlayResultMessage = OverlayIdentity & { id: string; epoch: number; result: PluginPanelActionResult; text?: string };

// ---------------------------------------------------------------------------------------------------
// Labels: the same as `plugin_overlay_window::window_id` in Rust.

const encodeHex = (value: string) => [...new TextEncoder().encode(value)].map(byte => byte.toString(16).padStart(2, "0")).join("");

function decodeHex(value: string): string | undefined {
  if (value.length % 2 !== 0) return undefined;
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < value.length; index += 2) bytes[index / 2] = Number.parseInt(value.slice(index, index + 2), 16);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return undefined; }
}

export const overlayWindowId = ({ pluginId, overlayId }: OverlayIdentity) => `v1o${encodeHex(pluginId)}x${encodeHex(overlayId)}`;
export const overlayWindowLabel = (identity: OverlayIdentity) => `${PANEL_LABEL_PREFIX}${overlayWindowId(identity)}`;

export function parseOverlayWindowId(windowId: string): OverlayIdentity | undefined {
  const match = /^v1o([0-9a-f]+)x([0-9a-f]+)$/.exec(windowId);
  const pluginId = match?.[1] ? decodeHex(match[1]) : undefined;
  const overlayId = match?.[2] ? decodeHex(match[2]) : undefined;
  return pluginId && overlayId ? { pluginId, overlayId } : undefined;
}

// ---------------------------------------------------------------------------------------------------
// Checked on arrival. The document is trusted for content, so sections are checked for their shape only.

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_ID;
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const optionalString = (value: unknown) => value === undefined || typeof value === "string";

function readIdentity(value: Record<string, unknown>): OverlayIdentity | undefined {
  return isId(value.pluginId) && isId(value.overlayId) ? { pluginId: value.pluginId, overlayId: value.overlayId } : undefined;
}

/** A partial message's rest may leave the icon out (unchanged); a complete one never does. */
function isRest(value: unknown): value is OverlayChatRestUpdate {
  if (!isRecord(value) || !isRecord(value.overlay)) return false;
  const { overlay, draftRestore } = value;
  return typeof overlay.id === "string" && typeof overlay.title === "string" && optionalString(overlay.icon)
    && isRecord(overlay.prompt) && typeof value.panelLink === "boolean" && typeof value.requestPending === "boolean"
    && isCount(value.documentKey) && optionalString(value.panelTitle) && optionalString(value.stopCommandId)
    && optionalString(value.initializationError)
    && (draftRestore === undefined || (isRecord(draftRestore) && isCount(draftRestore.token) && typeof draftRestore.text === "string"));
}

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
const ITEM_STATES = new Set(["reading", "ready"]);

function isAttachmentItem(value: unknown): value is OverlayAttachmentItem {
  return isRecord(value) && typeof value.key === "string" && typeof value.name === "string" && optionalString(value.kind)
    && typeof value.state === "string" && ITEM_STATES.has(value.state) && typeof value.refused === "boolean"
    // Shown as an image source: a picture's `data:` URI only.
    && (value.thumbnail === undefined || (typeof value.thumbnail === "string" && value.thumbnail.startsWith("data:image/")));
}

function isChatAttachments(value: unknown): value is OverlayChatAttachments {
  if (!isRecord(value) || !isStringList(value.kinds) || !isRecord(value.snapshot)) return false;
  const { items, notAdded, notAddedCount, notice, refusals, blocked, dropping } = value.snapshot;
  return Array.isArray(items) && items.every(isAttachmentItem) && isStringList(notAdded) && isCount(notAddedCount)
    && optionalString(notice) && isStringList(refusals) && optionalString(blocked) && typeof dropping === "boolean";
}

export function parseOverlayStateMessage(payload: unknown): OverlayStateMessage | undefined {
  if (!isRecord(payload) || !isRecord(payload.parts)) return undefined;
  const identity = readIdentity(payload);
  const { epoch, revision, complete, focus, parts } = payload;
  if (!identity || typeof epoch !== "number" || !Number.isFinite(epoch) || !isCount(revision) || revision < 1
    || typeof complete !== "boolean" || (focus !== undefined && typeof focus !== "boolean")) return undefined;
  const { status, transcript, content, rest, attachments } = parts;
  if (!optionalString(status) || (transcript !== undefined && !(Array.isArray(transcript) && transcript.every(isRecord)))
    || (content !== undefined && !(Array.isArray(content) && content.every(section => isRecord(section) && typeof section.kind === "string")))
    || (rest !== undefined && !isRest(rest))
    || (attachments !== undefined && attachments !== null && !isChatAttachments(attachments))) return undefined;
  if (complete && (status === undefined || transcript === undefined || content === undefined || rest === undefined
    || typeof rest.overlay.icon !== "string")) return undefined;
  return payload as OverlayStateMessage;
}

function isActionRequest(value: unknown): value is PluginPanelActionRequest {
  return isRecord(value) && typeof value.sectionId === "string" && (value.control === "prompt" || value.control === "select"
    || value.control === "button") && optionalString(value.controlId) && optionalString(value.text) && optionalString(value.selected)
    && value.reportRevision === undefined;
}

function isFilesRequest(value: unknown): value is OverlayAttachmentsRequest {
  if (!isRecord(value)) return false;
  switch (value.op) {
    case "pick": case "dismissNotice": case "paste": case "dropEnd": return true;
    case "remove": return typeof value.key === "string" && value.key.length > 0 && value.key.length <= MAX_FILE_KEY;
    default: return false;
  }
}

function isAction(value: unknown): value is OverlayAction {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "request": return isActionRequest(value.request);
    case "stop": case "collapse": case "openPanel": return true;
    case "draftRestored": return isCount(value.token) && typeof value.applied === "boolean";
    case "focusTaken": return isCount(value.revision);
    case "files": return isFilesRequest(value.request);
    default: return false;
  }
}

/** An action and the label Rust stamped on it. */
export function parseOverlayActionMessage(payload: unknown): { message: OverlayActionMessage; sourceLabel: string } | undefined {
  if (!isRecord(payload) || typeof payload.sourceLabel !== "string") return undefined;
  const identity = readIdentity(payload);
  if (!identity || typeof payload.id !== "string" || payload.id.length === 0 || payload.id.length > MAX_ACTION_ID
    || typeof payload.epoch !== "number" || typeof payload.sentAt !== "number" || !Number.isFinite(payload.sentAt)
    || !isAction(payload.action)) return undefined;
  return { message: { ...identity, id: payload.id, epoch: payload.epoch, sentAt: payload.sentAt, action: payload.action },
    sourceLabel: payload.sourceLabel };
}

/** A drop on a chat window, as Rust sends it to the document's page with the chat's label. */
export function parseOverlayFileDrop(payload: unknown): { sourceLabel: string; paths: string[] } | undefined {
  if (!isRecord(payload) || typeof payload.sourceLabel !== "string" || !isStringList(payload.paths)
    || payload.paths.some(path => path.length === 0 || path.length > MAX_PATH)) return undefined;
  return { sourceLabel: payload.sourceLabel, paths: payload.paths };
}

export function parseOverlayFileDrag(payload: unknown): { sourceLabel: string; over: boolean } | undefined {
  if (!isRecord(payload) || typeof payload.sourceLabel !== "string" || (payload.phase !== "over" && payload.phase !== "end")) return undefined;
  return { sourceLabel: payload.sourceLabel, over: payload.phase === "over" };
}

export function parseOverlaySyncMessage(payload: unknown): { identity: OverlayIdentity; sourceLabel: string } | undefined {
  if (!isRecord(payload) || typeof payload.sourceLabel !== "string") return undefined;
  const identity = readIdentity(payload);
  return identity ? { identity, sourceLabel: payload.sourceLabel } : undefined;
}

export function parseOverlayResultMessage(payload: unknown): OverlayResultMessage | undefined {
  if (!isRecord(payload) || !isRecord(payload.result)) return undefined;
  const identity = readIdentity(payload);
  const { id, epoch, result, text } = payload;
  if (!identity || typeof id !== "string" || typeof epoch !== "number" || !optionalString(text)) return undefined;
  if (result.ok === true) return { ...identity, id, epoch, result: { ok: true }, ...(typeof text === "string" ? { text } : {}) };
  if (result.ok === false && typeof result.message === "string") return { ...identity, id, epoch, result: { ok: false, message: result.message } };
  return undefined;
}

// ---------------------------------------------------------------------------------------------------
// The chat's state.

export type OverlayChatState = {
  epoch: number;
  revision: number;
  status: string;
  transcript: readonly PluginOverlayTranscriptEntry[];
  content: readonly CanvasOverlayContentSection[];
  rest: OverlayChatRest;
  /** Undefined while the overlay takes no files. */
  attachments?: OverlayChatAttachments;
  /** The revision of the last message that asked for the keyboard. */
  focusRevision?: number;
};

/** "resync": ask for a complete message (a gap in `revision`, or a part of another `epoch`). */
export type OverlayStateOutcome = "applied" | "stale" | "resync";

export function applyOverlayState(current: OverlayChatState | undefined, message: OverlayStateMessage):
  { state: OverlayChatState | undefined; outcome: OverlayStateOutcome } {
  const { parts } = message;
  const focusRevision = message.focus ? message.revision : current?.focusRevision;
  if (message.complete) {
    // A complete message of another epoch is the new document page's and replaces everything.
    if (current && current.epoch === message.epoch && message.revision <= current.revision) return { state: current, outcome: "stale" };
    return { outcome: "applied", state: { epoch: message.epoch, revision: message.revision, status: parts.status!,
      transcript: parts.transcript!, content: parts.content!, rest: parts.rest as OverlayChatRest, focusRevision,
      ...(parts.attachments ? { attachments: parts.attachments } : {}) } };
  }
  if (!current || current.epoch !== message.epoch) return { state: current, outcome: "resync" };
  if (message.revision <= current.revision) return { state: current, outcome: "stale" };
  if (message.revision !== current.revision + 1) return { state: current, outcome: "resync" };
  const next: OverlayChatState = { ...current, revision: message.revision, focusRevision,
    ...(parts.status !== undefined ? { status: parts.status } : {}),
    ...(parts.transcript ? { transcript: parts.transcript } : {}),
    ...(parts.content ? { content: parts.content } : {}),
    ...(parts.rest ? { rest: { ...parts.rest, overlay: { ...parts.rest.overlay, icon: parts.rest.overlay.icon ?? current.rest.overlay.icon } } } : {}) };
  if (parts.attachments === null) delete next.attachments;
  else if (parts.attachments) next.attachments = parts.attachments;
  return { outcome: "applied", state: next };
}

// ---------------------------------------------------------------------------------------------------
// The chat's end.

export interface OverlayChatTransport {
  /** Through `plugin_panel_event_forward`. */
  forward(event: string, payload: unknown): Promise<void>;
  /** The document's private publications into this window. (Not `listen`: only `tauriEvents.ts` listens to Tauri.) */
  onEvent(event: string, handler: (payload: unknown) => void): () => void;
}

type Timers = { setTimeout: (callback: () => void, ms: number) => unknown; clearTimeout: (handle: unknown) => void };
const realTimers: Timers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>)
};

/** The chat window's end: its state, its sources for `PluginOverlayChat`, and its actions. */
export class OverlayWindowClient {
  private state: OverlayChatState | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<string, { settle: (result: PluginPanelActionResult, text?: string) => void }>();
  /** Actions the chat gave up on: an answer that still comes goes to the `late` promise of their result. */
  private readonly late = new Map<string, (result: PluginPanelActionResult) => void>();
  private nextId = 0;
  /** The draft restore last handed to the composer, by epoch and token, and its stable object. */
  private restore: { epoch: number; token: number; object: CanvasOverlayDraftRestore } | undefined;
  /** The newest token the chat has dealt with in an epoch: it never applies one twice. */
  private handledRestore: { epoch: number; token: number } | undefined;
  /** Taken by the composer, its outcome not yet reported. */
  private takenRestore: number | undefined;

  constructor(readonly identity: OverlayIdentity, private readonly transport: OverlayChatTransport,
    private readonly timers: Timers = realTimers, private readonly answerTimeoutMs = OVERLAY_ANSWER_TIMEOUT_MS,
    private readonly now: () => number = () => Date.now()) {}

  start = (): (() => void) => {
    const stopState = this.transport.onEvent(OVERLAY_STATE_EVENT, payload => this.receive(payload));
    const stopResult = this.transport.onEvent(OVERLAY_RESULT_EVENT, payload => this.receiveResult(payload));
    // On load or reload, as panels do: the document may have published before this page listened.
    this.sync();
    return () => { stopState(); stopResult(); };
  };

  getState = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private notify() { for (const listener of this.listeners) listener(); }

  sync = () => { void this.transport.forward(OVERLAY_SYNC_EVENT, { ...this.identity }).catch(() => undefined); };

  receive = (payload: unknown) => {
    const message = parseOverlayStateMessage(payload);
    if (!message || message.pluginId !== this.identity.pluginId || message.overlayId !== this.identity.overlayId) return;
    const previousEpoch = this.state?.epoch;
    const { state, outcome } = applyOverlayState(this.state, message);
    if (outcome === "resync") { this.sync(); return; }
    if (outcome === "stale") return;
    this.state = state;
    // Actions sent to an earlier document page get no answer: end them now.
    if (previousEpoch !== undefined && previousEpoch !== state!.epoch) {
      for (const [, entry] of this.pending) entry.settle({ ok: false, message: OVERLAY_RELOADED });
      for (const settle of this.late.values()) settle({ ok: false, message: OVERLAY_RELOADED });
      this.late.clear();
    }
    this.notify();
    // The keyboard wish reached a living page: the document ends it (a later complete message moves nothing).
    if (message.focus) void this.action({ kind: "focusTaken", revision: message.revision });
  };

  private receiveResult(payload: unknown) {
    const message = parseOverlayResultMessage(payload);
    if (!message || message.pluginId !== this.identity.pluginId || message.overlayId !== this.identity.overlayId) return;
    this.pending.get(message.id)?.settle(message.result, message.text);
    const late = this.late.get(message.id);
    if (late) { this.late.delete(message.id); late(message.result); }
  }

  /** Sends `action` and waits for its answer. Only a button's answer, and the file window's, may take longer than
   * 10 s. */
  action = (action: OverlayAction): Promise<PluginPanelActionResult> => this.send(action).then(({ result }) => result);

  /** A request about the files, which the document keeps. A paste's answer carries the text it found. */
  filesRequest = (request: OverlayAttachmentsRequest): Promise<OverlayAttachmentsAnswer> =>
    this.send({ kind: "files", request }).then(({ result, text }) => result.ok ? { ok: true, ...(text !== undefined ? { text } : {}) }
      : { ok: false, message: result.message, ...(result.late ? { timedOut: true } : {}) });

  private send(action: OverlayAction): Promise<{ result: PluginPanelActionResult; text?: string }> {
    const epoch = this.state?.epoch;
    if (epoch === undefined) return Promise.resolve({ result: { ok: false, message: OVERLAY_NOT_RECEIVED } });
    const id = `overlay-action-${++this.nextId}-${Math.random().toString(36).slice(2, 10)}`;
    const unlimited = (action.kind === "request" && action.request.control === "button")
      || (action.kind === "files" && action.request.op === "pick");
    return new Promise(resolve => {
      let timer: unknown;
      const settle = (result: PluginPanelActionResult, text?: string) => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        if (timer !== undefined) this.timers.clearTimeout(timer);
        resolve({ result, ...(text !== undefined ? { text } : {}) });
      };
      this.pending.set(id, { settle });
      if (!unlimited) timer = this.timers.setTimeout(() => {
        // The document may still have accepted it just before the limit: its answer goes to `late`.
        const late = new Promise<PluginPanelActionResult>(resolveLate => this.late.set(id, resolveLate));
        settle({ ok: false, message: OVERLAY_NO_ANSWER, late });
      }, this.answerTimeoutMs);
      const message: OverlayActionMessage = { ...this.identity, id, epoch, sentAt: this.now(), action };
      this.transport.forward(OVERLAY_ACTION_EVENT, message).catch(() => settle({ ok: false, message: OVERLAY_NOT_RECEIVED }));
    });
  }

  // Sources for PluginOverlayChat. Arrow properties: the chat passes them on unbound.
  getCanvasOverlayStatuses = (): ReadonlyMap<string, string> =>
    new Map(this.state?.status ? [[this.identity.overlayId, this.state.status]] : []);
  getCanvasOverlayTranscripts = (): ReadonlyMap<string, readonly PluginOverlayTranscriptEntry[]> =>
    new Map(this.state ? [[this.identity.overlayId, this.state.transcript]] : []);
  getCanvasOverlayContents = (): ReadonlyMap<string, readonly CanvasOverlayContentSection[]> =>
    new Map(this.state ? [[this.identity.overlayId, this.state.content]] : []);
  subscribeCanvasOverlayStatus = this.subscribe;
  subscribeCanvasOverlayTranscript = this.subscribe;
  subscribeCanvasOverlayContent = this.subscribe;

  /** The document's restore, until this chat has dealt with its token. */
  getCanvasOverlayDraftRestore = (): CanvasOverlayDraftRestore | undefined => {
    const offered = this.state?.rest.draftRestore;
    const epoch = this.state?.epoch;
    if (!offered || epoch === undefined) return undefined;
    const handled = this.handledRestore;
    if (handled && handled.epoch === epoch && handled.token >= offered.token) return undefined;
    if (this.restore?.epoch !== epoch || this.restore.token !== offered.token) {
      this.restore = { epoch, token: offered.token, object: Object.freeze({ text: offered.text }) };
    }
    return this.restore.object;
  };

  /** With `expected`, the composer takes the restore and reports its outcome in `draftRestored`; without, typing drops it. */
  clearCanvasOverlayDraftRestore = (_overlayId: string, expected?: CanvasOverlayDraftRestore): boolean => {
    const live = this.getCanvasOverlayDraftRestore();
    if (!live || (expected && expected !== live) || !this.restore) return false;
    const { epoch, token } = this.restore;
    this.handledRestore = { epoch, token };
    if (expected) this.takenRestore = token;
    else void this.action({ kind: "draftRestored", token, applied: false });
    this.notify();
    return true;
  };

  /** The composer's outcome for the restore it took: the document clears that token. */
  draftRestored = (applied: boolean) => {
    const token = this.takenRestore;
    this.takenRestore = undefined;
    if (token !== undefined) void this.action({ kind: "draftRestored", token, applied });
  };
}

// ---------------------------------------------------------------------------------------------------
// The document's end.

/** What the host reads of the plugin runtime (`DesktopPluginRuntime`). */
export interface OverlayHostRuntime {
  listCanvasOverlays(): readonly { pluginId: string; overlay: PluginCanvasOverlayContribution }[];
  getCanvasOverlayStatuses(): ReadonlyMap<string, string>;
  getCanvasOverlayTranscripts(): ReadonlyMap<string, readonly PluginOverlayTranscriptEntry[]>;
  getCanvasOverlayContents(): ReadonlyMap<string, readonly CanvasOverlayContentSection[]>;
  getCanvasOverlayDraftRestore(overlayId: string): CanvasOverlayDraftRestore | undefined;
  clearCanvasOverlayDraftRestore(overlayId: string, expected?: CanvasOverlayDraftRestore): boolean;
  getCanvasOverlayOpenRequests(): ReadonlyMap<string, { readonly focus: boolean }>;
  subscribeCanvasOverlayStatus(listener: () => void): () => void;
  subscribeCanvasOverlayTranscript(listener: () => void): () => void;
  subscribeCanvasOverlayContent(listener: () => void): () => void;
  subscribeCanvasOverlayOpen(listener: () => void): () => void;
}

/** What the document window does for a chat window; the same calls the box in the page makes. */
export interface OverlayHostContext {
  runtime: OverlayHostRuntime;
  describe(pluginId: string, overlayId: string): Pick<OverlayChatRest, "panelTitle" | "panelLink" | "requestPending" | "stopCommandId">;
  documentKey(): number;
  /** `dispatchOverlayAction`: every check of the box in the page. */
  dispatch(pluginId: string, overlayId: string, request: PluginPanelActionRequest): Promise<PluginPanelActionResult>;
  stop(pluginId: string, overlayId: string): void;
  openPanel(pluginId: string, overlayId: string): void;
  /** The plugin's opener when the overlay has no content yet; undefined when it has none. */
  initialize(pluginId: string, overlayId: string): Promise<void> | undefined;
  /** The files' half of a draft restore (`OverlayAttachments.finishRestore`). */
  finishRestore(overlayId: string, applied: boolean): void;
  /** The request's files of an overlay that takes files (the registry's store); undefined for any other. */
  attachments(pluginId: string, overlayId: string): OverlayAttachments | undefined;
  /** The system's file window (`pickAttachmentSources`), owned by the document window. */
  pickAttachments(kinds: readonly AssistantFileKind[]): Promise<readonly AttachmentSource[]>;
  /** A native clipboard read into `store` (`readNativeAttachmentPaste`): files go to the store, text comes back. */
  pasteAttachments(store: OverlayAttachments): Promise<NativeAttachmentPaste | undefined>;
  /** The clipboard's plain text, read natively, for a user's own Paste shortcut in a chat that takes no files. */
  pasteText(): Promise<string | undefined>;
  /** Paths dropped on a chat window, as sources the store reads (`nativeAttachmentSource`). */
  droppedAttachments(paths: readonly string[]): readonly AttachmentSource[];
  focusDrawing(): void;
  /** A text edit is open in the drawing: opening the chat must leave the keyboard there. */
  canvasTextEditing(): boolean;
}

export interface OverlayHostTransport {
  publish(targetLabel: string, event: string, payload: unknown): Promise<void>;
  /** Events for the document window, through `listenTauriEvent`. */
  onEvent(event: string, handler: (payload: unknown) => void): () => void;
  /** `fromPlugin`: the plugin's `overlays.open`, which Rust lets take the keyboard only from the document window
   * or this chat window (the icon's click is not). */
  open(identity: OverlayIdentity, title: string, focus: boolean, fromPlugin: boolean, entries?: "ended"): Promise<unknown>;
  hide(label: string): Promise<unknown>;
  /** Events Rust evaluates in this page alone (file_drop.rs `chat_event_script`). */
  listenPage(event: string, handler: (payload: unknown) => void): () => void;
}

type HostWindow = OverlayIdentity & {
  key: string;
  label: string;
  open: boolean;
  /** Only this request may send an open. A close drops it and a newer open replaces it. */
  pendingOpen?: { focus: boolean; fromPlugin: boolean };
  revision: number;
  /** What the last state message carried: the rest without its icon, the icon, and the files' snapshot (the store's
   * object, and as text). */
  sent?: { status: string; transcript: unknown; content: unknown; rest: string; icon: string; files: FilesSent };
  sentAt: number;
  timer?: unknown;
  /** Opens and hides to one window go out in order; an open also waits for the state messages before it. */
  chain: Promise<void>;
  /** A state message is on its way. The next one waits for it (`queued`) and then carries what is newest. */
  sending: boolean;
  queued?: "complete" | "changes";
  /** Waiting for no state message on its way and no complete one queued. */
  drained: (() => void)[];
  /** An open asked for the keyboard. Every complete message carries it until a living page has it: the page says so
   * (`focusTaken`), or one that answered the page's request for everything carried it (the page may not have existed
   * when the open's own message went out). Closing drops it. */
  wantsFocus: boolean;
  /** The revision before the open that set the wish: only a message after it carried that wish. */
  focusAskedAt: number;
  /** The record went away (plugin disabled or uninstalled): it publishes nothing more. */
  removed: boolean;
  /** The store whose changes this record follows. */
  files?: { store: OverlayAttachments; stop: () => void };
  /** Each state message on its way, so a late return of one that was taken as lost does nothing. */
  sendToken: number;
  /** The next complete message answers the page's request for everything. */
  answeringSync: boolean;
  initializing: boolean;
  initializationError?: string;
};

const receivesState = (window: HostWindow) => !window.removed && (window.open || !!window.pendingOpen);

type FilesSent = { snapshot?: OverlayAttachmentsSnapshot; text: string };
const NO_FILES: FilesSent = { text: "null" };

/** The store's snapshot as it crosses: listed fields only, so nothing else of a file ever does. */
function chatAttachments(store: OverlayAttachments): OverlayChatAttachments {
  const { items, notAdded, notAddedCount, notice, refusals, blocked, dropping } = store.getSnapshot();
  return { kinds: [...store.kinds], snapshot: {
    items: items.map(({ key, name, kind, state, thumbnail, refused }) =>
      ({ key, name, ...(kind ? { kind } : {}), state, ...(thumbnail ? { thumbnail } : {}), refused })),
    notAdded: [...notAdded], notAddedCount, ...(notice !== undefined ? { notice } : {}), refusals: [...refusals],
    ...(blocked !== undefined ? { blocked } : {}), dropping } };
}

/** What the files' part says now, compared without serializing while the store's snapshot is the same object. */
function filesSent(store: OverlayAttachments | undefined, previous: FilesSent | undefined): { sent: FilesSent; part: OverlayChatAttachments | null } {
  if (!store) return { sent: NO_FILES, part: null };
  const snapshot = store.getSnapshot();
  const part = chatAttachments(store);
  if (previous?.snapshot === snapshot) return { sent: previous, part };
  return { sent: { snapshot, text: JSON.stringify(part) }, part };
}

function withTimeout<T>(promise: Promise<T>, timers: Timers, ms: number): Promise<T | typeof TIMED_OUT> {
  return new Promise((resolve, reject) => {
    const timer = timers.setTimeout(() => resolve(TIMED_OUT), ms);
    promise.then(value => { timers.clearTimeout(timer); resolve(value); }, (error: unknown) => { timers.clearTimeout(timer); reject(error); });
  });
}
const TIMED_OUT = Symbol("timed out");

// Later opens share the same release and its deadline, even if the release never answers.
const restoreWaits = new WeakMap<Promise<void>, Promise<unknown>>();
function endEntriesForChat(timers: Timers, limit = OVERLAY_RESTORE_TIMEOUT_MS) {
  const settled = endTransformEntriesBeforeWindowOpens();
  if (!settled || limit <= 0) return undefined;
  let wait = restoreWaits.get(settled);
  if (!wait) {
    wait = withTimeout(settled, timers, limit);
    restoreWaits.set(settled, wait);
  }
  return wait;
}

const emptyTranscript: readonly PluginOverlayTranscriptEntry[] = Object.freeze([]);
const emptyContent: readonly CanvasOverlayContentSection[] = Object.freeze([]);
const keyOf = ({ pluginId, overlayId }: OverlayIdentity) => `${pluginId.length}:${pluginId}${overlayId}`;
/** The rest as compared between messages: without its icon, which is compared on its own. */
function restKey(rest: OverlayChatRest): { rest: string; icon: string } {
  const { icon, ...overlay } = rest.overlay;
  return { rest: JSON.stringify({ ...rest, overlay }), icon };
}

/** A new epoch for each document page load: a later page has a larger one. */
export function newOverlayEpoch(now = Date.now()): number {
  return now * 1000 + Math.floor(Math.random() * 1000);
}

/** The document window's end: one per document page, for all of its overlays. */
export class OverlayWindowHost {
  private readonly windows = new Map<string, HostWindow>();
  /** The last revision of a window record that went away (plugin disabled or uninstalled): a new record of the
   * same label goes on from it, so the hidden page, which lives on, never takes its messages for stale ones. */
  private readonly lastRevisions = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private readonly seenOpens = new Map<string, object>();
  private readonly restoreTokens = new WeakMap<CanvasOverlayDraftRestore, number>();
  private nextToken = 0;

  constructor(private readonly context: () => OverlayHostContext, private readonly transport: OverlayHostTransport,
    readonly epoch: number = newOverlayEpoch(), private readonly timers: Timers = realTimers,
    private readonly now: () => number = () => Date.now()) {}

  start = (): (() => void) => {
    const runtime = this.context().runtime;
    const changed = () => this.scheduleAll();
    const stops = [
      runtime.subscribeCanvasOverlayStatus(changed),
      runtime.subscribeCanvasOverlayTranscript(changed),
      runtime.subscribeCanvasOverlayContent(changed),
      runtime.subscribeCanvasOverlayOpen(() => this.openRequested()),
      this.transport.onEvent(OVERLAY_ACTION_EVENT, payload => void this.receiveAction(payload)),
      this.transport.onEvent(OVERLAY_SYNC_EVENT, payload => this.receiveSync(payload)),
      this.transport.onEvent(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, payload => this.nativeClosed(payload)),
      this.transport.listenPage(OVERLAY_FILE_DROP_EVENT, payload => this.receiveDrop(payload)),
      this.transport.listenPage(OVERLAY_FILE_DRAG_EVENT, payload => this.receiveDrag(payload))
    ];
    // An open the plugin asked for before this page was ready opens now, as the box in the page did.
    this.openRequested();
    return () => {
      for (const stop of stops) stop();
      for (const window of this.windows.values()) {
        window.pendingOpen = undefined;
        if (window.timer !== undefined) this.timers.clearTimeout(window.timer);
        window.files?.stop();
        window.files = undefined;
      }
    };
  };

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private notify() { for (const listener of this.listeners) listener(); }

  isOpen = (pluginId: string, overlayId: string) => this.windows.get(keyOf({ pluginId, overlayId }))?.open ?? false;

  /** After each document render: overlays that went away hide their window, and changed parts go out. */
  refresh = () => {
    const overlays = this.context().runtime.listCanvasOverlays();
    const live = new Set(overlays.map(entry => keyOf({ pluginId: entry.pluginId, overlayId: entry.overlay.id })));
    let closed = false;
    for (const [key, window] of this.windows) {
      if (live.has(key)) { this.watchFiles(window); continue; }
      // Plugin disabled or uninstalled: its window is hidden, as the box in the page went away.
      if (window.open) { closed = true; void this.transport.hide(window.label).catch(() => undefined); }
      if (window.timer !== undefined) this.timers.clearTimeout(window.timer);
      window.timer = undefined;
      // A state message still on its way, or queued behind it, publishes nothing more for this record.
      window.removed = true;
      window.queued = undefined;
      window.files?.stop();
      window.files = undefined;
      this.lastRevisions.set(key, window.revision);
      this.windows.delete(key);
    }
    for (const overlayId of this.seenOpens.keys()) {
      if (!overlays.some(entry => entry.overlay.id === overlayId)) this.seenOpens.delete(overlayId);
    }
    if (closed) this.notify();
    this.scheduleAll();
  };

  /** The icon: opens the window, or brings an open one to the front, with the keyboard in the text box. */
  openFromIcon = (pluginId: string, overlayId: string) => {
    const window = this.window({ pluginId, overlayId });
    if (!window) return;
    this.open(window, true, false);
    const context = this.context();
    if (context.runtime.getCanvasOverlayContents().get(overlayId)?.length || window.initializing) return;
    const run = context.initialize(pluginId, overlayId);
    if (!run) return;
    window.initializing = true;
    window.initializationError = undefined;
    run.catch(() => { window.initializationError = OVERLAY_INITIALIZATION_ERROR; })
      .finally(() => { window.initializing = false; this.schedule(window); });
  };

  private declaration(identity: OverlayIdentity) {
    return this.context().runtime.listCanvasOverlays()
      .find(entry => entry.pluginId === identity.pluginId && entry.overlay.id === identity.overlayId)?.overlay;
  }

  private window(identity: OverlayIdentity): HostWindow | undefined {
    if (!this.declaration(identity)) return undefined;
    const key = keyOf(identity);
    let window = this.windows.get(key);
    if (!window) {
      window = { pluginId: identity.pluginId, overlayId: identity.overlayId, key, label: overlayWindowLabel(identity),
        open: false, revision: this.lastRevisions.get(key) ?? 0, sentAt: -Infinity, chain: Promise.resolve(), sending: false,
        drained: [], wantsFocus: false, focusAskedAt: 0, removed: false, sendToken: 0, answeringSync: false, initializing: false };
      this.windows.set(key, window);
      this.watchFiles(window);
    }
    return window;
  }

  /** Follows the overlay's store, if it takes files: a change goes out as the files' part. */
  private watchFiles(window: HostWindow): OverlayAttachments | undefined {
    const store = window.removed ? undefined : this.context().attachments(window.pluginId, window.overlayId);
    if (store === window.files?.store) return store;
    window.files?.stop();
    window.files = store ? { store, stop: store.subscribe(() => this.schedule(window)) } : undefined;
    return store;
  }

  private open(window: HostWindow, focus: boolean, fromPlugin: boolean) {
    // The plugin's opener without focus can follow the icon's click before it reaches the window.
    const request = !focus && window.pendingOpen?.focus ? { ...window.pendingOpen } : { focus, fromPlugin };
    window.pendingOpen = request;
    const wanted = () => !window.removed && window.pendingOpen === request && !!this.declaration(window);
    window.chain = window.chain.then(async () => {
      if (!wanted()) return;
      const started = this.now();
      let wait = endEntriesForChat(this.timers);
      if (wait) await wait;
      const waited = this.now() - started;
      if (!wanted()) return;
      if (this.context().canvasTextEditing()) window.wantsFocus = false;
      else if (request.focus) { window.wantsFocus = true; window.focusAskedAt = window.revision; }
      // The complete state goes first, so a window shown again never shows an older conversation.
      this.sendComplete(window);
      await this.statesSent(window);
      // A box opened during publication shares the remaining restore time.
      const deadline = this.now() + OVERLAY_RESTORE_TIMEOUT_MS - waited;
      while (wanted()) {
        const next = endEntriesForChat(this.timers, deadline - this.now());
        if (!next || next === wait) break;
        wait = next;
        await wait;
      }
      if (!wanted()) return;
      const takeFocus = request.focus && !this.context().canvasTextEditing();
      if (!takeFocus && request.focus) window.wantsFocus = false;
      const opening = this.transport.open(window, this.declaration(window)!.title, takeFocus, request.fromPlugin, "ended");
      window.pendingOpen = undefined;
      if (!window.open) {
        window.open = true;
        this.notify();
        this.schedule(window);
      }
      const outcome = await withTimeout(opening, this.timers, OVERLAY_PUBLISH_TIMEOUT_MS);
      if (outcome === TIMED_OUT && window.open) this.sendComplete(window);
    }).catch(() => {
      if (window.removed || (window.pendingOpen && window.pendingOpen !== request)) return;
      window.pendingOpen = undefined;
      window.wantsFocus = false;
      if (window.open) { window.open = false; this.notify(); }
    });
  }

  private openRequested() {
    const context = this.context();
    for (const [overlayId, request] of context.runtime.getCanvasOverlayOpenRequests()) {
      if (this.seenOpens.get(overlayId) === request) continue;
      this.seenOpens.set(overlayId, request);
      const entry = context.runtime.listCanvasOverlays().find(item => item.overlay.id === overlayId);
      const window = entry && this.window({ pluginId: entry.pluginId, overlayId });
      if (window) this.open(window, request.focus, true);
    }
  }

  private close(window: HostWindow, hide: boolean) {
    window.pendingOpen = undefined;
    if (window.timer !== undefined) this.timers.clearTimeout(window.timer);
    window.timer = undefined;
    window.wantsFocus = false;
    window.answeringSync = false;
    if (window.open) { window.open = false; this.notify(); }
    // A hide that never returns is taken as lost after OVERLAY_PUBLISH_TIMEOUT_MS, as states and opens are, so it
    // never holds up the window's later opens.
    if (hide) window.chain = window.chain.then(() => withTimeout(this.transport.hide(window.label), this.timers, OVERLAY_PUBLISH_TIMEOUT_MS))
      .then(() => undefined, () => undefined);
    this.context().focusDrawing();
  }

  private nativeClosed(payload: unknown) {
    if (typeof payload !== "string") return;
    const window = [...this.windows.values()].find(item => item.label === payload);
    if (window?.open || window?.pendingOpen) this.close(window, false);
  }

  private token(restore: CanvasOverlayDraftRestore) {
    let token = this.restoreTokens.get(restore);
    if (token === undefined) { token = ++this.nextToken; this.restoreTokens.set(restore, token); }
    return token;
  }

  private parts(window: HostWindow): Required<Omit<OverlayChatParts, "rest" | "attachments">> & { rest: OverlayChatRest } {
    const context = this.context();
    const { runtime } = context;
    const overlay = this.declaration(window)!;
    const restore = runtime.getCanvasOverlayDraftRestore(window.overlayId);
    const rest: OverlayChatRest = { overlay, ...context.describe(window.pluginId, window.overlayId),
      documentKey: context.documentKey(),
      ...(restore ? { draftRestore: { token: this.token(restore), text: restore.text } } : {}),
      ...(window.initializationError ? { initializationError: window.initializationError } : {}) };
    return { status: runtime.getCanvasOverlayStatuses().get(window.overlayId) ?? "",
      transcript: runtime.getCanvasOverlayTranscripts().get(window.overlayId) ?? emptyTranscript,
      content: runtime.getCanvasOverlayContents().get(window.overlayId) ?? emptyContent, rest };
  }

  /** One state message at a time: when it is through, a queued complete one goes at once, queued changes at the
   * next slot, each built from what is newest then. */
  private sendState(window: HostWindow, message: OverlayStateMessage) {
    window.sending = true;
    const token = ++window.sendToken;
    const through = (lost: boolean) => {
      if (window.sendToken !== token || !window.sending) return;
      window.sending = false;
      // Taken as lost after OVERLAY_PUBLISH_TIMEOUT_MS: the next message is complete, so the page is right again
      // whatever became of this one.
      const queued = !receivesState(window) ? undefined : lost ? "complete" : window.queued;
      window.queued = undefined;
      if (queued === "complete") this.sendComplete(window);
      else if (queued === "changes") this.schedule(window);
      if (!window.sending) for (const resolve of window.drained.splice(0)) resolve();
    };
    const timer = this.timers.setTimeout(() => through(true), OVERLAY_PUBLISH_TIMEOUT_MS);
    void this.transport.publish(window.label, OVERLAY_STATE_EVENT, message).catch(() => undefined).then(() => {
      this.timers.clearTimeout(timer);
      through(false);
    });
  }

  /** Resolves once no state message is on its way to `window` and no complete one waits. */
  private statesSent(window: HostWindow): Promise<void> {
    if (!window.sending && window.queued !== "complete") return Promise.resolve();
    return new Promise(resolve => window.drained.push(resolve));
  }

  private sendComplete(window: HostWindow) {
    if (window.removed || !this.declaration(window)) return;
    if (window.timer !== undefined) this.timers.clearTimeout(window.timer);
    window.timer = undefined;
    if (window.sending) { window.queued = "complete"; return; }
    const parts = this.parts(window);
    const files = filesSent(this.watchFiles(window), undefined);
    const focus = window.wantsFocus;
    // The page asked for everything, so it exists and gets this one: the wish has been carried.
    if (window.answeringSync) { window.answeringSync = false; window.wantsFocus = false; }
    window.sent = { status: parts.status, transcript: parts.transcript, content: parts.content, ...restKey(parts.rest), files: files.sent };
    window.sentAt = this.now();
    const message: OverlayStateMessage = { pluginId: window.pluginId, overlayId: window.overlayId, epoch: this.epoch,
      revision: ++window.revision, complete: true, ...(focus ? { focus: true } : {}), parts: { ...parts, attachments: files.part } };
    this.sendState(window, message);
  }

  private scheduleAll() { for (const window of this.windows.values()) this.schedule(window); }

  private schedule(window: HostWindow) {
    if (!receivesState(window) || window.timer !== undefined) return;
    const wait = Math.max(0, window.sentAt + OVERLAY_STATE_INTERVAL_MS - this.now());
    window.timer = this.timers.setTimeout(() => { window.timer = undefined; this.flush(window); }, wait);
  }

  /** Only the parts that changed since the last message; nothing when none did. */
  private flush(window: HostWindow) {
    if (!receivesState(window) || !window.sent || !this.declaration(window)) return;
    if (window.sending) { window.queued ??= "changes"; return; }
    const parts = this.parts(window);
    const files = filesSent(this.watchFiles(window), window.sent.files);
    const { rest, icon } = restKey(parts.rest);
    const { icon: _icon, ...overlayWithoutIcon } = parts.rest.overlay;
    const changed: OverlayChatParts = {
      ...(parts.status !== window.sent.status ? { status: parts.status } : {}),
      ...(parts.transcript !== window.sent.transcript ? { transcript: parts.transcript } : {}),
      ...(parts.content !== window.sent.content ? { content: parts.content } : {}),
      // The icon (often a large data URL) only when it changed itself.
      ...(rest !== window.sent.rest || icon !== window.sent.icon
        ? { rest: icon !== window.sent.icon ? parts.rest : { ...parts.rest, overlay: overlayWithoutIcon } } : {}),
      // The files' snapshot only when it changed: a drag over the window, a file read, a notice.
      ...(files.sent.text !== window.sent.files.text ? { attachments: files.part } : {})
    };
    if (Object.keys(changed).length === 0) return;
    window.sent = { status: parts.status, transcript: parts.transcript, content: parts.content, rest, icon, files: files.sent };
    window.sentAt = this.now();
    const message: OverlayStateMessage = { pluginId: window.pluginId, overlayId: window.overlayId, epoch: this.epoch,
      revision: ++window.revision, complete: false, parts: changed };
    this.sendState(window, message);
  }

  /** Only from the overlay's own window: Rust stamped the label, the document compares it. */
  private registered(identity: OverlayIdentity, sourceLabel: string): HostWindow | undefined {
    const window = this.window(identity);
    return window && window.label === sourceLabel ? window : undefined;
  }

  private receiveSync(payload: unknown) {
    const sync = parseOverlaySyncMessage(payload);
    const window = sync && this.registered(sync.identity, sync.sourceLabel);
    if (!window || !receivesState(window)) return;
    window.answeringSync = true;
    this.sendComplete(window);
  }

  private async receiveAction(payload: unknown) {
    const parsed = parseOverlayActionMessage(payload);
    if (!parsed || !parsed.sourceLabel.startsWith(`${PANEL_LABEL_PREFIX}v1o`)) return;
    const { message, sourceLabel } = parsed;
    // Straight to the window: an answer never waits behind state messages.
    const answer = (result: PluginPanelActionResult, text?: string) => {
      const reply: OverlayResultMessage = { pluginId: message.pluginId, overlayId: message.overlayId, id: message.id, epoch: this.epoch,
        result, ...(text !== undefined ? { text } : {}) };
      void this.transport.publish(sourceLabel, OVERLAY_RESULT_EVENT, reply).catch(() => undefined);
    };
    const window = this.registered(message, sourceLabel);
    if (!window) return answer({ ok: false, message: OVERLAY_GONE });
    // An action from a chat that still shows an earlier document page's state.
    if (message.epoch !== this.epoch) return answer({ ok: false, message: OVERLAY_RELOADED });
    // A Send or a first-list pick the chat has already given up on (it said so and kept the draft) is not run: the
    // user would send it again, and it would run twice. A button's answer has no limit.
    const { action } = message;
    if (action.kind === "request" && action.request.control !== "button" && this.now() - message.sentAt >= OVERLAY_ANSWER_TIMEOUT_MS) {
      return answer({ ok: false, message: OVERLAY_TOO_LATE });
    }
    let result: PluginPanelActionResult;
    let text: string | undefined;
    try {
      const performed = await this.perform(window, message.action);
      if ("text" in performed) { result = { ok: true }; text = performed.text; }
      else result = performed;
    } catch { result = { ok: false, message: "The action could not be completed." }; }
    answer(result, text);
  }

  private async perform(window: HostWindow, action: OverlayAction): Promise<PluginPanelActionResult | { ok: true; text: string }> {
    const context = this.context();
    switch (action.kind) {
      case "focusTaken":
        // Only a message sent after the open that set the wish carried it.
        if (action.revision > window.focusAskedAt) window.wantsFocus = false;
        return { ok: true };
      case "files": return this.files(window, action.request);
      case "request": return context.dispatch(window.pluginId, window.overlayId, action.request);
      case "stop":
        if (context.describe(window.pluginId, window.overlayId).requestPending) context.stop(window.pluginId, window.overlayId);
        return { ok: true };
      case "collapse": this.close(window, true); return { ok: true };
      case "openPanel": context.openPanel(window.pluginId, window.overlayId); return { ok: true };
      case "draftRestored": {
        // A repeated or old token does nothing: only the restore still offered under it is cleared.
        const current = context.runtime.getCanvasOverlayDraftRestore(window.overlayId);
        if (current && this.token(current) === action.token && context.runtime.clearCanvasOverlayDraftRestore(window.overlayId, current)) {
          context.finishRestore(window.overlayId, action.applied);
          this.schedule(window);
        }
        return { ok: true };
      }
    }
  }

  /** The chat's request about the files of its overlay; every limit and refusal is the store's, as in the page. */
  private async files(window: HostWindow, request: OverlayAttachmentsRequest): Promise<PluginPanelActionResult | { ok: true; text: string }> {
    const store = this.watchFiles(window);
    const context = this.context();
    // The clipboard is read only for a chat whose window is open: a hidden page's request reads nothing.
    if (request.op === "paste" && !window.open) return { ok: false, message: OVERLAY_PASTE_CLOSED };
    // A chat that takes no files may still paste text through a user's own Paste shortcut, as a field of the page does.
    if (!store && request.op === "paste") {
      const text = await context.pasteText();
      return text !== undefined ? { ok: true, text } : { ok: true };
    }
    if (!store) return { ok: false, message: OVERLAY_NO_FILES };
    switch (request.op) {
      case "remove": store.remove(request.key); return { ok: true };
      case "dismissNotice": store.dismissNotice(); return { ok: true };
      case "dropEnd": store.setDropping(false); return { ok: true };
      case "pick": {
        // Files chosen after the window was closed are kept: they are there when it opens again.
        try { store.add(await context.pickAttachments(store.kinds)); }
        catch { store.fail(PICK_FAILURE); }
        // The file window belonged to the document window: the keyboard goes back to the chat's text box.
        if (window.open && !window.removed) this.open(window, true, false);
        return { ok: true };
      }
      case "paste": {
        const found = await context.pasteAttachments(store);
        return found?.kind === "text" ? { ok: true, text: found.text } : { ok: true };
      }
    }
  }

  /** The chat window a Rust-stamped label names, only while its overlay is registered. */
  private chatWindow(label: string): HostWindow | undefined {
    if (!label.startsWith(`${PANEL_LABEL_PREFIX}v1o`)) return undefined;
    const identity = parseOverlayWindowId(label.slice(PANEL_LABEL_PREFIX.length));
    return identity && this.registered(identity, label);
  }

  /** Files dropped on a chat window: only for a registered overlay that takes files. */
  private receiveDrop(payload: unknown) {
    const drop = parseOverlayFileDrop(payload);
    const window = drop && this.chatWindow(drop.sourceLabel);
    const store = window && this.watchFiles(window);
    if (!drop || !store) return;
    store.setDropping(false);
    store.add(this.context().droppedAttachments(drop.paths));
  }

  private receiveDrag(payload: unknown) {
    const drag = parseOverlayFileDrag(payload);
    const window = drag && this.chatWindow(drag.sourceLabel);
    if (drag && window) this.watchFiles(window)?.setDropping(drag.over);
  }
}

// ---------------------------------------------------------------------------------------------------
// Tauri transports.

function listenNative(event: string, handler: (payload: unknown) => void): () => void {
  let stopped = false;
  let stop: (() => void) | undefined;
  void listenTauriEvent<unknown>(event, ({ payload }) => { if (!stopped) handler(payload); })
    .then(unlisten => { if (stopped) unlisten(); else stop = unlisten; })
    .catch(() => undefined);
  return () => { stopped = true; stop?.(); };
}

export function tauriOverlayHostTransport(): OverlayHostTransport {
  return {
    // Rust evaluates it in the target window only: other windows never see a chat's messages.
    publish: async (targetLabel, event, payload) => { await invoke("open_plugin_panel_window", { publication: { targetLabel, event, payload } }); },
    onEvent: listenNative,
    open: ({ pluginId, overlayId }, title, focus, fromPlugin, entries) => {
      // Direct opens end the box here. The host already did so before publishing focus.
      const settled = entries === "ended" ? undefined : endEntriesForChat(realTimers);
      const send = () => invoke("open_plugin_overlay_window", { pluginId, overlayId, title, focus, fromPlugin });
      return settled ? settled.then(send) : send();
    },
    hide: label => invoke("hide_plugin_panel_from_main", { label }),
    // Rust evaluates these in this page only, as a DOM event: no other window can hear them.
    listenPage: (event, handler) => {
      const listener = (domEvent: Event) => handler((domEvent as CustomEvent<unknown>).detail);
      window.addEventListener(event, listener);
      return () => window.removeEventListener(event, listener);
    }
  };
}

export function tauriOverlayChatTransport(target: Window = window): OverlayChatTransport {
  return {
    forward: async (event, payload) => { await invoke("plugin_panel_event_forward", { event, payload }); },
    // A publication arrives as a DOM event dispatched in this window.
    onEvent: (event, handler) => {
      const listener = (domEvent: Event) => handler((domEvent as CustomEvent<unknown>).detail);
      target.addEventListener(event, listener);
      return () => target.removeEventListener(event, listener);
    }
  };
}

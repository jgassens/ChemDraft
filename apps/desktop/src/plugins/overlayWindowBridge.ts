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
 */

import type { PluginCanvasOverlayContribution, PluginOverlayTranscriptEntry } from "@chemdraft/plugin-api";
import { safeTauriListen } from "../window-manager/tauriEvents";
import { PLUGIN_PANEL_WINDOW_CLOSED_EVENT } from "./panelBridge";
import { OVERLAY_INITIALIZATION_ERROR, type CanvasOverlayContentSection, type CanvasOverlayDraftRestore } from "./pluginCanvasOverlayControls";
import type { PluginPanelActionRequest, PluginPanelActionResult } from "./pluginPanelActionTypes";

/** Document → chat (private publication; lib.rs `plugin_panel_publication_script`). */
export const OVERLAY_STATE_EVENT = "chemdraft://plugin-overlay-state";
export const OVERLAY_RESULT_EVENT = "chemdraft://plugin-overlay-result";
/** Chat → document (`plugin_panel_event_forward`, which adds `sourceLabel`). */
export const OVERLAY_ACTION_EVENT = "chemdraft://plugin-overlay-action";
export const OVERLAY_SYNC_EVENT = "chemdraft://plugin-overlay-sync";

/** The least time between two state messages to one window. */
export const OVERLAY_STATE_INTERVAL_MS = 50;
/** How long the chat waits for an answer, except for a button's (answered when its command ends). */
export const OVERLAY_ANSWER_TIMEOUT_MS = 10_000;

export const OVERLAY_NO_ANSWER = "ChemDraft did not answer. Your message is still in the box; try again.";
export const OVERLAY_NOT_RECEIVED = "ChemDraft could not receive this action; try again.";
export const OVERLAY_RELOADED = "The drawing window reloaded before it answered; try again.";
export const OVERLAY_GONE = "This overlay is no longer available.";
export const OVERLAY_TOO_LATE = "This message reached ChemDraft after the chat had stopped waiting, so it was not sent. Send it again.";

const PANEL_LABEL_PREFIX = "plugin-panel-";
const MAX_ACTION_ID = 200;
const MAX_ID = 256;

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
export type OverlayChatParts = {
  status?: string;
  transcript?: readonly PluginOverlayTranscriptEntry[];
  content?: readonly CanvasOverlayContentSection[];
  rest?: OverlayChatRestUpdate;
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
  | { kind: "draftRestored"; token: number; applied: boolean };
/** `sentAt`: when the chat sent it (ms since the epoch), so the document refuses a Send the chat gave up on. */
export type OverlayActionMessage = OverlayIdentity & { id: string; epoch: number; sentAt: number; action: OverlayAction };
export type OverlayResultMessage = OverlayIdentity & { id: string; epoch: number; result: PluginPanelActionResult };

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

export function parseOverlayStateMessage(payload: unknown): OverlayStateMessage | undefined {
  if (!isRecord(payload) || !isRecord(payload.parts)) return undefined;
  const identity = readIdentity(payload);
  const { epoch, revision, complete, focus, parts } = payload;
  if (!identity || typeof epoch !== "number" || !Number.isFinite(epoch) || !isCount(revision) || revision < 1
    || typeof complete !== "boolean" || (focus !== undefined && typeof focus !== "boolean")) return undefined;
  const { status, transcript, content, rest } = parts;
  if (!optionalString(status) || (transcript !== undefined && !(Array.isArray(transcript) && transcript.every(isRecord)))
    || (content !== undefined && !(Array.isArray(content) && content.every(section => isRecord(section) && typeof section.kind === "string")))
    || (rest !== undefined && !isRest(rest))) return undefined;
  if (complete && (status === undefined || transcript === undefined || content === undefined || rest === undefined
    || typeof rest.overlay.icon !== "string")) return undefined;
  return payload as OverlayStateMessage;
}

function isActionRequest(value: unknown): value is PluginPanelActionRequest {
  return isRecord(value) && typeof value.sectionId === "string" && (value.control === "prompt" || value.control === "select"
    || value.control === "button") && optionalString(value.controlId) && optionalString(value.text) && optionalString(value.selected)
    && value.reportRevision === undefined;
}

function isAction(value: unknown): value is OverlayAction {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "request": return isActionRequest(value.request);
    case "stop": case "collapse": case "openPanel": return true;
    case "draftRestored": return isCount(value.token) && typeof value.applied === "boolean";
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

export function parseOverlaySyncMessage(payload: unknown): { identity: OverlayIdentity; sourceLabel: string } | undefined {
  if (!isRecord(payload) || typeof payload.sourceLabel !== "string") return undefined;
  const identity = readIdentity(payload);
  return identity ? { identity, sourceLabel: payload.sourceLabel } : undefined;
}

export function parseOverlayResultMessage(payload: unknown): OverlayResultMessage | undefined {
  if (!isRecord(payload) || !isRecord(payload.result)) return undefined;
  const identity = readIdentity(payload);
  const { id, epoch, result } = payload;
  if (!identity || typeof id !== "string" || typeof epoch !== "number") return undefined;
  if (result.ok === true) return { ...identity, id, epoch, result: { ok: true } };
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
      transcript: parts.transcript!, content: parts.content!, rest: parts.rest as OverlayChatRest, focusRevision } };
  }
  if (!current || current.epoch !== message.epoch) return { state: current, outcome: "resync" };
  if (message.revision <= current.revision) return { state: current, outcome: "stale" };
  if (message.revision !== current.revision + 1) return { state: current, outcome: "resync" };
  return { outcome: "applied", state: { ...current, revision: message.revision, focusRevision,
    ...(parts.status !== undefined ? { status: parts.status } : {}),
    ...(parts.transcript ? { transcript: parts.transcript } : {}),
    ...(parts.content ? { content: parts.content } : {}),
    ...(parts.rest ? { rest: { ...parts.rest, overlay: { ...parts.rest.overlay, icon: parts.rest.overlay.icon ?? current.rest.overlay.icon } } } : {}) } };
}

// ---------------------------------------------------------------------------------------------------
// The chat's end.

export interface OverlayChatTransport {
  /** Through `plugin_panel_event_forward`. */
  forward(event: string, payload: unknown): Promise<void>;
  /** The document's private publications into this window. */
  listen(event: string, handler: (payload: unknown) => void): () => void;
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
  private readonly pending = new Map<string, { settle: (result: PluginPanelActionResult) => void }>();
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
    const stopState = this.transport.listen(OVERLAY_STATE_EVENT, payload => this.receive(payload));
    const stopResult = this.transport.listen(OVERLAY_RESULT_EVENT, payload => this.receiveResult(payload));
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
  };

  private receiveResult(payload: unknown) {
    const message = parseOverlayResultMessage(payload);
    if (!message || message.pluginId !== this.identity.pluginId || message.overlayId !== this.identity.overlayId) return;
    this.pending.get(message.id)?.settle(message.result);
    const late = this.late.get(message.id);
    if (late) { this.late.delete(message.id); late(message.result); }
  }

  /** Sends `action` and waits for its answer. Only a button's answer may take longer than 10 s. */
  action = (action: OverlayAction): Promise<PluginPanelActionResult> => {
    const epoch = this.state?.epoch;
    if (epoch === undefined) return Promise.resolve({ ok: false, message: OVERLAY_NOT_RECEIVED });
    const id = `overlay-action-${++this.nextId}-${Math.random().toString(36).slice(2, 10)}`;
    const unlimited = action.kind === "request" && action.request.control === "button";
    return new Promise(resolve => {
      let timer: unknown;
      const settle = (result: PluginPanelActionResult) => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        if (timer !== undefined) this.timers.clearTimeout(timer);
        resolve(result);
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
  };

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
  focusDrawing(): void;
  /** A text edit is open in the drawing: a plugin's open does not take the keyboard from it. */
  canvasTextEditing(): boolean;
}

export interface OverlayHostTransport {
  publish(targetLabel: string, event: string, payload: unknown): Promise<void>;
  listen(event: string, handler: (payload: unknown) => void): () => void;
  /** `fromPlugin`: the plugin's `overlays.open`, which Rust lets take the keyboard only from the document window
   * or this chat window (the icon's click is not). */
  open(identity: OverlayIdentity, title: string, focus: boolean, fromPlugin: boolean): Promise<unknown>;
  hide(label: string): Promise<unknown>;
}

type HostWindow = OverlayIdentity & {
  key: string;
  label: string;
  open: boolean;
  revision: number;
  /** What the last state message carried: the rest without its icon, and the icon. */
  sent?: { status: string; transcript: unknown; content: unknown; rest: string; icon: string };
  sentAt: number;
  timer?: unknown;
  /** Opens and hides to one window go out in order; an open also waits for the state messages before it. */
  chain: Promise<void>;
  /** A state message is on its way. The next one waits for it (`queued`) and then carries what is newest. */
  sending: boolean;
  queued?: "complete" | "changes";
  /** Waiting for no state message on its way and no complete one queued. */
  drained: (() => void)[];
  /** An open asked for the keyboard. Every complete message carries it until one that answered the page's request
   * for everything has (the page may not have existed when the open's own message went out). Closing drops it. */
  wantsFocus: boolean;
  /** The next complete message answers the page's request for everything. */
  answeringSync: boolean;
  initializing: boolean;
  initializationError?: string;
};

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
      this.transport.listen(OVERLAY_ACTION_EVENT, payload => void this.receiveAction(payload)),
      this.transport.listen(OVERLAY_SYNC_EVENT, payload => this.receiveSync(payload)),
      this.transport.listen(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, payload => this.nativeClosed(payload))
    ];
    // An open the plugin asked for before this page was ready opens now, as the box in the page did.
    this.openRequested();
    return () => {
      for (const stop of stops) stop();
      for (const window of this.windows.values()) if (window.timer !== undefined) this.timers.clearTimeout(window.timer);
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
      if (live.has(key)) continue;
      // Plugin disabled or uninstalled: its window is hidden, as the box in the page went away.
      if (window.open) { closed = true; void this.transport.hide(window.label).catch(() => undefined); }
      if (window.timer !== undefined) this.timers.clearTimeout(window.timer);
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
        drained: [], wantsFocus: false, answeringSync: false, initializing: false };
      this.windows.set(key, window);
    }
    return window;
  }

  private open(window: HostWindow, focus: boolean, fromPlugin: boolean) {
    const title = this.declaration(window)?.title ?? "";
    if (!window.open) { window.open = true; this.notify(); }
    // An open without focus (the plugin's opener right after the icon's click) keeps the icon's wish.
    if (focus) window.wantsFocus = true;
    // The complete state goes first, so a window shown again never shows an older conversation.
    this.sendComplete(window);
    window.chain = window.chain.then(() => this.statesSent(window))
      .then(() => this.transport.open(window, title, focus, fromPlugin)).then(() => undefined, () => {
      if (!window.open) return;
      window.open = false;
      this.notify();
    });
  }

  private openRequested() {
    const context = this.context();
    for (const [overlayId, request] of context.runtime.getCanvasOverlayOpenRequests()) {
      if (this.seenOpens.get(overlayId) === request) continue;
      this.seenOpens.set(overlayId, request);
      const entry = context.runtime.listCanvasOverlays().find(item => item.overlay.id === overlayId);
      const window = entry && this.window({ pluginId: entry.pluginId, overlayId });
      if (window) this.open(window, request.focus && !context.canvasTextEditing(), true);
    }
  }

  private close(window: HostWindow, hide: boolean) {
    if (window.timer !== undefined) this.timers.clearTimeout(window.timer);
    window.timer = undefined;
    window.wantsFocus = false;
    window.answeringSync = false;
    if (window.open) { window.open = false; this.notify(); }
    if (hide) window.chain = window.chain.then(() => this.transport.hide(window.label)).then(() => undefined, () => undefined);
    this.context().focusDrawing();
  }

  private nativeClosed(payload: unknown) {
    if (typeof payload !== "string") return;
    const window = [...this.windows.values()].find(item => item.label === payload);
    if (window?.open) this.close(window, false);
  }

  private token(restore: CanvasOverlayDraftRestore) {
    let token = this.restoreTokens.get(restore);
    if (token === undefined) { token = ++this.nextToken; this.restoreTokens.set(restore, token); }
    return token;
  }

  private parts(window: HostWindow): Required<Omit<OverlayChatParts, "rest">> & { rest: OverlayChatRest } {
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
    void this.transport.publish(window.label, OVERLAY_STATE_EVENT, message).catch(() => undefined).then(() => {
      window.sending = false;
      const queued = window.queued;
      window.queued = undefined;
      if (queued === "complete") this.sendComplete(window);
      else if (queued === "changes") this.schedule(window);
      if (!window.sending) for (const resolve of window.drained.splice(0)) resolve();
    });
  }

  /** Resolves once no state message is on its way to `window` and no complete one waits. */
  private statesSent(window: HostWindow): Promise<void> {
    if (!window.sending && window.queued !== "complete") return Promise.resolve();
    return new Promise(resolve => window.drained.push(resolve));
  }

  private sendComplete(window: HostWindow) {
    if (!this.declaration(window)) return;
    if (window.timer !== undefined) this.timers.clearTimeout(window.timer);
    window.timer = undefined;
    if (window.sending) { window.queued = "complete"; return; }
    const parts = this.parts(window);
    const focus = window.wantsFocus;
    // The page asked for everything, so it exists and gets this one: the wish has been carried.
    if (window.answeringSync) { window.answeringSync = false; window.wantsFocus = false; }
    window.sent = { status: parts.status, transcript: parts.transcript, content: parts.content, ...restKey(parts.rest) };
    window.sentAt = this.now();
    const message: OverlayStateMessage = { pluginId: window.pluginId, overlayId: window.overlayId, epoch: this.epoch,
      revision: ++window.revision, complete: true, ...(focus ? { focus: true } : {}), parts };
    this.sendState(window, message);
  }

  private scheduleAll() { for (const window of this.windows.values()) this.schedule(window); }

  private schedule(window: HostWindow) {
    if (!window.open || window.timer !== undefined) return;
    const wait = Math.max(0, window.sentAt + OVERLAY_STATE_INTERVAL_MS - this.now());
    window.timer = this.timers.setTimeout(() => { window.timer = undefined; this.flush(window); }, wait);
  }

  /** Only the parts that changed since the last message; nothing when none did. */
  private flush(window: HostWindow) {
    if (!window.open || !window.sent || !this.declaration(window)) return;
    if (window.sending) { window.queued ??= "changes"; return; }
    const parts = this.parts(window);
    const { rest, icon } = restKey(parts.rest);
    const { icon: _icon, ...overlayWithoutIcon } = parts.rest.overlay;
    const changed: OverlayChatParts = {
      ...(parts.status !== window.sent.status ? { status: parts.status } : {}),
      ...(parts.transcript !== window.sent.transcript ? { transcript: parts.transcript } : {}),
      ...(parts.content !== window.sent.content ? { content: parts.content } : {}),
      // The icon (often a large data URL) only when it changed itself.
      ...(rest !== window.sent.rest || icon !== window.sent.icon
        ? { rest: icon !== window.sent.icon ? parts.rest : { ...parts.rest, overlay: overlayWithoutIcon } } : {})
    };
    if (Object.keys(changed).length === 0) return;
    window.sent = { status: parts.status, transcript: parts.transcript, content: parts.content, rest, icon };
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
    // Only while open: a page loads after its open, and a hidden window is sent everything when it opens again.
    if (!window?.open) return;
    window.answeringSync = true;
    this.sendComplete(window);
  }

  private async receiveAction(payload: unknown) {
    const parsed = parseOverlayActionMessage(payload);
    if (!parsed || !parsed.sourceLabel.startsWith(`${PANEL_LABEL_PREFIX}v1o`)) return;
    const { message, sourceLabel } = parsed;
    // Straight to the window: an answer never waits behind state messages.
    const answer = (result: PluginPanelActionResult) => {
      const reply: OverlayResultMessage = { pluginId: message.pluginId, overlayId: message.overlayId, id: message.id, epoch: this.epoch, result };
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
    try { result = await this.perform(window, message.action); }
    catch { result = { ok: false, message: "The action could not be completed." }; }
    answer(result);
  }

  private async perform(window: HostWindow, action: OverlayAction): Promise<PluginPanelActionResult> {
    const context = this.context();
    switch (action.kind) {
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
}

// ---------------------------------------------------------------------------------------------------
// Tauri transports.

/** Loaded once and shared: answers, states, opens and hides go out concurrently. */
let coreApi: Promise<typeof import("@tauri-apps/api/core")> | undefined;
const invoke = async (command: string, args: Record<string, unknown>) => {
  coreApi ??= import("@tauri-apps/api/core");
  return (await coreApi).invoke(command, args);
};

/** Loaded once and shared by the host's listeners. */
let eventApi: Promise<typeof import("@tauri-apps/api/event")> | undefined;

function listenNative(event: string, handler: (payload: unknown) => void): () => void {
  let stopped = false;
  let stop: (() => void) | undefined;
  eventApi ??= import("@tauri-apps/api/event");
  void eventApi
    .then(({ listen }) => safeTauriListen<unknown>(event, wrapped => listen(event, wrapped), ({ payload }) => { if (!stopped) handler(payload); }).attached)
    .then(unlisten => { if (stopped) unlisten(); else stop = unlisten; })
    .catch(() => undefined);
  return () => { stopped = true; stop?.(); };
}

export function tauriOverlayHostTransport(): OverlayHostTransport {
  return {
    // Rust evaluates it in the target window only: other windows never see a chat's messages.
    publish: async (targetLabel, event, payload) => { await invoke("open_plugin_panel_window", { publication: { targetLabel, event, payload } }); },
    listen: listenNative,
    open: ({ pluginId, overlayId }, title, focus, fromPlugin) => invoke("open_plugin_overlay_window", { pluginId, overlayId, title, focus, fromPlugin }),
    hide: label => invoke("hide_plugin_panel_from_main", { label })
  };
}

export function tauriOverlayChatTransport(target: Window = window): OverlayChatTransport {
  return {
    forward: async (event, payload) => { await invoke("plugin_panel_event_forward", { event, payload }); },
    // A publication arrives as a DOM event dispatched in this window.
    listen: (event, handler) => {
      const listener = (domEvent: Event) => handler((domEvent as CustomEvent<unknown>).detail);
      target.addEventListener(event, listener);
      return () => target.removeEventListener(event, listener);
    }
  };
}

/** Forwards a shortcut, Undo and Redo included, as a panel's shortcut bridge does (`plugin-panel-shortcut`). */
export function forwardOverlayShortcut(commandId: string, event?: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">): Promise<void> {
  return invoke("plugin_panel_event_forward", { event: "chemdraft://plugin-panel-shortcut", payload: { commandId,
    key: event?.key ?? "", metaKey: event?.metaKey ?? false, ctrlKey: event?.ctrlKey ?? false, altKey: event?.altKey ?? false } })
    .then(() => undefined);
}

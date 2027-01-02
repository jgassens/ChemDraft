import type { Model3dSettings, Model3dShow } from "@chemdraft/chem-core";
import { isDesktopRuntime } from "../../window-manager";
import { listenTauriEvent } from "../../window-manager/tauriEvents";
import { pluginPanelWindowLabel, publishPanelWindowEvent, type PluginPanelIdentity } from "../../plugins/panelBridge";
import type { Workshop3dPanelState } from "./useWorkshop3d";

/** A core panel using the existing detached-panel window and authenticated event forwarding. */
export const WORKSHOP3D_PANEL_IDENTITY: PluginPanelIdentity = { pluginId: "core.workshop3d", panelId: "settings" };
const SNAPSHOT_EVENT = "chemdraft://workshop3d-panel-snapshot";
const REQUEST_EVENT = "chemdraft://workshop3d-panel-request";
const ACTION_EVENT = "chemdraft://workshop3d-panel-action";

export type Workshop3dPanelActionInput =
  | { kind: "show"; show: Model3dShow }
  /**
   * A slider's store carries `seq`, rising within one panel window, which the document's next state names as
   * `handled`, and `from`, the stored value the slider started from: the document ignores it while it holds another.
   */
  | { kind: "setting"; key: keyof Model3dSettings; value: Model3dSettings[keyof Model3dSettings]; from?: number; seq?: number }
  /** `from`: the stored value the slider moved from. The document ignores the preview once it stores another. */
  | { kind: "preview"; key: "depthFade" | "perspective"; value: number; from: number }
  | { kind: "size"; size: number }
  | { kind: "renew" }
  | { kind: "drawView" };

/** `opened`: the opening of the state it answers. The document ignores an action of another opening. */
export type Workshop3dPanelAction = Workshop3dPanelActionInput & { tabId: string; moleculeId: string; opened?: number };

export interface Workshop3dPanelRequest {
  /** Highest revision this panel has seen, preserved while its document window reloads. */
  after: number;
}

export interface Workshop3dPanelTargetState extends Workshop3dPanelState {
  tabId: string;
  /** Numbers the panel's openings: a panel opened anew holds nothing a slider left from before. */
  opened?: number;
  /** The highest slider store `seq` of this opening the document has dealt with (stored, refused or ignored). */
  handled?: number;
}

export interface Workshop3dPanelSnapshot {
  revision: number;
  state: Workshop3dPanelTargetState;
}

export interface PanelListener {
  (): void;
  readonly ready: Promise<void>;
}

export async function publishWorkshop3dPanelSnapshot(payload: Workshop3dPanelSnapshot): Promise<void> {
  window.dispatchEvent(new CustomEvent(SNAPSHOT_EVENT, { detail: payload }));
  if (!isDesktopRuntime()) return;
  await publishPanelWindowEvent(pluginPanelWindowLabel(WORKSHOP3D_PANEL_IDENTITY), SNAPSHOT_EVENT, payload);
}

export function listenForWorkshop3dPanelSnapshots(handler: (payload: Workshop3dPanelSnapshot) => void): PanelListener {
  return listen(SNAPSHOT_EVENT, isSnapshot, handler);
}

export async function requestWorkshop3dPanelSnapshot(after = 0): Promise<void> {
  const payload: Workshop3dPanelRequest = { after };
  window.dispatchEvent(new CustomEvent(REQUEST_EVENT, { detail: payload }));
  if (!isDesktopRuntime()) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("plugin_panel_event_forward", { event: REQUEST_EVENT, payload });
}

export function listenForWorkshop3dPanelRequests(handler: (request: Workshop3dPanelRequest) => void): PanelListener {
  return listen(REQUEST_EVENT, (payload): payload is Workshop3dPanelRequest =>
    record(payload) && Number.isInteger(payload.after) && (payload.after as number) >= 0, handler);
}

interface QueuedAction { action: Workshop3dPanelAction; done(error?: unknown): void }
/** One line of sending. A new opening starts another, so a send that never returns holds up nothing after it. */
interface SendLine { queued: QueuedAction[]; sending?: Promise<void> }
let line: SendLine = { queued: [] };

/**
 * Sends one action after another, so that none overtakes an earlier one (a preview its slider's setting, say). A
 * waiting preview that a newer value of the same setting replaces is left out; a failed send does not stop the rest.
 */
export function sendWorkshop3dPanelAction(action: Workshop3dPanelAction): Promise<void> {
  // Browser palettes call their document handler directly, never a page-global action event.
  if (!isDesktopRuntime()) return Promise.resolve();
  const { queued } = line;
  if (action.kind === "preview" || action.kind === "setting") {
    for (let index = queued.length - 1; index >= 0; index -= 1) {
      const waiting = queued[index]!.action;
      if (waiting.kind === "preview" && waiting.key === action.key && waiting.tabId === action.tabId &&
          waiting.moleculeId === action.moleculeId) queued.splice(index, 1)[0]!.done();
    }
  }
  const sent = new Promise<void>((resolve, reject) => {
    queued.push({ action, done: error => error === undefined ? resolve() : reject(error) });
  });
  line.sending ??= sendQueuedActions(line);
  return sent;
}

/** Resolves once every action handed to `sendWorkshop3dPanelAction` so far has been sent or has failed. */
export function workshop3dPanelActionsSent(): Promise<void> {
  return line.sending ?? Promise.resolve();
}

/** The panel was opened anew: waiting actions are dropped, and later ones wait for no send of before. */
export function restartWorkshop3dPanelActions(): void {
  const old = line;
  line = { queued: [] };
  for (const waiting of old.queued.splice(0)) waiting.done();
}

async function sendQueuedActions(own: SendLine): Promise<void> {
  // Runs once `sending` holds this run: a send from inside a listener joins it instead of starting a second one.
  await Promise.resolve();
  try {
    for (let next = own.queued.shift(); next; next = own.queued.shift()) {
      try {
        window.dispatchEvent(new CustomEvent(ACTION_EVENT, { detail: next.action }));
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("plugin_panel_event_forward", { event: ACTION_EVENT, payload: next.action });
        next.done();
      } catch (error) {
        next.done(error ?? new Error("The 3D Workshop action was not sent."));
      }
    }
  } finally {
    own.sending = undefined;
  }
}

export function listenForWorkshop3dPanelActions(
  handler: (action: Workshop3dPanelAction, sourceLabel?: string) => void
): PanelListener {
  return listen(ACTION_EVENT, isAction, (action) => {
    const sourceLabel = (action as Workshop3dPanelAction & { sourceLabel?: unknown }).sourceLabel;
    handler(action, typeof sourceLabel === "string" ? sourceLabel : undefined);
  });
}

function listen<T>(event: string, validate: (payload: unknown) => payload is T, handler: (payload: T) => void): PanelListener {
  let stopped = false;
  let nativeStop: (() => void) | undefined;
  const dom = (event: Event) => {
    const payload = (event as CustomEvent<unknown>).detail;
    if (!stopped && validate(payload)) handler(payload);
  };
  window.addEventListener(event, dom);
  const ready = isDesktopRuntime()
    ? listenTauriEvent<unknown>(event, message => {
      if (!stopped && validate(message.payload)) handler(message.payload);
    }).then(stop => {
      if (stopped) stop();
      else nativeStop = stop;
    })
    : Promise.resolve();
  void ready.catch(() => undefined);
  const stop = () => {
    stopped = true;
    window.removeEventListener(event, dom);
    nativeStop?.();
  };
  return Object.assign(stop, { ready });
}

function isSnapshot(payload: unknown): payload is Workshop3dPanelSnapshot {
  if (!record(payload) || !Number.isInteger(payload.revision) || !record(payload.state)) return false;
  const state = payload.state;
  return typeof state.tabId === "string" && (state.selectedId === undefined || typeof state.selectedId === "string") &&
    record(state.live) && typeof state.live.phase === "string" && isShow(state.live.show) &&
    record(state.settings) && isShow(state.show) && typeof state.modelStatus === "string" &&
    (state.size === undefined || typeof state.size === "number") && typeof state.status === "string" &&
    typeof state.selectToolActive === "boolean" && (state.opened === undefined || Number.isInteger(state.opened)) &&
    (state.handled === undefined || Number.isInteger(state.handled)) &&
    (state.drawViewReason === undefined || typeof state.drawViewReason === "string") &&
    (state.shapeNote === undefined || typeof state.shapeNote === "string");
}

function isAction(payload: unknown): payload is Workshop3dPanelAction {
  if (!record(payload) || typeof payload.tabId !== "string" || typeof payload.moleculeId !== "string" ||
      (payload.opened !== undefined && !Number.isInteger(payload.opened))) return false;
  switch (payload.kind) {
    case "show": return isShow(payload.show);
    case "setting": return isSettingKey(payload.key) && isSettingValue(payload.key, payload.value) &&
      (payload.from === undefined || isSettingValue(payload.key, payload.from)) &&
      (payload.seq === undefined || Number.isInteger(payload.seq) && (payload.seq as number) > 0);
    case "preview": return (payload.key === "depthFade" || payload.key === "perspective") &&
      isSettingValue(payload.key, payload.value) && isSettingValue(payload.key, payload.from);
    case "size": return typeof payload.size === "number" && Number.isFinite(payload.size);
    case "renew": case "drawView": return true;
    default: return false;
  }
}

function isSettingKey(key: unknown): key is keyof Model3dSettings {
  return ["style", "look", "hydrogens", "atomLabels", "depthFade", "perspective", "background", "chargeHalo"].includes(String(key));
}

function isSettingValue(key: keyof Model3dSettings, value: unknown): boolean {
  if (key === "depthFade" || key === "perspective") {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
  }
  const choices: Record<Exclude<keyof Model3dSettings, "depthFade" | "perspective">, readonly unknown[]> = {
    style: ["ball-stick", "stick", "wireframe", "space-filling"], look: ["flat", "glossy"],
    hydrogens: ["all", "polar", "none"], atomLabels: ["none", "heteroatoms", "all"], background: ["none", "card"], chargeHalo: ["on", "off"]
  };
  return choices[key].includes(value);
}

function isShow(value: unknown): value is Model3dShow {
  return value === "2d" || value === "3d" || value === "both";
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

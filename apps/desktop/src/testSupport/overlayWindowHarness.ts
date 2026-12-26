/** Test-only: a plugin runtime, a document-side host and chat clients joined by in-memory transports that
 * stamp labels as Rust does and copy payloads as IPC does. */

import { vi } from "vitest";
import { PluginCanvasOverlayContributionSchema, type PluginCanvasOverlayContribution, type PluginOverlayTranscriptEntry } from "@chemdraft/plugin-api";
import {
  OverlayWindowHost, overlayWindowLabel, type OverlayChatTransport, type OverlayHostContext, type OverlayHostRuntime,
  type OverlayHostTransport, type OverlayIdentity
} from "../plugins/overlayWindowBridge";
import type { CanvasOverlayContentSection, CanvasOverlayDraftRestore } from "../plugins/pluginCanvasOverlayControls";

export function testOverlay(id: string, title = "Assistant"): PluginCanvasOverlayContribution {
  return PluginCanvasOverlayContributionSchema.parse({
    id, title, icon: "data:image/png;base64,AA==", commandId: `plugin.${id.split(".")[1] ?? "a"}.send`, defaultCorner: "bottom-right",
    prompt: { kind: "prompt", id: "message", commandId: `plugin.${id.split(".")[1] ?? "a"}.send`, label: "Message", maxLength: 200 }
  });
}

export function fakeOverlayRuntime(overlays: { pluginId: string; overlay: PluginCanvasOverlayContribution }[]) {
  const statuses = new Map<string, string>();
  const transcripts = new Map<string, readonly PluginOverlayTranscriptEntry[]>();
  const contents = new Map<string, readonly CanvasOverlayContentSection[]>();
  const restores = new Map<string, CanvasOverlayDraftRestore>();
  const opens = new Map<string, { readonly focus: boolean }>();
  const listeners = { status: new Set<() => void>(), transcript: new Set<() => void>(), content: new Set<() => void>(), open: new Set<() => void>() };
  const emit = (kind: keyof typeof listeners) => listeners[kind].forEach(listener => listener());
  const subscribe = (kind: keyof typeof listeners) => (listener: () => void) => {
    listeners[kind].add(listener);
    return () => { listeners[kind].delete(listener); };
  };
  const runtime: OverlayHostRuntime & {
    overlays: typeof overlays;
    setStatus(id: string, text: string): void;
    setTranscript(id: string, entries: PluginOverlayTranscriptEntry[]): void;
    setContent(id: string, sections: CanvasOverlayContentSection[]): void;
    setRestore(id: string, text: string): CanvasOverlayDraftRestore;
    requestOpen(id: string, focus: boolean): void;
  } = {
    overlays,
    listCanvasOverlays: () => overlays,
    getCanvasOverlayStatuses: () => new Map(statuses),
    getCanvasOverlayTranscripts: () => new Map(transcripts),
    getCanvasOverlayContents: () => new Map(contents),
    getCanvasOverlayDraftRestore: id => restores.get(id),
    clearCanvasOverlayDraftRestore: (id, expected) => {
      if (expected && restores.get(id) !== expected) return false;
      if (!restores.delete(id)) return false;
      emit("content");
      return true;
    },
    getCanvasOverlayOpenRequests: () => new Map(opens),
    subscribeCanvasOverlayStatus: subscribe("status"),
    subscribeCanvasOverlayTranscript: subscribe("transcript"),
    subscribeCanvasOverlayContent: subscribe("content"),
    subscribeCanvasOverlayOpen: subscribe("open"),
    setStatus: (id, text) => { statuses.set(id, text); emit("status"); },
    setTranscript: (id, entries) => { transcripts.set(id, Object.freeze([...entries])); emit("transcript"); },
    setContent: (id, sections) => { contents.set(id, Object.freeze([...sections])); emit("content"); },
    setRestore: (id, text) => { const restore = Object.freeze({ text }); restores.set(id, restore); emit("content"); return restore; },
    requestOpen: (id, focus) => { opens.set(id, Object.freeze({ focus })); emit("open"); }
  };
  return runtime;
}

export type Published = { label: string; event: string; payload: Record<string, unknown> };

/** Joins one host and any number of chat windows. */
export function overlayBridgeHarness(overlays: { pluginId: string; overlay: PluginCanvasOverlayContribution }[]) {
  const runtime = fakeOverlayRuntime([...overlays]);
  const hostListeners = new Map<string, Set<(payload: unknown) => void>>();
  const chatListeners = new Map<string, Map<string, Set<(payload: unknown) => void>>>();
  const published: Published[] = [];
  const forwarded: { label: string; event: string; payload: Record<string, unknown> }[] = [];
  const opened: { identity: OverlayIdentity; title: string; focus: boolean; fromPlugin: boolean }[] = [];
  const hidden: string[] = [];
  /** While set, publications are held back (a lost or late message). */
  let drop: ((published: Published) => boolean) | undefined;
  /** While set, a publication waits for the promise it returns before it is delivered (slow IPC). */
  let gate: ((published: Published) => Promise<void> | undefined) | undefined;
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const add = (map: Map<string, Set<(payload: unknown) => void>>, event: string, handler: (payload: unknown) => void) => {
    const set = map.get(event) ?? new Set();
    set.add(handler);
    map.set(event, set);
    return () => { set.delete(handler); };
  };
  const hostTransport: OverlayHostTransport = {
    publish: async (label, event, payload) => {
      const entry = { label, event, payload: copy(payload) as Record<string, unknown> };
      published.push(entry);
      const held = gate?.(entry);
      if (held) await held;
      if (drop?.(entry)) return;
      for (const handler of chatListeners.get(label)?.get(event) ?? []) handler(copy(payload));
    },
    listen: (event, handler) => add(hostListeners, event, handler),
    open: async (identity, title, focus, fromPlugin) => { opened.push({ identity, title, focus, fromPlugin }); },
    hide: async label => { hidden.push(label); }
  };
  const context: OverlayHostContext & { pending: boolean; textEditing: boolean; key: number } = {
    runtime,
    pending: false,
    textEditing: false,
    key: 0,
    describe: () => ({ panelLink: true, panelTitle: "Assistant panel", requestPending: context.pending, stopCommandId: "plugin.a.stop" }),
    documentKey: () => context.key,
    dispatch: vi.fn(async () => ({ ok: true as const })),
    stop: vi.fn(),
    openPanel: vi.fn(),
    initialize: vi.fn(() => undefined),
    finishRestore: vi.fn(),
    focusDrawing: vi.fn(),
    canvasTextEditing: () => context.textEditing
  };
  const host = new OverlayWindowHost(() => context, hostTransport, 1000);
  /** A chat window's transport: what it forwards carries its own label, as Rust stamps it. */
  const chatTransport = (identity: OverlayIdentity, label = overlayWindowLabel(identity)): OverlayChatTransport => {
    const listeners = chatListeners.get(label) ?? new Map<string, Set<(payload: unknown) => void>>();
    chatListeners.set(label, listeners);
    return {
      forward: async (event, payload) => {
        const stamped = { ...(copy(payload) as Record<string, unknown>), sourceLabel: label };
        forwarded.push({ label, event, payload: stamped });
        for (const handler of hostListeners.get(event) ?? []) handler(stamped);
      },
      listen: (event, handler) => add(listeners, event, handler)
    };
  };
  /** Delivers into the host as the native layer would (a native close, a forged message). */
  const toHost = (event: string, payload: unknown) => { for (const handler of hostListeners.get(event) ?? []) handler(payload); };
  return { runtime, host, context, published, forwarded, opened, hidden, chatTransport, toHost,
    setDrop: (next: typeof drop) => { drop = next; }, setGate: (next: typeof gate) => { gate = next; } };
}

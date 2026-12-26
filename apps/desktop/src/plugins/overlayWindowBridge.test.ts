import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import {
  applyOverlayState, OVERLAY_ACTION_EVENT, OVERLAY_GONE, OVERLAY_NO_ANSWER, OVERLAY_RELOADED, OVERLAY_RESULT_EVENT,
  OVERLAY_STATE_EVENT, OVERLAY_SYNC_EVENT, OverlayWindowClient, overlayWindowLabel, parseOverlayActionMessage,
  parseOverlayStateMessage, parseOverlayWindowId, type OverlayChatState, type OverlayStateMessage
} from "./overlayWindowBridge";
import { PLUGIN_PANEL_WINDOW_CLOSED_EVENT } from "./panelBridge";
import type { PluginPanelActionResult } from "./pluginPanelActionTypes";
import { overlayBridgeHarness, testOverlay } from "../testSupport/overlayWindowHarness";

const A = { pluginId: "org.example.a", overlayId: "overlay.a.chat" };
const B = { pluginId: "org.example.b", overlayId: "overlay.b.chat" };
const overlays = [{ pluginId: A.pluginId, overlay: testOverlay(A.overlayId) }, { pluginId: B.pluginId, overlay: testOverlay(B.overlayId, "Helper") }];
const flush = () => vi.advanceTimersByTimeAsync(0);
const states = (published: { event: string; label: string; payload: Record<string, unknown> }[], label: string) =>
  published.filter(entry => entry.event === OVERLAY_STATE_EVENT && entry.label === label).map(entry => entry.payload as unknown as OverlayStateMessage);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function setup() {
  const harness = overlayBridgeHarness(overlays);
  const stopHost = harness.host.start();
  const clientA = new OverlayWindowClient(A, harness.chatTransport(A));
  const clientB = new OverlayWindowClient(B, harness.chatTransport(B));
  const stops = [stopHost, clientA.start(), clientB.start()];
  return { ...harness, clientA, clientB, labelA: overlayWindowLabel(A), labelB: overlayWindowLabel(B), stop: () => stops.forEach(stop => stop()) };
}

describe("labels", () => {
  it("builds the label Rust builds and reads it back", () => {
    // plugin_overlay_window::window_id: lowercase UTF-8 hex of each id.
    expect(overlayWindowLabel({ pluginId: "a", overlayId: "chat" })).toBe("plugin-panel-v1o61x63686174");
    expect(parseOverlayWindowId("v1o61x63686174")).toEqual({ pluginId: "a", overlayId: "chat" });
    expect(parseOverlayWindowId("v1x61x63686174")).toBeUndefined();
    expect(parseOverlayWindowId("v1o6x63686174")).toBeUndefined();
    expect(parseOverlayWindowId(overlayWindowLabel({ pluginId: "é", overlayId: "x" }).slice("plugin-panel-".length)))
      .toEqual({ pluginId: "é", overlayId: "x" });
  });
});

describe("messages are checked on arrival", () => {
  it("refuses malformed state and action messages", () => {
    expect(parseOverlayStateMessage({ ...A, epoch: 1, revision: 1, complete: true, parts: { status: "" } })).toBeUndefined();
    expect(parseOverlayStateMessage({ ...A, epoch: 1, revision: 0, complete: false, parts: {} })).toBeUndefined();
    expect(parseOverlayStateMessage({ ...A, epoch: 1, revision: 2, complete: false, parts: { status: 3 } })).toBeUndefined();
    expect(parseOverlayStateMessage({ ...A, epoch: 1, revision: 2, complete: false, parts: { status: "x" } })).toBeDefined();
    expect(parseOverlayActionMessage({ ...A, id: "1", epoch: 1, action: { kind: "stop" } })).toBeUndefined();
    expect(parseOverlayActionMessage({ ...A, id: "1", epoch: 1, action: { kind: "run" }, sourceLabel: "x" })).toBeUndefined();
    expect(parseOverlayActionMessage({ ...A, id: "1", epoch: 1, sourceLabel: "x",
      action: { kind: "request", request: { sectionId: "s", control: "prompt", commandId: "evil", reportRevision: 2 } } })).toBeUndefined();
    expect(parseOverlayActionMessage({ ...A, id: "1", epoch: 1, sourceLabel: "x",
      action: { kind: "request", request: { sectionId: "s", control: "prompt", text: "hi" } } })?.message.action.kind).toBe("request");
  });
});

describe("ordering and epochs", () => {
  const rest = { overlay: testOverlay(A.overlayId), panelLink: false, requestPending: false, documentKey: 0 };
  const complete = (epoch: number, revision: number, status = ""): OverlayStateMessage =>
    ({ ...A, epoch, revision, complete: true, parts: { status, transcript: [], content: [], rest } });
  const partial = (epoch: number, revision: number, status: string): OverlayStateMessage =>
    ({ ...A, epoch, revision, complete: false, parts: { status } });

  it("applies messages in order, ignores old ones and asks again after a gap or for another epoch's part", () => {
    let state: OverlayChatState | undefined;
    const apply = (message: OverlayStateMessage) => { const next = applyOverlayState(state, message); state = next.state; return next.outcome; };
    expect(apply(partial(5, 1, "early"))).toBe("resync");
    expect(apply(complete(5, 1))).toBe("applied");
    expect(apply(partial(5, 2, "two"))).toBe("applied");
    expect(state?.status).toBe("two");
    expect(apply(partial(5, 2, "again"))).toBe("stale");
    expect(apply(complete(5, 2))).toBe("stale");
    expect(apply(partial(5, 4, "gap"))).toBe("resync");
    expect(state?.status).toBe("two");
    expect(apply(partial(6, 3, "other page"))).toBe("resync");
    // A complete message of a new document page replaces everything, whatever its revision.
    expect(apply(complete(6, 1, "new page"))).toBe("applied");
    expect(state).toMatchObject({ epoch: 6, revision: 1, status: "new page" });
  });

  it("asks for a complete message when it sees a gap, and the answer repairs the chat", async () => {
    const { host, runtime, clientA, forwarded, setDrop, labelA, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(clientA.getState()?.revision).toBe(1);
    setDrop(entry => entry.event === OVERLAY_STATE_EVENT);
    runtime.setStatus(A.overlayId, "lost");
    await vi.advanceTimersByTimeAsync(60);
    setDrop(undefined);
    runtime.setStatus(A.overlayId, "after the loss");
    await vi.advanceTimersByTimeAsync(60);
    const syncs = forwarded.filter(entry => entry.event === OVERLAY_SYNC_EVENT && entry.label === labelA);
    // One on load, one for the gap.
    expect(syncs).toHaveLength(2);
    expect(clientA.getState()).toMatchObject({ revision: 4, status: "after the loss" });
    stop();
  });

  it("ends actions sent to an earlier document page when the new page's state arrives", async () => {
    const { host, clientA, context, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    let release!: () => void;
    context.dispatch = vi.fn(() => new Promise<PluginPanelActionResult>(resolve => { release = () => resolve({ ok: true }); }));
    const answer = clientA.action({ kind: "request", request: { sectionId: "card", control: "button", controlId: "go" } });
    await flush();
    clientA.receive({ ...A, epoch: 2000, revision: 1, complete: true,
      parts: { status: "", transcript: [], content: [], rest: { overlay: testOverlay(A.overlayId), panelLink: false, requestPending: false, documentKey: 0 } } });
    await expect(answer).resolves.toEqual({ ok: false, message: OVERLAY_RELOADED });
    release();
    stop();
  });

  it("refuses an action carrying an earlier epoch, and answers it", async () => {
    const { host, toHost, published, labelA, context, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    toHost(OVERLAY_ACTION_EVENT, { ...A, id: "old", epoch: 1, action: { kind: "request", request: { sectionId: "message", control: "prompt", text: "hi" } }, sourceLabel: labelA });
    await flush();
    expect(context.dispatch).not.toHaveBeenCalled();
    expect(published.find(entry => entry.event === OVERLAY_RESULT_EVENT)?.payload)
      .toMatchObject({ id: "old", result: { ok: false, message: OVERLAY_RELOADED } });
    stop();
  });
});

describe("coalescing", () => {
  it("sends at most one message every 50 ms, a changed status carries no transcript, and nothing while closed", async () => {
    const { host, runtime, published, labelA, stop } = setup();
    runtime.setStatus(A.overlayId, "before open");
    await vi.advanceTimersByTimeAsync(200);
    expect(states(published, labelA)).toHaveLength(0);
    runtime.setTranscript(A.overlayId, [{ role: "user", text: "hello" }]);
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(states(published, labelA)).toHaveLength(1);
    expect(states(published, labelA)[0]).toMatchObject({ complete: true, focus: true, parts: { status: "before open" } });
    for (let index = 0; index < 10; index += 1) runtime.setStatus(A.overlayId, `step ${index}`);
    await vi.advanceTimersByTimeAsync(10);
    expect(states(published, labelA)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(45);
    const [, second] = states(published, labelA);
    expect(second).toMatchObject({ complete: false, revision: 2, parts: { status: "step 9" } });
    expect(Object.keys(second!.parts)).toEqual(["status"]);
    // A render that changes nothing sends nothing.
    host.refresh();
    await vi.advanceTimersByTimeAsync(100);
    expect(states(published, labelA)).toHaveLength(2);
    stop();
  });

  it("sends the rest when only the request state or document key changes", async () => {
    const { host, context, published, labelA, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    context.pending = true;
    host.refresh();
    await vi.advanceTimersByTimeAsync(60);
    const last = states(published, labelA).at(-1)!;
    expect(Object.keys(last.parts)).toEqual(["rest"]);
    expect(last.parts.rest).toMatchObject({ requestPending: true, stopCommandId: "plugin.a.stop" });
    stop();
  });

  it("never gives one plugin's overlay the other's messages", async () => {
    const { host, runtime, clientA, clientB, published, labelA, labelB, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    host.openFromIcon(B.pluginId, B.overlayId);
    await flush();
    runtime.setStatus(A.overlayId, "only A");
    await vi.advanceTimersByTimeAsync(60);
    expect(clientA.getState()?.status).toBe("only A");
    expect(clientB.getState()?.status).toBe("");
    expect(states(published, labelB).every(message => message.pluginId === B.pluginId && message.overlayId === B.overlayId)).toBe(true);
    expect(states(published, labelA).every(message => message.pluginId === A.pluginId)).toBe(true);
    // A message for A delivered into B's window is dropped there.
    clientB.receive(states(published, labelA).at(-1));
    expect(clientB.getState()?.status).toBe("");
    stop();
  });
});

describe("actions", () => {
  it("only the overlay's own window may act for it, and every action is answered", async () => {
    const { host, toHost, published, labelA, labelB, context, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    const request = { kind: "request", request: { sectionId: "message", control: "prompt", text: "hi" } };
    toHost(OVERLAY_ACTION_EVENT, { ...A, id: "x1", epoch: host.epoch, action: request, sourceLabel: labelB });
    toHost(OVERLAY_ACTION_EVENT, { pluginId: "org.gone", overlayId: "overlay.gone", id: "x2", epoch: host.epoch, action: request,
      sourceLabel: overlayWindowLabel({ pluginId: "org.gone", overlayId: "overlay.gone" }) });
    // A panel label is never answered as an overlay.
    toHost(OVERLAY_ACTION_EVENT, { ...A, id: "x3", epoch: host.epoch, action: request, sourceLabel: "plugin-panel-v1x61x62" });
    await flush();
    expect(context.dispatch).not.toHaveBeenCalled();
    const results = published.filter(entry => entry.event === OVERLAY_RESULT_EVENT);
    expect(results.map(entry => [entry.label, entry.payload.id, (entry.payload.result as { message?: string }).message])).toEqual([
      [labelB, "x1", OVERLAY_GONE],
      [overlayWindowLabel({ pluginId: "org.gone", overlayId: "overlay.gone" }), "x2", OVERLAY_GONE]
    ]);
    stop();
  });

  it("answers a button when its command ends, even after 10 s, and answers an error", async () => {
    const { host, clientA, context, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    let release!: () => void;
    context.dispatch = vi.fn(() => new Promise<PluginPanelActionResult>(resolve => { release = () => resolve({ ok: true }); }));
    const button = clientA.action({ kind: "request", request: { sectionId: "card", control: "button", controlId: "go" } });
    let settled = false;
    void button.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(settled).toBe(false);
    release();
    await flush();
    await expect(button).resolves.toEqual({ ok: true });
    context.dispatch = vi.fn(async () => { throw new Error("boom"); });
    const [failed] = await Promise.all([clientA.action({ kind: "request", request: { sectionId: "card", control: "button", controlId: "go" } }), flush()]);
    expect(failed).toEqual({ ok: false, message: "The action could not be completed." });
    stop();
  });

  it("gives up on a Send after 10 s without an answer", async () => {
    const { host, clientA, context, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    context.dispatch = vi.fn(() => new Promise<PluginPanelActionResult>(() => undefined));
    const send = clientA.action({ kind: "request", request: { sectionId: "message", control: "prompt", text: "hi" } });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(send).resolves.toEqual({ ok: false, message: OVERLAY_NO_ANSWER });
    stop();
  });

  it("collapse and a native close close the window and give the keyboard back to the drawing", async () => {
    const { host, clientA, toHost, context, hidden, labelA, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(host.isOpen(A.pluginId, A.overlayId)).toBe(true);
    await Promise.all([clientA.action({ kind: "collapse" }), flush()]);
    expect(host.isOpen(A.pluginId, A.overlayId)).toBe(false);
    expect(hidden).toEqual([labelA]);
    expect(context.focusDrawing).toHaveBeenCalledTimes(1);
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    toHost(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, labelA);
    expect(host.isOpen(A.pluginId, A.overlayId)).toBe(false);
    expect(context.focusDrawing).toHaveBeenCalledTimes(2);
    stop();
  });

  it("opens on the plugin's request, with focus only when no text edit is open, and hides when the overlay goes away", async () => {
    const { host, runtime, context, opened, hidden, labelA, stop } = setup();
    runtime.requestOpen(A.overlayId, true);
    await flush();
    context.textEditing = true;
    runtime.requestOpen(A.overlayId, true);
    await flush();
    expect(opened.map(entry => entry.focus)).toEqual([true, false]);
    runtime.overlays.splice(0, 1);
    host.refresh();
    await flush();
    expect(hidden).toEqual([labelA]);
    expect(host.isOpen(A.pluginId, A.overlayId)).toBe(false);
    stop();
  });

  it("runs the plugin's opener from the icon when the overlay has no content, and reports its failure", async () => {
    const { host, clientA, context, stop } = setup();
    context.initialize = vi.fn(() => Promise.reject(new Error("no")));
    host.openFromIcon(A.pluginId, A.overlayId);
    await vi.advanceTimersByTimeAsync(60);
    expect(context.initialize).toHaveBeenCalledTimes(1);
    expect(clientA.getState()?.rest.initializationError).toMatch(/could not be opened/);
    stop();
  });
});

describe("draft restore", () => {
  it("applies a restore token once; a repeated or old token does nothing", async () => {
    const { host, runtime, clientA, context, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    const restore = runtime.setRestore(A.overlayId, "my question");
    await vi.advanceTimersByTimeAsync(60);
    const offered = clientA.getCanvasOverlayDraftRestore();
    expect(offered).toEqual({ text: "my question" });
    // The same object while it is offered, so the composer takes it once.
    expect(clientA.getCanvasOverlayDraftRestore()).toBe(offered);
    expect(clientA.clearCanvasOverlayDraftRestore(A.overlayId, offered)).toBe(true);
    expect(clientA.getCanvasOverlayDraftRestore()).toBeUndefined();
    clientA.draftRestored(true);
    await vi.advanceTimersByTimeAsync(60);
    expect(runtime.getCanvasOverlayDraftRestore(A.overlayId)).toBeUndefined();
    expect(context.finishRestore).toHaveBeenCalledWith(A.overlayId, true);
    // An old token after a new restore leaves the new one alone.
    const next = runtime.setRestore(A.overlayId, "second");
    expect(next).not.toBe(restore);
    await vi.advanceTimersByTimeAsync(60);
    const token = clientA.getState()?.rest.draftRestore?.token ?? 0;
    await Promise.all([clientA.action({ kind: "draftRestored", token: token - 1, applied: true }), flush()]);
    expect(runtime.getCanvasOverlayDraftRestore(A.overlayId)).toBe(next);
    expect(context.finishRestore).toHaveBeenCalledTimes(1);
    stop();
  });

  it("typing drops an offered restore and tells the document once", async () => {
    const { host, runtime, clientA, forwarded, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    runtime.setRestore(A.overlayId, "my question");
    await vi.advanceTimersByTimeAsync(60);
    expect(clientA.clearCanvasOverlayDraftRestore(A.overlayId)).toBe(true);
    expect(clientA.clearCanvasOverlayDraftRestore(A.overlayId)).toBe(false);
    await flush();
    const drops = forwarded.filter(entry => entry.event === OVERLAY_ACTION_EVENT && (entry.payload.action as { kind: string }).kind === "draftRestored");
    expect(drops).toHaveLength(1);
    expect(drops[0]!.payload.action).toMatchObject({ applied: false });
    expect(runtime.getCanvasOverlayDraftRestore(A.overlayId)).toBeUndefined();
    stop();
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import {
  applyOverlayState, OVERLAY_ACTION_EVENT, OVERLAY_ANSWER_TIMEOUT_MS, OVERLAY_GONE, OVERLAY_NO_ANSWER, OVERLAY_PUBLISH_TIMEOUT_MS, OVERLAY_RELOADED,
  OVERLAY_RESULT_EVENT, OVERLAY_STATE_EVENT, OVERLAY_SYNC_EVENT, OVERLAY_TOO_LATE, OverlayWindowClient, overlayWindowLabel, parseOverlayActionMessage,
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
    expect(parseOverlayActionMessage({ ...A, id: "1", epoch: 1, sentAt: 1, action: { kind: "stop" } })).toBeUndefined();
    expect(parseOverlayActionMessage({ ...A, id: "1", epoch: 1, sentAt: 1, action: { kind: "run" }, sourceLabel: "x" })).toBeUndefined();
    expect(parseOverlayActionMessage({ ...A, id: "1", epoch: 1, sentAt: 1, sourceLabel: "x",
      action: { kind: "request", request: { sectionId: "s", control: "prompt", commandId: "evil", reportRevision: 2 } } })).toBeUndefined();
    // A Send carries when it was made.
    expect(parseOverlayActionMessage({ ...A, id: "1", epoch: 1, sourceLabel: "x",
      action: { kind: "request", request: { sectionId: "s", control: "prompt", text: "hi" } } })).toBeUndefined();
    expect(parseOverlayActionMessage({ ...A, id: "1", epoch: 1, sentAt: 1, sourceLabel: "x",
      action: { kind: "request", request: { sectionId: "s", control: "prompt", text: "hi" } } })?.message.action.kind).toBe("request");
    // A complete message always carries the icon; a partial one may leave an unchanged icon out.
    const { icon: _icon, ...overlay } = testOverlay(A.overlayId);
    const rest = { overlay, panelLink: false, requestPending: false, documentKey: 0 };
    expect(parseOverlayStateMessage({ ...A, epoch: 1, revision: 1, complete: true, parts: { status: "", transcript: [], content: [], rest } })).toBeUndefined();
    expect(parseOverlayStateMessage({ ...A, epoch: 1, revision: 2, complete: false, parts: { rest } })).toBeDefined();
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
    toHost(OVERLAY_ACTION_EVENT, { ...A, id: "old", epoch: 1, sentAt: Date.now(), action: { kind: "request", request: { sectionId: "message", control: "prompt", text: "hi" } }, sourceLabel: labelA });
    await flush();
    expect(context.dispatch).not.toHaveBeenCalled();
    expect(published.find(entry => entry.event === OVERLAY_RESULT_EVENT && entry.payload.id === "old")?.payload)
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
    toHost(OVERLAY_ACTION_EVENT, { ...A, id: "x1", epoch: host.epoch, sentAt: Date.now(), action: request, sourceLabel: labelB });
    toHost(OVERLAY_ACTION_EVENT, { pluginId: "org.gone", overlayId: "overlay.gone", id: "x2", epoch: host.epoch, sentAt: Date.now(), action: request,
      sourceLabel: overlayWindowLabel({ pluginId: "org.gone", overlayId: "overlay.gone" }) });
    // A panel label is never answered as an overlay.
    toHost(OVERLAY_ACTION_EVENT, { ...A, id: "x3", epoch: host.epoch, sentAt: Date.now(), action: request, sourceLabel: "plugin-panel-v1x61x62" });
    await flush();
    expect(context.dispatch).not.toHaveBeenCalled();
    // The chat's own acknowledgement of the keyboard wish is answered too; only the forged ones are looked at here.
    const results = published.filter(entry => entry.event === OVERLAY_RESULT_EVENT && /^x\d$/.test(String(entry.payload.id)));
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
    await expect(send).resolves.toMatchObject({ ok: false, message: OVERLAY_NO_ANSWER });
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
    // Marked as the plugin's own, which Rust lets take the keyboard only from the document or this chat window.
    expect(opened.map(entry => entry.fromPlugin)).toEqual([true, true]);
    context.textEditing = false;
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(opened.at(-1)).toMatchObject({ focus: true, fromPlugin: false });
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

/** As in reality: the window's page starts only after the open was asked for, and its own first message is lost. */
function setupLatePage() {
  const harness = overlayBridgeHarness(overlays);
  const stops = [harness.host.start()];
  const startClient = (now?: () => number) => {
    const client = new OverlayWindowClient(A, harness.chatTransport(A), undefined, undefined, now);
    stops.push(client.start());
    return client;
  };
  return { ...harness, startClient, labelA: overlayWindowLabel(A), stop: () => stops.forEach(stop => stop()) };
}

describe("the keyboard wish of an open", () => {
  it("reaches a page that starts after the open, once, and only through the answer to its request", async () => {
    const { host, published, labelA, startClient, stop } = setupLatePage();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    // Published before the page existed: lost.
    expect(states(published, labelA)).toHaveLength(1);
    const client = startClient();
    await flush();
    const answer = states(published, labelA).at(-1)!;
    expect(answer).toMatchObject({ complete: true, focus: true });
    expect(client.getState()?.focusRevision).toBe(answer.revision);
    // A later request for everything (a gap) no longer moves the keyboard.
    client.sync();
    await flush();
    expect(states(published, labelA).at(-1)).toMatchObject({ complete: true });
    expect(states(published, labelA).at(-1)!.focus).toBeUndefined();
    stop();
  });

  it("survives the plugin's own open without focus right after the icon's", async () => {
    const { host, runtime, published, labelA, startClient, stop } = setupLatePage();
    host.openFromIcon(A.pluginId, A.overlayId);
    // The icon's opener command calls `overlays.open` without focus.
    runtime.requestOpen(A.overlayId, false);
    await flush();
    const client = startClient();
    await flush();
    expect(states(published, labelA).at(-1)).toMatchObject({ complete: true, focus: true });
    expect(client.getState()?.focusRevision).toBeDefined();
    stop();
  });

  it("is dropped when the window closes before its page asked", async () => {
    const { host, runtime, toHost, published, labelA, startClient, stop } = setupLatePage();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    toHost(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, labelA);
    runtime.requestOpen(A.overlayId, false);
    await flush();
    const client = startClient();
    await flush();
    expect(states(published, labelA).at(-1)!.focus).toBeUndefined();
    expect(client.getState()?.focusRevision).toBeUndefined();
    stop();
  });
});

describe("a plugin disabled and enabled again", () => {
  it("goes on with the revisions its hidden page knows, so the page shows the new conversation", async () => {
    const { host, runtime, clientA, published, labelA, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    for (const text of ["one", "two", "three"]) { runtime.setStatus(A.overlayId, text); await vi.advanceTimersByTimeAsync(60); }
    expect(clientA.getState()).toMatchObject({ status: "three", revision: 4 });
    // Disabled: its record goes and its window hides; the page lives on.
    const [entry] = runtime.overlays.splice(0, 1);
    host.refresh();
    await flush();
    // Enabled again, with a new conversation.
    runtime.overlays.unshift(entry!);
    runtime.setStatus(A.overlayId, "");
    runtime.setTranscript(A.overlayId, [{ role: "assistant", text: "A new conversation" }]);
    host.refresh();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(states(published, labelA).at(-1)).toMatchObject({ complete: true, revision: 5 });
    expect(clientA.getState()).toMatchObject({ revision: 5, status: "", transcript: [{ text: "A new conversation" }] });
    stop();
  });
});

describe("a Send the chat gave up on", () => {
  const send = { kind: "request", request: { sectionId: "message", control: "prompt", text: "hi" } } as const;

  it("is refused by the document when it arrives after the chat's limit, with a plain sentence", async () => {
    const { host, context, startClient, stop } = setupLatePage();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    // Made 10 s ago (it waited in the native layer): the chat has already said it failed.
    const client = startClient(() => Date.now() - OVERLAY_ANSWER_TIMEOUT_MS);
    await flush();
    const [result] = await Promise.all([client.action(send), flush()]);
    expect(result).toEqual({ ok: false, message: OVERLAY_TOO_LATE });
    expect(context.dispatch).not.toHaveBeenCalled();
    // A button has no limit.
    await Promise.all([client.action({ kind: "request", request: { sectionId: "card", control: "button", controlId: "go" } }), flush()]);
    expect(context.dispatch).toHaveBeenCalledOnce();
    stop();
  });

  it("hands an answer that still comes, accepted, to the result's `late`", async () => {
    const { host, clientA, context, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    let accept!: () => void;
    context.dispatch = vi.fn(() => new Promise<PluginPanelActionResult>(resolve => { accept = () => resolve({ ok: true }); }));
    const sent = clientA.action(send);
    await vi.advanceTimersByTimeAsync(OVERLAY_ANSWER_TIMEOUT_MS);
    const result = await sent;
    expect(result).toMatchObject({ ok: false, message: OVERLAY_NO_ANSWER });
    const late = (result as { late?: Promise<PluginPanelActionResult> }).late;
    expect(late).toBeDefined();
    accept();
    await flush();
    await expect(late).resolves.toEqual({ ok: true });
    stop();
  });
});

describe("streaming", () => {
  it("never queues a second state behind one not yet through, sends the newest when it is, and answers at once", async () => {
    const { host, runtime, clientA, published, labelA, setGate, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    let release!: () => void;
    setGate(entry => entry.event === OVERLAY_STATE_EVENT ? new Promise<void>(resolve => { release = resolve; }) : undefined);
    runtime.setStatus(A.overlayId, "first");
    await vi.advanceTimersByTimeAsync(60);
    expect(states(published, labelA)).toHaveLength(2);
    for (let index = 0; index < 5; index += 1) {
      runtime.setStatus(A.overlayId, `step ${index}`);
      runtime.setTranscript(A.overlayId, [{ role: "assistant", text: `answer ${index}` }]);
      await vi.advanceTimersByTimeAsync(60);
    }
    // Still only the one on its way.
    expect(states(published, labelA)).toHaveLength(2);
    // An answer does not wait behind it.
    const [answer] = await Promise.all([clientA.action({ kind: "openPanel" }), flush()]);
    expect(answer).toEqual({ ok: true });
    setGate(undefined);
    release();
    await vi.advanceTimersByTimeAsync(60);
    const sent = states(published, labelA);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatchObject({ complete: false, revision: 3, parts: { status: "step 4", transcript: [{ text: "answer 4" }] } });
    expect(clientA.getState()).toMatchObject({ revision: 3, status: "step 4" });
    stop();
  });

  it("an open waits for the state on its way, and the complete state goes before the window is shown", async () => {
    const { host, runtime, published, opened, labelA, setGate, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    let release!: () => void;
    setGate(entry => entry.event === OVERLAY_STATE_EVENT ? new Promise<void>(resolve => { release = resolve; }) : undefined);
    runtime.setStatus(A.overlayId, "slow");
    await vi.advanceTimersByTimeAsync(60);
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(opened).toHaveLength(1);
    setGate(undefined);
    release();
    await flush();
    await flush();
    expect(states(published, labelA).at(-1)).toMatchObject({ complete: true, revision: 3 });
    expect(opened).toHaveLength(2);
    stop();
  });

  it("does not send the plugin's icon again when only something else in the rest changed", async () => {
    const { host, context, clientA, published, labelA, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    context.pending = true;
    host.refresh();
    await vi.advanceTimersByTimeAsync(60);
    const last = states(published, labelA).at(-1)!;
    expect(last.parts.rest).toMatchObject({ requestPending: true });
    expect(last.parts.rest!.overlay.icon).toBeUndefined();
    expect(clientA.getState()?.rest.overlay.icon).toBe(testOverlay(A.overlayId).icon);
    stop();
  });
});

describe("leftovers of the window's third step", () => {
  const last = (published: Parameters<typeof states>[0], label: string) => states(published, label).at(-1)!;

  it("ends the keyboard wish once a living page has it: a later open without focus and a resync move nothing", async () => {
    const { host, runtime, clientA, published, labelA, stop } = setup();
    // The page lives already (a window shown before and hidden), so it never asks for everything again.
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(last(published, labelA)).toMatchObject({ complete: true, focus: true });
    const taken = clientA.getState()!.focusRevision;
    expect(taken).toBeDefined();
    await flush();
    // The plugin's own open without focus, and a resync after a lost message.
    runtime.requestOpen(A.overlayId, false);
    await flush();
    expect(last(published, labelA)).toMatchObject({ complete: true });
    expect(last(published, labelA).focus).toBeUndefined();
    clientA.sync();
    await flush();
    expect(last(published, labelA).focus).toBeUndefined();
    expect(clientA.getState()!.focusRevision).toBe(taken);
    // A new open that asks for the keyboard asks again.
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(last(published, labelA)).toMatchObject({ focus: true });
    stop();
  });

  it("keeps a wish that only an earlier message could have carried", async () => {
    const { host, toHost, published, labelA, startClient, stop } = setupLatePage();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    // An acknowledgement of the first open's message does not end the second open's wish.
    toHost(OVERLAY_ACTION_EVENT, { ...A, id: "ack", epoch: host.epoch, sentAt: Date.now(), action: { kind: "focusTaken", revision: 1 }, sourceLabel: labelA });
    await flush();
    const client = startClient();
    await flush();
    expect(last(published, labelA)).toMatchObject({ complete: true, focus: true });
    expect(client.getState()?.focusRevision).toBeDefined();
    stop();
  });

  it("publishes nothing more for a record removed while a state message was on its way", async () => {
    const { host, runtime, published, opened, labelA, setGate, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    let release!: () => void;
    setGate(entry => entry.event === OVERLAY_STATE_EVENT ? new Promise<void>(resolve => { release = resolve; }) : undefined);
    runtime.setStatus(A.overlayId, "on its way");
    await vi.advanceTimersByTimeAsync(60);
    // An open queues a complete message and its window behind it; then the plugin is disabled.
    host.openFromIcon(A.pluginId, A.overlayId);
    runtime.overlays.splice(0, 1);
    host.refresh();
    setGate(undefined);
    release();
    await vi.advanceTimersByTimeAsync(OVERLAY_PUBLISH_TIMEOUT_MS * 2);
    expect(states(published, labelA)).toHaveLength(2);
    expect(opened).toHaveLength(1);
    stop();
  });

  it("retries a lost first state with the newest complete state before opening", async () => {
    const { host, runtime, clientA, opened, published, labelA, setGate, stop } = setup();
    setGate(() => new Promise<void>(() => undefined));
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(host.isOpen(A.pluginId, A.overlayId)).toBe(false);
    setGate(undefined);
    runtime.setStatus(A.overlayId, "newest");
    await vi.advanceTimersByTimeAsync(OVERLAY_PUBLISH_TIMEOUT_MS);
    expect(last(published, labelA)).toMatchObject({ complete: true, revision: 2, parts: { status: "newest" } });
    expect(clientA.getState()?.status).toBe("newest");
    expect(opened).toHaveLength(1);
    stop();
  });

  it("answers a page that asks for everything while the opening state is on its way", async () => {
    const { host, startClient, opened, published, labelA, setGate, setDrop, stop } = setupLatePage();
    let release!: () => void;
    setDrop(entry => entry.event === OVERLAY_STATE_EVENT && entry.payload.revision === 1);
    setGate(() => new Promise<void>(resolve => { release = resolve; }));
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(opened).toHaveLength(0);
    const client = startClient();
    setGate(undefined);
    release();
    await flush();
    expect(last(published, labelA)).toMatchObject({ complete: true, revision: 2, focus: true });
    expect(client.getState()?.focusRevision).toBe(2);
    expect(opened).toHaveLength(1);
    stop();
  });

  it("takes a state message that never returns as lost after a few seconds, and sends a complete one", async () => {
    const { host, runtime, clientA, published, labelA, setGate, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    setGate(entry => entry.event === OVERLAY_STATE_EVENT ? new Promise<void>(() => undefined) : undefined);
    runtime.setStatus(A.overlayId, "stuck");
    await vi.advanceTimersByTimeAsync(60);
    setGate(undefined);
    runtime.setStatus(A.overlayId, "after");
    await vi.advanceTimersByTimeAsync(60);
    expect(states(published, labelA)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(OVERLAY_PUBLISH_TIMEOUT_MS);
    expect(last(published, labelA)).toMatchObject({ complete: true, revision: 3, parts: { status: "after" } });
    expect(clientA.getState()).toMatchObject({ revision: 3, status: "after" });
    // And the window's updates go on.
    runtime.setStatus(A.overlayId, "flowing");
    await vi.advanceTimersByTimeAsync(60);
    expect(last(published, labelA)).toMatchObject({ complete: false, revision: 4, parts: { status: "flowing" } });
    stop();
  });

  it("does not let an open that never returns hold up the window's later opens", async () => {
    const { host, opened, published, labelA, setOpenGate, stop } = setup();
    setOpenGate(() => new Promise<void>(() => undefined));
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    setOpenGate(undefined);
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(opened).toHaveLength(1);
    const before = states(published, labelA).length;
    await vi.advanceTimersByTimeAsync(OVERLAY_PUBLISH_TIMEOUT_MS);
    expect(opened).toHaveLength(2);
    // What the lost open may have shown gets everything again.
    expect(states(published, labelA).slice(before).some(message => message.complete)).toBe(true);
    stop();
  });

  it("does not let a hide that never returns hold up the window's later opens", async () => {
    const { host, clientA, opened, hidden, labelA, setHideGate, stop } = setup();
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(opened).toHaveLength(1);
    setHideGate(() => new Promise<void>(() => undefined));
    await Promise.all([clientA.action({ kind: "collapse" }), flush()]);
    expect(hidden).toEqual([labelA]);
    setHideGate(undefined);
    host.openFromIcon(A.pluginId, A.overlayId);
    await flush();
    expect(opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(OVERLAY_PUBLISH_TIMEOUT_MS);
    expect(opened).toHaveLength(2);
    expect(host.isOpen(A.pluginId, A.overlayId)).toBe(true);
    stop();
  });
});

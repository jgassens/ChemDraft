import { PluginAskRequestSchema } from "@chemdraft/plugin-api";
import { describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ channels: [] as { onmessage(value: unknown): void }[], invoke: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc.invoke, Channel: class { onmessage = (_value: unknown) => {}; constructor() { ipc.channels.push(this); } } }));

import { PluginAskController } from "../plugins/PluginAskController";
import { presentPluginQuestionsNatively, pluginQuestionSnapshot } from "../plugins/nativePluginQuestions";
import { DialogCoordinator } from "./DialogCoordinator";
import { DIALOG_MAX_BYTES, dialogEnvelope, parseDialogMessage, type DialogMessage, type PluginQuestionSnapshot } from "./dialogProtocol";
import { subscribeDialogHost, type DialogTransport } from "./dialogTransport";

const question = (overrides: Partial<PluginQuestionSnapshot> = {}): PluginQuestionSnapshot => ({
  title: "Replace spectrum?", message: "The panel already shows a spectrum.\n\n- Replace drops it\n- Keep leaves it",
  buttons: [{ id: "replace", label: "Replace", primary: true }, { id: "keep", label: "Keep" }],
  dismissible: true, pluginName: "NMR Game", pluginId: "org.chemdraft.nmr-game", ...overrides
});
const envelope = { protocolVersion: 1, ownerWindowId: "main", documentTabId: "tab-1", dialogKind: "pluginQuestion",
  sessionId: "session-1", requestId: "request-1", snapshotRevision: 1 } as const;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

describe("pluginQuestion dialog contract", () => {
  it("accepts a valid snapshot and rejects out-of-range or unknown fields", () => {
    const good = { ...envelope, type: "snapshot", data: question() };
    expect(parseDialogMessage(good)).toEqual(good);
    for (const data of [
      { ...question(), extra: 1 }, question({ title: "" }), question({ title: "t".repeat(121) }), question({ title: "a\nb" }),
      question({ message: "" }), question({ message: "m".repeat(4001) }), question({ message: "bell\u0007" }),
      question({ buttons: [] }), question({ buttons: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }, { id: "d", label: "D" }] }),
      question({ buttons: [{ id: "a", label: "A" }, { id: "a", label: "B" }] }),
      question({ buttons: [{ id: "a", label: "A", primary: true }, { id: "b", label: "B", primary: true }] }),
      question({ buttons: [{ id: "Bad", label: "A" }] }), question({ buttons: [{ id: "a", label: "" }] }),
      { ...question(), buttons: [{ id: "a", label: "A", primary: null }] }, { ...question(), dismissible: undefined },
      question({ pluginName: "" })
    ]) expect(parseDialogMessage({ ...good, data })).toBeUndefined();
  });

  it("accepts only choose with a well-formed button id and cancel as actions", () => {
    const action = (data: unknown) => parseDialogMessage({ ...envelope, type: "action", data });
    expect(action({ action: "choose", buttonId: "replace" })).toBeDefined();
    expect(action({ action: "cancel" })).toBeDefined();
    for (const data of [{ action: "choose" }, { action: "choose", buttonId: "" }, { action: "choose", buttonId: "UP" },
      { action: "choose", buttonId: "a", extra: 1 }, { action: "submit", value: "x" }, { action: "cancel", buttonId: "a" }])
      expect(action(data)).toBeUndefined();
    expect(parseDialogMessage({ ...envelope, type: "result", data: { status: "accepted" } })).toBeUndefined();
  });

  it("fits the largest request the plugin API accepts inside the 16 KiB native input limit", () => {
    const request = PluginAskRequestSchema.parse({
      title: "題".repeat(120), message: "語".repeat(4000),
      buttons: [0, 1, 2].map(index => ({ id: `${index}`.padEnd(40, "x"), label: "釦".repeat(60) }))
    });
    const data = pluginQuestionSnapshot({ id: 1, pluginId: "p".repeat(256), pluginName: "名".repeat(128), request });
    const message = { ...envelope, documentTabId: "x".repeat(128), sessionId: "x".repeat(128), requestId: "x".repeat(128),
      snapshotRevision: Number.MAX_SAFE_INTEGER, type: "snapshot", data };
    expect(bytes(message)).toBeLessThanOrEqual(DIALOG_MAX_BYTES);
    expect(parseDialogMessage(message)).toEqual(message);
  });

  it("reassembles a chunked question snapshot in the dialog window", async () => {
    const handler = vi.fn(), stop = await subscribeDialogHost("host", handler);
    const channel = ipc.channels.at(-1)!;
    const message = { ...envelope, type: "snapshot", data: question({ message: "語".repeat(4000) }) };
    const text = JSON.stringify({ senderWindowId: "main", windowLabel: "dialog-main-pluginQuestion-1", message });
    const parts = text.match(/.{1,2000}/gu)!;
    expect(parts.length).toBeGreaterThan(1);
    parts.forEach((part, index) => channel.onmessage({ previewChunk: { requestId: "request-1", index, total: parts.length, text: part } }));
    expect(handler).toHaveBeenCalledExactlyOnceWith(message);
    stop();
  });
});

function host() {
  let opened = 0;
  const transport: DialogTransport = {
    subscribe: vi.fn(async () => vi.fn()),
    open: vi.fn(async () => ({ hostId: `host-${++opened}`, windowLabel: `dialog-main-pluginQuestion-${opened}` })),
    publish: vi.fn(async () => {}),
    close: vi.fn(async () => {})
  };
  const owner = { applyPageSize: vi.fn(), onError: vi.fn(), onSettled: vi.fn(), onPluginQuestionClosed: vi.fn() };
  const coordinator = new DialogCoordinator(transport, owner, { readyTimeoutMs: 1000 });
  const snapshotAt = (index: number) => vi.mocked(transport.open).mock.calls[index]![0] as Extract<DialogMessage, { type: "snapshot" }>;
  const deliver = (index: number, type: DialogMessage["type"], data: unknown, sender = `dialog-main-pluginQuestion-${index + 1}`) =>
    coordinator.receive({ message: { ...dialogEnvelope(snapshotAt(index)), requestId: crypto.randomUUID(), type, data } as DialogMessage,
      senderWindowId: sender, windowLabel: `dialog-main-pluginQuestion-${index + 1}` });
  return { transport, owner, coordinator, snapshotAt, deliver };
}

describe("DialogCoordinator.askPluginQuestion", () => {
  it("opens a native pluginQuestion session and resolves a button choice once", async () => {
    const h = host();
    const answer = h.coordinator.askPluginQuestion("tab-1", question());
    await vi.waitFor(() => expect(h.transport.open).toHaveBeenCalledOnce());
    expect(h.snapshotAt(0)).toMatchObject({ dialogKind: "pluginQuestion", documentTabId: "tab-1", type: "snapshot", data: question() });
    await h.deliver(0, "ready", {});
    await h.deliver(0, "action", { action: "choose", buttonId: "unknown" });
    await h.deliver(0, "action", { action: "choose", buttonId: "keep" }, "dialog-main-pageSize-1");
    expect(h.transport.close).not.toHaveBeenCalled();
    await h.deliver(0, "action", { action: "choose", buttonId: "keep" });
    await h.deliver(0, "action", { action: "choose", buttonId: "replace" });
    await expect(answer).resolves.toEqual({ status: "chosen", buttonId: "keep" });
    expect(h.transport.close).toHaveBeenCalledExactlyOnceWith("host-1", "apply");
    expect(h.owner.onPluginQuestionClosed).toHaveBeenCalledExactlyOnceWith("tab-1");
    await h.coordinator.dispose();
  });

  it("opens a question whose manifest id and name exceed the native limits, clipped at a code point, and resolves by button", async () => {
    const h = host();
    const request = PluginAskRequestSchema.parse({ title: "Replace?", message: "Sure?", buttons: [{ id: "yes", label: "Yes" }] });
    const pluginId = `org.${"x".repeat(296)}`, pluginName = "😀".repeat(100);
    const answer = h.coordinator.askPluginQuestion("tab-1", pluginQuestionSnapshot({ id: 7, pluginId, pluginName, request }));
    await vi.waitFor(() => expect(h.transport.open).toHaveBeenCalledOnce());
    const sent = h.snapshotAt(0) as { data: PluginQuestionSnapshot };
    expect(sent.data.pluginId).toBe(pluginId.slice(0, 256));
    expect(sent.data.pluginName).toBe("😀".repeat(64));
    expect(parseDialogMessage(sent)).toEqual(sent);
    await h.deliver(0, "ready", {});
    await h.deliver(0, "action", { action: "choose", buttonId: "yes" });
    await expect(answer).resolves.toEqual({ status: "chosen", buttonId: "yes" });
    await h.coordinator.dispose();
  });

  it("opens a text prompt with the same over-long plugin identity", async () => {
    const h = host();
    const answer = h.coordinator.promptPluginText("tab-1", { title: "T", label: "L", placeholder: "", initialValue: "", submitLabel: "OK",
      maxLength: 10, pluginName: "n".repeat(200), pluginId: "i".repeat(300) });
    await vi.waitFor(() => expect(h.transport.open).toHaveBeenCalledOnce());
    const sent = h.snapshotAt(0) as { dialogKind: string; data: { pluginName: string; pluginId: string } };
    expect(sent.dialogKind).toBe("pluginTextPrompt");
    expect(parseDialogMessage(sent)).toEqual(sent);
    expect(sent.data.pluginName.length).toBeLessThanOrEqual(128);
    expect(sent.data.pluginId.length).toBeLessThanOrEqual(256);
    await h.deliver(0, "ready", {});
    await h.deliver(0, "closed", { reason: "close" }, "main");
    await expect(answer).resolves.toEqual({ status: "cancelled" });
    await h.coordinator.dispose();
  });

  it("dismisses on cancel or title-bar close only while dismissible", async () => {
    for (const close of [
      (h: ReturnType<typeof host>) => h.deliver(0, "action", { action: "cancel" }),
      (h: ReturnType<typeof host>) => h.deliver(0, "closed", { reason: "close" }, "main")
    ]) {
      const h = host();
      const answer = h.coordinator.askPluginQuestion("tab-1", question());
      await vi.waitFor(() => expect(h.transport.open).toHaveBeenCalledOnce());
      await h.deliver(0, "ready", {});
      await close(h);
      await expect(answer).resolves.toEqual({ status: "dismissed" });
      await h.coordinator.dispose();
    }
    const h = host();
    let settled = false;
    const answer = h.coordinator.askPluginQuestion("tab-1", question({ dismissible: false }));
    void answer.then(() => { settled = true; });
    await vi.waitFor(() => expect(h.transport.open).toHaveBeenCalledOnce());
    await h.deliver(0, "ready", {});
    await h.deliver(0, "action", { action: "cancel" });
    await Promise.resolve();
    expect(settled).toBe(false);
    await h.deliver(0, "action", { action: "choose", buttonId: "replace" });
    await expect(answer).resolves.toEqual({ status: "chosen", buttonId: "replace" });
    await h.coordinator.dispose();
  });

  it("closes the window when the request aborts, even a question that is not dismissible", async () => {
    const h = host();
    const abort = new AbortController();
    const answer = h.coordinator.askPluginQuestion("tab-1", question({ dismissible: false }), abort.signal);
    await vi.waitFor(() => expect(h.transport.open).toHaveBeenCalledOnce());
    await h.deliver(0, "ready", {});
    abort.abort();
    await expect(answer).resolves.toEqual({ status: "dismissed" });
    expect(h.transport.close).toHaveBeenCalledExactlyOnceWith("host-1", "cancel");
    await h.coordinator.dispose();
  });
});

describe("presentPluginQuestionsNatively", () => {
  const request = PluginAskRequestSchema.parse({ title: "Replace?", message: "Replace it?",
    buttons: [{ id: "yes", label: "Yes", primary: true }, { id: "no", label: "No" }] });
  const plugin = { id: "org.test.ask", name: "Ask" };

  it("asks through the document window's native dialog host, one question at a time, and resolves the plugin's request", async () => {
    const h = host();
    const controller = new PluginAskController();
    const stop = presentPluginQuestionsNatively(controller, {
      coordinator: () => h.coordinator, documentTab: () => ({ id: "tab-1" }), onError: vi.fn()
    });
    const first = controller.ask(plugin, request, new AbortController().signal, "doc-1");
    const second = controller.ask({ id: "org.test.other", name: "Other" }, request, new AbortController().signal, "doc-1");
    await vi.waitFor(() => expect(h.transport.open).toHaveBeenCalledOnce());
    expect(h.snapshotAt(0).data).toEqual({ title: "Replace?", message: "Replace it?", buttons: request.buttons,
      dismissible: true, pluginName: "Ask", pluginId: "org.test.ask" });
    await h.deliver(0, "ready", {});
    await h.deliver(0, "action", { action: "choose", buttonId: "no" });
    await expect(first).resolves.toEqual({ status: "chosen", buttonId: "no" });
    // The queued question opens next, in its own window.
    await vi.waitFor(() => expect(h.transport.open).toHaveBeenCalledTimes(2));
    expect(h.snapshotAt(1).data).toMatchObject({ pluginId: "org.test.other" });
    await h.deliver(1, "ready", {});
    await h.deliver(1, "closed", { reason: "close" }, "main");
    await expect(second).resolves.toEqual({ status: "dismissed" });
    stop();
    await h.coordinator.dispose();
  });

  it("closes the native window when the command is cancelled and resolves dismissed", async () => {
    const h = host();
    const controller = new PluginAskController();
    const stop = presentPluginQuestionsNatively(controller, {
      coordinator: () => h.coordinator, documentTab: () => ({ id: "tab-1" }), onError: vi.fn()
    });
    const abort = new AbortController();
    const answer = controller.ask(plugin, { ...request, dismissible: false }, abort.signal);
    await vi.waitFor(() => expect(h.transport.open).toHaveBeenCalledOnce());
    await h.deliver(0, "ready", {});
    abort.abort();
    await expect(answer).resolves.toEqual({ status: "dismissed" });
    await vi.waitFor(() => expect(h.transport.close).toHaveBeenCalledExactlyOnceWith("host-1", "cancel"));
    expect(controller.getOpenQuestion()).toBeUndefined();
    stop();
    await h.coordinator.dispose();
  });

  it("dismisses a question whose tab is gone and reports a missing dialog host", async () => {
    const controller = new PluginAskController();
    const onError = vi.fn();
    const stop = presentPluginQuestionsNatively(controller, { coordinator: () => undefined, documentTab: () => ({ id: "tab-1" }), onError });
    await expect(controller.ask(plugin, { ...request, dismissible: false }, new AbortController().signal)).resolves.toEqual({ status: "dismissed" });
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/dialog host is unavailable/));
    stop();
    const gone = presentPluginQuestionsNatively(controller, { coordinator: () => undefined, documentTab: () => undefined, onError });
    await expect(controller.ask(plugin, request, new AbortController().signal, "closed-doc")).resolves.toEqual({ status: "dismissed" });
    gone();
  });
});

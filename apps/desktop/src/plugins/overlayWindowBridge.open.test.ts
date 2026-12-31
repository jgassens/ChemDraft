import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_RESTORE_TIMEOUT_MS, OverlayWindowHost, overlayWindowLabel, tauriOverlayHostTransport,
  type OverlayStateMessage } from "./overlayWindowBridge";
import { PLUGIN_PANEL_WINDOW_CLOSED_EVENT } from "./panelBridge";
import { overlayBridgeHarness, testOverlay } from "../testSupport/overlayWindowHarness";
import { registerTransformEntryEnder } from "../transformEntryHold";

const calls: string[] = [];
const invokeMock = vi.hoisted(() => vi.fn());
// What the hold reports as "windows still coming back"; undefined falls through to the real function.
const settledMock = vi.hoisted(() => ({ next: undefined as Promise<void> | undefined }));

vi.mock("@tauri-apps/api/core", async importOriginal => ({ ...(await importOriginal<typeof import("@tauri-apps/api/core")>()), invoke: invokeMock }));
vi.mock("../transformEntryHold", async importOriginal => {
  const actual = await importOriginal<typeof import("../transformEntryHold")>();
  return {
    ...actual,
    endTransformEntriesBeforeWindowOpens: () => {
      const real = actual.endTransformEntriesBeforeWindowOpens();
      return settledMock.next ?? real;
    }
  };
});

const identity = { pluginId: "org.example.a", overlayId: "overlay.a.chat" };
const flush = () => vi.advanceTimersByTimeAsync(0);
const openChat = () => tauriOverlayHostTransport().open(identity, "Assistant", true, false);

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  settledMock.next = undefined;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) => { calls.push(`invoke ${command}`); });
});
afterEach(() => { settledMock.next = undefined; vi.useRealTimers(); });

describe("the chat window's open and an open number box", () => {
  it("ends the open box before the native open is sent", async () => {
    const stop = registerTransformEntryEnder(() => { calls.push("end box"); });
    try {
      await openChat();
    } finally {
      stop();
    }
    expect(calls).toEqual(["end box", "invoke open_plugin_overlay_window"]);
    expect(invokeMock).toHaveBeenCalledWith("open_plugin_overlay_window", { ...identity, title: "Assistant", focus: true, fromPlugin: false });
  });

  it("waits for the windows the box hid to come back before the native open is sent", async () => {
    let back!: () => void;
    settledMock.next = new Promise<void>(resolve => { back = resolve; });
    const opening = openChat();
    await flush();
    expect(invokeMock).not.toHaveBeenCalled();
    back();
    await opening;
    expect(calls).toEqual(["invoke open_plugin_overlay_window"]);
  });

  it("sends the native open as before when no box is open", async () => {
    const opening = openChat();
    await opening;
    expect(calls).toEqual(["invoke open_plugin_overlay_window"]);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});

function heldChat(publication?: Promise<void>) {
  const { pluginId, overlayId } = identity;
  const { context, runtime } = overlayBridgeHarness([{ pluginId, overlay: testOverlay(overlayId) }]);
  const events = new Map<string, (payload: unknown) => void>();
  const states: OverlayStateMessage[] = [];
  const host = new OverlayWindowHost(() => context, {
    ...tauriOverlayHostTransport(),
    onEvent: (event, handler) => { events.set(event, handler); return () => events.delete(event); },
    listenPage: () => () => undefined,
    publish: async (_label, _event, payload) => { states.push(payload as OverlayStateMessage); return publication; }
  });
  const stop = host.start();
  let back!: () => void;
  settledMock.next = new Promise<void>(resolve => { back = resolve; });
  return { host, context, runtime, states, stop, back,
    click: () => host.openFromIcon(pluginId, overlayId),
    menu: () => runtime.requestOpen(overlayId, true),
    close: () => events.get(PLUGIN_PANEL_WINDOW_CLOSED_EVENT)!(overlayWindowLabel(identity)),
    isOpen: () => host.isOpen(pluginId, overlayId),
    opens: () => invokeMock.mock.calls.filter(([command]) => command === "open_plugin_overlay_window").map(([, args]) => args) };
}

describe("a chat waiting for hidden windows", () => {
  it.each(["disable", "close"])("cancels the open on %s", async action => {
    const chat = heldChat();
    chat.click();
    await flush();
    if (action === "disable") {
      chat.runtime.overlays.length = 0;
      chat.host.refresh();
    } else chat.close();
    chat.back();
    await flush();
    expect(chat.opens()).toEqual([]);
    expect(chat.isOpen()).toBe(false);
    chat.stop();
  });

  it("sends only the newer open", async () => {
    const chat = heldChat();
    chat.menu();
    await flush();
    chat.click();
    chat.back();
    await flush();
    expect(chat.opens()).toEqual([expect.objectContaining({ focus: true, fromPlugin: false })]);
    chat.stop();
  });

  it.each(["menu", "click"] as const)("keeps typing on the page when editing starts after a %s", async source => {
    const chat = heldChat();
    chat[source]();
    await flush();
    chat.context.textEditing = true;
    chat.back();
    await flush();
    expect(chat.opens()).toEqual([expect.objectContaining({ focus: false, fromPlugin: source === "menu" })]);
    expect(chat.states.map(state => state.focus)).toEqual([undefined]);
    chat.stop();
  });

  it("gives the menu open focus when editing ended during the wait", async () => {
    const chat = heldChat();
    chat.context.textEditing = true;
    chat.menu();
    await flush();
    chat.context.textEditing = false;
    chat.back();
    await flush();
    expect(chat.opens()).toEqual([expect.objectContaining({ focus: true, fromPlugin: true })]);
    expect(chat.states[0]?.focus).toBe(true);
    chat.stop();
  });

  it("keeps the click's focus when the plugin's opener follows it without asking for focus", async () => {
    const chat = heldChat();
    chat.click();
    await flush();
    chat.runtime.requestOpen(identity.overlayId, false);
    chat.back();
    await flush();
    expect(chat.opens()).toEqual([expect.objectContaining({ focus: true, fromPlugin: false })]);
    expect(chat.states[0]?.focus).toBe(true);
    chat.stop();
  });

  it.each(["restore", "timeout"])("ends a box begun during publication and waits for %s", async outcome => {
    let sent!: () => void;
    const chat = heldChat(new Promise<void>(resolve => { sent = resolve; }));
    chat.click();
    await vi.advanceTimersByTimeAsync(OVERLAY_RESTORE_TIMEOUT_MS - 1);
    chat.back();
    await flush();
    expect(chat.states).toHaveLength(1);
    let restored!: () => void;
    settledMock.next = new Promise<void>(resolve => { restored = resolve; });
    const stop = registerTransformEntryEnder(() => { calls.push("end box"); });
    try {
      sent();
      await flush();
      expect(calls).toEqual(["end box"]);
      if (outcome === "restore") {
        restored();
        await flush();
      } else await vi.advanceTimersByTimeAsync(1);
      expect(chat.opens()).toHaveLength(1);
    } finally {
      stop();
      chat.stop();
    }
  });

  it("reports the chat open only once the native open has been sent", async () => {
    const chat = heldChat();
    chat.click();
    await flush();
    expect(chat.opens()).toEqual([]);
    expect(chat.isOpen()).toBe(false);
    chat.back();
    await flush();
    expect(chat.opens()).toHaveLength(1);
    expect(chat.isOpen()).toBe(true);
    chat.stop();
  });

  it("opens once at the limit, lets the next open through and ignores a late restore", async () => {
    const chat = heldChat();
    chat.menu();
    await vi.advanceTimersByTimeAsync(OVERLAY_RESTORE_TIMEOUT_MS);
    expect(chat.opens()).toHaveLength(1);
    expect(chat.isOpen()).toBe(true);
    chat.click();
    await flush();
    expect(chat.opens()).toHaveLength(2);
    chat.back();
    await flush();
    expect(chat.opens()).toHaveLength(2);
    chat.stop();
  });
});

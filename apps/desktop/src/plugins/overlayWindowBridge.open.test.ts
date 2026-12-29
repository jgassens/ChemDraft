import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tauriOverlayHostTransport } from "./overlayWindowBridge";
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
const idle = () => new Promise<void>(resolve => setTimeout(resolve, 10));
const openChat = () => tauriOverlayHostTransport().open(identity, "Assistant", true, false);

beforeAll(async () => {
  // Load the native API once, so the waits below are microtasks and "not yet" is a real check.
  invokeMock.mockResolvedValue(undefined);
  await openChat();
});
beforeEach(() => {
  calls.length = 0;
  settledMock.next = undefined;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) => { calls.push(`invoke ${command}`); });
});
afterEach(() => { settledMock.next = undefined; });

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
    await idle();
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

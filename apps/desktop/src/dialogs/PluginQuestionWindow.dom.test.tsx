// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DialogMessage, PluginQuestionSnapshot } from "./dialogProtocol";
import { MemoryStorage } from "../testSupport/memoryStorage";

vi.mock("../window-manager", async original => ({ ...await original<typeof import("../window-manager")>(), isDesktopRuntime: () => true }));
const host = vi.hoisted(() => ({ receive: undefined as ((message: DialogMessage) => void) | undefined, send: vi.fn(), stop: vi.fn() }));
vi.mock("./dialogTransport", () => ({ subscribeDialogHost: async (_id: string, receive: typeof host.receive) => { host.receive = receive; return host.stop; }, sendDialogMessage: host.send }));
import { DialogWindow } from "./DialogWindow";

const data = (overrides: Partial<PluginQuestionSnapshot> = {}): PluginQuestionSnapshot => ({
  title: "Replace spectrum?", message: "<b>Plain</b> text\n\n- one\n- two",
  buttons: [{ id: "keep", label: "Keep" }, { id: "replace", label: "Replace", primary: true }],
  dismissible: true, pluginName: "NMR Game", pluginId: "org.test.nmr", ...overrides
});
const snapshot = (overrides: Partial<PluginQuestionSnapshot> = {}): Extract<DialogMessage, { type: "snapshot" }> => ({
  protocolVersion: 1, ownerWindowId: "main", documentTabId: "tab", dialogKind: "pluginQuestion", sessionId: "session",
  requestId: "request", snapshotRevision: 1, type: "snapshot", data: data(overrides)
});
let root: Root; let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  vi.clearAllMocks(); host.send.mockResolvedValue(undefined);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

async function open(overrides: Partial<PluginQuestionSnapshot> = {}) {
  await act(async () => root.render(createElement(DialogWindow, { hostId: "opaque" })));
  await act(async () => { host.receive!(snapshot(overrides)); await import("./PluginQuestionForm"); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}
const actions = () => host.send.mock.calls.map(call => call[1] as DialogMessage).filter(message => message.type === "action").map(message => message.data);
const key = (type: "keydown" | "keyup", init: KeyboardEventInit) =>
  act(() => { window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })); });

it("renders the question as text in the native dialog window and sends the chosen button once", async () => {
  await open();
  const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.classList.contains("plugin-question-form")).toBe(true);
  expect(dialog.querySelector("b")).toBeNull();
  expect(dialog.querySelector(".plugin-question-message p")!.textContent).toBe("<b>Plain</b> text");
  expect(Array.from(dialog.querySelectorAll("li"), li => li.textContent)).toEqual(["one", "two"]);
  const replace = Array.from(dialog.querySelectorAll("button")).find(button => button.textContent === "Replace")!;
  expect(document.activeElement).toBe(replace);
  await act(async () => { replace.click(); replace.click(); });
  expect(actions()).toEqual([{ action: "choose", buttonId: "replace" }]);
});

it("sends a dismissal for Escape only while the question is dismissible", async () => {
  await open({ dismissible: false });
  key("keydown", { key: "Escape" }); key("keyup", { key: "Escape" });
  key("keydown", { key: ".", metaKey: true });
  expect(actions()).toEqual([]);
  act(() => root.unmount());
  root = createRoot(container);
  host.send.mockClear();
  await open();
  key("keydown", { key: "Escape" }); key("keyup", { key: "Escape" });
  expect(actions()).toEqual([{ action: "cancel" }]);
});

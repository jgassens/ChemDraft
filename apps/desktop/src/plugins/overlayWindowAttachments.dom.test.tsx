// @vitest-environment jsdom
/** A plugin's chat window with files: the document window keeps them (a real `OverlayAttachments`), the chat shows
 * their snapshot and asks for every change, joined by the harness's transports. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantFileKind, type AssistantFile } from "../assistantFiles/assistantFileTypes";
import { PASTE_READ_TOO_SLOW, type NativeAttachmentPaste } from "../assistantFiles/attachmentPaste";
import type { AttachmentSource } from "../assistantFiles/attachmentSources";
import { OverlayAttachments, PASTE_WAIT, type PrepareAttachment } from "../assistantFiles/overlayAttachments";
import { overlayWindowTakesFiles } from "../imageDrop/windowDropOptions";
import { deferred } from "../testSupport/deferred";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { overlayBridgeHarness, testOverlay, type Published } from "../testSupport/overlayWindowHarness";
import {
  OVERLAY_ACTION_EVENT, OVERLAY_ANSWER_TIMEOUT_MS, OVERLAY_FILE_DRAG_EVENT, OVERLAY_FILE_DROP_EVENT, OVERLAY_PASTE_CLOSED,
  OVERLAY_RESULT_EVENT, OVERLAY_STATE_EVENT, overlayWindowId, overlayWindowLabel, type OverlayStateMessage
} from "./overlayWindowBridge";
import { PLUGIN_PANEL_WINDOW_CLOSED_EVENT } from "./panelBridge";
import { isChatControlChord, overlayControlCommand, PluginOverlayWindow } from "./PluginOverlayWindow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = { pluginId: "org.example.a", overlayId: "overlay.a.chat" };
const B = { pluginId: "org.example.b", overlayId: "overlay.b.chat" };
const LABEL_A = overlayWindowLabel(A);
/** What a prepared picture holds: the bytes never cross, nor the folder it came from. */
const BYTES = "U0VDUkVUQllURVM=";
const FOLDER = "/Users/me/secret";

let root: Root | undefined;
let container: HTMLDivElement;
let execCommand: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("sessionStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  execCommand = vi.fn(() => true);
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  Reflect.deleteProperty(document, "execCommand");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const wait = (ms = 70) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

const picture = (name: string): AssistantFile => ({ name, kind: assistantFileKind(name)!, byteSize: 11,
  payload: { kind: "image", mediaType: "image/png", data: BYTES }, thumbnail: "data:image/png;base64,AAAA" });
const ready: PrepareAttachment = async ({ name }) => ({ ok: true, file: picture(name) });
const source = (path: string): AttachmentSource => ({ name: path.split("/").pop()!, size: async () => 11, read: async () => new Uint8Array(11) });

function setup(prepare: PrepareAttachment = ready) {
  const harness = overlayBridgeHarness([{ pluginId: A.pluginId, overlay: testOverlay(A.overlayId) },
    { pluginId: B.pluginId, overlay: testOverlay(B.overlayId, "Helper") }]);
  const store = new OverlayAttachments({ kinds: ["image", "pdf", "text"], prepare });
  // Only A takes files.
  harness.context.attachments = vi.fn((pluginId: string, overlayId: string) =>
    pluginId === A.pluginId && overlayId === A.overlayId ? store : undefined);
  harness.context.droppedAttachments = vi.fn((paths: readonly string[]) => paths.map(source));
  const stopHost = harness.host.start();
  const hideWindow = vi.fn(async () => undefined);
  const render = async () => {
    root = createRoot(container);
    await act(async () => root!.render(<PluginOverlayWindow windowId={overlayWindowId(A)} transport={harness.chatTransport(A)}
      acknowledgeFirstPaint={() => undefined} forwardShortcut={vi.fn(async () => undefined)} hideWindow={hideWindow} />));
  };
  const open = async () => {
    await render();
    await act(async () => harness.host.openFromIcon(A.pluginId, A.overlayId));
    await wait();
  };
  const filesActions = (op?: string) => harness.forwarded.filter(entry => entry.event === OVERLAY_ACTION_EVENT
    && (entry.payload.action as { kind: string }).kind === "files"
    && (op === undefined || (entry.payload.action as { request: { op: string } }).request.op === op));
  return { ...harness, store, stopHost, hideWindow, render, open, filesActions };
}

const textarea = () => container.querySelector<HTMLTextAreaElement>(".plugin-canvas-overlay-composer textarea")!;
const sendButton = () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-send")!;
const chips = () => [...container.querySelectorAll(".plugin-canvas-overlay-file")].map(chip => chip.textContent);
const dropLayer = () => container.querySelector(".plugin-canvas-overlay-drop");
const notes = () => container.querySelector(".plugin-canvas-overlay-composer-notes")?.textContent ?? "";
const stateMessages = (published: Published[]) =>
  published.filter(entry => entry.event === OVERLAY_STATE_EVENT && entry.label === LABEL_A).map(entry => entry.payload as unknown as OverlayStateMessage);

async function type(text: string) {
  await act(async () => {
    const field = textarea();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function transfer({ text = "", types = [] as string[], files = [] as File[] } = {}): DataTransfer {
  return { types, files, items: [], getData: (type: string) => type === "text/plain" ? text : "" } as unknown as DataTransfer;
}

async function paste(data: DataTransfer) {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: data });
  await act(async () => { textarea().dispatchEvent(event); });
  return event;
}

describe("the + button", () => {
  it("opens the system's file window through the document, adds what was chosen, and gives the keyboard back", async () => {
    const { open, context, opened, store, stopHost } = setup();
    await open();
    // No browser file input in the chat window: the document's file window only.
    expect(container.querySelector('input[type="file"]')).toBeNull();
    const chosen = deferred<readonly AttachmentSource[]>();
    context.pickAttachments = vi.fn(() => chosen.promise);
    const opens = opened.length;
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-add-files")!.click());
    await wait();
    expect(context.pickAttachments).toHaveBeenCalledWith(["image", "pdf", "text"]);
    // A file window may stay open for long: the chat waits for it past 10 s.
    await wait(OVERLAY_ANSWER_TIMEOUT_MS + 1000);
    expect(notes()).toBe("");
    act(() => textarea().blur());
    chosen.resolve([source(`${FOLDER}/mol.png`)]);
    await wait();
    expect(store.getSnapshot().items.map(item => item.name)).toEqual(["mol.png"]);
    expect(chips()).toEqual(["mol.pngmol.png"]);
    // The file window belonged to the document window: a focused open brings the keyboard back to the text box.
    expect(opened.slice(opens)).toEqual([expect.objectContaining({ focus: true, fromPlugin: false })]);
    expect(document.activeElement).toBe(textarea());
    stopHost();
  });

  it("keeps files chosen after the window was closed, without opening it again", async () => {
    const { open, context, opened, toHost, store, host, stopHost } = setup();
    await open();
    const chosen = deferred<readonly AttachmentSource[]>();
    context.pickAttachments = vi.fn(() => chosen.promise);
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-add-files")!.click());
    await wait();
    act(() => toHost(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, LABEL_A));
    const opens = opened.length;
    chosen.resolve([source(`${FOLDER}/late.png`)]);
    await wait();
    expect(store.getSnapshot().items.map(item => item.name)).toEqual(["late.png"]);
    expect(opened).toHaveLength(opens);
    await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
    await wait();
    expect(chips()).toEqual(["late.pnglate.png"]);
    stopHost();
  });

  it("says so when the file window could not be opened", async () => {
    const { open, context, stopHost } = setup();
    await open();
    context.pickAttachments = vi.fn(async () => { throw new Error("no dialog"); });
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-add-files")!.click());
    await wait();
    expect(notes()).toContain("The file window couldn't be opened. Drag the files onto this window instead.");
    stopHost();
  });
});

describe("remove, notices and the snapshot", () => {
  it("removes through the document, and typing dismisses a notice with one request only", async () => {
    const { open, store, filesActions, stopHost } = setup();
    await open();
    act(() => store.add([source(`${FOLDER}/a.png`)]));
    await wait();
    expect(chips()).toHaveLength(1);
    await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-file button")!.click());
    await wait();
    expect(store.getSnapshot().items).toEqual([]);
    expect(chips()).toEqual([]);
    // No notice: typing sends nothing.
    await type("a");
    expect(filesActions("dismissNotice")).toHaveLength(0);
    act(() => store.fail("That file is gone."));
    await wait();
    expect(notes()).toContain("That file is gone.");
    await type("ab");
    await type("abc");
    await wait();
    expect(filesActions("dismissNotice")).toHaveLength(1);
    expect(notes()).toBe("");
    stopHost();
  });

  it("sends the files' snapshot only when it changed, with no bytes and no path", async () => {
    const { open, runtime, store, published, stopHost } = setup();
    await open();
    act(() => store.add([source(`${FOLDER}/a.png`)]));
    await wait();
    const before = stateMessages(published).length;
    act(() => runtime.setStatus(A.overlayId, "Thinking"));
    await wait();
    const statusOnly = stateMessages(published).slice(before);
    expect(statusOnly).toHaveLength(1);
    expect(statusOnly[0]!.parts).toEqual({ status: "Thinking" });
    act(() => store.setDropping(true));
    await wait();
    const filesOnly = stateMessages(published).at(-1)!;
    expect(Object.keys(filesOnly.parts)).toEqual(["attachments"]);
    expect(filesOnly.parts.attachments?.snapshot.dropping).toBe(true);
    // A publish that changes nothing sends nothing.
    const count = stateMessages(published).length;
    act(() => store.setRefusals([]));
    await wait();
    expect(stateMessages(published)).toHaveLength(count);
    const text = JSON.stringify(stateMessages(published));
    expect(text).not.toContain(BYTES);
    expect(text).not.toContain(FOLDER);
    expect(stateMessages(published)[0]!.parts.attachments).toEqual({ kinds: ["image", "pdf", "text"],
      snapshot: { items: [], notAdded: [], notAddedCount: 0, refusals: [], dropping: false } });
    expect(stateMessages(published).at(-1)!.parts.attachments!.snapshot.items[0]).toEqual({
      key: expect.any(String), name: "a.png", kind: "image", state: "ready", thumbnail: "data:image/png;base64,AAAA", refused: false
    });
    stopHost();
  });

  it("loses nothing when the window closes while a file is read: it is there when it opens again", async () => {
    const read = deferred<void>();
    const { open, store, toHost, host, stopHost } = setup(async ({ name }) => { await read.promise; return { ok: true, file: picture(name) }; });
    await open();
    act(() => store.add([source(`${FOLDER}/slow.png`)]));
    await wait();
    expect(container.querySelector('[data-state="reading"]')).not.toBeNull();
    act(() => toHost(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, LABEL_A));
    read.resolve();
    await wait();
    await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
    await wait();
    expect(container.querySelector('.plugin-canvas-overlay-file[data-state="ready"]')?.textContent).toContain("slow.png");
    stopHost();
  });
});

describe("drops", () => {
  it("makes the page's own drop guard answer a file drag as the document page does while the overlay takes files", async () => {
    const { open, stopHost } = setup();
    expect(overlayWindowTakesFiles()).toBe(false);
    await open();
    expect(overlayWindowTakesFiles()).toBe(true);
    await act(async () => root?.unmount());
    root = undefined;
    expect(overlayWindowTakesFiles()).toBe(false);
    stopHost();
  });

  it("shows the drop look while files are over the window and adds a drop from Rust with the chat's label", async () => {
    const { open, toPage, store, context, stopHost } = setup();
    await open();
    act(() => toPage(OVERLAY_FILE_DRAG_EVENT, { sourceLabel: LABEL_A, phase: "over" }));
    await wait();
    expect(dropLayer()).not.toBeNull();
    act(() => toPage(OVERLAY_FILE_DROP_EVENT, { sourceLabel: LABEL_A, paths: [`${FOLDER}/a.png`, `${FOLDER}/b.pdf`] }));
    await wait();
    expect(context.droppedAttachments).toHaveBeenCalledWith([`${FOLDER}/a.png`, `${FOLDER}/b.pdf`]);
    expect(store.getSnapshot().items.map(item => item.name)).toEqual(["a.png", "b.pdf"]);
    expect(dropLayer()).toBeNull();
    stopHost();
  });

  it("refuses a drop or a drag from a panel, from an overlay that takes no files and from one that is gone", async () => {
    const { open, toPage, store, context, stopHost } = setup();
    await open();
    for (const sourceLabel of ["plugin-panel-v1x61x62", overlayWindowLabel(B), overlayWindowLabel({ pluginId: "org.gone", overlayId: "x" }), "main"]) {
      act(() => toPage(OVERLAY_FILE_DRAG_EVENT, { sourceLabel, phase: "over" }));
      act(() => toPage(OVERLAY_FILE_DROP_EVENT, { sourceLabel, paths: [`${FOLDER}/a.png`] }));
    }
    // Malformed: no paths, an empty path.
    act(() => toPage(OVERLAY_FILE_DROP_EVENT, { sourceLabel: LABEL_A }));
    act(() => toPage(OVERLAY_FILE_DROP_EVENT, { sourceLabel: LABEL_A, paths: [""] }));
    await wait();
    expect(context.droppedAttachments).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toMatchObject({ items: [], dropping: false });
    expect(dropLayer()).toBeNull();
    stopHost();
  });

  it("ends a drag whose end was lost at the next pointer input on the window, once", async () => {
    const { open, toPage, filesActions, stopHost } = setup();
    await open();
    act(() => toPage(OVERLAY_FILE_DRAG_EVENT, { sourceLabel: LABEL_A, phase: "over" }));
    await wait();
    expect(dropLayer()).not.toBeNull();
    act(() => { window.dispatchEvent(new Event("pointermove")); window.dispatchEvent(new Event("pointerover")); });
    await wait();
    expect(filesActions("dropEnd")).toHaveLength(1);
    expect(dropLayer()).toBeNull();
    act(() => window.dispatchEvent(new Event("pointermove")));
    await wait();
    expect(filesActions("dropEnd")).toHaveLength(1);
    stopHost();
  });
});

describe("paste", () => {
  it("reads the clipboard only for a chat whose window is open", async () => {
    const { open, context, toHost, host, published, stopHost } = setup();
    await open();
    act(() => toHost(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, LABEL_A));
    await wait();
    context.pasteAttachments = vi.fn(async () => ({ kind: "files" as const }));
    context.pasteText = vi.fn(async () => "text");
    const paste = { kind: "files", request: { op: "paste" } };
    // The chat that takes files, and one that does not (its paste would read the clipboard's text).
    act(() => toHost(OVERLAY_ACTION_EVENT, { ...A, id: "p1", epoch: host.epoch, sentAt: Date.now(), action: paste, sourceLabel: LABEL_A }));
    act(() => toHost(OVERLAY_ACTION_EVENT, { ...B, id: "p2", epoch: host.epoch, sentAt: Date.now(), action: paste,
      sourceLabel: overlayWindowLabel(B) }));
    await wait();
    expect(context.pasteAttachments).not.toHaveBeenCalled();
    expect(context.pasteText).not.toHaveBeenCalled();
    const results = published.filter(entry => entry.event === OVERLAY_RESULT_EVENT && /^p\d$/.test(String(entry.payload.id)));
    expect(results.map(entry => [entry.payload.id, entry.payload.result])).toEqual([
      ["p1", { ok: false, message: OVERLAY_PASTE_CLOSED }], ["p2", { ok: false, message: OVERLAY_PASTE_CLOSED }]
    ]);
    // Open again, the same request is carried out.
    await act(async () => host.openFromIcon(A.pluginId, A.overlayId));
    await wait();
    act(() => toHost(OVERLAY_ACTION_EVENT, { ...A, id: "p3", epoch: host.epoch, sentAt: Date.now(), action: paste, sourceLabel: LABEL_A }));
    await wait();
    expect(context.pasteAttachments).toHaveBeenCalledOnce();
    stopHost();
  });

  it("leaves ordinary text to the system's own paste", async () => {
    const { open, filesActions, stopHost } = setup();
    await open();
    const event = await paste(transfer({ text: "CCO", types: ["text/plain"] }));
    expect(event.defaultPrevented).toBe(false);
    expect(filesActions("paste")).toHaveLength(0);
    stopHost();
  });

  it("asks the document for a native read, types the text it found at the caret, and holds Send until then", async () => {
    const { open, context, setGate, filesActions, stopHost } = setup();
    await open();
    const found = deferred<NativeAttachmentPaste | undefined>();
    context.pasteAttachments = vi.fn(() => found.promise);
    // The answer is held on its way back: the document's read is over, but the text has not arrived.
    let deliver!: () => void;
    setGate(entry => entry.event === OVERLAY_RESULT_EVENT ? new Promise<void>(resolve => { deliver = resolve; }) : undefined);
    await type("Draft");
    act(() => textarea().focus());
    const event = await paste(transfer());
    expect(event.defaultPrevented).toBe(true);
    await wait();
    expect(filesActions("paste")).toHaveLength(1);
    expect(sendButton().title).toBe(PASTE_WAIT);
    found.resolve({ kind: "text", text: "CCO" });
    await wait();
    expect(context.pasteAttachments).toHaveBeenCalledOnce();
    // The document's hold is over; the chat's is not.
    expect(sendButton().title).toBe(PASTE_WAIT);
    await act(async () => sendButton().click());
    expect(context.dispatch).not.toHaveBeenCalled();
    setGate(undefined);
    deliver();
    await wait();
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "CCO");
    expect(sendButton().title).toBe("");
    await act(async () => sendButton().click());
    await wait();
    expect(context.dispatch).toHaveBeenCalledOnce();
    stopHost();
  });

  it("sends a paste of the web view's own files to the document too, which reads the clipboard natively", async () => {
    const { open, context, filesActions, stopHost } = setup();
    await open();
    context.pasteAttachments = vi.fn(async () => ({ kind: "files" as const }));
    act(() => textarea().focus());
    const event = await paste(transfer({ files: [new File(["x"], "a.png", { type: "image/png" })], types: ["Files"] }));
    expect(event.defaultPrevented).toBe(true);
    await wait();
    expect(filesActions("paste")).toHaveLength(1);
    expect(context.pasteAttachments).toHaveBeenCalledOnce();
    expect(execCommand).not.toHaveBeenCalled();
    stopHost();
  });

  it("frees Send when the paste failed, and when its answer did not come within the time limit", async () => {
    const { open, context, setGate, stopHost } = setup();
    await open();
    context.pasteAttachments = vi.fn(async () => { throw new Error("broken"); });
    act(() => textarea().focus());
    await paste(transfer());
    await wait();
    expect(sendButton().title).toBe("");
    expect(execCommand).not.toHaveBeenCalled();
    // An answer that never comes: given up at the limit, and its late text is dropped.
    context.pasteAttachments = vi.fn(async () => ({ kind: "text" as const, text: "late" }));
    let deliver!: () => void;
    setGate(entry => entry.event === OVERLAY_RESULT_EVENT ? new Promise<void>(resolve => { deliver = resolve; }) : undefined);
    await paste(transfer());
    await wait();
    expect(sendButton().title).toBe(PASTE_WAIT);
    await wait(OVERLAY_ANSWER_TIMEOUT_MS);
    expect(sendButton().title).toBe("");
    expect(notes()).toContain(PASTE_READ_TOO_SLOW);
    setGate(undefined);
    deliver();
    await wait();
    expect(execCommand).not.toHaveBeenCalled();
    stopHost();
  });

  it("types nothing once the chat's page has lost the focus, and frees Send", async () => {
    const { open, context, stopHost } = setup();
    await open();
    const found = deferred<NativeAttachmentPaste | undefined>();
    context.pasteAttachments = vi.fn(() => found.promise);
    act(() => textarea().focus());
    await paste(transfer());
    await wait();
    // The user clicks into the drawing or another program: the text box stays the page's active element, but
    // the chat's page no longer has the focus.
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      found.resolve({ kind: "text", text: "CCO" });
      await wait();
      expect(document.activeElement).toBe(textarea());
      expect(execCommand).not.toHaveBeenCalled();
      expect(sendButton().title).toBe("");
    } finally { hasFocus.mockRestore(); }
    stopHost();
  });

  it("lands two pastes in order when the second is answered first", async () => {
    const { open, context, stopHost } = setup();
    await open();
    const first = deferred<NativeAttachmentPaste | undefined>();
    const second = deferred<NativeAttachmentPaste | undefined>();
    context.pasteAttachments = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    act(() => textarea().focus());
    await paste(transfer());
    await paste(transfer());
    await wait();
    second.resolve({ kind: "text", text: "two" });
    await wait();
    expect(execCommand).not.toHaveBeenCalled();
    expect(sendButton().title).toBe(PASTE_WAIT);
    first.resolve({ kind: "text", text: "one" });
    await wait();
    expect(execCommand.mock.calls).toEqual([["insertText", false, "one"], ["insertText", false, "two"]]);
    expect(sendButton().title).toBe("");
    stopHost();
  });
});

describe("a user's own Paste, Copy, Cut and Select All in the chat's text box", () => {
  it("carries out a rebound command in the chat and leaves the system chords to the web view", () => {
    const field = document.createElement("textarea");
    field.value = "Hello";
    document.body.append(field);
    const pasted = vi.fn();
    const command = overlayControlCommand(pasted);
    const chord = (key: string, extra: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
      ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra });
    // Cmd/Ctrl+V is the web view's own paste (its paste event reaches the chat's handler).
    expect(command(chord("v", { ctrlKey: true }), "clipboard.paste", field)).toBe(false);
    expect(command(chord("Insert", { shiftKey: true }), "clipboard.paste", field)).toBe(false);
    expect(pasted).not.toHaveBeenCalled();
    // A Paste the user bound to Ctrl+Shift+V asks the document, through the files' port.
    expect(command(chord("V", { ctrlKey: true, shiftKey: true }), "clipboard.paste", field)).toBe(true);
    expect(pasted).toHaveBeenCalledWith(field);
    expect(command(chord("k", { ctrlKey: true }), "clipboard.copy", field)).toBe(true);
    expect(command(chord("j", { ctrlKey: true }), "clipboard.cut", field)).toBe(true);
    expect(execCommand.mock.calls).toEqual([["copy"], ["cut"]]);
    expect(command(chord("l", { ctrlKey: true }), "edit.selectAll", field)).toBe(true);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
    // Anything else keeps the field's own handling.
    expect(command(chord("g", { ctrlKey: true }), "layout.group", field)).toBe(false);
  });

  type Chord = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; getModifierState?: (key: string) => boolean };
  const key = (name: string, extra: Partial<Chord> = {}): Chord =>
    ({ key: name, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra });
  const altGraph = (name: string): Chord => key(name, { getModifierState: modifier => modifier === "AltGraph" });

  it.each([
    ["a plain letter", key("p")],
    ["Shift and a letter", key("P", { shiftKey: true })],
    ["Alt and a letter", key("p", { altKey: true })],
    ["Enter", key("Enter")],
    ["Shift+Enter", key("Enter", { shiftKey: true })],
    ["Cmd/Ctrl+Enter", key("Enter", { ctrlKey: true, metaKey: true })],
    ["Ctrl+Backspace", key("Backspace", { ctrlKey: true })],
    ["Ctrl+Delete", key("Delete", { ctrlKey: true })],
    ["Ctrl+Left", key("ArrowLeft", { ctrlKey: true })],
    ["Cmd+Up", key("ArrowUp", { metaKey: true })],
    ["Ctrl+Tab", key("Tab", { ctrlKey: true })],
    ["Ctrl+Escape", key("Escape", { ctrlKey: true })]
  ] as const)("leaves typing to the text box on every platform: %s", (_name, chord) => {
    const field = document.createElement("textarea");
    field.value = "Hello";
    document.body.append(field);
    for (const platform of ["macos", "windows", "linux"] as const) {
      expect(isChatControlChord(chord, platform)).toBe(false);
      const pasted = vi.fn();
      const command = overlayControlCommand(pasted, document, platform);
      for (const commandId of ["clipboard.paste", "clipboard.copy", "clipboard.cut", "edit.selectAll"]) {
        expect(command(chord, commandId, field)).toBe(false);
      }
      expect(pasted).not.toHaveBeenCalled();
    }
    expect(execCommand).not.toHaveBeenCalled();
    expect([field.selectionStart, field.selectionEnd]).not.toEqual([0, 5]);
  });

  it.each([
    ["Ctrl and Alt together", key("q", { ctrlKey: true, altKey: true })],
    ["the AltGraph modifier", altGraph("@")],
    ["AltGraph reported with Ctrl", { ...altGraph("€"), ctrlKey: true }]
  ] as const)("leaves AltGr on Windows and Linux to the text box: %s", (_name, chord) => {
    const field = document.createElement("textarea");
    document.body.append(field);
    const chordWithCtrl = { ...chord, ctrlKey: true };
    for (const platform of ["windows", "linux"] as const) {
      const pasted = vi.fn();
      expect(isChatControlChord(chordWithCtrl, platform)).toBe(false);
      expect(overlayControlCommand(pasted, document, platform)(chordWithCtrl, "clipboard.paste", field)).toBe(false);
      expect(pasted).not.toHaveBeenCalled();
    }
    // On macOS Ctrl and Option together are a shortcut like any other.
    const pasted = vi.fn();
    expect(isChatControlChord(key("q", { ctrlKey: true, altKey: true }), "macos")).toBe(true);
    expect(overlayControlCommand(pasted, document, "macos")(key("q", { ctrlKey: true, altKey: true }), "clipboard.paste", field)).toBe(true);
    expect(pasted).toHaveBeenCalledWith(field);
  });

  it.each(["macos", "windows", "linux"] as const)("carries out a user's own Cmd/Ctrl shortcut on %s", platform => {
    const field = document.createElement("textarea");
    document.body.append(field);
    const pasted = vi.fn();
    const main = platform === "macos" ? { metaKey: true } : { ctrlKey: true };
    expect(isChatControlChord(key("b", main), platform)).toBe(true);
    expect(overlayControlCommand(pasted, document, platform)(key("b", main), "clipboard.paste", field)).toBe(true);
    expect(pasted).toHaveBeenCalledWith(field);
  });
});

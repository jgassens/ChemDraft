// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createEmptyDocument } from "@chemdraft/chem-core";
import type { ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { MainWindow } from "./MainWindow";
import * as clipboard from "./clipboard";
import { getAssistantHistoryPort } from "./assistant/historyPort";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "./window-manager";
import type { DesktopPluginRuntime } from "./plugins/createPluginRuntime";
import type { AttachmentSource } from "./assistantFiles/attachmentSources";
import type { OverlayAttachments } from "./assistantFiles/overlayAttachments";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
const captured = vi.hoisted(() => ({ runtime: undefined as DesktopPluginRuntime | undefined }));
vi.mock("./plugins/createPluginRuntime", async original => {
  const actual = await original<typeof import("./plugins/createPluginRuntime")>();
  return { ...actual, createPluginRuntime: (options: import("./plugins/createPluginRuntime").DesktopPluginRuntimeOptions) => {
    captured.runtime = actual.createPluginRuntime(options);
    return captured.runtime;
  } };
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pluginId = "org.chemdraft.pasteTest";
const overlayId = "overlay.pasteTest.main";
const commandId = "plugin.pasteTest.send";
const pngPayload = { types: ["image/png"], textItems: [], imageItems: [{ type: "image/png" as const, bytesBase64: "AQ==" }] };
let root: Root;
let container: HTMLDivElement;
let store: OverlayAttachments;
let added: ReturnType<typeof vi.fn<(sources: readonly AttachmentSource[]) => void>>;
let read: MockInstance<() => Promise<ClipboardReadPayload>>;

const textarea = () => container.querySelector<HTMLTextAreaElement>(".plugin-canvas-overlay textarea")!;
const drawing = () => getAssistantHistoryPort().read("initial")!;

async function choosePaste() {
  await act(async () => {
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "clipboard.paste" } }));
  });
}

beforeEach(async () => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  Object.defineProperty(document, "execCommand", { configurable: true, value: vi.fn(() => true) });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<MainWindow initialDocument={createEmptyDocument()} initialPaletteMode="hidden"
    initialRulersVisible={false} nativePalette={false} />));
  await act(async () => {
    captured.runtime!.registerPlugin({ id: pluginId, name: "Paste test", version: "0.1.0", apiVersion: "^0.1.32",
      entry: "test.js", permissions: ["ui.canvas", "assistant.run", "native.execute"], contributes: {
        commands: [{ id: commandId, title: "Send" }],
        canvasOverlays: [{ id: overlayId, title: "Paste test", icon: "data:image/png;base64,AA==", commandId,
          attachments: { kinds: ["image", "pdf", "document", "text", "structure"] },
          prompt: { kind: "prompt", id: "message", commandId, label: "Message" } }]
      }
    }, { commandHandlers: { [commandId]: vi.fn() } });
  });
  await act(async () => container.querySelector<HTMLButtonElement>(".plugin-canvas-overlay-icon")!.click());
  store = captured.runtime!.attachments.get(overlayId)!;
  added = vi.fn<(sources: readonly AttachmentSource[]) => void>();
  vi.spyOn(store, "addPasted").mockImplementation(added);
  read = vi.spyOn(clipboard, "readClipboardPayload");
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  captured.runtime = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "execCommand");
});

describe("Edit > Paste in an overlay that takes files", () => {
  it("adds one native picture without changing the text, caret, clean state or drawing", async () => {
    read.mockResolvedValue(pngPayload);
    const before = drawing();
    textarea().focus();
    textarea().setSelectionRange(0, 0);
    const clean = textarea().dataset.promptClean;
    await choosePaste();
    expect(read).toHaveBeenCalledOnce();
    expect(added).toHaveBeenCalledOnce();
    expect(added.mock.calls[0]![0]).toMatchObject([{ name: "", mediaType: "image/png" }]);
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(textarea().value).toBe("");
    expect([textarea().selectionStart, textarea().selectionEnd]).toEqual([0, 0]);
    expect(textarea().dataset.promptClean).toBe(clean);
    expect(document.activeElement).toBe(textarea());
    expect(drawing()).toBe(before);
  });

  it("inserts native text in the overlay and keeps another field's old behavior", async () => {
    read.mockResolvedValue({ types: ["text/plain"], textItems: [{ type: "text/plain", text: "words" }] });
    textarea().focus();
    await choosePaste();
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, "words");
    expect(added).not.toHaveBeenCalled();

    const other = document.createElement("input");
    container.append(other);
    other.focus();
    await choosePaste();
    expect(document.execCommand).toHaveBeenCalledTimes(2);
    expect(document.execCommand).toHaveBeenLastCalledWith("insertText", false, "words");
    expect(added).not.toHaveBeenCalled();
  });

  it("finds macOS text beside a native picture by its pasteboard type", async () => {
    read.mockResolvedValue({ types: ["public.utf8-plain-text", "public.png"],
      textItems: [{ type: "public.utf8-plain-text", text: "CCO" }], imageItems: pngPayload.imageItems });
    textarea().focus();
    await choosePaste();
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, "CCO");
    expect(added).not.toHaveBeenCalled();
  });

  it("chooses text when rich text and a picture arrive together", async () => {
    read.mockResolvedValue({ ...pngPayload, types: ["text/plain", "text/html", "image/png"],
      textItems: [{ type: "text/plain", text: "words" }] });
    textarea().focus();
    await choosePaste();
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, "words");
    expect(added).not.toHaveBeenCalled();
  });

  it("explains an Explorer file copy whose file list cannot be had (the web build has none)", async () => {
    read.mockResolvedValue({ types: ["Shell IDList Array", "FileNameW", "FileContents", "Preferred DropEffect"], textItems: [] });
    const add = vi.spyOn(store, "add");
    textarea().focus();
    await choosePaste();
    expect(store.getSnapshot().notice).toBe("Nothing on the clipboard can be pasted here. To add a file, use + or drag it onto this window.");
    expect(added).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it("adds a file manager's copy as dropped files, in order, through the same route", async () => {
    read.mockResolvedValue({ types: ["CF_HDROP", "Shell IDList Array", "FileNameW", "Preferred DropEffect"], textItems: [] });
    const files = vi.spyOn(clipboard, "readClipboardFileList").mockResolvedValue({ list: 3, entries: [
      { path: "C:\\in\\a.png", kind: "file" }, { path: "C:\\in\\b.pdf", kind: "file" }] });
    const grant = vi.spyOn(clipboard, "grantClipboardFiles").mockResolvedValue([0, 1]);
    const add = vi.spyOn(store, "add").mockImplementation(() => undefined);
    const before = drawing();
    textarea().focus();
    await choosePaste();
    expect(files).toHaveBeenCalledOnce();
    expect(grant).toHaveBeenCalledExactlyOnceWith(3, [0, 1]);
    expect(add).toHaveBeenCalledOnce();
    expect(add.mock.calls[0]![0].map(source => source.name)).toEqual(["a.png", "b.pdf"]);
    expect(added).not.toHaveBeenCalled();
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(store.getSnapshot().notice).toBeUndefined();
    expect(drawing()).toBe(before);
  });

  it("uses the same read-failure notice whatever the clipboard held", async () => {
    read.mockRejectedValue(new Error("clipboard busy"));
    textarea().focus();
    await choosePaste();
    expect(store.getSnapshot().notice).toBe("The clipboard couldn't be read. Use + or drag the file onto this window instead.");
  });
});

describe("a paste key in the overlay", () => {
  it("adds once and never reaches the page's paste handler", async () => {
    const before = drawing();
    const pagePaste = vi.fn();
    window.addEventListener("paste", pagePaste);
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", { value: {
      types: ["Files"], files: [new File(["x"], "image.png", { type: "image/png" })], items: [], getData: () => ""
    } });
    try {
      await act(async () => { textarea().dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
      expect(added).toHaveBeenCalledOnce();
      expect(pagePaste).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(drawing()).toBe(before);
    } finally {
      window.removeEventListener("paste", pagePaste);
    }
  });
});

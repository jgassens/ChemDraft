// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { attachmentPasteDecision, filesToAllow, handleAttachmentPaste, insertPastedText, PASTE_NOTHING, PASTE_PICTURE_FAILURE, PASTE_READ_FAILURE, PASTE_READ_TIMEOUT_MS, PASTE_READ_TOO_SLOW, pasteNativeAttachment, readNativeAttachmentPaste, takeAttachmentPaste } from "./attachmentPaste";
import { DAMAGED_PNG_PASTE_REASON } from "../clipboardPngIntegrity";
import { assistantFileKind, type AssistantFile } from "./assistantFileTypes";
import { clipboardFileSource, type AttachmentSource } from "./attachmentSources";
import { OverlayAttachments, type PrepareAttachment } from "./overlayAttachments";
import { deferred } from "../testSupport/deferred";

type FileList = import("../clipboard").ClipboardFileList;
type FileEntry = import("../clipboard").ClipboardFileEntry;
const clipboard = vi.hoisted(() => ({
  read: vi.fn<() => Promise<ClipboardReadPayload>>(), files: vi.fn<() => Promise<FileList | undefined>>(),
  grant: vi.fn<(list: number, positions: readonly number[]) => Promise<number[]>>()
}));
vi.mock("../clipboard", async original => ({ ...await original<typeof import("../clipboard")>(),
  readClipboardPayload: clipboard.read, readClipboardFileList: clipboard.files, grantClipboardFiles: clipboard.grant }));
let nextList = 1;
/** A file copy's list as Rust answers it: every path a file unless `kinds` says otherwise. */
const listOf = (paths: readonly string[], kinds: Readonly<Record<string, FileEntry["kind"]>> = {}): FileList =>
  ({ list: nextList++, entries: paths.map(path => ({ path, kind: kinds[path] ?? "file" })) });
const fs = vi.hoisted(() => ({ stat: vi.fn<(path: string) => Promise<{ isDirectory: boolean; size: number }>>() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ stat: fs.stat }));

const kinds = ["image", "pdf", "document", "text", "structure"] as const;
const prepared = (name: string): AssistantFile => ({ name, kind: assistantFileKind(name)!, byteSize: 1, payload: { kind: "text", text: "x" } });
const prepareAll: PrepareAttachment = async ({ name }) => assistantFileKind(name)
  ? { ok: true, file: prepared(name) } : { ok: false, message: `${name} can't be added.` };
const names = (store: OverlayAttachments) => store.getSnapshot().items.map(item => item.name);
const payload = (images: ClipboardReadPayload["imageItems"] = [], text = "", types: string[] = []): ClipboardReadPayload => ({
  types: [...types, ...images.map(image => image.type), ...(text ? ["text/plain"] : [])],
  textItems: text ? [{ type: "text/plain", text }] : [], imageItems: images
});
const png = (byte = 1) => ({ type: "image/png" as const, bytesBase64: btoa(String.fromCharCode(byte)) });
const svg = { type: "image/svg+xml" as const, bytesBase64: "PHN2Zy8+" };

function transfer({ text = "", types = [], files = [], items }: {
  text?: string; types?: string[]; files?: File[]; items?: DataTransferItem[];
} = {}): DataTransfer {
  return { types, files, items, getData: (type: string) => type === "text/plain" ? text : "" } as unknown as DataTransfer;
}

function pasteEvent(store: OverlayAttachments, field: HTMLTextAreaElement, data: DataTransfer | null, native = true) {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: data });
  const decision = handleAttachmentPaste(event, store, field, native);
  return { event, decision };
}

beforeEach(() => {
  clipboard.read.mockReset().mockResolvedValue(payload());
  clipboard.files.mockReset().mockResolvedValue(listOf([]));
  clipboard.grant.mockReset().mockImplementation(async (_list, positions) => [...positions]);
  fs.stat.mockReset().mockResolvedValue({ isDirectory: false, size: 1 });
  document.body.replaceChildren();
  Object.defineProperty(document, "execCommand", { configurable: true, value: vi.fn(() => true) });
});
afterEach(() => { vi.restoreAllMocks(); Reflect.deleteProperty(document, "execCommand"); });

describe("the clipboard decision", () => {
  it.each([
    ["plain text", { plainText: "word", richText: false, fileCount: 0 }, "text"],
    ["rich text", { plainText: "word", richText: true, fileCount: 0 }, "text"],
    ["rich text and a picture", { plainText: "word", richText: true, fileCount: 1 }, "text"],
    ["a file and its name", { plainText: "picture.png", richText: false, fileCount: 1, fileNames: ["picture.png"] }, "files"],
    ["a file and its path", { plainText: "/Users/me/Pictures/picture.png\n", richText: false, fileCount: 1, fileNames: ["picture.png"] }, "files"],
    ["a file and a file URL", { plainText: "file:///C:/Users/me/My%20File.png", richText: false, fileCount: 1, fileNames: ["My File.png"] }, "files"],
    ["a file beside real text", { plainText: "CCO", richText: false, fileCount: 1, fileNames: ["picture.png"] }, "text"],
    ["two pictures", { plainText: "", richText: false, fileCount: 2 }, "files"],
    ["an unsupported file", { plainText: "", richText: false, fileCount: 1 }, "files"],
    ["nothing on desktop", { plainText: "", richText: false, fileCount: 0, nativeRead: true }, "native"],
    ["nothing in a browser", { plainText: "", richText: false, fileCount: 0 }, "none"],
    ["a native picture", { plainText: "", richText: false, fileCount: 0, pictureCount: 1 }, "picture"],
    ["native text beside a picture", { plainText: "word", richText: false, fileCount: 0, pictureCount: 1 }, "text"],
    ["an empty native clipboard", { plainText: "", richText: true, fileCount: 0 }, "none"],
    ["white space beside a file", { plainText: " \n\t", richText: false, fileCount: 1, fileNames: ["picture.png"] }, "files"],
    ["white space in rich text beside a file", { plainText: "  ", richText: true, fileCount: 1 }, "files"],
    ["white space beside a native picture", { plainText: "\r\n ", richText: false, fileCount: 0, pictureCount: 1 }, "picture"],
    ["white space alone on desktop", { plainText: "  ", richText: false, fileCount: 0, nativeRead: true }, "native"],
    ["white space alone in a browser", { plainText: "  ", richText: false, fileCount: 0 }, "text"],
    ["a percent code in a real name", { plainText: "a%20b.png", richText: false, fileCount: 1, fileNames: ["a%20b.png"] }, "files"],
    ["a percent code in a real name's path", { plainText: "/Users/me/a%20b.png", richText: false, fileCount: 1, fileNames: ["a%20b.png"] }, "files"],
    ["a percent code in a real name's file URL", { plainText: "file:///Users/me/a%2520b.png", richText: false, fileCount: 1, fileNames: ["a%20b.png"] }, "files"],
    ["a percent code decoded into a name", { plainText: "/Users/me/a%20b.png", richText: false, fileCount: 1, fileNames: ["a b.png"] }, "files"]
  ] as const)("%s", (_name, meaning, expected) => {
    expect(attachmentPasteDecision(meaning)).toBe(expected);
  });
});

describe("a paste event", () => {
  let store: OverlayAttachments;
  let field: HTMLTextAreaElement;
  beforeEach(() => {
    store = new OverlayAttachments({ kinds, prepare: prepareAll });
    field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
  });

  it("leaves text to the system", () => {
    const { event, decision } = pasteEvent(store, field, transfer({ text: "word" }));
    expect(decision).toBe("text");
    expect(event.defaultPrevented).toBe(false);
    expect(event.cancelBubble).toBe(false);
    expect(names(store)).toEqual([]);
    expect(clipboard.read).not.toHaveBeenCalled();
  });

  it("leaves rich text to the system even with a picture beside it", () => {
    const file = new File(["x"], "image.png", { type: "image/png" });
    const { event } = pasteEvent(store, field, transfer({ text: "word", types: ["text/html"], files: [file] }));
    expect(event.defaultPrevented).toBe(false);
    expect(names(store)).toEqual([]);
  });

  it("adds a copied file even though its name is also plain text", () => {
    const file = new File(["x"], "notes.txt", { type: "text/plain" });
    const { event } = pasteEvent(store, field, transfer({ text: "notes.txt", files: [file] }));
    expect(event.defaultPrevented).toBe(true);
    expect(names(store)).toEqual(["notes.txt"]);
  });

  it.each(["CCO", "picture.png\nand a label"])("pastes real text beside a picture file: %s", async text => {
    const file = new File(["x"], "picture.png", { type: "image/png" });
    const { event, decision } = pasteEvent(store, field, transfer({ text, files: [file] }));
    expect(decision).toBe("text");
    expect(event.defaultPrevented).toBe(false);
    expect(names(store)).toEqual([]);
  });

  it("adds a picture file when the text is only its path", () => {
    const file = new File(["x"], "picture.png", { type: "image/png" });
    const { event } = pasteEvent(store, field, transfer({ text: "/Users/me/Pictures/picture.png\n", files: [file] }));
    expect(event.defaultPrevented).toBe(true);
    expect(names(store)).toEqual(["picture.png"]);
  });

  it("adds two pictures in order and numbers their generated names", async () => {
    store.add([{ name: "Pasted picture.png", size: async () => 1, read: async () => new Uint8Array(1) }]);
    const files = [new File(["a"], "image.png", { type: "image/png" }), new File(["b"], "image.png", { type: "image/png" })];
    pasteEvent(store, field, transfer({ files }));
    expect(names(store)).toEqual(["Pasted picture.png", "Pasted picture 2.png", "Pasted picture 3.png"]);
    await vi.waitFor(() => expect(store.getSnapshot().items.every(item => item.state === "ready")).toBe(true));
    expect(names(store)).toEqual(["Pasted picture.png", "Pasted picture 2.png", "Pasted picture 3.png"]);
  });

  it("keeps an event paste behind an earlier native read", async () => {
    const reading = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValue(reading.promise);
    const native = pasteNativeAttachment(store, field);
    pasteEvent(store, field, transfer({ files: [new File(["x"], "notes.txt", { type: "text/plain" })] }));
    expect(names(store)).toEqual([]);
    reading.resolve(payload([png()]));
    await native;
    await vi.waitFor(() => expect(names(store)).toEqual(["Pasted picture.png", "notes.txt"]));
  });

  it("uses the picture's own extension when it has no name", () => {
    pasteEvent(store, field, transfer({ files: [new File(["x"], "", { type: "image/jpeg" })] }));
    expect(names(store)).toEqual(["Pasted picture.jpg"]);
  });

  it("lets the store refuse an unsupported file", async () => {
    pasteEvent(store, field, transfer({ files: [new File(["x"], "archive.zip")] }));
    await vi.waitFor(() => expect(store.getSnapshot().notAdded).toEqual(["archive.zip can't be added."]));
    expect(names(store)).toEqual([]);
  });

  it("uses the native fallback for an empty event, and does nothing when it finds nothing", async () => {
    const { event } = pasteEvent(store, field, transfer());
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(clipboard.read).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(names(store)).toEqual([]);
  });

  it.each([
    ["the picture", [png()], ["Pasted picture.png"], 0],
    ["the white space when there is nothing else", [], [], 1]
  ] as const)("asks the system clipboard about white space, and takes %s", async (_name, images, added, inserted) => {
    clipboard.read.mockResolvedValue(payload([...images], "  "));
    const { event, decision } = pasteEvent(store, field, transfer({ text: "  " }));
    expect(decision).toBe("native");
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(store.getSnapshot().blocked).toBeUndefined());
    await vi.waitFor(() => expect(names(store)).toEqual(added));
    expect(document.execCommand).toHaveBeenCalledTimes(inserted);
  });

  it("has no native fallback in a browser build", () => {
    const { event, decision } = pasteEvent(store, field, null, false);
    expect(decision).toBe("none");
    expect(event.defaultPrevented).toBe(false);
    expect(clipboard.read).not.toHaveBeenCalled();
  });
});

describe("the native clipboard", () => {
  let store: OverlayAttachments;
  let field: HTMLTextAreaElement;
  beforeEach(() => {
    store = new OverlayAttachments({ kinds, prepare: prepareAll });
    field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
  });

  it("adds a PNG as one picture", async () => {
    clipboard.read.mockResolvedValue(payload([png()]));
    await pasteNativeAttachment(store, field);
    expect(names(store)).toEqual(["Pasted picture.png"]);
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it.each([false, true])("finds macOS plain text by its native type, with a picture beside it: %s", async withPicture => {
    clipboard.read.mockResolvedValue({
      types: ["public.utf8-plain-text", ...(withPicture ? ["public.png"] : [])],
      textItems: [{ type: "public.utf8-plain-text", text: "CCO" }],
      ...(withPicture ? { imageItems: [png()] } : {})
    });
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, "CCO");
    expect(names(store)).toEqual([]);
  });

  it("prefers PNG when one picture is offered in several types", async () => {
    const sources: AttachmentSource[] = [];
    store = new OverlayAttachments({ kinds, prepare: async source => { sources.push(source); return prepareAll(source, new AbortController().signal); } });
    clipboard.read.mockResolvedValue(payload([svg, png(7)]));
    await pasteNativeAttachment(store, field);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ name: "Pasted picture.png", mediaType: "image/png" });
    expect(names(store)).toEqual(["Pasted picture.png"]);
  });

  it("inserts text only while the same field has focus", async () => {
    clipboard.read.mockResolvedValue(payload([], "words"));
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, "words");
    expect(names(store)).toEqual([]);

    const reading = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValue(reading.promise);
    const pending = pasteNativeAttachment(store, field);
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    reading.resolve(payload([], "late"));
    await pending;
    expect(document.execCommand).toHaveBeenCalledTimes(1);
  });

  it("shows the store's notice after a failed read", async () => {
    clipboard.read.mockRejectedValue(new Error("clipboard busy"));
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe(PASTE_READ_FAILURE);
    expect(names(store)).toEqual([]);
  });

  it("stays silent for an empty clipboard", async () => {
    clipboard.read.mockResolvedValue({ types: [], textItems: [], imageItems: [], skippedImageItems: [], skippedItems: [] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it.each([
    ["text/html"], ["text/rtf"], ["public.html"], ["public.rtf"],
    ["Shell IDList Array"], ["FileNameW"], ["FileContents"], ["Preferred DropEffect"]
  ])("explains when the native clipboard has nothing usable: %s", async type => {
    clipboard.read.mockResolvedValue({ types: [type], textItems: [], imageItems: [] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe(PASTE_NOTHING);
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  // The readers' own refusal: the sentence of clipboard_limits.rs, with the flavor in skippedItems.
  it.each(["public.png", "PNG", "CF_DIBV5", "image/png"])("says in one sentence that a picture is too large: %s", async source => {
    const mb = 1024 * 1024;
    clipboard.read.mockResolvedValue({ types: [source], textItems: [],
      skippedItems: [{ type: source, byteLength: 26 * mb, limitBytes: 25 * mb, chemistry: false, reason: "flavor" }],
      skippedImageItems: [{ type: "image/png", byteLength: 26 * mb,
        reason: 'Couldn\'t paste: clipboard flavor "image/png" is too large (26.0 MB; the limit is 25 MB).' }] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe("This picture is too large to paste (26 MB; the limit is 25 MB).");
  });

  it("keeps a tenth of a megabyte in the size", async () => {
    const mb = 1024 * 1024;
    clipboard.read.mockResolvedValue({ types: ["public.png"], textItems: [],
      skippedItems: [{ type: "public.png", byteLength: 25.3 * mb, limitBytes: 25 * mb, chemistry: false, reason: "flavor" }],
      skippedImageItems: [{ type: "image/png", byteLength: 25.3 * mb,
        reason: 'Couldn\'t paste: clipboard flavor "image/png" is too large (25.3 MB; the limit is 25 MB).' }] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe("This picture is too large to paste (25.3 MB; the limit is 25 MB).");
  });

  it.each([
    "Could not read public.png clipboard data",
    "PNG read failed: IEND chunk must be empty",
    "CF_DIB decode failed",
    DAMAGED_PNG_PASTE_REASON
  ])("says in one sentence that a picture couldn't be read: %s", async reason => {
    clipboard.read.mockResolvedValue({ types: ["public.png"], textItems: [],
      skippedImageItems: [{ type: "image/png", byteLength: 100, reason }] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe("This picture couldn't be read from the clipboard.");
  });

  it("says in one sentence that other clipboard contents are too large", async () => {
    const mb = 1024 * 1024;
    clipboard.read.mockResolvedValue({ types: [], textItems: [],
      skippedItems: [{ type: "public.utf8-plain-text", byteLength: 300 * mb, limitBytes: 256 * mb, chemistry: false, reason: "flavor" }] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe("What's on the clipboard is too large to paste (300 MB; the limit is 256 MB).");
  });

  it.each([
    ["chemical/x-daylight-smiles", "CCO"],
    ["chemical/x-inchi", "InChI=1S/C2H6O/c1-2-3/h3H,2H2,1H3"]
  ])("pastes the text a native reader dropped as a copy of a chemistry type: %s", async (type, text) => {
    clipboard.read.mockResolvedValue({ types: [type, "public.utf8-plain-text", "public.png"],
      textItems: [{ type, text: `${text}\n` }], imageItems: [png()] });
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, `${text}\n`);
    expect(names(store)).toEqual([]);
  });

  it.each([
    ["com.example.cdxml", "<CDXML></CDXML>"],
    ["application/json", '{"atoms":[]}'],
    ["chemical/x-mdl-molfile", "\n  ChemDraft\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n"]
  ])("never takes XML, JSON or a molfile for the dropped text: %s", async (type, text) => {
    clipboard.read.mockResolvedValue({ types: [type, "text/plain", "image/png"],
      textItems: [{ type, text }], imageItems: [png()] });
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(names(store)).toEqual(["Pasted picture.png"]);
  });

  it.each([
    ["no single-line item", [{ type: "chemical/x-mdl-molfile", text: "a\nb" }], []],
    ["several single-line items", [{ type: "chemical/x-daylight-smiles", text: "CCO" }, { type: "chemical/x-inchi", text: "InChI=1S/CH4/h1H4" }], []],
    ["a refused text", [{ type: "chemical/x-daylight-smiles", text: "CCO" }],
      [{ type: "public.utf8-plain-text", byteLength: 2, limitBytes: 1, reason: "flavor" as const }]]
  ])("has no plain text to stand in with %s", async (_name, textItems, skippedItems) => {
    clipboard.read.mockResolvedValue({ types: ["public.utf8-plain-text"], textItems, skippedItems });
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it("leaves URLs and a refused picture out of the stand-in", async () => {
    clipboard.read.mockResolvedValue({ types: ["public.utf8-plain-text"],
      textItems: [{ type: "public.url", text: "https://example.org" }, { type: "chemical/x-daylight-smiles", text: "CCO" }],
      skippedItems: [{ type: "public.tiff", byteLength: 2, limitBytes: 1, reason: "flavor" }] });
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, "CCO");
  });

  it.each([
    ["public.file-url", "file:///Users/me/My%20File.png", "public.utf8-plain-text", "My File.png"],
    ["text/uri-list", "file:///home/me/a.png\r\nfile:///home/me/b.png\r\n", "text/plain", "/home/me/a.png\n/home/me/b.png"]
  ])("never pastes the name of a copied file: %s", async (urlType, url, textType, text) => {
    clipboard.read.mockResolvedValue({ types: [urlType, textType, "public.png"],
      textItems: [{ type: urlType, text: url }, { type: textType, text }], imageItems: [png()] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe(PASTE_NOTHING);
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(names(store)).toEqual([]);
  });

  it("pastes a copied file: address as the text it is", async () => {
    const url = "file:///Users/me/a.png";
    clipboard.read.mockResolvedValue({ types: ["public.file-url", "public.utf8-plain-text"],
      textItems: [{ type: "public.file-url", text: url }, { type: "public.utf8-plain-text", text: url }] });
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, url);
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it("pastes text that is more than the name of the file beside it", async () => {
    clipboard.read.mockResolvedValue({ types: ["public.file-url", "text/plain"],
      textItems: [{ type: "public.file-url", text: "file:///Users/me/a.png" }, { type: "text/plain", text: "see a.png" }] });
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, "see a.png");
  });

  it("says a refused total is about the clipboard, also for a picture", async () => {
    const mb = 1024 * 1024;
    clipboard.read.mockResolvedValue({ types: ["public.png"], textItems: [], skippedItems: [{ type: "public.png",
      byteLength: 10 * mb, limitBytes: 1024 * mb, reason: "total", totalByteLength: 1034 * mb }] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe("What's on the clipboard is too large to paste (1034 MB; the limit is 1024 MB).");
  });

  it("says when the pasted picture couldn't be added", async () => {
    clipboard.read.mockResolvedValue(payload([png()]));
    vi.spyOn(store, "addPasted").mockImplementationOnce(() => { throw new Error("broken"); });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe(PASTE_PICTURE_FAILURE);
    expect(store.getSnapshot().blocked).toBeUndefined();
  });

  it("lets a picture win over white space", async () => {
    clipboard.read.mockResolvedValue(payload([png()], " \n"));
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(names(store)).toEqual(["Pasted picture.png"]);
  });

  it("holds Send for the native read, then includes the picture in that request", async () => {
    const reading = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValue(reading.promise);
    const pending = pasteNativeAttachment(store, field);
    expect(store.getSnapshot().blocked).toBe("Wait until the clipboard has been read.");
    expect(store.begin("Draw")).toEqual({ ok: false, message: "Wait until the clipboard has been read." });
    reading.resolve(payload([png()]));
    await pending;
    await vi.waitFor(() => expect(store.getSnapshot().blocked).toBeUndefined());
    const submission = store.begin("Draw");
    if (!submission.ok) throw new Error(submission.message);
    expect(submission.attachments).toMatchObject([{ name: "Pasted picture.png", kind: "image" }]);
    submission.accept();
  });

  it("releases the Send hold after a failed read", async () => {
    clipboard.read.mockRejectedValue(new Error("clipboard busy"));
    const pending = pasteNativeAttachment(store, field);
    expect(store.getSnapshot().blocked).toBe("Wait until the clipboard has been read.");
    await pending;
    expect(store.getSnapshot().blocked).toBeUndefined();
    expect(store.getSnapshot().notice).toBe(PASTE_READ_FAILURE);
  });

  it("drops a result whose store was disposed meanwhile", async () => {
    const reading = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValue(reading.promise);
    const pending = pasteNativeAttachment(store, field);
    expect(store.getSnapshot().blocked).toBe("Wait until the clipboard has been read.");
    store.dispose();
    expect(store.getSnapshot().blocked).toBeUndefined();
    reading.resolve(payload([png()]));
    await pending;
    expect(store.disposed).toBe(true);
    expect(names(store)).toEqual([]);
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it("keeps two pastes in call order when their reads finish in the wrong order", async () => {
    const first = deferred<ClipboardReadPayload>();
    const second = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const one = pasteNativeAttachment(store, field);
    const two = pasteNativeAttachment(store, field);
    await vi.waitFor(() => expect(clipboard.read).toHaveBeenCalledTimes(2));
    second.resolve(payload([png(2)]));
    await Promise.resolve();
    expect(names(store)).toEqual([]);
    first.resolve(payload([png(1)]));
    await Promise.all([one, two]);
    expect(names(store)).toEqual(["Pasted picture.png", "Pasted picture 2.png"]);
  });
  it("gives up a read that never answers after the time limit, and drops its late answer", async () => {
    vi.useFakeTimers();
    try {
      const reading = deferred<ClipboardReadPayload>();
      clipboard.read.mockReturnValueOnce(reading.promise);
      const pending = pasteNativeAttachment(store, field);
      expect(store.getSnapshot().blocked).toBe("Wait until the clipboard has been read.");
      await vi.advanceTimersByTimeAsync(PASTE_READ_TIMEOUT_MS - 1);
      expect(store.getSnapshot().blocked).toBe("Wait until the clipboard has been read.");
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(store.getSnapshot().blocked).toBeUndefined();
      expect(store.getSnapshot().notice).toBe(PASTE_READ_TOO_SLOW);

      clipboard.read.mockResolvedValueOnce(payload([png(2)]));
      await pasteNativeAttachment(store, field);
      expect(names(store)).toEqual(["Pasted picture.png"]);
      pasteEvent(store, field, transfer({ files: [new File(["x"], "notes.txt", { type: "text/plain" })] }));
      await vi.waitFor(() => expect(names(store)).toEqual(["Pasted picture.png", "notes.txt"]));

      reading.resolve(payload([png(1)], "late"));
      await vi.runAllTimersAsync();
      expect(names(store)).toEqual(["Pasted picture.png", "notes.txt"]);
      expect(document.execCommand).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("frees Send at the time limit even while an earlier paste is still waiting", async () => {
    vi.useFakeTimers();
    try {
      clipboard.read.mockReturnValue(new Promise(() => undefined));
      const first = pasteNativeAttachment(store, field);
      await vi.advanceTimersByTimeAsync(PASTE_READ_TIMEOUT_MS / 2);
      const second = pasteNativeAttachment(store, field);
      await vi.advanceTimersByTimeAsync(PASTE_READ_TIMEOUT_MS);
      await Promise.all([first, second]);
      expect(store.getSnapshot().blocked).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps later pastes working after a queued file paste fails", async () => {
    const reading = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValueOnce(reading.promise);
    const native = pasteNativeAttachment(store, field);
    const addPasted = vi.spyOn(store, "addPasted").mockImplementationOnce(() => { throw new Error("broken"); });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    pasteEvent(store, field, transfer({ files: [new File(["x"], "broken.txt", { type: "text/plain" })] }));
    clipboard.read.mockResolvedValueOnce(payload([png()]));
    const later = pasteNativeAttachment(store, field);
    reading.resolve(payload());
    await expect(native).resolves.toBeUndefined();
    await expect(later).resolves.toBeUndefined();
    expect(addPasted).toHaveBeenCalledTimes(2);
    expect(names(store)).toEqual(["Pasted picture.png"]);
    expect(store.getSnapshot().notice).toBeUndefined();
    expect(store.getSnapshot().blocked).toBeUndefined();
  });

  it("shows the unreadable-clipboard notice only when reading failed", async () => {
    clipboard.read.mockResolvedValue(payload([], "words"));
    vi.mocked(document.execCommand).mockImplementationOnce(() => { throw new Error("broken"); });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(pasteNativeAttachment(store, field)).resolves.toBeUndefined();
    expect(store.getSnapshot().notice).toBeUndefined();
    expect(store.getSnapshot().blocked).toBeUndefined();
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).toHaveBeenLastCalledWith("insertText", false, "words");
  });
});

describe("the native read in two parts, for a text box in another window", () => {
  let store: OverlayAttachments;
  beforeEach(() => { store = new OverlayAttachments({ kinds, prepare: prepareAll }); });

  it("returns text without typing it anywhere, and holds Send until the read is applied", async () => {
    const read = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValueOnce(read.promise);
    const found = readNativeAttachmentPaste(store);
    expect(store.getSnapshot().blocked).toBe("Wait until the clipboard has been read.");
    read.resolve(payload([], "CCO"));
    await expect(found).resolves.toEqual({ kind: "text", text: "CCO" });
    expect(store.getSnapshot().blocked).toBeUndefined();
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(names(store)).toEqual([]);
  });

  it("gives a picture to the store and says so, and a refusal with its sentence", async () => {
    clipboard.read.mockResolvedValueOnce(payload([png()]));
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "files" });
    expect(names(store)).toEqual(["Pasted picture.png"]);
    clipboard.read.mockRejectedValueOnce(new Error("no clipboard"));
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "refused", message: PASTE_READ_FAILURE });
    expect(store.getSnapshot().notice).toBe(PASTE_READ_FAILURE);
    // A file copied in the file manager whose list cannot be read: dropping it on the window works, and the sentence
    // says so.
    clipboard.read.mockResolvedValueOnce({ types: ["text/uri-list", "text/plain"],
      textItems: [{ type: "text/uri-list", text: "file:///Users/me/mol.png" }, { type: "text/plain", text: "mol.png" }] });
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "refused", message: PASTE_NOTHING });
    clipboard.read.mockResolvedValueOnce(payload());
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "none" });
  });

  it("answers nothing for a store that is gone", async () => {
    store.dispose();
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "none" });
    expect(clipboard.read).not.toHaveBeenCalled();
  });

  it("returns two reads' text in call order when they finish in the wrong order", async () => {
    const first = deferred<ClipboardReadPayload>();
    const second = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const order: string[] = [];
    const one = readNativeAttachmentPaste(store).then(found => { order.push(found?.kind === "text" ? found.text : "?"); });
    const two = readNativeAttachmentPaste(store).then(found => { order.push(found?.kind === "text" ? found.text : "?"); });
    second.resolve(payload([], "two"));
    await Promise.resolve();
    first.resolve(payload([], "one"));
    await Promise.all([one, two]);
    expect(order).toEqual(["one", "two"]);
  });

  it("types text into the box only while it has the focus, and nothing for anything else", () => {
    const field = document.createElement("textarea");
    const other = document.createElement("input");
    document.body.append(field, other);
    field.focus();
    insertPastedText(field, { kind: "text", text: "CCO" });
    expect(document.execCommand).toHaveBeenCalledWith("insertText", false, "CCO");
    insertPastedText(field, { kind: "files" });
    insertPastedText(field, undefined);
    expect(document.execCommand).toHaveBeenCalledTimes(1);
    other.focus();
    insertPastedText(field, { kind: "text", text: "late" });
    expect(document.execCommand).toHaveBeenCalledTimes(1);
    // The user clicked into the drawing or another program: the box stays the page's active element, but the page
    // no longer has the focus.
    field.focus();
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      insertPastedText(field, { kind: "text", text: "elsewhere" });
      expect(document.activeElement).toBe(field);
      expect(document.execCommand).toHaveBeenCalledTimes(1);
    } finally { hasFocus.mockRestore(); }
    insertPastedText(field, { kind: "text", text: "back" });
    expect(document.execCommand).toHaveBeenCalledTimes(2);
  });

  it("takes a paste event only for files and the native fallback, as the box in the page does", () => {
    const event = (data: DataTransfer) => {
      const paste = new Event("paste", { cancelable: true }) as ClipboardEvent;
      Object.defineProperty(paste, "clipboardData", { value: data });
      return paste;
    };
    const text = event(transfer({ text: "CCO", types: ["text/plain"] }));
    expect(takeAttachmentPaste(text, true)).toBe("text");
    expect(text.defaultPrevented).toBe(false);
    const files = event(transfer({ files: [new File(["x"], "a.png", { type: "image/png" })], types: ["Files"] }));
    expect(takeAttachmentPaste(files, true)).toBe("files");
    expect(files.defaultPrevented).toBe(true);
    const empty = event(transfer());
    expect(takeAttachmentPaste(empty, true)).toBe("native");
    expect(empty.defaultPrevented).toBe(true);
    expect(takeAttachmentPaste(event(transfer()), false)).toBe("none");
  });
});

describe("a file copied in the file manager", () => {
  let store: OverlayAttachments;
  let field: HTMLTextAreaElement;
  let add: MockInstance<OverlayAttachments["add"]>;
  const added = () => add.mock.calls.flatMap(([sources]) => sources.map(source => source.name));
  beforeEach(() => {
    store = new OverlayAttachments({ kinds, prepare: prepareAll });
    add = vi.spyOn(store, "add");
    field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
  });

  const finder = (names: string[], picture = true): ClipboardReadPayload => ({
    types: ["public.file-url", "public.utf8-plain-text", ...(picture ? ["public.png"] : [])],
    textItems: [{ type: "public.file-url", text: `file:///Users/me/${encodeURIComponent(names[0]!)}` },
      { type: "public.utf8-plain-text", text: names.join("\r") }],
    ...(picture ? { imageItems: [png()] } : {})
  });
  /** Finder's copy as macOS writes it: file reference URLs, whose names are file ids, one per item. */
  const finderReferences = (names: string[]): ClipboardReadPayload => ({
    types: ["public.file-url", "public.utf8-plain-text", "public.png"],
    textItems: [...names.map((_, index) => ({ type: "public.file-url", text: `file:///.file/id=6571367.${index}` })),
      { type: "public.utf8-plain-text", text: names.join("\r") }],
    imageItems: [png()]
  });

  it("adds a Finder copy as the dropped file, not its icon or its name, and allows only that file", async () => {
    clipboard.read.mockResolvedValue(finder(["My File.png"]));
    const list = listOf(["/Users/me/My File.png"]);
    clipboard.files.mockResolvedValue(list);
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "files" });
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, [0]);
    expect(added()).toEqual(["My File.png"]);
    await vi.waitFor(() => expect(names(store)).toEqual(["My File.png"]));
    // Rust said it is a file: nothing asks the disk before the store reads it.
    expect(fs.stat).not.toHaveBeenCalled();
    expect(store.getSnapshot().notice).toBeUndefined();
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it.each([
    ["macOS, several Finder items", finder(["a.png", "b.pdf", "c.txt"]),
      ["/Users/me/a.png", "/Users/me/b.pdf", "/Users/me/c.txt"]],
    ["Windows, an Explorer copy (CF_HDROP)", { types: ["CF_HDROP", "Shell IDList Array", "FileNameW", "Preferred DropEffect"], textItems: [] },
      ["C:\\Users\\me\\a.png", "C:\\Users\\me\\b.pdf", "C:\\Users\\me\\c.txt"]],
    ["Windows, CF_HDROP beside the paths as text", { types: ["CF_HDROP", "text/plain"], textItems: [
      { type: "text/plain", text: "C:\\Users\\me\\a.png\r\nC:\\Users\\me\\b.pdf\r\nC:\\Users\\me\\c.txt" }] },
      ["C:\\Users\\me\\a.png", "C:\\Users\\me\\b.pdf", "C:\\Users\\me\\c.txt"]],
    ["Linux, a URI list beside the paths", { types: ["text/uri-list", "text/plain"], textItems: [
      { type: "text/uri-list", text: "file:///home/me/a.png\r\nfile:///home/me/b.pdf\r\nfile:///home/me/c.txt\r\n" },
      { type: "text/plain", text: "/home/me/a.png\n/home/me/b.pdf\n/home/me/c.txt" }] },
      ["/home/me/a.png", "/home/me/b.pdf", "/home/me/c.txt"]],
    ["Linux, GNOME's list alone beside the paths", { types: ["x-special/gnome-copied-files", "text/plain"], textItems: [
      { type: "text/plain", text: "/home/me/a.png\n/home/me/b.pdf\n/home/me/c.txt" }] },
      ["/home/me/a.png", "/home/me/b.pdf", "/home/me/c.txt"]]
  ] as const)("adds several files at once, in order: %s", async (_name, copied, paths) => {
    clipboard.read.mockResolvedValue(copied as ClipboardReadPayload);
    const list = listOf(paths);
    clipboard.files.mockResolvedValue(list);
    await pasteNativeAttachment(store, field);
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, [0, 1, 2]);
    expect(add).toHaveBeenCalledOnce();
    expect(added()).toEqual(["a.png", "b.pdf", "c.txt"]);
    await vi.waitFor(() => expect(names(store)).toEqual(["a.png", "b.pdf", "c.txt"]));
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it("refuses a copied folder as a dropped folder is refused, without examining or allowing it", async () => {
    clipboard.read.mockResolvedValue(finder(["Folder", "a.png"], false));
    const list = listOf(["/Users/me/Folder", "/Users/me/a.png"], { "/Users/me/Folder": "folder" });
    clipboard.files.mockResolvedValue(list);
    await pasteNativeAttachment(store, field);
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, [1]);
    await vi.waitFor(() => expect(names(store)).toEqual(["a.png"]));
    expect(store.getSnapshot().notAdded).toEqual(["Folder is a folder. Add the files inside it instead."]);
    expect(fs.stat).not.toHaveBeenCalled();
  });

  it("refuses a copied file that is gone with the reader's sentence, never allows it, and keeps the others", async () => {
    const reading: PrepareAttachment = async (source, signal) => {
      try { await source.size(); } catch { return { ok: false, message: `${source.name} couldn't be read.` }; }
      return prepareAll(source, signal);
    };
    store = new OverlayAttachments({ kinds, prepare: reading });
    fs.stat.mockImplementation(async path => {
      if (path.endsWith("gone.png")) throw new Error("No such file or directory");
      return { isDirectory: false, size: 1 };
    });
    clipboard.read.mockResolvedValue(finder(["gone.png", "a.png"], false));
    const list = listOf(["/Users/me/gone.png", "/Users/me/a.png"], { "/Users/me/gone.png": "missing" });
    clipboard.files.mockResolvedValue(list);
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "files" });
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, [1]);
    await vi.waitFor(() => expect(names(store)).toEqual(["a.png"]));
    expect(store.getSnapshot().notAdded).toEqual(["gone.png couldn't be read."]);
  });

  it("keeps every limit and name rule of the store, and allows only the files within the count limit", async () => {
    clipboard.read.mockResolvedValue({ types: ["CF_HDROP", "Shell IDList Array"], textItems: [] });
    const list = listOf(Array.from({ length: 25 }, (_, index) => `C:\\in\\f${index}.png`));
    clipboard.files.mockResolvedValue(list);
    const room = store.room;
    await pasteNativeAttachment(store, field);
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, Array.from({ length: room }, (_, index) => index));
    expect(added()).toHaveLength(25);
    await vi.waitFor(() => expect(store.getSnapshot().items.length).toBe(room));
    await vi.waitFor(() => expect(store.getSnapshot().notAddedCount).toBe(25 - room));
    expect(room).toBeLessThan(25);
  });

  it("refuses the entries past the room at once, so none gets a place freed later without being allowed", async () => {
    const asked: string[] = [];
    const failing: PrepareAttachment = async (source, signal) => {
      asked.push(source.name);
      return source.name === "a.png" ? { ok: false, message: "a.png couldn't be read." } : prepareAll(source, signal);
    };
    store = new OverlayAttachments({ kinds, prepare: failing });
    store.add(Array.from({ length: 8 }, (_, index) => clipboardFileSource({ path: `C:\\held\\h${index}.png`, kind: "file" })));
    await vi.waitFor(() => expect(store.getSnapshot().items.filter(item => item.state === "ready")).toHaveLength(8));
    asked.length = 0;
    clipboard.read.mockResolvedValue({ types: ["CF_HDROP"], textItems: [] });
    const list = listOf(["C:\\in\\a.png", "C:\\in\\b.png", "C:\\in\\c.png", "C:\\in\\Folder"], { "C:\\in\\Folder": "folder" });
    clipboard.files.mockResolvedValue(list);
    await pasteNativeAttachment(store, field);
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, [0, 1]);
    await vi.waitFor(() => expect(store.getSnapshot().notAddedCount).toBe(3));
    // a.png's failed read freed a place, which c.png never took: it was past the room when the files were allowed.
    expect(asked).toEqual(["a.png", "b.png"]);
    expect(names(store)).not.toContain("c.png");
    expect(store.getSnapshot().notAdded).toEqual(expect.arrayContaining([
      "c.png can't be added. One request can include at most 10 files.",
      "Folder can't be added. One request can include at most 10 files.",
      "a.png couldn't be read."
    ]));
  });

  it("asks for no access to a file the store refuses by its kind, or when the draft is full", async () => {
    store = new OverlayAttachments({ kinds: ["image"], prepare: prepareAll });
    add = vi.spyOn(store, "add");
    clipboard.read.mockResolvedValue({ types: ["CF_HDROP"], textItems: [] });
    clipboard.files.mockResolvedValue(listOf(["C:\\in\\notes.pdf", "C:\\in\\archive.zip"]));
    await pasteNativeAttachment(store, field);
    expect(clipboard.grant).not.toHaveBeenCalled();
    expect(added()).toEqual(["notes.pdf", "archive.zip"]);
    await vi.waitFor(() => expect(store.getSnapshot().notAddedCount).toBe(2));
  });

  it("chooses the entries to allow: files the store takes, in order, up to its room", () => {
    const entries = listOf(["/a/one.png", "/a/Folder", "/a/gone.png", "/a/two.pdf", "/a/x.zip", "/a/three.png", "/a/four.png"],
      { "/a/Folder": "folder", "/a/gone.png": "missing" }).entries;
    expect(filesToAllow(entries, { kinds: ["image", "pdf"], room: 10 })).toEqual([0, 3, 5, 6]);
    expect(filesToAllow(entries, { kinds: ["image", "pdf"], room: 2 })).toEqual([0, 3]);
    expect(filesToAllow(entries, { kinds: ["image"], room: 10 })).toEqual([0, 5, 6]);
    expect(filesToAllow(entries, { kinds: ["image"], room: 0 })).toEqual([]);
  });

  it("adds a Finder copy whose text still names a file that is gone or renamed", async () => {
    // macOS leaves a reference whose file is gone out of the list; its name stays in the text.
    clipboard.read.mockResolvedValue(finderReferences(["gone.png", "a.png"]));
    const list = listOf(["/Users/me/a.png"]);
    clipboard.files.mockResolvedValue(list);
    await pasteNativeAttachment(store, field);
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, [0]);
    expect(added()).toEqual(["a.png"]);
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it("shows the existing sentence, never the names, when nothing is left of a file copy", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const files of [() => Promise.resolve(listOf([])), () => Promise.reject(new Error("in use"))]) {
      clipboard.files.mockImplementation(files);
      clipboard.read.mockResolvedValueOnce(finderReferences(["gone.png"]));
      await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "refused", message: PASTE_NOTHING });
      clipboard.read.mockResolvedValueOnce(finderReferences(["gone.png", "renamed.png"]));
      await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "refused", message: PASTE_NOTHING });
    }
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(clipboard.grant).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it.each([
    ["macOS", { types: ["public.file-url", "text/plain"],
      textItems: [{ type: "public.file-url", text: "file:///Users/me/a.png" }, { type: "text/plain", text: "see a.png" }] }],
    ["Windows", { types: ["CF_HDROP", "text/plain"], textItems: [{ type: "text/plain", text: "see a.png" }] }],
    ["Linux", { types: ["text/uri-list", "text/plain"],
      textItems: [{ type: "text/uri-list", text: "file:///home/me/a.png" }, { type: "text/plain", text: "see a.png" }] }]
  ] as const)("still decides text beside a file name as text: %s", async (_name, copied) => {
    clipboard.read.mockResolvedValue(copied as unknown as ClipboardReadPayload);
    clipboard.files.mockResolvedValue(listOf(["/Users/me/a.png"]));
    await pasteNativeAttachment(store, field);
    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("insertText", false, "see a.png");
    expect(clipboard.grant).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it.each([
    ["plain text", payload([], "CCO")],
    ["a file: address copied as text", { types: ["public.file-url", "public.utf8-plain-text"], textItems: [
      { type: "public.file-url", text: "file:///Users/me/a.png" }, { type: "public.utf8-plain-text", text: "file:///Users/me/a.png" }] }],
    ["a picture", payload([png()])],
    ["text beside a picture", payload([png()], "words")],
    ["an empty clipboard", payload()]
  ] as const)("never asks for the file list for %s", async (_name, copied) => {
    clipboard.files.mockResolvedValue(listOf(["/Users/me/a.png"]));
    clipboard.read.mockResolvedValue(copied as ClipboardReadPayload);
    await readNativeAttachmentPaste(store);
    expect(clipboard.files).not.toHaveBeenCalled();
    expect(clipboard.grant).not.toHaveBeenCalled();
    expect(added()).not.toContain("a.png");
  });

  /** Dolphin under X11: the addresses as plain text (a real space) beside both URI lists (%20, \r\n). */
  const x11 = (text: string, uriList: string, marks = ["application/x-kde4-urilist", "text/uri-list"]): ClipboardReadPayload => ({
    types: [...marks, "text/plain", "text/x-moz-url"],
    textItems: [{ type: "text/uri-list", text: uriList }, { type: "application/x-kde4-urilist", text: uriList },
      { type: "text/x-moz-url", text: uriList.split("\r\n")[0]! }, { type: "text/plain", text }]
  });
  const one = x11("file:///home/me/my one.png", "file:///home/me/my%20one.png\r\n");
  const two = x11("file:///home/me/a.png\nfile:///home/me/b.pdf\n", "file:///home/me/a.png\r\nfile:///home/me/b.pdf\r\n");

  it("does not split ordinary clipboard text into lines to check for a manager mark", async () => {
    const text = Array(1000).fill("ordinary text").join("\n");
    clipboard.read.mockResolvedValue(payload([], text));
    const original = String.prototype.split;
    let splits = 0;
    vi.spyOn(String.prototype, "split").mockImplementation(function (this: string, separator, limit) {
      if (String(this) === text) splits++;
      return original.call(this, separator, limit);
    });
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "text", text });
    expect(splits).toBe(0);
  });

  it("adds a file manager's own address as the file, not as text: Dolphin under X11, one file with a space", async () => {
    clipboard.read.mockResolvedValue(one);
    const list = listOf(["/home/me/my one.png"]);
    clipboard.files.mockResolvedValue(list);
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "files" });
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, [0]);
    expect(added()).toEqual(["my one.png"]);
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it.each([
    ["KDE's mark", two],
    ["GNOME's mark alone", x11("file:///home/me/a.png\nfile:///home/me/b.pdf\n", "", ["x-special/gnome-copied-files"])]
  ] as const)("adds two addresses in order, whatever text/x-moz-url names: %s", async (_name, copied) => {
    clipboard.read.mockResolvedValue(copied);
    const list = listOf(["/home/me/a.png", "/home/me/b.pdf"]);
    clipboard.files.mockResolvedValue(list);
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "files" });
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, [0, 1]);
    expect(added()).toEqual(["a.png", "b.pdf"]);
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it("adds a real name that holds a percent code", async () => {
    clipboard.read.mockResolvedValue(x11("file:///home/me/a%2520b.png", "file:///home/me/a%2520b.png\r\n"));
    clipboard.files.mockResolvedValue(listOf(["/home/me/a%20b.png"]));
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "files" });
    expect(added()).toEqual(["a%20b.png"]);
  });

  it("adds the file beside a folder whose address ends in a slash", async () => {
    const text = "file:///home/me/Folder/\nfile:///home/me/a.png";
    clipboard.read.mockResolvedValue(x11(text, text));
    const list = listOf(["/home/me/Folder", "/home/me/a.png"], { "/home/me/Folder": "folder" });
    clipboard.files.mockResolvedValue(list);
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "files" });
    expect(clipboard.grant).toHaveBeenCalledExactlyOnceWith(list.list, [1]);
    expect(names(store)).toEqual(["a.png"]);
    expect(store.getSnapshot().notAdded).toEqual(["Folder is a folder. Add the files inside it instead."]);
  });

  it.each([
    ["file:///home/me/a.png?old", ["/home/me/a.png"]],
    ["file:///home/me/a.png#part", ["/home/me/a.png"]],
    ["file:///home/me/a.png\nfile://server/share/a.png", ["/home/me/a.png"]],
    ["file:///home/me/a.png", ["/other/a.png"]]
  ])("refuses addresses that do not match the complete local file list", async (text, paths) => {
    clipboard.read.mockResolvedValue(x11(text, text));
    clipboard.files.mockResolvedValue(listOf(paths));
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "refused", message: PASTE_NOTHING });
    expect(clipboard.grant).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty list", () => Promise.resolve(listOf([]))],
    ["a failed list", () => Promise.reject(new Error("in use"))],
    ["a list that names another file", () => Promise.resolve(listOf(["/home/me/other.png"]))],
    ["a list holding only part of the addresses", () => Promise.resolve(listOf(["/home/me/a.png"]))]
  ] as const)("refuses the whole copy, and types and adds nothing: %s", async (name, list) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const text = name.includes("part")
      ? x11("file:///home/me/a.png\nfile://server/share/b.png\n", "file:///home/me/a.png\r\nfile://server/share/b.png\r\n")
      : one;
    clipboard.read.mockResolvedValue(text);
    clipboard.files.mockImplementation(list);
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "refused", message: PASTE_NOTHING });
    expect(clipboard.grant).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it("types a file: address beside a bare text/uri-list, and does not ask for the list", async () => {
    clipboard.read.mockResolvedValue(x11("file:///home/me/a.png", "file:///home/me/a.png\r\n", ["text/uri-list"]));
    clipboard.files.mockResolvedValue(listOf(["/home/me/a.png"]));
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "text", text: "file:///home/me/a.png" });
    expect(clipboard.files).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it("types text beside the mark when it is not only addresses: an address beside a line of words", async () => {
    const text = "file:///home/me/a.png\nsome words";
    clipboard.read.mockResolvedValue(x11(text, "file:///home/me/a.png\r\n"));
    clipboard.files.mockResolvedValue(listOf(["/home/me/a.png"]));
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "text", text });
    expect(add).not.toHaveBeenCalled();
    expect(clipboard.grant).not.toHaveBeenCalled();
  });

  it("adds a marked copy of a file whose own name holds file:, and types nothing", async () => {
    clipboard.read.mockResolvedValue(
      x11("/home/me/my file: notes.pdf", "file:///home/me/my%20file:%20notes.pdf\r\n",
        ["x-special/gnome-copied-files", "text/uri-list"]));
    clipboard.files.mockResolvedValue(listOf(["/home/me/my file: notes.pdf"]));
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "files" });
    expect(added()).toEqual(["my file: notes.pdf"]);
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it("keeps the existing sentence when the list cannot be read or is empty", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const files of [() => Promise.reject(new Error("in use")), () => Promise.resolve(listOf([]))]) {
      clipboard.files.mockImplementation(files);
      clipboard.read.mockResolvedValueOnce(finder(["a.png"]));
      await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "refused", message: PASTE_NOTHING });
      clipboard.read.mockResolvedValueOnce({ types: ["CF_HDROP", "Shell IDList Array", "FileNameW"], textItems: [] });
      await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "refused", message: PASTE_NOTHING });
    }
    expect(add).not.toHaveBeenCalled();
    expect(vi.mocked(console.error)).toHaveBeenCalled();
  });

  it("adds the files even when Rust could not allow them; the store's reads give their own sentences", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    clipboard.read.mockResolvedValue(finder(["a.png"]));
    clipboard.files.mockResolvedValue(listOf(["/Users/me/a.png"]));
    clipboard.grant.mockRejectedValue(new Error("The copied files are no longer the ones on the clipboard."));
    await expect(readNativeAttachmentPaste(store)).resolves.toEqual({ kind: "files" });
    expect(added()).toEqual(["a.png"]);
  });

  it("counts the file list in the time limit, holds Send meanwhile, and drops its late answer", async () => {
    vi.useFakeTimers();
    try {
      const list = deferred<FileList | undefined>();
      clipboard.read.mockResolvedValueOnce(finder(["a.png"]));
      clipboard.files.mockReturnValueOnce(list.promise);
      const pending = readNativeAttachmentPaste(store);
      await vi.advanceTimersByTimeAsync(PASTE_READ_TIMEOUT_MS - 1);
      expect(clipboard.files).toHaveBeenCalledOnce();
      expect(store.getSnapshot().blocked).toBe("Wait until the clipboard has been read.");
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ kind: "refused", message: PASTE_READ_TOO_SLOW });
      expect(store.getSnapshot().blocked).toBeUndefined();
      list.resolve(listOf(["/Users/me/a.png"]));
      await vi.runAllTimersAsync();
      expect(clipboard.grant).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts the files' access in the same time limit, and adds nothing after it", async () => {
    vi.useFakeTimers();
    try {
      const granted = deferred<number[]>();
      clipboard.read.mockResolvedValueOnce(finder(["a.png"]));
      clipboard.files.mockResolvedValueOnce(listOf(["/Users/me/a.png"]));
      clipboard.grant.mockReturnValueOnce(granted.promise);
      const pending = readNativeAttachmentPaste(store);
      await vi.advanceTimersByTimeAsync(PASTE_READ_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ kind: "refused", message: PASTE_READ_TOO_SLOW });
      granted.resolve([0]);
      await vi.runAllTimersAsync();
      expect(add).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads each paste's file list only after the earlier paste has used its own", async () => {
    const firstGrant = deferred<number[]>();
    const first = listOf(["/Users/me/a.png"]);
    const second = listOf(["/Users/me/b.png"]);
    clipboard.read.mockResolvedValueOnce(finder(["a.png"])).mockResolvedValueOnce(finder(["b.png"]));
    clipboard.files.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    clipboard.grant.mockReturnValueOnce(firstGrant.promise);
    const one = readNativeAttachmentPaste(store);
    const two = readNativeAttachmentPaste(store);
    await vi.waitFor(() => expect(clipboard.grant).toHaveBeenCalledOnce());
    expect(clipboard.files).toHaveBeenCalledOnce();
    firstGrant.resolve([0]);
    await Promise.all([one, two]);
    expect(clipboard.grant.mock.calls).toEqual([[first.list, [0]], [second.list, [0]]]);
    expect(added()).toEqual(["a.png", "b.png"]);
  });

  it("lands a file copy and a later text paste in call order", async () => {
    const list = deferred<FileList | undefined>();
    clipboard.read.mockResolvedValueOnce(finder(["a.png"])).mockResolvedValueOnce(payload([], "CCO"));
    clipboard.files.mockReturnValueOnce(list.promise);
    const order: string[] = [];
    const one = readNativeAttachmentPaste(store).then(found => { order.push(found?.kind ?? "?"); });
    const two = readNativeAttachmentPaste(store).then(found => { order.push(found?.kind ?? "?"); });
    await vi.waitFor(() => expect(clipboard.read).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(order).toEqual([]);
    list.resolve(listOf(["/Users/me/a.png"]));
    await Promise.all([one, two]);
    expect(order).toEqual(["files", "text"]);
  });
});

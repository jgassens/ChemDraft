// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { attachmentPasteDecision, handleAttachmentPaste, PASTE_NOTHING, PASTE_READ_FAILURE, pasteNativeAttachment } from "./attachmentPaste";
import { assistantFileKind, type AssistantFile } from "./assistantFileTypes";
import type { AttachmentSource } from "./attachmentSources";
import { OverlayAttachments, type PrepareAttachment } from "./overlayAttachments";
import { deferred } from "../testSupport/deferred";

const clipboard = vi.hoisted(() => ({ read: vi.fn<() => Promise<ClipboardReadPayload>>() }));
vi.mock("../clipboard", async original => ({ ...await original<typeof import("../clipboard")>(), readClipboardPayload: clipboard.read }));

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
    ["an empty native clipboard", { plainText: "", richText: true, fileCount: 0 }, "none"]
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

  it.each([
    ["PNG is 26.0 MB; the limit is 25 MB."],
    ["the PNG could not be decoded: its image data is damaged."]
  ])("shows the clipboard's picture refusal: %s", async reason => {
    clipboard.read.mockResolvedValue({ types: ["public.png"], textItems: [],
      skippedImageItems: [{ type: "image/png", byteLength: 26 * 1024 * 1024, reason }] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe(`Couldn't paste the picture: ${reason}`);
  });

  it("uses the size metadata when an oversized picture has no separate reason", async () => {
    const mb = 1024 * 1024;
    clipboard.read.mockResolvedValue({ types: ["image/png"], textItems: [],
      skippedItems: [{ type: "image/png", byteLength: 26 * mb, limitBytes: 25 * mb, reason: "flavor" }] });
    await pasteNativeAttachment(store, field);
    expect(store.getSnapshot().notice).toBe('Couldn\'t paste: clipboard flavor "image/png" is too large (26.0 MB; the limit is 25 MB).');
  });

  it("holds Send for the native read, then includes the picture in that request", async () => {
    const reading = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValue(reading.promise);
    const pending = pasteNativeAttachment(store, field);
    expect(store.getSnapshot().blocked).toBe("Wait until the file has been read.");
    expect(store.begin("Draw")).toEqual({ ok: false, message: "Wait until the file has been read." });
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
    expect(store.getSnapshot().blocked).toBe("Wait until the file has been read.");
    await pending;
    expect(store.getSnapshot().blocked).toBeUndefined();
    expect(store.getSnapshot().notice).toBe(PASTE_READ_FAILURE);
  });

  it("drops a result whose store was disposed meanwhile", async () => {
    const reading = deferred<ClipboardReadPayload>();
    clipboard.read.mockReturnValue(reading.promise);
    const pending = pasteNativeAttachment(store, field);
    expect(store.getSnapshot().blocked).toBe("Wait until the file has been read.");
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
});

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectClipboardPayload } from "@chemdraft/clipboard-adapter";
import { MAX_IMAGE_OBJECT_BYTES } from "@chemdraft/chem-core";
import { clipboardPayloadFromDataTransfer, readClipboardPayload } from "./clipboard";
import { bytesToBase64 } from "./imageDrop/prepareDroppedImage";
import { damagedDropFixture, testPng } from "./imageDrop/pngTestImages";

const native = vi.hoisted(() => ({ desktop: false, invoke: vi.fn() }));
vi.mock("./window-manager", () => ({ isDesktopRuntime: () => native.desktop }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
const png = testPng({ width: 5, height: 4 });
const decodes = async (): Promise<void> => {};

/** A blob as a browser hands it out; jsdom's own Blob has no `text()`. */
function blob(type: string, data: string | Uint8Array): Blob {
  const result = new Blob([data as BlobPart], { type });
  const text = typeof data === "string" ? data : new TextDecoder().decode(data);
  return Object.assign(result, { text: async () => text });
}

/** One clipboard item; an `Error` in place of data is a format that cannot be read. */
function clipboardItem(formats: Record<string, string | Uint8Array | Error>) {
  return {
    types: Object.keys(formats),
    getType: vi.fn(async (type: string): Promise<Blob> => {
      const data = formats[type]!;
      if (data instanceof Error) throw data;
      return blob(type, data);
    })
  };
}

function stubClipboard(clipboard: { read?: unknown; readText?: unknown }, platform = "MacIntel"): void {
  vi.stubGlobal("navigator", { platform, userAgent: "", clipboard });
}

const reads = (formats: Record<string, string | Uint8Array | Error>) => vi.fn(async () => [clipboardItem(formats)]);
const refusal = () => new DOMException("Read permission denied.", "NotAllowedError");
const textOnly = (text: string) => ({ types: ["text/plain"], textItems: [{ type: "text/plain", text }] });

beforeEach(() => {
  native.desktop = false;
  native.invoke.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("reading the browser clipboard from the menu", () => {
  it("gives a PNG and an SVG as picture items, and the inspector takes the PNG", async () => {
    const readText = vi.fn(async () => "");
    stubClipboard({ read: reads({ "image/png": png, "image/svg+xml": SVG }), readText });
    const payload = await readClipboardPayload("macos", decodes);
    expect(payload).toEqual({
      types: ["image/png", "image/svg+xml"],
      textItems: [],
      imageItems: [
        { type: "image/png", bytesBase64: bytesToBase64(png) },
        { type: "image/svg+xml", bytesBase64: btoa(SVG) }
      ]
    });
    expect(inspectClipboardPayload(payload)).toMatchObject({ kind: "image", sourceType: "image/png" });
    expect(readText).not.toHaveBeenCalled();
  });

  it("gives an SVG alone as a picture", async () => {
    stubClipboard({ read: reads({ "image/svg+xml": SVG }) });
    const payload = await readClipboardPayload("macos", decodes);
    expect(payload.imageItems).toEqual([{ type: "image/svg+xml", bytesBase64: btoa(SVG) }]);
  });

  it("gives a text-only clipboard the payload it always had", async () => {
    stubClipboard({ read: reads({ "text/plain": "CCO" }), readText: vi.fn(async () => "CCO") });
    await expect(readClipboardPayload("macos", decodes)).resolves.toEqual(textOnly("CCO"));
  });

  it("gives text and a picture as a paste event gives them", async () => {
    const formats = { "text/plain": "caption", "text/html": "<p>caption</p>" };
    const read = reads({ ...formats, "image/png": png });
    stubClipboard({ read });
    const fromMenu = await readClipboardPayload("macos", decodes);
    const fromEvent = await clipboardPayloadFromDataTransfer({
      types: ["text/plain", "text/html", "image/png"],
      getData: (type: string) => (formats as Record<string, string>)[type] ?? "",
      files: [new File([png as BlobPart], "image.png", { type: "image/png" })]
    } as unknown as DataTransfer, decodes);
    expect(fromMenu).toEqual(fromEvent);
    // Chrome rewrites copied HTML unless asked for it as it was written, which is how a paste event has it.
    expect(read).toHaveBeenCalledExactlyOnceWith({ unsanitized: ["text/html"] });
  });

  it.each([
    ["macos", "Command+V"],
    ["windows", "Ctrl+V"],
    ["linux", "Ctrl+V"]
  ] as const)("says which keys to press on %s when reading is refused, and asks only once", async (platform, keys) => {
    const read = vi.fn(async () => { throw refusal(); });
    const readText = vi.fn(async () => "CCO");
    stubClipboard({ read, readText });
    await expect(readClipboardPayload(platform, decodes)).rejects.toThrow(`Press ${keys} to paste.`);
    expect(read).toHaveBeenCalledOnce();
    expect(readText).not.toHaveBeenCalled();
  });

  it.each([["MacIntel", "Command+V"], ["Win32", "Ctrl+V"]])("detects %s when no platform is passed", async (platform, keys) => {
    stubClipboard({ read: vi.fn(async () => { throw refusal(); }) }, platform);
    await expect(readClipboardPayload()).rejects.toThrow(`Press ${keys} to paste.`);
  });

  it("reads text when the browser has no read()", async () => {
    const readText = vi.fn(async () => "CCO");
    stubClipboard({ readText });
    await expect(readClipboardPayload("macos")).resolves.toEqual(textOnly("CCO"));
    expect(readText).toHaveBeenCalledOnce();
  });

  it("says which keys to press when the browser has only readText and refuses it", async () => {
    stubClipboard({ readText: vi.fn(async () => { throw refusal(); }) });
    await expect(readClipboardPayload("windows")).rejects.toThrow("Press Ctrl+V to paste.");
  });

  it("reads text when read() fails for another reason", async () => {
    const read = vi.fn(async () => { throw new DOMException("No valid data on clipboard.", "DataError"); });
    const readText = vi.fn(async () => "CCO");
    stubClipboard({ read, readText });
    await expect(readClipboardPayload("macos")).resolves.toEqual(textOnly("CCO"));
    expect(read).toHaveBeenCalledOnce();
    expect(readText).toHaveBeenCalledOnce();
  });

  it("gives an empty payload when there is nothing to read", async () => {
    stubClipboard({});
    await expect(readClipboardPayload("macos")).resolves.toEqual({ types: [], textItems: [] });
    stubClipboard({ read: vi.fn(async () => []) });
    await expect(readClipboardPayload("macos")).resolves.toEqual({ types: [], textItems: [] });
  });

  it("skips a picture above the limit with the paste event's reason", async () => {
    const bytes = new Uint8Array(MAX_IMAGE_OBJECT_BYTES + 1);
    stubClipboard({ read: reads({ "image/png": bytes }) });
    const decoder = vi.fn(decodes);
    const payload = await readClipboardPayload("macos", decoder);
    expect(payload).not.toHaveProperty("imageItems");
    expect(payload.skippedImageItems).toEqual([
      { type: "image/png", byteLength: bytes.length, reason: "PNG is 25.0 MB; the limit is 25 MB." }
    ]);
    expect(decoder).not.toHaveBeenCalled();
  });

  it("skips a PNG the webview cannot decode", async () => {
    stubClipboard({ read: reads({ "image/png": png }) });
    const payload = await readClipboardPayload("macos", async () => { throw new Error("bad picture"); });
    expect(payload).not.toHaveProperty("imageItems");
    expect(payload.skippedImageItems).toEqual([
      { type: "image/png", byteLength: png.length, reason: "the image data could not be decoded." }
    ]);
  });

  it("stops waiting for a PNG that never finishes decoding", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    stubClipboard({ read: reads({ "image/png": png }) });
    const decoder = vi.fn(() => new Promise<void>(() => {}));
    const result = readClipboardPayload("macos", decoder);
    await vi.waitFor(() => expect(decoder).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(5000);
    expect((await result).skippedImageItems).toMatchObject([{ reason: "the image data could not be decoded." }]);
  });

  it("skips a PNG with damaged image data that the webview accepts", async () => {
    const bytes = damagedDropFixture("r8-damaged.png");
    stubClipboard({ read: reads({ "image/png": bytes }) });
    const payload = await readClipboardPayload("macos", decodes);
    expect(payload).not.toHaveProperty("imageItems");
    expect(payload.skippedImageItems).toEqual([
      { type: "image/png", byteLength: bytes.length, reason: "the PNG could not be decoded: its image data is damaged." }
    ]);
  });

  it.each(["image/png", "text/html", "text/plain"])("keeps the others when %s cannot be read", async broken => {
    const formats: Record<string, string | Uint8Array | Error> = {
      "text/plain": "caption", "text/html": "<p>caption</p>", "image/png": png
    };
    formats[broken] = new Error("format unavailable");
    const readText = vi.fn(async () => "");
    stubClipboard({ read: reads(formats), readText });
    const payload = await readClipboardPayload("macos", decodes);
    expect(payload.textItems.map(item => item.type))
      .toEqual(["text/plain", "text/html"].filter(type => type !== broken));
    expect(payload.imageItems?.length ?? 0).toBe(broken === "image/png" ? 0 : 1);
    expect(payload).not.toHaveProperty("skippedImageItems");
    expect(readText).not.toHaveBeenCalled();
  });

  it("reads text when no offered format can be read", async () => {
    stubClipboard({ read: reads({ "text/plain": new Error("gone") }), readText: vi.fn(async () => "CCO") });
    await expect(readClipboardPayload("macos")).resolves.toEqual(textOnly("CCO"));
  });

  it("reports why when nothing on the clipboard can be read", async () => {
    stubClipboard({ read: reads({ "image/png": new Error("picture gone") }), readText: vi.fn(async () => "") });
    await expect(readClipboardPayload("macos")).rejects.toThrow("picture gone");
  });

  it("never calls navigator.clipboard in the desktop app", async () => {
    native.desktop = true;
    const read = vi.fn();
    const readText = vi.fn();
    stubClipboard({ read, readText });
    const payload = textOnly("CCO");
    native.invoke.mockResolvedValue(payload);
    await expect(readClipboardPayload()).resolves.toBe(payload);
    expect(native.invoke).toHaveBeenCalledExactlyOnceWith("read_clipboard_payload");
    expect(read).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
  });
});

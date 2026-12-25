// @vitest-environment jsdom
// A spectrum copied in the browser and pasted back is ordinary objects in one group, but only for the picture this
// tab itself copied; the clipboard carries nothing but the picture.
import { inflateSync } from "node:zlib";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatch, createCustomPageLayout, type ChemDraftDocument, type DocumentObject, type GraphicObject, type GroupObject } from "@chemdraft/chem-core";
import { pngWithPhysicalDensity } from "./clipboard";
import { createPhase4Document } from "./documentWorkflow";
import { testPng } from "./imageDrop/pngTestImages";
import { MainWindow } from "./MainWindow";
import { setNativePromptProvider } from "./nativePrompt";
import { forgetOwnPictureCopy } from "./ownPictureCopy";
import { butanolSpectrum, copyOf } from "./plugins/nmrSpectrumCopy.testUtils";
import { copySpectrumToClipboard } from "./plugins/spectrumExport";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "./window-manager";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const written = testPng({ width: 2040, height: 1122, imageData: data => data.fill(0) });
const copied = pngWithPhysicalDensity(written, 3 * 96);
// The same size and another picture: one pixel differs.
const elsewhere = testPng({ width: 2040, height: 1122, imageData: data => { data.fill(0); data[10] = 9; return data; } });

const bytesOf = (blob: Blob) => new Promise<Uint8Array<ArrayBuffer>>(resolve => {
  const reader = new FileReader();
  reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
  reader.readAsArrayBuffer(blob);
});

function stubPictureDecoder() {
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
    const bytes = await bytesOf(blob);
    const view = new DataView(bytes.buffer);
    const data: Uint8Array[] = [];
    for (let at = 8; at < bytes.length; at += 12 + view.getUint32(at)) {
      if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === "IDAT") data.push(bytes.subarray(at + 8, at + 8 + view.getUint32(at)));
    }
    return { width: view.getUint32(16), height: view.getUint32(20), data: inflateSync(Buffer.concat(data)), close() {} };
  });
  vi.stubGlobal("OffscreenCanvas", class {
    getContext() {
      let drawn: { data: Uint8Array } | undefined;
      return { drawImage: (bitmap: { data: Uint8Array }) => { drawn = bitmap; }, getImageData: () => ({ data: drawn!.data }) };
    }
  });
}

describe("pasting a spectrum ChemDraft copied, in the browser", () => {
  let container: HTMLDivElement;
  let root: Root;
  const read = vi.fn<() => Promise<unknown>>();
  const write = vi.fn(async (_items: unknown) => undefined);
  const originalDecode = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "decode");
  const clipboardOf = (bytes: Uint8Array) => [{ types: ["image/png"], getType: async () => new Blob([new Uint8Array(bytes)], { type: "image/png" }) }];

  beforeEach(() => {
    window.history.replaceState(null, "", "/?agentBridge=1");
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("ClipboardItem", class { constructor(readonly contents: unknown) {} });
    read.mockReset().mockResolvedValue(clipboardOf(written));
    write.mockClear();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read, write, writeText: vi.fn(async () => undefined) } });
    Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: async () => undefined });
    stubPictureDecoder();
    forgetOwnPictureCopy();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "clipboard");
    if (originalDecode) Object.defineProperty(HTMLImageElement.prototype, "decode", originalDecode);
    else Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
  });

  function widePage(): ChemDraftDocument {
    const document = createPhase4Document("Spectrum");
    return applyPatch(document, { op: "updatePageLayout", pageId: document.pages[0]!.id, layout: createCustomPageLayout(1200, 900, "css-px") });
  }

  async function mount(initialDocument: ChemDraftDocument) {
    await act(async () => root.render(<MainWindow initialDocument={initialDocument} shortcutPlatform="macos"
      initialActiveToolCommandId="tool.select" initialCrosshairsVisible={false}
      initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} />));
  }

  const objects = (): DocumentObject[] => window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!.objects;
  const groups = () => objects().filter((object): object is GroupObject => object.type === "group");
  const pictures = () => objects().filter((object): object is GraphicObject => object.type === "graphic" && object.graphicKind === "image");

  async function copySpectrum() {
    const copy = copyOf(butanolSpectrum());
    const blob = Object.assign(new Blob([new Uint8Array(copied)], { type: "image/png" }),
      { arrayBuffer: async () => new Uint8Array(copied).buffer });
    await act(async () => {
      await expect(copySpectrumToClipboard("<svg/>", async () => blob, copy.selectionText)).resolves.toBe("image");
    });
    return copy;
  }

  const command = (commandId: string) => act(async () => {
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } }));
  });
  const settled = (check: () => void) => act(async () => { await vi.waitFor(check); });

  it("gives one group of ordinary objects, selected, in one Undo step", async () => {
    await mount(widePage());
    const copy = await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    expect(pictures()).toHaveLength(0);
    expect(objects()).toHaveLength(copy.selection!.objects.length);
    expect(window.__CHEMDRAFT_AGENT__!.snapshot().document.selection.objectIds).toEqual([groups()[0]!.id]);
    expect(groups()[0]!.width).toBe(680);
    await command("edit.undo");
    await settled(() => expect(objects()).toHaveLength(0));
    await command("edit.redo");
    await settled(() => expect(groups()).toHaveLength(1));
  });

  it("is scaled to exactly the width between the margins of a page narrower than the picture", async () => {
    await mount(createPhase4Document("Narrow"));
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    const page = window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!;
    const between = page.width - page.margin.left - page.margin.right;
    expect(between).toBeLessThan(680);
    const frames = objects().filter(object => object.type !== "group");
    const left = Math.min(...frames.filter(object => object.type === "graphic" && object.graphicKind === "line").map(object => object.x));
    expect(groups()[0]!.width).toBeCloseTo(between, 6);
    expect(left).toBeGreaterThanOrEqual(0);
  });

  it("puts nothing of ChemDraft's own on the clipboard beside the picture", async () => {
    await mount(widePage());
    const copy = await copySpectrum();
    expect(write).toHaveBeenCalledOnce();
    const items = (write.mock.calls[0]![0] as { contents: Record<string, unknown> }[])[0]!.contents;
    expect(Object.keys(items).sort()).toEqual(["image/png"]);
    expect(JSON.stringify(Object.values(items))).not.toContain(copy.selection!.objects[0]!.id);
  });

  it("pastes only the picture in another tab or after a reload, which have no record of the copy", async () => {
    await mount(widePage());
    await copySpectrum();
    forgetOwnPictureCopy();
    await command("clipboard.paste");
    await settled(() => expect(pictures()).toHaveLength(1));
    expect(groups()).toHaveLength(0);
  });

  it("pastes a picture from elsewhere of the same size as a picture", async () => {
    // As wide as the copied one, which is wider than the page, so a picture from elsewhere asks what to do with the page.
    const restorePrompt = setNativePromptProvider(async () => "keep");
    try {
      await mount(widePage());
      await copySpectrum();
      read.mockResolvedValue(clipboardOf(elsewhere));
      await command("clipboard.paste");
      await settled(() => expect(pictures()).toHaveLength(1));
      expect(groups()).toHaveLength(0);
    } finally { restorePrompt(); }
  });
});

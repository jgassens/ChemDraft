// @vitest-environment jsdom
import { inflateSync } from "node:zlib";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatch, createCustomPageLayout, type ChemDraftDocument, type GraphicObject } from "@chemdraft/chem-core";
import { pngWithPhysicalDensity } from "./clipboard";
import { createPhase4Document, insertNativeSingleBondMolecule } from "./documentWorkflow";
import { testPng } from "./imageDrop/pngTestImages";
import { MainWindow } from "./MainWindow";
import { setNativePromptProvider } from "./nativePrompt";
import { copySpectrumToClipboard } from "./plugins/spectrumExport";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "./window-manager";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A 680 by 374 picture at three times its size, as the NMR window draws it. */
const written = testPng({ width: 2040, height: 1122, imageData: data => data.fill(0) });
const copied = pngWithPhysicalDensity(written, 3 * 96);

const bytesOf = (blob: Blob) => new Promise<Uint8Array<ArrayBuffer>>(resolve => {
  const reader = new FileReader();
  reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
  reader.readAsArrayBuffer(blob);
});

/** Stands in for the browser's picture decoder: the inflated image data serves as the pixels. */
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

describe("pasting a picture ChemDraft copied, in the browser", () => {
  let container: HTMLDivElement;
  let root: Root;
  const read = vi.fn<() => Promise<unknown>>();
  const originalDecode = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "decode");

  beforeEach(() => {
    window.history.replaceState(null, "", "/?agentBridge=1");
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("ClipboardItem", class { constructor(readonly contents: unknown) {} });
    read.mockReset().mockResolvedValue([{ types: ["image/png"],
      getType: async () => new Blob([new Uint8Array(written)], { type: "image/png" }) }]);
    Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { read, write: vi.fn(async () => undefined), writeText: vi.fn(async () => undefined) } });
    Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: async () => undefined });
    stubPictureDecoder();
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
    return applyPatch(document, { op: "updatePageLayout", pageId: document.pages[0]!.id,
      layout: createCustomPageLayout(1200, 900, "css-px") });
  }

  async function mount(initialDocument: ChemDraftDocument) {
    await act(async () => root.render(<MainWindow initialDocument={initialDocument} shortcutPlatform="macos"
      initialActiveToolCommandId="tool.select" initialCrosshairsVisible={false}
      initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} />));
  }

  const objects = () => window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!.objects;
  const pictures = () => objects().filter((object): object is GraphicObject => object.type === "graphic");
  const status = () => container.querySelector("[data-status-message]")?.textContent;

  async function copySpectrum() {
    const blob = Object.assign(new Blob([new Uint8Array(copied)], { type: "image/png" }),
      { arrayBuffer: async () => new Uint8Array(copied).buffer });
    await act(async () => {
      await expect(copySpectrumToClipboard("<svg/>", async () => blob)).resolves.toBe("image");
    });
  }

  function copySelection() {
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: vi.fn() } });
    act(() => { window.dispatchEvent(event); });
  }

  const menuPaste = () => act(async () => {
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "clipboard.paste" } }));
  });

  async function keyboardPaste(files: File[]) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { types: files.length ? ["Files"] : [], getData: () => "", files } });
    await act(async () => { window.dispatchEvent(event); });
  }

  const settled = (check: () => void) => act(async () => { await vi.waitFor(check); });

  it.each(["Edit > Paste", "keyboard"])("%s gives it its copied size", async way => {
    await mount(widePage());
    await copySpectrum();
    if (way === "keyboard") await keyboardPaste([new File([new Uint8Array(written)], "image.png", { type: "image/png" })]);
    else await menuPaste();
    await settled(() => expect(pictures()).toHaveLength(1));
    expect([pictures()[0]!.width, pictures()[0]!.height].map(Math.round)).toEqual([680, 374]);
  });

  it.each(["Edit > Paste", "keyboard"])("%s keeps a wide picture from elsewhere at its size and asks about the page", async way => {
    const ask = vi.fn(async () => "keep");
    const restorePrompt = setNativePromptProvider(ask);
    try {
      const foreign = testPng({ width: 3000, height: 1000, colourType: 0, bitDepth: 1 });
      read.mockResolvedValue([{ types: ["image/png"],
        getType: async () => new Blob([new Uint8Array(foreign)], { type: "image/png" }) }]);
      await mount(createPhase4Document("Foreign"));
      await copySpectrum();
      if (way === "keyboard") await keyboardPaste([new File([new Uint8Array(foreign)], "image.png", { type: "image/png" })]);
      else await menuPaste();
      await settled(() => expect(pictures()).toHaveLength(1));
      expect([pictures()[0]!.width, pictures()[0]!.height]).toEqual([3000, 1000]);
      expect(ask).toHaveBeenCalledOnce();
    } finally { restorePrompt(); }
  });

  it("puts a picture narrowed to the printable width between the margins", async () => {
    await mount(createPhase4Document("Narrow"));
    await copySpectrum();
    await menuPaste();
    await settled(() => expect(pictures()).toHaveLength(1));
    const page = window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!;
    expect(pictures()[0]!.width).toBe(page.width - page.margin.left - page.margin.right);
    expect(pictures()[0]!.x).toBe(page.margin.left);
    expect(pictures()[0]!.width / pictures()[0]!.height).toBeCloseTo(2040 / 1122, 6);
  });

  it("keeps a narrowed picture on the page when it steps aside in a scrolled view", async () => {
    const empty = createPhase4Document("Scrolled");
    const { width } = empty.pages[0]!;
    await mount(insertNativeSingleBondMolecule(empty, { x: width / 2, y: 400 }));
    // A 400 by 300 view with the page point (100, 400) in its middle.
    const rect = (left: number, top: number, w: number, h: number) =>
      () => ({ x: left, y: top, left, top, right: left + w, bottom: top + h, width: w, height: h, toJSON: () => ({}) }) as DOMRect;
    const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
    canvas.getBoundingClientRect = rect(0, 0, 400, 300);
    Object.defineProperties(canvas, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
    container.querySelector<HTMLElement>(".page")!.getBoundingClientRect = rect(100, -250, width, empty.pages[0]!.height);
    await copySpectrum();
    await menuPaste();
    await settled(() => expect(pictures()).toHaveLength(1));
    expect(pictures()[0]!.x).toBeGreaterThanOrEqual(0);
    expect(pictures()[0]!.x + pictures()[0]!.width).toBeLessThanOrEqual(width);
  });

  it("shows the refusal, not an older selection, when reading is refused after a spectrum copy", async () => {
    await mount(insertNativeSingleBondMolecule(widePage(), { x: 300, y: 300 }));
    const before = objects().length;
    copySelection();
    await copySpectrum();
    read.mockRejectedValue(new DOMException("Read permission denied.", "NotAllowedError"));
    await menuPaste();
    await settled(() => expect(status()).toContain("Press Command+V to paste."));
    expect(objects()).toHaveLength(before);
    await keyboardPaste([]);
    expect(objects()).toHaveLength(before);
  });

  it("still pastes the copied selection when reading is refused", async () => {
    await mount(insertNativeSingleBondMolecule(widePage(), { x: 300, y: 300 }));
    const before = objects().length;
    await copySpectrum();
    copySelection();
    read.mockRejectedValue(new DOMException("Read permission denied.", "NotAllowedError"));
    await menuPaste();
    await settled(() => expect(objects().length).toBeGreaterThan(before));
    expect(pictures()).toHaveLength(0);
  });
});

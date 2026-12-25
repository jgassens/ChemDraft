// @vitest-environment jsdom
// A spectrum copied in the browser and pasted back is ordinary objects in one group, but only for the picture this
// tab itself copied; the clipboard carries nothing but the picture.
import { inflateSync } from "node:zlib";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatch, createCustomPageLayout, type ChemDraftDocument, type DocumentObject, type GraphicObject, type GroupObject } from "@chemdraft/chem-core";
import { pngWithPhysicalDensity } from "./clipboard";
import { createPhase4Document, insertNativeSingleBondMolecule } from "./documentWorkflow";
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

  // A 400 by 300 view of the page, shown with its top left corner at (pageLeft, pageTop) on the screen.
  const rect = (left: number, top: number, width: number, height: number) =>
    () => ({ x: left, y: top, left, top, right: left + width, bottom: top + height, width, height, toJSON: () => ({}) }) as DOMRect;
  function showView(pageLeft: number, pageTop: number) {
    const page = window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!;
    const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
    canvas.getBoundingClientRect = rect(0, 0, 400, 300);
    Object.defineProperties(canvas, { clientWidth: { configurable: true, value: 400 }, clientHeight: { configurable: true, value: 300 } });
    container.querySelector<HTMLElement>(".page")!.getBoundingClientRect = rect(pageLeft, pageTop, page.width, page.height);
    // The page point in the middle of the view.
    return { x: 200 - pageLeft, y: 150 - pageTop };
  }
  const pointerAt = (x: number, y: number) => act(async () => {
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }));
  });
  const centreOf = (group: GroupObject) => ({ x: group.x + group.width / 2, y: group.y + group.height / 2 });

  it("is scaled to exactly the width between the margins of a page narrower than the picture, its left edge on the margin", async () => {
    await mount(createPhase4Document("Narrow"));
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    const page = window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!;
    const between = page.width - page.margin.left - page.margin.right;
    expect(between).toBeLessThan(680);
    const group = groups()[0]!;
    expect(group.width).toBeCloseTo(between, 6);
    expect(group.x).toBeCloseTo(page.margin.left, 6);
    expect(group.y).toBeGreaterThanOrEqual(0);
    expect(group.y + group.height).toBeLessThanOrEqual(page.height);
  });

  it("lands in the middle of the view, where its picture would, with no pointer over the canvas", async () => {
    await mount(widePage());
    const middle = showView(-300, -400);
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    expect(groups()[0]!.width).toBe(680);
    expect(centreOf(groups()[0]!).x).toBeCloseTo(middle.x, 3);
    expect(centreOf(groups()[0]!).y).toBeCloseTo(middle.y, 3);
  });

  it("lands in the middle of the view in a view scrolled down a page, with a pointer over the canvas too", async () => {
    await mount(createPhase4Document("Scrolled"));
    const page = window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!;
    const between = page.width - page.margin.left - page.margin.right;
    const middle = showView(60, -(page.height - 400));
    await copySpectrum();
    await pointerAt(50, 40);
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    const group = groups()[0]!;
    // Narrowed: between the margins in x, the view's middle in y.
    expect(group.x).toBeCloseTo(page.margin.left, 6);
    expect(group.width).toBeCloseTo(between, 6);
    expect(centreOf(group).y).toBeCloseTo(middle.y, 3);
    expect(group.y + group.height).toBeLessThanOrEqual(page.height);
  });

  it("is not aimed at the pointer on a page with room", async () => {
    await mount(widePage());
    const middle = showView(-300, -400);
    await copySpectrum();
    await pointerAt(30, 20);
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    expect(centreOf(groups()[0]!).x).toBeCloseTo(middle.x, 3);
    expect(centreOf(groups()[0]!).y).toBeCloseTo(middle.y, 3);
  });

  it("stays on the page when the middle of the view is beyond its edge", async () => {
    await mount(widePage());
    showView(300, 700);
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    const group = groups()[0]!;
    expect(group.x).toBeGreaterThanOrEqual(0);
    expect(group.y).toBeGreaterThanOrEqual(0);
    expect(group.x + group.width).toBeLessThanOrEqual(1200);
    expect(group.y + group.height).toBeLessThanOrEqual(900);
  });

  it("puts a second paste of the same copy beside the first, not on it", async () => {
    await mount(widePage());
    showView(-300, -400);
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(2));
    const [first, second] = groups();
    expect(Math.abs(first!.x - second!.x) + Math.abs(first!.y - second!.y)).toBeGreaterThan(1);
    expect(second!.x).toBeGreaterThanOrEqual(0);
    expect(second!.y).toBeGreaterThanOrEqual(0);
    expect(second!.x + second!.width).toBeLessThanOrEqual(1200);
    expect(second!.y + second!.height).toBeLessThanOrEqual(900);
    expect(new Set(objects().map(object => object.id)).size).toBe(objects().length);
  });

  it("puts a second narrowed paste on the page, not on the first, with the margin kept for the first", async () => {
    await mount(createPhase4Document("Narrow"));
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(2));
    const [first, second] = groups();
    const page = window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!;
    expect(first!.x).toBeCloseTo(page.margin.left, 6);
    expect(Math.abs(first!.x - second!.x) + Math.abs(first!.y - second!.y)).toBeGreaterThan(1);
    expect(second!.x).toBeGreaterThanOrEqual(0);
    expect(second!.x + second!.width).toBeLessThanOrEqual(page.width);
  });

  it("places an ordinary copied selection as it always was: beside its source, whatever the view", async () => {
    await mount(insertNativeSingleBondMolecule(widePage(), { x: 300, y: 300 }));
    showView(-300, -400);
    const sourceAtoms = () => objects().flatMap(object => object.type === "molecule" ? [object.atoms.map(atom => ({ x: atom.x, y: atom.y }))] : []);
    const [source] = sourceAtoms();
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: vi.fn() } });
    act(() => { window.dispatchEvent(event); });
    read.mockRejectedValue(new DOMException("Read permission denied.", "NotAllowedError"));
    await command("clipboard.paste");
    await settled(() => expect(sourceAtoms()).toHaveLength(2));
    const pasted = sourceAtoms()[1]!;
    expect(pasted).toHaveLength(source!.length);
    pasted.forEach((atom, index) => {
      expect(atom.x - source![index]!.x).toBeCloseTo(24, 6);
      expect(atom.y - source![index]!.y).toBeCloseTo(24, 6);
    });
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

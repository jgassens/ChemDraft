// @vitest-environment jsdom
// A spectrum copied in the browser and pasted back is ordinary objects in one group, but only for the picture this
// tab itself copied; the clipboard carries nothing but the picture.
import { inflateSync } from "node:zlib";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatch, createCustomPageLayout, type ChemDraftDocument, type DocumentObject, type GraphicObject, type GroupObject } from "@chemdraft/chem-core";
import { pngWithPhysicalDensity } from "./clipboard";
import { createNativeArtGraphicObject, createPhase4Document, documentObjectInteractionBounds, insertNativeSingleBondMolecule } from "./documentWorkflow";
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

  // A view of the page (400 by 300 unless given), shown with its top left corner at (pageLeft, pageTop) on the screen.
  const rect = (left: number, top: number, width: number, height: number) =>
    () => ({ x: left, y: top, left, top, right: left + width, bottom: top + height, width, height, toJSON: () => ({}) }) as DOMRect;
  function showView(pageLeft: number, pageTop: number, viewWidth = 400, viewHeight = 300) {
    const page = window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!;
    const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
    canvas.getBoundingClientRect = rect(0, 0, viewWidth, viewHeight);
    Object.defineProperties(canvas, { clientWidth: { configurable: true, value: viewWidth }, clientHeight: { configurable: true, value: viewHeight } });
    container.querySelector<HTMLElement>(".page")!.getBoundingClientRect = rect(pageLeft, pageTop, page.width, page.height);
    // The page point in the middle of the view.
    return { x: viewWidth / 2 - pageLeft, y: viewHeight / 2 - pageTop };
  }
  const pointerAt = (x: number, y: number) => act(async () => {
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }));
  });
  type Box = { x: number; y: number; width: number; height: number };
  const overlap = (a: Box, b: Box) =>
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1e-6;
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

  it("puts a second narrowed paste between the margins, below or above the first, with the margin kept for the first", async () => {
    // A page tall enough for two spectra, one above the other, and narrower than the picture.
    const narrow = createPhase4Document("Narrow");
    await mount(applyPatch(narrow, { op: "updatePageLayout", pageId: narrow.pages[0]!.id,
      layout: createCustomPageLayout(narrow.pages[0]!.width, 1600, "css-px") }));
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(2));
    const [first, second] = groups();
    const page = window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!;
    const between = page.width - page.margin.left - page.margin.right;
    expect(first!.x).toBeCloseTo(page.margin.left, 6);
    expect(first!.width).toBeCloseTo(between, 6);
    // The page between the margins is exactly as wide as the spectrum, so the second one only moves up or down.
    expect(second!.x).toBeCloseTo(page.margin.left, 6);
    expect(second!.x + second!.width).toBeLessThanOrEqual(page.width - page.margin.right + 1e-6);
    expect(overlap(first!, second!)).toBe(false);
    expect(second!.y).toBeGreaterThanOrEqual(0);
    expect(second!.y + second!.height).toBeLessThanOrEqual(page.height);
  });

  const moleculeFrame = (): Box => {
    const molecule = objects().find(object => object.type === "molecule")!;
    return documentObjectInteractionBounds(molecule, [molecule]);
  };

  it("lands wholly above or below a structure in the middle of the view, and the second in the free half", async () => {
    const page = createPhase4Document("Letter").pages[0]!;
    await mount(insertNativeSingleBondMolecule(createPhase4Document("Letter"), { x: page.width / 2 - 20, y: page.height / 2 }));
    showView(0, 0, page.width, page.height);
    const molecule = moleculeFrame();
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    const [first] = groups();
    expect(overlap(first!, molecule), "the first spectrum is not drawn over the structure").toBe(false);
    expect(first!.y + first!.height <= molecule.y || first!.y >= molecule.y + molecule.height).toBe(true);
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(2));
    const [, second] = groups();
    expect(overlap(second!, molecule)).toBe(false);
    expect(overlap(second!, first!), "the second spectrum is not drawn over the first").toBe(false);
    // One above the structure, one below it.
    expect((first!.y < molecule.y) !== (second!.y < molecule.y)).toBe(true);
    for (const group of [first!, second!]) {
      expect(group.x).toBeCloseTo(page.margin.left, 6);
      expect(group.y).toBeGreaterThanOrEqual(0);
      expect(group.y + group.height).toBeLessThanOrEqual(page.height);
    }
  });

  it("uses the free space in view when the view is scrolled down a page", async () => {
    const page = createPhase4Document("Letter").pages[0]!;
    const viewHeight = 600;
    await mount(insertNativeSingleBondMolecule(createPhase4Document("Letter"), { x: page.width / 2 - 20, y: 800 }));
    // The view shows the page from 500 down, and the structure stands in the middle of it.
    showView(0, -500, page.width, viewHeight);
    const molecule = moleculeFrame();
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    const [group] = groups();
    expect(overlap(group!, molecule)).toBe(false);
    // At least half of it is in view.
    const shown = Math.min(group!.y + group!.height, page.height) - Math.max(group!.y, 500);
    expect(shown).toBeGreaterThanOrEqual(group!.height / 2);
    expect(group!.x).toBeCloseTo(page.margin.left, 6);
  });

  it("falls back to the middle of the view when a page is full", async () => {
    const page = createPhase4Document("Letter").pages[0]!;
    const blank = createPhase4Document("Full");
    const pageId = blank.pages[0]!.id;
    const cover = { ...createNativeArtGraphicObject(blank, { x: 0, y: 0 }, "tool.art.rect")!, id: "cover", x: 0, y: 0, width: page.width, height: page.height };
    await mount(applyPatch(blank, { op: "addObject", pageId, object: cover }));
    const middle = showView(0, 0, page.width, page.height);
    await copySpectrum();
    await command("clipboard.paste");
    await settled(() => expect(groups()).toHaveLength(1));
    const [group] = groups();
    expect(group!.x).toBeCloseTo(page.margin.left, 6);
    expect(centreOf(group!).y).toBeCloseTo(middle.y, 3);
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

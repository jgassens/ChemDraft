// @vitest-environment jsdom
// Copying a selection that holds a picture: the selection goes on the clipboard at once (so a paste meanwhile
// pastes this copy), and the full set follows when the picture is rendered, only while the clipboard still
// holds this copy. The clipboard here is a fake that behaves as the native command does: an ordinary write
// replaces it, and a write with `onlyIfStillThisCopy` replaces it only while its private item is the one held.
import { applyPatches, createImageGraphicObject, type GraphicObject } from "@chemdraft/chem-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "./MainWindow";
import {
  CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, createPhase4Document, createSelectionClipboardPayload,
  insertNativeSingleBondMolecule, insertNativeTextObject, serializeSelectionClipboardPayload,
  type ChemDraftSelectionClipboardPayload
} from "./documentWorkflow";
import { readClipboardPayload, writeClipboardItems, type ClipboardWriteItem, type ClipboardWriteResult } from "./clipboard";
import { selectionClipboardImageItems } from "./selectionClipboard";
import { DOM_COMMAND_EVENT, type QuitFlushPhase } from "./window-manager";
import { testPng } from "./imageDrop/pngTestImages";
import { MemoryStorage } from "./testSupport/memoryStorage";

const native = vi.hoisted(() => ({
  desktop: false,
  quitFlush: undefined as undefined | ((phase: QuitFlushPhase, requestId: number) => Promise<void>),
  quit: vi.fn()
}));
vi.mock("./window-manager", async original => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => native.desktop,
  listToolsetWindowStates: async () => [],
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => undefined,
  loadToolsetLayoutState: async () => undefined,
  setToolbarsMenu: async () => {},
  listenForQuitFlushRequest: async (handler: NonNullable<typeof native.quitFlush>) => {
    native.quitFlush = handler; return () => { native.quitFlush = undefined; };
  },
  listenForQuitPromptRequest: async () => () => {},
  listenForQuitSettings: async () => () => {},
  setQuitPromptEnabled: async () => {},
  prepareQuitPrompt: async () => true,
  resumeQuitAfterPrompt: async () => true,
  reportQuitPromptShowing: async () => true,
  cancelQuit: async () => "cancelled",
  confirmQuitAfterFlush: native.quit,
  confirmPromptedQuit: native.quit
}));
vi.mock("./clipboard", async original => ({
  ...await original<typeof import("./clipboard")>(),
  readClipboardPayload: vi.fn(), writeClipboardItems: vi.fn(), writeClipboardText: vi.fn(async () => true)
}));
vi.mock("./selectionClipboard", () => ({ selectionClipboardImageItems: vi.fn() }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COPYING = "Copying picture…";
const SKIPPED = "The picture could not be copied for other programs, because the clipboard changed or did not answer.";
const WARNING_READ = { types: ["chemical/x-mdl-molfile"], textItems: [],
  skippedItems: [{ type: "chemical/x-mdl-molfile", byteLength: 70_000_000, limitBytes: 64 * 1024 * 1024, chemistry: true }] };
const failed = (reason: string) => `The picture could not be copied for other programs: ${reason} Pasting it in ChemDraft still works.`;

type Items = readonly ClipboardWriteItem[];
const privateText = (items: Items | undefined) =>
  items?.flatMap(item => item.type === CHEMDRAFT_SELECTION_CLIPBOARD_TYPE && "text" in item ? [item.text] : [])[0];
const types = (items: Items | undefined) => items?.map(item => item.type);

/** A render the test finishes when it likes. */
interface PendingRender { payload: ChemDraftSelectionClipboardPayload; resolve(): void; reject(error: Error): void }

describe.each(["macos", "windows", "linux"] as const)("MainWindow picture copy on %s", platform => {
  let container: HTMLDivElement;
  let root: Root;
  let clipboard: { items: Items | undefined };
  let renders: PendingRender[];

  // A selection of pictures: the first one is selected, the rest sit beside it.
  function pictures(count = 1) {
    let document = createPhase4Document();
    const pageId = document.pages[0]!.id;
    for (let index = 0; index < count; index += 1) {
      const picture = { ...createImageGraphicObject({ id: `picture-${index + 1}`, mimeType: "image/png", center: { x: 0, y: 0 },
        dataBase64: Buffer.from(testPng({ width: 16, height: 8 })).toString("base64") }),
        x: 100 + index * 300, y: 100, width: 160, height: 80 };
      document = applyPatches(document, [{ op: "addObject", pageId, object: picture }]);
    }
    return { ...document, selection: { ...document.selection, objectIds: ["picture-1"] } };
  }
  const fullSet = (payload: ChemDraftSelectionClipboardPayload): { items: ClipboardWriteItem[]; warnings: string[] } => ({
    items: [
      { type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, text: serializeSelectionClipboardPayload(payload), required: true },
      { type: "image/png", bytes: Uint8Array.from([137, 80]), required: true },
      { type: "image/svg+xml", text: "<svg/>", required: false }
    ],
    warnings: []
  });
  /** The native command: an ordinary write replaces the clipboard; a conditional one only while it holds the same copy. */
  const nativeWrite = async (items: Items, options?: { onlyIfStillThisCopy?: boolean }): Promise<ClipboardWriteResult> => {
    if (options?.onlyIfStillThisCopy && (privateText(items) === undefined || privateText(items) !== privateText(clipboard.items))) {
      return { ok: false, written: [], failed: [], warnings: [], skipped: true };
    }
    clipboard.items = items;
    return { ok: true, written: items.map(item => item.type), failed: [], warnings: [] };
  };

  beforeEach(() => {
    native.desktop = false;
    native.quit.mockReset();
    window.history.replaceState(null, "", "/?agentBridge=1");
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    clipboard = { items: undefined };
    renders = [];
    vi.mocked(writeClipboardItems).mockReset().mockImplementation(nativeWrite);
    vi.mocked(readClipboardPayload).mockReset().mockImplementation(async () => ({
      types: (clipboard.items ?? []).map(item => item.type),
      textItems: (clipboard.items ?? []).flatMap(item => "text" in item ? [{ type: item.type, text: item.text }] : [])
    }));
    vi.mocked(selectionClipboardImageItems).mockReset().mockImplementation((_source, payload) =>
      new Promise<Awaited<ReturnType<typeof selectionClipboardImageItems>>>((resolve, reject) => {
        renders.push({ payload, resolve: () => resolve(fullSet(payload)), reject });
      }));
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => {
    native.desktop = false;
    await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/"); delete window.__CHEMDRAFT_AGENT__;
  });

  async function mount(drawing = pictures(), desktopFromStart = false) {
    native.desktop = desktopFromStart;
    await act(async () => root.render(<MainWindow initialDocument={drawing} shortcutPlatform={platform}
      initialActiveToolCommandId="tool.select" initialCrosshairsVisible={false}
      initialPaletteMode="hidden" initialRulersVisible={false} nativePalette />));
    native.desktop = true;
    return drawing;
  }
  async function command(commandId: string) {
    await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
  }
  const finish = (index: number) => act(async () => { renders[index]!.resolve(); });
  const status = () => container.querySelector('[role="status"]')?.textContent ?? "";
  const objects = () => window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!.objects;
  const pasted = () => objects().filter((object): object is GraphicObject => object.type === "graphic");
  const calls = () => vi.mocked(writeClipboardItems).mock.calls;

  it("puts the selection on the clipboard first, then the full set once the picture is rendered", async () => {
    const drawing = await mount();
    const payload = createSelectionClipboardPayload(drawing)!;
    await command("clipboard.copy");
    // Before the render finishes: the one write, the selection alone, no flag; the status says a copy is being made.
    expect(calls()).toHaveLength(1);
    expect(calls()[0]![0]).toEqual([{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, text: serializeSelectionClipboardPayload(payload) }]);
    expect(calls()[0]).toHaveLength(1);
    expect(status()).toBe(COPYING);
    expect(privateText(clipboard.items)).toBe(serializeSelectionClipboardPayload(payload));
    expect(selectionClipboardImageItems).toHaveBeenCalledExactlyOnceWith(expect.anything(), payload, platform);

    await finish(0);
    expect(calls()).toHaveLength(2);
    expect(calls()[1]).toEqual([fullSet(payload).items, { onlyIfStillThisCopy: true }]);
    expect(types(clipboard.items)).toEqual([CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, "image/png", "image/svg+xml"]);
    expect(status()).toBe("Copied ChemDraft selection");
    // The selection was on the clipboard before the rendering began, and the full set after it ended.
    const [quick, full] = vi.mocked(writeClipboardItems).mock.invocationCallOrder;
    expect(quick).toBeLessThan(vi.mocked(selectionClipboardImageItems).mock.invocationCallOrder[0]!);
    expect(full).toBeGreaterThan(vi.mocked(selectionClipboardImageItems).mock.invocationCallOrder[0]!);
  });

  it("gives the notices of the full write with the copied status", async () => {
    await mount();
    await command("clipboard.copy");
    vi.mocked(writeClipboardItems).mockImplementation(async (items, options) => {
      const result = await nativeWrite(items, options);
      return { ...result, warnings: ["Dropped optional image/svg+xml"] };
    });
    await finish(0);
    expect(status()).toBe("Copied ChemDraft selection; Dropped optional image/svg+xml");
  });

  it("pastes the picture once for a paste between the writes, and the next paste steps on", async () => {
    await mount();
    const [original] = pasted();
    await command("clipboard.copy");
    await command("clipboard.paste");
    expect(pasted()).toHaveLength(2);
    const first = pasted()[1]!;
    expect(first.x).not.toBe(original!.x);

    await finish(0);
    // The full write is not a second paste, and it did not start the paste run over.
    expect(calls()).toHaveLength(2);
    expect(pasted()).toHaveLength(2);
    await command("clipboard.paste");
    expect(pasted()).toHaveLength(3);
    const second = pasted()[2]!;
    // One step of 24 units each, from where the first paste stood.
    expect([first.x - original!.x, first.y - original!.y]).toEqual([24, 24]);
    expect([second.x - first.x, second.y - first.y]).toEqual([24, 24]);
  });

  it("leaves the clipboard, the copy and the paste run alone when the full write finds another copy", async () => {
    await mount();
    const [original] = pasted();
    await command("clipboard.copy");
    await command("clipboard.paste");
    const first = pasted()[1]!;
    expect([first.x - original!.x, first.y - original!.y]).toEqual([24, 24]);
    // Another program takes the clipboard, and nothing is on it that ChemDraft can paste.
    clipboard.items = undefined;
    expect(status()).toBe("Pasted ChemDraft selection");
    await finish(0);
    expect(calls()).toHaveLength(2);
    expect(calls()[1]![1]).toEqual({ onlyIfStillThisCopy: true });
    expect(clipboard.items).toBeUndefined();
    // What the paste said stands: the skipped copy changes no status something newer set.
    expect(status()).toBe("Pasted ChemDraft selection");
    // The copy stays pasteable in ChemDraft, and the run steps on where the first paste left it.
    await command("clipboard.paste");
    expect(pasted()).toHaveLength(3);
    const second = pasted()[2]!;
    expect([second.x - first.x, second.y - first.y]).toEqual([24, 24]);
    expect(calls()).toHaveLength(2);
  });

  it("says why the picture was not copied for other programs when the full write finds another copy", async () => {
    await mount();
    await command("clipboard.copy");
    const other: Items = [{ type: "text/plain", text: "from another program" }];
    clipboard.items = other;
    expect(status()).toBe(COPYING);
    await finish(0);
    expect(calls()).toHaveLength(2);
    expect(clipboard.items).toBe(other);
    expect(status()).toBe(SKIPPED);
    // It still pastes in ChemDraft, from the clipboard's own copy of the selection or the one kept here.
    clipboard.items = undefined;
    await command("clipboard.paste");
    expect(pasted()).toHaveLength(2);
  });

  it("keeps whatever status something else set when the full write is skipped", async () => {
    await mount();
    await command("clipboard.copy");
    clipboard.items = [{ type: "text/plain", text: "from another program" }];
    await command("clipboard.copyAs.cdxml");
    const copiedAs = status();
    expect(copiedAs).toMatch(/^Copied CDXML text to clipboard/);
    await finish(0);
    expect(status()).toBe(copiedAs);
    expect(clipboard.items).toEqual([{ type: "text/plain", text: "from another program" }]);
  });

  describe("when the picture cannot be copied for other programs", () => {
    it("says so when the render fails, and never writes again", async () => {
      await mount();
      await command("clipboard.copy");
      await act(async () => { renders[0]!.reject(new Error("Rasterizer unavailable")); });
      expect(calls()).toHaveLength(1);
      expect(status()).toBe(failed("Rasterizer unavailable."));
      // The quick write stays: this copy still pastes.
      await command("clipboard.paste");
      expect(pasted()).toHaveLength(2);
    });

    it("says so when the full write fails, and never writes again", async () => {
      await mount();
      await command("clipboard.copy");
      vi.mocked(writeClipboardItems).mockResolvedValueOnce({ ok: false, written: [CHEMDRAFT_SELECTION_CLIPBOARD_TYPE],
        failed: [{ type: "image/png", reason: "clipboard busy" }], warnings: [] });
      await finish(0);
      expect(calls()).toHaveLength(2);
      expect(status()).toBe(failed("image/png: clipboard busy."));
      await command("clipboard.paste");
      expect(pasted()).toHaveLength(2);
      expect(calls()).toHaveLength(2);
    });

    it("still pastes the copy when the failed full write left the clipboard cleared", async () => {
      await mount();
      await command("clipboard.copy");
      // The native write clears the clipboard before it writes, so a failure can leave nothing on it.
      vi.mocked(writeClipboardItems).mockImplementationOnce(async () => {
        clipboard.items = undefined;
        return { ok: false, written: [], failed: [{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, reason: "out of memory" }], warnings: [] };
      });
      await finish(0);
      expect(status()).toBe(failed(`${CHEMDRAFT_SELECTION_CLIPBOARD_TYPE}: out of memory.`));
      await command("clipboard.paste");
      expect(pasted()).toHaveLength(2);
      expect(calls()).toHaveLength(2);
    });

    it("says so when the write itself throws", async () => {
      await mount();
      await command("clipboard.copy");
      vi.mocked(writeClipboardItems).mockRejectedValueOnce(new Error("bridge closed"));
      await finish(0);
      expect(status()).toBe(failed("clipboard: bridge closed."));
    });

    it("gives its notice beside a warning a paste set meanwhile, and never hides that warning", async () => {
      await mount();
      await command("clipboard.copy");
      vi.mocked(readClipboardPayload).mockResolvedValueOnce(WARNING_READ);
      await command("clipboard.paste");
      const warning = status();
      expect(warning).not.toBe(COPYING);
      expect(warning).not.toBe("");
      await act(async () => { renders[0]!.reject(new Error("Rasterizer unavailable")); });
      expect(status()).toBe(`${warning}; ${failed("Rasterizer unavailable.")}`);
    });

    it("leaves a paste's warning alone when the copy completes with nothing more to say", async () => {
      await mount();
      await command("clipboard.copy");
      vi.mocked(readClipboardPayload).mockResolvedValueOnce(WARNING_READ);
      await command("clipboard.paste");
      const warning = status();
      await finish(0);
      expect(calls()).toHaveLength(2);
      expect(status()).toBe(warning);
    });

    it("gives the notices of a finished copy beside a warning a paste set meanwhile", async () => {
      await mount();
      await command("clipboard.copy");
      vi.mocked(readClipboardPayload).mockResolvedValueOnce(WARNING_READ);
      await command("clipboard.paste");
      const warning = status();
      vi.mocked(writeClipboardItems).mockImplementation(async (items, options) =>
        ({ ...await nativeWrite(items, options), warnings: ["Dropped optional image/svg+xml"] }));
      await finish(0);
      expect(status()).toBe(`${warning}; Dropped optional image/svg+xml`);
    });
  });

  describe("when the first write fails", () => {
    it("goes on as a copy always did, with one unconditional full write", async () => {
      await mount();
      vi.mocked(writeClipboardItems).mockResolvedValueOnce({ ok: false, written: [], failed: [{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE,
        reason: "busy" }], warnings: [] });
      await command("clipboard.copy");
      expect(calls()).toHaveLength(1);
      expect(status()).toBe(COPYING);
      await finish(0);
      expect(calls()).toHaveLength(2);
      expect(calls()[1]).toHaveLength(1);
      expect(types(clipboard.items)).toEqual([CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, "image/png", "image/svg+xml"]);
      expect(status()).toBe("Copied ChemDraft selection");
    });

    it("reports a copy failure as it always did when the only write fails too", async () => {
      await mount();
      const refused = { ok: false, written: [], failed: [], warnings: [] };
      vi.mocked(writeClipboardItems).mockResolvedValueOnce(refused).mockResolvedValueOnce(refused);
      await command("clipboard.copy");
      await finish(0);
      expect(calls()).toHaveLength(2);
      expect(status()).toBe("Copy failed: clipboard unavailable");
    });

    it("reports a render failure as it always did", async () => {
      await mount();
      vi.mocked(writeClipboardItems).mockResolvedValueOnce({ ok: false, written: [], failed: [], warnings: [] });
      await command("clipboard.copy");
      await act(async () => { renders[0]!.reject(new Error("Rasterizer unavailable")); });
      expect(calls()).toHaveLength(1);
      expect(status()).toBe("Copy failed: Rasterizer unavailable");
    });
  });

  describe("two copies before the first is rendered", () => {
    async function copyTwice() {
      await mount(pictures(2));
      await command("clipboard.copy");
      await command("edit.selectAll");
      await command("clipboard.copy");
      const [first, second] = renders.map(render => serializeSelectionClipboardPayload(render.payload));
      expect(first).not.toBe(second);
      expect(privateText(clipboard.items)).toBe(second);
      return { first: first!, second: second! };
    }

    it("never lets the first one's late write replace the second", async () => {
      const { second } = await copyTwice();
      expect(status()).toBe(COPYING);
      await finish(0);
      expect(calls()).toHaveLength(3);
      expect(calls()[2]![1]).toEqual({ onlyIfStillThisCopy: true });
      // Still the second copy's selection alone, and its status line.
      expect(types(clipboard.items)).toEqual([CHEMDRAFT_SELECTION_CLIPBOARD_TYPE]);
      expect(privateText(clipboard.items)).toBe(second);
      expect(status()).toBe(COPYING);
      await finish(1);
      expect(types(clipboard.items)).toEqual([CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, "image/png", "image/svg+xml"]);
      expect(privateText(clipboard.items)).toBe(second);
      expect(status()).toBe("Copied ChemDraft selection");
      // The second copy is the one that pastes: both pictures.
      await command("clipboard.paste");
      expect(pasted()).toHaveLength(4);
    });

    it("keeps the second one's finished status when the first finishes after it", async () => {
      const { second } = await copyTwice();
      await finish(1);
      expect(status()).toBe("Copied ChemDraft selection");
      await finish(0);
      expect(privateText(clipboard.items)).toBe(second);
      expect(types(clipboard.items)).toEqual([CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, "image/png", "image/svg+xml"]);
      expect(status()).toBe("Copied ChemDraft selection");
    });

    it("does not report the first one's failed render over the second's progress", async () => {
      await copyTwice();
      await act(async () => { renders[0]!.reject(new Error("Rasterizer unavailable")); });
      expect(status()).toBe(COPYING);
    });
  });

  describe("a cut", () => {
    it("is one write, says it is cutting while it renders, and deletes only after the write", async () => {
      await mount();
      await command("clipboard.cut");
      expect(calls()).toHaveLength(0);
      expect(status()).toBe("Cutting picture…");
      expect(pasted()).toHaveLength(1);

      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      vi.mocked(writeClipboardItems).mockImplementationOnce(async items => { await gate; return nativeWrite(items); });
      await finish(0);
      expect(calls()).toHaveLength(1);
      expect(calls()[0]).toHaveLength(1);
      // The write has not finished: nothing is deleted yet.
      expect(pasted()).toHaveLength(1);
      await act(async () => release());
      expect(pasted()).toHaveLength(0);
      expect(calls()).toHaveLength(1);
      expect(status()).toBe("Cut ChemDraft selection");
    });

    it("reports a render failure as it always did", async () => {
      await mount();
      await command("clipboard.cut");
      await act(async () => { renders[0]!.reject(new Error("Rasterizer unavailable")); });
      expect(status()).toBe("Cut canceled: Rasterizer unavailable");
      expect(pasted()).toHaveLength(1);
    });

    it("is not undone by the full write of an earlier copy of another selection", async () => {
      await mount(pictures(2));
      await command("clipboard.copy");
      await command("edit.selectAll");
      await command("clipboard.cut");
      expect(status()).toBe("Cutting picture…");
      await finish(1);
      expect(pasted()).toHaveLength(0);
      expect(status()).toBe("Cut ChemDraft selection");
      const cut = privateText(clipboard.items);
      await finish(0);
      // The copy's late write found the cut's selection on the clipboard and left it.
      expect(privateText(clipboard.items)).toBe(cut);
      expect(status()).toBe("Cut ChemDraft selection");
      await command("clipboard.paste");
      expect(pasted()).toHaveLength(2);
    });

    it("keeps its place for the next paste when an earlier copy of the same selection finishes later", async () => {
      await mount();
      const [original] = pasted();
      await command("clipboard.copy");
      await command("clipboard.cut");
      await finish(1);
      expect(pasted()).toHaveLength(0);
      // Same selection, so the same copy: its late write goes ahead, and the cut's paste run is not reset.
      await finish(0);
      expect(status()).toBe("Cut ChemDraft selection");
      await command("clipboard.paste");
      expect(pasted()).toHaveLength(1);
      expect(pasted()[0]!.x).toBe(original!.x);
      expect(pasted()[0]!.y).toBe(original!.y);
    });
  });

  describe("a copy that needs no picture", () => {
    it("writes once, with nothing extra, and keeps its status", async () => {
      await mount(insertNativeSingleBondMolecule(createPhase4Document(), { x: 300, y: 300 }));
      await command("clipboard.copy");
      expect(selectionClipboardImageItems).toHaveBeenCalledOnce();
      // A molecule is no picture: it renders as it always did, with one write after it.
      expect(calls()).toHaveLength(0);
      expect(status()).not.toBe(COPYING);
      await act(async () => { renders[0]!.resolve(); });
      expect(calls()).toHaveLength(1);
      expect(calls()[0]).toHaveLength(1);
      expect(status()).toBe("Copied ChemDraft selection");
    });

    it("writes a molecule cut once, with no picture status", async () => {
      await mount(insertNativeSingleBondMolecule(createPhase4Document(), { x: 300, y: 300 }));
      await command("clipboard.cut");
      expect(status()).not.toBe("Cutting picture…");
      await act(async () => { renders[0]!.resolve(); });
      expect(calls()).toHaveLength(1);
      expect(calls()[0]).toHaveLength(1);
      expect(status()).toBe("Cut ChemDraft selection");
    });

    it("writes a text copy once", async () => {
      await mount(insertNativeTextObject(createPhase4Document(), { x: 20, y: 20 }, "Reaction conditions"));
      await command("clipboard.copy");
      expect(selectionClipboardImageItems).not.toHaveBeenCalled();
      expect(calls()).toHaveLength(1);
      expect(calls()[0]).toHaveLength(1);
      expect(status()).toBe("Copied ChemDraft selection");
    });

    it("writes the browser build's copy once, with no picture status", async () => {
      await mount(pictures());
      native.desktop = false;
      await command("clipboard.copy");
      expect(selectionClipboardImageItems).not.toHaveBeenCalled();
      expect(calls()).toHaveLength(1);
      expect(calls()[0]).toHaveLength(1);
      expect(status()).toBe("Copied ChemDraft selection");
    });
  });

  describe("closing or quitting between the two writes", () => {
    it("skips the full write silently once the window is gone", async () => {
      await mount();
      await command("clipboard.copy");
      expect(calls()).toHaveLength(1);
      await act(async () => root.unmount());
      renders[0]!.resolve();
      await act(async () => { await Promise.resolve(); });
      // The quick write stays on the clipboard, and nothing else was written.
      expect(calls()).toHaveLength(1);
      expect(types(clipboard.items)).toEqual([CHEMDRAFT_SELECTION_CLIPBOARD_TYPE]);
      root = createRoot(container);
    });

    it("quits without waiting for the picture, and skips the full write silently", async () => {
      await mount(pictures(), true);
      await command("clipboard.copy");
      expect(calls()).toHaveLength(1);
      expect(native.quitFlush).toBeDefined();
      await act(async () => { await native.quitFlush!("committed", 7); });
      // The quit is confirmed with the picture still rendering.
      expect(native.quit).toHaveBeenCalledWith(7);
      expect(renders).toHaveLength(1);
      await finish(0);
      expect(calls()).toHaveLength(1);
      expect(types(clipboard.items)).toEqual([CHEMDRAFT_SELECTION_CLIPBOARD_TYPE]);
      expect(status()).toBe(COPYING);
    });
  });

  describe("another command in between", () => {
    it("keeps Copy As's status when the copy finishes", async () => {
      await mount();
      await command("clipboard.copy");
      await command("clipboard.copyAs.cdxml");
      const copiedAs = status();
      expect(copiedAs).toMatch(/^Copied CDXML text to clipboard/);
      await finish(0);
      expect(calls()).toHaveLength(2);
      expect(status()).toBe(copiedAs);
    });

    it("keeps Copy As's status when the copy fails, and adds the notice that the picture was not copied", async () => {
      await mount();
      await command("clipboard.copy");
      await command("clipboard.copyAs.cdxml");
      const copiedAs = status();
      expect(copiedAs).toMatch(/^Copied CDXML text to clipboard/);
      await act(async () => { renders[0]!.reject(new Error("Rasterizer unavailable")); });
      expect(status()).toBe(`${copiedAs}; ${failed("Rasterizer unavailable.")}`);
    });
  });
});

// @vitest-environment jsdom
// Copying a selection that holds a picture: the selection goes on the clipboard at once (so a paste meanwhile
// pastes this copy), and the full set follows when the picture is rendered, only while the clipboard still
// holds this copy. The clipboard here is a fake that behaves as the native command does: an ordinary write
// replaces it, and a write with `onlyIfStillThisCopy` replaces it only while its private item is the one held.
import { applyPatches, createImageGraphicObject, type GraphicObject } from "@chemdraft/chem-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateDocumentTabCommandId } from "./commands";
import { MainWindow } from "./MainWindow";
import {
  CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, createPhase4Document, createSelectionClipboardPayload,
  insertNativeSingleBondMolecule, insertNativeTextObject, serializeSelectionClipboardPayload,
  type ChemDraftSelectionClipboardPayload
} from "./documentWorkflow";
import { readClipboardPayload, writeClipboardItems, writeClipboardText, type ClipboardWriteItem, type ClipboardWriteResult } from "./clipboard";
import { selectionClipboardImageItems } from "./selectionClipboard";
import { DOM_COMMAND_EVENT, type QuitFlushPhase } from "./window-manager";
import { testPng } from "./imageDrop/pngTestImages";
import { MemoryStorage } from "./testSupport/memoryStorage";

const native = vi.hoisted(() => ({
  desktop: false,
  quitFlush: undefined as undefined | ((phase: QuitFlushPhase, requestId: number) => Promise<void>),
  quitPrompt: undefined as undefined | ((requestId: number) => Promise<void>),
  prepareQuitPrompt: vi.fn(async () => true),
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
  listenForQuitPromptRequest: async (handler: NonNullable<typeof native.quitPrompt>) => {
    native.quitPrompt = handler; return () => { native.quitPrompt = undefined; };
  },
  listenForQuitSettings: async () => () => {},
  setQuitPromptEnabled: async () => {},
  prepareQuitPrompt: native.prepareQuitPrompt,
  resumeQuitAfterPrompt: async () => true,
  reportQuitPromptShowing: async () => true,
  cancelQuit: async () => "cancelled",
  confirmQuitAfterFlush: native.quit,
  confirmPromptedQuit: native.quit
}));
vi.mock("./clipboard", async original => ({
  ...await original<typeof import("./clipboard")>(),
  readClipboardPayload: vi.fn(), writeClipboardItems: vi.fn(), writeClipboardText: vi.fn()
}));
vi.mock("./selectionClipboard", () => ({ selectionClipboardImageItems: vi.fn() }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COPYING = "Copying picture…";
const CUTTING = "Cutting picture…";
const COPIED = "Copied ChemDraft selection";
const NEWER = "Something newer was copied";
const CUT_GAVE_WAY = "Cut canceled: something newer was copied";
const IN_USE = "Copy failed: another program is using the clipboard. Try again.";
const SKIPPED = "The picture could not be copied for other programs, because the clipboard changed or did not answer.";
const WARNING_READ = { types: ["chemical/x-mdl-molfile"], textItems: [],
  skippedItems: [{ type: "chemical/x-mdl-molfile", byteLength: 70_000_000, limitBytes: 64 * 1024 * 1024, chemistry: true }] };
const failed = (reason: string) => `The picture could not be copied for other programs: ${reason}`;

type Items = readonly ClipboardWriteItem[];
const privateText = (items: Items | undefined) =>
  items?.flatMap(item => item.type === CHEMDRAFT_SELECTION_CLIPBOARD_TYPE && "text" in item ? [item.text] : [])[0];
const types = (items: Items | undefined) => items?.map(item => item.type);

/** A render the test finishes when it likes. */
interface PendingRender { payload: ChemDraftSelectionClipboardPayload; resolve(): void; reject(error: Error): void }

describe.each(["macos", "windows", "linux"] as const)("MainWindow picture copy on %s", platform => {
  let container: HTMLDivElement;
  let root: Root;
  // `held`: how many more writes find the clipboard in the hands of another program.
  let clipboard: { items: Items | undefined; held: number };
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
    if (clipboard.held > 0) {
      clipboard.held -= 1;
      return { ok: false, written: [], warnings: [], inUse: true,
        failed: items.map(item => ({ type: item.type, reason: "The clipboard is in use by another application." })) };
    }
    if (options?.onlyIfStillThisCopy && (privateText(items) === undefined || privateText(items) !== privateText(clipboard.items))) {
      return { ok: false, written: [], failed: [], warnings: [], skipped: true };
    }
    clipboard.items = items;
    return { ok: true, written: items.map(item => item.type), failed: [], warnings: [] };
  };

  beforeEach(() => {
    native.desktop = false;
    native.quit.mockReset();
    native.prepareQuitPrompt.mockReset().mockResolvedValue(true);
    window.history.replaceState(null, "", "/?agentBridge=1");
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    clipboard = { items: undefined, held: 0 };
    renders = [];
    vi.mocked(writeClipboardItems).mockReset().mockImplementation(nativeWrite);
    vi.mocked(writeClipboardText).mockReset().mockImplementation(async text => {
      clipboard.items = [{ type: "text/plain", text }];
      return true;
    });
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
  const pass = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
  /** Lets time pass until `check` holds, for 2 s at most. */
  async function until(check: () => void) {
    for (let left = 100; ; left -= 1) {
      await pass(20);
      try { check(); return; } catch (error) { if (left === 0) throw error; }
    }
  }
  const showTab = (id: string) => command(activateDocumentTabCommandId(id));
  /** What Copy As put on the clipboard, which nothing may change afterwards. */
  async function copyAsCdxml() {
    await command("clipboard.copyAs.cdxml");
    const text = vi.mocked(writeClipboardText).mock.lastCall![0];
    expect(text).toContain("<CDXML");
    expect(status()).toMatch(/^Copied CDXML text to clipboard/);
    return { status: status(), expectKept: () => expect(clipboard.items).toEqual([{ type: "text/plain", text }]) };
  }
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
    // What the paste said stands, and the notice joins it.
    expect(status()).toBe(`Pasted ChemDraft selection; ${SKIPPED}`);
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
    const old: Items = [{ type: "text/plain", text: "copied before" }];

    it("stops there: nothing is rendered and nothing is written later", async () => {
      await mount();
      vi.mocked(writeClipboardItems).mockResolvedValueOnce({ ok: false, written: [], failed: [{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE,
        reason: "out of memory" }], warnings: ["Native notice"] });
      await command("clipboard.copy");
      expect(status()).toBe("Copy failed: clipboard unavailable; Native notice");
      await pass(150);
      expect(calls()).toHaveLength(1);
      expect(renders).toHaveLength(0);
    });

    it("tries again while another program holds the clipboard for a moment", async () => {
      await mount();
      clipboard.items = old;
      clipboard.held = 2;
      await command("clipboard.copy");
      expect(calls()).toHaveLength(1);
      expect(status()).toBe(COPYING);
      await until(() => expect(renders).toHaveLength(1));
      expect(calls()).toHaveLength(3);
      await command("clipboard.paste");
      expect(pasted()).toHaveLength(2);
      await finish(0);
      expect(types(clipboard.items)).toEqual([CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, "image/png", "image/svg+xml"]);
      expect(calls()).toHaveLength(4);
      expect(pasted()).toHaveLength(2);
    });

    it("gives up after a while, says why, and leaves the old clipboard as it was", async () => {
      await mount();
      clipboard.items = old;
      clipboard.held = Infinity;
      await command("clipboard.copy");
      await until(() => expect(status()).toBe(IN_USE));
      const tries = calls().length;
      expect(tries).toBeGreaterThan(2);
      expect(tries).toBeLessThan(11);
      // Nothing comes later either, when the clipboard is free again.
      clipboard.held = 0;
      await pass(250);
      expect(calls()).toHaveLength(tries);
      expect(calls().every(call => call.length === 1)).toBe(true);
      expect(clipboard.items).toBe(old);
      expect(renders).toHaveLength(0);
    });

    it("lets a newer copy made during the wait win", async () => {
      await mount(pictures(2));
      clipboard.held = 1;
      await command("clipboard.copy");
      await command("edit.selectAll");
      await command("clipboard.copy");
      expect(renders).toHaveLength(1);
      const newer = serializeSelectionClipboardPayload(renders[0]!.payload);
      await pass(250);
      expect(calls()).toHaveLength(2);
      expect(privateText(clipboard.items)).toBe(newer);
      await finish(0);
      expect(privateText(clipboard.items)).toBe(newer);
      expect(status()).toBe(COPIED);
    });
  });

  describe("when another program holds the clipboard at the full write", () => {
    it("tries again, comparing the copy each time", async () => {
      await mount();
      await command("clipboard.copy");
      clipboard.held = 1;
      await finish(0);
      expect(status()).toBe(COPYING);
      await until(() => expect(status()).toBe(COPIED));
      expect(calls().slice(1).map(call => call[1])).toEqual([{ onlyIfStillThisCopy: true }, { onlyIfStillThisCopy: true }]);
    });

    it("says so when it is held for long, and the selection stays", async () => {
      await mount();
      await command("clipboard.copy");
      const quick = clipboard.items;
      clipboard.held = Infinity;
      await finish(0);
      await until(() => expect(status()).toBe(failed("another program is using the clipboard.")));
      expect(clipboard.items).toBe(quick);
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
      expect(calls()).toHaveLength(2);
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

    it("never brings the first one back, or starts the paste run over, when its first write answers late", async () => {
      await mount(pictures(2));
      const [original] = pasted();
      let answer!: () => void;
      vi.mocked(writeClipboardItems).mockImplementationOnce(async items => {
        const result = await nativeWrite(items);
        await new Promise<void>(resolve => { answer = resolve; });
        return result;
      });
      await command("clipboard.copy");
      await command("edit.selectAll");
      await command("clipboard.copy");
      await command("clipboard.paste");
      expect(pasted()).toHaveLength(4);
      await act(async () => answer());
      // The late one ends there: only the second copy renders.
      expect(renders).toHaveLength(1);
      // Nothing on the clipboard: the paste is of the copy kept here, the second, one more step on.
      clipboard.items = undefined;
      await command("clipboard.paste");
      expect(pasted()).toHaveLength(6);
      expect([pasted()[4]!.x - original!.x, pasted()[4]!.y - original!.y]).toEqual([48, 48]);
    });
  });

  describe("an older copy or cut that comes to its write after a newer one", () => {
    const withMolecule = () => {
      const picture = pictures().pages[0]!.objects[0]!;
      const drawing = insertNativeSingleBondMolecule(createPhase4Document(), { x: 300, y: 300 });
      return applyPatches(drawing, [{ op: "addObject", pageId: drawing.pages[0]!.id, object: picture }]);
    };

    it("does not write an ordinary copy over a newer picture copy", async () => {
      await mount(withMolecule());
      await command("clipboard.copy");
      expect(calls()).toHaveLength(0);
      await command("edit.selectAll");
      await command("clipboard.copy");
      const newer = clipboard.items;
      expect(calls()).toHaveLength(1);
      await finish(0);
      expect(calls()).toHaveLength(1);
      expect(clipboard.items).toBe(newer);
      expect(status()).toBe(COPYING);
      await finish(1);
      expect(status()).toBe(COPIED);
      clipboard.items = undefined;
      await command("clipboard.paste");
      expect(objects()).toHaveLength(4);
    });

    it.each(["picture", "molecule"])("deletes nothing for a %s cut when something newer was copied", async kind => {
      await mount(kind === "picture" ? pictures(2) : withMolecule());
      await command("clipboard.cut");
      await command("edit.selectAll");
      await command("clipboard.copy");
      const newer = clipboard.items;
      await finish(0);
      expect(calls()).toHaveLength(1);
      expect(clipboard.items).toBe(newer);
      expect(objects()).toHaveLength(2);
      expect(status()).toBe(CUT_GAVE_WAY);
    });

    it("still cuts when the newer copy failed, or is a cut that is still rendering", async () => {
      await mount(pictures(2));
      await command("clipboard.cut");
      await command("edit.selectAll");
      vi.mocked(writeClipboardItems).mockResolvedValueOnce({ ok: false, written: [], failed: [], warnings: [] });
      await command("clipboard.copy");
      expect(status()).toBe("Copy failed: clipboard unavailable");
      await command("clipboard.cut");
      expect(renders).toHaveLength(2);
      await finish(0);
      expect(pasted().map(object => object.id)).toEqual(["picture-2"]);
      expect(status()).toBe("Cut ChemDraft selection");
    });
  });

  describe("a tab change while the picture renders", () => {
    async function openSecondTab() {
      await command("document.new");
      const id = [...container.querySelectorAll<HTMLElement>("[data-document-tab-id]")]
        .map(tab => tab.dataset.documentTabId!).find(tab => tab !== "initial")!;
      expect(id).toBeDefined();
      return id;
    }

    it("finishes a copy in the tab it began in", async () => {
      await mount();
      await command("clipboard.copy");
      await openSecondTab();
      const front = status();
      expect(front).not.toBe(COPYING);
      await finish(0);
      expect(types(clipboard.items)).toContain("image/png");
      expect(status()).toBe(front);
      await showTab("initial");
      expect(status()).toBe(COPIED);
    });

    it("finishes a copy in the tab it began in when the tab changed before the first write answered", async () => {
      await mount();
      let answer!: () => void;
      vi.mocked(writeClipboardItems).mockImplementationOnce(async items => {
        await new Promise<void>(resolve => { answer = resolve; });
        return nativeWrite(items);
      });
      await command("clipboard.copy");
      await openSecondTab();
      const front = status();
      await act(async () => answer());
      await finish(0);
      expect(status()).toBe(front);
      await showTab("initial");
      expect(status()).toBe(COPIED);
    });

    it("says in its own tab that a cut deleted nothing", async () => {
      await mount();
      await command("clipboard.cut");
      expect(status()).toBe(CUTTING);
      await openSecondTab();
      const front = status();
      await finish(0);
      expect(status()).toBe(front);
      await showTab("initial");
      expect(status()).toMatch(/^Cut copied the selection but deleted nothing/);
      expect(pasted()).toHaveLength(1);
    });

    it.each(["render", "write"])("says in its own tab that a cut was canceled when its %s fails", async failure => {
      await mount();
      await command("clipboard.cut");
      await openSecondTab();
      if (failure === "render") await act(async () => { renders[0]!.reject(new Error("Rasterizer unavailable")); });
      else {
        vi.mocked(writeClipboardItems).mockResolvedValueOnce({ ok: false, written: [], failed: [], warnings: [] });
        await finish(0);
      }
      await showTab("initial");
      expect(status()).toBe(`Cut canceled: ${failure === "render" ? "Rasterizer unavailable" : "clipboard unavailable"}`);
      expect(pasted()).toHaveLength(1);
    });

    it.each([[0, 1], [1, 0]])("leaves no progress behind for copies in two tabs that finish in the order %i, %i", async (...order) => {
      await mount();
      await command("clipboard.copy");
      const second = await openSecondTab();
      await command("clipboard.paste");
      await command("clipboard.copy");
      expect(status()).toBe(COPYING);
      expect(renders).toHaveLength(2);
      for (const index of order) await finish(index);
      expect(status()).toBe(COPIED);
      await showTab("initial");
      expect(status()).toBe(NEWER);
      await showTab(second);
      expect(status()).toBe(COPIED);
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
      // The copy ends without a write: the cut's selection is newer.
      expect(calls()).toHaveLength(2);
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
      // The same selection, but the cut is newer: its paste run is not reset.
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
    });

    it("finishes the copy when quitting was asked and then canceled", async () => {
      await mount(pictures(), true);
      await command("clipboard.copy");
      // Unsaved work, so quitting asks first.
      await command("clipboard.paste");
      let cancel!: () => void;
      native.prepareQuitPrompt.mockImplementationOnce(() => new Promise(resolve => { cancel = () => resolve(false); }));
      let asked!: Promise<void>;
      await act(async () => { asked = native.quitPrompt!(1); });
      expect(native.prepareQuitPrompt).toHaveBeenCalledOnce();
      // Rendered while the question is open.
      await finish(0);
      await act(async () => { cancel(); await asked; });
      expect(calls()).toHaveLength(2);
      expect(types(clipboard.items)).toEqual([CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, "image/png", "image/svg+xml"]);
      expect(native.quit).not.toHaveBeenCalled();
      expect(status()).not.toContain(COPYING);
    });
  });

  describe("Copy As in between", () => {
    it("keeps its text and its status, and says that the picture was not copied", async () => {
      await mount();
      await command("clipboard.copy");
      const copiedAs = await copyAsCdxml();
      await finish(0);
      expect(calls()).toHaveLength(2);
      copiedAs.expectKept();
      expect(status()).toBe(`${copiedAs.status}; ${SKIPPED}`);
    });

    it("keeps its text and its status when the render fails", async () => {
      await mount();
      await command("clipboard.copy");
      const copiedAs = await copyAsCdxml();
      await act(async () => { renders[0]!.reject(new Error("Rasterizer unavailable")); });
      copiedAs.expectKept();
      expect(status()).toBe(`${copiedAs.status}; ${failed("Rasterizer unavailable.")}`);
    });
  });
});

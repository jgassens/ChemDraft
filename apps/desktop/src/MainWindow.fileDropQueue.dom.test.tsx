// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializeDocument, type ChemDraftDocument, type GraphicObject } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { DOCUMENT_FILE_DROP_EVENT } from "./imageDrop/dropPosition";
import { pngBytes } from "./imageDrop/testFixtures";
import { MemoryStorage } from "./testSupport/memoryStorage";

// The harness below is copied from MainWindow.imageDrop.dom.test.tsx (not imported), so either file
// can change without the other.

const native = vi.hoisted(() => ({
  desktop: false,
  events: new Map<string, (payload: unknown) => void>(),
  /** Every listen and unlisten, by event name, in order. */
  subscriptions: [] as string[],
  files: new Map<string, Uint8Array>(),
  stat: vi.fn<(path: string) => Promise<{ size: number }>>(),
  /** When set, a native read waits for it: a slow disk. */
  gate: undefined as Promise<void> | undefined
}));

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
// jsdom has no canvas: the webview decoder is replaced by one returning a real 1 × 1 PNG.
vi.mock("./imageDrop/rasterDecode", async (original) => {
  const { pngBytes: png } = await import("./imageDrop/testFixtures");
  const browserRasterToPng = vi.fn(async () => ({ png: png(), width: 1, height: 1, sourceWidth: 1, sourceHeight: 1, downscaled: false }));
  // The PNG and SVG decode checks: jsdom cannot decode, so every picture decodes.
  const browserDecodeCheck = vi.fn(async () => ({ width: 1, height: 1 }));
  // No picture dropped here is longer than the side cap a kept JPEG has.
  const browserRasterToJpeg = vi.fn(async () => { throw new Error("jsdom has no canvas to scale a JPEG on."); });
  return { ...await original<typeof import("./imageDrop/rasterDecode")>(),
    browserRasterToPng, browserDecodeCheck, browserRasterToJpeg,
    browserImageDecoders: { rasterToPng: browserRasterToPng, rasterToJpeg: browserRasterToJpeg, decodeCheck: browserDecodeCheck } };
});
vi.mock("./window-manager", async (original) => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => native.desktop,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => undefined
}));
vi.mock("./window-manager/tauriEvents", async (original) => {
  const listen = async (name: string, handler: (event: { payload: unknown }) => void) => {
    const callback = (payload: unknown) => handler({ payload });
    native.events.set(name, callback);
    native.subscriptions.push(`listen ${name}`);
    return () => {
      native.subscriptions.push(`unlisten ${name}`);
      if (native.events.get(name) === callback) native.events.delete(name);
    };
  };
  return { ...await original<typeof import("./window-manager/tauriEvents")>(), listenTauriEvent: listen, listenCurrentWindowEvent: listen };
});
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(async () => null)
}));
vi.mock("@tauri-apps/plugin-fs", async (original) => ({
  ...await original<typeof import("@tauri-apps/plugin-fs")>(),
  stat: native.stat,
  readFile: async (path: string) => native.files.get(path)!,
  open: async (path: string) => {
    const bytes = native.files.get(path)!;
    let offset = 0;
    return {
      read: async (buffer: Uint8Array) => {
        await native.gate;
        const count = Math.min(buffer.length, bytes.length - offset);
        buffer.set(bytes.subarray(offset, offset + count));
        offset += count;
        return count;
      },
      close: async () => {}
    };
  }
}));

type DropFile = { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> };
type Platform = "macos" | "windows" | "linux";

function dropFile(name: string, bytes: Uint8Array, size = bytes.length): DropFile & { reads: () => number } {
  let reads = 0;
  return { name, size, reads: () => reads, arrayBuffer: async () => { reads += 1; return bytes.slice().buffer as ArrayBuffer; } };
}

const documentFile = (title: string) => {
  const bytes = new TextEncoder().encode(serializeDocument(createPhase4Document(title)));
  return dropFile(`${title}.chemdraft`, bytes);
};

/** What the app's own platform detection reads, matching each platform passed to the window. */
const NAVIGATOR_PLATFORM: Record<Platform, string> = { macos: "MacIntel", windows: "Win32", linux: "Linux x86_64" };

/** How long a drop may take on a loaded runner before a positive assertion gives up. */
const DROP_WAIT_MS = 10_000;

describe.each(["macos", "windows", "linux"] as const)("the file-drop queue of the document window on %s", { timeout: 3 * DROP_WAIT_MS }, (platform) => {
  let container: HTMLDivElement;
  let root: Root;
  const agent = () => window.__CHEMDRAFT_AGENT__!;
  const snapshot = () => agent().snapshot().document;
  const status = () => container.querySelector("[data-status-message]")?.textContent;
  const canvas = () => container.querySelector<HTMLElement>(".canvas-region")!;
  const pictures = (document: ChemDraftDocument = snapshot()) =>
    document.pages[0]!.objects.filter((object): object is GraphicObject => object.type === "graphic" && object.graphicKind === "image");
  const tabs = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));

  // Tabs by their id, never by their position.
  const tabElement = (id: string) => container.querySelector<HTMLElement>(`[data-document-tab-id="${id}"]`);
  const tabIds = () => Array.from(container.querySelectorAll<HTMLElement>("[data-document-tab-id]"), element => element.dataset.documentTabId!);
  const activeTabId = () => container.querySelector<HTMLElement>('[data-document-tab-id][data-active="true"]')?.dataset.documentTabId;
  const clickTab = async (id: string) => { await act(async () => { tabElement(id)!.querySelector<HTMLButtonElement>('[role="tab"]')!.click(); }); };
  const closeTab = async (id: string) => { await act(async () => { tabElement(id)!.querySelector<HTMLButtonElement>(".document-tab-close")!.click(); }); };
  const dirty = (id: string) => tabElement(id)?.querySelector('[aria-label="Unsaved changes"]') != null;
  const canUndo = () => container.querySelector("main")!.dataset.canUndo;

  beforeEach(() => {
    native.desktop = false;
    native.events.clear();
    native.subscriptions.length = 0;
    native.files.clear();
    native.stat.mockReset();
    native.gate = undefined;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    for (const method of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) {
      Object.defineProperty(Element.prototype, method, { configurable: true, value: vi.fn(() => false) });
    }
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    delete window.__CHEMDRAFT_AGENT__;
    window.history.replaceState(null, "", "/");
    for (const method of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) {
      Reflect.deleteProperty(Element.prototype, method);
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mount(initialDocument = createPhase4Document("Drop target"), windowPlatform: Platform = "macos",
    options: { scrollbar?: number } = {}) {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(NAVIGATOR_PLATFORM[windowPlatform]);
    await act(async () => root.render(<MainWindow initialDocument={initialDocument} initialActiveToolCommandId="tool.select"
      initialPaletteMode="hidden" initialRulersVisible={false} initialCrosshairsVisible={false}
      nativePalette={false} shortcutPlatform={windowPlatform} />));
    stubLayout(options.scrollbar ?? 0);
    await settle();
  }

  /** jsdom has no layout: the page and canvas are drawn 1:1 from (0, 0), less any scrollbars. */
  function stubLayout(scrollbar: number) {
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700, toJSON() {} };
    for (const element of container.querySelectorAll(".page, .canvas-region")) {
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(rect as DOMRect);
    }
    vi.spyOn(canvas(), "clientWidth", "get").mockReturnValue(rect.width - scrollbar);
    vi.spyOn(canvas(), "clientHeight", "get").mockReturnValue(rect.height - scrollbar);
  }

  async function settle() {
    await act(async () => { for (let index = 0; index < 30; index += 1) await new Promise(resolve => setTimeout(resolve, 0)); });
  }

  /**
   * Settles until `assertion` holds. A drop finishes on its own clock (the write gate polls on a real
   * timer while a gesture is live), so a fixed number of ticks is no proof it has finished.
   */
  async function eventually(assertion: () => void) {
    await vi.waitFor(async () => { await settle(); assertion(); }, { timeout: DROP_WAIT_MS, interval: 0 });
  }

  async function browserDrop(files: DropFile[], client?: { x: number; y: number }, target: Element = canvas()) {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files, types: ["Files"] } });
    if (client) Object.defineProperties(event, { clientX: { value: client.x }, clientY: { value: client.y } });
    await act(async () => { target.dispatchEvent(event); });
    await settle();
    return event;
  }

  async function command(id: string) {
    await act(async () => { await agent().command(id); });
  }

  const centre = (object: GraphicObject) => ({ x: object.x + object.width / 2, y: object.y + object.height / 2 });
  const clientOf = (page: { x: number; y: number }) => agent().resolvePoint({ page }).client;

  /** Two tabs, the first holding "First"; the first is active, as the drop's target. */
  async function twoTabs(windowPlatform: Platform) {
    await mount(undefined, windowPlatform);
    await browserDrop([documentFile("First")]);
    await eventually(() => expect(snapshot().title).toBe("First"));
    await command("document.new");
    await act(async () => { tabs()[0]!.click(); });
    await eventually(() => expect(snapshot().title).toBe("First"));
  }

  function slowPicture() {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const file: DropFile = { name: "slow.png", size: pngBytes().length, arrayBuffer: async () => { await gate; return pngBytes().buffer as ArrayBuffer; } };
    return { file, release };
  }

  const leftTab = "\"slow.png\" was not inserted: the document of the drop is no longer the active tab; try the drop again.";

  it("holds a later drop behind a slow drop whose tab was closed (audit-d8, defect, pinned)", async () => {
    const slow = slowPicture();
    try {
      await twoTabs(platform);
      expect(activeTabId()).toBe("initial");
      const second = tabIds()[1]!;
      await browserDrop([slow.file], { x: 100, y: 100 });
      expect(status()).toBe("Reading the dropped picture…");
      await clickTab(second);
      await closeTab("initial");
      await eventually(() => expect(tabIds()).toEqual([second]));

      const fast = dropFile("fast.png", pngBytes());
      await browserDrop([fast], { x: 200, y: 200 });
      await settle();
      await settle();
      // PINS BUG (audit-d8): the later drop is not even read while the dead drop's read is pending
      expect(fast.reads()).toBe(0);
      expect(pictures()).toHaveLength(0);
      expect(status()).not.toMatch(/^Reading/);
      expect(dirty(second)).toBe(false);
      expect(canUndo()).toBe("false");

      slow.release();
      await eventually(() => expect(status()).toBe("Inserted picture fast.png"));
      expect(pictures()).toHaveLength(1);
      expect(fast.reads()).toBe(1);
      expect(dirty(second)).toBe(true);
      expect(canUndo()).toBe("true");

      await command("edit.undo");
      expect(status()).toBe("Undid Insert Image");
      expect(pictures()).toHaveLength(0);
      expect(canUndo()).toBe("false");
    } finally {
      slow.release();
    }
  });

  it("holds a drop on the tab in front behind a slow drop left on another tab (audit-d8, defect, pinned)", async () => {
    const slow = slowPicture();
    try {
      await twoTabs(platform);
      expect(activeTabId()).toBe("initial");
      const second = tabIds()[1]!;
      await browserDrop([slow.file], { x: 100, y: 100 });
      expect(status()).toBe("Reading the dropped picture…");
      await clickTab(second);
      await eventually(() => expect(activeTabId()).toBe(second));

      const fast = dropFile("fast.png", pngBytes());
      await browserDrop([fast], { x: 200, y: 200 });
      await settle();
      await settle();
      // PINS BUG (audit-d8): the later drop is not even read while the dead drop's read is pending
      expect(fast.reads()).toBe(0);
      expect(pictures()).toHaveLength(0);
      expect(status()).not.toMatch(/^Reading/);
      expect(dirty(second)).toBe(false);

      slow.release();
      await eventually(() => expect(status()).toBe("Inserted picture fast.png"));
      expect(pictures()).toHaveLength(1);
      expect(fast.reads()).toBe(1);
      expect(dirty(second)).toBe(true);

      // The tab the slow drop was left on hears of the refusal, and holds no picture.
      await clickTab("initial");
      await eventually(() => expect(snapshot().title).toBe("First"));
      expect(activeTabId()).toBe("initial");
      expect(status()).toBe(leftTab);
      expect(pictures()).toHaveLength(0);
      expect(dirty("initial")).toBe(false);
    } finally {
      slow.release();
    }
  });

  it("commits two drops on one tab in drop order, each as its own undo entry", async () => {
    const slow = slowPicture();
    try {
      await mount(undefined, platform);
      await browserDrop([slow.file], clientOf({ x: 100, y: 100 }));
      const fast = dropFile("fast.png", pngBytes());
      await browserDrop([fast], clientOf({ x: 300, y: 300 }));
      await settle();
      expect(fast.reads()).toBe(0);
      expect(status()).toBe("Reading the dropped picture…");

      slow.release();
      await eventually(() => expect(pictures()).toHaveLength(2));
      await eventually(() => expect(status()).toBe("Inserted picture fast.png"));
      expect(pictures().map(centre)).toEqual([{ x: 100, y: 100 }, { x: 300, y: 300 }]);
      expect(canUndo()).toBe("true");

      await command("edit.undo");
      expect(status()).toBe("Undid Insert Image");
      expect(pictures().map(centre)).toEqual([{ x: 100, y: 100 }]);
      expect(canUndo()).toBe("true");

      await command("edit.undo");
      expect(status()).toBe("Undid Insert Image");
      expect(pictures()).toHaveLength(0);
      expect(canUndo()).toBe("false");
    } finally {
      slow.release();
    }
  });

  it("keeps exactly one drop listener on the window across an insert, undo, redo and a page-size change", async () => {
    const isDrop = (args: unknown[]) => args[0] === "drop";
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const adds = () => add.mock.calls.filter(isDrop).length;
    const live = () => adds() - remove.mock.calls.filter(isDrop).length;

    await mount(undefined, platform);
    expect(live()).toBe(1);
    const addsAfterMount = adds();

    await browserDrop([dropFile("one.png", pngBytes())], clientOf({ x: 100, y: 100 }));
    await eventually(() => expect(status()).toBe("Inserted picture one.png"));
    expect(pictures()).toHaveLength(1);
    await command("edit.undo");
    await command("edit.redo");
    await settle();
    expect(pictures()).toHaveLength(1);
    expect(live()).toBe(1);
    // No re-subscription across an insert, an undo and a redo.
    expect(adds()).toBe(addsAfterMount);

    // The listener may be replaced here; only that one stays live is asserted.
    await command("page.setSize.a4");
    await settle();
    expect(live()).toBe(1);

    await browserDrop([dropFile("two.png", pngBytes())], clientOf({ x: 200, y: 200 }));
    await eventually(() => expect(status()).toBe("Inserted picture two.png"));
    expect(pictures()).toHaveLength(2);
    expect(live()).toBe(1);
  });

  it("subscribes the desktop drop listener before the native open queue at mount", async () => {
    native.desktop = true;
    native.stat.mockImplementation(async path => ({ size: native.files.get(path)?.length ?? 0 }));
    await mount(createPhase4Document("Desktop"), platform);
    await eventually(() => expect(native.events.has(DOCUMENT_FILE_DROP_EVENT)).toBe(true));
    const openDocument = "listen chemdraft://open-document";
    await eventually(() => expect(native.subscriptions).toContain(openDocument));
    // Whole entries: a sibling event named after the drop event (its name plus a suffix) never counts.
    const listens = native.subscriptions.filter(entry => entry.startsWith("listen "));
    const dropListen = `listen ${DOCUMENT_FILE_DROP_EVENT}`;
    expect(listens.filter(entry => entry === dropListen)).toHaveLength(1);
    expect(listens.indexOf(dropListen)).toBeLessThan(listens.indexOf(openDocument));
  });
});

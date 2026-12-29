// @vitest-environment jsdom
// The document window in the browser demo: what is gone, what asks before closing, and what it says.
import { readFileSync } from "node:fs";
import { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import packageInfo from "../package.json";
import { MainWindow } from "./MainWindow";
import { atomProblemCommandId, atomProblemSnapshot } from "./atomProblemCommands";
import { createToolsetToggleCommandId } from "@chemdraft/toolset-registry";
import { molecularInspectorToolsetId } from "./commands";
import { DRAW_MODEL3D_VIEW_SETTLING } from "./documentWindow/workshop3d/drawModel3dView";
import { MODEL_ONLY_EDIT_STATUS, NOT_FINISHED_STATUS, OUTDATED_STATUS } from "./documentWindow/workshop3d/useWorkshop3d";
import { attachModel3d, defaultModel3dSettings, MODEL3D_KEY, model3dGraphSignature } from "@chemdraft/chem-core";
import {
  createPhase4Document, getSelectedMolecule, insertNativeSingleBondMolecule,
  insertTableIntoDocument, selectDocumentObjects
} from "./documentWorkflow";
import { REPORT_BUG_COMMAND_ID } from "./problemReports";
import { problemDocument } from "./testSupport/atomProblemFixtures";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { commitUserEditForTests } from "./testing/userEditCommit";
import { defaultVisibleToolsetIds, getToolbarsMenuModel } from "./toolsets";
import { DOM_COMMAND_EVENT } from "./window-manager";
import * as clipboard from "./clipboard";
import { writeClipboardItems } from "./clipboard";
import * as depictionClient from "./depiction2d/client";
import { WEB_DEMO_HIDDEN_COMMAND_IDS } from "./webDemo/hiddenCommands";
import { WEB_DEMO_COPY_STATUS, WEB_DEMO_ISSUE_URL } from "./webDemo/text";
import { WEB_DEMO_FIRST_OBJECT_EVENT } from "./webDemo/useWebDemoHost";

const demo = vi.hoisted(() => ({ on: true }));
vi.mock("./webDemo/flag", () => ({ get WEB_DEMO() { return demo.on; } }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
vi.mock("./clipboard", async original => ({ ...await original<typeof import("./clipboard")>(), writeClipboardItems: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no pointer capture.
Object.assign(HTMLElement.prototype, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false });

let container: HTMLDivElement, root: Root;
const opened = vi.fn<(...args: unknown[]) => null>(() => null);
const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
const objectCount = () => container.querySelectorAll("[data-object-id]").length;

beforeEach(() => {
  demo.on = true;
  opened.mockClear();
  vi.mocked(writeClipboardItems).mockReset().mockResolvedValue({ ok: true, written: ["text/plain"], failed: [], warnings: [] });
  // Everything that would open the automation bridge in the ordinary web build.
  window.history.replaceState(null, "", "/?agentBridge=1&chemdraftAgentBridge=1#openDocumentText=hello");
  const storage = new MemoryStorage();
  storage.setItem("chemdraft.agentBridge", "enabled");
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("__WEB_DEMO_LABEL__", "preview");
  vi.stubGlobal("open", opened);
  // Save hands the file to the browser as a download.
  vi.stubGlobal("URL", class extends URL {
    static override createObjectURL = () => "blob:file";
    static override revokeObjectURL = () => undefined;
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const table = () => {
  let id = 0;
  return insertTableIntoDocument(createPhase4Document(), { rows: 2, columns: 2, headerRows: 1, preset: "three-line",
    center: { x: 300, y: 300 }, newId: prefix => `${prefix}_${++id}` });
};
const molecule = () => insertNativeSingleBondMolecule(createPhase4Document(), { x: 300, y: 300 });
async function mount(source = molecule(), platform: "macos" | "windows" | "linux" = "macos", palettes: "hidden" | "floating" = "hidden") {
  await act(async () => root.render(<MainWindow initialDocument={source} initialActiveToolCommandId="tool.select"
    initialPaletteMode={palettes} initialCrosshairsVisible={false} initialRulersVisible={false} nativePalette={false}
    shortcutPlatform={platform} />));
}
async function command(commandId: string) {
  await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
  await act(async () => { await vi.dynamicImportSettled(); });
}
async function key(init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => { window.dispatchEvent(event); });
  return event;
}
const pageRect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
/** jsdom has no layout: the page fills the window's top left corner at 100%. */
function layOutPage() {
  for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => pageRect;
}
/** Dispatches only. Wrap it in `act`, so that a test can look before React has drawn. */
function pointer(target: Element, type: string, x: number, y: number, buttons = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
  target.dispatchEvent(event);
}
/** Types into a controlled field, as the browser reports it. */
async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
  });
}
/**
 * Lets the page's one-frame repaint ("Ghost-pixel scrub" in MainWindow.tsx) end, so a look at the
 * whole page's HTML does not depend on how fast the computer reached it. Frames run in the order
 * they were asked for, so this one comes after any scrub already waiting.
 */
async function afterScrubFrame() {
  await act(async () => { await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve())); });
}
const closing = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };

describe("hidden commands in the demo window", () => {
  it("do nothing when they are sent straight to the window", async () => {
    await mount();
    await afterScrubFrame();
    const before = { html: container.innerHTML, dialogs: document.querySelectorAll('[role="dialog"]').length };
    for (const id of WEB_DEMO_HIDDEN_COMMAND_IDS) {
      await command(id);
      expect(document.querySelectorAll('[role="dialog"]').length, id).toBe(before.dialogs);
    }
    expect(opened).not.toHaveBeenCalled();
    await afterScrubFrame();
    expect(container.innerHTML).toBe(before.html);
    // The same route does work for a command the demo has.
    await command("view.toggleRulers");
    await afterScrubFrame();
    expect(container.innerHTML).not.toBe(before.html);
  });

  it.each([["macos", { metaKey: true }], ["windows", { ctrlKey: true }], ["linux", { ctrlKey: true }]] as const)(
    "leave their keys to the browser on %s", async (platform, modifier) => {
      await mount(molecule(), platform);
      const event = await key({ key: ",", code: "Comma", ...modifier });
      expect(event.defaultPrevented).toBe(false);
      expect(opened).not.toHaveBeenCalled();
      // A shortcut the demo keeps still belongs to the app.
      expect((await key({ key: "a", code: "KeyA", ...modifier })).defaultPrevented).toBe(true);
    });

  it("are in no menu the window draws", async () => {
    await mount();
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".menu-section-button")];
    expect(buttons.map(button => button.textContent)).toEqual(["ChemDraft", "File", "Edit", "Insert", "View", "Structure", "Analyze", "Help"]);
    for (const button of buttons) {
      await act(async () => button.click());
      const shown = [...container.querySelectorAll<HTMLElement>("[data-command-id]")].map(item => item.dataset.commandId);
      expect(shown.length).toBeGreaterThan(0);
      for (const id of WEB_DEMO_HIDDEN_COMMAND_IDS) expect(shown).not.toContain(id);
      await act(async () => button.click());
    }
  });
});

describe("the demo window at the start", () => {
  it("opens the Main toolbar only, at the left edge below the ruler", async () => {
    await mount(molecule(), "macos", "floating");
    expect([...defaultVisibleToolsetIds]).toEqual(["core.main"]);
    const palettes = [...container.querySelectorAll<HTMLElement>("[data-floating-palette]")];
    expect(palettes.map(palette => palette.dataset.toolsetId)).toEqual(["core.main"]);
    expect(palettes[0]!.style.getPropertyValue("--palette-x")).toBe("8px");
    expect(palettes[0]!.style.getPropertyValue("--palette-y")).toBe("104px");
    const shown = [...palettes[0]!.querySelectorAll<HTMLElement>("[data-command-id]")].map(item => item.dataset.commandId);
    for (const id of WEB_DEMO_HIDDEN_COMMAND_IDS) expect(shown).not.toContain(id);
  });

  it("has no automation bridge, whatever the address and the stored flag say", async () => {
    await mount();
    await act(async () => { await vi.dynamicImportSettled(); window.dispatchEvent(new Event("hashchange")); });
    expect(window.__CHEMDRAFT_AGENT__).toBeUndefined();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(status()).not.toContain("bridge");
  });

  it("names itself in the title, the corner and About, with no session, branch or worktree", async () => {
    await mount();
    const stamp = `ChemDraft ${packageInfo.version} preview · browser demo`;
    expect(document.title).toMatch(/^[^—]+ — ChemDraft browser demo$/);
    const corner = container.querySelector<HTMLElement>("[data-build-stamp]")!;
    expect([corner.textContent, corner.title]).toEqual([stamp, stamp]);
    await command("help.about");
    expect(opened).toHaveBeenCalledTimes(1);
    const url = new URL(String(opened.mock.calls[0]![0]));
    expect([url.searchParams.get("window"), url.searchParams.get("buildStamp")]).toEqual(["about", stamp]);
    // About alone adds the build code; the corner keeps the line it had.
    vi.stubGlobal("__WEB_DEMO_BUILD__", "1fcdf383");
    await command("help.about");
    expect(new URL(String(opened.mock.calls[1]![0])).searchParams.get("buildStamp")).toBe(`${stamp} · build 1fcdf383`);
    expect(corner.textContent).toBe(stamp);
  });

  it("announces the first object, not an empty page", async () => {
    const first = vi.fn();
    window.addEventListener(WEB_DEMO_FIRST_OBJECT_EVENT, first);
    try {
      await mount(createPhase4Document());
      expect(first).not.toHaveBeenCalled();
      await act(async () => root.unmount());
      root = createRoot(container);
      await mount();
      expect(first).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener(WEB_DEMO_FIRST_OBJECT_EVENT, first); }
  });
});

describe("reports and copying in the demo", () => {
  it("opens the blank issue page for Report a Bug, with nothing about the drawing in the address", async () => {
    await mount();
    await command(REPORT_BUG_COMMAND_ID);
    expect(opened.mock.calls).toEqual([[WEB_DEMO_ISSUE_URL, "_blank", "noopener,noreferrer"]]);
    expect(status()).toContain("issue page");
  });

  it("says after Copy how to reach other programs, from the menu and from the keyboard", async () => {
    await mount();
    await command("edit.selectAll");
    await command("clipboard.copy");
    expect(writeClipboardItems).toHaveBeenCalledTimes(1);
    expect(status()).toBe(WEB_DEMO_COPY_STATUS);
    await command("view.toggleRulers");
    const setData = vi.fn();
    const event = Object.assign(new Event("copy", { bubbles: true, cancelable: true }), { clipboardData: { setData, items: { add: vi.fn() } } });
    await act(async () => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalled();
    expect(status()).toBe(WEB_DEMO_COPY_STATUS);
  });

  it("says after Save that the browser is downloading the file, not that it was saved", async () => {
    await mount();
    await command("document.save");
    expect(status()).toBe("Downloading Untitled.chemdraft. Look in your browser's downloads.");
    expect(status()).not.toContain("Saved");
  });

  it("keeps the ordinary words for Save in the ordinary build", async () => {
    demo.on = false;
    // Without the demo nothing closes the automation bridge, so the address and the stored flag must not open it.
    window.history.replaceState(null, "", "/");
    localStorage.removeItem("chemdraft.agentBridge");
    await mount();
    await command("document.save");
    expect(status()).toBe("Saved Untitled.chemdraft");
  });

  it("keeps the ordinary words for a table, whose cells other programs can paste", async () => {
    await mount(table());
    await command("edit.selectAll");
    await command("clipboard.copy");
    expect(status()).toContain("Copied ChemDraft selection");
  });
});

describe("Paste from the menu bar", () => {
  // In the menu bar's open menu, and over the drawing area too, which the menu lies on.
  const MENU = { x: 100, y: 40 };
  const hover = (at: { x: number; y: number }) => act(async () => pointer(container.querySelector(".page")!, "pointermove", at.x, at.y, 0));
  const click = (selector: string) => act(async () => {
    container.querySelector<HTMLButtonElement>(selector)!.click();
    await vi.dynamicImportSettled();
  });
  async function pasteFromMenuBar() {
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>(".menu-section-button")]
      .find(button => button.textContent === "Edit")!.click());
    await click('[role="menuitem"][data-command-id="clipboard.paste"]');
  }
  /** Where each object on the page is drawn, in the order they were added. */
  const places = () => [...container.querySelectorAll<HTMLElement>("[data-object-id]")].map(element => element.getAttribute("style"));
  /** A window with its one molecule copied. The drawing area shows `view`, by default the whole page. */
  async function copied(view = { width: 792, height: 612 }) {
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount();
    layOutPage();
    const canvas = container.querySelector(".canvas-region")!;
    Object.defineProperties(canvas, { clientWidth: { value: view.width }, clientHeight: { value: view.height } });
    await command("edit.selectAll");
    await command("clipboard.copy");
  }

  const PAGE = createPhase4Document().pages[0]!;
  /** A small drawing area, scrolled so that it shows these page coordinates. The molecule, at 300, 300, is outside. */
  const SHOWN = { x: 450, y: 350, width: 300, height: 200 };
  const SHOWN_MIDDLE = { x: SHOWN.x + SHOWN.width / 2, y: SHOWN.y + SHOWN.height / 2 };
  function scrollAway() {
    const x = -SHOWN.x, y = -SHOWN.y;
    container.querySelector<HTMLElement>(".page")!.getBoundingClientRect = () => ({ x, y, left: x, top: y,
      right: x + PAGE.width, bottom: y + PAGE.height, width: PAGE.width, height: PAGE.height, toJSON: () => ({}) }) as DOMRect;
  }
  /** Each object's frame on the page, in the order they were added. */
  const frames = () => [...container.querySelectorAll<HTMLElement>("[data-object-id]")].map(({ style }) => ({
    x: parseFloat(style.left) * PAGE.width / 100, y: parseFloat(style.top) * PAGE.height / 100,
    width: parseFloat(style.width) * PAGE.width / 100, height: parseFloat(style.height) * PAGE.height / 100
  }));
  function expectShown(frame: ReturnType<typeof frames>[number]) {
    expect(frame.x).toBeGreaterThanOrEqual(SHOWN.x);
    expect(frame.y).toBeGreaterThanOrEqual(SHOWN.y);
    expect(frame.x + frame.width).toBeLessThanOrEqual(SHOWN.x + SHOWN.width);
    expect(frame.y + frame.height).toBeLessThanOrEqual(SHOWN.y + SHOWN.height);
  }

  it("puts a copy made in the app in the part of the page that shows, also after scrolling away from its source", async () => {
    await copied(SHOWN);
    scrollAway();
    await hover({ x: 40, y: 10 });
    await pasteFromMenuBar();
    const [source, copy] = frames();
    expectShown(copy!);
    expect(copy!.x + copy!.width / 2).toBeCloseTo(SHOWN_MIDDLE.x, 0);
    expect(copy!.y + copy!.height / 2).toBeCloseTo(SHOWN_MIDDLE.y, 0);
    expect(source!.x + source!.width).toBeLessThan(SHOWN.x);
  });

  it("sets a second and a third paste beside the first, all in view, wherever the pointer was", async () => {
    await copied(SHOWN);
    scrollAway();
    await pasteFromMenuBar();
    await pasteFromMenuBar();
    await pasteFromMenuBar();
    const unpointed = frames().slice(1);
    expect(unpointed).toHaveLength(3);
    unpointed.forEach(expectShown);
    expect(new Set(unpointed.map(({ x, y }) => `${x},${y}`)).size).toBe(3);

    await copied(SHOWN);
    scrollAway();
    for (let paste = 0; paste < 3; paste += 1) {
      await hover({ x: 100 + paste * 20, y: 40 });
      await pasteFromMenuBar();
    }
    expect(frames().slice(1)).toEqual(unpointed);
  });

  it("puts pasted SMILES in the middle of the part of the page that shows", async () => {
    await ensureOclResources();
    vi.spyOn(depictionClient, "depictSmilesOffThread")
      .mockImplementation(async smiles => ({ depiction: depictSmiles2D(smiles), stereoCount: 0 }));
    await copied(SHOWN);
    scrollAway();
    vi.spyOn(clipboard, "readClipboardPayload")
      .mockResolvedValue({ types: ["text/plain"], textItems: [{ type: "text/plain", text: "CCO" }] });
    await hover({ x: 40, y: 10 });
    await pasteFromMenuBar();
    // The structure is drawn after the click returns.
    for (let turn = 0; turn < 500 && frames().length < 2; turn += 1) {
      await act(() => new Promise<void>(resolve => setTimeout(resolve, 10)));
    }
    expect(frames(), status()).toHaveLength(2);
    const pasted = frames()[1]!;
    expectShown(pasted);
    expect(pasted.x + pasted.width / 2).toBeCloseTo(SHOWN_MIDDLE.x, 0);
    expect(pasted.y + pasted.height / 2).toBeCloseTo(SHOWN_MIDDLE.y, 0);
  }, 30_000);

  it("leaves Paste by key and from a right click where the pointer is", async () => {
    await copied();
    await pasteFromMenuBar();
    const middle = places()[1];

    await copied();
    await hover(MENU);
    const event = Object.assign(new Event("paste", { bubbles: true, cancelable: true }),
      { clipboardData: { getData: () => "", items: [], types: [], files: [] } });
    await act(async () => { window.dispatchEvent(event); await vi.dynamicImportSettled(); });
    expect(places()).toHaveLength(2);
    expect(places()[1]).not.toBe(middle);

    await copied();
    await act(async () => { container.querySelector(".page")!.dispatchEvent(new MouseEvent("contextmenu",
      { bubbles: true, cancelable: true, clientX: 600, clientY: 450 })); });
    await click('[role="menu"] [data-command-id="clipboard.paste"]');
    expect(places()).toHaveLength(2);
    expect(places()[1]).not.toBe(middle);
  });
});

describe("closing the page with unsaved work", () => {
  const tabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const mark = () => container.querySelector('[aria-label="Unsaved changes"]');

  it("does not ask when nothing has changed", async () => {
    await mount();
    expect(closing()).toBe(false);
    await mount(createPhase4Document());
    expect(closing()).toBe(false);
  });

  it("asks for the open tab, also once Save has started the download, and after the next change", async () => {
    await mount();
    await command("edit.selectAll");
    await command("layout.duplicate");
    expect(objectCount()).toBeGreaterThan(0);
    expect(closing()).toBe(true);
    await command("document.save");
    // The page cannot tell whether the visitor kept the download.
    expect(closing()).toBe(true);
    await command("layout.duplicate");
    expect(closing()).toBe(true);
  });

  it("asks right after the first edit of a drawing that was never saved, before React draws it", async () => {
    await mount(createPhase4Document());
    expect(closing()).toBe(false);
    let asked: boolean | undefined, shown: number | undefined;
    await act(async () => {
      commitUserEditForTests(molecule(), "Add Bond");
      // The same task: neither the drawing nor its unsaved flag has been through a render.
      asked = closing();
      shown = objectCount();
    });
    expect([asked, shown]).toEqual([true, 0]);
    expect(objectCount()).toBeGreaterThan(0);
    expect(closing()).toBe(true);
  });

  it("asks for a tab that was left in the same task as its edit, before React has drawn the edit", async () => {
    await mount(createPhase4Document());
    let asked: boolean | undefined;
    await act(async () => {
      commitUserEditForTests(molecule(), "Add Bond");
      // The switch stores the tab with the unsaved flag as it was before any render set it. Its drawing is the edit.
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "document.new" } }));
      asked = closing();
    });
    expect(tabs()).toHaveLength(2);
    expect(asked).toBe(true);
    expect(closing()).toBe(true);
  });

  it("does not ask for a bond drawn on a blank page and then undone", async () => {
    await mount(createPhase4Document());
    await act(async () => { commitUserEditForTests(molecule(), "Add Bond"); });
    expect(objectCount()).toBeGreaterThan(0);
    expect(closing()).toBe(true);
    await command("edit.undo");
    expect(objectCount()).toBe(0);
    // The app's own mark still says unsaved: Undo in a tab that was never saved keeps it. The page is blank again.
    expect(mark()).not.toBeNull();
    expect(closing()).toBe(false);
    await command("document.new");
    expect(tabs()).toHaveLength(2);
    expect(closing()).toBe(false);
  });

  it("asks for a saved tab in the background whose saved drawing is back, as for one that really changed", async () => {
    await mount();
    await command("document.save");
    await command("edit.selectAll");
    await command("layout.duplicate");
    expect(closing()).toBe(true);
    let asked: boolean | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "edit.undo" } }));
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "document.new" } }));
      asked = closing();
    });
    expect(tabs()).toHaveLength(2);
    // Nothing is unsaved in it any more, but it was saved with a download and holds objects.
    expect(asked).toBe(true);
    expect(closing()).toBe(true);
    // Back in the first tab, Redo makes the same change again, and then that tab is the one in the background.
    await act(async () => tabs()[0]!.click());
    await command("edit.redo");
    await act(async () => tabs()[1]!.click());
    expect(closing()).toBe(true);
  });

  it("asks right after Undo back to the saved drawing too, before React draws it, because of the download", async () => {
    await mount();
    await command("document.save");
    await command("edit.selectAll");
    const saved = objectCount();
    await command("layout.duplicate");
    expect(closing()).toBe(true);
    let asked: boolean | undefined, shown: number | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "edit.undo" } }));
      asked = closing();
      shown = objectCount();
    });
    expect(shown).toBeGreaterThan(saved);
    expect(objectCount()).toBe(saved);
    expect(asked).toBe(true);
    expect(closing()).toBe(true);
    await command("edit.redo");
    expect(closing()).toBe(true);
  });

  it("leaves a held press alone, and counts it from the moment it is released", async () => {
    await mount(createPhase4Document());
    await command("tool.bond");
    layOutPage();
    const page = container.querySelector(".page")!;
    await act(async () => pointer(page, "pointerdown", 300, 300));
    await act(async () => pointer(page, "pointermove", 340, 320));
    await afterScrubFrame();
    const held = container.innerHTML;
    expect(objectCount()).toBeGreaterThan(0);
    expect(closing()).toBe(false);
    await act(async () => undefined);
    await afterScrubFrame();
    expect(container.innerHTML).toBe(held);
    let asked: boolean | undefined;
    await act(async () => { pointer(page, "pointerup", 340, 320, 0); asked = closing(); });
    expect(asked).toBe(true);
    expect(objectCount()).toBeGreaterThan(0);
    expect(mark()).not.toBeNull();
  });

  it("asks for a tab in the background", async () => {
    await mount();
    await command("edit.selectAll");
    await command("layout.duplicate");
    await command("document.new");
    expect(tabs()).toHaveLength(2);
    expect(tabs().find(tab => tab.getAttribute("aria-selected") === "true")!.querySelector('[aria-label="Unsaved changes"]')).toBeNull();
    expect(closing()).toBe(true);
  });

  it("asks for text typed in an open table cell, and leaves the cell as it is", async () => {
    await mount(table());
    await command("edit.selectAll");
    await key({ key: "Enter" });
    const cell = () => container.querySelector<HTMLTextAreaElement>("[data-table-cell-editor] textarea")!;
    expect(cell()).not.toBeNull();
    expect(closing()).toBe(false);
    await type(cell(), "5 mol%");
    expect(closing()).toBe(true);
    expect(cell().value).toBe("5 mol%");
  });

  it("asks for a saved table whose old text is back in a cell that is still open, because of the download", async () => {
    await mount(table());
    await command("document.save");
    await command("edit.selectAll");
    await key({ key: "Enter" });
    const cell = () => container.querySelector<HTMLTextAreaElement>("[data-table-cell-editor] textarea")!;
    const old = cell().value;
    await type(cell(), "5 mol%");
    expect(closing()).toBe(true);
    await type(cell(), old);
    // The app's own mark still says unsaved: typing sets it, whatever is typed.
    expect(mark()).not.toBeNull();
    expect(closing()).toBe(true);
    expect(cell().value).toBe(old);
  });

  it.each([["after a Save", true], ["in a drawing that was never saved", false]])(
    "asks for text typed in an open atom label, which the app's own unsaved mark does not count yet, %s", async (_name, saved) => {
    const drawing = molecule();
    const object = drawing.pages[0]!.objects.find(candidate => candidate.type === "molecule")!;
    if (object.type !== "molecule") throw new Error("The drawing has no molecule.");
    await mount(selectDocumentObjects(drawing, drawing.pages[0]!.id, []));
    if (saved) await command("document.save");
    await command("tool.atom");
    layOutPage();
    await act(async () => pointer(container.querySelector(`[data-object-id="${object.id}"]`)!, "pointerdown", object.atoms[0]!.x, object.atoms[0]!.y));
    const editor = () => container.querySelector<HTMLInputElement>('[data-atom-label-editor="true"]')!;
    expect(editor()).not.toBeNull();
    // After a Save the download alone asks, with nothing typed yet.
    expect(closing()).toBe(saved);
    await type(editor(), "OH");
    expect(mark()).toBeNull();
    expect(closing()).toBe(true);
    expect(editor().value).toBe("OH");
    expect(mark()).toBeNull();
  });
});

describe("closing after a download", () => {
  const tabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const closeButtons = () => [...container.querySelectorAll<HTMLButtonElement>(".document-tab-close")];
  const question = () => container.querySelector<HTMLElement>('[role="dialog"]');
  const button = (name: string) => [...question()!.querySelectorAll<HTMLButtonElement>("button")].find(candidate => candidate.textContent === name)!;
  const downloads = () => vi.mocked(HTMLAnchorElement.prototype.click).mock.calls.length;
  const KEPT = "Close this drawing?";
  const UNSAVED = "Save changes before closing?";
  const KEPT_TEXT = "ChemDraft cannot tell whether your browser kept Untitled.chemdraft. Check your downloads before you close it.";
  const press = async (target: HTMLElement) => { await act(async () => target.click()); await act(async () => { await vi.dynamicImportSettled(); }); };
  const deleteAll = async () => {
    await command("edit.selectAll");
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })); });
  };

  describe("the page", () => {
    it("asks after Save, and again after a tab switch", async () => {
      await mount();
      expect(closing()).toBe(false);
      await command("document.save");
      expect(objectCount()).toBeGreaterThan(0);
      expect(closing()).toBe(true);
      // The saved tab is now parked, with nothing unsaved in it.
      await command("document.new");
      expect(tabs()).toHaveLength(2);
      expect(closing()).toBe(true);
    });

    it("does not ask for a saved drawing once every object is gone and that is saved too", async () => {
      await mount();
      await command("document.save");
      await deleteAll();
      expect(objectCount()).toBe(0);
      // The file the visitor may not have kept still holds the drawing, and the page differs from it.
      expect(closing()).toBe(true);
      await command("document.save");
      expect(closing()).toBe(false);
    });

    it("keeps today's rules for a drawing opened from a file and not changed, in front or parked", async () => {
      await mount();
      expect(closing()).toBe(false);
      await command("document.new");
      expect(tabs()).toHaveLength(2);
      expect(closing()).toBe(false);
    });

    it("does not ask about a tab that was closed after its download", async () => {
      await mount();
      await command("document.save");
      await command("document.new");
      expect(closing()).toBe(true);
      await press(closeButtons()[0]!);
      expect(question()?.getAttribute("aria-label")).toBe(KEPT);
      await press(button("Close"));
      expect(tabs()).toHaveLength(1);
      expect(closing()).toBe(false);
    });
  });

  describe("a tab", () => {
    it("asks in words of its own, with Cancel focused, and Cancel leaves everything as it was", async () => {
      await mount();
      await command("document.save");
      await press(closeButtons()[0]!);
      expect(question()!.getAttribute("aria-label")).toBe(KEPT);
      expect(question()!.querySelector("h2")!.textContent).toBe(KEPT);
      expect(question()!.querySelector("p")!.textContent).toBe(KEPT_TEXT);
      // The dialog keeps its places: "Don't Save" becomes Close, and Save, on the right, becomes Save again.
      expect([...question()!.querySelectorAll("button")].map(candidate => candidate.textContent)).toEqual(["Cancel", "Close", "Save again"]);
      expect(document.activeElement).toBe(button("Cancel"));
      await press(button("Cancel"));
      expect(question()).toBeNull();
      expect(tabs()).toHaveLength(1);
      expect(objectCount()).toBeGreaterThan(0);
      expect(closing()).toBe(true);
    });

    it("keeps its focus inside, and Escape cancels", async () => {
      await mount();
      await command("document.save");
      await press(closeButtons()[0]!);
      const dialogKeys = async (init: KeyboardEventInit) => act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
      });
      await dialogKeys({ key: "Tab", shiftKey: true });
      expect(document.activeElement).toBe(button("Save again"));
      await dialogKeys({ key: "Tab" });
      expect(document.activeElement).toBe(button("Cancel"));
      await dialogKeys({ key: "Escape" });
      expect(question()).toBeNull();
      expect(tabs()).toHaveLength(1);
    });

    it("downloads again on Save again and stays open", async () => {
      await mount();
      await command("document.save");
      await press(closeButtons()[0]!);
      const before = downloads();
      await press(button("Save again"));
      expect(downloads()).toBe(before + 1);
      expect(question()!.getAttribute("aria-label")).toBe(KEPT);
      expect(question()!.querySelector("p")!.textContent).toBe(KEPT_TEXT);
      expect(tabs()).toHaveLength(1);
      expect(document.activeElement).toBe(button("Cancel"));
    });

    it("closes on Close", async () => {
      await mount();
      await command("document.new");
      await command("document.save");
      // Two tabs; the saved one is empty, so only the first one has anything to keep. Save the first too.
      await press(tabs()[0]!);
      await command("document.save");
      await press(closeButtons()[0]!);
      await press(button("Close"));
      expect(question()).toBeNull();
      expect(tabs()).toHaveLength(1);
    });

    it("turns the question for unsaved changes into this one after Save, and does not close", async () => {
      await mount();
      await command("edit.selectAll");
      await command("layout.duplicate");
      await press(closeButtons()[0]!);
      expect(question()!.getAttribute("aria-label")).toBe(UNSAVED);
      expect([...question()!.querySelectorAll("button")].map(candidate => candidate.textContent)).toEqual(["Cancel", "Don't Save", "Save"]);
      const before = downloads();
      await press(button("Save"));
      expect(downloads()).toBe(before + 1);
      expect(tabs()).toHaveLength(1);
      expect(question()!.getAttribute("aria-label")).toBe(KEPT);
      expect(question()!.querySelector("h2")!.textContent).toBe(KEPT);
      expect(question()!.querySelector("p")!.textContent).toBe(KEPT_TEXT);
      expect(question()!.querySelector('[role="status"]')).toBeNull();
      expect(document.activeElement).toBe(button("Cancel"));
      await press(button("Close"));
      expect(question()).toBeNull();
      expect(closing()).toBe(false);
    });

    it("leaves Cancel and Don't Save in the question for unsaved changes as they were", async () => {
      await mount();
      await command("edit.selectAll");
      await command("layout.duplicate");
      await press(closeButtons()[0]!);
      await press(button("Cancel"));
      expect(question()).toBeNull();
      expect(tabs()).toHaveLength(1);
      await press(closeButtons()[0]!);
      await press(button("Don't Save"));
      expect(question()).toBeNull();
      expect(closing()).toBe(false);
    });

    it("asks for a tab in the background too, bringing it to the front", async () => {
      await mount();
      await command("document.save");
      await command("document.new");
      expect(tabs()[1]!.getAttribute("aria-selected")).toBe("true");
      await press(closeButtons()[0]!);
      expect(question()!.getAttribute("aria-label")).toBe(KEPT);
      expect(tabs()[0]!.getAttribute("aria-selected")).toBe("true");
      await press(button("Close"));
      expect(tabs()).toHaveLength(1);
    });

    it("closes an empty page at once", async () => {
      await mount(createPhase4Document());
      await command("document.new");
      await command("document.save");
      expect(objectCount()).toBe(0);
      await press(closeButtons()[1]!);
      expect(question()).toBeNull();
      expect(tabs()).toHaveLength(1);
    });

    it("closes at once in the ordinary build", async () => {
      demo.on = false;
      window.history.replaceState(null, "", "/");
      localStorage.removeItem("chemdraft.agentBridge");
      await mount();
      await command("document.save");
      expect(status()).toBe("Saved Untitled.chemdraft");
      await command("document.new");
      expect(tabs()).toHaveLength(2);
      await press(closeButtons()[0]!);
      expect(question()).toBeNull();
      expect(tabs()).toHaveLength(1);
    });
  });
});

describe("the red badge on an invalid atom", () => {
  const target = { objectId: "problem_molecule", atomId: "a0" };
  const explanation = atomProblemSnapshot(problemDocument(), target, 1).explanation;
  const badge = () => container.querySelector<SVGGElement>(`[data-invalid-atom-id="${target.atomId}"]`)!;

  it.each(["click", "Enter", "menu"])("puts its explanation in the status line on %s", async how => {
    await mount(problemDocument());
    expect(explanation).toMatch(/valence/);
    if (how === "menu") {
      layOutPage();
      const object = container.querySelector(`[data-object-id="${target.objectId}"]`)!;
      await act(async () => { object.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 160, clientY: 160 })); });
      await act(async () => container.querySelector<HTMLButtonElement>(`[role="menuitem"][data-command-id="${atomProblemCommandId(target)}"]`)!.click());
    } else {
      await act(async () => {
        badge().dispatchEvent(how === "click" ? new MouseEvent("click", { bubbles: true })
          : new KeyboardEvent("keydown", { key: how, bubbles: true, cancelable: true }));
      });
    }
    expect(status()).toBe(explanation);
    expect(badge()).not.toBeNull();
    expect(closing()).toBe(false);
  });
});

describe("the toolbars after the window gets narrower", () => {
  const toolbar = () => container.querySelector<HTMLElement>("[data-floating-palette]")!;
  const place = () => ["--palette-x", "--palette-y"].map(name => toolbar().style.getPropertyValue(name));
  async function drag(fromX: number, toX: number) {
    const title = toolbar().querySelector(".palette-title")!;
    await act(async () => pointer(title, "pointerdown", fromX, 110));
    await act(async () => pointer(title, "pointermove", toX, 110));
    await act(async () => pointer(title, "pointerup", toX, 110, 0));
  }
  async function resizeTo(width: number, height: number) {
    vi.stubGlobal("innerWidth", width);
    vi.stubGlobal("innerHeight", height);
    await act(async () => { window.dispatchEvent(new Event("resize")); });
  }

  it("are pulled back inside, and the next drag starts where they are shown", async () => {
    await resizeTo(2400, 1000);
    await mount(molecule(), "macos", "floating");
    await drag(20, 1012);
    expect(place()).toEqual(["1000px", "104px"]);
    // All of Main fits at 1000 in a window this wide (it is 1320 wide at full size), so it stays.
    await resizeTo(2320, 1000);
    expect(place()).toEqual(["1000px", "104px"]);
    // Not in 1600: it comes back until all of it is inside, not only until 112 px of it are.
    await resizeTo(1600, 1000);
    expect(place()).toEqual(["280px", "104px"]);
    await resizeTo(900, 200);
    expect(place()).toEqual(["24px", "80px"]);
    // A drag keeps its own limits: it may still go to 112 px from the edge, and a pull of 100 moves 100.
    await drag(800, 1600);
    expect(place()).toEqual(["788px", "80px"]);
    await drag(800, 700);
    expect(place()).toEqual(["688px", "80px"]);
    await resizeTo(900, 200);
    expect(place()).toEqual(["24px", "80px"]);
  });
});

describe("the floating panels in the demo window", () => {
  const panels = () => [...container.querySelectorAll<HTMLElement>("[data-floating-palette]")];
  const panel = (id: string) => container.querySelector<HTMLElement>(`[data-floating-palette][data-toolset-id="${id}"]`);
  const titleBar = (id: string) => panel(id)!.querySelector<HTMLElement>(".palette-title")!;
  const closeButton = (id: string) => titleBar(id).querySelector<HTMLButtonElement>("button");
  const place = (id: string) => ["--palette-x", "--palette-y"].map(name => panel(id)!.style.getPropertyValue(name));
  const toggle = (id: string) => command(createToolsetToggleCommandId(id));
  // View > Toolbars lists these. An empty page keeps the Inspector from analyzing anything.
  const others = getToolbarsMenuModel().map(item => item.toolsetId).filter(id => id !== "core.main");
  async function mountWithAllPanels() {
    await mount(createPhase4Document(), "macos", "floating");
    for (const id of others) await toggle(id);
  }

  it("shows every toolbar and panel of View > Toolbars, so the test below covers them all", async () => {
    await mountWithAllPanels();
    expect(others).toEqual(expect.arrayContaining([molecularInspectorToolsetId, "core.drawnStructureSettings", "core.structure"]));
    expect(panels().map(shown => shown.dataset.toolsetId).sort()).toEqual(["core.main", ...others].sort());
  });

  it("ends the tall panels above the status line, and moves Art, Rings and Text up whole", async () => {
    const css = readFileSync("apps/desktop/src/webDemo/webDemo.css", "utf8");
    const tall = /^(.*) \{ max-height: calc\(100vh - var\(--palette-y\) - 28px\); \}$/m.exec(css)![1]!;
    const whole = /^(.*) \{ max-height: none; translate: .*; \}$/m.exec(css)![1]!;
    await mountWithAllPanels();
    const ids = (shown: HTMLElement[]) => shown.map(item => item.dataset.toolsetId).sort();
    expect(ids(panels().filter(shown => !shown.matches(tall)))).toEqual(["core.art", "core.main", "core.ringInspector", "core.text"]);
    expect(ids(panels().filter(shown => shown.matches(whole)))).toEqual(["core.art", "core.ringInspector", "core.text"]);
  });

  it("puts a close button at the right end of every title bar but Main's", async () => {
    await mountWithAllPanels();
    expect(titleBar("core.main").querySelector("button")).toBeNull();
    for (const id of others) {
      const bar = titleBar(id);
      const label = bar.querySelector(".palette-title-label")!.textContent!;
      expect(label, id).not.toBe("");
      const buttons = bar.querySelectorAll("button");
      expect(buttons, id).toHaveLength(1);
      expect([buttons[0]!.type, buttons[0]!.getAttribute("aria-label")], id).toEqual(["button", `Close ${label}`]);
      expect(bar.lastElementChild, id).toBe(buttons[0]);
    }
    expect(closeButton(molecularInspectorToolsetId)!.getAttribute("aria-label")).toBe("Close Molecular Inspector");
    expect(closeButton("core.structure")!.getAttribute("aria-label")).toBe("Close Structure");
  });

  it("closes the panel it is on, like the menu, and leaves the others", async () => {
    await mountWithAllPanels();
    const shown = panels().map(item => item.dataset.toolsetId);
    await toggle(molecularInspectorToolsetId);
    const byMenu = status();
    expect(panel(molecularInspectorToolsetId)).toBeNull();
    await toggle(molecularInspectorToolsetId);
    expect(panel(molecularInspectorToolsetId)).not.toBeNull();
    await act(async () => closeButton(molecularInspectorToolsetId)!.click());
    expect(panel(molecularInspectorToolsetId)).toBeNull();
    expect(status()).toBe(byMenu);
    expect(panels().map(item => item.dataset.toolsetId)).toEqual(shown.filter(id => id !== molecularInspectorToolsetId));
    // Any other panel closes the same way, Main stays.
    await act(async () => closeButton("core.drawnStructureSettings")!.click());
    expect(panel("core.drawnStructureSettings")).toBeNull();
    expect(panel("core.main")).not.toBeNull();
  });

  it.each([true, false])("does not start a drag of the panel in demo=%s, which the rest of the title bar still does", async isDemo => {
    demo.on = isDemo;
    if (!isDemo) {
      window.history.replaceState(null, "", "/");
      localStorage.removeItem("chemdraft.agentBridge");
    }
    await mount(createPhase4Document(), "macos", "floating");
    await toggle(molecularInspectorToolsetId);
    const start = place(molecularInspectorToolsetId);
    const button = closeButton(molecularInspectorToolsetId)!;
    await act(async () => pointer(button, "pointerdown", 300, 120));
    await act(async () => pointer(button, "pointermove", 400, 220));
    await act(async () => pointer(button, "pointerup", 400, 220, 0));
    expect(place(molecularInspectorToolsetId)).toEqual(start);
    expect(panel(molecularInspectorToolsetId)).not.toBeNull();
    const label = titleBar(molecularInspectorToolsetId).querySelector(".palette-title-label")!;
    await act(async () => pointer(label, "pointerdown", 300, 120));
    await act(async () => pointer(label, "pointermove", 400, 220));
    await act(async () => pointer(label, "pointerup", 400, 220, 0));
    expect(place(molecularInspectorToolsetId)).not.toEqual(start);
  });

  it("can be reached and pressed from the keyboard: it takes focus, and no key handler keeps Enter or Space from it", async () => {
    await mount(createPhase4Document(), "macos", "floating");
    await toggle(molecularInspectorToolsetId);
    const button = closeButton(molecularInspectorToolsetId)!;
    button.focus();
    expect([document.activeElement, button.tabIndex, button.disabled]).toEqual([button, 0, false]);
    // The browser turns an Enter or Space that nobody prevented into a click on the button.
    for (const keyName of ["Enter", " "]) {
      const event = new KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true });
      await act(async () => { button.dispatchEvent(event); });
      expect(event.defaultPrevented, JSON.stringify(keyName)).toBe(false);
    }
    expect(panel(molecularInspectorToolsetId)).not.toBeNull();
  });

  /** jsdom lays nothing out: the panels named here are this wide, everything else is as jsdom has it. */
  function showPanelsAtWidths(widths: Record<string, number>) {
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const width = widths[this.dataset.toolsetId ?? ""];
      if (width === undefined || !this.matches("[data-floating-palette]")) return original.call(this);
      return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 400, width, height: 400, toJSON: () => ({}) } as DOMRect;
    });
  }
  async function resizeTo(width: number, height: number) {
    vi.stubGlobal("innerWidth", width);
    vi.stubGlobal("innerHeight", height);
    await act(async () => { window.dispatchEvent(new Event("resize")); });
  }

  it("opens the Inspector, which is about 830 pixels wide, with all of it inside a window 1024 wide, and keeps it inside when the window shrinks", async () => {
    await resizeTo(1024, 700);
    showPanelsAtWidths({ [molecularInspectorToolsetId]: 830 });
    await mount(createPhase4Document(), "macos", "floating");
    await toggle(molecularInspectorToolsetId);
    // It opens at x = 232 (right edge 1062, and the close button at the right end of its title bar outside the window).
    expect(place(molecularInspectorToolsetId)[0]).toBe("194px");
    // A drag keeps its own limits (112 px of the panel inside the window), so a drag may leave part of it out.
    const label = titleBar(molecularInspectorToolsetId).querySelector(".palette-title-label")!;
    await act(async () => pointer(label, "pointerdown", 300, 120));
    await act(async () => pointer(label, "pointermove", 400, 120));
    await act(async () => pointer(label, "pointerup", 400, 120, 0));
    expect(place(molecularInspectorToolsetId)[0]).toBe("294px");
    // A resize brings it back, by its width on the page, and not further left than 8.
    await resizeTo(900, 700);
    expect(place(molecularInspectorToolsetId)[0]).toBe("70px");
    await resizeTo(600, 700);
    expect(place(molecularInspectorToolsetId)[0]).toBe("8px");
  });

  it("leaves a panel where it opens in the ordinary build, which has no such rule", async () => {
    demo.on = false;
    window.history.replaceState(null, "", "/");
    localStorage.removeItem("chemdraft.agentBridge");
    await resizeTo(1024, 700);
    showPanelsAtWidths({ [molecularInspectorToolsetId]: 830 });
    await mount(createPhase4Document(), "macos", "floating");
    await toggle(molecularInspectorToolsetId);
    expect(place(molecularInspectorToolsetId)[0]).toBe("232px");
    await resizeTo(900, 700);
    expect(place(molecularInspectorToolsetId)[0]).toBe("232px");
  });

  it("closes ordinary floating toolbars and restores them from the menu", async () => {
    demo.on = false;
    // Without the demo nothing closes the automation bridge, so the address and the stored flag must not open it.
    window.history.replaceState(null, "", "/");
    localStorage.removeItem("chemdraft.agentBridge");
    await mount(createPhase4Document(), "macos", "floating");
    async function menuItem(id: string, open = false) {
      await act(async () => container.querySelector<HTMLButtonElement>('[data-menu-section="view"]')!.click());
      const submenu = [...container.querySelectorAll<HTMLButtonElement>(".menu-has-submenu > button")].find(button => button.textContent?.includes("Toolbars"))!;
      await act(async () => submenu.click());
      const item = submenu.closest("li")!.querySelector<HTMLButtonElement>(`[role="menu"] [role="menuitemcheckbox"][data-command-id="${createToolsetToggleCommandId(id)}"]`)!;
      if (open) {
        expect(item.getAttribute("aria-checked"), id).toBe("false");
        await act(async () => item.click());
      }
      return item;
    }
    for (const id of others) {
      await menuItem(id, true);
      const checked = await menuItem(id);
      expect(checked.getAttribute("aria-checked"), id).toBe("true");
      await act(async () => container.querySelector<HTMLButtonElement>('[data-menu-section="view"]')!.click());
    }
    expect(panels().map(p => p.dataset.toolsetId).sort()).toEqual(["core.main", ...others].sort());
    for (const id of ["core.main", ...others]) {
      expect([...titleBar(id).children].map(child => child.className), id).toEqual(id === "core.main"
        ? ["palette-title-label"] : ["palette-title-label", "web-palette-close"]);
    }
    expect(container.querySelector(".web-demo-palette-close")).toBeNull();
    for (const id of others) {
      await act(async () => closeButton(id)!.click());
      expect(panels().map(p => p.dataset.toolsetId).sort()).toEqual(["core.main", ...others.filter(other => other !== id)].sort());
      await menuItem(id, true);
      const checked = await menuItem(id);
      expect(checked.getAttribute("aria-checked"), id).toBe("true");
      await act(async () => container.querySelector<HTMLButtonElement>('[data-menu-section="view"]')!.click());
      expect(panels().map(p => p.dataset.toolsetId).sort()).toEqual(["core.main", ...others].sort());
    }
  });
});

describe("the 3D Workshop in the demo", () => {
  /** A molecule with a stored current model, shown in 3D and selected: outside the demo it goes live at once. */
  function modeled() {
    const drawn = molecule();
    const { id, atoms: [from, to] } = getSelectedMolecule(drawn)!;
    return attachModel3d(drawn, id, {
      kind: MODEL3D_KEY, graphSignature: model3dGraphSignature(getSelectedMolecule(drawn)!),
      atoms: [{ element: "C", id: from!.id }, { element: "C", id: to!.id }], bonds: [[0, 1, "single"]],
      coords3d: [-0.77, 0, 0, 0.77, 0, 0], show: "3d", settings: { ...defaultModel3dSettings },
      view: { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 20, offset: { x: 0, y: 0 },
        drawnAt: [from!, to!].flatMap(atom => [atom.x - (from!.x + to!.x) / 2, atom.y - (from!.y + to!.y) / 2]) },
      updatedAt: "2026-12-26T00:00:00.000Z"
    });
  }
  const live = () => container.querySelector("[data-workshop3d-live]");
  const storedPicture = () => container.querySelector("[data-model3d-style]");
  const menu = () => container.querySelector("[aria-label='Object layer options']");
  async function rightClick(source: ReturnType<typeof molecule>) {
    layOutPage();
    const id = getSelectedMolecule(source)!.id;
    await act(async () => { container.querySelector(`[data-object-id="${id}"]`)!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 300 })); });
  }

  const toolbarEntry = () => container.querySelector<HTMLElement>('[data-floating-palette] [data-command-id="structure.openInteractive3d"]');
  const menuBarEntry = (commandId: string) => container.querySelector<HTMLElement>(`[data-command-id="${commandId}"]:not([data-floating-palette] *)`);
  async function openStructureMenu() {
    const section = [...container.querySelectorAll<HTMLButtonElement>(".menu-section-button")].find(entry => entry.textContent === "Structure")!;
    await act(async () => section.click());
  }
  const entry = (name: string) => menu()!.querySelector<HTMLButtonElement>(`[data-command-id="structure.model3d.${name}"]`)!;
  const click = (element: HTMLElement) => act(async () => element.click());
  const drawingHidden = () => (container.querySelector("style[data-workshop3d-hidden]")?.textContent ?? "") !== "";

  it("goes live for a selected stored model, with the browser build's settings panel", async () => {
    await mount(modeled());
    expect(live()).not.toBeNull();
    await command("structure.openInteractive3d");
    expect(container.querySelector("[data-workshop3d-panel='browser']")!.textContent).toContain("3D Workshop");
    expect(container.querySelector("[data-spin3d-overlay]")).toBeNull();
  });

  it.each(["the right-click menu", "the settings panel"])("shows a stored model that stands alone in 2D again from %s", async from => {
    const source = modeled();
    await mount(source);
    await act(async () => { await vi.waitFor(() => expect(drawingHidden()).toBe(true)); });
    if (from === "the right-click menu") {
      await rightClick(source);
      expect(entry("show3d").getAttribute("aria-checked")).toBe("true");
      await click(entry("show2d"));
    } else {
      await command("structure.openInteractive3d");
      await click(container.querySelector<HTMLElement>("[data-workshop3d-panel='browser'] [data-mode='2d']")!);
    }
    await act(async () => { await vi.waitFor(() => expect(live()).toBeNull()); });
    expect(drawingHidden()).toBe(false);
    expect(storedPicture()).toBeNull();
    await rightClick(source);
    expect(entry("show2d").getAttribute("aria-checked")).toBe("true");
  });

  it("has every entry that a status line names, in the menu, on the toolbar or in the right-click menu", async () => {
    // "3D Workshop": a model left unfinished.
    expect(NOT_FINISHED_STATUS).toContain("3D Workshop");
    const source = modeled();
    await mount(source, "macos", "floating");
    expect(toolbarEntry()!.getAttribute("aria-label")).toContain("3D Workshop");
    await openStructureMenu();
    expect(menuBarEntry("structure.openInteractive3d")!.textContent).toContain("3D Workshop");
    // "2D": a drawing tool pressed on a molecule shown as its model.
    expect(MODEL_ONLY_EDIT_STATUS).toContain("choose 2D");
    await rightClick(source);
    expect(entry("show2d").textContent).toContain("2D");
    // "Draw 3D View": chosen while the shape settles.
    expect(DRAW_MODEL3D_VIEW_SETTLING).toContain("Draw 3D View");
    expect(entry("drawView").textContent).toContain("Draw 3D View");
    expect(entry("drawView").disabled).toBe(false);
    await openStructureMenu();
    expect(menuBarEntry("structure.model3d.drawView")!.textContent).toContain("Draw 3D View");
  });

  it("offers \u201cMake a new 3D model\u201d where the status line of an out-of-date model says it is", async () => {
    const source = structuredClone(modeled());
    getSelectedMolecule(source)!.atoms[0]!.element = "N";
    await mount(source);
    await rightClick(source);
    await click(entry("show3d"));
    expect(status()).toContain("Choose \u201cMake a new 3D model\u201d to update it.");
    expect(OUTDATED_STATUS).toContain("right-click the molecule and choose \u201cMake a new 3D model\u201d");
    await rightClick(source);
    expect(entry("makeNew").textContent).toContain("Make a new 3D model");
  });

  it("is named in the very first render", async () => {
    let first: string | undefined;
    await act(async () => root.render(<Profiler id="main" onRender={() => { first ??= container.innerHTML; }}>
      <MainWindow initialDocument={modeled()} initialActiveToolCommandId="tool.select" initialPaletteMode="floating"
        initialCrosshairsVisible={false} initialRulersVisible={false} nativePalette={false} shortcutPlatform="macos" />
    </Profiler>));
    expect(first).toContain("3D Workshop");
    expect(first).not.toContain("Interactive 3D");
  });
});

describe("the browser's own reload", () => {
  it.each(["windows", "linux"] as const)("is left to the browser on %s", async platform => {
    await mount(molecule(), platform);
    for (const init of [
      { key: "F5", code: "F5" }, { key: "F5", code: "F5", ctrlKey: true }, { key: "BrowserRefresh" },
      { key: "r", code: "KeyR", ctrlKey: true }, { key: "R", code: "KeyR", ctrlKey: true, shiftKey: true }
    ]) {
      expect((await key(init)).defaultPrevented, JSON.stringify(init)).toBe(false);
    }
  });
});

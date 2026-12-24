// @vitest-environment jsdom
// The document window in the browser demo: what is gone, what asks before closing, and what it says.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import packageInfo from "../package.json";
import { MainWindow } from "./MainWindow";
import { createPhase4Document, insertNativeSingleBondMolecule, insertTableIntoDocument, selectDocumentObjects } from "./documentWorkflow";
import { REPORT_BUG_COMMAND_ID } from "./problemReports";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { defaultVisibleToolsetIds } from "./toolsets";
import { DOM_COMMAND_EVENT } from "./window-manager";
import { writeClipboardItems } from "./clipboard";
import { WEB_DEMO_HIDDEN_COMMAND_IDS } from "./webDemo/hiddenCommands";
import { WEB_DEMO_COPY_STATUS, WEB_DEMO_ISSUE_URL } from "./webDemo/text";
import { WEB_DEMO_FIRST_OBJECT_EVENT } from "./webDemo/useWebDemoHost";

vi.mock("./webDemo/flag", () => ({ WEB_DEMO: true }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
vi.mock("./clipboard", async original => ({ ...await original<typeof import("./clipboard")>(), writeClipboardItems: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement, root: Root;
const opened = vi.fn<(...args: unknown[]) => null>(() => null);
const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
const objectCount = () => container.querySelectorAll("[data-object-id]").length;

beforeEach(() => {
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
const closing = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };

describe("hidden commands in the demo window", () => {
  it("do nothing when they are sent straight to the window", async () => {
    await mount();
    const before = { html: container.innerHTML, dialogs: document.querySelectorAll('[role="dialog"]').length };
    for (const id of WEB_DEMO_HIDDEN_COMMAND_IDS) {
      await command(id);
      expect(document.querySelectorAll('[role="dialog"]').length, id).toBe(before.dialogs);
    }
    expect(opened).not.toHaveBeenCalled();
    expect(container.innerHTML).toBe(before.html);
    // The same route does work for a command the demo has.
    await command("view.toggleRulers");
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

  it("keeps the ordinary words for a table, whose cells other programs can paste", async () => {
    await mount(table());
    await command("edit.selectAll");
    await command("clipboard.copy");
    expect(status()).toContain("Copied ChemDraft selection");
  });
});

describe("closing the page with unsaved work", () => {
  const tabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];

  it("does not ask when nothing has changed", async () => {
    await mount();
    expect(closing()).toBe(false);
    await mount(createPhase4Document());
    expect(closing()).toBe(false);
  });

  it("asks for the open tab, not after Save, and again after the next change", async () => {
    await mount();
    await command("edit.selectAll");
    await command("layout.duplicate");
    expect(objectCount()).toBeGreaterThan(0);
    expect(closing()).toBe(true);
    await command("document.save");
    expect(closing()).toBe(false);
    await command("layout.duplicate");
    expect(closing()).toBe(true);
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
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(cell(), "5 mol%");
      cell().dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "5 mol%" }));
    });
    expect(closing()).toBe(true);
    expect(cell().value).toBe("5 mol%");
  });

  it("asks for text typed in an open atom label, which the app's own unsaved mark does not count yet", async () => {
    const drawing = molecule();
    const object = drawing.pages[0]!.objects.find(candidate => candidate.type === "molecule")!;
    if (object.type !== "molecule") throw new Error("The drawing has no molecule.");
    await mount(selectDocumentObjects(drawing, drawing.pages[0]!.id, []));
    await command("document.save");
    await command("tool.atom");
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
    const press = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, buttons: 1,
      clientX: object.atoms[0]!.x, clientY: object.atoms[0]!.y });
    Object.defineProperties(press, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    await act(async () => { container.querySelector(`[data-object-id="${object.id}"]`)!.dispatchEvent(press); });
    const editor = () => container.querySelector<HTMLInputElement>('[data-atom-label-editor="true"]')!;
    const mark = () => container.querySelector('[aria-label="Unsaved changes"]');
    expect(editor()).not.toBeNull();
    expect(closing()).toBe(false);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(editor(), "OH");
      editor().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(mark()).toBeNull();
    expect(closing()).toBe(true);
    expect(editor().value).toBe("OH");
    expect(mark()).toBeNull();
  });
});

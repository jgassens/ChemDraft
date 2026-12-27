// @vitest-environment jsdom
// A save question about the tab (closing it, quitting) stops the live model while it is open. Answered without closing
// the tab (Cancel, a save given up), everything is as before: selection, box, size, view, no new shape, no record, no
// Undo step. An end that Spin 3D or a real change of tab asked for stays an end.
import { invoke } from "@tauri-apps/api/core";
import {
  createEmptyDocument, readModel3d, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { attachSpin3dModelFromConformer } from "../../documentWorkflow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { saveAskToSaveBeforeQuit } from "../../quitSettings";
import { LIVE_OPEN_MS, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, fakeShape, manualTime, settle } from "../../model3d/liveModelTestKit";
import { closeDocumentTabCommandId } from "../../commands";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import { pluginPanelWindowLabel } from "../../plugins/panelBridge";
import { setNativePromptProvider } from "../../nativePrompt";
import { WORKSHOP3D_PANEL_IDENTITY } from "./panelBridge";
import { Workshop3dPanelWindow } from "./Workshop3dPanelWindow";

const host = vi.hoisted(() => ({
  desktop: false,
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  /** Shapes asked of the engine: a new shape is one more. */
  shapes: 0,
  writeFile: vi.fn<(path: string, contents: string) => Promise<void>>(),
  saveDialog: vi.fn<() => Promise<string | null>>(),
  quit: undefined as undefined | ((id: number) => void | Promise<void>)
}));

vi.mock("../../plugins/pluginPanelInputFocus", () => ({
  installPluginPanelInputFocus: () => () => undefined, listenPanelDeactivation: () => () => undefined
}));
vi.mock("../../plugins/pluginPanelPointerFeed", () => ({ installPluginPanelPointerFeed: () => () => undefined }));
vi.mock("../../model3d", async original => {
  const actual = await original<typeof import("../../model3d")>();
  return {
    ...actual,
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        const time = manualTime();
        host.times.push(time);
        const shape = fakeFirstShape();
        super({
          ...options, clock: time.clock, scheduleFrame: time.schedule,
          firstShape: request => { host.shapes += 1; return shape(request); },
          openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
        });
      }
    }
  };
});
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => host.desktop,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => undefined,
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {},
  listenForQuitPromptRequest: async (listener: (id: number) => void | Promise<void>) => {
    host.quit = listener;
    return () => { if (host.quit === listener) host.quit = undefined; };
  },
  listenForQuitSettings: async () => () => undefined,
  loadAskToSaveBeforeQuit: () => true,
  setQuitPromptEnabled: async () => undefined,
  prepareQuitPrompt: async () => true,
  resumeQuitAfterPrompt: async () => true,
  reportQuitPromptShowing: async () => true,
  cancelQuit: async () => "cancelled"
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn()
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: host.saveDialog, open: async () => null }));
vi.mock("@tauri-apps/plugin-fs", async original => ({
  ...await original<typeof import("@tauri-apps/plugin-fs")>(), writeTextFile: host.writeFile
}));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

function molecule(id = "m", x = 100): MoleculeObject {
  return {
    id, type: "molecule", x, y: 100, width: 52, height: 26, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: [
      { id: "a", element: "C", x, y: 100, formalCharge: 0 },
      { id: "b", element: "C", x: x + 26, y: 100, formalCharge: 0 },
      { id: "c", element: "O", x: x + 52, y: 100, formalCharge: 0 }
    ],
    bonds: [
      { id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" },
      { id: "bc", fromAtomId: "b", toAtomId: "c", order: "single" }
    ],
    superatoms: [], rGroups: []
  };
}

function drawing(objects = [molecule()], selected = ["m"]): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Workshop test", now: "2026-12-25T08:00:00.000Z", pageId: "p" });
  return { ...empty, pages: [{ ...empty.pages[0]!, objects }], selection: { pageId: "p", objectIds: selected } };
}

describe("3D Workshop and the save question of a tab or of quitting", () => {
  let container: HTMLDivElement;
  let root: Root;
  let nativeContainer: HTMLDivElement | undefined;
  let nativeRoot: Root | undefined;
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.desktop = false;
    host.sessions.length = host.times.length = 0;
    host.shapes = 0;
    host.writeFile.mockReset().mockResolvedValue();
    host.saveDialog.mockReset().mockResolvedValue("/tmp/workshop.chemdraft");
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    vi.mocked(invoke).mockReset().mockImplementation(async (name, args) => {
      if (name === "plugin_panel_event_forward") {
        const request = args as { event: string; payload: Record<string, unknown> };
        const payload = request.event === "chemdraft://workshop3d-panel-action"
          ? { ...request.payload, sourceLabel: pluginPanelWindowLabel(WORKSHOP3D_PANEL_IDENTITY) } : request.payload;
        window.dispatchEvent(new CustomEvent(request.event, { detail: payload }));
      }
      return name === "engine3d_status" ? { available: true, source: "bundled", logEnabled: false } : undefined;
    });
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (nativeRoot) await act(async () => nativeRoot!.unmount());
    nativeRoot = undefined;
    nativeContainer?.remove();
    nativeContainer = undefined;
    await act(async () => root.unmount());
    container.remove();
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    Element.prototype.setPointerCapture = captureMethods.set;
    Element.prototype.releasePointerCapture = captureMethods.release;
    Element.prototype.hasPointerCapture = captureMethods.has;
    vi.unstubAllGlobals();
    delete (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  });

  const page = () => container.querySelector<HTMLElement>(".page")!;
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const unsaved = () => window.__CHEMDRAFT_AGENT__!.snapshot().file.dirty;
  const object = (id = "m") => snapshot().pages[0]!.objects.find(candidate => candidate.id === id) as MoleculeObject;
  const record = (id = "m") => readModel3d(object(id));
  const model = (id = "m") => (record(id) as { model: Model3dReadonly<Model3dRecordV1> }).model;
  const liveLayer = (id = "m") => container.querySelector(`[data-workshop3d-live="${id}"]`);
  const question = () => container.querySelector("[role='dialog'][aria-modal='true']");
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const activeTabId = () => container.querySelector("[data-document-tab-id][data-active='true']")!.getAttribute("data-document-tab-id")!;
  const tabIds = () => [...container.querySelectorAll("[data-document-tab-id]")].map(tab => tab.getAttribute("data-document-tab-id"));
  /** The panel shown: the browser palette, or the native window's page. */
  const panel = () => (host.desktop ? nativeContainer : container)?.querySelector<HTMLElement>("[data-workshop3d-panel]");
  const sizeShown = () => panel()?.querySelector<HTMLInputElement>("[aria-label='Size in percent']")?.value;
  const box = () => {
    const outline = liveLayer()?.querySelector("[data-live-model3d-outline]");
    return outline ? ["x", "y", "width", "height"].map(name => outline.getAttribute(name)).join(" ") : undefined;
  };
  const answer = async (label: string) => {
    const button = [...question()!.querySelectorAll("button")].find(candidate => candidate.textContent === label)!;
    await act(async () => button.click());
    await act(async () => { await settle(); });
  };

  async function mount(initial = drawing()) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    const { width, height } = initial.pages[0]!;
    page().getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
    if (host.desktop) {
      nativeContainer = document.createElement("div");
      for (const type of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu"]) {
        nativeContainer.addEventListener(type, event => event.stopPropagation());
      }
      document.body.append(nativeContainer);
      nativeRoot = createRoot(nativeContainer);
      await act(async () => nativeRoot!.render(createElement(Workshop3dPanelWindow)));
    }
    await act(async () => { await Promise.resolve(); });
  }

  async function finishOpening(id = "m") {
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      host.sessions.forEach(session => session.converge());
      host.times.forEach(time => time.frame());
      await settle();
    });
    await vi.waitFor(() => expect(record(id).status).toBe("current"));
  }

  /** The model opened, its panel shown, its record stored: one Undo step, the tab unsaved. */
  async function openWorkshop() {
    await command("structure.openInteractive3d");
    await finishOpening();
    await vi.waitFor(() => expect(sizeShown()).toBe("100"));
    expect(unsaved()).toBe(true);
  }

  /**
   * The same, with a second, blank tab open behind it: the last tab can't always be closed by its command. Back on the
   * first tab its model is live again, as after any change of tab.
   */
  async function openWorkshopBesideAnotherTab() {
    await openWorkshop();
    await command("document.new");
    await command("document.nextTab");
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
    await drawFrames();
    await vi.waitFor(() => expect(box()).toBeDefined());
    await vi.waitFor(() => expect(sizeShown()).toBe("100"));
  }

  /** The clock is driven by hand: a model that comes back draws on its next frames. */
  async function drawFrames() {
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      await settle();
    });
  }

  /** Everything the user sees of the model and might lose. */
  const seen = () => ({
    document: snapshot(), selection: snapshot().selection.objectIds, box: box(), size: sizeShown(), view: model().view,
    unsaved: unsaved(), tab: activeTabId(), shapes: host.shapes, written: host.writeFile.mock.calls.length
  });

  /** As before the question, and the model's only Undo step is still its opening. */
  async function expectAsBefore(before: ReturnType<typeof seen>) {
    expect(before.box).toBeDefined();
    await drawFrames();
    await vi.waitFor(() => expect(box()).toBe(before.box));
    await vi.waitFor(() => expect(sizeShown()).toBe(before.size));
    const after = seen();
    expect(after.document).toBe(before.document);
    expect(after).toEqual(before);
    await command("edit.undo");
    expect(record().status).toBe("none");
  }

  it("brings the live model back as it was when closing the tab is canceled", async () => {
    await mount();
    await openWorkshopBesideAnotherTab();
    const before = seen();
    await command("document.closeTab");
    await vi.waitFor(() => expect(question()).not.toBeNull());
    // The model stands still while the question is open.
    expect(liveLayer()).toBeNull();
    await answer("Cancel");
    expect(question()).toBeNull();
    await expectAsBefore(before);
  });

  it("brings it back after Save was chosen and its file dialog given up, then Cancel", async () => {
    await mount();
    await openWorkshopBesideAnotherTab();
    const before = seen();
    host.saveDialog.mockResolvedValue(null);
    await command("document.closeTab");
    await vi.waitFor(() => expect(question()).not.toBeNull());
    await answer("Save");
    // The question asks again, the tab is still there, and nothing was written.
    await vi.waitFor(() => expect(question()).not.toBeNull());
    expect(liveLayer()).toBeNull();
    await answer("Cancel");
    await expectAsBefore(before);
  });

  it("ends for good at Don't Save: the tab goes, and nothing is written", async () => {
    await mount();
    await openWorkshopBesideAnotherTab();
    const closing = activeTabId();
    await command("document.closeTab");
    await vi.waitFor(() => expect(question()).not.toBeNull());
    await answer("Don't Save");
    expect(tabIds()).not.toContain(closing);
    expect(liveLayer()).toBeNull();
    expect(host.writeFile).not.toHaveBeenCalled();
  });

  it("leaves an end Spin 3D asked for an end when the question is canceled", async () => {
    const initial = attachSpin3dModelFromConformer(drawing(), "m", {
      coords3d: fakeShape(molecule()), orientation: quatFromAxisAngle([1, 0, 0], 0)
    });
    await mount(initial);
    await openWorkshopBesideAnotherTab();
    await command("structure.spin3d");
    await vi.waitFor(() => expect(container.querySelector("[data-spin3d-overlay]")).not.toBeNull());
    expect(liveLayer()).toBeNull();
    const shapes = host.shapes;
    await command("document.closeTab");
    await vi.waitFor(() => expect(question()).not.toBeNull());
    await answer("Cancel");
    await act(async () => { await settle(); });
    expect(liveLayer()).toBeNull();
    expect(host.shapes).toBe(shapes);
  });

  it("brings back the model of the tab whose question was canceled, with a second tab open", async () => {
    await mount();
    await openWorkshop();
    const first = activeTabId();
    await command("document.new");
    expect(activeTabId()).not.toBe(first);
    expect(liveLayer()).toBeNull();
    // Closing the first tab from the second shows it and asks.
    await command(closeDocumentTabCommandId(first));
    expect(activeTabId()).toBe(first);
    await vi.waitFor(() => expect(question()).not.toBeNull());
    await answer("Cancel");
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
    expect(activeTabId()).toBe(first);
    expect(tabIds()).toHaveLength(2);
    // A real change of tab still ends it, and coming back makes it live again, as always.
    await command("document.nextTab");
    expect(liveLayer()).toBeNull();
    await command("document.nextTab");
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
  });

  it("keeps the model away while the tab's question stays open through a quit request, and brings it back at Cancel", async () => {
    host.desktop = true;
    saveAskToSaveBeforeQuit(true);
    // The desktop asks in a native message box: no dialog of the page's holds the model back.
    let choose: ((id: string) => void) | undefined;
    const restore = setNativePromptProvider(prompt => new Promise(resolve => {
      if (prompt.title === "Save changes before closing?") choose = resolve;
      else resolve(prompt.choices.find(choice => choice.cancel)!.id);
    }));
    try {
      await mount();
      await openWorkshopBesideAnotherTab();
      const before = seen();
      await command("document.closeTab");
      await vi.waitFor(() => expect(choose).toBeTypeOf("function"));
      await drawFrames();
      expect(liveLayer()).toBeNull();
      // Quitting is asked while the tab's own question is open: that one is answered first, and stays open.
      await vi.waitFor(() => expect(host.quit).toBeTypeOf("function"));
      await act(async () => { await host.quit?.(1); });
      await drawFrames();
      expect(liveLayer()).toBeNull();
      await act(async () => { choose!("cancel"); await settle(); });
      await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
      await expectAsBefore(before);
    } finally {
      restore();
    }
  });

  it("brings the live model back as it was when quitting is canceled", async () => {
    host.desktop = true;
    saveAskToSaveBeforeQuit(true);
    await mount();
    await openWorkshop();
    const before = seen();
    await vi.waitFor(() => expect(host.quit).toBeTypeOf("function"));
    await act(async () => { await host.quit?.(1); });
    await vi.waitFor(() => expect(question()).not.toBeNull());
    expect(liveLayer()).toBeNull();
    await answer("Cancel");
    await vi.waitFor(() => expect(question()).toBeNull());
    await expectAsBefore(before);
  });
});

// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import {
  applyPatch, createEmptyDocument, readModel3d, withModel3d, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { pageFitObjectVisualBounds } from "@chemdraft/document-workflow-core";
import { structureTemplates } from "@chemdraft/template-library";
import { act, createElement, Profiler, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import {
  attachSpin3dModelFromConformer, openNativeDocument, selectDocumentObject
} from "../../documentWorkflow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { DialogCoordinator, DIALOG_HOLDS_DOCUMENT } from "../../dialogs/DialogCoordinator";
import { engineInstallFixture } from "../../dialogs/engineInstallTestFixtures";
import { exportFixture } from "../../dialogs/exportTestFixtures";
import { toolInstallFixture } from "../../dialogs/toolInstallTestFixtures";
import type { DialogKind } from "../../dialogs/dialogProtocol";
import { setNativePromptProvider } from "../../nativePrompt";
import { saveAskToSaveBeforeQuit } from "../../quitSettings";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, fakeShape, manualTime, settle } from "../../model3d/liveModelTestKit";
import { commitUserEditForTests } from "../../testing/userEditCommit";
import { MemoryStorage } from "../../testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import { shouldUseLegacyInteractive3dWorkspace } from "../browserGates";
import { OUTDATED_STATUS, Workshop3dController } from "./useWorkshop3d";
import { Workshop3dPanelWindow } from "./Workshop3dPanelWindow";
import { requestWorkshop3dPanelSnapshot, sendWorkshop3dPanelAction, WORKSHOP3D_PANEL_IDENTITY, type Workshop3dPanelActionInput } from "./panelBridge";
import { PLUGIN_PANEL_WINDOW_CLOSED_EVENT, pluginPanelWindowLabel } from "../../plugins/panelBridge";

const host = vi.hoisted(() => ({
  desktop: false,
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  options: [] as LiveModel3dOptions[],
  writeFile: vi.fn<(path: string, contents: string) => Promise<void>>(),
  readFile: vi.fn<(path: string) => Promise<string>>(),
  saveDialog: vi.fn<() => Promise<string | null>>(),
  openDialog: vi.fn<() => Promise<string | null>>(),
  quit: undefined as undefined | ((id: number) => void | Promise<void>),
  quitFlush: undefined as undefined | ((phase: "committed", id: number) => void | Promise<void>),
  saveSession: vi.fn<(session: { tabs?: { contents: string }[]; activeTabIndex?: number; updateRestart?: boolean }) => Promise<void>>(),
  clipboard: vi.fn<(items: unknown) => void>(),
  /** Held by a test until the update's download may finish. */
  download: undefined as undefined | (() => Promise<void>),
  coordinators: [] as unknown[],
  dialogOpens: 0,
  commandSyncs: 0,
  recordReads: 0
}));

vi.mock("@chemdraft/chem-core", async original => {
  const actual = await original<typeof import("@chemdraft/chem-core")>();
  return {
    ...actual,
    readModel3d: (...args: Parameters<typeof actual.readModel3d>) => {
      host.recordReads += 1;
      return actual.readModel3d(...args);
    }
  };
});
vi.mock("../../commands/coreCommandRegistrar", async original => {
  const actual = await original<typeof import("../../commands/coreCommandRegistrar")>();
  return {
    ...actual,
    createCoreCommandRegistrar: (...args: Parameters<typeof actual.createCoreCommandRegistrar>) => {
      const sync = actual.createCoreCommandRegistrar(...args);
      return (...bindings: Parameters<typeof sync>) => {
        host.commandSyncs += 1;
        return sync(...bindings);
      };
    }
  };
});
vi.mock("../../dialogs/dialogTransport", async original => ({
  ...await original<typeof import("../../dialogs/dialogTransport")>(),
  nativeDialogTransport: {
    subscribe: async () => () => undefined,
    open: async () => {
      host.dialogOpens += 1;
      return { hostId: `host${host.dialogOpens}`, windowLabel: `dialog-${host.dialogOpens}` };
    },
    publish: async () => undefined,
    close: async () => undefined
  }
}));
vi.mock("../../dialogs/DialogCoordinator", async original => {
  const actual = await original<typeof import("../../dialogs/DialogCoordinator")>();
  return {
    ...actual,
    DialogCoordinator: class extends actual.DialogCoordinator {
      constructor(...args: ConstructorParameters<typeof actual.DialogCoordinator>) {
        super(...args);
        host.coordinators.push(this);
      }
    }
  };
});

vi.mock("../../plugins/pluginPanelInputFocus", () => ({ installPluginPanelInputFocus: () => () => undefined }));
vi.mock("../../plugins/pluginPanelPointerFeed", () => ({ installPluginPanelPointerFeed: () => () => undefined }));
vi.mock("../../model3d", async original => {
  const actual = await original<typeof import("../../model3d")>();
  return {
    ...actual,
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        const time = manualTime();
        host.times.push(time);
        host.options.push(options);
        super({
          ...options, clock: time.clock, scheduleFrame: time.schedule,
          firstShape: fakeFirstShape(), openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
        });
      }
    }
  };
});
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => host.desktop,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: host.saveSession,
  listenForQuitFlushRequest: async (listener: NonNullable<typeof host.quitFlush>) => {
    host.quitFlush = listener;
    return () => { if (host.quitFlush === listener) host.quitFlush = undefined; };
  },
  confirmQuitAfterFlush: async () => undefined,
  confirmPromptedQuit: async () => undefined,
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
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: host.saveDialog, open: host.openDialog }));
vi.mock("@tauri-apps/plugin-fs", async original => ({
  ...await original<typeof import("@tauri-apps/plugin-fs")>(),
  writeTextFile: host.writeFile,
  readTextFile: host.readFile,
  stat: async (path: string) => ({ size: (await host.readFile(path)).length }),
  open: async (path: string) => {
    let done = false;
    return {
      read: async (chunk: Uint8Array) => {
        if (done) return null;
        done = true;
        const bytes = new TextEncoder().encode(await host.readFile(path));
        chunk.set(bytes);
        return bytes.length;
      },
      close: async () => undefined
    };
  }
}));
vi.mock("../../clipboard", async original => ({
  ...await original<typeof import("../../clipboard")>(),
  writeClipboardItems: async (items: unknown) => {
    host.clipboard(items);
    return { ok: true, written: ["text/plain"], failed: [], warnings: [] };
  },
  writeClipboardText: async () => true,
  writeClipboardTextItems: async () => true
}));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
vi.mock("../../appUpdates", async original => {
  const actual = await original<typeof import("../../appUpdates")>();
  return {
    ...actual,
    currentUpdateBuildInfo: async () => ({
      isDesktop: true, platform: "windows" as const, identifier: actual.STABLE_APP_IDENTIFIER, isDevServer: false
    }),
    // The real flow, with its native edges faked: an update is there only while a test holds its download.
    tauriUpdateFlowDeps: (app: Parameters<typeof actual.tauriUpdateFlowDeps>[0]) => ({
      ...actual.tauriUpdateFlowDeps(app),
      check: async () => host.download ? {
        version: "9.9.9", currentVersion: "1.2.5", download: host.download, install: async () => {}, close: async () => {}
      } : null,
      showDocumentWindow: async () => {},
      restart: async () => {}
    })
  };
});

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const NS = "http://www.w3.org/2000/svg";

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

function rectFor(document: ChemDraftDocument): DOMRect {
  const { width, height } = document.pages[0]!;
  return { x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) };
}

/**
 * One way to open each kind of dialog, returning the tab it is filed under. The record's type and the walk over
 * the coordinator's own list below leave no kind out.
 */
const OPEN_DIALOG: Record<DialogKind, ((coordinator: DialogCoordinator, tabId: string) => string) | undefined> = {
  pageEnlargement: (c, tab) => { void c.confirmPageEnlargement(tab); return tab; },
  pageSize: (c, tab) => { void c.openPageSize(tab, { title: "Custom Page Size", width: 8.5, height: 11, unit: "inch" }); return tab; },
  pluginTextPrompt: (c, tab) => {
    void c.promptPluginText(tab, {
      title: "Structure from Name", label: "Chemical name", placeholder: "", initialValue: "", submitLabel: "Insert",
      maxLength: 500, pluginName: "Test", pluginId: "org.chemdraft.test"
    });
    return tab;
  },
  arrangementSpacing: (c, tab) => {
    void c.openArrangementSpacing(tab, { title: "Adjust arrangement spacing", minPercent: 25, maxPercent: 150 });
    return tab;
  },
  reactionConditions: (c, tab) => {
    void c.openReactionConditions(tab, {
      title: "Workshop test", arrowId: "arrow", draft: { side: "above", spans: [{ text: "THF", script: "normal" }] }
    });
    return tab;
  },
  export: (c, tab) => { void c.openExport(tab, { title: "Export", options: exportFixture() }); return tab; },
  engineInstall: (c, tab) => {
    void c.openEngineInstall(tab, engineInstallFixture(), { action: () => undefined, closed: () => undefined });
    return tab;
  },
  toolInstall: (c, tab) => {
    void c.openToolInstall(tab, toolInstallFixture(), { action: () => undefined, closed: () => undefined });
    return tab;
  },
  customColor: (c, tab) => {
    void c.openCustomColor(tab, { title: "Custom Color 1, Slot 1", swatch: 1, slot: 1, color: null });
    return tab;
  },
  insertTable: (c, tab) => {
    void c.openInsertTable(tab, { title: "Insert Table", rows: 2, columns: 2, headerRows: 1, preset: "grid" });
    return tab;
  },
  structureTemplates: (c, tab) => {
    void c.openStructureTemplates(tab, { title: "Templates", templateIds: [structureTemplates[0]!.id] });
    return tab;
  },
  atomProblem: (c, tab) => {
    void c.openAtomProblem(tab, {
      title: "Atom problem", explanation: "Test", targetVersion: 1, fixes: [{ action: "ignore", label: "Ignore" }]
    });
    return tab;
  },
  vibeCodeGuide: c => { void c.openVibeCodeGuide(); return "vibeCodeGuide"; },
  guidedTour: c => { void c.openGuidedTour(false); return "guidedTour"; },
  about: c => { void c.openAbout("1.0.0", "test"); return "about"; },
  // The native side opens this window itself, so the coordinator never holds one.
  appHandoff: undefined
};

/** Whether a rule of the Workshop's hides this element, or something it is inside. */
function hiddenByWorkshop(element: Element): boolean {
  const rules = (document.querySelector("style[data-workshop3d-hidden]")?.textContent ?? "").split("\n")
    .map(rule => rule.slice(0, rule.indexOf("{"))).filter(Boolean);
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (rules.some(selector => node!.matches(selector))) return true;
  }
  return false;
}

// Development builds render under StrictMode, which runs effects twice and refs attach, detach, attach.
describe.each([["as released", false], ["under StrictMode", true]] as const)("3D Workshop in MainWindow %s", (_, strict) => {
  let renders = 0;
  let container: HTMLDivElement;
  let root: Root;
  let nativeContainer: HTMLDivElement | undefined;
  let nativeRoot: Root | undefined;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.desktop = false;
    host.download = undefined;
    host.clipboard.mockReset();
    host.saveSession.mockReset().mockResolvedValue();
    host.sessions.length = host.times.length = host.options.length = host.coordinators.length = 0;
    host.writeFile.mockReset().mockResolvedValue();
    host.readFile.mockReset();
    host.saveDialog.mockReset().mockResolvedValue("/tmp/workshop.chemdraft");
    host.openDialog.mockReset().mockResolvedValue(null);
    actEnvironment = { had: "IS_REACT_ACT_ENVIRONMENT" in globalThis, value: (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT };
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
    vi.useRealTimers();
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
    if (actEnvironment.had) (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = actEnvironment.value;
    else delete (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  });

  const page = () => container.querySelector<HTMLElement>(".page")!;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const object = (id = "m") => snapshot().pages[0]!.objects.find(candidate => candidate.id === id) as MoleculeObject;
  const record = (id = "m") => readModel3d(object(id));
  const liveLayer = (id = "m") => container.querySelector(`[data-workshop3d-live="${id}"]`);
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const nativePanel = () => nativeContainer?.querySelector<HTMLElement>("[data-workshop3d-panel='native']")!;
  const activeTabId = () => container.querySelector("[data-document-tab-id][data-active='true']")!.getAttribute("data-document-tab-id")!;
  const targeted = (action: Workshop3dPanelActionInput, moleculeId = "m", tabId = activeTabId()) =>
    ({ ...action, tabId, moleculeId });
  const snapshotRevisions = () => vi.mocked(invoke).mock.calls.flatMap(([name, args]) => {
    const publication = (args as { publication?: { event?: string; payload?: { revision?: number } } } | undefined)?.publication;
    return name === "open_plugin_panel_window" && publication?.event === "chemdraft://workshop3d-panel-snapshot"
      ? [publication.payload!.revision!] : [];
  });

  async function mountNativePanel() {
    nativeContainer = document.createElement("div");
    // A native webview has its own document: its clicks never become page gestures.
    for (const type of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu"]) {
      nativeContainer.addEventListener(type, event => event.stopPropagation());
    }
    document.body.append(nativeContainer);
    nativeRoot = createRoot(nativeContainer);
    await act(async () => nativeRoot!.render(createElement(Workshop3dPanelWindow)));
  }

  async function key(target: Element | Window, type: "keydown" | "keyup", key: string, init: KeyboardEventInit = {}) {
    await act(async () => target.dispatchEvent(new KeyboardEvent(type, {
      bubbles: true, cancelable: true, key, code: key === "z" ? "KeyZ" : key, ...init
    })));
  }

  async function changeNative(element: Element, value: string) {
    await act(async () => {
      const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
      if (!(element instanceof HTMLSelectElement)) element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  async function mount(initial = drawing(), shortcutPlatform: "macos" | "windows" | "linux" = "linux") {
    const main = createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform
    });
    const counted = createElement(Profiler, { id: "main", onRender: () => { renders += 1; } }, main);
    await act(async () => root.render(strict ? createElement(StrictMode, null, counted) : counted));
    page().getBoundingClientRect = () => rectFor(initial);
    await act(async () => { await Promise.resolve(); });
  }

  /** `settle`, under the real clock or the test's. */
  async function settled() {
    const done = settle();
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(10);
    await done;
  }

  async function finishOpening(id = "m") {
    await act(async () => {
      await settled();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      host.sessions.forEach(session => session.converge());
      host.times.forEach(time => time.frame());
      await settled();
    });
    await vi.waitFor(() => expect(record(id).status).toBe("current"));
  }

  async function openWorkshop() {
    await command("structure.openInteractive3d");
    await finishOpening();
  }

  function pointer(type: string, at: { x: number; y: number }, altKey = false) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
      clientX: at.x, clientY: at.y, altKey
    });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    page().dispatchEvent(event);
  }

  function modelPoint() {
    const outline = liveLayer()?.querySelector("[data-live-model3d-outline]");
    if (!outline) throw new Error("no live model box");
    return {
      x: Number(outline.getAttribute("x")) + Number(outline.getAttribute("width")) / 2,
      y: Number(outline.getAttribute("y")) + Number(outline.getAttribute("height")) / 2
    };
  }

  async function turnModel(release = true) {
    const at = modelPoint();
    await act(async () => pointer("pointerdown", at, true));
    await act(async () => {
      pointer("pointermove", { x: at.x + 30, y: at.y + 15 }, true);
      host.times.forEach(time => time.frame());
    });
    if (release) await act(async () => pointer("pointerup", { x: at.x + 30, y: at.y + 15 }, true));
  }

  it("opens by command, makes one Undo step per action, and supports undo/redo in a row", async () => {
    await mount();
    await openWorkshop();
    const first = (record() as { model: Model3dReadonly<Model3dRecordV1> }).model;
    await turnModel();
    const turned = (record() as { model: Model3dReadonly<Model3dRecordV1> }).model;
    expect(turned.view.rotation).not.toEqual(first.view.rotation);
    await command("edit.undo");
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.view.rotation).toEqual(first.view.rotation);
    expect(status()).toContain("Undid Turn 3D model");
    await command("edit.undo");
    expect(record().status).toBe("none");
    await command("edit.redo");
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.view.rotation).toEqual(first.view.rotation);
    await command("edit.redo");
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.view.rotation).toEqual(turned.view.rotation);

    const sessions = host.sessions.length;
    await act(async () => window.__CHEMDRAFT_AGENT__!.click({ page: { x: 10, y: 10 } }));
    expect(liveLayer()).toBeNull();
    await command("edit.selectAll");
    expect(liveLayer()).not.toBeNull();
    expect(host.sessions.length).toBe(sessions);
    await command("edit.undo");
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.view.rotation).toEqual(first.view.rotation);
  });

  it("uses the panel for live settings, one slider Undo step, close/reopen, and selection loss", async () => {
    await mount();
    await openWorkshop();
    const panel = () => container.querySelector<HTMLElement>("[data-workshop3d-panel='browser']");
    expect(panel()).not.toBeNull();
    const select = panel()!.querySelector<HTMLSelectElement>("[data-setting='style']")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "wireframe");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.style).toBe("wireframe");

    const slider = panel()!.querySelector<HTMLInputElement>("[data-setting='depthFade']")!;
    for (const value of [10, 40, 80]) {
      await changeNative(slider, String(value));
      expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.depthFade).toBe(0.3);
    }
    await vi.waitFor(() => expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.depthFade).toBe(0.8));
    await command("edit.undo");
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.depthFade).toBe(0.3);
    expect(panel()!.textContent).not.toContain("Undid Change 3D depth fade");

    await act(async () => panel()!.querySelector<HTMLButtonElement>("[aria-label='Close 3D Workshop']")!.click());
    expect(panel()).toBeNull();
    expect(liveLayer()).not.toBeNull();
    expect(record().status).toBe("current");
    await command("structure.openInteractive3d");
    expect(panel()).not.toBeNull();
    await command("structure.openInteractive3d");
    expect(panel()).toBeNull();
    expect(liveLayer()).not.toBeNull();

    await act(async () => window.__CHEMDRAFT_AGENT__!.click({ page: { x: 10, y: 10 } }));
    await command("structure.openInteractive3d");
    expect(panel()).toBeNull();
    await command("edit.selectAll");
    await command("structure.openInteractive3d");
    expect(panel()).not.toBeNull();
    await act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true })));
    expect(panel()!.textContent).toContain("Select a molecule");
  });

  it("keeps the real native panel current through history, closing, reopening and tab switches", async () => {
    host.desktop = true;
    await mount();
    await mountNativePanel();
    await openWorkshop();
    const style = () => nativePanel().querySelector<HTMLSelectElement>("[data-setting='style']")!;
    await changeNative(style(), "wireframe");
    await vi.waitFor(() => expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.style).toBe("wireframe"));
    await command("edit.undo");
    await vi.waitFor(() => expect(style().value).toBe("ball-stick"));
    await command("edit.redo");
    await vi.waitFor(() => expect(style().value).toBe("wireframe"));

    await command("structure.openInteractive3d");
    await command("edit.undo");
    const beforeOpening = snapshotRevisions().at(-1) ?? 0;
    await command("structure.openInteractive3d");
    await vi.waitFor(() => expect(style().value).toBe("ball-stick"));
    expect(snapshotRevisions().at(-1)!).toBeGreaterThan(beforeOpening);

    await command("document.new");
    await vi.waitFor(() => expect(nativePanel().textContent).toContain("Select a molecule"));
    const inserted = applyPatch(snapshot(), { op: "addObject", pageId: snapshot().pages[0]!.id, object: molecule("secondTab", 200) });
    await act(async () => { commitUserEditForTests(selectDocumentObject(inserted, "secondTab"), "Insert test structure"); });
    await vi.waitFor(() => expect(nativePanel().querySelector("[data-mode='3d']")).not.toBeNull());
  });

  it("keeps revisions rising when the document window reloads beneath the native panel", async () => {
    host.desktop = true;
    await mount();
    await mountNativePanel();
    await openWorkshop();
    await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
    await vi.waitFor(() => expect(nativePanel().querySelector<HTMLSelectElement>("[data-setting='style']")!.value).toBe("wireframe"));
    const before = snapshotRevisions().at(-1)!;

    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(drawing());
    const hides = () => vi.mocked(invoke).mock.calls.filter(([name]) => name === "hide_plugin_panel_from_main").length;
    const closedHides = hides();
    await act(async () => { await requestWorkshop3dPanelSnapshot(before); });
    expect(hides()).toBeGreaterThan(closedHides);
    const requestedHides = hides();
    await act(async () => { await sendWorkshop3dPanelAction(targeted({ kind: "setting", key: "style", value: "stick" })); });
    expect(hides()).toBeGreaterThan(requestedHides);
    await command("structure.openInteractive3d");
    await vi.waitFor(() => expect(snapshotRevisions().at(-1)!).toBeGreaterThan(before));
    expect(nativePanel().querySelector<HTMLSelectElement>("[data-setting='style']")!.value).toBe("ball-stick");
  });

  it("drops a native click whose molecule changed before its arrival and refreshes the panel", async () => {
    host.desktop = true;
    await mount(drawing([molecule(), molecule("other", 400)]));
    await mountNativePanel();
    await openWorkshop();
    const originalDispatch = window.dispatchEvent.bind(window);
    const queued: Event[] = [];
    const forwarding = vi.spyOn(window, "dispatchEvent").mockImplementation(event => {
      if (event.type === "chemdraft://workshop3d-panel-action") { queued.push(event); return true; }
      return originalDispatch(event);
    });
    try {
      await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
      expect(queued.length).toBeGreaterThan(0);
      await act(async () => { commitUserEditForTests(selectDocumentObject(snapshot(), "other"), "Select other structure"); });
      await command("structure.openInteractive3d");
      await finishOpening("other");
      await act(async () => { queued.forEach(event => { originalDispatch(event); }); });
    } finally {
      forwarding.mockRestore();
    }
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.style).toBe("ball-stick");
    expect((record("other") as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.style).toBe("ball-stick");
    await vi.waitFor(() => expect(nativePanel().querySelector<HTMLSelectElement>("[data-setting='style']")!.value).toBe("ball-stick"));
  });

  it("commits only an edited size, and gives Escape to the draft before the window", async () => {
    host.desktop = true;
    await mount();
    await mountNativePanel();
    await openWorkshop();
    await act(async () => { await sendWorkshop3dPanelAction(targeted({ kind: "size", size: 1.372 })); });
    const input = () => nativePanel().querySelector<HTMLInputElement>("[aria-label='Size in percent']")!;
    await vi.waitFor(() => expect(input().value).toBe("137"));
    const before = snapshot();
    await act(async () => { input().focus(); input().blur(); });
    expect(snapshot()).toBe(before);

    await changeNative(input(), "150");
    const hides = () => vi.mocked(invoke).mock.calls.filter(([name]) => name === "hide_plugin_panel_from_main").length;
    const beforeEscape = hides();
    await act(async () => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(input().value).toBe("137");
    expect(snapshot()).toBe(before);
    expect(hides()).toBe(beforeEscape);
    await act(async () => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await vi.waitFor(() => expect(hides()).toBeGreaterThan(beforeEscape));
  });

  it("keeps settings available only with a live model", async () => {
    host.desktop = true;
    await mount();
    await mountNativePanel();
    await openWorkshop();
    const size = nativePanel().querySelector<HTMLInputElement>("[aria-label='Size in percent']")!;
    await changeNative(size, "150");
    expect(size.value).toBe("150");
    await act(async () => nativePanel().querySelector<HTMLButtonElement>("[data-mode='2d']")!.click());
    expect(vi.mocked(invoke).mock.calls.some(([name, args]) => name === "plugin_panel_event_forward" &&
      (args as { event?: string; payload?: { kind?: string; show?: string } }).event === "chemdraft://workshop3d-panel-action" &&
      (args as { payload: { kind: string; show: string } }).payload.kind === "show" &&
      (args as { payload: { show: string } }).payload.show === "2d")).toBe(true);
    await vi.waitFor(() => expect(nativePanel().querySelector<HTMLSelectElement>("[data-setting='style']")!.disabled).toBe(true));
    expect(nativePanel().querySelector<HTMLInputElement>("[aria-label='Size in percent']")!.disabled).toBe(true);
    expect(nativePanel().querySelector<HTMLInputElement>("[aria-label='Size in percent']")!.value).toBe("100");
    expect(nativePanel().querySelector<HTMLButtonElement>("[data-mode='3d']")!.disabled).toBe(false);
    expect(nativePanel().textContent).toContain("Choose 3D or Both to change how the model looks.");
  });

  const drawingWrites = () => host.writeFile.mock.calls.filter(([path]) => path === "/tmp/workshop.chemdraft");
  const model = (id = "m") => (record(id) as { model: Model3dReadonly<Model3dRecordV1> }).model;
  const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const slider = (setting: "depthFade" | "perspective" = "depthFade") =>
    nativePanel().querySelector<HTMLInputElement>(`[data-setting='${setting}']`)!;
  const move = (value: number, setting?: "depthFade" | "perspective") => changeNative(slider(setting), String(value));
  const painted = () => act(async () => { await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined))); });
  const activeTabButton = (active: boolean) =>
    container.querySelector<HTMLButtonElement>(`[data-document-tab-id][data-active='${active}'] [role='tab']`)!;
  const saved = (contents: string) => readModel3d(openNativeDocument(contents).document!.pages[0]!.objects[0] as MoleculeObject);
  const sessionRecord = () => saved(host.saveSession.mock.calls.at(-1)![0].tabs![0]!.contents);
  const NOT_KEPT = "Change 3D depth fade was not kept: the drawing changed.";

  /** An open model and its native panel under the test's clock, with no save of the session waiting. */
  async function openWithPanel(initial = drawing(), platform: "macos" | "windows" | "linux" = "linux") {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.desktop = true;
    await mount(initial, platform);
    await mountNativePanel();
    await openWorkshop();
    await later(1_000);
  }

  /** The slider has moved to 80% a moment ago, and the document still holds 30%. */
  async function moved() {
    await move(80);
    await later(100);
    expect(model().settings.depthFade).toBe(0.3);
  }

  it.each(["macos", "windows", "linux"] as const)(
    "makes one Undo step of movements without a pause, whatever else happens to the window (%s)", async platform => {
      await openWithPanel(drawing(), platform);
      await painted();
      const older = vi.mocked(invoke).mock.calls.flatMap(([, args]) => {
        const publication = (args as { publication?: { event?: string; payload?: unknown } } | undefined)?.publication;
        return publication?.event === "chemdraft://workshop3d-panel-snapshot" ? [publication.payload] : [];
      })[0];
      expect(older).toBeDefined();
      for (let movement = 0; movement < 10; movement += 1) {
        await move(31 + movement);
        if (movement === 1) await act(async () => {
          window.dispatchEvent(new Event("blur"));
          window.dispatchEvent(new Event("focus"));
          document.dispatchEvent(new Event("visibilitychange"));
        });
        if (movement === 3) await act(async () => {
          window.dispatchEvent(new CustomEvent("chemdraft://workshop3d-panel-snapshot", { detail: older }));
        });
        if (movement === 4) {
          for (const name of ["Shift", "Meta", "Control", "Alt", "ArrowRight", "z"]) await key(slider(), "keyup", name);
        }
        if (movement === 6) await move(60, "perspective");
        await painted();
        await later(450);
        expect(model().settings).toMatchObject({ depthFade: 0.3, perspective: 0.2 });
      }
      await later(50);
      expect(model().settings).toMatchObject({ depthFade: 0.4, perspective: 0.6 });
      await command("edit.undo");
      expect(model().settings).toMatchObject({ depthFade: 0.3, perspective: 0.2 });
      await command("edit.undo");
      expect(record().status).toBe("none");
    });

  it("takes back with Undo what a drag has done so far, and makes a new step of what follows", async () => {
    await openWithPanel();
    await moved();
    await command("edit.undo");
    expect(model().settings.depthFade).toBe(0.3);
    await command("edit.redo");
    expect(model().settings.depthFade).toBe(0.8);
    await command("edit.undo");
    await move(60);
    await later(500);
    expect(model().settings.depthFade).toBe(0.6);
    await command("edit.undo");
    expect(model().settings.depthFade).toBe(0.3);
  });

  it("stores what is due before Redo, which the new step then leaves nothing for", async () => {
    await openWithPanel();
    await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
    await command("edit.undo");
    await moved();
    await command("edit.redo");
    expect(model().settings).toMatchObject({ depthFade: 0.8, style: "ball-stick" });
  });

  it.each(["document.save", "document.saveAs"])("puts the slider's value in the file of %s", async id => {
    await openWithPanel();
    await moved();
    await command(id);
    expect(model().settings.depthFade).toBe(0.8);
    await vi.waitFor(() => expect(drawingWrites()).not.toHaveLength(0));
    const written = saved(drawingWrites().at(-1)![1]);
    expect(written.status === "current" && written.model.settings.depthFade).toBe(0.8);
  });

  it.each(["export.open", "tool.bond"])("stores the slider's value before %s", async id => {
    await openWithPanel();
    await moved();
    await command(id);
    expect(model().settings.depthFade).toBe(0.8);
  });

  it.each(["clipboard.copy", "the page's copy", "clipboard.cut", "the page's cut"])(
    "stores the slider's value before %s", async way => {
      await openWithPanel();
      await moved();
      // The desktop copy draws a picture, which this document can't; the web copy writes the selection as text.
      host.desktop = false;
      let written: unknown;
      if (way.startsWith("clipboard.")) {
        await command(way);
        await vi.waitFor(() => expect(host.clipboard).toHaveBeenCalled());
        written = host.clipboard.mock.calls.at(-1)![0];
      } else {
        const setData = vi.fn();
        const event = new Event(way.endsWith("cut") ? "cut" : "copy", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: { setData, types: [] } });
        await act(async () => { document.body.dispatchEvent(event); });
        written = setData.mock.calls;
      }
      expect(JSON.stringify(written)).toMatch(/depthFade[\\"]*:0\.8/);
      if (way.endsWith("cut")) {
        await vi.waitFor(() => expect(snapshot().pages[0]!.objects).toHaveLength(0));
        await command("edit.undo");
      }
      expect(model().settings.depthFade).toBe(0.8);
    });

  it.each(["a press on it", "an edit that selects it", "a press beside everything"] as const)(
    "stores the slider's value in its own molecule when another is chosen by %s", async way => {
      await openWithPanel(drawing([molecule(), molecule("other", 400)]));
      await moved();
      if (way === "an edit that selects it") {
        await act(async () => { commitUserEditForTests(selectDocumentObject(snapshot(), "other"), "Select other structure"); });
      } else if (way === "a press on it") {
        const target = container.querySelector("[data-object-id='other']")!;
        const press = (type: string) => {
          const event = new MouseEvent(type, {
            bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: 413, clientY: 100
          });
          Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
          target.dispatchEvent(event);
        };
        await act(async () => press("pointerdown"));
        await act(async () => press("pointerup"));
      } else {
        await act(async () => window.__CHEMDRAFT_AGENT__!.click({ page: { x: 10, y: 10 } }));
      }
      await vi.waitFor(() => expect(model().settings.depthFade).toBe(0.8));
      expect(liveLayer()).toBeNull();
      expect(record("other").status).toBe("none");
      if (way !== "a press beside everything") {
        await command("structure.openInteractive3d");
        await finishOpening("other");
        expect(record("other").status).toBe("current");
      }
    });

  it.each(["the New command", "the tab strip"] as const)("stores the slider's value in its own tab before %s leaves it", async way => {
    await openWithPanel();
    await command("document.new");
    await command("document.previousTab");
    await finishOpening();
    await later(1_000);
    await moved();
    if (way === "the New command") await command("document.new");
    else await act(async () => activeTabButton(false).click());
    expect(snapshot().pages[0]!.objects).toHaveLength(0);
    await act(async () => container.querySelector<HTMLButtonElement>("[data-document-tab-id] [role='tab']")!.click());
    expect(model().settings.depthFade).toBe(0.8);
  });

  it("stores the slider's value when the panel is closed", async () => {
    await openWithPanel();
    await moved();
    await act(async () => nativePanel().querySelector<HTMLButtonElement>("[aria-label='Close 3D Workshop']")!.click());
    expect(model().settings.depthFade).toBe(0.8);
  });

  it("stores the value when the panel's window is lost, and reopens it with one command", async () => {
    await openWithPanel();
    await moved();
    const opens = () => vi.mocked(invoke).mock.calls.filter(([name, args]) =>
      name === "open_plugin_panel_window" && (args as { request?: unknown } | undefined)?.request).length;
    const before = opens();
    await act(async () => window.dispatchEvent(new CustomEvent(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, {
      detail: pluginPanelWindowLabel(WORKSHOP3D_PANEL_IDENTITY)
    })));
    expect(model().settings.depthFade).toBe(0.8);
    await command("structure.openInteractive3d");
    expect(opens()).toBe(before + 1);
  });

  it("sees the unsaved drawing when its tab is closed within the pause", async () => {
    await openWithPanel();
    await command("document.save");
    await later(1_000);
    await moved();
    await act(async () => container.querySelector<HTMLButtonElement>(".document-tab-close")!.click());
    expect(model().settings.depthFade).toBe(0.8);
    expect(container.querySelector("[aria-modal='true']")).not.toBeNull();
  });

  it("writes the slider's value into a session saved within the pause", async () => {
    await openWithPanel();
    // Another change's save of the session comes due while the slider is still within its pause.
    await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
    await later(600);
    await move(80);
    host.saveSession.mockClear();
    await later(250);
    expect(host.saveSession).toHaveBeenCalled();
    const written = sessionRecord();
    expect(written.status === "current" && written.model.settings.depthFade).toBe(0.8);
  });

  it("writes the slider's value into the session of a system quit", async () => {
    await openWithPanel();
    await moved();
    await act(async () => { await host.quitFlush!("committed", 3); });
    const written = sessionRecord();
    expect(written.status === "current" && written.model.settings.depthFade).toBe(0.8);
  });

  it("writes the slider's value into the session an update restarts from", async () => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Win32");
    await openWithPanel(drawing(), "windows");
    let finishDownload!: () => void;
    host.download = () => new Promise<void>(resolve => { finishDownload = resolve; });
    const restore = setNativePromptProvider(async prompt =>
      prompt.choices.some(choice => choice.id === "update") ? "update" : prompt.choices.find(choice => choice.cancel)!.id);
    try {
      await command("app.checkForUpdates");
      await vi.waitFor(() => expect(finishDownload).toBeDefined());
      await later(1_000);
      await moved();
      host.saveSession.mockClear();
      await act(async () => { finishDownload(); });
      await vi.waitFor(() => expect(host.saveSession.mock.calls.some(([session]) => session.updateRestart)).toBe(true));
      const written = saved(host.saveSession.mock.calls.find(([session]) => session.updateRestart)![0].tabs![0]!.contents);
      expect(written.status === "current" && written.model.settings.depthFade).toBe(0.8);
    } finally {
      restore();
    }
  });

  it("asks whether to save a drawing whose only change is still within the pause", async () => {
    saveAskToSaveBeforeQuit(true);
    await openWithPanel();
    await command("document.save");
    await later(1_000);
    await moved();
    await act(async () => { await host.quit?.(1); });
    expect(model().settings.depthFade).toBe(0.8);
    expect(container.querySelector("[aria-modal='true']")).not.toBeNull();
  });

  it("stores the value after the pause when the panel is loaded again in the middle", async () => {
    await openWithPanel();
    await moved();
    await act(async () => nativeRoot!.unmount());
    nativeContainer!.remove();
    await mountNativePanel();
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: vi.mocked(invoke) });
    await act(async () => { await requestWorkshop3dPanelSnapshot(0); });
    await painted();
    expect(model().settings.depthFade).toBe(0.3);
    await later(400);
    expect(model().settings.depthFade).toBe(0.8);
    await vi.waitFor(() => expect(slider().value).toBe("80"));
  });

  it("stores the value and then deletes when the molecule is deleted in the middle", async () => {
    await openWithPanel();
    await moved();
    await act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true })));
    expect(snapshot().pages[0]!.objects).toHaveLength(0);
    await command("edit.undo");
    expect(model().settings.depthFade).toBe(0.8);
  });

  it("drops the change, and says why, when another writer deletes the molecule in the middle", async () => {
    await openWithPanel();
    await moved();
    await act(async () => {
      commitUserEditForTests({ ...snapshot(), pages: [{ ...snapshot().pages[0]!, objects: [] }],
        selection: { ...snapshot().selection, objectIds: [] } }, "Outside delete");
    });
    expect(status()).toContain(NOT_KEPT);
    await painted();
    await vi.waitFor(() => expect(nativePanel().textContent).toContain(NOT_KEPT));
    await later(1_000);
    expect(snapshot().pages[0]!.objects).toHaveLength(0);
    await command("edit.undo");
    expect(model().settings.depthFade).toBe(0.3);
  });

  it.each(["a tool command", "another selection"] as const)(
    "never stores over an outside record that arrives together with %s", async way => {
      await openWithPanel(drawing([molecule(), molecule("other", 400)]));
      await moved();
      const before = model();
      const outside = withModel3d(object(), { ...structuredClone(before), settings: { ...before.settings, depthFade: 0.1 } });
      const edited = { ...snapshot(), pages: [{ ...snapshot().pages[0]!, objects: [outside, object("other")] }] };
      await act(async () => {
        commitUserEditForTests(way === "another selection" ? selectDocumentObject(edited, "other") : edited, "Outside model edit");
        if (way === "a tool command") {
          window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "tool.bond" } }));
        }
      });
      await later(1_000);
      expect(model().settings.depthFade).toBe(0.1);
      // The tool says its own words after the command; the selection leaves the reason on the status line.
      if (way === "another selection") expect(status()).toContain("Change 3D depth fade was not kept");
    });

  it("keeps the reason for a dropped change in the panel until something changes again", async () => {
    await openWithPanel(drawing([molecule(), molecule("other", 400)]));
    await moved();
    const changed = applyPatch(snapshot(), { op: "updateObject", objectId: "m", changes: { x: object().x + 20 } });
    await act(async () => { commitUserEditForTests(selectDocumentObject(changed, "other"), "Move and select"); });
    expect(model().settings.depthFade).toBe(0.3);
    await vi.waitFor(() => expect(nativePanel().textContent).toContain(NOT_KEPT));
    await later(1_000);
    expect(model().settings.depthFade).toBe(0.3);
    expect(nativePanel().textContent).toContain(NOT_KEPT);
    await command("tool.bond");
    await vi.waitFor(() => expect(nativePanel().textContent).not.toContain(NOT_KEPT));
  });

  it("leaves nothing for the pause to do once the model has ended", async () => {
    await openWithPanel();
    await moved();
    await command("tool.bond");
    const ended = snapshot();
    await later(2_000);
    expect(snapshot()).toBe(ended);
  });

  it("sends no snapshot for a turn or zoom that leaves every displayed field unchanged", async () => {
    host.desktop = true;
    await mount();
    await mountNativePanel();
    await openWorkshop();
    await act(async () => { await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined))); });
    const before = snapshotRevisions().length;
    await command("view.zoomPercent.125");
    await act(async () => { await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined))); });
    expect(snapshotRevisions()).toHaveLength(before);
  });

  it("ignores page-global actions in the browser build", async () => {
    host.desktop = false;
    await mount();
    await openWorkshop();
    await act(async () => window.dispatchEvent(new CustomEvent("chemdraft://workshop3d-panel-action", {
      detail: targeted({ kind: "setting", key: "style", value: "wireframe" })
    })));
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.style).toBe("ball-stick");
  });

  it("uses Escape for a browser size draft first and the panel second", async () => {
    host.desktop = false;
    await mount();
    await openWorkshop();
    const panel = () => container.querySelector<HTMLElement>("[data-workshop3d-panel='browser']");
    const input = panel()!.querySelector<HTMLInputElement>("[aria-label='Size in percent']")!;
    const before = snapshot();
    await changeNative(input, "150");
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(panel()).not.toBeNull();
    expect(snapshot()).toBe(before);
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(panel()).toBeNull();
  });

  it("keeps unrelated drawing-tool and history status out of the panel", async () => {
    host.desktop = true;
    await mount();
    await mountNativePanel();
    await openWorkshop();
    await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
    await command("edit.undo");
    expect(nativePanel().textContent).not.toContain("Undid");
    await command("tool.bond");
    expect(status()).not.toBe("");
    expect(nativePanel().textContent).not.toContain(status());
  });

  it("retires a resize message with its molecule, then shows tool and 2D guidance", async () => {
    host.desktop = true;
    await mount();
    await mountNativePanel();
    await openWorkshop();
    const outline = liveLayer()!.querySelector("[data-live-model3d-outline]")!;
    const at = {
      x: Number(outline.getAttribute("x")) + Number(outline.getAttribute("width")) - 2,
      y: Number(outline.getAttribute("y")) + Number(outline.getAttribute("height")) - 2
    };
    await act(async () => pointer("pointerdown", at));
    await act(async () => {
      pointer("pointermove", { x: at.x + 30, y: at.y + 30 });
      host.times.forEach(time => time.frame());
    });
    await vi.waitFor(() => expect(nativePanel().textContent).toContain("3D model:"));
    await act(async () => pointer("pointerup", { x: at.x + 30, y: at.y + 30 }));
    await vi.waitFor(() => expect(nativePanel().textContent).not.toContain("3D model:"));
    await command("tool.bond");
    await vi.waitFor(() => expect(nativePanel().textContent).toContain("Choose the Select tool to change how the model looks."));
    await command("structure.model3d.show2d");
    await act(async () => {
      host.times.forEach(time => { time.frame(0); time.frame(LIVE_OPEN_MS + 1); });
      await settle();
    });
    await vi.waitFor(() => expect(nativePanel().textContent).toContain("Choose 3D or Both to change how the model looks."));
    expect(nativePanel().textContent).not.toContain("3D model:");
  });

  it("saves the last finished record during opening and a held turn", async () => {
    host.desktop = true;
    await mount();
    await command("structure.openInteractive3d");
    await act(async () => { await settle(); });
    await command("document.save");
    await vi.waitFor(() => expect(drawingWrites()).toHaveLength(1));
    let saved = openNativeDocument(drawingWrites()[0]![1]);
    expect(readModel3d(saved.document!.pages[0]!.objects[0] as MoleculeObject).status).toBe("none");

    await finishOpening();
    const before = (record() as { model: Model3dReadonly<Model3dRecordV1> }).model;
    await turnModel(false);
    await command("document.save");
    await vi.waitFor(() => expect(drawingWrites()).toHaveLength(2));
    saved = openNativeDocument(drawingWrites()[1]![1]);
    const savedRecord = readModel3d(saved.document!.pages[0]!.objects[0] as MoleculeObject);
    expect(savedRecord.status).toBe("current");
    expect((savedRecord as { model: Model3dReadonly<Model3dRecordV1> }).model).toEqual(before);
    await act(async () => {
      const at = modelPoint();
      pointer("pointerup", { x: at.x + 30, y: at.y + 15 }, true);
    });
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.view.rotation).not.toEqual(before.view.rotation);
  });

  it("keeps the model working and reports once when the native panel cannot open, then allows a retry", async () => {
    host.desktop = true;
    await mount();
    let attempts = 0;
    vi.mocked(invoke).mockImplementation(async name => {
      if (name === "open_plugin_panel_window") {
        attempts += 1;
        throw new Error("window unavailable");
      }
      return name === "engine3d_status" ? { available: true, source: "bundled", logEnabled: false } : undefined;
    });
    await openWorkshop();
    expect(record().status).toBe("current");
    expect(liveLayer()).not.toBeNull();
    expect(attempts).toBe(1);
    expect(status()).toContain("3D Workshop panel could not open: window unavailable");
    expect(status().split("3D Workshop panel could not open")).toHaveLength(2);
    await command("structure.openInteractive3d");
    expect(attempts).toBe(2);
    expect(record().status).toBe("current");
  });

  it("ends for another tool, a dialog, delete, tab close, a file opened over it, and unmount", async () => {
    await mount();
    await openWorkshop();
    await command("tool.bond");
    expect(liveLayer()).toBeNull();
    expect(host.sessions[0]?.closed).toBe(true);
    expect(record().status).toBe("current");

    await command("tool.select");
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
    await command("export.open");
    expect(liveLayer()).toBeNull();
    const cancelExport = [...container.querySelectorAll("button")].find(button => button.textContent === "Cancel");
    await act(async () => cancelExport?.click());

    await command("tool.select");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true })));
    await vi.waitFor(() => expect(snapshot().pages[0]!.objects).toHaveLength(0));
    expect(host.sessions.every(session => session.closed)).toBe(true);

    await act(async () => root.unmount());
    root = createRoot(container);
    await mount();
    await openWorkshop();
    await command("document.new");
    await command("document.nextTab");
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
    await command("document.closeTab");
    expect(liveLayer()).toBeNull();
    expect(container.querySelector("[aria-modal='true']")).not.toBeNull();

    await act(async () => root.unmount());
    root = createRoot(container);
    host.desktop = true;
    await mount();
    await openWorkshop();
    const opened = drawing();
    host.openDialog.mockResolvedValue(["/tmp/opened.chemdraft"] as never);
    host.readFile.mockResolvedValue(JSON.stringify(opened));
    await command("document.open");
    await vi.waitFor(() => expect(host.readFile).toHaveBeenCalled());
    expect(liveLayer()).toBeNull();
    expect(host.sessions.every(session => session.closed)).toBe(true);

    await act(async () => root.unmount());
    expect(host.times.every(time => time.waiting() === 0)).toBe(true);
    root = createRoot(container);
  });

  it("keeps two models and two tabs independent", async () => {
    await mount(drawing([molecule("m", 100), molecule("other", 400)], ["other"]));
    await command("structure.openInteractive3d");
    await finishOpening("other");
    expect(record("other").status).toBe("current");
    await act(async () => { commitUserEditForTests(selectDocumentObject(snapshot(), "m"), "Select first structure"); });
    await command("structure.openInteractive3d");
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      host.sessions.at(-1)?.converge();
      host.times.forEach(time => time.frame());
    });
    await vi.waitFor(() => expect(record("m").status).toBe("current"));
    expect(record("other").status).toBe("current");
    expect(liveLayer("other")).toBeNull();
    expect(liveLayer("m")).not.toBeNull();
    expect(host.sessions[0]?.closed).toBe(true);

    await command("document.new");
    expect(liveLayer("m")).toBeNull();
    const inserted = applyPatch(snapshot(), { op: "addObject", pageId: snapshot().pages[0]!.id, object: molecule("secondTab", 200) });
    await act(async () => { commitUserEditForTests(selectDocumentObject(inserted, "secondTab"), "Insert test structure"); });
    await command("structure.openInteractive3d");
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      host.sessions.at(-1)?.converge();
      host.times.forEach(time => time.frame());
    });
    expect(record("secondTab").status).toBe("current");
    await command("document.nextTab");
    await vi.waitFor(() => expect(record("m").status).toBe("current"));
    expect(liveLayer("m")).not.toBeNull();
    expect(host.sessions.at(-1)?.closed).toBe(true);
  });

  it("ends the live model before the old 3D window of a development build opens", async () => {
    await mount();
    await openWorkshop();
    expect(liveLayer()).not.toBeNull();
    // Node 26 leaves jsdom without localStorage; afterEach undoes the stub.
    vi.stubGlobal("localStorage", new MemoryStorage());
    window.localStorage.setItem("chemdraft.legacyInteractive3d", "enabled");
    await command("structure.openInteractive3d");
    expect(liveLayer()).toBeNull();
  });

  it("offers 2D, 3D, Both and renewal in the molecule context menu", async () => {
    await mount();
    await openWorkshop();
    const target = container.querySelector("[data-object-id='m']") ?? page();
    await act(async () => target.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: 120, clientY: 100, button: 2
    })));
    expect(container.querySelector("[aria-label='Object layer options']")?.textContent).toContain("3D Workshop");
    const both = [...container.querySelectorAll("button")].find(button => button.textContent === "Both")!;
    await act(async () => both.click());
    // Both moves the model beside its drawing before it stores where it stands.
    for (let frame = 0; frame < 2; frame += 1) await act(async () => host.times.forEach(time => time.frame(1_000)));
    await vi.waitFor(() => expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.show).toBe("both"));

    const changed = applyPatch(snapshot(), { op: "updateObject", objectId: "m", changes: {
      atoms: object().atoms.map((atom, index) => index === 0 ? { ...atom, element: "N" } : atom)
    } });
    await act(async () => { commitUserEditForTests(changed, "Change element"); });
    expect(record().status).toBe("outdated");
    await act(async () => target.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: 120, clientY: 100, button: 2
    })));
    const renew = [...container.querySelectorAll("button")].find(button => button.textContent === "Make a new 3D model")!;
    await act(async () => renew.click());
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      host.sessions.at(-1)?.converge();
      host.times.forEach(time => time.frame());
    });
    await vi.waitFor(() => expect(record().status).toBe("current"));
    // Undo brings back the outdated record: the drawing shows, and the status says how to update the model.
    await command("edit.undo");
    expect(record().status).toBe("outdated");
    expect(status()).toBe(`Undid Update 3D model. ${OUTDATED_STATUS}`);
  });

  it("ends on cut and on the quit save question", async () => {
    await mount();
    await openWorkshop();
    await command("clipboard.cut");
    await vi.waitFor(() => expect(snapshot().pages[0]!.objects).toHaveLength(0));
    expect(liveLayer()).toBeNull();
    expect(host.sessions[0]?.closed).toBe(true);

    await act(async () => root.unmount());
    root = createRoot(container);
    host.desktop = true;
    saveAskToSaveBeforeQuit(true);
    await mount();
    await openWorkshop();
    await vi.waitFor(() => expect(host.quit).toBeTypeOf("function"));
    await act(async () => { await host.quit?.(1); });
    expect(container.querySelector("[aria-modal='true']")).not.toBeNull();
    expect(liveLayer()).toBeNull();
    expect(host.sessions.at(-1)?.closed).toBe(true);
  });

  it("alternates Spin 3D and the Workshop on one molecule", async () => {
    const initial = attachSpin3dModelFromConformer(drawing(), "m", {
      coords3d: fakeShape(molecule()), orientation: quatFromAxisAngle([1, 0, 0], 0)
    });
    await mount(initial);
    await openWorkshop();
    await command("structure.spin3d");
    await vi.waitFor(() => expect(container.querySelector("[data-spin3d-overlay]")).not.toBeNull());
    expect(liveLayer()).toBeNull();
    expect(host.sessions[0]?.closed).toBe(true);

    await command("structure.openInteractive3d");
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
    expect(container.querySelector("[data-spin3d-overlay]")).toBeNull();
    await command("structure.spin3d");
    await vi.waitFor(() => expect(container.querySelector("[data-spin3d-overlay]")).not.toBeNull());
    expect(liveLayer()).toBeNull();
  });

  /** The move beside the drawing takes a frame to start and one to end. */
  const moveBeside = async () => {
    for (let frame = 0; frame < 2; frame += 1) await act(async () => host.times.forEach(time => time.frame(1_000)));
  };
  const rightClick = async () => {
    const target = container.querySelector("[data-object-id='m']") ?? page();
    await act(async () => target.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: 120, clientY: 100, button: 2
    })));
  };
  const menuItem = (label: string) =>
    [...container.querySelectorAll("button")].find(button => button.textContent === label);

  it("says why while an in-page modal dialog is open", async () => {
    await mount();
    await openWorkshop();
    await command("export.open");
    await command("structure.openInteractive3d");
    expect(liveLayer()).toBeNull();
    expect(status()).toBe("Answer the open dialog first, then use 3D Workshop");
  });

  it("puts Both clear of the drawing and of what stands beside it", async () => {
    const initial = drawing([molecule("m", 100), molecule("other", 170)], ["m"]);
    await mount(initial);
    await openWorkshop();
    await rightClick();
    await act(async () => menuItem("Both")!.click());
    await moveBeside();
    await vi.waitFor(() => expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.show).toBe("both"));
    const outline = liveLayer()!.querySelector("[data-live-model3d-outline]")!;
    const [x, y, width, height] = ["x", "y", "width", "height"].map(name => Number(outline.getAttribute(name))) as
      [number, number, number, number];
    // The molecule's own page bounds now take in its model, so measure the drawing by its atoms.
    const drawn = { x: 100, y: 100, width: 52, height: 26 };
    const neighbor = pageFitObjectVisualBounds(object("other"), snapshot().pages[0]!.objects);
    // Right of the drawing, the first choice, would cover the neighbor.
    expect(drawn.x + drawn.width + width).toBeGreaterThan(neighbor.x);
    for (const frame of [drawn, neighbor]) {
      expect(x < frame.x + frame.width && frame.x < x + width && y < frame.y + frame.height && frame.y < y + height)
        .toBe(false);
    }
  });

  it("opens from any tool and changes to the Select tool", async () => {
    await mount();
    await command("tool.bond");
    await openWorkshop();
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
    expect(record().status).toBe("current");
    await command("tool.bond");
    expect(liveLayer()).toBeNull();
    await command("structure.openInteractive3d");
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
  });

  const kinds = Object.keys(DIALOG_HOLDS_DOCUMENT) as DialogKind[];
  it.each(kinds)("works after a %s dialog, and only a modal one of this tab holds it back", async kind => {
    expect(kind in OPEN_DIALOG).toBe(true);
    const open = OPEN_DIALOG[kind];
    if (!open) return;
    host.desktop = true;
    await mount();
    await openWorkshop();
    const coordinator = host.coordinators.at(-1) as DialogCoordinator;
    const tabId = container.querySelector("[data-document-tab-id]")!.getAttribute("data-document-tab-id")!;
    const opens = host.dialogOpens;
    let filedUnder = "";
    await act(async () => { filedUnder = open(coordinator, tabId); await settle(); });
    await vi.waitFor(() => expect(host.dialogOpens).toBeGreaterThan(opens));

    if (DIALOG_HOLDS_DOCUMENT[kind]) {
      expect(liveLayer()).toBeNull();
      await command("structure.openInteractive3d");
      expect(liveLayer()).toBeNull();
      expect(status()).toBe("Answer the open dialog first, then use 3D Workshop");
    } else {
      expect(liveLayer()).not.toBeNull();
      await command("tool.bond");
      await command("structure.openInteractive3d");
      await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
      await command("tool.bond");
    }

    await act(async () => { await coordinator.closeTab(filedUnder); });
    if (!DIALOG_HOLDS_DOCUMENT[kind]) await command("tool.select");
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
  });

  it("is not held back by a modal dialog of another tab", async () => {
    host.desktop = true;
    await mount();
    const coordinator = host.coordinators.at(-1) as DialogCoordinator;
    await act(async () => { void coordinator.confirmPageEnlargement("some-other-tab"); await settle(); });
    await openWorkshop();
    expect(liveLayer()).not.toBeNull();
    await act(async () => { await coordinator.closeTab("some-other-tab"); });
  });

  it("hides only what belongs to a hidden drawing, and the Rotate box never", async () => {
    await mount();
    const parts = () => ({
      paint: container.querySelector("[data-object-id='m'], [data-page-svg-object-visual='m']")!,
      handles: container.querySelector("[data-object-chrome='m'] .object-transform-frame, [data-object-controls='m'] .object-transform-frame")!
    });
    const rotateBoxIsUsable = async () => {
      await rightClick();
      await act(async () => menuItem("Rotate molecule\u2026")!.click());
      const layer = container.querySelector(".object-transform-input-layer")!;
      expect(layer).not.toBeNull();
      const field = layer.querySelector("input")!;
      expect(hiddenByWorkshop(field)).toBe(false);
      const before = object().atoms.map(atom => `${atom.x},${atom.y}`);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "90");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      await vi.waitFor(() => expect(object().atoms.map(atom => `${atom.x},${atom.y}`)).not.toEqual(before));
      await command("edit.undo");
    };

    await command("structure.openInteractive3d");
    await act(async () => { await settle(); });
    expect(liveLayer()).not.toBeNull();
    // Preparing: the drawing is all there is to see.
    expect(hiddenByWorkshop(parts().paint)).toBe(false);
    expect(hiddenByWorkshop(parts().handles)).toBe(false);
    await finishOpening();

    // The model alone: the drawing's handles are not drawn at all, the live box stands for them.
    expect(hiddenByWorkshop(parts().paint)).toBe(true);
    expect(parts().handles === null || hiddenByWorkshop(parts().handles)).toBe(true);
    await rotateBoxIsUsable();

    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
    await rightClick();
    await act(async () => menuItem("Both")!.click());
    await moveBeside();
    await vi.waitFor(() => expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.show).toBe("both"));
    expect(hiddenByWorkshop(parts().paint)).toBe(false);
    expect(hiddenByWorkshop(parts().handles)).toBe(false);
    await rotateBoxIsUsable();
  });

  it("keeps an Alt that turned a model away from the menu bar, and no other Alt", async () => {
    await mount();
    await openWorkshop();
    const release = async () => {
      const event = new KeyboardEvent("keyup", { key: "Alt", bubbles: true, cancelable: true });
      await act(async () => { document.body.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect(await release()).toBe(false);
    await turnModel();
    expect(await release()).toBe(true);
    expect(await release()).toBe(false);
  });

  it("does nothing on renders that change nothing", async () => {
    await mount(drawing([molecule("m", 100), molecule("other", 400)], ["m"]));
    await openWorkshop();
    await act(async () => { await settle(); host.times.forEach(time => time.frame()); });
    const sync = vi.spyOn(Workshop3dController.prototype, "sync");
    const panel = vi.spyOn(Workshop3dController.prototype, "panelState");
    const paper = vi.spyOn(LiveModel3d.prototype, "setPaper");
    const drawn = liveLayer()!.innerHTML;
    const counts = { renders, commands: host.commandSyncs, reads: host.recordReads };
    // Across the other molecule, whose atoms take the window's hover; nowhere near the model.
    for (let step = 0; step < 40; step += 1) {
      await act(async () => pointer("pointermove", { x: 390 + step * 2, y: 100 }));
    }
    // A theme attribute that leaves the paper's color as it was.
    await act(async () => { document.body.classList.add("unrelated"); await Promise.resolve(); });
    document.body.classList.remove("unrelated");
    expect(renders).toBeGreaterThan(counts.renders);
    expect(host.commandSyncs).toBe(counts.commands);
    expect(host.recordReads).toBe(counts.reads);
    expect(sync).not.toHaveBeenCalled();
    expect(panel).not.toHaveBeenCalled();
    expect(paper).not.toHaveBeenCalled();
    expect(host.times.every(time => time.waiting() === 0)).toBe(true);
    expect(liveLayer()!.innerHTML).toBe(drawn);
    vi.restoreAllMocks();
  });
});

describe("the old 3D window", () => {
  beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("can be switched on only in tests and development builds", () => {
    window.history.replaceState(null, "", "/?legacyInteractive3d=1");
    window.localStorage.setItem("chemdraft.legacyInteractive3d", "enabled");
    expect(shouldUseLegacyInteractive3dWorkspace()).toBe(true);
    vi.stubEnv("DEV", false);
    expect(shouldUseLegacyInteractive3dWorkspace()).toBe(false);
  });
});

// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import {
  applyPatch, createEmptyDocument, readModel3d, withModel3d, withoutModel3d, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { pageFitObjectVisualBounds } from "@chemdraft/document-workflow-core";
import { structureTemplates } from "@chemdraft/template-library";
import { act, createElement, Profiler, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import {
  applyChargeToolAtNativeAtom, attachSpin3dModelFromConformer, exportPhase4Svg, openNativeDocument, selectDocumentObject,
  singleMoleculeSelection, uncarriedMarksRefusal
} from "../../documentWorkflow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { DialogCoordinator, DIALOG_HOLDS_DOCUMENT } from "../../dialogs/DialogCoordinator";
import { engineInstallFixture } from "../../dialogs/engineInstallTestFixtures";
import { exportFixture } from "../../dialogs/exportTestFixtures";
import { toolInstallFixture } from "../../dialogs/toolInstallTestFixtures";
import type { DialogMessage, DialogKind } from "../../dialogs/dialogProtocol";
import type { DialogDelivery } from "../../dialogs/dialogTransport";
import { saveAskToSaveBeforeQuit } from "../../quitSettings";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, fakeShape, manualTime, settle } from "../../model3d/liveModelTestKit";
import { commitUserEditForTests } from "../../testing/userEditCommit";
import { DOM_COMMAND_EVENT, PALETTE_COMMAND_PREVIEW_EVENT } from "../../window-manager";
import { moleculeStructureBondColorCommandId } from "../../commands";
import { OUTDATED_STATUS, Workshop3dController } from "./useWorkshop3d";
import { Workshop3dPanelWindow } from "./Workshop3dPanelWindow";
import {
  requestWorkshop3dPanelSnapshot, restartWorkshop3dPanelActions, sendWorkshop3dPanelAction, WORKSHOP3D_PANEL_IDENTITY,
  type Workshop3dPanelActionInput, type Workshop3dPanelSnapshot
} from "./panelBridge";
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
  saveSession: vi.fn<(session: { tabs?: { contents: string }[] }) => Promise<void>>(),
  /** The native dialogs' messages back, and the snapshot of the one opened last. */
  deliver: undefined as undefined | ((delivery: DialogDelivery) => void | Promise<void>),
  dialogSnapshot: undefined as DialogMessage | undefined,
  models: [] as LiveModel3d[],
  coordinators: [] as unknown[],
  dialogOpens: 0,
  commandSyncs: 0,
  recordReads: 0,
  /** The panel's listeners for its native deactivation. */
  deactivations: new Set<() => void>()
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
    subscribe: async (deliver: NonNullable<typeof host.deliver>) => {
      host.deliver = deliver;
      return () => undefined;
    },
    open: async (snapshot: DialogMessage) => {
      host.dialogOpens += 1;
      host.dialogSnapshot = snapshot;
      return { hostId: `host${host.dialogOpens}`, windowLabel: `dialog-main-${snapshot.dialogKind}-${host.dialogOpens}` };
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

vi.mock("../../plugins/pluginPanelInputFocus", () => ({
  installPluginPanelInputFocus: () => () => undefined,
  listenPanelDeactivation: (listener: () => void) => {
    host.deactivations.add(listener);
    return () => { host.deactivations.delete(listener); };
  }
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
        host.options.push(options);
        super({
          ...options, clock: time.clock, scheduleFrame: time.schedule,
          firstShape: fakeFirstShape(), openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
        });
        host.models.push(this);
      }
    }
  };
});
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => host.desktop,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: host.saveSession,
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
  writeClipboardItems: async () => ({ ok: true, written: ["text/plain"], failed: [], warnings: [] }),
  writeClipboardText: async () => true,
  writeClipboardTextItems: async () => true
}));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

type Slid = "depthFade" | "perspective";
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
    host.deliver = host.dialogSnapshot = undefined;
    host.models.length = 0;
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
  /** Every state published to the native panel, oldest first. */
  const publishedStates = () => vi.mocked(invoke).mock.calls.flatMap(([name, args]) => {
    const publication = (args as { publication?: { event?: string; payload?: Workshop3dPanelSnapshot } } | undefined)?.publication;
    return name === "open_plugin_panel_window" && publication?.event === "chemdraft://workshop3d-panel-snapshot" ? [publication.payload!] : [];
  });
  const snapshotRevisions = () => publishedStates().map(published => published.revision);
  /** As the panel sends it: named for the opening of the newest state it has. */
  const targeted = (action: Workshop3dPanelActionInput, moleculeId = "m", tabId = activeTabId()) =>
    ({ ...action, tabId, moleculeId, opened: publishedStates().at(-1)?.state.opened });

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

  it("refuses a molecule selected with a mark on another molecule's atom before any 3D model or engine session starts", async () => {
    const other = molecule("n", 300);
    const renamed: MoleculeObject = {
      ...other,
      atoms: other.atoms.map(atom => ({ ...atom, id: `n${atom.id}` })),
      bonds: other.bonds.map(bond => ({ ...bond, id: `n${bond.id}`, fromAtomId: `n${bond.fromAtomId}`, toAtomId: `n${bond.toAtomId}` }))
    };
    const charged = applyChargeToolAtNativeAtom(drawing([molecule(), renamed], []), -1,
      { kind: "atom", objectId: "n", atomId: "nc", distanceToPointer: 0 });
    const markId = charged.pages[0]!.objects.find(item => item.type === "electron-mark")!.id;
    const initial: ChemDraftDocument = { ...charged, selection: { pageId: "p", objectIds: ["m", markId] } };
    expect(singleMoleculeSelection(initial)).toStrictEqual({ objectIds: ["m", markId], uncarriedMarkIds: [markId] });
    await mount(initial);
    const before = snapshot();
    await command("structure.openInteractive3d");
    await act(async () => { await settled(); });
    expect(status()).toBe(uncarriedMarksRefusal("3D Workshop", 1));
    expect(host.options).toHaveLength(0);
    expect(host.sessions).toHaveLength(0);
    expect(liveLayer()).toBeNull();
    expect(record().status).toBe("none");
    expect(snapshot()).toStrictEqual(before);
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
    const press = (type: string) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerdown" ? 1 : 0 });
      Object.defineProperties(event, { pointerId: { value: 3 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      return event;
    };
    await act(async () => slider.dispatchEvent(press("pointerdown")));
    for (const value of [10, 40, 80]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, String(value));
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.depthFade).toBe(0.3);
      expect(slider.value).toBe(String(value));
    }
    await act(async () => slider.dispatchEvent(press("pointerup")));
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.depthFade).toBe(0.8);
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

  it("shows the new document's state in the native panel that survives a reload of the document window, and takes its next action", async () => {
    host.desktop = true;
    await mount();
    await mountNativePanel();
    await openWorkshop();
    const style = () => nativePanel().querySelector<HTMLSelectElement>("[data-setting='style']")!;
    await changeNative(style(), "wireframe");
    await vi.waitFor(() => expect(style().value).toBe("wireframe"));
    const before = snapshotRevisions().at(-1)!;

    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(drawing());
    // The reloaded document holds the panel closed: a request or action from the surviving window hides it and changes nothing.
    const hides = () => vi.mocked(invoke).mock.calls.filter(([name]) => name === "hide_plugin_panel_from_main").length;
    const closedHides = hides();
    await act(async () => { await requestWorkshop3dPanelSnapshot(before); });
    expect(hides()).toBeGreaterThan(closedHides);
    const requestedHides = hides();
    await act(async () => { await sendWorkshop3dPanelAction(targeted({ kind: "setting", key: "style", value: "stick" })); });
    expect(hides()).toBeGreaterThan(requestedHides);
    expect(record().status).toBe("none");

    // Opened again, the same panel shows the new document's model, not the style it showed before the reload.
    await openWorkshop();
    await vi.waitFor(() => expect(style().value).toBe("ball-stick"));
    expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.style).toBe("ball-stick");
    // And its next action, named for the new opening, reaches that model.
    await changeNative(style(), "space-filling");
    await vi.waitFor(() => expect((record() as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.style).toBe("space-filling"));
    await vi.waitFor(() => expect(style().value).toBe("space-filling"));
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
  /** What a slider only previews on a live model: drawn there and nowhere else. */
  const previewOf = (live: LiveModel3d) => (live as unknown as { previewed: Record<string, number> }).previewed;
  const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const slider = (setting: Slid = "depthFade") => nativePanel().querySelector<HTMLInputElement>(`[data-setting='${setting}']`)!;
  const painted = () => act(async () => { await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined))); });
  const activeTabButton = (active: boolean) =>
    container.querySelector<HTMLButtonElement>(`[data-document-tab-id][data-active='${active}'] [role='tab']`)!;
  const saved = (contents: string) => readModel3d(openNativeDocument(contents).document!.pages[0]!.objects[0] as MoleculeObject);
  const savedFade = (contents: string) => (saved(contents) as { model: Model3dReadonly<Model3dRecordV1> }).model.settings.depthFade;
  const unsaved = () => window.__CHEMDRAFT_AGENT__!.snapshot().file.dirty;

  /** An open model and its native panel under the test's clock, with no save of the session waiting. */
  async function openWithPanel(initial = drawing(), platform: "macos" | "windows" | "linux" = "linux") {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.desktop = true;
    await mount(initial, platform);
    await mountNativePanel();
    await openWorkshop();
    await later(1_000);
  }

  /** What the browser does while a slider moves: an `input` event, and nothing that lets it go. */
  async function drag(value: number, setting?: Slid) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(setting), String(value));
      slider(setting).dispatchEvent(new Event("input", { bubbles: true }));
    });
    await later(10);
  }

  async function onSlider(type: string, setting?: Slid, { pointerId = 7, isPrimary = true, buttons = type === "pointerdown" ? 1 : 0 } = {}) {
    await act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX: -40, clientY: 20 });
      Object.defineProperties(event, { pointerId: { value: pointerId }, pointerType: { value: "touch" }, isPrimary: { value: isPrimary } });
      slider(setting).dispatchEvent(event);
    });
    await later(10);
  }

  async function sliderKey(type: "keydown" | "keyup", name: string) {
    await key(slider(), type, name);
    await later(10);
  }

  async function sliderChange() {
    await act(async () => { slider().dispatchEvent(new Event("change", { bubbles: true })); });
    await later(10);
  }

  async function pointerDrag(...values: number[]) {
    await onSlider("pointerdown");
    for (const value of values) await drag(value);
  }

  /** As a browser lets a range input go. */
  async function letGo() {
    await onSlider("pointerup");
    await onSlider("lostpointercapture");
    await sliderChange();
  }

  /** The newest step is the slider's and the only one it made: one Undo brings 30% back, the next takes the opening. */
  async function expectOneStepTo(value: number) {
    expect(model().settings.depthFade).toBe(value);
    await command("edit.undo");
    expect(model().settings.depthFade).toBe(0.3);
    await command("edit.undo");
    expect(record().status).toBe("none");
  }

  it.each(["macos", "windows", "linux"] as const)(
    "only shows a slider while it moves and stores one step when it is let go (%s)", async platform => {
      await openWithPanel(drawing(), platform);
      await command("document.save");
      await later(10);
      // The session's save after that one is still waiting when the drag starts.
      host.saveSession.mockClear();
      const before = snapshot();
      expect(unsaved()).toBe(false);
      await onSlider("pointerdown");
      for (let movement = 0; movement < 20; movement += 1) {
        await drag(31 + movement);
        if (movement === 5) await command("view.zoomPercent.125");
        if (movement === 9) await command("view.zoomPercent.100");
        await painted();
        await later(60);
        expect(snapshot()).toBe(before);
        expect(unsaved()).toBe(false);
        expect(slider().value).toBe(String(31 + movement));
      }
      // The pointer is still down when that save comes due.
      await later(1_000);
      expect(snapshot()).toBe(before);
      expect(host.saveSession).toHaveBeenCalled();
      expect(savedFade(host.saveSession.mock.calls.at(-1)![0].tabs![0]!.contents)).toBe(0.3);
      await letGo();
      expect(unsaved()).toBe(true);
      await expectOneStepTo(0.5);
    });

  it.each(["Undo", "Redo"] as const)("runs %s on the stored value in the middle of a drag, and one step follows", async way => {
    await openWithPanel();
    await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
    await later(10);
    if (way === "Redo") await command("edit.undo");
    await pointerDrag(55, 80);
    await command(way === "Undo" ? "edit.undo" : "edit.redo");
    const style = way === "Undo" ? "ball-stick" : "wireframe";
    expect(model().settings).toMatchObject({ depthFade: 0.3, style });
    expect(slider().value).toBe("80");
    await letGo();
    expect(model().settings).toMatchObject({ depthFade: 0.8, style });
    await command("edit.undo");
    expect(model().settings).toMatchObject({ depthFade: 0.3, style });
  });

  it.each(["document.save", "document.saveAs", "an autosave"] as const)(
    "writes the stored value on %s in the middle of a drag, and one step follows", async way => {
      await openWithPanel();
      await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
      host.saveSession.mockClear();
      await pointerDrag(80);
      if (way === "an autosave") {
        await later(1_000);
        expect(savedFade(host.saveSession.mock.calls.at(-1)![0].tabs![0]!.contents)).toBe(0.3);
      } else {
        await command(way);
        await vi.waitFor(() => expect(drawingWrites()).not.toHaveLength(0));
        expect(savedFade(drawingWrites().at(-1)![1])).toBe(0.3);
      }
      await letGo();
      expect(model().settings.depthFade).toBe(0.8);
      await command("edit.undo");
      expect(model().settings).toMatchObject({ depthFade: 0.3, style: "wireframe" });
    });

  it("exports the stored value from the native Export window in the middle of a drag, and one step follows", async () => {
    await openWithPanel();
    await pointerDrag(80);
    const stored = snapshot();
    await command("export.open");
    await later(10);
    const dialog = host.dialogSnapshot!;
    if (dialog.type !== "snapshot" || dialog.dialogKind !== "export") throw new Error("Missing Export snapshot");
    const options = { ...dialog.data.options, format: "svg" as const, filename: "model.svg", destinationPath: undefined };
    host.saveDialog.mockResolvedValue("/tmp/model.svg");
    const windowLabel = `dialog-main-export-${host.dialogOpens}`;
    const fromDialog = (type: "ready" | "action", data: unknown, requestId: string) => act(async () => host.deliver!({
      senderWindowId: windowLabel, windowLabel, message: { ...dialog, type, data, requestId }
    }));
    await fromDialog("ready", {}, "export-ready");
    await fromDialog("action", { action: "export", options }, "export-press");
    await vi.waitFor(() => expect(host.writeFile.mock.calls.some(([path]) => path === "/tmp/model.svg")).toBe(true));
    const expected = (await exportPhase4Svg(stored, options.svg)).contents;
    expect(host.writeFile.mock.calls.find(([path]) => path === "/tmp/model.svg")![1]).toBe(expected);
    await letGo();
    await expectOneStepTo(0.8);
  });

  it("leaves an outside record that arrives in mid-drag, and letting go changes only the slider's own setting", async () => {
    await openWithPanel();
    await pointerDrag(60);
    const outside = withModel3d(object(), {
      ...structuredClone(model()), settings: { ...model().settings, depthFade: 0.1, perspective: 0.9, style: "wireframe" }
    });
    await act(async () => {
      commitUserEditForTests({ ...snapshot(), pages: [{ ...snapshot().pages[0]!, objects: [outside] }] }, "Outside model edit");
    });
    await later(1_000);
    expect(model().settings).toMatchObject({ depthFade: 0.1, perspective: 0.9, style: "wireframe" });
    // The slider drops its own value once the new stored one reaches it, and the picture has dropped it too.
    await vi.waitFor(() => expect(slider().value).toBe("10"));
    expect(previewOf(host.models.at(-1)!)).toEqual({});
    await drag(80);
    await letGo();
    expect(model().settings).toMatchObject({ depthFade: 0.8, perspective: 0.9, style: "wireframe" });
    await command("edit.undo");
    expect(model().settings).toMatchObject({ depthFade: 0.1, perspective: 0.9, style: "wireframe" });
  });

  it.each(["the slider", "a drop-down list"] as const)(
    "does not commit an open color preview while a slider moves; a change by %s commits it as its own step", async way => {
      await openWithPanel();
      const color = () => object().style.bondColor;
      const before = color();
      await command("document.save");
      await later(1_000);
      await act(async () => {
        window.dispatchEvent(new CustomEvent(PALETTE_COMMAND_PREVIEW_EVENT, {
          detail: { commandId: moleculeStructureBondColorCommandId("#0000ff") }
        }));
      });
      await later(10);
      expect(color()).toBe("#0000ff");
      const previewed = snapshot();
      await pointerDrag(40, 50, 60);
      await later(1_000);
      expect(snapshot()).toBe(previewed);
      expect(unsaved()).toBe(false);
      await command("document.save");
      await later(10);
      expect((openNativeDocument(drawingWrites().at(-1)![1]).document!.pages[0]!.objects[0] as MoleculeObject).style.bondColor)
        .toBe(before);
      if (way === "the slider") await letGo();
      else {
        await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
        await later(10);
      }
      // Any write commits the preview open at that moment, the panel's lists and sliders alike.
      await command("edit.undo");
      expect(color()).toBe("#0000ff");
      expect(model().settings).toMatchObject({ depthFade: 0.3, style: "ball-stick" });
      await command("edit.undo");
      expect(color()).toBe(before);
    });

  const WAYS = {
    "pointer up": async () => { await onSlider("pointerup"); },
    "lost capture": async () => { await onSlider("lostpointercapture"); },
    "pointer cancel": async () => { await onSlider("pointercancel"); },
    "a movement with no button down": async () => { await onSlider("pointermove"); },
    "pagehide": async () => { await act(async () => window.dispatchEvent(new Event("pagehide"))); await later(10); },
    "a hidden document": async () => {
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      hidden.mockRestore();
      await later(10);
    },
    "the panel's native deactivation": async () => {
      await act(async () => host.deactivations.forEach(listener => listener()));
      await later(10);
    },
    "Escape": async () => { await sliderKey("keydown", "Escape"); },
    "the close button": async () => {
      await act(async () => nativePanel().querySelector<HTMLButtonElement>("[aria-label='Close 3D Workshop']")!.click());
      await later(10);
    },
    "the command": async () => { await command("structure.openInteractive3d"); await later(10); },
    "the panel's window being lost": async () => {
      await act(async () => window.dispatchEvent(new CustomEvent(PLUGIN_PANEL_WINDOW_CLOSED_EVENT, {
        detail: pluginPanelWindowLabel(WORKSHOP3D_PANEL_IDENTITY)
      })));
      await later(10);
    }
  };

  it.each(Object.keys(WAYS) as (keyof typeof WAYS)[])("stores once by %s", async way => {
    await openWithPanel();
    await act(async () => slider().focus());
    await pointerDrag(55, 80);
    await WAYS[way]();
    expect(model().settings.depthFade).toBe(0.8);
    const after = snapshot();
    if (nativeRoot) {
      await onSlider("pointerup");
      await onSlider("lostpointercapture");
      await sliderKey("keyup", "ArrowRight");
      await sliderChange();
      await act(async () => slider().blur());
    }
    await later(1_000);
    expect(snapshot()).toBe(after);
    await expectOneStepTo(0.8);
  });

  it("stores once when the slider is disabled by the model folding into the drawing", async () => {
    await openWithPanel();
    await pointerDrag(55, 80);
    await command("structure.model3d.show2d");
    await painted();
    await later(10);
    expect(slider().disabled).toBe(true);
    await onSlider("pointerup");
    await act(async () => {
      host.times.forEach(time => { time.frame(0); time.frame(LIVE_OPEN_MS + 1); });
      await settled();
    });
    expect(model()).toMatchObject({ show: "2d", settings: { depthFade: 0.8 } });
    await command("edit.undo");
    expect(model()).toMatchObject({ show: "3d", settings: { depthFade: 0.3 } });
  });

  it("makes one step of a held arrow key", async () => {
    await openWithPanel();
    await act(async () => slider().focus());
    const before = snapshot();
    for (const value of [31, 32, 33, 34]) {
      await sliderKey("keydown", "ArrowRight");
      await drag(value);
      await sliderChange();
    }
    expect(snapshot()).toBe(before);
    await sliderKey("keyup", "ArrowRight");
    await expectOneStepTo(0.34);
  });

  it("ends a drag only by its own pointer: neither the browser's change nor an unrelated key-up does", async () => {
    await openWithPanel();
    const before = snapshot();
    await act(async () => slider().focus());
    await pointerDrag(55);
    await sliderChange();
    await sliderKey("keyup", "Shift");
    await sliderKey("keyup", "ArrowRight");
    await sliderKey("keydown", "Shift");
    await drag(65);
    await sliderKey("keyup", "Shift");
    expect(snapshot()).toBe(before);
    await drag(80);
    expect(snapshot()).toBe(before);
    await letGo();
    await expectOneStepTo(0.8);
  });

  it("stores a release outside the window once, and a second finger neither starts nor ends anything", async () => {
    await openWithPanel();
    const before = snapshot();
    await pointerDrag(40);
    await onSlider("pointerdown", undefined, { pointerId: 8, isPrimary: false });
    await drag(60);
    await onSlider("pointerup", undefined, { pointerId: 8, isPrimary: false });
    await onSlider("lostpointercapture", undefined, { pointerId: 8, isPrimary: false });
    expect(snapshot()).toBe(before);
    await drag(80);
    // Released outside the window: the system still sends a pressed pointer's release, and the slider hears it on the window.
    await onSlider("pointerup");
    expect(model().settings.depthFade).toBe(0.8);
    const after = snapshot();
    await onSlider("lostpointercapture");
    await sliderChange();
    await later(1_000);
    expect(snapshot()).toBe(after);
    await expectOneStepTo(0.8);
  });

  it("ends a drag whose release was lost at the next movement with no button down", async () => {
    await openWithPanel();
    await pointerDrag(45, 70);
    // A movement with the button still down is the drag going on.
    await onSlider("pointermove", undefined, { buttons: 1 });
    expect(model().settings.depthFade).toBe(0.3);
    await onSlider("pointermove");
    expect(model().settings.depthFade).toBe(0.7);
    const after = snapshot();
    await onSlider("pointermove");
    await onSlider("pointerup");
    expect(snapshot()).toBe(after);
    await expectOneStepTo(0.7);
  });

  it.each(["with", "without"] as const)("stores nothing at a blur in mid-click, and once at the end, %s a later release", async release => {
    await openWithPanel();
    await act(async () => slider().focus());
    await pointerDrag(55, 60);
    const before = snapshot();
    // WebView2 and WebKit blur the slider and its window for a moment in the middle of a click.
    await act(async () => { slider().blur(); window.dispatchEvent(new Event("blur")); });
    await later(10);
    expect(snapshot()).toBe(before);
    await act(async () => slider().focus());
    await drag(70);
    expect(snapshot()).toBe(before);
    if (release === "with") await letGo();
    else {
      // No release comes: the window's native deactivation stores, and a late release adds nothing.
      await act(async () => host.deactivations.forEach(listener => listener()));
      await later(10);
    }
    expect(model().settings.depthFade).toBe(0.7);
    const after = snapshot();
    if (release === "without") await letGo();
    await later(1_000);
    expect(snapshot()).toBe(after);
    await expectOneStepTo(0.7);
  });

  it.each(["the slider's", "the window's"] as const)("stores a held key at %s blur", async which => {
    await openWithPanel();
    await act(async () => slider().focus());
    await sliderKey("keydown", "ArrowRight");
    await drag(31);
    if (which === "the slider's") await act(async () => slider().blur());
    else await act(async () => window.dispatchEvent(new Event("blur")));
    await later(10);
    expect(model().settings.depthFade).toBe(0.31);
    const after = snapshot();
    await sliderKey("keyup", "ArrowRight");
    await later(1_000);
    expect(snapshot()).toBe(after);
    await expectOneStepTo(0.31);
  });

  it("makes one step of a drag by a finger that is not the primary pointer", async () => {
    await openWithPanel();
    const before = snapshot();
    // A palm rests elsewhere and is the primary pointer.
    await onSlider("pointerdown", undefined, { pointerId: 8, isPrimary: false });
    await drag(45);
    await drag(65);
    expect(snapshot()).toBe(before);
    await onSlider("pointerup", undefined, { pointerId: 8, isPrimary: false });
    await expectOneStepTo(0.65);
  });

  it("ends a key gesture at the key-up of any of its keys: PageUp goes down, ArrowUp comes up", async () => {
    await openWithPanel();
    await act(async () => slider().focus());
    const before = snapshot();
    await sliderKey("keydown", "PageUp");
    await drag(40);
    expect(snapshot()).toBe(before);
    // Fn let go first turns the held PageUp into ArrowUp.
    await sliderKey("keyup", "ArrowUp");
    await expectOneStepTo(0.4);
  });

  it("never draws or stores a preview that an Undo overtook in the panel's queue, through letting go and closing", async () => {
    await openWithPanel();
    await pointerDrag(60);
    await letGo();
    expect(model().settings.depthFade).toBe(0.6);
    await painted();
    await later(10);
    const forward = vi.mocked(invoke).getMockImplementation()!;
    const waiting: (() => void)[] = [];
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      const request = args as { event?: string } | undefined;
      if (name === "plugin_panel_event_forward" && request?.event === "chemdraft://workshop3d-panel-action") {
        await new Promise<void>(resolve => { waiting.push(resolve); });
      }
      return forward(name, args);
    });
    await pointerDrag(80);
    expect(waiting).toHaveLength(1);
    // Undo goes its own way and arrives first.
    await command("edit.undo");
    await painted();
    await later(10);
    expect(model().settings.depthFade).toBe(0.3);
    vi.mocked(invoke).mockImplementation(forward);
    await act(async () => { waiting.splice(0).forEach(resolve => resolve()); });
    await later(10);
    expect(previewOf(host.models.at(-1)!)).toEqual({});
    const undone = snapshot();
    await letGo();
    await act(async () => nativePanel().querySelector<HTMLButtonElement>("[aria-label='Close 3D Workshop']")!.click());
    await later(1_000);
    expect(snapshot()).toBe(undone);
    await command("edit.redo");
    expect(model().settings.depthFade).toBe(0.6);
  });

  it("drops what a slider held when a reloaded document window opens its surviving panel again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host.desktop = true;
    // The clock as each document window starts.
    const mountAt = async (time: number) => {
      const now = vi.spyOn(Date, "now").mockReturnValue(time);
      try { await mount(drawing()); } finally { now.mockRestore(); }
    };
    await mountAt(1_000);
    await mountNativePanel();
    await openWorkshop();
    await later(1_000);
    await pointerDrag(70);
    // The document window reloads with the slider still held in the panel, which survives.
    await act(async () => root.unmount());
    root = createRoot(container);
    await mountAt(2_000);
    await openWorkshop();
    await later(10);
    await vi.waitFor(() => expect(slider().disabled).toBe(false));
    await letGo();
    await later(1_000);
    expect(model().settings.depthFade).toBe(0.3);
    await command("edit.undo");
    expect(record().status).toBe("none");
  });

  it("stores a change with no pointer or key (assistive technology) at once, one step each", async () => {
    await openWithPanel();
    for (const value of [40, 50]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), String(value));
        slider().dispatchEvent(new Event("change", { bubbles: true }));
      });
      await later(10);
      expect(model().settings.depthFade).toBe(value / 100);
    }
    await command("edit.undo");
    await expectOneStepTo(0.4);
  });

  it("drops its own value at an Undo in mid-drag: letting go without moving stores nothing", async () => {
    await openWithPanel();
    await pointerDrag(60);
    await letGo();
    expect(model().settings.depthFade).toBe(0.6);
    await pointerDrag(80);
    await command("edit.undo");
    await painted();
    await later(10);
    expect(model().settings.depthFade).toBe(0.3);
    // The slider and the picture both show the stored value again.
    expect(slider().value).toBe("30");
    expect(previewOf(host.models.at(-1)!)).toEqual({});
    const undone = snapshot();
    await letGo();
    await later(1_000);
    expect(snapshot()).toBe(undone);
    // Nothing new was stored: Redo still has the step.
    await command("edit.redo");
    expect(model().settings.depthFade).toBe(0.6);
  });

  it("stores nothing when an Undo overtakes a release before its state reaches the panel, and Redo is still there", async () => {
    await openWithPanel();
    await pointerDrag(60);
    await letGo();
    expect(model().settings.depthFade).toBe(0.6);
    await painted();
    await later(10);
    await pointerDrag(80);
    // The document's states are held back: the panel has not heard of the Undo when it is let go.
    const originalDispatch = window.dispatchEvent.bind(window);
    const held: Event[] = [];
    const holding = vi.spyOn(window, "dispatchEvent").mockImplementation(event => {
      if (event.type === "chemdraft://workshop3d-panel-snapshot") { held.push(event); return true; }
      return originalDispatch(event);
    });
    try {
      await command("edit.undo");
      expect(model().settings.depthFade).toBe(0.3);
      await letGo();
      await painted();
      await later(10);
      expect(model().settings.depthFade).toBe(0.3);
    } finally {
      holding.mockRestore();
    }
    await act(async () => { held.forEach(event => { originalDispatch(event); }); });
    expect(slider().value).toBe("30");
    await command("edit.redo");
    expect(model().settings.depthFade).toBe(0.6);
  });

  it("publishes for a store's number alone, with a store that changes nothing or waits for a turn still held", async () => {
    await openWithPanel();
    const before = snapshot();
    const published = publishedStates().length;
    await pointerDrag(40, 30);
    await letGo();
    expect(snapshot()).toBe(before);
    expect(publishedStates().length).toBeGreaterThan(published);
    const unchanged = publishedStates().at(-1)!.state;
    expect(unchanged.handled).toBeGreaterThan(0);
    expect(unchanged.settings.depthFade).toBe(0.3);
    expect(slider().value).toBe("30");
    // A turn held: the record waits for its end, but the state that names the store already holds the value.
    const at = modelPoint();
    await act(async () => pointer("pointerdown", at, true));
    await act(async () => { pointer("pointermove", { x: at.x + 30, y: at.y + 15 }, true); host.times.forEach(time => time.frame()); });
    await pointerDrag(70);
    await letGo();
    const waiting = publishedStates().at(-1)!.state;
    expect(waiting.handled).toBe(unchanged.handled! + 1);
    expect(waiting.settings.depthFade).toBe(0.7);
    expect(slider().value).toBe("70");
    await act(async () => pointer("pointerup", { x: at.x + 30, y: at.y + 15 }, true));
    await later(10);
    expect(model().settings.depthFade).toBe(0.7);
  });

  it.each(["stores an arrow key and an assistive change", "makes one more step of a drag that goes on"] as const)(
    "after the panel's deactivation in mid-drag without a release, %s", async after => {
      await openWithPanel();
      await act(async () => slider().focus());
      await pointerDrag(55);
      await act(async () => host.deactivations.forEach(listener => listener()));
      await later(10);
      expect(model().settings.depthFade).toBe(0.55);
      if (after === "makes one more step of a drag that goes on") {
        await onSlider("pointermove", undefined, { buttons: 1 });
        await drag(70);
        await drag(80);
        expect(model().settings.depthFade).toBe(0.55);
        await letGo();
        expect(model().settings.depthFade).toBe(0.8);
      } else {
        await sliderKey("keydown", "ArrowRight");
        await drag(56);
        await sliderKey("keyup", "ArrowRight");
        expect(model().settings.depthFade).toBe(0.56);
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), "60");
          slider().dispatchEvent(new Event("change", { bubbles: true }));
        });
        await later(10);
        expect(model().settings.depthFade).toBe(0.6);
        await command("edit.undo");
        expect(model().settings.depthFade).toBe(0.56);
      }
      await command("edit.undo");
      expect(model().settings.depthFade).toBe(0.55);
      await command("edit.undo");
      expect(model().settings.depthFade).toBe(0.3);
    });

  it("lets nothing wait behind a send that never returned once the panel is opened anew, and ignores it when it comes late", async () => {
    await openWithPanel();
    const forward = vi.mocked(invoke).getMockImplementation()!;
    const late: (() => void)[] = [];
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      const request = args as { event?: string; payload?: { kind?: string } } | undefined;
      if (name === "plugin_panel_event_forward" && request?.event === "chemdraft://workshop3d-panel-action" &&
          request.payload?.kind === "setting" && late.length === 0) {
        return new Promise(resolve => { late.push(() => resolve(forward(name, args))); });
      }
      return forward(name, args);
    });
    try {
      await pointerDrag(70);
      await letGo();
      expect(late).toHaveLength(1);
      // Closing stores what the picture shows; the panel's own setting is still on its way.
      await command("structure.openInteractive3d");
      await later(10);
      expect(model().settings.depthFade).toBe(0.7);
      await command("structure.openInteractive3d");
      await later(10);
      await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
      await later(10);
      expect(model().settings.style).toBe("wireframe");
      await command("edit.undo");
      await command("edit.undo");
      expect(model().settings).toMatchObject({ depthFade: 0.3, style: "ball-stick" });
      // Sent before the panel was opened anew: it would store 70 from 30 again, but belongs to the opening before.
      await act(async () => { late.splice(0).forEach(arrive => arrive()); });
      await later(10);
      expect(model().settings.depthFade).toBe(0.3);
      await command("edit.redo");
      expect(model().settings).toMatchObject({ depthFade: 0.7, style: "ball-stick" });
    } finally {
      late.splice(0).forEach(arrive => arrive());
      vi.mocked(invoke).mockImplementation(forward);
    }
  });

  it("stores nothing old after the panel is hidden in mid-drag, Undo, opened again and clicked", async () => {
    await openWithPanel();
    await pointerDrag(55, 80);
    // Hidden by the document: its native window hears no release, the document stores what it shows.
    await command("structure.openInteractive3d");
    await later(10);
    expect(model().settings.depthFade).toBe(0.8);
    await command("edit.undo");
    expect(model().settings.depthFade).toBe(0.3);
    await command("structure.openInteractive3d");
    await later(10);
    await vi.waitFor(() => expect(slider().value).toBe("30"));
    const reopened = snapshot();
    await onSlider("pointermove");
    await onSlider("pointerdown");
    await onSlider("pointerup");
    await onSlider("lostpointercapture");
    await sliderChange();
    await act(async () => slider().blur());
    await later(1_000);
    expect(snapshot()).toBe(reopened);
    await command("edit.redo");
    expect(model().settings.depthFade).toBe(0.8);
  });

  it.each(["without", "with"] as const)(
    "agrees in panel, picture and document when the panel reloads in mid-drag, %s its pagehide", async pagehide => {
      await openWithPanel();
      await pointerDrag(55, 80);
      const live = host.models.at(-1)!;
      expect(previewOf(live)).toEqual({ depthFade: 0.8 });
      if (pagehide === "with") {
        await act(async () => window.dispatchEvent(new Event("pagehide")));
        await later(10);
      }
      const opened = publishedStates().at(-1)!.state.opened!;
      // A reload runs no cleanup of the old page and starts with nothing.
      await act(async () => nativeRoot!.unmount());
      nativeContainer!.remove();
      await mountNativePanel();
      // The new page asks for its first state (as it does when its listener is ready or its window gains focus).
      await act(async () => window.dispatchEvent(new Event("focus")));
      await later(10);
      const stored = pagehide === "with" ? 0.8 : 0.3;
      await answeredNewPage(opened);
      await vi.waitFor(() => expect(slider().value).toBe(String(stored * 100)));
      expect(model().settings.depthFade).toBe(stored);
      expect(previewOf(live)).toEqual({});
      if (pagehide === "with") await expectOneStepTo(0.8);
      else {
        await command("edit.undo");
        expect(record().status).toBe("none");
      }
    });

  it("draws nothing of the old page's last preview when the reloaded panel's first request comes before it", async () => {
    await openWithPanel();
    const forward = vi.mocked(invoke).getMockImplementation()!;
    let holding = true;
    const held: (() => void)[] = [];
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      const request = args as { event?: string; payload?: { kind?: string } } | undefined;
      if (holding && name === "plugin_panel_event_forward" && request?.event === "chemdraft://workshop3d-panel-action" &&
          request.payload?.kind === "preview") {
        return new Promise(resolve => { held.push(() => resolve(forward(name, args))); });
      }
      return forward(name, args);
    });
    try {
      await pointerDrag(55, 80);
      const live = host.models.at(-1)!;
      expect(held).toHaveLength(1);
      const opened = publishedStates().at(-1)!.state.opened!;
      // The page reloads without its pagehide, and the new page asks for its first state before the old preview arrives.
      await act(async () => nativeRoot!.unmount());
      nativeContainer!.remove();
      await mountNativePanel();
      await act(async () => window.dispatchEvent(new Event("focus")));
      await later(10);
      await answeredNewPage(opened);
      await vi.waitFor(() => expect(slider().value).toBe("30"));
      holding = false;
      await act(async () => { held.splice(0).forEach(arrive => arrive()); });
      await later(10);
      expect(previewOf(live)).toEqual({});
      expect(slider().value).toBe("30");
      expect(model().settings.depthFade).toBe(0.3);
      await command("edit.undo");
      expect(record().status).toBe("none");
    } finally {
      holding = false;
      held.splice(0).forEach(arrive => arrive());
      vi.mocked(invoke).mockImplementation(forward);
    }
  });

  /**
   * The document has dealt with the new page's first request: it opened the panel anew. The slider may show the stored
   * value sooner, from a state the document published unasked.
   */
  async function answeredNewPage(opened: number) {
    await vi.waitFor(() => expect(publishedStates().at(-1)!.state.opened).toBeGreaterThan(opened));
  }

  it("starts a reloaded panel anew when a state the document published reaches it before its first request", async () => {
    await openWithPanel();
    const forward = vi.mocked(invoke).getMockImplementation()!;
    let holding = true;
    const held: (() => void)[] = [];
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      const request = args as { event?: string; payload?: { kind?: string } } | undefined;
      if (holding && name === "plugin_panel_event_forward" && request?.event === "chemdraft://workshop3d-panel-action" &&
          request.payload?.kind === "preview") {
        return new Promise(resolve => { held.push(() => resolve(forward(name, args))); });
      }
      return forward(name, args);
    });
    try {
      await pointerDrag(55);
      holding = false;
      held.splice(0).forEach(arrive => arrive());
      await later(10);
      holding = true;
      await drag(80);
      const live = host.models.at(-1)!;
      expect(previewOf(live)).toEqual({ depthFade: 0.55 });
      expect(held).toHaveLength(1);
      const published = publishedStates().at(-1)!;
      // A reload without its pagehide; the new page's listener is attached and it has not asked yet.
      await act(async () => nativeRoot!.unmount());
      nativeContainer!.remove();
      // A new page has its own line of sends: the old page's held preview holds up nothing of it.
      restartWorkshop3dPanelActions();
      await mountNativePanel();
      // What the document published reaches the new page first, as a native event still on its way does.
      await act(async () => window.dispatchEvent(new CustomEvent("chemdraft://workshop3d-panel-snapshot", { detail: published })));
      expect(slider().value).toBe("30");
      // Done on that state before the page asks: the document holds this opening still, and keeps it.
      await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
      await later(10);
      expect(model().settings.style).toBe("wireframe");
      await act(async () => window.dispatchEvent(new Event("focus")));
      await later(10);
      expect(previewOf(live)).toEqual({});
      const requests = vi.mocked(invoke).mock.calls.flatMap(([name, args]) => {
        const sent = args as { event?: string; payload?: { after?: number } } | undefined;
        return name === "plugin_panel_event_forward" && sent?.event === "chemdraft://workshop3d-panel-request" ? [sent.payload!.after] : [];
      });
      expect(requests.at(-1)).toBe(0);
      await answeredNewPage(published.state.opened!);
      // The old page's last preview, late, is not drawn.
      holding = false;
      await act(async () => { held.splice(0).forEach(arrive => arrive()); });
      await later(10);
      expect(previewOf(live)).toEqual({});
      expect(slider().value).toBe("30");
      expect(nativePanel().querySelector<HTMLSelectElement>("[data-setting='style']")!.value).toBe("wireframe");
      expect(model().settings).toMatchObject({ depthFade: 0.3, style: "wireframe" });
      // The new page's own drag is answered and is one step.
      await pointerDrag(60);
      await letGo();
      await vi.waitFor(() => expect(slider().value).toBe("60"));
      expect(model().settings.depthFade).toBe(0.6);
      await command("edit.undo");
      expect(model().settings).toMatchObject({ depthFade: 0.3, style: "wireframe" });
    } finally {
      holding = false;
      held.splice(0).forEach(arrive => arrive());
      vi.mocked(invoke).mockImplementation(forward);
    }
  });

  it("answers and keeps the first two stores of a panel page that starts anew after six stores", async () => {
    await openWithPanel();
    for (const value of [31, 32, 33, 34, 35, 36]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), String(value));
        slider().dispatchEvent(new Event("change", { bubbles: true }));
      });
      await later(10);
    }
    expect(model().settings.depthFade).toBe(0.36);
    expect(publishedStates().at(-1)!.state.handled).toBeGreaterThanOrEqual(6);
    await act(async () => nativeRoot!.unmount());
    nativeContainer!.remove();
    await mountNativePanel();
    await act(async () => window.dispatchEvent(new Event("focus")));
    await later(10);
    await vi.waitFor(() => expect(slider().value).toBe("36"));
    // A new page numbers its stores from 1 again.
    for (const [seq, value, from] of [[1, 0.4, 0.36], [2, 0.5, 0.4]] as const) {
      await act(async () => { await sendWorkshop3dPanelAction(targeted({ kind: "setting", key: "depthFade", value, from, seq })); });
      await later(10);
      expect(publishedStates().at(-1)!.state).toMatchObject({ handled: seq, settings: { depthFade: value } });
    }
    await command("edit.undo");
    expect(model().settings.depthFade).toBe(0.4);
    await command("edit.undo");
    expect(model().settings.depthFade).toBe(0.36);
  });

  it.each(["slow", "stuck"] as const)("sends the last value before closing with %s sends, and never hangs", async sends => {
    await openWithPanel();
    const forward = vi.mocked(invoke).getMockImplementation()!;
    const order: string[] = [];
    const stuck: (() => void)[] = [];
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      const request = args as { event?: string; payload?: { kind?: string } } | undefined;
      if (name === "plugin_panel_event_forward" && request?.event === "chemdraft://workshop3d-panel-action") {
        if (sends === "stuck") return new Promise(resolve => { stuck.push(() => resolve(undefined)); });
        await new Promise(resolve => setTimeout(resolve, 100));
        order.push(request.payload!.kind!);
      } else if (name === "hide_plugin_panel_window") order.push("hide");
      return forward(name, args);
    });
    await onSlider("pointerdown");
    await drag(55);
    await drag(70);
    await drag(80);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    if (sends === "slow") {
      await later(150);
      expect(order).toEqual(["preview"]);
      await later(200);
      // The preview of 70 and 80 that the stored 80 replaced were never sent.
      expect(order).toEqual(["preview", "setting", "hide"]);
      await expectOneStepTo(0.8);
    } else {
      await later(400);
      expect(order).toEqual([]);
      await later(200);
      expect(order).toEqual(["hide"]);
      // The panel's queue lives as long as its page: let the next test start with it empty.
      while (stuck.length) {
        stuck.splice(0).forEach(resolve => resolve());
        await later(10);
      }
    }
  });

  it("hears an action sent directly after a tab change on listeners attached once", async () => {
    await openWithPanel();
    const attach = vi.spyOn(window, "addEventListener");
    const actionListeners = () => attach.mock.calls.filter(([type]) => type === "chemdraft://workshop3d-panel-action").length;
    await command("document.new");
    await command("document.previousTab");
    await act(async () => {
      await sendWorkshop3dPanelAction(targeted({ kind: "setting", key: "style", value: "stick" }));
    });
    await later(10);
    expect(actionListeners()).toBe(0);
    await vi.waitFor(() => expect(model().settings.style).toBe("stick"));
  });

  it("draws a mark's charge once in Both while a slider moves", async () => {
    await openWithPanel(markedDrawing());
    await command("structure.model3d.showBoth");
    await act(async () => { for (let frame = 0; frame < 3; frame += 1) host.times.forEach(time => time.frame(5_000)); });
    await later(1_000);
    await vi.waitFor(() => expect(model().show).toBe("both"));
    await act(async () => host.times.forEach(time => time.frame()));
    const charges = () => [...liveLayer()!.querySelectorAll("text")].map(text => text.textContent ?? "").join(" ");
    const atRest = charges();
    await pointerDrag(80);
    await act(async () => host.times.forEach(time => time.frame()));
    expect(previewOf(host.models.at(-1)!)).toEqual({ depthFade: 0.8 });
    expect(charges()).toBe(atRest);
    await letGo();
    expect(model()).toMatchObject({ show: "both", settings: { depthFade: 0.8 } });
  });

  it.each(["with", "without"] as const)(
    "blocks nothing when a key-up never comes, %s the window losing the keyboard before a pointer drag", async blurred => {
      await openWithPanel();
      await act(async () => slider().focus());
      await sliderKey("keydown", "ArrowRight");
      await drag(40);
      await sliderChange();
      expect(model().settings.depthFade).toBe(0.3);
      if (blurred === "with") {
        await act(async () => slider().blur());
        await later(10);
        expect(model().settings.depthFade).toBe(0.4);
      }
      await pointerDrag(60, 70);
      await letGo();
      expect(model().settings.depthFade).toBe(0.7);
      await command("edit.undo");
      expect(model().settings.depthFade).toBe(0.4);
      await command("edit.undo");
      expect(model().settings.depthFade).toBe(0.3);
    });

  it.each(["a press beside everything", "an edit that selects another", "a new tab", "the tab strip"] as const)(
    "writes nothing anywhere when %s comes before the slider is let go", async way => {
      await openWithPanel(drawing([molecule(), molecule("other", 400)]));
      if (way === "the tab strip") {
        await command("document.new");
        await command("document.previousTab");
        await finishOpening();
        await later(1_000);
      }
      const stored = object();
      await pointerDrag(80);
      if (way === "a new tab") await command("document.new");
      else if (way === "the tab strip") await act(async () => activeTabButton(false).click());
      else if (way === "an edit that selects another") {
        await act(async () => { commitUserEditForTests(selectDocumentObject(snapshot(), "other"), "Select other structure"); });
      } else await act(async () => window.__CHEMDRAFT_AGENT__!.click({ page: { x: 10, y: 10 } }));
      const after = snapshot();
      await painted();
      await later(10);
      // The old slider is gone from the panel; whatever it still says is for a molecule that is not the selected one.
      await later(1_000);
      expect(snapshot()).toBe(after);
      if (way === "a new tab") await command("document.previousTab");
      if (way === "the tab strip") await act(async () => activeTabButton(false).click());
      expect(object().atoms).toEqual(stored.atoms);
      expect(model().settings.depthFade).toBe(0.3);
      if (way !== "a new tab" && way !== "the tab strip") expect(record("other").status).toBe("none");
    });

  // Two waits that stay in 1.2.6: the document holds the last stored state, and only the waiting change can be lost.

  /** Ethoxide turned on the page, with its charge mark: what a tab change must not lose. */
  function markedDrawing(): ChemDraftDocument {
    const plain = drawing([{ ...molecule(), rotation: 30 }]);
    return selectDocumentObject(applyChargeToolAtNativeAtom(plain, -1,
      { kind: "atom", objectId: "m", atomId: "c", distanceToPointer: 0 }), "m");
  }
  const drawn = (document: ChemDraftDocument) => document.pages[0]!.objects.map(item =>
    item.type === "molecule" ? withoutModel3d(item) : item);

  /** Save writes the last stored state, whole, and a tab away and back loses nothing of the drawing. */
  async function expectSaveAndTabsKeepTheDrawing(stored: ChemDraftDocument, storedModel: Model3dReadonly<Model3dRecordV1>) {
    await command("document.save");
    await vi.waitFor(() => expect(drawingWrites()).not.toHaveLength(0));
    const reopened = openNativeDocument(drawingWrites().at(-1)![1]).document!;
    expect(drawn(reopened)).toEqual(drawn(stored));
    expect(saved(drawingWrites().at(-1)![1])).toMatchObject({ status: "current", model: storedModel });
    await command("document.new");
    await later(1_000);
    await command("document.previousTab");
    await later(1_000);
    expect(drawn(snapshot())).toEqual(drawn(stored));
  }

  it("keeps the drawing when a 3D change waits because the Rotate box is open", async () => {
    await openWithPanel(markedDrawing());
    expect(snapshot().pages[0]!.objects.map(item => item.type)).toContain("electron-mark");
    const stored = snapshot();
    const storedModel = model();
    await command("layout.rotateMolecule");
    await changeNative(container.querySelector('[aria-label="Z rotation degrees"]')!, "45");
    await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
    await later(1_000);
    expect(model().settings.style).toBe("ball-stick");
    await expectSaveAndTabsKeepTheDrawing(stored, storedModel);
  });

  /** An atom pulled and let go; the engine has not answered. */
  async function pullAndLetGo() {
    const live = host.models.at(-1)!;
    const box = live.box()!;
    let grab: { x: number; y: number } | undefined;
    for (let x = box.x; x <= box.x + box.width && !grab; x += 1) {
      for (let y = box.y; y <= box.y + box.height && !grab; y += 1) {
        if (live.hitTest({ pointerId: 9, x, y, pointerType: "mouse" }) === "atom") grab = { x, y };
      }
    }
    const to = { x: grab!.x + 20, y: grab!.y + 10 };
    await act(async () => pointer("pointerdown", grab!));
    await act(async () => {
      pointer("pointermove", to);
      host.times.forEach(time => time.frame());
      host.sessions.at(-1)!.frame(0.3);
      host.times.forEach(time => time.frame());
    });
    await act(async () => pointer("pointerup", to));
    expect(host.sessions.at(-1)!.busy()).toBe(true);
  }

  it("keeps the drawing when a 3D change waits because a pull settles", async () => {
    await openWithPanel(markedDrawing());
    const stored = snapshot();
    const storedModel = model();
    await pullAndLetGo();
    await changeNative(nativePanel().querySelector("[data-setting='style']")!, "wireframe");
    await later(1_000);
    expect(model().settings.style).toBe("ball-stick");
    await expectSaveAndTabsKeepTheDrawing(stored, storedModel);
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
    // The middle of the corner's square, which lies outside the box.
    const square = liveLayer()!.querySelector("[data-live-model3d-handle='se']")!;
    const at = {
      x: Number(square.getAttribute("x")) + Number(square.getAttribute("width")) / 2,
      y: Number(square.getAttribute("y")) + Number(square.getAttribute("height")) / 2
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
    // The live model stands in for the page's stored picture of it; the picture's catchers and the 2D drawing stay.
    await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
    const storedPicture = [...container.querySelectorAll("[data-model3d-layer='m'] [data-model3d-style]")];
    expect(storedPicture.length).toBeGreaterThan(0);
    expect(storedPicture.every(hiddenByWorkshop)).toBe(true);
    const catchers = [...container.querySelectorAll("[data-model3d-layer='m'] [data-model3d-hit]")];
    expect(catchers.length).toBeGreaterThan(0);
    expect(catchers.some(hiddenByWorkshop)).toBe(false);
    const drawn = container.querySelector(
      "[data-object-id='m'] .native-molecule-overlay-visual[data-native-molecule-overlay-visual]");
    expect(drawn).not.toBeNull();
    expect(hiddenByWorkshop(drawn!)).toBe(false);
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

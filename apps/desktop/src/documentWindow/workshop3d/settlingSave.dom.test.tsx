// @vitest-environment jsdom
// A Save while a new 3D model settles writes the drawing without the new model; the model that finishes afterwards
// marks the document as changed, so closing asks, and the next Save writes it. Set up as
// MainWindow.workshop3d.dom.test.tsx: the window itself, with the live model's engine and frames the test runs.
import { invoke } from "@tauri-apps/api/core";
import { createEmptyDocument, readModel3d, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject } from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { openNativeDocument } from "../../documentWorkflow";
import type { DialogMessage } from "../../dialogs/dialogProtocol";
import type { DialogDelivery } from "../../dialogs/dialogTransport";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({
  desktop: true,
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  models: [] as LiveModel3d[],
  writeFile: vi.fn<(path: string, contents: string) => Promise<void>>(),
  readFile: vi.fn<(path: string) => Promise<string>>(),
  saveDialog: vi.fn<() => Promise<string | null>>(),
  openDialog: vi.fn<() => Promise<string | null>>(),
  saveSession: vi.fn<(session: { tabs?: { contents: string }[] }) => Promise<void>>(),
  deliver: undefined as undefined | ((delivery: DialogDelivery) => void | Promise<void>),
  dialogOpens: 0
}));

vi.mock("../../dialogs/dialogTransport", async original => ({
  ...await original<typeof import("../../dialogs/dialogTransport")>(),
  nativeDialogTransport: {
    subscribe: async (deliver: NonNullable<typeof host.deliver>) => {
      host.deliver = deliver;
      return () => undefined;
    },
    open: async (snapshot: DialogMessage) => {
      host.dialogOpens += 1;
      return { hostId: `host${host.dialogOpens}`, windowLabel: `dialog-main-${snapshot.dialogKind}-${host.dialogOpens}` };
    },
    publish: async () => undefined,
    close: async () => undefined
  }
}));
vi.mock("../../plugins/pluginPanelInputFocus", () => ({
  installPluginPanelInputFocus: () => () => undefined,
  listenPanelDeactivation: () => () => undefined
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
  listenForQuitPromptRequest: async () => () => undefined,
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
  readTextFile: host.readFile
}));
vi.mock("../../clipboard", async original => ({
  ...await original<typeof import("../../clipboard")>(),
  writeClipboardItems: async () => ({ ok: true, written: ["text/plain"], failed: [], warnings: [] }),
  writeClipboardText: async () => true,
  writeClipboardTextItems: async () => true
}));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const PATH = "/tmp/settling.chemdraft";

function molecule(): MoleculeObject {
  return {
    id: "m", type: "molecule", x: 100, y: 100, width: 52, height: 26, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: [
      { id: "a", element: "C", x: 100, y: 100, formalCharge: 0 },
      { id: "b", element: "C", x: 126, y: 100, formalCharge: 0 },
      { id: "c", element: "O", x: 152, y: 100, formalCharge: 0 }
    ],
    bonds: [
      { id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" },
      { id: "bc", fromAtomId: "b", toAtomId: "c", order: "single" }
    ],
    superatoms: [], rGroups: []
  };
}

function drawing(): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Settling test", now: "2026-12-26T08:00:00.000Z", pageId: "p" });
  return { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule()] }], selection: { pageId: "p", objectIds: ["m"] } };
}

describe("Save while a new 3D model settles", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };

  beforeEach(() => {
    host.desktop = true;
    host.sessions.length = host.times.length = host.models.length = 0;
    host.deliver = undefined;
    host.saveSession.mockReset().mockResolvedValue();
    host.writeFile.mockReset().mockResolvedValue();
    host.readFile.mockReset();
    host.saveDialog.mockReset().mockResolvedValue(PATH);
    host.openDialog.mockReset().mockResolvedValue(null);
    actEnvironment = { had: "IS_REACT_ACT_ENVIRONMENT" in globalThis, value: (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT };
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    vi.mocked(invoke).mockReset().mockImplementation(async name =>
      name === "engine3d_status" ? { available: true, source: "bundled", logEnabled: false } : undefined);
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => root.unmount());
    container.remove();
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    vi.unstubAllGlobals();
    if (actEnvironment.had) (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = actEnvironment.value;
    else delete (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  });

  const page = () => container.querySelector<HTMLElement>(".page")!;
  const bridgeSnapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  const record = () => readModel3d(bridgeSnapshot().document.pages[0]!.objects.find(object => object.id === "m") as MoleculeObject);
  const writes = () => host.writeFile.mock.calls.filter(([path]) => path === PATH);
  const savedRecord = (contents: string) => readModel3d(openNativeDocument(contents).document!.pages[0]!.objects[0] as MoleculeObject);
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const modal = () => container.querySelector<HTMLElement>("[aria-modal='true']");
  const activeTab = () => container.querySelector("[data-document-tab-id][data-active='true']")?.getAttribute("data-document-tab-id");

  async function mount() {
    const initial = drawing();
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    const { width, height } = initial.pages[0]!;
    page().getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
    await act(async () => { await Promise.resolve(); });
  }

  it("writes the drawing without the new model, then the finished model marks the document changed, closing asks, and Save writes it", async () => {
    await mount();
    await command("structure.openInteractive3d");
    // The opening's animation runs to its end; the engine still settles the new model.
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      await settle();
    });
    const session = host.sessions.at(-1)!;
    expect(session.state.phase).toBe("optimizing");
    expect(host.models.at(-1)!.state().phase).toBe("settling");
    expect(record().status).toBe("none");

    await command("document.save");
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    expect(savedRecord(writes()[0]![1]).status).toBe("none");
    await vi.waitFor(() => expect(bridgeSnapshot().file.dirty).toBe(false));

    // The engine settles the model: it is stored in the document, which now differs from the file.
    await act(async () => {
      expect(session.converge()).toBe(true);
      host.times.forEach(time => time.frame());
      await settle();
    });
    await vi.waitFor(() => expect(record().status).toBe("current"));
    expect(bridgeSnapshot().file.dirty).toBe(true);

    // Closing the document asks; Cancel keeps it open, model and all. (The only document open can't be closed.)
    const tab = activeTab();
    await command("document.new");
    await command("document.nextTab");
    await vi.waitFor(() => expect(activeTab()).toBe(tab));
    await command("document.closeTab");
    await vi.waitFor(() => expect(modal()).not.toBeNull());
    const cancel = [...modal()!.querySelectorAll("button")].find(button => button.textContent === "Cancel");
    expect(cancel).toBeDefined();
    await act(async () => cancel!.click());
    expect(modal()).toBeNull();
    expect(activeTab()).toBe(tab);
    expect(record().status).toBe("current");
    expect(bridgeSnapshot().file.dirty).toBe(true);

    await command("document.save");
    await vi.waitFor(() => expect(writes()).toHaveLength(2));
    const stored = savedRecord(writes()[1]![1]);
    expect(stored.status).toBe("current");
    expect((stored as { model: Model3dReadonly<Model3dRecordV1> }).model).toEqual((record() as { model: Model3dReadonly<Model3dRecordV1> }).model);
    await vi.waitFor(() => expect(bridgeSnapshot().file.dirty).toBe(false));
    expect(host.saveDialog).toHaveBeenCalledTimes(1);
  });
});

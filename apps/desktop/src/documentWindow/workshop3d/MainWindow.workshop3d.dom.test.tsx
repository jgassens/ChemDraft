// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import {
  applyPatch, createEmptyDocument, readModel3d, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import {
  attachSpin3dModelFromConformer, openNativeDocument, selectDocumentObject
} from "../../documentWorkflow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { saveAskToSaveBeforeQuit } from "../../quitSettings";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, fakeShape, manualTime, settle } from "../../model3d/liveModelTestKit";
import { commitUserEditForTests } from "../../testing/userEditCommit";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({
  desktop: false,
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  options: [] as LiveModel3dOptions[],
  writeFile: vi.fn<(path: string, contents: string) => Promise<void>>(),
  readFile: vi.fn<(path: string) => Promise<string>>(),
  saveDialog: vi.fn<() => Promise<string | null>>(),
  openDialog: vi.fn<() => Promise<string | null>>(),
  quit: undefined as undefined | ((id: number) => void | Promise<void>)
}));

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
  saveDocumentSession: async () => {},
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {},
  listenForQuitPromptRequest: async (listener: (id: number) => void | Promise<void>) => {
    host.quit = listener;
    return () => { host.quit = undefined; };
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

describe("3D Workshop in MainWindow", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.desktop = false;
    host.sessions.length = host.times.length = host.options.length = 0;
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
    vi.mocked(invoke).mockReset().mockImplementation(async name =>
      name === "engine3d_status" ? { available: true, source: "bundled", logEnabled: false } : undefined);
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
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

  async function mount(initial = drawing()) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    page().getBoundingClientRect = () => rectFor(initial);
    await act(async () => { await Promise.resolve(); });
  }

  async function finishOpening(id = "m") {
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      host.sessions.forEach(session => session.send({ phase: "ready" }));
      host.times.forEach(time => time.frame());
      await settle();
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

  const drawingWrites = () => host.writeFile.mock.calls.filter(([path]) => path === "/tmp/workshop.chemdraft");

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
      host.sessions.at(-1)?.send({ phase: "ready" });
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
      host.sessions.at(-1)?.send({ phase: "ready" });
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
      host.sessions.at(-1)?.send({ phase: "ready" });
      host.times.forEach(time => time.frame());
    });
    await vi.waitFor(() => expect(record().status).toBe("current"));
    await command("edit.undo");
    expect(status()).toContain("Update 3D model");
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
});

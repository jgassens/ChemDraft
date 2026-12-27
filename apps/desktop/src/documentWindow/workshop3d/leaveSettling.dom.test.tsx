// @vitest-environment jsdom
// A new 3D model that is still made when the user leaves it: nothing of it is stored, the document is as the user's own
// action left it (Redo too), and the status line says once that the model was not finished. The window itself, with the
// live model's engine and frames the test runs.
import { invoke } from "@tauri-apps/api/core";
import {
  applyPatch, createEmptyDocument, readModel3d, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { commitUserEditForTests } from "../../testing/userEditCommit";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({
  desktop: false,
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  models: [] as LiveModel3d[],
  /** Shapes asked of the engine: a new shape is one more. */
  shapes: 0,
  /** Holds the next first shape back until it is let go. */
  shapeWait: undefined as Promise<void> | undefined,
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
        const shape = fakeFirstShape({ wait: host.shapeWait });
        super({
          ...options, clock: time.clock, scheduleFrame: time.schedule,
          firstShape: request => { host.shapes += 1; return shape(request); },
          openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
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
vi.mock("../../clipboard", async original => ({
  ...await original<typeof import("../../clipboard")>(),
  readClipboardPayload: async () => ({ types: [], textItems: [] }),
  writeClipboardItems: async () => ({ ok: true, written: ["text/plain"], failed: [], warnings: [] }),
  writeClipboardText: async () => true,
  writeClipboardTextItems: async () => true
}));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const PATH = "/tmp/leave.chemdraft";
const DRAWING_KEPT = "The 3D model was not finished, so the drawing was kept. Choose 3D Workshop again.";
const EARLIER_KEPT = "The 3D model was not finished, so the earlier 3D model was kept.";
const NOT_FINISHED = "The 3D model was not finished";
type Stage = "preparing" | "opening" | "settling";
const STAGES: readonly Stage[] = ["preparing", "opening", "settling"];

function molecule(id: string, x: number, y: number): MoleculeObject {
  return {
    id, type: "molecule", x, y, width: 52, height: 26, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: [
      { id: `${id}a`, element: "C", x, y, formalCharge: 0 },
      { id: `${id}b`, element: "C", x: x + 26, y, formalCharge: 0 },
      { id: `${id}c`, element: "O", x: x + 52, y, formalCharge: 0 }
    ],
    bonds: [
      { id: `${id}ab`, fromAtomId: `${id}a`, toAtomId: `${id}b`, order: "single" },
      { id: `${id}bc`, fromAtomId: `${id}b`, toAtomId: `${id}c`, order: "single" }
    ],
    superatoms: [], rGroups: []
  };
}

function drawing(): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Leave test", now: "2026-12-26T08:00:00.000Z", pageId: "p" });
  return {
    ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule("m", 100, 100), molecule("n", 300, 300)] }],
    selection: { pageId: "p", objectIds: ["m"] }
  };
}

/** The molecule with one more carbon: another structure. */
function longer(object: MoleculeObject): MoleculeObject {
  const last = object.atoms.at(-1)!;
  return {
    ...object, width: object.width + 26,
    atoms: [...object.atoms, { id: `${object.id}d`, element: "C", x: last.x + 26, y: last.y, formalCharge: 0 }],
    bonds: [...object.bonds, { id: `${object.id}cd`, fromAtomId: last.id, toAtomId: `${object.id}d`, order: "single" }]
  };
}

describe("leaving a 3D model that is still made", () => {
  let container: HTMLDivElement;
  let root: Root;
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.desktop = false;
    host.sessions.length = host.times.length = host.models.length = 0;
    host.shapes = 0;
    host.shapeWait = undefined;
    host.writeFile.mockReset().mockResolvedValue();
    host.saveDialog.mockReset().mockResolvedValue(PATH);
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
    vi.restoreAllMocks();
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
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const objects = () => snapshot().pages[0]!.objects;
  const unsaved = () => window.__CHEMDRAFT_AGENT__!.snapshot().file.dirty;
  const object = (id = "m") => objects().find(candidate => candidate.id === id) as MoleculeObject;
  const record = (id = "m") => readModel3d(object(id));
  const model = (id = "m") => (record(id) as { model: Model3dReadonly<Model3dRecordV1> }).model;
  const liveLayer = (id = "m") => container.querySelector(`[data-workshop3d-live="${id}"]`);
  const phase = () => host.models.at(-1)!.state().phase;
  const question = () => container.querySelector("[role='dialog'][aria-modal='true']");
  const command = (commandId: string) => act(async () => {
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } }));
    await settle();
  });
  const activeTabId = () => container.querySelector("[data-document-tab-id][data-active='true']")!.getAttribute("data-document-tab-id")!;
  const tabCount = () => container.querySelectorAll("[data-document-tab-id]").length;
  /** The sentence is on the line, and nothing else about the model not finished. */
  const saidOnce = (sentence: string) => {
    expect(status()).toContain(sentence);
    expect(status().split(NOT_FINISHED)).toHaveLength(2);
    expect(status()).not.toContain("3D shape");
    expect(status()).not.toContain("was not kept");
  };
  /** The very objects the user's own action left, not copies of them. */
  const untouched = (before: readonly unknown[]) => {
    expect(objects()).toHaveLength(before.length);
    objects().forEach((object, index) => expect(object).toBe(before[index]));
  };
  const answer = async (label: string) => {
    const button = [...question()!.querySelectorAll("button")].find(candidate => candidate.textContent === label)!;
    await act(async () => { button.click(); await settle(); });
  };

  async function mount(initial = drawing()) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    const { width, height } = initial.pages[0]!;
    page().getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
    await act(async () => { await Promise.resolve(); });
  }

  function pointer(type: string, at: { x: number; y: number }) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y
    });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    // On a molecule's own element where there is one, as a browser targets what is under the pointer.
    const id = at.x >= 300 ? "n" : at.y < 200 ? "m" : undefined;
    const target = id && container.querySelector(`.native-molecule-object[data-object-id="${id}"]`);
    (target || page()).dispatchEvent(event);
  }
  const press = (at: { x: number; y: number }) => act(async () => { pointer("pointerdown", at); await settle(); });
  const lift = (at: { x: number; y: number }) => act(async () => { pointer("pointerup", at); await settle(); });
  const click = async (at: { x: number; y: number }) => { await press(at); await lift(at); };
  const EMPTY_PAPER = { x: 20, y: 500 };
  const ON_N = { x: 326, y: 300 };
  const ON_M = { x: 126, y: 100 };

  const frames = () => act(async () => {
    host.times.forEach(time => time.frame(0));
    host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
    await settle();
  });

  /** Opens a model of the selected molecule (or renews it) and stops at `stage`, the engine held back. */
  async function openTo(stage: Stage, commandId = "structure.openInteractive3d") {
    let release: (() => void) | undefined;
    if (stage === "preparing") host.shapeWait = new Promise(resolve => { release = resolve; });
    await command(commandId);
    if (stage === "settling") await frames();
    expect(phase()).toBe(stage);
    return { letShapeGo: async () => { release?.(); host.shapeWait = undefined; await act(async () => { await settle(); }); } };
  }

  /** What the engine does after the model was left: nothing of it may still be stored. */
  async function engineGoesOn() {
    await act(async () => {
      await settle();
      host.sessions.forEach(session => { session.chunk(); session.converge(); });
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      await settle();
    });
  }

  /** One accepted chunk, and another still out. */
  async function oneChunk() {
    const session = host.sessions.at(-1)!;
    await act(async () => {
      expect(session.chunk(0.05)).toBe(true);
      session.sendChunk();
      host.times.forEach(time => time.frame());
      await settle();
    });
  }

  describe("before it settles: the drawing is kept, and said so", () => {
    const ways: [string, () => Promise<void>][] = [
      ["a click on empty paper", () => click(EMPTY_PAPER)],
      ["a click on another molecule", () => click(ON_N)],
      ["another tool", () => command("tool.bond")],
      ["a dialog", () => command("export.open")]
    ];
    for (const stage of STAGES) {
      it.each(ways)(`%s while ${stage}`, async (_name, leave) => {
        await mount();
        const before = objects();
        const { letShapeGo } = await openTo(stage);
        if (stage === "settling") await oneChunk();
        await leave();
        expect(liveLayer()).toBeNull();
        saidOnce(DRAWING_KEPT);
        await letShapeGo();
        await engineGoesOn();
        expect(host.sessions.every(session => session.closed)).toBe(true);
        untouched(before);
        expect(record().status).toBe("none");
        expect(unsaved()).toBe(false);
      });

      it(`another tab while ${stage}: said on the model's own tab only`, async () => {
        await mount();
        const before = objects();
        await openTo(stage);
        await command("document.new");
        expect(objects()).toHaveLength(0);
        expect(status()).not.toContain(NOT_FINISHED);
        await command("document.nextTab");
        saidOnce(DRAWING_KEPT);
        untouched(before);
        expect(unsaved()).toBe(false);
      });

      it(`closing the tab while ${stage}: no question for an unchanged document, and nothing reaches the other`, async () => {
        await mount();
        await command("document.new");
        await command("document.nextTab");
        await openTo(stage);
        await command("document.closeTab");
        expect(question()).toBeNull();
        expect(tabCount()).toBe(1);
        await engineGoesOn();
        expect(objects()).toHaveLength(0);
        expect(unsaved()).toBe(false);
        expect(status()).not.toContain(NOT_FINISHED);
      });

      it(`quitting while ${stage} stores nothing`, async () => {
        host.desktop = true;
        await mount();
        await vi.waitFor(() => expect(host.quit).toBeDefined());
        const before = objects();
        await openTo(stage);
        await act(async () => { await host.quit!(1); await settle(); });
        await engineGoesOn();
        untouched(before);
        expect(unsaved()).toBe(false);
      });
    }
  });

  it("a save question with Cancel: the drawing is as it was, no model comes back, and it is said once", async () => {
    host.desktop = true;
    await mount();
    await command("document.new");
    await command("document.nextTab");
    await act(async () => {
      expect(commitUserEditForTests(applyPatch(snapshot(), { op: "moveObject", objectId: "n", x: 360, y: 330 }), "Move")).toBe(true);
      await settle();
    });
    const before = objects();
    await openTo("settling");
    await command("document.closeTab");
    await vi.waitFor(() => expect(question()).not.toBeNull());
    await answer("Cancel");
    await engineGoesOn();
    expect(liveLayer()).toBeNull();
    saidOnce(DRAWING_KEPT);
    untouched(before);
    expect(host.writeFile.mock.calls.filter(([path]) => path === PATH)).toHaveLength(0);
  });

  it("a stored model opened again is not a new one: left while it opens, it stays as stored and nothing is said", async () => {
    await mount();
    await openTo("settling");
    await act(async () => { host.sessions.at(-1)!.converge(); host.times.forEach(time => time.frame()); await settle(); });
    await command("structure.model3d.show2d");
    await frames();
    await vi.waitFor(() => expect(model().show).toBe("2d"));
    const stored = model();
    const shapes = host.shapes;
    // Left and selected again, so that it is opened by a live model made from the record.
    await click(EMPTY_PAPER);
    await click(ON_M);
    await openTo("opening", "structure.model3d.show3d");
    await click(EMPTY_PAPER);
    await engineGoesOn();
    expect(host.shapes).toBe(shapes);
    expect(model()).toEqual(stored);
    expect(status()).not.toContain(NOT_FINISHED);
  });

  describe("2D is the user's own choice: nothing is stored and nothing said", () => {
    it.each(STAGES)("while %s", async stage => {
      await mount();
      const before = objects();
      const { letShapeGo } = await openTo(stage);
      await command("structure.model3d.show2d");
      await letShapeGo();
      await frames();
      await click(EMPTY_PAPER);
      await engineGoesOn();
      expect(objects()).toEqual(before);
      expect(unsaved()).toBe(false);
      expect(status()).not.toContain(NOT_FINISHED);
    });
  });

  describe("a change of the document stores nothing", () => {
    /** An edit recorded while `selected` was the selection. */
    async function edit(change: (document: ChemDraftDocument) => ChemDraftDocument, label: string) {
      await act(async () => {
        expect(commitUserEditForTests(change(snapshot()), label)).toBe(true);
        await settle();
      });
    }
    const moveN = (document: ChemDraftDocument) =>
      applyPatch(document, { op: "moveObject", objectId: "n", x: 360, y: 330 });
    const growM = (document: ChemDraftDocument) =>
      applyPatch(document, { op: "updateObject", objectId: "m", changes: longer(object()) });

    async function nothingLeftOfTheModel(expected: ChemDraftDocument["pages"][number]["objects"]) {
      const before = objects();
      await engineGoesOn();
      // The engine going on changes nothing, and what is there is what the edit and Undo alone give.
      untouched(before);
      expect(objects()).toEqual(expected);
      expect(record().status).toBe("none");
    }

    for (const stage of STAGES) {
      it(`Undo of the molecule's own edit while ${stage}: said after the Undo's words, and Redo gives the edit back`, async () => {
        await mount();
        const first = objects();
        await edit(growM, "Grow");
        const edited = objects();
        const { letShapeGo } = await openTo(stage);
        await command("edit.undo");
        await letShapeGo();
        expect(status().indexOf("Undid Grow")).toBeGreaterThanOrEqual(0);
        expect(status().indexOf("Undid Grow")).toBeLessThan(status().indexOf(NOT_FINISHED));
        saidOnce(DRAWING_KEPT);
        await nothingLeftOfTheModel(first);
        await command("edit.redo");
        expect(status()).not.toContain(NOT_FINISHED);
        await nothingLeftOfTheModel(edited);
      });

      it(`Undo that takes the selection elsewhere while ${stage}: nothing stored, Redo still there`, async () => {
        await mount();
        await click(ON_N);
        const first = objects();
        await edit(moveN, "Move other");
        const edited = objects();
        await click(ON_M);
        const { letShapeGo } = await openTo(stage);
        await command("edit.undo");
        await letShapeGo();
        expect(liveLayer()).toBeNull();
        expect(status().indexOf("Undid Move other")).toBeGreaterThanOrEqual(0);
        expect(status().indexOf("Undid Move other")).toBeLessThan(status().indexOf(NOT_FINISHED));
        await nothingLeftOfTheModel(first);
        await command("edit.redo");
        await nothingLeftOfTheModel(edited);
      });

      it(`Redo while ${stage}: it gives what it would without the model`, async () => {
        await mount();
        await click(ON_N);
        const first = objects();
        await edit(moveN, "Move other");
        const edited = objects();
        await command("edit.undo");
        await click(ON_M);
        const { letShapeGo } = await openTo(stage);
        await command("edit.redo");
        await letShapeGo();
        await nothingLeftOfTheModel(edited);
        await command("edit.undo");
        await nothingLeftOfTheModel(first);
      });

      it(`a plugin's edit that drops the selection while ${stage}`, async () => {
        await mount();
        const { letShapeGo } = await openTo(stage);
        await edit(document => ({ ...moveN(document), selection: { pageId: "p", objectIds: [] } }), "Plugin edit");
        const edited = objects();
        await letShapeGo();
        expect(status()).toContain(DRAWING_KEPT);
        await nothingLeftOfTheModel(edited);
        await command("edit.undo");
        expect(status()).toContain("Undid Plugin edit");
      });

      it(`a plugin's edit of the molecule while ${stage}`, async () => {
        await mount();
        const { letShapeGo } = await openTo(stage);
        await edit(growM, "Plugin edit");
        const edited = objects();
        await letShapeGo();
        expect(status()).toContain(DRAWING_KEPT);
        await nothingLeftOfTheModel(edited);
        await command("edit.undo");
        expect(status()).toContain("Undid Plugin edit");
      });

      it(`paste over it while ${stage}`, async () => {
        await mount();
        await click(ON_N);
        await command("clipboard.copy");
        await click(ON_M);
        const { letShapeGo } = await openTo(stage);
        await command("clipboard.paste");
        await letShapeGo();
        await vi.waitFor(() => expect(objects()).toHaveLength(3));
        const pasted = objects();
        expect(status()).toContain(DRAWING_KEPT);
        await nothingLeftOfTheModel(pasted);
        await command("edit.undo");
        await nothingLeftOfTheModel(pasted.slice(0, 2));
      });

      it.each(["delete", "cut"] as const)(`%s while ${stage}: nothing stored or said, and Undo and Redo are the deletion's`, async way => {
        await mount();
        const first = objects();
        const { letShapeGo } = await openTo(stage);
        if (way === "cut") await command("clipboard.cut");
        else {
          await act(async () => {
            document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
            await settle();
          });
        }
        await letShapeGo();
        await vi.waitFor(() => expect(objects()).toHaveLength(1));
        expect(status()).not.toContain(NOT_FINISHED);
        await engineGoesOn();
        await command("edit.undo");
        expect(objects()).toEqual(first);
        await command("edit.redo");
        expect(objects()).toHaveLength(1);
      });
    }

    it("a new model for an outdated one, left by a click: the drawing stays, the old record with it", async () => {
      await mount();
      await openTo("settling");
      await act(async () => { host.sessions.at(-1)!.converge(); host.times.forEach(time => time.frame()); await settle(); });
      await edit(growM, "Grow");
      const before = objects();
      await openTo("settling", "structure.model3d.makeNew");
      await click(EMPTY_PAPER);
      saidOnce(DRAWING_KEPT);
      await engineGoesOn();
      untouched(before);
      expect(record().status).toBe("outdated");
      await command("edit.undo");
      expect(status()).toContain("Undid Grow");
    });

    it("Undo during a new model for an outdated one says the earlier model was kept", async () => {
      await mount();
      await openTo("settling");
      await act(async () => { host.sessions.at(-1)!.converge(); host.times.forEach(time => time.frame()); await settle(); });
      const stored = model();
      await edit(growM, "Grow");
      await openTo("settling", "structure.model3d.makeNew");
      await command("edit.undo");
      expect(status()).toContain("Undid Grow");
      saidOnce(EARLIER_KEPT);
      expect(model()).toEqual(stored);
      await command("edit.redo");
      expect(record().status).toBe("outdated");
    });
  });
});

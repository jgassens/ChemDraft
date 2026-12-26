// @vitest-environment jsdom
// Draw 3D View in the real MainWindow: each way in (Structure menu, command registry, right-click, the button of the real
// panel window), both ways of showing, the Undo chain, a held turn, a turn that can't be stored, a model that is opening or
// settling a pull, a molecule turned in the page and one tilted before, two tabs, the page-size question, a document that
// changes while the readers load, readers that can't load, and a refusal.
import { invoke } from "@tauri-apps/api/core";
import { createEmptyDocument, readModel3d, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject } from "@chemdraft/chem-core";
import { isTilted } from "@chemdraft/document-workflow-core";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { selectDocumentObject, tiltNativeMoleculeProjectedPlane } from "../../documentWorkflow";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import { pluginPanelWindowLabel } from "../../plugins/panelBridge";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { installDomRdkitLoader } from "../../testSupport/rdkitIdentity";
import { commitUserEditForTests } from "../../testing/userEditCommit";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import {
  DRAW_MODEL3D_VIEW_CHANGED, DRAW_MODEL3D_VIEW_LABEL, DRAW_MODEL3D_VIEW_LOADING, DRAW_MODEL3D_VIEW_NO_ENGINE,
  DRAW_MODEL3D_VIEW_SELECT, DRAW_MODEL3D_VIEW_SETTLING, DRAW_MODEL3D_VIEW_STILL_LOADING, model3dDrawViewReason
} from "./drawModel3dView";
import { WORKSHOP3D_PANEL_IDENTITY } from "./panelBridge";
import { Workshop3dPanelWindow } from "./Workshop3dPanelWindow";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  models: [] as LiveModel3d[],
  /** Holds MainWindow's RDKit load until it settles; a rejection is a reader that can't be loaded. */
  rdkitGate: undefined as Promise<void> | undefined,
  rdkitLoads: 0,
  /** The page-size question, held open until answered. */
  pageQuestion: undefined as Promise<string> | undefined,
  /** The panel is then its own native window. */
  desktop: false,
  /** Why no record can be written to the document, while set. */
  writeFails: undefined as string | undefined,
  /** Asks the document window the quit question, as the native side does. */
  quit: undefined as undefined | ((id: number) => void | Promise<void>)
}));

vi.mock("@chemdraft/chem-core", async original => {
  const actual = await original<typeof import("@chemdraft/chem-core")>();
  return {
    ...actual,
    attachModel3d: (...args: Parameters<typeof actual.attachModel3d>) => {
      if (host.writeFails) throw new Error(host.writeFails);
      return actual.attachModel3d(...args);
    }
  };
});
vi.mock("../../dialogs/dialogTransport", async original => ({
  ...await original<typeof import("../../dialogs/dialogTransport")>(),
  nativeDialogTransport: {
    subscribe: async () => () => undefined,
    open: async () => ({ hostId: "host", windowLabel: "dialog" }),
    publish: async () => undefined,
    close: async () => undefined
  }
}));
vi.mock("../../plugins/pluginPanelInputFocus", () => ({
  installPluginPanelInputFocus: () => () => undefined, listenPanelDeactivation: () => () => undefined
}));
vi.mock("../../plugins/pluginPanelPointerFeed", () => ({ installPluginPanelPointerFeed: () => () => undefined }));

vi.mock("../../nativePrompt", async original => {
  const actual = await original<typeof import("../../nativePrompt")>();
  return {
    ...actual,
    nativePrompt: (...args: Parameters<typeof actual.nativePrompt>) => host.pageQuestion ?? actual.nativePrompt(...args)
  };
});

vi.mock("../../plugins/rdkitAppLoader", async original => {
  const actual = await original<typeof import("../../plugins/rdkitAppLoader")>();
  return {
    ...actual,
    loadRdkitWithAppLoader: async <T,>(load: () => Promise<T>): Promise<T> => {
      host.rdkitLoads += 1;
      await host.rdkitGate;
      return actual.loadRdkitWithAppLoader(load);
    }
  };
});
vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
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
  listenForQuitFlushRequest: async () => () => undefined,
  listenForQuitPromptRequest: async (listener: (id: number) => void | Promise<void>) => {
    host.quit = listener;
    return () => { if (host.quit === listener) host.quit = undefined; };
  },
  listenForQuitSettings: async () => () => undefined,
  setQuitPromptEnabled: async () => undefined,
  loadAskToSaveBeforeQuit: () => true,
  prepareQuitPrompt: async () => true,
  resumeQuitAfterPrompt: async () => true,
  reportQuitPromptShowing: async () => true,
  cancelQuit: async () => "cancelled",
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => {},
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {}
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn()
}));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
type Stored = { model: Model3dReadonly<Model3dRecordV1> };

beforeAll(async () => {
  installDomRdkitLoader();
  installDomRdkitLoader(setRdkitModuleLoader);
  await ensureRdkit();
}, 120_000);
afterAll(() => resetRdkitForTesting());

/** Ethanol, stereo-free, so the fake engine's shape (no real geometry) can't make a stereo refusal. */
function ethanol(id = "m", x = 100, rotation = 0): MoleculeObject {
  return {
    id, type: "molecule", x, y: 100, width: 52, height: 26, rotation, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: [
      { id: "a", element: "C", x, y: 100, formalCharge: 0 },
      { id: "b", element: "C", x: x + 26, y: 85, formalCharge: 0 },
      { id: "c", element: "O", x: x + 52, y: 100, formalCharge: 0 }
    ],
    bonds: [
      { id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" },
      { id: "bc", fromAtomId: "b", toAtomId: "c", order: "single" }
    ],
    superatoms: [], rGroups: []
  };
}

/** Penta-2,3-diene with a wedge at its axis: a specified allene axis, which a flat drawing can't hold. */
function wedgedAllene(id = "m"): MoleculeObject {
  const atoms = [[100, 113], [122, 100], [148, 100], [174, 100], [196, 87]].map(([x, y], index) =>
    ({ id: `a${index}`, element: "C", x: x!, y: y!, formalCharge: 0 }));
  return {
    id, type: "molecule", x: 100, y: 87, width: 96, height: 26, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "", atoms,
    bonds: [
      { id: "b0", fromAtomId: "a1", toAtomId: "a0", order: "single", display: { bondStyle: "wedge" } },
      { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "double" },
      { id: "b2", fromAtomId: "a2", toAtomId: "a3", order: "double" },
      { id: "b3", fromAtomId: "a3", toAtomId: "a4", order: "single" }
    ],
    superatoms: [], rGroups: []
  };
}

function drawing(objects: MoleculeObject[] = [ethanol()], selected = ["m"]): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Draw 3D View test", now: "2026-12-26T08:00:00.000Z", pageId: "p" });
  return selectionOf({ ...empty, pages: [{ ...empty.pages[0]!, objects }] }, selected);
}

function selectionOf(document: ChemDraftDocument, objectIds: string[]): ChemDraftDocument {
  return { ...document, selection: { pageId: "p", objectIds } };
}

function rectFor(document: ChemDraftDocument): DOMRect {
  const { width, height } = document.pages[0]!;
  return { x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) };
}

/** What the molecule is, apart from where it is drawn: elements, charges and bonds by id. */
function identity(molecule: MoleculeObject) {
  return {
    atoms: molecule.atoms.map(atom => [atom.id, atom.element, atom.formalCharge]),
    bonds: molecule.bonds.map(bond => [bond.id, bond.fromAtomId, bond.toAtomId, bond.order])
  };
}

describe("Draw 3D View in MainWindow", () => {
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
    host.sessions.length = host.times.length = host.models.length = 0;
    host.rdkitGate = undefined;
    host.pageQuestion = undefined;
    host.desktop = false;
    host.writeFails = undefined;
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
    vi.restoreAllMocks();
    if (actEnvironment.had) (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = actEnvironment.value;
    else delete (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  });

  const page = () => container.querySelector<HTMLElement>(".page")!;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const object = (id = "m") => snapshot().pages[0]!.objects.find(candidate => candidate.id === id) as MoleculeObject;
  const record = (id = "m") => readModel3d(object(id));
  const stored = (id = "m") => (record(id) as Stored).model;
  const liveLayer = (id = "m") => container.querySelector(`[data-workshop3d-live="${id}"]`);
  /** The Structure menu (native menus arrive as this event). */
  const menuCommand = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  /** The command registry, as a command palette or an agent reaches it. */
  const registryCommand = (commandId: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(commandId); });
  const menuItem = (label: string) => [...container.querySelectorAll("button")].find(button => button.textContent === label);
  const rightClick = async (id = "m") => {
    const target = container.querySelector(`[data-object-id='${id}']`) ?? page();
    await act(async () => target.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: 120, clientY: 100, button: 2
    })));
  };
  const contextDraw = async (id = "m") => {
    await rightClick(id);
    const item = menuItem(DRAW_MODEL3D_VIEW_LABEL);
    if (!item) throw new Error("no Draw 3D View in the context menu");
    await act(async () => item.click());
  };
  const frames = async (count = 3, step = 1_000) => {
    for (let frame = 0; frame < count; frame += 1) {
      await act(async () => {
        host.times.forEach(time => time.frame(step));
        await settle();
      });
    }
  };

  async function mount(initial = drawing(), strict = false) {
    const main = createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    });
    await act(async () => root.render(strict ? createElement(StrictMode, null, main) : main));
    page().getBoundingClientRect = () => rectFor(initial);
    await act(async () => { await Promise.resolve(); });
  }

  /** 3D Workshop asked for: the model is opening, and Avogadro has not finished it. */
  async function startWorkshop() {
    await menuCommand("structure.openInteractive3d");
    await act(async () => { await settle(); });
  }

  async function finishOpening() {
    await act(async () => {
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      host.sessions.forEach(session => session.converge());
      host.times.forEach(time => time.frame());
      await settle();
    });
  }

  async function openWorkshop(id = "m") {
    await startWorkshop();
    await finishOpening();
    await vi.waitFor(() => expect(record(id).status).toBe("current"));
  }

  /** An atom pulled and let go: the engine has not settled it yet. */
  async function pullAtom(): Promise<FakeSession> {
    const model = host.models.at(-1)!;
    const box = model.box()!;
    let grab: { x: number; y: number } | undefined;
    for (let x = box.x; x <= box.x + box.width && !grab; x += 1) {
      for (let y = box.y; y <= box.y + box.height && !grab; y += 1) {
        if (model.hitTest({ pointerId: 9, x, y, pointerType: "mouse" }) === "atom") grab = { x, y };
      }
    }
    if (!grab) throw new Error("no atom to grab");
    const pointer = (type: string, point: { x: number; y: number }) => {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: point.x, clientY: point.y
      });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      page().dispatchEvent(event);
    };
    const session = host.sessions.at(-1)!;
    await act(async () => pointer("pointerdown", grab!));
    await act(async () => {
      pointer("pointermove", { x: grab!.x + 20, y: grab!.y + 10 });
      host.times.forEach(time => time.frame());
      session.frame(0.3);
      host.times.forEach(time => time.frame());
    });
    await act(async () => pointer("pointerup", { x: grab!.x + 20, y: grab!.y + 10 }));
    expect(session.busy()).toBe(true);
    return session;
  }

  const engineAnswers = (session: FakeSession) => act(async () => {
    session.answer("kept");
    host.times.forEach(time => time.frame());
    await settle();
  });

  /** Draw 3D View while the model moves: greyed with the sentence in the open menu, and nothing is written from anywhere. */
  async function expectStillSettling() {
    const before = snapshot();
    await rightClick();
    expect(menuItem(DRAW_MODEL3D_VIEW_LABEL)?.disabled).toBe(true);
    expect(menuItem(DRAW_MODEL3D_VIEW_LABEL)?.title).toBe(DRAW_MODEL3D_VIEW_SETTLING);
    for (const command of [registryCommand, menuCommand]) {
      await command("structure.model3d.drawView");
      expect(status()).toBe(`Command failed: ${DRAW_MODEL3D_VIEW_SETTLING}`);
    }
    expect(snapshot().pages).toEqual(before.pages);
  }

  async function showBoth() {
    await rightClick();
    await act(async () => menuItem("Both")!.click());
    await frames(2);
    await vi.waitFor(() => expect(stored().show).toBe("both"));
  }

  /** Draw 3D View has run to its end: the readers loaded, the drawing written or refused. */
  async function drawn(previous: MoleculeObject) {
    await vi.waitFor(() => expect(object()).not.toBe(previous), { timeout: 60_000 });
  }

  function expectNewDrawingOf(before: MoleculeObject, view: Model3dRecordV1["view"]["rotation"]) {
    const after = object();
    expect(identity(after)).toEqual(identity(before));
    expect(after.atoms.map(atom => [atom.x, atom.y])).not.toEqual(before.atoms.map(atom => [atom.x, atom.y]));
    expect(record().status).toBe("current");
    expect(stored().show).toBe("2d");
    // The shape stays stored, at the angle it was drawn from.
    expect(stored().view.rotation).toEqual(view);
  }

  it("says plainly when the chemistry readers can't load, and changes nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    host.rdkitGate = Promise.reject(new Error("WebAssembly is switched off"));
    host.rdkitGate.catch(() => undefined);
    await mount();
    await openWorkshop();
    const before = snapshot();
    await menuCommand("structure.model3d.drawView");
    await vi.waitFor(() => expect(status()).toBe(DRAW_MODEL3D_VIEW_NO_ENGINE));
    expect(snapshot()).toBe(before);
    expect(stored().show).toBe("3d");
  });

  it("starts nothing on a second press while the readers load, and writes nothing over a document that changed", async () => {
    let open!: () => void;
    host.rdkitGate = new Promise<void>(resolve => { open = resolve; });
    const loads = host.rdkitLoads;
    await mount();
    await openWorkshop();
    await menuCommand("structure.model3d.drawView");
    expect(status()).toBe(DRAW_MODEL3D_VIEW_LOADING);
    await registryCommand("structure.model3d.drawView");
    expect(status()).toBe(DRAW_MODEL3D_VIEW_STILL_LOADING);
    expect(host.rdkitLoads).toBe(loads + 1);

    // The molecule moves while the readers load.
    const moved = { ...object(), x: object().x + 40, atoms: object().atoms.map(atom => ({ ...atom, x: atom.x + 40 })) };
    const edited = { ...snapshot(), pages: [{ ...snapshot().pages[0]!, objects: [moved] }] };
    await act(async () => { commitUserEditForTests(edited, "Move"); });
    const afterEdit = snapshot();
    await act(async () => { open(); await settle(); });
    await vi.waitFor(() => expect(status()).toBe(DRAW_MODEL3D_VIEW_CHANGED), { timeout: 60_000 });
    expect(snapshot()).toBe(afterEdit);
    await registryCommand("edit.undo");
    expect(status()).toContain("Undid Move");
  });

  for (const entry of ["the Structure menu", "the command registry", "the molecule's right-click menu"] as const) {
    for (const shown of ["3d", "both"] as const) {
      it(`draws the view shown as ${shown === "3d" ? "3D" : "Both"} from ${entry}, as one Undo step`, async () => {
        // One run under StrictMode, which runs effects twice and attaches refs twice, as development builds do.
        await mount(drawing(), entry === "the command registry");
        await openWorkshop();
        if (shown === "both") await showBoth();
        const before = object();
        const view = stored().view.rotation;
        if (entry === "the Structure menu") await menuCommand("structure.model3d.drawView");
        else if (entry === "the command registry") await registryCommand("structure.model3d.drawView");
        else await contextDraw();
        await drawn(before);
        expectNewDrawingOf(before, view);
        expect(status()).toContain("Drew the 3D view");
        // The model folds into the new drawing, as "2D" folds it, and the page then draws the drawing.
        const live = host.models.at(-1)!;
        expect(live.state().phase).toBe("closing");
        await frames(4);
        expect(live.state().phase).toBe("2d");
        expect(liveLayer()?.querySelector("[data-live-model3d-outline]") ?? null).toBeNull();

        await registryCommand("edit.undo");
        expect(status()).toContain(`Undid ${DRAW_MODEL3D_VIEW_LABEL}`);
        expect(object().atoms).toEqual(before.atoms);
        expect(stored().show).toBe(shown);
        expect(stored().view.rotation).toEqual(view);
      });
    }
  }

  it("goes draw, undo, redo, 3D again, and shows the same angle in the same place", async () => {
    await mount();
    await openWorkshop();
    const before = object();
    const view = stored().view.rotation;
    const box = host.models.at(-1)!.box()!;
    await menuCommand("structure.model3d.drawView");
    await drawn(before);
    const after = object();
    await frames(4);

    await registryCommand("edit.undo");
    expect(object().atoms).toEqual(before.atoms);
    expect(stored().show).toBe("3d");
    await registryCommand("edit.redo");
    expect(object().atoms).toEqual(after.atoms);
    expect(stored().show).toBe("2d");
    expect(snapshot().pages[0]!.objects).toHaveLength(1);

    await rightClick();
    await act(async () => menuItem("3D")!.click());
    await frames(4);
    await vi.waitFor(() => expect(stored().show).toBe("3d"));
    expect(stored().view.rotation).toEqual(view);
    const again = host.models.at(-1)!.box()!;
    for (const key of ["x", "y", "width", "height"] as const) expect(again[key]).toBeCloseTo(box[key], 0);
  });

  it("ends a held turn first and draws what it turned to", async () => {
    await mount();
    await openWorkshop();
    const before = object();
    const outline = liveLayer()!.querySelector("[data-live-model3d-outline]")!;
    const at = {
      x: Number(outline.getAttribute("x")) + Number(outline.getAttribute("width")) / 2,
      y: Number(outline.getAttribute("y")) + Number(outline.getAttribute("height")) / 2
    };
    const pointer = (type: string, point: { x: number; y: number }) => {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: point.x, clientY: point.y, altKey: true
      });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      page().dispatchEvent(event);
    };
    const first = stored().view.rotation;
    await act(async () => pointer("pointerdown", at));
    await act(async () => {
      pointer("pointermove", { x: at.x + 30, y: at.y + 15 });
      host.times.forEach(time => time.frame());
    });
    // Still held: the turn isn't stored yet.
    expect(stored().view.rotation).toEqual(first);
    await menuCommand("structure.model3d.drawView");
    await drawn(before);
    expect(stored().view.rotation).not.toEqual(first);
    expect(stored().show).toBe("2d");
    expect(identity(object())).toEqual(identity(before));
    // One step for the turn, one for the drawing.
    await registryCommand("edit.undo");
    expect(stored().show).toBe("3d");
    expect(stored().view.rotation).not.toEqual(first);
    await registryCommand("edit.undo");
    expect(stored().view.rotation).toEqual(first);
  });

  it("does nothing while a pull let go settles, and draws the settled shape once it is at rest", async () => {
    await mount();
    await openWorkshop();
    const before = object();
    const shapeBefore = [...stored().coords3d];
    const session = await pullAtom();
    await expectStillSettling();

    // The open menu takes the item back by itself.
    await rightClick();
    await engineAnswers(session);
    await vi.waitFor(() => expect([...stored().coords3d]).not.toEqual(shapeBefore));
    expect(menuItem(DRAW_MODEL3D_VIEW_LABEL)?.disabled).toBe(false);
    const pulled = [...stored().coords3d];
    await registryCommand("structure.model3d.drawView");
    await vi.waitFor(() => expect(stored().show).toBe("2d"), { timeout: 60_000 });
    expect([...stored().coords3d]).toEqual(pulled);
    expect(identity(object())).toEqual(identity(before));
    // The settled pull is its own step, then the drawing made from it.
    await registryCommand("edit.undo");
    expect(stored().show).toBe("3d");
    expect([...stored().coords3d]).toEqual(pulled);
    await registryCommand("edit.undo");
    expect([...stored().coords3d]).toEqual(shapeBefore);
  });

  it("is enabled again after a pull that Esc put back, where no record says the model came to rest", async () => {
    await mount();
    await openWorkshop();
    const before = object();
    const session = await pullAtom();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await expectStillSettling();
    await engineAnswers(session);
    expect(object()).toBe(before);
    await registryCommand("structure.model3d.drawView");
    await drawn(before);
    expect(stored().show).toBe("2d");
  });

  it("says the shape is still settling while a first model opens, and on the way from 2D to 3D", async () => {
    await mount();
    await startWorkshop();
    expect(record().status).toBe("none");
    await expectStillSettling();
    await finishOpening();
    await vi.waitFor(() => expect(record().status).toBe("current"));
    await rightClick();
    expect(menuItem(DRAW_MODEL3D_VIEW_LABEL)?.disabled).toBe(false);

    await act(async () => menuItem("2D")!.click());
    await frames(4);
    await vi.waitFor(() => expect(stored().show).toBe("2d"));
    await rightClick();
    await act(async () => menuItem("3D")!.click());
    await act(async () => { await settle(); });
    await expectStillSettling();
    await frames(4);
    await vi.waitFor(() => expect(stored().show).toBe("3d"));
    const before = object();
    await registryCommand("structure.model3d.drawView");
    await drawn(before);
    expect(stored().show).toBe("2d");
  });

  it("keeps the first press's fold when a second comes while the page-size question is open", async () => {
    let answer!: (choice: string) => void;
    // Hanging off the page's right edge, so that the new drawing asks about the page size.
    const width = createEmptyDocument({ title: "w", now: "2026-12-26T08:00:00.000Z", pageId: "p" }).pages[0]!.width;
    await mount(drawing([ethanol("m", width - 30)]));
    await openWorkshop();
    const before = object();
    host.pageQuestion = new Promise<string>(resolve => { answer = resolve; });
    await menuCommand("structure.model3d.drawView");
    await act(async () => { await settle(); });
    expect(object()).toBe(before);
    await menuCommand("structure.model3d.drawView");
    await act(async () => { await settle(); });
    expect(status()).toBe("Finish the page size question before editing.");
    await act(async () => { answer("enlarge"); await settle(); });
    await drawn(before);
    expect(stored().show).toBe("2d");
    expect(status()).toContain("Drew the 3D view");
    expect(host.models.at(-1)!.state().phase).toBe("closing");
  });

  it("undoes to the drawing and model as they were after the selection has changed", async () => {
    await mount(drawing([ethanol(), ethanol("n", 300)]));
    await openWorkshop();
    const before = object();
    await menuCommand("structure.model3d.drawView");
    await drawn(before);
    await frames(4);
    await registryCommand("edit.selectAll");
    expect(snapshot().selection.objectIds).toEqual(["m", "n"]);
    await registryCommand("edit.undo");
    expect(status()).toContain(`Undid ${DRAW_MODEL3D_VIEW_LABEL}`);
    expect(object().atoms).toEqual(before.atoms);
    expect(stored().show).toBe("3d");
    await registryCommand("edit.redo");
    expect(stored().show).toBe("2d");
  });

  it("keeps a molecule turned in the page turned, and draws one tilted before", async () => {
    await mount(drawing([ethanol("m", 100, 37)]));
    await openWorkshop();
    let before = object();
    await menuCommand("structure.model3d.drawView");
    await drawn(before);
    expect(identity(object())).toEqual(identity(before));
    expect(object().rotation).toBe(37);
    await registryCommand("edit.undo");
    expect(object().rotation).toBe(37);
    expect(object().atoms).toEqual(before.atoms);

    await act(async () => root.unmount());
    host.models.length = host.times.length = host.sessions.length = 0;
    root = createRoot(container);
    const tilted = tiltNativeMoleculeProjectedPlane(drawing(), "m", { x: 126, y: 95 }, 0.31, 0.63, {
      tiltYRad: -0.27, persistTransform: true
    }).document;
    expect(isTilted(tilted.pages[0]!.objects[0] as MoleculeObject)).toBe(true);
    await mount(selectDocumentObject(tilted, "m"));
    await openWorkshop();
    before = object();
    await menuCommand("structure.model3d.drawView");
    await drawn(before);
    expect(identity(object())).toEqual(identity(before));
    expect(stored().show).toBe("2d");
    await registryCommand("edit.undo");
    expect(object().atoms).toEqual(before.atoms);
    expect(stored().show).toBe("3d");
  });

  it("acts on its own tab only", async () => {
    await mount();
    await openWorkshop();
    const before = object();
    await menuCommand("document.new");
    await menuCommand("structure.model3d.drawView");
    // A disabled command says why through the registry's one path for all of them.
    expect(status()).toBe(`Command failed: ${DRAW_MODEL3D_VIEW_SELECT}`);
    await menuCommand("document.nextTab");
    await vi.waitFor(() => expect(object()).toBeDefined());
    expect(object()).toBe(before);
    await rightClick();
    await act(async () => menuItem("3D")!.click());
    await frames(2);
    await menuCommand("structure.model3d.drawView");
    await drawn(before);
    expect(stored().show).toBe("2d");
    await menuCommand("document.nextTab");
    expect(snapshot().pages[0]!.objects).toHaveLength(0);
  });

  it("says why it can't run while the model shows 2D, and refuses a specified allene axis, changing nothing", async () => {
    await mount();
    await openWorkshop();
    await rightClick();
    await act(async () => menuItem("2D")!.click());
    await frames(4);
    await vi.waitFor(() => expect(stored().show).toBe("2d"));
    await rightClick();
    expect(menuItem(DRAW_MODEL3D_VIEW_LABEL)?.disabled).toBe(true);
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    const unchanged = snapshot();
    await registryCommand("structure.model3d.drawView");
    expect(status()).toBe("Command failed: Show the 3D model (3D or Both) first: Draw 3D View draws the view it shows.");
    expect(snapshot()).toBe(unchanged);

    await act(async () => root.unmount());
    host.models.length = host.times.length = host.sessions.length = 0;
    root = createRoot(container);
    await mount(drawing([wedgedAllene()]));
    await openWorkshop();
    const before = snapshot();
    await menuCommand("structure.model3d.drawView");
    await vi.waitFor(() => expect(status()).toContain("allene axis"), { timeout: 60_000 });
    expect(status()).not.toMatch(/"a\d"|\ba\d\b/);
    expect(snapshot()).toBe(before);
    expect(stored().show).toBe("3d");
  });

  // ── The panel's button, in the real panel window ──────────────────────

  const nativePanel = () => nativeContainer!.querySelector<HTMLElement>("[data-workshop3d-panel='native']")!;
  const button = () => nativePanel().querySelector<HTMLButtonElement>(".workshop3d-draw-view")!;
  const checkedMode = () => nativePanel().querySelector("[role='radio'][aria-checked='true']")?.textContent;
  /** The panel is sent one frame after a change. */
  const published = () => act(async () => { await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined))); });
  const buttonDisabledWith = (reason: string | undefined) => vi.waitFor(async () => {
    await published();
    expect([button().disabled, button().getAttribute("title")]).toEqual([reason !== undefined, reason ?? null]);
  });
  const pressButton = () => act(async () => button().click());
  const pressMode = (mode: string) => act(async () =>
    nativePanel().querySelector<HTMLButtonElement>(`[data-mode='${mode}']`)!.click());
  const outdatedReason = model3dDrawViewReason({ status: "outdated" } as Parameters<typeof model3dDrawViewReason>[0])!;
  const shownAs2dReason = () => model3dDrawViewReason({ status: "current", model: { show: "2d" } } as Parameters<typeof model3dDrawViewReason>[0])!;

  async function mountNativePanel() {
    nativeContainer = document.createElement("div");
    // A native webview has its own document: its clicks never become page gestures.
    for (const type of ["pointerdown", "mousedown", "click", "contextmenu"]) {
      nativeContainer.addEventListener(type, event => event.stopPropagation());
    }
    document.body.append(nativeContainer);
    nativeRoot = createRoot(nativeContainer);
    await act(async () => nativeRoot!.render(createElement(Workshop3dPanelWindow)));
  }

  async function openWithPanel(initial = drawing(), id = "m") {
    host.desktop = true;
    await mount(initial);
    await mountNativePanel();
    await openWorkshop(id);
    await buttonDisabledWith(undefined);
  }

  /** A model open with its panel: the real panel window, or (for the in-page right-click menu) the in-page one. */
  async function openFor(entry: string) {
    if (entry !== "the right-click menu") return openWithPanel();
    await mount();
    await openWorkshop();
  }
  const panelElement = () => container.querySelector<HTMLElement>("[data-workshop3d-panel='browser']") ?? nativePanel();

  /** Alt held on the model and dragged: a turn, not let go. */
  async function holdTurn(): Promise<() => Promise<void>> {
    const outline = liveLayer()!.querySelector("[data-live-model3d-outline]")!;
    const at = {
      x: Number(outline.getAttribute("x")) + Number(outline.getAttribute("width")) / 2,
      y: Number(outline.getAttribute("y")) + Number(outline.getAttribute("height")) / 2
    };
    const pointer = (type: string, point: { x: number; y: number }) => {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: point.x, clientY: point.y, altKey: true
      });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      page().dispatchEvent(event);
    };
    await act(async () => pointer("pointerdown", at));
    await act(async () => {
      pointer("pointermove", { x: at.x + 30, y: at.y + 15 });
      host.times.forEach(time => time.frame());
    });
    return () => act(async () => pointer("pointerup", { x: at.x + 30, y: at.y + 15 }));
  }

  for (const shown of ["3d", "both"] as const) {
    it(`draws the view shown as ${shown === "3d" ? "3D" : "Both"} from the panel's button, shows 2D, and one Undo brings all back`, async () => {
      await openWithPanel();
      if (shown === "both") {
        await pressMode("both");
        await frames(2);
        await vi.waitFor(() => expect(stored().show).toBe("both"));
        await buttonDisabledWith(undefined);
      }
      const before = object();
      const view = stored().view.rotation;
      expect(button().textContent).toBe(DRAW_MODEL3D_VIEW_LABEL);
      await pressButton();
      await drawn(before);
      expectNewDrawingOf(before, view);
      expect(status()).toContain("Drew the 3D view");
      await frames(4);
      await buttonDisabledWith(shownAs2dReason());
      expect(checkedMode()).toBe("2D");

      await registryCommand("edit.undo");
      expect(status()).toContain(`Undid ${DRAW_MODEL3D_VIEW_LABEL}`);
      expect(object().atoms).toEqual(before.atoms);
      expect(stored().show).toBe(shown);
      expect(stored().view.rotation).toEqual(view);
      await frames(4);
      await buttonDisabledWith(undefined);
      expect(checkedMode()).toBe(shown === "3d" ? "3D" : "Both");
    });
  }

  it("is disabled with the command's reason while the model settles, in 2D and with an outdated model, and comes back by itself", async () => {
    await openWithPanel();
    const rest = () => nativePanel().querySelector(".workshop3d-fields")!.innerHTML.replace(button().outerHTML, "");
    const enabled = rest();
    const session = await pullAtom();
    await buttonDisabledWith(DRAW_MODEL3D_VIEW_SETTLING);
    // The command says the same words, from wherever it is run.
    await registryCommand("structure.model3d.drawView");
    expect(status()).toBe(`Command failed: ${button().title}`);
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    // Esc put the pull back too; only the engine's answer brings the model to rest.
    await buttonDisabledWith(DRAW_MODEL3D_VIEW_SETTLING);
    await engineAnswers(session);
    await buttonDisabledWith(undefined);
    expect(rest()).toBe(enabled);

    await pressMode("2d");
    await frames(4);
    await vi.waitFor(() => expect(stored().show).toBe("2d"));
    await buttonDisabledWith(shownAs2dReason());
    await pressMode("3d");
    await frames(4);
    await vi.waitFor(() => expect(stored().show).toBe("3d"));
    await buttonDisabledWith(undefined);

    const oxidized = { ...object(), atoms: object().atoms.map(atom => atom.id === "c" ? { ...atom, element: "N" } : atom) };
    const edited = { ...snapshot(), pages: [{ ...snapshot().pages[0]!, objects: [oxidized] }] };
    await act(async () => { commitUserEditForTests(edited, "Change element"); });
    await vi.waitFor(() => expect(record().status).toBe("outdated"));
    await buttonDisabledWith(outdatedReason);
    expect(nativePanel().textContent).toContain("Make a new 3D model");
    await registryCommand("edit.undo");
    await frames(4);
    await buttonDisabledWith(undefined);
  });

  for (const changed of ["selection", "tab"] as const) {
    it(`draws nothing from a click that arrives after the ${changed} has changed`, async () => {
      await openWithPanel(drawing([ethanol(), ethanol("n", 300)], ["n"]), "n");
      // "n" has a current model on show; "m" gets one too, so a click taken late would have something to draw.
      await act(async () => { commitUserEditForTests(selectionOf(snapshot(), ["m"]), "Select m"); });
      await buttonDisabledWith(model3dDrawViewReason({ status: "none" }));
      await pressMode("3d");
      await act(async () => { await settle(); });
      await finishOpening();
      await frames(4);
      await vi.waitFor(() => expect(record("m").status, status()).toBe("current"));
      await buttonDisabledWith(undefined);
      const originalDispatch = window.dispatchEvent.bind(window);
      const queued: Event[] = [];
      const forwarding = vi.spyOn(window, "dispatchEvent").mockImplementation(event => {
        if (event.type === "chemdraft://workshop3d-panel-action") { queued.push(event); return true; }
        return originalDispatch(event);
      });
      try {
        await pressButton();
        expect(queued.length).toBeGreaterThan(0);
        const first = object("m");
        if (changed === "selection") {
          await openWorkshopOn("n");
        } else {
          await menuCommand("document.new");
          const copy = { ...snapshot(), pages: [{ ...snapshot().pages[0]!, id: snapshot().pages[0]!.id, objects: [first] }] };
          await act(async () => {
            commitUserEditForTests({ ...copy, selection: { pageId: copy.pages[0]!.id, objectIds: ["m"] } }, "Insert the same");
          });
          await act(async () => { await settle(); });
          await frames(4);
        }
        await buttonDisabledWith(undefined);
        const before = snapshot();
        await act(async () => { queued.forEach(event => { originalDispatch(event); }); await settle(); });
        await published();
        expect(snapshot().pages).toEqual(before.pages);
        expect(status()).not.toContain("Drew");
        expect(status()).not.toBe(DRAW_MODEL3D_VIEW_LOADING);
      } finally {
        forwarding.mockRestore();
      }
    });
  }

  async function openWorkshopOn(id: string) {
    await act(async () => { commitUserEditForTests(selectionOf(snapshot(), [id]), `Select ${id}`); });
    await act(async () => { await settle(); });
    await frames(4);
    await vi.waitFor(() => expect(liveLayer(id)).not.toBeNull());
  }

  const UNSTORABLE = {
    "the document refuses it": {
      fail: () => { host.writeFails = "the page is locked"; },
      message: "Turn 3D model was not kept: the page is locked."
    },
    "no record can be made of it": {
      fail: () => {
        vi.spyOn(LiveModel3d.prototype as unknown as { recordOf(): unknown }, "recordOf")
          .mockImplementation(() => { throw new Error("a position is out of range"); });
      },
      message: "The 3D model could not be stored: a position is out of range."
    }
  };

  for (const [why, { fail, message }] of Object.entries(UNSTORABLE)) {
    for (const entry of ["the panel's button", "the Structure menu", "the right-click menu"] as const) {
      it(`draws nothing from ${entry} when a held turn can't be stored because ${why}`, async () => {
        await openFor(entry);
        const before = object();
        const letGo = await holdTurn();
        fail();
        if (entry === "the panel's button") await pressButton();
        else if (entry === "the Structure menu") await menuCommand("structure.model3d.drawView");
        else await contextDraw();
        await act(async () => { await settle(); });
        await letGo();
        await published();
        expect(status()).toBe(message);
        expect(object()).toBe(before);
        expect(panelElement().textContent).toContain(message);
      });
    }
  }

  it("puts a turn whose record can't be made back on the screen, so that the button draws only what is shown", async () => {
    await openWithPanel();
    const before = object();
    const first = stored().view.rotation;
    const shown = () => host.models.at(-1)!.standInRecord()!.view.rotation;
    // While held, a record would hold where the turn started; only its release would store the turn.
    const letGo = await holdTurn();
    const recordOf = vi.spyOn(LiveModel3d.prototype as unknown as { recordOf(): unknown }, "recordOf")
      .mockImplementation(() => { throw new Error("a position is out of range"); });
    await letGo();
    recordOf.mockRestore();
    await frames(2);
    expect(status()).toBe(UNSTORABLE["no record can be made of it"].message);
    expect(object()).toBe(before);
    // Back where the record says: the screen and the document agree again.
    expect(shown()).toEqual(first);
    await pressButton();
    await pressButton();
    await drawn(before);
    expectNewDrawingOf(before, first);
    await frames(4);
    await registryCommand("edit.undo");
    expect(status()).toContain(`Undid ${DRAW_MODEL3D_VIEW_LABEL}`);
    expect(object().atoms).toEqual(before.atoms);
    expect(stored().show).toBe("3d");
    expect(stored().view.rotation).toEqual(first);
  });

  for (const changed of ["selection", "tab"] as const) {
    it(`draws nothing from a click that arrives between a commit that changes the ${changed} and its render`, async () => {
      await openWithPanel(drawing([ethanol(), ethanol("n", 300)], ["n"]), "n");
      // "m" gets a model on show too, so a click taken for the wrong molecule would have something to draw.
      await act(async () => { commitUserEditForTests(selectionOf(snapshot(), ["m"]), "Select m"); });
      await buttonDisabledWith(model3dDrawViewReason({ status: "none" }));
      await pressMode("3d");
      await act(async () => { await settle(); });
      await finishOpening();
      await frames(4);
      await vi.waitFor(() => expect(record("m").status, status()).toBe("current"));
      await openWorkshopOn("n");
      await buttonDisabledWith(undefined);
      const n = object("n");
      const originalDispatch = window.dispatchEvent.bind(window);
      const queued: Event[] = [];
      const forwarding = vi.spyOn(window, "dispatchEvent").mockImplementation(event => {
        if (event.type === "chemdraft://workshop3d-panel-action") { queued.push(event); return true; }
        return originalDispatch(event);
      });
      try {
        await pressButton();
        expect(queued.length).toBeGreaterThan(0);
        let committed: ChemDraftDocument["pages"] | undefined;
        await act(async () => {
          if (changed === "selection") {
            expect(commitUserEditForTests(selectionOf(snapshot(), ["m"]), "Select m")).toBe(true);
          } else {
            // The File menu's New, without waiting for the window to render the new tab.
            window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "document.new" } }));
            for (let tries = 0; tries < 50 && snapshot().pages[0]!.objects.length > 0; tries += 1) await Promise.resolve();
            expect(snapshot().pages[0]!.objects).toEqual([]);
            const page = snapshot().pages[0]!;
            expect(commitUserEditForTests({
              ...snapshot(), pages: [{ ...page, objects: [n] }], selection: { pageId: page.id, objectIds: ["n"] }
            }, "Insert the same")).toBe(true);
          }
          committed = snapshot().pages;
          // Not rendered yet: the panel still shows "n" in the first tab, so the click passes its own check.
          queued.forEach(event => { originalDispatch(event); });
          await settle();
        });
        await frames(2);
        expect(snapshot().pages).toEqual(committed);
        expect(status()).not.toContain("Drew");
        expect(status()).not.toBe(DRAW_MODEL3D_VIEW_LOADING);
      } finally {
        forwarding.mockRestore();
      }
    });
  }

  it("stores a turn held while the page-size question is answered, and says the document changed instead of drawing", async () => {
    let answer!: (choice: string) => void;
    const width = createEmptyDocument({ title: "w", now: "2026-12-26T08:00:00.000Z", pageId: "p" }).pages[0]!.width;
    await mount(drawing([ethanol("m", width - 30)]));
    await openWorkshop();
    const before = object();
    const first = stored().view.rotation;
    host.pageQuestion = new Promise<string>(resolve => { answer = resolve; });
    await menuCommand("structure.model3d.drawView");
    await act(async () => { await settle(); });
    const letGo = await holdTurn();
    await act(async () => { answer("enlarge"); await settle(); });
    await vi.waitFor(() => expect(status()).toBe(DRAW_MODEL3D_VIEW_CHANGED));
    await letGo();
    // The turn is kept, as its own step, and nothing was drawn from the view before it.
    expect(stored().show).toBe("3d");
    expect(stored().view.rotation).not.toEqual(first);
    expect(object().atoms).toEqual(before.atoms);
    await registryCommand("edit.undo");
    expect(status()).toContain("Undid Turn 3D model");
    expect(stored().view.rotation).toEqual(first);
  });

  it("keeps the message of a page-size question that got no answer, and leaves a held turn to its release", async () => {
    let fail!: (error: Error) => void;
    const width = createEmptyDocument({ title: "w", now: "2026-12-26T08:00:00.000Z", pageId: "p" }).pages[0]!.width;
    await mount(drawing([ethanol("m", width - 30)]));
    await openWorkshop();
    const before = object();
    const first = stored().view.rotation;
    host.pageQuestion = new Promise<string>((_, reject) => { fail = reject; });
    await menuCommand("structure.model3d.drawView");
    await act(async () => { await settle(); });
    const letGo = await holdTurn();
    await act(async () => { fail(new Error("the question could not be shown")); await settle(); });
    await vi.waitFor(() => expect(status()).toContain("the question could not be shown"));
    // Nothing was stored for a question that got no answer: the turn is still held.
    expect(stored().view.rotation).toEqual(first);
    expect(object().atoms).toEqual(before.atoms);
    await letGo();
    expect(stored().view.rotation).not.toEqual(first);
    expect(object().atoms).toEqual(before.atoms);
    await registryCommand("edit.undo");
    expect(status()).toContain("Undid Turn 3D model");
    expect(stored().view.rotation).toEqual(first);
  });

  it("draws nothing from the panel's button while the quit question is open, as from the menu", async () => {
    await openWithPanel();
    await vi.waitFor(() => expect(host.quit).toBeTypeOf("function"));
    await act(async () => { await host.quit?.(1); });
    expect(container.querySelector("[aria-modal='true']")).not.toBeNull();
    await published();
    expect(button().disabled).toBe(false);
    const before = snapshot();
    const loads = host.rdkitLoads;
    await pressButton();
    await act(async () => { await settle(); });
    await frames(2);
    expect(snapshot().pages).toEqual(before.pages);
    expect(host.rdkitLoads).toBe(loads);
    expect(status()).not.toContain("Drew");
    expect(status()).not.toBe(DRAW_MODEL3D_VIEW_LOADING);
  });

  it("writes nothing when the model moves while the page-size question is open", async () => {
    let answer!: (choice: string) => void;
    const width = createEmptyDocument({ title: "w", now: "2026-12-26T08:00:00.000Z", pageId: "p" }).pages[0]!.width;
    await mount(drawing([ethanol("m", width - 30)]));
    await openWorkshop();
    const before = object();
    host.pageQuestion = new Promise<string>(resolve => { answer = resolve; });
    await menuCommand("structure.model3d.drawView");
    await act(async () => { await settle(); });
    const session = await pullAtom();
    await act(async () => { answer("enlarge"); await settle(); });
    await vi.waitFor(() => expect(status()).toBe(DRAW_MODEL3D_VIEW_SETTLING));
    expect(object()).toBe(before);
    expect(stored().show).toBe("3d");
    await engineAnswers(session);
    expect(stored().show).toBe("3d");
    expect(object().atoms).toEqual(before.atoms);
  });
});

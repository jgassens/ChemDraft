// @vitest-environment jsdom
// What the main window's status line says about the 3D Workshop: that a shape is being made and settles (and nothing
// once it is done, refused or given up, never over a newer message), no Spin 3D help once the Workshop took over, and
// how to bring back a drawing that lies past the page's edge when 2D or Both is chosen, and no words about a shape in
// a tab where none is made.
import { invoke } from "@tauri-apps/api/core";
import {
  createEmptyDocument, readModel3d, serializeDocument, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { attachSpin3dModelFromConformer, createPhase4Document } from "../../documentWorkflow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { LIVE_OPEN_MS, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, fakeShape, manualTime, settle } from "../../model3d/liveModelTestKit";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import { MAKING_SHAPE_STATUS, PAST_PAGE_STATUS, SETTLING_SHAPE_STATUS } from "./useWorkshop3d";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  /** Holds the first shape back until it is let go. */
  shapeWait: undefined as Promise<void> | undefined,
  /** The engine refuses the first shape with this reason. */
  refuse: undefined as string | undefined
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
        const refuse = host.refuse;
        super({
          ...options, clock: time.clock, scheduleFrame: time.schedule,
          firstShape: async request => refuse ? { status: "unavailable", reason: refuse } : shape(request),
          openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
        });
      }
    }
  };
});
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => false,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => undefined,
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
const EMPTY = createEmptyDocument({ title: "Workshop test", now: "2026-12-25T08:00:00.000Z", pageId: "p" });
const PAGE = { width: EMPTY.pages[0]!.width, height: EMPTY.pages[0]!.height };

function molecule(id = "m", x = 100, y = 100): MoleculeObject {
  return {
    id, type: "molecule", x, y, width: 52, height: 26, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: [
      { id: "a", element: "C", x, y, formalCharge: 0 },
      { id: "b", element: "C", x: x + 26, y, formalCharge: 0 },
      { id: "c", element: "O", x: x + 52, y, formalCharge: 0 }
    ],
    bonds: [
      { id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" },
      { id: "bc", fromAtomId: "b", toAtomId: "c", order: "single" }
    ],
    superatoms: [], rGroups: []
  };
}

function drawing(objects = [molecule()], selected = ["m"]): ChemDraftDocument {
  return { ...EMPTY, pages: [{ ...EMPTY.pages[0]!, objects }], selection: { pageId: "p", objectIds: selected } };
}

describe("3D Workshop on the main window's status line", () => {
  let container: HTMLDivElement;
  let root: Root;
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = 0;
    host.shapeWait = host.refuse = undefined;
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
  const object = (id = "m") => snapshot().pages[0]!.objects.find(candidate => candidate.id === id) as MoleculeObject;
  const record = (id = "m") => readModel3d(object(id));
  const model = (id = "m") => (record(id) as { model: Model3dReadonly<Model3dRecordV1> }).model;
  const liveLayer = (id = "m") => container.querySelector(`[data-workshop3d-live="${id}"]`);
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const frames = () => act(async () => {
    host.times.forEach(time => time.frame(0));
    host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
  });
  const converge = () => act(async () => {
    host.sessions.forEach(session => session.converge());
    host.times.forEach(time => time.frame());
    await settle();
  });

  async function mount(initial = drawing()) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    page().getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, width: PAGE.width, height: PAGE.height, right: PAGE.width, bottom: PAGE.height, toJSON: () => ({})
    });
    await act(async () => { await Promise.resolve(); });
  }

  async function finishOpening() {
    await act(async () => { await settle(); });
    await frames();
    await converge();
    await vi.waitFor(() => expect(record().status).toBe("current"));
  }

  /** Holds the next first shape back: the returned call lets it go. */
  function holdShape(): () => Promise<void> {
    let release!: () => void;
    host.shapeWait = new Promise(resolve => { release = resolve; });
    return async () => {
      release();
      await act(async () => { await settle(); });
    };
  }

  describe("while a new shape is made", () => {
    it("says it is made, then that it settles, and nothing once the model is ready", async () => {
      await mount();
      const release = holdShape();
      await command("structure.openInteractive3d");
      expect(status()).toBe(MAKING_SHAPE_STATUS);
      await release();
      await frames();
      expect(status()).toBe(SETTLING_SHAPE_STATUS);
      await converge();
      await vi.waitFor(() => expect(record().status).toBe("current"));
      expect(status()).not.toContain(MAKING_SHAPE_STATUS);
      expect(status()).not.toContain(SETTLING_SHAPE_STATUS);
    });

    it("takes its words off when the shape is refused, and the refusal is what shows", async () => {
      host.refuse = "the engine is busy";
      await mount();
      await command("structure.openInteractive3d");
      await act(async () => { await settle(); });
      expect(status()).toBe("No 3D model: the engine is busy.");
      expect(record().status).toBe("none");
    });

    it("takes its words off when the making is given up", async () => {
      await mount();
      holdShape();
      await command("structure.openInteractive3d");
      expect(status()).toBe(MAKING_SHAPE_STATUS);
      await act(async () => window.__CHEMDRAFT_AGENT__!.click({ page: { x: 10, y: 10 } }));
      expect(liveLayer()).toBeNull();
      expect(status()).not.toContain(MAKING_SHAPE_STATUS);
      expect(status()).not.toContain(SETTLING_SHAPE_STATUS);
    });

    it("never replaces a newer message from something else", async () => {
      await mount();
      const release = holdShape();
      await command("structure.openInteractive3d");
      expect(status()).toBe(MAKING_SHAPE_STATUS);
      await command("edit.redo");
      expect(status()).toBe("Nothing to redo");
      await release();
      await frames();
      expect(status()).toBe("Nothing to redo");
      await converge();
      await vi.waitFor(() => expect(record().status).toBe("current"));
      expect(status()).toBe("Nothing to redo");
    });

    it("says nothing for a stored model that only opens", async () => {
      await mount();
      await command("structure.openInteractive3d");
      await finishOpening();
      await act(async () => window.__CHEMDRAFT_AGENT__!.click({ page: { x: 10, y: 10 } }));
      expect(liveLayer()).toBeNull();
      await command("edit.selectAll");
      const said = status();
      await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
      await frames();
      await act(async () => { await settle(); });
      expect(status()).toBe(said);
      expect(said).not.toContain(MAKING_SHAPE_STATUS);
    });
  });

  describe("a tab left while a shape is made", () => {
    const quiet = () => {
      expect(status()).not.toContain(MAKING_SHAPE_STATUS);
      expect(status()).not.toContain(SETTLING_SHAPE_STATUS);
    };
    /** A document file dropped on the page: it opens in a tab of its own, the first one holding a drawing. */
    const dropDocument = async () => {
      const bytes = new TextEncoder().encode(serializeDocument(createPhase4Document("Dropped")));
      const file = { name: "Dropped.chemdraft", size: bytes.length, arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer };
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { files: [file], types: ["Files"] } });
      await act(async () => { container.querySelector(".canvas-region")!.dispatchEvent(event); });
      await act(async () => { await settle(); });
    };
    const tabCount = () => container.querySelectorAll("[data-document-tab-id]").length;

    it.each([
      ["a new tab", "making", () => command("document.new")],
      ["a new tab", "settling", () => command("document.new")],
      ["a file opened into a new tab", "making", dropDocument]
    ] as const)("leaves neither tab saying it, through %s, while the shape is %s", async (_how, when, leave) => {
      await mount();
      const release = holdShape();
      await command("structure.openInteractive3d");
      expect(status()).toBe(MAKING_SHAPE_STATUS);
      if (when === "settling") {
        await release();
        await frames();
        expect(status()).toBe(SETTLING_SHAPE_STATUS);
      }
      await leave();
      await vi.waitFor(() => expect(tabCount()).toBe(2));
      quiet();
      // The shape held back comes now, for a tab no longer shown.
      if (when === "making") await release();
      await frames();
      await converge();
      quiet();
      await command("document.previousTab");
      await act(async () => { await settle(); });
      quiet();
      await command("document.nextTab");
      quiet();
    });
  });

  describe("after Spin 3D", () => {
    const spun = () => attachSpin3dModelFromConformer(drawing(), "m", {
      coords3d: fakeShape(molecule()), orientation: quatFromAxisAngle([1, 0, 0], 0)
    });
    async function openSpin() {
      await command("structure.spin3d");
      await vi.waitFor(() => expect(container.querySelector("[data-spin3d-overlay]")).not.toBeNull());
      await vi.waitFor(() => expect(status()).toContain("Spin 3D: drag the molecule to rotate"));
    }

    it("no longer explains Spin 3D once the Workshop takes over, and shows the Workshop's own words", async () => {
      await mount(spun());
      await openSpin();
      const release = holdShape();
      await command("structure.openInteractive3d");
      expect(container.querySelector("[data-spin3d-overlay]")).toBeNull();
      expect(status()).toBe(MAKING_SHAPE_STATUS);
      await release();
      await frames();
      await converge();
      await vi.waitFor(() => expect(record().status).toBe("current"));
      expect(status()).not.toContain("Spin 3D");
    });

    it("clears Spin 3D's words for a model that opens without a word", async () => {
      await mount(spun());
      await command("structure.openInteractive3d");
      await finishOpening();
      await openSpin();
      await command("structure.openInteractive3d");
      await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
      expect(status()).not.toContain("Spin 3D");
    });

    it("keeps any other message when the Workshop takes over", async () => {
      await mount(spun());
      await command("structure.openInteractive3d");
      await finishOpening();
      await openSpin();
      // Said while Spin 3D stays open.
      await command("structure.model3d.makeNew");
      expect(status()).toBe("This 3D model is up to date");
      expect(container.querySelector("[data-spin3d-overlay]")).not.toBeNull();
      await command("structure.openInteractive3d");
      await vi.waitFor(() => expect(liveLayer()).not.toBeNull());
      expect(container.querySelector("[data-spin3d-overlay]")).toBeNull();
      expect(status()).toBe("This 3D model is up to date");
    });
  });

  describe("a drawing past the page's edge", () => {
    /** The molecule's 3D model on show alone, its drawing hidden, opened and stored. */
    async function openAt(x: number, y = 100) {
      await mount(drawing([molecule("m", x, y)]));
      await command("structure.openInteractive3d");
      await finishOpening();
      expect(model().show).toBe("3d");
    }
    const frame = () => ({ x: object().x, y: object().y });
    const onPage = () => {
      const { x, y, width, height } = object();
      return x >= 0 && y >= 0 && x + width <= PAGE.width && y + height <= PAGE.height;
    };
    /** On the model's box: the drawing it stands for lies past the page. */
    const rightClickMenu = async (label: string) => {
      const outline = liveLayer()!.querySelector("[data-live-model3d-outline]")!;
      const at = (name: string, size: string) => Number(outline.getAttribute(name)) + Number(outline.getAttribute(size)) / 2;
      await act(async () => liveLayer()!.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: at("x", "width"), clientY: at("y", "height"), button: 2
      })));
      const item = [...container.querySelectorAll("button")].find(button => button.textContent === label);
      if (!item) throw new Error(`no ${label} in the menu`);
      await act(async () => item.click());
    };
    const panelMode = async (mode: "2d" | "both") => {
      const button = container.querySelector<HTMLButtonElement>(`[data-workshop3d-panel='browser'] [data-mode='${mode}']`)!;
      await act(async () => button.click());
    };

    it.each([
      ["wholly", PAGE.width + 60, 100],
      ["partly", PAGE.width - 20, 100],
      ["below, partly", 200, PAGE.height - 10]
    ] as const)("says how to bring back a drawing %s past it when 2D is chosen, and changes nothing else", async (_how, x, y) => {
      await openAt(x, y);
      expect(onPage()).toBe(false);
      const before = frame();
      await command("structure.model3d.show2d");
      expect(status()).toBe(PAST_PAGE_STATUS);
      await frames();
      await act(async () => { await settle(); });
      expect(model().show).toBe("2d");
      expect(frame()).toEqual(before);
      // No step but 2D's own: one Undo gives the model on show again.
      await command("edit.undo");
      expect(model().show).toBe("3d");
      expect(frame()).toEqual(before);
    });

    it("says it for Both from the panel and from the right-click menu", async () => {
      await openAt(PAGE.width - 20);
      await panelMode("both");
      expect(status()).toBe(PAST_PAGE_STATUS);
      await frames();
      await act(async () => { await settle(); });
      await command("edit.redo");
      expect(status()).toBe("Nothing to redo");
      await rightClickMenu("2D");
      expect(status()).toBe(PAST_PAGE_STATUS);
    });

    it("says nothing for a drawing on the page", async () => {
      await openAt(100);
      await command("structure.model3d.show2d");
      expect(status()).not.toContain(PAST_PAGE_STATUS);
      await command("structure.model3d.showBoth");
      expect(status()).not.toContain(PAST_PAGE_STATUS);
    });

    it("is brought back onto the page by one arrow key", async () => {
      await openAt(PAGE.width + 60);
      await command("structure.model3d.show2d");
      await frames();
      await act(async () => { await settle(); });
      expect(onPage()).toBe(false);
      await command("selection.nudge.left");
      expect(onPage()).toBe(true);
    });
  });
});

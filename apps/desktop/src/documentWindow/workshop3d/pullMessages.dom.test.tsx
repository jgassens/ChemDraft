// @vitest-environment jsdom
// A pull on a model of the page, through the real MainWindow, from the engine's answer through LiveModel3d to the status
// line and the Undo chain: a put-back says so exactly once and leaves no Undo step (one pull, two in a row, one let go
// while the last settles, a redraw and a sync in between); Esc between the release and the engine's answer, through the
// window's real key route, puts the pull back with nothing stored and nothing else reacting; and Draw 3D View while the
// settled pull still eases in draws the stored end shape, and is refused while the engine still settles.
import { invoke } from "@tauri-apps/api/core";
import { createEmptyDocument, readModel3d, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { installDomRdkitLoader } from "../../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import { DRAW_MODEL3D_VIEW_LABEL, DRAW_MODEL3D_VIEW_SETTLING } from "./drawModel3dView";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  models: [] as LiveModel3d[],
  /** Every status line a live model said, oldest first. */
  statuses: [] as string[]
}));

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
vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("../../model3d", async original => {
  const actual = await original<typeof import("../../model3d")>();
  return {
    ...actual,
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        const time = manualTime();
        host.times.push(time);
        const owner = { ...options.owner, status: (message: string) => { host.statuses.push(message); options.owner.status(message); } };
        super({
          ...options, owner, clock: time.clock, scheduleFrame: time.schedule,
          firstShape: fakeFirstShape(), openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
        });
        host.models.push(this);
      }
    }
  };
});
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => false,
  listenForQuitFlushRequest: async () => () => undefined,
  listenForQuitPromptRequest: async () => () => undefined,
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

/** Ethanol, stereo-free, so the fake engine's shape can't make a stereo refusal. */
function ethanol(): MoleculeObject {
  return {
    id: "m", type: "molecule", x: 100, y: 100, width: 52, height: 26, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: [
      { id: "a", element: "C", x: 100, y: 100, formalCharge: 0 },
      { id: "b", element: "C", x: 126, y: 85, formalCharge: 0 },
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
  const empty = createEmptyDocument({ title: "Pull messages", now: "2026-12-26T08:00:00.000Z", pageId: "p" });
  return { ...empty, pages: [{ ...empty.pages[0]!, objects: [ethanol()] }], selection: { pageId: "p", objectIds: ["m"] } };
}

describe("pull messages and Esc on a model of the page", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = host.models.length = host.statuses.length = 0;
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
    vi.restoreAllMocks();
    if (actEnvironment.had) (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = actEnvironment.value;
    else delete (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  });

  const page = () => container.querySelector<HTMLElement>(".page")!;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const object = () => snapshot().pages[0]!.objects.find(candidate => candidate.id === "m") as MoleculeObject;
  const record = () => readModel3d(object());
  const stored = () => (record() as Stored).model;
  const command = (commandId: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(commandId); });
  const menuCommand = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const live = () => host.models.at(-1)!;
  const session = () => host.sessions.at(-1)!;
  const frames = () => host.times.forEach(time => time.frame());
  const putBacks = () => host.statuses.filter(message => message.startsWith("The pull was put back"));
  /** The shape the live model holds now, drawn atoms then hydrogens. */
  const liveShape = () => {
    const shape = (live() as unknown as { model: { shape: { drawn: Float64Array; hydrogens: Float64Array } } }).model.shape;
    return [...shape.drawn, ...shape.hydrogens];
  };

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

  async function openWorkshop() {
    await menuCommand("structure.openInteractive3d");
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      host.sessions.forEach(each => each.converge());
      frames();
      await settle();
    });
    await vi.waitFor(() => expect(record().status).toBe("current"));
  }

  function pointer(type: string, at: { x: number; y: number }) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y
    });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    page().dispatchEvent(event);
  }

  /** Where a press takes an atom of the model. */
  function atomSpot() {
    const model = live();
    const box = model.box()!;
    for (let x = box.x; x <= box.x + box.width; x += 1) {
      for (let y = box.y; y <= box.y + box.height; y += 1) {
        if (model.hitTest({ pointerId: 9, x, y, pointerType: "mouse" }) === "atom") return { x, y };
      }
    }
    throw new Error("no atom to grab");
  }

  /** An atom pressed, pulled (the engine follows) and, unless `hold`, let go: the engine has not settled it yet. */
  async function pull(hold = false) {
    const grab = atomSpot();
    await act(async () => pointer("pointerdown", grab));
    await act(async () => {
      pointer("pointermove", { x: grab.x + 20, y: grab.y + 10 });
      frames();
      await settle();
      session().frame(0.3);
      frames();
    });
    if (!hold) await act(async () => pointer("pointerup", { x: grab.x + 20, y: grab.y + 10 }));
  }

  const answer = (outcome: "kept" | "put-back", reseed = outcome === "put-back") => act(async () => {
    expect(session().answer(outcome)).toBe(true);
    if (reseed) session().reseed();
    frames();
    await settle();
  });

  /** The labels Undo goes back through from here, newest first, until the record goes; then Redo back to here. */
  async function undoLabels(): Promise<string[]> {
    const labels: string[] = [];
    while (record().status === "current" && labels.length < 10) {
      await command("edit.undo");
      labels.push(status());
    }
    for (let i = 0; i < labels.length; i += 1) await command("edit.redo");
    return labels;
  }

  describe("a put-back says so exactly once and leaves no Undo step", () => {
    it("one pull", async () => {
      await mount();
      await openWorkshop();
      const before = stored();
      await pull();
      await answer("put-back");
      expect(putBacks()).toEqual(["The pull was put back: the test put it back."]);
      expect(status()).toBe("The pull was put back: the test put it back.");
      expect(stored()).toEqual(before);
      expect((await undoLabels()).some(label => label.includes("Pull atom"))).toBe(false);
    });

    it("two pulls in a row", async () => {
      await mount();
      await openWorkshop();
      const before = stored();
      await pull();
      await answer("put-back");
      await pull();
      await answer("put-back");
      expect(putBacks()).toHaveLength(2);
      expect(stored()).toEqual(before);
      expect((await undoLabels()).some(label => label.includes("Pull atom"))).toBe(false);
    });

    it("a pull let go while the last one settles, with a redraw and a sync in between", async () => {
      await mount();
      await openWorkshop();
      const before = stored();
      await pull();
      // The second press comes while the engine still settles the first.
      const grab = atomSpot();
      await act(async () => pointer("pointerdown", grab));
      await act(async () => pointer("pointermove", { x: grab.x - 25, y: grab.y + 5 }));
      await act(async () => pointer("pointerup", { x: grab.x - 25, y: grab.y + 5 }));
      // A redraw (the view changed) and a sync (the selection changed, so the window hands the page to the model again).
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
        frames();
        await settle();
      });
      await command("edit.selectAll");
      await answer("put-back");
      expect(putBacks()).toHaveLength(1);
      await act(async () => { frames(); await settle(); });
      await answer("put-back");
      expect(putBacks()).toEqual(["The pull was put back: the test put it back.", "The pull was put back: the test put it back."]);
      await act(async () => { frames(); await settle(); });
      expect(putBacks()).toHaveLength(2);
      expect(stored()).toEqual(before);
      expect((await undoLabels()).some(label => label.includes("Pull atom"))).toBe(false);
    });

    it("the engine's own sentence is said in plain words with one full stop, with or without its own", async () => {
      await mount();
      await openWorkshop();
      for (const reason of [
        "Rejected UFF step because it would invert or flatten a stereocenter.", "Rejected UFF step because a bond stretched too far"
      ]) {
        await pull();
        // The engine fails the pull in the middle of its settle: the shape from before it comes back.
        await act(async () => {
          session().drop(reason);
          session().reseed();
          frames();
          await settle();
        });
      }
      expect(putBacks()).toEqual([
        "The pull was put back: it would turn over a stereocenter.", "The pull was put back: a bond would stretch too far."
      ]);
    });

    it("a kept pull says nothing and is one Undo step", async () => {
      await mount();
      await openWorkshop();
      await pull();
      await answer("kept");
      expect(putBacks()).toEqual([]);
      expect((await undoLabels())[0]).toContain("Undid Pull atom in 3D");
    });
  });

  it("resizes by the square drawn outside the box's corner, where the press is taken", async () => {
    await mount();
    await openWorkshop();
    await act(async () => { frames(); await settle(); });
    const square = container.querySelector("[data-workshop3d-live='m'] [data-live-model3d-handle='se']");
    const outline = () => container.querySelector("[data-workshop3d-live='m'] [data-live-model3d-outline]")!;
    if (!square) throw new Error("no square drawn");
    const number = (element: Element, name: string) => Number(element.getAttribute(name));
    const box = { x: number(outline(), "x"), y: number(outline(), "y"), width: number(outline(), "width"), height: number(outline(), "height") };
    const at = { x: number(square, "x") + number(square, "width") / 2, y: number(square, "y") + number(square, "height") / 2 };
    // Outside the box, past its corner.
    expect(at.x).toBeGreaterThan(box.x + box.width);
    expect(at.y).toBeGreaterThan(box.y + box.height);
    await act(async () => pointer("pointerdown", at));
    await act(async () => {
      pointer("pointermove", { x: at.x + 30, y: at.y + 30 });
      frames();
    });
    await act(async () => pointer("pointerup", { x: at.x + 30, y: at.y + 30 }));
    await act(async () => { frames(); await settle(); });
    expect(number(outline(), "width")).toBeGreaterThan(box.width + 10);
    expect((await undoLabels())[0]).toBe("Undid Resize 3D model");
  });

  it("Esc after the release and before the engine's answer puts the pull back, through the window's key route, and nothing else reacts", async () => {
    await mount();
    await openWorkshop();
    const before = stored();
    const shapeBefore = liveShape();
    const selection = snapshot().selection;
    await pull();
    expect(live().unsettled()).toBe(true);
    const statusBefore = status();
    const reached: string[] = [];
    const onWindow = (event: KeyboardEvent) => reached.push(`window ${event.key}`);
    const onDocument = (event: KeyboardEvent) => reached.push(`document ${event.key}`);
    window.addEventListener("keydown", onWindow);
    document.addEventListener("keydown", onDocument);
    const escape = new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true });
    try {
      await act(async () => { window.dispatchEvent(escape); });
    } finally {
      window.removeEventListener("keydown", onWindow);
      document.removeEventListener("keydown", onDocument);
    }
    expect(escape.defaultPrevented).toBe(true);
    expect(reached).toEqual([]);
    expect(session().calls.at(-1)).toBe("cancel");
    expect(status()).toBe(statusBefore);
    expect(snapshot().selection).toEqual(selection);

    // The engine answers the cancel: the old shape is back, nothing is stored, nothing is said.
    await answer("put-back", false);
    expect(live().unsettled()).toBe(false);
    expect(liveShape()).toEqual(shapeBefore);
    expect(stored()).toEqual(before);
    expect(putBacks()).toEqual([]);
    expect((await undoLabels()).some(label => label.includes("Pull atom"))).toBe(false);
  });

  it("Draw 3D View is refused while the engine settles, and during the ease draws the stored end shape", async () => {
    await mount();
    await openWorkshop();
    await pull();
    await command("structure.model3d.drawView");
    expect(status()).toBe(`Command failed: ${DRAW_MODEL3D_VIEW_SETTLING}`);
    expect(stored().show).toBe("3d");

    // The engine settles somewhere else than the pointer left the atom: the picture eases there.
    await act(async () => {
      (session() as unknown as { reshape(by: number): void }).reshape(0.4);
      expect(session().answer("kept")).toBe(true);
      await settle();
    });
    const pulled = stored();
    expect((live() as unknown as { ease?: unknown }).ease).toBeDefined();
    expect(live().unsettled()).toBe(false);
    const before = object();
    await command("structure.model3d.drawView");
    await vi.waitFor(() => expect(object()).not.toBe(before), { timeout: 60_000 });
    expect(stored().show).toBe("2d");
    // The new drawing is made from, and keeps, the stored end shape, not the picture in between.
    expect([...stored().coords3d]).toEqual([...pulled.coords3d]);
    expect((await undoLabels()).slice(0, 2)).toEqual([`Undid ${DRAW_MODEL3D_VIEW_LABEL}`, "Undid Pull atom in 3D"]);
  });
});

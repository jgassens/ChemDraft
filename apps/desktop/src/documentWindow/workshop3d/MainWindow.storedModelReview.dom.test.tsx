// @vitest-environment jsdom
// Faults a review found in "a model on the page is an object": what is on top gets the press, a hidden drawing is out
// of reach, a drag shows the model moving and is never cut off, and the smaller ones. Each against the real MainWindow.
import { invoke } from "@tauri-apps/api/core";
import {
  attachModel3d, createEmptyDocument, readModel3d, withoutModel3d, type ChemDraftDocument, type DocumentObject,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { layoutStoredModel3d, shownStoredModel3d, storedModel3dOnPage, transformPointForObject } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { LIVE_OPEN_MS, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { commitUserEditForTests } from "../../testing/userEditCommit";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import { OUTDATED_STATUS } from "./useWorkshop3d";

const host = vi.hoisted(() => ({ sessions: [] as FakeSession[], times: [] as ReturnType<typeof manualTime>[] }));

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
      }
    }
  };
});
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => false,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => {},
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {},
  listenForQuitPromptRequest: async () => () => undefined,
  listenForQuitSettings: async () => () => undefined,
  loadAskToSaveBeforeQuit: () => true,
  setQuitPromptEnabled: async () => undefined
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn()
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
type Point = { x: number; y: number };

function pageOf(objects: DocumentObject[], selected: string[] = []): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Stored model test", now: "2026-12-25T08:00:00.000Z", pageId: "page_1" });
  return { ...empty, pages: [{ ...storedModel3dPage(objects), id: "page_1" }], selection: { pageId: "page_1", objectIds: selected } };
}

const bare = (name: "caffeine" = "caffeine", options: Parameters<typeof stored>[1] = {}) =>
  stored(name, { settings: { hydrogens: "none" }, ...options });
/** The page points of a molecule's model balls, as the page draws them. */
const balls = (molecule: MoleculeObject) => layoutStoredModel3d(molecule, shownStoredModel3d(molecule)!)!.atoms;
const atomPoint = (molecule: MoleculeObject, index = 0): Point => transformPointForObject(molecule, molecule.atoms[index]!);

/** A plain drawing with its first atom exactly at `at`. */
function drawingAt(at: Point, id = "drawing", rotation = 0): MoleculeObject {
  const plain = { ...withoutModel3d(stored("caffeine", { id, plain: true })), rotation };
  const from = atomPoint(plain);
  const dx = at.x - from.x, dy = at.y - from.y;
  return { ...plain, x: plain.x + dx, y: plain.y + dy, atoms: plain.atoms.map(atom => ({ ...atom, x: atom.x + dx, y: atom.y + dy })) };
}

describe("a stored model on the page, the review's faults", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captured = new Map<number, Element>();
  const capture = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = 0;
    captured.clear();
    actEnvironment = { had: "IS_REACT_ACT_ENVIRONMENT" in globalThis, value: (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT };
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture = function (id: number) { captured.set(id, this); };
    Element.prototype.releasePointerCapture = function (id: number) { if (captured.get(id) === this) captured.delete(id); };
    Element.prototype.hasPointerCapture = function (id: number) { return captured.get(id) === this && this.isConnected; };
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
    Element.prototype.setPointerCapture = capture.set;
    Element.prototype.releasePointerCapture = capture.release;
    Element.prototype.hasPointerCapture = capture.has;
    vi.unstubAllGlobals();
    if (actEnvironment.had) (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = actEnvironment.value;
    else delete (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  });

  const page = () => container.querySelector<HTMLElement>(".page")!;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const bridge = () => window.__CHEMDRAFT_AGENT__!;
  const snapshot = () => bridge().snapshot();
  const objects = () => snapshot().document.pages[0]!.objects;
  const object = (id: string) => objects().find(candidate => candidate.id === id) as MoleculeObject;
  const selected = () => [...snapshot().selection.objectIds].sort();
  const part = () => snapshot().selectedNativeMoleculePart;
  const hovered = () => snapshot().hoveredNativeTarget as { objectId: string; kind: string } | undefined;
  const record = (id: string) => readModel3d(object(id));
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const key = (value: string) => act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true })));
  const commit = (next: (current: ChemDraftDocument) => ChemDraftDocument, label: string) =>
    act(async () => { commitUserEditForTests(next(snapshot().document), label); });
  const frame = () => act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  const liveLayer = (id: string) => container.querySelector<SVGSVGElement>(`[data-workshop3d-live="${id}"]`);
  const wrapper = (id: string) => container.querySelector<HTMLElement>(`[data-object-id="${id}"]`)!;
  const catcher = (id: string) => wrapper(id).querySelector("[data-model3d-hit]")!;

  async function mount(initial: ChemDraftDocument, tool = "tool.select") {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: tool, initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    const { width, height } = initial.pages[0]!;
    page().getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
    await act(async () => { await Promise.resolve(); });
  }
  async function remount(initial: ChemDraftDocument, tool?: string) {
    await act(async () => root.unmount());
    captured.clear();
    root = createRoot(container);
    await mount(initial, tool);
  }

  function event(type: string, target: Element, at: Point, init: MouseEventInit = {}) {
    const down = type === "pointerdown" || type === "pointermove";
    const made = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: down ? 1 : 0, clientX: at.x, clientY: at.y, ...init
    });
    Object.defineProperties(made, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    target.dispatchEvent(made);
  }
  /** A press on `target`, the element the browser would hand it to; the rest goes to whatever captured the pointer. */
  const press = (target: Element, at: Point, init?: MouseEventInit) => act(async () => event("pointerdown", target, at, init));
  /** A browser drops the capture of an element that leaves the page (a wrapper redrawn as selected). */
  const receiver = () => {
    const target = captured.get(1);
    if (target?.isConnected) return target;
    captured.delete(1);
    return page();
  };
  const moveTo = (at: Point, init?: MouseEventInit) => act(async () => event("pointermove", receiver(), at, init));
  const release = (at: Point) => act(async () => {
    event("pointerup", receiver(), at);
    captured.delete(1);
  });
  async function tap(target: Element, at: Point, init?: MouseEventInit) {
    await press(target, at, init);
    await release(at);
  }
  const hover = (target: Element, at: Point) => act(async () => event("pointermove", target, at, { buttons: 0 }));
  const rightClick = (target: Element, at: Point) => act(async () =>
    event("contextmenu", target, at, { button: 2 }));

  async function frames(ms = LIVE_OPEN_MS + 1) {
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(ms));
      host.sessions.forEach(session => session.converge());
      host.times.forEach(time => time.frame());
      await settle();
    });
  }

  // ── 1. What is on top gets the press ──

  const orders = [
    ["a model over a drawing", 0, 0], ["a turned model over a turned drawing", 90, 90]
  ] as const;

  describe.each(orders)("%s", (_, modelTurn, drawingTurn) => {
    const setup = () => {
      const model = { ...bare("caffeine", { id: "model" }), rotation: modelTurn };
      const at = balls(model)[0]!;
      return { model, drawing: drawingAt(at, "drawing", drawingTurn), at: { x: at.x, y: at.y } };
    };

    it("gives the press, double click, right click, hover and drag to the model in front", async () => {
      const { model, drawing, at } = setup();
      await mount(pageOf([drawing, model]));
      await hover(catcher("model"), at);
      expect(hovered()).toBeUndefined();
      await tap(catcher("model"), at);
      expect(selected()).toEqual(["model"]);
      expect(part()).toBeUndefined();
      await tap(catcher("model"), at);
      await act(async () => event("dblclick", catcher("model"), at));
      expect(selected()).toEqual(["model"]);
      expect(part()).toBeUndefined();

      await remount(pageOf([drawing, model]));
      await rightClick(catcher("model"), at);
      await vi.waitFor(() => expect(container.querySelector('[aria-label="Object layer options"]')).not.toBeNull());
      expect(selected()).toEqual(["model"]);
      expect(part()).toBeUndefined();

      await remount(pageOf([drawing, model]));
      await press(catcher("model"), at);
      await moveTo({ x: at.x + 30, y: at.y + 20 });
      await release({ x: at.x + 30, y: at.y + 20 });
      expect(object("drawing").atoms).toEqual(drawing.atoms);
      expect(object("model").atoms[0]!.x - model.atoms[0]!.x).toBeCloseTo(30, 0);

      // The same press handed on by the page (a catcher the browser missed it with).
      await remount(pageOf([drawing, model]));
      await tap(page(), at);
      expect(selected()).toEqual(["model"]);
      expect(part()).toBeUndefined();
    });

    it("keeps them for the drawing in front", async () => {
      const { model, drawing, at } = setup();
      await mount(pageOf([model, drawing]));
      await hover(wrapper("drawing"), at);
      expect(hovered()?.objectId).toBe("drawing");
      await tap(wrapper("drawing"), at);
      expect(part()).toMatchObject({ objectId: "drawing", kind: "atom" });
      await tap(wrapper("drawing"), at);
      expect(selected()).toEqual(["drawing"]);

      await remount(pageOf([model, drawing]));
      await rightClick(wrapper("drawing"), at);
      await vi.waitFor(() => expect(container.querySelector('[aria-label="Object layer options"]')).not.toBeNull());
      expect(selected()).toEqual(["drawing"]);

      await remount(pageOf([model, drawing]));
      await press(wrapper("drawing"), at);
      await moveTo({ x: at.x + 30, y: at.y + 20 });
      await release({ x: at.x + 30, y: at.y + 20 });
      expect(object("model").atoms).toEqual(model.atoms);
      expect(object("drawing").atoms).not.toEqual(drawing.atoms);
    });

    it("asks the same of the live model: a drawing over it takes the press, one under it does not", async () => {
      const { model, drawing, at } = setup();
      await mount(pageOf([model, drawing], ["model"]));
      await frames();
      expect(liveLayer("model")).not.toBeNull();
      await tap(wrapper("drawing"), at);
      expect(selected()).toEqual(["drawing"]);
      expect(part()).toMatchObject({ objectId: "drawing", kind: "atom" });
      expect(host.sessions.flatMap(session => session.calls).filter(call => call.startsWith("grab"))).toEqual([]);

      await remount(pageOf([drawing, model], ["model"]));
      host.sessions.length = 0;
      await frames();
      expect(liveLayer("model")).not.toBeNull();
      await hover(catcher("model"), at);
      expect(hovered()).toBeUndefined();
      await tap(catcher("model"), at);
      expect(selected()).toEqual(["model"]);
      expect(part()).toBeUndefined();
    });
  });

  it("gives two models' overlap to the one in front, live or not", async () => {
    const back = bare("caffeine", { id: "back" });
    const front = bare("caffeine", { id: "front", x: 303, y: 302 });
    const at = balls(front)[0]!;
    await mount(pageOf([back, front]));
    await tap(catcher("front"), at);
    expect(selected()).toEqual(["front"]);
    await rightClick(catcher("front"), at);
    expect(selected()).toEqual(["front"]);
    // The back one live: the front one, still, keeps its press.
    await remount(pageOf([back, front], ["back"]));
    await frames();
    expect(liveLayer("back")).not.toBeNull();
    await tap(catcher("front"), at);
    expect(selected()).toEqual(["front"]);
  });

  it("leaves a drawing under a model alone when a drawing tool presses the model", async () => {
    const model = bare("caffeine", { id: "model", show: "both" });
    const at = balls(model)[0]!;
    const drawing = drawingAt(at);
    for (const tool of ["tool.bond", "tool.eraser", "tool.charge-plus"]) {
      await remount(pageOf([drawing, model]), tool);
      await tap(catcher("model"), at);
      expect(objects().map(candidate => candidate.id), tool).toEqual(["drawing", "model"]);
      expect(object("drawing"), tool).toEqual(drawing);
    }
  });

  // ── 2. A hidden drawing is out of reach ──

  /** The record of `model`, showing `show`, as another program would write it. */
  const showing = (id: string, show: "2d" | "3d" | "both") => (current: ChemDraftDocument) => {
    const read = readModel3d(current.pages[0]!.objects.find(candidate => candidate.id === id) as MoleculeObject);
    if (read.status !== "current") throw new Error("no current model");
    return attachModel3d(current, id, { ...structuredClone(read.model), show } as never);
  };
  async function selectAtom(molecule: MoleculeObject) {
    await tap(wrapper(molecule.id), atomPoint(molecule));
    expect(part()).toMatchObject({ objectId: molecule.id, kind: "atom" });
  }
  const atomsKept = (molecule: MoleculeObject) => {
    const now = objects().find(candidate => candidate.id === molecule.id) as MoleculeObject | undefined;
    // Deleted whole is the whole molecule's Delete; a part of it gone or changed is a fault.
    if (now) expect(now.atoms.map(atom => atom.element)).toEqual(molecule.atoms.map(atom => atom.element));
  };

  it("turns a selected atom into its whole molecule when the drawing is hidden: menu, another program, Undo and Redo", async () => {
    const molecule = bare("caffeine", { show: "both" });
    await mount(pageOf([molecule]));
    await selectAtom(molecule);
    await command("structure.model3d.show3d");
    await frames();
    await vi.waitFor(() => expect((record(molecule.id) as { model: { show: string } }).model.show).toBe("3d"));
    expect(part()).toBeUndefined();
    expect(selected()).toEqual([molecule.id]);

    await remount(pageOf([molecule]));
    await selectAtom(molecule);
    await commit(showing(molecule.id, "3d"), "Show 3D");
    expect(part()).toBeUndefined();
    expect(selected()).toEqual([molecule.id]);
    await key("Delete");
    atomsKept(molecule);

    await remount(pageOf([molecule]));
    await commit(showing(molecule.id, "3d"), "Show 3D");
    await command("edit.undo");
    await selectAtom(molecule);
    await command("edit.redo");
    expect(part()).toBeUndefined();
    await key("Delete");
    atomsKept(molecule);
  });

  it("refuses a Delete or hotkey that arrives before the window has caught up with a hidden drawing", async () => {
    const molecule = bare("caffeine", { show: "both" });
    for (const pressed of ["Delete", "o"]) {
      await remount(pageOf([molecule]));
      await selectAtom(molecule);
      await act(async () => {
        commitUserEditForTests(showing(molecule.id, "3d")(snapshot().document), "Show 3D");
        window.dispatchEvent(new KeyboardEvent("keydown", { key: pressed, bubbles: true, cancelable: true }));
      });
      atomsKept(molecule);
    }
  });

  it("lets go of a hovered atom, an open label editor and an atom's menu when its drawing is hidden", async () => {
    const molecule = bare("caffeine", { show: "both" });
    await mount(pageOf([molecule]), "tool.select");
    await hover(wrapper(molecule.id), atomPoint(molecule));
    expect(hovered()?.objectId).toBe(molecule.id);
    await commit(showing(molecule.id, "3d"), "Show 3D");
    expect(hovered()).toBeUndefined();
    await key("o");
    atomsKept(molecule);

    await remount(pageOf([molecule]), "tool.atom");
    await tap(wrapper(molecule.id), atomPoint(molecule));
    const editor = container.querySelector<HTMLInputElement>("[data-atom-label-editor]")!;
    expect(editor).not.toBeNull();
    await commit(showing(molecule.id, "3d"), "Show 3D");
    expect(container.querySelector("[data-atom-label-editor]")).toBeNull();
    atomsKept(molecule);

    await remount(pageOf([molecule]));
    await rightClick(wrapper(molecule.id), atomPoint(molecule));
    await vi.waitFor(() => expect(container.querySelector('[aria-label="Object layer options"]')).not.toBeNull());
    await commit(showing(molecule.id, "3d"), "Show 3D");
    expect(container.querySelector('[aria-label="Object layer options"]')).toBeNull();
    expect(part()).toBeUndefined();
  });

  it("keeps a part of a hidden drawing out of a tab that is switched back to", async () => {
    const molecule = bare("caffeine", { show: "both" });
    await mount(pageOf([molecule]));
    await selectAtom(molecule);
    await command("document.new");
    await command("document.nextTab");
    expect(part()).toMatchObject({ objectId: molecule.id, kind: "atom" });
    await commit(showing(molecule.id, "3d"), "Show 3D");
    await command("document.nextTab");
    await command("document.nextTab");
    expect(part()).toBeUndefined();
    await key("Delete");
    atomsKept(molecule);
  });

  // ── 3 and 5. A drag shows the model moving, and is never cut off ──

  const hiddenByWorkshop = (element: Element) => {
    const rules = (document.querySelector("style[data-workshop3d-hidden]")?.textContent ?? "").split("\n")
      .map(rule => rule.slice(0, rule.indexOf("{"))).filter(Boolean);
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (rules.some(selector => node!.matches(selector))) return true;
    }
    return false;
  };
  /** How far the model that is seen has been carried by the move's preview. */
  function seenShift(id: string): string {
    const live = liveLayer(id);
    const seen = live && live.style.visibility !== "hidden" && live.querySelector("[data-live-model3d='model']")
      ? live as unknown as HTMLElement : wrapper(id);
    expect(hiddenByWorkshop(seen)).toBe(false);
    return seen.style.translate;
  }

  it("moves the model that is seen with every frame of a press-and-drag, and nothing jumps", async () => {
    const molecule = bare("caffeine");
    await mount(pageOf([molecule]));
    const at = balls(molecule)[0]!;
    await press(catcher(molecule.id), at);
    // The drag is under way before the live model has had time to open, and the selecting press redrew the
    // molecule's wrapper, which ends the browser's pointer capture.
    await moveTo({ x: at.x + 6, y: at.y + 4 });
    await frames();
    // Still a held drag though the capture is gone: no live view opens under the pointer.
    expect(liveLayer(molecule.id)).toBeNull();
    for (const [dx, dy] of [[12, 8], [40, 25]]) {
      await moveTo({ x: at.x + dx!, y: at.y + dy! });
      await frame();
      await frames(0);
      expect(seenShift(molecule.id)).toContain(`${dx}px`);
    }
    await release({ x: at.x + 40, y: at.y + 25 });
    expect(wrapper(molecule.id).style.translate).toBe("");
    expect(object(molecule.id).atoms[0]!.x - molecule.atoms[0]!.x).toBeCloseTo(40, 0);
    await frames();
    expect(liveLayer(molecule.id)).not.toBeNull();
  });

  it("moves a live model with its drawing, and it is at its new place the moment the drag is let go", async () => {
    const molecule = bare("caffeine", { show: "both" });
    await mount(pageOf([molecule], [molecule.id]));
    await frames();
    const outline = () => liveLayer(molecule.id)!.querySelector("[data-live-model3d-outline]")!;
    const x = () => Number(outline().getAttribute("x"));
    const before = x();
    const at = atomPoint(molecule);
    await press(wrapper(molecule.id), at);
    await moveTo({ x: at.x + 40, y: at.y + 25 });
    await frame();
    expect((liveLayer(molecule.id) as unknown as HTMLElement).style.translate).toContain("40px");
    await release({ x: at.x + 40, y: at.y + 25 });
    // No display frame has run since: the picture already stands where the preview had it.
    expect((liveLayer(molecule.id) as unknown as HTMLElement).style.translate).toBe("");
    expect(x() - before).toBeCloseTo(40, 0);
  });

  it("moves every model of a selection of several", async () => {
    const one = bare("caffeine", { id: "one" }), two = bare("caffeine", { id: "two", x: 650 });
    await mount(pageOf([one, two], ["one", "two"]));
    const at = balls(one)[0]!;
    await press(catcher("one"), at);
    await moveTo({ x: at.x + 30, y: at.y });
    await frame();
    expect(seenShift("one")).toContain("30px");
    expect(seenShift("two")).toContain("30px");
    await release({ x: at.x + 30, y: at.y });
    expect(object("two").atoms[0]!.x - two.atoms[0]!.x).toBeCloseTo(30, 0);
  });

  it("holds a record back until a drag of the body has ended, and keeps both, each its own Undo step", async () => {
    const molecule = withoutModel3d(bare("caffeine"));
    await mount(pageOf([molecule], [molecule.id]));
    await command("structure.openInteractive3d");
    const at = atomPoint(molecule);
    await press(wrapper(molecule.id), at);
    await moveTo({ x: at.x + 20, y: at.y + 10 });
    await frames();
    expect(record(molecule.id).status).toBe("none");
    await moveTo({ x: at.x + 40, y: at.y + 25 });
    await frame();
    await release({ x: at.x + 40, y: at.y + 25 });
    await frames();
    expect(object(molecule.id).atoms[0]!.x - molecule.atoms[0]!.x).toBeCloseTo(40, 0);
    await vi.waitFor(() => expect(record(molecule.id).status).toBe("current"));
    await command("edit.undo");
    expect(record(molecule.id).status).toBe("none");
    expect(object(molecule.id).atoms[0]!.x - molecule.atoms[0]!.x).toBeCloseTo(40, 0);
    await command("edit.undo");
    expect(object(molecule.id).atoms).toEqual(molecule.atoms);
  });

  it("holds another model's record back for a drag whose press redrew the molecule it took the pointer on", async () => {
    const dragged = bare("caffeine");
    const other = drawingAt({ x: 560, y: 520 }, "other");
    await mount(pageOf([dragged, other], ["other"]));
    await command("structure.openInteractive3d");
    await frames();
    const at = balls(dragged)[0]!;
    // The selecting press redraws the dragged molecule's wrapper, ending the browser's capture, and lets the other
    // molecule's view go.
    await press(catcher(dragged.id), at);
    await moveTo({ x: at.x + 20, y: at.y + 10 });
    await frames();
    await moveTo({ x: at.x + 40, y: at.y + 25 });
    await frame();
    await release({ x: at.x + 40, y: at.y + 25 });
    await frames();
    expect(object(dragged.id).atoms[0]!.x - dragged.atoms[0]!.x).toBeCloseTo(40, 0);
  });

  // ── 4. One press, one action ──

  it("does one thing for one press on the model picture in Both", async () => {
    const molecule = bare("caffeine", { show: "both" });
    const at = balls(molecule)[0]!;
    for (const tool of ["tool.charge-plus", "tool.charge-minus", "tool.lone-pair", "tool.radical", "tool.bond",
      "tool.text", "tool.ring.benzene"]) {
      await remount(pageOf([molecule]), tool);
      await tap(catcher(molecule.id), at);
      const added = objects().length - 1;
      expect(added, `${tool}: ${status()}`).toBeLessThanOrEqual(1);
      // (The Text tool's Undo goes to the box it opens for typing.)
      if (added && tool !== "tool.text") {
        await command("edit.undo");
        expect(objects(), tool).toHaveLength(1);
      }
    }
  });

  // ── 6. Out of date ──

  it("says a model is out of date only when a model that was seen gives way, once, after the edit's own words", async () => {
    for (const [show, told] of [["2d", false], ["both", true]] as const) {
      const molecule = bare("caffeine", { show });
      await remount(pageOf([molecule]));
      await selectAtom(molecule);
      await key("Delete");
      expect(status().includes(OUTDATED_STATUS), show).toBe(told);
      expect(status().replace(OUTDATED_STATUS, "").trim(), show).not.toBe("");
      if (!told) continue;
      expect(status().endsWith(OUTDATED_STATUS)).toBe(true);
      await command("edit.undo");
      expect(status()).toContain("Undid");
      expect(status()).not.toContain(OUTDATED_STATUS);
      await command("edit.redo");
      expect(status()).toContain("Redid");
      expect(status().endsWith(OUTDATED_STATUS)).toBe(true);
    }
  });

  // ── 7. Both remembers the user's place ──

  it("puts Both back where the user had it, after 2D", async () => {
    const molecule = bare("caffeine", { show: "both" });
    await mount(pageOf([molecule], [molecule.id]));
    await frames();
    const offset = () => (record(molecule.id) as { model: { view: { offset: Point } } }).model.view.offset;
    const outline = liveLayer(molecule.id)!.querySelector("[data-live-model3d-outline]")!;
    const edge = {
      x: Number(outline.getAttribute("x")),
      y: Number(outline.getAttribute("y")) + Number(outline.getAttribute("height")) / 2
    };
    const before = offset();
    await press(page(), edge);
    await moveTo({ x: edge.x + 150, y: edge.y + 90 });
    await act(async () => { host.times.forEach(time => time.frame()); });
    await release({ x: edge.x + 150, y: edge.y + 90 });
    await frames();
    const mine = offset();
    expect(mine.x - before.x).toBeGreaterThan(60);
    await command("structure.model3d.show2d");
    await frames();
    await vi.waitFor(() => expect((record(molecule.id) as { model: { show: string } }).model.show).toBe("2d"));
    await command("structure.model3d.showBoth");
    await frames();
    await vi.waitFor(() => expect((record(molecule.id) as { model: { show: string } }).model.show).toBe("both"));
    expect(offset().x).toBeCloseTo(mine.x, 2);
    expect(offset().y).toBeCloseTo(mine.y, 2);
  });

  // ── 9. A mechanism arrow's handles ──

  const numbers = (value: string) => [...value.matchAll(/-?\d+(?:\.\d+)?/g)].map(match => Number(match[0]));
  /** An object's box on the page, which it gives in percent. */
  const boxOrigin = (box: HTMLElement) => {
    const { width, height } = snapshot().document.pages[0]!;
    return { x: numbers(box.style.left)[0]! / 100 * width, y: numbers(box.style.top)[0]! / 100 * height };
  };
  /** Where the canvas draws the arrow's handles, in page units. */
  function handlePoints(id: string): Point[] {
    return [...container.querySelectorAll<HTMLElement>(`[data-object-controls="${id}"] .mechanism-arrow-handle, ` +
      `[data-object-chrome="${id}"] .mechanism-arrow-handle`)].map(handle => {
      const box = handle.parentElement!;
      const origin = boxOrigin(box);
      return { x: origin.x + numbers(handle.style.left)[0]!, y: origin.y + numbers(handle.style.top)[0]! };
    });
  }
  /** The control points of the path the canvas paints for the arrow. */
  function paintedControls(id: string): Point[] {
    const d = container.querySelector(`[data-page-svg-object-visual="${id}"] path[d*="Q"], ` +
      `[data-page-svg-object-visual="${id}"] path[d*="C"], path[data-object-id="${id}"][d*="Q"], path[data-object-id="${id}"][d*="C"]`)!
      .getAttribute("d")!;
    const all = numbers(d.slice(0, d.indexOf("Z") >= 0 ? d.indexOf("Z") : undefined));
    const controls = /C/.test(d) ? all.slice(2, 6) : all.slice(2, 4);
    return Array.from({ length: controls.length / 2 }, (_, i) => ({ x: controls[i * 2]!, y: controls[i * 2 + 1]! }));
  }

  it("draws a mechanism arrow's handles on the painted arrow, with and without stored control points", async () => {
    const molecule = bare("caffeine");
    for (const controlPoints of [[], [{ x: 420, y: 90 }]]) {
      const arrow = {
        id: "arrow", type: "mechanism-arrow" as const, x: 200, y: 100, width: 260, height: 220, rotation: 0, style: {},
        arrowKind: "full-headed" as const, warnings: [], controlPoints,
        source: { kind: "atom" as const, objectId: molecule.id, atomId: "a0" }, target: { kind: "point" as const, point: { x: 470, y: 200 } }
      };
      await remount(pageOf([molecule, arrow as DocumentObject], ["arrow"]));
      const handles = handlePoints("arrow");
      const painted = paintedControls("arrow");
      expect(handles.length).toBeGreaterThan(0);
      expect(handles).toHaveLength(painted.length);
      handles.forEach((handle, index) => {
        expect(handle.x).toBeCloseTo(painted[index]!.x, 1);
        expect(handle.y).toBeCloseTo(painted[index]!.y, 1);
      });
    }
  });

  // ── 10. A frame for a selected model ──

  it("frames a selected model while the Workshop is not live", async () => {
    const molecule = bare("caffeine");
    await mount(pageOf([molecule], [molecule.id]));
    await frames();
    const frameElement = () => container.querySelector<HTMLElement>(
      `[data-object-controls="${molecule.id}"] .object-transform-frame, [data-object-chrome="${molecule.id}"] .object-transform-frame`);
    // Live: its own box stands for the frame.
    expect(frameElement() === null || hiddenByWorkshop(frameElement()!)).toBe(true);
    await command("export.open");
    expect(liveLayer(molecule.id)).toBeNull();
    expect(frameElement()).not.toBeNull();
    expect(hiddenByWorkshop(frameElement()!)).toBe(false);
    const bounds = storedModel3dOnPage(storedModel3dPage([molecule]))!.models.get(molecule)!.bounds;
    const box = frameElement()!.parentElement!;
    const left = boxOrigin(box).x + numbers(frameElement()!.style.left)[0]!;
    const width = numbers(frameElement()!.style.width)[0]!;
    expect(left).toBeLessThanOrEqual(bounds.x + 0.5);
    expect(left + width).toBeGreaterThanOrEqual(bounds.x + bounds.width - 0.5);
    expect(width).toBeLessThan(bounds.width + 40);
  });

  // ── 11. While a model opens, what is shown ──

  it("does not reach a drawing a model that is still opening has already hidden", async () => {
    const molecule = withoutModel3d(bare("caffeine"));
    await mount(pageOf([molecule], [molecule.id]));
    await command("structure.openInteractive3d");
    await act(async () => {
      await settle();
      host.times.forEach(time => time.frame(0));
      await settle();
    });
    expect(record(molecule.id).status).toBe("none");
    expect(hiddenByWorkshop(wrapper(molecule.id))).toBe(true);
    await hover(page(), atomPoint(molecule));
    expect(hovered()).toBeUndefined();
    await key("o");
    await key("Delete");
    atomsKept(molecule);
  });
});

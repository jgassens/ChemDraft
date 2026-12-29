// @vitest-environment jsdom
// Faults a review found in "a model on the page is an object": what is on top gets the press, a hidden drawing is out
// of reach, a drag shows the model moving and is never cut off, and the smaller ones. Each against the real MainWindow.
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowObjectSchema, TextObjectSchema, attachModel3d, createEmptyDocument, readModel3d, withoutModel3d, type ChemDraftDocument, type DocumentObject,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { layoutStoredModel3d, shownStoredModel3d, storedModel3dOnPage, transformPointForObject } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { STORED_MODEL_HIT_SCREEN_PX, storedModelAtPoint } from "@chemdraft/document-workflow-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { LIVE_OPEN_MS, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { createNativeArtGraphicObject, nativeLabelPressTarget } from "../../documentWorkflow";
import { commitUserEditForTests } from "../../testing/userEditCommit";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import { MODEL_COVERS_STATUS, OUTDATED_STATUS } from "./useWorkshop3d";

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
    for (const tool of ["tool.bond", "tool.eraser", "tool.plus", "tool.minus", "tool.lonePair", "tool.benzene"]) {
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

  it("hides the page's stored picture behind the live model in Both, and shows it while the page's own picture moves", async () => {
    const molecule = bare("caffeine", { show: "both" });
    // A conditions label on the page: a drag re-plans the page, and the page's own picture moves, not the live model.
    const arrow = ArrowObjectSchema.parse({ id: "arrow", type: "reaction-arrow", arrowKind: "forward", x: 600, y: 600,
      width: 60, height: 8, start: { kind: "point", point: { x: 600, y: 604 } }, end: { kind: "point", point: { x: 660, y: 604 } } });
    const label = TextObjectSchema.parse({ id: "label", type: "text", x: 610, y: 570, width: 40, height: 20, text: "heat",
      arrowAttachment: { kind: "conditions", parentObjectId: arrow.id, side: "above", placement: "manual",
        frame: { origin: { x: 630, y: 604 }, tangent: { x: 1, y: 0 }, normal: { x: 0, y: -1 } }, offset: { x: 0, y: 30 } } });
    await mount(pageOf([molecule, arrow, label], [molecule.id]));
    await frames();
    expect(liveLayer(molecule.id)).not.toBeNull();
    const pictures = () => {
      const found = [...container.querySelectorAll(`[data-model3d-layer="${molecule.id}"] [data-model3d-style]`)];
      expect(found.length).toBeGreaterThan(0);
      return found;
    };
    expect(pictures().every(hiddenByWorkshop)).toBe(true);

    const at = atomPoint(molecule);
    await press(wrapper(molecule.id), at);
    await moveTo({ x: at.x + 40, y: at.y + 25 });
    await frame();
    // Held, not let go: the live model gives way, and the stored picture is seen moving.
    expect((liveLayer(molecule.id) as unknown as HTMLElement).style.visibility).toBe("hidden");
    expect(pictures().some(hiddenByWorkshop)).toBe(false);
    await release({ x: at.x + 40, y: at.y + 25 });
    await frames();
    expect(object(molecule.id).atoms[0]!.x - molecule.atoms[0]!.x).toBeCloseTo(40, 0);
    expect(liveLayer(molecule.id)).not.toBeNull();
    expect((liveLayer(molecule.id) as unknown as HTMLElement).style.visibility).not.toBe("hidden");
    expect(pictures().every(hiddenByWorkshop)).toBe(true);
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
    const other = bare("caffeine", { id: "other", x: 560, y: 520 });
    await mount(pageOf([dragged, other], ["other"]));
    await frames();
    // A record of the other model that is due but not stored: a resize while a pull is still settling.
    const ball = balls(other)[0]!;
    await press(catcher("other"), ball);
    await act(async () => { await settle(); });
    await moveTo({ x: ball.x + 30, y: ball.y + 20 });
    await release({ x: ball.x + 30, y: ball.y + 20 });
    const outline = liveLayer("other")!.querySelector("[data-live-model3d-outline]")!;
    const corner = {
      x: Number(outline.getAttribute("x")) + Number(outline.getAttribute("width")) - 2,
      y: Number(outline.getAttribute("y")) + Number(outline.getAttribute("height")) - 2
    };
    await press(page(), corner);
    await moveTo({ x: corner.x + 60, y: corner.y + 60 });
    await release({ x: corner.x + 60, y: corner.y + 60 });
    const kept = () => (record("other") as { model: unknown }).model;
    const before = kept();
    expect(before).toEqual((readModel3d(other) as { model: unknown }).model);
    const at = balls(dragged)[0]!;
    // The selecting press redraws the dragged molecule's wrapper, ending the browser's capture, and lets the other
    // molecule's view go, which hands its record out.
    await press(catcher(dragged.id), at);
    await moveTo({ x: at.x + 20, y: at.y + 10 });
    await frames();
    expect(kept()).toEqual(before);
    await moveTo({ x: at.x + 40, y: at.y + 25 });
    await frame();
    await release({ x: at.x + 40, y: at.y + 25 });
    await frames();
    expect(object(dragged.id).atoms[0]!.x - dragged.atoms[0]!.x).toBeCloseTo(40, 0);
    await vi.waitFor(() => expect(kept()).not.toEqual(before));
    // Each its own Undo step, the record after the move.
    await command("edit.undo");
    expect(kept()).toEqual(before);
    expect(object(dragged.id).atoms[0]!.x - dragged.atoms[0]!.x).toBeCloseTo(40, 0);
  });

  // ── 4. One press, one action ──

  it("does one thing for one press on the model picture in Both", async () => {
    const molecule = bare("caffeine", { show: "both" });
    const at = balls(molecule)[0]!;
    for (const tool of ["tool.plus", "tool.minus", "tool.lonePair", "tool.radical", "tool.bond", "tool.text",
      "tool.benzene"]) {
      await remount(pageOf([molecule]), tool);
      await tap(catcher(molecule.id), at);
      const added = objects().length - 1;
      expect(added, `${tool}: ${status()}`).toBe(1);
      // (The Text tool's Undo goes to the box it opens for typing.)
      if (tool !== "tool.text") {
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

  // ── The selected live model's own controls ──

  const outlineOf = (id: string) => {
    const outline = liveLayer(id)!.querySelector("[data-live-model3d-outline]")!;
    const [x, y, width, height] = ["x", "y", "width", "height"].map(name => Number(outline.getAttribute(name)));
    return { x: x!, y: y!, width: width!, height: height! };
  };

  it.each(["a drawing", "a shape"])("resizes and moves a selected live model where %s lies over its handles", async over => {
    const model = bare("caffeine", { id: "model" });
    await mount(pageOf([model], ["model"]));
    await frames();
    const box = outlineOf("model");
    // The middle of the corner's square, which lies outside the box.
    const square = liveLayer("model")!.querySelector("[data-live-model3d-handle='se']")!;
    const corner = {
      x: Number(square.getAttribute("x")) + Number(square.getAttribute("width")) / 2,
      y: Number(square.getAttribute("y")) + Number(square.getAttribute("height")) / 2
    };
    for (const [what, at] of [
      ["resize", corner],
      ["move", { x: box.x, y: box.y + box.height / 2 }]
    ] as const) {
      const front = over === "a drawing" ? drawingAt(at, "front")
        : { ...createNativeArtGraphicObject(pageOf([]), at, "tool.art.rect")!, id: "front" };
      await remount(pageOf([model, front], ["model"]));
      await frames();
      const before = outlineOf("model");
      await press(wrapper("front"), at);
      await moveTo({ x: at.x + 30, y: at.y + 30 });
      await act(async () => { host.times.forEach(time => time.frame()); });
      await release({ x: at.x + 30, y: at.y + 30 });
      await frames();
      expect(selected(), what).toEqual(["model"]);
      expect(object("front"), what).toEqual(front);
      const after = outlineOf("model");
      if (what === "resize") expect(after.width).toBeGreaterThan(before.width + 10);
      else expect(after.x - before.x).toBeCloseTo(30, 0);
    }
  });

  // ── Out of date, said after the edit ──

  const editor = () => container.querySelector<HTMLInputElement>("[data-atom-label-editor]");
  async function typeLabel(molecule: MoleculeObject, label: string) {
    await tap(wrapper(molecule.id), atomPoint(molecule));
    const input = editor()!;
    for (let length = 1; length <= label.length; length += 1) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, label.slice(0, length));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(status()).not.toContain(OUTDATED_STATUS);
    }
    return input;
  }
  const toldOnce = (words: RegExp) => {
    expect(status()).toMatch(words);
    expect(status().split(OUTDATED_STATUS)).toHaveLength(2);
    expect(status().endsWith(OUTDATED_STATUS)).toBe(true);
  };

  it("says a model is out of date after what a finished edit says: a typed label, a nickname, a charge", async () => {
    const molecule = bare("caffeine", { show: "both" });
    for (const close of ["Enter", "click outside"]) {
      await remount(pageOf([molecule]), "tool.atom");
      const input = await typeLabel(molecule, "Si");
      if (close === "Enter") {
        await act(async () => {
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        });
      } else {
        // jsdom moves no focus for a press: the press, then the editor losing it, as in a browser.
        const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
        await tap(page(), { x: 40, y: 40 });
        await act(async () => { input.focus(); input.blur(); });
        focused.mockRestore();
      }
      expect(editor(), close).toBeNull();
      toldOnce(/Labeled atom Si/);
    }

    // A nickname, by its command on the atom under the pointer.
    await remount(pageOf([molecule]));
    await hover(wrapper(molecule.id), atomPoint(molecule));
    await command("atom.setHoveredLabel.Ph");
    toldOnce(/\S+.*\. /);

    await remount(pageOf([molecule]), "tool.plus");
    await hover(wrapper(molecule.id), atomPoint(molecule));
    await tap(wrapper(molecule.id), atomPoint(molecule));
    toldOnce(/\S+.*\. /);
  });

  it("says nothing of it when a typed label is given up with Escape", async () => {
    const molecule = bare("caffeine", { show: "both" });
    await mount(pageOf([molecule]), "tool.atom");
    const input = await typeLabel(molecule, "S");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(status()).not.toContain(OUTDATED_STATUS);
    expect(object(molecule.id).atoms).toEqual(molecule.atoms);
  });

  // ── The label press at another zoom ──

  it.each([[400, 4, 5], [50, 0.5, 12]])("measures a model's slack over a label in screen pixels at %i%%", async (percent, scale, gap) => {
    // A point on a drawn label, beyond its atom's circle, with a model's ball `gap` page units to its right.
    const drawing = drawingAt({ x: 300, y: 300 });
    const labelled = { ...drawing, atoms: drawing.atoms.map((atom, index) => index === 0 ? { ...atom, element: "COOH" } : atom) };
    const atom = atomPoint(labelled);
    const at = [...Array(80).keys()].flatMap(step => [1, -1].map(side => ({ x: atom.x + side * step, y: atom.y })))
      .find(point => {
        const found = nativeLabelPressTarget({ objects: [labelled] }, point, undefined, STORED_MODEL_HIT_SCREEN_PX);
        return found?.kind === "atom" && found.distanceToPointer > 10;
      })!;
    expect(at).toBeDefined();
    const model = bare("caffeine", { id: "model" });
    const leftmost = balls(model).reduce((a, b) => a.x - (a.radius ?? 0) < b.x - (b.radius ?? 0) ? a : b);
    const shifted = (dx: number): MoleculeObject => {
      const by = { x: at.x - leftmost.x + dx, y: at.y - leftmost.y };
      return { ...model, x: model.x + by.x, y: model.y + by.y, atoms: model.atoms.map(a => ({ ...a, x: a.x + by.x, y: a.y + by.y })) };
    };
    const reaches = (candidate: MoleculeObject, slack: number) => storedModelAtPoint([candidate], at, slack) !== undefined;
    let dx = 0;
    while (reaches(shifted(dx), gap)) dx += 0.5;
    const near = shifted(dx);
    expect(reaches(near, gap + 1)).toBe(true);

    await mount(pageOf([labelled, near]), "tool.bond");
    const { width, height } = snapshot().document.pages[0]!;
    await command(`view.zoomPercent.${percent}`);
    page().getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, width: width * scale, height: height * scale,
      right: width * scale, bottom: height * scale, toJSON: () => ({})
    });
    await hover(page(), { x: at.x * scale, y: at.y * scale });
    // Eight screen pixels are 2 page units at 400% (the model, 5 away, leaves the label) and 16 at 50% (it covers it).
    expect(wrapper(labelled.id).getAttribute("data-delete-hover-atom-id")).toBe(scale > 1 ? "a0" : null);
  });

  // ── A drag ends on what a press there would reach ──

  describe("a bond, a chain and a freeform bond let go on a model", () => {
    /** The drawing's leftmost atom at `at`, so that a drag from its left crosses nothing. */
    function under(at: Point) {
      const plain = drawingAt(at, "under");
      const leftmost = plain.atoms.reduce((a, b) => a.x <= b.x ? a : b);
      const dx = at.x - leftmost.x, dy = at.y - leftmost.y;
      return { ...plain, x: plain.x + dx, y: plain.y + dy, atoms: plain.atoms.map(atom => ({ ...atom, x: atom.x + dx, y: atom.y + dy })) };
    }
    const setup = () => {
      const model = bare("caffeine", { id: "model" });
      const ball = balls(model).reduce((a, b) => a.x <= b.x ? a : b);
      const at = { x: ball.x, y: ball.y };
      return { model, at, drawing: under(at) };
    };
    async function drag(from: Point, to: Point, target: Element) {
      await press(target, from);
      await moveTo({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
      await moveTo(to);
      await release(to);
    }
    const drawn = () => objects().filter(candidate => candidate.id !== "model");

    it.each([["a new bond", "tool.bond"], ["a chain", "tool.chain"]])("does not join %s to a covered atom", async (_, tool) => {
      const { model, at, drawing } = setup();
      // Two chain steps along the drag's axis end exactly on `at`.
      const bond = Math.hypot(drawing.atoms[1]!.x - drawing.atoms[0]!.x, drawing.atoms[1]!.y - drawing.atoms[0]!.y);
      const start = { x: at.x - (tool === "tool.chain" ? 2 * bond * Math.cos(Math.PI / 6) : 3 * bond), y: at.y };

      await mount(pageOf([drawing]), tool);
      await drag(start, at, page());
      expect(drawn(), status()).toHaveLength(1);
      expect((drawn()[0] as MoleculeObject).atoms.length).toBeGreaterThan(drawing.atoms.length);

      await remount(pageOf([drawing, model]), tool);
      await drag(start, at, page());
      expect(object("under")).toEqual(drawing);
      expect(status()).toBe(MODEL_COVERS_STATUS);
      // A chain stops short of the atom, as before any atom it can't join; a bond draws nothing.
      if (tool === "tool.bond") expect(drawn()).toHaveLength(1);
    });

    it.each([["a new bond", "tool.bond"], ["a chain", "tool.chain"]])("joins %s to a visible atom in front when a covered atom is nearer", async (_, tool) => {
      const { model, at, drawing: hidden } = setup();
      const front = drawingAt({ x: at.x + 4, y: at.y }, "front");
      const bond = Math.hypot(hidden.atoms[1]!.x - hidden.atoms[0]!.x, hidden.atoms[1]!.y - hidden.atoms[0]!.y);
      const start = { x: at.x - (tool === "tool.chain" ? 2 * bond * Math.cos(Math.PI / 6) : 3 * bond), y: at.y };
      await mount(pageOf([hidden, model, front]), tool);
      await drag(start, at, page());
      expect(object("front").atoms.length, status()).toBeGreaterThan(front.atoms.length);
      expect(object("under")).toEqual(hidden);
      expect(object("model")).toEqual(model);
      expect(status()).not.toBe(MODEL_COVERS_STATUS);
    });

    it.each([0, 5, 7, 22])("does not join a bond drawn from an atom to a covered one at %i degrees", async degrees => {
      const { model, at, drawing } = setup();
      const angle = degrees * Math.PI / 180;
      const sourceAt = (end: Point) => ({ x: end.x - 260 * Math.cos(angle), y: end.y - 260 * Math.sin(angle) });
      const source = drawingAt(sourceAt(at), "source");
      const from = atomPoint(source);

      await mount(pageOf([drawing, source]), "tool.bond");
      await drag(from, at, wrapper("source"));
      expect(drawn(), status()).toHaveLength(1);

      await remount(pageOf([drawing, source, model]), "tool.bond");
      await press(wrapper("source"), from);
      await moveTo(at);
      expect(container.querySelector(".native-freeform-bond-preview")).toBeNull();
      await release(at);
      expect(object("under")).toEqual(drawing);
      expect(object("source")).toEqual(source);
      expect(status()).toBe(MODEL_COVERS_STATUS);

      const free = { x: at.x + 100, y: at.y };
      const freeSource = drawingAt(sourceAt(free), "source");
      await remount(pageOf([drawing, freeSource, model]), "tool.bond");
      await drag(atomPoint(freeSource), free, wrapper("source"));
      expect(object("source").atoms.length).toBe(freeSource.atoms.length + 1);
      expect(object("under")).toEqual(drawing);
    });

    it("refuses a covered landing even with a visible atom nearby, and still joins a visible end or free paper", async () => {
      const { model, at, drawing: hidden } = setup();
      const source = drawingAt({ x: at.x - 260, y: at.y }, "source");
      const nearby = drawingAt({ x: at.x, y: at.y + 40 }, "nearby");
      const from = atomPoint(source);

      await mount(pageOf([hidden, source, model, nearby]), "tool.bond");
      await drag(from, at, wrapper("source"));
      expect(object("source")).toEqual(source);
      expect(object("under")).toEqual(hidden);
      expect(object("nearby")).toEqual(nearby);
      expect(status()).toBe(MODEL_COVERS_STATUS);

      const front = drawingAt({ x: at.x + 4, y: at.y }, "front");
      await remount(pageOf([hidden, source, model, front]), "tool.bond");
      await drag(from, at, wrapper("source"));
      expect(object("source").atoms.length).toBeGreaterThan(source.atoms.length);
      expect(object("under")).toEqual(hidden);

      const free = { x: at.x + 80, y: at.y };
      await remount(pageOf([hidden, source, model, nearby]), "tool.bond");
      await drag(from, free, wrapper("source"));
      expect(object("source").atoms.length).toBe(source.atoms.length + 1);
      expect(object("under")).toEqual(hidden);
      expect(object("nearby")).toEqual(nearby);
    });

    it("joins the molecule's own atom under its own model, in Both", async () => {
      // Both, with the model left over its own drawing.
      const whole = bare("caffeine", { id: "model" });
      const read = readModel3d(whole) as Extract<ReturnType<typeof readModel3d>, { status: "current" }>;
      const view = { ...structuredClone(read.model.view), offset: { x: 0, y: 0 } };
      const model = attachModel3d(pageOf([whole]), "model", { ...structuredClone(read.model), show: "both", view } as never)
        .pages[0]!.objects[0] as MoleculeObject;
      const at = model.atoms.map((_, index) => atomPoint(model, index))
        .find(point => storedModelAtPoint([model], point, 1))!;
      expect(at).toBeDefined();
      const source = drawingAt({ x: at.x - 260, y: at.y }, "source");
      await mount(pageOf([source, model]), "tool.bond");
      await drag(atomPoint(source), at, wrapper("source"));
      expect(objects(), status()).toHaveLength(1);
      expect(status()).not.toContain(MODEL_COVERS_STATUS);
    });
  });
});

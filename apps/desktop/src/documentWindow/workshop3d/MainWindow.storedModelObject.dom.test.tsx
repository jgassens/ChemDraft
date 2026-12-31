// @vitest-environment jsdom
// A molecule shown as its stored 3D model alone is an ordinary page object: the Select tool takes it whole by the
// model it shows, tools that edit drawings leave its hidden drawing alone, and its hidden marks are not there.
import { invoke } from "@tauri-apps/api/core";
import {
  createEmptyDocument, readModel3d, withoutModel3d, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { layoutStoredModel3d, shownStoredModel3d, storedModel3dOnPage } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime } from "../../model3d/liveModelTestKit";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import { MODEL_ONLY_EDIT_STATUS, NOT_FINISHED_STATUS } from "./useWorkshop3d";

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

function pageOf(objects: DocumentObject[]): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Stored model test", now: "2026-12-25T08:00:00.000Z", pageId: "page_1" });
  return { ...empty, pages: [{ ...storedModel3dPage(objects), id: "page_1" }], selection: { pageId: "page_1", objectIds: [] } };
}

/** The page points of a molecule's model balls, as the page draws them. */
const balls = (molecule: MoleculeObject) => layoutStoredModel3d(molecule, shownStoredModel3d(molecule)!)!.atoms;
const modelBounds = (molecule: MoleculeObject, objects: DocumentObject[] = [molecule]) =>
  storedModel3dOnPage(storedModel3dPage(objects))!.models.get(molecule)!.bounds;

function lonePair(molecule: MoleculeObject, id = "pair"): ElectronMarkObject {
  const atom = molecule.atoms.find(a => a.id === "a3")!;
  return { id, type: "electron-mark", markKind: "lone-pair", x: atom.x + 9, y: atom.y - 6, width: 12, height: 12, rotation: 0,
    style: {}, anchor: { kind: "atom", objectId: molecule.id, atomId: "a3" } };
}

/** A paper point inside the model's box, clear of every ball. */
function paperInModelBox(molecule: MoleculeObject) {
  const bounds = modelBounds(molecule);
  const atoms = balls(molecule);
  for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
    const point = { x: bounds.x + bounds.width * i / 20, y: bounds.y + bounds.height * j / 20 };
    if (atoms.every(atom => Math.hypot(atom.x - point.x, atom.y - point.y) > atom.radius + 14)) return point;
  }
  throw new Error("no paper inside the model's box");
}

describe("a molecule shown as its 3D model on the page", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const capture = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = 0;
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
  const selected = () => [...snapshot().selection.objectIds].sort();
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const click = (at: { x: number; y: number }, shiftKey = false) =>
    act(async () => { await bridge().click({ page: at }, { shiftKey }); });

  async function mount(initial: ChemDraftDocument, tool = "tool.select") {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: tool, initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    const { width, height } = initial.pages[0]!;
    page().getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
    await act(async () => { await Promise.resolve(); });
  }

  it("selects the whole molecule by its model, not by the paper in its box nor by its hidden drawing", async () => {
    const molecule = stored("caffeine", { settings: { hydrogens: "none" } });
    await mount(pageOf([molecule]));
    // The hidden drawing lies 130 units under the model; its atoms are not there to pick.
    await click(molecule.atoms[0]!);
    expect(selected()).toEqual([]);
    await click(paperInModelBox(molecule));
    expect(selected()).toEqual([]);
    await click(balls(molecule)[0]!);
    expect(selected()).toEqual([molecule.id]);
    expect(snapshot().selectedNativeMoleculePart).toBeUndefined();
    // It goes live with its box, as a selected model does.
    await vi.waitFor(() => expect(container.querySelector(`[data-workshop3d-live="${molecule.id}"]`)).not.toBeNull());
    // Nothing of the drawing was changed by the picks.
    expect((objects()[0] as MoleculeObject).atoms).toEqual(molecule.atoms);
  });

  it("is routed by its own hit area on the canvas, which is its drawn shape", async () => {
    const molecule = stored("caffeine", { settings: { hydrogens: "none" } });
    await mount(pageOf([molecule]));
    const wrapper = container.querySelector(`[data-object-id="${molecule.id}"]`) as HTMLElement;
    // The molecule's box takes no presses: only the model's catchers do.
    expect(wrapper.style.pointerEvents).toBe("none");
    expect(wrapper.querySelector("[data-model3d-layer]")).not.toBeNull();
    expect(wrapper.querySelectorAll("[data-model3d-hit]").length).toBeGreaterThan(0);
    const catcher = wrapper.querySelector("[data-model3d-hit]")!;
    const [ball] = balls(molecule);
    await act(async () => {
      for (const type of ["pointerdown", "pointerup"]) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerdown" ? 1 : 0,
          clientX: ball!.x, clientY: ball!.y });
        Object.defineProperties(event, { pointerId: { value: 3 }, pointerType: { value: "pen" }, isPrimary: { value: true } });
        catcher.dispatchEvent(event);
      }
    });
    expect(selected()).toEqual([molecule.id]);
  });

  it("drags the molecule, drawing and model together, from a press on the model", async () => {
    const molecule = stored("caffeine", { settings: { hydrogens: "none" } });
    await mount(pageOf([molecule]));
    const [ball] = balls(molecule);
    await act(async () => { await bridge().drag({ from: { page: ball! }, to: { page: { x: ball!.x + 40, y: ball!.y + 25 } }, steps: 6 }); });
    expect(selected()).toEqual([molecule.id]);
    const moved = objects()[0] as MoleculeObject;
    expect(moved.atoms[0]!.x - molecule.atoms[0]!.x).toBeCloseTo(40, 0);
    expect(moved.atoms[0]!.y - molecule.atoms[0]!.y).toBeCloseTo(25, 0);
    // The model moved with it and is still current.
    expect(readModel3d(moved).status).toBe("current");
    const after = modelBounds(moved);
    const before = modelBounds(molecule);
    expect(after.x - before.x).toBeCloseTo(40, 0);
    expect(after.y - before.y).toBeCloseTo(25, 0);
  });

  it("adds with Shift, takes the front-most of two models, and yields to a drawing drawn over it", async () => {
    const back = stored("caffeine", { id: "back", settings: { hydrogens: "none" } });
    const front = stored("caffeine", { id: "front", x: 303, y: 302, settings: { hydrogens: "none" } });
    const far = stored("caffeine", { id: "far", x: 650, settings: { hydrogens: "none" } });
    await mount(pageOf([back, front, far]));
    await click(balls(front)[0]!);
    expect(selected()).toEqual(["front"]);
    await click(balls(far)[0]!, true);
    expect(selected()).toEqual(["far", "front"]);

    // A plain drawing in front of a model wins where its atoms are; the model still wins on its own balls elsewhere.
    const model = stored("caffeine", { id: "model", settings: { hydrogens: "none" } });
    const ball = balls(model)[0]!;
    const drawing: MoleculeObject = {
      ...withoutModel3d(stored("caffeine", { id: "drawing", plain: true })),
      atoms: withoutModel3d(stored("caffeine", { plain: true })).atoms.map((atom, index) =>
        index === 0 ? { ...atom, x: ball.x, y: ball.y } : { ...atom, x: atom.x + 400 })
    };
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(pageOf([model, drawing]));
    await click(ball);
    expect(selected()).not.toContain("model");
    await click(balls(model)[3]!);
    expect(selected()).toEqual(["model"]);
  });

  it("is selected by a marquee around its model and not by one around its hidden drawing", async () => {
    const molecule = stored("caffeine", { settings: { hydrogens: "none" } });
    await mount(pageOf([molecule]));
    const xs = molecule.atoms.map(atom => atom.x), ys = molecule.atoms.map(atom => atom.y);
    const drawingBox = { left: Math.min(...xs) - 8, top: Math.min(...ys) - 8, right: Math.max(...xs) + 8, bottom: Math.max(...ys) + 8 };
    const model = modelBounds(molecule);
    // The model sits clear of the drawing in this fixture.
    expect(model.y + model.height).toBeLessThan(drawingBox.top);
    await act(async () => {
      await bridge().drag({ from: { page: { x: drawingBox.left, y: drawingBox.top } },
        to: { page: { x: drawingBox.right, y: drawingBox.bottom } }, steps: 4 });
    });
    expect(selected()).toEqual([]);
    expect(snapshot().selectedNativeMoleculePart).toBeUndefined();
    await act(async () => {
      await bridge().drag({ from: { page: { x: model.x - 6, y: model.y - 6 } },
        to: { page: { x: model.x + model.width + 6, y: model.y + model.height + 6 } }, steps: 4 });
    });
    expect(selected()).toEqual([molecule.id]);
  });

  it("leaves the hidden drawing to tools that edit drawings, and says how to edit it", async () => {
    const molecule = stored("caffeine", { settings: { hydrogens: "none" } });
    const initial = pageOf([molecule]);
    for (const tool of ["tool.bond", "tool.eraser", "tool.atom"]) {
      await mount(initial, tool);
      const before = objects();
      await click(balls(molecule)[0]!);
      expect(objects(), tool).toEqual(before);
      expect(status(), tool).toBe(MODEL_ONLY_EDIT_STATUS);
      // A drag over the hidden drawing's atoms with the eraser takes nothing either.
      await act(async () => {
        await bridge().drag({ from: { page: { x: molecule.atoms[0]!.x - 20, y: molecule.atoms[0]!.y - 20 } },
          to: { page: { x: molecule.atoms[0]!.x + 20, y: molecule.atoms[0]!.y + 20 } }, steps: 3 });
      });
      expect((objects().find(object => object.id === molecule.id) as MoleculeObject).atoms, tool).toEqual(molecule.atoms);
      await act(async () => root.unmount());
      root = createRoot(container);
    }
  });

  // ── A drawing that is not shown is blank page to every drawing tool and key ──

  /** The page as it stands after `act` with `tool`, every object of it, with `molecule` selected. */
  async function afterTool(tool: string, list: DocumentObject[], act_: () => Promise<unknown>, selectedIds: string[]) {
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount({ ...pageOf(list), selection: { pageId: "page_1", objectIds: selectedIds } }, tool);
    await act_();
    return objects();
  }

  /** What a click adds to a page with a hidden drawing is what it adds to the same page without that molecule. */
  async function likeBlankPage(tool: string, act_: () => Promise<unknown>, molecule: MoleculeObject) {
    const added = (await afterTool(tool, [molecule], act_, [molecule.id])).filter(object => object.id !== molecule.id);
    expect(objects().find(object => object.id === molecule.id), "the hidden drawing").toEqual(molecule);
    // Object ids count the page's objects; a mark beside a hidden atom is also stored as floating, which looks no different.
    const seen = ({ id: _id, ...object }: DocumentObject) => ({ ...object, atomAssociation: undefined, pairId: undefined });
    expect(added.map(seen)).toEqual((await afterTool(tool, [], act_, [])).map(seen));
    return added;
  }

  const hiddenCaffeine = () => stored("caffeine", { settings: { hydrogens: "none" } });

  it.each(["tool.bond", "tool.doubleBond", "tool.tripleBond", "tool.wedgeBond", "tool.hashedBond", "tool.wavyBond",
    "tool.boldBond", "tool.dashedBond", "tool.dativeBond"])(
    "%s clicked at or beside a hidden atom of the selected molecule draws a new separate bond", async tool => {
      const molecule = hiddenCaffeine();
      for (const atom of [molecule.atoms[0]!, molecule.atoms.at(-1)!]) {
        for (const at of [atom, { x: atom.x + 5, y: atom.y + 3 }]) {
          const added = await likeBlankPage(tool, () => click(at), molecule);
          expect(added, `${tool} at ${atom.id}`).toHaveLength(1);
          expect((added[0] as MoleculeObject).atoms).toHaveLength(2);
        }
      }
    });

  it.each(["tool.bond", "tool.wedgeBond", "tool.chain", "tool.chainFlexible", "tool.benzene", "tool.cyclohexane", "tool.eraser", "tool.atom",
    "tool.plus", "tool.minus", "tool.radical", "tool.radicalCation", "tool.lonePair", "tool.mechanismArrow",
    "tool.sOrbital", "tool.pOrbital", "tool.lobe", "tool.squareBracket", "tool.reactionArrow", "tool.symbol"])(
    "%s treats a hidden drawing as blank page: click, drag from it and drag onto it", async tool => {
      const molecule = hiddenCaffeine();
      const atom = molecule.atoms[0]!;
      const bond = molecule.bonds[0]!;
      const ends = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.find(candidate => candidate.id === id)!);
      const middle = { x: (ends[0]!.x + ends[1]!.x) / 2, y: (ends[0]!.y + ends[1]!.y) / 2 };
      const away = { x: atom.x - 70, y: atom.y + 60 };
      const hover = (at: { x: number; y: number }) => act(async () => { bridge().pointerMove({ page: at }); });
      const drag = (from: { x: number; y: number }, to: { x: number; y: number }) =>
        act(async () => { await bridge().drag({ from: { page: from }, to: { page: to }, steps: 4 }); });
      for (const gesture of [
        async () => { await hover(atom); await click(atom); },
        async () => { await hover(middle); await click(middle); },
        async () => { await hover(atom); await drag(atom, away); },
        async () => { await hover(away); await drag(away, atom); }
      ]) await likeBlankPage(tool, gesture, molecule);
    });

  it("leaves a hidden drawing to the hover keys, with its molecule selected", async () => {
    const molecule = hiddenCaffeine();
    const atom = molecule.atoms[0]!;
    const bond = molecule.bonds[0]!;
    const ends = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.find(candidate => candidate.id === id)!);
    const middle = { x: (ends[0]!.x + ends[1]!.x) / 2, y: (ends[0]!.y + ends[1]!.y) / 2 };
    for (const tool of ["tool.select", "tool.bond"]) {
      for (const [at, keys] of [[atom, ["n", "o", "1", "2", "+", "-", "."]], [middle, ["1", "2", "3", "w", "h", "a"]]] as const) {
        for (const key of keys) {
          await afterTool(tool, [molecule], async () => {
            await act(async () => { bridge().pointerMove({ page: at }); });
            await act(async () => {
              window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
            });
          }, [molecule.id]);
          expect(objects().find(object => object.id === molecule.id), `${tool} ${key}`).toEqual(molecule);
        }
      }
    }
  });

  it.each(["Delete", "Backspace"])("%s over a hidden atom takes the selected molecule whole, never an atom", async key => {
    const molecule = hiddenCaffeine();
    const left = await afterTool("tool.select", [molecule], async () => {
      await act(async () => { bridge().pointerMove({ page: molecule.atoms[0]! }); });
      await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    }, [molecule.id]);
    expect(left).toEqual([]);
  });

  it("types an element beside a hidden atom as a new atom, not as that atom's label", async () => {
    const molecule = hiddenCaffeine();
    const atom = molecule.atoms[0]!;
    await mount({ ...pageOf([molecule]), selection: { pageId: "page_1", objectIds: [molecule.id] } }, "tool.text");
    await click(atom);
    const editor = container.querySelector<HTMLTextAreaElement>(".text-object-editor")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, "N");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await command("tool.select");
    await act(async () => { editor.blur(); await Promise.resolve(); });
    expect(objects().find(object => object.id === molecule.id)).toEqual(molecule);
    const added = objects().filter(object => object.id !== molecule.id);
    expect(added.map(object => object.type === "molecule" ? object.atoms.map(a => a.element) : object.type)).toEqual([["N"]]);
  });

  it("leaves a mark dragged onto a hidden atom floating there", async () => {
    const molecule = hiddenCaffeine();
    const atom = molecule.atoms[0]!;
    const mark: ElectronMarkObject = { id: "plus", type: "electron-mark", markKind: "charge", charge: 1, x: 80, y: 420,
      width: 12, height: 12, rotation: 0, style: {}, anchor: { kind: "point", point: { x: 86, y: 426 } } };
    await mount(pageOf([molecule, mark]));
    const dispatch = (target: Element, type: string, x: number, y: number) => act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
        clientX: x, clientY: y });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
    await dispatch(container.querySelector('[data-object-id="plus"]')!, "pointerdown", 86, 426);
    await dispatch(page(), "pointermove", 160, 400);
    await dispatch(page(), "pointermove", atom.x + 2, atom.y);
    await dispatch(page(), "pointerup", atom.x + 2, atom.y);
    const moved = objects().find(object => object.id === "plus") as ElectronMarkObject;
    expect(moved.x + moved.width / 2).toBeCloseTo(atom.x + 2, 0);
    expect(moved.anchor.kind).toBe("point");
    expect(objects().find(object => object.id === molecule.id)).toEqual(molecule);
  });

  it("in Both keeps the drawing as always and takes the whole molecule from its model", async () => {
    const molecule = stored("caffeine", { show: "both", settings: { hydrogens: "none" } });
    // What a click on each of the drawing's atoms and bonds picks without any model.
    const atom = (id: string) => molecule.atoms.find(candidate => candidate.id === id)!;
    const places = [
      ...molecule.atoms.map(({ id, x, y }) => ({ x, y, catcher: `.native-atom-hit-target[data-atom-id="${id}"]` })),
      ...molecule.bonds.map(bond => ({
        x: (atom(bond.fromAtomId).x + atom(bond.toAtomId).x) / 2, y: (atom(bond.fromAtomId).y + atom(bond.toAtomId).y) / 2,
        catcher: `.native-bond-hit-target[data-bond-id="${bond.id}"]`
      }))
    ];
    // The press goes to the catcher the drawing renders for the part, as the browser hands it over (a bond's catcher is cut
    // short at a label, so a press at its middle on the molecule's box alone would be a press on bare paper); an atom drawn
    // bare has none, and its press goes to the molecule's own box.
    const press = (at: { x: number; y: number; catcher: string }) => act(async () => {
      const wrapper = container.querySelector(`[data-object-id="${molecule.id}"]`)!;
      const target = wrapper.querySelector(at.catcher) ?? wrapper;
      for (const type of ["pointerdown", "pointerup"]) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
          buttons: type === "pointerdown" ? 1 : 0, clientX: at.x, clientY: at.y });
        Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
        target.dispatchEvent(event);
      }
    });
    const picks = async () => {
      const out: unknown[] = [];
      for (const at of places) {
        await click({ x: 5, y: 5 });
        await press(at);
        out.push({ selected: selected(), part: snapshot().selectedNativeMoleculePart });
      }
      return out;
    };
    await mount(pageOf([withoutModel3d(molecule)]));
    const plain = await picks();
    expect(plain.map(pick => (pick as { part?: { kind: string } }).part?.kind)).toEqual(
      [...molecule.atoms.map(() => "atom"), ...molecule.bonds.map(() => "bond")]);
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(pageOf([molecule]));
    expect(await picks()).toEqual(plain);
    await click(balls(molecule)[0]!);
    expect(selected()).toEqual([molecule.id]);
    expect(snapshot().selectedNativeMoleculePart).toBeUndefined();
  });

  it("is picked where its turned model is drawn", async () => {
    const molecule = { ...stored("caffeine", { settings: { hydrogens: "none" } }), rotation: 90 };
    await mount(pageOf([molecule]));
    await click(balls(molecule)[2]!);
    expect(selected()).toEqual([molecule.id]);
  });

  it("opens the molecule's menu from its model, and none of its hidden drawing's parts", async () => {
    const molecule = stored("caffeine", { settings: { hydrogens: "none" } });
    await mount(pageOf([molecule]));
    const [ball] = balls(molecule);
    await act(async () => {
      page().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: ball!.x, clientY: ball!.y }));
    });
    await vi.waitFor(() => expect(container.querySelector('[aria-label="Object layer options"]')).not.toBeNull());
    expect(selected()).toEqual([molecule.id]);
    expect(snapshot().selectedNativeMoleculePart).toBeUndefined();
  });

  it("leaves out the marks hidden with its drawing, and deletes as any object", async () => {
    const molecule = stored("caffeine", { settings: { hydrogens: "none" } });
    await mount(pageOf([molecule, lonePair(molecule)]));
    expect(container.querySelector('[data-object-id="pair"]')).toBeNull();
    await click(balls(molecule)[0]!);
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true })));
    await vi.waitFor(() => expect(objects().some(object => object.id === molecule.id)).toBe(false));
  });

  it("is taken by Select All and copied, pasted and duplicated as a molecule with its model", async () => {
    const molecule = stored("caffeine", { settings: { hydrogens: "none" } });
    await mount(pageOf([molecule]));
    await command("edit.selectAll");
    expect(selected()).toEqual([molecule.id]);
    await command("layout.duplicate");
    await vi.waitFor(() => expect(objects()).toHaveLength(2));
    const copy = objects().find(object => object.id !== molecule.id) as MoleculeObject;
    expect(readModel3d(copy).status).toBe("current");
  });

  const unmodeled = () => withoutModel3d(stored("caffeine", { settings: { hydrogens: "none" } })) as MoleculeObject;

  /** A selection box around the lower half of a molecule's atoms: a part, not the molecule. With Shift, added. */
  async function box(molecule: MoleculeObject, shiftKey = false) {
    const xs = molecule.atoms.map(atom => atom.x), ys = molecule.atoms.map(atom => atom.y).sort((a, b) => a - b);
    await act(async () => { await bridge().drag({
      from: { page: { x: Math.min(...xs) - 30, y: ys[ys.length >> 1]! + 3 } },
      to: { page: { x: Math.max(...xs) + 30, y: ys.at(-1)! + 30 } }, steps: 6, shiftKey
    }); });
    expect(snapshot().selectedNativeMoleculePart).toBeDefined();
  }

  /** Draws the live model's frames; its shape stops moving only when `converge` is set. */
  async function animate(converge = true) {
    for (let n = 0; n < 6; n += 1) await act(async () => {
      host.times.forEach(time => time.frame(n * 1000));
      if (converge && n === 3) host.sessions.forEach(session => session.converge());
      await new Promise(resolve => setTimeout(resolve, 5));
    });
  }

  it.each(["structure.openInteractive3d", "structure.model3d.showBoth"])(
    "takes the whole molecule of a boxed part for %s", async commandId => {
      const molecule = unmodeled();
      await mount(pageOf([molecule]));
      await box(molecule);
      expect(selected()).toEqual([]);
      await command(commandId);
      await animate();
      expect(readModel3d(objects()[0] as MoleculeObject).status).toBe("current");
      // In Both the drawing stays on the page, so its boxed part stays selected.
      if (commandId === "structure.model3d.showBoth") {
        expect(snapshot().selectedNativeMoleculePart).toBeDefined();
      } else {
        expect(selected()).toEqual([molecule.id]);
        expect(snapshot().selectedNativeMoleculePart).toBeUndefined();
      }
    });

  it.each(["structure.openInteractive3d", "structure.model3d.showBoth"])(
    "refuses parts of two molecules for %s", async commandId => {
      const first = unmodeled();
      const second = { ...first, id: "other", x: first.x + 200,
        atoms: first.atoms.map(atom => ({ ...atom, x: atom.x + 200 })) };
      await mount(pageOf([first, second]));
      await box(first);
      await box(second, true);
      // Both hold a part: each molecule has its own highlighted atoms.
      for (const { id } of [first, second]) {
        expect(container.querySelector(`[data-object-chrome="${id}"] [data-selected-atom-id]`)).not.toBeNull();
      }
      await command(commandId);
      await animate();
      expect(status()).toBe("Select a single structure for 3D Workshop");
      expect(container.querySelector("[data-live-model3d='model']")).toBeNull();
      expect(objects().map(object => readModel3d(object as MoleculeObject).status)).toEqual(["none", "none"]);
    });

  it("ends a boxed part's unfinished model at a click on empty paper", async () => {
    const molecule = unmodeled();
    await mount(pageOf([molecule]));
    await box(molecule);
    await command("structure.openInteractive3d");
    await animate(false);
    expect(selected()).toEqual([molecule.id]);
    await click({ x: 10, y: 10 });
    expect(status()).toContain(NOT_FINISHED_STATUS);
    expect(readModel3d(objects()[0] as MoleculeObject).status).toBe("none");
  });

  it("offers 3D Workshop in the first menu on one of two molecules whose parts were selected", async () => {
    const first = unmodeled();
    const second = { ...first, id: "other", x: first.x + 200,
      atoms: first.atoms.map(atom => ({ ...atom, x: atom.x + 200 })) };
    await mount(pageOf([first, second]));
    await box(first);
    await box(second, true);
    const rightClick = (at: { x: number; y: number }) => act(async () => {
      container.querySelector(`[data-object-id="${first.id}"]`)!.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button: 2
      }));
    });
    const menu = () => container.querySelector("[aria-label='Object layer options']")?.textContent;
    // The topmost atom is outside the boxed lower half.
    await rightClick(first.atoms.reduce((top, atom) => atom.y < top.y ? atom : top));
    expect(menu()).toContain("3D Workshop");
  });
});

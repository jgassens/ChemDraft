// @vitest-environment jsdom
// A 3D model that is not selected, edited as the flat drawing is (try-out, `?edit3d=1`), through the real MainWindow with real
// pointer moves and key events: what is under the pointer lights (the page says where, the model's own picks say what), and a
// Delete or an element key acts on exactly that at the first press, whatever is selected, in one Undo step. The live models
// run on the fake engine and a clock the test turns by hand.
import { invoke } from "@tauri-apps/api/core";
import {
  createEmptyDocument, readModel3d, withModel3d, type ChemDraftDocument, type MoleculeObject
} from "@chemdraft/chem-core";
import { layoutStoredModel3d, shownStoredModel3d } from "@chemdraft/layout-engine";
import { selectDocumentObjects, groupSelectedDocumentObjects, commitNativeAtomLabelTarget, normalizeCommittedDocument } from "../../documentWorkflow";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import type { EditTools } from "../../model3d/edit/editEngine";
import { coneShape, fakeTools } from "../../model3d/edit/editTestKit";
import { MODEL_SELECTED } from "../../model3d/edit/editWords";
import { MODEL_ONLY_EDIT_STATUS } from "./useWorkshop3d";
import { buildModel3dRecordFromSession } from "../../model3d/record";
import { model3dDrawingView } from "../../model3d/view";
import { installDomRdkitLoader } from "../../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  tools: undefined as EditTools | undefined
}));

vi.mock("../../dialogs/dialogTransport", async original => ({
  ...await original<typeof import("../../dialogs/dialogTransport")>(),
  nativeDialogTransport: {
    subscribe: async () => () => undefined, open: async () => ({ hostId: "host", windowLabel: "dialog" }),
    publish: async () => undefined, close: async () => undefined
  }
}));
vi.mock("../../plugins/pluginPanelInputFocus", () => ({
  installPluginPanelInputFocus: () => () => undefined, listenPanelDeactivation: () => () => undefined
}));
vi.mock("../../plugins/pluginPanelPointerFeed", () => ({ installPluginPanelPointerFeed: () => () => undefined }));
vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("../../model3d/edit/pageTools", () => ({ pageEditTools: () => host.tools! }));
vi.mock("../../model3d", async original => {
  const actual = await original<typeof import("../../model3d")>();
  return {
    ...actual,
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        const time = manualTime();
        host.times.push(time);
        super({
          ...options, clock: time.clock, scheduleFrame: time.schedule, firstShape: coneFirstShape,
          openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
        });
      }
    }
  };
});
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => false,
  listenForQuitFlushRequest: async () => () => undefined, listenForQuitPromptRequest: async () => () => undefined,
  listenForQuitSettings: async () => () => undefined, setQuitPromptEnabled: async () => undefined,
  loadAskToSaveBeforeQuit: () => true, prepareQuitPrompt: async () => true, resumeQuitAfterPrompt: async () => true,
  reportQuitPromptShowing: async () => true, cancelQuit: async () => "cancelled",
  loadDocumentSession: async () => undefined, saveDocumentSession: async () => {},
  loadToolsetLayoutState: async () => undefined, listToolsetWindowStates: async () => [], setToolbarsMenu: async () => {}
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn()
}));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

const UNITS = 20;
const A = "mol_a";
const B = "mol_b";
const C = "mol_c";

async function coneFirstShape(asked: { molecule: MoleculeObject }) {
  const coords = Float64Array.from(asked.molecule.atoms.flatMap(atom => [atom.x / UNITS, -atom.y / UNITS, 0]));
  const cone = await coneShape(asked.molecule, [...coords]);
  return {
    status: "ready" as const,
    shape: {
      source: "embedded" as const, coords, givenHydrogens: { coords: cone.hydrogens, parents: [...cone.hydrogenParents] },
      view: model3dDrawingView({ rotation: quatFromAxisAngle([1, 0.2, 0], 0.3), unitsPerAngstrom: UNITS, offset: { x: 0, y: 0 } })
    }
  };
}

/** A zigzag chain of `elements`, 26 page units apart, its left end at (x, y), with ids as a real document has them. */
function chain(id: string, x: number, y: number, elements = ["C", "C", "C"]): MoleculeObject {
  const atomId = (i: number) => `${id}_atom_00${i + 1}`;
  return {
    id, type: "molecule", x, y, width: 26 * (elements.length - 1), height: 15, rotation: 0, style: {}, structureFormat: "molfile-v2000", structure: "",
    atoms: elements.map((element, i) => ({ id: atomId(i), element, x: x + 26 * i, y: i % 2 ? y : y + 15, formalCharge: 0 })),
    bonds: elements.slice(1).map((_, i) => ({ id: `${id}_bond_00${i + 1}`, fromAtomId: atomId(i), toAtomId: atomId(i + 1), order: "single" as const })),
    superatoms: [], rGroups: []
  };
}

/** `molecule` with a stored model of its own, shown in 3D: the drawing lifted a little out of the page. */
async function modeled(molecule: MoleculeObject): Promise<MoleculeObject> {
  const middle = { x: molecule.x + molecule.width / 2, y: molecule.y + molecule.height / 2 };
  const coords = molecule.atoms.flatMap((atom, i) => [(atom.x - middle.x) / UNITS, (middle.y - atom.y) / UNITS, i % 2 ? 0.2 : -0.2]);
  const shape = await coneShape(molecule, coords);
  return withModel3d(molecule, buildModel3dRecordFromSession({
    molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape,
    view: model3dDrawingView({ rotation: quatFromAxisAngle([0, 1, 0], 0.2), unitsPerAngstrom: UNITS, offset: { x: 0, y: 0 } }), show: "3d"
  }));
}

function drawing(objects: ChemDraftDocument["pages"][number]["objects"], selected: string[] = []): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Unselected models", now: "2026-12-31T08:00:00.000Z", pageId: "p" });
  return { ...empty, pages: [{ ...empty.pages[0]!, objects }], selection: { pageId: "p", objectIds: selected } };
}

/** A caption lying over `at`, a shape of the page in front of whatever is under it. */
const caption = (id: string, at: { x: number; y: number }) =>
  ({ id, type: "text", x: at.x - 60, y: at.y - 12, width: 120, height: 24, rotation: 0, style: {}, text: "caption", spans: [] }) as unknown as MoleculeObject;

/** Where the page draws atom `index` of `molecule`'s stored model. */
const ball = (molecule: MoleculeObject, index: number) => {
  const found = layoutStoredModel3d(molecule, shownStoredModel3d(molecule)!)!.atoms.find(atom => atom.id === String(index))!;
  return { x: found.x, y: found.y };
};
const between = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const OFF = { x: 700, y: 700 };

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

beforeAll(async () => {
  installDomRdkitLoader(setRdkitModuleLoader);
  await ensureRdkit();
}, 120_000);
afterAll(() => resetRdkitForTesting());

describe("a 3D model that is not selected, edited as the flat drawing is (try-out)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture, has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = 0;
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); }, clear: () => stored.clear(), key: () => null, length: 0
    });
    host.tools = fakeTools().tools;
    actEnvironment = { had: "IS_REACT_ACT_ENVIRONMENT" in globalThis, value: (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT };
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    vi.mocked(invoke).mockReset().mockImplementation(async name =>
      name === "engine3d_status" ? { available: true, source: "bundled", logEnabled: false } : undefined);
    window.history.replaceState(null, "", "/?agentBridge=1&edit3d=1");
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
  const molecule = (id: string) => snapshot().pages[0]!.objects.find(candidate => candidate.id === id) as MoleculeObject | undefined;
  const atomCount = (id: string) => molecule(id)?.atoms.length;
  const elements = (id: string) => molecule(id)?.atoms.map(atom => atom.element).join("");
  const pages = () => JSON.stringify(snapshot().pages);
  const command = (commandId: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(commandId); });
  const menuCommand = (commandId: string) => act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const frames = (ms = 16) => host.times.forEach(time => time.frame(ms));
  const live = (id: string) => container.querySelector(`[data-workshop3d-live='${id}']`);
  const lit = (selector: string) => container.querySelectorAll(`[data-workshop3d-stored-light] ${selector}`).length;
  const anyLight = () => container.querySelectorAll("[data-workshop3d-stored-light]").length;

  async function mount(initial: ChemDraftDocument, tool: string) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: tool, initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    const { width, height } = initial.pages[0]!;
    const rect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
    page().getBoundingClientRect = rect;
    // The workspace the pointer rests in: what looks again at the resting pointer (an Undo, a zoom) reads it.
    container.querySelector(".canvas-region")!.getBoundingClientRect = rect;
    await act(async () => { await Promise.resolve(); });
  }

  function pointer(type: string, at: { x: number; y: number }, on: Element = page()) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointermove" || type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    on.dispatchEvent(event);
    if (type === "pointerup") on.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
  }
  /** The pointer at `at`, on `on`: the element the browser says is under it. */
  const point = (at: { x: number; y: number }, on: Element = page()) => act(async () => { pointer("pointermove", at, on); frames(); });
  async function key(name: string, repeat = false) {
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, repeat, bubbles: true, cancelable: true })); });
  }
  const keyUp = (name: string) => act(async () => { document.body.dispatchEvent(new KeyboardEvent("keyup", { key: name, bubbles: true, cancelable: true })); });
  async function click(at: { x: number; y: number }) {
    await point(at);
    await act(async () => pointer("pointerdown", at));
    await act(async () => pointer("pointerup", at));
  }
  async function until(done: () => boolean, rounds = 300) {
    for (let round = 0; round < rounds && !done(); round += 1) {
      await act(async () => { frames(); host.sessions.forEach(each => each.converge()); await new Promise(resolve => setTimeout(resolve, 2)); });
    }
    expect(done(), `status line: ${status()}`).toBe(true);
    await act(async () => { frames(300); frames(); await settle(); });
  }
  async function idle(rounds = 20) {
    for (let round = 0; round < rounds; round += 1) {
      await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
    }
  }
  /** One Undo brings the edit back, digit for digit. */
  async function undoesTo(before: string) {
    await point(OFF);
    await command("edit.undo");
    expect(pages()).toBe(before);
  }

  it("lights the atom and the bond under the pointer in the live look, and the Eraser's in red, and turns it off again", async () => {
    const [a, b] = [await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))];
    await mount(drawing([a, b]), "tool.select");
    const [first, second] = [ball(b, 0), ball(b, 1)];
    await point(first);
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
    await point(between(first, second));
    expect(lit("[data-live-model3d-bond='lit']")).toBe(1);
    expect(lit("[data-live-model3d-lit]")).toBe(0);
    await point(OFF);
    expect(anyLight()).toBe(0);
    // A button going down, and the pointer leaving, turn it off; another tool looks again where the pointer rests.
    await point(first);
    expect(anyLight()).toBe(1);
    await act(async () => pointer("pointerdown", OFF));
    expect(anyLight()).toBe(0);
    await act(async () => pointer("pointerup", OFF));
    await point(first);
    // The pointer leaves the page: the browser's pointerout to nothing, which is what React's leave handler hears.
    await act(async () => { page().dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: null })); });
    expect(anyLight()).toBe(0);
    await menuCommand("tool.bond");
    await point(first);
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
    await menuCommand("tool.eraser");
    // The resting pointer is looked at again for the new tool, as the flat drawing's hover is: the Eraser's light, at once.
    expect(lit("[data-live-model3d-lit]")).toBe(0);
    expect(lit("[data-live-model3d-erase='atom']")).toBe(1);
    await point(first);
    expect(lit("[data-live-model3d-erase='atom']")).toBe(1);
    await point(between(first, second));
    expect(lit("[data-live-model3d-erase='bond']")).toBe(1);
    await menuCommand("tool.select");
    // The pointer rests on the bond: the Select arrow's light for it, in the live look.
    expect(lit("[data-live-model3d-erase]")).toBe(0);
    expect(lit("[data-live-model3d-bond='lit']")).toBe(1);
    await point(first);
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
    // Nothing of it selected or live yet.
    expect(live(B)).toBeNull();
    expect(snapshot().selection.objectIds).toEqual([]);
  });

  it("takes an end atom with Delete at the first press with nothing selected, and one Undo brings it back", async () => {
    const [a, b] = [await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))];
    await mount(drawing([a, b]), "tool.select");
    const before = pages();
    await point(ball(b, 2));
    await key("Delete");
    await until(() => atomCount(B) === 2);
    expect(atomCount(A)).toBe(3);
    expect(snapshot().selection.objectIds).toEqual([B]);
    expect(status()).not.toBe(MODEL_SELECTED);
    expect(status()).toContain("Erased");
    expect(readModel3d(molecule(B)!).status).toBe("current");
    await undoesTo(before);
  });

  it("takes only that atom with another molecule selected, which stays, and after Select All", async () => {
    const [flat, b, c] = [chain(A, 100, 200), await modeled(chain(B, 230, 85)), await modeled(chain(C, 400, 85))];
    await mount(drawing([flat, b, c], [A]), "tool.bond");
    const before = pages();
    await point(ball(b, 2));
    await key("Delete");
    await until(() => atomCount(B) === 2);
    expect(molecule(A)).toEqual(flat);
    expect(atomCount(C)).toBe(3);
    await idle();
    await undoesTo(before);
    await command("edit.selectAll");
    expect(snapshot().selection.objectIds).toHaveLength(3);
    await point(ball(c, 2));
    await key("Delete");
    await until(() => atomCount(C) === 2);
    expect(atomCount(B)).toBe(3);
    expect(molecule(A)).toEqual(flat);
  });

  it("changes the element with an element key at the first press, and cuts a bond with Delete", async () => {
    const [b, c] = [await modeled(chain(B, 230, 85)), await modeled(chain(C, 400, 85, ["C", "C", "C", "C"]))];
    await mount(drawing([b, c]), "tool.bond");
    const before = pages();
    await point(ball(b, 2));
    await key("n");
    await until(() => elements(B) === "CCN");
    expect(status()).toBe("C3 is nitrogen now");
    await idle();
    await undoesTo(before);
    await point(between(ball(c, 1), ball(c, 2)));
    await key("Delete");
    await until(() => molecule(C)!.bonds.length === 2);
    expect(atomCount(C)).toBe(4);
    expect(status()).toContain("Cut in two");
  });

  it("leaves Delete to a flat atom in front of the model, and lights nothing there", async () => {
    const b = await modeled(chain(B, 230, 85));
    // A flat molecule lying over atom 0 of the model; its end atom is the one the pointer is on.
    const over = ball(b, 0);
    const flat = chain(A, over.x, over.y - 15);
    await mount(drawing([b, flat]), "tool.select");
    await point(over);
    expect(anyLight()).toBe(0);
    await key("Delete");
    await until(() => atomCount(A) === 2);
    expect(atomCount(B)).toBe(3);
  });

  it("leaves Delete on blank paper to the selected molecule, as before", async () => {
    const [a, b] = [await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))];
    await mount(drawing([a, b], [B]), "tool.select");
    await idle();
    expect(live(B)).not.toBeNull();
    await point(OFF);
    await key("Delete");
    await idle();
    expect(molecule(B)).toBeUndefined();
    expect(atomCount(A)).toBe(3);
  });

  it("takes the atom selected in the flat drawing first with Delete, not the atom of the model under the pointer", async () => {
    const [flat, b] = [chain(A, 100, 200), await modeled(chain(B, 230, 85))];
    await mount(drawing([flat, b]), "tool.select");
    // A click on an atom of the flat drawing selects that atom (a part).
    const end = flat.atoms[2]!;
    // Pressed on the drawing's own element, as a press on it reaches it.
    const on = (type: string) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: end.x, clientY: end.y });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      (container.querySelector(`[data-object-id='${A}']`) ?? page()).dispatchEvent(event);
    };
    await point(end);
    await act(async () => on("pointerdown"));
    await act(async () => on("pointerup"));
    await point(ball(b, 2));
    await key("Delete");
    await idle();
    expect(atomCount(A)).toBe(2);
    expect(atomCount(B)).toBe(3);
  });

  it("takes one atom for a Delete held with repeats, and two for two quick presses that each need their turn", async () => {
    const [b, c] = [await modeled(chain(B, 230, 85, ["C", "C", "C", "C"])), await modeled(chain(C, 400, 85, ["C", "C", "O"]))];
    await mount(drawing([b, c]), "tool.select");
    await point(ball(b, 3));
    await key("Delete");
    for (let k = 0; k < 4; k += 1) await key("Delete", true);
    await until(() => atomCount(B) === 3);
    await idle();
    expect(atomCount(B)).toBe(3);
    await keyUp("Delete");
    // The oxygen becomes a carbon at the first Delete and goes at the second, pressed before the model is live.
    await point(ball(c, 2));
    await key("Delete");
    await key("Delete");
    await until(() => atomCount(C) === 2);
    expect(elements(C)).toBe("CC");
  });

  it("takes the Eraser's first click on a model that was never live, after another model was edited, in one Undo step", async () => {
    const models = [await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85)), await modeled(chain(C, 400, 85))];
    await mount(drawing(models), "tool.eraser");
    // The first model goes live and is edited: the window's commit makes every molecule a new object, and the selection change
    // that follows does so again. The click on the next model, which was never live, is not lost to that.
    await click(ball(models[1]!, 2));
    await until(() => atomCount(B) === 2);
    await idle();
    const afterFirst = pages();
    await click(ball(models[2]!, 2));
    await until(() => atomCount(C) === 2);
    expect(atomCount(A)).toBe(3);
    expect(atomCount(B)).toBe(2);
    expect(status()).not.toBe(MODEL_SELECTED);
    await undoesTo(afterFirst);
  });

  it("keeps the light on a resting pointer through Select All, and Delete then takes that atom only", async () => {
    const [a, b, c] = [await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85)), await modeled(chain(C, 400, 85))];
    await mount(drawing([a, b, c]), "tool.select");
    await point(ball(b, 2));
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
    // The selection changes to every object under the resting pointer: the atom is still under it, and still lit.
    await command("edit.selectAll");
    expect(snapshot().selection.objectIds).toHaveLength(3);
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
    await key("Delete");
    await until(() => atomCount(B) === 2);
    expect(atomCount(A)).toBe(3);
    expect(atomCount(C)).toBe(3);
  });

  it("keeps the light on a resting pointer through an Undo of something else, and Delete takes that atom only", async () => {
    const [b, c] = [await modeled(chain(B, 230, 85)), await modeled(chain(C, 400, 85))];
    await mount(drawing([b, c]), "tool.select");
    await point(ball(c, 2));
    await key("Delete");
    await until(() => atomCount(C) === 2);
    await idle();
    // The pointer rests over the other model, which is not selected; the Undo changes the page under it.
    await point(ball(b, 2));
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
    await command("edit.undo");
    expect(atomCount(C)).toBe(3);
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
    await key("Delete");
    await until(() => atomCount(B) === 2);
    expect(atomCount(C)).toBe(3);
  });

  it("lights what is under a resting pointer after a zoom, not the atom that was", async () => {
    const b = await modeled(chain(B, 230, 85));
    await mount(drawing([b]), "tool.select");
    await point(ball(b, 2));
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
    await command("view.zoomIn");
    await idle(2);
    // The page has moved under the pointer: either nothing is lit or the light is on what is there now, never on the old atom.
    await key("Delete");
    await idle();
    expect(atomCount(B)).toBe(3);
  });

  it("lights on the Eraser exactly what its click takes: a bond's end atom with it, and one click takes both", async () => {
    const c = await modeled(chain(C, 400, 85, ["C", "C"]));
    await mount(drawing([c]), "tool.eraser");
    const [first, second] = [ball(c, 0), ball(c, 1)];
    const before = pages();
    await point(between(first, second));
    expect(lit("[data-live-model3d-erase='bond']")).toBe(1);
    expect(lit("[data-live-model3d-erase='atom']")).toBeGreaterThan(0);
    await act(async () => pointer("pointerdown", between(first, second)));
    await act(async () => pointer("pointerup", between(first, second)));
    await until(() => atomCount(C) === 1);
    expect(molecule(C)!.bonds).toHaveLength(0);
    await undoesTo(before);
  });

  it("lights nothing for the Eraser on a hydrogen the model adds, and an element key there is not the model's", async () => {
    // The hydrogen of an oxygen is drawn (the model shows the polar ones).
    const c = await modeled(chain(C, 400, 85, ["C", "C", "O"]));
    await mount(drawing([c]), "tool.eraser");
    const atoms = shownStoredModel3d(c)!.atoms;
    const index = atoms.findIndex(atom => atom.id === undefined && (atom as { parent: number }).parent === 2);
    expect(index).toBeGreaterThan(-1);
    const before = pages();
    await point(ball(c, index));
    expect(anyLight()).toBe(0);
    await key("n");
    await idle();
    expect(pages()).toBe(before);
    expect(live(C)).toBeNull();
    expect(snapshot().selection.objectIds).toEqual([]);
  });

  it("leaves a flat label's letters beyond its atom's circle to the flat drawing: no light, and the key is the drawing's", async () => {
    // A labelled atom lying in front of the model; the pointer is on its letters, away from the atom's own circle.
    const typedLabel = (document: ChemDraftDocument, flat: MoleculeObject) => normalizeCommittedDocument(commitNativeAtomLabelTarget(document,
      { objectId: flat.id, kind: "atom", atomId: flat.atoms[2]!.id, distanceToPointer: 0 }, "OCH3", { literal: true }).document);
    const offset = ball(await modeled(chain(B, 300, 300)), 0);
    const flat = chain(A, 100, 200);
    const labelled = typedLabel(drawing([flat]), flat);
    const { nativeLabelPressTarget } = await import("../../documentWorkflow");
    const end = flat.atoms[2]!;
    let letter: { x: number; y: number } | undefined;
    for (let dx = 12; dx < 60 && !letter; dx += 2) {
      const found = nativeLabelPressTarget(labelled.pages[0]!, { x: end.x + dx, y: end.y }, undefined, 0);
      if (found?.kind === "atom" && found.distanceToPointer > 8) letter = { x: end.x + dx, y: end.y };
    }
    expect(letter, "the label's letters lie beyond the atom's circle").toBeDefined();
    // The model's atom 0 is under those letters.
    const b = await modeled(chain(B, 300 + letter!.x - offset.x, 300 + letter!.y - offset.y));
    const objects = [b, ...labelled.pages[0]!.objects];
    await mount({ ...labelled, pages: [{ ...labelled.pages[0]!, objects }] }, "tool.bond");
    await point(ball(b, 0));
    expect(anyLight()).toBe(0);
    await key("Delete");
    await idle();
    expect(atomCount(B)).toBe(3);
    expect(live(B)).toBeNull();
    expect(snapshot().selection.objectIds).not.toContain(B);
  });

  it("leaves a text in front of the model to the text: no light, and a key never reaches the model behind", async () => {
    const b = await modeled(chain(B, 230, 85));
    const over = ball(b, 2);
    await mount(drawing([b, caption("note", over)]), "tool.select");
    const text = container.querySelector(`[data-object-id='note']`);
    expect(text, "the caption is drawn").not.toBeNull();
    await point(over, text!);
    expect(anyLight()).toBe(0);
    const before = pages();
    await key("Delete");
    await key("n");
    await idle();
    expect(pages()).toBe(before);
    expect(live(B)).toBeNull();
    // Off the caption, the atom is lit again.
    await point({ x: over.x, y: over.y + 80 });
    await point(ball(b, 0));
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
  });

  it("lights and edits a model whose last atom is left, like any other, and takes nothing of another molecule", async () => {
    const [one, c] = [await modeled(chain(B, 230, 85, ["C"])), await modeled(chain(C, 400, 85))];
    // The selected molecule is another one, which Delete must not take.
    await mount(drawing([one, c], [C]), "tool.select");
    await idle();
    await point(ball(one, 0));
    expect(lit("[data-live-model3d-lit='hover']")).toBe(1);
    await key("n");
    await until(() => elements(B) === "N");
    expect(atomCount(C)).toBe(3);
    expect(molecule(C)).toBeDefined();
  });

  it("goes the page's usual way for a model in a group: no light, and neither a key nor a click is kept", async () => {
    const [flat, b] = [chain(A, 100, 200), await modeled(chain(B, 230, 85))];
    const grouped = groupSelectedDocumentObjects(selectDocumentObjects(drawing([flat, b]), "p", [A, B]));
    expect(grouped.pages[0]!.objects.some(object => object.type === "group")).toBe(true);
    const ungrouped = { ...grouped, selection: { pageId: "p", objectIds: [] } };
    await mount(ungrouped, "tool.bond");
    const before = pages();
    await point(ball(b, 2));
    expect(anyLight()).toBe(0);
    await key("Delete");
    await key("n");
    await idle();
    expect(pages()).toBe(before);
    // A click goes the page's way: the model is not selected for editing, and nothing waits for it.
    await click(ball(b, 2));
    await idle();
    expect(status()).not.toBe(MODEL_SELECTED);
    expect(live(B)).toBeNull();
    await key("Delete");
    await idle();
    expect(atomCount(B)).toBe(3);
    void MODEL_ONLY_EDIT_STATUS;
  });

  it("takes a key on one atom and at once one on another atom of the same model, each on its own atom", async () => {
    const c = await modeled(chain(C, 400, 85, ["C", "C", "C", "C"]));
    await mount(drawing([c]), "tool.select");
    const before = pages();
    await point(ball(c, 0));
    await key("n");
    // The pointer is on another atom before the model is live: that key is the second atom's, not the first's.
    await point(ball(c, 3));
    await key("o");
    await until(() => elements(C) === "NCCO");
    expect(atomCount(C)).toBe(4);
    await idle();
    // Two edits, one Undo step each.
    await point(OFF);
    await command("edit.undo");
    expect(elements(C)).toBe("NCCC");
    await command("edit.undo");
    expect(pages()).toBe(before);
  });
});

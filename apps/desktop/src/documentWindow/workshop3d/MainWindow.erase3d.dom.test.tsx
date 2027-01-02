// @vitest-environment jsdom
// Delete, Backspace and the Eraser on a live 3D model through the real MainWindow, switch on (`?edit3d=1`): an atom of a
// benzene ring first, then chains, an oxygen (a carbon first with Delete, at once with the Eraser), bonds, a hydrogen,
// with the Bond tool, the Select arrow and the Eraser; one thing per press or click, one Undo step each, the marks of
// an erased atom with it; never the whole object but with its last atom, never the hidden drawing; a sweep of the
// page's eraser leaves the model alone. The live model's session and the edits' engine are fakes; the edit functions are
// the real ones.
import { invoke } from "@tauri-apps/api/core";
import { createEmptyDocument, readModel3d, type ChemDraftDocument, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions, type LiveModel3dPicture } from "../../model3d";
import { FakeSession, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { model3dDrawingView } from "../../model3d/view";
import type { EditTools } from "../../model3d/edit/editEngine";
import { coneShape, fakeTools } from "../../model3d/edit/editTestKit";
import { HYDROGENS_FOLLOW, NOTHING_LIT, NOTHING_LIT_EDITED } from "../../model3d/edit/editWords";
import { ZincDrawing } from "../../model3d/zincTestKit";
import { installDomRdkitLoader } from "../../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  pictures: [] as LiveModel3dPicture[],
  tools: undefined as EditTools | undefined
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
vi.mock("../../model3d/edit/pageTools", () => ({ pageEditTools: () => host.tools! }));
vi.mock("../../model3d", async original => {
  const actual = await original<typeof import("../../model3d")>();
  return {
    ...actual,
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        const time = manualTime();
        host.times.push(time);
        const surface = { draw: (picture: LiveModel3dPicture) => { host.pictures.push(picture); options.surface.draw(picture); }, clear: () => options.surface.clear() };
        super({
          ...options, surface, clock: time.clock, scheduleFrame: time.schedule, firstShape: coneFirstShape,
          openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
        });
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

const UNITS = 20;

/** The drawing flat in the screen plane at 1.5 Å bonds, turned a little, with hydrogens in a cone at each atom. */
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

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

beforeAll(async () => {
  installDomRdkitLoader(setRdkitModuleLoader);
  await ensureRdkit();
}, 120_000);
afterAll(() => resetRdkitForTesting());

/** A zigzag chain of `elements` (ids a, b, c, ...), 26 page units a bond. */
function chain(elements: string[] | number, id = "m", x = 100): MoleculeObject {
  const list = typeof elements === "number" ? Array<string>(elements).fill("C") : elements;
  const ids = "abcdefgh".slice(0, list.length).split("");
  return {
    id, type: "molecule", x, y: 85, width: 26 * Math.max(0, list.length - 1), height: 15, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: ids.map((atomId, i) => ({ id: `${id === "m" ? "" : id}${atomId}`, element: list[i]!, x: x + 26 * i, y: i % 2 ? 85 : 100, formalCharge: 0 })),
    bonds: ids.slice(1).map((atomId, i) => {
      const [from, to] = [`${id === "m" ? "" : id}${ids[i]}`, `${id === "m" ? "" : id}${atomId}`];
      return { id: `${from}${to}`, fromAtomId: from, toAtomId: to, order: "single" as const };
    }),
    superatoms: [], rGroups: []
  };
}

/** Benzene drawn as a Kekulé hexagon (ids a to f), 26 page units a bond. */
function benzene(): MoleculeObject {
  const ids = "abcdef".split("");
  const atoms = ids.map((atomId, i) => ({
    id: atomId, element: "C", x: 150 + 26 * Math.cos(Math.PI / 6 + i * Math.PI / 3), y: 120 + 26 * Math.sin(Math.PI / 6 + i * Math.PI / 3), formalCharge: 0
  }));
  return {
    id: "m", x: 124, y: 94, width: 52, height: 52, rotation: 0, style: {}, type: "molecule", structureFormat: "molfile-v2000", structure: "",
    atoms, bonds: ids.map((atomId, i) => ({ id: `${atomId}${ids[(i + 1) % 6]}`, fromAtomId: atomId, toAtomId: ids[(i + 1) % 6]!, order: i % 2 ? "single" as const : "double" as const })),
    superatoms: [], rGroups: []
  };
}

/** Zn(2+) with four waters on dative bonds, as the zinc tests draw it, under the id "m". */
function zincWater(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 150, y: 150, formalCharge: 2 });
  for (const [dx, dy] of [[30, 0], [-30, 0], [0, 30], [0, -30]]) d.dative(d.atom({ element: "O", x: 150 + dx!, y: 150 + dy! }), zinc);
  return d.molecule("m");
}

/**
 * Zn(2+) with five methoxides (O- on a dative bond, then its methyl): no donor has a hydrogen, as the fake hydrogens of these
 * tests can't give a water its two. The zinc is atom 0, the oxygens 1, 3, 5, 7, 9, their methyls 2, 4, 6, 8, 10.
 */
function zincMethoxides(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 150, y: 150, formalCharge: 2 });
  for (let k = 0; k < 5; k += 1) {
    const [cos, sin] = [Math.cos(2 * Math.PI * k / 5), Math.sin(2 * Math.PI * k / 5)];
    const oxygen = d.atom({ element: "O", x: 150 + 30 * cos, y: 150 + 30 * sin, formalCharge: -1 });
    d.dative(oxygen, zinc);
    d.bond(oxygen, d.atom({ element: "C", x: 150 + 48 * cos, y: 150 + 48 * sin }));
  }
  return d.molecule("m");
}

function drawing(molecule: MoleculeObject, ...others: ChemDraftDocument["pages"][number]["objects"]): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Erase in 3D", now: "2026-12-31T08:00:00.000Z", pageId: "p" });
  return { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule, ...others] }], selection: { pageId: "p", objectIds: ["m"] } };
}

describe("Delete, Backspace and the Eraser on a live 3D model (try-out)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture, has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = host.pictures.length = 0;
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
  const object = (id = "m") => snapshot().pages[0]!.objects.find(candidate => candidate.id === id) as MoleculeObject | undefined;
  const atomIds = (id = "m") => object(id)?.atoms.map(atom => atom.id) ?? [];
  const command = (commandId: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(commandId); });
  const menuCommand = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const frames = (ms = 16) => host.times.forEach(time => time.frame(ms));
  const last = () => host.pictures.at(-1)!;
  const atom = (index: number) => {
    const found = last().atoms.find(candidate => candidate.id === String(index));
    if (!found) throw new Error(`atom ${index} is not drawn`);
    return { x: found.x, y: found.y };
  };
  const middle = (i: number, j: number) => ({ x: (atom(i).x + atom(j).x) / 2, y: (atom(i).y + atom(j).y) / 2 });
  const digits = () => JSON.stringify(snapshot().pages[0]!.objects);
  /** The stored model reads back, and holds exactly the drawing's atoms. */
  const sound = () => {
    const read = readModel3d(object()!);
    expect(read.status).toBe("current");
    if (read.status === "current") expect(read.model.atoms.filter(each => each.id !== undefined).map(each => each.id)).toEqual(atomIds());
  };

  async function mount(initial: ChemDraftDocument) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    const { width, height } = initial.pages[0]!;
    page().getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
    await act(async () => { await Promise.resolve(); });
  }

  async function openWorkshop(tool: string) {
    await menuCommand("structure.openInteractive3d");
    await act(async () => {
      await settle();
      frames(0);
      frames(LIVE_OPEN_MS + 1);
      host.sessions.forEach(each => each.converge());
      frames();
      await settle();
    });
    await vi.waitFor(() => expect(readModel3d(object()!).status).toBe("current"));
    await menuCommand(tool);
    await act(async () => { frames(); await settle(); });
    expect(container.querySelector("[data-workshop3d-live='m']")).not.toBeNull();
  }

  function pointer(type: string, at: { x: number; y: number }) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    page().dispatchEvent(event);
    if (type === "pointerup") page().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
  }
  const point = (at: { x: number; y: number }) => act(async () => { pointer("pointermove", at); frames(); });
  async function key(name: "Delete" | "Backspace", repeat = false) {
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, repeat, bubbles: true, cancelable: true })); });
  }
  async function keyUp(name: "Delete" | "Backspace") {
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keyup", { key: name, bubbles: true, cancelable: true })); });
  }
  async function click(at: { x: number; y: number }) {
    await point(at);
    await act(async () => pointer("pointerdown", at));
    await act(async () => pointer("pointerup", { x: at.x + 1, y: at.y + 1 }));
  }
  async function until(done: () => boolean, rounds = 200) {
    for (let round = 0; round < rounds && !done(); round += 1) {
      await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
    }
    expect(done(), `status line: ${status()}`).toBe(true);
    await act(async () => { frames(300); frames(); await settle(); });
  }
  async function idle(rounds = 20) {
    for (let round = 0; round < rounds; round += 1) {
      await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
    }
  }
  async function undoLabel(): Promise<string> {
    // Off the model: the Bond tool's words for a lit bond would cover the Undo's.
    await point({ x: 700, y: 700 });
    await command("edit.undo");
    return status();
  }

  it("erases one atom of a benzene ring with Delete, then a second with the Eraser and a third with Backspace", async () => {
    await mount(drawing(benzene()));
    await openWorkshop("tool.bond");
    const before = digits();
    await point(atom(0));
    await key("Delete");
    await until(() => atomIds().length === 5);
    expect(atomIds()).toEqual(["b", "c", "d", "e", "f"]);
    expect(status()).toContain("Erased C1.");
    sound();
    const after = digits();
    expect(await undoLabel()).toContain("Erase");
    expect(digits()).toBe(before);
    await command("edit.redo");
    expect(digits()).toBe(after);
    await idle();
    await menuCommand("tool.eraser");
    await act(async () => { frames(); await settle(); });
    // What the click takes lights up in the eraser's color first.
    await point(atom(1));
    expect(container.querySelectorAll("[data-live-model3d-erase='atom']").length).toBeGreaterThan(0);
    await click(atom(1));
    await until(() => atomIds().length === 4);
    sound();
    await idle();
    await menuCommand("tool.select");
    await act(async () => { frames(); await settle(); });
    await point(atom(0));
    await key("Backspace");
    await until(() => atomIds().length === 3);
    sound();
    expect(object()).toBeDefined();
  });

  it.each(["tool.bond", "tool.select"])("erases with Delete and Backspace on a chain with %s", async tool => {
    await mount(drawing(chain(["C", "C", "C", "C", "C", "C", "C", "O"])));
    await openWorkshop(tool);
    // The oxygen: a carbon first, then gone.
    await point(atom(7));
    await key("Delete");
    await until(() => object()!.atoms[7]!.element === "C");
    expect(status()).toBe("O8 is a carbon now. Press Delete again to erase it.");
    expect(await undoLabel()).toContain("Change element");
    await command("edit.redo");
    await idle();
    await point(atom(7));
    await key("Delete");
    await until(() => atomIds().length === 7);
    // An end carbon.
    await idle();
    await point(atom(6));
    await key("Backspace");
    await until(() => atomIds().length === 6);
    // A middle bond: cut in two, both parts in the one model.
    await idle();
    await point(middle(2, 3));
    await key("Delete");
    await until(() => object()!.bonds.length === 4);
    expect(atomIds()).toHaveLength(6);
    expect(status()).toContain("Cut in two. Both parts stay in one model.");
    expect(await undoLabel()).toContain("Cut in two");
    await command("edit.redo");
    await idle();
    // An end bond, with its end atom.
    await point(middle(4, 5));
    await key("Delete");
    await until(() => atomIds().length === 5);
    expect(atomIds()).toEqual(["a", "b", "c", "d", "e"]);
    // A carbon in the middle of a piece: cut in two again.
    await idle();
    await point(atom(1));
    await key("Delete");
    await until(() => atomIds().length === 4);
    expect(object()!.bonds.map(each => each.id)).toEqual(["de"]);
    sound();
  });

  it("erases nothing on a hydrogen, and takes one thing for three presses and for a held key", async () => {
    await mount(drawing(chain(["C", "C", "C", "O"])));
    await openWorkshop("tool.bond");
    const before = digits();
    // The oxygen's hydrogen shows; a carbon's are hidden in this look.
    const hydrogen = last().atoms.find(each => Number(each.id) >= 4)!;
    await point(hydrogen);
    await key("Delete");
    await idle();
    expect(digits()).toBe(before);
    expect(status()).toBe(HYDROGENS_FOLLOW);
    // Three presses without moving: one atom.
    await point(atom(0));
    await key("Delete");
    await key("Delete");
    await key("Delete");
    await until(() => atomIds().length === 3);
    await idle();
    await key("Delete");
    await key("Delete", true);
    await idle();
    expect(atomIds()).toHaveLength(3);
    expect(object()).toBeDefined();
    // A held key: one thing (the end carbon; atom 2 is the oxygen now).
    await point(atom(0));
    await key("Delete");
    for (let k = 0; k < 4; k += 1) await key("Delete", true);
    await until(() => atomIds().length === 2);
    await idle();
    expect(atomIds()).toHaveLength(2);
  });

  it("takes nothing with Delete where nothing of the model is lit, and the selected object elsewhere as before", async () => {
    await mount(drawing(chain(3)));
    await openWorkshop("tool.bond");
    const before = digits();
    // On the model's box, away from every atom and bond.
    const [a, b] = [atom(0), atom(2)];
    await point({ x: (a.x + b.x) / 2, y: Math.max(a.y, b.y) + 12 });
    expect(container.querySelector("[data-live-model3d-outline]")).not.toBeNull();
    await key("Delete");
    await idle();
    expect(digits()).toBe(before);
    expect(status()).toBe(NOTHING_LIT);
    // Far off the model: Delete is the window's, as today: the selected object goes.
    await point({ x: 700, y: 700 });
    await key("Delete");
    await idle();
    expect(object()).toBeUndefined();
  });

  it.each([["Delete", "keyup"], ["Backspace", "keyup"], ["Delete", "blur"]] as const)(
    "a %s pressed on the model is the model's until it is let go (%s), wherever the pointer goes: its repeats take nothing",
    async (name, ending) => {
      await mount(drawing(chain(3)));
      await openWorkshop("tool.bond");
      // Held over the chain's end atom, which goes; the pointer moves onto empty paper, and the key's repeats go on.
      await point(atom(2));
      await key(name);
      await until(() => atomIds().length === 2);
      await point({ x: 700, y: 700 });
      // The window losing focus is no end of the press: a key still held goes on repeating over the blank paper, where the
      // page's own delete would take the selected molecule.
      if (ending === "blur") await act(async () => { window.dispatchEvent(new Event("blur")); });
      for (let k = 0; k < 4; k += 1) await key(name, true);
      await idle();
      expect(atomIds()).toHaveLength(2);
      expect(object()).toBeDefined();
      // Let go (or, after a blur, a key released where no keyup came): the next press is a fresh one, but the model was edited
      // since its molecule was selected, so it takes nothing; selected anew, the molecule goes whole.
      if (ending === "keyup") await keyUp(name);
      await key(name);
      await idle();
      expect(object()).toBeDefined();
      expect(status()).toBe(NOTHING_LIT_EDITED);
      await command("edit.selectAll");
      await key(name);
      await idle();
      expect(object()).toBeUndefined();
    });

  describe("a Delete with nothing lit, after the model was edited since its molecule was selected", () => {
    /** The last carbon of a three-carbon chain goes with Delete (Bond tool), the pointer left where it was. */
    async function erased() {
      await mount(drawing(chain(3)));
      await openWorkshop("tool.bond");
      const where = atom(2);
      await point(where);
      await key("Delete");
      await until(() => atomIds().length === 2);
      await keyUp("Delete");
      await idle();
      return where;
    }
    async function refused() {
      const before = digits();
      await key("Delete");
      await idle();
      expect(object(), status()).toBeDefined();
      expect(digits()).toBe(before);
      expect(status()).toBe(NOTHING_LIT_EDITED);
    }

    it("takes nothing after a switch from Bond to Select, the pointer unmoved", async () => {
      await erased();
      await menuCommand("tool.select");
      await act(async () => { frames(); await settle(); });
      await refused();
    });

    it("takes nothing where the model's box shrank and the pointer moved one pixel", async () => {
      const where = await erased();
      await point({ x: where.x + 1, y: where.y });
      await refused();
    });

    it("takes nothing where the page saw the pointer leave", async () => {
      await erased();
      await act(async () => { page().dispatchEvent(new Event("pointerleave")); });
      await refused();
      expect(object()!.atoms).toHaveLength(2);
    });

    it("takes nothing far from the model either, says so, and takes the whole molecule once it is selected anew", async () => {
      await erased();
      await point({ x: 700, y: 700 });
      await refused();
      await key("Backspace");
      await idle();
      expect(object()).toBeDefined();
      await command("edit.selectAll");
      await key("Delete");
      await idle();
      expect(object()).toBeUndefined();
    });

    it("counts an Undo and a Redo as edits, and lights the atom that came back under the resting pointer, so that Delete takes that", async () => {
      const where = await erased();
      await command("edit.undo");
      await idle();
      expect(atomIds()).toHaveLength(3);
      // No move: the atom is lit at once, and a Delete takes it, not the molecule.
      await key("Delete");
      await until(() => atomIds().length === 2);
      expect(object()).toBeDefined();
      await keyUp("Delete");
      await command("edit.undo");
      await command("edit.redo");
      await idle();
      expect(atomIds()).toHaveLength(2);
      await point({ x: where.x + 200, y: where.y + 300 });
      await refused();
    });

    it("leaves a model that was never edited to the window's own Delete, wherever the pointer is", async () => {
      await mount(drawing(chain(3)));
      await openWorkshop("tool.bond");
      await point({ x: 700, y: 700 });
      await key("Delete");
      await idle();
      expect(object()).toBeUndefined();
    });
  });

  it("leaves a field outside the page at a press on the model, so that its value is committed once and the next key is the model's", async () => {
    await mount(drawing(chain(3)));
    await openWorkshop("tool.select");
    const field = document.createElement("input");
    const blurs: number[] = [];
    field.addEventListener("blur", () => { blurs.push(1); });
    document.body.append(field);
    try {
      field.focus();
      expect(document.activeElement).toBe(field);
      // A press the model takes (an atom pulled) leaves it, as any press on the page does.
      await point(atom(2));
      await act(async () => pointer("pointerdown", atom(2)));
      expect(document.activeElement).not.toBe(field);
      expect(blurs).toHaveLength(1);
      await act(async () => pointer("pointerup", { x: atom(2).x + 1, y: atom(2).y + 1 }));
      await idle();
      // The next key is the model's.
      await point(atom(0));
      await key("Delete");
      await until(() => atomIds().length === 2);
    } finally {
      field.remove();
    }
  });

  it("erases with the Eraser, an oxygen at once, the last atom with its object, and nothing for a dragged press", async () => {
    await mount(drawing(chain(["C", "O"])));
    await openWorkshop("tool.eraser");
    const before = digits();
    const held = atom(1);
    await point(held);
    await act(async () => pointer("pointerdown", held));
    await act(async () => { pointer("pointermove", { x: held.x + 30, y: held.y + 15 }); frames(); });
    await act(async () => pointer("pointerup", { x: held.x + 30, y: held.y + 15 }));
    await idle();
    expect(digits()).toBe(before);
    await click(atom(1));
    await until(() => atomIds().length === 1);
    expect(object()!.atoms[0]!.element).toBe("C");
    await idle();
    const one = digits();
    await click(atom(0));
    await until(() => object() === undefined);
    expect(await undoLabel()).toContain("Erase");
    expect(digits()).toBe(one);
  });

  it("leaves the model alone for a sweep that starts on the page, and turns it for one that starts on the model", async () => {
    await mount(drawing(chain(3)));
    await openWorkshop("tool.eraser");
    const before = JSON.stringify(object()!.atoms);
    const [a, b] = [atom(0), atom(2)];
    await act(async () => pointer("pointerdown", { x: a.x - 60, y: a.y - 60 }));
    await act(async () => { pointer("pointermove", { x: b.x + 20, y: b.y + 20 }); frames(); });
    await act(async () => pointer("pointerup", { x: b.x + 20, y: b.y + 20 }));
    await idle();
    expect(JSON.stringify(object()!.atoms)).toBe(before);
    // From inside the model's box, beside its atoms: the model turns, and nothing is erased.
    const inside = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + 6 };
    await act(async () => pointer("pointerdown", inside));
    await act(async () => { pointer("pointermove", { x: inside.x + 40, y: inside.y + 20 }); frames(); });
    await act(async () => pointer("pointerup", { x: inside.x + 40, y: inside.y + 20 }));
    await idle();
    expect(JSON.stringify(object()!.atoms)).toBe(before);
    expect(readModel3d(object()!).status).toBe("current");
  });

  // A lone pair: the fake hydrogens of these tests give a charged carbon a count the drawing does not, which the erase refuses.
  it("takes an erased atom's mark in the same step, and Undo and Redo give both back", async () => {
    const mark: ElectronMarkObject = {
      id: "lp", type: "electron-mark", markKind: "lone-pair", anchor: { kind: "atom", objectId: "m", atomId: "c" },
      atomAssociation: "explicit", x: 160, y: 104, width: 12, height: 12, rotation: 0, style: {}
    };
    await mount(drawing(chain(3), mark));
    await openWorkshop("tool.bond");
    const before = digits();
    await point(atom(2));
    await key("Delete");
    await until(() => atomIds().length === 2);
    expect(snapshot().pages[0]!.objects.map(each => each.id)).toEqual(["m"]);
    const after = digits();
    expect(await undoLabel()).toContain("Erase");
    expect(digits()).toBe(before);
    await command("edit.redo");
    expect(digits()).toBe(after);
  });

  it("follows a click, an erase and a quick click by id", async () => {
    await mount(drawing(chain(4)));
    await openWorkshop("tool.bond");
    const [first, end] = [atom(0), atom(3)];
    await click(first);
    await menuCommand("tool.eraser");
    await click(end);
    await menuCommand("tool.bond");
    await click(atom(1));
    await until(() => host.pictures.length > 0 && atomIds().length === 5);
    expect(atomIds()).not.toContain("d");
    sound();
  });

  it("keeps what the zinc rules refuse, in plain words, and erases a zinc with its dative bonds", async () => {
    await mount(drawing(zincWater()));
    await openWorkshop("tool.eraser");
    const before = digits();
    await click(atom(1));
    await idle(40);
    expect(digits()).toBe(before);
    expect(status()).toMatch(/^Can't erase O2: /);
    expect(status()).not.toMatch(/\ba\d+\b|\bb\d+\b/);
    // The zinc goes with its dative bonds, or, where the fake hydrogens of these tests disagree with the drawing's, is
    // refused in plain words, with nothing changed.
    await click(atom(0));
    for (let round = 0; round < 100 && atomIds().length === 5 && !status().startsWith("Can't erase Zn1"); round += 1) await idle(1);
    if (atomIds().length === 5) {
      expect(status()).toMatch(/^Can't erase Zn1: /);
      expect(status()).not.toMatch(/\b[ab]\d+\b/);
      expect(digits()).toBe(before);
    } else {
      expect(atomIds()).toHaveLength(4);
      expect(object()!.bonds).toHaveLength(0);
    }
  });

  it("erases a donor held by the zinc, whose new hydrogen stands at it: never refused for what is around the zinc, one Undo step, charges as they were", async () => {
    await mount(drawing(zincMethoxides()));
    await openWorkshop("tool.eraser");
    const before = digits();
    await click(atom(1));
    await until(() => atomIds().length === 10);
    expect(status()).not.toMatch(/^Can't erase/);
    expect(status()).toContain("Erased O2.");
    expect(object()!.atoms.map(each => each.formalCharge)).toEqual([2, 0, -1, 0, -1, 0, -1, 0, -1, 0]);
    sound();
    // The donor has two neighbors, the zinc and its methyl: the erase cuts the molecule, in one step.
    expect(await undoLabel()).toContain("Cut in two");
    expect(digits()).toBe(before);
  });

  it("erases a flat molecule beside a model as before, with Delete and with the Eraser", async () => {
    await mount(drawing(chain(3), chain(3, "n", 300)));
    await openWorkshop("tool.bond");
    const flat = () => object("n")!;
    // The flat drawing's own Delete on its own atom: the end carbon goes.
    await act(async () => { pointer("pointermove", { x: 352, y: 100 }); });
    await key("Delete");
    await idle();
    expect(flat().atoms.length).toBeLessThan(3);
    const left = flat().atoms.length;
    await menuCommand("tool.eraser");
    await act(async () => { frames(); await settle(); });
    // On the flat molecule's own drawing, as a press there reaches it.
    const target = container.querySelector(`[data-object-id='n']`) ?? page();
    const on = (type: string) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: 300, clientY: 100 });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    };
    await act(async () => { pointer("pointermove", { x: 300, y: 100 }); });
    await act(async () => on("pointerdown"));
    await act(async () => on("pointerup"));
    await idle();
    expect(object("n")?.atoms.length ?? 0, status()).toBeLessThan(left);
    // The model is as it was.
    expect(atomIds()).toEqual(["a", "b", "c"]);
  });
});

// @vitest-environment jsdom
// The 3D editing try-out through the real MainWindow: another tool chosen while the editor has accepted something. A name
// typed in the label box (left with a real blur, then the tool's button, as a browser orders them), a click, or a key whose
// edit runs, with the engine held back, is finished and stored with the tool it was made with, once; the new tool's editor
// takes over after, and a click or key made meanwhile is told to wait, never done with either tool. Undo, a second change
// of tool and the rest end it as before. The edits' engine is a fake that waits for `host.gate`.
import { invoke } from "@tauri-apps/api/core";
import { createEmptyDocument, readModel3d, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { LIVE_OPEN_MS, type LiveModel3dOptions, type LiveModel3dPicture } from "../../model3d";
import { FakeSession, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { model3dDrawingView } from "../../model3d/view";
import type { ChangeElementInput, ChangeElementResult } from "../../model3d/edit/changeElement";
import type { DeclaredChange } from "../../model3d/edit/declaredChange";
import type { EditTools } from "../../model3d/edit/editEngine";
import { coneShape, fakeTools } from "../../model3d/edit/editTestKit";
import { installDomRdkitLoader } from "../../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  pictures: [] as LiveModel3dPicture[],
  tools: undefined as EditTools | undefined,
  changeCalls: [] as ChangeElementInput[],
  /** While set, an edit that has shown its picture waits for this before it is stored (the engine held back). */
  gate: undefined as undefined | Promise<void>
}));

vi.mock("../../dialogs/dialogTransport", async original => ({
  ...await original<typeof import("../../dialogs/dialogTransport")>(),
  nativeDialogTransport: {
    subscribe: async () => () => undefined, open: async () => ({ hostId: "host", windowLabel: "dialog" }),
    publish: async () => undefined, close: async () => undefined
  }
}));
vi.mock("../../plugins/pluginPanelInputFocus", async original => ({
  ...await original<typeof import("../../plugins/pluginPanelInputFocus")>(),
  installPluginPanelInputFocus: () => () => undefined, listenPanelDeactivation: () => () => undefined
}));
vi.mock("../../plugins/pluginPanelPointerFeed", () => ({ installPluginPanelPointerFeed: () => () => undefined }));
vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("../../model3d/edit/pageTools", () => ({ pageEditTools: () => host.tools! }));
// A typed name comes as `{ element, typed, charge }`; a key's as the symbol.
type Named = string | { element: string; typed?: true; charge?: number };
const elementOf = (change: Named) => typeof change === "string" ? change : change.element;
vi.mock("../../model3d/edit/changeElement", () => ({
  elementPlan: (molecule: MoleculeObject, _shape: unknown, atomId: string, change: Named) => {
    const atom = molecule.atoms.find(each => each.id === atomId)!;
    const same = atom.element === elementOf(change) && (typeof change === "string" || !change.typed || (atom.formalCharge ?? 0) === (change.charge ?? 0));
    return { status: same ? "same" : "changes" };
  },
  changeElement: async (input: Omit<ChangeElementInput, "element"> & { element: Named }): Promise<ChangeElementResult> => {
    host.changeCalls.push(input as ChangeElementInput);
    const symbol = elementOf(input.element);
    const named = typeof input.element === "string" || !input.element.typed ? undefined : input.element.charge ?? 0;
    const index = input.molecule.atoms.findIndex(atom => atom.id === input.atomId);
    const molecule = {
      ...input.molecule,
      atoms: input.molecule.atoms.map((atom, i) => i === index ? { ...atom, element: symbol, ...(named === undefined ? {} : { formalCharge: named }) } : atom)
    };
    const used = molecule.bonds.filter(bond => bond.fromAtomId === input.atomId || bond.toAtomId === input.atomId).length;
    let room = ({ C: 4, N: 3, O: 2, S: 2, Zn: 0 } as Record<string, number>)[symbol]! - used;
    const { drawn, hydrogens, hydrogenParents } = input.shape;
    const gone = hydrogenParents.flatMap((parent, h) => parent !== index || room-- > 0 ? [] : [h]);
    const kept = hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h]);
    const shape = {
      drawn, hydrogens: Float64Array.from(kept.flatMap(h => [...hydrogens.slice(3 * h, 3 * h + 3)])),
      hydrogenParents: kept.map(h => hydrogenParents[h]!)
    };
    input.onStart?.({ molecule, shape });
    await host.gate;
    const declared = {
      addedCarbons: [], addedBonds: [], changedElement: { id: input.atomId, element: symbol, marksGone: [], ...(named === undefined ? {} : { charge: named }) }
    } as DeclaredChange;
    return { status: "changed", molecule, shape, resting: true, settleOn: false, times: {}, gone, declared };
  }
}));
vi.mock("../../model3d/edit/declaredChange", async original => {
  const actual = await original<typeof import("../../model3d/edit/declaredChange")>();
  return { ...actual, declaredChange: (before: MoleculeObject, after: MoleculeObject, declared: DeclaredChange) => {
    const { changedElement, ...rest } = declared as DeclaredChange & { changedElement?: { id: string; element: string; charge?: number } };
    return actual.declaredChange({ ...before, atoms: before.atoms.map(atom => atom.id === changedElement?.id
      ? { ...atom, element: changedElement.element, ...(changedElement.charge === undefined ? {} : { formalCharge: changedElement.charge }) } : atom) }, after, rest);
  } };
});
vi.mock("../../model3d/edit/growCarbon", async original => {
  const actual = await original<typeof import("../../model3d/edit/growCarbon")>();
  // The other half's rule, as a stand-in: no zinc on a carbon.
  return { ...actual, dativeGrowthRefusal: (molecule: MoleculeObject, _shape: unknown, atomId: string) =>
    molecule.atoms.find(atom => atom.id === atomId)!.element === "C"
      ? `C${molecule.atoms.findIndex(atom => atom.id === atomId) + 1} has no lone pair to give` : undefined,
  growCarbon: async (input: Parameters<typeof actual.growCarbon>[0]) => {
    const result = await actual.growCarbon(input);
    await host.gate;
    return result;
  } };
});
vi.mock("../../model3d", async original => {
  const actual = await original<typeof import("../../model3d")>();
  return {
    ...actual,
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        const time = manualTime();
        host.times.push(time);
        const surface = { draw: (picture: LiveModel3dPicture) => { host.pictures.push(picture); options.surface.draw(picture); },
          clear: () => options.surface.clear() };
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

/** Page units per Å: the drawing's 30-unit bonds are 1.5 Å. */
const UNITS = 20;
const FINISHING = "The last edit is still being finished. Try again in a moment.";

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

/** A zigzag chain of three carbons (ids a, b, c), 26 page units a bond. */
function chain(): MoleculeObject {
  const ids = ["a", "b", "c"];
  return {
    id: "m", type: "molecule", x: 100, y: 85, width: 52, height: 15, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: ids.map((id, i) => ({ id, element: "C", x: 100 + 26 * i, y: i % 2 ? 85 : 100, formalCharge: 0 })),
    bonds: ids.slice(1).map((id, i) => ({ id: `${ids[i]}${id}`, fromAtomId: ids[i]!, toAtomId: id, order: "single" as const })),
    superatoms: [], rGroups: []
  };
}

function drawing(molecule = chain()): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Edit in 3D", now: "2026-12-31T08:00:00.000Z", pageId: "p" });
  return { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule] }], selection: { pageId: "p", objectIds: ["m"] } };
}

describe("another tool chosen while the 3D editor has accepted an edit (try-out)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture, has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = host.pictures.length = host.changeCalls.length = 0;
    host.gate = undefined;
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
    // A box left by a click on the toolbar's button is left by a real blur, while the window has the focus.
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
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
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  const object = () => snapshot().document.pages[0]!.objects.find(candidate => candidate.id === "m") as MoleculeObject;
  const elements = () => object().atoms.map(each => each.element).join("");
  const digits = () => JSON.stringify([object(), readModel3d(object())]);
  const command = (commandId: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(commandId); });
  const menuCommand = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const liveLayer = () => container.querySelector("[data-workshop3d-live='m']");
  const frames = (ms = 16) => host.times.forEach(time => time.frame(ms));
  const box = () => container.querySelector<HTMLInputElement>("[data-atom-label-editor][data-model3d-label-box]");
  /** Where the last picture drew record atom `index`. */
  const atom = (index: number) => {
    const found = host.pictures.at(-1)!.atoms.find(candidate => candidate.id === String(index));
    if (!found) throw new Error(`atom ${index} is not drawn`);
    return { x: found.x, y: found.y };
  };
  /** An edit held back at the engine until `open`. */
  function hold() {
    let open!: () => void;
    host.gate = new Promise<void>(resolve => { open = resolve; });
    return open;
  }

  async function mount() {
    const initial = drawing();
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "floating",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: false, shortcutPlatform: "linux"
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
    await vi.waitFor(() => expect(readModel3d(object()).status).toBe("current"));
    await menuCommand(tool);
    await act(async () => { frames(); await settle(); });
    expect(liveLayer()).not.toBeNull();
  }

  function pointer(type: string, at: { x: number; y: number }) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y
    });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    page().dispatchEvent(event);
    if (type === "pointerup") page().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
  }

  /** Runs frames and lets promises go until `done`, or fails with the status line. */
  async function until(done: () => boolean, rounds = 200) {
    for (let round = 0; round < rounds && !done(); round += 1) {
      await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
    }
    expect(done(), `status line: ${status()}`).toBe(true);
    await act(async () => { frames(300); frames(); await settle(); });
  }

  async function idle() {
    for (let round = 0; round < 20; round += 1) {
      await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
    }
  }

  const point = (at: { x: number; y: number }) => act(async () => { pointer("pointermove", at); frames(); });

  async function click(at: { x: number; y: number }) {
    await point(at);
    await act(async () => pointer("pointerdown", at));
    await act(async () => pointer("pointerup", { x: at.x + 2, y: at.y + 2 }));
  }

  /** A press and a release of a key with the pointer where it is. */
  const press = (key: string) => act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

  /** Typing as the page's input gets it: the text, in one input event. */
  const type = (text: string) => act(async () => {
    const input = box()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  /** The toolbar's button as the browser orders it: pointerdown, the focus (and so the box's blur) moves, then click. */
  async function chooseTool(commandId: string) {
    const button = container.querySelector<HTMLButtonElement>(`[data-command-id="${commandId}"]`);
    expect(button, `the toolbar has a button for ${commandId}`).not.toBeNull();
    await act(async () => { button!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })); });
    await act(async () => { button!.focus(); });
    await act(async () => { button!.click(); });
  }

  /** A name typed on drawn atom `index` with the Atom Label tool, accepted by the blur of the tool's button, the engine held back. */
  async function typeThenChoose(name: string, index: number, tool: string) {
    await click(atom(index));
    await until(() => box() !== null);
    await type(name);
    const open = hold();
    await chooseTool(tool);
    return open;
  }

  const activeTool = () => snapshot().activeToolCommandId;
  const dativeSaysNoCarbon = async () => {
    await point(atom(1));
    expect(status()).toBe("Can't put a zinc on C2: carbon has no lone pair to give.");
  };

  it("stores a name typed in the box when the Dative Bond tool's button is chosen, once, in one Undo step, and the new tool takes over", async () => {
    await mount();
    await openWorkshop("tool.atom");
    const before = digits();
    const open = await typeThenChoose("Zn2+", 2, "tool.dativeBond");
    expect(activeTool()).toBe("tool.dativeBond");
    // The edit runs under the old tool: nothing is stored yet, and the box is gone.
    await idle();
    expect(box()).toBeNull();
    expect(elements()).toBe("CCC");
    expect(host.changeCalls).toHaveLength(1);
    open();
    await until(() => elements() === "CCZn");
    expect(object().atoms[2]!.formalCharge).toBe(2);
    expect(host.changeCalls).toHaveLength(1);
    await idle();
    // The Dative Bond tool's editor stands in its place.
    await dativeSaysNoCarbon();
    await command("edit.undo");
    expect(status()).toContain("Edit Atom Label");
    expect(digits()).toBe(before);
    expect(host.changeCalls).toHaveLength(1);
  });

  it("takes a name still in the open box when the tool is chosen without a blur (the toolbar is another window)", async () => {
    await mount();
    await openWorkshop("tool.atom");
    await click(atom(2));
    await until(() => box() !== null);
    await type("N");
    const open = hold();
    await menuCommand("tool.dativeBond");
    open();
    await until(() => elements() === "CCN");
    expect(host.changeCalls).toHaveLength(1);
    await dativeSaysNoCarbon();
  });

  it("gives up a box closed with Escape as before, and the new tool is there at once", async () => {
    await mount();
    await openWorkshop("tool.atom");
    const before = digits();
    await click(atom(2));
    await until(() => box() !== null);
    await type("N");
    await act(async () => { box()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await chooseTool("tool.dativeBond");
    await idle();
    expect(digits()).toBe(before);
    expect(host.changeCalls).toHaveLength(0);
    await dativeSaysNoCarbon();
  });

  it("finishes a click's edit under the Bond tool when another tool is chosen, then the Atom Label tool opens its box", async () => {
    await mount();
    await openWorkshop("tool.bond");
    const open = hold();
    await click(atom(2));
    await until(() => host.pictures.slice(-3).some(picture => picture.atoms.some(each => each.id === "3")));
    await menuCommand("tool.atom");
    open();
    await until(() => object().atoms.length === 4);
    expect(elements()).toBe("CCCC");
    // One carbon, from the click's own tool; no box opened for it.
    await idle();
    expect(object().atoms).toHaveLength(4);
    expect(box()).toBeNull();
    await click(atom(0));
    await until(() => box() !== null);
    await act(async () => { box()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await command("edit.undo");
    expect(status()).toContain("Add atom in 3D");
    expect(object().atoms).toHaveLength(3);
  });

  it("finishes a key's edit when another tool is chosen", async () => {
    await mount();
    await openWorkshop("tool.bond");
    const open = hold();
    await point(atom(2));
    await press("n");
    await until(() => host.changeCalls.length === 1);
    await chooseTool("tool.dativeBond");
    expect(elements()).toBe("CCC");
    open();
    await until(() => elements() === "CCN");
    expect(host.changeCalls).toHaveLength(1);
    expect(status()).toBe("C3 is nitrogen now");
    await dativeSaysNoCarbon();
  });

  it.each([["a click under the Bond tool", "tool.bond"], ["a key under the Select tool", "tool.select"]] as const)(
    "stores %s when a tool that edits no model is chosen before the shape is there, once, in one Undo step, and lets the model go after", async (_name, tool) => {
      await mount();
      await openWorkshop(tool);
      const before = digits();
      const open = hold();
      if (tool === "tool.bond") {
        await click(atom(2));
        await until(() => host.pictures.slice(-3).some(picture => picture.atoms.some(each => each.id === "3")));
      } else {
        await point(atom(2));
        await press("n");
        await until(() => host.changeCalls.length === 1);
      }
      await menuCommand("tool.benzene");
      expect(activeTool()).toBe("tool.benzene");
      // Waiting for the engine: nothing is stored yet, and the model is still there to finish it.
      await idle();
      expect(digits()).toBe(before);
      expect(liveLayer()).not.toBeNull();
      open();
      await until(() => digits() !== before);
      expect(object().atoms).toHaveLength(tool === "tool.bond" ? 4 : 3);
      expect(elements()).toBe(tool === "tool.bond" ? "CCCC" : "CCN");
      await idle();
      expect(liveLayer()).toBeNull();
      await command("edit.undo");
      expect(digits()).toBe(before);
    });

  it("drops the edit at an Undo made right after the tool was chosen, stores nothing, and the new tool is there", async () => {
    await mount();
    await openWorkshop("tool.bond");
    // Something to undo: a carbon.
    await click(atom(2));
    await until(() => object().atoms.length === 4);
    const added = digits();
    await menuCommand("tool.atom");
    await act(async () => { frames(); await settle(); });
    const open = await typeThenChoose("N", 0, "tool.dativeBond");
    await command("edit.undo");
    expect(object().atoms).toHaveLength(3);
    const undone = digits();
    expect(undone).not.toBe(added);
    await act(async () => { open(); await settle(); frames(); await settle(); });
    await idle();
    expect(digits()).toBe(undone);
    await dativeSaysNoCarbon();
    await command("edit.redo");
    expect(digits()).toBe(added);
  });

  it("takes the last tool when the tool is changed twice, and when it is changed back", async () => {
    await mount();
    await openWorkshop("tool.atom");
    const open = await typeThenChoose("N", 2, "tool.dativeBond");
    await chooseTool("tool.bond");
    open();
    await until(() => elements() === "CCN");
    await idle();
    // The Bond tool: a click adds a carbon, not a zinc and not a box.
    await click(atom(0));
    await until(() => object().atoms.length === 4);
    expect(elements()).toBe("CCNC");
    expect(box()).toBeNull();
    expect(host.changeCalls).toHaveLength(1);
  });

  it("tells a click on the model with the new tool to wait while the old edit runs: it is done with neither tool", async () => {
    await mount();
    await openWorkshop("tool.atom");
    const before = digits();
    const open = await typeThenChoose("N", 2, "tool.bond");
    await click(atom(0));
    await idle();
    expect(status()).toBe(FINISHING);
    expect(object().atoms).toHaveLength(3);
    open();
    await until(() => elements() === "CCN");
    await idle();
    expect(object().atoms).toHaveLength(3);
    expect(host.changeCalls).toHaveLength(1);
    // One step, the name's: its Undo gives back the drawing as it was.
    await command("edit.undo");
    expect(digits()).toBe(before);
    // Now the Bond tool's click is taken.
    await click(atom(0));
    await until(() => object().atoms.length === 4);
  });

  it("tells a key made with the new tool to wait while the old edit runs", async () => {
    await mount();
    await openWorkshop("tool.atom");
    const open = await typeThenChoose("N", 2, "tool.bond");
    await point(atom(0));
    await press("o");
    expect(status()).toBe(FINISHING);
    open();
    await until(() => elements() === "CCN");
    await idle();
    expect(elements()).toBe("CCN");
    expect(host.changeCalls).toHaveLength(1);
  });
});

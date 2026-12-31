// @vitest-environment jsdom
// The 3D editing try-out through the real MainWindow, switch on (`?edit3d=1`), with the Bond tool over the live model:
// a click adds a carbon in 3D and in Both as one Undo step that Undo and Redo give back digit for digit, without the
// model jumping; a drag moves only the held atom on the screen and Esc puts back every digit; a release while snapped
// closes a ring and nowhere else makes a bond; a second quick click waits its turn; Undo or another tool drops an edit
// under way, and a commit undone in the same render leaves it ready; a press on the model never edits the drawing behind
// it, and a press where a molecule drawn after the model lies over it is the page's (see that test for what changes).
// With the switch off, the Bond tool ends the model. An element or number key over the model does to the model what it
// does in the flat drawing, by the user's own key settings, and never reaches the drawing behind it.
// The live model's session and the edits' engine are fakes (one whole click runs on the real engine at the end).
import { invoke } from "@tauri-apps/api/core";
import {
  createEmptyDocument, readModel3d, type ChemDraftDocument, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { DRAW_MODEL3D_VIEW_LABEL } from "./drawModel3dView";
import { forceDocumentHistoryCommandId } from "../../editHistoryRouting";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { saveKeybindingSettings } from "../../keybindingSettings";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions, type LiveModel3dPicture } from "../../model3d";
import { FakeSession, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { fakeEngineTransport } from "../../atomPull/atomPullTestKit";
import { model3dDrawingView } from "../../model3d/view";
import type { NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import type { ChangeElementInput, ChangeElementResult } from "../../model3d/edit/changeElement";
import type { closeRing as CloseRing } from "../../model3d/edit/closeRing";
import type { DeclaredChange } from "../../model3d/edit/declaredChange";
import type { EditTools } from "../../model3d/edit/editEngine";
import { coneShape, fakeTools } from "../../model3d/edit/editTestKit";
import type { moveAtom as MoveAtom } from "../../model3d/edit/moveAtom";
import { installDomRdkitLoader } from "../../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  models: [] as LiveModel3d[],
  pictures: [] as LiveModel3dPicture[],
  /** How many atoms the document's molecule had when each picture was drawn. */
  drawnWith: [] as number[],
  atomCount: undefined as undefined | (() => number),
  tools: undefined as EditTools | undefined,
  /** How many editors asked for their tools (each takes a lease on the window's spare engine). */
  toolCalls: 0,
  fakes: [] as ReturnType<typeof fakeTools>["fakes"],
  closeRing: undefined as undefined | ((input: Parameters<typeof CloseRing>[0]) => ReturnType<typeof CloseRing>),
  moveAtom: undefined as undefined | ((input: Parameters<typeof MoveAtom>[0]) => ReturnType<typeof MoveAtom>),
  closeCalls: [] as Parameters<typeof CloseRing>[0][],
  moveCalls: [] as Parameters<typeof MoveAtom>[0][],
  changeCalls: [] as ChangeElementInput[],
  /** While set, a growth that has shown its picture waits for this before it is stored. */
  growGate: undefined as undefined | Promise<void>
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
vi.mock("../../model3d/edit/pageTools", () => ({ pageEditTools: () => { host.toolCalls += 1; return host.tools!; } }));
vi.mock("../../model3d/edit/closeRing", async original => {
  const actual = await original<typeof import("../../model3d/edit/closeRing")>();
  return { ...actual, closeRing: (input: Parameters<typeof actual.closeRing>[0]) => {
    host.closeCalls.push(input);
    return (host.closeRing ?? actual.closeRing)(input);
  } };
});
// The other half is not built: an atom that keeps a lower number of bonds becomes the element, the hydrogens it has no
// room for gone.
// A typed name comes as `{ element, typed, charge }` (the other half's `AtomChange`): its charge, even none, is the atom's.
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
      ? `C${molecule.atoms.findIndex(atom => atom.id === atomId) + 1} has no lone pair to give` : undefined, growCarbon: async (input: Parameters<typeof actual.growCarbon>[0]) => {
    const result = await actual.growCarbon(input);
    await host.growGate;
    return result;
  } };
});
vi.mock("../../model3d/edit/moveAtom", async original => {
  const actual = await original<typeof import("../../model3d/edit/moveAtom")>();
  return { ...actual, moveAtom: (input: Parameters<typeof actual.moveAtom>[0]) => {
    host.moveCalls.push(input);
    return (host.moveAtom ?? actual.moveAtom)(input);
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
        const surface = { draw: (picture: LiveModel3dPicture) => {
          host.pictures.push(picture);
          host.drawnWith.push(host.atomCount?.() ?? 0);
          options.surface.draw(picture);
        },
          clear: () => options.surface.clear() };
        super({
          ...options, surface, clock: time.clock, scheduleFrame: time.schedule, firstShape: coneFirstShape,
          openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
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

/** Page units per Å: the drawing's 30-unit bonds are 1.5 Å. */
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
type Stored = { model: Model3dReadonly<Model3dRecordV1> };

beforeAll(async () => {
  installDomRdkitLoader(setRdkitModuleLoader);
  await ensureRdkit();
}, 120_000);
afterAll(() => resetRdkitForTesting());

/** A zigzag chain of `count` carbons (ids a, b, c, ...), 30 page units a bond. */
function chain(count: number, element = (_: number) => "C"): MoleculeObject {
  const ids = "abcdefgh".slice(0, count).split("");
  return {
    id: "m", type: "molecule", x: 100, y: 85, width: 26 * (count - 1), height: 15, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: ids.map((id, i) => ({ id, element: element(i), x: 100 + 26 * i, y: i % 2 ? 85 : 100, formalCharge: 0 })),
    bonds: ids.slice(1).map((id, i) => ({ id: `${ids[i]}${id}`, fromAtomId: ids[i]!, toAtomId: id, order: "single" as const })),
    superatoms: [], rGroups: []
  };
}

function drawing(molecule = chain(3, i => i === 2 ? "O" : "C")): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Edit in 3D", now: "2026-12-27T08:00:00.000Z", pageId: "p" });
  return { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule] }], selection: { pageId: "p", objectIds: ["m"] } };
}

describe("editing a live 3D model with the Bond tool (try-out)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = host.models.length = host.pictures.length = host.drawnWith.length = 0;
    host.atomCount = undefined;
    host.toolCalls = 0;
    host.closeCalls.length = host.moveCalls.length = host.changeCalls.length = 0;
    host.closeRing = host.moveAtom = host.growGate = undefined;
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); }, clear: () => stored.clear(), key: () => null, length: 0
    });
    const made = fakeTools();
    host.tools = made.tools;
    host.fakes = made.fakes;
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
  const object = () => snapshot().pages[0]!.objects.find(candidate => candidate.id === "m") as MoleculeObject;
  const stored = () => (readModel3d(object()) as Stored).model;
  const command = (commandId: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(commandId); });
  const menuCommand = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const liveLayer = () => container.querySelector("[data-workshop3d-live='m']");
  const frames = (ms = 16) => host.times.forEach(time => time.frame(ms));
  const last = () => host.pictures.at(-1)!;
  /** Where the last picture drew record atom `index`. */
  const atom = (index: number, picture = last()) => {
    const found = picture.atoms.find(candidate => candidate.id === String(index));
    if (!found) throw new Error(`atom ${index} is not drawn`);
    return { x: found.x, y: found.y };
  };
  const digits = () => JSON.stringify([object(), readModel3d(object())]);

  async function mount(initial = drawing()) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    const { width, height } = initial.pages[0]!;
    page().getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
    await act(async () => { await Promise.resolve(); });
  }

  async function openWorkshop(show: "3d" | "both" = "3d") {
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
    if (show === "both") {
      await menuCommand("structure.model3d.showBoth");
      await act(async () => { frames(0); frames(1000); frames(); await settle(); });
      await vi.waitFor(() => expect(stored().show).toBe("both"));
    }
    await menuCommand("tool.bond");
    await act(async () => { frames(); await settle(); });
    expect(liveLayer()).not.toBeNull();
  }

  function pointer(type: string, at: { x: number; y: number }, altKey = false) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y, altKey
    });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    page().dispatchEvent(event);
    if (type === "pointerup") page().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
  }

  /** Runs frames and lets promises go until `done`, or fails. */
  async function until(done: () => boolean, rounds = 200) {
    for (let round = 0; round < rounds && !done(); round += 1) {
      await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
    }
    // The status line says why an edit stopped, if one did.
    expect(done(), `status line: ${status()}`).toBe(true);
    await act(async () => { frames(300); frames(); await settle(); });
  }

  async function click(at: { x: number; y: number }) {
    await act(async () => { pointer("pointermove", at); frames(); });
    await act(async () => pointer("pointerdown", at));
    await act(async () => pointer("pointerup", { x: at.x + 2, y: at.y + 2 }));
  }

  async function undoLabel(): Promise<string> {
    await command("edit.undo");
    return status();
  }

  it.each(["3d", "both"] as const)("adds one carbon with a click in %s, as one Undo step, digit for digit", async show => {
    await mount();
    await openWorkshop(show);
    const before = digits();
    const atomsBefore = object().atoms.length;
    // The growth arrow shows over the atom the pointer is on.
    await act(async () => { pointer("pointermove", atom(0)); frames(); });
    expect(liveLayer()!.querySelector("[data-live-model3d-arrow]")).not.toBeNull();
    await click(atom(0));
    await until(() => object().atoms.length === atomsBefore + 1);
    const after = digits();
    expect(readModel3d(object()).status).toBe("current");
    expect(stored().show).toBe(show);
    const added = object().atoms.at(-1)!;
    expect(added.element).toBe("C");
    expect(object().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === ["a", added.id].sort().join())).toBe(true);
    expect(await undoLabel()).toContain("Add atom in 3D");
    expect(digits()).toBe(before);
    await command("edit.redo");
    expect(digits()).toBe(after);
    await command("edit.undo");
    expect(digits()).toBe(before);
  });

  it("keeps the old atoms where they were on the screen when the new carbon is stored", async () => {
    await mount();
    await openWorkshop();
    const start = [0, 1, 2].map(index => atom(index));
    host.atomCount = () => object().atoms.length;
    // An engine that answers after a few milliseconds, so that frames draw the start shape before the commit.
    host.tools!.transport = () => fakeEngineTransport({ answerDelayMs: 5 }).transport;
    await click(atom(0));
    await until(() => object().atoms.length === 4);
    // The last picture of the edit (its start shape, under the camera held at the press), then the first of the
    // stored model easing in from that same shape.
    // Record atom 3 is the new carbon in the edit's pictures; before it, the first hydrogen (on a carbon: hidden).
    const edited = host.pictures.filter((picture, i) => host.drawnWith[i] === 3 && picture.atoms.some(drawn => drawn.id === "3")).at(-1);
    const landed = host.pictures.find((_, i) => host.drawnWith[i] === 4);
    expect(edited).toBeDefined();
    expect(landed).toBeDefined();
    for (const index of [0, 1, 2, 3]) {
      expect(Math.hypot(atom(index, landed).x - atom(index, edited).x, atom(index, landed).y - atom(index, edited).y)).toBeLessThan(0.5);
    }
    // Nothing moved at the click itself either: the held camera drew the old atoms where they were. To the stored
    // record's precision: at rest the page draws the record, its coordinates kept to 1e-4 Å (chem-core), and the edit
    // the live shape it came from; that is at most √3 · 0.5e-4 Å · 20 units/Å, under 0.002 page units.
    start.forEach((at, index) => expect(Math.hypot(atom(index, edited).x - at.x, atom(index, edited).y - at.y)).toBeLessThan(0.002));
  });

  it("drags only the held atom, then stores the moved shape as one Undo step", async () => {
    await mount(drawing(chain(4)));
    await openWorkshop();
    const before = digits();
    const [held, others] = [atom(0), [1, 2, 3].map(index => atom(index))];
    host.moveAtom = async input => {
      const shape = { ...input.shape, drawn: input.shape.drawn.slice() };
      shape.drawn[0]! += 0.4;
      return { status: "moved", winner: "turned", resting: true, shape, startDistance: 1, candidates: [] };
    };
    await act(async () => pointer("pointerdown", held));
    for (const step of [8, 12, 30]) {
      await act(async () => { pointer("pointermove", { x: held.x - step, y: held.y - step / 2 }); frames(); });
      expect(atom(0).x).toBeCloseTo(held.x - step, 6);
      expect(atom(0).y).toBeCloseTo(held.y - step / 2, 6);
      // Every other atom stands still on the screen.
      others.forEach((at, k) => {
        expect(atom(k + 1).x).toBeCloseTo(at.x, 6);
        expect(atom(k + 1).y).toBeCloseTo(at.y, 6);
      });
    }
    expect(digits()).toBe(before);
    await act(async () => pointer("pointerup", { x: held.x - 30, y: held.y - 15 }));
    await until(() => digits() !== before);
    expect(host.moveCalls).toHaveLength(1);
    expect(host.closeCalls).toHaveLength(0);
    expect(object().bonds).toHaveLength(3);
    expect(await undoLabel()).toContain("Move atom in 3D");
    expect(digits()).toBe(before);
  });

  it("puts back every digit after Esc, a tool change or a lost pointer while holding, and eases back a refused move", async () => {
    await mount(drawing(chain(4)));
    await openWorkshop();
    const before = digits();
    const rest = last().atoms.map(({ id, x, y }) => ({ id, x, y }));
    const drag = async (end: () => Promise<void>) => {
      const held = atom(0);
      await act(async () => pointer("pointerdown", held));
      await act(async () => { pointer("pointermove", { x: held.x - 25, y: held.y }); frames(); });
      expect(atom(0).x).toBeCloseTo(held.x - 25, 6);
      await end();
      await act(async () => { frames(); await settle(); });
      expect(digits()).toBe(before);
      expect(last().atoms.map(({ id, x, y }) => ({ id, x, y }))).toEqual(rest);
    };
    await drag(async () => {
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
      await act(async () => pointer("pointerup", { x: 50, y: 50 }));
    });
    await drag(async () => {
      await act(async () => { pointer("pointercancel", { x: 50, y: 50 }); });
    });
    await drag(async () => {
      await menuCommand("tool.select");
      await act(async () => pointer("pointerup", { x: 50, y: 50 }));
      await menuCommand("tool.bond");
    });
    expect(host.moveCalls).toHaveLength(0);
    host.moveAtom = async () => ({ status: "back", reason: "no resting place was nearer", startDistance: 1, candidates: [] });
    const held = atom(0);
    await act(async () => pointer("pointerdown", held));
    await act(async () => { pointer("pointermove", { x: held.x - 25, y: held.y }); frames(); });
    await act(async () => pointer("pointerup", { x: held.x - 25, y: held.y }));
    await until(() => status().includes("The atom went back"));
    expect(status()).toContain("no resting place was nearer");
    expect(digits()).toBe(before);
    expect(last().atoms.map(({ id, x, y }) => ({ id, x, y }))).toEqual(rest);
  });

  it("closes a ring only on a release while snapped, with the pair of hydrogens lit at the release", async () => {
    await mount(drawing(chain(5)));
    await openWorkshop();
    const before = digits();
    const [held, target] = [atom(0), atom(3)];
    // A release away from every atom makes no bond.
    host.moveAtom = async () => ({ status: "back", reason: "test", startDistance: 1, candidates: [] });
    await act(async () => pointer("pointerdown", held));
    await act(async () => { pointer("pointermove", { x: held.x, y: held.y + 40 }); frames(); });
    await act(async () => pointer("pointerup", { x: held.x, y: held.y + 40 }));
    await until(() => host.moveCalls.length === 1);
    expect(host.closeCalls).toHaveLength(0);
    expect(digits()).toBe(before);

    // The fake engine has no mechanics to close a ring with, so the stand-in makes the flat drawing's own bond and
    // keeps the shape, less the two hydrogens that gave way.
    host.closeRing = async input => {
      const { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget } = await import("../../documentWorkflow");
      const base = createPhase4Document();
      const [from, to] = [input.molecule.atoms[0]!, input.molecule.atoms[3]!];
      const done = nativeSingleBondHotkeyAtAtomTarget({ ...base, pages: [{ ...base.pages[0]!, objects: [input.molecule] }] },
        { kind: "atom", atomId: from.id, distanceToPointer: 0, objectId: input.molecule.id } as NativeMoleculeDeleteTarget,
        { newAtomPoint: { x: to.x, y: to.y }, targetAtomId: to.id, direction: { x: 1, y: 0 } });
      const molecule = done.document.pages[0]!.objects.find(candidate => candidate.id === "m") as MoleculeObject;
      const kept = input.shape.hydrogenParents.flatMap((_, h) => input.hydrogens.includes(h) ? [] : [h]);
      return {
        status: "closed", molecule, energy: 0, resting: true, tried: 1, sound: 1, ringSize: 4, gone: input.hydrogens,
        declared: { addedCarbons: [], addedBonds: [[input.fromAtomId, input.toAtomId]] },
        shape: {
          drawn: input.shape.drawn,
          hydrogens: Float64Array.from(kept.flatMap(h => [...input.shape.hydrogens.slice(3 * h, 3 * h + 3)])),
          hydrogenParents: kept.map(h => input.shape.hydrogenParents[h]!)
        }
      };
    };
    await act(async () => pointer("pointerdown", held));
    await act(async () => { pointer("pointermove", { x: (held.x + target.x) / 2, y: held.y + 20 }); frames(); });
    await act(async () => { pointer("pointermove", { x: target.x + 1, y: target.y }); frames(); frames(200); });
    // Snapped: the held atom jumped next to the other, both are lit and the bond to come is drawn.
    expect(liveLayer()!.querySelector("[data-live-model3d-bond]")).not.toBeNull();
    expect(liveLayer()!.querySelectorAll("[data-live-model3d-lit='held']")).toHaveLength(2);
    expect(Math.hypot(atom(0).x - target.x, atom(0).y - target.y)).toBeGreaterThan(5);
    await act(async () => pointer("pointerup", { x: target.x + 1, y: target.y }));
    await until(() => object().bonds.length === 5);
    expect(host.closeCalls).toHaveLength(1);
    const call = host.closeCalls[0]!;
    expect([call.fromAtomId, call.toAtomId]).toEqual(["a", "d"]);
    expect(call.shape.hydrogenParents[call.hydrogens[0]]).toBe(0);
    expect(call.shape.hydrogenParents[call.hydrogens[1]]).toBe(3);
    expect(await undoLabel()).toContain("Close ring in 3D");
    expect(digits()).toBe(before);
  });

  it("adds two carbons for two quick clicks, each its own Undo step", async () => {
    await mount();
    await openWorkshop();
    const before = digits();
    // On the two end atoms: each click adds its carbon to an atom of its own.
    await click(atom(0));
    await click(atom(2));
    await until(() => object().atoms.length === 5);
    // The second started from the first one's result: both carbons are there, each on its own atom.
    const [first, second] = object().atoms.slice(3).map(added => added.id);
    const bonded = (a: string, b: string) => object().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [a, b].sort().join());
    expect(bonded("a", first!) && bonded("c", second!)).toBe(true);
    expect(await undoLabel()).toContain("Add atom in 3D");
    expect(object().atoms).toHaveLength(4);
    expect(await undoLabel()).toContain("Add atom in 3D");
    expect(digits()).toBe(before);
  });

  it("adds the carbon for a click right after the Eraser and back to Bond, before the new live model drew a frame (names 3)", async () => {
    await mount();
    await openWorkshop();
    const at = atom(1);
    // A tool the model is not edited with ends it; Text and Atom Label keep it (see their own tests).
    await menuCommand("tool.eraser");
    await act(async () => { frames(); await settle(); });
    const models = host.models.length;
    await menuCommand("tool.bond");
    // A live model of its own for the stored record, with no frame of its own yet.
    expect(host.models.length).toBe(models + 1);
    const drawnBefore = host.pictures.length;
    await act(async () => pointer("pointerdown", at));
    await act(async () => pointer("pointerup", { x: at.x + 2, y: at.y + 2 }));
    expect(host.pictures.length).toBeGreaterThan(drawnBefore);
    await until(() => object().atoms.length === 4);
    const added = object().atoms.at(-1)!.id;
    const bonds = object().bonds.filter(bond => bond.fromAtomId === added || bond.toAtomId === added);
    expect(bonds.map(bond => [bond.fromAtomId, bond.toAtomId].sort().join())).toEqual([["b", added].sort().join()]);
  });

  it("drops an edit under way at Undo and stores nothing; at another tool it finishes it, once, with the tool it was made with", async () => {
    await mount();
    await openWorkshop();
    // A turn first, so that Undo has something to take back.
    const box = liveLayer()!.querySelector("[data-live-model3d-outline]")!;
    const middle = { x: Number(box.getAttribute("x")) + 4, y: Number(box.getAttribute("y")) + 4 };
    await act(async () => pointer("pointerdown", middle, true));
    await act(async () => { pointer("pointermove", { x: middle.x + 30, y: middle.y + 10 }, true); frames(); });
    await act(async () => pointer("pointerup", { x: middle.x + 30, y: middle.y + 10 }, true));
    await act(async () => { frames(); await settle(); });
    const turned = digits();
    let open!: () => void;
    const tools = host.tools!;
    const place = tools.placeHydrogens!;
    tools.placeHydrogens = async (...args) => { await new Promise<void>(resolve => { open = resolve; }); return place(...args); };
    await click(atom(0));
    await act(async () => { await settle(); });
    await command("edit.undo");
    const undone = digits();
    expect(undone).not.toBe(turned);
    await act(async () => { open(); await settle(); frames(); await settle(); });
    expect(digits()).toBe(undone);
    await command("edit.redo");
    expect(digits()).toBe(turned);

    await click(atom(0));
    await act(async () => { await settle(); });
    await menuCommand("tool.select");
    await act(async () => { open(); await settle(); frames(); await settle(); });
    // The click was accepted before the tool changed: its carbon is stored (the other tool's own tests are in
    // MainWindow.edit3dToolChange.dom.test.tsx), as one Undo step.
    await until(() => object().atoms.length === 4);
    expect(digits()).not.toBe(turned);
    expect(await undoLabel()).toContain("Add atom in 3D");
    expect(digits()).toBe(turned);
  });

  it("keeps a click made while a pull still settles, and adds its carbon to the pulled shape once it is stored", async () => {
    await mount();
    await openWorkshop();
    const before = digits();
    await menuCommand("tool.select");
    const held = atom(0);
    await act(async () => { pointer("pointermove", held); frames(); });
    await act(async () => pointer("pointerdown", held));
    await act(async () => { await settle(); });
    await act(async () => { pointer("pointermove", { x: held.x - 15, y: held.y }); frames(); });
    const session = host.sessions.at(-1)!;
    await act(async () => { expect(session.frame(0.15)).toBe(true); frames(); });
    await act(async () => pointer("pointerup", { x: held.x - 15, y: held.y }));
    expect(session.state.phase).toBe("settling");
    await menuCommand("tool.bond");
    await act(async () => { frames(); await settle(); });
    await click(atom(2));
    await act(async () => { frames(); await settle(); });
    expect(digits()).toBe(before);
    await act(async () => { expect(session.answer()).toBe(true); });
    await until(() => object().atoms.length === 4);
    const added = object().atoms.at(-1)!;
    expect(object().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === ["c", added.id].sort().join())).toBe(true);
    // Two Undo steps: the carbon, then the pull under it.
    expect(await undoLabel()).toContain("Add atom in 3D");
    expect(object().atoms).toHaveLength(3);
    expect(digits()).not.toBe(before);
    expect(await undoLabel()).toContain("Pull atom in 3D");
    expect(digits()).toBe(before);
  });

  it("does not leave a click waiting after a pull undone before the page drew it", async () => {
    await mount();
    await openWorkshop();
    const before = digits();
    await menuCommand("tool.select");
    const held = atom(0);
    await act(async () => { pointer("pointermove", held); frames(); });
    await act(async () => pointer("pointerdown", held));
    await act(async () => { await settle(); });
    await act(async () => { pointer("pointermove", { x: held.x - 15, y: held.y }); frames(); });
    const session = host.sessions.at(-1)!;
    await act(async () => { expect(session.frame(0.15)).toBe(true); frames(); });
    await act(async () => pointer("pointerup", { x: held.x - 15, y: held.y }));
    // In one act, so that React draws once: the pull is stored, and Undo takes it back before the page draws it.
    await act(async () => {
      expect(session.answer()).toBe(true);
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "edit.undo" } }));
    });
    await act(async () => { frames(); await settle(); });
    expect(digits()).toBe(before);
    await menuCommand("tool.bond");
    await act(async () => { frames(); await settle(); });
    await click(atom(2));
    await until(() => object().atoms.length === 4);
  });

  it("never lets a press on the model reach the drawing's Bond tool behind it", async () => {
    await mount();
    await openWorkshop();
    const before = digits();
    // Empty space inside the box: a click turns nothing and draws nothing.
    const box = liveLayer()!.querySelector("[data-live-model3d-outline]")!;
    const corner = { x: Number(box.getAttribute("x")) + 3, y: Number(box.getAttribute("y")) + 3 };
    await click(corner);
    await act(async () => { frames(); await settle(); });
    expect(digits()).toBe(before);
    // On an atom: only the 3D edit, one step, one carbon.
    await click(atom(2));
    await until(() => object().atoms.length === 4);
    expect(object().bonds).toHaveLength(3);
    expect(await undoLabel()).toContain("Add atom in 3D");
    expect(digits()).toBe(before);
  });

  it("changes only the model's molecule for a click on the model over another molecule's drawing", async () => {
    const base = drawing();
    const under = chain(2);
    const other: MoleculeObject = {
      ...under, id: "n", atoms: under.atoms.map(each => ({ ...each, id: `n${each.id}`, y: each.y + 2 })),
      bonds: [{ id: "nab", fromAtomId: "na", toAtomId: "nb", order: "single" }]
    };
    // Behind the model: drawn first. (One drawn after it covers the model there, and the page takes the press.)
    await mount({ ...base, pages: [{ ...base.pages[0]!, objects: [other, ...base.pages[0]!.objects] }] });
    await openWorkshop();
    const otherBefore = JSON.stringify(snapshot().pages[0]!.objects.find(each => each.id === "n"));
    await click(atom(0));
    await until(() => object().atoms.length === 4);
    expect(snapshot().pages[0]!.objects).toHaveLength(2);
    expect(JSON.stringify(snapshot().pages[0]!.objects.find(each => each.id === "n"))).toBe(otherBefore);
    expect(await undoLabel()).toContain("Add atom in 3D");
  });

  it("is ready for the next click after a commit undone in the same render (the every-render effect)", async () => {
    await mount();
    await openWorkshop();
    const before = digits();
    const editor = () => (host.models.at(-1) as unknown as { editor?: { waiting?: { document?: unknown } } }).editor;
    // The edit waits at its hydrogens until the act below, so that its commit and the Undo come in one render.
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    const tools = host.tools!;
    const place = tools.placeHydrogens!;
    tools.placeHydrogens = async (...args) => { await gate; return place(...args); };
    await click(atom(0));
    await act(async () => { await settle(); });
    expect(object().atoms).toHaveLength(3);
    // In one act, so that React draws once: the commit lands, and Undo takes it back before the page draws again. The
    // document drawn is then the very one from before the commit, and no sync comes.
    let committed = false;
    await act(async () => {
      open();
      for (let round = 0; round < 200 && !editor()?.waiting?.document; round += 1) await new Promise(resolve => setTimeout(resolve, 1));
      committed = editor()?.waiting?.document !== undefined;
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "edit.undo" } }));
    });
    expect(committed).toBe(true);
    await act(async () => { frames(); await settle(); });
    expect(digits()).toBe(before);
    // Nothing waits for the record that will never come back: the next click is taken and stored.
    expect(editor()?.waiting).toBeUndefined();
    tools.placeHydrogens = place;
    await click(atom(2));
    await until(() => object().atoms.length === 4);
    const added = object().atoms.at(-1)!;
    expect(object().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === ["c", added.id].sort().join())).toBe(true);
    expect(await undoLabel()).toContain("Add atom in 3D");
    expect(digits()).toBe(before);
  });

  it.each(["3d", "both"] as const)("for a press in %s where a molecule drawn after the model lies over it: which molecule changes", async show => {
    // First the model alone, to learn where its atom 0 is drawn in this look.
    await mount();
    await openWorkshop(show);
    const spot = atom(0);
    const opened = snapshot();
    await act(async () => root.unmount());
    host.sessions.length = host.times.length = host.models.length = host.pictures.length = host.drawnWith.length = 0;
    root = createRoot(container);
    // Then the same document with another molecule drawn after the model, its first atom on the model's atom 0.
    const other: MoleculeObject = {
      ...chain(2), id: "n", x: spot.x, y: spot.y - 15,
      atoms: [{ id: "na", element: "C", x: spot.x, y: spot.y, formalCharge: 0 }, { id: "nb", element: "C", x: spot.x + 26, y: spot.y - 15, formalCharge: 0 }],
      bonds: [{ id: "nab", fromAtomId: "na", toAtomId: "nb", order: "single" }]
    };
    const objectOf = (id: string) => snapshot().pages[0]!.objects.find(each => each.id === id) as MoleculeObject;
    for (const target of ["page", "other"] as const) {
      if (target === "other") {
        await act(async () => root.unmount());
        host.sessions.length = host.times.length = host.models.length = host.pictures.length = host.drawnWith.length = 0;
        root = createRoot(container);
      }
      await mount({ ...opened, pages: [{ ...opened.pages[0]!, objects: [...opened.pages[0]!.objects, other] }] });
      await openWorkshop(show);
      const [modelBefore, otherBefore, recordBefore] = [JSON.stringify(object()), JSON.stringify(objectOf("n")), JSON.stringify(readModel3d(object()))];
      const press = atom(0);
      // Both are there: the model draws its atom 0 where the other molecule's first atom is.
      expect(Math.hypot(press.x - spot.x, press.y - spot.y)).toBeLessThan(0.01);
      // The other molecule's own drawing is on the page, to press on.
      expect(container.querySelector<HTMLElement>("[data-object-id='n']")).not.toBeNull();
      const element = container.querySelector<HTMLElement>("[data-object-id='n']");
      const on = target === "other" && element ? element : page();
      const send = (type: string, at: { x: number; y: number }) => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y });
        Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
        on.dispatchEvent(event);
        if (type === "pointerup") on.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
      };
      await act(async () => { send("pointermove", press); frames(); });
      await act(async () => send("pointerdown", press));
      await act(async () => send("pointerup", { x: press.x + 1, y: press.y + 1 }));
      await act(async () => { for (let i = 0; i < 40; i += 1) { frames(50); await new Promise(resolve => setTimeout(resolve, 2)); } });
      const objects = snapshot().pages[0]!.objects;
      const modelSame = JSON.stringify(object()) === modelBefore && JSON.stringify(readModel3d(object())) === recordBefore;
      const otherSame = JSON.stringify(objectOf("n")) === otherBefore;
      if (target === "other") {
        // On the other molecule's own drawing, as the browser hands a press on its stroke: only it grows.
        expect(modelSame).toBe(true);
        expect(otherSame).toBe(false);
        expect(objectOf("n").atoms).toHaveLength(3);
        expect(objects).toHaveLength(2);
      } else if (show === "3d") {
        // Within the other molecule's reach but on the page itself (off its stroke): the live model gives the press up
        // to what is drawn over it, the page's Bond tool finds no atom it may use, and its fallback grows the SELECTED
        // molecule, which is the model's, whose drawing is hidden in 3D (MainWindow.tsx applySingleBondDocumentAtPoint
        // -> documentWorkflow.ts nativeSingleBondToolAtPoint -> getSelectedMolecule -> extendNativeCarbonChain; no
        // moleculeDrawingHidden check on that path). The hidden drawing gains a carbon and its 3D record goes out of
        // date. Left as it is in the try-out, and said so in the handoff.
        expect(otherSame).toBe(true);
        expect(object().atoms).toHaveLength(4);
        expect(readModel3d(object()).status).toBe("outdated");
        expect(objects).toHaveLength(2);
      } else {
        // In Both the selected molecule's drawing is not at the press, so the same fallback inserts a new bond there:
        // neither molecule changes.
        expect(modelSame).toBe(true);
        expect(otherSame).toBe(true);
        expect(objects).toHaveLength(3);
      }
    }
  });

  it("leaves no engine session, abort or frame behind when the window goes while an edit runs", async () => {
    await mount();
    await openWorkshop();
    const tools = host.tools!;
    const place = tools.placeHydrogens!;
    const signals: AbortSignal[] = [];
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    tools.placeHydrogens = async (molfile, shape, signal) => { signals.push(signal); await gate; return place(molfile, shape, signal); };
    await click(atom(0));
    await act(async () => { await settle(); });
    expect(signals).toHaveLength(1);
    await act(async () => root.render(createElement("div")));
    expect(signals[0]!.aborted).toBe(true);
    await act(async () => { open(); await settle(); frames(); await settle(); });
    expect(host.sessions.every(session => session.closed)).toBe(true);
    expect(host.times.every(time => time.waiting() === 0)).toBe(true);
    expect(host.fakes.every(fake => fake.stopped)).toBe(true);
  });

  it("lights the atom under the pointer at the release, not the one pressed, once a drag ends", async () => {
    await mount(drawing(chain(4)));
    await openWorkshop();
    host.moveAtom = async () => ({ status: "back", reason: "test", startDistance: 1, candidates: [] });
    const [held, neighbor] = [atom(0), atom(1)];
    const arrowStart = () => {
      const d = liveLayer()!.querySelector("[data-live-model3d-arrow]")?.getAttribute("d");
      const match = d && /^M(-?[\d.]+) (-?[\d.]+)/.exec(d);
      return match ? { x: Number(match[1]), y: Number(match[2]) } : undefined;
    };
    await act(async () => { pointer("pointermove", held); frames(); });
    expect(arrowStart()).toEqual({ x: expect.closeTo(held.x, 2), y: expect.closeTo(held.y, 2) });
    // Let go over the bonded neighbor (no snap there): the atom goes back, and the arrow is the neighbor's.
    await act(async () => pointer("pointerdown", held));
    await act(async () => { pointer("pointermove", { x: held.x - 20, y: held.y + 20 }); frames(); });
    await act(async () => { pointer("pointermove", neighbor); frames(); });
    await act(async () => pointer("pointerup", neighbor));
    await until(() => host.moveCalls.length === 1);
    await act(async () => { frames(300); frames(); });
    expect(arrowStart()).toEqual({ x: expect.closeTo(neighbor.x, 2), y: expect.closeTo(neighbor.y, 2) });
    // Let go over empty space: no arrow at all.
    await act(async () => pointer("pointerdown", neighbor));
    await act(async () => { pointer("pointermove", { x: neighbor.x, y: neighbor.y + 45 }); frames(); });
    await act(async () => pointer("pointerup", { x: neighbor.x, y: neighbor.y + 45 }));
    await until(() => host.moveCalls.length === 2);
    await act(async () => { frames(300); frames(); });
    expect(arrowStart()).toBeUndefined();
  });

  it("lights the two hydrogens that give way only where the look shows hydrogens", async () => {
    await mount(drawing(chain(5)));
    await openWorkshop();
    const snapOnto = async () => {
      const [held, target] = [atom(0), atom(3)];
      await act(async () => pointer("pointerdown", held));
      await act(async () => { pointer("pointermove", { x: (held.x + target.x) / 2, y: held.y + 20 }); frames(); });
      await act(async () => { pointer("pointermove", { x: target.x + 1, y: target.y }); frames(); frames(200); });
      expect(liveLayer()!.querySelector("[data-live-model3d-bond]")).not.toBeNull();
      const rings = [...liveLayer()!.querySelectorAll("[data-live-model3d-lit='hover']")]
        .map(ring => ({ x: Number(ring.getAttribute("cx")), y: Number(ring.getAttribute("cy")) }));
      // Each on a hydrogen drawn in that same picture (record atoms after the five carbons), not in empty space.
      const hydrogens = last().atoms.filter(drawn => Number(drawn.id) >= 5);
      for (const ring of rings) expect(hydrogens.some(h => Math.hypot(h.x - ring.x, h.y - ring.y) < 1e-3)).toBe(true);
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
      await act(async () => { pointer("pointerup", { x: target.x + 1, y: target.y }); frames(); await settle(); });
      return rings;
    };
    // "Polar only", the default: the carbons' hydrogens are hidden, and so are their rings.
    expect(await snapOnto()).toEqual([]);
    // Every hydrogen shown (set on the model directly; the panel's own setting is tested with the panel).
    const model = (host.models.at(-1) as unknown as { model: { settings: Record<string, unknown> } }).model;
    model.settings = { ...model.settings, hydrogens: "all" };
    await act(async () => { frames(); await settle(); });
    expect(await snapOnto()).toHaveLength(2);
    expect(host.closeCalls).toHaveLength(0);
  });

  it("keeps the Bond tool when 2D, 3D or Both is chosen", async () => {
    await mount();
    await openWorkshop();
    const tool = () => window.__CHEMDRAFT_AGENT__!.snapshot().activeToolCommandId;
    for (const commandId of ["structure.model3d.showBoth", "structure.model3d.show3d", "structure.model3d.show2d", "structure.model3d.showBoth"]) {
      await menuCommand(commandId);
      await act(async () => { frames(0); frames(1000); frames(); await settle(); });
      expect(tool()).toBe("tool.bond");
    }
    await vi.waitFor(() => expect(stored().show).toBe("both"));
    expect(liveLayer()).not.toBeNull();
  });

  it("with the switch off, choosing 3D or Both with the Bond tool still turns to the Select tool", async () => {
    window.history.replaceState(null, "", "/?agentBridge=1");
    await mount();
    const tool = () => window.__CHEMDRAFT_AGENT__!.snapshot().activeToolCommandId;
    await menuCommand("tool.bond");
    expect(tool()).toBe("tool.bond");
    await menuCommand("structure.model3d.show3d");
    await act(async () => {
      await settle();
      frames(0);
      frames(LIVE_OPEN_MS + 1);
      host.sessions.forEach(each => each.converge());
      frames();
      await settle();
    });
    expect(tool()).toBe("tool.select");
  });

  it("with the switch off, the Bond tool ends the live model as before", async () => {
    window.history.replaceState(null, "", "/?agentBridge=1");
    await mount();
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
    expect(liveLayer()).not.toBeNull();
    await menuCommand("tool.bond");
    expect(liveLayer()).toBeNull();
    expect(host.sessions[0]?.closed).toBe(true);
    // No editor, so no lease on a spare engine: no worker at all.
    expect(host.toolCalls).toBe(0);
  });

  it("wants a spare engine when the editor appears and after an edit, only while still, and ends it with the editor", async () => {
    const quiets: (() => boolean)[] = [];
    let ends = 0;
    host.tools!.spare = { want: quiet => { quiets.push(quiet); }, end: () => { ends += 1; } };
    await mount();
    await openWorkshop();
    // The Select arrow's editor (for its keys) opened with the model, and the Bond tool's took its place.
    expect(host.toolCalls).toBe(2);
    expect(ends).toBe(1);
    ends = 0;
    expect(quiets.length).toBeGreaterThan(0);
    expect(quiets.at(-1)!()).toBe(true);
    const tools = host.tools!;
    const place = tools.placeHydrogens!;
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    tools.placeHydrogens = async (molfile, shape, signal) => { await gate; return place(molfile, shape, signal); };
    const atomsBefore = object().atoms.length;
    await click(atom(0));
    // An edit runs: never quiet, whichever word was given last.
    expect(quiets.at(-1)!()).toBe(false);
    const asked = quiets.length;
    open();
    await until(() => object().atoms.length === atomsBefore + 1);
    expect(quiets.length).toBeGreaterThan(asked);
    await vi.waitFor(async () => {
      await act(async () => { frames(); await settle(); });
      expect(quiets.at(-1)!()).toBe(true);
    });
    expect(ends).toBe(0);
    await menuCommand("tool.eraser");
    expect(ends).toBe(1);
    // An ended editor asks for nothing more.
    const after = quiets.length;
    await act(async () => { pointer("pointermove", atom(0)); frames(); });
    expect(quiets.length).toBe(after);
  });

  describe("element and number keys", () => {
    type Keys = KeyboardEventInit & { capsLock?: boolean };
    /** A key pressed with the pointer where it is. */
    async function press(key: string, { capsLock = false, ...init }: Keys = {}) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      if (capsLock) vi.spyOn(event, "getModifierState").mockImplementation(modifier => modifier === "CapsLock");
      await act(async () => { document.body.dispatchEvent(event); });
    }
    const point = async (at: { x: number; y: number }) => act(async () => { pointer("pointermove", at); frames(); });
    const elements = () => object().atoms.map(each => each.element).join("");
    const atomCount = () => object().atoms.length;
    const activeTool = () => window.__CHEMDRAFT_AGENT__!.snapshot().activeToolCommandId;
    /** A point of the bond between drawn atoms 0 and 1, away from both. */
    const middle = () => {
      const [a, b] = [atom(0), atom(1)];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    async function idle() {
      for (let round = 0; round < 20; round += 1) {
        await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
      }
    }

    it("changes the pointed atom in one Undo step that Undo and Redo give back digit for digit", async () => {
      await mount(drawing(chain(3)));
      await openWorkshop();
      const before = digits();
      await point(atom(2));
      await press("n");
      await until(() => elements() === "CCN");
      expect(status()).toBe("C3 is nitrogen now");
      const after = digits();
      expect(readModel3d(object()).status).toBe("current");
      expect(await undoLabel()).toContain("Change element");
      expect(digits()).toBe(before);
      await command("edit.redo");
      expect(digits()).toBe(after);
      // A key with Control stays the window's, the model lit or not.
      await point(atom(2));
      await press("z", { ctrlKey: true });
      expect(digits()).toBe(before);
    });

    it("reads the user's own keys: an element on another key, a key switched off", async () => {
      saveKeybindingSettings({ scheme: "chemdraw", overrides: { chemdraw: {
        atom: { "atom.setHoveredElement.N": ["j"], "atom.setHoveredElement.O": [] }
      } } });
      await mount(drawing(chain(3)));
      await openWorkshop();
      const before = digits();
      await point(atom(0));
      await press("n");
      await press("o");
      await idle();
      expect(digits()).toBe(before);
      expect(host.changeCalls).toHaveLength(0);
      await press("j");
      await until(() => elements() === "NCC");
    });

    it("reads Caps Lock as the hover keys do in the drawing", async () => {
      await mount(drawing(chain(3)));
      await openWorkshop();
      await point(atom(0));
      // Without that, "N" is the nitro label.
      await press("N", { code: "KeyN", capsLock: true });
      await until(() => elements() === "NCC");
    });

    it("changes only the model's atom where it lies over another molecule's atom", async () => {
      const initial = drawing(chain(3));
      await mount(initial);
      await openWorkshop();
      const at = atom(0);
      // A second molecule whose first atom is right under the model's.
      const other: MoleculeObject = { ...chain(2), id: "other", x: at.x, y: at.y - 15,
        atoms: chain(2).atoms.map(each => ({ ...each, x: at.x + each.x - 100, y: at.y + each.y - 100 })) };
      const model = object();
      await act(async () => root.unmount());
      root = createRoot(container);
      const both = { ...initial, pages: [{ ...initial.pages[0]!, objects: [other, model] }] };
      await mount(both);
      await menuCommand("tool.bond");
      await act(async () => { frames(); await settle(); });
      const theirs = () => JSON.stringify(snapshot().pages[0]!.objects.find(candidate => candidate.id === "other"));
      const behind = theirs();
      expect(Math.hypot(other.atoms[0]!.x - atom(0).x, other.atoms[0]!.y - atom(0).y)).toBeLessThan(20);
      await point(atom(0));
      await press("o");
      await until(() => elements() === "OCC");
      expect(theirs()).toBe(behind);
    });

    it("sets the order of the pointed bond with 2, 3 and 1, and says when it is that already", async () => {
      await mount(drawing(chain(3)));
      await openWorkshop();
      const order = () => object().bonds[0]!.order;
      await point(middle());
      await press("2");
      await until(() => order() === "double");
      await point(middle());
      await press("2");
      await until(() => status() === "C1-C2 is a double bond already");
      await press("3");
      await until(() => order() === "triple");
      await point(middle());
      await press("1");
      await until(() => order() === "single");
      expect(atomCount()).toBe(3);
      // Off the bond: its hover words would replace what Undo says.
      await point({ x: 5, y: 5 });
      expect(await undoLabel()).toContain("Change bond order in 3D");
      expect(order()).toBe("triple");
    });

    it("says that a group, a ring, a charge, Delete and the arrows do nothing on a model, and lets none reach the drawing", async () => {
      await mount(drawing(chain(3)));
      await openWorkshop();
      const before = digits();
      await point(atom(1));
      for (const key of ["O", "P", "2", "3", "4", "+", "-", ".", "x", "Delete", "Backspace", "ArrowRight"]) {
        await press("n", { ctrlKey: true, altKey: true });
        await press(key);
        expect([key, status()]).toEqual([key, "This doesn't work on a 3D model yet."]);
      }
      await point(middle());
      for (const key of ["a", "b", "w", "5", "Delete"]) {
        await press(key);
        expect([key, status()]).toEqual([key, "This doesn't work on a 3D model yet."]);
      }
      await idle();
      expect(digits()).toBe(before);
      expect(activeTool()).toBe("tool.bond");
      // A tool key stays the window's.
      await point(atom(1));
      await press(" ", { code: "Space" });
      expect(activeTool()).toBe("tool.select");
    });

    it("puts an oxygen on the new carbon that is shown though not stored yet", async () => {
      await mount(drawing(chain(3)));
      await openWorkshop();
      let open!: () => void;
      host.growGate = new Promise<void>(resolve => { open = resolve; });
      const picturesBefore = host.pictures.length;
      await click(atom(2));
      await until(() => host.pictures.slice(picturesBefore).some(picture => picture.atoms.some(each => each.id === "3")));
      expect(atomCount()).toBe(3);
      await point(atom(3));
      await press("o");
      open();
      await until(() => elements() === "CCCO");
      expect(status()).toBe("C4 is oxygen now");
      expect(await undoLabel()).toContain("Change element");
      expect(elements()).toBe("CCCC");
      expect(await undoLabel()).toContain("Add atom in 3D");
      expect(atomCount()).toBe(3);
    });

    it("does nothing while an atom is dragged, and says so", async () => {
      await mount(drawing(chain(3)));
      await openWorkshop();
      const before = digits();
      const held = atom(0);
      await point(held);
      await act(async () => pointer("pointerdown", held));
      await act(async () => { pointer("pointermove", { x: held.x - 25, y: held.y }); frames(); });
      for (const key of ["n", "Delete", " "]) {
        await act(async () => { await window.__CHEMDRAFT_AGENT__!.command("view.toggleRulers"); });
        await press(key);
        expect([key, status()]).toEqual([key, "Finish or cancel the current drag first"]);
      }
      expect(activeTool()).toBe("tool.bond");
      await press("Escape");
      await act(async () => pointer("pointerup", { x: 50, y: 50 }));
      await idle();
      expect(digits()).toBe(before);
      expect(host.changeCalls).toHaveLength(0);
    });

    it("holds every key while the model turns, and takes the next at the atom the pointer is let go on", async () => {
      await mount(drawing(chain(3)));
      await openWorkshop();
      const before = digits();
      const [a, b, c] = [atom(0), atom(1), atom(2)];
      const from = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 + 8 };
      // The pointer rested on the middle atom, then a turn begins in empty space.
      await point(b);
      await point(from);
      await act(async () => pointer("pointerdown", from));
      await act(async () => { pointer("pointermove", { x: from.x + 30, y: from.y + 22 }); frames(); });
      // No key reaches an atom, and none goes on to the page's selection: a Delete would take the drawing.
      for (const key of ["Delete", "n"]) {
        await press(key);
        expect([key, status()]).toEqual([key, "Finish or cancel the current drag first"]);
      }
      expect(object().atoms).toHaveLength(3);
      expect(host.changeCalls).toHaveLength(0);
      // Let go on a drawn atom of the turned model, and the very next key is that atom's.
      const there = atom(2);
      await act(async () => { pointer("pointerup", there); frames(); });
      await press("n");
      await until(() => elements() === "CCN");
      expect(status()).toBe("C3 is nitrogen now");
      expect(before).not.toBe(digits());
    });

    it("drops a key that waits at Esc", async () => {
      await mount(drawing(chain(3)));
      await openWorkshop();
      const before = digits();
      let open!: () => void;
      host.growGate = new Promise<void>(resolve => { open = resolve; });
      await click(atom(2));
      await point(atom(0));
      await press("o");
      await press("Escape");
      open();
      await idle();
      expect(digits()).toBe(before);
      expect(host.changeCalls).toHaveLength(0);
      expect(activeTool()).toBe("tool.bond");
    });

    it.each(["tool.select", "tool.bond"])("keeps the keys of a drawing with no model as before, with %s", async tool => {
      await mount(drawing(chain(3)));
      await menuCommand(tool);
      await act(async () => pointer("pointermove", { x: 100, y: 100 }));
      await press("n");
      expect(elements()).toBe("NCC");
      expect(host.changeCalls).toHaveLength(0);
    });

    describe("with the Select arrow", () => {
      /** The arrow on the model, as the Select arrow is when 3D was opened with the Bond tool. */
      async function arrow(molecule = chain(3)) {
        await mount(drawing(molecule));
        await openWorkshop();
        await menuCommand("tool.select");
        await act(async () => { frames(); await settle(); });
      }
      const editCalls = () => host.changeCalls.length + host.closeCalls.length + host.moveCalls.length;

      it("lights the atom and the bond quietly, and a key does what it does with the Bond tool, in one Undo step each", async () => {
        await arrow();
        const before = digits();
        await point(atom(2));
        // No arrow for a new carbon, and no sentence that promises a click.
        expect(liveLayer()!.querySelector("[data-live-model3d-arrow]")).toBeNull();
        expect(liveLayer()!.querySelector("[data-live-model3d-lit]")).not.toBeNull();
        await point(middle());
        expect(liveLayer()!.querySelector("[data-live-model3d-bond]")).not.toBeNull();
        expect(status()).not.toContain("Click");
        await point(atom(2));
        await press("n");
        await until(() => elements() === "CCN");
        expect(status()).toBe("C3 is nitrogen now");
        expect(activeTool()).toBe("tool.select");
        await point(middle());
        await press("2");
        await until(() => object().bonds[0]!.order === "double");
        expect(await undoLabel()).toContain("Change bond order in 3D");
        expect(await undoLabel()).toContain("Change element");
        expect(digits()).toBe(before);
        await command("edit.redo");
        expect(elements()).toBe("CCN");
      });

      it("says what the Bond tool says for a key that has no edit on a model, and for a model that can't be edited", async () => {
        await arrow();
        const before = digits();
        await point(atom(1));
        await press("2");
        expect(status()).toBe("This doesn't work on a 3D model yet.");
        await point(middle());
        await press("o");
        expect(status()).toBe("This doesn't work on a 3D model yet.");
        await idle();
        expect(digits()).toBe(before);
        expect(editCalls()).toBe(0);
      });

      it("leaves a key over nothing, over a flat molecule and while a text box is open to the window, as before", async () => {
        const other = { ...chain(2), id: "f", x: 400, atoms: chain(2).atoms.map(each => ({ ...each, id: `f${each.id}`, x: each.x + 300 })),
          bonds: [{ id: "fab", fromAtomId: "fa", toAtomId: "fb", order: "single" as const }] } as MoleculeObject;
        const { insertNativeTextObject } = await import("../../documentWorkflow");
        const base = drawing();
        const withOthers = insertNativeTextObject(
          { ...base, pages: [{ ...base.pages[0]!, objects: [...base.pages[0]!.objects, other] }] }, { x: 150, y: 250 }, "Conditions");
        await mount({ ...withOthers, selection: base.selection });
        await openWorkshop();
        await menuCommand("tool.select");
        await act(async () => { frames(); await settle(); });
        const before = digits();
        // Over nothing: the key is not the model's, and no drawing is edited.
        await point({ x: 20, y: 20 });
        await press("n");
        await idle();
        expect(digits()).toBe(before);
        expect(editCalls()).toBe(0);
        expect(status()).not.toContain("3D model");
        // Over a flat molecule: the drawing's own hover key.
        await point({ x: other.atoms[0]!.x, y: other.atoms[0]!.y });
        await press("n");
        const flat = () => (snapshot().pages[0]!.objects.find(candidate => candidate.id === "f") as MoleculeObject).atoms.map(each => each.element).join("");
        expect(flat()).toBe("NC");
        expect(digits()).toBe(before);
        // A text box open: a typed n is the box's, and the model under the pointer is not edited.
        const text = snapshot().pages[0]!.objects.find(candidate => candidate.type === "text")!;
        const glyph = container.querySelector(`[data-page-svg-object-visual="${text.id}"] text`)!;
        await act(async () => glyph.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: text.x + 5, clientY: text.y + 5 })));
        const box = container.querySelector<HTMLElement>(".text-object-editor");
        expect(box).not.toBeNull();
        await point(atom(2));
        await act(async () => { box!.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true })); });
        await idle();
        expect(editCalls()).toBe(0);
        expect(elements()).toBe("CCO");
      });

      it("leaves a click, a drag, a double click and the context menu to the model and the page, as before", async () => {
        await arrow(chain(4));
        const before = digits();
        const spot = atom(1);
        // A click selects; it adds no carbon and makes no step.
        await click(spot);
        await idle();
        expect(digits()).toBe(before);
        expect(editCalls()).toBe(0);
        // A drag on an atom pulls it with the model's own pull: nothing of the edit's moves.
        await act(async () => pointer("pointerdown", spot));
        await act(async () => { pointer("pointermove", { x: spot.x + 12, y: spot.y + 9 }); frames(); });
        await act(async () => pointer("pointerup", { x: spot.x + 12, y: spot.y + 9 }));
        await idle();
        expect(host.moveCalls).toHaveLength(0);
        expect(host.closeCalls).toHaveLength(0);
        expect(object().atoms).toHaveLength(4);
        // A drag on empty space inside the box turns the model: one "Turn" step.
        const empty = { x: atom(0).x - 12, y: atom(0).y - 12 };
        const [turnedFrom, turnedAt] = [atom(3), { x: atom(3).x + 18, y: atom(3).y + 18 }];
        await act(async () => pointer("pointerdown", empty));
        await act(async () => { pointer("pointermove", turnedAt); frames(); });
        await act(async () => pointer("pointerup", turnedAt));
        await idle();
        expect([turnedFrom.x, turnedFrom.y]).not.toEqual([atom(3).x, atom(3).y]);
        expect(host.moveCalls).toHaveLength(0);
        // A double click and the context menu are the page's.
        await act(async () => page().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: spot.x, clientY: spot.y })));
        await act(async () => page().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: spot.x, clientY: spot.y })));
        expect([...container.querySelectorAll("button")].some(button => button.textContent === DRAW_MODEL3D_VIEW_LABEL)).toBe(true);
        expect(editCalls()).toBe(0);
        expect(object().atoms).toHaveLength(4);
      });
    });
  });

  describe("with the Atom Label and Text tools", () => {
    const LABEL = "Edit Atom Label";
    const elements = () => object().atoms.map(each => each.element).join("");
    const point = async (at: { x: number; y: number }) => act(async () => { pointer("pointermove", at); frames(); });
    const boxes = () => container.querySelectorAll<HTMLInputElement>("[data-atom-label-editor][data-model3d-label-box]");
    const box = () => container.querySelector<HTMLInputElement>("[data-atom-label-editor][data-model3d-label-box]");
    async function idle() {
      for (let round = 0; round < 20; round += 1) {
        await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
      }
    }
    /** The model with `tool` on, ready for a click. */
    async function ready(tool: string, molecule = chain(3)) {
      await mount(drawing(molecule));
      await openWorkshop();
      await menuCommand(tool);
      await act(async () => { frames(); await settle(); });
    }
    /** A click on drawn atom `index`, and the box that opens there. */
    async function open(index: number) {
      await click(atom(index));
      await until(() => box() !== null);
      return box()!;
    }
    /** Typing as the page's input gets it: the text, in one input event. */
    async function type(text: string, input = box()!) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    const keyOn = (input: HTMLElement, key: string) =>
      act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });

    it.each(["tool.atom", "tool.text"])("opens the flat drawing's box on a click with %s, writes nothing while typing, and takes the name at Enter in one Undo step", async tool => {
      await ready(tool);
      const before = digits();
      const input = await open(2);
      expect(input.value).toBe("");
      expect(document.activeElement).toBe(input);
      expect(input.dataset.atomLabelEditor).toBe("true");
      expect(input.style.left).toContain("var(--page-scale)");
      // Pointing at atoms only: no arrow, no click sentence.
      expect(liveLayer()!.querySelector("[data-live-model3d-arrow]")).toBeNull();
      await type("N");
      await idle();
      expect(digits()).toBe(before);
      expect(host.changeCalls).toHaveLength(0);
      await keyOn(input, "Enter");
      await until(() => elements() === "CCN");
      expect(box()).toBeNull();
      expect(status()).toBe("C3 is nitrogen now");
      const after = digits();
      expect(readModel3d(object()).status).toBe("current");
      expect(await undoLabel()).toContain(LABEL);
      expect(digits()).toBe(before);
      await command("edit.redo");
      expect(digits()).toBe(after);
    });

    it("shows the atom's name selected when it has one, and reads Zn2+ as zinc with its charge", async () => {
      await ready("tool.atom", chain(3, i => i === 2 ? "O" : "C"));
      const input = await open(2);
      expect(input.value).toBe("O");
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(1);
      await type("Zn2+");
      await keyOn(input, "Enter");
      await until(() => elements() === "CCZn");
      expect(object().atoms[2]!.formalCharge).toBe(2);
      expect(status()).toBe("O3 is zinc (2+) now");
      expect(host.changeCalls[0]!.element).toEqual({ element: "Zn", typed: true, charge: 2 });
      expect(await undoLabel()).toContain(LABEL);
      expect(elements()).toBe("CCO");
      expect(object().atoms[2]!.formalCharge).toBe(0);
    });

    it("gives up at Escape, changes nothing for an untouched or a blank box, and takes the name when the box loses focus", async () => {
      await ready("tool.atom");
      const before = digits();
      let input = await open(1);
      await type("O");
      await keyOn(input, "Escape");
      expect(box()).toBeNull();
      input = await open(1);
      await keyOn(input, "Enter");
      expect(box()).toBeNull();
      input = await open(1);
      await type("  ");
      await keyOn(input, "Enter");
      await idle();
      expect(digits()).toBe(before);
      expect(host.changeCalls).toHaveLength(0);
      // No step was made: the one Undo takes back what came before (the model), not a label.
      expect(await undoLabel()).not.toContain(LABEL);
    });

    it("takes the name when the box loses focus while the window has it", async () => {
      await ready("tool.atom");
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const input = await open(1);
      await type("O");
      await act(async () => { input.blur(); });
      await until(() => elements() === "COC");
      expect(await undoLabel()).toContain(LABEL);
    });

    it("takes the first name at a click on another atom and opens the next box there", async () => {
      await ready("tool.atom");
      const first = await open(2);
      await type("N");
      await act(async () => pointer("pointerdown", atom(0)));
      await act(async () => pointer("pointerup", { x: atom(0).x + 2, y: atom(0).y + 2 }));
      await until(() => elements() === "CCN");
      await until(() => box()?.dataset.model3dLabelBox === "a");
      expect(boxes()).toHaveLength(1);
      expect(first.isConnected).toBe(false);
    });

    it("takes a name typed at once, in the first moment of the box, as it does one typed later", async () => {
      await ready("tool.atom");
      await click(atom(2));
      await until(() => box() !== null);
      // No frame between the opening and the typing.
      await type("O");
      await keyOn(box()!, "Enter");
      await until(() => elements() === "CCO");
    });

    it("keeps the keys for the box while it is open", async () => {
      await ready("tool.atom");
      const input = await open(1);
      await point(atom(2));
      await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true })); });
      await idle();
      expect(host.changeCalls).toHaveLength(0);
      expect(elements()).toBe("CCC");
      await keyOn(input, "Escape");
    });

    it("closes with no change at Undo, at a switch to 2D, and when the model's object is deleted", async () => {
      await ready("tool.atom");
      const base = digits();
      // Undo, after one change.
      let input = await open(2);
      await type("N");
      await keyOn(input, "Enter");
      await until(() => elements() === "CCN");
      await open(0);
      // Undo as a window without the box's focus forwards it: a focused field keeps its own text undo.
      await command(forceDocumentHistoryCommandId("edit.undo"));
      await until(() => box() === null);
      expect(digits()).toBe(base);
      // A switch to 2D.
      await open(0);
      await menuCommand("structure.model3d.show2d");
      await act(async () => { frames(0); frames(1000); frames(); await settle(); });
      expect(box()).toBeNull();
      expect(digits()).not.toContain("CCN");
      expect(host.changeCalls).toHaveLength(1);
    });

    it("says in the sentence it gives that another metal is not held yet, with the drawing, the model and Undo as they were", async () => {
      await ready("tool.atom");
      const before = digits();
      for (const [name, word] of [["Fe", "iron"], ["Cu2+", "copper"], ["Pd", "palladium"], ["Mg", "magnesium"]]) {
        const input = await open(1);
        await type(name!);
        await keyOn(input, "Enter");
        await idle();
        expect(status()).toBe(`The 3D model can hold zinc, but not ${word} yet.`);
        expect(box()).toBeNull();
        expect(digits()).toBe(before);
      }
      expect(host.changeCalls).toHaveLength(0);
      expect(await undoLabel()).not.toContain(LABEL);
    });

    it("leaves the Text tool's empty paper, a flat molecule and a text as before", async () => {
      const other = { ...chain(2), id: "f", atoms: chain(2).atoms.map(each => ({ ...each, id: `f${each.id}`, x: each.x + 300 })),
        bonds: [{ id: "fab", fromAtomId: "fa", toAtomId: "fb", order: "single" as const }] } as MoleculeObject;
      const base = drawing();
      await mount({ ...base, pages: [{ ...base.pages[0]!, objects: [...base.pages[0]!.objects, other] }] });
      await openWorkshop();
      await menuCommand("tool.text");
      await act(async () => { frames(); await settle(); });
      // Empty paper: the Text tool opens its text box, not an atom's.
      await click({ x: 50, y: 300 });
      expect(box()).toBeNull();
      expect(container.querySelector(".text-object-editor")).not.toBeNull();
      await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
      // A flat molecule's atom: the drawing's own label box.
      await click({ x: other.atoms[0]!.x, y: other.atoms[0]!.y });
      expect(box()).toBeNull();
      expect(host.changeCalls).toHaveLength(0);
      expect(object().atoms.map(each => each.element).join("")).toBe("CCO");
    });

    it("leaves the Dative Bond tool on a flat drawing as the drawing's own, and on the model lights a dashed arrow", async () => {
      await mount(drawing(chain(3, i => i === 2 ? "N" : "C")));
      await menuCommand("tool.dativeBond");
      await act(async () => { frames(); await settle(); });
      expect(liveLayer()).toBeNull();
      expect(container.querySelector("[data-live-model3d-dashed]")).toBeNull();
      await openWorkshop();
      await menuCommand("tool.dativeBond");
      await act(async () => { frames(); await settle(); });
      await point(atom(2));
      expect(liveLayer()!.querySelector("[data-live-model3d-arrow][data-live-model3d-dashed]")).not.toBeNull();
      // A carbon can't give: the sentence, and no arrow.
      await point(atom(1));
      expect(liveLayer()!.querySelector("[data-live-model3d-arrow]")).toBeNull();
      expect(status()).toBe("Can't put a zinc on C2: carbon has no lone pair to give.");
    });
  });

  it("stands the Atom Label box above the live model's layer, so that it is seen", async () => {
    await mount();
    await openWorkshop();
    await menuCommand("tool.atom");
    await act(async () => { frames(); await settle(); });
    await click(atom(0));
    const box = container.querySelector<HTMLElement>("[data-model3d-label-box]");
    expect(box).not.toBeNull();
    const layer = Number((liveLayer() as SVGElement).style.zIndex);
    expect(Number(box!.style.zIndex)).toBeGreaterThan(layer);
  });
});

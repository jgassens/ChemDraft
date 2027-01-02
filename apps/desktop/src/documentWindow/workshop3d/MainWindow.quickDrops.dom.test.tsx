// @vitest-environment jsdom
// A drop is where the pointer is let go, in the real MainWindow (try-out): a first drag on a model that was not selected joins
// though its release comes before a frame shows the snap; the Bond tool's drag from a flat molecule joins, or draws its ordinary
// bond, as the release point says; a kept press ends at a blur; Esc and a commit that throws end a flat drop's work in words; and a
// Delete after an edit takes no molecule whole with any tool, and takes nothing over the picture of a model while a tool that edits
// no model is picked. The real `joinModels` runs on the fake engine; the live models run on a clock the test turns by hand.
import { invoke } from "@tauri-apps/api/core";
import {
  createEmptyDocument, readModel3d, withModel3d, type ChemDraftDocument, type Model3dSettings, type MoleculeObject
} from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions, type LiveModel3dPicture } from "../../model3d";
import { FakeSession, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import type { EditTools } from "../../model3d/edit/editEngine";
import { coneShape, fakeTools } from "../../model3d/edit/editTestKit";
import type { CloseRingInput } from "../../model3d/edit/closeRing";
import type { JoinModelsInput } from "../../model3d/edit/joinModels";
import { otherModels } from "../../model3d/edit/joinModels";
import { JOIN_DROPPED, NO_EDIT_TOOL_ERASE, NOTHING_LIT_EDITED } from "../../model3d/edit/editWords";
import { buildModel3dRecordFromSession } from "../../model3d/record";
import { model3dDrawingView } from "../../model3d/view";
import { installDomRdkitLoader } from "../../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  /** The pictures of each live model, by its molecule's id. */
  pictures: new Map<string, LiveModel3dPicture[]>(),
  tools: undefined as EditTools | undefined,
  closeCalls: [] as CloseRingInput[],
  joinCalls: [] as JoinModelsInput[],
  /** Molecules the first-shape step makes no shape for. */
  noShape: new Set<string>(),
  /** A flat molecule's drop on a model waits for this, when set; and its commit's check throws when `checkThrows`. */
  gate: undefined as Promise<void> | undefined,
  checkThrows: false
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
vi.mock("../../model3d/edit/closeRing", async original => {
  const actual = await original<typeof import("../../model3d/edit/closeRing")>();
  return { ...actual, closeRing: (input: CloseRingInput) => { host.closeCalls.push(input); return actual.closeRing(input); } };
});
vi.mock("../../model3d/edit/joinModels", async original => {
  const actual = await original<typeof import("../../model3d/edit/joinModels")>();
  return { ...actual, joinModels: (input: JoinModelsInput) => { host.joinCalls.push(input); return actual.joinModels(input); } };
});
vi.mock("../../model3d/edit/flatSide", async original => {
  const actual = await original<typeof import("../../model3d/edit/flatSide")>();
  return { ...actual, joinFlatOntoModel: async (input: Parameters<typeof actual.joinFlatOntoModel>[0]) => {
    if (host.gate) await host.gate;
    const result = await actual.joinFlatOntoModel(input);
    return host.checkThrows && result.status === "joined" ? { ...result, check: () => { throw new Error("the test's check refuses it"); } } : result;
  } };
});
vi.mock("../../model3d", async original => {
  const actual = await original<typeof import("../../model3d")>();
  return {
    ...actual,
    // A flat molecule's first shape for the Bond tool's drop on a model is made by 3D Workshop's own step.
    firstModel3dShape: (asked: { molecule: MoleculeObject }) => coneFirstShape(asked),
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        const time = manualTime();
        host.times.push(time);
        const id = options.molecule.id;
        const surface = { draw: (picture: LiveModel3dPicture) => {
          host.pictures.set(id, [...host.pictures.get(id) ?? [], picture]);
          options.surface.draw(picture);
        }, clear: () => options.surface.clear() };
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

const UNITS = 20;
const A = "mol_join_001";
const B = "mol_join_002";
const paper = { color: "#ffffff", dark: false };

async function coneFirstShape(asked: { molecule: MoleculeObject }) {
  if (host.noShape.has(asked.molecule.id)) return { status: "unavailable" as const, reason: "RDKit could not embed a 3D shape" };
  // The wide end of a wedge stands out of the page, toward the viewer, so that its center has a side.
  const lifted = new Set(asked.molecule.bonds.flatMap(bond => bond.display?.bondStyle === "wedge" ? [bond.toAtomId] : []));
  const coords = Float64Array.from(asked.molecule.atoms.flatMap(atom => [atom.x / UNITS, -atom.y / UNITS, lifted.has(atom.id) ? 0.6 : 0]));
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
async function modeled(molecule: MoleculeObject, settings: Partial<Model3dSettings> = {}): Promise<MoleculeObject> {
  const middle = { x: molecule.x + molecule.width / 2, y: molecule.y + molecule.height / 2 };
  const coords = molecule.atoms.flatMap((atom, i) => [(atom.x - middle.x) / UNITS, (middle.y - atom.y) / UNITS, i % 2 ? 0.2 : -0.2]);
  const shape = await coneShape(molecule, coords);
  const record = buildModel3dRecordFromSession({
    molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape,
    view: model3dDrawingView({ rotation: quatFromAxisAngle([0, 1, 0], 0.2), unitsPerAngstrom: UNITS, offset: { x: 0, y: 0 } }), show: "3d"
  });
  return withModel3d(molecule, { ...record, settings: { ...record.settings, ...settings } });
}

/**
 * A molecule `id` by hand, its atoms `[element, dx, dy]` from (x, y), its bonds `[from, to, order, style?]` by atom number from 1, with
 * ids as a real document has them.
 */
function built(id: string, x: number, y: number, atoms: [string, number, number][], bonds: [number, number, "single" | "double", "wedge"?][]): MoleculeObject {
  const atomId = (i: number) => `${id}_atom_00${i + 1}`;
  const xs = atoms.map(([, dx]) => x + dx), ys = atoms.map(([, , dy]) => y + dy);
  return {
    id, type: "molecule", x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys),
    rotation: 0, style: {}, structureFormat: "molfile-v2000", structure: "",
    atoms: atoms.map(([element, dx, dy], i) => ({ id: atomId(i), element, x: x + dx, y: y + dy, formalCharge: 0 })),
    bonds: bonds.map(([a, b, order, style], i) => ({ id: `${id}_bond_00${i + 1}`, fromAtomId: atomId(a - 1), toAtomId: atomId(b - 1), order,
      ...(style ? { display: { bondStyle: style } } : {}) })),
    superatoms: [], rGroups: []
  };
}

/**
 * CCC(=O)/C=C/C, drawn as a zigzag: the double bond C5=C6 trans. The fake engine settles nothing, so the drawing is the shape
 * joined from: its C=O is 25 units (1.25 Å at 20 units per Å), as long as a real one, so that the shape is not called strained.
 */
const ketone = (id: string, x: number, y: number) => built(id, x, y,
  [["C", 0, 15], ["C", 26, 0], ["C", 52, 15], ["O", 52, 40], ["C", 78, 0], ["C", 104, 15], ["C", 130, 0]],
  [[1, 2, "single"], [2, 3, "single"], [3, 4, "double"], [3, 5, "single"], [5, 6, "double"], [6, 7, "single"]]);
const ethane = (id: string, x: number, y: number) => built(id, x, y, [["C", 0, 0], ["C", 26, 15]], [[1, 2, "single"]]);
/** Butan-2-ol with a wedge from C2 to the oxygen. */
const wedged = (id: string, x: number, y: number) => built(id, x, y,
  [["C", 0, 15], ["C", 26, 0], ["O", 26, -30], ["C", 52, 15], ["C", 78, 0]],
  [[1, 2, "single"], [2, 3, "single", "wedge"], [2, 4, "single"], [4, 5, "single"]]);
/** trans-But-2-ene, drawn as a zigzag. */
const butene = (id: string, x: number, y: number) => built(id, x, y,
  [["C", 0, 15], ["C", 26, 0], ["C", 52, 15], ["C", 78, 0]], [[1, 2, "single"], [2, 3, "double"], [3, 4, "single"]]);

/** Which side of the line a-b the point p is on. */
const sideOf = (a: { x: number; y: number }, b: { x: number; y: number }, p: { x: number; y: number }) =>
  Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));

function drawing(objects: ChemDraftDocument["pages"][number]["objects"]): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Join in 3D", now: "2026-12-31T08:00:00.000Z", pageId: "p" });
  return { ...empty, pages: [{ ...empty.pages[0]!, objects }], selection: { pageId: "p", objectIds: [objects[0]!.id] } };
}

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

beforeAll(async () => {
  installDomRdkitLoader(setRdkitModuleLoader);
  await ensureRdkit();
}, 120_000);
afterAll(() => resetRdkitForTesting());

describe("drops in 3D, in the window (try-out)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture, has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = host.closeCalls.length = host.joinCalls.length = 0;
    host.noShape.clear();
    host.pictures.clear();
    host.gate = undefined;
    host.checkThrows = false;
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
  const command = (commandId: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(commandId); });
  const menuCommand = (commandId: string) => act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const frames = (ms = 16) => host.times.forEach(time => time.frame(ms));
  /** Where molecule `id`'s live model drew record atom `index` last. */
  const liveAtom = (id: string, index: number) => {
    const found = host.pictures.get(id)?.at(-1)?.atoms.find(candidate => candidate.id === String(index));
    if (!found) throw new Error(`atom ${index} of ${id} is not drawn`);
    return { x: found.x, y: found.y };
  };
  /** Where the page draws atom `index` of the stored model of `id`, seen from the live molecule `heldId`. */
  const storedAtom = (heldId: string, id: string, index: number) =>
    otherModels(snapshot().pages[0]!, heldId, paper).find(each => each.molecule.id === id)!.atoms.find(each => each.index === index)!;
  const pages = () => JSON.stringify(snapshot().pages);

  async function mount(initial: ChemDraftDocument, tryout = true) {
    window.history.replaceState(null, "", tryout ? "/?agentBridge=1&edit3d=1" : "/?agentBridge=1");
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    const { width, height } = initial.pages[0]!;
    page().getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
    await act(async () => { await Promise.resolve(); });
  }

  /** Opens the selected molecule's model, then takes `tool`. */
  async function openWorkshop(id: string, tool: string) {
    await menuCommand("structure.openInteractive3d");
    await act(async () => {
      await settle(); frames(0); frames(LIVE_OPEN_MS + 1);
      host.sessions.forEach(each => each.converge());
      frames(); await settle();
    });
    await vi.waitFor(() => expect(readModel3d(molecule(id)!).status).toBe("current"));
    await menuCommand(tool);
    await act(async () => { frames(); await settle(); });
    expect(container.querySelector(`[data-workshop3d-live='${id}']`)).not.toBeNull();
  }

  function pointer(type: string, at: { x: number; y: number }) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    page().dispatchEvent(event);
    if (type === "pointerup") page().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
  }

  async function until(done: () => boolean, rounds = 300) {
    for (let round = 0; round < rounds && !done(); round += 1) {
      await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
    }
    expect(done(), `status line: ${status()}`).toBe(true);
    await act(async () => { frames(300); frames(); await settle(); });
  }

  /** Drags atom `from` of the live model of `heldId` onto `to`, coming from `side`, snapping 8 px away, and lets go there. */
  async function dragOnto(heldId: string, from: number, to: { x: number; y: number }, side: -1 | 1) {
    const held = liveAtom(heldId, from);
    await act(async () => { pointer("pointermove", held); frames(); });
    await act(async () => pointer("pointerdown", held));
    await act(async () => { pointer("pointermove", { x: to.x + side * 40, y: to.y }); frames(); });
    await act(async () => { pointer("pointermove", { x: to.x + side * 8, y: to.y }); frames(); frames(200); });
    expect(container.querySelector(`[data-workshop3d-live='${heldId}'][data-workshop3d-raised='true']`)).not.toBeNull();
    await act(async () => pointer("pointerup", { x: to.x + side * 8, y: to.y }));
  }


  const flatAtom = (id: string, index: number) => { const at = molecule(id)!.atoms[index]!; return { x: at.x, y: at.y }; };
  const raised = (id: string) => container.querySelector(`[data-workshop3d-live='${id}'][data-workshop3d-raised='true']`) !== null;
  const escape = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  /** Frames and microtasks, with nothing to wait for. */
  async function idle(rounds = 30) {
    for (let round = 0; round < rounds; round += 1) await act(async () => { frames(50); await new Promise(resolve => setTimeout(resolve, 1)); });
  }


  /** A pointer event on the flat molecule's own element, which holds the drag (as pointer capture does). */
  function onFlat(id: string, type: string, at: { x: number; y: number }) {
    const target = container.querySelector(`[data-object-id='${id}']`)!;
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    target.dispatchEvent(event);
  }
  async function key(name: "Delete" | "Backspace") {
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });
  }
  async function keyUp(name: "Delete" | "Backspace") {
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keyup", { key: name, bubbles: true, cancelable: true })); });
  }
  const where = () => ({ x: 700, y: 700 });
  const point = (at: { x: number; y: number }) => act(async () => { pointer("pointermove", at); frames(); });

  describe("a release with no frame painted since the move", () => {
    const A = "mol_join_001", B = "mol_join_002";

    it("joins a held atom of a live model dropped on another model's atom", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))]));
      await openWorkshop(A, "tool.bond");
      const [from, to] = [liveAtom(A, 2), storedAtom(A, B, 0)];
      await act(async () => pointer("pointerdown", from));
      // Moved and let go in one go, as a flick of the hand does: no frame shows the snap.
      await act(async () => {
        pointer("pointermove", { x: to.x - 40, y: to.y });
        pointer("pointermove", { x: to.x - 8, y: to.y });
        pointer("pointerup", { x: to.x - 8, y: to.y });
      });
      await until(() => molecule(B) === undefined);
      expect(molecule(A)!.atoms).toHaveLength(6);
      expect(status()).toBe("Joined C3 to C1 of the other molecule.");
      expect(status()).not.toContain("until it snaps");
    });

    it("joins the first drag on a model that was not selected, let go where the snap is first made by the release itself", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))]));
      await openWorkshop(A, "tool.bond");
      const [from, to] = [storedAtom(A, B, 0), liveAtom(A, 2)];
      await act(async () => {
        pointer("pointerdown", from);
        pointer("pointermove", { x: to.x + 40, y: to.y });
        // Let go over the atom with no move there: the model is not live yet, and no frame showed the snap.
        pointer("pointerup", { x: to.x + 8, y: to.y });
        expect(container.querySelector(`[data-workshop3d-live='${B}']`)).toBeNull();
      });
      await until(() => molecule(A) === undefined);
      expect(molecule(B)!.atoms).toHaveLength(6);
      expect(status()).toBe("Joined C1 to C3 of the other molecule.");
    });
  });

  describe("the Bond tool's drag from a flat molecule's atom: the target is asked again at the release point", () => {
    const B = "mol_join_002", F = "mol_flat_01";

    it("draws its ordinary bond, and joins nothing, when it is let go off the model it was last over", async () => {
      await mount(drawing([ethane(F, 120, 160), await modeled(chain(B, 230, 85))]));
      await menuCommand("tool.bond");
      const [from, to] = [flatAtom(F, 1), storedAtom(F, B, 0)];
      await act(async () => onFlat(F, "pointerdown", from));
      await act(async () => onFlat(F, "pointermove", { x: from.x + 30, y: from.y - 20 }));
      await act(async () => onFlat(F, "pointermove", { x: to.x + 4, y: to.y + 3 }));
      expect(container.querySelector("[data-workshop3d-drop-target]")).not.toBeNull();
      // Let go far from it, with no move between.
      const away = { x: 160, y: 300 };
      await act(async () => onFlat(F, "pointerup", away));
      await idle();
      expect(molecule(B)!.atoms).toHaveLength(3);
      expect(molecule(F)!.atoms).toHaveLength(3);
      expect(host.joinCalls).toHaveLength(0);
      expect(container.querySelector("[data-workshop3d-drop-target]")).toBeNull();
    });

    it("joins onto the model's atom it is let go on, though the last move was elsewhere", async () => {
      await mount(drawing([ethane(F, 120, 160), await modeled(chain(B, 230, 85))]));
      await menuCommand("tool.bond");
      const [from, to] = [flatAtom(F, 1), storedAtom(F, B, 0)];
      await act(async () => onFlat(F, "pointerdown", from));
      await act(async () => onFlat(F, "pointermove", { x: from.x + 30, y: from.y - 20 }));
      expect(container.querySelector("[data-workshop3d-drop-target]")).toBeNull();
      await act(async () => onFlat(F, "pointerup", { x: to.x + 4, y: to.y + 3 }));
      await until(() => molecule(B) === undefined);
      expect(molecule(F)!.atoms).toHaveLength(5);
      expect(status()).toBe("Joined C2 to C1 of the other molecule.");
    });

    it("draws the bond of the last preview when it is let go at another point far from the model: one Undo step", async () => {
      await mount(drawing([ethane(F, 120, 160), await modeled(chain(B, 230, 85))]));
      await menuCommand("tool.bond");
      const from = flatAtom(F, 1);
      const last = { x: from.x - 10, y: from.y + 60 };
      const drawn = async (release: { x: number; y: number }) => {
        await act(async () => onFlat(F, "pointerdown", from));
        await act(async () => onFlat(F, "pointermove", last));
        await act(async () => onFlat(F, "pointerup", release));
        await idle();
        expect(molecule(F)!.atoms).toHaveLength(3);
        const end = molecule(F)!.atoms[2]!;
        return { x: end.x, y: end.y };
      };
      const control = await drawn(last);
      await command("edit.undo");
      expect(molecule(F)!.atoms).toHaveLength(2);
      const released = await drawn({ x: last.x - 70, y: last.y + 25 });
      expect(released).toEqual(control);
      expect(molecule(B)!.atoms).toHaveLength(3);
      expect(host.joinCalls).toHaveLength(0);
      await command("edit.undo");
      expect(molecule(F)!.atoms).toHaveLength(2);
    });

    it("joins once when it is let go on the same atom of the model at another point than the last move's", async () => {
      await mount(drawing([ethane(F, 120, 160), await modeled(chain(B, 230, 85))]));
      await menuCommand("tool.bond");
      const [from, to] = [flatAtom(F, 1), storedAtom(F, B, 0)];
      await act(async () => onFlat(F, "pointerdown", from));
      await act(async () => onFlat(F, "pointermove", { x: from.x + 30, y: from.y - 20 }));
      await act(async () => onFlat(F, "pointermove", { x: to.x + 4, y: to.y + 3 }));
      await act(async () => onFlat(F, "pointerup", { x: to.x + 1, y: to.y - 2 }));
      await until(() => molecule(B) === undefined);
      expect(host.joinCalls).toHaveLength(1);
      expect(molecule(F)!.atoms).toHaveLength(5);
      expect(status()).toBe("Joined C2 to C1 of the other molecule.");
    });

    it("drops its work at Esc: nothing is joined afterwards, and the words say so", async () => {
      await mount(drawing([ethane(F, 120, 160), await modeled(chain(B, 230, 85))]));
      await menuCommand("tool.bond");
      let open!: () => void;
      host.gate = new Promise(resolve => { open = resolve; });
      const [from, to] = [flatAtom(F, 1), storedAtom(F, B, 0)];
      await act(async () => onFlat(F, "pointerdown", from));
      await act(async () => onFlat(F, "pointermove", { x: from.x + 30, y: from.y - 20 }));
      await act(async () => onFlat(F, "pointermove", { x: to.x + 4, y: to.y + 3 }));
      await act(async () => onFlat(F, "pointerup", { x: to.x + 4, y: to.y + 3 }));
      const before = pages();
      await escape();
      expect(status()).toBe(JOIN_DROPPED);
      open();
      await idle(40);
      expect(pages()).toBe(before);
      expect(molecule(B)).toBeDefined();
      expect(status()).toBe(JOIN_DROPPED);
    });

    it("says the reason when its commit throws, as after any other refusal", async () => {
      await mount(drawing([ethane(F, 120, 160), await modeled(chain(B, 230, 85))]));
      await menuCommand("tool.bond");
      host.checkThrows = true;
      const before = pages();
      const [from, to] = [flatAtom(F, 1), storedAtom(F, B, 0)];
      await act(async () => onFlat(F, "pointerdown", from));
      await act(async () => onFlat(F, "pointermove", { x: from.x + 30, y: from.y - 20 }));
      await act(async () => onFlat(F, "pointermove", { x: to.x + 4, y: to.y + 3 }));
      await act(async () => onFlat(F, "pointerup", { x: to.x + 4, y: to.y + 3 }));
      await vi.waitFor(() => expect(status()).toBe("Can't join the molecules: the test's check refuses it."));
      await idle();
      expect(pages()).toBe(before);
    });
  });

  describe("a press kept for a model that is not live yet", () => {
    const A = "mol_join_001", B = "mol_join_002";

    it("ends at a blur of the window, as a held press does: the button let go elsewhere joins nothing", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))]));
      await openWorkshop(A, "tool.bond");
      const [from, to] = [storedAtom(A, B, 0), liveAtom(A, 2)];
      await act(async () => {
        pointer("pointerdown", from);
        pointer("pointermove", { x: to.x + 40, y: to.y });
        pointer("pointermove", { x: to.x + 8, y: to.y });
        window.dispatchEvent(new Event("blur"));
      });
      await idle(40);
      expect(raised(B)).toBe(false);
      // The let-go comes later, heard by no one that held the press.
      await act(async () => pointer("pointerup", { x: to.x + 8, y: to.y }));
      await idle(60);
      expect(host.joinCalls).toHaveLength(0);
      expect(molecule(A)!.atoms).toHaveLength(3);
      expect(molecule(B)!.atoms).toHaveLength(3);
    });

    it("ends at a blur after the model is live and the press was handed on, too", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))]));
      await openWorkshop(A, "tool.bond");
      const [from, to] = [storedAtom(A, B, 0), liveAtom(A, 2)];
      await act(async () => pointer("pointerdown", from));
      await act(async () => pointer("pointermove", { x: from.x - 12, y: from.y }));
      await until(() => raised(B));
      await act(async () => { pointer("pointermove", { x: to.x + 8, y: to.y }); frames(); frames(200); });
      await act(async () => { window.dispatchEvent(new Event("blur")); });
      await idle(10);
      expect(raised(B)).toBe(false);
      await act(async () => pointer("pointerup", { x: to.x + 8, y: to.y }));
      await idle(60);
      expect(host.joinCalls).toHaveLength(0);
      expect(molecule(A)!.atoms).toHaveLength(3);
    });
  });

  describe("a Delete with a tool that edits no 3D model", () => {
    const A = "mol_join_001";

    it("takes no molecule whole that was edited since it was selected, and takes it once it is selected anew", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85))]));
      await openWorkshop(A, "tool.bond");
      await point(liveAtom(A, 2));
      await key("Delete");
      await until(() => molecule(A)!.atoms.length === 2);
      await keyUp("Delete");
      // Benzene edits no model: no live model stands there, and nothing is lit.
      await menuCommand("tool.benzene");
      await act(async () => { frames(); await settle(); });
      await point(where());
      await key("Delete");
      await idle();
      expect(molecule(A)).toBeDefined();
      expect(molecule(A)!.atoms).toHaveLength(2);
      expect(status()).toBe(NOTHING_LIT_EDITED);
      await keyUp("Delete");
      await key("Backspace");
      await idle();
      expect(molecule(A)).toBeDefined();
      await keyUp("Backspace");
      await command("edit.selectAll");
      await key("Delete");
      await idle();
      expect(molecule(A)).toBeUndefined();
    });

    it("takes nothing with the pointer on the stored picture of the selected model, and says which tool to pick", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85))]));
      await menuCommand("tool.benzene");
      await act(async () => { frames(); await settle(); });
      // An atom, then the middle of a bond.
      const [a, b] = [storedAtom("none", A, 0), storedAtom("none", A, 1)];
      for (const [name, at] of [["Delete", a], ["Backspace", { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }]] as const) {
        await point(at);
        await key(name);
        await idle();
        expect(molecule(A), name).toBeDefined();
        expect(molecule(A)!.atoms).toHaveLength(3);
        expect(status()).toBe(NO_EDIT_TOOL_ERASE);
        await keyUp(name);
      }
      // Off the picture, a model never edited is the window's own: the molecule goes.
      await point(where());
      await key("Delete");
      await idle();
      expect(molecule(A)).toBeUndefined();
    });
  });

  describe("a click of the Select arrow on the live model selects it anew", () => {
    const A = "mol_join_001";

    /** The last atom goes with Delete (Bond tool), then the Select arrow is chosen. */
    async function edited() {
      await mount(drawing([await modeled(chain(A, 100, 85, ["C", "C", "C", "C"]))]));
      await openWorkshop(A, "tool.bond");
      await point(liveAtom(A, 3));
      await key("Delete");
      await until(() => molecule(A)!.atoms.length === 3);
      await keyUp("Delete");
      await menuCommand("tool.select");
      await act(async () => { frames(); await settle(); });
    }
    const click = async (at: { x: number; y: number }, moved = false) => {
      await point(at);
      await act(async () => pointer("pointerdown", at));
      if (moved) await act(async () => { pointer("pointermove", { x: at.x + 30, y: at.y + 25 }); frames(); });
      await act(async () => pointer("pointerup", moved ? { x: at.x + 30, y: at.y + 25 } : at));
      await idle(5);
    };

    it("lets a Delete with nothing lit take it whole again, and a Delete on a lit atom still takes that atom only", async () => {
      await edited();
      await point(where());
      await key("Delete");
      await idle();
      expect(status()).toBe(NOTHING_LIT_EDITED);
      expect(molecule(A)).toBeDefined();
      await keyUp("Delete");
      // A click on an atom: selected anew. With that atom lit, a Delete takes only it.
      const at = liveAtom(A, 0);
      await click(at);
      await key("Delete");
      await until(() => molecule(A)!.atoms.length === 2);
      expect(molecule(A)).toBeDefined();
      await keyUp("Delete");
      // An edit after it starts the rule again.
      await point(where());
      await key("Delete");
      await idle();
      expect(status()).toBe(NOTHING_LIT_EDITED);
      expect(molecule(A)).toBeDefined();
      await keyUp("Delete");
    });

    it("takes the whole molecule with a Delete right after the click and the pointer moved off", async () => {
      await edited();
      await click(liveAtom(A, 1));
      await point(where());
      await key("Delete");
      await idle();
      expect(molecule(A)).toBeUndefined();
    });

    it("is no click of a pull or a turn", async () => {
      await edited();
      await click(liveAtom(A, 1), true);
      await point(where());
      await key("Delete");
      await idle();
      expect(molecule(A)).toBeDefined();
      expect(status()).toBe(NOTHING_LIT_EDITED);
    });
  });
});

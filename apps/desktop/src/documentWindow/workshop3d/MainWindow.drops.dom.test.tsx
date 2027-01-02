// @vitest-environment jsdom
// Drops of the 3D editing try-out through the real MainWindow: a held atom dropped on a molecule shown in 2D only, which is put in
// 3D and joined as one Undo step; the first drag on a model that was not selected, which counts once the model is live; and the
// last word on the status line after each drop. The real `joinModels` runs on the fake engine; the live models run on a clock
// the test turns by hand.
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
  noShape: new Set<string>()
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

  describe("a drop on a molecule shown in 2D only", () => {
    it("joins flat ethane to the ketone CCC(=O)/C=C/C as one Undo step; Undo gives both back as they were, Redo joins them again", async () => {
      const K = "mol_ketone_01", E = "mol_ethane_01";
      await mount(drawing([await modeled(ketone(K, 100, 85)), ethane(E, 300, 85)]));
      await openWorkshop(K, "tool.bond");
      const before = pages();
      await dragOnto(K, 0, flatAtom(E, 0), -1);
      await until(() => molecule(E) === undefined);
      const joined = molecule(K)!;
      expect(joined.atoms).toHaveLength(9);
      expect(joined.bonds).toHaveLength(8);
      expect(readModel3d(joined).status).toBe("current");
      expect(snapshot().selection.objectIds).toEqual([K]);
      // The ketone's double bond is still drawn trans.
      const [c3, c5, c6, c7] = [2, 4, 5, 6].map(index => joined.atoms[index]!);
      expect(sideOf(c5!, c6!, c3!)).toBe(-sideOf(c5!, c6!, c7!));
      expect(status()).toBe("Joined C1 to C1 of the other molecule.");
      await idle();
      expect(status()).toBe("Joined C1 to C1 of the other molecule.");
      const after = pages();
      await command("edit.undo");
      expect(pages()).toBe(before);
      await command("edit.redo");
      expect(pages()).toBe(after);
      await command("edit.undo");
      expect(pages()).toBe(before);
    });

    it.each(["wedge", "trans"] as const)("keeps a flat molecule's stated %s as drawn", async kind => {
      const A = "mol_join_001", F = "mol_flat_01";
      const flat = kind === "wedge" ? wedged(F, 260, 100) : butene(F, 260, 100);
      await mount(drawing([await modeled(chain(A, 100, 85)), flat]));
      await openWorkshop(A, "tool.bond");
      // Onto the flat molecule's last carbon.
      const last = flat.atoms.length - 1;
      await dragOnto(A, 0, flatAtom(F, last), 1);
      await until(() => molecule(F) === undefined);
      const joined = molecule(A)!;
      expect(joined.atoms).toHaveLength(3 + flat.atoms.length);
      const other = joined.atoms.slice(3);
      if (kind === "wedge") {
        const wedges = joined.bonds.filter(bond => bond.display?.bondStyle === "wedge");
        expect(wedges).toHaveLength(1);
        expect([wedges[0]!.fromAtomId, wedges[0]!.toAtomId]).toEqual([other[1]!.id, other[2]!.id]);
      } else {
        expect(sideOf(other[1]!, other[2]!, other[0]!)).toBe(-sideOf(other[1]!, other[2]!, other[3]!));
      }
      expect(status()).toMatch(/^Joined C1 to C\d of the other molecule\./);
    });

    it("says, and keeps saying, that no 3D shape could be made for the molecule dropped on: nothing changes", async () => {
      const A = "mol_join_001", F = "mol_flat_01";
      host.noShape.add(F);
      await mount(drawing([await modeled(chain(A, 100, 85)), ethane(F, 260, 100)]));
      await openWorkshop(A, "tool.bond");
      const before = pages();
      await dragOnto(A, 2, flatAtom(F, 0), -1);
      await until(() => status().startsWith("Can't join the molecules: no 3D shape"));
      await idle();
      expect(status()).toBe("Can't join the molecules: no 3D shape could be made for the other molecule. Nothing was changed.");
      expect(pages()).toBe(before);
    });

    it("says why over a flat molecule with a typed label, and the words stay after the drop", async () => {
      const A = "mol_join_001", F = "mol_flat_01";
      const flat = ethane(F, 260, 100);
      const typed = { ...flat, atoms: flat.atoms.map((atom, i) => i === 1 ? { ...atom, element: "OMe", labelLiteral: true } : atom) };
      await mount(drawing([await modeled(chain(A, 100, 85)), typed]));
      await openWorkshop(A, "tool.bond");
      const before = pages();
      const reason = "Can't join to that molecule: it has a typed label, which can't be edited in 3D yet.";
      const held = liveAtom(A, 2);
      const to = flatAtom(F, 0);
      await act(async () => { pointer("pointermove", held); frames(); });
      await act(async () => pointer("pointerdown", held));
      await act(async () => { pointer("pointermove", { x: to.x - 40, y: to.y }); frames(); });
      await act(async () => { pointer("pointermove", { x: to.x - 2, y: to.y }); frames(); frames(200); });
      expect(status()).toBe(reason);
      await act(async () => pointer("pointerup", { x: to.x - 2, y: to.y }));
      await idle();
      expect(status()).toBe(reason);
      expect(pages()).toBe(before);
    });
  });

  describe("the first drag on a model that is not selected", () => {
    const A = "mol_join_001", B = "mol_join_002", F = "mol_flat_01";

    it("joins it onto another model when the button is let go before the model is live", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))]));
      await openWorkshop(A, "tool.bond");
      const [from, to] = [storedAtom(A, B, 0), liveAtom(A, 2)];
      // All of it before the window draws again: the model goes live only after the button is let go.
      await act(async () => {
        pointer("pointerdown", from);
        pointer("pointermove", { x: to.x + 40, y: to.y });
        pointer("pointermove", { x: to.x + 8, y: to.y });
        pointer("pointerup", { x: to.x + 8, y: to.y });
        expect(container.querySelector(`[data-workshop3d-live='${B}']`)).toBeNull();
      });
      expect(snapshot().selection.objectIds).toEqual([B]);
      await until(() => molecule(A) === undefined);
      expect(molecule(B)!.atoms).toHaveLength(6);
      expect(status()).toBe("Joined C1 to C3 of the other molecule.");
      // One Undo step: the selection was none.
      await command("edit.undo");
      expect(molecule(A)!.atoms).toHaveLength(3);
      expect(molecule(B)!.atoms).toHaveLength(3);
    });

    it("joins it when the button is let go after the model is live, the drag going on into the live model", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))]));
      await openWorkshop(A, "tool.bond");
      const [from, to] = [storedAtom(A, B, 0), liveAtom(A, 2)];
      await act(async () => pointer("pointerdown", from));
      await act(async () => pointer("pointermove", { x: from.x - 12, y: from.y }));
      await until(() => raised(B));
      await act(async () => { pointer("pointermove", { x: to.x + 40, y: to.y }); frames(); });
      await act(async () => { pointer("pointermove", { x: to.x + 8, y: to.y }); frames(); frames(200); });
      await act(async () => pointer("pointerup", { x: to.x + 8, y: to.y }));
      await until(() => molecule(A) === undefined);
      expect(molecule(B)!.atoms).toHaveLength(6);
    });

    it("closes a ring onto its own atom", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85, ["C", "C", "C", "C", "C"]))]));
      await openWorkshop(A, "tool.bond");
      const [from, to] = [storedAtom(A, B, 0), storedAtom(A, B, 3)];
      await act(async () => {
        pointer("pointerdown", from);
        pointer("pointermove", { x: to.x - 20, y: to.y + 6 });
        pointer("pointermove", { x: to.x, y: to.y + 8 });
        pointer("pointerup", { x: to.x, y: to.y + 8 });
      });
      await until(() => host.closeCalls.length === 1);
      expect(host.closeCalls[0]).toMatchObject({ fromAtomId: `${B}_atom_001`, toAtomId: `${B}_atom_004` });
    });

    it("joins it onto a molecule shown in 2D only", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85)), ethane(F, 260, 160)]));
      await openWorkshop(A, "tool.bond");
      const [from, to] = [storedAtom(A, B, 2), flatAtom(F, 1)];
      await act(async () => {
        pointer("pointerdown", from);
        pointer("pointermove", { x: to.x, y: to.y + 40 });
        pointer("pointermove", { x: to.x, y: to.y + 8 });
        pointer("pointerup", { x: to.x, y: to.y + 8 });
      });
      await until(() => molecule(F) === undefined);
      expect(molecule(B)!.atoms).toHaveLength(5);
      expect(molecule(A)!.atoms).toHaveLength(3);
      expect(status()).toBe("Joined C3 to C2 of the other molecule.");
    });

    it("adds a carbon at a click on one of its atoms", async () => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))]));
      await openWorkshop(A, "tool.bond");
      const on = storedAtom(A, B, 1);
      await act(async () => { pointer("pointerdown", on); pointer("pointerup", on); });
      await until(() => molecule(B)!.atoms.length === 4);
      expect(status()).not.toBe("Selected. Now click or drag one of its atoms.");
      expect(molecule(A)!.atoms).toHaveLength(3);
    });

    it.each(["Esc", "a tool change"] as const)("is dropped by %s before the model is live: nothing is joined", async what => {
      await mount(drawing([await modeled(chain(A, 100, 85)), await modeled(chain(B, 230, 85))]));
      await openWorkshop(A, "tool.bond");
      const [from, to] = [storedAtom(A, B, 0), liveAtom(A, 2)];
      await act(async () => {
        pointer("pointerdown", from);
        pointer("pointermove", { x: to.x + 40, y: to.y });
        pointer("pointermove", { x: to.x + 8, y: to.y });
      });
      if (what === "Esc") await escape();
      else await menuCommand("tool.dativeBond");
      await act(async () => pointer("pointerup", { x: to.x + 8, y: to.y }));
      await idle(60);
      expect(host.joinCalls).toHaveLength(0);
      expect(molecule(A)!.atoms).toHaveLength(3);
      expect(molecule(B)!.atoms).toHaveLength(3);
    });
  });

  describe("the Bond tool's drag from a flat molecule's atom", () => {
    const B = "mol_join_002", F = "mol_flat_01";
    /** A pointer event on the flat molecule's own element, which holds the drag (as pointer capture does). */
    function onFlat(type: string, at: { x: number; y: number }) {
      const target = container.querySelector(`[data-object-id='${F}']`)!;
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    }

    it("joins onto a model's atom, showing it as the target: the model's look and place, one Undo step", async () => {
      const space = { style: "space-filling" } as Partial<Model3dSettings>;
      await mount(drawing([ethane(F, 120, 160), await modeled(chain(B, 230, 85), space)]));
      await menuCommand("tool.bond");
      const before = pages();
      const modelBefore = readModel3d(molecule(B)!);
      const [from, to] = [flatAtom(F, 1), storedAtom(F, B, 0)];
      await act(async () => onFlat("pointerdown", from));
      await act(async () => onFlat("pointermove", { x: from.x + 30, y: from.y - 20 }));
      expect(container.querySelector("[data-workshop3d-drop-target]")).toBeNull();
      await act(async () => onFlat("pointermove", { x: to.x + 4, y: to.y + 3 }));
      // A ring on the model's atom, and the band ends there.
      const ring = container.querySelector("[data-workshop3d-drop-target]");
      expect(ring).not.toBeNull();
      const line = container.querySelector(".native-freeform-bond-preview .native-bond-freeform-line");
      const flatNow = molecule(F)!;
      expect(Number(line?.getAttribute("x2"))).toBeCloseTo(to.x - flatNow.x, 3);
      expect(Number(line?.getAttribute("y2"))).toBeCloseTo(to.y - flatNow.y, 3);
      await act(async () => onFlat("pointerup", { x: to.x + 4, y: to.y + 3 }));
      expect(container.querySelector("[data-workshop3d-drop-target]")).toBeNull();
      await until(() => molecule(B) === undefined);
      const joined = molecule(F)!;
      expect(joined.atoms).toHaveLength(5);
      expect(joined.bonds).toHaveLength(4);
      // No loose bond was drawn: the flat atom is bonded to the model's, and to nothing new.
      expect(joined.bonds.filter(bond => [bond.fromAtomId, bond.toAtomId].includes(`${F}_atom_002`))).toHaveLength(2);
      const read = readModel3d(joined);
      expect(read.status).toBe("current");
      if (read.status === "current" && modelBefore.status === "current") {
        expect(read.model.settings.style).toBe("space-filling");
        expect(read.model.show).toBe("3d");
        expect(read.model.view.unitsPerAngstrom).toBeCloseTo(modelBefore.model.view.unitsPerAngstrom, 6);
      }
      expect(status()).toBe("Joined C2 to C1 of the other molecule.");
      await idle();
      expect(status()).toBe("Joined C2 to C1 of the other molecule.");
      const after = pages();
      await command("edit.undo");
      expect(pages()).toBe(before);
      await command("edit.redo");
      expect(pages()).toBe(after);
    });

    it("says why over a model's atom it can't join, and the words stay after the release", async () => {
      const flat = ethane(F, 120, 160);
      // A typed label on the flat molecule: it can't be edited in 3D yet.
      const typed = { ...flat, atoms: flat.atoms.map((atom, i) => i === 0 ? { ...atom, element: "OMe", labelLiteral: true } : atom) };
      await mount(drawing([typed, await modeled(chain(B, 230, 85))]));
      await menuCommand("tool.bond");
      const before = pages();
      const [from, to] = [flatAtom(F, 1), storedAtom(F, B, 0)];
      await act(async () => onFlat("pointerdown", from));
      await act(async () => onFlat("pointermove", { x: from.x + 30, y: from.y - 20 }));
      await act(async () => onFlat("pointermove", to));
      const reason = status();
      expect(reason).toMatch(/^Can't join .*typed label/);
      await act(async () => onFlat("pointerup", to));
      await idle();
      expect(status()).toBe(reason);
      expect(pages()).toBe(before);
    });
  });
});

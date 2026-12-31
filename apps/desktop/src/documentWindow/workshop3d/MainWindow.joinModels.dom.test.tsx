// @vitest-environment jsdom
// Joining two molecules shown as 3D models, through the real MainWindow: its pointer path, its guarded commit with both
// molecules named, its Undo and Redo, and the press that selects another molecule's model. The real `joinModels` runs on
// the fake engine; the live models run on a clock the test turns by hand.
import { invoke } from "@tauri-apps/api/core";
import {
  createEmptyDocument, readModel3d, withModel3d, type ChemDraftDocument, type ElectronMarkObject, type MoleculeObject
} from "@chemdraft/chem-core";
import { committedElectronMarkAssignments } from "@chemdraft/document-workflow-core";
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
import { MODEL_SELECTED } from "../../model3d/edit/editWords";
import { otherModels } from "../../model3d/edit/joinModels";
import { buildModel3dRecordFromSession } from "../../model3d/record";
import { model3dDrawingView } from "../../model3d/view";
import { installDomRdkitLoader } from "../../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../../window-manager";
import { MODEL_ONLY_EDIT_STATUS } from "./useWorkshop3d";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  /** The pictures of each live model, by its molecule's id. */
  pictures: new Map<string, LiveModel3dPicture[]>(),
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

/** A lone pair on atom `index` of `molecule`, owned by it. */
function lonePair(molecule: MoleculeObject, index: number, id: string): ElectronMarkObject {
  const at = molecule.atoms[index]!;
  return { id, type: "electron-mark", markKind: "lone-pair", x: at.x + 6, y: at.y - 14, width: 8, height: 4, rotation: 0, style: {},
    anchor: { kind: "atom", objectId: molecule.id, atomId: at.id }, atomAssociation: "explicit" };
}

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

describe("joining two molecules shown as 3D models, in the window (try-out)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture, has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = 0;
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

  it("joins a drop on the other model into one molecule, with its mark, as one Undo step; Undo and Redo give each back to the digit", async () => {
    const other = await modeled(chain(B, 230, 85, ["C", "C", "O"]));
    await mount(drawing([chain(A, 100, 85), other, lonePair(other, 2, "mark_001")]));
    await openWorkshop(A, "tool.bond");
    const before = pages();
    await dragOnto(A, 2, storedAtom(A, B, 0), -1);
    await until(() => molecule(B) === undefined);
    const joined = molecule(A)!;
    expect(joined.atoms).toHaveLength(6);
    expect(joined.bonds).toHaveLength(5);
    expect(snapshot().selection.objectIds).toEqual([A]);
    expect(status()).toBe("Joined C3 to C1 of the other molecule.");
    // The lone pair is the new molecule's oxygen's now.
    const owner = committedElectronMarkAssignments(snapshot().pages[0]!).anchorByMarkId.get("mark_001");
    expect(owner?.objectId).toBe(A);
    expect(joined.atoms.find(atom => atom.id === owner?.atomId)?.element).toBe("O");
    // The other's stored picture is gone and the live model stands for both.
    expect(container.querySelector(`[data-model3d-layer='${B}']`)).toBeNull();
    expect(container.querySelector(`[data-workshop3d-live='${A}']`)).not.toBeNull();
    expect(container.querySelector(`[data-workshop3d-raised='true']`)).toBeNull();
    const after = pages();

    await command("edit.undo");
    expect(pages()).toBe(before);
    await act(async () => { frames(); await settle(); });
    expect(container.querySelector(`[data-model3d-layer='${B}']`)).not.toBeNull();
    await command("edit.redo");
    expect(pages()).toBe(after);
    await command("edit.undo");
    expect(pages()).toBe(before);
  });

  /** A mark of `kind` round atom `index` of `molecule`, `degrees` from it (page angle, y down) and 14 page units away, owned by it. */
  function markAt(molecule: MoleculeObject, index: number, kind: ElectronMarkObject["markKind"], id: string, degrees: number): ElectronMarkObject {
    const at = molecule.atoms[index]!;
    const [width, height] = kind === "lone-pair" ? [8, 4] : [4, 4];
    const angle = degrees * Math.PI / 180;
    return { id, type: "electron-mark", markKind: kind, x: at.x + 14 * Math.cos(angle) - width / 2, y: at.y + 14 * Math.sin(angle) - height / 2,
      width, height, rotation: 0, style: {}, anchor: { kind: "atom", objectId: molecule.id, atomId: at.id }, atomAssociation: "explicit" };
  }

  // The new bond leaves the held atom (the chain's last) up and to the left and the other's first atom down and to the right, so a mark is put where it comes.
  // Radical dots and charge marks are the atom's own radical and charge, which the stored 3D record (and the engine fake here) can't be made to agree with in a
  // window test; joinModels.test.ts takes those two kinds through the guard instead.
  it.each([
    ["lone-pair", 12], ["lone-pair", 0]
  ] as const)("joins with a %s mark in the way of the new bond (%i marks round each atom): the window moves it clear, which is no change of anything else", async (kind, ring) => {
    const held = chain(A, 100, 85);
    const other = await modeled(chain(B, 230, 85));
    const marksOf = (molecule: MoleculeObject, index: number, prefix: string) => ring === 12
      ? Array.from({ length: 12 }, (_, k) => markAt(molecule, index, kind, `${prefix}_${k}`, k * 30))
      : [markAt(molecule, index, kind, `${prefix}_0`, prefix === "held" ? 150 : -30)];
    const heldMarks = marksOf(held, 2, "held");
    const otherMarks = marksOf(other, 0, "other");
    await mount(drawing([held, other, ...heldMarks, ...otherMarks]));
    await openWorkshop(A, "tool.bond");
    await dragOnto(A, 2, storedAtom(A, B, 0), -1);
    await until(() => molecule(B) === undefined);
    expect(status()).toBe("Joined C3 to C1 of the other molecule.");
    const joined = molecule(A)!;
    expect(joined.atoms).toHaveLength(6);
    // Every mark is still there, of its kind, on its own atom: the held ones on the held atom, the other's on that atom under its new id.
    const marks = snapshot().pages[0]!.objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");
    expect(marks).toHaveLength(heldMarks.length + otherMarks.length);
    expect(new Set(marks.map(mark => mark.markKind))).toEqual(new Set([kind]));
    const owners = committedElectronMarkAssignments(snapshot().pages[0]!).anchorByMarkId;
    expect(marks.filter(mark => mark.id.startsWith("held")).map(mark => owners.get(mark.id))).toEqual(heldMarks.map(() => ({ objectId: A, atomId: joined.atoms[2]!.id })));
    expect(new Set(marks.filter(mark => mark.id.startsWith("other")).map(mark => owners.get(mark.id)?.objectId))).toEqual(new Set([A]));
    expect(joined.atoms.find(atom => atom.id === owners.get("other_0")?.atomId)?.element).toBe("C");
    // The window did move a mark: one that stood in the way of the new bond is no longer where it was.
    const stayed = (mark: ElectronMarkObject) => [...heldMarks, ...otherMarks].some(was => was.id === mark.id && was.x === mark.x && was.y === mark.y);
    expect(marks.filter(mark => !stayed(mark)).length).toBeGreaterThan(0);
  });

  it("selects the other molecule's model at a press of the Bond tool, and a drag from it joins it onto the first", async () => {
    await mount(drawing([chain(A, 100, 85), await modeled(chain(B, 230, 85))]));
    await openWorkshop(A, "tool.bond");
    const on = storedAtom(A, B, 1);
    await act(async () => pointer("pointerdown", on));
    await act(async () => pointer("pointerup", on));
    await act(async () => { frames(); await settle(); frames(); });
    expect(snapshot().selection.objectIds).toEqual([B]);
    expect(status()).toBe(MODEL_SELECTED);
    expect(molecule(B)!.atoms).toHaveLength(3);
    await vi.waitFor(() => expect(container.querySelector(`[data-workshop3d-live='${B}']`)).not.toBeNull());
    await act(async () => { frames(); await settle(); frames(); });
    // Now from B onto the first molecule's atom.
    await dragOnto(B, 0, storedAtom(B, A, 2), 1);
    await until(() => molecule(A) === undefined);
    expect(molecule(B)!.atoms).toHaveLength(6);
    expect(snapshot().selection.objectIds).toEqual([B]);
  });

  it("keeps today's words for a press on another model with the try-out off", async () => {
    await mount(drawing([chain(A, 100, 85), await modeled(chain(B, 230, 85))]), false);
    await menuCommand("tool.bond");
    await act(async () => { frames(); await settle(); });
    const on = storedAtom(A, B, 1);
    const before = pages();
    await act(async () => pointer("pointerdown", on));
    await act(async () => pointer("pointerup", on));
    expect(status()).toBe(MODEL_ONLY_EDIT_STATUS);
    expect(snapshot().selection.objectIds).toEqual([A]);
    expect(pages()).toBe(before);
  });
});

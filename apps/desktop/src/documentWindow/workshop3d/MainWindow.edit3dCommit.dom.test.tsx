// @vitest-environment jsdom
// The 3D editing try-out's commit through the real MainWindow, with the window's real commit, policy and chemistry guard
// (the seam no other test covers). The chemistry functions give made-up results (the flat drawing's own functions on a
// stand-in shape), so that what is tested is what the commit makes of them:
// - an edit names its molecule, so that a change the guard cannot see in atoms or bond ends (a dative bond that already
//   runs from its donor, a charge alone) is taken, as one Undo step;
// - every other molecule, and a pull of an atom (which names none), stays guarded, and what is refused says nothing of ids.
import { invoke } from "@tauri-apps/api/core";
import {
  createEmptyDocument, isDativeBond, readModel3d, type ChemDraftDocument, type MoleculeObject
} from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions, type LiveModel3dPicture } from "../../model3d";
import { FakeSession, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import type { AtomChange, ChangeElementInput, ChangeElementResult } from "../../model3d/edit/changeElement";
import type { DeclaredChange } from "../../model3d/edit/declaredChange";
import { drawnDative, drawnElement, drawnOrder } from "../../model3d/edit/editDrawing";
import type { EditTools } from "../../model3d/edit/editEngine";
import { coneShape, fakeTools } from "../../model3d/edit/editTestKit";
import { withoutZincDativeBonds } from "../../model3d/zinc";
import { EDIT_3D_GUARD_REFUSAL } from "../../model3d/edit/editWords";
import type { LiveEditOptions } from "../../model3d/edit/liveEdit";
import type { SetBondOrderInput, SetBondOrderResult } from "../../model3d/edit/setBondOrder";
import { model3dDrawingView } from "../../model3d/view";
import { installDomRdkitLoader } from "../../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[],
  pictures: [] as LiveModel3dPicture[],
  tools: undefined as EditTools | undefined,
  /** What each commit of an edit was given as the molecule it edits (undefined for a move). */
  edited: [] as (string | readonly string[] | undefined)[],
  /** Changes what an edit commits or checks, for the tests that need a result the editor itself would never make. */
  tamper: undefined as undefined | {
    update?: (document: ChemDraftDocument) => ChemDraftDocument;
    check?: (final: ChemDraftDocument) => ChemDraftDocument;
  },
  /** Lets an edit through the editor's own check of what it declared. */
  declaredAnything: false,
  /** The made-up result of a change of an atom, besides the drawing's own (an undeclared change). */
  alsoCharge: undefined as string | undefined,
  moved: false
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
// The editor, as the window makes it, with the commit it is given seen and, for the tests that need it, tampered with.
vi.mock("../../model3d/edit/liveEdit", async original => {
  const actual = await original<typeof import("../../model3d/edit/liveEdit")>();
  return {
    ...actual,
    LiveEdit3d: class extends actual.LiveEdit3d {
      constructor(editHost: ConstructorParameters<typeof actual.LiveEdit3d>[0], options: LiveEditOptions) {
        super(editHost, {
          ...options,
          commit: (update, label, edited, check) => {
            host.edited.push(edited);
            return options.commit(
              host.tamper?.update ? current => host.tamper!.update!(update(current)) : update, label, edited,
              host.tamper?.check ? final => check(host.tamper!.check!(final)) : check);
          }
        });
      }
    }
  };
});
vi.mock("../../model3d/edit/declaredChange", async original => {
  const actual = await original<typeof import("../../model3d/edit/declaredChange")>();
  return { ...actual, declaredChange: (...args: Parameters<typeof actual.declaredChange>) =>
    host.declaredAnything ? undefined : actual.declaredChange(...args) };
});
vi.mock("../../model3d/edit/setBondOrder", async original => {
  const actual = await original<typeof import("../../model3d/edit/setBondOrder")>();
  return { ...actual, setBondOrder: async (input: SetBondOrderInput): Promise<SetBondOrderResult> => {
    const bond = input.molecule.bonds.find(each => each.id === input.bondId)!;
    const dative = input.order === "dative";
    const donor = input.molecule.atoms.find(atom => [bond.fromAtomId, bond.toAtomId].includes(atom.id) && atom.element !== "Zn")!;
    const made = dative ? drawnDative(input.molecule, input.bondId, donor.id) : drawnOrder(input.molecule, input.bondId, "single");
    if (!made || "status" in made) throw new Error("the test's drawing refused");
    // The donor has its hydrogen back where the bond is dative: the model is read as the live model reads a drawing.
    const shape = await coneShape(withoutZincDativeBonds(made), [...input.shape.drawn]);
    const declared: DeclaredChange = {
      addedCarbons: [], addedBonds: [], changedBond: { id: input.bondId, order: dative ? "dative" : "single", either: false, marksGone: [] }
    };
    return { status: "set", molecule: made, order: dative ? "dative" : "single", shape, resting: true, settleOn: false, times: {}, gone: [], declared };
  } };
});
// A name typed over an atom: the drawing's own function for it; `alsoCharge` makes an atom besides it charged too.
vi.mock("../../model3d/edit/changeElement", async original => {
  const actual = await original<typeof import("../../model3d/edit/changeElement")>();
  return { ...actual, changeElement: async (input: ChangeElementInput): Promise<ChangeElementResult> => {
    const change = typeof input.element === "string" ? { element: input.element } as AtomChange : input.element;
    const typed = change.typed ? { typed: true, charge: change.charge ?? 0 } : {};
    let made = drawnElement(input.molecule, input.atomId, change.element, typed);
    if (!made) throw new Error("the test's drawing refused");
    if (host.alsoCharge) made = { ...made, atoms: made.atoms.map(atom => atom.id === host.alsoCharge ? { ...atom, formalCharge: 1 } : atom) };
    const shape = await coneShape(withoutZincDativeBonds(made), [...input.shape.drawn]);
    const declared = {
      addedCarbons: [], addedBonds: [],
      changedElement: { id: input.atomId, element: change.element, ...(change.typed ? { charge: change.charge ?? 0 } : {}), marksGone: [] }
    } as DeclaredChange;
    return { status: "changed", molecule: made, shape, resting: true, settleOn: false, times: {}, gone: [], declared };
  } };
});
// A pull that settles a little off its place; the molecule is the drawing as it was.
vi.mock("../../model3d/edit/moveAtom", async original => ({
  ...await original<typeof import("../../model3d/edit/moveAtom")>(),
  moveAtom: async (input: Parameters<typeof import("../../model3d/edit/moveAtom").moveAtom>[0]) => {
    host.moved = true;
    const shape = { ...input.shape, drawn: input.shape.drawn.slice() };
    shape.drawn[0]! += 0.4;
    return { status: "moved" as const, winner: "turned" as const, resting: true, shape, startDistance: 1, candidates: [] };
  }
}));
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

/** Page units per Å: the drawing's 26-unit bonds are about 1.3 Å. */
const UNITS = 20;
const ID = "mol_bond_001";

async function coneFirstShape(asked: { molecule: MoleculeObject }) {
  const coords = Float64Array.from(asked.molecule.atoms.flatMap(atom => [atom.x / UNITS, -atom.y / UNITS, 0]));
  const cone = await coneShape(withoutZincDativeBonds(asked.molecule), [...coords]);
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

/** Carbon, nitrogen, zinc (the bond N-Zn runs from the donor, or from the zinc when `fromZinc`), with ids as a real document has them. */
function complex(fromZinc = false, id = ID, x = 100, y = 85): MoleculeObject {
  const [c, n, zn] = ["atom_001", "atom_002", "atom_003"].map(each => `${id}_${each}`);
  const [cn, nzn] = [`${id}_bond_001`, `${id}_bond_002`];
  return {
    id, type: "molecule", x, y, width: 52, height: 15, rotation: 0, style: {}, structureFormat: "molfile-v2000", structure: "",
    atoms: [
      { id: c!, element: "C", x, y: y + 15, formalCharge: 0 }, { id: n!, element: "N", x: x + 26, y, formalCharge: 0 },
      { id: zn!, element: "Zn", x: x + 52, y: y + 15, formalCharge: 0 }
    ],
    bonds: [
      { id: cn, fromAtomId: c!, toAtomId: n!, order: "single" as const },
      { id: nzn, ...(fromZinc ? { fromAtomId: zn!, toAtomId: n! } : { fromAtomId: n!, toAtomId: zn! }), order: "single" as const }
    ],
    superatoms: [], rGroups: []
  };
}

function drawing(...molecules: MoleculeObject[]): ChemDraftDocument {
  const empty = createEmptyDocument({ title: "Edit in 3D", now: "2026-12-30T08:00:00.000Z", pageId: "p" });
  return { ...empty, pages: [{ ...empty.pages[0]!, objects: molecules }], selection: { pageId: "p", objectIds: [molecules[0]!.id] } };
}

describe("the commit of an edit in 3D, through the window's own guard (try-out)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let actEnvironment: { had: boolean; value?: boolean };
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture, has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = host.pictures.length = host.edited.length = 0;
    host.tamper = undefined;
    host.declaredAnything = host.moved = false;
    host.alsoCharge = undefined;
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
  const molecule = (id = ID) => snapshot().pages[0]!.objects.find(candidate => candidate.id === id) as MoleculeObject;
  const command = (commandId: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(commandId); });
  const menuCommand = (commandId: string) => act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const frames = (ms = 16) => host.times.forEach(time => time.frame(ms));
  const last = () => host.pictures.at(-1)!;
  /** Where the last picture drew record atom `index`. */
  const atom = (index: number) => {
    const found = last().atoms.find(candidate => candidate.id === String(index));
    if (!found) throw new Error(`atom ${index} is not drawn`);
    return { x: found.x, y: found.y };
  };
  /** The middle of the drawn bond between two record atoms. */
  const bond = (a: number, b: number) => ({ x: (atom(a).x + atom(b).x) / 2, y: (atom(a).y + atom(b).y) / 2 });
  /** The drawing and the model, to the digit. */
  const digits = () => JSON.stringify([molecule(), readModel3d(molecule())]);
  const dativeOf = (which = molecule()) => which.bonds.filter(isDativeBond);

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
      await settle(); frames(0); frames(LIVE_OPEN_MS + 1);
      host.sessions.forEach(each => each.converge());
      frames(); await settle();
    });
    await vi.waitFor(() => expect(readModel3d(molecule()).status).toBe("current"));
    await menuCommand(tool);
    await act(async () => { frames(); await settle(); });
    expect(container.querySelector(`[data-workshop3d-live='${ID}']`)).not.toBeNull();
  }

  function pointer(type: string, at: { x: number; y: number }) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    page().dispatchEvent(event);
    if (type === "pointerup") page().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
  }

  /** Runs frames and lets promises go until `done` (it comes, or the status line says why not). */
  async function until(done: () => boolean, rounds = 200) {
    for (let round = 0; round < rounds && !done(); round += 1) {
      await act(async () => { frames(); await new Promise(resolve => setTimeout(resolve, 2)); });
    }
    expect(done(), `status line: ${status()}`).toBe(true);
    await act(async () => { frames(300); frames(); await settle(); });
  }

  /** Lets an edit that is refused run its course. */
  const idle = () => act(async () => { for (let i = 0; i < 40; i += 1) { frames(); await new Promise(resolve => setTimeout(resolve, 2)); } frames(300); await settle(); });

  async function click(at: { x: number; y: number }) {
    await act(async () => { pointer("pointermove", at); frames(); });
    await act(async () => pointer("pointerdown", at));
    await act(async () => pointer("pointerup", { x: at.x + 2, y: at.y + 2 }));
  }

  /** One edit, as one Undo step that Undo and Redo give back to the digit. */
  async function oneStep(edit: () => Promise<void>, changed: () => boolean) {
    const before = digits();
    await edit();
    await until(changed);
    const after = digits();
    expect(readModel3d(molecule()).status).toBe("current");
    await command("edit.undo");
    expect(digits()).toBe(before);
    await command("edit.redo");
    expect(digits()).toBe(after);
    await command("edit.undo");
    expect(digits()).toBe(before);
    await command("edit.redo");
  }

  /** Types `text` in the label box open on an atom, and takes it. */
  async function type(at: { x: number; y: number }, text: string) {
    await click(at);
    const input = container.querySelector<HTMLInputElement>("[data-model3d-label-box]");
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  }

  describe("a dative bond, whichever way the bond runs", () => {
    it.each([["donor to zinc", false], ["zinc to donor", true]] as const)("is made with the Dative Bond tool on a bond running from %s, and made ordinary again with the Bond tool", async (_name, fromZinc) => {
      await mount(drawing(complex(fromZinc)));
      await openWorkshop("tool.dativeBond");
      expect(dativeOf()).toHaveLength(0);
      await oneStep(() => click(bond(1, 2)), () => dativeOf().length === 1);
      // The arrow runs from the donor to the zinc.
      expect(dativeOf()[0]).toMatchObject({ fromAtomId: `${ID}_atom_002`, toAtomId: `${ID}_atom_003` });
      expect(host.edited.at(-1)).toBe(ID);
      expect(status()).not.toMatch(/cannot|can't/i);

      await menuCommand("tool.bond");
      await act(async () => { frames(); await settle(); });
      await oneStep(() => click(bond(1, 2)), () => dativeOf().length === 0);
      expect(molecule().bonds.find(each => each.id === `${ID}_bond_002`)?.order).toBe("single");
    });

    it("is made ordinary again by the key 1, from a dative drawing that runs either way", async () => {
      await mount(drawing(complex(true)));
      await openWorkshop("tool.dativeBond");
      await click(bond(1, 2));
      await until(() => dativeOf().length === 1);
      await menuCommand("tool.bond");
      await act(async () => { frames(); await settle(); });
      await act(async () => { pointer("pointermove", bond(1, 2)); frames(); });
      await oneStep(async () => {
        await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true })); });
      }, () => dativeOf().length === 0);
    });
  });

  describe("a name typed over an atom that changes only its charge", () => {
    it("takes Zn2+ over Zn and Zn over Zn2+, each as one Undo step", async () => {
      await mount(drawing(complex()));
      await openWorkshop("tool.text");
      const charge = () => molecule().atoms.find(each => each.id === `${ID}_atom_003`)!.formalCharge;
      await oneStep(() => type(atom(2), "Zn2+"), () => charge() === 2);
      expect(host.edited.at(-1)).toBe(ID);
      await oneStep(() => type(atom(2), "Zn"), () => charge() === 0);
    });
  });

  describe("what stays guarded", () => {
    const refusedWords = () => {
      expect(status()).toBe(EDIT_3D_GUARD_REFUSAL);
      expect(status()).not.toMatch(/mol_|atom_|bond_|ID/);
    };

    it("refuses an edit whose result also changes a second molecule, and says nothing of ids", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await mount(drawing(complex(), complex(false, "mol_bond_002", 100, 200)));
      await openWorkshop("tool.dativeBond");
      // Made up: the update charges an atom of the other molecule, and its own check does not see it.
      host.tamper = {
        update: document => ({ ...document, pages: document.pages.map(each => ({ ...each, objects: each.objects.map(object =>
          object.id === "mol_bond_002" && object.type === "molecule"
            ? { ...object, atoms: object.atoms.map(atom => atom.element === "N" ? { ...atom, formalCharge: 1 } : atom) } : object) })) }),
        check: final => ({ ...final, pages: final.pages.map(each => ({ ...each, objects: each.objects.map(object =>
          object.id === "mol_bond_002" ? snapshot().pages[0]!.objects.find(other => other.id === object.id)! : object) })) })
      };
      const before = JSON.stringify(snapshot());
      await click(bond(1, 2));
      await idle();
      expect(host.edited.at(-1)).toBe(ID);
      expect(JSON.stringify(snapshot())).toBe(before);
      refusedWords();
      // The guard's own sentence goes to the console, with the ids.
      expect(warn.mock.calls.flat().join(" ")).toMatch(/mol_bond_002/);
      // Nothing was recorded: an Undo takes back the model's opening, not an edit.
      await command("edit.undo");
      expect(status()).not.toMatch(/dative/i);
    });

    it("refuses an undeclared change of its own molecule, in words without ids", async () => {
      await mount(drawing(complex()));
      await openWorkshop("tool.text");
      // Made up: the zinc becomes Zn2+, and the nitrogen is charged too, which the edit did not declare.
      host.alsoCharge = `${ID}_atom_002`;
      const before = JSON.stringify(snapshot());
      await type(atom(2), "Zn2+");
      await idle();
      expect(JSON.stringify(snapshot())).toBe(before);
      expect(status()).toMatch(/^Can't/);
      expect(status()).not.toMatch(/mol_|atom_|bond_/);
      await command("edit.undo");
      expect(status()).not.toMatch(/label/i);
    });

    it("still keeps a pull of an atom from changing chemistry: it names no molecule", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await mount(drawing(complex()));
      await openWorkshop("tool.bond");
      const held = atom(0);
      // An ordinary pull is stored, and its commit names no molecule.
      await act(async () => pointer("pointerdown", held));
      await act(async () => { pointer("pointermove", { x: held.x - 12, y: held.y - 6 }); frames(); });
      const before = digits();
      await act(async () => pointer("pointerup", { x: held.x - 12, y: held.y - 6 }));
      await until(() => digits() !== before);
      expect(host.moved).toBe(true);
      expect(host.edited.at(-1)).toBeUndefined();
      expect(molecule().atoms.map(each => each.formalCharge)).toEqual([0, 0, 0]);

      // Made up: the same pull whose result charges an atom, which its own check lets through. The guard refuses it.
      host.declaredAnything = true;
      host.tamper = { update: document => ({ ...document, pages: document.pages.map(each => ({ ...each, objects: each.objects.map(object =>
        object.type === "molecule" ? { ...object, atoms: object.atoms.map(atom => atom.element === "N" ? { ...atom, formalCharge: 1 } : atom) } : object) })) }),
        // Its own check sees the molecule as it was.
        check: final => ({ ...final, pages: final.pages.map(each => ({ ...each, objects: each.objects.map(object =>
          object.type === "molecule" ? { ...object, atoms: object.atoms.map(atom => ({ ...atom, formalCharge: 0 })) } : object) })) }) };
      const kept = JSON.stringify(snapshot());
      const second = atom(0);
      await act(async () => pointer("pointerdown", second));
      await act(async () => { pointer("pointermove", { x: second.x - 14, y: second.y - 7 }); frames(); });
      await act(async () => pointer("pointerup", { x: second.x - 14, y: second.y - 7 }));
      await idle();
      expect(host.edited.at(-1)).toBeUndefined();
      expect(JSON.stringify(snapshot())).toBe(kept);
      refusedWords();
      expect(warn.mock.calls.flat().join(" ")).toMatch(/mol_bond_001/);
    });
  });
});

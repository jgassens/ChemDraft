// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as oclAdapter from "@chemdraft/ocl-adapter";
import { atomLabelAtPoint, nativeAtomLabelPressBoxes } from "@chemdraft/layout-engine";
import { applyPatch, applyPatches, type ChemDraftDocument, type ElectronMarkObject, type MoleculeBond, type MoleculeObject, type Point } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import * as cleanUpStereoGuard from "./cleanUpStereoGuard";
import * as workflow from "./documentWorkflow";
import { deferred } from "./testSupport/deferred";
import { centerOf, letterInk, onInk } from "./testSupport/letterInk";
import {
  applyNativeBondDisplayStyleTarget,
  createPhase4Document,
  getSelectedMolecule,
  insertSmilesMolecule,
  nativeChainOverlapRefusal,
  normalizeCommittedDocument,
  refreshNativeSingleBondGraph
} from "./documentWorkflow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const molecules = (document: ChemDraftDocument) =>
  document.pages[0].objects.filter((object): object is MoleculeObject => object.type === "molecule");
const polar = (origin: Point, degrees: number, length: number): Point => ({
  x: origin.x + Math.cos(degrees * Math.PI / 180) * length,
  y: origin.y + Math.sin(degrees * Math.PI / 180) * length
});

/** A drawing of `smiles` with its atoms (in SMILES order) moved to `points`. */
function drawing(smiles: string, points: Point[], style?: "wedge" | "hashed" | "wavy"): ChemDraftDocument {
  const inserted = insertSmilesMolecule(createPhase4Document("Existing bond drag"), { x: 300, y: 300 }, oclAdapter.depictSmiles2D(smiles), smiles);
  const initial = getSelectedMolecule(inserted)!;
  const moved = normalizeCommittedDocument(applyPatch(inserted, {
    op: "updateObject", objectId: initial.id,
    changes: { atoms: initial.atoms.map((atom, index) => ({ ...atom, ...points[index]! })) }
  }));
  if (!style) return moved;
  const molecule = getSelectedMolecule(moved)!;
  const bond = molecule.bonds[0]!;
  return normalizeCommittedDocument(applyNativeBondDisplayStyleTarget(moved, {
    objectId: molecule.id, kind: "bond", bondId: bond.id, fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId, distanceToPointer: 0
  }, style));
}

describe("bond-tool drags match bond clicks", () => {
  let root: Root;
  let container: HTMLDivElement;
  let descriptors: Array<PropertyDescriptor | undefined>;
  const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0));
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
    descriptors = captureMethods.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    for (const name of captureMethods) Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true, value: name === "hasPointerCapture" ? () => false : () => {}
    });
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    captureMethods.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, name);
    });
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
  });

  const current = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const command = (id: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });

  async function mount(tool: string, initialDocument: ChemDraftDocument, key: string, Window = MainWindow) {
    await act(async () => root.render(createElement(Window, {
      key,
      initialDocument,
      initialActiveToolCommandId: tool,
      initialCrosshairsVisible: false,
      initialRulersVisible: false,
      initialPaletteMode: "hidden",
      nativePalette: true
    })));
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => rect;
    }
  }

  async function pointer(type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel", point: Point, target: Element, altKey = false) {
    await act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: point.x, clientY: point.y, altKey
      });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPointer: { value: true }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
  }

  /** `to`: where the drag is released, or every point it passes with the release last. */
  type Gesture = { click: Point } | { from: number; to: Point | Point[]; altKey?: boolean };

  /** One gesture on a fresh mount, then the app's own undo and redo. */
  async function run(tool: string, initialDocument: ChemDraftDocument, gesture: Gesture, key: string) {
    await mount(tool, initialDocument, key);
    const before = molecules(current());
    const wrapper = container.querySelector<HTMLElement>(`[data-object-id="${before[0]!.id}"]`)!;
    let shown: ReturnType<typeof shownResult> | undefined;
    if ("click" in gesture) {
      await pointer("pointerdown", gesture.click, wrapper);
      await pointer("pointerup", gesture.click, wrapper);
    } else {
      const source = before[0]!.atoms[gesture.from]!;
      const path = Array.isArray(gesture.to) ? gesture.to : [gesture.to];
      await pointer("pointerdown", source, wrapper, gesture.altKey);
      for (const point of path) await pointer("pointermove", point, wrapper, gesture.altKey);
      shown = shownResult();
      await pointer("pointerup", path[path.length - 1]!, wrapper, gesture.altKey);
    }
    const after = molecules(current());
    const statusText = status();
    const undoable = container.querySelector('[data-can-undo="true"]') !== null;
    await command("edit.undo");
    // "Undid <the entry's label>".
    const undoStatus = status();
    const undone = molecules(current());
    const stillUndoable = container.querySelector('[data-can-undo="true"]') !== null;
    await command("edit.redo");
    const redone = molecules(current());
    // One gesture is exactly one history entry: undo restores the start, redo the result.
    if (undoable) {
      expect(undone, key).toEqual(before);
      expect(stillUndoable, key).toBe(false);
      expect(redone, key).toEqual(after);
    }
    return { before, after, statusText, undoStatus, undoable, shown };
  }

  /** What the canvas shows before the release: the atoms, whether a bond drag marks a new atom, and where its line ends. */
  function shownResult() {
    const [molecule] = molecules(current());
    const line = container.querySelector(".native-bond-freeform-line");
    return {
      atoms: molecule!.atoms.map(({ x, y }) => ({ x, y })),
      marksNewAtom: container.querySelector(".native-freeform-endpoint") !== null,
      marksTarget: container.querySelector(".native-freeform-target-atom") !== null,
      bondEnd: line && { x: Number(line.getAttribute("x2")) + molecule!.x, y: Number(line.getAttribute("y2")) + molecule!.y }
    };
  }

  const midpoint = (molecule: MoleculeObject): Point => ({
    x: (molecule.atoms[0]!.x + molecule.atoms[1]!.x) / 2, y: (molecule.atoms[0]!.y + molecule.atoms[1]!.y) / 2
  });
  const ethane = () => drawing("CC", [{ x: 300, y: 300 }, { x: 322, y: 300 }]);
  const stripBonds = (molecule: MoleculeObject) => molecule.bonds.map(bond => ({ ...bond, fromAtomId: undefined, toAtomId: undefined }));

  it.each(["tool.wavyBond", "tool.bond", "tool.doubleBond", "tool.wedgeBond", "tool.hashedBond"])(
    "%s: a drag along the bond from either end gives the click's bond, status and undo entry",
    async tool => {
      for (const from of [0, 1]) {
        const document = ethane();
        // The drag first: the first wavy bond also finds the stereo engine still to load.
        const dragged = await run(tool, document, { from, to: molecules(document)[0]!.atoms[1 - from]! }, `${tool}-drag-${from}`);
        const clicked = await run(tool, document, { click: midpoint(molecules(document)[0]!) }, `${tool}-click-${from}`);
        expect(dragged.undoable, tool).toBe(true);
        expect(dragged.after[0]!.atoms, tool).toEqual(clicked.after[0]!.atoms);
        expect(dragged.statusText, tool).toBe(clicked.statusText);
        expect(dragged.undoStatus, tool).toBe(clicked.undoStatus);
        expect(stripBonds(dragged.after[0]!), tool).toEqual(stripBonds(clicked.after[0]!));
        // A wedge or hash is narrow at the atom the drag left; a wave and the others have no such end.
        const narrowAtSource = tool === "tool.wedgeBond" || tool === "tool.hashedBond";
        const bond = dragged.after[0]!.bonds[0]!;
        const clickedBond = clicked.after[0]!.bonds[0]!;
        expect(bond.fromAtomId, `${tool} from ${from}`).toBe(narrowAtSource ? dragged.before[0]!.atoms[from]!.id : clickedBond.fromAtomId);
      }
    }
  );

  it("wavy: the drag from either end reverses an already wavy bond, as the click does", async () => {
    const document = drawing("CC", [{ x: 300, y: 300 }, { x: 322, y: 300 }], "wavy");
    const clicked = await run("tool.wavyBond", document, { click: midpoint(molecules(document)[0]!) }, "wavy-click");
    expect(clicked.after[0]!.bonds[0]!.fromAtomId).toBe(clicked.before[0]!.atoms[1]!.id);
    for (const from of [0, 1]) {
      const dragged = await run("tool.wavyBond", document, { from, to: molecules(document)[0]!.atoms[1 - from]! }, `wavy-drag-${from}`);
      expect(dragged.after, `from ${from}`).toEqual(clicked.after);
      expect(dragged.statusText, `from ${from}`).toBe(clicked.statusText);
      expect(dragged.undoStatus, `from ${from}`).toBe(clicked.undoStatus);
    }
  });

  it.each(["wedge", "hashed"] as const)("%s: a drag from the narrow end changes nothing, from the wide end reverses it", async style => {
    const tool = style === "wedge" ? "tool.wedgeBond" : "tool.hashedBond";
    const document = drawing("CC", [{ x: 300, y: 300 }, { x: 322, y: 300 }], style);
    const [narrow, wide] = molecules(document)[0]!.atoms;
    const fromNarrow = await run(tool, document, { from: 0, to: wide! }, `${style}-narrow`);
    expect(fromNarrow.undoable).toBe(false);
    expect(fromNarrow.after).toEqual(fromNarrow.before);
    const fromWide = await run(tool, document, { from: 1, to: narrow! }, `${style}-wide`);
    const clicked = await run(tool, document, { click: midpoint(molecules(document)[0]!) }, `${style}-click`);
    expect(fromWide.after).toEqual(clicked.after);
    expect(fromWide.statusText).toBe(clicked.statusText);
    expect(fromWide.undoStatus).toBe(clicked.undoStatus);
  });

  it("wavy: a first drag released before the stereo engine has loaded makes the bond once it has", async () => {
    // A fresh window module: nothing earlier in this file has loaded the engine into it.
    const engine = deferred<typeof import("@chemdraft/ocl-adapter")>();
    // Let the preload fail and settle before holding the drag import.
    // Overlapping mocked imports can bypass the hold in Vitest.
    let holdDrag = false;
    const load = vi.fn(() => holdDrag ? engine.promise : Promise.reject(new Error("Preload unavailable")));
    vi.resetModules();
    vi.doMock("@chemdraft/ocl-adapter", load);
    try {
      const { MainWindow: FreshWindow } = await import("./MainWindow");
      const document = ethane();
      await mount("tool.wavyBond", document, "held-engine", FreshWindow);
      await act(async () => { await vi.dynamicImportSettled(); });
      const preloadCalls = load.mock.calls.length;
      expect(preloadCalls).toBeGreaterThan(0);
      holdDrag = true;
      const before = molecules(current());
      const wrapper = container.querySelector<HTMLElement>(`[data-object-id="${before[0]!.id}"]`)!;
      const [source, target] = before[0]!.atoms;
      await pointer("pointerdown", source!, wrapper);
      await pointer("pointermove", target!, wrapper);
      await pointer("pointerup", target!, wrapper);
      expect(load).toHaveBeenCalledTimes(preloadCalls + 1);
      expect(molecules(current())).toEqual(before);
      expect(container.querySelector('[data-can-undo="true"]')).toBeNull();

      await act(async () => { engine.resolve(oclAdapter); await vi.dynamicImportSettled(); });
      const [after] = molecules(current());
      expect(after!.atoms).toEqual(before[0]!.atoms);
      expect(after!.bonds).toHaveLength(1);
      expect(after!.bonds[0]!.display?.bondStyle).toBe("wavy");
      await command("edit.undo");
      expect(status()).toBe("Undid Make bond wavy");
      expect(molecules(current())).toEqual(before);
      expect(container.querySelector('[data-can-undo="true"]')).toBeNull();
    } finally {
      engine.resolve(oclAdapter);
      vi.doUnmock("@chemdraft/ocl-adapter");
      vi.resetModules();
    }
  }, 30_000);

  it.each([
    ["away from under the pointer: the release adds an atom and leaves the bond alone", 0, 3, "single"],
    ["under the pointer: the release edits it", 90, 2, "double"]
  ] as const)("a Clean Up that finishes during the drag moves the bond %s", async (_name, aim, atomCount, order) => {
    const document = ethane();
    const cleaned = drawing("CC", [{ x: 300, y: 300 }, { x: 300, y: 322 }]);
    const release = polar({ x: 300, y: 300 }, aim, 28);
    const layout = deferred<ChemDraftDocument>();
    vi.spyOn(cleanUpStereoGuard, "loadCleanUpStereoReader").mockResolvedValue(undefined);
    vi.spyOn(workflow, "cleanUpNativeMolecules2dGuarded").mockImplementation(() => layout.promise);
    await mount("tool.bond", document, `cleanup-${aim}`);
    await command("structure.cleanup2d");
    const [drawn] = molecules(current());
    const wrapper = container.querySelector<HTMLElement>(`[data-object-id="${drawn!.id}"]`)!;
    await pointer("pointerdown", drawn!.atoms[0]!, wrapper);
    await pointer("pointermove", release, wrapper);
    await act(async () => layout.resolve(applyPatch(document, {
      op: "updateObject", objectId: drawn!.id, changes: { atoms: molecules(cleaned)[0]!.atoms.map((atom, index) => ({ ...drawn!.atoms[index]!, x: atom.x, y: atom.y })) }
    })));
    expect(molecules(current())[0]!.atoms[1]).toMatchObject({ x: 300, y: 322 });
    await pointer("pointerup", release, wrapper);

    const [after] = molecules(current());
    const [fresh] = (await run("tool.bond", cleaned, { from: 0, to: release }, `cleaned-first-${aim}`)).after;
    expect(after!.atoms).toHaveLength(atomCount);
    expect(after!.bonds[0]!.order).toBe(order);
    expect(after!.atoms.map(({ x, y }) => ({ x, y }))).toEqual(fresh!.atoms.map(({ x, y }) => ({ x, y })));
    expect(after!.bonds.map(bond => bond.order)).toEqual(fresh!.bonds.map(bond => bond.order));
  });

  it("wavy: a drag onto a bond with a lone stereocentre makes the click's bond once the stereo engine has loaded", async () => {
    const document = drawing("CC(O)CC", [
      { x: 300, y: 300 }, { x: 322, y: 300 }, { x: 333, y: 281 }, { x: 333, y: 319 }, { x: 355, y: 319 }
    ]);
    const dragged = await run("tool.wavyBond", document, { from: 0, to: molecules(document)[0]!.atoms[1]! }, "stereo-drag");
    const clicked = await run("tool.wavyBond", document, { click: midpoint(molecules(document)[0]!) }, "stereo-click");
    expect(dragged.after).toEqual(clicked.after);
    expect(dragged.after[0]!.bonds[0]!.display?.bondStyle).toBe("wavy");
    expect(dragged.after[0]!.bonds[0]!.fromAtomId).toBe(dragged.before[0]!.atoms[1]!.id);
  });

  // Each: the pointer aims along the bond but is not on its atom, the bond is off the grid or off the standard length.
  const ring = Array.from({ length: 5 }, (_, index) => polar({ x: 400, y: 400 }, -90 + index * 72, 22 / (2 * Math.sin(Math.PI / 5))));
  it.each([
    ["on the grid", "CC", [0, 22], 0],
    ["6 degrees off the grid", "CC", [6, 22], 6],
    ["short (20 px against 22)", "CC", [0, 20], 0],
    ["long (25 px against 22)", "CC", [0, 25], 0],
    ["an imported 19.2 px drawing", "CC", [-6, 19.2], -6]
  ] as const)("a drag along a bond that is %s edits the bond and adds no atom", async (_name, smiles, [degrees, length], aim) => {
    const origin = { x: 300, y: 300 };
    const document = drawing(smiles, [origin, polar(origin, degrees, length)]);
    const dragged = await run("tool.bond", document, { from: 0, to: polar(origin, aim, 28) }, `along-${degrees}-${length}-drag`);
    const clicked = await run("tool.bond", document, { click: midpoint(molecules(document)[0]!) }, `along-${degrees}-${length}-click`);
    expect(dragged.after[0]!.atoms).toEqual(dragged.before[0]!.atoms);
    expect(dragged.after[0]!.bonds).toEqual(clicked.after[0]!.bonds);
    expect(dragged.after[0]!.bonds[0]!.order).toBe("double");
    expect(dragged.statusText).toBe(clicked.statusText);
  });

  it("a drag along either ring bond of a five-membered ring edits that bond", async () => {
    const document = drawing("C1CCCC1", ring);
    const before = molecules(document)[0]!;
    for (const neighbor of [1, 4]) {
      const target = before.atoms[neighbor]!;
      const from = before.atoms[0]!;
      const aim = polar(from, Math.atan2(target.y - from.y, target.x - from.x) * 180 / Math.PI, 28);
      const dragged = await run("tool.bond", document, { from: 0, to: aim }, `ring-${neighbor}`);
      expect(dragged.after[0]!.atoms).toHaveLength(5);
      expect(dragged.after[0]!.bonds).toHaveLength(5);
      expect(dragged.after[0]!.bonds.filter(bond => bond.order === "double")).toHaveLength(1);
    }
  });

  it("a drag 15 degrees off the bond still adds an atom and leaves the bond alone (guard)", async () => {
    const dragged = await run("tool.bond", ethane(), { from: 0, to: polar({ x: 300, y: 300 }, 15, 28) }, "off-by-one-step");
    expect(dragged.after[0]!.atoms).toHaveLength(3);
    expect(dragged.after[0]!.bonds).toHaveLength(2);
    expect(dragged.after[0]!.bonds[0]!.order).toBe("single");
  });

  it("acetylene: the single tool dragged from one end to the other does the click's cycle", async () => {
    const document = drawing("C#C", [{ x: 300, y: 300 }, { x: 322, y: 300 }]);
    const clicked = await run("tool.bond", document, { click: midpoint(molecules(document)[0]!) }, "triple-click");
    for (const to of [molecules(document)[0]!.atoms[1]!, polar({ x: 300, y: 300 }, 4, 26)]) {
      const dragged = await run("tool.bond", document, { from: 0, to }, `triple-drag-${to.x}`);
      expect(dragged.after[0]!.atoms).toHaveLength(2);
      expect(dragged.after[0]!.bonds).toEqual(clicked.after[0]!.bonds);
      expect(dragged.statusText).toBe(clicked.statusText);
    }
  });

  it("acetylene: a drag outward from an sp end still grows a collinear bond (guard)", async () => {
    const dragged = await run("tool.bond", drawing("C#C", [{ x: 300, y: 300 }, { x: 322, y: 300 }]),
      { from: 1, to: { x: 350, y: 300 } }, "triple-outward");
    expect(dragged.after[0]!.atoms).toHaveLength(3);
    expect(dragged.after[0]!.bonds.find(bond => bond.order === "triple")).toBeDefined();
  });

  describe("the direction of the pointer picks the bond", () => {
    const L = 22;
    const origin = { x: 300, y: 300 };
    const gap = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y);
    const aimOf = (from: Point, to: Point) => Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
    const tilted = (tilt: number, length = L) => drawing("CC", [origin, polar(origin, tilt, length)]);
    /** Propane with 120 degrees between its bonds, turned by `turn` off the grid; its bonds are a little short. */
    const propane = (turn: number) => drawing("CCC", [polar(origin, 150 + turn, 0.96 * L), origin, polar(origin, 30 + turn, 0.96 * L)]);
    type Result = Awaited<ReturnType<typeof run>>;
    const expectEdit = ({ before, after, undoable, shown }: Result, bondIndex: number, name: string) => {
      expect(after[0]!.atoms, name).toEqual(before[0]!.atoms);
      expect(after[0]!.bonds.map(bond => bond.order), name).toEqual(before[0]!.bonds.map((_, index) => index === bondIndex ? "double" : "single"));
      expect(undoable, name).toBe(true);
      expect(shown!.marksNewAtom, name).toBe(false);
    };
    /** The one atom the drag added, clear of every atom there was, with every old bond as it was. */
    const newAtom = ({ before, after, shown }: Result, name: string) => {
      expect(after[0]!.atoms, name).toHaveLength(before[0]!.atoms.length + 1);
      expect(after[0]!.bonds.map(bond => bond.order), name).toEqual([...before[0]!.bonds, 0].map(() => "single"));
      expect(shown!.marksNewAtom, name).toBe(true);
      const atom = after[0]!.atoms.at(-1)!;
      for (const old of before[0]!.atoms) expect(gap(atom, old) / L, name).toBeGreaterThan(0.2);
      return atom;
    };

    it.each([22.49, 22.51])("a drag at %s degrees along a bond at 23 changes that bond: no rounding edge between them", async aim => {
      for (const reach of [0.6, 1]) {
        expectEdit(await run("tool.bond", tilted(23), { from: 0, to: polar(origin, aim, reach * L) }, `edge-${aim}-${reach}`), 0, `${reach}`);
      }
    });

    it.each([40, 60, 80])("released %s%% of the way with 0, 3 or 5 degrees of error, from both ends of either bond", async percent => {
      for (const [turn, from, to, bondIndex, error] of [
        [7, 0, 1, 0, 0], [7, 1, 0, 0, 3], [7, 1, 2, 1, -3], [7, 2, 1, 1, 5],
        [-7, 0, 1, 0, -5], [-7, 1, 0, 0, 5], [-7, 1, 2, 1, 0], [-7, 2, 1, 1, 3], [4, 0, 1, 0, 3], [1, 2, 1, 1, -5]
      ] as const) {
        const document = propane(turn), atoms = molecules(document)[0]!.atoms, a = atoms[from]!, b = atoms[to]!;
        const name = `${percent}% from ${from} to ${to}, turned ${turn}, ${error} off`;
        expectEdit(await run("tool.bond", document, { from, to: polar(a, aimOf(a, b) + error, percent / 100 * gap(a, b)) }, name), bondIndex, name);
      }
    });

    it.each([0.8, 0.9, 1.15, 1.3])("a bond %s of the standard length, 7 degrees off the grid, changes when dragged along", async length => {
      for (const reach of [0.4, 1, 1.3]) {
        expectEdit(await run("tool.bond", tilted(7, length * L), { from: 0, to: polar(origin, 7, reach * L) }, `length-${length}-${reach}`), 0, `${reach}`);
      }
    });

    it("a drag past the neighbor changes the bond, however long", async () => {
      for (const tilt of [0, 23]) for (const reach of [1.5, 2.5]) {
        expectEdit(await run("tool.bond", tilted(tilt), { from: 0, to: polar(origin, tilt, reach * L) }, `past-${tilt}-${reach}`), 0, `${tilt} ${reach}`);
      }
    });

    it("a drag out past the neighbor and back again changes the bond", async () => {
      for (const reach of [0.6, 0.85, 1.15, 1.3]) {
        const to = [polar(origin, 0, 1.6 * L), polar(origin, 0, reach * L)];
        expectEdit(await run("tool.bond", tilted(0), { from: 0, to }, `back-${reach}`), 0, `${reach}`);
      }
    });

    it("a long drag in a free direction still draws a bond of that length (guard)", async () => {
      for (const aim of [15, 120]) {
        const atom = newAtom(await run("tool.bond", tilted(0), { from: 0, to: polar(origin, aim, 2 * L) }, `free-${aim}`), `${aim}`);
        expect(gap(atom, polar(origin, aim, 2 * L))).toBeLessThan(1e-6);
      }
    });

    it.each([0, 7, -7, 4])("15 and 30 degrees to either side of a bond at %s degrees: a new atom clear of the neighbor", async tilt => {
      for (const side of [15, -15, 30, -30]) {
        newAtom(await run("tool.bond", tilted(tilt), { from: 0, to: polar(origin, tilt + side, 0.6 * L) }, `side-${tilt}-${side}`), `${side}`);
      }
    });

    it("Option held: the bond changes where the drag ends on the neighbor, and any other aim is drawn as it is", async () => {
      const held = (degrees: number, reach: number) => run("tool.bond", tilted(0),
        { from: 0, to: polar(origin, degrees, reach * L), altKey: true }, `option-${degrees}-${reach}`);
      for (const [degrees, reach] of [[0, 0.6], [0, 1], [8, 1]] as const) expectEdit(await held(degrees, reach), 0, `${degrees} at ${reach}`);
      const beside = newAtom(await held(8, 1.6), "8 at 1.6");
      expect(gap(beside, polar(origin, 8, 1.6 * L))).toBeLessThan(1e-6);
    });
  });

  describe("a drop beside an unbonded atom", () => {
    const row = () => drawing("CCC", [{ x: 300, y: 300 }, { x: 322, y: 300 }, { x: 332, y: 300 }]);

    it("exactly on the bonded neighbor edits that bond", async () => {
      const dragged = await run("tool.bond", row(), { from: 0, to: { x: 322, y: 300 } }, "drop-neighbor");
      expect(dragged.after[0]!.bonds).toHaveLength(2);
      expect(dragged.after[0]!.bonds[0]!.order).toBe("double");
    });

    it("on the unbonded atom still connects to it (guard)", async () => {
      const dragged = await run("tool.bond", row(), { from: 0, to: { x: 332, y: 300 } }, "drop-other");
      expect(dragged.after[0]!.bonds).toHaveLength(3);
      expect(dragged.after[0]!.bonds[0]!.order).toBe("single");
    });
  });

  describe("a drag whose bond would end on an atom it is not bonded to", () => {
    const L = 22;
    const expectNear = (point: Point | null | undefined, at: Point, name?: string) =>
      expect(Math.hypot(point!.x - at.x, point!.y - at.y), name).toBeLessThan(1e-6);
    const openRing = (turn: number) => drawing("CCCCCC", Array.from({ length: 6 }, (_, index) => polar({ x: 300, y: 300 }, turn + index * 60, L)));

    it.each([40, 60, 80])("closes a six-membered ring let go %s%% of the way, as letting go on the atom does", async percent => {
      for (const [turn, from, altKey] of [[0, 0, false], [30, 5, false], [7, 0, false], [0, 5, true]] as const) {
        const document = openRing(turn), atoms = molecules(document)[0]!.atoms, a = atoms[from]!, b = atoms[5 - from]!;
        const on = await run("tool.bond", document, { from, to: b, altKey }, `ring-on-${percent}-${turn}-${from}`);
        for (const error of [0, 3, -3, 5, -5]) {
          const name = `turned ${turn} from ${from}, ${error} off, option ${altKey}`;
          const aim = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI + error;
          const { before, after, shown, statusText, undoStatus, undoable } = await run("tool.bond", document,
            { from, to: polar(a, aim, percent / 100 * L), altKey }, `ring-${percent}-${name}`);
          expect(after, name).toHaveLength(1);
          expect(after[0]!.atoms.map(({ x, y }) => ({ x, y })), name).toEqual(before[0]!.atoms.map(({ x, y }) => ({ x, y })));
          expect(after[0]!.bonds, name).toHaveLength(6);
          expect(after[0]!.chemistry?.formula, name).toBe("C6H12");
          // `run` checks that the one undo entry restores the open chain.
          expect(undoable, name).toBe(true);
          expect(after, name).toEqual(on.after);
          expect([statusText, undoStatus], name).toEqual([on.statusText, on.undoStatus]);
          expect(shown!.marksTarget, name).toBe(true);
          expectNear(shown!.bondEnd, b, name);
        }
      }
    });

    /** `size` carbons bent as a ring with the closing bond missing. */
    const openRingOf = (size: number, turn: number) => drawing("C".repeat(size),
      Array.from({ length: size }, (_, index) => polar({ x: 300, y: 300 }, turn + index * 360 / size, L / (2 * Math.sin(Math.PI / size)))));

    it.each([
      [6, 0, [6, -6, 9, -9, 11, -11]],
      [6, 20, [6, -6, 9, -9, 11, -11]],
      [6, 33, [6, -6, 9, -9, 11, -11]],
      [5, 36, [9, -9]],
      [7, 180 / 7, [9, -9]]
    ] as const)("closes a ring of %s, turned by %s degrees, though the angle snaps to a step beside its end", async (size, turn, errors) => {
      const document = openRingOf(size, turn), atoms = molecules(document)[0]!.atoms;
      for (const from of [0, size - 1]) {
        const a = atoms[from]!, b = atoms[size - 1 - from]!, aim = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
        const on = await run("tool.bond", document, { from, to: b }, `aim-on-${size}-${turn}-${from}`);
        for (const percent of [40, 60, 80]) for (const error of errors) {
          const name = `ring of ${size} turned ${turn}, from atom ${from}, ${percent}%, ${error} off`;
          const { before, after, shown, undoable } = await run("tool.bond", document, { from, to: polar(a, aim + error, percent / 100 * L) }, name);
          expect(after, name).toHaveLength(1);
          expect(after[0]!.atoms.map(({ x, y }) => ({ x, y })), name).toEqual(before[0]!.atoms.map(({ x, y }) => ({ x, y })));
          expect(after[0]!.bonds, name).toHaveLength(size);
          expect(after[0]!.chemistry?.formula, name).toBe(`C${size}H${2 * size}`);
          // `run` checks that the one undo entry restores the open chain.
          expect(undoable, name).toBe(true);
          expect(after, name).toEqual(on.after);
          expect(shown!.marksTarget, name).toBe(true);
          expectNear(shown!.bondEnd, b, name);
        }
      }
    }, 30_000);

    const withMethanol = (first: ChemDraftDocument, carbon: Point, oxygen: Point): ChemDraftDocument =>
      normalizeCommittedDocument(applyPatch(first, {
        op: "addObject", pageId: first.pages[0]!.id, object: { ...molecules(drawing("CO", [carbon, oxygen]))[0]!, id: "mol_other" }
      }));

    /** Ethane, and beside it a second molecule whose nearer atom is where a bond at 60 degrees would end, `miss` px off. */
    const twoMolecules = (miss: number) => {
      const at = polar({ x: 300, y: 300 }, 60, L), end = { x: at.x + miss, y: at.y };
      return { end, document: withMethanol(drawing("CC", [{ x: 300, y: 300 }, { x: 278, y: 300 }]), end, { x: end.x + L, y: end.y }) };
    };

    it.each([false, true])("joins an atom of another molecule there, as letting go on it does (Option held: %s)", async altKey => {
      const { document, end } = twoMolecules(4);
      const on = await run("tool.bond", document, { from: 0, to: end, altKey }, `join-on-${altKey}`);
      const short = await run("tool.bond", document, { from: 0, to: polar({ x: 300, y: 300 }, 60, 0.5 * L), altKey }, `join-${altKey}`);
      expect(on.after).toHaveLength(1);
      expect(short.after).toEqual(on.after);
      expect(short.after[0]!.chemistry?.formula).toBe("C3H8O");
      expect([short.statusText, short.undoStatus]).toEqual([on.statusText, on.undoStatus]);
      expect(short.undoable).toBe(true);
      expectNear(short.shown!.bondEnd, end);
    });

    it("joins an atom of another molecule let go 10 degrees off, as letting go on it does", async () => {
      const { document, end } = twoMolecules(0);
      const on = await run("tool.bond", document, { from: 0, to: end }, "join-aim-on");
      for (const error of [10, -10]) {
        const off = await run("tool.bond", document, { from: 0, to: polar({ x: 300, y: 300 }, 60 + error, 0.6 * L) }, `join-aim-${error}`);
        expect(off.after, `${error}`).toEqual(on.after);
        expect(off.after[0]!.chemistry?.formula, `${error}`).toBe("C3H8O");
        expect(off.undoable, `${error}`).toBe(true);
        expectNear(off.shown!.bondEnd, end, `${error}`);
      }
    });

    /** The drag adds one carbon, at `end`, where the preview showed it, and connects its source to nothing else. */
    const expectSeparateCarbon = ({ before, after, shown }: Awaited<ReturnType<typeof run>>, from: number, end: Point, name: string) => {
      expect(after.slice(1), name).toEqual(before.slice(1));
      expect(after[0]!.atoms, name).toHaveLength(before[0]!.atoms.length + 1);
      expect(after[0]!.bonds.slice(0, -1), name).toEqual(before[0]!.bonds);
      expect(after[0]!.bonds.at(-1), name).toMatchObject({ fromAtomId: before[0]!.atoms[from]!.id, toAtomId: after[0]!.atoms.at(-1)!.id });
      expectNear(after[0]!.atoms.at(-1), end, name);
      expectNear(shown!.bondEnd, end, name);
      expect(shown!.marksTarget, name).toBe(false);
    };

    it("beside an atom it does not point at, a drag draws a separate carbon", async () => {
      const smiles = "C1CC2CCC1C2";
      const norbornane = insertSmilesMolecule(createPhase4Document("Norbornane"), { x: 300, y: 300 }, oclAdapter.depictSmiles2D(smiles), smiles);
      const bridge = molecules(norbornane)[0]!.atoms.at(-1)!;
      for (const degrees of [-45, -30]) {
        const drawn = await run("tool.bond", norbornane, { from: 6, to: polar(bridge, degrees, 8.8) }, `norbornane-${degrees}`);
        expectSeparateCarbon(drawn, 6, polar(bridge, degrees, L), `norbornane ${degrees}`);
      }

      // The two ethyl ends of ortho-diethylbenzene, a little more than one bond length apart.
      const up = (x: number, y: number) => ({ x, y: 338.105 + y });
      const diethylbenzene = drawing("CCc1c(CC)cccc1", [
        { x: 300, y: 300 }, { x: 289, y: 319.053 }, up(300, 0), up(322, 0), { x: 333, y: 319.053 }, { x: 327.306, y: 297.802 },
        up(333, 19.053), up(322, 38.105), up(300, 38.105), up(289, 19.053)
      ]);
      expectSeparateCarbon(await run("tool.bond", diethylbenzene, { from: 0, to: { x: 311, y: 300 } }, "ortho-diethyl"), 0, { x: 322, y: 300 }, "ethyls");

      const short = withMethanol(drawing("CC", [{ x: 300, y: 300 }, { x: 318, y: 300 }]), { x: 325, y: 300 }, { x: 347, y: 300 });
      const beside = await run("tool.bond", short, { from: 0, to: polar({ x: 300, y: 300 }, 15, 10) }, "short-ethane");
      expect(beside.after).toHaveLength(2);
      expectSeparateCarbon(beside, 0, polar({ x: 300, y: 300 }, 15, L), "ethane");
    });

    it("draws beside another molecule's atom beyond 20%, and a drag that passed one keeps the standard length", async () => {
      const wide = twoMolecules(5);
      const beside = await run("tool.bond", wide.document, { from: 0, to: polar({ x: 300, y: 300 }, 60, 0.5 * L) }, "beside-other");
      expect(beside.after.map(molecule => molecule.atoms.length)).toEqual([3, 2]);
      const { document } = twoMolecules(4);
      const to = [polar({ x: 300, y: 300 }, 60, 0.5 * L), polar({ x: 300, y: 300 }, -60, 0.5 * L)];
      const passed = await run("tool.bond", document, { from: 0, to }, "passed-other");
      expect(passed.after.map(molecule => molecule.atoms.length)).toEqual([3, 2]);
      expectNear(passed.after[0]!.atoms[2], polar({ x: 300, y: 300 }, -60, L));
      expectNear(passed.shown!.bondEnd, passed.after[0]!.atoms[2]!);
    });

    describe("one decision for the atoms of both molecules", () => {
      const p = (x: number, y: number): Point => ({ x, y });
      const source = p(300, 300);
      /** Methanol hanging down from `carbon`. */
      const beside = (first: ChemDraftDocument, carbon: Point) => withMethanol(first, carbon, p(carbon.x, carbon.y + L));
      const openChain = (end: Point) => drawing("CCCC", [source, p(300, 278), p(322, 278), end]);
      const drag = (document: ChemDraftDocument, to: Point, name: string, altKey = false) => run("tool.bond", document, { from: 0, to, altKey }, name);
      type Result = Awaited<ReturnType<typeof run>>;
      /** The drag drew one bond, from the source to the atom at `end`, where the preview showed it, and changed no other bond. */
      const expectBondTo = ({ before, after, shown }: Result, end: Point, name?: string) => {
        const [molecule] = after, bond = molecule!.bonds.at(-1)!;
        expectNear(shown!.bondEnd, end, name);
        expect(bond.fromAtomId, name).toBe(before[0]!.atoms[0]!.id);
        expectNear(molecule!.atoms.find(atom => atom.id === bond.toAtomId), end, name);
        expect(molecule!.bonds.slice(0, before[0]!.bonds.length), name).toEqual(before[0]!.bonds);
      };

      it("a drag sideways off an alkyne leaves the molecule straight ahead alone", async () => {
        const document = beside(drawing("C#C", [source, p(278, 300)]), p(322, 300));
        const sideways = await drag(document, p(300, 321), "alkyne-sideways");
        expect(sideways.after.map(molecule => molecule.atoms.length)).toEqual([3, 2]);
        expect(sideways.after[1]).toEqual(sideways.before[1]);
        expectBondTo(sideways, polar(source, 60, L));
        const ahead = await drag(document, p(311, 301), "alkyne-ahead");
        expect(ahead.after).toHaveLength(1);
        expectBondTo(ahead, p(322, 300));
      });

      it.each([false, true])("the preview shows the join the release makes, not a ring beside it (Option held: %s)", async altKey => {
        const joined = await drag(beside(openChain(p(322, 293)), p(322, 300)), p(311, 300), `join-not-ring-${altKey}`, altKey);
        expect(joined.after).toHaveLength(1);
        expect(joined.after[0]!.atoms).toHaveLength(6);
        expectBondTo(joined, p(322, 300));
        expect(joined.shown!.marksTarget).toBe(false);
      });

      it("a drag that joins the molecule beside a wedge leaves the wedge", async () => {
        const joined = await drag(beside(drawing("CC", [source, p(322, 300)], "wedge"), p(322, 302)), p(311, 303), "wedge-beside");
        expect(joined.after).toHaveLength(1);
        expectBondTo(joined, p(322, 302));
        expect(joined.after[0]!.bonds[0]!.display?.bondStyle).toBe("wedge");
      });

      it.each([false, true])("of an atom of each molecule the one nearer the planned end is connected (Option held: %s)", async altKey => {
        const other = await drag(beside(openChain(p(322, 296)), p(322, 302)), p(311, 300), `nearer-other-${altKey}`, altKey);
        expect(other.after).toHaveLength(1);
        expectBondTo(other, p(322, 302));
        const own = await drag(beside(openChain(p(322, 298)), p(322, 304)), p(311, 300), `nearer-own-${altKey}`, altKey);
        expect(own.after.map(molecule => [molecule.atoms.length, molecule.bonds.length])).toEqual([[4, 4], [2, 1]]);
        expectBondTo(own, p(322, 298));
      });

      it("of two atoms under the pointer the one nearer it is connected", async () => {
        const document = beside(openChain(p(322, 296)), p(322, 304));
        const own = await drag(document, p(322, 299), "under-own");
        expect(own.after).toHaveLength(2);
        expectBondTo(own, p(322, 296));
        const other = await drag(document, p(322, 301), "under-other");
        expect(other.after).toHaveLength(1);
        expectBondTo(other, p(322, 304));
      });

      it("Option held: the atom nearest the planned end is connected, not a third one farther from it and the pointer", async () => {
        const document = drawing("CCCC", [source, p(318, 300), p(325, 301), p(313, 307)], "wedge");
        const closed = await drag(document, p(313, 300), "no-third", true);
        expect(closed.after[0]!.atoms).toHaveLength(4);
        expect(closed.after[0]!.bonds).toHaveLength(4);
        expectBondTo(closed, p(325, 301));
        expect(closed.after[0]!.bonds[0]!.display?.bondStyle).toBe("wedge");
      });

      it("the page edge cutting the bond back onto the other molecule draws nothing", async () => {
        const document = beside(drawing("CC", [p(17, 300), p(39, 300)]), p(1, 300));
        const { before, after, shown, statusText, undoable } = await drag(document, p(10, 300), "edge-other");
        expect(after).toEqual(before);
        expect(undoable).toBe(false);
        expect(shown!.bondEnd).toBeNull();
        expect(statusText).toBe("Freeform bond not placed: the page edge leaves no room in that direction");
      });
    });
  });

  describe("a bond dragged from empty page", () => {
    const L = 22;
    const press = { x: 300, y: 300 };
    const carbon = { x: 322, y: 300 };
    const oxygen = { x: 344, y: 300 };
    const methanol = (at: Point = carbon) => drawing("CO", [at, { x: at.x + L, y: at.y }]);
    const page = () => current().pages[0]!;
    /** `document` with its first molecule's atom `index` changed as if it had been drawn or typed so. */
    const withAtom = (document: ChemDraftDocument, index: number, changes: Partial<MoleculeObject["atoms"][number]>) => {
      const [molecule] = molecules(document);
      return normalizeCommittedDocument(applyPatch(document, { op: "updateObject", objectId: molecule!.id, changes: {
        atoms: molecule!.atoms.map((atom, place) => place === index ? { ...atom, ...changes } : atom)
      } }));
    };

    /** Presses the page at `from`, passes each point of `to` and lets go at the last; then the app's own undo and redo. */
    async function drag(tool: string, document: ChemDraftDocument, to: Point | Point[], name: string, altKey = false, from: Point = press) {
      await mount(tool, document, name);
      const surface = container.querySelector(".page")!;
      const path = Array.isArray(to) ? to : [to];
      const start = page();
      await pointer("pointerdown", from, surface, altKey);
      for (const point of path) await pointer("pointermove", point, surface, altKey);
      const shown = page();
      await pointer("pointerup", path.at(-1)!, surface, altKey);
      const released = page();
      const selection = current().selection.objectIds;
      const statusText = status();
      const undoable = container.querySelector('[data-can-undo="true"]') !== null;
      if (undoable) {
        await command("edit.undo");
        expect(status(), name).toBe("Undid Add Bond");
        expect(page(), name).toEqual(start);
        expect(container.querySelector('[data-can-undo="true"]'), name).toBeNull();
        await command("edit.redo");
        expect(page(), name).toEqual(released);
      }
      return { start, shown, released, selection, statusText, undoable, before: molecules({ ...document, pages: [start] }), after: molecules({ ...document, pages: [released] }) };
    }
    type Result = Awaited<ReturnType<typeof drag>>;
    /** One molecule, the one there was, with one atom more at `from` and one bond more, from it to atom `index`. */
    const expectJoined = ({ start, shown, released, before, after, selection, undoable }: Result, name: string, index = 0, from: Point = press) => {
      const [old] = before, [molecule] = after;
      expect(undoable, name).toBe(true);
      expect(released.objects.map(object => object.id), name).toEqual(start.objects.map(object => object.id));
      expect(selection, name).toEqual([old!.id]);
      expect(molecule!.style, name).toEqual(old!.style);
      expect(molecule!.atoms.slice(0, -1), name).toEqual(old!.atoms);
      expect(molecule!.atoms.at(-1), name).toMatchObject({ element: "C", ...from });
      expect(molecule!.bonds.slice(0, -1), name).toEqual(old!.bonds);
      expect(molecule!.bonds.at(-1), name).toMatchObject({ fromAtomId: molecule!.atoms.at(-1)!.id, toAtomId: old!.atoms[index]!.id });
      // What the page showed before the release is what the release made.
      expect(shown.objects, name).toEqual(released.objects);
    };
    const expectNothing = ({ start, shown, released, undoable }: Result, name: string) => {
      expect(undoable, name).toBe(false);
      expect(shown, name).toEqual(start);
      expect(released, name).toEqual(start);
    };

    it("let go on another molecule's atom is one molecule with one new atom, and one undo entry", async () => {
      const result = await drag("tool.bond", methanol(), carbon, "page-on");
      expectJoined(result, "on");
      expect(result.after[0]!.chemistry?.formula).toBe("C2H6O");
      expect(result.statusText).toBe("Placed freeform carbon bond; molecule has 3 atoms");
    });

    it.each([false, true])("let go 60%% of the way, up to 5 degrees off, or beside the atom is the same (Option held: %s)", async altKey => {
      const on = await drag("tool.bond", methanol(), carbon, `page-on-${altKey}`, altKey);
      const ends = [...[0, 5, -5].map(error => polar(press, error, 0.6 * L)), { x: 326, y: 306 }, { x: 330, y: 300 }];
      for (const to of ends) {
        const name = `${to.x}, ${to.y}`;
        const early = await drag("tool.bond", methanol(), to, `page-early-${altKey}-${name}`, altKey);
        expectJoined(early, name);
        expect(early.after, name).toEqual(on.after);
      }
    });

    it("let go 10 degrees off is the same", async () => {
      const on = await drag("tool.bond", methanol(), carbon, "page-aim-on");
      for (const error of [10, -10]) {
        const off = await drag("tool.bond", methanol(), polar(press, error, 0.6 * L), `page-aim-${error}`);
        expectJoined(off, `${error}`);
        expect(off.after, `${error}`).toEqual(on.after);
      }
    });

    it("reaches an atom under the pointer farther than one bond length away", async () => {
      expectJoined(await drag("tool.bond", methanol({ x: 380, y: 330 }), { x: 384, y: 326 }, "page-far"), "far");
    });

    it.each([
      "tool.bond", "tool.doubleBond", "tool.tripleBond", "tool.wedgeBond", "tool.hashedBond", "tool.boldBond", "tool.wavyBond",
      "tool.dashedBond", "tool.doubleBond:dashed", "tool.doubleBond:either"
    ])("%s: the bond is the one the tool draws there, its first atom at the press", async tool => {
      const alone = await drag(tool, createPhase4Document("Empty page"), polar(press, 0, 0.6 * L), `alone-${tool}`);
      const joined = await drag(tool, methanol(), polar(press, 0, 0.6 * L), `joined-${tool}`);
      expectJoined(joined, tool);
      const kind = ({ after }: Result) => {
        const bond = after[0]!.bonds.at(-1)!;
        return { order: bond.order, stereo: bond.stereo, style: bond.display?.bondStyle,
          first: after[0]!.atoms.find(atom => atom.id === bond.fromAtomId)! };
      };
      expect(kind(joined)).toMatchObject({ ...kind(alone), first: press });
    });

    it("keeps the molecule's wedge, label, charge mark and atom style", async () => {
      const crowded = drawing("CC(N)O", [{ x: 366, y: 300 }, oxygen, { x: 355, y: 281 }, carbon], "wedge");
      const [molecule] = molecules(crowded);
      const styled = applyPatch(crowded, { op: "updateObject", objectId: molecule!.id,
        changes: { style: { ...molecule!.style, atomLabelFontSizes: { [molecule!.atoms[2]!.id]: 17 } } } });
      // The sign stands to the left of the oxygen, where the new bond goes, so it moves clear of it. It is the oxygen's by
      // the charge tool's record (1.2.7: a sign placed at a point joins no atom, however near), set down at (310, 300).
      const onAtom = workflow.applyChargeToolAtNativeAtom(styled, { kind: "charge", charge: 1 },
        { objectId: molecule!.id, kind: "atom", atomId: molecule!.atoms[3]!.id, distanceToPointer: 0 });
      const sign = onAtom.pages[0]!.objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
      expect(sign).toMatchObject({ atomAssociation: "explicit" });
      const charged = normalizeCommittedDocument(applyPatch(onAtom, { op: "updateObject", objectId: sign.id,
        changes: { x: 310 - sign.width / 2, y: 300 - sign.height / 2 } }));
      // Its letters reach x = 299.3 (H2O+), and a press on them is one on the oxygen: this one is clear of them.
      const clear = { x: 290, y: 300 };
      const result = await drag("tool.bond", charged, carbon, "page-kept", false, clear);
      expectJoined(result, "kept", 3, clear);
      const mark = (at: Result["start"]) => at.objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
      expect(mark(result.start).anchor).toMatchObject({ objectId: molecule!.id, atomId: molecule!.atoms[3]!.id });
      expect(mark(result.released).anchor).toEqual(mark(result.start).anchor);
      expect(mark(result.released).x).not.toBe(mark(result.start).x);
    });

    it("the atom's limits are those of a drag onto it from an atom", async () => {
      // A carbon with four bonds takes a fifth, with the valence warning; a typed group takes no double bond.
      const full = drawing("CC(C)(C)C", [oxygen, carbon, { x: 322, y: 278 }, { x: 322, y: 322 }, polar(carbon, 45, L)]);
      expectJoined(await drag("tool.bond", full, polar(press, 0, 0.6 * L), "page-full"), "full", 1);
      const group = withAtom(methanol(), 0, { element: "Ph", labelVisible: true });
      const refused = await drag("tool.doubleBond", group, polar(press, 0, 0.6 * L), "page-refused");
      expectNothing(refused, "refused");
      const beside = applyPatch(group, { op: "addObject", pageId: group.pages[0]!.id,
        object: { ...molecules(drawing("CC", [press, { x: 278, y: 300 }]))[0]!, id: "mol_other" } });
      const fromAtom = await run("tool.doubleBond", { ...beside, pages: [{ ...beside.pages[0]!, objects: [...beside.pages[0]!.objects].reverse() }] },
        { from: 0, to: carbon }, "atom-refused");
      expect(fromAtom.after).toEqual(fromAtom.before);
      expect(refused.statusText).toBe("Freeform bond not placed: Ph is not a plain element, so its bond order is left alone");
      expect(refused.statusText).toBe(fromAtom.statusText);
    });

    it("the page edge pushing the end onto an atom draws nothing and says so", async () => {
      const document = drawing("CO", [{ x: 1, y: 300 }, { x: 1, y: 322 }]);
      const result = await drag("tool.bond", document, { x: 10, y: 300 }, "page-edge", false, { x: 17, y: 300 });
      expectNothing(result, "edge");
      expect(result.statusText).toBe("Freeform bond not placed: the page edge leaves no room in that direction");
    });

    it("a drag that ends near no atom, or goes on past one, draws the bond it draws on an empty page", async () => {
      for (const altKey of [false, true]) for (const [name, path] of [
        ["beside", [polar(press, 30, 0.6 * L)]],
        ["past", [carbon, polar(press, 60, 2 * L)]],
        ["back", [carbon, polar(press, 60, 2 * L), carbon, polar(press, -90, 0.6 * L)]]
      ] as const) {
        const label = `${name} ${altKey}`;
        const alone = await drag("tool.wedgeBond", createPhase4Document("Empty page"), [...path], `miss-alone-${label}`, altKey);
        const missed = await drag("tool.wedgeBond", methanol(), [...path], `miss-${label}`, altKey);
        expect(missed.after[0], label).toEqual(missed.before[0]);
        expect(missed.after, label).toHaveLength(2);
        expect([missed.after[1]!.atoms, missed.after[1]!.bonds], label).toEqual([alone.after[0]!.atoms, alone.after[0]!.bonds]);
        expect(missed.shown.objects, label).toEqual(missed.released.objects);
        expect(missed.statusText, label).toBe(alone.statusText);
      }
    });

    it("Escape while the end is on the atom brings the page back", async () => {
      await mount("tool.bond", methanol(), "page-escape");
      const surface = container.querySelector(".page")!;
      const start = current();
      await pointer("pointerdown", press, surface);
      await pointer("pointermove", carbon, surface);
      expect(molecules(current())[0]!.atoms).toHaveLength(3);
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
      expect(current()).toEqual(start);
      await pointer("pointerup", carbon, surface);
      expect(current()).toEqual(start);
      expect(container.querySelector('[data-can-undo="true"]')).toBeNull();
    });

    it("works the joined molecule out once while the pointer stays on the atom", async () => {
      const place = vi.spyOn(workflow, "nativeSingleBondPlacementDrag");
      await drag("tool.bond", methanol(), [carbon, { x: 323, y: 301 }, { x: 321, y: 299 }], "page-once");
      const documents = place.mock.results.map(result => (result.value as workflow.NativeSingleBondPlacement).document);
      expect(documents).toHaveLength(4);
      expect(new Set(documents).size).toBe(1);
    });
  });

  describe("the chain tool", () => {
    it("a canceled drag takes its preview's note off the status line, off an atom and on empty page", async () => {
      // A second ethane, one atom of which lies where either zigzag of a chain along y = 300 has its third atom.
      const blocked = (end: number) => {
        const inserted = insertSmilesMolecule(drawing("CC", [{ x: end - 22, y: 300 }, { x: end, y: 300 }]),
          { x: 300, y: 300 }, oclAdapter.depictSmiles2D("CC"), "CC");
        const added = getSelectedMolecule(inserted)!;
        return normalizeCommittedDocument(applyPatch(inserted, { op: "updateObject", objectId: added.id, changes: {
          atoms: added.atoms.map((atom, index) => ({ ...atom, x: 238.1, y: 300 + index * 22 }))
        } }));
      };
      for (const from of ["atom", "page"] as const) {
        // The first ethane ends on the press where the chain grows from its atom, and well clear of it on empty page.
        await mount("tool.chain", blocked(from === "atom" ? 200 : 100), `chain-cancel-${from}`);
        const before = molecules(current());
        const target = container.querySelector<HTMLElement>(from === "atom" ? `[data-object-id="${before[0]!.id}"]` : ".page")!;
        const press = from === "atom" ? before[0]!.atoms[1]! : { x: 200, y: 300 };
        await pointer("pointerdown", press, target);
        await pointer("pointermove", { x: 290, y: 300 }, target);
        expect(status(), from).toBe("The chain stops before an atom it would lie on.");
        await pointer("pointercancel", { x: 290, y: 300 }, target);
        expect(molecules(current()), from).toEqual(before);
        expect(status(), from).toBe("");
      }
    });

    // The neighbor sits where a chain's first segment lands: 30 degrees to one side of a horizontal axis.
    const crowded = () => drawing("CC", [{ x: 300, y: 300 }, polar({ x: 300, y: 300 }, -30, 22)]);

    it("a click whose placement lies on the bond draws nothing, changes nothing and says so", async () => {
      const document = crowded();
      const { after, before, statusText, undoable } = await run("tool.chain", document, { from: 0, to: { x: 300, y: 300 } }, "chain-click");
      expect(statusText).toBe(nativeChainOverlapRefusal);
      expect(undoable).toBe(false);
      expect(after).toEqual(before);
    });

    it("a press that cannot click can still be dragged, and a drag aimed along the bond starts to its other side", async () => {
      const document = crowded();
      const away = await run("tool.chain", document, { from: 0, to: { x: 240, y: 300 } }, "chain-away");
      expect(away.undoable).toBe(true);
      expect(away.after[0]!.atoms.length).toBeGreaterThan(2);
      expect(away.after[0]!.bonds[0]!.order).toBe("single");
      const along = await run("tool.chain", document, { from: 0, to: { x: 360, y: 300 } }, "chain-along");
      expect(along.undoable).toBe(true);
      expect(along.after[0]!.atoms).toHaveLength(5);
      expect(along.after[0]!.atoms[2]!.y).toBeCloseTo(311, 6);
      expect(along.after[0]!.bonds[0]!.order).toBe("single");
      expect(along.shown!.atoms).toEqual(along.after[0]!.atoms.map(({ x, y }) => ({ x, y })));
    });

    it("a flexible chain that comes back on itself goes on from the atom it came back to, off an atom and on empty page", async () => {
      // The third new atom would lie on the first.
      const path = [{ x: 319, y: 300 }, { x: 338, y: 300 }, { x: 328, y: 283 }];
      const document = drawing("CC", [{ x: 300, y: 300 }, { x: 278, y: 300 }]);
      const { after, shown, statusText, undoable } = await run("tool.chainFlexible", document, { from: 0, to: path }, "flexible-back");
      expect(undoable).toBe(true);
      expect(statusText).toBe("Inserted flexible carbon chain");
      expect(after[0]!.atoms).toHaveLength(3);
      expect(after[0]!.atoms[2]!.y).toBeCloseTo(289, 0);
      expect(shown!.atoms).toEqual(after[0]!.atoms.map(({ x, y }) => ({ x, y })));

      await mount("tool.chainFlexible", createPhase4Document("Empty page"), "flexible-empty");
      const page = container.querySelector(".page")!;
      await pointer("pointerdown", { x: 300, y: 300 }, page);
      for (const point of path) await pointer("pointermove", point, page);
      const preview = shownResult().atoms;
      await pointer("pointerup", path.at(-1)!, page);
      expect(molecules(current())[0]!.atoms).toHaveLength(2);
      expect(preview).toEqual(molecules(current())[0]!.atoms.map(({ x, y }) => ({ x, y })));
      expect(molecules(current())[0]!.chemistry?.formula).toBe("C2H6");
    });

    it("a flexible chain that comes round in a loop is kept, off an atom and on empty page", async () => {
      // Three sides of a triangle, twelve bonds long, let go one bond short of the start.
      const start = { x: 300, y: 300 };
      const path = [{ x: 376, y: 300 }, { x: 338, y: 366 }, { x: 313, y: 322 }, { x: 304, y: 307 }];
      const chain = await run("tool.chainFlexible", drawing("CC", [start, polar(start, -120, 22)]), { from: 0, to: path }, "flexible-loop");
      expect(chain.undoable).toBe(true);
      expect(chain.after[0]!.atoms).toHaveLength(13);
      expect(chain.shown!.atoms).toEqual(chain.after[0]!.atoms.map(({ x, y }) => ({ x, y })));

      await mount("tool.chainFlexible", createPhase4Document("Empty page"), "flexible-loop-empty");
      const page = container.querySelector(".page")!;
      await pointer("pointerdown", start, page);
      for (const point of path) await pointer("pointermove", point, page);
      const preview = shownResult().atoms;
      await pointer("pointerup", path.at(-1)!, page);
      const atoms = molecules(current())[0]!.atoms.map(({ x, y }) => ({ x, y }));
      expect(atoms).toHaveLength(12);
      expect(preview).toEqual(atoms);
      expect(Math.hypot(atoms.at(-1)!.x - start.x, atoms.at(-1)!.y - start.y)).toBeCloseTo(22, 0);
    });

    const step = 22 * Math.cos(Math.PI / 6);
    const zigzag = () => drawing("CCCCC", Array.from({ length: 5 }, (_, index) => ({ x: 300 + index * step, y: 300 - (index % 2) * 11 })));
    const nearest = (atoms: readonly Point[], count: number) => Math.min(...atoms.slice(count).flatMap(added =>
      atoms.slice(0, count).map(old => Math.hypot(added.x - old.x, added.y - old.y)))) / 22;

    it("a chain dragged back over its own zigzag draws nothing, changes nothing and says so", async () => {
      // Out to the right first: the preview drew a chain there, and nothing of it is left.
      const to = [{ x: 440, y: 300 }, { x: 300, y: 300 }];
      const { before, after, statusText, undoable, shown } = await run("tool.chain", zigzag(), { from: 4, to }, "chain-back");
      expect(statusText).toBe(nativeChainOverlapRefusal);
      expect(undoable).toBe(false);
      expect(after).toEqual(before);
      expect(shown!.atoms).toEqual(before[0]!.atoms.map(({ x, y }) => ({ x, y })));
    });

    it("a chain from the middle of a zigzag is drawn clear of it to either side, and refused along it", async () => {
      const middle = { x: 300 + 2 * step, y: 300 };
      for (const [name, to] of [["up", { x: middle.x, y: 240 }], ["down", { x: middle.x, y: 360 }]] as const) {
        const { after, undoable, shown } = await run("tool.chain", zigzag(), { from: 2, to }, `chain-middle-${name}`);
        expect(undoable, name).toBe(true);
        expect(after[0]!.atoms, name).toHaveLength(8);
        expect(nearest(after[0]!.atoms, 5), name).toBeGreaterThan(0.2);
        expect(shown!.atoms, name).toEqual(after[0]!.atoms.map(({ x, y }) => ({ x, y })));
      }
      for (const [name, x] of [["left", middle.x - 60], ["right", middle.x + 60]] as const) {
        const { before, after, statusText, undoable } = await run("tool.chain", zigzag(), { from: 2, to: { x, y: 300 } }, `chain-middle-${name}`);
        expect(statusText, name).toBe(nativeChainOverlapRefusal);
        expect(undoable, name).toBe(false);
        expect(after, name).toEqual(before);
      }
    });
  });

  describe("the three bonds: hydrogen, dashed single and dative", () => {
    const L = 22;
    const origin = { x: 300, y: 300 };
    type Kind = "hydrogen bond" | "dashed single bond" | "dative arrow" | "old dashed dative bond";
    const between: Record<Kind, { ends: [string, string]; length: number; bond: Pick<MoleculeBond, "order" | "display"> }> = {
      "hydrogen bond": { ends: ["O", "N"], length: 1.4 * L, bond: { order: "hydrogen" } },
      "dashed single bond": { ends: ["O", "N"], length: L, bond: { order: "single", display: { bondStyle: "dashed-single" } } },
      "dative arrow": { ends: ["N", "Zn"], length: 1.2 * L, bond: { order: "single", display: { bondStyle: "dashed", dativeArrow: true } } },
      "old dashed dative bond": { ends: ["N", "Zn"], length: 1.2 * L, bond: { order: "single", display: { bondStyle: "dashed" } } }
    };

    /** Two atoms joined by `kind`, 7 degrees off the grid, each with a methyl on its far side. */
    function joined(kind: Kind, length = between[kind].length): ChemDraftDocument {
      const { ends, bond } = between[kind];
      const far = polar(origin, 7, length);
      const atoms = [
        { id: "a", element: ends[0], ...origin, formalCharge: 0 }, { id: "b", element: ends[1], ...far, formalCharge: 0 },
        { id: "c", element: "C", ...polar(origin, 127, L), formalCharge: 0 }, { id: "d", element: "C", ...polar(far, -53, L), formalCharge: 0 }
      ];
      const bonds: MoleculeBond[] = [
        { id: "ac", fromAtomId: "a", toAtomId: "c", order: "single" }, { id: "x", fromAtomId: "a", toAtomId: "b", ...bond },
        { id: "bd", fromAtomId: "b", toAtomId: "d", order: "single" }
      ];
      const molecule = refreshNativeSingleBondGraph({
        id: "m", type: "molecule", x: 250, y: 250, width: 120, height: 100, rotation: 0, style: {},
        structure: "", structureFormat: "smiles", atoms, bonds, superatoms: [], rGroups: []
      }, atoms, bonds);
      const empty = createPhase4Document("Three bonds");
      const pageId = empty.pages[0]!.id;
      return normalizeCommittedDocument(applyPatches(empty, [
        { op: "addObject", pageId, object: molecule }, { op: "setSelection", pageId, objectIds: ["m"] }
      ]));
    }

    // What a click gives on each: the bond (its order and style), the status, the undo label and the formula.
    // A hydrogen bond joins C2H9NO as separate molecules; a dative arrow and an old dashed one answer alike.
    type Outcome = [bond: string, status: string, undo: string, formula: string];
    const last = "last document change";
    const dashedSingleStatus = "Dashed single bond: counts as a real bond. For a metal use Dative Bond.";
    const refused = (noun: string): Outcome =>
      ["unchanged", `A hydrogen bond cannot be drawn as a ${noun}; make it a real bond first (key 1, 2 or 3)`, "", "C2H9NO"];
    const table: Record<string, { hydrogen: Outcome; dashedSingle: Outcome; dative: Outcome }> = {
      "tool.bond": {
        hydrogen: ["single", "Changed bond order", last, "C2H7NO"],
        // The Bond tool makes a dashed single bond plain, as it does an arrow or an old dashed dative bond.
        dashedSingle: ["single", "Made bond plain", "Made bond plain", "C2H7NO"],
        dative: ["single", "Made bond plain", "Made bond plain", "C2H7NZn"]
      },
      "tool.doubleBond": {
        hydrogen: ["double", "Set bond to double", last, "C2H6NO"],
        dashedSingle: ["double", "Set bond to double", last, "C2H6NO"],
        dative: ["double", "Set bond to double", last, "C2H6NZn"]
      },
      "tool.tripleBond": {
        hydrogen: ["triple", "Set bond to triple", last, "C2H6NO"],
        dashedSingle: ["triple", "Set bond to triple", last, "C2H6NO"],
        dative: ["triple", "Set bond to triple", last, "C2H6NZn"]
      },
      "tool.wedgeBond": {
        hydrogen: refused("solid wedge"),
        dashedSingle: ["single wedge", "Applied solid wedge bond style", "Make bond wedge", "C2H7NO"],
        dative: ["single wedge", "Applied solid wedge bond style", "Make bond wedge", "C2H7NZn"]
      },
      "tool.hashedBond": {
        hydrogen: refused("hashed wedge"),
        dashedSingle: ["single hashed", "Applied hashed wedge bond style", last, "C2H7NO"],
        dative: ["single hashed", "Applied hashed wedge bond style", last, "C2H7NZn"]
      },
      "tool.wavyBond": {
        hydrogen: refused("wavy bond"),
        dashedSingle: ["single wavy", "Applied wavy bond style", "Make bond wavy", "C2H7NO"],
        dative: ["single wavy", "Applied wavy bond style", "Make bond wavy", "C2H7NZn"]
      },
      "tool.boldBond": {
        hydrogen: refused("bold bond"),
        dashedSingle: ["single bold", "Applied bold bond style", last, "C2H7NO"],
        dative: ["single bold", "Applied bold bond style", last, "C2H7NZn"]
      },
      // The Dashed tool draws the dashed single bond: a real single bond, on a hydrogen bond, an arrow and an old dative bond too.
      "tool.dashedBond": {
        hydrogen: ["single dashed-single", dashedSingleStatus, last, "C2H7NO"],
        dashedSingle: ["unchanged", "dashed single bond already applied", "", "C2H7NO"],
        dative: ["single dashed-single", dashedSingleStatus, last, "C2H7NZn"]
      },
      "tool.doubleBond:dashed": {
        hydrogen: ["double dashed-second-line", "Set bond to a double bond with one line dashed", last, "C2H6NO"],
        dashedSingle: ["double dashed-second-line", "Set bond to a double bond with one line dashed", last, "C2H6NO"],
        dative: ["double dashed-second-line", "Set bond to a double bond with one line dashed", last, "C2H6NZn"]
      }
    };
    const middle = (molecule: MoleculeObject) => molecule.bonds.find(bond => bond.id === "x")!;
    const kinds = Object.keys(between) as Kind[];

    it.each(Object.keys(table).flatMap(tool => kinds.map(kind => [tool, kind] as const)))("%s dragged from either end is the click: %s", async (tool, kind) => {
      const document = joined(kind);
      const [start] = molecules(document);
      const clicked = await run(tool, document, { click: midpoint(start!) }, `${tool}-${kind}-click`);
      const [bond, statusText, undo, formula] = table[tool]![kind === "hydrogen bond" ? "hydrogen" : kind === "dashed single bond" ? "dashedSingle" : "dative"];
      const after = middle(clicked.after[0]!);
      if (bond === "unchanged") expect(clicked.after).toEqual(clicked.before);
      else expect([after.order, after.display?.bondStyle].filter(Boolean).join(" ")).toBe(bond);
      // A status that already ends in a period (the Dashed tool's) takes the note after a space alone.
      const joiner = statusText.endsWith(".") ? " " : ". ";
      const formulaNote = start!.chemistry!.formula === "C2H8NZn" && formula !== "C2H8NZn"
        ? `${joiner}The formula changed from C2H8NZn to ${formula} because a dative bond doesn't count toward valence.`
        // A hydrogen bond made real: only the three kind tools say so.
        : kind === "hydrogen bond" && tool === "tool.dashedBond"
          ? `${joiner}The formula changed from C2H9NO to ${formula} because a hydrogen bond is not a chemical bond.` : "";
      expect([clicked.statusText, clicked.undoable, clicked.after[0]!.chemistry?.formula]).toEqual([statusText + formulaNote, undo !== "", formula]);
      if (undo) expect(clicked.undoStatus).toBe(`Undid ${undo}`);

      for (const from of [0, 1]) for (const reach of [0.6, 1, 1.5]) {
        const source = start!.atoms[from]!, target = start!.atoms[1 - from]!;
        const to = { x: source.x + (target.x - source.x) * reach, y: source.y + (target.y - source.y) * reach };
        const name = `from ${source.element}, released at ${reach}`;
        const dragged = await run(tool, document, { from, to }, `${tool}-${kind}-${name}`);
        expect([dragged.statusText, dragged.undoable, dragged.undoStatus], name).toEqual([clicked.statusText, clicked.undoable, clicked.undoStatus]);
        expect(dragged.shown!.marksNewAtom, name).toBe(false);
        // The click's drawing, but a wedge or hash is narrow where the drag began.
        const wedged = after.display?.bondStyle === "wedge" || after.display?.bondStyle === "hashed";
        const turned = wedged && from === 1 ? { ...after, fromAtomId: "b", toAtomId: "a" } : after;
        expect(dragged.after, name).toEqual([{ ...clicked.after[0]!, bonds: clicked.after[0]!.bonds.map(candidate => candidate.id === "x" ? turned : candidate) }]);
        // An arrow keeps its direction, and its setting never outlives it.
        if (middle(dragged.after[0]!).display?.dativeArrow) expect(middle(dragged.after[0]!), name).toEqual(middle(start!));
      }
    });

    it("Option held along a hydrogen bond: edits it where the drag ends on the partner, draws where you aim otherwise", async () => {
      const document = joined("hydrogen bond", 1.6 * L);
      const held = (degrees: number, reach: number) => run("tool.bond", document,
        { from: 0, to: polar(origin, degrees, reach * L), altKey: true }, `held-${degrees}-${reach}`);
      const edited = await held(7, 1.6);
      expect(edited.after[0]!.atoms).toEqual(edited.before[0]!.atoms);
      expect(middle(edited.after[0]!).order).toBe("single");
      // The N's last letter (its H2, which this bond leaves where the label puts it, for the O has an H of its own to give and
      // the hydrogen bond is left out of the label's layout) is the N's: let go on it the drag edits the bond as it does on the N.
      const boxes = nativeAtomLabelPressBoxes(molecules(document)[0]!);
      const last = boxes.labels.find(label => label.atomId === "b")!.letters.at(-1)!;
      const letter = { x: last.x + last.width - 1, y: last.y + last.height - 1 };
      expect(atomLabelAtPoint(boxes, letter), "on the H").toMatchObject({ atomId: "b", drawn: true });
      const onH = await run("tool.bond", document, { from: 0, to: letter, altKey: true }, "held-on-H");
      expect(onH.after, "on the H").toEqual(edited.after);
      // The moved H itself, found in the label plans and not by the press boxes the release is judged by: let go on the middle of its
      // letter the drag edits the bond as on the N; let go on blank paper 12 px beside it, off every letter and the line, it draws.
      const ink = letterInk(molecules(document)[0]!);
      const hydrogen = ink.find(box => box.atomId === "b" && box.text === "H");
      expect(hydrogen, "the N draws an H").toBeDefined();
      const middleOfH = centerOf(hydrogen!), nitrogen = molecules(document)[0]!.atoms.find(atom => atom.id === "b")!;
      expect(atomLabelAtPoint(boxes, middleOfH), "on the moved H").toMatchObject({ atomId: "b", drawn: true });
      const onMovedH = await run("tool.bond", document, { from: 0, to: middleOfH, altKey: true }, "held-on-moved-H");
      expect(onMovedH.after, "on the moved H").toEqual(edited.after);
      const outward = Math.atan2(middleOfH.y - nitrogen.y, middleOfH.x - nitrogen.x) * 180 / Math.PI;
      for (const side of [-1, 1]) {
        const beside = polar(middleOfH, outward + side * 90, 12);
        expect(onInk(ink, beside, 1), `beside the H ${side}`).toBe(false);
        expect(atomLabelAtPoint(boxes, beside), `beside the H ${side}`).toBeUndefined();
        const blank = await run("tool.bond", document, { from: 0, to: beside, altKey: true }, `held-beside-H-${side}`);
        expect(blank.after[0]!.atoms, `beside the H ${side}`).toHaveLength(5);
        expect(middle(blank.after[0]!), `beside the H ${side}`).toEqual(middle(blank.before[0]!));
      }
      // As on a plain bond of this length, a free angle that stops short of the partner is drawn as aimed: 15 degrees
      // off the bond to the other side of it, where the N has no letters.
      for (const [degrees, reach] of [[-8, 1.6], [7, 1]] as const) {
        const { before, after, undoable } = await held(degrees, reach);
        expect(undoable, `${degrees}`).toBe(true);
        expect(after[0]!.atoms, `${degrees}`).toHaveLength(5);
        expect(middle(after[0]!), `${degrees}`).toEqual(middle(before[0]!));
        const aimed = polar(origin, degrees, reach * L), added = after[0]!.atoms.at(-1)!;
        expect(Math.hypot(added.x - aimed.x, added.y - aimed.y), `${degrees}`).toBeLessThan(1e-6);
      }
    });

    it("a stored text that read the hydrogen bond as a real one goes when a drag converts the bond, as when a click does", async () => {
      // 2-Aminoethenol with its O...N hydrogen bond, holding the ring text release 1.2.5 could store for it.
      const atoms = [["a", "O", 0, 0], ["b", "N", 34, 0], ["c", "C", 6, 21], ["d", "C", 28, 21]].map(([id, element, x, y]) =>
        ({ id: id as string, element: element as string, x: 300 + (x as number), y: 300 + (y as number), formalCharge: 0 }));
      const build = (order: MoleculeBond["order"]) => refreshNativeSingleBondGraph({
        id: "m", type: "molecule", x: 250, y: 250, width: 120, height: 100, rotation: 0, style: {},
        structure: "", structureFormat: "smiles", atoms, bonds: [], superatoms: [], rGroups: []
      }, atoms, [{ id: "ac", fromAtomId: "a", toAtomId: "c", order: "single" }, { id: "cd", fromAtomId: "c", toAtomId: "d", order: "double" },
        { id: "db", fromAtomId: "d", toAtomId: "b", order: "single" }, { id: "x", fromAtomId: "a", toAtomId: "b", order }]);
      const empty = createPhase4Document("Stored text");
      const pageId = empty.pages[0]!.id;
      const document = applyPatches(empty, [
        { op: "addObject", pageId, object: { ...build("hydrogen"), structure: "C1=CON1", chemistry: build("single").chemistry } },
        { op: "setSelection", pageId, objectIds: ["m"] }
      ]);
      expect(build("hydrogen").chemistry?.formula).toBe("C2H5NO");
      for (const [tool, order] of [["tool.bond", "single"], ["tool.doubleBond", "double"], ["tool.tripleBond", "triple"], ["tool.wedgeBond", undefined]] as const) {
        const clicked = await run(tool, document, { click: midpoint(molecules(document)[0]!) }, `text-${tool}-click`);
        expect(clicked.before[0]!.structure).toBe("C1=CON1");
        for (const from of [0, 1]) for (const reach of [0.6, 1]) {
          const source = atoms[from]!, target = atoms[1 - from]!;
          const dragged = await run(tool, document, { from, to: { x: source.x + (target.x - source.x) * reach, y: 300 } }, `text-${tool}-${from}-${reach}`);
          expect(dragged.after, `${tool} from ${from} at ${reach}`).toEqual(clicked.after);
          expect(dragged.statusText).toBe(clicked.statusText);
          const control = order ? build(order) : clicked.before[0]!;
          expect([dragged.after[0]!.structure, dragged.after[0]!.chemistry]).toEqual([control.structure, control.chemistry]);
        }
      }
    });

    it("a hydrogen bond longer than 1.4 bond lengths: every drag along it is the click, never a new carbon", async () => {
      const length = 2 * L, document = joined("hydrogen bond", length);
      const [start] = molecules(document);
      for (const tool of ["tool.bond", "tool.doubleBond"]) {
        const clicked = await run(tool, document, { click: midpoint(start!) }, `long-${tool}-click`);
        for (const from of [0, 1]) for (const reach of [0.3, 0.5, 0.7, 1, 1.3]) {
          const name = `long-${tool} from ${from} at ${reach}`;
          const dragged = await run(tool, document, { from, to: polar(start!.atoms[from]!, from ? 187 : 7, reach * length) }, name);
          expect([dragged.after, dragged.statusText, dragged.undoStatus], name).toEqual([clicked.after, clicked.statusText, clicked.undoStatus]);
          expect([dragged.shown!.marksNewAtom, dragged.shown!.marksTarget], name).toEqual([false, true]);
        }
      }
    });

    it("closing a ring early over a hydrogen bond between its ends: one real bond joins them, as a click on it makes", async () => {
      const ring = drawing("CCCCCC", Array.from({ length: 6 }, (_, index) => polar({ x: 300, y: 300 }, 7 + index * 60, L)));
      const [open] = molecules(ring), ends = [open!.atoms[0]!.id, open!.atoms[5]!.id];
      const document = applyPatch(ring, { op: "updateObject", objectId: open!.id, changes: refreshNativeSingleBondGraph(open!, open!.atoms,
        [...open!.bonds, { id: "x", fromAtomId: ends[1]!, toAtomId: ends[0]!, order: "hydrogen" }]) });
      expect(molecules(document)[0]!.chemistry?.formula).toBe("C6H14");
      for (const [tool, formula, structure] of [["tool.bond", "C6H12", "C1CCCCC1"], ["tool.doubleBond", "C6H10", "C=1CCCCC1"]] as const) {
        const clicked = await run(tool, document, { click: midpoint({ ...open!, atoms: [open!.atoms[0]!, open!.atoms[5]!] }) }, `ring-${tool}-click`);
        expect([clicked.after[0]!.chemistry?.formula, clicked.after[0]!.structure]).toEqual([formula, structure]);
        for (const from of [0, 5]) for (const reach of [0.4, 0.6, 0.8, 1, 1.25]) for (const altKey of [false, true]) {
          const name = `ring-${tool} from ${from} at ${reach}, option ${altKey}`;
          const source = open!.atoms[from]!, target = open!.atoms[5 - from]!;
          const dragged = await run(tool, document, { from, to: { x: source.x + (target.x - source.x) * reach, y: source.y + (target.y - source.y) * reach }, altKey }, name);
          expect(dragged.after, name).toEqual(clicked.after);
          expect(dragged.after[0]!.bonds.filter(bond => ends.includes(bond.fromAtomId) && ends.includes(bond.toAtomId)), name).toHaveLength(1);
          expect(dragged.shown!.marksTarget, name).toBe(true);
        }
      }
    });

    it.each([0, 11, 33])("closing a ring turned by %s degrees with a careless angle over a hydrogen bond between its ends is the click on that bond", async turn => {
      const ring = drawing("CCCCCC", Array.from({ length: 6 }, (_, index) => polar({ x: 300, y: 300 }, turn + index * 60, L)));
      const [open] = molecules(ring), ends = [open!.atoms[0]!, open!.atoms[5]!];
      const document = applyPatch(ring, { op: "updateObject", objectId: open!.id, changes: refreshNativeSingleBondGraph(open!, open!.atoms,
        [...open!.bonds, { id: "x", fromAtomId: ends[1]!.id, toAtomId: ends[0]!.id, order: "hydrogen" }]) });
      const clicked = await run("tool.bond", document, { click: midpoint({ ...open!, atoms: ends }) }, `careless-${turn}-click`);
      expect(clicked.after[0]!.chemistry?.formula).toBe("C6H12");
      for (const from of [0, 1]) for (const error of [6, -6, 9, -9, 11, -11]) {
        const source = ends[from]!, end = ends[1 - from]!, name = `careless-${turn} from ${from}, ${error} off`;
        const aim = Math.atan2(end.y - source.y, end.x - source.x) * 180 / Math.PI;
        const dragged = await run("tool.bond", document, { from: from * 5, to: polar(source, aim + error, 0.6 * L) }, name);
        expect([dragged.after, dragged.statusText, dragged.undoStatus], name).toEqual([clicked.after, clicked.statusText, clicked.undoStatus]);
        expect([dragged.shown!.marksNewAtom, dragged.shown!.marksTarget], name).toEqual([false, true]);
        expect(Math.hypot(dragged.shown!.bondEnd!.x - end.x, dragged.shown!.bondEnd!.y - end.y), name).toBeLessThan(1e-6);
      }
    });

    /** A bond as the page shows it: its kind, and what it runs from and to. */
    const shownBonds = (molecule: MoleculeObject) => molecule.bonds.map(({ order, display, fromAtomId, toAtomId }) => ({
      order, display, ends: [fromAtomId, toAtomId].map(id => molecule.atoms.find(atom => atom.id === id)!).map(({ element, x, y }) => ({ element, x, y }))
    }));
    // The kind of bond, the atom of `joined` a drag ends on, a free direction there, and the formula and stored text once
    // methanol is joined to that atom, then the formula once one carbon is. The atoms are O, N, CH3 on the O, CH3 on the N,
    // or N, Zn, CH3 on the N, CH3 on the Zn.
    const joins: Array<[kind: Kind, onto: number, away: number, joined: string, structure: string, grown: string]> = [
      ["hydrogen bond", 0, 247, "C3H11NO2", "OCOC.NC", "C3H11NO"],
      ["hydrogen bond", 1, 67, "C3H11NO2", "OC.OCNC", "C3H11NO"],
      ["hydrogen bond", 2, 187, "C3H11NO2", "OCCO.NC", "C3H11NO"],
      ["dashed single bond", 1, 67, "C3H9NO2", "OCN(C)OC", "C3H9NO"],
      ["dashed single bond", 2, 187, "C3H9NO2", "OCCONC", "C3H9NO"],
      ["dative arrow", 0, 247, "C3H10NOZn", "OCN(C)[Zn]C", "C3H10NZn"],
      ["dative arrow", 1, 67, "C3H11NOZn", "OC[Zn](C)NC", "C3H11NZn"],
      ["dative arrow", 2, 187, "C3H10NOZn", "OCCN[Zn]C", "C3H10NZn"]
    ];

    it.each(joins)("%s, atom %i: joining methanol there, either one dragged, keeps the bond and its direction", async (kind, onto, away, formula, structure) => {
      const document = joined(kind), [held] = molecules(document), at = held!.atoms[onto]!;
      const carbon = polar(at, away, L);
      const methanol: MoleculeObject = { ...molecules(drawing("CO", [carbon, polar(carbon, away, L)]))[0]!, id: "methanol" };
      const pair = (order: MoleculeObject[]): ChemDraftDocument => ({ ...document, pages: [{ ...document.pages[0]!, objects: order }] });
      for (const [from, page] of [[onto, pair([held!, methanol])], [0, pair([methanol, held!])]] as const) {
        const [first, second] = molecules(page), source = first!.atoms[from]!, target = first === held ? carbon : at;
        for (const reach of [0.6, 1]) {
          const name = `${kind}, ${first!.id} dragged at ${reach}`;
          const { after, shown, undoable } = await run("tool.bond", page, { from, to: polar(source, first === held ? away : away + 180, reach * L) }, name);
          expect(after, name).toHaveLength(1);
          expect(undoable, name).toBe(true);
          expect(Math.hypot(shown!.bondEnd!.x - target.x, shown!.bondEnd!.y - target.y), name).toBeLessThan(1e-6);
          const drawnBonds = shownBonds(after[0]!);
          expect(drawnBonds.slice(0, -1), name).toEqual([...shownBonds(first!), ...shownBonds(second!)]);
          expect(drawnBonds.at(-1), name).toMatchObject({ order: "single", ends: [{ x: source.x, y: source.y }, { x: target.x, y: target.y }] });
          expect(after[0]!.chemistry?.formula, name).toBe(formula);
          if (first === held) expect(after[0]!.structure, name).toBe(structure);
        }
      }
    });

    it.each(joins)("%s, atom %i: a bond begun on empty page and let go there adds one carbon and keeps the bond", async (kind, onto, away, _joined, _structure, formula) => {
      const document = joined(kind), [held] = molecules(document), at = held!.atoms[onto]!;
      // The N's NH2 stands with its H below it and its 2 at 67 degrees, which is no empty page: that press starts at 35.
      const toward = kind === "hydrogen bond" && onto === 1 ? 35 : away, press = polar(at, toward, L);
      for (const reach of [0.6, 1]) {
        await mount("tool.bond", document, `page-${kind}-${onto}-${reach}`);
        const surface = container.querySelector(".page")!;
        await pointer("pointerdown", press, surface);
        await pointer("pointermove", polar(press, toward + 180, reach * L), surface);
        const shown = molecules(current());
        await pointer("pointerup", polar(press, toward + 180, reach * L), surface);
        const after = molecules(current());
        expect(after).toHaveLength(1);
        expect(shown).toEqual(after);
        expect(after[0]!.atoms).toHaveLength(5);
        expect(after[0]!.bonds.slice(0, -1)).toEqual(held!.bonds);
        expect(shownBonds(after[0]!).at(-1)).toMatchObject({ order: "single", ends: [{ element: "C", ...press }, { x: at.x, y: at.y }] });
        expect(after[0]!.chemistry?.formula).toBe(formula);
        await command("edit.undo");
        expect(molecules(current())).toEqual([held]);
      }
    });

    describe("the chain tool", () => {
      /** An O with its N partner where a chain to the right puts its first atom, and a methyl on the other side if `crowded`. */
      const beside = (crowded: boolean) => {
        const document = joined("hydrogen bond");
        const at: Record<string, Point> = { b: polar(origin, -30, 1.4 * L), c: polar(origin, crowded ? 30 : 150, L), d: polar(polar(origin, -30, 1.4 * L), -90, L) };
        return normalizeCommittedDocument(applyPatch(document, {
          op: "updateObject", objectId: "m",
          changes: { atoms: molecules(document)[0]!.atoms.map(atom => ({ ...atom, ...at[atom.id] })) }
        }));
      };

      it("starts to the other side of a hydrogen bond it would lie on", async () => {
        const { before, after, shown } = await run("tool.chain", beside(false), { from: 0, to: { x: 360, y: 300 } }, "chain-hydrogen-side");
        expect(after[0]!.atoms).toHaveLength(7);
        expect(after[0]!.atoms[4]).toMatchObject({ x: expect.closeTo(polar(origin, 30, L).x, 6), y: expect.closeTo(311, 6) });
        expect(middle(after[0]!)).toEqual(middle(before[0]!));
        expect(shown!.atoms).toEqual(after[0]!.atoms.map(({ x, y }) => ({ x, y })));
      });

      it("is refused, with its sentence, where the other side is taken too", async () => {
        const { before, after, statusText, undoable } = await run("tool.chain", beside(true), { from: 0, to: { x: 360, y: 300 } }, "chain-hydrogen-refused");
        expect(statusText).toBe(nativeChainOverlapRefusal);
        expect(undoable).toBe(false);
        expect(after).toEqual(before);
      });
    });
  });

  describe("two bonds of one atom on one line", () => {
    const L = 22, unit = L / 1.5;
    const origin = { x: 300, y: 300 };
    type Bond = [id: string, from: string, to: string, order: MoleculeBond["order"]];
    const toCarbon: Bond = ["nc", "n", "c", "single"], hydride: Bond = ["nh", "n", "h", "single"];
    /** C-N-H...O-C with the N, H and O on a line turned by `tilt`; `apart` turns the O and its methyl off that line. */
    function drawn(bonds: Bond[], tilt: number, apart = 0): ChemDraftDocument {
      const at = (x: number, y: number, turn = tilt) => polar(origin, turn + Math.atan2(y, x) * 180 / Math.PI, Math.hypot(x, y) * unit);
      const atoms = [["n", "N", at(0, 0)], ["o", "O", at(3, 0, tilt + apart)], ["c", "C", at(-0.75, 1.299)], ["d", "C", at(3.75, -1.299, tilt + apart)], ["h", "H", at(1, 0)]]
        .map(([id, element, point]) => ({ id: id as string, element: element as string, ...(point as Point), formalCharge: 0 }));
      const graph: MoleculeBond[] = [...bonds, ["od", "o", "d", "single"] as Bond]
        .map(([id, fromAtomId, toAtomId, order]) => ({ id, fromAtomId, toAtomId, order }));
      const molecule = refreshNativeSingleBondGraph({
        id: "m", type: "molecule", x: 250, y: 250, width: 120, height: 100, rotation: 0, style: {},
        structure: "", structureFormat: "smiles", atoms, bonds: graph, superatoms: [], rGroups: []
      }, atoms, graph);
      const empty = createPhase4Document("One line");
      const pageId = empty.pages[0]!.id;
      return normalizeCommittedDocument(applyPatches(empty, [
        { op: "addObject", pageId, object: molecule }, { op: "setSelection", pageId, objectIds: ["m"] }
      ]));
    }
    const orders = ([a, b, c]: Bond[]) => [[a!, b!, c!], [a!, c!, b!], [b!, a!, c!], [b!, c!, a!], [c!, a!, b!], [c!, b!, a!]];
    const named = (bonds: Bond[]) => bonds.map(([id]) => id).join(" ");
    /** The point `share` of the way from the N to the O. */
    const along = (tilt: number, share: number) => polar(origin, tilt, share * 3 * unit);
    type Result = Awaited<ReturnType<typeof run>>;
    const outcome = ({ after, statusText, undoStatus, undoable }: Result) => ({
      bonds: after[0]!.bonds, structure: after[0]!.structure, formula: after[0]!.chemistry?.formula, statusText, undoStatus, undoable
    });
    /**
     * What a click on the bond `id` gives. Both bonds lie under a click on the N-H, so there the O is turned out
     * of the way. The N-H is so short that only a click beside its middle misses both atoms, and it must miss the
     * letters of the "NH" label too: a drawn letter outside the 3 px round a bond's middle is its atom's, so a
     * click 3.6 px beside the middle is on the H. The click is 6.5 px beside it, clear of the letters. In the chain
     * case the hydrogen bond from the H to the O runs out to that side when the O is turned there, so the O is
     * turned the other way, and only there: turning it that way in the other cases would change which side the
     * second line of a double bond is on.
     */
    const clickOn = (tool: string, bonds: Bond[], tilt: number, id: string, key: string) => id === "nh"
      ? run(tool, drawn(bonds, tilt, bonds.some(([id]) => id === "ho") ? -90 : 90), { click: polar(along(tilt, 1 / 6), tilt + 90, 6.5) }, `${key}-click-nh`)
      : run(tool, drawn(bonds, tilt), { click: along(tilt, 0.65) }, `${key}-click-${id}`);
    const expectClick = (dragged: Result, clicked: Result, id: string, source: string, name: string) => {
      const want = outcome(clicked);
      // A wedge is narrow where the drag began.
      const bonds = want.bonds.map(bond => bond.id === id && bond.display?.bondStyle === "wedge" && bond.fromAtomId !== source
        ? { ...bond, fromAtomId: source, toAtomId: bond.fromAtomId } : bond);
      expect(outcome(dragged), name).toEqual({ ...want, bonds });
      expect(dragged.after[0]!.atoms, name).toEqual(dragged.before[0]!.atoms);
      expect(dragged.shown!.marksNewAtom, name).toBe(false);
    };
    const tools = ["tool.bond", "tool.doubleBond", "tool.wedgeBond"];
    const cases = tools.flatMap(tool => [0, 17].map(tilt => [tool, tilt] as const));

    describe.each([["hydrogen"], ["single"]] as const)("N-H and a %s bond from the N to the O", order => {
      const toOxygen: Bond = ["no", "n", "o", order];

      it.each(cases.flatMap(([tool, tilt]) => orders([toCarbon, hydride, toOxygen]).map(bonds => [tool, tilt, bonds] as const)))("%s at %s degrees: the bond under the pointer is edited, bond order %j", async (tool, tilt, bonds) => {
          const key = `${tool}-${order}-${tilt}-${named(bonds)}`;
          const clicked = { nh: await clickOn(tool, bonds, tilt, "nh", key), no: await clickOn(tool, bonds, tilt, "no", key) };
          expect(clicked.nh.undoable).toBe(true);
          expect(clicked.no.undoable).toBe(tool !== "tool.wedgeBond" || order === "single");
          for (const [share, id] of [[0.17, "nh"], [1 / 3, "nh"], [0.6, "no"], [0.93, "no"], [1, "no"], [1.5, "no"]] as const) {
            const dragged = await run(tool, drawn(bonds, tilt), { from: 0, to: along(tilt, share) }, `${key}-${share}`);
            expectClick(dragged, clicked[id], id, "n", `${key} at ${share}`);
          }
      }, 60_000);

      it.each(cases.flatMap(([tool, tilt]) => orders([toCarbon, hydride, toOxygen]).map(bonds => [tool, tilt, bonds] as const)))("%s at %s degrees, bond order %j, Option held: the bond whose atom the drag ends on, or a new atom as beside one bond", async (tool, tilt, bonds) => {
          const key = `${tool}-${order}-${tilt}-${named(bonds)}-option`;
          const clicked = { nh: await clickOn(tool, bonds, tilt, "nh", key), no: await clickOn(tool, bonds, tilt, "no", key) };
          for (const [share, id] of [[1 / 3, "nh"], [0.93, "no"], [1, "no"]] as const) {
            const dragged = await run(tool, drawn(bonds, tilt), { from: 0, to: along(tilt, share), altKey: true }, `${key}-${share}`);
            expectClick(dragged, clicked[id], id, "n", `${key} at ${share}`);
          }
          for (const share of [0.17, 0.6, 1.5]) {
            const { before, after } = await run(tool, drawn(bonds, tilt), { from: 0, to: along(tilt, share), altKey: true }, `${key}-${share}`);
            expect(after[0]!.atoms, `${key} at ${share}`).toHaveLength(6);
            expect(after[0]!.bonds.slice(0, 4), `${key} at ${share}`).toEqual(before[0]!.bonds);
          }
      }, 60_000);
    });

    it.each(cases)("%s at %s degrees: N-H and a hydrogen bond from the N to the O, dragged from the O: to the H near it, elsewhere that bond", async (tool, tilt) => {
      for (const order of ["hydrogen", "single"] as const) {
        const bonds: Bond[] = [toCarbon, hydride, ["no", "n", "o", order]];
        const key = `${tool}-${order}-${tilt}-from-o`;
        const clicked = await clickOn(tool, bonds, tilt, "no", key);
        for (const share of [0.85, 0.7, 0.55, 0.1, 0, -0.2]) {
          const dragged = await run(tool, drawn(bonds, tilt), { from: 1, to: along(tilt, share) }, `${key}-${share}`);
          expectClick(dragged, clicked, "no", "o", `${key} at ${share}`);
          expect(dragged.shown!.bondEnd, `${key} at ${share}`).toEqual({ x: origin.x, y: origin.y });
        }
        // The H is not bonded to the O, so where the pointer is on it the drag draws a bond there, and shows that.
        for (const share of [0.45, 1 / 3, 0.2]) {
          const { before, after, shown, undoable } = await run(tool, drawn(bonds, tilt), { from: 1, to: along(tilt, share) }, `${key}-${share}`);
          const h = before[0]!.atoms[4]!;
          expect(Math.hypot(shown!.bondEnd!.x - h.x, shown!.bondEnd!.y - h.y), `${key} at ${share}`).toBeLessThan(1e-6);
          expect(shown!.marksTarget, `${key} at ${share}`).toBe(true);
          expect(after[0]!.atoms, `${key} at ${share}`).toEqual(before[0]!.atoms);
          expect(after[0]!.bonds.slice(0, 4), `${key} at ${share}`).toEqual(before[0]!.bonds);
          expect(after[0]!.bonds[4], `${key} at ${share}`).toMatchObject({ fromAtomId: "o", toAtomId: "h", order: tool === "tool.doubleBond" ? "double" : "single" });
          expect(undoable, `${key} at ${share}`).toBe(true);
        }
      }
    }, 60_000);

    it.each(cases.flatMap(([tool, tilt]) => orders([toCarbon, hydride, ["ho", "h", "o", "hydrogen"]]).flatMap(bonds => [0, 1, 2, 3].map(drag => [tool, tilt, bonds, drag] as const))))("%s at %s degrees, bond order %j, drag case %i: N-H and a hydrogen bond from that H to the O", async (tool, tilt, bonds, drag) => {
      const drags = [
        [0, "n", "nh", [0.17, 1 / 3]], [4, "h", "nh", [0.17, 0.02, -0.2]],
        [4, "h", "ho", [0.5, 0.65, 0.93, 1, 1.5]], [1, "o", "ho", [0.8, 0.65, 0.5, 0.35]]
      ] as const;
      {
        const key = `${tool}-chain-${tilt}-${named(bonds)}`;
        const clicked = { nh: await clickOn(tool, bonds, tilt, "nh", key), ho: await clickOn(tool, bonds, tilt, "ho", key) };
        for (const [from, source, id, shares] of [drags[drag]!]) for (const share of shares) {
          const name = `${key} from ${source} at ${share}`;
          expectClick(await run(tool, drawn(bonds, tilt), { from, to: along(tilt, share) }, name), clicked[id], id, source, name);
        }
      }
    }, 60_000);
  });
});

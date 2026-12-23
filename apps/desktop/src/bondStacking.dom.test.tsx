// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as oclAdapter from "@chemdraft/ocl-adapter";
import { applyPatch, type ChemDraftDocument, type ElectronMarkObject, type MoleculeObject, type Point } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import * as cleanUpStereoGuard from "./cleanUpStereoGuard";
import * as workflow from "./documentWorkflow";
import { deferred } from "./testSupport/deferred";
import {
  applyNativeBondDisplayStyleTarget,
  createPhase4Document,
  getSelectedMolecule,
  insertSmilesMolecule,
  nativeChainOverlapRefusal,
  normalizeCommittedDocument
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

  async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point, target: Element, altKey = false) {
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
      // The sign stands to the left of the oxygen, where the new bond goes, so it moves clear of it.
      const charged = normalizeCommittedDocument(workflow.applyChargeToolAtPoint(styled, { kind: "charge", charge: 1 }, { x: 310, y: 300 }));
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
});

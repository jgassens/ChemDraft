// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as oclAdapter from "@chemdraft/ocl-adapter";
import { applyPatch, applyPatches, type ChemDraftDocument, type MoleculeBond, type MoleculeObject, type Point } from "@chemdraft/chem-core";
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

  /** What the canvas shows before the release: the atoms, and whether a bond drag marks a new atom. */
  function shownResult() {
    return {
      atoms: molecules(current())[0]!.atoms.map(({ x, y }) => ({ x, y })),
      marksNewAtom: container.querySelector(".native-freeform-endpoint") !== null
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
    const load = vi.fn(() => engine.promise);
    vi.resetModules();
    vi.doMock("@chemdraft/ocl-adapter", load);
    try {
      const { MainWindow: FreshWindow } = await import("./MainWindow");
      const document = ethane();
      await mount("tool.wavyBond", document, "held-engine", FreshWindow);
      const before = molecules(current());
      const wrapper = container.querySelector<HTMLElement>(`[data-object-id="${before[0]!.id}"]`)!;
      const [source, target] = before[0]!.atoms;
      await pointer("pointerdown", source!, wrapper);
      await pointer("pointermove", target!, wrapper);
      await pointer("pointerup", target!, wrapper);
      expect(load).toHaveBeenCalled();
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
    const refused = (noun: string): Outcome =>
      ["unchanged", `A hydrogen bond cannot be drawn as a ${noun}; make it a real bond first (key 1, 2 or 3)`, "", "C2H9NO"];
    const table: Record<string, { hydrogen: Outcome; dashedSingle: Outcome; dative: Outcome }> = {
      "tool.bond": {
        hydrogen: ["single", "Changed bond order", last, "C2H7NO"],
        dashedSingle: ["double", "Changed bond order", last, "C2H6NO"],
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
      "tool.dashedBond": {
        hydrogen: refused("dashed bond"),
        dashedSingle: ["single dashed", "Set bond to dashed (dative): no covalent valence on either atom", last, "C2H9NO"],
        dative: ["unchanged", "dashed bond already applied", "", "C2H8NZn"]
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
      const formulaNote = start!.chemistry!.formula === "C2H8NZn" && formula !== "C2H8NZn"
        ? `. The formula changed from C2H8NZn to ${formula} because a dashed bond doesn't count toward valence.` : "";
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
      // As on a plain bond of this length, a free angle that stops short of the partner is drawn as aimed.
      for (const [degrees, reach] of [[22, 1.6], [7, 1]] as const) {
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
     * of the way. The N-H is so short that only a click beside its middle misses both atoms.
     */
    const clickOn = (tool: string, bonds: Bond[], tilt: number, id: string, key: string) => id === "nh"
      ? run(tool, drawn(bonds, tilt, 90), { click: polar(along(tilt, 1 / 6), tilt - 90, 3.6) }, `${key}-click-nh`)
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

      it.each(cases)("%s at %s degrees: the bond under the pointer is edited, in any order in the file", async (tool, tilt) => {
        for (const bonds of orders([toCarbon, hydride, toOxygen])) {
          const key = `${tool}-${order}-${tilt}-${named(bonds)}`;
          const clicked = { nh: await clickOn(tool, bonds, tilt, "nh", key), no: await clickOn(tool, bonds, tilt, "no", key) };
          expect(clicked.nh.undoable).toBe(true);
          expect(clicked.no.undoable).toBe(tool !== "tool.wedgeBond" || order === "single");
          for (const [share, id] of [[0.17, "nh"], [1 / 3, "nh"], [0.6, "no"], [0.93, "no"], [1, "no"], [1.5, "no"]] as const) {
            const dragged = await run(tool, drawn(bonds, tilt), { from: 0, to: along(tilt, share) }, `${key}-${share}`);
            expectClick(dragged, clicked[id], id, "n", `${key} at ${share}`);
          }
        }
      }, 60_000);

      it.each(cases)("%s at %s degrees, Option held: the bond whose atom the drag ends on, or a new atom as beside one bond", async (tool, tilt) => {
        for (const bonds of orders([toCarbon, hydride, toOxygen])) {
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
        }
      }, 60_000);
    });

    it.each(cases)("%s at %s degrees: N-H and a hydrogen bond from that H to the O, dragged from each atom", async (tool, tilt) => {
      const drags = [
        [0, "n", "nh", [0.17, 1 / 3]], [4, "h", "nh", [0.17, 0.02, -0.2]],
        [4, "h", "ho", [0.5, 0.65, 0.93, 1, 1.5]], [1, "o", "ho", [0.8, 0.65, 0.5, 0.35]]
      ] as const;
      for (const bonds of orders([toCarbon, hydride, ["ho", "h", "o", "hydrogen"]])) {
        const key = `${tool}-chain-${tilt}-${named(bonds)}`;
        const clicked = { nh: await clickOn(tool, bonds, tilt, "nh", key), ho: await clickOn(tool, bonds, tilt, "ho", key) };
        for (const [from, source, id, shares] of drags) for (const share of shares) {
          const name = `${key} from ${source} at ${share}`;
          expectClick(await run(tool, drawn(bonds, tilt), { from, to: along(tilt, share) }, name), clicked[id], id, source, name);
        }
      }
    }, 60_000);
  });
});

// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as oclAdapter from "@chemdraft/ocl-adapter";
import { applyPatch, type ChemDraftDocument, type MoleculeObject, type Point } from "@chemdraft/chem-core";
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

  async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point, target: Element) {
    await act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: point.x, clientY: point.y
      });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPointer: { value: true }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
  }

  type Gesture = { click: Point } | { from: number; to: Point };

  /** One gesture on a fresh mount, then the app's own undo and redo. */
  async function run(tool: string, initialDocument: ChemDraftDocument, gesture: Gesture, key: string) {
    await mount(tool, initialDocument, key);
    const before = molecules(current());
    const wrapper = container.querySelector<HTMLElement>(`[data-object-id="${before[0]!.id}"]`)!;
    if ("click" in gesture) {
      await pointer("pointerdown", gesture.click, wrapper);
      await pointer("pointerup", gesture.click, wrapper);
    } else {
      const source = before[0]!.atoms[gesture.from]!;
      await pointer("pointerdown", source, wrapper);
      await pointer("pointermove", gesture.to, wrapper);
      await pointer("pointerup", gesture.to, wrapper);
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
    return { before, after, statusText, undoStatus, undoable };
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

    it("a press that cannot click can still be dragged, and the drag aimed along the bond is refused the same way", async () => {
      const document = crowded();
      const away = await run("tool.chain", document, { from: 0, to: { x: 240, y: 300 } }, "chain-away");
      expect(away.undoable).toBe(true);
      expect(away.after[0]!.atoms.length).toBeGreaterThan(2);
      expect(away.after[0]!.bonds[0]!.order).toBe("single");
      const along = await run("tool.chain", document, { from: 0, to: { x: 360, y: 300 } }, "chain-along");
      expect(along.statusText).toBe(nativeChainOverlapRefusal);
      expect(along.undoable).toBe(false);
      expect(along.after).toEqual(along.before);
    });
  });
});

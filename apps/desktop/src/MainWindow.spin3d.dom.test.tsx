// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { applyPatch, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { ensureRdkit, rdkitConformerGenerator, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "./MainWindow";
import { writeClipboardText } from "./clipboard";
import { analysisFacingStructure, assertSpin3dDocumentIdentity, attachSpin3dModelFromConformer, createPhase4Document, getSelectedMolecule,
  insertNativeMolfileMolecule, normalizeCommittedDocument } from "./documentWorkflow";
import { spin3dViewClosedByEditStatus } from "./spin3dStatus";
import { serializeSpin3dMolfile, Spin3dStereoReference } from "./interaction/spin3dStereo";
import { quatFromAxisAngle, quatToViewMatrix } from "./interaction/rotation3d";
import { medianBondLength3d, orientedOverlayScale, projectSpin } from "./interaction/spinOverlay";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "./window-manager";

// Records every close message the edit-close hook sets (it is batched with the action's own status).
vi.mock("./spin3dStatus", async original => {
  const actual = await original<typeof import("./spin3dStatus")>();
  return { ...actual, spin3dViewClosedByEditStatus: vi.fn(actual.spin3dViewClosedByEditStatus) };
});
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./clipboard", async original => ({ ...await original<typeof import("./clipboard")>(), writeClipboardText: vi.fn() }));
vi.mock("@tauri-apps/api/core", async original => ({ ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn() }));

type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const cis = String.raw`C/C=C\C`;
const seed = Float64Array.of(-0.7, 1, 0, 0, 0, 0, 1.33, 0, 0, 2, 1, 0);
const orientation = quatFromAxisAngle([1, 0, 0], 0);

beforeAll(async () => {
  // Copy As uses the identifiers entry point. The Spin loader uses the bare
  // package, which can resolve separately when testing with shared links.
  installDomRdkitLoader();
  installDomRdkitLoader(setRdkitModuleLoader);
  await ensureRdkit();
});
afterAll(() => resetRdkitForTesting());

function modeledDrawing() {
  const document = insertNativeMolfileMolecule(createPhase4Document(), { x: 300, y: 300 },
    depictSmiles2D(cis, { openUnspecifiedDoubleBonds: true }).molfile, "molfile-v2000");
  const molecule = getSelectedMolecule(document)!;
  return attachSpin3dModelFromConformer(document, molecule.id, { coords3d: seed, orientation });
}

function pointer(target: Element, type: string, x: number, y: number, buttons = type === "pointerup" ? 0 : 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
    buttons, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: "mouse" } });
  target.dispatchEvent(event);
}

function pointerAs(pointerId: number, target: Element, type: string, x: number, y: number, buttons = type === "pointerup" ? 0 : 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
    buttons, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: "mouse" } });
  target.dispatchEvent(event);
}

function rectFor(document: ChemDraftDocument): DOMRect {
  const { width, height } = document.pages[0];
  return { x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) };
}

/** A point inside the selection's rotate margin and outside every atom's grab area (page units). */
function emptySpot(document: ChemDraftDocument): { x: number; y: number } {
  const molecule = getSelectedMolecule(document)!;
  const ids = molecule.atoms.map(atom => atom.id);
  const pairs: [number, number][] = molecule.bonds.map(bond => [ids.indexOf(bond.fromAtomId), ids.indexOf(bond.toAtomId)]);
  const placement = {
    centerX: molecule.atoms.reduce((sum, a) => sum + a.x, 0) / ids.length,
    centerY: molecule.atoms.reduce((sum, a) => sum + a.y, 0) / ids.length,
    scale: orientedOverlayScale(molecule.atoms, seed, pairs, quatToViewMatrix(orientation))
  };
  const atoms = projectSpin(seed, pairs, orientation, placement).atoms;
  const grabRadius = Math.max(14, 0.5 * placement.scale * medianBondLength3d(seed, pairs));
  const clearance = (point: { x: number; y: number }) =>
    Math.min(...atoms.map(atom => Math.hypot(atom.sx - point.x, atom.sy - point.y)));
  const candidates = [0, 0.25, 0.5, 0.75, 1].flatMap(fx => [0, 0.25, 0.5, 0.75, 1].map(fy => ({
    x: molecule.x - 12 + fx * (molecule.width + 24),
    y: molecule.y - 12 + fy * (molecule.height + 24)
  })));
  const spot = candidates.reduce((best, point) => clearance(point) > clearance(best) ? point : best);
  expect(clearance(spot)).toBeGreaterThan(grabRadius);
  return spot;
}

describe("Spin 3D on the canvas", () => {
  let container: HTMLDivElement;
  let root: Root;
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };
  let actEnvironment: { had: boolean; value?: boolean };
  beforeEach(() => {
    vi.mocked(spin3dViewClosedByEditStatus).mockClear();
    actEnvironment = { had: "IS_REACT_ACT_ENVIRONMENT" in globalThis, value: (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT };
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    vi.mocked(invoke).mockReset();
    vi.mocked(writeClipboardText).mockReset().mockResolvedValue(true);
    window.history.replaceState(null, "", "/?agentBridge=1");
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
    if (actEnvironment.had) (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = actEnvironment.value;
    else delete (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  });

  const page = () => container.querySelector<HTMLElement>(".page")!;
  const status = () => container.querySelector("[data-status-message]")?.textContent;
  const closeStatuses = () => vi.mocked(spin3dViewClosedByEditStatus).mock.results.map(result => result.value as string);
  const overlay = () => container.querySelector<SVGSVGElement>("[data-spin3d-overlay]");
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));

  async function mount(document: ChemDraftDocument, shortcutPlatform?: "macos" | "windows") {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: document, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform
    })));
    page().getBoundingClientRect = () => rectFor(document);
  }

  async function grabRotate() {
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true })));
    const handle = container.querySelector("[data-selection-tilt3d-handle]")!;
    expect(handle).toBeTruthy();
    await act(async () => pointer(handle, "pointerdown", 500, 400));
  }

  // Owner decision 2 (F-undo-write-mid-drag): Copy As during the held tilt is refused, so no preview reaches
  // the clipboard; after the near-edge-on tilt is released, Copy As copies the verified Z-2-butene MOL.
  it("copies the verified Z-2-butene MOL once a near-edge-on X/Y tilt is released, and refuses Copy As while it is held", async () => {
    await mount(modeledDrawing());
    const before = snapshot();
    const paint = () => container.querySelector(".native-molecule-overlay-visual")?.innerHTML;
    const originalPaint = paint();
    await grabRotate();
    await act(async () => pointer(page(), "pointermove", 500, 400 - 89.8));
    expect(paint()).not.toBe(originalPaint);
    expect(snapshot()).toEqual(before);
    await act(async () => { await command("clipboard.copyAs.molV2000"); });
    expect(status()).toBe("Finish or cancel the current drag first");
    expect(writeClipboardText).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(before);
    await act(async () => pointer(page(), "pointerup", 500, 400 - 89.8));
    expect(status()).toContain("3D rotate applied");
    await act(async () => {
      await command("clipboard.copyAs.molV2000");
      await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledOnce());
    });
    expect(status()).toContain("Copied MOL V2000 text");
    const copied = (await ensureRdkit()).get_mol(vi.mocked(writeClipboardText).mock.calls[0][0])!;
    try { expect(copied.get_smiles!()).toBe(cis); }
    finally { copied.delete(); }
  });

  it("retains the bond-specific refusal after the X/Y rotation pointer goes up", async () => {
    await mount(modeledDrawing());
    const before = snapshot();
    await grabRotate();
    await act(async () => pointer(page(), "pointermove", 500, 310));
    await act(async () => pointer(page(), "pointerup", 500, 310));
    expect(status()).toContain("the C2=C3 double bond would lose its Z geometry");
    expect(snapshot()).toEqual(before);
  });

  it("keeps the expanded Copy As stereo for a wedged CMe bonded to F, Cl and Br", async () => {
    const original = insertNativeMolfileMolecule(createPhase4Document(), { x: 300, y: 300 },
      depictSmiles2D("C[C@@](F)(Cl)Br").molfile, "molfile-v2000");
    const full = getSelectedMolecule(original)!;
    const [methyl, center] = full.atoms.filter(atom => atom.element === "C");
    const fluorine = full.atoms.find(atom => atom.element === "F")!;
    const compact: MoleculeObject = {
      ...full,
      atoms: full.atoms.filter(atom => atom.id !== methyl.id).map(atom =>
        atom.id === center.id ? { ...atom, element: "CMe", labelLiteral: true } : atom),
      bonds: full.bonds.filter(bond => bond.fromAtomId !== methyl.id && bond.toAtomId !== methyl.id).map(bond => {
        const { bondStyle: _removed, ...display } = bond.display ?? {};
        if (bond.fromAtomId !== fluorine.id && bond.toAtomId !== fluorine.id) return { ...bond, display };
        return { ...bond, fromAtomId: center.id, toAtomId: fluorine.id, display: { ...display, bondStyle: "wedge" } };
      })
    };
    const expandedStereo = () => {
      const mol = rdkit.get_mol(analysisFacingStructure(compact).structure)!;
      try { return mol.get_smiles!(); }
      finally { mol.delete(); }
    };
    const rdkit = await ensureRdkit();
    if (expandedStereo() !== "C[C@@](F)(Cl)Br") {
      compact.bonds.find(bond => bond.fromAtomId === center.id && bond.toAtomId === fluorine.id)!.display!.bondStyle = "hashed";
    }
    compact.structure = serializeSpin3dMolfile(compact);
    const source = normalizeCommittedDocument(applyPatch(original, { op: "updateObject", objectId: full.id, changes: compact }));
    const molecule = getSelectedMolecule(source)!;
    const coords3d = (await rdkitConformerGenerator.generate3DConformer(
      { molfile: analysisFacingStructure(molecule).structure }, { seed: 42, optimize: "none" }
    )).mapping.coords3dByOriginalAtom.slice(0, molecule.atoms.length * 3);
    const modeled = attachSpin3dModelFromConformer(source, molecule.id, { coords3d, orientation });
    await mount(modeled);
    await command("clipboard.copyAs.smiles");
    await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("C[C@@](F)(Cl)Br"));
    vi.mocked(writeClipboardText).mockClear();
    await command("structure.spin3d");
    await vi.waitFor(() => expect(overlay()).toBeTruthy());
    const svg = overlay()!;
    svg.getBoundingClientRect = () => rectFor(modeled);
    await act(async () => pointer(svg, "pointerdown", 20, 20));
    expect(status()).toContain("Flattened");
    expect(overlay()).toBeNull();
    await command("clipboard.copyAs.smiles");
    await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("C[C@@](F)(Cl)Br"));

    const flattened = snapshot();
    const dewedged = getSelectedMolecule(flattened)!;
    const bonds = dewedged.bonds.map(bond => ({ ...bond, display: { ...bond.display, bondStyle: undefined } }));
    const changed = normalizeCommittedDocument(applyPatch(flattened, {
      op: "updateObject", objectId: molecule.id,
      changes: { bonds, structure: serializeSpin3dMolfile({ ...dewedged, bonds }) }
    }));
    const reference = new Spin3dStereoReference(rdkit, molecule);
    expect(() => assertSpin3dDocumentIdentity(modeled, changed, reference))
      .toThrow(/the stereocenter at CMe\d+ would lose its stereo assignment/);
  });

  it("rotates on a drag in empty space, and writes the press routing to the engine log", async () => {
    // Linux 1.2.2 B8: a drag in empty space rotates; CHEMDRAFT_ENGINE3D_LOG records where each press went.
    vi.mocked(invoke).mockImplementation(async name =>
      name === "engine3d_status" ? { available: true, source: "bundled", logEnabled: true } : undefined);
    const initial = modeledDrawing();
    await mount(initial);
    await command("structure.spin3d");
    await vi.waitFor(() => expect(overlay()).toBeTruthy());
    // The status read is what turns the log on.
    await vi.waitFor(() => expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toContain("engine3d_status"));
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
    const svg = overlay()!;
    svg.getBoundingClientRect = () => rectFor(initial);
    const spot = emptySpot(initial);
    const before = svg.innerHTML;
    await act(async () => {
      pointer(svg, "pointerdown", spot.x, spot.y);
      pointer(svg, "pointermove", spot.x + 40, spot.y + 25);
      pointer(svg, "pointerup", spot.x + 40, spot.y + 25);
    });
    expect(overlay()).toBe(svg);
    expect(svg.innerHTML).not.toBe(before);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("engine3d_status",
      { diagnostic: expect.stringMatching(/^press 1 at .*: rotate$/) }));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("engine3d_status",
      { diagnostic: "release 1: rotate ended after 1 moves" }));
  });

  describe.each(["macos", "windows"] as const)("Spin 3D held rotation history on %s", platform => {
    const historyKey = async (key: "undo" | "redo") => {
      const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
      canvas.focus();
      await act(async () => canvas.dispatchEvent(new KeyboardEvent("keydown", {
        key: key === "undo" ? "z" : platform === "macos" ? "z" : "y",
        shiftKey: key === "redo" && platform === "macos",
        metaKey: platform === "macos", ctrlKey: platform === "windows",
        bubbles: true, cancelable: true
      })));
    };
    const canUndoRedo = () => {
      const main = container.querySelector("main")!;
      return [main.getAttribute("data-can-undo"), main.getAttribute("data-can-redo")];
    };

    // Ledger spin3d-overlay-resize-handle-active: a press on the selection's resize corner while Spin 3D is open
    // started an ordinary 2D resize under the overlay (the hidden molecule shrank and Undo gained an entry).
    it("a press and drag on the selection's resize corner while Spin 3D is open changes nothing in 2D", async () => {
      const initial = modeledDrawing();
      await mount(initial, platform);
      expect(container.querySelector("[data-object-resize-corner='bottom-right']")).toBeTruthy();
      await command("structure.spin3d");
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      const svg = overlay()!;
      svg.getBoundingClientRect = () => rectFor(initial);
      const before = snapshot();
      const history = canUndoRedo();
      const molecule = getSelectedMolecule(initial)!;
      const corner = { x: molecule.x + molecule.width, y: molecule.y + molecule.height };
      // Whatever sits on top at the corner takes the press: a selection handle if one is shown, else the overlay.
      const target = container.querySelector("[data-object-resize-corner='bottom-right']") ?? svg;
      const dragTarget = target === svg ? svg : page();
      await act(async () => {
        pointer(target, "pointerdown", corner.x, corner.y);
        pointer(dragTarget, "pointermove", corner.x - 30, corner.y - 30);
        pointer(dragTarget, "pointermove", corner.x - 60, corner.y - 60);
        pointer(dragTarget, "pointerup", corner.x - 60, corner.y - 60);
      });
      expect(snapshot()).toEqual(before);
      expect(canUndoRedo()).toEqual(history);
      expect(overlay()).toBe(svg);
      expect(status() ?? "").not.toContain("Resized");

      await act(async () => pointer(svg, "pointerdown", 20, 20));
      expect(status()).toContain("Flattened");
      expect(overlay()).toBeNull();
    });

    it("while Spin 3D is open no selection handle is shown, and the frame and handles return after flatten and cancel", async () => {
      const initial = modeledDrawing();
      await mount(initial, platform);
      const handles = () => ({
        frame: !!container.querySelector("[data-molecule-transform-frame]"),
        resize: !!container.querySelector("[data-object-resize-corner]"),
        rotate: !!container.querySelector("[data-selection-rotate-handle]"),
        tilt: !!container.querySelector("[data-selection-tilt3d-handle]"),
        group: !!container.querySelector("[data-group-selection]")
      });
      const shown = handles();
      expect(shown.frame && shown.resize).toBe(true);
      const none = { frame: false, resize: false, rotate: false, tilt: false, group: false };

      await command("structure.spin3d");
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      expect(handles()).toEqual(none);
      overlay()!.getBoundingClientRect = () => rectFor(initial);
      await act(async () => pointer(overlay()!, "pointerdown", 20, 20));
      expect(status()).toContain("Flattened");
      expect(overlay()).toBeNull();
      expect(handles()).toEqual(shown);

      await command("structure.spin3d");
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      expect(handles()).toEqual(none);
      await act(async () => {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(overlay()).toBeNull();
      expect(handles()).toEqual(shown);
    });

    // Design C (spinhandle round 4): an edit under Spin 3D lands and closes the overlay without flattening.
    // Rounds 2 and 3 refused these ("Close Spin 3D first"); round 1 hid the selection frame while Spin is open.
    const CLOSED = "Spin 3D closed without flattening: the drawing changed";
    const handles = () => ({
      frame: !!container.querySelector("[data-molecule-transform-frame]"),
      resize: !!container.querySelector("[data-object-resize-corner]")
    });

    // Item 10 of the round 4 test list: the frame and its handles come back when an edit closes Spin.
    it.each(["layout.flipHorizontal", "layout.flipVertical", "layout.rotate90"])(
      "%s while Spin 3D is open lands, closes the overlay, and the selection frame and handles return", async commandId => {
      const initial = modeledDrawing();
      await mount(initial, platform);
      const shown = handles();
      expect(shown).toEqual({ frame: true, resize: true });
      await command("structure.spin3d");
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      expect(handles()).toEqual({ frame: false, resize: false });
      const before = snapshot();
      await command(commandId);
      expect(overlay()).toBeNull();
      await act(async () => { await Promise.resolve(); });
      expect(closeStatuses()).toContain(CLOSED);
      expect(snapshot().pages).not.toEqual(before.pages);
      expect(handles()).toEqual(shown);
      await command("edit.undo");
      expect(snapshot().pages).toEqual(before.pages);
    });

    // Item 8: Rotate Molecule opens a typed entry without writing; under Spin it would open hidden (the frame is
    // hidden), so Spin closes first and the entry shows and works.
    it("Rotate Molecule while Spin 3D is open closes Spin and opens a working typed entry", async () => {
      const initial = modeledDrawing();
      await mount(initial, platform);
      await command("structure.spin3d");
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      const before = snapshot();
      await command("layout.rotateMolecule");
      expect(overlay()).toBeNull();
      await act(async () => { await Promise.resolve(); });
      // A typed entry changes nothing yet: no reason clause (round 5).
      expect(closeStatuses()).toEqual(["Spin 3D closed without flattening."]);
      expect(status()).not.toContain(CLOSED);
      const popover = container.querySelector("[data-rotation-input-popover]");
      expect(popover).not.toBeNull();
      const input = container.querySelector<HTMLInputElement>('[aria-label="Z rotation degrees"]')!;
      expect(input).not.toBeNull();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "30");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const previewed = snapshot();
      expect(getSelectedMolecule(previewed)!.atoms).not.toEqual(getSelectedMolecule(before)!.atoms);
      const form = container.querySelector<HTMLFormElement>("form[data-rotation-input-popover]") ?? input.form!;
      await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      expect(container.querySelector("[data-rotation-input-popover]")).toBeNull();
      expect(getSelectedMolecule(snapshot())!.atoms).toEqual(getSelectedMolecule(previewed)!.atoms);
      await command("edit.undo");
      expect(snapshot().pages).toEqual(before.pages);
    });

    it("ends a rotation when its own pointer loses its capture, not another's: late moves do nothing and Undo works", async () => {
      // Without this the rotation stayed held, so Undo and Redo stayed refused.
      const captured = new Set<number>();
      Element.prototype.setPointerCapture = (pointerId: number) => { captured.add(pointerId); };
      Element.prototype.releasePointerCapture = (pointerId: number) => { captured.delete(pointerId); };
      Element.prototype.hasPointerCapture = (pointerId: number) => captured.has(pointerId);
      const initial = modeledDrawing();
      await mount(initial, platform);
      const before = snapshot();
      await command("structure.spin3d");
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      const svg = overlay()!;
      svg.getBoundingClientRect = () => rectFor(initial);
      const spot = emptySpot(initial);
      const frame = () => act(async () => new Promise(resolve => requestAnimationFrame(() => resolve(undefined))));
      await act(async () => {
        pointer(svg, "pointerdown", spot.x, spot.y);
        pointer(svg, "pointermove", spot.x + 10, spot.y + 6);
      });
      await frame();

      // A pointer that holds nothing here loses its capture: the rotation goes on.
      await act(async () => pointerAs(2, svg, "lostpointercapture", spot.x, spot.y, 0));
      const turned = svg.innerHTML;
      await act(async () => pointer(svg, "pointermove", spot.x + 30, spot.y + 18));
      await frame();
      expect(svg.innerHTML).not.toBe(turned);

      captured.delete(1);
      await act(async () => pointer(svg, "lostpointercapture", spot.x + 30, spot.y + 18, 0));
      const held = svg.innerHTML;
      await act(async () => {
        pointer(svg, "pointermove", spot.x + 60, spot.y + 40);
        pointer(svg, "pointerup", spot.x + 60, spot.y + 40);
      });
      await frame();
      expect(svg.innerHTML).toBe(held);
      expect(overlay()).toBe(svg);
      await command("edit.undo");
      expect(overlay()).toBeNull();
      expect(status()).toBe("Spin canceled");
      expect(snapshot()).toEqual(before);
    });

    it.each(["captured", "capture unavailable"] as const)("refuses Undo and Redo during the drag and restores normal history afterward (%s)", async capture => {
      const initial = modeledDrawing();
      const captured = new Set<number>();
      if (capture === "captured") {
        Element.prototype.setPointerCapture = (pointerId: number) => { captured.add(pointerId); };
        Element.prototype.releasePointerCapture = (pointerId: number) => { captured.delete(pointerId); };
        Element.prototype.hasPointerCapture = (pointerId: number) => captured.has(pointerId);
      } else {
        Element.prototype.setPointerCapture = () => { throw new Error("Pointer capture unavailable"); };
      }
      await mount(initial, platform);
      await command("page.setOrientation.landscape");
      await command("page.setOrientation.portrait");
      await command("edit.undo");
      const before = snapshot();
      expect(canUndoRedo()).toEqual(["true", "true"]);
      await command("structure.spin3d");
      await vi.waitFor(() => expect(overlay()).toBeTruthy());
      const svg = overlay()!;
      svg.getBoundingClientRect = () => rectFor(before);
      const molecule = getSelectedMolecule(initial)!;
      const start = { x: molecule.x + molecule.width / 2, y: molecule.y + molecule.height / 2 };
      await act(async () => {
        pointer(svg, "pointerdown", start.x, start.y);
        pointer(svg, "pointermove", start.x + 40, start.y + 25);
      });
      await act(async () => new Promise(resolve => requestAnimationFrame(() => resolve(undefined))));
      const heldPaint = svg.innerHTML;

      // Regression for Spin 3D rotate-drag Undo losing the held orientation and closing the overlay.
      for (const key of ["undo", "redo"] as const) {
        await historyKey(key);
        expect(status()).toBe("Finish or cancel the current drag first");
        expect(overlay()).toBe(svg);
        expect(svg.innerHTML).toBe(heldPaint);
        expect(snapshot()).toEqual(before);
        expect(canUndoRedo()).toEqual(["true", "true"]);
      }
      await command("page.setOrientation.portrait");
      expect(status()).toBe("Finish or cancel the current drag first");
      expect(overlay()).toBe(svg);
      expect(svg.innerHTML).toBe(heldPaint);
      expect(snapshot()).toEqual(before);

      await act(async () => pointer(svg, "pointerup", start.x + 40, start.y + 25));
      await historyKey("undo");
      expect(overlay()).toBeNull();
      expect(status()).toContain("Spin canceled");
      expect(snapshot()).toEqual(before);
      expect(canUndoRedo()).toEqual(["true", "true"]);

      await historyKey("undo");
      expect(status()).toBe("Undid last document change");
      expect(snapshot()).toEqual(initial);
      await historyKey("redo");
      expect(status()).toBe("Redid document change");
      expect(snapshot()).toEqual(before);
    });
  });
});

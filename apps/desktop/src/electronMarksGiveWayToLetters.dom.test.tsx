// @vitest-environment jsdom
// Owner decision 2026-12-23: a mark gives way to a letter. Through the real window: Rotate 90 and both flips
// undo and redo exactly; and the two previews that skipped the mark step (tilting a single molecule that has
// no 3D model, and dragging the side of a double bond) now show the marks as the release commits them.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { electronMarkMeetsLabelInk, planMoleculeAtomLabels, transformPointForObject } from "@chemdraft/layout-engine";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import { MainWindow } from "./MainWindow";
import * as workflow from "./documentWorkflow";
import { DOM_COMMAND_EVENT } from "./window-manager";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { readMainWindowSources } from "./testSupport/mainWindowSources";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeAll(async () => { installDomRdkitLoader(); await ensureOclResources(); });
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

type Point = { x: number; y: number };

const smiles = "c1cc[nH]c1";
/** Pyrrole at (300,300) with a circled + on the N it writes its H on. */
function pyrroleWithPlus(): { document: ChemDraftDocument; moleculeId: string; atomId: string; markId: string } {
  const plain = workflow.normalizeCommittedDocument(workflow.insertSmilesMolecule(
    workflow.createPhase4Document("Mark gives way"), { x: 300, y: 300 }, depictSmiles2D(smiles), smiles));
  const molecule = plain.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const nitrogen = molecule.atoms.find(atom => atom.element === "N")!;
  const document = workflow.normalizeCommittedDocument(workflow.applyChargeToolAtNativeAtom(plain, 1,
    { kind: "atom", objectId: molecule.id, atomId: nitrogen.id, distanceToPointer: 0 }));
  const mark = document.pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
  return { document: workflow.selectDocumentObjects(document, document.pages[0].id, [molecule.id]), moleculeId: molecule.id, atomId: nitrogen.id, markId: mark.id };
}

describe("the two previews that skipped the mark step", () => {
  // The Bond tool's drag of a double bond's side is not reachable from jsdom (its press is hit-tested by the
  // browser's pointer stack), so this one is a check of the wiring: the preview runs the commit funnel's own mark
  // step (`committedMarksOfEdit`, which `prepareDocumentCommit` runs) from the document the drag started on,
  // and the release commits through `commitDocumentHistoryFrom`, which runs it again over the same two documents.
  it("the double-bond side preview and the tilt preview run the funnel's mark step from the drag's start document", () => {
    const source = readMainWindowSources();
    const side = /const previewNativeDoubleBondSideDrag = useCallback\(([\s\S]*?)\[replacePresentDocument\]\);/.exec(source)?.[1];
    expect(side, "previewNativeDoubleBondSideDrag").toBeDefined();
    expect(side).toContain("committedMarksOfEdit(drag.startDocument, nextDocument, PRESERVE_CHEMISTRY)");
    const tilt = /const previewProjectedPlaneTilt = useCallback\(([\s\S]*?)\[projectedPlaneTiltFromDrag/.exec(source)?.[1];
    expect(tilt, "previewProjectedPlaneTilt").toBeDefined();
    expect(tilt).toContain('committedMarksOfEdit(drag.startDocument, result.document, preserveChemistry("tilt"))');
    // And the commits of both read the same two documents under the same policies. The tilt's commit says it is one
    // (`tiltChemistry`), which only the guard's check of the picture reads: the mark step is the same.
    expect(source).toContain('commitDocumentHistoryFrom(drag.startDocument, result.document, undefined, undefined, tiltChemistry(preserveChemistry("tilt")))');
    expect(source).toContain("return commitDocumentHistoryFrom(drag.startDocument, moved);");
  });
});

describe.each(["macos", "windows"] as const)("a mark gives way to a letter in the window (%s)", platform => {
  let container: HTMLDivElement, root: Root;
  const captureMethods = { set: Element.prototype.setPointerCapture,
    release: Element.prototype.releasePointerCapture, has: Element.prototype.hasPointerCapture };
  beforeEach(() => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div"); document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    vi.restoreAllMocks(); vi.unstubAllGlobals();
    Element.prototype.setPointerCapture = captureMethods.set;
    Element.prototype.releasePointerCapture = captureMethods.release;
    Element.prototype.hasPointerCapture = captureMethods.has;
  });

  async function mount(initialDocument: ChemDraftDocument, tool = "tool.select") {
    await act(async () => root.render(createElement(MainWindow, { initialDocument, initialActiveToolCommandId: tool,
      initialPaletteMode: "hidden", nativePalette: false, initialRulersVisible: false, initialCrosshairsVisible: false, shortcutPlatform: platform })));
    container.querySelector<HTMLElement>(".page")!.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0,
      right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) });
  }
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const page = () => container.querySelector(".page")!;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const moleculeIn = (document: ChemDraftDocument) =>
    document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const markIn = (document: ChemDraftDocument) =>
    document.pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
  async function command(commandId: string) {
    await act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  }
  function pointer(target: EventTarget, type: string, point: Point) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: point.x, clientY: point.y });
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: "mouse" } });
    target.dispatchEvent(event);
  }

  it.each(["layout.rotate90", "layout.flipHorizontal", "layout.flipVertical"])(
    "%s: the sign is clear of every letter where a spot exists, and Undo and Redo restore the drawing exactly", async commandId => {
      const { document, markId } = pyrroleWithPlus();
      await mount(document);
      const before = snapshot();
      const startOwner = workflow.committedElectronMarkAssignments(before.pages[0]).anchorByMarkId.get(markId);
      for (let turn = 0; turn < 4; turn += 1) {
        const previous = snapshot();
        await command(commandId);
        const next = snapshot();
        expect(next, `${commandId} ${turn} changed the drawing`).not.toBe(previous);
        const mark = markIn(next), molecule = moleculeIn(next);
        expect(workflow.committedElectronMarkAssignments(next.pages[0]).anchorByMarkId.get(markId), "same owner").toEqual(startOwner);
        expect(molecule.chemistry?.formula).toBe(moleculeIn(before).chemistry?.formula);
        expect(molecule.chemistry?.totalCharge).toBe(moleculeIn(before).chemistry?.totalCharge);
        expect(electronMarkMeetsLabelInk(molecule, mark), `${commandId} ${turn}: the sign is on a letter`).toBe(false);
      }
      const after = snapshot();
      for (let step = 0; step < 4; step += 1) await command("edit.undo");
      expect(snapshot().pages, "four Undos restore the drawing exactly").toEqual(before.pages);
      for (let step = 0; step < 4; step += 1) await command("edit.redo");
      expect(snapshot().pages, "four Redos bring the last frame back exactly").toEqual(after.pages);
      expect(status()).toMatch(/^Redid /);
    });

  it("tilting a molecule that has no 3D model previews the marks as the release commits them", async () => {
    const { document, moleculeId, atomId, markId } = pyrroleWithPlus();
    await mount(document);
    const before = snapshot();
    const carried = vi.spyOn(workflow, "carryElectronMarksWithMovedAtoms");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true })));
    const handle = container.querySelector("[data-selection-tilt3d-handle]")!;
    expect(handle, "the X/Y rotate handle of the selected molecule").toBeTruthy();
    await act(async () => pointer(handle, "pointerdown", { x: 500, y: 400 }));
    const offsetFromAtom = (doc: ChemDraftDocument) => {
      const molecule = moleculeIn(doc), atom = transformPointForObject(molecule, molecule.atoms.find(candidate => candidate.id === atomId)!);
      const center = workflow.nativeChargeMarkCenter(markIn(doc));
      return { x: center.x - atom.x, y: center.y - atom.y };
    };
    const startOffset = offsetFromAtom(before);
    const frames: ChemDraftDocument[] = [];
    for (const dy of [30, 60, 90]) {
      carried.mockClear();
      await act(async () => pointer(page(), "pointermove", { x: 500, y: 400 - dy }));
      frames.push(snapshot());
      // Each preview frame ran the commit funnel's own mark step, from the document the drag started on.
      expect(carried.mock.calls.length, `frame ${dy}: the preview runs the funnel's mark step`).toBeGreaterThan(0);
      expect(carried.mock.calls.at(-1)![0]).toBe(before);
    }
    const preview = frames.at(-1)!;
    expect(moleculeIn(preview).atoms.map(atom => [atom.x, atom.y]), "the tilt moved the atoms").not.toEqual(moleculeIn(before).atoms.map(atom => [atom.x, atom.y]));
    // The sign moved with its atom in the preview (it does not stand still and jump on release): its offset from N is the one it had.
    const shown = offsetFromAtom(preview);
    expect(Math.hypot(shown.x - startOffset.x, shown.y - startOffset.y), "the preview carries the mark with its atom").toBeLessThan(1e-6);
    await act(async () => pointer(page(), "pointerup", { x: 500, y: 400 - 90 }));
    const after = snapshot();
    expect(after, "the tilt committed").not.toBe(before);
    expect(workflow.committedElectronMarkAssignments(after.pages[0]).anchorByMarkId.get(markId)).toEqual({ objectId: moleculeId, atomId });
    const committed = markIn(after), previewed = markIn(preview);
    expect([committed.x, committed.y, committed.rotation], "the release commits the mark the last preview showed")
      .toEqual([previewed.x, previewed.y, previewed.rotation]);
    expect(planMoleculeAtomLabels(moleculeIn(after)).length).toBeGreaterThan(0);
  });
});

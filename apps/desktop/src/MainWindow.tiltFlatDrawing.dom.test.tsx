// @vitest-environment jsdom
// A tilt past the edge in the real window: it is committed though the picture shows the other hand, undo and redo restore
// the drawing it came from, Clean Up starts from that drawing, and what is copied says where its text came from.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { isTilted, moleculeBeforeTilt, moleculeSmiles } from "@chemdraft/document-workflow-core";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { MainWindow } from "./MainWindow";
import { getAssistantHistoryPort } from "./assistant/historyPort";
import { writeClipboardText } from "./clipboard";
import { loadCommitStereoEngine } from "./commitChemistryGuard";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { drawing, moleculeOf, pictureSmiles } from "./testSupport/tiltDrawings";
import { DOM_COMMAND_EVENT } from "./window-manager";

vi.mock("@scena/react-ruler", () => ({ default: () => createElement("canvas") }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./clipboard", async (original) => ({ ...await original<typeof import("./clipboard")>(), writeClipboardText: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

describe("a molecule tilted past the edge", () => {
  let container: HTMLDivElement, root: Root;
  beforeAll(async () => {
    installDomRdkitLoader();
    expect(await loadCommitStereoEngine()).toBeDefined();
  });
  beforeEach(() => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    vi.mocked(writeClipboardText).mockReset().mockResolvedValue(true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
  const current = (): ChemDraftDocument => getAssistantHistoryPort().read("initial")!;
  const molecule = (): MoleculeObject => moleculeOf(current());
  const status = () => container.querySelector("[role=status]")?.textContent ?? "";
  const command = (commandId: string) => act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
  const meaning = () => moleculeSmiles(molecule(), 0, [], computeStructureIdentifiers);

  /** The wedge drawing, selected, with `Y` typed into the 3D rotate box. */
  async function tilted(degrees: string) {
    const start = drawing("wedge");
    const initialDocument = { ...start, selection: { ...start.selection, pageId: start.pages[0]!.id, objectIds: [moleculeOf(start).id] } };
    await act(async () => root.render(createElement(MainWindow, { initialDocument, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true })));
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true, bubbles: true })); });
    await act(async () => { container.querySelector("[data-selection-tilt3d-handle]")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
    const field = container.querySelector<HTMLInputElement>('input[aria-label="Y rotation degrees"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, degrees);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true })); });
    return start;
  }

  it("is committed; undo and redo restore the picture and the drawing it came from", async () => {
    const start = await tilted("120"), means = await pictureSmiles(start), after = molecule();
    expect(status()).not.toMatch(/^Cannot/);
    expect(isTilted(after)).toBe(true);
    expect(await pictureSmiles(current())).not.toBe(means);
    expect(await meaning()).toBe(means);
    await command("edit.undo");
    expect(molecule()).toEqual(moleculeOf(start));
    expect(isTilted(molecule())).toBe(false);
    await command("edit.redo");
    expect(molecule()).toEqual(after);
    expect(await meaning()).toBe(means);
  }, 20_000);

  it("Clean Up gives back the hand that was drawn, as one undo step", async () => {
    const start = await tilted("120"), means = await pictureSmiles(start), before = molecule();
    await command("structure.cleanup2d");
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(isTilted(molecule())).toBe(false);
    }, { timeout: 10_000 });
    expect(status()).not.toMatch(/^Cannot|skipped|unchanged/);
    expect(await pictureSmiles(current())).toBe(means);
    await command("edit.undo");
    expect(molecule()).toEqual(before);
  }, 20_000);

  it("Copy As SMILES and InChI write the drawing and say so; Copy As MOL and CDXML hold the picture and warn", async () => {
    const start = await tilted("120"), means = await pictureSmiles(start);
    const written = "Molecule 1 is tilted; written from the drawing before the tilt.";
    const picture = "Molecule 1 is tilted, and this format keeps only the picture. Other programs may read R/S or E/Z differently at 1 place.";
    for (const [format, says] of [["smiles", written], ["inchi", written], ["mol", picture], ["cdxml", picture]] as const) {
      vi.mocked(writeClipboardText).mockClear();
      await command(`clipboard.copyAs.${format}`);
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(writeClipboardText, format).toHaveBeenCalledOnce();
        expect(status(), format).toContain(says);
      }, { timeout: 10_000 });
      const text = vi.mocked(writeClipboardText).mock.calls[0]![0];
      if (format === "smiles") expect(text).toBe(means);
      if (format === "inchi") expect(text).toBe((await computeStructureIdentifiers(means))!.inchi);
      if (format === "mol") expect((await computeStructureIdentifiers(text))!.smiles).not.toBe(means);
    }
    // The molecule on the page is the tilted one still.
    expect(moleculeBeforeTilt(molecule())).not.toBe(molecule());
  }, 30_000);
});

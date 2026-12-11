// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { ensureOclResources } from "@chemdraft/ocl-adapter";
import * as workflow from "@chemdraft/document-workflow-core";
import type { DepictionRequestOptions } from "@chemdraft/rdkit-adapter";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { depictSmilesOffThread } from "./depiction2d/client";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { inspectStructureOffThread } from "./depiction2d/identityClient";
import type { StructureInspector } from "./depiction2d/identityProtocol";

// The real RDKit depiction path, run in-process: the depiction worker's own code (depictInWorker) with
// the real RDKit layout, so a radical SMILES reaches the paste exactly as the module worker returns it.
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./depiction2d/client", async () => {
  const { depictInWorker } = await vi.importActual<typeof import("./depiction2d/depict")>("./depiction2d/depict");
  const { generateSmiles2DMolfile } = await vi.importActual<typeof import("@chemdraft/rdkit-adapter")>("@chemdraft/rdkit-adapter");
  return {
    depictSmilesOffThread: vi.fn((smiles: string, options?: DepictionRequestOptions) =>
      depictInWorker(smiles, generateSmiles2DMolfile, () => undefined,
        options?.radicals === "verified" ? { radicals: "verified" } : {}))
  };
});
vi.mock("./depiction2d/identityClient", () => ({ inspectStructureOffThread: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const TEMPO = "CC1(C)CCCC(C)(C)N1[O]";
const SF5 = "F[S](F)(F)(F)F";

describe("MainWindow single SMILES paste of radicals", () => {
  let container: HTMLDivElement;
  let root: Root;
  let realInspector: StructureInspector;

  beforeAll(async () => {
    installDomRdkitLoader();
    await ensureOclResources();
    const actual = await vi.importActual<typeof import("./depiction2d/identityClient")>(
      "./depiction2d/identityClient");
    realInspector = actual.inspectStructureOffThread;
    expect((await realInspector("smiles", "C")).valid).toBe(true);
  }, 20_000);

  beforeEach(async () => {
    vi.mocked(inspectStructureOffThread).mockReset().mockImplementation(realInspector);
    vi.mocked(depictSmilesOffThread).mockClear();
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const drawing = createPhase4Document("SMILES paste");
    drawing.styles.drawing = { ...workflow.documentDrawingDefaults(drawing).drawing, bondLengthPx: 34, bondStrokeWidthPx: 2.4 };
    await act(async () => {
      root.render(createElement(MainWindow, {
        initialActiveToolCommandId: "tool.select",
        initialCrosshairsVisible: false,
        initialDocument: drawing,
        initialPaletteMode: "hidden",
        initialRulersVisible: false,
        nativePalette: true
      }));
    });
  }, 30_000);

  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }, 30_000);

  const bridge = () => window.__CHEMDRAFT_AGENT__!;
  const snapshot = (): ChemDraftDocument => bridge().snapshot().document;
  const status = () => container.querySelector('[role="status"]')?.textContent ?? "";
  const canUndo = () => container.querySelector('[data-can-undo="true"]') !== null;
  const molecules = () => snapshot().pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
  const radicalDots = () => snapshot().pages[0]!.objects.filter((object): object is ElectronMarkObject =>
    object.type === "electron-mark" && object.markKind === "radical-dot");

  function dispatchPaste(text: string) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { types: ["text/plain"], getData: (requested: string) => requested === "text/plain" ? text : "" }
    });
    window.dispatchEvent(event);
  }

  async function paste(text: string, settled: (status: string) => boolean) {
    await act(async () => { dispatchPaste(text); });
    await vi.waitFor(async () => {
      await act(async () => { await Promise.resolve(); });
      expect(settled(status())).toBe(true);
    }, { timeout: 15_000, interval: 50 });
    return status();
  }

  const pasteStatus = (text: string) => paste(text, current => current.includes("Pasted SMILES structure"));

  it("pastes TEMPO with one radical dot on its oxygen, in one undo entry", async () => {
    await pasteStatus(TEMPO);
    expect(vi.mocked(depictSmilesOffThread)).toHaveBeenCalledWith(TEMPO, expect.objectContaining({ radicals: "verified" }));
    const [molecule] = molecules();
    expect(molecules()).toHaveLength(1);
    const oxygen = molecule!.atoms.find(atom => atom.element === "O")!;
    expect(oxygen.markRadicals).toBe(1);
    expect(molecule!.atoms.filter(atom => (atom.markRadicals ?? 0) > 0)).toHaveLength(1);
    expect(radicalDots().map(dot => dot.anchor)).toEqual([{ kind: "atom", objectId: molecule!.id, atomId: oxygen.id }]);
    await act(async () => { await bridge().command("edit.undo"); });
    expect(status()).toBe("Undid Paste SMILES");
    expect(snapshot().pages[0]!.objects).toHaveLength(0);
    expect(canUndo()).toBe(false);
  }, 30_000);

  it("pastes [CH3] and [H] with their dots", async () => {
    await pasteStatus("[CH3]");
    expect(radicalDots()).toHaveLength(1);
    await act(async () => { await bridge().command("edit.undo"); });
    await pasteStatus("[H]");
    expect(molecules()[0]!.atoms).toMatchObject([{ element: "H", markRadicals: 1 }]);
    expect(radicalDots()).toHaveLength(1);
  }, 30_000);

  it("pastes SF5 with its dot and shows the dot-placement warnings it recorded, never the identity-mismatch text", async () => {
    const text = await pasteStatus(SF5);
    expect(text).not.toContain("would change");
    expect(radicalDots()).toHaveLength(1);
    const [molecule] = molecules();
    expect(molecule!.atoms.find(atom => atom.element === "S")?.markRadicals).toBe(1);
    const recorded = (molecule!.compatibility?.warnings ?? [])
      .filter(warning => warning.code === workflow.RADICAL_MARK_DEFAULT_PLACEMENT_CODE).map(warning => warning.message);
    expect(recorded.length).toBeGreaterThan(0);
    for (const warning of recorded) expect(text).toContain(warning);
    expect(text).toContain("Radical dot on S2 may overlap nearby text");
  }, 30_000);

  it("shows no radical warning for a closed-shell paste", async () => {
    expect(await pasteStatus("CCO")).not.toContain("adical");
    expect(radicalDots()).toHaveLength(0);
  }, 30_000);

  it("refuses [Cu] by naming its radical and pastes nothing", async () => {
    const text = await paste("[Cu]", current => current.includes("[Cu]"));
    expect(text).toBe('Clipboard SMILES could not be placed: SMILES "[Cu]": atom 1 (Cu) carries 1 radical electron, ' +
      "but the drawing would carry 0; ChemDraft refuses rather than change the radical.");
    expect(snapshot().pages[0]!.objects).toHaveLength(0);
  }, 30_000);

  it("refuses a radical SMILES in list paste with the plain wording, pasting the rest", async () => {
    const text = await paste(`CCO\nCCN\n${TEMPO}`, current => current.includes("failed"));
    expect(vi.mocked(depictSmilesOffThread)).not.toHaveBeenCalledWith(TEMPO, expect.objectContaining({ radicals: "verified" }));
    expect(text).toContain(`1 item failed: ${TEMPO}: Radicals can be pasted only as a single SMILES, on its own; atom 11 (O)`);
    expect(molecules()).toHaveLength(2);
    expect(radicalDots()).toHaveLength(0);
  }, 30_000);
});

// @vitest-environment jsdom
// A flatten the commit chemistry guard refuses is never refused silently (AGENTS.md section 7): in Spin 3D the
// refusal's own text stays visible, the document is left as it was, and the text is gone once a later commit
// succeeds. With no view open a refusal shows on the status line the same way.
//
// Spin 3D that cannot open says why, too: a conformer the stereo check refuses (R4 on the Mac mini: the engine
// placed a typed alkene's groups the other way round), a conformer the engine could not generate, an unknown-order
// bond, and a molecule past V2000's 999 atoms or bonds, declined up front before any conformer request. Each time
// nothing opens and the document stays as it was. The later blocks drive that with an opt-in conformer worker;
// the tests above them keep the real one.
import { readFileSync } from "node:fs";
import { admitParsedDocument, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import type { Generate3DConformerResult } from "@chemdraft/chemistry-adapter";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "./MainWindow";
import { chemistryRefusalStatus } from "./commitChemistryGuard";
import { analysisFacingStructure, attachSpin3dModelFromConformer, createPhase4Document, getSelectedMolecule,
  insertNativeMolfileMolecule, normalizeCommittedDocument, openNativeDocument, selectDocumentObject } from "./documentWorkflow";
import { quatFromAxisAngle } from "./interaction/rotation3d";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "./window-manager";

// Arms a refusal of every chemistry-preserving commit, as the commit funnel's guard would report one
// (a false E/Z refusal of a flatten, for example).
const refusePreserve = vi.hoisted(() => ({ armed: false, message: "Test refusal: the E/Z geometry of bond b1 would change" }));
vi.mock("./commitChemistryGuard", async original => {
  const actual = await original<typeof import("./commitChemistryGuard")>();
  return {
    ...actual,
    policyChemistryRefusals: (...args: Parameters<typeof actual.policyChemistryRefusals>) =>
      refusePreserve.armed && args[0].kind === "preserve" ? [refusePreserve.message] : actual.policyChemistryRefusals(...args)
  };
});
// The conformer worker, replaced only while a test sets `active`: real RDKit ETKDG (the window's seed), with
// the 3D places of the atoms in `swap` exchanged, a real flip of the drawing. Every other test gets the real client.
const conformerWorker = vi.hoisted(() => ({
  active: false, swap: undefined as undefined | [number, number], failure: undefined as undefined | string, requests: 0
}));
vi.mock("./conformerClient", async original => {
  const actual = await original<typeof import("./conformerClient")>();
  const { generate3DConformerProgressive } = await import("@chemdraft/rdkit-adapter");
  const { SPIN3D_EMBED_CANDIDATES } = await import("./chemistry3d/settings");
  const client = {
    generate: (molfile: string, originalAtomCount: number, options: { seed?: number }, _engine: unknown,
      handlers: { onEmbedded: (result: Generate3DConformerResult) => void; onError: (message: string) => void }) => {
      conformerWorker.requests += 1;
      const swap = conformerWorker.swap;
      const failure = conformerWorker.failure;
      void generate3DConformerProgressive({ molfile, originalAtomCount },
        { optimize: "auto", seed: options?.seed, embedCandidates: SPIN3D_EMBED_CANDIDATES })
        .then(({ embedded }) => {
          // An embed the engine reports as failed, with its reason, as the worker posts one.
          if (failure) return handlers.onEmbedded({ ...embedded, embed: { status: "failed", failureReason: failure } });
          if (!swap) return handlers.onEmbedded(embedded);
          const coords = Float64Array.from(embedded.mapping.coords3dByOriginalAtom);
          const [a, b] = swap;
          for (let k = 0; k < 3; k++) [coords[3 * a + k], coords[3 * b + k]] = [coords[3 * b + k]!, coords[3 * a + k]!];
          handlers.onEmbedded({ ...embedded, mapping: { ...embedded.mapping, coords3dByOriginalAtom: coords } });
        }, (error: Error) => handlers.onError(error.message));
      return () => undefined;
    },
    prefetch: () => undefined,
    warmup: () => undefined
  };
  return { ...actual, getConformerWorkerClient: () => conformerWorker.active ? client : actual.getConformerWorkerClient() };
});
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const cis = String.raw`C/C=C\C`;
const seed = Float64Array.of(-0.7, 1, 0, 0, 0, 0, 1.33, 0, 0, 2, 1, 0);
const orientation = quatFromAxisAngle([1, 0, 0], 0);
const refusalText = () => chemistryRefusalStatus([refusePreserve.message]);

beforeAll(async () => {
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

function pointer(target: Element, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
    buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: "mouse" } });
  target.dispatchEvent(event);
}

function rectFor(document: ChemDraftDocument): DOMRect {
  const { width, height } = document.pages[0];
  return { x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) };
}

/** Canonical SMILES (through RDKit), drawn elements as a formula, and atom and bond counts of the one molecule. */
async function chemistryOf(document: ChemDraftDocument) {
  const rdkit = await ensureRdkit();
  const molecule = getSelectedMolecule(document) ??
    document.pages[0].objects.find(object => object.type === "molecule");
  if (!molecule || molecule.type !== "molecule") throw new Error("no molecule");
  const mol = rdkit.get_mol(analysisFacingStructure(molecule).structure)!;
  try {
    const counts = new Map<string, number>();
    for (const atom of molecule.atoms) counts.set(atom.element, (counts.get(atom.element) ?? 0) + 1);
    const formula = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([element, n]) => `${element}${n}`).join("");
    return { smiles: mol.get_smiles!(), formula, atoms: molecule.atoms.length, bonds: molecule.bonds.length };
  } finally { mol.delete(); }
}

describe("a refused commit or a refused view in Spin 3D", () => {
  let container: HTMLDivElement;
  let root: Root;
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };
  let actEnvironment: { had: boolean; value?: boolean };
  beforeEach(() => {
    refusePreserve.armed = false;
    actEnvironment = { had: "IS_REACT_ACT_ENVIRONMENT" in globalThis, value: (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT };
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    refusePreserve.armed = false;
    conformerWorker.active = false;
    conformerWorker.swap = undefined;
    conformerWorker.failure = undefined;
    conformerWorker.requests = 0;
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
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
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

  async function openSpin(initial: ChemDraftDocument, platform?: "macos" | "windows") {
    await mount(initial, platform);
    await command("structure.spin3d");
    await vi.waitFor(() => expect(overlay()).toBeTruthy(), { timeout: 10_000 });
  }

  /** A press and release outside the molecule: the click that commits the flatten. */
  async function clickOutside(initial: ChemDraftDocument) {
    const svg = overlay()!;
    svg.getBoundingClientRect = () => rectFor(initial);
    await act(async () => {
      pointer(svg, "pointerdown", 20, 20);
      pointer(svg, "pointerup", 20, 20);
    });
  }

  describe.each(["macos", "windows"] as const)("Spin 3D on %s", platform => {
    it("a later successful commit that keeps the view open clears the refusal", async () => {
      const initial = modeledDrawing();
      await openSpin(initial, platform);
      const before = snapshot();
      refusePreserve.armed = true;
      await clickOutside(initial);
      await vi.waitFor(() => expect(status()).toBe(refusalText()));
      const svg = overlay();

      refusePreserve.armed = false;
      await command("page.setOrientation.landscape");
      expect(snapshot().pages[0].width).not.toBe(before.pages[0].width);
      expect(overlay()).toBe(svg);
      await act(async () => { await Promise.resolve(); });
      expect(status()).not.toContain(refusalText());
    });

    it("closing the view with Esc clears the refusal", async () => {
      const initial = modeledDrawing();
      await openSpin(initial, platform);
      refusePreserve.armed = true;
      await clickOutside(initial);
      await vi.waitFor(() => expect(status()).toBe(refusalText()));
      refusePreserve.armed = false;
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      await vi.waitFor(() => expect(overlay()).toBeNull());
      expect(status()).not.toContain(refusalText());
    });
  });

  it("Spin 3D: the refusal is visible, the document unchanged, and a later flatten clears it", async () => {
    const initial = modeledDrawing();
    await mount(initial);
    const before = snapshot();
    const chemistryBefore = await chemistryOf(before);
    await command("structure.spin3d");
    await vi.waitFor(() => expect(overlay()).toBeTruthy());

    refusePreserve.armed = true;
    await clickOutside(initial);
    await vi.waitFor(() => expect(status()).toBe(refusalText()));
    await act(async () => { await Promise.resolve(); });
    expect(status()).toBe(refusalText());
    expect(container.querySelector("[data-status-message]")!.getAttribute("title")).toBe(refusalText());
    expect(overlay()).toBeTruthy();
    expect(snapshot()).toEqual(before);
    expect(await chemistryOf(snapshot())).toEqual(chemistryBefore);

    refusePreserve.armed = false;
    await clickOutside(initial);
    await vi.waitFor(() => expect(overlay()).toBeNull());
    expect(status()).toContain("Flattened");
    expect(status()).not.toContain(refusalText());
    expect(await chemistryOf(snapshot())).toEqual(chemistryBefore);
  });

  it("with no overlay open, a refusal shows on the plain status line as before", async () => {
    const initial = modeledDrawing();
    await mount(initial);
    const before = snapshot();
    refusePreserve.armed = true;
    await command("page.setOrientation.landscape");
    await act(async () => { await Promise.resolve(); });
    expect(overlay()).toBeNull();
    expect(status()).toBe(refusalText());
    expect(snapshot()).toEqual(before);

    // The next successful commit replaces it with its own status, as before.
    refusePreserve.armed = false;
    await command("page.setOrientation.landscape");
    await act(async () => { await Promise.resolve(); });
    expect(snapshot().pages[0].width).not.toBe(before.pages[0].width);
    expect(status()).not.toBe(refusalText());
  });

  // -------------------------------------------------------------------------------------------
  // Spin 3D that cannot open says why
  // -------------------------------------------------------------------------------------------

  /** The Mac mini's R4 drawing, opened with the app's File > Open reader: C/C=C(\C)CC, typed CH3, Et and CH3. */
  function r4Drawing(): ChemDraftDocument {
    const opened = openNativeDocument(readFileSync("apps/desktop/src/__fixtures__/r4-typed-ch3-et-cis-alkene.chemdraft", "utf8"));
    expect(opened.conflict).toBeUndefined();
    const document = normalizeCommittedDocument(admitParsedDocument(opened.document!), { preserveElectronMarks: true });
    const molecule = document.pages[0].objects.find(object => object.type === "molecule")!;
    return selectDocumentObject(document, molecule.id);
  }
  /** Molfile indices of the typed CH3 (upper left) and the Et (lower left) on the R4 drawing's left alkene carbon. */
  const R4_LEFT_LIGANDS: [number, number] = [3, 4];
  /** What would change, in the stereo check's words, behind the view's name. */
  const R4_FLIP_REFUSAL = "Couldn't open Spin 3D: the C1=C2 double bond would change its E geometry in the generated conformer.";

  describe.each(["macos", "windows"] as const)("Spin 3D that cannot open, on %s", platform => {
    it("shows the reason in the status, opens nothing and leaves the document as it was", async () => {
      conformerWorker.active = true;
      conformerWorker.swap = R4_LEFT_LIGANDS;
      const initial = r4Drawing();
      await mount(initial, platform);
      const before = snapshot();
      const chemistryBefore = await chemistryOf(before);
      expect(chemistryBefore.smiles).toBe(String.raw`C/C=C(\C)CC`);

      await command("structure.spin3d");
      await vi.waitFor(() => expect(status()).toBe(R4_FLIP_REFUSAL));
      expect(conformerWorker.requests).toBe(1);
      expect(container.querySelector("[data-status-message]")!.getAttribute("role")).toBe("status");
      expect(container.querySelector("[data-status-message]")!.getAttribute("title")).toBe(R4_FLIP_REFUSAL);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      expect(status()).toBe(R4_FLIP_REFUSAL);
      expect(overlay()).toBeNull();
      expect(snapshot()).toEqual(before);
      expect(await chemistryOf(snapshot())).toEqual(chemistryBefore);
    });

    it("a conformer that keeps the drawing opens, and flattens with the chemistry unchanged", async () => {
      conformerWorker.active = true;
      const initial = r4Drawing();
      await openSpin(initial, platform);
      const chemistryBefore = await chemistryOf(snapshot());
      await clickOutside(initial);
      await vi.waitFor(() => expect(overlay()).toBeNull());
      expect(status()).toContain("Flattened");
      expect(await chemistryOf(snapshot())).toEqual(chemistryBefore);
    });
  });

  /** `document` with its one molecule's atoms and bonds replaced, still selected. */
  function withGraph(document: ChemDraftDocument, change: (molecule: MoleculeObject) => Pick<MoleculeObject, "atoms" | "bonds">) {
    const molecule = document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    const changed = { ...molecule, ...change(molecule) };
    return selectDocumentObject({ ...document, pages: document.pages.map(page => ({
      ...page, objects: page.objects.map(object => object.id === molecule.id ? changed : object)
    })) }, molecule.id);
  }

  /** Asks for Spin 3D on `initial` and expects `refusal` as the status: nothing opens, no conformer request
   * beyond `requests`, and the document as it was. */
  async function expectRefused(initial: ChemDraftDocument, refusal: string, requests: number, platform?: "macos" | "windows") {
    await mount(initial, platform);
    const before = snapshot();
    await command("structure.spin3d");
    await vi.waitFor(() => expect(status()).toBe(refusal), { timeout: 10_000 });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(status()).toBe(refusal);
    expect(overlay()).toBeNull();
    expect(conformerWorker.requests).toBe(requests);
    expect(snapshot()).toEqual(before);
    return before;
  }

  it.each(["macos", "windows"] as const)("says why the engine generated no conformer (%s)", async platform => {
    conformerWorker.active = true;
    conformerWorker.failure = "the embedder found no coordinates";
    const before = await expectRefused(r4Drawing(), "Could not generate a 3D conformer: the embedder found no coordinates", 1, platform);
    expect((await chemistryOf(snapshot())).smiles).toBe((await chemistryOf(before)).smiles);
  });

  it("refuses an unknown-order bond, naming the bond", async () => {
    conformerWorker.active = true;
    const unknown = withGraph(r4Drawing(), molecule => ({
      atoms: molecule.atoms, bonds: molecule.bonds.map((bond, index) => index === 0 ? { ...bond, order: "unknown" as const } : bond)
    }));
    const bondId = getSelectedMolecule(unknown)!.bonds[0]!.id;
    await expectRefused(unknown, `3D spin unavailable: Bond ${bondId} has an unknown bond order.`, 0);
  });

  // -------------------------------------------------------------------------------------------
  // Past V2000's 999 atoms or bonds Spin 3D declines up front
  // -------------------------------------------------------------------------------------------

  /** A 1000-carbon chain (999 bonds) in place of the R4 molecule. */
  const largeChain = () => withGraph(r4Drawing(), molecule => {
    const template = molecule.atoms[0]!;
    const atoms = Array.from({ length: 1000 }, (_, i) => ({ ...template, id: `c${i}`, element: "C", labelLiteral: undefined,
      x: 40 + (i % 50) * 10, y: 40 + Math.floor(i / 50) * 10 }));
    return { atoms, bonds: atoms.slice(1).map((atom, i) => ({ ...molecule.bonds[0]!, id: `b${i}`, fromAtomId: `c${i}`, toAtomId: atom.id,
      order: "single" as const, display: undefined })) };
  });
  const SIZE_LIMIT = "V2000 supports at most 999 atoms and 999 bonds (got 1000 atoms, 999 bonds).";

  it.each(["macos", "windows"] as const)("declines a 1000-atom molecule with the V2000 limit, before any conformer request (%s)", async platform => {
    conformerWorker.active = true;
    await expectRefused(largeChain(), `3D spin unavailable: ${SIZE_LIMIT}`, 0, platform);
  });
});

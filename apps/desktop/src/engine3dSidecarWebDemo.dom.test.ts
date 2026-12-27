// @vitest-environment jsdom
// The 3D engine in the browser demo, in a mounted document window with no desktop shell: nothing answers
// `invoke` (the real one throws here). The 3D command of the toolbar and the Structure menu opens the Workshop.
// Pulling an atom starts the engine module in a worker all the same, and an engine that fails is never put in
// desktop words. `Worker` is a stand-in that answers as the module does, so the default transport and worker
// factory are the ones under test.
import type { Engine3DCoordinate, Engine3DRequest } from "@chemdraft/engine3d-api";
import { Engine3DProtocolVersion } from "@chemdraft/engine3d-api";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { structureInteractive3dCommandId } from "./commands";
import { attachSpin3dModelFromConformer, createPhase4Document, getSelectedMolecule, insertNativeMolfileMolecule } from "./documentWorkflow";
import type { Engine3dWorkerRequest, Engine3dWorkerResponse } from "./engine3dWasm/engine3dWorkerCore";
import { quatFromAxisAngle, quatToViewMatrix } from "./interaction/rotation3d";
import { orientedOverlayScale, projectSpin } from "./interaction/spinOverlay";
import { directHydrogenPlacer } from "./atomPull/atomPullTestKit";
import { setSpinAtomPullOptionsForTesting } from "./atomPull/spinAtomPull";
import { MainWindow } from "./MainWindow";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "./window-manager";

const demo = vi.hoisted(() => ({ on: true }));
vi.mock("./webDemo/flag", () => ({ get WEB_DEMO() { return demo.on; } }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
// The drawing carries its 3D model, so Spin 3D needs no conformer worker; hydrogens are placed in this process.
vi.mock("./conformerClient", async original => ({
  ...await original<typeof import("./conformerClient")>(),
  getConformerWorkerClient: () => null
}));

type Listener = (event: { data?: unknown }) => void;

/** Every worker the window made. Only the 3D engine's gets answers: a createSession is ready and relaxed at once. */
class ScriptedWorker {
  static readonly made: ScriptedWorker[] = [];
  static engine3d(): ScriptedWorker[] {
    return ScriptedWorker.made.filter(worker => worker.url.includes("engine3dWorker"));
  }
  /** What an engine worker does with a request instead of answering it: its messages, or undefined for the usual answer. */
  static instead: (request: Engine3DRequest, worker: ScriptedWorker) => string[] | undefined = () => undefined;
  readonly url: string;
  readonly posted: Engine3dWorkerRequest[] = [];
  private answered = 0;
  private terminated = false;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(url: URL | string, readonly options?: WorkerOptions) {
    this.url = String(url);
    ScriptedWorker.made.push(this);
  }

  postMessage(message: Engine3dWorkerRequest): void {
    this.posted.push(structuredClone(message));
    if (!this.url.includes("engine3dWorker") || message.kind !== "lines") return;
    const lines = message.lines.flatMap(line => {
      const request = JSON.parse(line) as Engine3DRequest;
      return ScriptedWorker.instead(request, this) ?? answer(request);
    });
    queueMicrotask(() => {
      if (this.terminated) return;
      const data: Engine3dWorkerResponse = { kind: "output", seq: ++this.answered, lines, diagnostics: "" };
      for (const listener of this.listeners.get("message") ?? []) listener({ data });
    });
  }

  crash(): void {
    for (const listener of this.listeners.get("error") ?? []) listener({});
  }

  requests(): Engine3DRequest["type"][] {
    return this.posted.flatMap(message => message.kind === "lines"
      ? message.lines.map(line => (JSON.parse(line) as Engine3DRequest).type) : []);
  }

  terminate(): void { this.terminated = true; }

  addEventListener(type: string, listener: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }
}

function answer(request: Engine3DRequest): string[] {
  const line = (body: object) => JSON.stringify({ protocolVersion: Engine3DProtocolVersion, sessionId: "session", requestId: request.requestId, ...body });
  const ok = line({ type: "response", ok: true, result: { sessionId: "session" } });
  if (request.type !== "createSession") return [ok];
  const coords: Readonly<Record<string, Engine3DCoordinate>> = request.input.coords3dByAtomId!;
  return [ok,
    line({ type: "event", eventType: "ready", coordinateRevision: 0, coords3dByAtomId: coords,
      capabilities: { headlessPhysics: true, worldSpaceDrag: true, frontendRendering: true, autoOptimize: true, forceField: "UFF" } }),
    line({ type: "event", eventType: "coordinatesChanged", reason: "initial-relax", coordinateRevision: 1, coords3dByAtomId: coords })];
}

const MODEL = Float64Array.of(-0.7, 1, 0, 0, 0, 0, 1.33, 0, 0, 2, 1, 0);

/** cis-2-butene with a stored 3D model, selected. */
function modeledDrawing() {
  const drawing = insertNativeMolfileMolecule(createPhase4Document(), { x: 300, y: 300 },
    depictSmiles2D(String.raw`C/C=C\C`, { openUnspecifiedDoubleBonds: true }).molfile, "molfile-v2000");
  return attachSpin3dModelFromConformer(drawing, getSelectedMolecule(drawing)!.id, {
    coords3d: MODEL, orientation: quatFromAxisAngle([1, 0, 0], 0)
  });
}

beforeAll(async () => {
  installDomRdkitLoader();
  installDomRdkitLoader(setRdkitModuleLoader);
  await ensureRdkit();
});
afterAll(() => resetRdkitForTesting());

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  demo.on = true;
  ScriptedWorker.made.length = 0;
  ScriptedWorker.instead = () => undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", ScriptedWorker);
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("__WEB_DEMO_LABEL__", "preview");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  setSpinAtomPullOptionsForTesting();
  vi.unstubAllGlobals();
});

async function mount(drawing = modeledDrawing()) {
  await act(async () => root.render(createElement(MainWindow, {
    initialDocument: drawing, initialActiveToolCommandId: "tool.select", initialPaletteMode: "floating",
    initialCrosshairsVisible: false, initialRulersVisible: false, nativePalette: false, shortcutPlatform: "macos"
  })));
}
const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
const offered = () => [...container.querySelectorAll<HTMLElement>(`[data-command-id="${structureInteractive3dCommandId}"]`)];
const toolbarButton = () => container.querySelector<HTMLElement>(`[data-floating-palette] [data-command-id="${structureInteractive3dCommandId}"]`);
async function openStructureMenu() {
  const button = [...container.querySelectorAll<HTMLButtonElement>(".menu-section-button")].find(entry => entry.textContent === "Structure")!;
  await act(async () => button.click());
  // Without an entry that is always there, an unopened menu would look like one without the command.
  expect(container.querySelector('[data-command-id="structure.cleanup2d"]:not([data-floating-palette] *)')).not.toBeNull();
}
const menuItem = () => offered().find(entry => !entry.closest("[data-floating-palette]"));

describe("the 3D command in the browser demo", () => {
  it.each([["the Main toolbar", async () => toolbarButton()!], ["the Structure menu", async () => { await openStructureMenu(); return menuItem()!; }]] as const)(
    "opens the 3D Workshop and its settings panel from %s", async (_name, find) => {
      expect("__TAURI_INTERNALS__" in window).toBe(false);
      await mount();
      const button = await find();
      expect(button).toBeTruthy();
      await act(async () => button.click());
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(container.querySelector("[data-workshop3d-panel='browser']")!.textContent).toContain("3D Workshop");
      expect(container.querySelector("[data-workshop3d-live]")).not.toBeNull();
      expect(container.querySelector("[data-spin3d-overlay]")).toBeNull();
    });
});

/** Opens Spin 3D on the modeled drawing and presses its first atom, which starts the engine for a pull. */
async function pressAtomInSpin3d() {
  const drawing = modeledDrawing();
  const molecule = getSelectedMolecule(drawing)!;
  const { width, height } = drawing.pages[0]!;
  setSpinAtomPullOptionsForTesting({ placeHydrogens: await directHydrogenPlacer() });
  await mount(drawing);
  await act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: "structure.spin3d" } })));
  await act(async () => { await vi.waitFor(() => expect(container.querySelector("[data-spin3d-overlay]")).not.toBeNull()); });
  const svg = container.querySelector<SVGSVGElement>("[data-spin3d-overlay]")!;
  svg.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) });
  const pairs = molecule.bonds.map(bond => [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number]);
  const mean = (axis: "x" | "y") => molecule.atoms.reduce((sum, atom) => sum + atom[axis], 0) / molecule.atoms.length;
  const orientation = quatFromAxisAngle([1, 0, 0], 0);
  const atom = projectSpin(MODEL, pairs, orientation, {
    centerX: mean("x"), centerY: mean("y"), scale: orientedOverlayScale(molecule.atoms, MODEL, pairs, quatToViewMatrix(orientation))
  }).atoms[0]!;
  await act(async () => {
    svg.dispatchEvent(Object.defineProperties(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: atom.sx, clientY: atom.sy }),
      { pointerId: { value: 1 } }));
  });
}

describe("pulling an atom in the browser demo", () => {
  it("starts the engine in the module worker with no desktop shell", async () => {
    await pressAtomInSpin3d();
    await act(async () => { await vi.waitFor(() => expect(ScriptedWorker.engine3d()[0]?.requests()).toContain("createSession"), { timeout: 10_000 }); });
    const [worker, ...others] = ScriptedWorker.engine3d();
    expect(others).toEqual([]);
    expect(worker!.options).toEqual({ type: "module" });
    // No shell, so no engine switches.
    expect(worker!.posted[0]).toEqual({ kind: "init", env: {} });
  }, 30_000);

  it("says in plain words that an engine whose worker does not load can't be used", async () => {
    ScriptedWorker.instead = (_request, worker) => { worker.crash(); return []; };
    await pressAtomInSpin3d();
    await act(async () => { await vi.waitFor(() => expect(status()).toContain("the 3D engine"), { timeout: 10_000 }); });
    expect(status()).toBe("Pulling atoms isn't available for this molecule: the 3D engine can't be used here. Dragging it turns it.");
    expect(status()).not.toMatch(/sidecar/i);
  }, 30_000);
});

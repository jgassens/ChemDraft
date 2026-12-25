// @vitest-environment jsdom
// Pulling and Spin 3D's refinement, in the real window with the real conformer client. Until the refinement of
// the shape on screen has ended, Spin 3D is as without pulling: no atom lights, and a press on one turns at
// once. Every end of a refinement is here, since one the window missed would leave pulling off for good. The
// worker is a stand-in that behaves as the real one does: one job at a time, and nothing reaches a running job.
import { invoke } from "@tauri-apps/api/core";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../MainWindow";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import { CONFORMER_CANCEL_GRACE_MS, type ConformerStageHandlers, type ConformerWorkerClient } from "../conformerClient";
import type { ConformerWorkRequest, ConformerWorkResponse } from "../conformerWorker";
import { createPhase4Document, getSelectedMolecule, insertNativeMolfileMolecule } from "../documentWorkflow";
import { projectSpin } from "../interaction/spinOverlay";
import { installDomRdkitLoader } from "../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../window-manager";
import { fakeEngineTransport } from "./atomPullTestKit";
import { setSpinAtomPullOptionsForTesting } from "./spinAtomPull";

const stand = vi.hoisted(() => ({
  workers: [] as unknown[],
  create: undefined as undefined | (() => unknown),
  /** One client per test: its crash-restart budget is its own. */
  client: undefined as unknown,
  /** The handlers of every conformer request the window made. */
  handlers: [] as unknown[],
  /** The in-page fallback's next embed, when a test answers for it. */
  inPage: undefined as undefined | (() => Promise<unknown>)
}));

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@tauri-apps/api/core", async original => ({ ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn() }));
vi.mock("../conformerClient", async original => {
  const actual = await original<typeof import("../conformerClient")>();
  const create = (): ConformerWorkerClient => {
    const client = actual.createConformerWorkerClient(() => stand.create!() as Worker)!;
    return { ...client, generate: (...request) => { stand.handlers.push(request[4]); return client.generate(...request); } };
  };
  return { ...actual, getConformerWorkerClient: () => stand.client ??= create() };
});
vi.mock("@chemdraft/ocl-adapter", async original => {
  const actual = await original<typeof import("@chemdraft/ocl-adapter")>();
  return {
    ...actual,
    generate3DConformerProgressive: (...request: Parameters<typeof actual.generate3DConformerProgressive>) =>
      stand.inPage ? stand.inPage() : actual.generate3DConformerProgressive(...request)
  };
});
vi.mock("../interaction/spinOverlay", async original => {
  const actual = await original<typeof import("../interaction/spinOverlay")>();
  return { ...actual, projectSpin: vi.fn(actual.projectSpin) };
});
vi.mock("../sessionUnavailableCommands", async original => ({
  ...await original<typeof import("../sessionUnavailableCommands")>(),
  useSessionUnavailableCommandIds: () => new Set<string>()
}));

/** Pentane, an all-anti zigzag. */
const PENTANE = ["pull", "  test", "", "  5  4  0  0  0  0  0  0  0  0999 V2000",
  ...[[0, 0], [1.3, 0.75], [2.6, 0], [3.9, 0.75], [5.2, 0]].map(([x, y]) =>
    `${x!.toFixed(4).padStart(10)}${y!.toFixed(4).padStart(10)}    0.0000 C   0${"  0".repeat(11)}`),
  ...[1, 2, 3, 4].map(i => `${String(i).padStart(3)}${String(i + 1).padStart(3)}  1  0`), "M  END", ""].join("\n");
const EMBEDDED = [0, 0, 0, 1.27, 0.87, 0, 2.54, 0, 0, 3.81, 0.87, 0, 5.08, 0, 0];
/** What refinement makes of it: the last carbon moved, out of the plane too. */
const REFINED = [0, 0, 0, 1.27, 0.87, 0, 2.54, 0, 0, 3.81, 0.87, 0, 4.9, -0.1, 0.6];

/** The shape of a retry after a crash, told apart from the first. */
const RETRIED = [0, 0, 0, 1.27, 0.87, 0, 2.54, 0, 0, 3.81, 0.87, 0, 5.08, 0.1, 0.2];

let rdkit: RdkitMinimalModule;
/** How the running generate's refinement ends; until then the worker is inside it. */
type Ending = "refined" | "complete" | "error";
let finishRefinement: ((ending?: Ending) => void) | undefined;
/** RDKit did not load in the worker: it can place no hydrogens either. */
let noRdkit = false;
let embedded = EMBEDDED;

/** The conformer worker: a queue, one job at a time, and nothing reaches a job that runs. */
class StandInWorker {
  terminated = false;
  /** Every job started, by kind. */
  jobs: string[] = [];
  private queue: ConformerWorkRequest[] = [];
  private running = false;
  private listeners = new Set<(event: { data: ConformerWorkResponse }) => void>();
  private crashListeners = new Set<() => void>();
  constructor() { stand.workers.push(this); }
  addEventListener(type: string, listener: (event: { data: ConformerWorkResponse }) => void) {
    if (type === "message") this.listeners.add(listener);
    if (type === "error") this.crashListeners.add(listener as unknown as () => void);
  }
  removeEventListener(_type: string, listener: (event: { data: ConformerWorkResponse }) => void) {
    this.listeners.delete(listener);
    this.crashListeners.delete(listener as unknown as () => void);
  }
  terminate() { this.terminated = true; this.queue = []; }
  crash() { for (const listener of [...this.crashListeners]) listener(); }
  postMessage(request: ConformerWorkRequest) {
    if (request.kind === "cancel") {
      const at = this.queue.findIndex(queued => queued.id === request.id);
      if (at >= 0) {
        this.queue.splice(at, 1);
        this.post({ id: request.id, stage: "complete" });
      }
      return;
    }
    if (request.kind === "prefetch") return;
    this.queue.push(request);
    void this.drain();
  }
  private post(response: ConformerWorkResponse) {
    setTimeout(() => {
      if (!this.terminated) for (const listener of [...this.listeners]) listener({ data: response });
    }, 0);
  }
  private async drain() {
    if (this.running) return;
    this.running = true;
    for (let job = this.queue.shift(); job && !this.terminated; job = this.queue.shift()) {
      this.jobs.push(job.kind);
      if (job.kind === "warmup") this.post({ id: job.id, stage: "warmed" });
      else if (job.kind === "place-hydrogens") {
        this.post(noRdkit ? { id: job.id, stage: "error", message: "RDKit WASM failed to load" }
          : { id: job.id, stage: "hydrogens", hydrogens: placeHydrogensOnShape(rdkit, job.molfile!, job.shape!) });
      } else if (job.kind === "generate") {
        this.post({ id: job.id, stage: "started" });
        this.post({ id: job.id, stage: "embedded", result: conformer(embedded, "not-run") });
        const ending = await new Promise<Ending | undefined>(resolve => { finishRefinement = resolve; });
        finishRefinement = undefined;
        this.post(ending === "complete" || ending === "error" ? { id: job.id, stage: ending }
          : { id: job.id, stage: "refined", result: conformer(REFINED, "converged") });
      }
    }
    this.running = false;
  }
}

function conformer(coords: number[], status: string) {
  return {
    originalAtomCount: coords.length / 3, warnings: [], embed: { status: "ok" },
    mapping: { coords3dByOriginalAtom: Float64Array.from(coords) },
    engine: { name: "rdkit-wasm", version: "test" }, forceField: { name: "MMFF94s", status }
  } as unknown as NonNullable<ConformerWorkResponse["result"]>;
}

type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

async function eventually(check: () => void, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
}
const settle = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

function pointer(target: Element, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: "mouse" } });
  target.dispatchEvent(event);
}

/** The flattened molecule, with ids replaced by their places and the model's clock time blanked. */
function fingerprint(document: ChemDraftDocument): string {
  const molecule = getSelectedMolecule(document)!;
  let text = JSON.stringify(molecule).replace(/"updatedAt":"[^"]*"/g, '"updatedAt":"(time)"');
  const ids = [molecule.id, ...molecule.atoms.map(atom => atom.id), ...molecule.bonds.map(bond => bond.id)];
  ids.forEach((id, index) => { text = text.split(JSON.stringify(id)).join(`"#${index}"`); });
  return text;
}

describe("pulling while Spin 3D is still refining", () => {
  let container: HTMLDivElement;
  let root: Root;
  let mounted: ChemDraftDocument;
  let actEnvironment: boolean | undefined;
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };
  beforeAll(async () => {
    installDomRdkitLoader();
    installDomRdkitLoader(setRdkitModuleLoader);
    rdkit = await ensureRdkit();
    stand.create = () => new StandInWorker();
  }, 60_000);
  afterAll(() => resetRdkitForTesting());
  beforeEach(() => {
    actEnvironment = (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    vi.mocked(invoke).mockImplementation(async name =>
      name === "engine3d_status" ? { available: true, source: "bundled", logEnabled: false } : undefined);
    window.history.replaceState(null, "", "/?agentBridge=1");
    stand.client = undefined;
    stand.handlers = [];
    stand.inPage = undefined;
    noRdkit = false;
    embedded = EMBEDDED;
    finishRefinement = undefined;
  });
  afterEach(async () => {
    await unmount();
    // Let a job a test left running end, so the next test starts on a free worker.
    finishRefinement?.();
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    Element.prototype.setPointerCapture = captureMethods.set;
    Element.prototype.releasePointerCapture = captureMethods.release;
    Element.prototype.hasPointerCapture = captureMethods.has;
    vi.unstubAllGlobals();
    setSpinAtomPullOptionsForTesting();
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
  });

  async function unmount() {
    if (!container?.isConnected) return;
    await act(async () => root.unmount());
    container.remove();
  }

  const worker = () => stand.workers.at(-1) as StandInWorker;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const overlay = () => container.querySelector<SVGSVGElement>("[data-spin3d-overlay]");
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const rect = (): DOMRect => {
    const { width, height } = mounted.pages[0];
    return { x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({}) };
  };
  const escape = () => act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Escape", bubbles: true, cancelable: true
  })));
  /** What the overlay drew last: its coordinates, and each atom on the page. */
  const drawn = () => {
    const [coords, pairs, quat, placement] = vi.mocked(projectSpin).mock.calls.at(-1)!;
    return { coords: Array.from(coords), quat: { ...quat }, atoms: projectSpin(coords, pairs, quat, placement).atoms };
  };

  /** Opens Spin 3D on pentane with no stored shape: the stand-in embeds, then stays inside the refinement. */
  async function openSpin() {
    const fake = fakeEngineTransport();
    setSpinAtomPullOptionsForTesting({ transport: fake.transport, engineStatus: async () => undefined });
    mounted = insertNativeMolfileMolecule(createPhase4Document(), { x: 300, y: 300 }, PENTANE, "molfile-v2000");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: mounted, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true
    })));
    container.querySelector<HTMLElement>(".page")!.getBoundingClientRect = rect;
    await command("structure.spin3d");
    await eventually(() => expect(overlay()).toBeTruthy());
    await eventually(() => expect(finishRefinement).toBeDefined());
    const svg = overlay()!;
    svg.getBoundingClientRect = rect;
    return { svg, fake };
  }

  async function end(ending: Ending = "refined") {
    await act(async () => finishRefinement!(ending));
    await settle(20);
  }

  async function refine() {
    await end();
    await eventually(() => expect(drawn().coords).toEqual(REFINED));
  }

  async function flatten(svg: Element) {
    await act(async () => {
      pointer(svg, "pointerdown", 20, 20);
      pointer(svg, "pointerup", 20, 20);
    });
    await eventually(() => expect(overlay()).toBeNull());
    return fingerprint(snapshot());
  }

  const lit = () => container.querySelector("[data-spin3d-lit-atom]")?.getAttribute("data-spin3d-lit-atom");
  const hover = (svg: Element, atom: number) => act(async () => {
    const at = drawn().atoms[atom]!;
    pointer(svg, "pointermove", at.sx, at.sy);
  });
  const frame = () => act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  /** A press at a point, a drag to the right and a release, while nothing is waited for. */
  async function drag(svg: Element, x: number, y: number) {
    await act(async () => {
      pointer(svg, "pointerdown", x, y);
      for (let step = 1; step <= 5; step += 1) pointer(svg, "pointermove", x + 12 * step, y);
      pointer(svg, "pointerup", x + 60, y);
    });
    await frame();
  }

  /** While a refinement is out, the last atom does not light, and a press on it turns at once. */
  async function expectOnlyTurning(svg: Element) {
    await hover(svg, 4);
    expect(lit()).toBeUndefined();
    expect((svg as SVGSVGElement).style.cursor).toBe("var(--cd-cursor-rotate)");
    const turned = drawn().quat;
    const grab = drawn().atoms[4]!;
    await drag(svg, grab.sx, grab.sy);
    expect(drawn().quat).not.toEqual(turned);
    expect(worker().jobs).not.toContain("place-hydrogens");
  }

  /** Once it has ended, the atom lights and a drag on it pulls. */
  async function expectPulling(svg: Element, fake: ReturnType<typeof fakeEngineTransport>) {
    await hover(svg, 0);
    expect(lit()).toBe("0");
    const before = drawn().coords;
    const grab = drawn().atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await act(async () => pointer(svg, "pointermove", grab.sx, grab.sy - 30));
    await eventually(() => expect(fake.types()).toContain("updateDrag"));
    await eventually(() => expect(drawn().coords).not.toEqual(before));
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy - 30));
    await eventually(() => expect(fake.types()).toContain("endDrag"));
    await settle(50);
  }

  it("never leaves a press waiting when no refined shape comes and RDKit did not load in the worker", async () => {
    noRdkit = true;
    const { svg, fake } = await openSpin();
    await expectOnlyTurning(svg);
    // Fast mode, or a refinement that threw: the worker's last word is "complete", with no shape.
    await end("complete");
    await hover(svg, 0);
    expect(lit()).toBe("0");
    const turned = drawn().quat;
    const grab = drawn().atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(status()).toContain("hydrogens could not be placed"));
    // The press that found out turns the molecule.
    await act(async () => {
      pointer(svg, "pointermove", grab.sx + 60, grab.sy);
      pointer(svg, "pointerup", grab.sx + 60, grab.sy);
    });
    await frame();
    expect(drawn().quat).not.toEqual(turned);
    expect(fake.requests).toHaveLength(0);
  }, 120_000);

  it.each(["refined", "complete", "error"] as const)(
    "offers pulling once the refinement has ended with \"%s\", and only turning before", async ending => {
      const { svg, fake } = await openSpin();
      await expectOnlyTurning(svg);
      // Nothing is queued behind the refinement to find its end.
      expect(worker().jobs.filter(job => job !== "warmup")).toEqual(["generate"]);
      await end(ending);
      await expectPulling(svg, fake);
      expect(worker().terminated).toBe(false);
    }, 120_000);

  it("stays with turning while a crashed worker's retry refines, and offers pulling when that ends", async () => {
    const { svg, fake } = await openSpin();
    const first = worker();
    embedded = RETRIED;
    await act(async () => first.crash());
    await eventually(() => expect(drawn().coords).toEqual(RETRIED));
    expect(worker()).not.toBe(first);
    await expectOnlyTurning(svg);
    await end("complete");
    await expectPulling(svg, fake);
  }, 120_000);

  it.each(["refines", "throws"] as const)(
    "stays with turning through the in-page fallback after a second crash, and offers pulling once it %s", async outcome => {
      let answer!: () => void;
      stand.inPage = () => new Promise((resolve, reject) => {
        answer = () => outcome === "throws" ? reject(new Error("no conformer")) : resolve({
          embedded: conformer(RETRIED, "not-run"), refineFromEmbedded: () => conformer(REFINED, "converged")
        });
      });
      const { svg, fake } = await openSpin();
      await act(async () => worker().crash());
      await eventually(() => expect(finishRefinement).toBeDefined());
      finishRefinement = undefined;
      await act(async () => worker().crash());
      await eventually(() => expect(answer).toBeDefined());
      await expectOnlyTurning(svg);
      expect(fake.requests).toHaveLength(0);
      await act(async () => answer());
      if (outcome === "refines") await eventually(() => expect(drawn().coords).toEqual(REFINED));
      else await eventually(() => expect(status()).toContain("no conformer"));
      await settle(50);
      await expectPulling(svg, fake);
    }, 120_000);

  it("keeps a shape a pull has shown, whatever shape comes after it", async () => {
    const { svg, fake } = await openSpin();
    await refine();
    await expectPulling(svg, fake);
    const pulled = drawn().coords;
    const handlers = stand.handlers.at(-1) as ConformerStageHandlers;
    await act(async () => handlers.onEmbedded(conformer(RETRIED, "not-run")));
    await act(async () => handlers.onRefined(conformer(REFINED, "converged")));
    await settle(50);
    expect(drawn().coords).toEqual(pulled);
  }, 120_000);

  it("turns by a press on an atom during the refinement as by one beside the molecule, to the same drawing", async () => {
    const results: string[] = [];
    for (const onAtom of [false, true]) {
      const { svg, fake } = await openSpin();
      const atom = drawn().atoms[4]!;
      const molecule = getSelectedMolecule(mounted)!;
      // Inside the rotate area, clear of every atom.
      const at = onAtom ? { x: atom.sx, y: atom.sy } : { x: drawn().atoms[2]!.sx, y: molecule.y + molecule.height + 30 };
      const turned = drawn().quat;
      await act(async () => pointer(svg, "pointerdown", at.x, at.y));
      await act(async () => pointer(svg, "pointermove", at.x + 25, at.y + 10));
      await frame();
      expect(drawn().quat).not.toEqual(turned);
      // A turn begun before the end stays a turn.
      await refine();
      const halfway = drawn().quat;
      await act(async () => pointer(svg, "pointermove", at.x + 50, at.y + 20));
      await act(async () => pointer(svg, "pointerup", at.x + 50, at.y + 20));
      await frame();
      expect(drawn().quat).not.toEqual(halfway);
      expect(drawn().coords).toEqual(REFINED);
      expect(fake.requests).toHaveLength(0);
      expect(worker().jobs).not.toContain("place-hydrogens");
      results.push(await flatten(svg));
      await unmount();
    }
    expect(results[1]).toBe(results[0]);
  }, 120_000);

  it("stops the refinement by a flatten or Esc during it, as without pulling", async () => {
    for (const close of ["flatten", "Esc"] as const) {
      const { svg, fake } = await openSpin();
      const used = worker();
      const grab = drawn().atoms[0]!;
      await act(async () => {
        pointer(svg, "pointerdown", grab.sx, grab.sy);
        pointer(svg, "pointerup", grab.sx, grab.sy);
      });
      if (close === "flatten") await flatten(svg);
      else await escape();
      expect(overlay()).toBeNull();
      await settle(CONFORMER_CANCEL_GRACE_MS + 400);
      expect(used.terminated).toBe(true);
      expect(worker()).not.toBe(used);
      expect(fake.requests).toHaveLength(0);
      expect(worker().jobs).not.toContain("place-hydrogens");
      finishRefinement = undefined;
      await unmount();
    }
  }, 120_000);
});

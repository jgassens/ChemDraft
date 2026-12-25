// @vitest-environment jsdom
// A pull pressed while Spin 3D's refinement still runs, in the real window with the real conformer client.
// The worker is a stand-in that behaves as the real one does: one job at a time, and a running job can't be
// interrupted, so a cancel for it is heard only afterwards. A pull must neither stop the refinement (the
// client would terminate the worker after 750 ms and take the pull's hydrogens with it) nor change anything
// by being pressed.
import { invoke } from "@tauri-apps/api/core";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../MainWindow";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import { CONFORMER_CANCEL_GRACE_MS } from "../conformerClient";
import type { ConformerWorkRequest, ConformerWorkResponse } from "../conformerWorker";
import { createPhase4Document, getSelectedMolecule, insertNativeMolfileMolecule } from "../documentWorkflow";
import { projectSpin } from "../interaction/spinOverlay";
import { installDomRdkitLoader } from "../testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "../window-manager";
import { fakeEngineTransport } from "./atomPullTestKit";
import { setSpinAtomPullOptionsForTesting, SPIN_PULL_WAIT_STATUS } from "./spinAtomPull";

const stand = vi.hoisted(() => ({
  workers: [] as { terminated: boolean; jobs: string[] }[],
  create: undefined as undefined | (() => unknown)
}));

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@tauri-apps/api/core", async original => ({ ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn() }));
vi.mock("../conformerClient", async original => {
  const actual = await original<typeof import("../conformerClient")>();
  let client: ReturnType<typeof actual.createConformerWorkerClient> | undefined;
  return { ...actual, getConformerWorkerClient: () => client ??= actual.createConformerWorkerClient(() => stand.create!() as Worker) };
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

let rdkit: RdkitMinimalModule;
/** Ends the running generate's refinement; until then the worker is inside it. */
let finishRefinement: (() => void) | undefined;

/** The conformer worker: a queue, one job at a time, and nothing reaches a job that runs. */
class StandInWorker {
  terminated = false;
  /** Every job started, by kind. */
  jobs: string[] = [];
  private queue: ConformerWorkRequest[] = [];
  private running = false;
  private listeners = new Set<(event: { data: ConformerWorkResponse }) => void>();
  constructor() { stand.workers.push(this); }
  addEventListener(type: string, listener: (event: { data: ConformerWorkResponse }) => void) {
    if (type === "message") this.listeners.add(listener);
  }
  removeEventListener(_type: string, listener: (event: { data: ConformerWorkResponse }) => void) {
    this.listeners.delete(listener);
  }
  terminate() { this.terminated = true; this.queue = []; }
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
        this.post({ id: job.id, stage: "hydrogens", hydrogens: placeHydrogensOnShape(rdkit, job.molfile!, job.shape!) });
      } else if (job.kind === "generate") {
        this.post({ id: job.id, stage: "started" });
        this.post({ id: job.id, stage: "embedded", result: conformer(EMBEDDED, "not-run") });
        await new Promise<void>(resolve => { finishRefinement = resolve; });
        finishRefinement = undefined;
        this.post({ id: job.id, stage: "refined", result: conformer(REFINED, "converged") });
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

  const worker = () => stand.workers.at(-1)!;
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
    return { coords: Array.from(coords), atoms: projectSpin(coords, pairs, quat, placement).atoms };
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

  async function refine() {
    await act(async () => finishRefinement!());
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

  it("waits out a refinement longer than the cancel grace, then pulls on the refined shape", async () => {
    const { svg, fake } = await openSpin();
    const used = worker();
    const grab = drawn().atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await act(async () => pointer(svg, "pointermove", grab.sx, grab.sy - 30));
    await eventually(() => expect(status()).toBe(SPIN_PULL_WAIT_STATUS));
    await settle(CONFORMER_CANCEL_GRACE_MS + 400);
    expect(used.terminated).toBe(false);
    expect(used.jobs).not.toContain("place-hydrogens");
    expect(fake.requests).toHaveLength(0);
    expect(drawn().coords).toEqual(EMBEDDED);
    await act(async () => finishRefinement!());
    await eventually(() => expect(fake.types()).toContain("updateDrag"));
    await eventually(() => expect(drawn().coords[1]).toBeGreaterThan(0.5));
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy - 30));
    await eventually(() => expect(fake.types()).toContain("endDrag"));
    await settle(50);
    // The refined shape, with the pulled atom moved and nothing else.
    expect(drawn().coords.slice(3)).toEqual(REFINED.slice(3));
    expect(drawn().coords[1]).toBeGreaterThan(0.5);
    expect(used.terminated).toBe(false);
    expect(status()).not.toContain("isn't available");
  }, 120_000);

  it.each(["after", "during"] as const)(
    "changes nothing by a click without a drag: flatten %s the refinement is the flatten without a click", async when => {
      const results: string[] = [];
      for (const click of [false, true]) {
        const { svg, fake } = await openSpin();
        const used = worker();
        if (click) {
          const grab = drawn().atoms[4]!;
          await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
          await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy));
          await settle(100);
        }
        if (when === "after") {
          await refine();
          // The click's opening goes on, on the refined shape, and shows nothing.
          await settle(300);
          expect(drawn().coords).toEqual(REFINED);
          expect(fake.types().includes("createSession")).toBe(click);
          results.push(await flatten(svg));
        } else {
          results.push(await flatten(svg));
          // The flatten stops the refinement, as ever; nothing of the pull is left to run.
          await settle(CONFORMER_CANCEL_GRACE_MS + 400);
          expect(used.terminated).toBe(true);
          expect(fake.requests).toHaveLength(0);
          expect(worker().jobs).not.toContain("place-hydrogens");
          finishRefinement = undefined;
        }
        expect(fake.types()).not.toContain("beginDrag");
        await unmount();
      }
      expect(results[1]).toBe(results[0]);
    }, 120_000);

  it("pulls at once on the next press after a release during the wait", async () => {
    const { svg, fake } = await openSpin();
    const grab = drawn().atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy));
    await refine();
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await settle(100);
    expect(fake.types()).not.toContain("beginDrag");
    const jobs = worker().jobs.length;
    const again = drawn().atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", again.sx, again.sy));
    await act(async () => pointer(svg, "pointermove", again.sx, again.sy - 30));
    await eventually(() => expect(fake.types()).toContain("updateDrag"));
    expect(worker().jobs).toHaveLength(jobs);
    await act(async () => pointer(svg, "pointerup", again.sx, again.sy - 30));
  }, 120_000);

  it("leaves nothing behind after Esc during the wait", async () => {
    const { svg, fake } = await openSpin();
    const used = worker();
    const jobs = used.jobs.length;
    const grab = drawn().atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await settle(100);
    // The first Esc drops the press; the second closes the view.
    await escape();
    expect(overlay()).toBeTruthy();
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy));
    await escape();
    expect(overlay()).toBeNull();
    await settle(CONFORMER_CANCEL_GRACE_MS + 600);
    expect(used.terminated).toBe(true);
    expect(fake.requests).toHaveLength(0);
    // Neither the terminated worker nor the one that replaced it ran a job of the pull's.
    expect(used.jobs.slice(jobs)).toEqual([]);
    expect(worker()).not.toBe(used);
    expect(worker().jobs).not.toContain("place-hydrogens");
    expect(status()).not.toContain("isn't available");
  }, 120_000);
});

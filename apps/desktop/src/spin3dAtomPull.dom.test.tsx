// @vitest-environment jsdom
// Pulling an atom in Spin 3D, in the real window: a press on an atom pulls it (no hover needed, and an
// atom drawn outside the rotate area pulls instead of flattening), empty space turns the molecule, a
// molecule pulling can't take (a metal) turns and says why once, Esc, a lost capture, a second pointer
// and a flatten during the settle go as they should, a flatten without a pull is exactly the one before
// pulling existed, and the view ending the pull's session. Then commit 7cd55d72b's hard pulls on the
// real engine module, through this path: the flattened drawing keeps its configuration and nothing drawn
// is mirrored (the engine now holds those centers itself, so it returns no mirrored frame to refuse), and
// a pull of Tröger's base that the engine does turn a nitrogen over in, which the window refuses.
import { invoke } from "@tauri-apps/api/core";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import type { Engine3DCoordinate } from "@chemdraft/engine3d-api";
import { perceiveDoubleBondStereoFromMolfile, perceiveStereoCentersFromMolfile } from "@chemdraft/ocl-adapter";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { readFileSync, writeFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "./MainWindow";
import { type AtomPullTrace } from "./atomPull/atomPullController";
import { directHydrogenPlacer, fakeEngineTransport } from "./atomPull/atomPullTestKit";
import { setSpinAtomPullOptionsForTesting } from "./atomPull/spinAtomPull";
import { writeClipboardText } from "./clipboard";
import { attachSpin3dModelFromConformer, createPhase4Document, getSelectedMolecule, insertNativeMolfileMolecule,
  spin3dModelCoordsForMolecule, validSpin3dModelFor } from "./documentWorkflow";
import { createEngine3dModuleTransport } from "./engine3dWasm/engine3dModuleHost";
import { createEngine3dNodeWorkerFactory } from "./engine3dWasm/engine3dNodeWorker";
import { engine3dCoordsInAtomOrder, type Engine3dSidecarSessionOutput, type Engine3dTransport } from "./engine3dSidecar";
import { quatFromAxisAngle, quatToViewMatrix, rotateVectorByQuat, type Quaternion } from "./interaction/rotation3d";
import { medianBondLength3d, orientedOverlayScale, projectSpin, spinJoinedBondFragments } from "./interaction/spinOverlay";
import { serializeSpin3dMolfile } from "./interaction/spin3dStereo";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { DOM_COMMAND_EVENT } from "./window-manager";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./clipboard", async original => ({ ...await original<typeof import("./clipboard")>(), writeClipboardText: vi.fn() }));
vi.mock("@tauri-apps/api/core", async original => ({ ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn() }));
// What the overlay draws: every projection it makes, with the coordinates and orientation it drew.
vi.mock("./interaction/spinOverlay", async original => {
  const actual = await original<typeof import("./interaction/spinOverlay")>();
  // `spinJoinedBondFragments` is called by the overlay's own render only: its count shows the window rendered.
  return { ...actual, projectSpin: vi.fn(actual.projectSpin), spinJoinedBondFragments: vi.fn(actual.spinJoinedBondFragments) };
});
// jsdom rewrites import.meta.url, so load the same
// vendored glue and wasm bytes by filesystem path.
vi.mock("@chemdraft/avogadro3d-adapter/node", async () => {
  const { readFileSync: read } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const { resolve } = await import("node:path");
  const adapter = await import("@chemdraft/avogadro3d-adapter");
  type Factory = Parameters<typeof adapter.createAvogadro3dSession>[0];
  let cached: Factory | undefined;
  const nodeAvogadro3dModuleFactory = (): Factory => {
    if (cached) return cached;
    const vendor = resolve("packages/avogadro3d-adapter/vendor");
    const glue = resolve(vendor, "avogadro3d.js");
    const wasm = resolve(vendor, "avogadro3d.wasm");
    const wasmBinary = new Uint8Array(read(wasm));
    const factory = new Function("require", "__dirname", `${read(glue, "utf8")}\n;return initAvogadro3dModule;`)(
      createRequire(glue), vendor
    ) as (options?: Record<string, unknown>) => ReturnType<Factory>;
    cached = ((options = {}) => factory({ ...options, locateFile: () => wasm, wasmBinary })) as Factory;
    return cached;
  };
  return {
    nodeAvogadro3dModuleFactory,
    createNodeAvogadro3dSession: (switches: Parameters<typeof adapter.createAvogadro3dSession>[1] = {}) =>
      adapter.createAvogadro3dSession(nodeAvogadro3dModuleFactory(), switches)
  };
});

type AtomRow = [element: string, x: number, y: number];
type BondRow = [from: number, to: number, order: number, stereo?: number];
type Vec = [number, number, number];

function molfile(atoms: AtomRow[], bonds: BondRow[]): string {
  const n = (value: number) => String(value).padStart(3);
  const c = (value: number) => value.toFixed(4).padStart(10);
  return ["pull", "  test", "", `${n(atoms.length)}${n(bonds.length)}  0  0  1  0  0  0  0  0999 V2000`,
    ...atoms.map(([element, x, y]) => `${c(x)}${c(y)}${c(0)} ${element.padEnd(3)} 0${"  0".repeat(11)}`),
    ...bonds.map(([from, to, order, stereo]) => `${n(from)}${n(to)}${n(order)}${n(stereo ?? 0)}`), "M  END", ""].join("\n");
}

/** Pentane, an all-anti zigzag: no stereo, so pulling checks it with the reference the flatten builds. */
const PENTANE = molfile([["C", 0, 0], ["C", 1.3, 0.75], ["C", 2.6, 0], ["C", 3.9, 0.75], ["C", 5.2, 0]],
  [[1, 2, 1], [2, 3, 1], [3, 4, 1], [4, 5, 1]]);
const PENTANE_SEED = [0, 0, 0, 1.27, 0.87, 0, 2.54, 0, 0, 3.81, 0.87, 0, 5.08, 0, 0];

/** L-alanine's heavy atoms: CA, N, C(=O), =O, -OH, CH3 (commit 7cd55d72b's cases, with their seeds). */
const alanineHeavy: AtomRow[] = [["C", 0, 0], ["N", 1.3, -0.75], ["C", -1.3, -0.75], ["O", -1.3, -2.25], ["O", -2.6, 0], ["C", 0, 1.5]];
const alanineBonds: BondRow[] = [[1, 2, 1], [1, 3, 1], [3, 4, 2], [3, 5, 1]];
const buteneHeavy: AtomRow[] = [["C", -0.75, 0], ["C", 0.75, 0], ["C", -1.5, 1.3], ["C", 1.5, -1.3]];
const buteneBonds: BondRow[] = [[1, 2, 2], [1, 3, 1], [2, 4, 1]];

interface PullCase {
  name: string;
  molfile: string;
  seed: number[];
  /** The dragged atom, and the drag's direction on screen in degrees, counterclockwise from +x. */
  atom: number;
  degrees: number;
  /** The stereocenter's ligands (atom 0 is the center), or a double bond 0=1 with ligands 2 and 3. */
  center?: number[];
}

const CASES: PullCase[] = [
  {
    name: "L-alanine, every H drawn: pull the alpha H through the carbon",
    molfile: molfile([...alanineHeavy, ["H", 0, -1.5], ["H", 2.6, 0], ["H", 1.3, -2.25], ["H", -3.9, -0.75],
      ["H", -1.5, 1.5], ["H", 1.5, 1.5], ["H", 0, 3]],
    [...alanineBonds, [1, 6, 1], [1, 7, 1, 1], [2, 8, 1], [2, 9, 1], [5, 10, 1], [6, 11, 1], [6, 12, 1], [6, 13, 1]]),
    seed: [-0.3425, 0.3789, 0.1215, -1.3884, 0.4124, -0.8551, 1.0058, 0.2234, -0.4946, 1.1185, 0.1377, -1.76, 2.1024, 0.1777,
      0.3543, -0.5615, -0.8179, 1.0266, -0.3898, 1.3306, 0.719, -1.6587, 1.3975, -1.0744, -1.0968, -0.1166, -1.7191, 3.0391,
      0.3005, -0.0426, 0.3394, -1.4882, 1.0668, -1.3779, -1.4769, 0.6165, -0.7895, -0.4591, 2.0411],
    atom: 6, degrees: 270, center: [1, 2, 5, 6]
  },
  {
    name: "L-alanine, implicit H: pull the alpha carbon",
    molfile: molfile(alanineHeavy, [...alanineBonds, [1, 6, 1, 1]]),
    seed: [-0.2828, 0.3448, -0.3682, -0.4957, 1.3193, 0.6575, 1.0878, -0.1992, -0.4308, 1.3763, -1.0734, -1.3112, 2.1152,
      0.1764, 0.4167, -1.257, -0.7931, -0.1766],
    atom: 0, degrees: 270, center: [1, 2, 5]
  },
  {
    name: "E-2-butene, every H drawn: pull a methyl carbon across",
    molfile: molfile([...buteneHeavy, ["H", -1.5, -1.3], ["H", 1.5, 1.3], ["H", -3, 1.3], ["H", -1, 2.6], ["H", -2.6, 2.2],
      ["H", 3, -1.3], ["H", 1, -2.6], ["H", 2.6, -2.2]],
    [...buteneBonds, [1, 5, 1], [2, 6, 1], [3, 7, 1], [3, 8, 1], [3, 9, 1], [4, 10, 1], [4, 11, 1], [4, 12, 1]]),
    seed: [-0.4614, 0.3828, -0.6006, 0.4348, -0.2941, 0.1121, -1.8907, -0.1014, -0.5222, 1.8581, 0.1139, 0.0917, -0.1901,
      1.2262, -1.1992, 0.1262, -1.1477, 0.711, -2.5456, 0.4422, -1.218, -2.1868, 0.0207, 0.5408, -1.8323, -1.1978, -0.7148,
      2.216, 0.0913, -0.9648, 2.4773, -0.6402, 0.6291, 1.9945, 1.1041, 0.5699],
    atom: 2, degrees: 60
  },
  {
    name: "E-2-butene, implicit H: pull an alkene carbon",
    molfile: molfile(buteneHeavy, buteneBonds),
    seed: [0.4375, -0.1128, -0.3978, -0.4672, 0.1612, 0.5377, 1.8819, -0.1249, -0.1162, -1.8994, 0.1415, 0.1257],
    atom: 0, degrees: 0
  }
];

const at = (coords: ArrayLike<number>, i: number): Vec => [coords[3 * i], coords[3 * i + 1], coords[3 * i + 2]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The test's own reading of a shape (as in 7cd55d72b): signed volumes of a center, or the side of a double bond. */
function handedness({ center }: PullCase, coords: ArrayLike<number>): number[] {
  if (center) {
    const [a, b, c, d] = center.map(i => {
      const v = sub(at(coords, i), at(coords, 0));
      const length = Math.hypot(...v);
      return v.map(x => x / length) as Vec;
    });
    const volume = (x: Vec, y: Vec, z: Vec) => dot(cross(x, y), z);
    return (d ? [volume(a, b, c), -volume(a, b, d), volume(a, c, d), -volume(b, c, d)] : [volume(a, b, c)]).map(Math.sign);
  }
  const axis = sub(at(coords, 1), at(coords, 0));
  const side = (end: number, ligand: number) => cross(axis, sub(at(coords, ligand), at(coords, end)));
  return [Math.sign(dot(side(0, 2), side(1, 3)))];
}
const isMirrored = (pull: PullCase, coords: ArrayLike<number>) => {
  const drawn = handedness(pull, pull.seed);
  return handedness(pull, coords).every((sign, i) => sign === -drawn[i]);
};

/** What the drawing states: CIP descriptors of its centers and double bonds, read from its own atoms. */
function descriptors(molecule: MoleculeObject): string {
  const source = serializeSpin3dMolfile(molecule);
  return JSON.stringify({
    centers: perceiveStereoCentersFromMolfile(source).map(center => center.descriptor ?? null),
    doubleBonds: perceiveDoubleBondStereoFromMolfile(source)
  });
}

const identity = quatFromAxisAngle([1, 0, 0], 0);
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

/** Waits for an outcome, never for time; generous, for a loaded machine. */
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

function pointer(target: Element, type: string, x: number, y: number, options: { pointerId?: number; button?: number } = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: options.button ?? 0,
    buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: options.pointerId ?? 1 }, isPrimary: { value: true }, pointerType: { value: "mouse" } });
  target.dispatchEvent(event);
}

/** The real module transport, recording every request type sent and every coordinate frame returned. */
function recordingTransport() {
  const inner = createEngine3dModuleTransport({ workerFactory: createEngine3dNodeWorkerFactory(), log: () => {} });
  const requests: { type: string; requestId: string }[] = [];
  const answered = new Set<string>();
  const frames: Record<string, Engine3DCoordinate>[] = [];
  const sent = (lines: readonly string[]) => requests.push(...lines.map(line => JSON.parse(line) as (typeof requests)[number]));
  const received = <T extends Engine3dSidecarSessionOutput>(output: T): T => {
    for (const line of output.stdoutLines) {
      const message = JSON.parse(line) as { type?: string; requestId?: string; coords3dByAtomId?: Record<string, Engine3DCoordinate> };
      if (message.coords3dByAtomId) frames.push(message.coords3dByAtomId);
      if (message.type === "response" && message.requestId) answered.add(message.requestId);
    }
    return output;
  };
  const transport: Engine3dTransport = {
    async start(lines, options) {
      sent(lines);
      const started = await inner.start(lines, options);
      received(started.output);
      return started;
    },
    send: async (handle, lines) => { sent(lines); return received(await inner.send(handle, lines)); },
    poll: async handle => received(await inner.poll(handle)),
    stop: async handle => received(await inner.stop(handle)),
    busy: handle => inner.busy(handle)
  };
  return {
    transport,
    frames,
    requests,
    count: (type: string) => requests.filter(request => request.type === type && answered.has(request.requestId)).length,
    idle: () => requests.every(request => answered.has(request.requestId)),
    holdsADrag: () => {
      const types = requests.map(request => request.type);
      return types.lastIndexOf("beginDrag") > types.lastIndexOf("endDrag") && !types.includes("dispose");
    }
  };
}

/**
 * The flattened molecule, every byte, but with each id replaced by its place and the stored model's
 * `updatedAt` clock time blanked, so two runs that flatten the same way compare equal.
 */
function fingerprint(document: ChemDraftDocument): string {
  const molecule = getSelectedMolecule(document)!;
  let text = JSON.stringify(molecule).replace(/"updatedAt":"[^"]*"/g, '"updatedAt":"(time)"');
  const ids = [molecule.id, ...molecule.atoms.map(atom => atom.id), ...molecule.bonds.map(bond => bond.id)];
  ids.forEach((id, index) => { text = text.split(JSON.stringify(id)).join(`"#${index}"`); });
  return text;
}

const BASELINE = "apps/desktop/src/atomPull/__fixtures__/spinFlattenWithoutPull.json";

describe("pulling an atom in Spin 3D", () => {
  let container: HTMLDivElement;
  let root: Root;
  let mounted: ChemDraftDocument;
  let zoom = 1;
  let actEnvironment: boolean | undefined;
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };
  beforeAll(async () => {
    installDomRdkitLoader();
    installDomRdkitLoader(setRdkitModuleLoader);
    await ensureRdkit();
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
    vi.mocked(writeClipboardText).mockReset().mockResolvedValue(true);
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    zoom = 1;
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
    setSpinAtomPullOptionsForTesting();
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
  });

  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const overlay = () => container.querySelector<SVGSVGElement>("[data-spin3d-overlay]");
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  const rect = (): DOMRect => {
    const { width, height } = mounted.pages[0];
    return { x: 0, y: 0, left: 0, top: 0, width: width * zoom, height: height * zoom,
      right: width * zoom, bottom: height * zoom, toJSON: () => ({}) };
  };
  const escape = () => act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Escape", bubbles: true, cancelable: true
  })));
  /** The coordinates and orientation the overlay drew last. */
  const drawn = () => {
    const call = vi.mocked(projectSpin).mock.calls.at(-1)!;
    return { coords: Float64Array.from(call[0]), quat: { ...call[2] } as Quaternion };
  };

  function modeled(source: string, seed: readonly number[], orientation: Quaternion = identity, change?: (m: MoleculeObject) => MoleculeObject) {
    let document = insertNativeMolfileMolecule(createPhase4Document(), { x: 300, y: 300 }, source, "molfile-v2000");
    if (change) {
      const molecule = getSelectedMolecule(document)!;
      const changed = change(molecule);
      document = { ...document, pages: document.pages.map(page => ({
        ...page, objects: page.objects.map(object => object.id === molecule.id ? changed : object)
      })) };
    }
    return attachSpin3dModelFromConformer(document, getSelectedMolecule(document)!.id, {
      coords3d: Float64Array.from(seed), orientation
    });
  }

  async function mount(document: ChemDraftDocument) {
    mounted = document;
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: document, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true
    })));
    container.querySelector<HTMLElement>(".page")!.getBoundingClientRect = rect;
  }

  async function openSpin(): Promise<SVGSVGElement> {
    await command("structure.spin3d");
    await eventually(() => expect(overlay()).toBeTruthy());
    const svg = overlay()!;
    svg.getBoundingClientRect = rect;
    return svg;
  }

  /** Where the overlay draws each atom of `coords` (page units), as the window places it. */
  function onPage(document: ChemDraftDocument, coords: ArrayLike<number>, orientation: Quaternion = identity) {
    const molecule = getSelectedMolecule(document)!;
    const ids = molecule.atoms.map(atom => atom.id);
    const pairs: [number, number][] = molecule.bonds.map(bond => [ids.indexOf(bond.fromAtomId), ids.indexOf(bond.toAtomId)]);
    const placement = {
      centerX: molecule.atoms.reduce((sum, atom) => sum + atom.x, 0) / ids.length,
      centerY: molecule.atoms.reduce((sum, atom) => sum + atom.y, 0) / ids.length,
      scale: orientedOverlayScale(molecule.atoms, coords, pairs, quatToViewMatrix(orientation))
    };
    return { atoms: projectSpin(coords, pairs, orientation, placement).atoms, placement, pairs, molecule };
  }

  /** Each atom where the overlay drew it last (page units). */
  const shownAtoms = () => {
    const [coords, pairs, quat, placement] = vi.mocked(projectSpin).mock.calls.at(-1)!;
    return projectSpin(coords, pairs, quat, placement).atoms;
  };
  const lit = () => container.querySelector("[data-spin3d-lit-atom]")?.getAttribute("data-spin3d-lit-atom");
  const hover = (svg: Element, x: number, y: number) => act(async () => pointer(svg, "pointermove", x * zoom, y * zoom));

  /** A fake engine for the pull (the atom goes where it is sent), and what it was asked. */
  async function fakePullEngine() {
    const fake = fakeEngineTransport();
    const traces: AtomPullTrace[] = [];
    setSpinAtomPullOptionsForTesting({
      transport: fake.transport, placeHydrogens: await directHydrogenPlacer(), engineStatus: async () => undefined,
      trace: event => traces.push(event)
    });
    return { fake, traces };
  }

  it("pulls an atom pressed without a hover first, starts the engine only then, and never flattens", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    const before = snapshot();
    expect(fake.requests).toHaveLength(0);
    const { atoms, placement } = onPage(document, PENTANE_SEED);
    const grab = atoms[0]!;
    // No pointermove before the press: nothing hovered.
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(fake.types()).toContain("createSession"));
    for (let step = 1; step <= 5; step += 1) {
      await act(async () => pointer(svg, "pointermove", grab.sx + 6 * step, grab.sy));
    }
    await eventually(() => expect(fake.types()).toContain("updateDrag"));
    await eventually(() => expect(drawn().coords[0]).toBeGreaterThan(PENTANE_SEED[0] + 0.5));
    await act(async () => pointer(svg, "pointerup", grab.sx + 30, grab.sy));
    await eventually(() => expect(fake.types()).toContain("endDrag"));
    await settle(50);
    // The atom followed the pointer in the view plane (the fake engine moves nothing else), and stayed.
    const shown = drawn().coords;
    expect(shown[0] - PENTANE_SEED[0]).toBeGreaterThan(0.5);
    expect(Math.abs(shown[1] - PENTANE_SEED[1])).toBeLessThan(0.05);
    expect(Math.abs(shown[2] - PENTANE_SEED[2])).toBeLessThan(1e-9);
    expect(Array.from(shown.slice(3))).toEqual(PENTANE_SEED.slice(3));
    // On screen it is under the pointer: the overlay's centroid drift was made up.
    const shownOnPage = onPage(document, shown).atoms[0]!;
    expect(placement.scale).toBeGreaterThan(1);
    expect(Math.abs(shownOnPage.sx - (grab.sx + 30))).toBeLessThan(2);
    expect(overlay()).toBeTruthy();
    expect(snapshot()).toEqual(before);
    // Turning keeps the pulled shape.
    const below = { x: atoms[2]!.sx, y: getSelectedMolecule(document)!.y + getSelectedMolecule(document)!.height + 30 };
    await act(async () => {
      pointer(svg, "pointerdown", below.x, below.y);
      pointer(svg, "pointermove", below.x + 40, below.y);
      pointer(svg, "pointerup", below.x + 40, below.y);
    });
    await settle(50);
    expect(Array.from(drawn().coords)).toEqual(Array.from(shown));
  }, 120_000);

  it("pulls an atom drawn outside the rotate area instead of flattening", async () => {
    const { fake } = await fakePullEngine();
    // Long bonds and a zoomed view: the hit radius (half a bond) reaches past the rotate area's margin.
    const document = modeled(PENTANE, PENTANE_SEED, identity, molecule => ({
      ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, x: 300 + (atom.x - 300) * 3, y: 300 + (atom.y - 300) * 3 }))
    }));
    zoom = 4;
    await mount(document);
    const svg = await openSpin();
    const before = snapshot();
    const { atoms, placement, pairs, molecule } = onPage(document, PENTANE_SEED);
    const rightmost = atoms.reduce((best, atom) => atom.sx > best.sx ? atom : best);
    const boxRight = Math.max(molecule.x + molecule.width, ...atoms.map(atom => atom.sx));
    // The margin at 4x zoom is 14 page units (48 CSS px is only 12 there).
    const press = { x: boxRight + 14 + 3, y: rightmost.sy };
    expect(press.x - rightmost.sx).toBeLessThanOrEqual(0.5 * placement.scale * medianBondLength3d(PENTANE_SEED, pairs));
    await act(async () => pointer(svg, "pointerdown", press.x * zoom, press.y * zoom));
    await act(async () => pointer(svg, "pointermove", (press.x + 10) * zoom, press.y * zoom));
    await eventually(() => expect(fake.types()).toContain("beginDrag"));
    await act(async () => pointer(svg, "pointerup", (press.x + 10) * zoom, press.y * zoom));
    await eventually(() => expect(fake.types()).toContain("endDrag"));
    await settle(100);
    expect(overlay()).toBeTruthy();
    expect(snapshot()).toEqual(before);
  }, 120_000);

  it("never flattens by a press on an atom that is not a pull: another button, or while the overlay turns", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED, identity, molecule => ({
      ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, x: 300 + (atom.x - 300) * 3, y: 300 + (atom.y - 300) * 3 }))
    }));
    zoom = 4;
    await mount(document);
    const svg = await openSpin();
    const before = snapshot();
    const { atoms, molecule } = onPage(document, PENTANE_SEED);
    const rightmost = atoms.reduce((best, atom) => atom.sx > best.sx ? atom : best);
    // In the atom's grab area and past the rotate area's margin, as above.
    const press = { x: Math.max(molecule.x + molecule.width, ...atoms.map(atom => atom.sx)) + 17, y: rightmost.sy };
    await act(async () => {
      pointer(svg, "pointerdown", press.x * zoom, press.y * zoom, { button: 2 });
      pointer(svg, "pointerup", press.x * zoom, press.y * zoom, { button: 2 });
    });
    await settle(200);
    expect(overlay()).toBeTruthy();
    // One pointer turns the molecule from empty space; another presses on an atom meanwhile.
    // Under an upper atom of the zigzag, clear of every grab area and inside the rotate area.
    const below = { x: atoms[1]!.sx, y: molecule.y + molecule.height + 10 };
    await act(async () => pointer(svg, "pointerdown", below.x * zoom, below.y * zoom));
    await act(async () => {
      pointer(svg, "pointerdown", press.x * zoom, press.y * zoom, { pointerId: 2 });
      pointer(svg, "pointerup", press.x * zoom, press.y * zoom, { pointerId: 2 });
      pointer(svg, "pointerup", below.x * zoom, below.y * zoom);
    });
    await settle(200);
    expect(overlay()).toBeTruthy();
    expect(snapshot()).toEqual(before);
    expect(fake.requests).toHaveLength(0);
  }, 120_000);

  it("turns the molecule on empty space inside the rotate area and starts no engine", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    const { atoms, molecule } = onPage(document, PENTANE_SEED);
    // Below the chain's middle, inside the box's margin and clear of every atom.
    const press = { x: atoms[2]!.sx, y: molecule.y + molecule.height + 30 };
    expect(Math.min(...atoms.map(atom => Math.hypot(atom.sx - press.x, atom.sy - press.y)))).toBeGreaterThan(25);
    await act(async () => {
      pointer(svg, "pointerdown", press.x, press.y);
      for (let step = 1; step <= 5; step += 1) pointer(svg, "pointermove", press.x + 20 * step, press.y);
      pointer(svg, "pointerup", press.x + 100, press.y);
    });
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    await settle(50);
    expect(overlay()).toBeTruthy();
    const { quat } = drawn();
    expect(Math.abs(quat.w)).toBeLessThan(0.999);
    expect(fake.requests).toHaveLength(0);
  }, 120_000);

  it("turns a molecule with a metal, says why once, and does not try again", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED, identity, molecule => ({
      ...molecule, atoms: molecule.atoms.map((atom, i) => i === 4 ? { ...atom, element: "MgBr", labelLiteral: true } : atom)
    }));
    await mount(document);
    const svg = await openSpin();
    const { atoms } = onPage(document, PENTANE_SEED);
    const grab = atoms[1]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(status()).toContain("Pulling atoms isn't available for this molecule"));
    expect(status()).toContain("metal (Mg)");
    // Nothing lights up, and the cursor is the one for turning.
    await hover(svg, grab.sx, grab.sy);
    expect(lit()).toBeUndefined();
    expect(svg.style.cursor).toBe("var(--cd-cursor-rotate)");
    // That press now turns the molecule.
    await act(async () => {
      for (let step = 1; step <= 5; step += 1) pointer(svg, "pointermove", grab.sx + 20 * step, grab.sy);
      pointer(svg, "pointerup", grab.sx + 100, grab.sy);
    });
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect(Math.abs(drawn().quat.w)).toBeLessThan(0.999);
    expect(overlay()).toBeTruthy();
    expect(fake.requests).toHaveLength(0);
    // The next press on an atom turns at once: no second try, no second message.
    const turned = drawn().quat;
    const again = onPage(document, PENTANE_SEED, turned).atoms[2]!;
    await act(async () => pointer(svg, "pointerdown", again.sx, again.sy));
    await act(async () => {
      for (let step = 1; step <= 5; step += 1) pointer(svg, "pointermove", again.sx, again.sy + 20 * step);
      pointer(svg, "pointerup", again.sx, again.sy + 100);
    });
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect(drawn().quat).not.toEqual(turned);
    expect(fake.requests).toHaveLength(0);
  }, 120_000);

  it("puts a held pull back on the first Esc, keeps the view, and closes it on the second", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    const grab = onPage(document, PENTANE_SEED).atoms[4]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await act(async () => pointer(svg, "pointermove", grab.sx, grab.sy - 40));
    await eventually(() => expect(drawn().coords[13]).toBeGreaterThan(PENTANE_SEED[13] + 0.5));
    await escape();
    await eventually(() => expect(Array.from(drawn().coords)).toEqual(PENTANE_SEED));
    expect(overlay()).toBeTruthy();
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy - 40));
    await escape();
    expect(overlay()).toBeNull();
    await eventually(() => expect(fake.stopped).toBe(true));
  }, 120_000);

  it("settles on a lost capture, and ignores a second pointer during the pull, even outside the rotate area", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    const before = snapshot();
    const grab = onPage(document, PENTANE_SEED).atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await act(async () => pointer(svg, "pointermove", grab.sx + 30, grab.sy));
    await eventually(() => expect(fake.types()).toContain("updateDrag"));
    const pulledQuat = drawn().quat;
    // A second finger: on empty space inside, then outside the rotate area. Neither turns nor flattens.
    await act(async () => {
      pointer(svg, "pointerdown", grab.sx + 60, grab.sy + 60, { pointerId: 2 });
      pointer(svg, "pointermove", grab.sx + 160, grab.sy + 60, { pointerId: 2 });
      pointer(svg, "pointerup", grab.sx + 160, grab.sy + 60, { pointerId: 2 });
      pointer(svg, "pointerdown", 20, 20, { pointerId: 3 });
      pointer(svg, "pointerup", 20, 20, { pointerId: 3 });
    });
    await settle(100);
    expect(overlay()).toBeTruthy();
    expect(drawn().quat).toEqual(pulledQuat);
    expect(fake.types()).not.toContain("endDrag");
    // Something outside the app takes the pointer: that is the release.
    await act(async () => {
      const lost = new MouseEvent("lostpointercapture", { bubbles: true });
      Object.defineProperty(lost, "pointerId", { value: 1 });
      svg.dispatchEvent(lost);
    });
    await eventually(() => expect(fake.types()).toContain("endDrag"));
    await settle(50);
    expect(drawn().coords[0] - PENTANE_SEED[0]).toBeGreaterThan(0.5);
    expect(overlay()).toBeTruthy();
    expect(snapshot()).toEqual(before);
    // A release that arrives after the loss ends nothing a second time, and Undo is free again.
    await act(async () => pointer(svg, "pointerup", grab.sx + 30, grab.sy));
    await settle(50);
    expect(fake.types().filter(type => type === "endDrag")).toHaveLength(1);
    await command("edit.undo");
    expect(overlay()).toBeNull();
    expect(status()).toBe("Spin canceled");
  }, 120_000);

  it("flattens a pull pressed outside during its settle only once settled, and keeps the settled shape", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    const grab = onPage(document, PENTANE_SEED).atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await act(async () => pointer(svg, "pointermove", grab.sx, grab.sy - 30));
    await eventually(() => expect(drawn().coords[1]).toBeGreaterThan(PENTANE_SEED[1] + 0.5));
    fake.hold("endDrag");
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy - 30));
    await eventually(() => expect(fake.types()).toContain("endDrag"));
    await act(async () => {
      pointer(svg, "pointerdown", 20, 20);
      pointer(svg, "pointerup", 20, 20);
    });
    await settle(300);
    // Still settling: nothing flattened yet.
    expect(overlay()).toBeTruthy();
    const settled = drawn().coords;
    // The view is about to close: a press on an atom pulls nothing, and one on empty space turns nothing.
    const turned = drawn().quat;
    const other = shownAtoms()[4]!;
    await act(async () => {
      pointer(svg, "pointerdown", other.sx, other.sy);
      pointer(svg, "pointermove", other.sx, other.sy - 30);
      pointer(svg, "pointerup", other.sx, other.sy - 30);
    });
    const molecule = getSelectedMolecule(document)!;
    const below = { x: shownAtoms()[2]!.sx, y: molecule.y + molecule.height + 30 };
    await act(async () => {
      pointer(svg, "pointerdown", below.x, below.y);
      pointer(svg, "pointermove", below.x + 60, below.y);
      pointer(svg, "pointerup", below.x + 60, below.y);
    });
    await settle(100);
    expect(drawn().quat).toEqual(turned);
    expect(overlay()).toBeTruthy();
    fake.releaseHeld();
    await eventually(() => expect(overlay()).toBeNull());
    const flattened = getSelectedMolecule(snapshot())!;
    const model = validSpin3dModelFor(flattened)!;
    const stored = spin3dModelCoordsForMolecule(model, flattened)!;
    expect(stored[1] - PENTANE_SEED[1]).toBeGreaterThan(0.5);
    expect(Array.from(stored)).toEqual(Array.from(settled));
    expect(fake.types().filter(type => type === "beginDrag")).toHaveLength(1);
  }, 120_000);

  it("drops a flatten waiting for the settle on Esc and keeps the view", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    const before = snapshot();
    const grab = onPage(document, PENTANE_SEED).atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await act(async () => pointer(svg, "pointermove", grab.sx, grab.sy - 30));
    await eventually(() => expect(fake.types()).toContain("updateDrag"));
    fake.hold("endDrag");
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy - 30));
    await eventually(() => expect(fake.types()).toContain("endDrag"));
    await act(async () => {
      pointer(svg, "pointerdown", 20, 20);
      pointer(svg, "pointerup", 20, 20);
    });
    await escape();
    fake.releaseHeld();
    await settle(500);
    expect(overlay()).toBeTruthy();
    expect(snapshot()).toEqual(before);
    // The view takes presses again: a flatten asked now goes through.
    await act(async () => {
      pointer(svg, "pointerdown", 20, 20);
      pointer(svg, "pointerup", 20, 20);
    });
    await eventually(() => expect(overlay()).toBeNull());
  }, 120_000);

  it.each(["zoom", "scroll", "window resize"] as const)(
    "puts the light out on a %s under a resting pointer, until the pointer is heard from again", async change => {
      await fakePullEngine();
      const document = modeled(PENTANE, PENTANE_SEED);
      await mount(document);
      const svg = await openSpin();
      // Where the page is on screen: a scroll or a resize moves it.
      let left = 0;
      svg.getBoundingClientRect = () => ({ ...rect(), left, x: left });
      const atom = shownAtoms()[1]!;
      await hover(svg, atom.sx, atom.sy);
      expect(lit()).toBe("1");
      // Nothing moved: a scroll of something else leaves the light.
      await act(async () => { container.dispatchEvent(new Event("scroll")); });
      expect(lit()).toBe("1");
      if (change === "zoom") {
        zoom = 2;
        await command("view.zoomIn");
      } else {
        left = -40;
        await act(async () => {
          if (change === "scroll") container.dispatchEvent(new Event("scroll"));
          else window.dispatchEvent(new Event("resize"));
        });
      }
      await eventually(() => expect(lit()).toBeUndefined());
      // The next event lights what is under the pointer now.
      await act(async () => pointer(svg, "pointermove", left + atom.sx * zoom, atom.sy * zoom));
      expect(lit()).toBe("1");
    }, 120_000);

  it("is as without pulling in a build without the 3D engine: nothing lights, and a press on an atom turns", async () => {
    const { fake } = await fakePullEngine();
    const engineStatus = vi.fn(async () => ({ available: false, targetTriple: "riscv64gc-unknown-linux-gnu" }) as never);
    setSpinAtomPullOptionsForTesting({ transport: fake.transport, engineStatus });
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    await eventually(() => expect(engineStatus).toHaveBeenCalled());
    const atom = shownAtoms()[1]!;
    await hover(svg, atom.sx, atom.sy);
    expect(lit()).toBeUndefined();
    expect(svg.style.cursor).toBe("var(--cd-cursor-rotate)");
    const turned = drawn().quat;
    await act(async () => {
      pointer(svg, "pointerdown", atom.sx, atom.sy);
      pointer(svg, "pointermove", atom.sx + 60, atom.sy);
      pointer(svg, "pointerup", atom.sx + 60, atom.sy);
    });
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect(drawn().quat).not.toEqual(turned);
    expect(fake.requests).toHaveLength(0);
  }, 120_000);

  it("never flattens another session with a flatten that was waiting for a settle", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    const before = snapshot();
    const grab = onPage(document, PENTANE_SEED).atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await act(async () => pointer(svg, "pointermove", grab.sx, grab.sy - 30));
    await eventually(() => expect(fake.types()).toContain("updateDrag"));
    fake.hold("endDrag");
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy - 30));
    await eventually(() => expect(fake.types()).toContain("endDrag"));
    await act(async () => {
      pointer(svg, "pointerdown", 20, 20);
      pointer(svg, "pointerup", 20, 20);
    });
    // Esc puts the pull back, Esc again closes the view; then Spin 3D is opened anew.
    await escape();
    await escape();
    expect(overlay()).toBeNull();
    const next = await openSpin();
    fake.releaseHeld();
    await settle(500);
    expect(overlay()).toBeTruthy();
    expect(snapshot()).toEqual(before);
    // The new session takes presses: its own flatten works.
    await act(async () => {
      pointer(next, "pointerdown", 20, 20);
      pointer(next, "pointerup", 20, 20);
    });
    await eventually(() => expect(overlay()).toBeNull());
  }, 120_000);

  it.each([
    ["the 3D Workshop opens", "structure.openInteractive3d"],
    ["another tab comes to the front", "document.new"]
  ])("ends the pull's session and closes the view when %s, writing nothing", async (_name, commandId) => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    const before = snapshot();
    const grab = onPage(document, PENTANE_SEED).atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy));
    await settle(100);
    expect(fake.stopped).toBe(false);
    await command(commandId);
    await eventually(() => expect(fake.stopped).toBe(true));
    expect(overlay()).toBeNull();
    if (commandId === "document.new") await command("document.previousTab");
    expect(snapshot()).toEqual(before);
  }, 120_000);

  // useSpinAtomPull ends the pull when the window goes; without it the engine's worker would outlive the window.
  it("ends the pull's session when the window is unmounted in the middle of a pull", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    await mount(document);
    const svg = await openSpin();
    const grab = onPage(document, PENTANE_SEED).atoms[0]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await act(async () => pointer(svg, "pointermove", grab.sx + 20, grab.sy));
    await eventually(() => expect(fake.types()).toContain("updateDrag"));
    expect(fake.stopped).toBe(false);
    await act(async () => root.unmount());
    // afterEach unmounts a root of its own.
    root = createRoot(container);
    await eventually(() => expect(fake.stopped).toBe(true));
  }, 120_000);

  it.each([1, 0.25])("lights the atom a press would pull, with the cursor for it, at zoom %s, rendering the window for neither", async scale => {
    const { fake } = await fakePullEngine();
    const document = modeled(PENTANE, PENTANE_SEED);
    zoom = scale;
    await mount(document);
    const svg = await openSpin();
    const atoms = shownAtoms();
    const molecule = getSelectedMolecule(document)!;
    await settle(1000); // past what opening still loads and reports
    const renders = vi.mocked(spinJoinedBondFragments).mock.calls.length;
    await hover(svg, atoms[1]!.sx, atoms[1]!.sy);
    expect(lit()).toBe("1");
    expect(svg.style.cursor).toBe("grab");
    // Between two atoms, off the bond: half way at full size; zoomed out the grab areas meet, and the nearer wins.
    const between = { x: (atoms[0]!.sx + atoms[1]!.sx) / 2, y: (atoms[0]!.sy + atoms[1]!.sy) / 2 };
    const length = Math.hypot(atoms[1]!.sx - atoms[0]!.sx, atoms[1]!.sy - atoms[0]!.sy);
    const out = Math.max(14, length / 2) + 2; // past both grab areas at full size, away from the third atom
    const off = { x: between.x + out * (atoms[1]!.sy - atoms[0]!.sy) / length, y: between.y - out * (atoms[1]!.sx - atoms[0]!.sx) / length };
    await hover(svg, off.x, off.y);
    if (scale === 1) expect(lit()).toBeUndefined();
    else expect(["0", "1"]).toContain(lit());
    // Beside the molecule, inside the rotate area: the cursor for turning. Far off: neither.
    const beside = { x: atoms[2]!.sx, y: molecule.y + molecule.height + (scale === 1 ? 30 : 80) };
    await hover(svg, beside.x, beside.y);
    expect(lit()).toBeUndefined();
    expect(svg.style.cursor).toBe("var(--cd-cursor-rotate)");
    await hover(svg, 20, 20);
    expect(svg.style.cursor).toBe("default");
    expect(vi.mocked(spinJoinedBondFragments).mock.calls.length).toBe(renders);
    // 12 screen pixels off the last atom: lit at either zoom, and what the press takes.
    const near = { x: atoms[4]!.sx + 12 / scale, y: atoms[4]!.sy };
    await hover(svg, near.x, near.y);
    expect(lit()).toBe("4");
    await act(async () => pointer(svg, "pointerdown", near.x * scale, near.y * scale));
    expect(svg.style.cursor).toBe("grabbing");
    expect(lit()).toBe("4");
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await act(async () => pointer(svg, "pointermove", near.x * scale, near.y * scale - 30));
    await eventually(() => expect(fake.types()).toContain("beginDrag"));
    const begun = fake.requests.find(request => request.type === "beginDrag") as unknown as { atomId: string };
    expect(begun.atomId).toBe(molecule.atoms[4]!.id);
    await act(async () => pointer(svg, "pointerup", near.x * scale, near.y * scale - 30));
  }, 120_000);

  it("flattens without a pull exactly as before pulling existed, the engine started or not", async () => {
    const { fake } = await fakePullEngine();
    const document = modeled(CASES[1]!.molfile, CASES[1]!.seed);
    await mount(document);
    const svg = await openSpin();
    const grab = onPage(document, CASES[1]!.seed).atoms[5]!;
    // A press on an atom let go where it was: before this change a rotation that turned nothing.
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy));
    await settle(200);
    await act(async () => {
      pointer(svg, "pointerdown", 20, 20);
      pointer(svg, "pointerup", 20, 20);
    });
    await eventually(() => expect(overlay()).toBeNull());
    const flattened = fingerprint(snapshot());
    if (process.env.SPIN_PULL_RECORD_BASELINE === "1") {
      writeFileSync(BASELINE, `${JSON.stringify({ flattened }, null, 2)}\n`);
      return;
    }
    expect(fake.types()).not.toContain("beginDrag");
    expect(flattened).toBe((JSON.parse(readFileSync(BASELINE, "utf8")) as { flattened: string }).flattened);
  }, 120_000);

  it("keeps charges, an isotope and a radical through a pull and the flatten", async () => {
    const { fake } = await fakePullEngine();
    // L-alanine as its zwitterion, with a 15N and a radical on the methyl carbon.
    const alanine = CASES[1]!;
    const source = alanine.molfile.replace("M  END",
      "M  CHG  2   2   1   5  -1\nM  ISO  1   2  15\nM  RAD  1   6   2\nM  END");
    const document = modeled(source, alanine.seed);
    await mount(document);
    const identity = () => {
      const molecule = getSelectedMolecule(snapshot())!;
      return {
        atoms: molecule.atoms.map(atom => [atom.id, atom.element, atom.formalCharge ?? 0, atom.isotope, atom.markRadicals ?? 0]),
        bonds: molecule.bonds.map(bond => [bond.id, bond.order])
      };
    };
    const copySmiles = async () => {
      vi.mocked(writeClipboardText).mockClear();
      await command("clipboard.copyAs.smiles");
      await eventually(() => expect(writeClipboardText).toHaveBeenCalledOnce());
      return vi.mocked(writeClipboardText).mock.calls[0][0];
    };
    const before = identity();
    expect(before.atoms.map(([, , charge]) => charge)).toEqual([0, 1, 0, 0, -1, 0]);
    expect(before.atoms[1]![3]).toBe(15);
    expect(before.atoms[5]![4]).toBe(1);
    const smilesBefore = await copySmiles();
    expect(smilesBefore).toContain("15N");

    const svg = await openSpin();
    const grab = onPage(document, alanine.seed).atoms[5]!;
    await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
    await eventually(() => expect(fake.types()).toContain("createSession"));
    await act(async () => pointer(svg, "pointermove", grab.sx + 12, grab.sy));
    await eventually(() => expect(fake.types()).toContain("updateDrag"));
    await act(async () => pointer(svg, "pointerup", grab.sx + 12, grab.sy));
    await eventually(() => expect(fake.types()).toContain("endDrag"));
    await settle(100);
    await act(async () => {
      pointer(svg, "pointerdown", 20, 20);
      pointer(svg, "pointerup", 20, 20);
    });
    await eventually(() => expect(overlay()).toBeNull());
    expect(status()).toContain("Flattened");
    expect(identity()).toEqual(before);
    expect(await copySmiles()).toBe(smilesBefore);
  }, 120_000);

  describe("a hard pull on the real engine (commit 7cd55d72b's cases)", () => {
    async function copySmiles(): Promise<string> {
      vi.mocked(writeClipboardText).mockClear();
      await command("clipboard.copyAs.smiles");
      await eventually(() => expect(writeClipboardText).toHaveBeenCalledOnce());
      return vi.mocked(writeClipboardText).mock.calls[0][0];
    }

    it.each(CASES)("$name", async pull => {
      const initial = modeled(pull.molfile, pull.seed);
      const molecule = getSelectedMolecule(initial)!;
      const ids = molecule.atoms.map(atom => atom.id);
      const stated = descriptors(molecule);
      expect(stated, "the drawing states a configuration").toMatch(/"R"|"S"|"E"|"Z"/);
      await mount(initial);
      const smilesBefore = await copySmiles();

      const recorder = recordingTransport();
      const traces: AtomPullTrace[] = [];
      setSpinAtomPullOptionsForTesting({
        transport: recorder.transport, placeHydrogens: await directHydrogenPlacer(), trace: event => traces.push(event),
        timeouts: { startMs: 60_000, hydrogensMs: 60_000, frameMs: 60_000, settleMs: 60_000 }
      });
      const svg = await openSpin();
      const { atoms, placement } = onPage(initial, pull.seed);
      const grab = atoms[pull.atom]!;
      const radians = pull.degrees * Math.PI / 180;
      const target = (move: number) => [grab.sx + Math.cos(radians) * 4 * placement.scale * move / 6,
        grab.sy - Math.sin(radians) * 4 * placement.scale * move / 6] as const;

      const messages = new Set<string>();
      vi.mocked(projectSpin).mockClear();
      await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
      await eventually(() => expect(traces.some(event => event.kind === "open")).toBe(true), 60_000);
      for (let move = 1; move <= 6; move += 1) {
        await act(async () => pointer(svg, "pointermove", ...target(move)));
        await eventually(() => expect(recorder.idle()).toBe(true), 60_000);
        await settle(50);
        await eventually(() => expect(recorder.idle()).toBe(true), 60_000);
        messages.add(status());
      }
      await act(async () => pointer(svg, "pointerup", ...target(6)));
      await eventually(() => expect([recorder.holdsADrag(), recorder.idle()]).toEqual([false, true]), 60_000);
      await settle(500);
      await eventually(() => expect(recorder.idle()).toBe(true), 60_000);
      messages.add(status());

      // What the engine returned, read by the test alone; and what the window refused.
      const engineShapes = recorder.frames.map(frame => engine3dCoordsInAtomOrder(ids, frame)!).filter(Boolean);
      const mirroredByEngine = engineShapes.filter(coords => isMirrored(pull, coords));
      const refused = traces.flatMap(event => event.kind === "frame" && event.refusal ? [event.refusal] : []);
      const putBack = traces.flatMap(event => event.kind === "settle" && event.outcome === "put-back" ? [event.reason ?? ""] : []);
      // Nothing the overlay drew was mirrored.
      const overlayShapes = vi.mocked(projectSpin).mock.calls.map(call => call[0]).filter(coords => coords.length === ids.length * 3);
      expect(overlayShapes.length).toBeGreaterThan(0);
      expect(overlayShapes.filter(coords => isMirrored(pull, coords))).toHaveLength(0);
      // The pull moved the molecule.
      expect(overlayShapes.some(coords => Array.from(coords).some((value, i) => Math.abs(value - pull.seed[i]!) > 0.3))).toBe(true);
      // Each mirrored engine frame was refused by the window's check (none was drawn, above).
      if (mirroredByEngine.length) expect(refused.length).toBeGreaterThan(0);

      await act(async () => {
        pointer(svg, "pointerdown", 20, 20);
        pointer(svg, "pointerup", 20, 20);
      });
      await eventually(() => expect(overlay()).toBeNull(), 60_000);
      messages.add(status());
      const flattened = getSelectedMolecule(snapshot())!;
      const smilesAfter = await copySmiles();
      const model = validSpin3dModelFor(flattened);
      const storedMirrored = model !== undefined && isMirrored(pull, spin3dModelCoordsForMolecule(model, flattened)!);
      console.log(`${pull.name}: ${mirroredByEngine.length}/${engineShapes.length} engine frames mirrored, ${refused.length} refused ` +
        `(${[...new Set(refused)].join(" | ")}), ${putBack.length} put back; drawing ${smilesBefore} -> ${smilesAfter}; ` +
        `messages: ${[...messages].join(" | ")}`);
      expect(descriptors(flattened)).toBe(stated);
      expect(smilesAfter).toBe(smilesBefore);
      expect(storedMirrored).toBe(false);
      await command("edit.undo");
      expect(getSelectedMolecule(snapshot())).toEqual(molecule);
    }, 240_000);

    it("refuses every frame that turns a cage nitrogen over, and keeps the drawing", async () => {
      // Tröger's base: the engine does not hold its bridgehead nitrogens, the window's held centers do.
      const rdkit = await ensureRdkit();
      const { spin3dShape } = await import("./atomPull/atomPullTestKit");
      const rdkitMol = rdkit.get_mol("Cc1ccc2c(c1)CN3c4ccc(C)cc4CN2C3") as unknown as
        { set_new_coords(useCoordGen?: boolean): boolean; get_molblock(): string; delete(): void };
      rdkitMol.set_new_coords(true);
      const trogerMolfile = rdkitMol.get_molblock();
      rdkitMol.delete();
      const base = insertNativeMolfileMolecule(createPhase4Document(), { x: 300, y: 300 }, trogerMolfile, "molfile-v2000");
      const seed = Array.from(await spin3dShape(getSelectedMolecule(base)!));
      // Turned so the model's z runs down the page: the pull that turns N9 over goes along z.
      const orientation = quatFromAxisAngle([1, 0, 0], Math.PI / 2);
      expect(rotateVectorByQuat(orientation, [0, 0, 1])[1]).toBeCloseTo(-1);
      const initial = attachSpin3dModelFromConformer(base, getSelectedMolecule(base)!.id, { coords3d: Float64Array.from(seed), orientation });
      const molecule = getSelectedMolecule(initial)!;
      expect(molecule.atoms.filter(atom => atom.element === "N").length).toBe(2);
      const ids = molecule.atoms.map(atom => atom.id);
      const nitrogens = [8, 17];
      const neighbors = (atom: number) => molecule.bonds.flatMap(bond => {
        const ends = [ids.indexOf(bond.fromAtomId), ids.indexOf(bond.toAtomId)];
        return ends.includes(atom) ? ends.filter(end => end !== atom) : [];
      });
      const sides = (shape: ArrayLike<number>) => nitrogens.map(atom => {
        const [a, b, c] = neighbors(atom).map(n => sub(at(shape, n), at(shape, atom)));
        return Math.sign(dot(a!, cross(b!, c!)));
      });
      const start = sides(seed);
      await mount(initial);
      const smilesBefore = await copySmiles();
      const recorder = recordingTransport();
      const traces: AtomPullTrace[] = [];
      setSpinAtomPullOptionsForTesting({
        transport: recorder.transport, placeHydrogens: await directHydrogenPlacer(), trace: event => traces.push(event),
        timeouts: { startMs: 60_000, hydrogensMs: 60_000, frameMs: 60_000, settleMs: 60_000 }
      });
      const svg = await openSpin();
      const { atoms, placement } = onPage(initial, seed, orientation);
      vi.mocked(projectSpin).mockClear();
      // The bridging CH2 (atom 18) 6 A along the model's z, which is down the page here: found to turn N over.
      const grab = atoms[18]!;
      await act(async () => pointer(svg, "pointerdown", grab.sx, grab.sy));
      await eventually(() => expect(traces.some(event => event.kind === "open")).toBe(true), 60_000);
      for (let move = 1; move <= 12; move += 1) {
        await act(async () => pointer(svg, "pointermove", grab.sx, grab.sy + 6 * placement.scale * move / 12));
        await eventually(() => expect(recorder.idle()).toBe(true), 60_000);
        await settle(30);
        await eventually(() => expect(recorder.idle()).toBe(true), 60_000);
      }
      await act(async () => pointer(svg, "pointerup", grab.sx, grab.sy + 6 * placement.scale));
      await eventually(() => expect([recorder.holdsADrag(), recorder.idle()]).toEqual([false, true]), 60_000);
      await settle(300);
      await eventually(() => expect(recorder.idle()).toBe(true), 60_000);
      const turnedByEngine = recorder.frames.map(frame => engine3dCoordsInAtomOrder(ids, frame)!)
        .filter(shape => shape && sides(shape).some((side, i) => side !== start[i]));
      // Refused as a frame (not drawn, the engine started over) or as the settle (put back, and said so).
      const refused = traces.flatMap(event => event.kind === "frame" && event.refusal ? [event.refusal]
        : event.kind === "settle" && event.outcome === "put-back" ? [event.reason ?? ""] : []);
      const overlayShapes = vi.mocked(projectSpin).mock.calls.map(call => call[0]).filter(coords => coords.length === ids.length * 3);
      console.log(`Tröger's base: ${turnedByEngine.length}/${recorder.frames.length} engine frames turned a nitrogen over, ` +
        `${refused.length} refused (${[...new Set(refused)].join(" | ")}); status: ${status()}`);
      // The pull really turned a nitrogen over in the engine, the window refused it, and never drew it.
      expect(turnedByEngine.length).toBeGreaterThan(0);
      expect(refused.some(reason => /would turn over/.test(reason))).toBe(true);
      if (traces.some(event => event.kind === "settle" && event.outcome === "put-back")) {
        expect(status()).toMatch(/^The pull was put back: .*would turn over\.$/);
      }
      expect(overlayShapes.filter(shape => sides(shape).some((side, i) => side !== start[i]))).toHaveLength(0);
      await act(async () => {
        pointer(svg, "pointerdown", 20, 20);
        pointer(svg, "pointerup", 20, 20);
      });
      await eventually(() => expect(overlay()).toBeNull(), 60_000);
      const flattened = getSelectedMolecule(snapshot())!;
      expect(await copySmiles()).toBe(smilesBefore);
      const model = validSpin3dModelFor(flattened);
      expect(model && sides(spin3dModelCoordsForMolecule(model, flattened)!)).toEqual(start);
    }, 240_000);
  });
});

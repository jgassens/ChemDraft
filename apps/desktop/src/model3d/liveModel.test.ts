// The live model with a fake clock, fake display frames and a fake engine session: the animations, the pointer in
// every order, one record per finished action and none otherwise, and nothing left after dispose().
import {
  createEmptyDocument, model3dGraphSignature, readModel3d, withModel3d, withoutModel3d, type DocumentPage, type Model3dRecordV1, type Model3dSettings,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { moleculeDrawnBounds, planPageSvgRender, transformPointForObject, type PageSvgFragment } from "@chemdraft/layout-engine";
import { normalizeNativeMoleculeGeometry, withFlatDrawingOfTilt } from "@chemdraft/document-workflow-core";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drawSmiles, fakeEngineTransport, manualFrames, relabel } from "../atomPull/atomPullTestKit";
import { openAtomPull, type AtomPullHydrogenPlacer, type AtomPullOptions, type AtomPullSession } from "../atomPull/atomPullController";
import type { AtomPullUnavailableCode } from "../atomPull/engineInput";
import type { FirstModel3dShapeOptions } from "./firstShape";
import { cornerPoint, nearestFreePlace, oppositeCorner, rectInside, rectsMeet, type LiveCorner, type LiveRect } from "./liveBox";
import { drawingScale, layoutLiveRecord, liveFrameRecord, liveTopology, placeOf, recordCoords } from "./liveFrame";
import {
  LIVE_CLOSE_MS, LIVE_OPEN_MS, LiveModel3d, type LiveModel3dEditHost, type LiveModel3dHold, type LiveModel3dMemory, type LiveModel3dOptions, type LiveModel3dPointer
} from "./liveModel";
import {
  FakeSession, fakeFirstShape, fakeOpenPull, fakeShape, manualTime, rdkitHydrogens, recordingOwner, recordingSurface, settle
} from "./liveModelTestKit";
import { MODEL3D_ENGINE, model3dSessionSeed } from "./record";
import { storedModel3dView } from "./view";
import { zincWithFourWaters } from "./zincTestKit";

const LIMIT = { timeout: 60_000 };
/** What a slider only previews on `live`: drawn, and never reported by `settings()`. */
const previewOf = (live: LiveModel3d) => (live as unknown as { previewed: Partial<Model3dSettings> }).previewed;
let alanine: MoleculeObject;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  alanine = drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O");
}, 60_000);
afterAll(() => resetRdkitForTesting());

interface Setup {
  molecule?: MoleculeObject;
  reduced?: boolean;
  refuse?: string | (() => string | undefined);
  refuseCode?: AtomPullUnavailableCode;
  hold?: LiveModel3dHold;
  firstWait?: Promise<void>;
  openWait?: Promise<void> | (() => Promise<void> | undefined);
  reachable?: { x: number; y: number; width: number; height: number };
  surroundings?: () => { page: LiveRect; taken: readonly LiveRect[] };
  firstShape?: LiveModel3dOptions["firstShape"];
  placeHydrogens?: AtomPullHydrogenPlacer;
  /** Screen pixels per page unit (the page's zoom); 1 when left out. */
  zoom?: number;
  memory?: LiveModel3dMemory;
}

function setup(options: Setup = {}) {
  const molecule = options.molecule ?? alanine;
  const time = manualTime();
  const drawing = recordingSurface();
  const owner = recordingOwner();
  const sessions: FakeSession[] = [];
  const firstCalls: FirstModel3dShapeOptions[] = [];
  const pulls: AtomPullOptions[] = [];
  const openPull = fakeOpenPull(sessions, { refuse: options.refuse, refuseCode: options.refuseCode, wait: options.openWait });
  const live = new LiveModel3d({
    molecule, owner: owner.owner, surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule,
    reducedMotion: () => options.reduced ?? false, hold: options.hold, pxPerUnit: () => options.zoom ?? 1,
    reachable: options.reachable ? () => options.reachable : undefined,
    ...(options.surroundings ? { surroundings: options.surroundings } : {}),
    ...(options.memory ? { memory: options.memory } : {}),
    firstShape: options.firstShape ?? fakeFirstShape({ calls: firstCalls, wait: options.firstWait }),
    openPull: asked => { pulls.push(asked); return openPull(asked); },
    ...(options.placeHydrogens ? { pullOptions: { placeHydrogens: options.placeHydrogens } } : {}),
    stereoCheck: async () => () => undefined
  });
  return { live, time, drawing, owner, sessions, firstCalls, pulls, molecule };
}
type Live = ReturnType<typeof setup>;

/** Opens to 3D and lets Avogadro settle: the opening's one record. */
async function opened(t: Live, show: "3d" | "both" = "3d"): Promise<Model3dRecordV1> {
  t.live.setShow(show);
  await settle();
  t.time.frame(0);
  t.time.frame(LIVE_OPEN_MS + 10);
  t.sessions.at(-1)?.converge();
  t.time.frame();
  expect(t.live.state().phase).toBe("rest");
  return t.owner.records.at(-1)!.record;
}

/** The record stored in the molecule, as the window does, and the live model told. */
function store(t: Live, record: Model3dRecordV1): MoleculeObject {
  const molecule = withModel3d(t.molecule, record);
  t.molecule = molecule;
  t.live.update(molecule);
  t.time.frame();
  return molecule;
}

const pointer = (x: number, y: number, extra: Partial<LiveModel3dPointer> = {}): LiveModel3dPointer =>
  ({ pointerId: 1, x, y, pointerType: "mouse", ...extra });

/** A point inside the box where a press turns. */
function emptySpot(t: Live): { x: number; y: number } {
  const box = t.live.box()!;
  for (let i = 1; i < 20; i += 1) {
    for (const p of [{ x: box.x + i, y: box.y + i }, { x: box.x + box.width - i, y: box.y + box.height - i }]) {
      if (t.live.hitTest(pointer(p.x, p.y)) === "space") return p;
    }
  }
  throw new Error("no empty spot in the box");
}

function atomSpot(t: Live, index: number) {
  const atom = t.drawing.last()!.atoms.find(candidate => candidate.id === String(index))!;
  return { x: atom.x, y: atom.y };
}

/** The middle of a corner's square as the box draws it: where a press takes that corner. */
function handleSpot(t: Live, corner: LiveCorner) {
  t.time.frame();
  const handle = t.drawing.last()!.box?.handles?.find(entry => entry.corner === corner);
  if (!handle) throw new Error(`no ${corner} square drawn`);
  return { x: handle.rect.x + handle.rect.width / 2, y: handle.rect.y + handle.rect.height / 2 };
}

function drag(t: Live, from: { x: number; y: number }, by: { x: number; y: number }, steps = 4, extra: Partial<LiveModel3dPointer> = {}) {
  expect(t.live.press(pointer(from.x, from.y, extra))).toBe("held");
  for (let step = 1; step <= steps; step += 1) {
    t.live.move(pointer(from.x + by.x * step / steps, from.y + by.y * step / steps, extra));
    t.time.frame();
  }
}

/** Every number of some fragments, colors aside. */
function numbersOf(fragments: readonly PageSvgFragment[]) {
  const numbers: number[] = [];
  const text = JSON.stringify(fragments).replace(/#[0-9a-f]{3,8}\b|-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi, match => {
    if (match.startsWith("#")) return match;
    numbers.push(Number(match));
    return "@";
  });
  return { text, numbers };
}

function expectSamePicture(a: readonly PageSvgFragment[], b: readonly PageSvgFragment[]) {
  const one = numbersOf(a), two = numbersOf(b);
  expect(two.text).toBe(one.text);
  expect(two.numbers).toHaveLength(one.numbers.length);
  expect(Math.max(0, ...two.numbers.map((value, index) => Math.abs(value - one.numbers[index]!)))).toBeLessThanOrEqual(0.01);
}

const pageOf = (objects: MoleculeObject[]): DocumentPage =>
  ({ ...createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "page_1" }).pages[0]!, objects });

describe("from the drawing to 3D", () => {
  it("starts from the drawing exactly as it stands on the page, turned by 40 degrees", LIMIT, async () => {
    const t = setup({ molecule: { ...alanine, rotation: 40 } });
    t.live.setShow("3d");
    await settle();
    expect(t.live.state()).toMatchObject({ phase: "opening", show: "3d", hidesDrawing: true });
    t.time.frame(0);
    const first = t.drawing.last()!;
    t.molecule.atoms.forEach((atom, index) => {
      const drawn = first.atoms.find(candidate => candidate.id === String(index))!;
      const page = transformPointForObject(t.molecule, atom);
      expect(Math.abs(drawn.x - page.x)).toBeLessThan(1e-6);
      expect(Math.abs(drawn.y - page.y)).toBeLessThan(1e-6);
    });
    // Added hydrogens are inside their atoms at the start, so none shows.
    expect(first.atoms.every(atom => Number(atom.id) < t.molecule.atoms.length)).toBe(true);
  });

  it("opens from and closes to the squeezed picture at 88 degrees", LIMIT, async () => {
    const before = { ...alanine, rotation: 37 };
    const middle = { x: before.atoms.reduce((sum, atom) => sum + atom.x, 0) / before.atoms.length,
      y: before.atoms.reduce((sum, atom) => sum + atom.y, 0) / before.atoms.length };
    const angle = 88 * Math.PI / 180;
    const molecule = withFlatDrawingOfTilt(before, normalizeNativeMoleculeGeometry({ ...before,
      transform: { scaleX: 1, scaleY: 1, rotationDegrees: 0, tiltXDegrees: 88, tiltYDegrees: 0 },
      atoms: before.atoms.map(atom => ({ ...atom, y: middle.y + (atom.y - middle.y) * Math.cos(angle),
        z: (atom.y - middle.y) * Math.sin(angle) })) }));
    const t = setup({ molecule });
    const expectPagePicture = (tolerance = 1e-6) => {
      const frame = t.drawing.last()!;
      molecule.atoms.forEach((atom, index) => {
        const drawn = frame.atoms.find(candidate => candidate.id === String(index))!;
        const page = transformPointForObject(molecule, atom);
        expect(Math.abs(drawn.x - page.x)).toBeLessThan(tolerance);
        expect(Math.abs(drawn.y - page.y)).toBeLessThan(tolerance);
      });
    };

    t.live.setShow("3d");
    await settle();
    t.time.frame(0);
    expectPagePicture();
    t.time.frame(LIVE_OPEN_MS + 10);
    t.sessions.at(-1)?.converge();
    t.time.frame();
    expect(t.live.state().phase).toBe("rest");
    store(t, t.owner.records.at(-1)!.record);

    t.live.setShow("2d");
    t.time.frame(0);
    t.time.frame(LIVE_CLOSE_MS - 1);
    expectPagePicture(0.05);
  });

  it("goes to the shape Avogadro is optimizing meanwhile: every chunk moves the goal", LIMIT, async () => {
    const t = setup();
    t.live.setShow("3d");
    await settle();
    const session = t.sessions[0]!;
    expect(session.calls).toEqual(["optimize"]);
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS / 2);
    const before = atomSpot(t, 0);
    // A chunk moves one atom: the goal moves, and with it the picture, at the same moment of the animation.
    session.send({ drawn: session.state.drawn.map((value, index) => index === 0 ? value + 0.8 : value) });
    t.time.frame(0);
    const after = atomSpot(t, 0);
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeGreaterThan(1);
    expect(t.owner.records).toHaveLength(0);
    // Past the end of the animation the picture is Avogadro's shape itself, as the page would draw it.
    t.time.frame(LIVE_OPEN_MS);
    expect(t.live.state().phase).toBe("settling");
    const shape = { drawn: session.state.drawn, hydrogens: session.state.hydrogens, hydrogenParents: session.state.hydrogenParents, hiddenHydrogens: [] };
    const first = await fakeFirstShape()({ molecule: t.molecule, checkStereo: () => undefined });
    if (first.status !== "ready") throw new Error("no shape");
    const place = placeOf(first.shape.view);
    const topology = liveTopology(t.molecule, shape, place);
    const expected = layoutLiveRecord(t.molecule, liveFrameRecord(t.molecule, topology, { ...place, coords: recordCoords(shape, topology) },
      t.live["model"]!.settings, "3d"), { color: "#ffffff", dark: false })!;
    expectSamePicture(t.drawing.last()!.model, expected.fragments);
  });

  it("takes at least 0.75 s, and the settling afterwards belongs to the step that opened it", LIMIT, async () => {
    const t = setup();
    t.live.setShow("3d");
    await settle();
    const session = t.sessions[0]!;
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS - 50);
    expect(t.live.state().phase).toBe("opening");
    t.time.frame(60);
    expect(t.live.state().phase).toBe("settling");
    for (let chunk = 0; chunk < 5; chunk += 1) {
      session.send({ drawn: session.state.drawn.map((value, index) => index === 3 ? value + 0.05 : value) });
      t.time.frame();
    }
    expect(t.owner.records).toHaveLength(0);
    session.converge();
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D"]);
    const { record } = t.owner.records[0]!;
    expect(record.show).toBe("3d");
    expect(record.coords3d.slice(0, session.state.drawn.length)).toEqual(Array.from(session.state.drawn, value => Math.round(value * 1e4) / 1e4));
    t.time.frame();
    expect(t.time.waiting()).toBe(0);
  });

  it("with reduced motion it shows Avogadro's settled shape at once", LIMIT, async () => {
    const t = setup({ reduced: true });
    t.live.setShow("both");
    await settle();
    t.time.frame();
    expect(t.live.state()).toMatchObject({ phase: "preparing", hidesDrawing: false });
    expect(t.drawing.pictures).toHaveLength(0);
    t.sessions[0]!.converge();
    expect(t.live.state()).toMatchObject({ phase: "rest", show: "both" });
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show 2D and 3D"]);
    t.time.frame();
    const record = t.owner.records[0]!.record;
    expectSamePicture(t.drawing.last()!.model, layoutLiveRecord(t.molecule, record, { color: "#ffffff", dark: false })!.fragments);
    t.live.setShow("2d");
    t.time.frame();
    expect(t.live.state().phase).toBe("2d");
  });

  it("goes back to the drawing animated, and 3D again keeps the shape, turn, size and place", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    t.live.setSelected(true);
    t.time.frame();
    drag(t, emptySpot(t), { x: 30, y: 12 });
    t.live.release(1);
    store(t, t.owner.records.at(-1)!.record);
    drag(t, handleSpot(t, "se"), { x: 25, y: 25 });
    t.live.release(1);
    store(t, t.owner.records.at(-1)!.record);
    const before = t.owner.records.at(-1)!.record;

    t.live.setShow("2d");
    expect(t.live.state()).toMatchObject({ phase: "closing", hidesDrawing: true });
    t.time.frame(0);
    t.time.frame(LIVE_CLOSE_MS - 1);
    const end = t.drawing.last()!;
    t.molecule.atoms.forEach((atom, index) => {
      const drawn = end.atoms.find(candidate => candidate.id === String(index))!;
      expect(Math.hypot(drawn.x - atom.x, drawn.y - atom.y)).toBeLessThan(0.05);
    });
    t.time.frame(2);
    expect(t.live.state()).toMatchObject({ phase: "2d", show: "2d", hidesDrawing: false });
    expect(t.owner.records.at(-1)!.label).toBe("Show in 2D");
    store(t, t.owner.records.at(-1)!.record);

    t.live.setShow("3d");
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS + 1);
    expect(t.live.state().phase).toBe("rest");
    const again = t.owner.records.at(-1)!;
    expect(again.label).toBe("Show in 3D");
    expect(again.record.coords3d).toEqual(before.coords3d);
    expect(again.record.view.rotation).toEqual(before.view.rotation);
    expect(again.record.view.unitsPerAngstrom).toBe(before.view.unitsPerAngstrom);
    expect(again.record.view.offset).toEqual(before.view.offset);
    expect(t.firstCalls).toHaveLength(1);
  });
});

describe("one record per finished action", () => {
  it("a turn gives one record when let go, none while turning, none for a click", LIMIT, async () => {
    const t = setup();
    await opened(t);
    expect(t.owner.records).toHaveLength(1);
    const spot = emptySpot(t);
    expect(t.live.cursorAt(pointer(spot.x, spot.y))).toBe("turn");
    drag(t, spot, { x: 40, y: -10 });
    expect(t.live.cursorAt()).toBe("turn");
    expect(t.owner.records).toHaveLength(1);
    t.live.release(1);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Turn 3D model"]);
    expect(t.live.press(pointer(spot.x, spot.y))).toBe("held");
    t.live.move(pointer(spot.x + 1, spot.y));
    t.live.release(1);
    expect(t.owner.records).toHaveLength(2);
    expect(t.owner.clicks()).toBe(1);
  });

  it("Option turns from an atom; a lost capture keeps the turn", LIMIT, async () => {
    const t = setup();
    await opened(t);
    const atom = atomSpot(t, 1);
    expect(t.live.hitTest(pointer(atom.x, atom.y))).toBe("atom");
    expect(t.live.hitTest(pointer(atom.x, atom.y, { altKey: true }))).toBe("space");
    drag(t, atom, { x: 0, y: 30 }, 3, { altKey: true });
    expect(t.sessions[0]!.calls.filter(call => call.startsWith("grab"))).toEqual([]);
    // The window turns a lost capture or a pointer cancel into a release.
    expect(t.live.release(1)).toBe(true);
    expect(t.owner.records.at(-1)!.label).toBe("Turn 3D model");
  });

  it("a pull lights its atom first, gives one record once Avogadro settles it, and none when it is put back", LIMIT, async () => {
    const t = setup();
    await opened(t);
    const session = t.sessions[0]!;
    const atom = atomSpot(t, 2);
    t.live.hoverAt(pointer(atom.x, atom.y));
    t.time.frame();
    expect(t.drawing.last()!.lit).toMatchObject({ held: false });
    expect(t.live.cursorAt(pointer(atom.x, atom.y))).toBe("grab");
    drag(t, atom, { x: 20, y: 5 });
    expect(t.live.cursorAt()).toBe("grabbing");
    expect(session.calls).toContain("grab 2");
    expect(session.aims.length).toBeGreaterThan(0);
    expect(t.drawing.last()!.lit).toMatchObject({ held: true });
    // The atom can't follow: it stays where it is shown and a line runs to the pointer.
    session.send({ gap: { distance: 0.5, heldBy: "reach" } });
    t.time.frame();
    expect(t.drawing.last()!.gap?.to).toEqual({ x: atom.x + 20, y: atom.y + 5 });
    session.send({ drawn: session.state.drawn.map((value, index) => index === 6 ? value + 0.3 : value) });
    t.time.frame();
    expect(t.owner.records).toHaveLength(1);
    t.live.release(1);
    expect(session.calls.at(-1)).toBe("release");
    expect(t.owner.records).toHaveLength(1);
    session.answer();
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Pull atom in 3D"]);

    drag(t, atomSpot(t, 2), { x: -15, y: 0 });
    session.frame();
    t.live.release(1);
    session.answer("put-back");
    expect(t.owner.records).toHaveLength(2);
    expect(t.live.escape()).toBe(false);
  });

  it("Esc puts back a pull and a turn, and nothing is recorded", LIMIT, async () => {
    const t = setup();
    await opened(t);
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 0), { x: 25, y: 0 });
    session.send({ drawn: session.state.drawn.map((value, index) => index === 0 ? value + 0.5 : value) });
    expect(t.live.escape()).toBe(true);
    expect(session.calls.at(-1)).toBe("cancel");
    t.live.move(pointer(0, 0));
    t.live.release(1);
    expect(t.live.escape()).toBe(false);
    session.answer();
    expect(t.owner.records).toHaveLength(1);

    t.time.frame();
    const rest = t.drawing.last()!.model;
    drag(t, emptySpot(t), { x: 30, y: 30 });
    expect(t.live.escape()).toBe(true);
    t.time.frame();
    expectSamePicture(t.drawing.last()!.model, rest);
    t.live.release(1);
    expect(t.owner.records).toHaveLength(1);
    expect(t.live.escape()).toBe(false);
  });

  it("a setting is one record; the same setting again is none", LIMIT, async () => {
    const t = setup();
    await opened(t);
    t.live.setSetting("style", "stick");
    t.live.setSetting("style", "stick");
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Change 3D style"]);
    expect(t.owner.records[1]!.record.settings.style).toBe("stick");
    t.live.setShow("3d");
    t.live.setShow("both");
    // It travels beside the drawing, and the change is one record once it stands there.
    t.time.frame(0);
    expect(t.owner.records).toHaveLength(2);
    t.time.frame(1000);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Change 3D style", "Show 2D and 3D"]);
  });

  it("only shows a slider that moves, stores it once it is set, and sizes about the model's middle without a new engine", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const sessions = t.sessions.length;
    const before = t.owner.records[0]!.record;
    const atRest = t.drawing.last()!.model;
    for (const value of [0.1, 0.4, 0.8]) {
      t.live.preview("depthFade", value);
      t.time.frame();
      // A preview is never shown as stored: the panel keeps the stored value, only the picture changes.
      expect(t.live.settings()?.depthFade).toBe(before.settings.depthFade);
      expect(previewOf(t.live)).toEqual({ depthFade: value });
      expect(t.owner.records).toHaveLength(1);
    }
    expect(t.drawing.last()!.model).not.toEqual(atRest);
    t.live.setSetting("depthFade", 0.8);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Change 3D depth fade"]);
    expect(t.owner.records[1]!.record.settings.depthFade).toBe(0.8);

    t.live.setSize(2);
    const resized = t.owner.records.at(-1)!;
    expect(resized.label).toBe("Resize 3D model");
    expect(resized.record.view.unitsPerAngstrom).toBeCloseTo(before.view.unitsPerAngstrom * 2);
    expect(resized.record.view.offset).toEqual(before.view.offset);
    expect(resized.record.atoms).toEqual(before.atoms);
    expect(t.live.size()).toBe(2);
    t.live.setSize(1);
    expect(t.owner.records.at(-1)!.record.view.unitsPerAngstrom).toBeCloseTo(before.view.unitsPerAngstrom);
    expect(t.sessions).toHaveLength(sessions);
  });

  it("ignores a slider's store, and takes its preview away, when another value is stored than the one it started from", LIMIT, async () => {
    const t = setup();
    const opening = await opened(t);
    store(t, opening);
    const fade = opening.settings.depthFade;
    t.live.preview("depthFade", 0.9, fade);
    expect(previewOf(t.live)).toEqual({ depthFade: 0.9 });
    // An Undo or an outside change overtook the slider: it started from a value no longer stored.
    t.live.setSetting("depthFade", 0.9, fade + 0.1);
    expect(previewOf(t.live)).toEqual({});
    expect(t.owner.records).toHaveLength(1);
    expect(t.live.settings()?.depthFade).toBe(fade);
    t.live.setSetting("depthFade", 0.9, fade);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Change 3D depth fade"]);
  });

  it("stores a turn made while a slider's value is only shown without that value", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const fade = t.live.settings()!.depthFade;
    t.live.preview("depthFade", 0.9);
    t.time.frame();
    const spot = emptySpot(t);
    drag(t, spot, { x: 30, y: 10 });
    t.live.release(1);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Turn 3D model"]);
    expect(t.owner.records[1]!.record.settings.depthFade).toBe(fade);
    store(t, t.owner.records[1]!.record);
    expect(t.live.settings()?.depthFade).toBe(fade);
    expect(previewOf(t.live)).toEqual({ depthFade: 0.9 });
  });

  it.each([
    "the same setting set", "an outside record of that setting", "a new model", "the record taken away", "the end",
    "a settings window that starts afresh"
  ] as const)("takes a slider's shown value away with %s", LIMIT, async how => {
    const t = setup();
    const opening = await opened(t);
    store(t, opening);
    const fade = opening.settings.depthFade;
    t.live.preview("depthFade", 0.9);
    t.time.frame();
    const handed = t.owner.records.length;
    if (how === "the same setting set") t.live.setSetting("depthFade", fade);
    else if (how === "an outside record of that setting") {
      store(t, { ...structuredClone(opening), settings: { ...opening.settings, depthFade: 0.1, style: "stick" } });
    } else if (how === "a settings window that starts afresh") t.live.dropPreview();
    else if (how === "a new model") {
      t.live.setShow("2d");
      t.time.frame(0);
      t.time.frame(LIVE_CLOSE_MS + 10);
      store(t, t.owner.records.at(-1)!.record);
      // Outdated, then renewed: another model.
      t.molecule = { ...t.molecule, atoms: t.molecule.atoms.map(atom => atom.element === "N" ? { ...atom, element: "O" } : atom) };
      t.live.update(t.molecule);
      t.live.renew();
      await settle();
    } else if (how === "the record taken away") t.live.update(withoutModel3d(t.molecule));
    else t.live.dispose();
    t.time.frame();
    expect(previewOf(t.live)).toEqual({});
    if (how === "the same setting set") {
      expect(t.owner.records).toHaveLength(handed);
      expect(t.live.settings()?.depthFade).toBe(fade);
    }
  });

  it("keeps a slider's preview through an outside record (Undo) that leaves its setting as it was", LIMIT, async () => {
    const t = setup();
    const opening = await opened(t);
    store(t, opening);
    t.live.preview("depthFade", 0.9);
    t.live.preview("perspective", 0.6);
    store(t, { ...structuredClone(opening), settings: { ...opening.settings, perspective: 0.1, style: "stick" } });
    // The slider drops its own on the same rule: only where the stored value of its setting changed.
    expect(previewOf(t.live)).toEqual({ depthFade: 0.9 });
    expect(t.live.settings()).toMatchObject({ depthFade: opening.settings.depthFade, perspective: 0.1, style: "stick" });
  });

  it("stores what is only shown when its settings window closes, once", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    t.live.preview("depthFade", 0.9);
    t.live.preview("perspective", 0.6);
    t.live.storePreview();
    t.live.storePreview();
    expect(t.owner.records.map(entry => entry.label))
      .toEqual(["Show in 3D", "Change 3D depth fade", "Change 3D perspective"]);
    expect(t.owner.records.at(-1)!.record.settings).toMatchObject({ depthFade: 0.9, perspective: 0.6 });
  });
});

describe("pointers", () => {
  it("a second pointer is ignored, and only one model of a page is held", LIMIT, async () => {
    const hold: LiveModel3dHold = {};
    const a = setup({ hold });
    const b = setup({ hold, molecule: { ...alanine, id: "other", atoms: alanine.atoms.map(atom => ({ ...atom, x: atom.x + 400 })), x: alanine.x + 400 } });
    await opened(a);
    await opened(b);
    const inA = emptySpot(a), inB = emptySpot(b);
    expect(a.live.press(pointer(inA.x, inA.y))).toBe("held");
    expect(a.live.press(pointer(inA.x, inA.y, { pointerId: 2 }))).toBe("ignored");
    expect(b.live.press(pointer(inB.x, inB.y, { pointerId: 2 }))).toBe("ignored");
    expect(a.live.move(pointer(inA.x + 30, inA.y, { pointerId: 2 }))).toBe(false);
    expect(a.live.release(2)).toBe(false);
    a.live.release(1);
    expect(b.live.press(pointer(inB.x, inB.y, { pointerId: 2 }))).toBe("held");
    b.live.release(2);
    expect(a.owner.records).toHaveLength(1);
    expect(b.owner.records).toHaveLength(1);
  });

  it("a press during the opening ends it with Avogadro's shape so far, records the opening, and takes hold", LIMIT, async () => {
    const t = setup();
    t.live.setShow("3d");
    await settle();
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS / 3);
    const spot = emptySpot(t);
    expect(t.live.press(pointer(spot.x, spot.y))).toBe("held");
    expect(t.sessions[0]!.calls).toEqual(["optimize", "cancel"]);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D"]);
    t.live.move(pointer(spot.x + 30, spot.y));
    t.live.release(1);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Turn 3D model"]);
  });

  it("an engine that can't start leaves a model that turns and resizes, and says so once", LIMIT, async () => {
    const t = setup({ refuse: "this build has no 3D engine" });
    t.live.setShow("3d");
    await settle();
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS + 1);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D"]);
    expect(t.live.state().pullRefused).toBe("this build has no 3D engine");
    const atom = atomSpot(t, 1);
    expect(t.live.hitTest(pointer(atom.x, atom.y))).toBe("space");
    drag(t, atom, { x: 30, y: 0 });
    t.live.release(1);
    t.live.setSelected(true);
    t.time.frame();
    drag(t, handleSpot(t, "nw"), { x: -20, y: -20 });
    t.live.release(1);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Turn 3D model", "Resize 3D model"]);
    expect(t.owner.statuses.filter(message => message.startsWith("Atoms can't be pulled"))).toEqual([
      "Atoms can't be pulled. Dragging turns the model. Reason: this build has no 3D engine."
    ]);
  });
});

describe("records from outside", () => {
  it("its own record coming back changes nothing; another one replaces what is shown, and is never answered", LIMIT, async () => {
    const t = setup();
    const record = await opened(t);
    const shown = t.drawing.last()!.model;
    store(t, structuredClone(record));
    expect(t.owner.records).toHaveLength(1);
    expectSamePicture(t.drawing.last()!.model, shown);
    const restyled = { ...structuredClone(record), settings: { ...record.settings, style: "wireframe" as const } };
    store(t, restyled);
    expect(t.owner.records).toHaveLength(1);
    expectSamePicture(t.drawing.last()!.model, layoutLiveRecord(t.molecule, restyled, { color: "#ffffff", dark: false })!.fragments);
  });

  it("one of other bond orders on the very same shape opens a new engine session: none is taken over from the order before", LIMIT, async () => {
    const t = setup();
    const record = await opened(t);
    store(t, record);
    const first = t.sessions.at(-1)!;
    // Another style on the same shape and bonds (an Undo of a setting): the engine goes on.
    store(t, { ...structuredClone(record), settings: { ...record.settings, style: "wireframe" as const } });
    expect(first.closed).toBe(false);
    // The same shape, hydrogens and all, with the C-N bond double: an Undo or Redo of a bond order.
    const bond = t.molecule.bonds.find(each => [each.fromAtomId, each.toAtomId].some(id => t.molecule.atoms.find(atom => atom.id === id)!.element === "N"))!;
    const other = withoutModel3d({ ...t.molecule, bonds: t.molecule.bonds.map(each => each.id === bond.id ? { ...each, order: "double" as const } : each) });
    const ends = [bond.fromAtomId, bond.toAtomId].map(id => record.atoms.findIndex(atom => atom.id === id)).sort().join();
    const changed: Model3dRecordV1 = { ...structuredClone(record), graphSignature: model3dGraphSignature(other),
      bonds: record.bonds.map(([a, b, order]) => [a, b, [a, b].sort().join() === ends ? "double" : order]) };
    t.molecule = withModel3d(other, changed);
    expect(readModel3d(t.molecule).status).toBe("current");
    t.live.update(t.molecule);
    t.time.frame();
    expect(first.closed).toBe(true);
    // A pull opens its own session, for the bonds the drawing has now.
    const pulls = t.pulls.length;
    drag(t, atomSpot(t, 0), { x: 20, y: 0 });
    await settle();
    expect(t.pulls).toHaveLength(pulls + 1);
    expect(t.pulls.at(-1)!.molecule.bonds.find(each => each.id === bond.id)?.order).toBe("double");
    t.live.release(1);
  });

  it("an undo during the animation back to the drawing ends it and shows the record, recording nothing", LIMIT, async () => {
    const t = setup();
    const first = await opened(t);
    store(t, first);
    drag(t, emptySpot(t), { x: 30, y: 30 });
    t.live.release(1);
    store(t, t.owner.records.at(-1)!.record);
    t.live.setShow("2d");
    t.time.frame(LIVE_CLOSE_MS / 2);
    store(t, first);
    expect(t.live.state()).toMatchObject({ phase: "rest", show: "3d" });
    t.time.frame(LIVE_CLOSE_MS);
    expect(t.owner.records).toHaveLength(2);
    expectSamePicture(t.drawing.last()!.model, layoutLiveRecord(t.molecule, first, { color: "#ffffff", dark: false })!.fragments);
  });

  it("an undo during the opening animation that brings back a record shows that record, recording nothing", LIMIT, async () => {
    const t = setup();
    const old = await opened(t);
    const other = setup({ molecule: t.molecule });
    other.live.setShow("3d");
    await settle();
    other.time.frame(LIVE_OPEN_MS / 2);
    store(other, old);
    expect(other.live.state()).toMatchObject({ phase: "rest", show: "3d" });
    other.time.frame(LIVE_OPEN_MS);
    other.sessions[0]?.converge();
    expect(other.owner.records).toHaveLength(0);
    expect(other.sessions[0]!.closed).toBe(true);
  });

  it("the record going away (an undo of the opening) takes the model away at once", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    t.molecule = alanine;
    t.live.update(alanine);
    expect(t.live.state()).toMatchObject({ phase: "2d", hidesDrawing: false });
    expect(t.sessions[0]!.closed).toBe(true);
    expect(t.owner.records).toHaveLength(1);
  });
});

describe("the box", () => {
  it.each(["se", "nw", "ne", "sw"] as const)("a %s handle resizes with the opposite corner staying; a double click gives exactly 100 %%",
    LIMIT, async (corner: LiveCorner) => {
      const t = setup();
      await opened(t);
      t.live.setSelected(true);
      t.time.frame();
      const before = t.live.box()!;
      const fixed = cornerPoint(before, oppositeCorner(corner));
      const inward = { x: corner.endsWith("w") ? 2 : -2, y: corner.startsWith("n") ? 2 : -2 };
      const grip = handleSpot(t, corner);
      expect(t.live.hitTest(pointer(grip.x, grip.y))).toBe(corner);
      drag(t, grip, { x: -inward.x * 12, y: -inward.y * 12 });
      const grown = t.live.box()!;
      expect(grown.width).toBeGreaterThan(before.width + 20);
      const still = cornerPoint(grown, oppositeCorner(corner));
      expect(Math.hypot(still.x - fixed.x, still.y - fixed.y)).toBeLessThan(0.05);
      t.live.release(1);
      expect(t.owner.records.at(-1)!.label).toBe("Resize 3D model");
      const resizedTo = t.live.box()!;
      const grabAgain = handleSpot(t, corner);
      expect(t.live.doubleClick(pointer(grabAgain.x, grabAgain.y))).toBe(true);
      t.time.frame();
      expect(t.live.size()).toBe(1);
      const record = t.owner.records.at(-1)!.record;
      expect(record.view.unitsPerAngstrom).toBe(drawingScale(t.molecule, t.live["model"]!.shape.drawn));
      const back = cornerPoint(t.live.box()!, oppositeCorner(corner));
      const keptCorner = cornerPoint(resizedTo, oppositeCorner(corner));
      expect(Math.hypot(back.x - keptCorner.x, back.y - keptCorner.y)).toBeLessThan(0.05);
      const count = t.owner.records.length;
      t.live.doubleClick(pointer(grabAgain.x, grabAgain.y));
      expect(t.owner.records).toHaveLength(count);
    });

  it("dragging the outline moves the model; the drawing keeps its place; the box stays reachable off the page", LIMIT, async () => {
    const page = { x: 0, y: 0, width: 600, height: 600 };
    const t = setup({ reachable: page });
    await opened(t);
    t.live.setSelected(true);
    t.time.frame();
    const box = t.live.box()!;
    const edge = { x: box.x, y: box.y + box.height / 2 };
    expect(t.live.hitTest(pointer(edge.x, edge.y))).toBe("outline");
    expect(t.live.cursorAt(pointer(edge.x, edge.y))).toBe("move");
    const by = page.width - (box.x + box.width) + box.width / 2;
    drag(t, edge, { x: by, y: 0 });
    t.live.release(1);
    const { record } = t.owner.records.at(-1)!;
    expect(t.owner.records.at(-1)!.label).toBe("Move 3D model");
    expect(record.view.offset.x).toBeCloseTo(by, 6);
    expect(record.view.offset.y).toBeCloseTo(0, 6);
    expect(record.view.drawnAt).toEqual(t.owner.records[0]!.record.view.drawnAt);
    // Partly off the page: the outline and the handles run along the page's edge.
    const shown = t.live.box()!;
    expect(shown.x + shown.width).toBeCloseTo(page.width, 6);
    const handle = handleSpot(t, "se");
    expect(handle.x).toBeLessThan(page.width);
    expect(t.live.hitTest(pointer(handle.x, handle.y))).toBe("se");
    // Never all of it: a move leaves enough on the page to take it back.
    drag(t, { x: shown.x, y: shown.y + shown.height / 2 }, { x: 2000, y: 3000 });
    t.live.release(1);
    const kept = t.live.box()!;
    // To the record's four decimals: at rest the stored record is drawn.
    expect(kept.x).toBeLessThanOrEqual(page.width - 32 + 1e-3);
    expect(kept.y).toBeLessThanOrEqual(page.height - 32 + 1e-3);
    const nw = handleSpot(t, "nw");
    expect(t.live.hitTest(pointer(nw.x, nw.y))).toBe("nw");
  });
});

describe("the corner squares lie outside the box, where they can be taken", () => {
  type Handles = NonNullable<NonNullable<ReturnType<Live["drawing"]["last"]>>["box"]>["handles"];
  const shown = (t: Live) => {
    t.time.frame();
    const picture = t.drawing.last()!;
    return { box: picture.box!.rect, handles: picture.box!.handles!, atoms: picture.atoms };
  };
  const inside = (r: LiveRect, p: { x: number; y: number }) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;

  /** The drawn squares are exactly where a press takes each corner: their middles and edges, and nothing just past them. */
  function expectTakenAsDrawn(t: Live, handles: Handles, px: number) {
    for (const { corner, rect } of handles!) {
      for (const [fx, fy] of [[0.5, 0.5], [0, 0], [1, 1], [0, 1], [1, 0]]) {
        expect(t.live.hitTest(pointer(rect.x + fx! * rect.width, rect.y + fy! * rect.height)), corner).toBe(corner);
      }
      const away = 1.5 * px;
      for (const p of [{ x: rect.x - away, y: rect.y - away }, { x: rect.x + rect.width + away, y: rect.y + rect.height + away }]) {
        if (handles!.some(other => inside(other.rect, p))) continue;
        expect(t.live.hitTest(pointer(p.x, p.y)), corner).not.toBe(corner);
      }
    }
  }

  /** Each square just outside its corner of the box, touching it, the same size at every size of the model. */
  function expectOutside(box: LiveRect, handles: Handles, px: number) {
    expect(handles).toHaveLength(4);
    for (const { corner, rect } of handles!) {
      expect(rect.width).toBeCloseTo(10 * px, 9);
      expect(rect.height).toBeCloseTo(10 * px, 9);
      expect(rectsMeet(rect, box), corner).toBeUndefined();
      const at = cornerPoint(box, corner);
      const touches = (a: number, from: number, size: number) => Math.abs(a - from) < 1e-9 || Math.abs(a - from - size) < 1e-9;
      expect(touches(at.x, rect.x, rect.width) && touches(at.y, rect.y, rect.height), corner).toBe(true);
    }
  }

  it.each([1, 2.5])("on a benzene-sized model at zoom %s no square covers an atom; an atom pulls and beside it turns", LIMIT, async zoom => {
    const rdkit = await ensureRdkit();
    const t = setup({ molecule: drawSmiles(rdkit, "c1ccccc1"), zoom });
    await opened(t);
    t.live.setSelected(true);
    const px = 1 / zoom;
    const { box, handles, atoms } = shown(t);
    expectOutside(box, handles, px);
    for (const atom of atoms) {
      const ring = { x: atom.x - atom.radius, y: atom.y - atom.radius, width: 2 * atom.radius, height: 2 * atom.radius };
      for (const { rect } of handles!) expect(rectsMeet(ring, rect)).toBeUndefined();
      expect(t.live.hitTest(pointer(atom.x, atom.y))).toBe("atom");
    }
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    expect(t.live.hitTest(pointer(middle.x, middle.y))).toBe("space");
    expectTakenAsDrawn(t, handles, px);
  });

  it("on a large model they are the same size, and stay at their corners while it is resized", LIMIT, async () => {
    const t = setup();
    await opened(t);
    t.live.setSelected(true);
    t.live.setSize(4);
    let { box, handles } = shown(t);
    expectOutside(box, handles, 1);
    expectTakenAsDrawn(t, handles, 1);
    drag(t, handleSpot(t, "se"), { x: 30, y: 30 }, 6);
    ({ box, handles } = shown(t));
    expectOutside(box, handles, 1);
    t.live.release(1);
  });

  it.each(["left", "right", "top", "bottom"] as const)("with the box cut off by the page's %s edge, every square is on the page and taken there", LIMIT, async side => {
    const page = { x: -1000, y: -1000, width: 4000, height: 4000 };
    const t = setup({ reachable: page });
    await opened(t);
    t.live.setSelected(true);
    const { box: whole } = shown(t);
    // The page's edge runs through the middle of the box.
    if (side === "left") Object.assign(page, { x: whole.x + whole.width / 2, width: 3000 });
    if (side === "right") Object.assign(page, { x: whole.x + whole.width / 2 - 3000, width: 3000 });
    if (side === "top") Object.assign(page, { y: whole.y + whole.height / 2, height: 3000 });
    if (side === "bottom") Object.assign(page, { y: whole.y + whole.height / 2 - 3000, height: 3000 });
    t.live.viewportChanged();
    const { box, handles } = shown(t);
    expect(rectInside(box, page)).toBe(true);
    for (const { corner, rect } of handles!) {
      expect(rectInside(rect, page), corner).toBe(true);
      // Pushed into the box across the edge that cuts it, outside it everywhere else.
      const across = side === "left" || side === "right"
        ? rect.x >= box.x - 1e-9 && rect.x + rect.width <= box.x + box.width + 1e-9
        : rect.y >= box.y - 1e-9 && rect.y + rect.height <= box.y + box.height + 1e-9;
      const cut = side === "left" ? corner.endsWith("w") : side === "right" ? corner.endsWith("e")
        : side === "top" ? corner.startsWith("n") : corner.startsWith("s");
      expect(across, corner).toBe(cut);
    }
    expectTakenAsDrawn(t, handles, 1);
  });
});

describe("frames and dispose", () => {
  it("asks for no frame while nothing moves", LIMIT, async () => {
    const t = setup();
    await opened(t);
    expect(t.time.waiting()).toBe(0);
    const spot = emptySpot(t);
    t.live.hoverAt(pointer(spot.x, spot.y));
    expect(t.time.waiting()).toBe(1);
    t.time.frame();
    expect(t.time.waiting()).toBe(0);
  });

  it("dispose while the first shape is made leaves nothing", LIMIT, async () => {
    let finish: () => void = () => undefined;
    const t = setup({ firstWait: new Promise(resolve => { finish = resolve; }) });
    t.live.setShow("3d");
    await settle();
    t.live.dispose();
    expect(t.firstCalls[0]!.signal?.aborted).toBe(true);
    finish();
    await settle();
    expect(t.sessions).toHaveLength(0);
    expect(t.time.waiting()).toBe(0);
    expect(t.owner.records).toHaveLength(0);
    expect(t.owner.statuses).toHaveLength(0);
  });

  it("dispose while the engine starts closes the session that comes later", LIMIT, async () => {
    let finish: () => void = () => undefined;
    const t = setup({ openWait: new Promise(resolve => { finish = resolve; }) });
    t.live.setShow("3d");
    await settle();
    t.live.dispose();
    expect(t.pulls[0]!.signal?.aborted).toBe(true);
    finish();
    await settle();
    expect(t.sessions.every(session => session.closed)).toBe(true);
    expect(t.time.waiting()).toBe(0);
    expect(t.owner.records).toHaveLength(0);
  });

  it.each(["opening", "settling", "pulling", "settling a pull", "turning", "closing"] as const)(
    "dispose while %s leaves no frame, session or hold", LIMIT, async when => {
      const hold: LiveModel3dHold = {};
      const t = setup({ hold });
      if (when === "opening" || when === "settling") {
        t.live.setShow("3d");
        await settle();
        t.time.frame(0);
        if (when === "settling") t.time.frame(LIVE_OPEN_MS + 1);
      } else {
        await opened(t);
        if (when === "pulling" || when === "settling a pull") drag(t, atomSpot(t, 1), { x: 10, y: 10 });
        if (when === "settling a pull") t.live.release(1);
        if (when === "turning") drag(t, emptySpot(t), { x: 10, y: 10 });
        if (when === "closing") {
          t.live.setShow("2d");
          t.time.frame(10);
        }
      }
      const records = t.owner.records.length;
      t.live.dispose();
      expect(t.time.waiting()).toBe(0);
      expect(t.sessions.every(session => session.closed)).toBe(true);
      expect(hold.holder).toBeUndefined();
      expect(t.drawing.cleared()).toBeGreaterThan(0);
      t.sessions[0]?.converge();
      t.sessions[0]?.answer();
      t.live.setShow("both");
      t.live.update({ ...t.molecule });
      expect(t.live.press(pointer(0, 0))).toBeUndefined();
      expect(t.time.waiting()).toBe(0);
      expect(t.owner.records).toHaveLength(records);
    });
});

describe("pictures and records", () => {
  it.each(["ball-stick", "stick", "wireframe", "space-filling"] as const)(
    "at rest the live view draws what the page draws for its record (%s)", LIMIT, async style => {
      const t = setup({ molecule: { ...alanine, rotation: 25 } });
      store(t, await opened(t));
      t.live.setSetting("style", style);
      drag(t, emptySpot(t), { x: 35, y: -20 });
      t.live.release(1);
      const record = t.owner.records.at(-1)!.record;
      const molecule = store(t, record);
      expect(readModel3d(molecule).status).toBe("current");
      const plan = planPageSvgRender(pageOf([molecule]));
      const group = plan.fragments.find(fragment => fragment.key === `stored-model3d-${molecule.id}`);
      if (group?.kind !== "element") throw new Error("the page drew no model");
      expectSamePicture(t.drawing.last()!.model, group.children);
    });

  it("a fresh shape for an outdated record keeps its settings, show and extra keys", LIMIT, async () => {
    const t = setup();
    const record = await opened(t);
    const changed = { ...alanine, atoms: alanine.atoms.map((atom, index) => index === 0 ? { ...atom, element: "N" } : atom) };
    const outdated = withModel3d(changed, { ...record, show: "both", settings: { ...record.settings, style: "stick" }, later: { kept: 1 } });
    expect(readModel3d(outdated).status).toBe("outdated");
    const fresh = setup({ molecule: outdated });
    fresh.live.renew();
    await settle();
    fresh.time.frame(0);
    fresh.time.frame(LIVE_OPEN_MS + 1);
    fresh.sessions[0]!.converge();
    const made = fresh.owner.records.at(-1)!;
    expect(made.label).toBe("Update 3D model");
    expect(made.record).toMatchObject({ show: "both", settings: { style: "stick" }, later: { kept: 1 } });
    expect(readModel3d(withModel3d(changed, made.record)).status).toBe("current");
  });

  it("hydrogens a pull presses together are held apart in the picture, never in the record", LIMIT, async () => {
    const t = setup();
    await opened(t);
    t.live.setSetting("hydrogens", "all");
    t.time.frame();
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 15, y: 0 });
    // The first atom's two hydrogens, pressed to 0.1 Å apart by the drag.
    const hydrogens = session.state.hydrogens.slice();
    for (let axis = 0; axis < 3; axis += 1) hydrogens[3 + axis] = hydrogens[axis]! + (axis === 0 ? 0.1 : 0);
    session.send({ hydrogens });
    t.time.frame();
    const count = t.molecule.atoms.length;
    const h = (index: number) => t.drawing.last()!.atoms.find(atom => atom.id === String(index))!;
    expect(Math.hypot(h(count).x - h(count + 1).x, h(count).y - h(count + 1).y)).toBeGreaterThan(5);
    t.live.release(1);
    session.answer();
    const { record } = t.owner.records.at(-1)!;
    expect(record.coords3d.slice(3 * count, 3 * count + 6)).toEqual(Array.from(hydrogens.slice(0, 6), value => Math.round(value * 1e4) / 1e4));
  });

  it("follows the drawing when it is moved or turned on the page, recording nothing", LIMIT, async () => {
    const t = setup();
    const record = await opened(t);
    const molecule = withModel3d({ ...alanine, rotation: 30 }, record);
    t.molecule = molecule;
    t.live.update(molecule);
    t.time.frame();
    expect(t.owner.records).toHaveLength(1);
    expect(placeOf(t.live["model"]!.place)).toEqual(placeOf(storedModel3dView(molecule, record)));
    expectSamePicture(t.drawing.last()!.model, layoutLiveRecord(molecule, record, { color: "#ffffff", dark: false })!.fragments);
  });
});

/** The drawn coordinates of a record, the drawn atoms only. */
const drawnOf = (t: Live, record: Model3dRecordV1) => record.coords3d.slice(0, 3 * t.molecule.atoms.length);
const atRestOf = (session: FakeSession, t: Live) => Array.from(session.state.drawn.slice(0, 3 * t.molecule.atoms.length), value => Math.round(value * 1e4) / 1e4);

describe("records wait for the shape at rest", () => {
  it("pull, let go, turn before the settle comes back: one record of both once settled, and Esc is the page's again", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 5 });
    session.frame(0.3);
    t.live.release(1);
    expect(session.state.phase).toBe("settling");
    const spot = emptySpot(t);
    drag(t, spot, { x: 30, y: 10 });
    t.live.release(1);
    // The turn finished while the pull settles: it waits for the settle.
    expect(t.owner.records).toHaveLength(1);
    session.answer();
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Pull atom in 3D and turn 3D model"]);
    const record = t.owner.records[1]!.record;
    expect(drawnOf(t, record)).toEqual(atRestOf(session, t));
    expect(record.view.rotation).not.toEqual(t.owner.records[0]!.record.view.rotation);
    expect(t.live.escape()).toBe(false);
    t.time.frame(1000);
    expect(t.time.waiting()).toBe(0);
  });

  it("pull, let go, pull again before the settle comes back: both pulls share one record", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 5 });
    session.frame(0.3);
    t.live.release(1);
    drag(t, atomSpot(t, 1), { x: -10, y: 5 });
    session.answer();
    expect(session.state.phase).toBe("pulling");
    session.frame(0.2);
    expect(t.owner.records).toHaveLength(1);
    t.live.release(1);
    expect(t.owner.records).toHaveLength(1);
    session.answer();
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Pull atom in 3D"]);
    expect(drawnOf(t, t.owner.records[1]!.record)).toEqual(atRestOf(session, t));
    expect(t.live.escape()).toBe(false);
  });

  it("the engine drops a pull in the middle of the drag: nothing is recorded, and Esc is the page's again", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 5 });
    session.frame(0.3);
    session.drop("the engine stopped answering");
    session.reseed();
    t.live.release(1);
    expect(t.live.escape()).toBe(false);
    expect(t.owner.records).toHaveLength(1);
    expect(t.owner.statuses.at(-1)).toContain("put back");
  });

  it("3D to Both while a pull is held stores the shape from before the pull, once the put-back comes", LIMIT, async () => {
    const t = setup();
    const first = await opened(t);
    store(t, first);
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 5 });
    session.frame(0.4);
    t.live.setShow("both");
    t.time.frame(0);
    t.time.frame(1000);
    expect(t.owner.records).toHaveLength(1);
    session.answer();
    const { record, label } = t.owner.records.at(-1)!;
    expect(label).toBe("Show 2D and 3D");
    expect(record.coords3d).toEqual(first.coords3d);
    expect(record.show).toBe("both");
    t.live.release(1);
    expect(t.owner.records).toHaveLength(2);
  });

  it("to 2D with reduced motion while a pull is held: the session stays until the put-back, which is what is stored", LIMIT, async () => {
    const t = setup({ reduced: true });
    t.live.setShow("3d");
    await settle();
    t.sessions[0]!.converge();
    t.time.frame();
    const first = t.owner.records[0]!.record;
    store(t, first);
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 5 });
    session.frame(0.4);
    t.live.setShow("2d");
    t.time.frame();
    expect(t.live.state().phase).toBe("2d");
    expect(t.owner.records).toHaveLength(1);
    expect(session.closed).toBe(false);
    session.answer();
    const { record, label } = t.owner.records.at(-1)!;
    expect(label).toBe("Show in 2D");
    expect(record.coords3d).toEqual(first.coords3d);
    expect(session.closed).toBe(true);
  });

  it("dispose while a pull settles stores the turn done meanwhile with the last shape at rest, and says the pull was lost", LIMIT, async () => {
    const t = setup();
    const first = await opened(t);
    store(t, first);
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 5 });
    session.frame(0.4);
    t.live.release(1);
    drag(t, emptySpot(t), { x: 30, y: 10 });
    t.live.release(1);
    t.live.dispose();
    const { record, label } = t.owner.records.at(-1)!;
    expect(label).toBe("Turn 3D model");
    expect(record.coords3d).toEqual(first.coords3d);
    expect(record.view.rotation).not.toEqual(first.view.rotation);
    expect(t.owner.statuses.at(-1)).toContain("was not kept");
    expect(session.closed).toBe(true);
  });

  it("a record from outside while a pull settles is shown; what was due is said to be lost, never stored over it", LIMIT, async () => {
    const t = setup();
    const first = await opened(t);
    store(t, first);
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 5 });
    session.frame(0.4);
    t.live.release(1);
    store(t, { ...structuredClone(first), settings: { ...first.settings, style: "stick" } });
    session.answer();
    expect(t.owner.records).toHaveLength(1);
    expect(t.owner.statuses.at(-1)).toContain("was not kept");
    expect(t.live.escape()).toBe(false);
  });

  it("two records on their way to an owner that stores later never bring back an older place or end a turn", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    drag(t, emptySpot(t), { x: 30, y: 0 });
    t.live.release(1);
    drag(t, emptySpot(t), { x: 0, y: 30 });
    t.live.release(1);
    const [, one, two] = t.owner.records;
    drag(t, emptySpot(t), { x: 20, y: 20 });
    const turning = placeOf(t.live["model"]!.place);
    store(t, one!.record);
    expect(t.live.state().held).toBe(true);
    expect(placeOf(t.live["model"]!.place)).toEqual(turning);
    store(t, two!.record);
    expect(t.live.state().held).toBe(true);
    t.live.release(1);
    expect(t.owner.records).toHaveLength(4);
    expect(t.owner.records[3]!.record.view.rotation).toEqual(turning.rotation);
  });
});

describe("what a record holds", () => {
  it("on a reopened molecule with an OMe label, a click on an atom and a pull put back record nothing", LIMIT, async () => {
    const anisole = relabel(drawSmiles(await ensureRdkit(), "Oc1ccccc1"), { 0: "OMe" });
    const t = setup({ molecule: anisole });
    const record = await opened(t);
    const reopened = setup({ molecule: withModel3d(anisole, record) });
    reopened.time.frame();
    const atom = atomSpot(reopened, 3);
    expect(reopened.live.press(pointer(atom.x, atom.y))).toBe("held");
    await settle();
    const session = reopened.sessions[0]!;
    expect(session.standInHydrogens.length).toBeGreaterThan(0);
    reopened.live.release(1);
    session.answer();
    expect(reopened.owner.records).toHaveLength(0);
    drag(reopened, atomSpot(reopened, 3), { x: 15, y: 0 });
    session.frame(0.3);
    reopened.live.release(1);
    session.answer("put-back");
    expect(reopened.owner.records).toHaveLength(0);
    expect(reopened.owner.clicks()).toBe(1);
  });

  it("a new shape where the engine can't start says RDKit made it and holds its hydrogens, so a later engine pulls it", LIMIT, async () => {
    const placeHydrogens = await rdkitHydrogens();
    const t = setup({ refuse: "this build has no 3D engine", placeHydrogens });
    const record = await opened(t);
    expect(record.engine?.name).toBe("rdkit");
    expect(record.engine?.forceField).toBeUndefined();
    const hydrogens = record.atoms.filter(atom => atom.id === undefined);
    // Alanine's seven: three on the methyl, one on the stereocenter, two on N, one on O.
    expect(hydrogens.length).toBe(7);
    const stored = withModel3d(t.molecule, record);
    // The real session takes the stored hydrogens as they are.
    const seed = model3dSessionSeed(stored, record);
    const opening = await openAtomPull({
      molecule: stored, coords: seed.coords, checkStereo: () => undefined, placeHydrogens, transport: fakeEngineTransport().transport,
      engineStatus: async () => undefined, scheduleFrame: manualFrames().schedule, givenHydrogens: seed.givenHydrogens
    });
    expect(opening.status).toBe("ready");
    if (opening.status === "ready") opening.session.close();
    // And the live view of a later opening pulls it, and says the engine made the new shape.
    const later = setup({ molecule: stored, placeHydrogens });
    later.time.frame();
    expect(later.live.state().pullRefused).toBeUndefined();
    drag(later, atomSpot(later, 1), { x: 0, y: 1 });
    await settle();
    const session = later.sessions[0]!;
    expect(later.pulls[0]!.givenHydrogens?.parents).toHaveLength(7);
    expect(session.calls).toContain("grab 1");
    later.live.move(pointer(atomSpot(later, 1).x + 20, atomSpot(later, 1).y));
    session.frame(0.3);
    later.live.release(1);
    session.answer();
    expect(later.owner.records.at(-1)!.record.engine).toEqual(MODEL3D_ENGINE);
  });
});

describe("the box stays on the page", () => {
  const page = { x: 0, y: 0, width: 600, height: 600 };
  const keptOnPage = (box: LiveRect) => {
    const on = rectsMeet(box, page);
    expect(on).toBeDefined();
    expect(Math.min(on!.width, on!.height)).toBeGreaterThanOrEqual(32 - 1e-6);
  };

  async function inTheCorner(t: Live) {
    await opened(t);
    t.live.setSelected(true);
    t.time.frame();
    const box = t.live.box()!;
    drag(t, { x: box.x, y: box.y + box.height / 2 }, { x: 2000, y: 2000 });
    t.live.release(1);
    t.time.frame();
  }

  it("a resize can't take the model off the page; elsewhere the opposite corner stays", LIMIT, async () => {
    const t = setup({ reachable: page });
    await inTheCorner(t);
    const box = t.live.box()!;
    // The nw handle shrinks it toward its se corner, which is off the page.
    drag(t, handleSpot(t, "nw"), { x: 300, y: 300 });
    keptOnPage(t.live["onScreen"] ? t.live.box()! : box);
    t.live.release(1);
    t.time.frame();
    keptOnPage(t.live.box()!);
  });

  it("a double click on a handle can't take the model off the page", LIMIT, async () => {
    const t = setup({ reachable: page });
    await opened(t);
    t.live.setSelected(true);
    t.time.frame();
    let box = t.live.box()!;
    // Four times the size, then into the far corner.
    drag(t, handleSpot(t, "se"), { x: 3 * box.width, y: 3 * box.height });
    t.live.release(1);
    t.time.frame();
    box = t.live.box()!;
    drag(t, { x: box.x, y: box.y + box.height / 2 }, { x: 2000, y: 2000 });
    t.live.release(1);
    t.time.frame();
    box = t.live.box()!;
    const nw = handleSpot(t, "nw");
    expect(t.live.doubleClick(pointer(nw.x, nw.y))).toBe(true);
    t.time.frame();
    expect(t.live.size()).toBe(1);
    keptOnPage(t.live.box()!);
  });
});

describe("a record shown but not changed", () => {
  async function displayOnly(show: "3d" | "both" = "3d", options: Setup = {}) {
    const t = setup();
    const record = await opened(t, show);
    const odd = {
      ...structuredClone(record), atoms: [...record.atoms, { element: "C", parent: 0 }],
      bonds: [...record.bonds, [0, record.atoms.length, "single"]], coords3d: [...record.coords3d, 1, 1, 1]
    } as Model3dRecordV1;
    const molecule = withModel3d(alanine, odd);
    expect(readModel3d(molecule).status).toBe("current");
    const shown = setup({ ...options, molecule });
    shown.time.frame();
    expect(shown.owner.statuses.at(-1)).toContain("can be shown but not changed");
    expect(shown.live.state()).toMatchObject({ phase: "rest", show });
    return { shown, odd };
  }

  it("goes to 2D and back as it is", LIMIT, async () => {
    const { shown, odd } = await displayOnly();
    shown.live.setShow("2d");
    expect(shown.live.state()).toMatchObject({ phase: "2d", show: "2d", hidesDrawing: false });
    const { record, label } = shown.owner.records.at(-1)!;
    expect(label).toBe("Show in 2D");
    expect({ ...record, show: "3d", updatedAt: "" }).toEqual({ ...odd, updatedAt: "" });
    store(shown, record);
    expect(shown.live.state().phase).toBe("2d");
    shown.live.setShow("3d");
    expect(shown.owner.records.at(-1)!.record.show).toBe("3d");
    store(shown, shown.owner.records.at(-1)!.record);
    expect(shown.live.state()).toMatchObject({ phase: "rest", show: "3d" });
    expect(shown.drawing.last()?.model.length).toBeGreaterThan(0);
  });

  it("can be renewed", LIMIT, async () => {
    const { shown } = await displayOnly();
    shown.live.renew();
    await settle();
    shown.time.frame(0);
    shown.time.frame(LIVE_OPEN_MS + 1);
    shown.sessions[0]!.converge();
    const { record, label } = shown.owner.records.at(-1)!;
    expect(label).toBe("Update 3D model");
    expect(record.atoms.every(atom => atom.id !== undefined || atom.element === "H")).toBe(true);
    expect(record.show).toBe("3d");
  });

  it.each(["3d", "both"] as const)("a failed renewal draws the stored %s picture again", LIMIT, async show => {
    let answer = () => undefined as void;
    const waiting = new Promise<void>(resolve => { answer = resolve; });
    const { shown } = await displayOnly(show, { firstShape: async () => {
      await waiting;
      return { status: "unavailable", reason: "no conformer" };
    } });
    const drawn = shown.drawing.pictures.length;
    const cleared = shown.drawing.cleared();
    expect(shown.drawing.last()?.model.length).toBeGreaterThan(0);
    shown.live.renew();
    expect(shown.live.state().phase).toBe("preparing");
    shown.time.frame();
    expect(shown.drawing.cleared()).toBe(cleared + 1);
    answer();
    await settle();
    shown.time.frame();
    expect(shown.live.state()).toMatchObject({ phase: "rest", show });
    expect(shown.drawing.pictures).toHaveLength(drawn + 1);
    expect(shown.drawing.last()?.model.length).toBeGreaterThan(0);
  });

  it("a renewal given up for 2D shows the drawing, and the stored record says so", LIMIT, async () => {
    const { shown } = await displayOnly();
    shown.live.renew();
    expect(shown.live.state().phase).toBe("preparing");
    shown.live.setShow("2d");
    await settle();
    expect(shown.live.state()).toMatchObject({ phase: "2d", show: "2d" });
    expect(shown.owner.records.map(entry => [entry.label, entry.record.show])).toEqual([["Show in 2D", "2d"]]);
    expect(shown.sessions).toHaveLength(0);
  });
});

describe("renewals and openings", () => {
  it("records nothing, and says why, when the engine takes no new shape of a zinc complex", LIMIT, async () => {
    const t = setup({ molecule: zincWithFourWaters(), refuse: "the starting energy is too high", refuseCode: "start-failed" });
    t.live.setShow("3d");
    await settle();
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS + 10);
    expect(t.owner.records).toEqual([]);
    expect(t.owner.statuses).toContain("No 3D model: the starting energy is too high.");
    expect(t.live.state()).toMatchObject({ phase: "2d", show: "2d" });
    expect(t.live.settings()).toBeUndefined();
  });

  it("records a molecule without zinc as before when the engine takes no new shape", LIMIT, async () => {
    const t = setup({ refuse: "the starting energy is too high", refuseCode: "start-failed" });
    await opened(t);
    expect(t.owner.records).toHaveLength(1);
    expect(t.owner.statuses).not.toContain("No 3D model: the starting energy is too high.");
    expect(t.live.state().pullRefused).toBe("the starting energy is too high");
  });

  it("still shows a stored zinc model when the engine isn't there", LIMIT, async () => {
    const made = setup({ molecule: zincWithFourWaters() });
    const stored = withModel3d(made.molecule, await opened(made));
    expect(readModel3d(stored).status).toBe("current");
    const t = setup({ molecule: stored, refuse: "this build has no 3D engine" });
    t.live.setShow("3d");
    await settle();
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS + 10);
    expect(t.live.state().phase).toBe("rest");
    expect(t.owner.statuses.filter(status => status.startsWith("No 3D model"))).toEqual([]);
    expect(t.firstCalls).toHaveLength(0);
  });

  it.each(["the conformer worker is busy", "the conformer worker is busy."])("No 3D model, with %j, ends in one full stop", LIMIT, async reason => {
    const t = setup({ firstShape: async () => ({ status: "unavailable", reason }) });
    t.live.renew();
    await settle();
    expect(t.owner.statuses).toContain("No 3D model: the conformer worker is busy.");
  });

  it.each(["the drawing changed since", "the drawing changed since."])("A new 3D shape was made, with %j, ends in one full stop", LIMIT, async reason => {
    let why: string | undefined;
    const first = fakeFirstShape();
    const t = setup({ firstShape: async options => {
      const made = await first(options);
      return made.status === "ready" && why ? { ...made, shape: { ...made.shape, storedNotUsed: why } } : made;
    } });
    store(t, await opened(t));
    showAndStore(t, "2d");
    why = reason;
    t.live.renew();
    await settle();
    expect(t.owner.statuses).toContain("A new 3D shape was made: the drawing changed since.");
  });

  it.each(["no engine in this build", "no engine in this build."])("a refusal, with %j, leads with what matters and ends in one full stop", LIMIT, async reason => {
    const t = setup({ refuse: reason });
    await opened(t);
    expect(t.owner.statuses).toContain("Atoms can't be pulled. Dragging turns the model. Reason: no engine in this build.");
    expect(t.live.state().pullRefused).toBe("no engine in this build");
  });

  it("a renewal that fails leaves no mark on the next opening's label", LIMIT, async () => {
    let fail = true;
    const firstShape = fakeFirstShape();
    const t = setup({ firstShape: async options => fail ? { status: "unavailable", reason: "no conformer" } : firstShape(options) });
    t.live.renew();
    await settle();
    expect(t.live.state().phase).toBe("2d");
    fail = false;
    const record = await opened(t);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D"]);
    expect(record.show).toBe("3d");
  });

  it("an abandoned fresh shape is never stored later, and a renewal that ends in 2D closes its session", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 5 });
    session.frame(0.5);
    t.live.release(1);
    session.answer();
    t.live.setShow("2d");
    t.time.frame(0);
    t.time.frame(LIVE_CLOSE_MS + 1);
    const pulled = t.owner.records.at(-1)!.record;
    expect(pulled.show).toBe("2d");
    store(t, pulled);
    // A renewal of the 2D record, given up while its shape is still being finished.
    t.live.renew();
    await settle();
    expect(t.live.state().phase).toBe("preparing");
    t.live.setShow("2d");
    expect(t.sessions.at(-1)!.closed).toBe(true);
    t.live.setShow("3d");
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS + 1);
    await settle();
    const reopened = t.owner.records.at(-1)!;
    expect(reopened.label).toBe("Show in 3D");
    expect(reopened.record.coords3d).toEqual(pulled.coords3d);
    store(t, reopened.record);
    t.live.setShow("2d");
    t.time.frame(0);
    t.time.frame(LIVE_CLOSE_MS + 1);
    store(t, t.owner.records.at(-1)!.record);
    // A renewal that ends in 2D.
    t.live.renew();
    await settle();
    const fresh = t.sessions.at(-1)!;
    fresh.converge();
    const renewed = t.owner.records.at(-1)!;
    expect(renewed.label).toBe("Update 3D model");
    expect(renewed.record.show).toBe("2d");
    expect(fresh.closed).toBe(true);
    expect(t.live.state().phase).toBe("2d");
  });

  it("pulling is judged anew for a new shape", LIMIT, async () => {
    let refuse: string | undefined = "this build has no 3D engine";
    const t = setup({ refuse: () => refuse });
    store(t, await opened(t));
    expect(t.live.state().pullRefused).toBe("this build has no 3D engine");
    t.molecule = alanine;
    t.live.update({ ...alanine });
    refuse = undefined;
    t.live.renew();
    await settle();
    expect(t.live.state().pullRefused).toBeUndefined();
  });

  it("a refusal stays after Undo and Redo back to the shape it was for, and nothing new is said", LIMIT, async () => {
    const refusal = "Rejected UFF step because it would invert or flatten a stereocenter.";
    let refuse: string | undefined = refusal;
    const t = setup({ refuse: () => refuse, refuseCode: "stereo" });
    const first = await opened(t);
    store(t, first);
    // The engine's sentence is never shown: its own plain words are, in the panel's line and the status alike.
    const words = "it would turn over a stereocenter";
    expect(t.live.state().pullRefused).toBe(words);
    expect(t.owner.statuses.filter(message => message.startsWith("Atoms can't be pulled"))).toEqual([
      `Atoms can't be pulled. Dragging turns the model. Reason: ${words}.`
    ]);
    const said = t.owner.statuses.length;
    drag(t, emptySpot(t), { x: 30, y: 10 });
    t.live.release(1);
    const turned = t.owner.records.at(-1)!.record;
    expect(t.owner.records.at(-1)!.label).toBe("Turn 3D model");
    store(t, turned);
    // Undo, then Redo: the same shape, the same drawing.
    store(t, structuredClone(first));
    expect(t.live.state().pullRefused).toBe(words);
    const atom = atomSpot(t, 1);
    expect(t.live.hitTest(pointer(atom.x, atom.y))).toBe("space");
    store(t, structuredClone(turned));
    expect(t.live.state().pullRefused).toBe(words);
    expect(t.owner.statuses.slice(said).filter(message => message !== "")).toEqual([]);
    expect(t.pulls).toHaveLength(1);

    // Another shape is judged anew: tried at the next press on an atom, and allowed now.
    refuse = undefined;
    store(t, { ...structuredClone(turned), coords3d: turned.coords3d.map(value => value + 0.25) });
    expect(t.live.state().pullRefused).toBeUndefined();
    const again = atomSpot(t, 1);
    expect(t.live.hitTest(pointer(again.x, again.y))).toBe("atom");
  });

  it("a refusal after a session that had worked and then stopped is judged anew after Undo", LIMIT, async () => {
    const t = setup();
    const first = await opened(t);
    store(t, first);
    drag(t, emptySpot(t), { x: 30, y: 10 });
    t.live.release(1);
    store(t, t.owner.records.at(-1)!.record);
    t.sessions[0]!.fail("the 3D engine stopped: Interactive 3D holds another atom.");
    // A request the engine could not take is the engine's fault, never the shape's.
    expect(t.live.state().pullRefused).toBe("the 3D engine can't be used here");
    expect(t.owner.statuses.at(-1)).toBe("Atoms can't be pulled. Dragging turns the model. Reason: the 3D engine can't be used here.");
    store(t, structuredClone(first));
    expect(t.live.state().pullRefused).toBeUndefined();
  });

  it("a refusal is judged anew when the drawing changed, though the shape is the same", LIMIT, async () => {
    const refusal = "the shape doesn't match the drawing: the stereocenter at C2 would invert";
    let refuse: string | undefined = refusal;
    const t = setup({ refuse: () => refuse, refuseCode: "stereo" });
    const first = await opened(t);
    store(t, first);
    expect(t.live.state().pullRefused).toBe(refusal);
    drag(t, emptySpot(t), { x: 30, y: 10 });
    t.live.release(1);
    store(t, t.owner.records.at(-1)!.record);
    refuse = undefined;
    // Undo to the first record, on a drawing with an atom moved a little: the same shape, another drawing.
    const moved = { ...t.molecule, atoms: t.molecule.atoms.map((atom, index) => index === 0 ? { ...atom, x: atom.x + 0.5 } : atom) };
    t.molecule = withModel3d(moved, structuredClone(first));
    expect(readModel3d(t.molecule).status).toBe("current");
    t.live.update(t.molecule);
    t.time.frame();
    expect(t.live.state().pullRefused).toBeUndefined();
  });

  it.each([
    ["start-timeout", "the 3D engine didn't start: no answer in time", false],
    ["start-failed", "the 3D engine didn't start: the worker could not be created", false],
    ["no-worker", "this window has no worker for hydrogens", false],
    ["hydrogens", "hydrogens could not be placed: the job was dropped", false],
    ["hydrogens", "C2 would have 1 hydrogen in 3D where the drawing has 2", true],
    ["metal", "pulling a molecule with a metal (Mg) isn't supported", true],
    ["too-large", "the molecule has more than 500 atoms", true]
  ] as const)("a %s refusal (%s) is kept over Undo and Redo: %s", LIMIT, async (code, reason, kept) => {
    let refuse: string | undefined = reason;
    const t = setup({ refuse: () => refuse, refuseCode: code });
    const first = await opened(t);
    store(t, first);
    expect(t.live.state().pullRefused).toBe(reason);
    drag(t, emptySpot(t), { x: 30, y: 10 });
    t.live.release(1);
    const turned = t.owner.records.at(-1)!.record;
    store(t, turned);
    refuse = undefined;
    // Undo, then Redo: the same shape on the same drawing.
    store(t, structuredClone(first));
    store(t, structuredClone(turned));
    const atom = atomSpot(t, 1);
    if (kept) {
      expect(t.live.state().pullRefused).toBe(reason);
      expect(t.live.hitTest(pointer(atom.x, atom.y))).toBe("space");
      return;
    }
    // A passing one is forgotten: the next press on an atom tries the engine again.
    expect(t.live.state().pullRefused).toBeUndefined();
    expect(t.live.hitTest(pointer(atom.x, atom.y))).toBe("atom");
    expect(t.live.press(pointer(atom.x, atom.y))).toBe("held");
    await settle();
    expect(t.pulls).toHaveLength(2);
    expect(t.live.state().pullRefused).toBeUndefined();
  });

  it("a pull takes its atom from the engine's positions, never from hydrogens the picture holds apart", LIMIT, async () => {
    const t = setup();
    await opened(t);
    t.live.setSetting("hydrogens", "all");
    t.time.frame();
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 15, y: 0 });
    const hydrogens = session.state.hydrogens.slice();
    for (let axis = 0; axis < 3; axis += 1) hydrogens[3 + axis] = hydrogens[axis]! + (axis === 0 ? 0.1 : 0);
    session.frame({ hydrogens });
    t.live.release(1);
    t.time.frame();
    const count = t.molecule.atoms.length;
    // Still settling: the picture holds the pressed hydrogen apart.
    const shown = atomSpot(t, count + 1);
    expect(t.live.press(pointer(shown.x, shown.y))).toBe("held");
    t.live.move(pointer(shown.x + 4, shown.y));
    const aim = session.aims.at(-1)!;
    const engine = [hydrogens[3]!, hydrogens[4]!, hydrogens[5]!];
    expect(Math.hypot(aim[0] - engine[0]!, aim[1] - engine[1]!, aim[2] - engine[2]!)).toBeLessThan(0.3);
  });
});

describe("Both stands the model beside its drawing", () => {
  const page = { x: -1000, y: -1000, width: 4000, height: 4000 };
  const drawingOf = (t: Live) => moleculeDrawnBounds(t.molecule)!;

  it("right of the drawing, at the first free place, in the one record of that action; back in 3D in the drawing's place", LIMIT, async () => {
    const t = setup({ surroundings: () => ({ page, taken: [] }) });
    const opening = await opened(t, "both");
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show 2D and 3D"]);
    const drawing = drawingOf(t);
    let box = t.live.box()!;
    expect(rectsMeet(box, drawing)).toBeUndefined();
    expect(box.x).toBeGreaterThan(drawing.x + drawing.width);
    expect(opening.view.offset.x).toBeGreaterThan(0);
    store(t, opening);
    t.live.setShow("3d");
    t.time.frame(0);
    t.time.frame(1000);
    const back = t.owner.records.at(-1)!;
    expect(back.label).toBe("Show in 3D");
    expect(back.record.view.offset).toEqual({ x: 0, y: 0 });
    store(t, back.record);
    box = t.live.box()!;
    expect(rectsMeet(box, drawing)).toBeDefined();
  });

  it("below when the right is taken, left when that is too, and where the user put it when that leaves the drawing free", LIMIT, async () => {
    let taken: LiveRect[] = [];
    const t = setup({ surroundings: () => ({ page, taken }) });
    const first = await opened(t);
    store(t, first);
    const drawing = drawingOf(t);
    taken = [{ x: drawing.x + drawing.width + 1, y: drawing.y - 500, width: 2000, height: drawing.height + 1000 }];
    t.live.setShow("both");
    t.time.frame(0);
    t.time.frame(1000);
    let box = t.live.box()!;
    expect(box.y).toBeGreaterThan(drawing.y + drawing.height);
    expect(t.owner.records.at(-1)!.label).toBe("Show 2D and 3D");
    const tall = box.height;
    store(t, t.owner.records.at(-1)!.record);
    t.live.setShow("3d");
    t.time.frame(0);
    t.time.frame(1000);
    store(t, t.owner.records.at(-1)!.record);
    // Below is taken too, clear of where the model would stand on the left.
    taken.push({ x: drawing.x - 500, y: drawing.y + drawing.height / 2 + tall, width: 3000, height: 2000 });
    t.live.setShow("both");
    t.time.frame(0);
    t.time.frame(1000);
    box = t.live.box()!;
    expect(box.x + box.width).toBeLessThan(drawing.x);
    store(t, t.owner.records.at(-1)!.record);
    // Moved by the user to a free spot above, it stays there the next time.
    t.live.setShow("3d");
    t.time.frame(0);
    t.time.frame(1000);
    store(t, t.owner.records.at(-1)!.record);
    t.live.setSelected(true);
    t.time.frame();
    box = t.live.box()!;
    drag(t, { x: box.x, y: box.y + box.height / 2 }, { x: 0, y: -(box.y + box.height - drawing.y) - 40 });
    t.live.release(1);
    store(t, t.owner.records.at(-1)!.record);
    const placed = t.live.box()!;
    t.live.setShow("both");
    t.time.frame(0);
    t.time.frame(1000);
    expect(t.live.box()).toEqual(placed);
    expect(t.owner.records.at(-1)!.label).toBe("Show 2D and 3D");
  });
});

describe("Both finds the free place nearest to the drawing", () => {
  const page = { x: -1000, y: -1000, width: 4000, height: 4000 };
  const GAP = 14;

  /** A frame of four rects round the drawing, `inner` from it and `thick` wide: none of the four places beside it fits. */
  const frameAround = (drawing: LiveRect, inner: number, thick: number): LiveRect[] => {
    const out = { x: drawing.x - inner - thick, y: drawing.y - inner - thick, width: drawing.width + 2 * (inner + thick), height: drawing.height + 2 * (inner + thick) };
    return [
      { x: out.x, y: out.y, width: out.width, height: thick },
      { x: out.x, y: out.y + out.height - thick, width: out.width, height: thick },
      { x: out.x, y: out.y + thick, width: thick, height: out.height - 2 * thick },
      { x: out.x + out.width - thick, y: out.y + thick, width: thick, height: out.height - 2 * thick }
    ];
  };

  it("four sides taken, room farther away: it stands just past what is taken, covering nothing", LIMIT, async () => {
    let taken: LiveRect[] = [];
    const t = setup({ reachable: page, surroundings: () => ({ page, taken }) });
    store(t, await opened(t));
    const alone = wholeBox(t);
    const drawing = moleculeDrawnBounds(t.molecule)!;
    const thick = 2 * Math.max(alone.width, alone.height);
    taken = frameAround(drawing, 2, thick);
    showAndStore(t, "both");
    const box = wholeBox(t);
    for (const other of [drawing, ...taken]) expect(rectsMeet(box, other)).toBeUndefined();
    expect(rectInside(box, page)).toBe(true);
    // Nearest: a gap past the frame's outside on one side, and in line with the drawing.
    const outside = { x: drawing.x - 2 - thick, y: drawing.y - 2 - thick, right: drawing.x + drawing.width + 2 + thick, bottom: drawing.y + drawing.height + 2 + thick };
    const gaps = [box.x - outside.right, outside.x - box.x - box.width, box.y - outside.bottom, outside.y - box.y - box.height];
    expect(Math.max(...gaps)).toBeCloseTo(GAP, 6);
    const middle = { x: box.x + box.width / 2 - drawing.x - drawing.width / 2, y: box.y + box.height / 2 - drawing.y - drawing.height / 2 };
    expect(Math.min(Math.abs(middle.x), Math.abs(middle.y))).toBeLessThan(1e-6);
  });

  it("the four places keep their order before it: right of the drawing when that is free", LIMIT, async () => {
    const t = setup({ reachable: page, surroundings: () => ({ page, taken: [] }) });
    store(t, await opened(t));
    showAndStore(t, "both");
    const drawing = moleculeDrawnBounds(t.molecule)!, box = wholeBox(t);
    expect(box.x).toBeCloseTo(drawing.x + drawing.width + GAP, 6);
  });

  it("a full page: as before, right of the drawing over other things", LIMIT, async () => {
    const t = setup({ reachable: page, surroundings: () => ({ page, taken: [page] }) });
    store(t, await opened(t));
    showAndStore(t, "both");
    const drawing = moleculeDrawnBounds(t.molecule)!, box = wholeBox(t);
    expect(box.x).toBeCloseTo(drawing.x + drawing.width + GAP, 6);
  });

  it("a remembered place still wins over a free one", LIMIT, async () => {
    let taken: LiveRect[] = [];
    const memory: LiveModel3dMemory = {};
    const t = setup({ reachable: page, surroundings: () => ({ page, taken }), memory });
    store(t, await opened(t));
    const drawing = moleculeDrawnBounds(t.molecule)!;
    taken = frameAround(drawing, 2, 300);
    const remembered = { x: 40, y: -30 };
    memory.beside = { offset: remembered, molecule: t.molecule };
    expect(showAndStore(t, "both").record.view.offset).toEqual(remembered);
  });

  it("a tiny model on a large, deeply zoomed page: a bounded grid, and the place found is free", () => {
    // A page of a million units a side, a box of a tenth of a unit: a grid of cells the box's size would have 1e14.
    const area = { x: 0, y: 0, width: 1e6, height: 1e6 };
    const drawing = { x: 500_000, y: 500_000, width: 0.2, height: 0.1 };
    const box = { ...drawing, width: 0.1, height: 0.1 };
    const gap = 0.02;
    for (const taken of [[], frameAround(drawing, 0.01, 0.5), [...frameAround(drawing, 0.01, 0.5), { x: 0, y: 0, width: 400_000, height: 1e6 }]]) {
      const found = nearestFreePlace(box, drawing, area, taken, gap);
      expect(found).toBeDefined();
      const at = { ...box, x: box.x + found!.x, y: box.y + found!.y };
      expect(rectInside(at, area)).toBe(true);
      // Free of everything grown by the gap, as the search has it: touching is free.
      for (const other of [drawing, ...taken]) {
        const grown = { x: other.x - gap, y: other.y - gap, width: other.width + 2 * gap, height: other.height + 2 * gap };
        expect(at.x < grown.x + grown.width - 1e-9 && at.x + at.width > grown.x + 1e-9 &&
          at.y < grown.y + grown.height - 1e-9 && at.y + at.height > grown.y + 1e-9).toBe(false);
      }
      // Still beside the drawing, not somewhere far off on the page.
      expect(Math.hypot(at.x - drawing.x, at.y - drawing.y)).toBeLessThan(2);
    }
  });

  it("2,000 objects: found in a few milliseconds, full or with room far away", () => {
    const drawing = { x: 1000, y: 1000, width: 60, height: 40 };
    const box = { x: 1000, y: 1000, width: 80, height: 70 };
    const area = { x: 0, y: 0, width: 2400, height: 2400 };
    // A 45 × 45 grid of small objects; the full page has them close, the other leaves one cell free at a corner.
    const grid = (step: number, skip?: (i: number, j: number) => boolean) => {
      const out: LiveRect[] = [];
      for (let i = 0; i < 45; i += 1) for (let j = 0; j < 45 && out.length < 2_000; j += 1) {
        if (!skip?.(i, j)) out.push({ x: i * step, y: j * step, width: step - 5, height: step - 5 });
      }
      return out;
    };
    const full = grid(54);
    expect(full).toHaveLength(2_000);
    const roomy = [...grid(54, (i, j) => i < 3 && j < 3), { x: 0, y: 0, width: 1, height: 1 }];
    const time = (taken: LiveRect[]) => {
      nearestFreePlace(box, drawing, area, taken, GAP);
      const started = performance.now();
      const found = nearestFreePlace(box, drawing, area, taken, GAP);
      return { ms: performance.now() - started, found };
    };
    const none = time(full);
    expect(none.found).toBeUndefined();
    const far = time(roomy);
    expect(far.found).toBeDefined();
    const at = { ...box, x: box.x + far.found!.x, y: box.y + far.found!.y };
    for (const other of [drawing, ...roomy]) expect(rectsMeet(at, other)).toBeUndefined();
    console.info(`nearestFreePlace with 2,000 objects: ${none.ms.toFixed(2)} ms full, ${far.ms.toFixed(2)} ms with room far away`);
    // A few milliseconds; the bound leaves room for a busy test machine.
    expect(Math.max(none.ms, far.ms)).toBeLessThan(40);
  });
});

/** Asks for a show and lets the animation end; stores the record it hands out, if any. */
function showAndStore(t: Live, show: "2d" | "3d" | "both") {
  const count = t.owner.records.length;
  t.live.setShow(show);
  t.time.frame(0);
  t.time.frame(1000);
  const entry = t.owner.records.at(-1)!;
  if (t.owner.records.length > count) store(t, entry.record);
  return entry;
}

/** The box at rest, not cut to the reachable page as `box()` is. */
const wholeBox = (t: Live): LiveRect => t.live["restBox"](t.live["model"]!)!;

describe("alone, the model stands in its drawing's place unless the user put it elsewhere", () => {
  const page = { x: -1000, y: -1000, width: 4000, height: 4000 };

  it("Both, then 2D: the record keeps the place alone, the drawing's; 2D then 3D keeps the record's place, in a new view too", LIMIT, async () => {
    const t = setup({ surroundings: () => ({ page, taken: [] }) });
    store(t, await opened(t, "both"));
    const drawing = moleculeDrawnBounds(t.molecule)!;
    expect(rectsMeet(t.live.box()!, drawing)).toBeUndefined();
    const flat = showAndStore(t, "2d");
    expect(flat.label).toBe("Show in 2D");
    // Stored in 2D, the record holds where the model stands alone, not the place beside the drawing.
    expect(flat.record.view.offset).toEqual({ x: 0, y: 0 });
    const alone = showAndStore(t, "3d");
    expect(alone.label).toBe("Show in 3D");
    expect(alone.record.view.offset).toEqual({ x: 0, y: 0 });
    expect(rectsMeet(t.live.box()!, drawing)).toBeDefined();

    // A record stored in 2D at a place of its own opens there in 3D.
    const placed = { ...flat.record, view: { ...flat.record.view, offset: { x: 37, y: -11 } } };
    const later = setup({ molecule: withModel3d(alanine, placed), surroundings: () => ({ page, taken: [] }) });
    later.time.frame();
    expect(showAndStore(later, "3d").record.view.offset).toEqual({ x: 37, y: -11 });
  });

  it("moved while alone, it comes back there after Both, and after Both, 2D and 3D", LIMIT, async () => {
    const t = setup({ surroundings: () => ({ page, taken: [] }) });
    store(t, await opened(t));
    t.live.setSelected(true);
    t.time.frame();
    const box = t.live.box()!;
    drag(t, { x: box.x, y: box.y + box.height / 2 }, { x: 0, y: -12 });
    t.live.release(1);
    const moved = t.owner.records.at(-1)!;
    expect(moved.label).toBe("Move 3D model");
    store(t, moved.record);
    const placed = t.live.box();
    const beside = showAndStore(t, "both");
    expect(beside.record.view.offset).not.toEqual(moved.record.view.offset);
    expect(showAndStore(t, "3d").record.view.offset).toEqual(moved.record.view.offset);
    expect(t.live.box()).toEqual(placed);
    showAndStore(t, "both");
    expect(showAndStore(t, "2d").record.view.offset).toEqual(moved.record.view.offset);
    expect(showAndStore(t, "3d").record.view.offset).toEqual(moved.record.view.offset);
  });

  it("a place the user gave it while its opening still settled is not lost by 3D, Both, 3D", LIMIT, async () => {
    const t = setup({ surroundings: () => ({ page, taken: [] }) });
    t.live.setShow("3d");
    await settle();
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS + 10);
    expect(t.live.state().phase).toBe("settling");
    t.live.setSelected(true);
    t.time.frame();
    const box = t.live.box()!;
    drag(t, { x: box.x, y: box.y + box.height / 2 }, { x: 0, y: -12 });
    t.live.release(1);
    const moved = t.owner.records.at(-1)!;
    expect(moved.label).toBe("Move 3D model");
    store(t, moved.record);
    showAndStore(t, "both");
    expect(showAndStore(t, "3d").record.view.offset).toEqual(moved.record.view.offset);
  });

  it("Both with no free place on the page stands it beside its drawing within reach, over other things", LIMIT, async () => {
    const reach = { ...page };
    const t = setup({ reachable: reach, surroundings: () => ({ page, taken: [page] }) });
    store(t, await opened(t));
    const alone = wholeBox(t);
    const drawing = moleculeDrawnBounds(t.molecule)!;
    // Reachable only around the drawing: no place beside it fits.
    const middle = { x: drawing.x + drawing.width / 2, y: drawing.y + drawing.height / 2 };
    Object.assign(reach, { x: middle.x - 0.8 * alone.width, y: middle.y - 0.8 * alone.height, width: 1.6 * alone.width, height: 1.6 * alone.height });
    showAndStore(t, "both");
    const box = wholeBox(t);
    expect(box.x).toBeGreaterThanOrEqual(reach.x - 1e-6);
    expect(box.y).toBeGreaterThanOrEqual(reach.y - 1e-6);
    expect(box.x + box.width).toBeLessThanOrEqual(reach.x + reach.width + 1e-6);
    expect(box.y + box.height).toBeLessThanOrEqual(reach.y + reach.height + 1e-6);
    // Moved toward the right, where Both stands it first.
    expect(box.x).toBeGreaterThan(alone.x);
  });
});

describe("no finished action is lost", () => {
  it("a setting changed while a renewal is prepared is in the renewal's record", LIMIT, async () => {
    let gate: Promise<void> | undefined;
    let open = () => undefined as void;
    const first = fakeFirstShape();
    const t = setup({ firstShape: async asked => { await gate; return first(asked); } });
    store(t, await opened(t));
    showAndStore(t, "2d");
    gate = new Promise<void>(resolve => { open = resolve; });
    const count = t.owner.records.length;
    t.live.renew();
    expect(t.live.state().phase).toBe("preparing");
    t.live.setSetting("style", "stick");
    expect(t.owner.records).toHaveLength(count);
    // The state that answers a store holds it while the shape is still made, and a slider's store from it is taken.
    expect(t.live.settings()?.style).toBe("stick");
    const fade = t.live.settings()!.depthFade;
    t.live.setSetting("depthFade", 0.6, fade);
    expect(t.live.settings()?.depthFade).toBe(0.6);
    open();
    await settle();
    t.sessions.at(-1)!.converge();
    expect(t.owner.records).toHaveLength(count + 1);
    const renewed = t.owner.records.at(-1)!;
    expect(renewed.label).toBe("Update 3D model");
    expect(renewed.record.settings.style).toBe("stick");
    expect(renewed.record.settings.depthFade).toBe(0.6);
    expect(renewed.record.show).toBe("2d");
  });

  it("a style and a depth fade chosen while the engine-less opening places its own hydrogens are in the model, its record and the panel's state", LIMIT, async () => {
    // A molecule with a metal (or a build without the engine) waits for RDKit's hydrogens after everything else.
    const rdkit = await rdkitHydrogens();
    let open = () => undefined as void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    let waiting = false;
    const t = setup({
      refuse: "this build has no 3D engine",
      placeHydrogens: async (molfile, shape, signal) => { waiting = true; await gate; return rdkit(molfile, shape, signal); }
    });
    t.live.setShow("3d");
    await settle();
    expect(waiting).toBe(true);
    expect(t.live.state().phase).toBe("preparing");
    t.live.setSetting("style", "stick");
    const fade = t.live.settings()!.depthFade;
    t.live.setSetting("depthFade", 0.6, fade);
    // The panel shows them as taken at once.
    expect(t.live.settings()).toMatchObject({ style: "stick", depthFade: 0.6 });
    open();
    await settle();
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS + 10);
    expect(t.live.state().phase).toBe("rest");
    // The model (what the panel reads once it exists) and the opening's one record keep them.
    expect(t.live.settings()).toMatchObject({ style: "stick", depthFade: 0.6 });
    expect(t.owner.records).toHaveLength(1);
    expect(t.owner.records[0]!.record.settings).toMatchObject({ style: "stick", depthFade: 0.6 });
    expect(t.owner.records[0]!.record.show).toBe("3d");
  });

  it("a renewal while the model's own records are on their way keeps what they hold; one given up keeps the setting as its own step", LIMIT, async () => {
    let gate: Promise<void> | undefined;
    let open = () => undefined as void;
    const first = fakeFirstShape();
    const t = setup({ firstShape: async asked => { await gate; return first(asked); } });
    store(t, await opened(t));
    t.live.setSetting("background", "card");
    t.live.setShow("2d");
    t.time.frame(0);
    t.time.frame(1000);
    expect(t.owner.records.map(entry => entry.label).slice(-2)).toEqual(["Change 3D background", "Show in 2D"]);
    // Neither is stored yet.
    t.live.renew();
    await settle();
    // Avogadro finishes the new shape: it differs from the old one.
    t.sessions.at(-1)!.chunk(0.05);
    t.sessions.at(-1)!.converge();
    const renewed = t.owner.records.at(-1)!;
    expect(renewed.label).toBe("Update 3D model");
    expect(renewed.record.settings.background).toBe("card");
    expect(renewed.record.show).toBe("2d");
    for (const entry of t.owner.records.slice(-3)) store(t, entry.record);

    gate = new Promise<void>(resolve => { open = resolve; });
    t.live.renew();
    t.live.setSetting("look", "flat");
    t.live.setShow("2d");
    open();
    await settle();
    const kept = t.owner.records.at(-1)!;
    expect(kept.label).toBe("Change 3D look");
    expect(kept.record.settings.look).toBe("flat");
  });

  it("dispose while a second pull is held stores the first one as it settled, never the second's strained shape", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 0 });
    session.frame(0.3);
    t.live.release(1);
    t.time.frame();
    drag(t, atomSpot(t, 0), { x: -20, y: 0 });
    expect(session.answer()).toBe(true);
    const settled = [...session.state.drawn, ...session.state.hydrogens];
    session.frame(0.2);
    expect(t.owner.records).toHaveLength(1);
    t.live.dispose();
    const last = t.owner.records.at(-1)!;
    expect(last.label).toBe("Pull atom in 3D");
    expect(last.record.coords3d).toHaveLength(settled.length);
    last.record.coords3d.forEach((value, index) => expect(Math.abs(value - settled[index]!)).toBeLessThan(1e-4));
    expect(t.owner.statuses.some(status => status.includes("not kept"))).toBe(false);
  });
});

describe("Esc is the model's only when it puts something back", () => {
  it("not after a put-back the engine is still taking up again", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 0 });
    session.frame(0.3);
    t.live.release(1);
    session.answer("put-back");
    expect(session.state.phase).toBe("settling");
    expect(t.live.escape()).toBe(false);
    expect(session.calls).not.toContain("cancel");
    session.reseed();
    expect(session.state.phase).toBe("ready");
    expect(t.owner.records).toHaveLength(1);
  });

  it("after Esc on a second pull, the first one's settle is no longer Esc's: it finishes and is recorded", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 0 });
    session.frame(0.3);
    t.live.release(1);
    t.time.frame();
    drag(t, atomSpot(t, 0), { x: -20, y: 0 });
    expect(t.live.escape()).toBe(true);
    t.live.release(1);
    expect(t.live.escape()).toBe(false);
    expect(session.answer()).toBe(true);
    await settle();
    expect(session.state.phase).toBe("ready");
    const last = t.owner.records.at(-1)!;
    expect(last.label).toBe("Pull atom in 3D");
    expect(keyOf(last.record.coords3d)).toBe(keyOf([...session.state.drawn, ...session.state.hydrogens]));
  });
});

const keyOf = (values: ArrayLike<number>) => Array.from(values, value => Math.round(value * 10_000) / 10_000 || 0).join(",");

describe("a settle past the animation's limit, through a real session on the fake engine", () => {
  it("ends in one stored record, which holds the end shape", LIMIT, async () => {
    const STEPS = 60;
    let asked = 0;
    // Each chunk moves every atom 0.001 Å along x from the engine's own shape; the last one converges.
    const engine = fakeEngineTransport({
      change(request, messages) {
        if (request.type !== "optimizeStep") return;
        asked += 1;
        const settled = asked >= STEPS;
        messages.find(message => message.type === "response")!.result = {
          iterationsRun: request.iterations ?? 10, energy: 1, maxForce: settled ? 0 : 1, maxAtomMove: 0.001, settled,
          ...(settled ? { stopReason: "converged" } : {})
        };
        for (const message of messages) {
          const moved = message.coords3dByAtomId as Record<string, { x: number }> | undefined;
          if (moved) for (const [id, point] of Object.entries(moved)) moved[id] = { ...point, x: point.x + 0.001 * asked };
        }
      }
    });
    const time = manualTime();
    const owner = recordingOwner();
    const placeHydrogens = await rdkitHydrogens();
    let session: AtomPullSession | undefined;
    let late = 0;
    const live = new LiveModel3d({
      molecule: alanine, owner: owner.owner, surface: recordingSurface().surface, clock: time.clock, scheduleFrame: time.schedule,
      firstShape: fakeFirstShape(), stereoCheck: async () => () => undefined, pullOptions: { placeHydrogens },
      openPull: async asked => {
        const opening = await openAtomPull({
          ...asked, transport: engine.transport, engineStatus: async () => undefined, clock: time.clock,
          trace: event => { if (event.kind === "optimize" && event.late) late += 1; }
        });
        if (opening.status === "ready") session = opening.session;
        return opening;
      }
    });
    live.setShow("3d");
    // A second a frame: the run is past its 5 s within a few frames, and goes on without them to its end.
    for (let frame = 0; frame < 400 && session?.state.phase !== "ready"; frame += 1) {
      await settle();
      time.frame(1000);
    }
    expect(session!.state.optimizationStopReason).toBe("converged");
    for (let frame = 0; frame < 5; frame += 1) {
      await settle();
      time.frame();
    }
    expect(asked).toBe(STEPS);
    expect(late).toBeGreaterThan(STEPS / 2);
    expect(live.state().phase).toBe("rest");
    expect(owner.records.map(entry => entry.label)).toEqual(["Show in 3D"]);
    const { record } = owner.records[0]!;
    const end = session!.state.drawn;
    expect(end[0]).toBeCloseTo(fakeShape(alanine)[0]! + 0.001 * STEPS, 9);
    expect(record.coords3d.slice(0, end.length)).toEqual(Array.from(end, value => Math.round(value * 1e4) / 1e4));
    live.dispose();
  });
});

describe("the fake session answers as the real one does", () => {
  /** The phases a session reports from now on, and whether its shape is the one it had now. */
  function trace(session: { state: { drawn: Float64Array }; subscribe(listener: (state: { phase: string; drawn: Float64Array }) => void): () => void }) {
    const start = keyOf(session.state.drawn);
    const out: string[] = [];
    session.subscribe(state => {
      const entry = keyOf(state.drawn) === start ? state.phase : `${state.phase}, moved`;
      if (out.at(-1) !== entry) out.push(entry);
    });
    return out;
  }

  async function both(guard = false) {
    const placeHydrogens = await rdkitHydrogens();
    const frames = manualFrames();
    const engine = fakeEngineTransport({
      change: (request, messages) => {
        if (!guard || request.type !== "endDrag" || request.cancelled) return;
        for (const message of messages) if (message.forceField) message.forceField = { ...message.forceField, status: "guarded", warning: "put back" };
      }
    });
    const coords = Float64Array.from(alanine.atoms.flatMap((atom, index) => [atom.x / 30, -atom.y / 30, 0.5 * Math.sin(index * 1.3)]));
    const opening = await openAtomPull({
      molecule: alanine, coords, checkStereo: () => undefined, placeHydrogens, transport: engine.transport,
      engineStatus: async () => undefined, scheduleFrame: frames.schedule
    });
    if (opening.status !== "ready") throw new Error(opening.reason);
    const real = opening.session;
    const fake = new FakeSession(real.state.drawn, real.state.hydrogens, real.state.hydrogenParents);
    const at = (atom: number, dx: number) => [real.state.drawn[3 * atom]! + dx, real.state.drawn[3 * atom + 1]!, real.state.drawn[3 * atom + 2]!] as const;
    return { real, fake, frames, engine, at, traces: { real: trace(real), fake: trace(fake) } };
  }

  it("a grab let go before the engine began resolves by itself; an aim within the start distance begins nothing", LIMIT, async () => {
    const t = await both();
    for (const session of [t.real, t.fake]) {
      session.grab(1);
      session.aim(t.at(1, 0.01));
      session.release();
    }
    await t.real.whenIdle();
    await settle();
    expect(t.engine.types()).not.toContain("beginDrag");
    expect(t.fake.frame()).toBe(false);
    expect(t.traces.fake).toEqual(t.traces.real);
    expect(t.traces.real).toEqual(["pulling", "settling", "ready"]);
    t.real.close();
  });

  it("a put-back goes through settling and a new seed", LIMIT, async () => {
    const t = await both(true);
    for (const session of [t.real, t.fake]) {
      session.grab(1);
      session.aim(t.at(1, 0.5));
    }
    await t.real.whenQuiet();
    t.fake.frame({ drawn: t.real.state.drawn });
    for (const session of [t.real, t.fake]) session.release();
    await t.real.whenIdle();
    t.fake.answer("put-back");
    expect(t.fake.state.phase).toBe("settling");
    t.fake.reseed();
    expect(t.engine.types().slice(-2)).toEqual(["endDrag", "createSession"]);
    expect(t.traces.fake).toEqual(t.traces.real);
    expect(t.traces.real).toEqual(["pulling", "pulling, moved", "settling, moved", "settling", "ready"]);
    t.real.close();
  });

  it("an optimization cancelled while a chunk is out reports ready, settling, ready", LIMIT, async () => {
    const t = await both();
    for (const session of [t.real, t.fake]) session.optimize();
    t.frames.flush();
    t.fake.sendChunk();
    for (const session of [t.real, t.fake]) session.cancel();
    await t.real.whenIdle();
    t.fake.chunk();
    t.fake.reseed();
    expect(t.traces.fake).toEqual(t.traces.real);
    expect(t.traces.real).toEqual(["optimizing", "ready", "settling", "ready"]);
    t.real.close();
  });
});

describe("pulls end in the order they were grabbed", () => {
  it("two pulls let go, the first kept and the second put back: the first is recorded, and Esc has nothing to take", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 0 });
    session.frame(0.3);
    t.live.release(1);
    t.time.frame();
    drag(t, atomSpot(t, 0), { x: -20, y: 0 });
    t.live.release(1);
    expect(session.answer("kept")).toBe(true);
    const kept = [...session.state.drawn, ...session.state.hydrogens];
    await settle();
    expect(session.answer("put-back")).toBe(true);
    session.reseed();
    await settle();
    t.time.frame();
    // The put-back is the second pull's: said once, and the first pull's shape is what is stored.
    expect(t.owner.statuses.filter(status => status.startsWith("The pull was put back"))).toHaveLength(1);
    const last = t.owner.records.at(-1)!;
    expect(last.label).toBe("Pull atom in 3D");
    expect(keyOf(last.record.coords3d)).toBe(keyOf(kept));
    expect(t.live.escape()).toBe(false);
  });

  it("an engine failure on a cancelled pull's settle is not taken for the held pull's", LIMIT, async () => {
    const t = setup();
    store(t, await opened(t));
    const session = t.sessions[0]!;
    drag(t, atomSpot(t, 2), { x: 20, y: 0 });
    session.frame(0.3);
    expect(t.live.escape()).toBe(true);
    t.live.release(1);
    t.time.frame();
    drag(t, atomSpot(t, 0), { x: -20, y: 0 });
    // The engine fails while putting the cancelled pull back.
    expect(session.drop("the engine failed")).toBe(true);
    session.reseed();
    await settle();
    // Nothing is said about a pull Esc already put back, and the held pull goes on.
    expect(t.owner.statuses.some(status => status.startsWith("The pull was put back"))).toBe(false);
    for (let step = 1; step <= 3; step += 1) {
      t.live.move(pointer(atomSpot(t, 0).x - 4 * step, atomSpot(t, 0).y));
      t.time.frame();
    }
    session.frame(0.2);
    t.live.release(1);
    expect(session.answer()).toBe(true);
    await settle();
    t.time.frame();
    expect(t.owner.records.at(-1)!.label).toBe("Pull atom in 3D");
  });
});

describe("settings chosen for a new shape that an outside record replaces", () => {
  it("are named in the status", LIMIT, async () => {
    let gate: Promise<void> | undefined;
    let open = () => undefined as void;
    const first = fakeFirstShape();
    const t = setup({ firstShape: async asked => { await gate; return first(asked); } });
    const record = await opened(t);
    store(t, record);
    showAndStore(t, "2d");
    gate = new Promise<void>(resolve => { open = resolve; });
    t.live.renew();
    expect(t.live.state().phase).toBe("preparing");
    t.live.setSetting("style", "stick");
    t.live.setSetting("look", "flat");
    // Another change (an undo, an agent) stores a record meanwhile.
    store(t, { ...record, settings: { ...record.settings, background: "card" } });
    open();
    await settle();
    expect(t.owner.statuses.at(-1)).toBe("Change 3D style and change 3D look was not kept: another change replaced the 3D model.");
  });
});

describe("a drawing changed while its model is made", () => {
  it.each(["preparing", "opening"] as const)("the first record stands where the turned and moved drawing now is (%s)", LIMIT, async phase => {
    let gate: Promise<void> | undefined;
    let open = () => undefined as void;
    const first = fakeFirstShape();
    gate = new Promise<void>(resolve => { open = resolve; });
    const t = setup({ firstShape: async asked => { await gate; return first(asked); } });
    t.live.setShow("3d");
    const changed = { ...alanine, rotation: 30, atoms: alanine.atoms.map(atom => ({ ...atom, x: atom.x + 40, y: atom.y + 15 })),
      x: alanine.x + 40, y: alanine.y + 15 };
    if (phase === "preparing") {
      expect(t.live.state().phase).toBe("preparing");
      t.molecule = changed;
      t.live.update(changed);
      open();
      await settle();
      t.time.frame(0);
    } else {
      open();
      await settle();
      t.time.frame(0);
      expect(t.live.state().phase).toBe("opening");
      t.molecule = changed;
      t.live.update(changed);
    }
    t.time.frame(LIVE_OPEN_MS + 10);
    t.sessions.at(-1)?.converge();
    t.time.frame();
    expect(t.live.state().phase).toBe("rest");
    const { record } = t.owner.records.at(-1)!;
    // Alone, in the drawing's place as it is now: no offset, and the model where the stored record puts it.
    expect(Math.hypot(record.view.offset.x, record.view.offset.y)).toBeLessThan(1e-6);
    expect(placeOf(t.live["model"]!.place)).toEqual(placeOf(storedModel3dView(changed, record)));
    expect(rectsMeet(t.live.box()!, moleculeDrawnBounds(changed)!)).toBeDefined();
  });
});

describe("a new model ended before it is finished", () => {
  it("is unfinished while it prepares, opens and settles, and ended then hands out nothing", LIMIT, async () => {
    for (const phase of ["preparing", "opening", "settling"] as const) {
      const t = setup();
      t.live.setShow("3d");
      if (phase !== "preparing") {
        await settle();
        t.time.frame(0);
        t.sessions.at(-1)!.chunk(0.3);
      }
      if (phase === "settling") t.time.frame(LIVE_OPEN_MS + 10);
      expect(t.live.state().phase).toBe(phase);
      expect(t.live.unfinished()).toBe(true);
      t.live.dispose();
      expect(t.live.unfinished()).toBe(false);
      expect(t.owner.records).toHaveLength(0);
    }
  });

  it("is not unfinished once 2D was chosen, or once it rests", LIMIT, async () => {
    const t = setup();
    t.live.setShow("3d");
    await settle();
    t.time.frame(0);
    t.time.frame(LIVE_OPEN_MS + 10);
    t.live.setShow("2d");
    expect(t.live.unfinished()).toBe(false);
    const other = setup();
    await opened(other);
    expect(other.live.unfinished()).toBe(false);
  });
});

describe("an editor and the bonds of the model", () => {
  /** An editor that takes the bond `ab` wherever `at` says, and records its presses. */
  function withEditor(t: Live, at: (pointer: LiveModel3dPointer) => boolean, takes = true) {
    let host!: LiveModel3dEditHost;
    const pressed: (string | undefined)[] = [];
    t.live.setEditor(given => {
      host = given;
      return {
        press: (_, hit) => { pressed.push(hit.bondId); return takes; },
        bondAt: asked => at(asked) ? "ab" : undefined,
        move: () => {}, release: () => {}, cancel: () => false, documentChanged: () => {}, hover: () => {},
        moleculeChanged: () => {}, dispose: () => {}, frame: () => undefined, marks: () => undefined
      };
    });
    t.time.frame();
    return { host: () => host, pressed };
  }

  it("asks the editor for a bond before atoms, the box's inside and outside; Option turns as before", LIMIT, async () => {
    const t = setup();
    await opened(t);
    const inside = emptySpot(t);
    const box = t.live.box()!;
    const outside = { x: box.x - 60, y: box.y - 60 };
    let taking = false;
    const { pressed } = withEditor(t, () => taking);
    expect(t.live.hitTest(pointer(inside.x, inside.y))).toBe("space");
    expect(t.live.hitTest(pointer(outside.x, outside.y))).toBeUndefined();
    taking = true;
    for (const spot of [inside, atomSpot(t, 0), outside]) {
      expect(t.live.cursorAt(pointer(spot.x, spot.y))).toBe("grab");
      expect(t.live.press(pointer(spot.x, spot.y))).toBe("held");
      t.live.release(1);
    }
    expect(pressed).toEqual(["ab", "ab", "ab"]);
    expect(t.live.cursorAt(pointer(inside.x, inside.y, { altKey: true }))).toBe("turn");
  });

  it("turns the model for a press the editor hands back, though an atom is under it", LIMIT, async () => {
    const t = setup();
    await opened(t);
    const { host, pressed } = withEditor(t, () => true);
    const spot = atomSpot(t, 0);
    const before = t.owner.records.length;
    expect(t.live.press(pointer(spot.x, spot.y))).toBe("held");
    host().turn(pointer(spot.x, spot.y), pointer(spot.x + 30, spot.y + 10));
    expect(t.live.cursorAt()).toBe("turn");
    t.live.release(1);
    await settle();
    t.time.frame();
    expect(pressed).toEqual(["ab"]);
    expect(t.sessions.flatMap(session => session.calls).filter(call => call.startsWith("grab"))).toEqual([]);
    expect(t.owner.records.slice(before).map(each => each.label)).toEqual(["Turn 3D model"]);
  });

  it("hands the editor the pointer's place where a turn ends, holds its keys meanwhile, and knows no place for a lost one", LIMIT, async () => {
    const t = setup();
    await opened(t);
    const hovers: (LiveModel3dPointer | undefined)[] = [];
    t.live.setEditor(() => ({
      press: () => false, move: () => {}, release: () => {}, cancel: () => false, documentChanged: () => {},
      hover: asked => { hovers.push(asked); }, moleculeChanged: () => {}, dispose: () => {}, frame: () => undefined, marks: () => undefined,
      keyTarget: () => ({ kind: "atom", atomId: "a" })
    }));
    t.time.frame();
    const from = emptySpot(t);
    t.live.hoverAt(pointer(from.x, from.y));
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "a" });
    expect(t.live.press(pointer(from.x, from.y))).toBe("held");
    const end = pointer(from.x + 30, from.y + 20);
    t.live.move(end);
    // The place the turn began is old, and no key goes to a part or on to the page while the model turns.
    expect(t.live.editTarget()).toEqual({ kind: "held" });
    t.live.release(1, false, end);
    expect(hovers.at(-1)).toEqual(end);
    expect(t.live.editTarget()).toEqual({ kind: "atom", atomId: "a" });
    // A turn that was lost, not let go: where the pointer is is not known. (The model turned: a place of it is found again.)
    const again = emptySpot(t);
    expect(t.live.press(pointer(again.x, again.y))).toBe("held");
    t.live.move(pointer(again.x + 30, again.y + 20));
    t.live.release(1, true);
    expect(hovers.at(-1)).toBeUndefined();
    // A finger has no hover.
    const finger = emptySpot(t);
    expect(t.live.press(pointer(finger.x, finger.y))).toBe("held");
    t.live.move(pointer(finger.x + 30, finger.y + 20));
    t.live.release(1, false, { ...end, pointerType: "touch" });
    expect(hovers.at(-1)).toBeUndefined();
  });

  it("lets an editor that has accepted work finish it when another one is set, the last one set taking its place, and ends it at no editor", LIMIT, async () => {
    const t = setup();
    await opened(t);
    const log: string[] = [];
    let busy = true;
    /** An editor that has accepted work while `busy`; the first tells its host when it has finished. */
    const editor = (name: string) => (given: LiveModel3dEditHost) => {
      log.push(`${name} made`);
      return {
        press: () => false, move: () => {}, release: () => {}, cancel: () => false, documentChanged: () => {}, hover: () => {},
        moleculeChanged: () => {}, frame: () => undefined, marks: () => undefined,
        dispose: () => { log.push(`${name} disposed`); },
        retire: () => { if (!busy) return false; log.push(`${name} retiring`); return true; },
        // What the host is told by the editor, once it has finished.
        ...(name === "first" ? { finish: () => given.retired() } : {})
      };
    };
    let first!: ReturnType<ReturnType<typeof editor>>;
    t.live.setEditor(given => first = editor("first")(given));
    // Another tool while it works: it stays, and the last tool chosen waits.
    t.live.setEditor(editor("second"));
    t.live.setEditor(editor("third"));
    expect(log).toEqual(["first made", "first retiring", "first retiring"]);
    busy = false;
    (first as unknown as { finish(): void }).finish();
    await settle();
    expect(log.slice(3)).toEqual(["first disposed", "third made"]);
    // No tool: ended at once, work or not, and nothing waits behind it.
    busy = true;
    t.live.setEditor(editor("fourth"));
    t.live.setEditor(undefined);
    expect(log.slice(5)).toEqual(["third retiring", "third disposed"]);
    t.live.setEditor(editor("fifth"));
    expect(log.at(-1)).toBe("fifth made");
  });

  const gates = [
    ["pulling was refused", (live: LiveModel3d) => { (live as unknown as { pullRefused: string }).pullRefused = "not this molecule"; }],
    ["this build has no engine", (live: LiveModel3d) => { (live as unknown as { engineMissing: boolean }).engineMissing = true; }]
  ] as const;

  it.each(gates)("hands the editor bonds and atoms though %s; without an editor the model only turns", LIMIT, async (_, gate) => {
    const t = setup();
    await opened(t);
    const spot = emptySpot(t), at = atomSpot(t, 0);
    gate(t.live);
    expect(t.live.hitTest(pointer(at.x, at.y))).toBe("space");
    const { pressed } = withEditor(t, asked => asked.x === spot.x && asked.y === spot.y);
    for (const each of [spot, at]) {
      expect(t.live.hitTest(pointer(each.x, each.y))).toBe("atom");
      expect(t.live.press(pointer(each.x, each.y))).toBe("held");
      t.live.release(1);
    }
    expect(pressed).toEqual(["ab", undefined]);
    // The Select tool again: gated as before, and no pull starts.
    t.live.setEditor(undefined);
    expect(t.live.hitTest(pointer(at.x, at.y))).toBe("space");
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    expect(t.live.cursorAt()).toBe("turn");
    t.live.release(1);
    expect(t.sessions.flatMap(session => session.calls).filter(call => call.startsWith("grab"))).toEqual([]);
  });

  it("turns, and pulls nothing, for an atom the editor does not take where pulls can't work", LIMIT, async () => {
    const t = setup();
    await opened(t);
    const at = atomSpot(t, 0);
    gates[0][1](t.live);
    withEditor(t, () => false, false);
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    expect(t.live.cursorAt()).toBe("turn");
    t.live.release(1);
    expect(t.sessions.flatMap(session => session.calls).filter(call => call.startsWith("grab"))).toEqual([]);
  });
});

describe("an engine idle for the editor's spare", () => {
  const idle = (live: LiveModel3d) => (live as unknown as { editHost(): LiveModel3dEditHost }).editHost().engineIdle();

  it("is idle at rest with a model and its session open", LIMIT, async () => {
    const t = setup();
    await opened(t);
    expect(idle(t.live)).toBe(true);
  });

  it("is not idle while a pull's session still opens", LIMIT, async () => {
    let gate: Promise<void> | undefined;
    let finish: () => void = () => undefined;
    const t = setup({ openWait: () => gate });
    const record = await opened(t);
    expect(idle(t.live)).toBe(true);
    // A shape from elsewhere ends the session; a press on an atom opens the next, let go before it is open.
    gate = new Promise(resolve => { finish = resolve; });
    const moved = structuredClone(record);
    moved.coords3d[0] = moved.coords3d[0]! + 0.3;
    moved.updatedAt = "2026-12-27T09:00:00.000Z";
    store(t, moved);
    expect(t.sessions[0]!.closed).toBe(true);
    const at = atomSpot(t, 1);
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.live.release(1);
    await settle();
    t.time.frame();
    expect(t.pulls).toHaveLength(2);
    expect(t.sessions).toHaveLength(1);
    expect(t.live.state().phase).toBe("rest");
    expect(idle(t.live)).toBe(false);
    finish();
    await settle();
    t.time.frame();
    expect(t.sessions).toHaveLength(2);
    expect(idle(t.live)).toBe(true);
  });

  it("is not idle after an opening that failed", LIMIT, async () => {
    const t = setup({ firstShape: async () => ({ status: "unavailable", reason: "no shape here" }) });
    t.live.setShow("3d");
    await settle();
    t.time.frame();
    expect(t.live.state().phase).toBe("2d");
    expect(idle(t.live)).toBe(false);
  });

  it("is not idle for a record that can be shown but not changed", LIMIT, async () => {
    const t = setup();
    const record = await opened(t);
    const odd = {
      ...structuredClone(record), atoms: [...record.atoms, { element: "C", parent: 0 }],
      bonds: [...record.bonds, [0, record.atoms.length, "single"]], coords3d: [...record.coords3d, 1, 1, 1]
    } as Model3dRecordV1;
    const shown = setup({ molecule: withModel3d(alanine, odd) });
    shown.time.frame();
    expect(shown.live.state()).toMatchObject({ phase: "rest", show: "3d" });
    expect(idle(shown.live)).toBe(false);
  });
});

describe("a settle that goes on after an edit, and the zinc", () => {
  const BROKEN = "the atoms around the zinc would change";
  /** A landing of `record` with the zinc check `zinc`, stored as the window would, and the pull it opens to settle on. */
  async function landed(zinc?: (drawn: Float64Array) => string | undefined) {
    const t = setup();
    const record = await opened(t);
    let host!: LiveModel3dEditHost;
    t.live.setEditor(given => {
      host = given;
      return {
        press: () => false, move: () => {}, release: () => {}, cancel: () => false, documentChanged: () => {}, hover: () => {},
        moleculeChanged: () => {}, dispose: () => {}, frame: () => undefined, marks: () => undefined
      };
    });
    t.time.frame();
    const count = t.pulls.length;
    // A record from elsewhere: the first atom 0.05 Å along x, as the editor's own edit would have it.
    const edited = structuredClone(record);
    edited.coords3d[0] = Math.round((edited.coords3d[0]! + 0.05) * 1e4) / 1e4;
    edited.updatedAt = "2026-12-27T09:00:00.000Z";
    host.land({ record: edited, from: new Float64Array(0), settleOn: true, ...(zinc ? { zinc } : {}) });
    store(t, edited);
    await settle();
    expect(t.pulls).toHaveLength(count + 1);
    const session = t.sessions.at(-1)!;
    expect(session.calls).toContain("optimize");
    const sound = Float64Array.from(t.pulls.at(-1)!.coords);
    return { t, session, check: t.pulls.at(-1)!.checkStereo, sound, broken: sound.map((value, i) => i === 0 ? value + 99 : value) };
  }

  it("holds every frame of it to the zinc the edit kept, until it ends", LIMIT, async () => {
    const { t, session, check, sound, broken } = await landed(drawn => drawn[0]! > 50 ? BROKEN : undefined);
    expect(check(sound)).toBeUndefined();
    expect(check(broken)).toBe(BROKEN);
    session.converge();
    t.time.frame();
    await settle();
    // The settle is over: a later pull is the drawing's to hold, and no more.
    expect(check(broken)).toBeUndefined();
  });

  it("asks nothing more of a settle where the edit had no zinc to keep", LIMIT, async () => {
    const { check, broken } = await landed();
    expect(check(broken)).toBeUndefined();
  });
});

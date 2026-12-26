// The live model with a fake clock, fake display frames and a fake engine session: the animations, the pointer in
// every order, one record per finished action and none otherwise, and nothing left after dispose().
import {
  createEmptyDocument, readModel3d, withModel3d, type DocumentPage, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { planPageSvgRender, transformPointForObject, type PageSvgFragment } from "@chemdraft/layout-engine";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drawSmiles } from "../atomPull/atomPullTestKit";
import type { AtomPullOptions } from "../atomPull/atomPullController";
import type { FirstModel3dShapeOptions } from "./firstShape";
import { cornerPoint, oppositeCorner, type LiveCorner } from "./liveBox";
import { drawingScale, layoutLiveRecord, liveFrameRecord, liveTopology, placeOf, recordCoords } from "./liveFrame";
import { LIVE_CLOSE_MS, LIVE_OPEN_MS, LiveModel3d, type LiveModel3dHold, type LiveModel3dPointer } from "./liveModel";
import {
  FakeSession, fakeFirstShape, fakeOpenPull, manualTime, recordingOwner, recordingSurface, settle
} from "./liveModelTestKit";
import { storedModel3dView } from "./view";

const LIMIT = { timeout: 60_000 };
let alanine: MoleculeObject;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  alanine = drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O");
}, 60_000);
afterAll(() => resetRdkitForTesting());

interface Setup {
  molecule?: MoleculeObject;
  reduced?: boolean;
  refuse?: string;
  hold?: LiveModel3dHold;
  firstWait?: Promise<void>;
  openWait?: Promise<void>;
  reachable?: { x: number; y: number; width: number; height: number };
}

function setup(options: Setup = {}) {
  const molecule = options.molecule ?? alanine;
  const time = manualTime();
  const drawing = recordingSurface();
  const owner = recordingOwner();
  const sessions: FakeSession[] = [];
  const firstCalls: FirstModel3dShapeOptions[] = [];
  const pulls: AtomPullOptions[] = [];
  const openPull = fakeOpenPull(sessions, { refuse: options.refuse, wait: options.openWait });
  const live = new LiveModel3d({
    molecule, owner: owner.owner, surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule,
    reducedMotion: () => options.reduced ?? false, hold: options.hold, pxPerUnit: () => 1,
    reachable: options.reachable ? () => options.reachable : undefined,
    firstShape: fakeFirstShape({ calls: firstCalls, wait: options.firstWait }),
    openPull: asked => { pulls.push(asked); return openPull(asked); },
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
  t.sessions.at(-1)!.send({ phase: "ready" });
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
    session.send({ phase: "ready" });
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
    t.sessions[0]!.send({ phase: "ready" });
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
    const box = t.live.box()!;
    drag(t, { x: box.x + box.width - 2, y: box.y + box.height - 2 }, { x: 25, y: 25 });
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
    session.send({ phase: "ready" });
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Pull atom in 3D"]);

    drag(t, atomSpot(t, 2), { x: -15, y: 0 });
    t.live.release(1);
    session.send({ phase: "ready" });
    expect(t.owner.records).toHaveLength(2);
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
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Change 3D style", "Show 2D and 3D"]);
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
    const box = t.live.box()!;
    drag(t, { x: box.x + 2, y: box.y + 2 }, { x: -20, y: -20 });
    t.live.release(1);
    expect(t.owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Turn 3D model", "Resize 3D model"]);
    expect(t.owner.statuses.filter(message => message.startsWith("Pulling atoms isn't available"))).toHaveLength(1);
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
    other.sessions[0]?.send({ phase: "ready" });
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
      const at = cornerPoint(before, corner);
      const inward = { x: corner.endsWith("w") ? 2 : -2, y: corner.startsWith("n") ? 2 : -2 };
      const grip = { x: at.x + inward.x, y: at.y + inward.y };
      expect(t.live.hitTest(pointer(grip.x, grip.y))).toBe(corner);
      drag(t, grip, { x: -inward.x * 12, y: -inward.y * 12 });
      const grown = t.live.box()!;
      expect(grown.width).toBeGreaterThan(before.width + 20);
      const still = cornerPoint(grown, oppositeCorner(corner));
      expect(Math.hypot(still.x - fixed.x, still.y - fixed.y)).toBeLessThan(0.05);
      t.live.release(1);
      expect(t.owner.records.at(-1)!.label).toBe("Resize 3D model");
      const resizedTo = t.live.box()!;
      const grabAgain = cornerPoint(resizedTo, corner);
      expect(t.live.doubleClick(pointer(grabAgain.x + inward.x, grabAgain.y + inward.y))).toBe(true);
      t.time.frame();
      expect(t.live.size()).toBe(1);
      const record = t.owner.records.at(-1)!.record;
      expect(record.view.unitsPerAngstrom).toBe(drawingScale(t.molecule, t.live["model"]!.shape.drawn));
      const back = cornerPoint(t.live.box()!, oppositeCorner(corner));
      const keptCorner = cornerPoint(resizedTo, oppositeCorner(corner));
      expect(Math.hypot(back.x - keptCorner.x, back.y - keptCorner.y)).toBeLessThan(0.05);
      const count = t.owner.records.length;
      t.live.doubleClick(pointer(grabAgain.x + inward.x, grabAgain.y + inward.y));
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
    const handle = cornerPoint(shown, "se");
    expect(t.live.hitTest(pointer(handle.x - 2, handle.y - 2))).toBe("se");
    // Never all of it: a move leaves enough on the page to take it back.
    drag(t, { x: shown.x, y: shown.y + shown.height / 2 }, { x: 2000, y: 3000 });
    t.live.release(1);
    const kept = t.live.box()!;
    expect(kept.x).toBeLessThanOrEqual(page.width - 32 + 1e-6);
    expect(kept.y).toBeLessThanOrEqual(page.height - 32 + 1e-6);
    expect(t.live.hitTest(pointer(kept.x + 2, kept.y + 2))).toBe("nw");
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
      t.sessions[0]?.send({ phase: "ready" });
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
    fresh.sessions[0]!.send({ phase: "ready" });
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
    session.send({ phase: "ready" });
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

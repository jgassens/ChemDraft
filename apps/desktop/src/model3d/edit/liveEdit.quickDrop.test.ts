// Joining two molecules shown as 3D models: an atom held in the live model is dragged onto an atom of another model of the
// page. A real live model with the fake engine session, a clock and frames run by hand, the real `joinModels` on the fake
// engine, and a small window whose document a commit or Undo changes at once. What lights, what is stored as one Undo step,
// what Undo and Redo give back, and what drops the join.
import {
  createEmptyDocument, readModel3d, reservedPartIdsInDocument, withModel3d, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject,
  type Model3dRecordV1, type Model3dSettings, type MoleculeObject
} from "@chemdraft/chem-core";
import { committedElectronMarkAssignments } from "@chemdraft/document-workflow-core";
import { describe, expect, it, vi } from "vitest";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dEditHost, type LiveModel3dPointer } from "../liveModel";
import { fakeOpenPull, manualTime, recordingSurface, settle, type FakeSession } from "../liveModelTestKit";
import { buildModel3dRecordFromSession } from "../record";
import { model3dDrawingView } from "../view";
import { recordCoords } from "../liveFrame";
import type { LiveTopology } from "../liveFrame";
import { coneShape, fakeTools } from "./editTestKit";
import { JOIN_DROPPED, JOIN_DROPPED_CHANGED, NO_SHAPE_FOR_OTHER } from "./editWords";
import type { CloseRingInput, CloseRingResult } from "./closeRing";
import type { GrowCarbonInput } from "./growCarbon";
import type { JoinModelsInput, JoinModelsResult } from "./joinModels";
import type { MoveAtomInput } from "./moveAtom";
import { otherModels } from "./joinModels";
import { LiveEdit3d, type EditToolKind } from "./liveEdit";

const stub = vi.hoisted(() => ({
  joinCalls: [] as JoinModelsInput[],
  /** Each join waits for this, when set. */
  gate: undefined as Promise<void> | undefined,
  signals: [] as (AbortSignal | undefined)[],
  /** What the page handed the edits that make atoms and bonds, and the pulls it asked for. */
  growCalls: [] as GrowCarbonInput[],
  closeCalls: [] as CloseRingInput[],
  moveCalls: [] as MoveAtomInput[],
  /** The molecules the first-shape step makes no shape for, and those it was asked for. */
  noShape: new Set<string>(),
  shapesAsked: [] as string[],
  /** What the ring closing and the join give, changed before the page sees it. */
  closeAfter: undefined as undefined | ((result: CloseRingResult) => CloseRingResult),
  joinAfter: undefined as undefined | ((result: JoinModelsResult) => JoinModelsResult),
  /** The landings the editor asked its host for. */
  landings: [] as Parameters<LiveModel3dEditHost["land"]>[0][]
}));
vi.mock("./growCarbon", async original => {
  const actual = await original<typeof import("./growCarbon")>();
  return { ...actual, growCarbon: (input: GrowCarbonInput) => { stub.growCalls.push(input); return actual.growCarbon(input); } };
});
vi.mock("./closeRing", async original => {
  const actual = await original<typeof import("./closeRing")>();
  return { ...actual, closeRing: async (input: CloseRingInput) => {
    stub.closeCalls.push(input);
    const result = await actual.closeRing(input);
    return stub.closeAfter ? stub.closeAfter(result) : result;
  } };
});
vi.mock("./moveAtom", async original => {
  const actual = await original<typeof import("./moveAtom")>();
  return { ...actual, moveAtom: (input: MoveAtomInput) => { stub.moveCalls.push(input); return actual.moveAtom(input); } };
});
vi.mock("./joinModels", async original => {
  const actual = await original<typeof import("./joinModels")>();
  return { ...actual, joinModels: async (input: JoinModelsInput): Promise<JoinModelsResult> => {
    stub.joinCalls.push(input);
    stub.signals.push(input.signal);
    if (stub.gate) await stub.gate;
    const result = await actual.joinModels(input);
    return stub.joinAfter ? stub.joinAfter(result) : result;
  } };
});

const UNITS = 20;
const paper = { color: "#ffffff", dark: false };

/** A zigzag chain of `count` carbons (ids a, b, c, ...), 26 page units apart, its left end at (x, y). */
function chain(count: number, x: number, id: string, y = 85): MoleculeObject {
  const ids = "abcdefgh".slice(0, count).split("");
  return {
    id, x, y, width: 26 * (count - 1), height: 15, rotation: 0, style: {}, type: "molecule", structureFormat: "molfile-v2000", structure: "",
    atoms: ids.map((atomId, i) => ({ id: atomId, element: "C", x: x + 26 * i, y: i % 2 ? y : y + 15, formalCharge: 0 })),
    bonds: ids.slice(1).map((atomId, i) => ({ id: `${ids[i]}${atomId}`, fromAtomId: ids[i]!, toAtomId: atomId, order: "single" as const })),
    superatoms: [], rGroups: []
  };
}

/** The drawing flat in the screen plane at 1.3 Å bonds, turned a little, with hydrogens in a cone at each atom. */
async function coneFirstShape(asked: { molecule: MoleculeObject }) {
  stub.shapesAsked.push(asked.molecule.id);
  if (stub.noShape.has(asked.molecule.id)) return { status: "unavailable" as const, reason: "RDKit could not embed a 3D shape" };
  const coords = Float64Array.from(asked.molecule.atoms.flatMap(atom => [atom.x / UNITS, -atom.y / UNITS, 0]));
  const cone = await coneShape(asked.molecule, [...coords]);
  return {
    status: "ready" as const,
    shape: {
      source: "embedded" as const, coords, givenHydrogens: { coords: cone.hydrogens, parents: [...cone.hydrogenParents] },
      view: model3dDrawingView({ rotation: quatFromAxisAngle([1, 0.2, 0], 0.3), unitsPerAngstrom: UNITS, offset: { x: 0, y: 0 } })
    }
  };
}

/** `molecule` with a stored model of its own: the drawing lifted a little out of the page, at 20 page units per Å. */
async function modeled(molecule: MoleculeObject, options: { show?: "3d" | "both"; settings?: Partial<Model3dSettings> } = {}): Promise<MoleculeObject> {
  const middle = { x: molecule.x + molecule.width / 2, y: molecule.y + molecule.height / 2 };
  const coords = molecule.atoms.flatMap((atom, i) => [(atom.x - middle.x) / UNITS, (middle.y - atom.y) / UNITS, i % 2 ? 0.2 : -0.2]);
  const shape = await coneShape(molecule, coords);
  const record = buildModel3dRecordFromSession({
    molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape,
    view: model3dDrawingView({ rotation: quatFromAxisAngle([0, 1, 0], 0.2), unitsPerAngstrom: UNITS, offset: { x: 0, y: 0 } }),
    show: options.show ?? "3d"
  });
  return withModel3d(molecule, { ...record, settings: { ...record.settings, ...options.settings } });
}

const moleculeIn = (document: ChemDraftDocument, id: string) =>
  document.pages[0]!.objects.find(object => object.id === id) as MoleculeObject | undefined;

class FakeWindow {
  past: ChemDraftDocument[] = [];
  future: ChemDraftDocument[] = [];
  labels: string[] = [];
  edited: (string | readonly string[] | undefined)[] = [];
  live!: LiveModel3d;
  constructor(public doc: ChemDraftDocument, readonly heldId: string) {}
  molecule() {
    return moleculeIn(this.doc, this.heldId)!;
  }
  store(record: Model3dRecordV1, label: string) {
    this.write({ ...this.doc, pages: [{ ...this.doc.pages[0]!, objects: this.doc.pages[0]!.objects.map(object =>
      object.id === this.heldId ? withModel3d(object as MoleculeObject, record) : object) }] }, label);
  }
  commit(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string, edited: string | readonly string[] | undefined,
    check: (final: ChemDraftDocument) => void): boolean {
    const next = update(this.doc);
    if (next === this.doc) return false;
    check(next);
    this.edited.push(edited);
    this.write(next, label);
    return true;
  }
  write(next: ChemDraftDocument, label: string) {
    this.past.push(this.doc);
    this.future = [];
    this.doc = next;
    this.labels.push(label);
  }
  undo() {
    this.future.push(this.doc);
    this.doc = this.past.pop()!;
  }
  redo() {
    this.past.push(this.doc);
    this.doc = this.future.pop()!;
  }
  /** The page draws the document: the Workshop's sync, the document first. */
  sync() {
    this.live.documentChanged();
    this.live.update(this.molecule());
  }
}

interface Setup {
  /** The molecule whose model is live (selected); the first object by default. */
  held?: MoleculeObject;
  others?: DocumentObject[];
  show?: "3d" | "both";
  tool?: EditToolKind;
  /** Text the document's kept fields (a newer version's) hold for each molecule id: it names ids of parts that are gone. */
  kept?: Record<string, string>;
}

async function setup(options: Setup = {}) {
  const held = options.held ?? chain(3, 100, "m");
  const empty = createEmptyDocument({ title: "Join in 3D", now: "2026-12-31T08:00:00.000Z", pageId: "p" });
  const page = { ...empty.pages[0]!, objects: [held, ...options.others ?? []] };
  const nativeExtensions = Object.entries(options.kept ?? {}).map(([objectId, text]) => ({
    path: ["pages", { id: "p" }, "objects", { id: objectId }, "futureNote"] as [string, ...(string | { id: string })[]], kind: "field" as const, originalValue: text
  }));
  const w = new FakeWindow({ ...empty, pages: [page], selection: { pageId: "p", objectIds: [held.id] },
    ...(nativeExtensions.length ? { compatibility: { ...empty.compatibility, nativeExtensions } } : {}) }, held.id);
  const time = manualTime();
  const drawing = recordingSurface();
  const sessions: FakeSession[] = [];
  const statuses: string[] = [];
  const changed: number[] = [];
  const live = new LiveModel3d({
    molecule: held, owner: {
      record: (record, label) => w.store(record, label), status: message => { statuses.push(message); }, clicked: () => {},
      statusSerial: () => statuses.length, changed: () => { changed.push(1); }
    },
    surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule, reducedMotion: () => false, pxPerUnit: () => 1,
    firstShape: coneFirstShape, openPull: fakeOpenPull(sessions), stereoCheck: async () => () => undefined
  });
  w.live = live;
  live.setShow(options.show ?? "3d");
  await settle();
  time.frame(0);
  time.frame(LIVE_OPEN_MS + 10);
  sessions.at(-1)?.converge();
  time.frame();
  w.sync();
  time.frame();
  expect(readModel3d(w.molecule()).status).toBe("current");
  const { tools } = fakeTools();
  let host!: LiveModel3dEditHost;
  live.setEditor(given => {
    host = given;
    // What the editor lands is kept for the test, and lands all the same.
    const spy: LiveModel3dEditHost = Object.assign(Object.create(given) as LiveModel3dEditHost, {
      land: (landing: Parameters<LiveModel3dEditHost["land"]>[0]) => { stub.landings.push(landing); given.land(landing); }
    });
    return new LiveEdit3d(spy, { tool: options.tool ?? "bond", tools, document: () => w.doc, commit: (...args) => w.commit(...args) });
  });
  time.frame();
  stub.joinCalls.length = stub.signals.length = stub.growCalls.length = stub.closeCalls.length = stub.moveCalls.length = 0;
  stub.gate = undefined;
  stub.noShape.clear();
  stub.shapesAsked.length = 0;
  stub.closeAfter = stub.joinAfter = undefined;
  stub.landings.length = 0;
  return { w, live, time, drawing, sessions, statuses, host, changed };
}
type T = Awaited<ReturnType<typeof setup>>;

const pointer = (x: number, y: number): LiveModel3dPointer => ({ pointerId: 1, x, y, pointerType: "mouse", button: 0 });

/** Where the live model draws record atom `index` now. */
function atom(t: T, index: number) {
  const found = t.drawing.last()!.atoms.find(candidate => candidate.id === String(index));
  if (!found) throw new Error(`atom ${index} is not drawn`);
  return { x: found.x, y: found.y };
}

/** Where the page draws atom `index` of the molecule `id`'s stored model now. */
function farAtom(t: T, id: string, index: number) {
  const model = otherModels(t.w.doc.pages[0]!, t.w.heldId, paper).find(each => each.molecule.id === id)!;
  return model.atoms.find(each => each.index === index)!;
}

async function until(t: T, done: () => boolean, rounds = 300) {
  for (let round = 0; round < rounds && !done(); round += 1) {
    await settle();
    t.time.frame();
  }
  expect(done(), `status: ${t.statuses.at(-1)}`).toBe(true);
}

async function idle(t: T, rounds = 40) {
  for (let round = 0; round < rounds; round += 1) {
    await settle();
    t.time.frame(50);
  }
}

/** Holds atom `from` of the live model and brings it onto `to` from the left, snapping 8 px away; where the pointer is then. */
async function snapOnto(t: T, from: number, to: { x: number; y: number }) {
  const held = atom(t, from);
  expect(t.live.press(pointer(held.x, held.y))).toBe("held");
  t.live.move(pointer(to.x - 40, to.y));
  t.time.frame();
  const at = { x: to.x - 8, y: to.y };
  t.live.move(pointer(at.x, at.y));
  t.time.frame();
  t.time.frame(200);
  return at;
}

/** The rings the last frame draws as held (the held atom and the one it snapped to). */
const heldRings = (t: T) => (t.drawing.last()!.edit?.rings ?? []).filter(ring => ring.held);

/** The document as it is to the digit. */
const digits = (document: ChemDraftDocument) => JSON.stringify(document.pages);


/** A molecule of single carbons at `points` (ids a, b, c, ...), bonded as `bonds` says (pairs of indexes). */
function carbons(id: string, points: readonly (readonly [number, number])[], bonds: readonly (readonly [number, number])[]): MoleculeObject {
  const ids = "abcdefgh".split("");
  const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
  return {
    id, x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys), rotation: 0, style: {},
    type: "molecule", structureFormat: "molfile-v2000", structure: "",
    atoms: points.map(([x, y], i) => ({ id: ids[i]!, element: "C", x, y, formalCharge: 0 })),
    bonds: bonds.map(([from, to]) => ({ id: `${ids[from]}${ids[to]}`, fromAtomId: ids[from]!, toAtomId: ids[to]!, order: "single" as const })),
    superatoms: [], rGroups: []
  };
}

/** Holds atom `from` of the live model and brings it over `to` with no frame painted after the move, as a flick of the hand does. */
function flick(t: T, from: number, to: { x: number; y: number }, from2: { x: number; y: number } = { x: to.x - 40, y: to.y }, end = to, seen = false) {
  const held = atom(t, from);
  expect(t.live.press(pointer(held.x, held.y))).toBe("held");
  t.live.move(pointer(from2.x, from2.y));
  t.time.frame();
  // The last move, then the release, with no frame between: the snap was never drawn. `seen`: frames show it first.
  t.live.move(pointer(end.x, end.y));
  if (seen) {
    t.time.frame();
    t.time.frame(200);
  }
  t.live.release(1, false, pointer(end.x, end.y));
}

describe("a drop is where the pointer is let go", () => {
  it("joins two models when the release comes before a frame shows the snap (a flick)", async () => {
    const other = await modeled(chain(3, 230, "o"));
    const t = await setup({ others: [other] });
    const target = farAtom(t, "o", 0);
    flick(t, 2, target, undefined, { x: target.x - 8, y: target.y });
    await until(t, () => t.w.labels.includes("Join molecules"));
    expect(stub.joinCalls).toHaveLength(1);
    expect(stub.joinCalls[0]).toMatchObject({ fromAtomId: "c", toAtomId: "a" });
    expect(t.statuses.join("\n")).not.toContain("until it snaps");
    expect(t.statuses.at(-1)).toBe("Joined C3 to C1 of the other molecule.");
    expect(stub.moveCalls).toHaveLength(0);
  }, 60_000);

  it("joins a molecule drawn flat the same way, and a far drop on its atom right at the first move", async () => {
    const flat = chain(3, 230, "flat");
    const t = await setup({ others: [flat] });
    const target = { x: flat.atoms[0]!.x, y: flat.atoms[0]!.y };
    // Pressed, and let go on the atom at once: the first move is the release's.
    const held = atom(t, 2);
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.release(1, false, pointer(target.x - 6, target.y));
    await until(t, () => t.w.labels.includes("Join molecules"));
    expect(stub.shapesAsked).toEqual(["flat"]);
    expect(t.statuses.join("\n")).not.toContain("until it snaps");
  }, 60_000);

  it("closes a ring within one model when the release comes before a frame shows the snap", async () => {
    const t = await setup({ held: chain(5, 60, "m") });
    const target = atom(t, 3);
    flick(t, 0, target, { x: target.x, y: target.y + 40 }, { x: target.x, y: target.y + 5 });
    await until(t, () => stub.closeCalls.length === 1);
    expect(stub.closeCalls[0]).toMatchObject({ fromAtomId: "a", toAtomId: "d" });
    expect(stub.moveCalls).toHaveLength(0);
    expect(t.statuses.join("\n")).not.toContain("until it snaps");
  }, 60_000);

  it("pulls only where the release is on no atom", async () => {
    const other = await modeled(chain(3, 230, "o"));
    const t = await setup({ others: [other] });
    const target = farAtom(t, "o", 0);
    flick(t, 2, target, undefined, { x: target.x - 60, y: target.y + 50 });
    await idle(t);
    expect(stub.moveCalls).toHaveLength(1);
    expect(stub.joinCalls).toHaveLength(0);
    expect(t.statuses.join("\n")).not.toContain("until it snaps");
  }, 60_000);
});

describe("another molecule inside the held model's box", () => {
  /** An L of three carbons with empty paper in its corner, and a small flat molecule drawn there. */
  const bent = () => carbons("m", [[100, 60], [300, 60], [300, 260]], [[0, 1], [1, 2]]);
  const small = () => carbons("flat", [[160, 200], [186, 215]], [[0, 1]]);

  it("is found where the pointer is over none of the held model's own atoms: the drop joins it, quick or not", async () => {
    for (const quick of [true, false]) {
      const t = await setup({ held: bent(), others: [small()] });
      const target = { x: small().atoms[0]!.x, y: small().atoms[0]!.y };
      // The target is in the model's box, far from each of its atoms.
      const own = [0, 1, 2].map(index => atom(t, index));
      expect(target.x > Math.min(...own.map(a => a.x)) && target.x < Math.max(...own.map(a => a.x))).toBe(true);
      expect(target.y > Math.min(...own.map(a => a.y)) && target.y < Math.max(...own.map(a => a.y))).toBe(true);
      for (const near of own) expect(Math.hypot(near.x - target.x, near.y - target.y)).toBeGreaterThan(60);
      const held = atom(t, 2);
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x + 40, target.y));
      t.time.frame();
      t.live.move(pointer(target.x + 8, target.y));
      if (!quick) {
        t.time.frame();
        t.time.frame(200);
        expect(heldRings(t)).toHaveLength(2);
      }
      t.live.release(1, false, pointer(target.x + 8, target.y));
      await until(t, () => t.w.labels.includes("Join molecules"));
      expect(stub.shapesAsked).toEqual(["flat"]);
      expect(stub.moveCalls).toHaveLength(0);
    }
  }, 60_000);

  it("is looked for once a drag, and not while the pointer stays over the held model's own atoms", async () => {
    const t = await setup({ held: bent(), others: [small()] });
    const read = vi.spyOn(await import("./joinModels"), "otherModels");
    const [held, own] = [atom(t, 2), atom(t, 1)];
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    // Over its own atom, then on to empty paper in its box: the other molecules are looked for there, once.
    t.live.move(pointer(own.x + 2, own.y + 8));
    t.time.frame();
    expect(read).not.toHaveBeenCalled();
    t.live.move(pointer(150, 120));
    t.time.frame();
    t.live.move(pointer(152, 122));
    t.time.frame();
    t.live.move(pointer(154, 124));
    expect(read).toHaveBeenCalledTimes(1);
    t.live.release(1, false, pointer(154, 124));
    await idle(t);
    read.mockRestore();
  }, 60_000);
});

describe("atoms on top of each other on the screen", () => {
  /** A chain of three and two lone carbons at the same place on the page but for 4 units, lifted apart in depth (`modeled`: z by index). */
  const pair = () => carbons("m", [[60, 200], [86, 215], [112, 200], [260, 120], [264, 120]], [[0, 1], [1, 2]]);

  it("gives the bond to the atom in front, whichever side the pointer comes from and whichever middle it is let go on", async () => {
    // Both at the same look; the atoms' depths are read from the frame itself.
    for (const side of ["left", "right", "back", "front"] as const) {
      const t = await setup({ held: await modeled(pair()) });
      // Lifted apart in depth by the stored model: read each atom's frame.
      const [p, q] = [atom(t, 3), atom(t, 4)];
      const drawn = t.drawing.last()!.atoms;
      const [dp, dq] = [3, 4].map(index => drawn.find(each => each.id === String(index))!);
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(6);
      expect(Math.abs(dp!.depth - dq!.depth)).toBeGreaterThan(0.3);
      expect(Math.min(dp!.radius, dq!.radius)).toBeGreaterThan(5);
      const [front, back] = dp!.depth > dq!.depth ? [3, 4] : [4, 3];
      // Let go on the middle of the one behind, or on the one in front, coming from the left or from the right.
      const on = side === "front" ? atom(t, front) : atom(t, back);
      const from = side === "right" ? { x: on.x + 40, y: on.y } : { x: on.x - 40, y: on.y };
      const heldAtom = atom(t, 2);
      expect(t.live.press(pointer(heldAtom.x, heldAtom.y))).toBe("held");
      t.live.move(pointer(from.x, from.y));
      t.time.frame();
      t.live.move(pointer(on.x, on.y));
      t.time.frame();
      t.time.frame(200);
      const rings = heldRings(t);
      expect(rings).toHaveLength(2);
      const lit = atom(t, front);
      expect([rings[1]!.x, rings[1]!.y], side).toEqual([lit.x, lit.y]);
      t.live.release(1, false, pointer(on.x, on.y));
      await until(t, () => stub.closeCalls.length === 1);
      expect(stub.closeCalls[0], side).toMatchObject({ fromAtomId: "c", toAtomId: "abcdefgh"[front] });
    }
  }, 120_000);
});

describe("what a drop that joined says and stores", () => {
  it("names the undo step of a join of two pieces of one molecule as a join of two molecules, as its line says", async () => {
    const two = carbons("m", [[60, 200], [86, 215], [112, 200], [200, 200], [226, 215]], [[0, 1], [1, 2], [3, 4]]);
    const t = await setup({ held: two });
    const target = atom(t, 3);
    flick(t, 2, target, { x: target.x - 40, y: target.y }, { x: target.x - 6, y: target.y });
    await until(t, () => t.w.labels.includes("Join molecules") || t.statuses.length > 0);
    expect(stub.closeCalls[0]).toMatchObject({ fromAtomId: "c", toAtomId: "d" });
    expect(t.statuses.at(-1)).toMatch(/^Joined C3 to C4\./);
    expect(t.w.labels.at(-1)).toBe("Join molecules");
  }, 60_000);

  it("says the hydrogens, ended centers and ended sides a drop's note names, in one line with the bond", async () => {
    const t = await setup({ held: chain(5, 60, "m") });
    stub.closeAfter = result => result.status === "refused" ? result
      : { ...result, note: { hydrogens: ["d"], centersEnded: ["b"], sidesEnded: [] } };
    const target = atom(t, 3);
    flick(t, 0, target, { x: target.x, y: target.y + 40 }, { x: target.x, y: target.y + 5 });
    await until(t, () => t.statuses.length > 0);
    expect(t.statuses.at(-1)).toContain("Closed a ring from C1 to C4. C4 has a hydrogen now. C2 is no longer a stereocenter.");
  }, 60_000);
});

describe("the settle after a drop is the function's own answer", () => {
  it("does not start the whole model settling where the ring closing says it must not, and where it says it may", async () => {
    for (const settleOn of [false, true]) {
      const t = await setup({ held: chain(5, 60, "m") });
      stub.closeAfter = result => result.status === "refused" ? result : { ...result, resting: false, settleOn };
      const target = atom(t, 3);
      flick(t, 0, target, { x: target.x, y: target.y + 40 }, { x: target.x, y: target.y + 5 }, true);
      await until(t, () => stub.landings.length > 0);
      expect(stub.landings.at(-1)!.settleOn, `settleOn ${settleOn}`).toBe(settleOn);
    }
  }, 60_000);

  it("does not start it after a join of two models that says it must not", async () => {
    const other = await modeled(chain(3, 230, "o"));
    const t = await setup({ others: [other] });
    stub.joinAfter = result => result.status === "refused" ? result : { ...result, resting: false, settleOn: false };
    const target = farAtom(t, "o", 0);
    flick(t, 2, target, undefined, { x: target.x - 8, y: target.y }, true);
    await until(t, () => stub.landings.length > 0);
    expect(stub.landings.at(-1)!.settleOn).toBe(false);
  }, 60_000);
});

describe("the picture a drop eases from", () => {
  it("is skipped where the drop gave an atom a hydrogen: no NaN coordinates, the model stays drawn", async () => {
    const t = await setup({ held: chain(5, 60, "m") });
    // The flat drawing's rules gave the atom dropped on one more hydrogen: the result has one the picture before never had.
    stub.closeAfter = result => result.status === "refused" ? result : { ...result, shape: {
      drawn: result.shape.drawn, hydrogens: Float64Array.from([...result.shape.hydrogens, 0, 0, 0]),
      hydrogenParents: [...result.shape.hydrogenParents, 3]
    } };
    const target = atom(t, 3);
    flick(t, 0, target, { x: target.x, y: target.y + 40 }, { x: target.x, y: target.y + 5 }, true);
    await until(t, () => stub.landings.length > 0);
    const landing = stub.landings.at(-1)!;
    expect(landing.from.length).toBeGreaterThan(0);
    expect([...landing.from].every(Number.isFinite)).toBe(true);
  }, 60_000);

  it("is asked for by `recordCoords` only with every atom there: a shape that lacks one throws", () => {
    const topology = { drawnCount: 2, engineAtom: [0, 1, 2, 3] } as unknown as LiveTopology;
    expect(() => recordCoords({ drawn: new Float64Array(6), hydrogens: new Float64Array(3) }, topology)).toThrow(RangeError);
    expect(() => recordCoords({ drawn: new Float64Array(3), hydrogens: new Float64Array(6) }, topology)).toThrow(RangeError);
    expect(recordCoords({ drawn: new Float64Array(6), hydrogens: new Float64Array(6) }, topology)).toHaveLength(12);
  });
});

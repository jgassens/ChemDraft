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
import { coneShape, fakeTools } from "./editTestKit";
import { JOIN_DROPPED, JOIN_DROPPED_CHANGED, NO_SHAPE_FOR_OTHER } from "./editWords";
import type { CloseRingInput } from "./closeRing";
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
  shapesAsked: [] as string[]
}));
vi.mock("./growCarbon", async original => {
  const actual = await original<typeof import("./growCarbon")>();
  return { ...actual, growCarbon: (input: GrowCarbonInput) => { stub.growCalls.push(input); return actual.growCarbon(input); } };
});
vi.mock("./closeRing", async original => {
  const actual = await original<typeof import("./closeRing")>();
  return { ...actual, closeRing: (input: CloseRingInput) => { stub.closeCalls.push(input); return actual.closeRing(input); } };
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
    return actual.joinModels(input);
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
    return new LiveEdit3d(given, { tool: options.tool ?? "bond", tools, document: () => w.doc, commit: (...args) => w.commit(...args) });
  });
  time.frame();
  stub.joinCalls.length = stub.signals.length = stub.growCalls.length = stub.closeCalls.length = stub.moveCalls.length = 0;
  stub.gate = undefined;
  stub.noShape.clear();
  stub.shapesAsked.length = 0;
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

describe("joining two models by a drag", () => {
  it("lights the other model's atom and no other, stores one molecule as one Undo step, and Undo and Redo give both back", async () => {
    const other = await modeled(chain(3, 230, "o"), { settings: { style: "space-filling" } as Partial<Model3dSettings> });
    const t = await setup({ others: [other] });
    const before = digits(t.w.doc);
    const target = farAtom(t, "o", 0);
    const at = await snapOnto(t, 2, target);
    // The held atom's ring, and one on the other model's atom where the page draws it, with the bond between them.
    const rings = heldRings(t);
    expect(rings).toHaveLength(2);
    expect(rings[1]).toMatchObject({ x: target.x, y: target.y });
    const marks = t.drawing.last()!.edit!;
    expect(marks.bond?.to).toEqual({ x: target.x, y: target.y });
    // No other atom of the other model is lit.
    for (const each of [1, 2].map(index => farAtom(t, "o", index))) expect(rings.some(ring => ring.x === each.x && ring.y === each.y)).toBe(false);
    // Drawn above the other model while it is held.
    expect(t.live.state().raised).toBe(true);
    t.live.release(1, false, pointer(at.x, at.y));
    await until(t, () => t.w.labels.includes("Join molecules"));
    expect(stub.joinCalls).toHaveLength(1);
    expect(stub.joinCalls[0]).toMatchObject({ fromAtomId: "c", toAtomId: "a", page: { width: t.w.doc.pages[0]!.width, height: t.w.doc.pages[0]!.height } });
    // One molecule, under the held one's id, selected; the other is gone. Both were named to the guard.
    const objects = t.w.doc.pages[0]!.objects;
    expect(objects.map(object => object.id)).toEqual(["m"]);
    const joined = t.w.molecule();
    expect(joined.atoms).toHaveLength(6);
    expect(joined.bonds).toHaveLength(5);
    expect(t.w.doc.selection.objectIds).toEqual(["m"]);
    expect(t.w.edited.at(-1)).toEqual(["m", "o"]);
    // It takes the other's look.
    const read = readModel3d(joined);
    expect(read.status).toBe("current");
    if (read.status === "current") expect(read.model.settings.style).toBe("space-filling");
    expect(t.statuses.at(-1)).toBe("Joined C3 to C1 of the other molecule.");
    const after = digits(t.w.doc);
    // The page draws it: the live model eases in and is back in its own layer.
    t.w.sync();
    await idle(t);
    expect(t.live.state().raised).toBeUndefined();
    expect(t.drawing.last()!.atoms.filter(each => Number(each.id) < 6)).toHaveLength(6);

    t.w.undo();
    t.w.sync();
    await idle(t);
    expect(digits(t.w.doc)).toBe(before);
    expect(t.drawing.last()!.atoms.filter(each => Number(each.id) < 3)).toHaveLength(3);
    t.w.redo();
    t.w.sync();
    await idle(t);
    expect(digits(t.w.doc)).toBe(after);
    // The other molecule's atoms have the same new ids again.
    expect(t.w.molecule().atoms.map(each => each.id)).toEqual(joined.atoms.map(each => each.id));
  }, 60_000);

  it("joins from either model: the one dragged comes over, the one dropped on keeps its place on the page", async () => {
    for (const [heldId, otherId] of [["m", "o"], ["o", "m"]] as const) {
      const [m, o] = await Promise.all([modeled(chain(3, 100, "m")), modeled(chain(3, 230, "o"))]);
      const t = await setup({ held: heldId === "m" ? chain(3, 100, "m") : chain(3, 230, "o"), others: [heldId === "m" ? o : m] });
      const target = farAtom(t, otherId, heldId === "m" ? 0 : 2);
      const shown = [0, 1, 2].map(index => farAtom(t, otherId, index));
      const held = atom(t, heldId === "m" ? 2 : 0);
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      const side = heldId === "m" ? -1 : 1;
      t.live.move(pointer(target.x + side * 40, target.y));
      t.time.frame();
      t.live.move(pointer(target.x + side * 8, target.y));
      t.time.frame();
      t.time.frame(200);
      t.live.release(1, false, pointer(target.x + side * 8, target.y));
      await until(t, () => t.w.labels.includes("Join molecules"));
      expect(t.w.doc.pages[0]!.objects.map(object => object.id)).toEqual([heldId]);
      t.w.sync();
      await idle(t, 80);
      // The other molecule's atoms are drawn where its model was, within a few units (the camera centers the whole).
      const nh = 3;
      for (const [k, was] of shown.entries()) {
        const now = atom(t, nh + k);
        expect(Math.hypot(now.x - was.x, now.y - was.y)).toBeLessThan(6);
      }
    }
  }, 60_000);

  it("drops a join at Esc and at an Undo while the engine works, says so, and stores nothing", async () => {
    const other = await modeled(chain(3, 230, "o"));
    const t = await setup({ others: [other] });
    // Something to undo, from before the drag.
    t.w.write({ ...t.w.doc, updatedAt: "2026-12-31T08:01:00.000Z" }, "Earlier");
    t.w.sync();
    let open!: () => void;
    stub.gate = new Promise(resolve => { open = resolve; });
    const before = digits(t.w.doc);
    let at = await snapOnto(t, 2, farAtom(t, "o", 0));
    t.live.release(1, false, pointer(at.x, at.y));
    await until(t, () => stub.joinCalls.length === 1);
    expect(t.live.state().raised).toBe(true);
    expect(t.live.escape()).toBe(true);
    expect(stub.signals[0]?.aborted).toBe(true);
    expect(t.statuses.at(-1)).toBe(JOIN_DROPPED);
    expect(t.live.state().raised).toBeUndefined();

    at = await snapOnto(t, 2, farAtom(t, "o", 0));
    t.live.release(1, false, pointer(at.x, at.y));
    await until(t, () => stub.joinCalls.length === 2);
    t.w.undo();
    t.w.sync();
    expect(stub.signals[1]?.aborted).toBe(true);
    expect(t.statuses.at(-1)).toBe(JOIN_DROPPED_CHANGED);
    open();
    await idle(t);
    expect(t.w.labels).not.toContain("Join molecules");
    expect(digits(t.w.doc)).toBe(before);
    expect(t.w.doc.pages[0]!.objects.map(object => object.id)).toEqual(["m", "o"]);
  }, 60_000);

  it("stores nothing when the other molecule is deleted or moved while the engine works", async () => {
    for (const change of ["deleted", "moved"] as const) {
      const other = await modeled(chain(3, 230, "o"));
      const t = await setup({ others: [other] });
      let open!: () => void;
      stub.gate = new Promise(resolve => { open = resolve; });
      const at = await snapOnto(t, 2, farAtom(t, "o", 0));
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.joinCalls.length === 1);
      const objects = t.w.doc.pages[0]!.objects;
      t.w.write({ ...t.w.doc, pages: [{ ...t.w.doc.pages[0]!, objects: change === "deleted" ? objects.filter(object => object.id !== "o")
        : objects.map(object => object.id === "o" ? { ...object, x: object.x + 30 } : object) }] }, "Elsewhere");
      t.w.sync();
      expect(t.statuses.at(-1)).toBe(JOIN_DROPPED_CHANGED);
      open();
      await idle(t);
      expect(t.w.labels.at(-1)).toBe("Elsewhere");
      expect(t.w.labels).not.toContain("Join molecules");
      expect(t.w.molecule().atoms).toHaveLength(3);
    }
  }, 60_000);

  it("takes the other's show: a model in 3D dropped on one in Both is in Both, and the other way round", async () => {
    for (const [heldShow, otherShow] of [["3d", "both"], ["both", "3d"]] as const) {
      const other = await modeled(chain(3, 260, "o", 200), { show: otherShow });
      const t = await setup({ others: [other], show: heldShow });
      const at = await snapOnto(t, 2, farAtom(t, "o", 0));
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => t.w.labels.includes("Join molecules"));
      const read = readModel3d(t.w.molecule());
      expect(read.status === "current" && read.model.show).toBe(otherShow);
      t.w.sync();
      await idle(t);
      expect(t.live.state().show).toBe(otherShow);
    }
  }, 60_000);

  it("joins a drop on a molecule shown in 2D only: its first shape is made at the drop, one Undo step gives both back", async () => {
    const flat = chain(3, 230, "flat");
    const t = await setup({ others: [flat] });
    const before = digits(t.w.doc);
    const target = { x: flat.atoms[0]!.x, y: flat.atoms[0]!.y };
    const at = await snapOnto(t, 2, target);
    // Lit as a model's atom is: the held atom a bond's length away, rings on both, the bond between them. Nothing made yet.
    const rings = heldRings(t);
    expect(rings).toHaveLength(2);
    expect(rings[1]).toMatchObject(target);
    expect(t.drawing.last()!.edit!.bond?.to).toEqual(target);
    expect(stub.shapesAsked).toEqual([]);
    t.live.release(1, false, pointer(at.x, at.y));
    await until(t, () => t.w.labels.includes("Join molecules"));
    expect(stub.shapesAsked).toEqual(["flat"]);
    expect(t.w.doc.pages[0]!.objects.map(object => object.id)).toEqual(["m"]);
    expect(t.w.molecule().atoms).toHaveLength(6);
    expect(t.w.edited.at(-1)).toEqual(["m", "flat"]);
    expect(readModel3d(t.w.molecule()).status).toBe("current");
    expect(t.statuses.at(-1)).toBe("Joined C3 to C1 of the other molecule.");
    const after = digits(t.w.doc);
    t.w.sync();
    await idle(t);
    t.w.undo();
    t.w.sync();
    await idle(t);
    expect(digits(t.w.doc)).toBe(before);
    t.w.redo();
    t.w.sync();
    await idle(t);
    expect(digits(t.w.doc)).toBe(after);
  }, 60_000);

  it("makes a new shape for an out-of-date model at the drop, and keeps its look", async () => {
    const stored = await modeled(chain(3, 230, "o"), { settings: { style: "space-filling" } as Partial<Model3dSettings> });
    // The drawing changed since its model was made: out of date.
    const outdated = { ...stored, atoms: stored.atoms.map((each, i) => i === 2 ? { ...each, element: "O" } : each) };
    const t = await setup({ others: [outdated] });
    const at = await snapOnto(t, 2, farAtom(t, "o", 0));
    t.live.release(1, false, pointer(at.x, at.y));
    await until(t, () => t.w.labels.includes("Join molecules"));
    expect(stub.shapesAsked).toEqual(["o"]);
    const read = readModel3d(t.w.molecule());
    expect(read.status === "current" && read.model.settings.style).toBe("space-filling");
    expect(t.w.molecule().atoms.map(each => each.element)).toEqual(["C", "C", "C", "C", "C", "O"]);
  }, 60_000);

  it("says, and keeps saying once all is at rest, that no 3D shape could be made for the molecule dropped on", async () => {
    const flat = chain(3, 230, "flat");
    const t = await setup({ others: [flat] });
    stub.noShape.add("flat");
    const before = digits(t.w.doc);
    const at = await snapOnto(t, 2, { x: flat.atoms[0]!.x, y: flat.atoms[0]!.y });
    t.live.release(1, false, pointer(at.x, at.y));
    await until(t, () => t.statuses.at(-1) === NO_SHAPE_FOR_OTHER);
    await idle(t);
    t.live.hoverAt(pointer(at.x, at.y));
    await idle(t);
    expect(t.statuses.at(-1)).toBe(NO_SHAPE_FOR_OTHER);
    expect(digits(t.w.doc)).toBe(before);
    expect(stub.joinCalls).toHaveLength(0);
  }, 60_000);

  it("says over a flat molecule with a typed label why, and keeps it as the last word after the drop: no pull", async () => {
    const flat = chain(3, 230, "flat");
    const typed = { ...flat, atoms: flat.atoms.map((each, i) => i === 2 ? { ...each, label: "OMe", labelAsGroup: true } : each) };
    const t = await setup({ others: [typed] });
    const at = await snapOnto(t, 2, { x: flat.atoms[0]!.x, y: flat.atoms[0]!.y });
    const reason = "Can't join to that molecule: it has a typed label, which can't be edited in 3D yet.";
    expect(t.statuses.at(-1)).toBe(reason);
    expect(heldRings(t)).toHaveLength(1);
    t.live.release(1, false, pointer(at.x, at.y));
    await idle(t);
    expect(t.statuses.at(-1)).toBe(reason);
    expect(stub.moveCalls).toHaveLength(0);
    expect(stub.shapesAsked).toEqual([]);
  }, 60_000);

  it("says after a drop on its own neighbor that the two are bonded already, and pulls nothing", async () => {
    const t = await setup({ held: chain(4, 60, "m") });
    const [held, target] = [atom(t, 0), atom(t, 1)];
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(target.x - 20, target.y + 20));
    t.time.frame();
    t.live.move(pointer(target.x + 1, target.y));
    t.time.frame();
    t.live.release(1, false, pointer(target.x + 1, target.y));
    await idle(t);
    expect(t.statuses.at(-1)).toBe("Can't close the ring: the two atoms are bonded already.");
    expect(stub.moveCalls).toHaveLength(0);
  }, 60_000);

  it("leaves a drag within one model as it was: it never looks at the other models, and closes no join", async () => {
    const other = await modeled(chain(3, 230, "o"));
    const t = await setup({ held: chain(5, 60, "m"), others: [other] });
    const read = vi.spyOn(await import("./joinModels"), "otherModels");
    const [held, target] = [atom(t, 0), atom(t, 3)];
    // Within the model's box all along.
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(target.x - 20, target.y + 6));
    t.time.frame();
    t.live.move(pointer(target.x, target.y + 8));
    t.time.frame();
    t.live.release(1, false, pointer(target.x, target.y + 8));
    await idle(t);
    expect(read).not.toHaveBeenCalled();
    expect(stub.joinCalls).toHaveLength(0);
    read.mockRestore();
  }, 60_000);

  it("moves or turns the model with the Select arrow: a drag onto another model joins nothing", async () => {
    const other = await modeled(chain(3, 230, "o"));
    const t = await setup({ others: [other], tool: "keys" });
    const target = farAtom(t, "o", 0);
    const held = atom(t, 2);
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(target.x - 40, target.y));
    t.time.frame();
    t.live.move(pointer(target.x - 8, target.y));
    t.time.frame();
    t.live.release(1, false, pointer(target.x - 8, target.y));
    await idle(t);
    expect(stub.joinCalls).toHaveLength(0);
    expect(t.w.labels).not.toContain("Join molecules");
    expect(t.w.doc.pages[0]!.objects.map(object => object.id)).toEqual(["m", "o"]);
  }, 60_000);
});

/** A nitrogen with three carbons, which has no hydrogen to give: N2 in the middle. */
const amine = (): MoleculeObject => {
  const base = chain(3, 100, "m");
  return { ...base, height: 30, atoms: [...base.atoms.map((each, i) => i === 1 ? { ...each, element: "N" } : each),
    { id: "d", element: "C", x: 126, y: 115, formalCharge: 0 }], bonds: [...base.bonds, { id: "bd", fromAtomId: "b", toAtomId: "d", order: "single" }] };
};

describe("joining onto a zinc of another model", () => {
  /** Carbon, nitrogen, zinc in a row, the nitrogen bonded to the zinc, its left end at (x, 85). */
  const complex = (id: string, x: number): MoleculeObject => ({
    ...chain(3, x, id), atoms: chain(3, x, id).atoms.map((each, i) => ({ ...each, element: ["C", "N", "Zn"][i]! }))
  });

  it("tells the Bond tool to use the Dative Bond tool over the other's zinc, and the Dative Bond tool joins them", async () => {
    for (const tool of ["bond", "dative"] as const) {
      const other = await modeled(complex("o", 230));
      const t = await setup({ held: amine(), others: [other], tool });
      const zinc = farAtom(t, "o", 2);
      const at = await snapOnto(t, 1, zinc);
      if (tool === "bond") {
        // Over the zinc nothing snaps; the line names the other tool, once.
        expect(t.statuses.at(-1)).toBe("Use the Dative Bond tool to join N2 to the zinc.");
        t.live.move(pointer(zinc.x, zinc.y));
        t.time.frame();
        expect(t.statuses.filter(each => each.startsWith("Use the Dative Bond tool"))).toHaveLength(1);
        expect(heldRings(t)).toHaveLength(1);
        const stored = t.w.labels.length;
        t.live.release(1, false, pointer(zinc.x, zinc.y));
        await idle(t);
        // Let go there, the line ends on the reason, not on a pull's "no resting place"; nothing is stored or asked for.
        expect(t.statuses.at(-1)).toBe("Use the Dative Bond tool to join N2 to the zinc.");
        expect(stub.joinCalls).toHaveLength(0);
        expect(stub.moveCalls).toHaveLength(0);
        expect(t.w.labels).toHaveLength(stored);
        continue;
      }
      expect(heldRings(t)).toHaveLength(2);
      // On the way the pointer passed the other's nitrogen, which a dative bond can't join: words said before the drop.
      const said = t.statuses.length;
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => t.w.labels.includes("Join molecules") || t.statuses.length > said);
      expect(stub.joinCalls[0]).toMatchObject({ fromAtomId: "b", dative: true });
      expect(t.w.labels).toContain("Join molecules");
      // The fake engine settles nothing: the new N-Zn bond stays as long as the start made it (1.55 Å, where a zinc's is 1.73 to
      // 2.45), which the page calls strained. The real engine settles it (joinPieces.real.test.ts).
      expect(t.statuses.at(-1)).toBe("N2 is bonded to the zinc now, by a dative bond. The shape is strained.");
    }
  }, 60_000);
});

describe("letting go on an atom of another model", () => {
  /** Three carbons whose last atom is `element`. */
  const ending = (element: string): MoleculeObject => ({ ...chain(3, 230, "o"), atoms: chain(3, 230, "o").atoms.map((each, i) => i === 2 ? { ...each, element } : each) });
  /** The same, its last atom a typed label: the editor can't read a molecule with one, whichever of its atoms is dropped on. */
  const typed = (): MoleculeObject => ({ ...chain(3, 230, "o"), atoms: chain(3, 230, "o").atoms.map((each, i) => i === 2 ? { ...each, label: "OMe", labelAsGroup: true } : each) });

  it("makes the bond on a chlorine, which has two bonds then, and says so: no refusal, one join", async () => {
    const t = await setup({ others: [await modeled(ending("Cl"))] });
    const chlorine = farAtom(t, "o", 2);
    const at = await snapOnto(t, 2, chlorine);
    // Over it nothing is refused: the atom snaps to it.
    expect(heldRings(t)).toHaveLength(2);
    expect(heldRings(t)[1]).toMatchObject({ x: chlorine.x, y: chlorine.y });
    t.live.release(1, false, pointer(at.x, at.y));
    await until(t, () => t.w.labels.includes("Join molecules"));
    expect(stub.joinCalls[0]).toMatchObject({ fromAtomId: "c" });
    expect(stub.moveCalls).toHaveLength(0);
    // The chlorine has no hydrogen to give, so it takes one bond more than chlorine can have, and the line says so (the fake engine
    // settles nothing: the strained sentence may follow the one about the bonds).
    const joined = t.w.molecule();
    expect(joined.atoms).toHaveLength(6);
    expect(joined.bonds).toHaveLength(5);
    expect(t.statuses.at(-1)).toMatch(/^Joined C3 to Cl3 of the other molecule\. Cl3 of the other molecule has two bonds now\./);
  }, 60_000);

  it("says the reason last, takes the atom back at once and asks for no pull: a carbon on a molecule with a typed label", async () => {
    const t = await setup({ others: [await modeled(typed())] });
    const stored = t.w.labels.length;
    const label = farAtom(t, "o", 2);
    const at = await snapOnto(t, 2, label);
    // Over it the line says why.
    const reason = t.statuses.at(-1)!;
    expect(reason).toMatch(/typed label/);
    expect(heldRings(t)).toHaveLength(1);
    t.live.release(1, false, pointer(at.x, at.y));
    await idle(t);
    expect(t.statuses.at(-1)).toBe(reason);
    expect(t.statuses.some(each => /resting place|went back/.test(each))).toBe(false);
    expect(stub.moveCalls).toHaveLength(0);
    expect(stub.joinCalls).toHaveLength(0);
    expect(t.w.labels).toHaveLength(stored);
    // The held atom is back where it was.
    expect(t.live.state().raised).toBeUndefined();
  }, 60_000);

  /**
   * A zinc (`a`) and a carbon (`b`) `gap` page units apart, level, not bonded. With the Dative Bond tool the zinc takes a donor's bond and
   * the carbon (no metal) can't.
   */
  const zincBeside = (gap: number): MoleculeObject => {
    const base = chain(2, 230, "o");
    return { ...base, width: gap, height: 0, atoms: [{ ...base.atoms[0]!, element: "Zn", x: 230, y: 100 }, { ...base.atoms[1]!, x: 230 + gap, y: 100 }] };
  };

  it.each([8, 11])("keeps the atom meant under the pointer, though it can't take the bond: with the Dative Bond tool, a carbon %i px from a zinc", async gap => {
    const t = await setup({ held: amine(), others: [await modeled(zincBeside(gap))], tool: "dative" });
    const stored = t.w.labels.length;
    const [zinc, carbon] = [farAtom(t, "o", 0), farAtom(t, "o", 1)];
    const apart = Math.hypot(zinc.x - carbon.x, zinc.y - carbon.y);
    expect(apart).toBeGreaterThan(gap * 0.7);
    expect(apart).toBeLessThan(gap * 1.3);
    // Dropped on the carbon, a little to the zinc's side, with the zinc within the snap: nothing snaps to the zinc.
    const held = atom(t, 1);
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(carbon.x + 40, carbon.y));
    t.time.frame();
    const at = { x: carbon.x - 2, y: carbon.y };
    t.live.move(pointer(at.x, at.y));
    t.time.frame();
    t.time.frame(200);
    expect(heldRings(t)).toHaveLength(1);
    t.live.release(1, false, pointer(at.x, at.y));
    await idle(t);
    expect(t.statuses.at(-1)).toMatch(/neither atom is one/);
    expect(stub.joinCalls).toHaveLength(0);
    expect(stub.moveCalls).toHaveLength(0);
    expect(t.w.labels).toHaveLength(stored);
    expect(t.live.state().raised).toBeUndefined();
  }, 60_000);

  it("still snaps to the zinc where it is nearer the pointer than the carbon", async () => {
    const t = await setup({ held: amine(), others: [await modeled(zincBeside(11))], tool: "dative" });
    const zinc = farAtom(t, "o", 0);
    const held = atom(t, 1);
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(zinc.x - 40, zinc.y));
    t.time.frame();
    t.live.move(pointer(zinc.x - 2, zinc.y));
    t.time.frame();
    t.time.frame(200);
    expect(heldRings(t)).toHaveLength(2);
    expect(heldRings(t)[1]).toMatchObject({ x: zinc.x, y: zinc.y });
  }, 60_000);

  it("still pulls the atom when it is let go beside the other model, over empty paper", async () => {
    const t = await setup({ others: [await modeled(ending("Cl"))] });
    const chlorine = farAtom(t, "o", 2);
    const held = atom(t, 2);
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(chlorine.x - 60, chlorine.y + 80));
    t.time.frame();
    t.live.move(pointer(chlorine.x - 62, chlorine.y + 82));
    t.time.frame();
    t.live.release(1, false, pointer(chlorine.x - 62, chlorine.y + 82));
    await idle(t);
    expect(stub.moveCalls).toHaveLength(1);
    expect(stub.joinCalls).toHaveLength(0);
  }, 60_000);
});

describe("ids the document's kept fields still name", () => {
  const NAMES = "an atom atom_004 and a bond bond_003 that are gone";

  it("hands a new carbon the ids to skip, and it takes none of them", async () => {
    const t = await setup({ kept: { m: NAMES } });
    const held = atom(t, 0);
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.release(1, false, pointer(held.x, held.y));
    await until(t, () => t.w.labels.includes("Add atom in 3D"));
    expect(stub.growCalls).toHaveLength(1);
    const { reserved } = stub.growCalls[0]!;
    expect(reserved?.atoms.has("atom_004")).toBe(true);
    expect(reserved?.bonds.has("bond_003")).toBe(true);
    const grown = t.w.molecule();
    expect(grown.atoms.at(-1)!.id).toBe("atom_005");
    expect(grown.bonds.at(-1)!.id).toBe("bond_004");
  }, 60_000);

  it("hands a ring closure the ids to skip (what the function was given: the fake engine settles no sound ring)", async () => {
    // Five atoms, four bonds: the next bond is bond_005.
    const t = await setup({ held: chain(5, 60, "m"), kept: { m: "a bond bond_005 that is gone" } });
    const [held, target] = [atom(t, 0), atom(t, 3)];
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(target.x - 20, target.y + 6));
    t.time.frame();
    t.live.move(pointer(target.x, target.y + 8));
    t.time.frame();
    t.time.frame(200);
    t.live.release(1, false, pointer(target.x, target.y + 8));
    await until(t, () => stub.closeCalls.length === 1);
    expect(stub.closeCalls[0]!.reserved?.bonds.has("bond_005")).toBe(true);
  }, 60_000);

  it.each(["m", "o"])("hands a join the document, whichever molecule's field names them (%s), and no new part takes them", async kept => {
    const other = await modeled(chain(3, 230, "o"));
    const t = await setup({ others: [other], kept: { [kept]: NAMES } });
    const at = await snapOnto(t, 2, farAtom(t, "o", 0));
    t.live.release(1, false, pointer(at.x, at.y));
    await until(t, () => t.w.labels.includes("Join molecules"));
    const { document, held } = stub.joinCalls[0]!;
    expect(reservedPartIdsInDocument(document!, kept === "m" ? held.molecule : other).atoms.has("atom_004")).toBe(true);
    const joined = t.w.molecule();
    expect(joined.atoms.map(each => each.id)).toEqual(["a", "b", "c", "atom_005", "atom_006", "atom_007"]);
    expect(joined.bonds.map(each => each.id)).not.toContain("bond_003");
    expect(new Set(joined.bonds.map(each => each.id)).size).toBe(joined.bonds.length);
  }, 60_000);
});

describe("two pieces of one drawing joined in 3D", () => {
  it("carries the marks of the piece that moved with it, in the same commit", async () => {
    // Two pieces in one drawing, propane and ethanol, with a lone pair on the second (moved) piece's oxygen.
    const first = chain(3, 100, "m");
    const second = chain(3, 200, "x");
    const pieces: MoleculeObject = { ...first, width: 152, atoms: [...first.atoms, ...second.atoms.map(each => ({ ...each, id: `x${each.id}`, element: each.id === "c" ? "O" : "C" }))],
      bonds: [...first.bonds, ...second.bonds.map(each => ({ ...each, id: `x${each.id}`, fromAtomId: `x${each.fromAtomId}`, toAtomId: `x${each.toAtomId}` }))] };
    const owner = pieces.atoms.find(each => each.id === "xc")!;
    const mark: ElectronMarkObject = { id: "dot", type: "electron-mark", markKind: "lone-pair", x: owner.x + 6, y: owner.y - 14, width: 8, height: 4,
      rotation: 0, style: {}, anchor: { kind: "atom", objectId: "m", atomId: "xc" }, atomAssociation: "explicit" };
    const t = await setup({ held: pieces, others: [mark] });
    // xa (index 3), the second piece's first atom, onto c (index 2).
    const [held, target] = [atom(t, 3), atom(t, 2)];
    expect(t.live.press(pointer(held.x, held.y))).toBe("held");
    t.live.move(pointer(target.x + 40, target.y));
    t.time.frame();
    t.live.move(pointer(target.x + 8, target.y));
    t.time.frame();
    t.time.frame(200);
    t.live.release(1, false, pointer(target.x + 8, target.y));
    await until(t, () => t.w.labels.includes("Close ring in 3D"));
    const page = t.w.doc.pages[0]!;
    const moved = page.objects.find(object => object.id === "dot") as ElectronMarkObject;
    const atomNow = t.w.molecule().atoms.find(each => each.id === "xc")!;
    // The mark stays with its atom, as far from it as it was.
    const reach = (m: ElectronMarkObject, a: { x: number; y: number }) => Math.hypot(m.x + m.width / 2 - a.x, m.y + m.height / 2 - a.y);
    expect(reach(moved, atomNow)).toBeCloseTo(reach(mark, owner), 6);
    expect(committedElectronMarkAssignments(page).anchorByMarkId.get("dot")).toEqual({ objectId: "m", atomId: "xc" });
  }, 60_000);
});

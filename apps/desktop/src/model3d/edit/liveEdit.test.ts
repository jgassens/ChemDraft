// The 3D editing try-out's editor on a real live model, with the live model's fake engine session, a clock and frames
// run by hand, the edit functions on the fake engine, and a small window: a document that a commit or Undo changes at
// once, and a sync the test runs, as the page draws again later. What reaches the document, what is refused, and that
// nothing waits for good or is left running.
import {
  createEmptyDocument, readModel3d, withModel3d, withoutModel3d, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject,
  type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import type { NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dEditHost, type LiveModel3dPointer } from "../liveModel";
import { fakeOpenPull, manualTime, recordingSurface, settle, type FakeSession } from "../liveModelTestKit";
import { model3dDrawingView } from "../view";
import type { closeRing as CloseRing } from "./closeRing";
import type { growCarbon as GrowCarbon } from "./growCarbon";
import { fakeEngineTransport, relabel, sameSide } from "../../atomPull/atomPullTestKit";
import { coneShape, fakeTools } from "./editTestKit";
import { defaultGrowPlace } from "./growCarbon";
import { GROWN_NOTE } from "./editWords";
import { LiveEdit3d } from "./liveEdit";
import type { moveAtom as MoveAtom } from "./moveAtom";

const stub = vi.hoisted(() => ({
  closeRing: undefined as undefined | ((input: Parameters<typeof CloseRing>[0]) => ReturnType<typeof CloseRing>),
  moveAtom: undefined as undefined | ((input: Parameters<typeof MoveAtom>[0]) => ReturnType<typeof MoveAtom>),
  /** In place of growCarbon, given the real one. */
  growCarbon: undefined as undefined | ((input: Parameters<typeof GrowCarbon>[0], actual: typeof GrowCarbon) => ReturnType<typeof GrowCarbon>),
  closeCalls: [] as Parameters<typeof CloseRing>[0][],
  growCalls: [] as Parameters<typeof GrowCarbon>[0][],
  moveCalls: [] as Parameters<typeof MoveAtom>[0][]
}));
vi.mock("./closeRing", async original => {
  const actual = await original<typeof import("./closeRing")>();
  return { ...actual, closeRing: (input: Parameters<typeof actual.closeRing>[0]) => {
    stub.closeCalls.push(input);
    return (stub.closeRing ?? actual.closeRing)(input);
  } };
});
vi.mock("./growCarbon", async original => {
  const actual = await original<typeof import("./growCarbon")>();
  return { ...actual, growCarbon: (input: Parameters<typeof actual.growCarbon>[0]) => {
    stub.growCalls.push(input);
    return stub.growCarbon ? stub.growCarbon(input, actual.growCarbon) : actual.growCarbon(input);
  } };
});
vi.mock("./moveAtom", async original => {
  const actual = await original<typeof import("./moveAtom")>();
  return { ...actual, moveAtom: (input: Parameters<typeof actual.moveAtom>[0]) => {
    stub.moveCalls.push(input);
    return (stub.moveAtom ?? actual.moveAtom)(input);
  } };
});

const UNITS = 20;
const ADD = "Add atom in 3D";

/**
 * A zigzag chain of `count` carbons (ids a, b, c, ...), 26 page units apart, its left end at `x`; its keys in the
 * schema's order, as a parsed document has them.
 */
function chain(count: number, x = 100, id = "m"): MoleculeObject {
  const ids = "abcdefgh".slice(0, count).split("");
  return {
    id, x, y: 85, width: 26 * (count - 1), height: 15, rotation: 0, style: {}, type: "molecule",
    structureFormat: "molfile-v2000", structure: "",
    atoms: ids.map((atomId, i) => ({ id: atomId, element: "C", x: x + 26 * i, y: i % 2 ? 85 : 100, formalCharge: 0 })),
    bonds: ids.slice(1).map((atomId, i) => ({ id: `${ids[i]}${atomId}`, fromAtomId: ids[i]!, toAtomId: atomId, order: "single" as const })),
    superatoms: [], rGroups: []
  };
}

/** The drawing flat in the screen plane at 1.5 Å bonds, turned a little, with hydrogens in a cone at each atom. */
async function coneFirstShape(asked: { molecule: MoleculeObject }) {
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

/** `document` with the first object of `object`'s id replaced by it. */
function replaced(document: ChemDraftDocument, object: DocumentObject): ChemDraftDocument {
  let done = false;
  const swap = (each: DocumentObject) => {
    if (done || each.id !== object.id) return each;
    done = true;
    return object;
  };
  return { ...document, pages: document.pages.map(page => ({ ...page, objects: page.objects.map(swap) })) };
}

/** The window as the editor sees it: its document changes at once on a commit or Undo; the page draws later (`sync`). */
class FakeWindow {
  past: ChemDraftDocument[] = [];
  future: ChemDraftDocument[] = [];
  labels: string[] = [];
  live!: LiveModel3d;
  refuse = false;
  throwWith?: string;
  /** What the window's own steps make of the final document before the edit's check sees it. */
  tweak?: (final: ChemDraftDocument) => ChemDraftDocument;
  /** While set, the model's own records wait, as the Workshop puts them off while a gesture is held. */
  putOff?: { record: Model3dRecordV1; label: string }[];
  constructor(public doc: ChemDraftDocument) {}
  object(id = "m") {
    return this.doc.pages[0]!.objects.find(object => object.id === id)!;
  }
  molecule() {
    return this.object() as MoleculeObject;
  }
  /** The live model's own record, stored as the Workshop stores it. */
  store(record: Model3dRecordV1, label: string) {
    if (this.putOff) return void this.putOff.push({ record, label });
    this.write(replaced(this.doc, withModel3d(this.molecule(), record)), label);
  }
  /** What was put off is stored now. */
  flush() {
    const waiting = this.putOff!;
    this.putOff = undefined;
    for (const { record, label } of waiting) this.store(record, label);
  }
  commit(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string, _structure: boolean,
    check: (final: ChemDraftDocument) => void): boolean {
    if (this.throwWith) throw new Error(this.throwWith);
    if (this.refuse) return false;
    const next = update(this.doc);
    if (next === this.doc) return false;
    const final = this.tweak?.(next) ?? next;
    check(final);
    this.write(final, label);
    return true;
  }
  write(next: ChemDraftDocument, label: string) {
    this.past.push(this.doc);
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
  molecule?: MoleculeObject;
  others?: DocumentObject[];
  page?: { width: number; height: number };
  /** Each opening of an engine session waits for what this gives. */
  openWait?: () => Promise<void> | undefined;
  show?: "3d" | "both";
  /** The model's first shape; the drawing lifted flat by default. */
  firstShape?: typeof coneFirstShape;
}

async function setup(options: Setup = {}) {
  const molecule = options.molecule ?? chain(3);
  const empty = createEmptyDocument({ title: "Edit in 3D", now: "2026-12-27T08:00:00.000Z", pageId: "p" });
  const first = empty.pages[0]!;
  // A page of another size, with a layout that says so (the schema checks the two agree).
  const size = options.page && {
    ...options.page, margin: { top: 0, right: 0, bottom: 0, left: 0 },
    layout: { presetId: first.layout.presetId, orientation: first.layout.orientation, widthPx: options.page.width,
      heightPx: options.page.height, marginTopPx: 0, marginRightPx: 0, marginBottomPx: 0, marginLeftPx: 0 }
  };
  const page = { ...first, ...size, objects: [molecule, ...options.others ?? []] };
  const w = new FakeWindow({ ...empty, pages: [page], selection: { pageId: "p", objectIds: ["m"] } });
  const time = manualTime();
  const drawing = recordingSurface();
  const sessions: FakeSession[] = [];
  const statuses: string[] = [];
  const live = new LiveModel3d({
    molecule, owner: {
      record: (record, label) => w.store(record, label), status: message => { statuses.push(message); }, clicked: () => {},
      statusSerial: () => statuses.length
    },
    surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule, reducedMotion: () => false, pxPerUnit: () => 1,
    firstShape: options.firstShape ?? coneFirstShape, openPull: fakeOpenPull(sessions, { wait: () => options.openWait?.() }), stereoCheck: async () => () => undefined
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
  const { tools, fakes } = fakeTools();
  let host!: LiveModel3dEditHost;
  const editor = (given: LiveModel3dEditHost) => {
    host = given;
    return new LiveEdit3d(given, { tools, document: () => w.doc, commit: (...args) => w.commit(...args) });
  };
  live.setEditor(editor);
  time.frame();
  stub.closeCalls.length = stub.moveCalls.length = stub.growCalls.length = 0;
  stub.closeRing = stub.moveAtom = stub.growCarbon = undefined;
  return { w, live, time, drawing, sessions, statuses, tools, fakes, host, editor };
}
type T = Awaited<ReturnType<typeof setup>>;

const pointer = (x: number, y: number): LiveModel3dPointer => ({ pointerId: 1, x, y, pointerType: "mouse", button: 0 });

function atom(t: T, index: number) {
  const found = t.drawing.last()!.atoms.find(candidate => candidate.id === String(index));
  if (!found) throw new Error(`atom ${index} is not drawn`);
  return { x: found.x, y: found.y };
}

function click(t: T, index: number) {
  const at = atom(t, index);
  t.live.hoverAt(pointer(at.x, at.y));
  expect(t.live.press(pointer(at.x, at.y))).toBe("held");
  t.live.release(1, false, pointer(at.x + 1, at.y + 1));
}

/** Lets promises run and frames draw until `done`, or fails with the last status. */
async function until(t: T, done: () => boolean, rounds = 300) {
  for (let round = 0; round < rounds && !done(); round += 1) {
    await settle();
    t.time.frame();
  }
  expect(done(), `status: ${t.statuses.at(-1)}`).toBe(true);
}

/** Rounds enough for an edit to finish if it were going to. */
async function idle(t: T, rounds = 40) {
  for (let round = 0; round < rounds; round += 1) {
    await settle();
    t.time.frame(50);
  }
}

const adds = (t: T) => t.w.labels.filter(label => label === ADD).length;

/** Lets promises run, with no frame drawn, until `done`. */
async function undrawn(done: () => boolean) {
  for (let round = 0; round < 300 && !done(); round += 1) await settle();
  expect(done()).toBe(true);
}

/** A click at a point on the page, with no frame drawn before it. */
function clickAt(t: T, at: { x: number; y: number }) {
  t.live.hoverAt(pointer(at.x, at.y));
  expect(t.live.press(pointer(at.x, at.y))).toBe("held");
  t.live.release(1, false, pointer(at.x, at.y));
}

/** A gate on the hydrogens the edit places for its new carbon: the job waits there until `open`. */
function gateHydrogens(t: T) {
  const place = t.tools.placeHydrogens!;
  const gate: { open: () => void; signals: AbortSignal[]; shut: boolean } = { open: () => {}, signals: [], shut: true };
  const opened = new Promise<void>(resolve => { gate.open = () => { gate.shut = false; resolve(); }; });
  t.tools.placeHydrogens = async (molfile, shape, signal) => {
    gate.signals.push(signal);
    if (gate.shut) await opened;
    return place(molfile, shape, signal);
  };
  return gate;
}

/** A record of the molecule the window stores as from elsewhere: the same, its first atom 0.05 Å along x. */
function foreignRecord(t: T): Model3dRecordV1 {
  const read = readModel3d(t.w.molecule());
  if (read.status !== "current") throw new Error("no record");
  const record = structuredClone(read.model) as Model3dRecordV1;
  record.coords3d[0] = Math.round((record.coords3d[0]! + 0.05) * 1e4) / 1e4;
  record.updatedAt = "2026-12-27T09:00:00.000Z";
  return record;
}

/** The ring the fake engine can't close: the flat drawing's own bond, the shape kept less the two hydrogens. */
async function standInClose(input: Parameters<typeof CloseRing>[0]): ReturnType<typeof CloseRing> {
  const { createPhase4Document, nativeSingleBondHotkeyAtAtomTarget } = await import("../../documentWorkflow");
  const base = createPhase4Document();
  const [from, to] = [input.fromAtomId, input.toAtomId].map(id => input.molecule.atoms.find(each => each.id === id)!);
  const done = nativeSingleBondHotkeyAtAtomTarget({ ...base, pages: [{ ...base.pages[0]!, objects: [input.molecule] }] },
    { kind: "atom", atomId: from!.id, distanceToPointer: 0, objectId: input.molecule.id } as NativeMoleculeDeleteTarget,
    { newAtomPoint: { x: to!.x, y: to!.y }, targetAtomId: to!.id, direction: { x: 1, y: 0 } });
  const molecule = done.document.pages[0]!.objects.find(candidate => candidate.id === input.molecule.id) as MoleculeObject;
  const kept = input.shape.hydrogenParents.flatMap((_, h) => input.hydrogens.includes(h) ? [] : [h]);
  return {
    status: "closed", molecule, energy: 0, resting: true, tried: 1, sound: 1, ringSize: 4,
    shape: {
      drawn: input.shape.drawn, hydrogens: Float64Array.from(kept.flatMap(h => [...input.shape.hydrogens.slice(3 * h, 3 * h + 3)])),
      hydrogenParents: kept.map(h => input.shape.hydrogenParents[h]!)
    }
  };
}

/** Where `picture` drew record atom `index`. */
function drawnIn(picture: ReturnType<T["drawing"]["last"]>, index: number) {
  const found = picture!.atoms.find(candidate => candidate.id === String(index));
  if (!found) throw new Error(`atom ${index} is not drawn`);
  return { x: found.x, y: found.y };
}

/** The window stores a record from elsewhere, and the live model is told to land it and settle on, as after an edit. */
async function landForeign(t: T) {
  t.w.write(replaced(t.w.doc, withModel3d(t.w.molecule(), foreignRecord(t))), "Edit");
  const read = readModel3d(t.w.molecule());
  if (read.status !== "current") throw new Error("not current");
  t.host.land({ record: read.model as Model3dRecordV1, from: new Float64Array(0), settleOn: true });
  t.w.sync();
}

/** The window stores the molecule's record from elsewhere, its first two atoms exchanged and every index with them. */
function storeSwapped(t: T) {
  const read = readModel3d(t.w.molecule());
  if (read.status !== "current") throw new Error("no record");
  const record = structuredClone(read.model) as Model3dRecordV1;
  const swap = (i: number) => i === 0 ? 1 : i === 1 ? 0 : i;
  [record.atoms[0], record.atoms[1]] = [record.atoms[1]!, record.atoms[0]!];
  record.atoms = record.atoms.map(each => each.parent === undefined ? each : { ...each, parent: swap(each.parent) });
  record.bonds = record.bonds.map(([a, b, order]) => [swap(a), swap(b), order]);
  record.coords3d = record.atoms.flatMap((_, i) => read.model.coords3d.slice(3 * swap(i), 3 * swap(i) + 3));
  record.updatedAt = "2026-12-27T09:00:00.000Z";
  t.w.write(replaced(t.w.doc, withModel3d(t.w.molecule(), record)), "Elsewhere");
  expect(readModel3d(t.w.molecule()).status).toBe("current");
}

/** The atoms at the two ends of the document's bond to `atomId` (the last atom by default), that one first. */
function bondTo(t: T, atomId = t.w.molecule().atoms.at(-1)!.id): string[] {
  const bonds = t.w.molecule().bonds.filter(bond => bond.fromAtomId === atomId || bond.toAtomId === atomId);
  expect(bonds).toHaveLength(1);
  return [atomId, bonds[0]!.fromAtomId === atomId ? bonds[0]!.toAtomId : bonds[0]!.fromAtomId];
}

const goesBack: (typeof stub)["moveAtom"] = async () => ({ status: "back", reason: "test", startDistance: 1, candidates: [] });

describe("the 3D editing try-out's editor", () => {
  it("stores two quick clicks, the second queued while the first is held open, each from the one before", async () => {
    const t = await setup();
    const gate = gateHydrogens(t);
    click(t, 0);
    await settle();
    expect(gate.signals).toHaveLength(1);
    click(t, 2);
    await settle();
    gate.open();
    await until(t, () => adds(t) === 1);
    // The second waits for the first one's record to come back in the molecule.
    await idle(t, 5);
    expect(adds(t)).toBe(1);
    t.w.sync();
    await until(t, () => adds(t) === 2);
    t.w.sync();
    const atoms = t.w.molecule().atoms;
    expect(atoms).toHaveLength(5);
    const bonded = (a: string, b: string) => t.w.molecule().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [a, b].sort().join());
    expect(bonded("a", atoms[3]!.id) && bonded("c", atoms[4]!.id)).toBe(true);
  }, 60_000);

  it("drops a running edit, the clicks queued behind it and a held press at any other change of the document (finding 5)", async () => {
    const other = chain(2, 300, "n");
    const t = await setup({ others: [other] });
    const gate = gateHydrogens(t);
    click(t, 0);
    await settle();
    click(t, 2);
    // Another object moves while the first edit runs; the molecule stays the very same object.
    t.w.write(replaced(t.w.doc, { ...other, x: 310, atoms: other.atoms.map(each => ({ ...each, x: each.x + 10 })) }), "Move");
    t.w.sync();
    gate.open();
    await idle(t);
    expect(adds(t)).toBe(0);
    expect(gate.signals[0]!.aborted).toBe(true);
    // A press held across a change does nothing at its release.
    const at = atom(t, 0);
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.w.write(replaced(t.w.doc, other), "Move back");
    t.w.sync();
    t.live.release(1, false, pointer(at.x, at.y));
    await idle(t);
    expect(adds(t)).toBe(0);
    expect(t.w.molecule().atoms).toHaveLength(3);
    // And the editor is ready again: the next click is stored.
    click(t, 0);
    await until(t, () => adds(t) === 1);
  }, 60_000);

  it("is ready again when its commit is undone before the record came back in the molecule (finding 6)", async () => {
    const t = await setup();
    click(t, 0);
    await until(t, () => adds(t) === 1);
    // Undo before the page drew the commit: the molecule the live model gets is the one it has, and it says nothing.
    t.w.undo();
    t.w.sync();
    t.time.frame();
    expect(t.w.molecule().atoms).toHaveLength(3);
    click(t, 2);
    await until(t, () => adds(t) === 2);
    t.w.sync();
    // Built on the undone document, not on the first edit.
    expect(t.w.molecule().atoms).toHaveLength(4);
    expect(t.w.molecule().bonds.some(bond => bond.fromAtomId === "c" || bond.toAtomId === "c")).toBe(true);
  }, 60_000);

  it("gives up a commit that stored nothing the molecule holds, refuses a refused commit and one that throws, then edits again", async () => {
    const t = await setup();
    t.w.refuse = true;
    click(t, 0);
    await idle(t);
    expect(adds(t)).toBe(0);
    t.w.refuse = false;
    t.w.throwWith = "the window said no";
    click(t, 0);
    await until(t, () => t.statuses.some(status => status.includes("the window said no")));
    expect(adds(t)).toBe(0);
    t.w.throwWith = undefined;
    // A commit the window takes but stores without the record: nothing ever comes back to wait for.
    const commit = t.w.commit.bind(t.w);
    t.w.commit = (update, label, structure, check) => commit(current => {
      const next = update(current);
      const molecule = next.pages[0]!.objects.find(object => object.id === "m") as MoleculeObject;
      return replaced(next, withoutModel3d(molecule));
    }, label, structure, () => undefined);
    click(t, 0);
    await until(t, () => adds(t) === 1);
    t.w.commit = commit;
    t.w.undo();
    t.w.sync();
    click(t, 0);
    await until(t, () => adds(t) === 2);
  }, 60_000);

  it("asks for a spare when a commit is not kept without a reason, as at the other ends of an edit", async () => {
    const t = await setup();
    const quiets: (() => boolean)[] = [];
    t.tools.spare = { want: quiet => { quiets.push(quiet); }, end: () => {} };
    let atCommit: number | undefined;
    const commit = t.w.commit.bind(t.w);
    t.w.commit = (...args) => { atCommit = quiets.length; return commit(...args); };
    t.w.refuse = true;
    click(t, 0);
    await until(t, () => atCommit !== undefined);
    await idle(t);
    expect(adds(t)).toBe(0);
    expect(quiets.length).toBeGreaterThan(atCommit!);
    expect(quiets.at(-1)!()).toBe(true);
  }, 60_000);

  it("stores a drawing moved back onto the page with every other object its very self (finding 1)", async () => {
    const other = chain(2, 300, "n");
    const t = await setup({ molecule: chain(3, 4), others: [other] });
    const was = t.w.molecule().atoms[0]!.x;
    click(t, 0);
    await until(t, () => adds(t) === 1);
    const molecule = t.w.molecule();
    expect(molecule.atoms).toHaveLength(4);
    expect(molecule.x).toBeGreaterThanOrEqual(0);
    // The growth went past the edge and the drawing moved back: the old atoms moved with it.
    expect(molecule.atoms[0]!.x).toBeGreaterThan(was);
    expect(t.w.object("n")).toBe(other);
  }, 60_000);

  it("refuses a move back onto the page that takes a mark along, and a final document that changes another object (finding 1)", async () => {
    const lonePair: ElectronMarkObject = {
      id: "lp", type: "electron-mark", markKind: "lone-pair", anchor: { kind: "atom", objectId: "m", atomId: "a" },
      atomAssociation: "explicit", x: 0, y: 104, width: 12, height: 12, rotation: 0, style: {}
    };
    const t = await setup({ molecule: chain(3, 4), others: [lonePair] });
    const before = JSON.stringify(t.w.doc);
    click(t, 0);
    await until(t, () => t.statuses.some(status => status.includes("would move other objects too")));
    expect(JSON.stringify(t.w.doc)).toBe(before);

    const other = chain(2, 300, "n");
    const u = await setup({ molecule: chain(3, 4), others: [other] });
    u.w.tweak = final => replaced(final, { ...other, style: { color: "#ff0000" } } as MoleculeObject);
    click(u, 0);
    await until(u, () => u.statuses.some(status => status.includes("change n")));
    expect(adds(u)).toBe(0);
    expect(u.w.object("n")).toBe(other);
  }, 60_000);

  it("takes a place that keeps the drawing on the page, then one that fits it moved back, in 3D only too (6)", async () => {
    // Beside the edge, the drawing's own first place (to the left) would make it wider than the page: up or down fits.
    const molecule = chain(6, 10);
    const t = await setup({ molecule, page: { width: 156, height: 400 } });
    click(t, 0);
    await until(t, () => adds(t) === 1);
    const grown = t.w.molecule();
    expect(grown.atoms).toHaveLength(7);
    expect(grown.atoms[0]!.x).toBe(10);
    expect(grown.x).toBeGreaterThanOrEqual(0);
    expect(grown.x + grown.width).toBeLessThanOrEqual(156);
    // Its margin (8 units) takes every place past the left edge: one that fits the page once moved back whole.
    const wide = chain(6, 4);
    const u = await setup({ molecule: wide, page: { width: wide.width + 30, height: 400 } });
    click(u, 0);
    await until(u, () => adds(u) === 1);
    const moved = u.w.molecule();
    expect(moved.atoms).toHaveLength(7);
    expect(moved.x).toBeGreaterThanOrEqual(0);
    expect(moved.x + moved.width).toBeLessThanOrEqual(wide.width + 30);
  }, 60_000);

  it("refuses in words about the page a drawing that is bigger than the page in every direction (6)", async () => {
    const molecule = chain(6, 4);
    const t = await setup({ molecule, page: { width: molecule.width - 10, height: 400 } });
    const before = JSON.stringify(t.w.doc);
    click(t, 0);
    await until(t, () => t.statuses.includes("Can't add a carbon: the page has no room left for the drawing."));
    expect(JSON.stringify(t.w.doc)).toBe(before);
  }, 60_000);

  it("refuses to edit when another object has the molecule's id, and a final document that adds one (finding 2)", async () => {
    const twin = { ...chain(2, 300), id: "m" };
    const t = await setup({ others: [twin] });
    const before = JSON.stringify(t.w.doc);
    click(t, 0);
    await until(t, () => t.statuses.some(status => status.includes("same id")));
    expect(JSON.stringify(t.w.doc)).toBe(before);

    const u = await setup();
    u.w.tweak = final => ({ ...final, pages: [{ ...final.pages[0]!, objects: [...final.pages[0]!.objects, twin] }] });
    click(u, 0);
    await until(u, () => u.statuses.some(status => status.includes("same id")));
    expect(adds(u)).toBe(0);
  }, 60_000);

  it("refuses, in words, a stored record whose atoms are in another order than the drawing's (findings 7 and 9)", async () => {
    const t = await setup();
    storeSwapped(t);
    t.w.sync();
    t.time.frame();
    const before = JSON.stringify(t.w.doc);
    click(t, 1);
    await idle(t);
    expect(JSON.stringify(t.w.doc)).toBe(before);
    expect(t.statuses.at(-1)).toContain("atoms in another order");
  }, 60_000);

  it("takes a click while the last edit still settles on the screen: the settle stops at the press (finding 9)", async () => {
    const t = await setup();
    // A record from an edit that was not at rest when stored: it settles on in the live model.
    await landForeign(t);
    await settle();
    t.time.frame();
    const session = t.sessions.at(-1)!;
    expect(session.calls).toContain("optimize");
    expect(t.host.atRest()).toBeUndefined();
    click(t, 0);
    expect(session.calls.at(-1)).toBe("cancel");
    await until(t, () => adds(t) === 1);
  }, 60_000);

  it("takes a click on an atom hovered while the shape settles on the screen: the hover's miss is not the press's (review 2)", async () => {
    const t = await setup();
    await landForeign(t);
    await settle();
    t.time.frame();
    expect(t.host.atRest()).toBeUndefined();
    // Hovered for a frame while the model can't be read, then clicked.
    const at = atom(t, 0);
    t.live.hoverAt(pointer(at.x, at.y));
    t.time.frame();
    clickAt(t, at);
    await until(t, () => adds(t) === 1);
    expect(stub.growCalls[0]!.atomId).toBe("a");
  }, 60_000);

  it("reads a press during a settle in the frame on the screen: an engine step since moves nothing first (press as seen)", async () => {
    const t = await setup();
    await landForeign(t);
    await settle();
    t.time.frame();
    const session = t.sessions.at(-1)!;
    expect(session.calls).toContain("optimize");
    const at = atom(t, 0);
    // A step of the settle comes in, 0.65 Å along x, and waits for the next frame.
    expect(session.chunk(0.65)).toBe(true);
    const shown = t.drawing.pictures.length;
    clickAt(t, at);
    const drawn = t.drawing.pictures.length;
    await until(t, () => adds(t) === 1);
    expect(stub.growCalls[0]!.atomId).toBe("a");
    // The press drew no frame.
    expect(drawn).toBe(shown);
  }, 60_000);

  // The move from 3D to Both takes 400 ms and stores its show record when it ends; the page brings that record back
  // into the molecule (the document first) before the pointer is let go.
  it.each([["200 ms into it", 200, 200], ["drawn at 398 ms and pressed at 403 ms", 398, 403], ["after its end", 410, 420]] as const)(
    "adds the carbon for a click on an atom %s of the move to Both: the model's own record coming back keeps the press (press as seen 3)",
    async (_, drawnAt, pressedAt) => {
      const t = await setup();
      t.live.setShow("both");
      t.time.frame(0);
      const start = t.host.clock();
      t.time.frame(drawnAt);
      const at = atom(t, 1);
      t.live.hoverAt(pointer(at.x, at.y));
      t.time.set(start + pressedAt);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      const read = readModel3d(t.w.molecule());
      expect(read.status === "current" && read.model.show).toBe("both");
      t.w.sync();
      t.live.release(1, false, pointer(at.x + 1, at.y + 1));
      await until(t, () => adds(t) === 1);
      expect(stub.growCalls[0]!.atomId).toBe("b");
    }, 60_000);

  it("drops a press held at the end of the move to Both when the show record is undone before the release (press as seen 3)", async () => {
    const t = await setup();
    t.live.setShow("both");
    t.time.frame(0);
    t.time.frame(410);
    const at = atom(t, 1);
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.w.undo();
    t.w.sync();
    t.live.release(1, false, pointer(at.x + 1, at.y + 1));
    await idle(t);
    expect(adds(t)).toBe(0);
    expect(stub.growCalls).toHaveLength(0);
  }, 60_000);

  describe("a click that waits while the model stores its own record", () => {
    /** An atom pulled with the Select tool and let go; the released model settles. */
    function pull(t: T): FakeSession {
      t.live.setEditor(undefined);
      const at = atom(t, 0);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.move(pointer(at.x + 15, at.y));
      const session = t.sessions.at(-1)!;
      expect(session.frame(0.15)).toBe(true);
      expect(t.live.release(1)).toBe(true);
      expect(session.state.phase).toBe("settling");
      return session;
    }

    /** The same, and the Bond tool is chosen while the model settles. */
    async function pullThenBond(t: T): Promise<FakeSession> {
      const session = pull(t);
      t.live.setEditor(t.editor);
      t.time.frame();
      return session;
    }

    /** The one carbon the click on atom `id` adds, grown from the pull as stored (`pulled`), which Undo gives back. */
    async function addsOnPulled(t: T, pulled: ChemDraftDocument, id: string) {
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await idle(t);
      expect(stub.growCalls).toHaveLength(1);
      const stored = pulled.pages[0]!.objects.find(object => object.id === "m") as MoleculeObject;
      const read = readModel3d(stored);
      if (read.status !== "current") throw new Error("no record");
      expect(stub.growCalls[0]!.molecule).toBe(stored);
      stub.growCalls[0]!.shape.drawn.forEach((value, i) => expect(value).toBeCloseTo(read.model.coords3d[i]!, 3));
      expect(bondTo(t)).toEqual([t.w.molecule().atoms.at(-1)!.id, id]);
      t.w.undo();
      expect(t.w.doc).toBe(pulled);
    }

    it.each(["let go before the pull is stored", "still down when the pull is stored"] as const)(
      "runs once, on the stored shape: the button %s", async when => {
        const t = await setup();
        const session = await pullThenBond(t);
        const at = atom(t, 2);
        expect(t.live.press(pointer(at.x, at.y))).toBe("held");
        if (when === "let go before the pull is stored") t.live.release(1, false, pointer(at.x, at.y));
        expect(session.answer()).toBe(true);
        expect(t.w.labels.at(-1)).toBe("Pull atom in 3D");
        const pulled = t.w.doc;
        // The page has not drawn the stored pull yet: nothing starts from the molecule without it.
        await idle(t, 5);
        expect(stub.growCalls).toHaveLength(0);
        t.w.sync();
        if (when === "still down when the pull is stored") t.live.release(1, false, pointer(at.x, at.y));
        await addsOnPulled(t, pulled, "c");
      }, 60_000);

    it.each(["let go before the pull is handed out", "let go after it, before it is stored"] as const)(
      "runs once when the window puts the store off: the button %s", async when => {
        const t = await setup();
        const session = await pullThenBond(t);
        const at = atom(t, 2);
        expect(t.live.press(pointer(at.x, at.y))).toBe("held");
        if (when === "let go before the pull is handed out") t.live.release(1, false, pointer(at.x, at.y));
        const before = t.w.doc;
        t.w.putOff = [];
        expect(session.answer()).toBe(true);
        expect(t.w.doc).toBe(before);
        if (when === "let go after it, before it is stored") t.live.release(1, false, pointer(at.x, at.y));
        await idle(t, 5);
        expect(stub.growCalls).toHaveLength(0);
        t.w.flush();
        const pulled = t.w.doc;
        t.w.sync();
        await addsOnPulled(t, pulled, "c");
      }, 60_000);

    it("keeps two clicks, each run in turn", async () => {
      const t = await setup();
      const session = await pullThenBond(t);
      click(t, 0);
      click(t, 2);
      expect(session.answer()).toBe(true);
      t.w.sync();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      t.w.sync();
      await idle(t);
      expect(adds(t)).toBe(2);
      expect(stub.growCalls.map(call => call.atomId)).toEqual(["a", "c"]);
      expect(t.w.molecule().atoms).toHaveLength(5);
    }, 60_000);

    it("keeps the click when a drag, refused while the pull settles, is still held at the store", async () => {
      const t = await setup();
      const session = await pullThenBond(t);
      click(t, 2);
      const at = atom(t, 1);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.move(pointer(at.x + 10, at.y));
      expect(session.answer()).toBe(true);
      t.w.sync();
      t.live.release(1, false, pointer(at.x + 10, at.y));
      await until(t, () => adds(t) === 1);
      expect(stub.growCalls[0]!.atomId).toBe("c");
      expect(stub.moveCalls).toHaveLength(0);
    }, 60_000);

    it("drops a drag under way when the put off pull is stored, as at any change of its shape", async () => {
      const t = await setup();
      const session = await pullThenBond(t);
      t.w.putOff = [];
      expect(session.answer()).toBe(true);
      t.time.frame(300);
      const at = atom(t, 1);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.move(pointer(at.x + 30, at.y));
      t.time.frame();
      expect(atom(t, 1).x).toBeCloseTo(at.x + 30, 3);
      t.w.flush();
      t.w.sync();
      t.time.frame();
      // The atom is back where the stored shape has it, before the pointer is let go.
      expect(Math.abs(atom(t, 1).x - at.x)).toBeLessThan(10);
      t.live.release(1, false, pointer(at.x + 30, at.y));
      await idle(t);
      expect(stub.moveCalls).toHaveLength(0);
    }, 60_000);

    it("keeps a click whose own press stores a turn made while an edit's shape settled", async () => {
      const t = await setup();
      await landForeign(t);
      await settle();
      t.time.frame();
      t.time.frame(300);
      expect(t.sessions.at(-1)!.calls).toContain("optimize");
      // A turn during the settle: its record waits for the shape to come to rest, which the next press brings.
      const from = atom(t, 1);
      expect(t.live.press({ ...pointer(from.x, from.y), altKey: true })).toBe("held");
      t.live.move({ ...pointer(from.x + 25, from.y + 10), altKey: true });
      t.live.release(1);
      t.time.frame();
      expect(t.w.labels).not.toContain("Turn 3D model");
      click(t, 0);
      expect(t.w.labels.at(-1)).toBe("Turn 3D model");
      t.w.sync();
      await until(t, () => adds(t) === 1);
      expect(stub.growCalls[0]!.atomId).toBe("a");
    }, 60_000);

    it.each([
      "Undo after the page drew the pull", "Undo before the page drew the pull", "another object's change after the pull",
      "another object's change stored with the put off pull", "another object's change before the pull",
      "this molecule's restyle stored with the put off pull", "Esc", "another tool"
    ] as const)("is dropped by %s", async end => {
      const other = chain(2, 300, "n");
      const t = await setup({ others: [other] });
      const session = await pullThenBond(t);
      click(t, 2);
      const move = () => t.w.write(replaced(t.w.doc, { ...other, x: 310 }), "Move");
      if (end === "another object's change before the pull") {
        move();
        t.w.sync();
      } else if (end === "Esc") {
        expect(t.live.escape()).toBe(true);
      } else if (end === "another tool") {
        t.live.setEditor(undefined);
      } else if (end.endsWith("stored with the put off pull")) {
        t.w.putOff = [];
      }
      expect(session.answer()).toBe(true);
      if (end === "Undo after the page drew the pull") {
        t.w.sync();
        t.w.undo();
      } else if (end === "Undo before the page drew the pull") {
        t.w.undo();
      } else if (end === "another object's change after the pull") {
        t.w.sync();
        move();
      } else if (end.endsWith("stored with the put off pull")) {
        // The gesture's own change lands first, then the record that waited for it; the page draws both at once.
        const waiting = t.w.putOff!;
        t.w.putOff = undefined;
        if (end.startsWith("another object")) move();
        else t.w.write(replaced(t.w.doc, { ...t.w.molecule(), style: { color: "#cc0000" } }), "Style");
        for (const { record, label } of waiting) t.w.store(record, label);
      }
      t.w.sync();
      await idle(t);
      expect(stub.growCalls).toHaveLength(0);
      expect(adds(t)).toBe(0);
      // Nothing is left waiting: the next click is stored.
      if (end === "another tool") t.live.setEditor(t.editor);
      t.time.frame();
      click(t, 0);
      await until(t, () => adds(t) === 1);
    }, 60_000);

    it.each(["chosen after the Undo", "switched off and on after it"] as const)(
      "waits for no pull undone before the page drew it: the tool %s", async when => {
        const t = await setup();
        const session = when === "chosen after the Undo" ? pull(t) : await pullThenBond(t);
        expect(session.answer()).toBe(true);
        t.w.undo();
        t.w.sync();
        t.live.setEditor(undefined);
        t.live.setEditor(t.editor);
        t.time.frame();
        click(t, 2);
        await until(t, () => adds(t) === 1);
      }, 60_000);

    it.each(["is not drawn yet", "was undone and redone before the page drew it"] as const)(
      "waits, with the tool chosen then, for a stored pull that %s", async state => {
        const t = await setup();
        const session = pull(t);
        expect(session.answer()).toBe(true);
        const pulled = t.w.doc;
        if (state === "was undone and redone before the page drew it") {
          t.w.undo();
          t.w.redo();
        }
        t.live.setEditor(t.editor);
        t.time.frame();
        click(t, 2);
        await idle(t, 5);
        expect(stub.growCalls).toHaveLength(0);
        t.w.sync();
        await addsOnPulled(t, pulled, "c");
      }, 60_000);

    /** A copy of `object` that counts each reading of its `x`: whatever compares it reads it. */
    function counted(object: MoleculeObject) {
      const count = { reads: 0, object: { ...object } };
      Object.defineProperty(count.object, "x", { enumerable: true, get: () => { count.reads += 1; return object.x; } });
      return count;
    }

    it("compares nothing at its own save while nothing waits", async () => {
      const other = chain(2, 300, "n");
      const t = await setup({ others: [other] });
      click(t, 0);
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await idle(t);
      // Another copy of the other object than the one the edit started with: comparing the two documents reads it.
      const copy = counted(other);
      t.w.doc = replaced(t.w.doc, copy.object);
      t.live.setSize(t.live.size()! * 1.2);
      expect(t.w.labels.at(-1)).toBe("Resize 3D model");
      expect(copy.reads).toBe(0);
    }, 60_000);

    it("does not read an object that is the same as before when it compares", async () => {
      const other = counted(chain(2, 300, "n"));
      const t = await setup({ others: [other.object] });
      const session = await pullThenBond(t);
      click(t, 2);
      other.reads = 0;
      expect(session.answer()).toBe(true);
      expect(other.reads).toBe(0);
      t.w.sync();
      await until(t, () => adds(t) === 1);
    }, 60_000);
  });

  it("settles on only in the opening a landing asked for, never in a later one (finding 8)", async () => {
    let gate: Promise<void> | undefined;
    const t = await setup({ openWait: () => gate });
    let open!: () => void;
    gate = new Promise(resolve => { open = resolve; });
    await landForeign(t);
    // Undo before the session that was to settle on opens; then the Select tool, and a quick click on an atom.
    t.w.undo();
    t.w.sync();
    t.live.setEditor(undefined);
    t.time.frame();
    const at = atom(t, 0);
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    t.live.release(1);
    const count = t.sessions.length;
    open();
    gate = undefined;
    await settle();
    t.time.frame();
    expect(t.sessions.length).toBeGreaterThan(count);
    for (const session of t.sessions.slice(count)) expect(session.calls).not.toContain("optimize");
  }, 60_000);

  it("ends at a press a settle asked of a session still opening: it never optimizes under the edit (re-review 1)", async () => {
    let gate: Promise<void> | undefined;
    const t = await setup({ openWait: () => gate });
    let open!: () => void;
    gate = new Promise(resolve => { open = resolve; });
    // A landing that asks to settle on, whose session opens late.
    await landForeign(t);
    t.time.frame();
    const count = t.sessions.length;
    const read = t.host.atRest()!.shape;
    // The press comes first, and holds while the session opens.
    const at = atom(t, 0);
    t.live.hoverAt(pointer(at.x, at.y));
    expect(t.live.press(pointer(at.x, at.y))).toBe("held");
    open();
    gate = undefined;
    await settle();
    t.time.frame();
    expect(t.sessions.length).toBeGreaterThan(count);
    const opened = t.sessions.slice(count);
    for (const session of opened) expect(session.calls).not.toContain("optimize");
    // An optimization chunk would move the shape; none is out.
    for (const session of opened) expect(session.sendChunk()).toBe(false);
    t.live.release(1, false, pointer(at.x + 1, at.y + 1));
    await until(t, () => adds(t) === 1);
    expect(stub.growCalls).toHaveLength(1);
    expect([...stub.growCalls[0]!.shape.drawn]).toEqual([...read.drawn]);
    expect([...stub.growCalls[0]!.shape.hydrogens]).toEqual([...read.hydrogens]);
    for (const session of opened) expect(session.calls).not.toContain("optimize");
  }, 60_000);

  describe("a click always adds the carbon", () => {
    it("adds it when the engine fails, says so, stores a record the model opens again without settling on, and Undo restores all (d, 3)", async () => {
      const t = await setup();
      const before = JSON.stringify(t.w.doc);
      t.tools.transport = () => fakeEngineTransport({ startThrows: true }).transport;
      const sessions = t.sessions.length;
      click(t, 0);
      await until(t, () => adds(t) === 1);
      expect(t.w.molecule().atoms).toHaveLength(4);
      expect(t.statuses.at(-1)).toBe(GROWN_NOTE.engine);
      t.w.sync();
      t.time.frame();
      // Taken up by the live model, which does not settle on from it: that could walk into a shape the edit's checks
      // would refuse. The next click starts from it.
      expect(t.host.atRest()?.molecule.atoms).toHaveLength(4);
      await idle(t);
      expect(t.sessions.slice(sessions).filter(session => session.calls.includes("optimize"))).toEqual([]);
      t.w.undo();
      t.w.sync();
      expect(JSON.stringify(t.w.doc)).toBe(before);
    }, 60_000);

    it("drops a click at Esc while its shape settles, and stores nothing (g)", async () => {
      const t = await setup();
      const before = JSON.stringify(t.w.doc);
      const labels = t.w.labels.length;
      let open!: () => void;
      const gate = new Promise<void>(resolve => { open = resolve; });
      let settling = false;
      const make = t.tools.transport!;
      t.tools.transport = () => {
        const inner = make();
        return { ...inner, send: async (handle, lines) => {
          settling = true;
          await gate;
          return inner.send(handle, lines);
        } };
      };
      click(t, 0);
      await until(t, () => settling);
      expect(t.live.escape()).toBe(true);
      open();
      await idle(t);
      expect(JSON.stringify(t.w.doc)).toBe(before);
      expect(t.w.labels).toHaveLength(labels);
      expect(t.statuses.filter(status => status.startsWith("Added") || status.startsWith("Can't"))).toEqual([]);
    }, 60_000);

    it("in Both, takes a place on the page at its edge, and moves a drawing past the edge back whole (h)", async () => {
      // The drawing's own first place, to the left, would reach past the edge (a drawing keeps a margin round its atoms).
      const t = await setup({ molecule: chain(3, 12), show: "both" });
      click(t, 0);
      await until(t, () => adds(t) === 1);
      const molecule = t.w.molecule();
      expect(molecule.atoms).toHaveLength(4);
      // No move: the old atoms stay where they were, and the new one is on the page.
      expect(molecule.atoms[0]!.x).toBe(12);
      expect(molecule.x).toBeGreaterThanOrEqual(0);

      const u = await setup({ molecule: chain(3, -6), show: "both" });
      click(u, 1);
      await until(u, () => adds(u) === 1);
      expect(u.w.molecule().atoms).toHaveLength(4);
      expect(u.w.molecule().x).toBeGreaterThanOrEqual(0);
    }, 60_000);

    /** The model with every hydrogen drawn, so that a click can take one. */
    async function withHydrogens(molecule?: MoleculeObject) {
      const t = await setup({ molecule });
      t.live.setSetting("hydrogens", "all");
      t.time.frame();
      t.w.sync();
      t.time.frame();
      return t;
    }

    it("adds twice to the first atom when the same hydrogen is pressed again before the growth picture is painted", async () => {
      const t = await withHydrogens();
      const there = atom(t, 3);
      expect(t.host.hit(pointer(there.x, there.y))).toMatchObject({ atomId: "a", hydrogen: 0 });
      let prepared = false;
      let finish!: () => void;
      const wait = new Promise<void>(resolve => { finish = resolve; });
      stub.growCarbon = async (input, actual) => {
        const result = await actual({ ...input, onStart: start => { input.onStart?.(start); prepared = true; } });
        await wait;
        return result;
      };
      clickAt(t, there);
      await undrawn(() => prepared);
      clickAt(t, there);
      finish();
      await until(t, () => adds(t) === 1);
      const first = t.w.molecule().atoms[3]!.id;
      expect(bondTo(t)).toEqual([first, "a"]);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[4]!.id, "a"]);
      expect(bondTo(t, first)).toEqual([first, "a"]);
    }, 60_000);

    it("adds at the end when a full carbon refuses the click ahead of it", async () => {
      const molecule = chain(4);
      molecule.atoms[3] = { ...molecule.atoms[3]!, element: "O", x: 126, y: 60 };
      molecule.bonds[2] = { id: "bd", fromAtomId: "b", toAtomId: "d", order: "double" };
      const t = await setup({ molecule });
      click(t, 1);
      click(t, 0);
      expect(stub.growCalls).toHaveLength(1);
      await idle(t);
      expect(t.statuses).toContain("Can't add a carbon: this atom already has all its bonds.");
      expect(adds(t), t.statuses.at(-1)).toBe(1);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[4]!.id, "a"]);
      expect(t.statuses.at(-1)).toBe("");
    }, 60_000);

    it("refuses a record with two hydrogen parents exchanged while their bonds stayed put", async () => {
      const t = await withHydrogens();
      const record = foreignRecord(t);
      const a = record.atoms.findIndex(atom => atom.parent === 0);
      const b = record.atoms.findIndex(atom => atom.parent === 1);
      [record.atoms[a], record.atoms[b]] = [record.atoms[b]!, record.atoms[a]!];
      expect(record.bonds).toContainEqual([0, a, "single"]);
      expect(record.bonds).toContainEqual([1, b, "single"]);
      t.w.store(record, "Elsewhere");
      t.w.sync();
      t.time.frame();
      expect(readModel3d(t.w.molecule()).status).toBe("current");
      const before = structuredClone(t.w.doc);
      click(t, a);
      await idle(t);
      expect(adds(t)).toBe(0);
      expect(t.w.doc).toEqual(before);
      expect(t.statuses.at(-1)).toBe("Can't add a carbon: the stored model disagrees about which atom a hydrogen is bonded to.");
    }, 60_000);

    it("shows no growth arrow over a visible hydrogen on a model with a typed group", async () => {
      const t = await withHydrogens(relabel(chain(3), { 0: "OMe" }));
      expect(t.host.atRest()!.shape.hiddenHydrogens.length).toBeGreaterThan(0);
      const there = atom(t, 3);
      const hover = pointer(there.x, there.y);
      expect(t.host.hit(hover)).toMatchObject({ atomId: "b", hydrogen: 0 });
      t.live.hoverAt(hover);
      t.time.frame();
      expect(t.drawing.last()!.edit?.arrow).toBeUndefined();
    }, 60_000);

    it("grows a queued click on the very hydrogen it was made on, after the edit ahead turned the model (1)", async () => {
      const t = await withHydrogens();
      const n = 3;
      // The edit ahead keeps what it grew turned half round x: the middle atom's two hydrogens change places.
      let ahead: Extract<Awaited<ReturnType<typeof GrowCarbon>>, { status: "grown" }> | undefined;
      stub.growCarbon = async (input, actual) => {
        const result = await actual(input);
        if (result.status !== "grown" || ahead) return result;
        const turn = (values: Float64Array) => values.map((value, i) => i % 3 === 0 ? value : -value);
        const settled = result.settled!;
        ahead = { ...result, settled: { ...settled, drawn: turn(settled.drawn), hydrogens: turn(settled.hydrogens) } };
        return ahead;
      };
      const gate = gateHydrogens(t);
      click(t, 0);
      await settle();
      const rest = t.host.atRest()!.shape;
      const middle = rest.hydrogenParents.flatMap((parent, h) => parent === 1 ? [h] : []);
      expect(middle).toHaveLength(2);
      const chosen = middle[1]!;
      click(t, n + chosen);
      gate.open();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      t.time.frame();
      // The record read back keeps the hydrogens in the order the edit gave them.
      const back = t.host.atRest()!.shape;
      expect(back.hydrogenParents).toEqual(ahead!.settled!.hydrogenParents);
      Array.from(back.hydrogens).forEach((value, i) => expect(value).toBeCloseTo(ahead!.settled!.hydrogens[i]!, 3));
      await until(t, () => adds(t) === 2);
      // The edit ahead took one of the first atom's hydrogens, all before the middle atom's.
      const second = stub.growCalls[1]!;
      expect(second.place).toBe(chosen - 1);
      expect(second.shape.hydrogenParents[second.place!]).toBe(1);
      // In the place the edit ahead left it, turned, as the record holds it.
      Array.from(second.shape.hydrogens.slice(3 * (chosen - 1), 3 * chosen))
        .forEach((value, i) => expect(value).toBeCloseTo(ahead!.settled!.hydrogens[3 * (chosen - 1) + i]!, 3));
    }, 60_000);

    it("takes the atom's default place for a queued click whose hydrogen the edit ahead used up (1)", async () => {
      const t = await withHydrogens();
      const gate = gateHydrogens(t);
      const rest = t.host.atRest()!.shape;
      const first = rest.hydrogenParents.indexOf(0);
      click(t, 3 + first);
      await settle();
      click(t, 3 + first);
      gate.open();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      expect(stub.growCalls[0]!.place).toBe(first);
      const second = stub.growCalls[1]!;
      expect(second.atomId).toBe("a");
      expect(second.place).toBe(defaultGrowPlace(second.molecule, second.shape, "a"));
    }, 60_000);

    it("grows a press held across the landing of the edit ahead on the very hydrogen it was made on (A)", async () => {
      const t = await withHydrogens();
      const gate = gateHydrogens(t);
      click(t, 0);
      await settle();
      const middle = t.host.atRest()!.shape.hydrogenParents.flatMap((parent, h) => parent === 1 ? [h] : []);
      const at = atom(t, 3 + middle[0]!);
      t.live.hoverAt(pointer(at.x, at.y));
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      gate.open();
      await until(t, () => adds(t) === 1);
      // Let go after the edit ahead stored its carbon, which took one of the first atom's hydrogens.
      t.live.release(1, false, pointer(at.x, at.y));
      t.w.sync();
      await until(t, () => adds(t) === 2);
      expect(stub.growCalls[0]!.shape.hydrogenParents[stub.growCalls[0]!.place!]).toBe(0);
      const second = stub.growCalls[1]!;
      expect(second.place).toBe(middle[0]! - 1);
      expect(second.shape.hydrogenParents[second.place!]).toBe(1);
    }, 60_000);

    /** The added hydrogens of drawn atom `index` in the model at rest. */
    const ownAtRest = (t: T, index: number) => t.host.atRest()!.shape.hydrogenParents.flatMap((parent, h) => parent === index ? [h] : []);

    // A hydrogen of another atom, and another hydrogen of the atom whose hydrogen it would be read as in the picture.
    it.each([["of another atom", 1, 0], ["of the same atom", 0, 1]] as const)(
      "reads a press on a hydrogen %s made after the new carbon's picture is put in place, before it is painted, in the picture drawn at the press (press 1)",
      async (_, index, nth) => {
        const t = await withHydrogens();
        const n = 3;
        const pressed = ownAtRest(t, index)[nth]!;
        // The edit ahead takes a hydrogen of the last atom, after the one pressed: in the picture the new carbon comes
        // before the hydrogens and that one is gone, so the record atom pressed is another there.
        const first = ownAtRest(t, 2)[0]!;
        expect(first).toBeGreaterThan(pressed);
        stub.growCarbon = async (input, actual) => stub.growCalls.length > 1 ? actual(input) : actual({ ...input, onStart: start => {
          input.onStart?.(start);
          // The picture is in place; the page still shows the model before it.
          click(t, n + pressed);
        } });
        click(t, n + first);
        await until(t, () => adds(t) === 1);
        t.w.sync();
        await until(t, () => adds(t) === 2);
        expect(stub.growCalls[0]!.place).toBe(first);
        const second = stub.growCalls[1]!;
        expect(second.atomId).toBe("abc"[index]);
        expect(second.place).toBe(pressed);
        expect(second.shape.hydrogenParents[second.place!]).toBe(index);
      }, 60_000);

    it("reads a press made after the commit came back, with no frame since the edit started, in the model drawn at the press (press 1)", async () => {
      const t = await withHydrogens();
      const n = 3;
      const pressed = ownAtRest(t, 0)[1]!;
      const first = ownAtRest(t, 2)[0]!;
      let started = false;
      stub.growCarbon = async (input, actual) => stub.growCalls.length > 1 ? actual(input)
        : actual({ ...input, onStart: start => { input.onStart?.(start); started = true; } });
      click(t, n + first);
      // No frame from here on: the page shows the model before the edit.
      for (let round = 0; round < 300 && adds(t) === 0; round += 1) await settle();
      expect(started).toBe(true);
      expect(adds(t)).toBe(1);
      t.w.sync();
      expect(t.host.molecule().atoms).toHaveLength(4);
      click(t, n + pressed);
      await until(t, () => adds(t) === 2);
      const second = stub.growCalls[1]!;
      expect(second.atomId).toBe("a");
      expect(second.place).toBe(pressed);
      expect(second.shape.hydrogenParents[second.place!]).toBe(0);
    }, 60_000);

    it("refuses to drag a hydrogen pressed and held while the edit ahead lands, whose number is then the new carbon's (press 2)", async () => {
      const t = await withHydrogens();
      stub.moveAtom = goesBack;
      const gate = gateHydrogens(t);
      click(t, 2);
      await settle();
      // The first hydrogen: once the new carbon has landed, record atom 3 is that carbon.
      const at = atom(t, 3);
      t.live.hoverAt(pointer(at.x, at.y));
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      gate.open();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await until(t, () => t.host.atRest()?.molecule.atoms.length === 4);
      t.live.move(pointer(at.x + 40, at.y));
      t.live.release(1, false, pointer(at.x + 40, at.y));
      await idle(t);
      expect(stub.moveCalls).toHaveLength(0);
      expect(t.statuses.at(-1)).toBe("Drag the atom itself, not one of its hydrogens.");
      expect(adds(t)).toBe(1);
    }, 60_000);

    // The visible atom can still be pressed when the editor has a different record. Aim off center toward
    // the nondefault hydrogen in the editor's view, measuring the offset from the center still on screen.
    function pressTowardHydrogen(t: T) {
      const rest = t.host.atRest()!;
      const h = ownAtRest(t, 1).find(each => each !== defaultGrowPlace(rest.molecule, rest.shape, "b"))!;
      const shown = t.drawing.last()!.atoms.find(atom => atom.id === "1")!;
      const middle = rest.layout.atoms.find(atom => atom.id === "1")!;
      const hydrogen = rest.layout.atoms.find(atom => rest.topology.engineAtom[Number(atom.id)] === rest.topology.drawnCount + h)!;
      const dx = hydrogen.x - middle.x, dy = hydrogen.y - middle.y;
      const scale = 0.5 * shown.radius / Math.hypot(dx, dy);
      const at = pointer(shown.x + dx * scale, shown.y + dy * scale);
      const hit = t.host.hit(at)!;
      expect([hit.atomId, hit.hydrogen]).toEqual(["b", undefined]);
      expect(hit.frame.atoms.length).not.toBe(rest.topology.atoms.length);
      clickAt(t, at);
      return h;
    }

    it.each(["Esc", "a refusal"] as const)("takes the direction pressed on the still-visible carbon right after %s (review 1)", async ending => {
      const t = await withHydrogens();
      let started = false;
      let go!: () => void;
      const held = new Promise<void>(resolve => { go = resolve; });
      stub.growCarbon = async (input, actual) => {
        if (stub.growCalls.length > 1) return actual(input);
        const result = await actual({ ...input, onStart: start => { input.onStart?.(start); started = true; } });
        await held;
        return ending === "Esc" ? result : { status: "refused", reason: "refused for this test" };
      };
      const before = t.drawing.last()!.atoms.length;
      click(t, 2);
      await until(t, () => started);
      t.time.frame();
      // The picture of the growth is on the screen: a carbon and its three hydrogens for the one it took.
      expect(t.drawing.last()!.atoms).toHaveLength(before + 3);
      if (ending === "Esc") {
        expect(t.live.escape()).toBe(true);
      } else {
        go();
        await undrawn(() => t.statuses.some(status => status.includes("refused for this test")));
      }
      const pressed = pressTowardHydrogen(t);
      go();
      await until(t, () => adds(t) === 1);
      const call = stub.growCalls[1]!;
      expect(call.atomId).toBe("b");
      expect(call.place).toBe(pressed);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[3]!.id, "b"]);
    }, 60_000);

    it("takes the direction pressed on the still-visible carbon after two unpainted landings (review 1)", async () => {
      const t = await withHydrogens();
      click(t, 0);
      click(t, 2);
      await undrawn(() => adds(t) === 1);
      t.w.sync();
      await undrawn(() => adds(t) === 2);
      t.w.sync();
      t.time.set(t.host.clock() + 10_000);
      expect(t.host.atRest()!.molecule.atoms).toHaveLength(5);
      const pressed = pressTowardHydrogen(t);
      await until(t, () => adds(t) === 3);
      const call = stub.growCalls[2]!;
      expect(call.atomId).toBe("b");
      expect(call.place).toBe(pressed);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[5]!.id, "b"]);
    }, 60_000);

    // The growth ahead keeps its shape turned half round x: easing in, the model is drawn far from where it goes.
    it.each([0, 1])("takes, for a click beside the middle atom while the model eases in, its hydrogen drawn that way (#%i) (review 3)", async nth => {
      const t = await withHydrogens();
      const turn = (values: Float64Array) => values.map((value, i) => i % 3 === 0 ? value : -value);
      stub.growCarbon = async (input, actual) => {
        const result = await actual(input);
        if (result.status !== "grown" || stub.growCalls.length > 1) return result;
        const settled = result.settled ?? result.shape;
        return { ...result, settleOn: false, settled: { ...settled, drawn: turn(settled.drawn), hydrogens: turn(settled.hydrogens) } };
      };
      click(t, 0);
      await until(t, () => adds(t) === 1);
      t.w.sync();
      // The first frame of the ease.
      t.time.frame(0);
      const rest = t.host.atRest()!;
      const n = rest.topology.drawnCount;
      const record = (engine: number) => rest.topology.engineAtom.indexOf(engine);
      const drawn = (engine: number) => t.drawing.last()!.atoms.find(each => each.id === String(record(engine)))!;
      const pressed = rest.shape.hydrogenParents.flatMap((parent, h) => parent === 1 ? [h] : [])[nth]!;
      const [middle, hydrogen] = [drawn(1), drawn(n + pressed)];
      const away = Math.hypot(hydrogen.x - middle.x, hydrogen.y - middle.y);
      // Beside the middle (past 40 % of its radius) toward the hydrogen, and on the carbon, not the hydrogen.
      const at = [0.42, 0.5, 0.6, 0.7, 0.8, 0.9].map(k => ({ x: middle.x + (hydrogen.x - middle.x) / away * k * middle.radius,
        y: middle.y + (hydrogen.y - middle.y) / away * k * middle.radius })).find(each => {
          const hit = t.host.hit(pointer(each.x, each.y));
          return hit?.atomId === "b" && hit.hydrogen === undefined;
        });
      expect(at).toBeDefined();
      clickAt(t, at!);
      await until(t, () => adds(t) === 2);
      const call = stub.growCalls[1]!;
      expect(call.atomId).toBe("b");
      expect(call.place).toBe(pressed);
    }, 60_000);

    it("reads a press while the model eases in in the frame on the screen, however late it comes (press as seen)", async () => {
      const t = await withHydrogens();
      const turn = (values: Float64Array) => values.map((value, i) => i % 3 === 0 ? value : -value);
      stub.growCarbon = async (input, actual) => {
        const result = await actual(input);
        if (result.status !== "grown" || stub.growCalls.length > 1) return result;
        const settled = result.settled ?? result.shape;
        return { ...result, settleOn: false, settled: { ...settled, drawn: turn(settled.drawn), hydrogens: turn(settled.hydrogens) } };
      };
      click(t, 0);
      await until(t, () => adds(t) === 1);
      t.w.sync();
      t.time.frame(40);
      const rest = t.host.atRest()!;
      const n = rest.topology.drawnCount;
      const final = (id: string) => rest.layout.atoms.find(each => each.id === id)!;
      // The hydrogen drawn farthest from where the ease takes it.
      const shown = t.drawing.last()!.atoms.filter(each => rest.topology.engineAtom[Number(each.id)]! >= n)
        .map(each => ({ each, away: Math.hypot(each.x - final(each.id).x, each.y - final(each.id).y) }))
        .sort((a, b) => b.away - a.away)[0]!;
      expect(shown.away).toBeGreaterThan(20);
      const h = rest.topology.engineAtom[Number(shown.each.id)]! - n;
      expect(t.host.hit(pointer(shown.each.x, shown.each.y))).toMatchObject({ atomId: rest.molecule.atoms[rest.shape.hydrogenParents[h]!]!.id,
        hydrogen: rest.shape.hydrogenParents.slice(0, h).filter(parent => parent === rest.shape.hydrogenParents[h]).length });
      // The window's frames stop for a while; the ease would be over by the next one.
      t.time.set(t.host.clock() + 5_000);
      const pictures = t.drawing.pictures.length;
      clickAt(t, shown.each);
      const drawn = t.drawing.pictures.length;
      await until(t, () => adds(t) === 2);
      const call = stub.growCalls[1]!;
      expect(call.atomId).toBe(rest.molecule.atoms[rest.shape.hydrogenParents[h]!]!.id);
      expect(call.place).toBe(h);
      expect(drawn).toBe(pictures);
    }, 60_000);

    it("drops a press held on the picture of an edit that is then refused: that molecule never came to be (A)", async () => {
      const t = await withHydrogens();
      let refuse!: () => void;
      const held = new Promise<void>(resolve => { refuse = resolve; });
      let parents: readonly number[] | undefined;
      stub.growCarbon = async (input, actual) => {
        if (stub.growCalls.length > 1) return actual(input);
        await actual({ ...input, onStart: start => { input.onStart?.(start); parents = start.shape.hydrogenParents; } });
        await held;
        return { status: "refused", reason: "the edit was refused for this test" };
      };
      click(t, 0);
      await until(t, () => parents !== undefined);
      t.time.frame();
      // A hydrogen of the last atom as the picture numbers them, with the new carbon's.
      const at = atom(t, 4 + parents!.indexOf(2));
      t.live.hoverAt(pointer(at.x, at.y));
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      refuse();
      await idle(t);
      t.live.release(1, false, pointer(at.x, at.y));
      await idle(t);
      expect(stub.growCalls).toHaveLength(1);
      expect(adds(t)).toBe(0);
    }, 60_000);

    it("clears an old refusal only while the status line still shows it (F)", async () => {
      const wedged = chain(3);
      const t = await setup({ molecule: { ...wedged, bonds: [{ ...wedged.bonds[0]!, display: { bondStyle: "wedge" } }, wedged.bonds[1]!] } });
      click(t, 0);
      await until(t, () => t.statuses.at(-1) === "Can't add a carbon: this atom has a wedge or hashed bond.");
      // Someone else writes the status line meanwhile: those words stay.
      t.statuses.push("Saved.");
      click(t, 2);
      await until(t, () => adds(t) === 1);
      expect(t.statuses.at(-1)).toBe("Saved.");
    }, 60_000);

    it("clears a refusal it said when the next click adds its carbon with nothing to say (13)", async () => {
      // A wedge at the first atom: a carbon is not added there yet.
      const wedged = chain(3);
      const t = await setup({ molecule: { ...wedged, bonds: [{ ...wedged.bonds[0]!, display: { bondStyle: "wedge" } }, wedged.bonds[1]!] } });
      click(t, 0);
      await until(t, () => t.statuses.at(-1) === "Can't add a carbon: this atom has a wedge or hashed bond.");
      click(t, 2);
      await until(t, () => adds(t) === 1);
      expect(t.statuses.at(-1)).toBe("");
      // No words for a click when nothing was said before it.
      const said = t.statuses.length;
      t.w.sync();
      t.time.frame();
      click(t, 3);
      await until(t, () => adds(t) === 2);
      expect(t.statuses.slice(said)).toEqual([]);
    }, 60_000);

    it("waits with a click while the model moves instead of refusing it; Esc drops a waiting click", async () => {
      const t = await setup();
      const atRest = t.host.atRest;
      t.host.atRest = () => undefined;
      click(t, 0);
      await idle(t, 5);
      expect(stub.growCalls).toHaveLength(0);
      expect(t.statuses.some(status => status.includes("moving"))).toBe(false);
      t.host.atRest = atRest;
      t.live.hoverAt(pointer(0, 0));
      await until(t, () => adds(t) === 1);
      t.w.sync();
      t.time.frame();
      t.host.atRest = () => undefined;
      click(t, 2);
      expect(t.live.escape()).toBe(true);
      t.host.atRest = atRest;
      t.live.hoverAt(pointer(1, 1));
      await idle(t);
      expect(adds(t)).toBe(1);
    }, 60_000);

    it("grows on the atom whose hydrogen was pressed in the move back to 3D while a growth runs, not on that number in its picture (names 1)", async () => {
      const t = await withHydrogens();
      const n = t.host.atRest()!.topology.drawnCount;
      // Record atom n is the first atom's first hydrogen; in the growth's picture it is the new carbon.
      expect(t.host.atRest()!.shape.hydrogenParents[0]).toBe(0);
      let go!: () => void;
      const held = new Promise<void>(resolve => { go = resolve; });
      let started = false;
      stub.growCarbon = async (input, actual) => {
        if (stub.growCalls.length > 1) return actual(input);
        const result = await actual({ ...input, onStart: start => { input.onStart?.(start); started = true; } });
        await held;
        return result;
      };
      click(t, 2);
      await until(t, () => started);
      t.time.frame();
      // Both, and 3D again before that move ends: the press comes in a frame of the move back.
      t.live.setShow("both");
      t.time.frame(0);
      t.time.frame(200);
      t.live.setShow("3d");
      t.time.frame(0);
      t.time.frame(100);
      const at = atom(t, n);
      t.live.hoverAt(pointer(at.x, at.y));
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.release(1, false, pointer(at.x, at.y));
      go();
      await until(t, () => adds(t) === 1);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[3]!.id, "c"]);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      const second = stub.growCalls[1]!;
      expect(second.atomId).toBe("a");
      expect(second.shape.hydrogenParents[second.place!]).toBe(0);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[4]!.id, "a"]);
    }, 60_000);

    it("ends a drag begun before the model's own record came back and let go after it, and the next click lands (names 4)", async () => {
      const t = await setup();
      t.live.setShow("both");
      t.time.frame(0);
      t.time.frame(200);
      const at = atom(t, 1);
      t.live.hoverAt(pointer(at.x, at.y));
      // Pressed in the move to Both and moved 10 units before the show record is back in the molecule.
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.move(pointer(at.x + 10, at.y));
      t.w.sync();
      t.live.release(1, false, pointer(at.x + 10, at.y));
      await idle(t);
      expect(t.w.labels).not.toContain("Move atom in 3D");
      t.time.frame();
      click(t, 0);
      await until(t, () => adds(t) === 1);
      expect(bondTo(t)).toEqual([t.w.molecule().atoms[3]!.id, "a"]);
    }, 60_000);
  });

  describe("drags", () => {
    /** Holds atom `from` and brings it at atom `to` from `side`, snapping 10 px away; where the pointer is then. */
    async function snapOnto(t: T, from: number, to: number, side: { x: number; y: number }) {
      const [held, target] = [atom(t, from), atom(t, to)];
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x + side.x * 40, target.y + side.y * 40));
      t.time.frame();
      expect(t.drawing.last()!.edit?.bond).toBeUndefined();
      const at = { x: target.x + side.x * 10, y: target.y + side.y * 10 };
      t.live.move(pointer(at.x, at.y));
      t.time.frame();
      t.time.frame(200);
      expect(t.drawing.last()!.edit?.bond).toBeDefined();
      return { target, at };
    }

    it("acts where the pointer is let go: a far release with no move between is a drag, not a click (finding 3)", async () => {
      const t = await setup();
      stub.moveAtom = goesBack;
      const at = atom(t, 0);
      expect(t.live.press(pointer(at.x, at.y))).toBe("held");
      t.live.release(1, false, pointer(at.x - 40, at.y));
      await idle(t);
      expect(stub.moveCalls).toHaveLength(1);
      expect(adds(t)).toBe(0);
    }, 60_000);

    it("closes no ring for a release outside the snap, nor for a snap first made at the release (finding 3)", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.moveAtom = goesBack;
      stub.closeRing = standInClose;
      const { target } = await snapOnto(t, 0, 3, { x: 0, y: 1 });
      // Let go far away without a move between: no ring.
      t.live.release(1, false, pointer(target.x, target.y + 60));
      await idle(t);
      expect(stub.closeCalls).toHaveLength(0);
      expect(stub.moveCalls).toHaveLength(1);

      // Near, not snapped, then let go on the atom: the snap would first happen at the release, never seen.
      const held = atom(t, 0);
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x, target.y + 40));
      t.time.frame();
      t.live.release(1, false, pointer(target.x, target.y));
      await idle(t);
      expect(stub.closeCalls).toHaveLength(0);
      expect(stub.moveCalls).toHaveLength(1);
      expect(t.statuses.at(-1)).toContain("until it snaps");
      expect(t.w.molecule().bonds).toHaveLength(4);
    }, 60_000);

    it("takes, for a press during a refused ring closing's way back, the atom under the pointer in the last frame (press as seen)", async () => {
      const t = await setup({ molecule: chain(8) });
      stub.moveAtom = goesBack;
      // C1 brought past C8, then let go right on it with no frame showing the snap: refused, and it eases back.
      const [held, target] = [atom(t, 0), atom(t, 7)];
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      t.live.move(pointer(target.x + 24, target.y + 5));
      t.time.frame();
      t.live.release(1, false, pointer(target.x, target.y));
      expect(t.statuses.at(-1)).toContain("until it snaps");
      // 106 ms into the way back, C1 is drawn on its way; the pointer is on it, and presses 15 ms later, before a frame.
      t.time.frame(106);
      const c1 = atom(t, 0);
      t.live.hoverAt(pointer(c1.x, c1.y));
      expect([t.host.hit(pointer(c1.x, c1.y))?.atomId, t.host.hit(pointer(c1.x, c1.y))?.hydrogen]).toEqual(["a", undefined]);
      t.time.set(t.host.clock() + 15);
      const pictures = t.drawing.pictures.length;
      clickAt(t, c1);
      const drawn = t.drawing.pictures.length;
      await until(t, () => adds(t) === 1);
      expect(stub.growCalls[0]!.atomId).toBe("a");
      expect(stub.moveCalls).toHaveLength(0);
      expect(drawn).toBe(pictures);
    }, 60_000);

    it("snaps on the side the atom came from, and the two hydrogens lit are the two that leave (finding 12)", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.closeRing = standInClose;
      const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
      model.settings = { ...model.settings, hydrogens: "all" };
      t.time.frame();
      const start = atom(t, 0);
      const { target, at } = await snapOnto(t, 0, 3, { x: 1, y: 0 });
      // The held atom started left of its target and came at it from the right: it stands on the right.
      expect(start.x).toBeLessThan(target.x);
      expect(atom(t, 0).x).toBeGreaterThan(target.x + 5);
      const picture = t.drawing.last()!;
      const lit = (picture.edit?.rings ?? []).filter(ring => !ring.held).map(ring => ({ x: ring.x, y: ring.y }));
      expect(lit).toHaveLength(2);
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      const { hydrogens, molecule } = stub.closeCalls[0]!;
      const n = molecule.atoms.length;
      const leaving = hydrogens.map(h => drawnIn(picture, n + h));
      expect(leaving.map(({ x, y }) => `${x.toFixed(6)} ${y.toFixed(6)}`).sort())
        .toEqual(lit.map(({ x, y }) => `${x.toFixed(6)} ${y.toFixed(6)}`).sort());
    }, 60_000);

    it("grows a click queued and a press held behind a ring closing on the very hydrogens they were made on (A)", async () => {
      const t = await setup({ molecule: chain(5) });
      let open!: () => void;
      const closing = new Promise<void>(resolve => { open = resolve; });
      stub.closeRing = async input => { await closing; return standInClose(input); };
      const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
      model.settings = { ...model.settings, hydrogens: "all" };
      t.time.frame();
      const n = 5;
      const { at } = await snapOnto(t, 0, 3, { x: 1, y: 0 });
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      const { hydrogens: pair, shape } = stub.closeCalls[0]!;
      const on = (atomIndex: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atomIndex ? [h] : []);
      // The first hydrogen of each CH2 between the two ends: the one after it is the other side of the same atom.
      const [queued, pressed] = [on(2)[0]!, on(1)[0]!];
      // Only the place each click is given matters here: the stand-in ring is not closed in 3D, so nothing is grown on it.
      stub.growCarbon = async () => ({ status: "refused", reason: "not grown in this test" });
      click(t, n + queued);
      const there = atom(t, n + pressed);
      t.live.hoverAt(pointer(there.x, there.y));
      expect(t.live.press(pointer(there.x, there.y))).toBe("held");
      open();
      await until(t, () => t.w.labels.includes("Close ring in 3D"));
      t.w.sync();
      await until(t, () => stub.growCalls.length === 1);
      await idle(t, 5);
      // Let go after the ring was stored and the queued click ran.
      t.live.release(1, false, pointer(there.x, there.y));
      await until(t, () => stub.growCalls.length === 2);
      // Without the pair the ring took.
      expect(stub.growCalls.map(call => call.place)).toEqual([queued, pressed].map(h => h - pair.filter(gone => gone < h).length));
      expect(stub.growCalls.map(call => call.shape.hydrogenParents[call.place!])).toEqual([2, 1]);
    }, 60_000);

    /** A ring closing held at its stand-in until `open`, with every hydrogen drawn; `pair`: the two the ring takes. */
    async function closingHeld(t: T) {
      let open!: () => void;
      const closing = new Promise<void>(resolve => { open = resolve; });
      stub.closeRing = async input => { await closing; return standInClose(input); };
      const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
      model.settings = { ...model.settings, hydrogens: "all" };
      t.time.frame();
      const { at } = await snapOnto(t, 0, 3, { x: 1, y: 0 });
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      const { hydrogens: pair, shape } = stub.closeCalls[0]!;
      const on = (atomIndex: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atomIndex ? [h] : []);
      stub.growCarbon = async () => ({ status: "refused", reason: "not grown in this test" });
      return { open, pair, on };
    }

    it("grows a press made while a ring closing's commit comes back on the very hydrogen it was made on (fix3 3)", async () => {
      const t = await setup({ molecule: chain(5) });
      const n = 5;
      const { open, pair, on } = await closingHeld(t);
      open();
      await until(t, () => t.w.labels.includes("Close ring in 3D"));
      // Stored, and not yet back in the molecule: the page still shows the picture of before.
      t.time.frame();
      const pressed = on(1)[1]!;
      const there = atom(t, n + pressed);
      t.live.hoverAt(pointer(there.x, there.y));
      expect(t.live.press(pointer(there.x, there.y))).toBe("held");
      t.w.sync();
      t.live.release(1, false, pointer(there.x, there.y));
      await until(t, () => stub.growCalls.length === 1);
      const call = stub.growCalls[0]!;
      expect(call.place).toBe(pressed - pair.filter(gone => gone < pressed).length);
      expect(call.shape.hydrogenParents[call.place!]).toBe(1);
    }, 60_000);

    it("leaves a press held behind a ring closing whose commit is not kept as it was, and grows it there (fix3 3)", async () => {
      const t = await setup({ molecule: chain(5) });
      const n = 5;
      const { open, on } = await closingHeld(t);
      const pressed = on(1)[1]!;
      const there = atom(t, n + pressed);
      t.live.hoverAt(pointer(there.x, there.y));
      expect(t.live.press(pointer(there.x, there.y))).toBe("held");
      t.w.refuse = true;
      open();
      await idle(t);
      expect(t.w.labels).not.toContain("Close ring in 3D");
      t.live.release(1, false, pointer(there.x, there.y));
      await until(t, () => stub.growCalls.length === 1);
      const call = stub.growCalls[0]!;
      expect(call.molecule.bonds).toHaveLength(4);
      expect(call.place).toBe(pressed);
    }, 60_000);

    /** A carbon growing on the last atom, held until its hydrogens are placed while atom `index` is pressed; where. */
    async function holdThroughLanding(t: T, index: number) {
      const gate = gateHydrogens(t);
      click(t, 4);
      await settle();
      const held = atom(t, index);
      t.live.hoverAt(pointer(held.x, held.y));
      expect(t.live.press(pointer(held.x, held.y))).toBe("held");
      gate.open();
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await until(t, () => t.host.atRest()?.molecule.atoms.length === 6);
      return held;
    }

    it("moves the atom pressed and held while the edit ahead lands (press 2)", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.moveAtom = goesBack;
      const held = await holdThroughLanding(t, 1);
      t.live.move(pointer(held.x, held.y - 40));
      t.time.frame();
      t.live.release(1, false, pointer(held.x, held.y - 40));
      await until(t, () => stub.moveCalls.length === 1);
      expect(stub.moveCalls[0]!.atomId).toBe("b");
      expect(stub.moveCalls[0]!.molecule.atoms).toHaveLength(6);
    }, 60_000);

    it("closes a ring from the atom pressed and held while the edit ahead lands (press 2)", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.closeRing = standInClose;
      await holdThroughLanding(t, 0);
      const target = atom(t, 3);
      t.live.move(pointer(target.x + 40, target.y));
      t.time.frame();
      const at = { x: target.x + 10, y: target.y };
      t.live.move(pointer(at.x, at.y));
      t.time.frame();
      t.time.frame(200);
      expect(t.drawing.last()!.edit?.bond).toBeDefined();
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      expect([stub.closeCalls[0]!.fromAtomId, stub.closeCalls[0]!.toAtomId]).toEqual(["a", "d"]);
    }, 60_000);

    it("closes the ring from the atom pressed in a record stored in another order before the move to Both drew a frame (names 2)", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.closeRing = standInClose;
      storeSwapped(t);
      t.w.sync();
      t.time.frame();
      // Record atom 0 of the record on the screen is the second atom.
      const pressed = atom(t, 0);
      t.live.setShow("both");
      t.live.hoverAt(pointer(pressed.x, pressed.y));
      expect(t.live.press(pointer(pressed.x, pressed.y))).toBe("held");
      // The show record comes back in the molecule, in the drawing's order; then the drag onto the fifth atom.
      t.w.sync();
      t.time.frame();
      const target = atom(t, 4);
      t.live.move(pointer(target.x + 40, target.y));
      t.time.frame();
      const at = { x: target.x + 10, y: target.y };
      t.live.move(pointer(at.x, at.y));
      t.time.frame();
      t.time.frame(200);
      expect(t.drawing.last()!.edit?.bond).toBeDefined();
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => t.w.labels.includes("Close ring in 3D"));
      expect([stub.closeCalls[0]!.fromAtomId, stub.closeCalls[0]!.toAtomId]).toEqual(["b", "e"]);
      expect(t.w.molecule().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === "b,e")).toBe(true);
      expect(t.w.molecule().bonds.some(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === "a,e")).toBe(false);
    }, 60_000);

    it("lets go of the second target's lit pair when the snap goes from one target to another in one drag", async () => {
      const t = await setup({ molecule: chain(5) });
      stub.closeRing = standInClose;
      const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
      model.settings = { ...model.settings, hydrogens: "all" };
      t.time.frame();
      const n = t.w.molecule().atoms.length;
      const litIn = (picture: ReturnType<T["drawing"]["last"]>) => (picture!.edit?.rings ?? []).filter(ring => !ring.held)
        .map(ring => Number(picture!.atoms.find(each => each.x === ring.x && each.y === ring.y)!.id) - n).sort((a, b) => a - b);
      await snapOnto(t, 0, 3, { x: 1, y: 0 });
      const firstLit = litIn(t.drawing.last());
      expect(firstLit).toHaveLength(2);
      // On to the next atom without letting go: away from the first snap, then into the second.
      const second = atom(t, 4);
      t.live.move(pointer(second.x + 40, second.y));
      t.time.frame();
      expect(t.drawing.last()!.edit?.bond).toBeUndefined();
      const at = { x: second.x + 10, y: second.y };
      t.live.move(pointer(at.x, at.y));
      t.time.frame();
      t.time.frame(200);
      expect(t.drawing.last()!.edit?.bond).toBeDefined();
      const lit = litIn(t.drawing.last());
      expect(lit).toHaveLength(2);
      expect(lit).not.toEqual(firstLit);
      t.live.release(1, false, pointer(at.x, at.y));
      await until(t, () => stub.closeCalls.length === 1);
      const call = stub.closeCalls[0]!;
      expect(call.toAtomId).toBe("e");
      expect([...call.hydrogens].sort((a, b) => a - b)).toEqual(lit);
    }, 60_000);
  });

  it("lets go of the pair the snap lit, in the first frame of the ease onto it or after, from either side (re-review 2)", async () => {
    /** The hydrogens lit in `picture`, by index, read back from where they are drawn. */
    const litIn = (picture: ReturnType<T["drawing"]["last"]>, n: number) => (picture!.edit?.rings ?? []).filter(ring => !ring.held)
      .map(ring => Number(picture!.atoms.find(each => each.x === ring.x && each.y === ring.y)!.id) - n).sort((a, b) => a - b);
    const pairs: Record<string, number[]> = {};
    for (const side of [{ x: 1, y: 0 }, { x: -1, y: 0 }]) {
      for (const when of ["first frame", "after the ease"] as const) {
        const t = await setup({ molecule: chain(5) });
        stub.closeRing = standInClose;
        const model = (t.live as unknown as { model: { settings: Record<string, unknown> } }).model;
        model.settings = { ...model.settings, hydrogens: "all" };
        t.time.frame();
        const n = t.w.molecule().atoms.length;
        const [held, target] = [atom(t, 0), atom(t, 3)];
        expect(t.live.press(pointer(held.x, held.y))).toBe("held");
        // From below, then into the snap from the side: the ease onto it crosses from one side to the other.
        t.live.move(pointer(target.x, target.y + 40));
        t.time.frame();
        expect(t.drawing.last()!.edit?.bond).toBeUndefined();
        const at = { x: target.x + side.x * 10, y: target.y + side.y * 10 };
        t.live.move(pointer(at.x, at.y));
        t.time.frame();
        const first = litIn(t.drawing.last(), n);
        if (when === "after the ease") t.time.frame(200);
        const lit = litIn(t.drawing.last(), n);
        expect(lit).toHaveLength(2);
        expect(lit).toEqual(first);
        t.live.release(1, false, pointer(at.x, at.y));
        await until(t, () => stub.closeCalls.length === 1);
        const leaving = [...stub.closeCalls[0]!.hydrogens].sort((a, b) => a - b);
        expect(leaving).toEqual(lit);
        pairs[`${side.x} ${when}`] = leaving;
      }
      expect(pairs[`${side.x} first frame`]).toEqual(pairs[`${side.x} after the ease`]);
    }
    // Each side has its own pair: the ring closes cis from one side and trans from the other.
    expect(pairs["1 first frame"]).not.toEqual(pairs["-1 first frame"]);
  }, 60_000);

  describe("two equal groups the other way round from the drawing", () => {
    type End = { bond: string; end: string; roots: readonly [string, string]; other: string; next: string };
    /** A molecule "m" of carbons by id, its bonds named by their ends, those in `doubles` double. */
    const molecule = (points: Record<string, readonly [number, number]>, bonds: string[], doubles: string[]): MoleculeObject => {
      const [xs, ys] = [0, 1].map(k => Object.values(points).map(point => point[k]!));
      return {
        id: "m", x: Math.min(...xs!), y: Math.min(...ys!), width: Math.max(...xs!) - Math.min(...xs!), height: Math.max(...ys!) - Math.min(...ys!),
        rotation: 0, style: {}, type: "molecule", structureFormat: "molfile-v2000", structure: "",
        atoms: Object.entries(points).map(([id, [x, y]]) => ({ id, element: "C", x, y, formalCharge: 0 })),
        bonds: bonds.map(pair => ({ id: pair, fromAtomId: pair[0]!, toAtomId: pair[1]!, order: doubles.includes(pair) ? "double" as const : "single" as const })),
        superatoms: [], rGroups: []
      };
    };
    /** 2-Methylbut-2-ene, `CC(C)=CC`: two methyls, a and c, on b, which is double bonded to d. */
    const methylButene = () => molecule({ a: [104, 70], b: [130, 85], c: [104, 100], d: [156, 85], e: [182, 70] }, ["ab", "bc", "bd", "de"], ["bd"]);
    const BUTENE: End[] = [{ bond: "bd", end: "b", roots: ["a", "c"], other: "d", next: "e" }];
    /** 2,5-Dimethylhexa-2,4-diene, `CC(C)=CC=C(C)C`: such an end at b (a and c) and one at g (h and i). */
    const diene = () => molecule({ a: [104, 100], b: [130, 85], c: [130, 55], d: [156, 100], f: [182, 85], g: [208, 100], h: [234, 85], i: [208, 130] },
      ["ab", "bc", "bd", "df", "fg", "gh", "gi"], ["bd", "fg"]);
    const DIENE: End[] = [...BUTENE.map(end => ({ ...end, next: "f" })), { bond: "fg", end: "g", roots: ["h", "i"], other: "f", next: "d" }];

    /**
     * The model with each end's two groups the other way round from the drawing (or not), every hydrogen drawn, and a
     * stereo reading as RDKit's would be: an end whose two groups differ states its double bond's side, the drawing's.
     */
    async function reversed(make: () => MoleculeObject, ends: End[], options: { reverse?: boolean; others?: DocumentObject[] } = {}) {
      const swapped = new Map(options.reverse === false ? [] : ends.flatMap(({ roots: [p, q] }) => [[p, q], [q, p]] as const));
      const t = await setup({
        molecule: make(), ...(options.others ? { others: options.others } : {}),
        firstShape: asked => {
          const atoms = asked.molecule.atoms;
          return coneFirstShape({ molecule: { ...asked.molecule, atoms: atoms.map(each => {
            const from = atoms.find(other => other.id === (swapped.get(each.id) ?? each.id))!;
            return { ...each, x: from.x, y: from.y };
          }) } });
        }
      });
      t.tools.checkStereo = async drawing => {
        const ids = drawing.atoms.map(each => each.id);
        const degree = (id: string) => drawing.bonds.filter(bond => bond.fromAtomId === id || bond.toAtomId === id).length;
        const flat = drawing.atoms.flatMap(each => [each.x, -each.y, 0]);
        const sided = ends.flatMap(({ bond, end, roots: [p, q], other, next }) => degree(p) === degree(q) ? [] : [{
          bond, ligands: [degree(p) > degree(q) ? p : q, end, other, next].map(id => ids.indexOf(id)), name: `C${ids.indexOf(end) + 1}=C${ids.indexOf(other) + 1}`
        }]);
        const stated = new Set(sided.map(each => each.bond));
        return {
          centers: new Set(), doubles: stated, possibleDoubles: () => stated,
          check: drawn => {
            const wrong = sided.find(each => sameSide(drawn, each.ligands) !== sameSide(flat, each.ligands));
            return wrong && `the ${wrong.name} double bond would change its E/Z geometry`;
          }
        };
      };
      t.live.setSetting("hydrogens", "all");
      t.time.frame();
      t.w.sync();
      t.time.frame();
      const results: Awaited<ReturnType<typeof GrowCarbon>>[] = [];
      stub.growCarbon = async (input, actual) => {
        const result = await actual(input);
        results.push(result);
        return result;
      };
      const rest = t.host.atRest()!.shape;
      const own = (atom: number) => rest.hydrogenParents.flatMap((parent, h) => parent === atom ? [h] : []);
      return { t, rest, own, results };
    }
    const bondedTo = (drawing: MoleculeObject, id: string) => drawing.bonds.flatMap(bond =>
      bond.fromAtomId === id ? [bond.toAtomId] : bond.toAtomId === id ? [bond.fromAtomId] : []);
    const screen = (t: T, count: number) => Array.from({ length: count }, (_, i) => atom(t, i));
    /** The picture of a drawing: each line between two places, with its order. */
    const lines = (drawing: MoleculeObject) => drawing.bonds.map(bond => {
      const [p, q] = [bond.fromAtomId, bond.toAtomId].map(id => drawing.atoms.find(each => each.id === id)!).map(each => `${each.x},${each.y}`);
      return `${[p, q].sort().join(" ")} ${bond.order}`;
    }).sort();
    /** The drawing `before` with the atoms of each pair in `pairs` in each other's flat place. */
    const traded = (before: MoleculeObject, pairs: [string, string][]) => {
      const other = new Map(pairs.flatMap(([p, q]) => [[p, q], [q, p]]));
      return before.atoms.map(each => {
        const from = before.atoms.find(candidate => candidate.id === (other.get(each.id) ?? each.id))!;
        return [each.id, from.x, from.y];
      });
    };

    it("grows the atom clicked, the drawing showing the model's side; only the new bond appears, and the model does not move", async () => {
      const { t, rest, own, results } = await reversed(methylButene, BUTENE);
      const before = JSON.stringify(t.w.doc);
      const drawing = t.w.molecule();
      const shown = screen(t, 5);
      const h = own(0)[1]!;
      // The engine never takes a shape: the start is kept, and the model at rest is the picture until it lands.
      t.tools.transport = () => fakeEngineTransport({ startThrows: true }).transport;
      click(t, 5 + h);
      await until(t, () => adds(t) === 1);
      const result = results[0]!;
      if (result.status !== "grown") throw new Error(result.reason);
      expect(result.from?.atoms.map(each => [each.id, each.x, each.y])).toEqual(traded(drawing, [["a", "c"]]));
      const grown = t.w.molecule();
      expect(bondedTo(grown, grown.atoms[5]!.id)).toEqual(["a"]);
      // The model's numbering is its own: every old atom where it was, the new carbon where the clicked hydrogen stood.
      expect(Array.from(result.shape.drawn.slice(0, 15))).toEqual(Array.from(rest.drawn));
      const toward = [0, 1, 2].map(k => rest.hydrogens[3 * h + k]! - rest.drawn[k]!);
      const length = Math.hypot(...toward);
      [0, 1, 2].forEach(k => expect(result.shape.drawn[15 + k]!).toBeCloseTo(rest.drawn[k]! + toward[k]! * 1.5 / length, 9));
      // On the page a and c traded places, and the picture is the old one with one bond more.
      expect(grown.atoms.slice(0, 5).map(each => [each.id, each.x, each.y])).toEqual(traded(drawing, [["a", "c"]]));
      expect(lines({ ...grown, bonds: grown.bonds.slice(0, 4) })).toEqual(lines(drawing));
      t.w.sync();
      await idle(t, 5);
      // Within half a pixel, as after any growth (the model's middle and depth move with the new atom).
      screen(t, 5).forEach((now, i) => expect(Math.hypot(now.x - shown[i]!.x, now.y - shown[i]!.y)).toBeLessThan(0.5));
      const stored = JSON.stringify(t.w.doc);
      t.w.undo();
      expect(JSON.stringify(t.w.doc)).toBe(before);
      t.w.redo();
      expect(JSON.stringify(t.w.doc)).toBe(stored);
    }, 60_000);

    it("draws the first picture of the growth with every old atom in its place, and a click on it takes the atom it was made on", async () => {
      const { t, own } = await reversed(methylButene, BUTENE);
      const shown = screen(t, 5);
      let open!: () => void;
      const gate = new Promise<void>(resolve => { open = resolve; });
      let settling = false;
      const make = t.tools.transport!;
      t.tools.transport = () => {
        const inner = make();
        let sends = 0;
        return { ...inner, send: async (handle, lines) => {
          // The first send opens the session; the next ones settle.
          if (++sends > 1) {
            settling = true;
            await gate;
          }
          return inner.send(handle, lines);
        } };
      };
      click(t, 5 + own(2)[0]!);
      await until(t, () => settling);
      // A click on a, the moment the picture is set and before it is painted.
      click(t, 0);
      t.time.frame();
      const first = screen(t, 5);
      first.forEach((now, i) => {
        // The model at rest is drawn from its record, rounded to 4 decimals; the picture from the shape itself.
        expect(now.x).toBeCloseTo(shown[i]!.x, 2);
        expect(now.y).toBeCloseTo(shown[i]!.y, 2);
      });
      open();
      await until(t, () => adds(t) === 1);
      expect(bondedTo(t.w.molecule(), t.w.molecule().atoms[5]!.id)).toEqual(["c"]);
      t.w.sync();
      await until(t, () => adds(t) === 2);
      expect(stub.growCalls[1]!.atomId).toBe("a");
    }, 60_000);

    it("grows a click queued and a press held around it on the very places they were made on", async () => {
      for (const kind of ["queued", "held"] as const) {
        const { t, rest, own, results } = await reversed(methylButene, BUTENE);
        const gate = gateHydrogens(t);
        click(t, 5 + own(0)[0]!);
        await settle();
        // Made on a hydrogen of c, the other methyl, before the drawing traded a and c.
        const later = own(2)[1]!;
        const there = atom(t, 5 + later);
        if (kind === "queued") click(t, 5 + later);
        else {
          t.live.hoverAt(pointer(there.x, there.y));
          expect(t.live.press(pointer(there.x, there.y))).toBe("held");
        }
        gate.open();
        await until(t, () => adds(t) === 1);
        if (kind === "held") t.live.release(1, false, pointer(there.x, there.y));
        t.w.sync();
        await until(t, () => adds(t) === 2);
        const first = results[0]!;
        if (first.status !== "grown") throw new Error(first.reason);
        expect(first.from).toBeDefined();
        const second = stub.growCalls[1]!;
        expect(second.atomId).toBe("c");
        expect(second.shape.hydrogenParents[second.place!]).toBe(2);
        // The very place: in the shape the first growth started from, that hydrogen stood where the click was made.
        expect(Array.from(first.shape.hydrogens.slice(3 * second.place!, 3 * second.place! + 3)))
          .toEqual(Array.from(rest.hydrogens.slice(3 * later, 3 * later + 3)));
      }
    }, 60_000);

    it("drags the atom pressed: the other group's, held around the growth or pressed after it", async () => {
      for (const kind of ["held", "after"] as const) {
        const { t, own } = await reversed(methylButene, BUTENE);
        stub.moveAtom = goesBack;
        const gate = gateHydrogens(t);
        click(t, 5 + own(0)[0]!);
        await settle();
        const there = atom(t, 2);
        if (kind === "held") expect(t.live.press(pointer(there.x, there.y))).toBe("held");
        gate.open();
        await until(t, () => adds(t) === 1);
        t.w.sync();
        await idle(t, 5);
        if (kind === "after") {
          const now = atom(t, 2);
          expect(t.live.press(pointer(now.x, now.y))).toBe("held");
        }
        t.live.move(pointer(there.x - 40, there.y));
        t.time.frame();
        t.live.release(1, false, pointer(there.x - 40, there.y));
        await until(t, () => stub.moveCalls.length === 1);
        expect(stub.moveCalls[0]!.atomId, kind).toBe("c");
      }
    }, 60_000);

    it("grows two such clicks in a row, one at each end, each on the atom clicked", async () => {
      const { t, own, results } = await reversed(diene, DIENE);
      const drawing = t.w.molecule();
      click(t, 9 + own(0)[0]!);
      await until(t, () => adds(t) === 1);
      t.w.sync();
      await idle(t, 5);
      const next = t.host.atRest()!.shape;
      click(t, 9 + next.hydrogenParents.findIndex(parent => parent === 6));
      await until(t, () => adds(t) === 2);
      expect(results.map(result => result.status === "grown" && result.from !== undefined)).toEqual([true, true]);
      const grown = t.w.molecule();
      expect([8, 9].map(i => bondedTo(grown, grown.atoms[i]!.id))).toEqual([["a"], ["h"]]);
      expect(grown.atoms.slice(0, 8).map(each => [each.id, each.x, each.y])).toEqual(traded(drawing, [["a", "c"], ["h", "i"]]));
      expect(lines({ ...grown, bonds: grown.bonds.slice(0, 7) })).toEqual(lines(drawing));
    }, 60_000);

    it("grows an ordinary click as before, and does not exchange where a mark is on one of the two", async () => {
      const plain = await reversed(methylButene, BUTENE, { reverse: false });
      click(plain.t, 5 + plain.own(0)[0]!);
      await until(plain.t, () => adds(plain.t) === 1);
      expect(plain.results[0]).toMatchObject({ status: "grown" });
      expect(plain.results[0]).not.toHaveProperty("from");
      expect(bondedTo(plain.t.w.molecule(), plain.t.w.molecule().atoms[5]!.id)).toEqual(["a"]);

      const mark: ElectronMarkObject = {
        id: "lp", type: "electron-mark", markKind: "lone-pair", anchor: { kind: "atom", objectId: "m", atomId: "c" },
        atomAssociation: "explicit", x: 92, y: 104, width: 12, height: 12, rotation: 0, style: {}
      };
      const { t, own } = await reversed(methylButene, BUTENE, { others: [mark] });
      click(t, 5 + own(0)[0]!);
      await until(t, () => t.statuses.some(status => status.startsWith("Can't add a carbon")));
      expect(t.statuses.at(-1)).toBe("Can't add a carbon: the drawing would show a double bond the other way round from the 3D model.");
      expect(adds(t)).toBe(0);
    }, 60_000);
  });

  describe("going away while an edit is under way", () => {
    const nothingLeft = async (t: T) => {
      await idle(t, 60);
      expect(t.time.waiting()).toBe(0);
      expect(t.fakes.every(fake => fake.stopped)).toBe(true);
    };

    it("with a job running: another tool, or the model closed (tab, panel, unmount)", async () => {
      for (const end of ["tool", "dispose"] as const) {
        const t = await setup();
        const gate = gateHydrogens(t);
        click(t, 0);
        await settle();
        if (end === "tool") t.live.setEditor(undefined);
        else t.live.dispose();
        expect(gate.signals[0]!.aborted).toBe(true);
        gate.open();
        await nothingLeft(t);
        expect(adds(t)).toBe(0);
        if (end === "dispose") expect(t.sessions.every(session => session.closed)).toBe(true);
      }
    }, 60_000);

    it("with a landing waiting for its record, and with a settle under way", async () => {
      for (const end of ["tool", "dispose"] as const) {
        const t = await setup();
        click(t, 0);
        await until(t, () => adds(t) === 1);
        if (end === "tool") t.live.setEditor(undefined);
        else t.live.dispose();
        t.w.sync();
        await nothingLeft(t);
        if (end === "dispose") expect(t.sessions.every(session => session.closed)).toBe(true);
      }
      const t = await setup();
      await landForeign(t);
      await settle();
      t.time.frame();
      expect(t.sessions.at(-1)!.calls).toContain("optimize");
      t.live.dispose();
      await nothingLeft(t);
      expect(t.sessions.every(session => session.closed)).toBe(true);
    }, 60_000);
  });
});

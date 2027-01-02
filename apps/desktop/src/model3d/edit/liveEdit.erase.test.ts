// Delete, Backspace and the Eraser on a live 3D model (the 3D editing try-out), on a real live model with its fake engine
// session, the real erase and element functions on the fake engine, a clock and frames run by hand, and a small window
// whose document a commit or Undo changes at once. What lights up is what goes, one thing per click or key, one Undo
// step each, the marks of the erased atoms with them, and no press ever takes the whole object but its last atom.
import {
  createEmptyDocument, readModel3d, withModel3d, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject,
  type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { applyNativeAtomLabelClearTarget, type NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { atomElementCommandId } from "../../commands";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dEditHost, type LiveModel3dPointer } from "../liveModel";
import { fakeOpenPull, manualTime, recordingSurface, settle, type FakeSession } from "../liveModelTestKit";
import { model3dDrawingView } from "../view";
import { coneShape, fakeTools } from "./editTestKit";
import { ALREADY_ERASING, erasedWords, HYDROGENS_FOLLOW, letterGone, STILL_MOVING_ERASE, toCarbonWords } from "./editWords";
import { editToolFor, LiveEdit3d, type EditToolKind } from "./liveEdit";

const UNITS = 20;
const DELETE = "edit.forwardDeleteHoveredNativeTarget";
const BACKSPACE = "edit.deleteHoveredNativeTarget";

/** A zigzag chain of `elements` (ids a, b, c, ...), 26 page units apart. */
function chain(elements: string[] | number, x = 100, id = "m"): MoleculeObject {
  const list = typeof elements === "number" ? Array<string>(elements).fill("C") : elements;
  const ids = "abcdefgh".slice(0, list.length).split("");
  return {
    id, x, y: 85, width: 26 * Math.max(0, list.length - 1), height: 15, rotation: 0, style: {}, type: "molecule",
    structureFormat: "molfile-v2000", structure: "",
    atoms: ids.map((atomId, i) => ({ id: atomId, element: list[i]!, x: x + 26 * i, y: i % 2 ? 85 : 100, formalCharge: 0 })),
    bonds: ids.slice(1).map((atomId, i) => ({ id: `${ids[i]}${atomId}`, fromAtomId: ids[i]!, toAtomId: atomId, order: "single" as const })),
    superatoms: [], rGroups: []
  };
}

/** Benzene drawn as a Kekulé hexagon (ids a to f), 26 page units a bond. */
function benzene(): MoleculeObject {
  const ids = "abcdef".split("");
  const atoms = ids.map((atomId, i) => ({
    id: atomId, element: "C", x: 150 + 26 * Math.cos(Math.PI / 6 + i * Math.PI / 3), y: 120 + 26 * Math.sin(Math.PI / 6 + i * Math.PI / 3), formalCharge: 0
  }));
  return {
    id: "m", x: 124, y: 94, width: 52, height: 52, rotation: 0, style: {}, type: "molecule", structureFormat: "molfile-v2000", structure: "",
    atoms, bonds: ids.map((atomId, i) => ({ id: `${atomId}${ids[(i + 1) % 6]}`, fromAtomId: atomId, toAtomId: ids[(i + 1) % 6]!, order: i % 2 ? "single" as const : "double" as const })),
    superatoms: [], rGroups: []
  };
}

/** The drawing flat in the screen plane at 1.5 Å bonds, turned a little, with hydrogens in a cone at each atom. */
async function coneFirstShape(asked: { molecule: MoleculeObject }) {
  const coords = Float64Array.from(asked.molecule.atoms.flatMap(atom => [atom.x / UNITS, -atom.y / UNITS, 0]));
  const cone = await coneShape(asked.molecule, [...coords]);
  // A typed element label means exactly what it says, so the drawing gives it no hydrogens, and neither does the model.
  const kept = [...cone.hydrogenParents].flatMap((parent, h) => asked.molecule.atoms[parent]?.labelLiteral ? [] : [h]);
  return {
    status: "ready" as const,
    shape: {
      source: "embedded" as const, coords,
      givenHydrogens: { coords: Float64Array.from(kept.flatMap(h => [0, 1, 2].map(axis => cone.hydrogens[3 * h + axis]!))), parents: kept.map(h => cone.hydrogenParents[h]!) },
      view: model3dDrawingView({ rotation: quatFromAxisAngle([1, 0.2, 0], 0.3), unitsPerAngstrom: UNITS, offset: { x: 0, y: 0 } })
    }
  };
}

function replaced(document: ChemDraftDocument, object: DocumentObject): ChemDraftDocument {
  return { ...document, pages: document.pages.map(page => ({ ...page, objects: page.objects.map(each => each.id === object.id ? object : each) })) };
}

/** The window as the editor sees it: its document changes at once on a commit or Undo; the page draws later (`sync`). */
class FakeWindow {
  past: ChemDraftDocument[] = [];
  future: ChemDraftDocument[] = [];
  labels: string[] = [];
  live!: LiveModel3d;
  constructor(public doc: ChemDraftDocument) {}
  molecule(): MoleculeObject | undefined {
    return this.doc.pages[0]!.objects.find(object => object.id === "m") as MoleculeObject | undefined;
  }
  store(record: Model3dRecordV1, label: string) {
    this.write(replaced(this.doc, withModel3d(this.molecule()!, record)), label);
  }
  commit(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string, _edited: unknown, check: (final: ChemDraftDocument) => void): boolean {
    const next = update(this.doc);
    if (next === this.doc) return false;
    check(next);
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
  sync() {
    this.live.documentChanged();
    const molecule = this.molecule();
    if (molecule) this.live.update(molecule);
  }
}

/** `atoms` at their places (ids as given), joined by `bonds` ([from, to, order]); the atoms' own fields beside. */
function drawn(atoms: [id: string, element: string, x: number, y: number, extra?: Partial<MoleculeObject["atoms"][number]>][],
  bonds: [from: string, to: string, order?: "single" | "double"][]): MoleculeObject {
  return {
    id: "m", x: 90, y: 70, width: 80, height: 60, rotation: 0, style: {}, type: "molecule", structureFormat: "molfile-v2000", structure: "",
    atoms: atoms.map(([id, element, x, y, extra]) => ({ id, element, x, y, formalCharge: 0, ...extra })),
    bonds: bonds.map(([from, to, order]) => ({ id: `${from}${to}`, fromAtomId: from, toAtomId: to, order: order ?? "single" as const })),
    superatoms: [], rGroups: []
  };
}

/** Dimethyl sulfone, the sulfur second: a sulfur with four bonds, which can't become a carbon. */
const sulfone = () => drawn([["a", "C", 104, 85], ["b", "S", 130, 100], ["c", "C", 156, 85], ["d", "O", 104, 115], ["e", "O", 156, 115]],
  [["a", "b"], ["b", "c"], ["b", "d", "double"], ["b", "e", "double"]]);
/** Tetramethylammonium, the nitrogen second: a charged nitrogen with four bonds. */
const ammonium = () => drawn([["a", "C", 104, 85], ["b", "N", 130, 100, { formalCharge: 1 }], ["c", "C", 156, 85], ["d", "C", 104, 115], ["e", "C", 156, 115]],
  [["a", "b"], ["b", "c"], ["b", "d"], ["b", "e"]]);
/** A chain of three whose atom `c` is `extra`: an oxygen with an isotope, a carbon with a letter, and so on. */
const withC = (extra: Partial<MoleculeObject["atoms"][number]>, element = "C") => {
  const base = chain(3);
  return { ...base, atoms: base.atoms.map(each => each.id === "c" ? { ...each, element, ...extra } : each) };
};

async function setup(options: { molecule?: MoleculeObject; others?: DocumentObject[]; tool?: EditToolKind; unsettled?: boolean } = {}) {
  const molecule = options.molecule ?? chain(3);
  const empty = createEmptyDocument({ title: "Erase in 3D", now: "2026-12-31T08:00:00.000Z", pageId: "p" });
  const page = { ...empty.pages[0]!, objects: [molecule, ...options.others ?? []] };
  const w = new FakeWindow({ ...empty, pages: [page], selection: { pageId: "p", objectIds: ["m"] } });
  const time = manualTime();
  const drawing = recordingSurface();
  const sessions: FakeSession[] = [];
  const statuses: string[] = [];
  const live = new LiveModel3d({
    molecule, owner: { record: (record, label) => w.store(record, label), status: message => { statuses.push(message); }, clicked: () => {}, statusSerial: () => statuses.length },
    surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule, reducedMotion: () => false, pxPerUnit: () => 1,
    firstShape: coneFirstShape, openPull: fakeOpenPull(sessions), stereoCheck: async () => () => undefined
  });
  w.live = live;
  live.setShow("3d");
  await settle();
  time.frame(0);
  time.frame(LIVE_OPEN_MS + 10);
  // A model still in its first settling is left so: its phase is "settling", and nothing is stored yet.
  if (!options.unsettled) {
    sessions.at(-1)?.converge();
    time.frame();
    w.sync();
    time.frame();
    expect(readModel3d(w.molecule()!).status).toBe("current");
  }
  const { tools } = fakeTools();
  let given!: LiveModel3dEditHost;
  let editor!: LiveEdit3d;
  const make = (host: LiveModel3dEditHost) => {
    given = host;
    editor = new LiveEdit3d(host, { tool: options.tool ?? "bond", tools, document: () => w.doc, commit: (...args) => w.commit(...args) });
    return editor;
  };
  live.setEditor(make);
  time.frame();
  return { w, live, time, drawing, statuses, sessions, host: given, editor, make };
}
type T = Awaited<ReturnType<typeof setup>>;

const pointer = (x: number, y: number): LiveModel3dPointer => ({ pointerId: 1, x, y, pointerType: "mouse", button: 0 });

/** Where the last picture drew record atom `index` (the drawn atoms come first, in the drawing's order). */
function at(t: T, index: number) {
  const found = t.drawing.last()!.atoms.find(candidate => candidate.id === String(index));
  if (!found) throw new Error(`atom ${index} is not drawn`);
  return { x: found.x, y: found.y };
}
/** The middle of the drawn bond between record atoms `i` and `j`. */
const middle = (t: T, i: number, j: number) => ({ x: (at(t, i).x + at(t, j).x) / 2, y: (at(t, i).y + at(t, j).y) / 2 });

function hover(t: T, where: { x: number; y: number }) {
  t.live.hoverAt(pointer(where.x, where.y));
  t.time.frame();
}

function key(t: T, where: { x: number; y: number } | undefined, command = DELETE, repeat = false) {
  if (where) hover(t, where);
  t.live.editCommand(command, repeat);
}

function click(t: T, where: { x: number; y: number }) {
  hover(t, where);
  expect(t.live.press(pointer(where.x, where.y))).toBe("held");
  t.live.release(1, false, pointer(where.x + 1, where.y + 1));
}

/** Lets promises run and frames draw until `done`, then lets the window draw the document. */
async function until(t: T, done: () => boolean, rounds = 300) {
  for (let round = 0; round < rounds && !done(); round += 1) {
    await settle();
    t.time.frame();
    // The page draws what was stored, as the window does after each commit.
    if (round % 3 === 2) t.w.sync();
  }
  expect(done(), `status: ${t.statuses.at(-1)}`).toBe(true);
  t.w.sync();
  for (let round = 0; round < 5; round += 1) {
    await settle();
    t.time.frame(50);
  }
}

/** Rounds enough for an edit to finish if it were going to. */
async function idle(t: T, rounds = 40) {
  for (let round = 0; round < rounds; round += 1) {
    await settle();
    t.time.frame(50);
  }
  t.w.sync();
  t.time.frame();
}

const atomIds = (t: T) => t.w.molecule()?.atoms.map(atom => atom.id) ?? [];
const bondIds = (t: T) => t.w.molecule()?.bonds.map(bond => bond.id) ?? [];
const sound = (t: T) => {
  const read = readModel3d(t.w.molecule()!);
  expect(read.status).toBe("current");
  if (read.status !== "current") return;
  // Every drawn atom of the drawing is in the record, and each hydrogen hangs on one of them.
  expect(read.model.atoms.filter(atom => atom.id !== undefined).map(atom => atom.id)).toEqual(atomIds(t));
  for (const atom of read.model.atoms) if (atom.parent !== undefined) expect(read.model.atoms[atom.parent]!.id).toBeDefined();
};

describe("the eraser's tool", () => {
  it("is the editor's tool for the Eraser", () => {
    expect(editToolFor("tool.eraser")).toBe("erase");
    expect(editToolFor("tool.select")).toBe("keys");
  });
});

describe("Delete and Backspace on the model", () => {
  it.each(["bond", "keys"] as const)("erases one atom of a benzene ring as one Undo step, then a second and a third (%s)", async tool => {
    const t = await setup({ molecule: benzene(), tool });
    const before = JSON.stringify(t.w.doc);
    key(t, at(t, 0));
    await until(t, () => atomIds(t).length === 5);
    expect(atomIds(t)).toEqual(["b", "c", "d", "e", "f"]);
    expect(t.w.labels.at(-1)).toBe("Erase");
    expect(t.statuses.at(-1)).toContain("Erased C1. Hydrogens fill the gap.");
    sound(t);
    const after = JSON.stringify(t.w.doc);
    t.w.undo();
    t.w.sync();
    expect(JSON.stringify(t.w.doc)).toBe(before);
    t.w.redo();
    t.w.sync();
    expect(JSON.stringify(t.w.doc)).toBe(after);
    await idle(t);
    key(t, at(t, 0), BACKSPACE);
    await until(t, () => atomIds(t).length === 4);
    sound(t);
    key(t, at(t, 1));
    await until(t, () => atomIds(t).length === 3);
    sound(t);
    expect(t.w.labels.filter(label => label === "Erase" || label === "Cut in two")).toHaveLength(3);
  }, 60_000);

  it("cuts a chain in two at a middle carbon, and both parts stay in one model", async () => {
    const t = await setup({ molecule: chain(5) });
    key(t, at(t, 2));
    await until(t, () => atomIds(t).length === 4);
    expect(t.w.labels.at(-1)).toBe("Cut in two");
    expect(t.statuses.at(-1)).toContain("Cut in two. Both parts stay in one model.");
    expect(bondIds(t)).toEqual(["ab", "de"]);
    sound(t);
  }, 60_000);

  it("erases an end carbon, and nothing else", async () => {
    const t = await setup({ molecule: chain(3) });
    key(t, at(t, 2));
    await until(t, () => atomIds(t).length === 2);
    expect(atomIds(t)).toEqual(["a", "b"]);
    expect(t.w.labels.at(-1)).toBe("Erase");
  }, 60_000);

  it("makes an oxygen a carbon first, then erases it with the next press", async () => {
    const t = await setup({ molecule: chain(["C", "C", "O"]) });
    key(t, at(t, 2));
    await until(t, () => t.w.molecule()!.atoms[2]!.element === "C");
    expect(atomIds(t)).toHaveLength(3);
    expect(t.w.labels.at(-1)).toBe("Change element");
    expect(t.statuses.at(-1)).toBe(toCarbonWords("O3"));
    key(t, undefined);
    await until(t, () => atomIds(t).length === 2);
    expect(t.w.labels.at(-1)).toBe("Erase");
  }, 60_000);

  /** The molecule as the flat drawing's first Delete on the atom leaves it (`applyNativeAtomLabelClearTarget`). */
  const flatFirstDelete = (t: T, atomId: string) => {
    const target = { kind: "atom", atomId, distanceToPointer: 0, objectId: "m" } as unknown as NativeMoleculeDeleteTarget;
    const done = applyNativeAtomLabelClearTarget(t.w.doc, target);
    expect(done).not.toBe(t.w.doc);
    return done.pages[0]!.objects.find(object => object.id === "m") as MoleculeObject;
  };
  const atomOf = (molecule: MoleculeObject | undefined, id: string) => molecule?.atoms.find(each => each.id === id);

  it("clears the label of an oxygen as the flat drawing's first Delete does: a plain carbon, its letter not showing", async () => {
    const t = await setup({ molecule: chain(["C", "C", "O"]) });
    const flat = atomOf(flatFirstDelete(t, "c"), "c");
    key(t, at(t, 2));
    await until(t, () => t.w.molecule()!.atoms[2]!.element === "C");
    expect(atomOf(t.w.molecule(), "c")).toEqual(flat);
    expect(atomOf(t.w.molecule(), "c")!.labelVisible).toBeUndefined();
    sound(t);
    // The next press erases it.
    await idle(t);
    key(t, undefined);
    await until(t, () => atomIds(t).length === 2);
  }, 60_000);

  it("clears the letter of a carbon drawn with it first, in the same cases as the flat drawing, and the next press erases it", async () => {
    const lettered = chain(3);
    const t = await setup({ molecule: { ...lettered, atoms: lettered.atoms.map(each => each.id === "c" ? { ...each, labelVisible: true } : each) } });
    const flat = flatFirstDelete(t, "c");
    const before = JSON.stringify(t.w.molecule()!.atoms.slice(0, 2));
    key(t, at(t, 2));
    await until(t, () => atomOf(t.w.molecule(), "c")!.labelVisible === undefined);
    expect(atomIds(t)).toEqual(["a", "b", "c"]);
    expect(atomOf(t.w.molecule(), "c")).toEqual(atomOf(flat, "c"));
    expect(JSON.stringify(t.w.molecule()!.atoms.slice(0, 2))).toBe(before);
    expect(t.w.labels.at(-1)).toBe("Clear atom label");
    expect(t.statuses.at(-1)).toBe(toCarbonWords("C3"));
    sound(t);
    // One Undo step: the letter is back.
    t.w.undo();
    t.w.sync();
    expect(atomOf(t.w.molecule(), "c")!.labelVisible).toBe(true);
    t.w.redo();
    t.w.sync();
    await idle(t);
    key(t, undefined);
    await until(t, () => atomIds(t).length === 2);
    expect(t.w.labels.at(-1)).toBe("Erase");
    // A lettered carbon with no bond is a lone atom: no skeleton to go back to, so the first press takes it, as the flat drawing does.
    const lone = await setup({ molecule: { ...chain(2), atoms: chain(2).atoms.map(each => ({ ...each, labelVisible: true })), bonds: [] } });
    key(lone, at(lone, 0));
    await until(lone, () => atomIds(lone).length === 1);
  }, 60_000);

  it.each([
    ["the sulfur of a sulfone", sulfone, 1],
    ["a nitrogen with four bonds and a charge", ammonium, 1],
    ["an oxygen with an isotope", () => withC({ isotope: 18 }, "O"), 2],
    // A typed "C" draws no hydrogens, a plain carbon three: the model could not follow, so the first Delete erases it.
    ["a carbon with a literal label and a hydrogen count the model could not follow", () => withC({ labelVisible: true, labelLiteral: true }), 2]
  ] as [string, () => MoleculeObject, number][])("takes %s at the first Delete, though it can't become a carbon, and Undo brings it back", async (_name, make, index) => {
    const t = await setup({ molecule: make() });
    const [before, id] = [JSON.stringify(t.w.doc), make().atoms[index]!.id];
    key(t, at(t, index));
    await until(t, () => !atomIds(t).includes(id));
    expect(t.w.labels.filter(label => label !== "Show in 3D")).toHaveLength(1);
    expect(t.w.labels.at(-1)).toMatch(/^(Erase|Cut in two)$/);
    expect(t.statuses.at(-1)).toMatch(/^Erased /);
    t.w.undo();
    t.w.sync();
    expect(JSON.stringify(t.w.doc)).toBe(before);
  }, 60_000);

  it("never turns a Delete meant to clear a letter into an erase: methanol, Delete on the carbon and at once on the oxygen", async () => {
    const t = await setup({ molecule: chain(["C", "O"]) });
    key(t, at(t, 0));
    key(t, at(t, 1));
    await idle(t);
    // The carbon went; the oxygen is alone by its turn, and is left as it was, with one sentence.
    expect(atomIds(t)).toEqual(["b"]);
    expect(t.w.molecule()!.atoms[0]!.element).toBe("O");
    expect(t.w.labels.filter(label => label !== "Show in 3D")).toEqual(["Erase"]);
    expect(t.statuses.at(-1)).toBe(letterGone("O1"));
  }, 60_000);

  it("clears the letter an oxygen typed on a carbon gave it when Delete comes at once, and the next Delete erases the carbon", async () => {
    const t = await setup({ molecule: chain(3) });
    key(t, at(t, 2), "atom.setHoveredElement.O");
    key(t, undefined);
    await until(t, () => t.w.labels.filter(label => label !== "Show in 3D").length === 2);
    expect(atomIds(t)).toEqual(["a", "b", "c"]);
    expect(t.w.molecule()!.atoms[2]!.element).toBe("C");
    expect(atomOf(t.w.molecule(), "c")!.labelVisible).toBeUndefined();
    expect(t.w.labels.filter(label => label !== "Show in 3D")).toEqual(["Change element", "Change element"]);
    expect(t.statuses.at(-1)).toBe(toCarbonWords("O3"));
    key(t, undefined);
    await until(t, () => atomIds(t).length === 2);
    expect(t.w.labels.at(-1)).toBe("Erase");
  }, 60_000);

  it.each([
    ["a carbon drawn with its letter and four bonds, its label's side and a dismissed warning", () => drawn([["a", "C", 130, 100,
      { labelVisible: true, labelBondSide: { side: "left", atomId: "b" }, warningSuppressed: true }], ["b", "C", 104, 85], ["c", "C", 156, 85],
      ["d", "C", 104, 115], ["e", "C", 156, 115]], [["a", "b"], ["a", "c"], ["a", "d"], ["a", "e"]]), 0],
    ["a carbon with a literal label and four bonds", () => drawn([["a", "C", 130, 100, { labelVisible: true, labelLiteral: true }], ["b", "C", 104, 85],
      ["c", "C", 156, 85], ["d", "C", 104, 115], ["e", "C", 156, 115]], [["a", "b"], ["a", "c"], ["a", "d"], ["a", "e"]]), 0],
    ["an oxygen with a literal label", () => withC({ labelLiteral: true }, "O"), 2],
    ["a lettered carbon-13", () => withC({ labelVisible: true, isotope: 13 }), 2]
  ] as [string, () => MoleculeObject, number][])("clears the letter of %s as the flat drawing's first Delete does, in one Undo step, and the next Delete erases it", async (_name, make, index) => {
    const t = await setup({ molecule: make() });
    const id = make().atoms[index]!.id;
    const flat = atomOf(flatFirstDelete(t, id), id);
    const before = JSON.stringify(t.w.doc);
    key(t, at(t, index));
    await until(t, () => t.w.labels.length > 1);
    expect(atomIds(t)).toEqual(make().atoms.map(each => each.id));
    expect(atomOf(t.w.molecule(), id)).toEqual(flat);
    expect(atomOf(t.w.molecule(), id)!.labelVisible).toBeUndefined();
    expect(t.statuses.at(-1)).toBe(toCarbonWords(`${make().atoms[index]!.element}${index + 1}`));
    sound(t);
    t.w.undo();
    t.w.sync();
    expect(JSON.stringify(t.w.doc)).toBe(before);
    t.w.redo();
    t.w.sync();
    await idle(t);
    key(t, undefined);
    await until(t, () => !atomIds(t).includes(id));
    expect(t.w.labels.at(-1)).toMatch(/^(Erase|Cut in two)$/);
  }, 60_000);

  it("erases a middle bond (cut in two) and an end bond with its end atom", async () => {
    const t = await setup({ molecule: chain(4) });
    key(t, middle(t, 1, 2));
    await until(t, () => bondIds(t).length === 2);
    expect(atomIds(t)).toHaveLength(4);
    expect(t.w.labels.at(-1)).toBe("Cut in two");
    expect(t.statuses.at(-1)).toContain("Erased the bond C2-C3.");
    await idle(t);
    const u = await setup({ molecule: chain(4) });
    key(u, middle(u, 2, 3));
    await until(u, () => bondIds(u).length === 2);
    expect(atomIds(u)).toEqual(["a", "b", "c"]);
    expect(u.statuses.at(-1)).toContain("Erased the bond C3-C4 and C4.");
  }, 60_000);

  it("erases nothing on a hydrogen, and says why", async () => {
    // A carbon's hydrogens are hidden in this look; the oxygen's shows.
    const t = await setup({ molecule: chain(["C", "C", "O"]) });
    const before = JSON.stringify(t.w.doc);
    const hydrogen = t.drawing.last()!.atoms.find(each => Number(each.id) >= 3)!;
    key(t, hydrogen);
    await idle(t);
    expect(JSON.stringify(t.w.doc)).toBe(before);
    expect(t.statuses.at(-1)).toBe(HYDROGENS_FOLLOW);
  }, 60_000);

  it("takes one thing for three presses without moving, and one for a held key", async () => {
    const t = await setup({ molecule: chain(4) });
    const where = at(t, 3);
    key(t, where);
    key(t, undefined);
    // The second press names what is being erased: it says so, and adds nothing.
    expect(t.statuses.at(-1)).toBe(ALREADY_ERASING);
    key(t, undefined);
    await until(t, () => atomIds(t).length === 3);
    await idle(t);
    key(t, undefined);
    key(t, undefined);
    await idle(t);
    expect(atomIds(t)).toHaveLength(3);
    expect(t.w.molecule()).toBeDefined();
    expect(t.w.labels.filter(label => label === "Erase")).toHaveLength(1);

    const u = await setup({ molecule: chain(4) });
    key(u, at(u, 3));
    for (let k = 0; k < 5; k += 1) key(u, undefined, DELETE, true);
    await until(u, () => atomIds(u).length === 3);
    await idle(u);
    expect(u.w.labels.filter(label => label === "Erase")).toHaveLength(1);
  }, 60_000);

  it("erases a new atom with Delete, again and again, though each new atom gets the id the last one had", async () => {
    const t = await setup({ molecule: chain(3), tool: "bond" });
    // Quickly: each Delete comes as soon as the atom it names is drawn, and the next atom is drawn as soon as that one is gone.
    for (let round = 1; round <= 3; round += 1) {
      click(t, at(t, 2));
      await until(t, () => atomIds(t).length === 4);
      key(t, at(t, 3));
      await until(t, () => atomIds(t).length === 3);
      expect(t.w.labels.filter(label => label === "Erase"), `round ${round}`).toHaveLength(round);
    }
    sound(t);
  }, 120_000);

  it("erases the last atom with its object, as one Undo step", async () => {
    const t = await setup({ molecule: chain(2) });
    key(t, at(t, 1));
    await until(t, () => atomIds(t).length === 1);
    await idle(t);
    const before = JSON.stringify(t.w.doc);
    key(t, at(t, 0));
    await until(t, () => t.w.molecule() === undefined);
    expect(t.w.labels.at(-1)).toBe("Erase");
    t.w.undo();
    expect(JSON.stringify(t.w.doc)).toBe(before);
  }, 60_000);

  it("takes the marks of an erased atom in the same step, and Undo brings them back", async () => {
    const lonePair: ElectronMarkObject = {
      id: "lp", type: "electron-mark", markKind: "lone-pair", anchor: { kind: "atom", objectId: "m", atomId: "c" },
      atomAssociation: "explicit", x: 150, y: 104, width: 12, height: 12, rotation: 0, style: {}
    };
    const t = await setup({ molecule: chain(3), others: [lonePair] });
    const before = JSON.stringify(t.w.doc);
    key(t, at(t, 2));
    await until(t, () => atomIds(t).length === 2);
    expect(t.w.doc.pages[0]!.objects.map(object => object.id)).toEqual(["m"]);
    const after = JSON.stringify(t.w.doc);
    t.w.undo();
    t.w.sync();
    expect(JSON.stringify(t.w.doc)).toBe(before);
    t.w.redo();
    expect(JSON.stringify(t.w.doc)).toBe(after);
  }, 60_000);
});

describe("the Eraser on the model", () => {
  it("lights what a click takes, in the eraser's color, and a click takes it", async () => {
    const t = await setup({ molecule: chain(["C", "C", "O"]), tool: "erase" });
    hover(t, at(t, 2));
    const marks = t.drawing.last()!.edit?.erase;
    // The oxygen and its one hydrogen, and its bond.
    expect(marks?.rings).toHaveLength(2);
    expect(marks?.bonds).toHaveLength(1);
    click(t, at(t, 2));
    // An oxygen goes at once, without the step to carbon.
    await until(t, () => atomIds(t).length === 2);
    expect(t.w.labels.filter(label => label !== "Show in 3D")).toEqual(["Erase"]);
  }, 60_000);

  it("erases nothing and moves nothing for a press that is dragged", async () => {
    const t = await setup({ molecule: chain(3), tool: "erase" });
    const before = JSON.stringify(t.w.doc);
    const from = at(t, 2);
    hover(t, from);
    expect(t.live.press(pointer(from.x, from.y))).toBe("held");
    t.live.move(pointer(from.x + 30, from.y + 10));
    t.time.frame();
    t.live.release(1, false, pointer(from.x + 30, from.y + 10));
    await idle(t);
    expect(JSON.stringify(t.w.doc)).toBe(before);
  }, 60_000);

  it("takes two things for two quick clicks only where the second was lit", async () => {
    const t = await setup({ molecule: chain(4), tool: "erase" });
    const where = at(t, 3);
    click(t, where);
    click(t, where);
    // A release that was no drag says so, and adds nothing.
    expect(t.statuses.at(-1)).toBe(ALREADY_ERASING);
    await until(t, () => atomIds(t).length === 3);
    await idle(t);
    expect(atomIds(t)).toHaveLength(3);
    expect(t.w.labels.filter(label => label === "Erase")).toHaveLength(1);
    // Click, erase, click elsewhere quickly: both go, each from the one before.
    const u = await setup({ molecule: chain(4), tool: "erase" });
    const [last, first] = [at(u, 3), at(u, 0)];
    click(u, last);
    click(u, first);
    await until(u, () => atomIds(u).length === 2);
    expect(atomIds(u)).toEqual(["b", "c"]);
    expect(u.w.labels.filter(label => label !== "Show in 3D")).toEqual(["Erase", "Erase"]);
  }, 60_000);
});

describe("an erase in line", () => {
  it("takes what was lit when it was pressed and nothing more: an atom its chain's erase left at the end stays", async () => {
    // Erase the first atom, and at once click the bond between the second and the third: that bond was lit alone, its atoms
    // were not ends when it was pressed, so the second atom does not go with it when the turn comes.
    for (const tool of ["erase", "keys"] as const) {
      const t = await setup({ molecule: chain(4), tool });
      const [first, bond] = [at(t, 0), middle(t, 1, 2)];
      if (tool === "erase") {
        click(t, first);
        click(t, bond);
      } else {
        key(t, first);
        key(t, bond);
      }
      await idle(t);
      expect(atomIds(t), tool).toEqual(expect.arrayContaining(["b", "c", "d"]));
      expect(atomIds(t), tool).not.toContain("a");
      expect(t.w.labels.filter(label => label === "Erase" || label === "Cut in two"), tool).toEqual(["Erase"]);
      expect(t.statuses.at(-1), tool).toContain("more than was lit");
    }
  }, 120_000);

  it("adds nothing for a bond the erase before it took, and says a word", async () => {
    const t = await setup({ molecule: chain(3), tool: "erase" });
    click(t, at(t, 2));
    click(t, middle(t, 1, 2));
    expect(t.statuses.at(-1)).toBe(ALREADY_ERASING);
    await idle(t);
    expect(atomIds(t)).toEqual(["a", "b"]);
    expect(bondIds(t)).toEqual(["ab"]);
    expect(t.w.labels.filter(label => label === "Erase")).toHaveLength(1);
  }, 60_000);

  it("takes what was lit when the Eraser was pressed, though it was held on a bond while the erase of its end atom landed", async () => {
    // C-C-C-C: the first carbon goes, the last is queued behind it. The bond b-c is pressed, nearer c, while both are still to
    // land: lit alone, since c has d beyond it. Let go after d went, it would now take c with it (a new end): that was not
    // lit, so nothing is taken.
    const t = await setup({ molecule: chain(4), tool: "erase" });
    const [m, c] = [middle(t, 1, 2), at(t, 2)];
    const near = { x: m.x + (c.x - m.x) * 0.15, y: m.y + (c.y - m.y) * 0.15 };
    const [first, last] = [at(t, 0), at(t, 3)];
    click(t, first);
    click(t, last);
    hover(t, near);
    expect(t.live.press(pointer(near.x, near.y))).toBe("held");
    await until(t, () => atomIds(t).length === 2);
    t.live.release(1, false, pointer(near.x + 1, near.y + 1));
    await idle(t);
    expect(atomIds(t)).toEqual(["b", "c"]);
    expect(bondIds(t)).toEqual(["bc"]);
    expect(t.w.labels.filter(label => label !== "Show in 3D")).toEqual(["Erase", "Erase"]);
    expect(t.statuses.at(-1)).toContain("more than was lit");
  }, 60_000);

  it("takes both carbons of ethane for two quick clicks, and both ends of a chain, each as one Undo step", async () => {
    const t = await setup({ molecule: chain(2), tool: "erase" });
    const before = JSON.stringify(t.w.doc);
    click(t, at(t, 0));
    click(t, at(t, 1));
    await until(t, () => t.w.molecule() === undefined);
    expect(t.w.labels.filter(label => label !== "Show in 3D")).toEqual(["Erase", "Erase"]);
    t.w.undo();
    t.w.undo();
    expect(JSON.stringify(t.w.doc)).toBe(before);
  }, 60_000);
});

describe("a press made while the model still moves", () => {
  /** An atom (record atom 0) pulled with the Select tool and let go; the released model settles, and is still doing so on return. */
  function pulled(t: T): FakeSession {
    const where = at(t, 0);
    t.live.setEditor(undefined);
    expect(t.live.press(pointer(where.x, where.y))).toBe("held");
    t.live.move(pointer(where.x + 15, where.y));
    const session = t.sessions.at(-1)!;
    expect(session.frame(0.15)).toBe(true);
    expect(t.live.release(1)).toBe(true);
    expect(session.state.phase).toBe("settling");
    t.live.setEditor(t.make);
    t.time.frame();
    return session;
  }

  /** Frames and promises, with the page drawing what was stored after each. */
  async function syncing(t: T, rounds = 60) {
    for (let round = 0; round < rounds; round += 1) {
      await settle();
      t.time.frame(50);
      t.w.sync();
    }
  }

  it("clears the letter of the one atom it named when the model is at rest for its turn (the smallest change there is)", async () => {
    const t = await setup({ molecule: chain(["C", "C", "O"]), tool: "keys" });
    const session = pulled(t);
    key(t, at(t, 2));
    expect(session.answer()).toBe(true);
    await syncing(t);
    await until(t, () => t.w.molecule()!.atoms[2]!.element === "C");
    expect(atomIds(t)).toHaveLength(3);
    expect(t.statuses.at(-1)).toBe(toCarbonWords("O3"));
    expect(t.statuses.some(words => words.includes("more than was lit"))).toBe(false);
  }, 60_000);

  it.each([["key", STILL_MOVING_ERASE(true)], ["click", STILL_MOVING_ERASE(false)]] as const)(
    "takes nothing, and says to press again, where it would erase (%s)", async (by, words) => {
      const t = await setup({ molecule: chain(4), tool: by === "key" ? "keys" : "erase" });
      const session = pulled(t);
      if (by === "key") key(t, at(t, 3));
      else click(t, at(t, 3));
      expect(session.answer()).toBe(true);
      await syncing(t);
      expect(atomIds(t)).toHaveLength(4);
      expect(t.w.labels.filter(label => label === "Erase")).toHaveLength(0);
      expect(t.statuses.at(-1)).toBe(words);
      // The press made again, with the model at rest, takes the atom.
      if (by === "key") key(t, at(t, 3));
      else click(t, at(t, 3));
      await until(t, () => atomIds(t).length === 3);
    }, 60_000);

  it("clears the letter of an atom that an element key just made, pressed at once", async () => {
    const t = await setup({ molecule: chain(3), tool: "keys" });
    key(t, at(t, 2), atomElementCommandId("O"));
    key(t, undefined);
    await idle(t);
    expect(t.statuses.some(words => words.includes("more than was lit"))).toBe(false);
    expect(atomIds(t)).toHaveLength(3);
  }, 60_000);
});

describe("Delete on a carbon drawn with its letter and a stated hydrogen count", () => {
  const literal = (extra: Partial<MoleculeObject["atoms"][number]> = {}) => ({ labelVisible: true as const, labelLiteral: true as const, hydrogenCount: 0, ...extra });

  it("erases a chain's end atom with the first press, as the flat drawing's clear would change its hydrogens", async () => {
    const t = await setup({ molecule: withC(literal()) });
    key(t, at(t, 2));
    await until(t, () => atomIds(t).length === 2);
    expect(t.w.labels.at(-1)).toBe("Erase");
  }, 60_000);

  it("clears the letter of a carbon with four bonds, whose hydrogens the clear leaves as they are, and erases it with the next press", async () => {
    const neopentane = drawn([["a", "C", 104, 85], ["b", "C", 130, 100, literal()], ["c", "C", 156, 85], ["d", "C", 104, 115], ["e", "C", 156, 115]],
      [["a", "b"], ["b", "c"], ["b", "d"], ["b", "e"]]);
    const t = await setup({ molecule: neopentane });
    key(t, at(t, 1));
    await until(t, () => t.w.molecule()!.atoms[1]!.labelLiteral === undefined);
    expect(atomIds(t)).toHaveLength(5);
    expect(t.w.labels.at(-1)).toBe("Clear atom label");
    expect(t.w.molecule()!.atoms[1]!.hydrogenCount).toBeUndefined();
    await idle(t);
    key(t, undefined);
    await until(t, () => atomIds(t).length === 4);
  }, 60_000);
});

describe("the Eraser's light", () => {
  it("lights what a click takes while the model still settles, as the press will take it", async () => {
    const t = await setup({ molecule: chain(4), tool: "erase" });
    // A record stored as from elsewhere, which settles on in the live model, as after an edit that was not at rest.
    const read = readModel3d(t.w.molecule()!);
    if (read.status !== "current") throw new Error("no record");
    const record = structuredClone(read.model) as Model3dRecordV1;
    record.coords3d[0] = Math.round((record.coords3d[0]! + 0.05) * 1e4) / 1e4;
    record.updatedAt = "2026-12-27T09:00:00.000Z";
    t.w.write(replaced(t.w.doc, withModel3d(t.w.molecule()!, record)), "Edit");
    t.host.land({ record, from: new Float64Array(0), settleOn: true });
    t.w.sync();
    await settle();
    t.time.frame();
    expect(t.host.atRest(), "the model settles on the screen").toBeUndefined();
    const before = JSON.stringify(t.w.doc);
    hover(t, at(t, 1));
    expect(t.drawing.last()!.edit?.erase?.rings.length, "lit while it settles").toBeGreaterThan(0);
    expect(t.drawing.last()!.edit?.erase?.bonds.length).toBeGreaterThan(0);
    // The press takes what was lit: the settle stops, and that atom goes.
    click(t, at(t, 1));
    await until(t, () => atomIds(t).length === 3);
    expect(atomIds(t)).toEqual(["a", "c", "d"]);
    expect(JSON.stringify(t.w.doc)).not.toBe(before);
  }, 60_000);

  it("lights what a click takes while a new model still makes its first settle, and the press takes exactly that", async () => {
    const t = await setup({ molecule: chain(4), tool: "erase", unsettled: true });
    expect(t.live.state().phase).toBe("settling");
    hover(t, at(t, 1));
    expect(t.drawing.last()!.edit?.erase?.rings.length, "lit while it first settles").toBeGreaterThan(0);
    expect(t.drawing.last()!.edit?.erase?.bonds).toHaveLength(2);
    click(t, at(t, 1));
    await until(t, () => atomIds(t).length === 3);
    expect(atomIds(t)).toEqual(["a", "c", "d"]);
    expect(t.w.labels.filter(label => label === "Cut in two")).toHaveLength(1);
  }, 60_000);

  it.each([
    ["a drawing turned on the page", { ...chain(3), rotation: 30 }, [], "turned drawing"],
    ["another object with the molecule's id", chain(3), [{ ...chain(2, 300), id: "m" }], "same id"]
  ] as [string, MoleculeObject, DocumentObject[], string][])("lights nothing where a press would be refused for the whole molecule: %s", async (_name, molecule, others, words) => {
    const t = await setup({ molecule, others, tool: "erase" });
    hover(t, at(t, 2));
    expect(t.drawing.last()!.edit?.erase?.rings ?? []).toHaveLength(0);
    expect(t.drawing.last()!.edit?.erase?.bonds ?? []).toHaveLength(0);
    const before = JSON.stringify(t.w.doc);
    click(t, at(t, 2));
    await idle(t);
    expect(JSON.stringify(t.w.doc)).toBe(before);
    expect(t.statuses.at(-1)).toContain(words);
  }, 60_000);
});

describe("the words of an erase", () => {
  const molecule = chain(["C", "C", "O"]);
  /** The drawing with atom `id` and its bonds taken out, as an erase leaves it. */
  const without = (from: MoleculeObject, id: string): MoleculeObject => ({
    ...from, atoms: from.atoms.filter(atom => atom.id !== id), bonds: from.bonds.filter(bond => bond.fromAtomId !== id && bond.toAtomId !== id)
  });
  it("names what went and what changed besides", () => {
    expect(erasedWords(molecule, { atomId: "c" }, false, { erased: { atoms: ["c"], marksGone: [] } }, without(molecule, "c"))).toBe("Erased O3. Hydrogens fill the gap.");
    expect(erasedWords(molecule, { bondId: "ab" }, true, { erased: { atoms: [], marksGone: [] } }, molecule))
      .toBe("Erased the bond C1-C2. Cut in two. Both parts stay in one model.");
    expect(erasedWords(molecule, { atomId: "b" }, true, { erased: { atoms: ["b"], marksGone: ["x"], opened: ["y"], unstated: ["a"] } }, without(molecule, "b")))
      .toBe("Erased C2. Hydrogens fill the gap. Cut in two. Both parts stay in one model. A wedge or hashed bond mark was removed. " +
        "A double bond is drawn without cis or trans now. The drawing no longer states the stereochemistry at C1; the model keeps its shape.");
  });

  it("says that hydrogens fill the gap only where an atom that stays has more of them after the erase", () => {
    // A zinc has no hydrogen to gain, and a stated hydrogen count stays what it says: nothing fills the gap.
    const complex: MoleculeObject = {
      ...chain(["Zn", "Cl", "Cl"]),
      atoms: chain(["Zn", "Cl", "Cl"]).atoms.map(atom => atom.element === "Zn" ? { ...atom, formalCharge: 0 } : atom)
    };
    const zinc = { ...complex, bonds: [{ id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" as const }, { id: "ac", fromAtomId: "a", toAtomId: "c", order: "single" as const }] };
    expect(erasedWords(zinc, { atomId: "b" }, false, { erased: { atoms: ["b"], marksGone: [] } }, without(zinc, "b"))).toBe("Erased Cl2.");
    // A carbon that stays with a hydrogen count stated: no more of them.
    const stated = { ...molecule, atoms: molecule.atoms.map(atom => atom.id === "b" ? { ...atom, hydrogenCount: 2 } : atom) };
    expect(erasedWords(stated, { atomId: "c" }, false, { erased: { atoms: ["c"], marksGone: [] } }, without(stated, "c"))).toBe("Erased O3.");
  });
});

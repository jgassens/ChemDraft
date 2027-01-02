// Element keys on a model without the real engine and RDKit: what each key does to each kind of atom, against what the
// flat drawing's own key does there; the declared change; the start shapes; and changeElement on the engine-api's fake engine.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { fakeEngineTransport } from "../../atomPull/atomPullTestKit";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { chargedLabelOnChargeMarkRefusal, commitNativeAtomLabelTarget, createPhase4Document, nativeHotkeyElements } from "../../documentWorkflow";
import { changeElement, elementPlan, type AtomChange, type ChangeElementInput } from "./changeElement";
import { declaredChange, type DeclaredChange } from "./declaredChange";
import type { DrawingStereo } from "./drawingStereo";
import { drawnElement } from "./editDrawing";
import type { EditShape, EditTools } from "./editEngine";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { at, dist, editGraph, norm, sub } from "./geometry";
import { growCarbon } from "./growCarbon";
import { ledgerChange, rowsEndedAt, sides } from "./ledger";
import { openPlaces } from "./setBondOrderShape";

type Atoms = Parameters<typeof drawn>[0];
type Bonds = Parameters<typeof drawn>[1];
/** The drawing, and a shape with the hydrogens it has, wherever they stand: a plan only counts them. */
function model(atoms: Atoms, bonds: Bonds, extra?: string, change = (molecule: MoleculeObject) => molecule): { molecule: MoleculeObject; shape: EditShape } {
  const molecule = change(drawn(atoms, bonds, extra));
  const hydrogenParents = drawnHydrogenCounts(molecule).flatMap((count, i) => Array<number>(count!).fill(i));
  return { molecule, shape: {
    drawn: Float64Array.from(atoms.flatMap(([, x, y]) => [x * 0.075, -y * 0.075, 0])), hydrogenParents,
    hydrogens: Float64Array.from(hydrogenParents.flatMap((parent, h) => [atoms[parent]![1] * 0.075, -atoms[parent]![2] * 0.075, 1 + h / 10]))
  } };
}
const line = (...elements: string[]): Atoms => elements.map((element, i) => [element, 17 * i, i % 2 ? -10 : 0]);
const chain = (count: number, orders: Record<number, number> = {}): Bonds => Array.from({ length: count - 1 }, (_, i) => [i + 1, i + 2, orders[i] ?? 1]);
const ring = (elements: string[], orders: number[]): [Atoms, Bonds] => [
  elements.map((element, k) => [element, 20 * Math.cos(2 * Math.PI * k / elements.length), 20 * Math.sin(2 * Math.PI * k / elements.length)]),
  elements.map((_, k) => [k + 1, (k + 1) % elements.length + 1, orders[k] ?? 1])
];
/** One atom in the middle with others around it. */
const star = (middle: string, around: string[], orders: number[] = [], stereo: number[] = []): [Atoms, Bonds] => [
  [[middle, 0, 0], ...around.map((element, k): Atoms[number] => [element, 20 * Math.cos(2 * Math.PI * k / around.length + 0.3), 20 * Math.sin(2 * Math.PI * k / around.length + 0.3)])],
  around.map((_, k) => [1, k + 2, orders[k] ?? 1, stereo[k] ?? 0])
];
const charge = (atom: number, value: number) => `M  CHG  1${String(atom).padStart(4)}${String(value).padStart(4)}`;
const benzene = [2, 1, 2, 1, 2, 1], C6 = Array<string>(6).fill("C");

const H = "hydrogens follow their atom on a model", LI = "The 3D model can hold zinc, but not lithium yet.";
/** What each key does: "changes", "adds", "same", or why not. Every key is in it once; H and Li are refused everywhere. */
type Row = [name: string, parts: [Atoms, Bonds, string?], atom: number, keys: Record<string, string>];
const TABLE: Row[] = [
  ["an end carbon", [line("C", "C", "C"), chain(3)], 0, { changes: "B N O F P S I Cl Br Si", same: "C" }],
  ["a chain's carbon", [line("C", "C", "C"), chain(3)], 1, { changes: "B N O P S Si", same: "C", adds: "F Cl Br I" }],
  ["a branched carbon", star("C", ["C", "C", "C"]), 0, { changes: "B N P Si", same: "C", adds: "F Cl Br I", "O can't hold three bonds (C1)": "O", "S can't hold three bonds (C1)": "S" }],
  ["a full carbon", star("C", ["C", "C", "C", "C"]), 0, {
    changes: "S Si", "P can't hold four bonds (C1)": "P", same: "C", "C1 already has all its bonds": "F Cl Br I", "N can't hold four bonds (C1)": "N", "O can't hold four bonds (C1)": "O", "B can't hold four bonds (C1)": "B"
  }],
  ["a double bond's end carbon", [line("C", "C", "C"), chain(3, { 0: 2 })], 0, {
    changes: "B N O P S Si", same: "C", "F can't hold two bonds (C1)": "F", "Cl can't hold two bonds (C1)": "Cl", "Br can't hold two bonds (C1)": "Br", "I can't hold two bonds (C1)": "I"
  }],
  ["a double bond's carbon in a chain", [line("C", "C", "C"), chain(3, { 0: 2 })], 1, { changes: "B N P S Si", same: "C", adds: "F Cl Br I", "O can't hold three bonds (C2)": "O" }],
  ["a carbonyl carbon", star("C", ["O", "C", "C"], [2]), 0, {
    changes: "S Si P", same: "C", "C1 already has all its bonds": "F Cl Br I", "N can't hold four bonds (C1)": "N", "O can't hold four bonds (C1)": "O", "B can't hold four bonds (C1)": "B"
  }],
  ["a benzene carbon", ring(C6, benzene), 0, { changes: "B N P S Si", same: "C", adds: "F Cl Br I", "O can't hold three bonds (C1)": "O" }],
  ["a ring's CH2", ring(["C", "C", "C", "C", "C"], [1, 2, 1, 2, 1]), 0, { changes: "B N O P S Si", same: "C", adds: "F Cl Br I" }],
  ["an ammonium nitrogen at an end", [line("C", "N"), chain(2), charge(2, 1)], 1, {
    changes: "B C O F P S I Cl Br Si", same: "N"
  }],
  ["an amine nitrogen", [line("C", "N", "C"), chain(3)], 1, { changes: "B C O P S Si", same: "N",
    "F can't hold two bonds (N2)": "F", "Cl can't hold two bonds (N2)": "Cl", "Br can't hold two bonds (N2)": "Br", "I can't hold two bonds (N2)": "I" }],
  ["a hydroxy oxygen", [line("C", "C", "O"), chain(3)], 2, { changes: "B C N F P S I Cl Br Si", same: "O" }],
  ["a thioether sulfur", [line("C", "S", "C"), chain(3)], 1, { changes: "B C N O P Si", same: "S",
    "F can't hold two bonds (S2)": "F", "Cl can't hold two bonds (S2)": "Cl", "Br can't hold two bonds (S2)": "Br", "I can't hold two bonds (S2)": "I" }],
  ["a fluorine", [line("C", "C", "F"), chain(3)], 2, { changes: "B C N O P S I Cl Br Si", same: "F" }],
  ["a carbon with a wedge", star("C", ["C", "F", "Br"], [], [1]), 0, { changes: "B N Si", same: "C",
    "C1 carries a wedge or hashed bond": "P S F Cl Br I", "O can't hold three bonds (C1)": "O" }]
];

/** What the flat drawing's own key does: the function `setHoveredNativeAtomElement` calls, on a page with room. */
function flatKey(molecule: MoleculeObject, atomId: string, element: string): "changes" | "adds" {
  const document = createPhase4Document();
  const target = { kind: "atom" as const, atomId, distanceToPointer: 0, objectId: molecule.id };
  const done = commitNativeAtomLabelTarget({ ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] }, target, element);
  const after = done.document.pages[0]!.objects[0] as MoleculeObject;
  const made = done.target.kind === "atom" ? done.target.atomId : "";
  expect(after.atoms.find(atom => atom.id === made)!.element).toBe(element);
  expect(after.atoms).toHaveLength(molecule.atoms.length + (made === atomId ? 0 : 1));
  return made === atomId ? "changes" : "adds";
}

describe("elementPlan", () => {
  it.each(TABLE)("on %s does what the flat drawing's key does, or says why not", (_, parts, index, keys) => {
    const { molecule, shape } = model(...parts);
    const atomId = molecule.atoms[index]!.id;
    const found: Record<string, string[]> = {};
    for (const key of nativeHotkeyElements) {
      const plan = elementPlan(molecule, shape, atomId, key, false);
      (found[plan.status === "refused" ? plan.reason : plan.status] ??= []).push(key);
      const flat = flatKey(molecule, atomId, key);
      if (plan.status === "changes" || plan.status === "adds") expect(plan.status, key).toBe(flat);
      if (plan.status === "same") expect(molecule.atoms[index]!.element).toBe(key);
    }
    const expected = Object.entries({ ...keys, [H]: "H", [LI]: "Li" }).filter(([, each]) => each);
    const sorted = (each: Record<string, string[]>) => Object.fromEntries(Object.entries(each).map(([what, list]) => [what, [...list].sort()]));
    expect(sorted(found)).toEqual(sorted(Object.fromEntries(expected.map(([what, list]) => [what, list.split(" ")]))));
  });

  /** The plan for `key` on atom `index` of a propane whose atoms and bonds `change` alters. */
  const asked = (change: (molecule: MoleculeObject) => MoleculeObject, key: string, index = 1, onHydrogen = false) => {
    const { molecule, shape } = model(line("C", "C", "C"), chain(3), undefined, change);
    const plan = elementPlan(molecule, shape, molecule.atoms[index]!.id, key, onHydrogen);
    return plan.status === "refused" ? plan.reason : plan.status;
  };
  const middle = (change: object) => (molecule: MoleculeObject): MoleculeObject => ({ ...molecule, atoms: molecule.atoms.map((atom, i) => i === 1 ? { ...atom, ...change } : atom) });
  const second = (change: object) => (molecule: MoleculeObject) => ({ ...molecule, bonds: molecule.bonds.map((bond, k) => k ? { ...bond, ...change } : bond) }) as MoleculeObject;

  it("refuses what the atom itself forbids, with its reason", () => {
    expect(asked(each => each, "N")).toBe("changes");
    expect(asked(middle({ markRadicals: 1 }), "N")).toBe("C2 has an unpaired electron");
    expect(asked(middle({ hydrogenCount: 2 }), "N")).toBe("C2 has a stated hydrogen count");
    expect(asked(middle({ isotope: 13 }), "N")).toBe("C2 is an isotope");
    expect(asked(middle({ element: "CH2", labelLiteral: true }), "N")).toMatch(/is a typed label$/);
    expect(asked(each => ({ ...each, rotation: 20 }), "N")).toBe("a tilted drawing can't be edited in 3D yet");
    expect(asked(second({ display: { bondStyle: "dashed" } }), "N", 1)).toBe("C2 would hold a dative bond without a metal at its end");
    for (const key of ["H", "D"]) for (const onHydrogen of [false, true]) expect(asked(each => each, key, 1, onHydrogen)).toBe(H);
    // On another atom none of it matters.
    expect(asked(middle({ isotope: 13 }), "N", 0)).toBe("changes");
  });

  it("refuses a mark only where sulfur, phosphorus, selenium or arsenic comes or goes, and only at its narrow end", () => {
    for (const bondStyle of ["wedge", "hashed", "wavy"]) {
      const marked = second({ display: { bondStyle } });
      for (const key of ["S", "P"]) expect(asked(marked, key), `${bondStyle} ${key}`).toBe("C2 carries a wedge or hashed bond");
      for (const key of ["N", "O", "Si"]) expect(asked(marked, key), `${bondStyle} ${key}`).toBe("changes");
      expect(asked(marked, "S", 2)).toBe("changes");
      expect(asked(each => middle({ element: "S" })(marked(each)), "C")).toMatch(/^S2 carries a wedge|hydrogens/);
    }
  });

  it("puts a new atom in the place of a hydrogen whatever the element, unless the atom has none", () => {
    for (const key of ["C", "N", "O", "F", "S", "Br"]) for (const index of [0, 1]) expect(asked(each => each, key, index, true)).toBe("adds");
    const full = model(...star("C", ["C", "C", "C", "C"]));
    expect(elementPlan(full.molecule, full.shape, full.molecule.atoms[0]!.id, "C", true)).toEqual({ status: "refused", reason: "C1 already has all its bonds" });
    // A charge is no reason: a methylammonium's hydrogen gives way to a chlorine.
    const ammonium = model(line("C", "N"), chain(2), charge(2, 1));
    expect(elementPlan(ammonium.molecule, ammonium.shape, ammonium.molecule.atoms[1]!.id, "Cl", true)).toEqual({ status: "adds" });
    expect(elementPlan(ammonium.molecule, ammonium.shape, "atom_999", "Cl", true)).toEqual({ status: "refused", reason: "the atom is not in this molecule" });
  });

  it("refuses the elements whose bonds the engine or RDKit can't hold, though the flat drawing takes them", () => {
    const amine = model(...star("N", ["C", "C", "C"])), nitrile = model(line("C", "C", "N"), chain(3, { 1: 3 }));
    const reason = ({ molecule, shape }: typeof amine, index: number, key: string) => elementPlan(molecule, shape, molecule.atoms[index]!.id, key, false);
    for (const key of ["Cl", "Br"]) expect(reason(amine, 0, key)).toEqual({ status: "refused", reason: `${key} can't hold three bonds (N1)` });
    expect(reason(amine, 0, "I")).toEqual({ status: "changes" });
    expect(reason(nitrile, 2, "I")).toEqual({ status: "refused", reason: "I can't hold a triple bond (N3)" });
  });
});

describe("the ledger across a changed element", () => {
  /** A graph of plain bonds, `[a, b, order]`. */
  const graph = (elements: string[], ...bonds: [number, number, string?][]) => editGraph(elements, bonds.map(([a, b, order = "single"]) => ({ a, b, order })));
  const ended = (...parts: Parameters<typeof rowsEndedAt>) => [...rowsEndedAt(...parts)].sort();

  it("ends the center of an atom whose hydrogens change, and no other's", () => {
    // C1 and C2, both with four neighbors; C2 becomes nitrogen and gives up a hydrogen.
    const before = graph(["C", "C", "F", "F", "H", "H", "H", "H"], [0, 1], [0, 2], [1, 3], [0, 4], [0, 5], [1, 6], [1, 7]);
    const after = graph(["C", "N", "F", "F", "H", "H", "H"], [0, 1], [0, 2], [1, 3], [0, 4], [0, 5], [1, 6]);
    expect(ended(before, after, 1, 4)).toEqual(["center C2", "nitrogen C2"]);
    // Silicon for carbon: as many hydrogens, and its center goes on.
    expect(ended(before, { ...before, elements: before.elements.map((each, i) => i === 1 ? "Si" : each) }, 1, 4)).toEqual([]);
  });

  it("ends a double bond's side where only a hydrogen gave it, or where three neighbors leave none", () => {
    // C1=C2(H)C3... with C1 the end: its two hydrogens; and a C2 with C3 beside its hydrogen.
    const before = graph(["C", "C", "C", "C", "H", "H"], [0, 1], [1, 2, "double"], [2, 3], [1, 4], [2, 5]);
    const imine = graph(["C", "C", "N", "C", "H"], [0, 1], [1, 2, "double"], [2, 3], [1, 4]);
    expect(ended(before, imine, 2, 4)).toEqual(["center C3", "nitrogen C3"]);
    const bare = graph(["C", "C", "C", "H", "H", "H"], [0, 1], [1, 2, "double"], [1, 3], [2, 4], [2, 5]);
    expect(ended(bare, graph(["C", "C", "N", "H", "H"], [0, 1], [1, 2, "double"], [1, 3], [2, 4]), 2, 3)).toEqual(expect.arrayContaining(["double bond C2-C3"]));
    const phosphorus = graph(["C", "C", "P", "C", "H", "H", "H"], [0, 1], [1, 2, "double"], [2, 3], [1, 4], [2, 5], [2, 6]);
    expect(ended(before, phosphorus, 2, 4)).toEqual(expect.arrayContaining(["double bond C2-C3"]));
  });

  it("reads no side where an end is a pyramid or tetrahedral, and says nothing changed there", () => {
    // C1-C2=X3-C4 in a plane, X3 with nothing more, with one or with two hydrogens.
    const flat = [0, 1, 0, 1, 0, 0, 2.6, 0, 0, 3.4, 1.2, 0];
    const read = (element: string, count: number) => sides(
      graph(["C", "C", element, "C", ...Array<string>(count).fill("H")], [0, 1], [1, 2, "double"], [2, 3], ...Array.from({ length: count }, (_, h): [number, number] => [2, 4 + h])),
      Float64Array.from([...flat, ...[3.2, -0.9, 0, 3, 0, 1].slice(0, 3 * count)])).has(`double bond C2-${element}3`);
    expect([read("C", 1), read("N", 0), read("P", 0)]).toEqual([true, true, true]);
    expect([read("S", 1), read("Se", 1), read("P", 2), read("S", 2)]).toEqual([false, false, false, false]);
  });

  it("ends an amide that is none any more, and names every row by the old elements", () => {
    const amide = (n: string) => graph(["O", "C", "C", n, "C", "C"], [0, 1, "double"], [1, 2], [1, 3], [3, 4], [3, 5]);
    expect(ended(amide("N"), amide("P"), 3, 6)).toEqual(expect.arrayContaining(["amide C2-N4 at C5", "amide C2-N4 at C6"]));
    expect(ended(amide("N"), graph(["O", "C", "C", "N", "Si", "C"], [0, 1, "double"], [1, 2], [1, 3], [3, 4], [3, 5]), 4, 6)).toEqual([]);
    const flat = Float64Array.from([0, 1.2, 0, 0, 0, 0, -1.3, -0.8, 0, 1.2, -0.7, 0, 2.4, 0, 0, 1.2, -2.1, 0]);
    const was = sides(amide("N"), flat);
    const now = sides({ ...amide("N"), elements: ["O", "C", "C", "N", "Si", "C"] }, flat, i => i, amide("N").elements);
    expect(was.size).toBeGreaterThan(0);
    expect(ledgerChange(was, now, new Set())).toBeUndefined();
  });
});

describe("declaredChange of a changed or added element", () => {
  const { molecule, shape } = model(line("C", "C", "C", "C"), chain(4));
  const id = molecule.atoms[1]!.id;
  const plain: DeclaredChange = { addedCarbons: [], addedBonds: [], changedElement: { id, element: "N", marksGone: [] } };
  const amine = drawnElement(molecule, id, "N")!;

  it("passes what the flat drawing's key makes, both ways", () => {
    expect(declaredChange(molecule, amine, plain)).toBeUndefined();
    const back = drawnElement(amine, id, "C")!;
    expect(declaredChange(amine, back, { ...plain, changedElement: { id, element: "C", marksGone: [] } })).toBeUndefined();
  });

  it("refuses anything else", () => {
    const say = (after: MoleculeObject, declared = plain) => declaredChange(molecule, after, declared);
    const atom = (index: number, change: object) => ({ ...amine, atoms: amine.atoms.map((each, i) => i === index ? { ...each, ...change } : each) });
    expect(say(molecule)).toMatch(/not a new N/);
    expect(say(amine, { addedCarbons: [], addedBonds: [] })).toMatch(/changed/);
    expect(say(amine, { ...plain, changedElement: { id, element: "O", marksGone: [] } })).toMatch(/not a new O/);
    expect(say(amine, { ...plain, changedElement: { id: molecule.atoms[2]!.id, element: "N", marksGone: [] } })).toMatch(/changed/);
    expect(say(amine, { ...plain, changedElement: { id: "atom_999", element: "N", marksGone: [] } })).toBeDefined();
    expect(say(atom(1, { formalCharge: 1 }))).toMatch(/more than its element/);
    expect(say(atom(1, { x: 1 }))).toMatch(/more than its element/);
    expect(say(atom(2, { element: "O" }))).toMatch(/changed/);
    expect(say({ ...amine, bonds: amine.bonds.map((bond, k) => k ? bond : { ...bond, order: "double" as const }) })).toMatch(/the bond .* changed/);
    // A mark or a side said to go that was never there.
    expect(say(amine, { ...plain, changedElement: { ...plain.changedElement!, marksGone: [molecule.bonds[0]!.id] } })).toMatch(/no mark to lose/);
    expect(say(amine, { ...plain, changedElement: { ...plain.changedElement!, opened: [molecule.bonds[0]!.id] } })).toMatch(/changed/);
  });

  it("knows a new atom by its element", async () => {
    const result = await growCarbon({ molecule, shape: await coneShape(molecule, zigzag(4)), atomId: id, element: "F", tools: fakeTools().tools, timeLimitMs: 2000 });
    if (result.status !== "grown") throw new Error(result.reason);
    const declared: DeclaredChange = { addedCarbons: [result.newAtomId], addedBonds: [[id, result.newAtomId]], addedElement: "F" };
    expect(declaredChange(molecule, result.molecule, declared)).toBeUndefined();
    expect(declaredChange(molecule, result.molecule, { ...declared, addedElement: undefined })).toMatch(/not a plain carbon/);
    expect(declaredChange(molecule, result.molecule, { ...declared, addedElement: "Cl" })).toMatch(/not a plain Cl/);
  });
});

const zigzag = (count: number) => Array.from({ length: count }, (_, i) => [1.26 * i, i % 2 ? 0.89 : 0, 0]).flat();
type Changed = Extract<Awaited<ReturnType<typeof changeElement>>, { status: "changed" }>;

describe("changeElement on a fake engine", () => {
  const pentane = async () => {
    const molecule = drawn(line("C", "C", "C", "C", "C"), chain(5));
    return { molecule, shape: await coneShape(molecule, zigzag(5)) };
  };
  const run = async (index: number, element: string, more: Partial<ChangeElementInput> = {}) => {
    const { molecule, shape } = await pentane();
    return changeElement({ molecule, shape, atomId: molecule.atoms[index]!.id, element, tools: fakeTools().tools, timeLimitMs: 2000, ...more });
  };
  const changed = async (...parts: Parameters<typeof run>): Promise<Changed> => {
    const result = await run(...parts);
    if (result.status !== "changed") throw new Error(result.reason);
    return result;
  };
  const engine = (options: Parameters<typeof fakeEngineTransport>[0]): EditTools => ({ ...fakeTools().tools, transport: () => fakeEngineTransport(options).transport });
  const own = (shape: EditShape, i: number) => shape.hydrogenParents.flatMap((parent, h) => parent === i ? [h] : []);

  it("slides the smaller side to the new bond length and moves nothing else", async () => {
    const { shape } = await pentane();
    for (const [index, element, lengths] of [[0, "Cl", [1.74]], [1, "O", [1.38, 1.38]], [1, "S", [1.78, 1.78]], [2, "Si", [1.91, 1.91]], [4, "Br", [1.89]]] as const) {
      const { shape: start } = await changed(index, element);
      const near = [index - 1, index + 1].filter(i => i >= 0 && i < 5);
      near.forEach((i, k) => expect(dist(start.drawn, index, i), `${element} ${i}`).toBeCloseTo(lengths[k]!, 6));
      // Within each side everything stands as it did, turned nowhere.
      for (let i = 0; i < 4; i++) if (i !== index && i + 1 !== index) {
        const step = sub(at(start.drawn, i + 1), at(start.drawn, i)), was = sub(at(shape.drawn, i + 1), at(shape.drawn, i));
        expect(norm(sub(step, was)), `${element} ${i}`).toBeLessThan(1e-9);
      }
      // The bigger side of an end keeps its place to the digit.
      if (index === 0) expect([...start.drawn.slice(3)]).toEqual([...shape.drawn.slice(3)]);
    }
  });

  it("moves no atom of a ring", async () => {
    const hexane = drawn(...ring(C6, [1, 1, 1, 1, 1, 1]));
    const chair = Float64Array.from(hexane.atoms.flatMap((_, k) => [1.45 * Math.cos(Math.PI * k / 3), 1.45 * Math.sin(Math.PI * k / 3), k % 2 ? 0.25 : -0.25]));
    const shape: EditShape = {
      drawn: chair, hydrogenParents: C6.flatMap((_, k) => [k, k]),
      hydrogens: Float64Array.from(C6.flatMap((_, k) => openPlaces(chair, k, [(k + 5) % 6, (k + 1) % 6], 2, false).flat()))
    };
    const result = await changeElement({ molecule: hexane, shape, atomId: hexane.atoms[2]!.id, element: "S", tools: fakeTools().tools, timeLimitMs: 2000 });
    if (result.status !== "changed") throw new Error(result.reason);
    expect([...result.shape.drawn]).toEqual([...shape.drawn]);
    expect(own(result.shape, 2)).toEqual([]);
    expect(result.gone).toEqual(own(shape, 2));
  });

  it("gives up the hydrogens the element has no room for, and leaves every other one where it was", async () => {
    const { shape } = await pentane();
    for (const [element, count] of [["B", 1], ["N", 1], ["O", 0], ["Si", 2]] as const) {
      const result = await changed(2, element);
      expect(own(result.shape, 2), element).toHaveLength(count);
      expect(result.gone).toHaveLength(2 - count);
      expect(result.gone.every(h => shape.hydrogenParents[h] === 2)).toBe(true);
      expect(drawnHydrogenCounts(result.molecule)[2]).toBe(count);
      // Beside their own atom, whichever side slid.
      for (const i of [0, 1, 3, 4]) own(shape, i).forEach((h, k) => {
        const moved = sub(at(result.shape.hydrogens, own(result.shape, i)[k]!), at(result.shape.drawn, i));
        expect(norm(sub(moved, sub(at(shape.hydrogens, h), at(shape.drawn, i)))), `${element} ${i} ${k}`).toBeLessThan(1e-9);
      });
      for (const h of own(result.shape, 2)) expect(norm(sub(at(result.shape.hydrogens, h), at(result.shape.drawn, 2)))).toBeCloseTo({ B: 1.17, N: 1.03, O: 0, Si: 1.48 }[element], 2);
    }
  });

  it("gives an atom the hydrogens the element has, each at its length and apart, with RDKit's places and without", async () => {
    const { molecule, shape } = await changed(4, "O").then(result => result);
    for (const tools of [fakeTools().tools, { ...fakeTools().tools, placeHydrogens: async () => { throw new Error("no RDKit"); } }] as EditTools[]) {
      const result = await changeElement({ molecule, shape, atomId: molecule.atoms[4]!.id, element: "C", tools, timeLimitMs: 2000 });
      if (result.status !== "changed") throw new Error(result.reason);
      const hydrogens = own(result.shape, 4).map(h => at(result.shape.hydrogens, h));
      expect(hydrogens).toHaveLength(3);
      expect(result.gone).toEqual([]);
      for (const [k, h] of hydrogens.entries()) {
        expect(norm(sub(h, at(result.shape.drawn, 4)))).toBeCloseTo(1.09, 1);
        for (const other of [...hydrogens.slice(k + 1), at(result.shape.drawn, 3)]) expect(norm(sub(h, other))).toBeGreaterThan(1.5);
      }
    }
  });

  it("shows the accepted start once, keeps the settled shape and closes its session; an engine that fails takes nothing back", async () => {
    const { tools, fakes } = fakeTools();
    const onStart = vi.fn();
    const result = await changed(1, "N", { tools, onStart, settle: true });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart.mock.calls[0]![0]).toEqual({ molecule: result.molecule, shape: result.shape });
    expect(result).toMatchObject({ resting: true, settleOn: false });
    expect(result.molecule.atoms.map(({ element }) => element)).toEqual(["C", "N", "C", "C", "C"]);
    expect(fakes).toHaveLength(1);
    expect(fakes[0]!.stopped).toBe(true);
    const failed = await changed(1, "N", { tools: engine({ startThrows: true }), settle: true });
    expect(failed).toMatchObject({ note: "engine", resting: false });
    expect(failed.settled).toEqual(failed.shape);
  });

  it("refuses with the plan's reason, before anything is shown, and ends at a cancel", async () => {
    const onStart = vi.fn();
    expect(await run(1, "C", { onStart })).toMatchObject({ status: "refused" });
    expect(await run(1, "F", { onStart })).toMatchObject({ status: "refused" });
    expect(await run(1, "H", { onStart })).toEqual({ status: "refused", reason: H });
    expect(await run(1, "N", { onStart, signal: AbortSignal.abort() })).toEqual({ status: "refused", reason: "the edit was canceled" });
    expect(onStart).not.toHaveBeenCalled();
    const abort = new AbortController();
    expect(await run(1, "N", { settle: true, signal: abort.signal, onStart: () => abort.abort() })).toEqual({ status: "refused", reason: "the edit was canceled" });
  });

  it("keeps a mark that comes to state a side when the model shows it, and takes it out, declared, when not", async () => {
    // An amine's wedge says nothing; as a carbon's it states a center.
    const before = drawn([...line("C", "C", "N", "C"), ["F", 34, 20]], [...chain(4), [3, 5, 1, 1]]);
    const shape = await coneShape(before, [...zigzag(4), 2.5, -0.9, 1.1]);
    const [id, bond] = [before.atoms[2]!.id, before.bonds[3]!.id];
    for (const agrees of [true, false]) {
      const tools = fakeTools().tools;
      tools.checkStereo = async (molecule): Promise<DrawingStereo> => {
        const stated = molecule.atoms[2]!.element === "C" && molecule.bonds[3]!.display?.bondStyle !== undefined;
        return { check: () => stated && !agrees ? "the stereocenter at C3 would invert" : undefined, centers: new Set(stated ? [id] : []), doubles: new Set() };
      };
      const result = await changeElement({ molecule: before, shape, atomId: id, element: "C", tools, timeLimitMs: 2000 });
      if (result.status !== "changed") throw new Error(result.reason);
      expect(result.declared.changedElement!.marksGone).toEqual(agrees ? [] : [bond]);
      expect(result.molecule.bonds[3]!.display?.bondStyle).toBe(agrees ? "wedge" : undefined);
      expect(declaredChange(before, result.molecule, result.declared)).toBeUndefined();
    }
  });

  it("refuses a change that would turn a stated center over elsewhere", async () => {
    const tools = fakeTools().tools;
    tools.checkStereo = async molecule => ({ check: () => molecule.atoms[1]!.element === "N" ? "the stereocenter at C4 would invert" : undefined, centers: new Set(), doubles: new Set() });
    expect(await run(1, "N", { tools })).toMatchObject({ status: "refused", reason: expect.stringMatching(/C4 would invert/) });
  });
});

describe("growCarbon with an element", () => {
  const ethane = async () => {
    const molecule = drawn(line("C", "C"), chain(2));
    return { molecule, shape: await coneShape(molecule, zigzag(2)) };
  };
  it("puts the element there at its own length, with its own hydrogens", async () => {
    for (const [element, length, count] of [["C", 1.5, 3], ["N", 1.46, 2], ["O", 1.38, 1], ["F", 1.39, 0], ["Br", 1.89, 0], ["Si", 1.91, 3]] as const) {
      const { molecule, shape } = await ethane();
      const readings: string[][] = [];
      const tools = fakeTools().tools;
      tools.checkStereo = async each => { readings.push(each.atoms.map(atom => atom.element)); return { check: () => undefined, centers: new Set(), doubles: new Set() }; };
      const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[0]!.id, element, tools, timeLimitMs: 2000 });
      if (result.status !== "grown") throw new Error(result.reason);
      expect(result.molecule.atoms.at(-1)).toMatchObject({ id: result.newAtomId, element });
      expect(dist(result.shape.drawn, 0, 2), element).toBeCloseTo(length, 2);
      expect(result.shape.hydrogenParents.filter(parent => parent === 2), element).toHaveLength(count);
      // From the first reading on it is that element: no reading ever has a carbon there.
      for (const reading of readings.filter(each => each.length === 3)) expect(reading[2]).toBe(element);
    }
  });

  it("leaves a charge as it is, where a click on that atom still refuses", async () => {
    const { molecule, shape } = model(line("C", "N"), chain(2), charge(2, 1));
    const input = { molecule, shape: { ...shape, ...await coneShape(drawn(line("C", "C"), chain(2)), zigzag(2)) }, atomId: molecule.atoms[1]!.id, tools: fakeTools().tools, timeLimitMs: 2000 };
    expect(await growCarbon(input)).toMatchObject({ status: "refused", reason: expect.stringMatching(/charge/) });
    const result = await growCarbon({ ...input, element: "C" });
    if (result.status !== "grown") throw new Error(result.reason);
    expect(result.molecule.atoms[1]).toEqual(molecule.atoms[1]);
  });
});

describe("a name typed over an atom with a charge mark", () => {
  /** Ethanol whose oxygen is -1 by a mark, or, without `mark`, by its own charge. */
  const oxygen = (mark: boolean) => model(line("C", "C", "O"), chain(3), charge(3, -1), each => ({
    ...each, atoms: each.atoms.map((atom, i) => i === 2 && mark ? { ...atom, markCharge: -1 } : atom)
  }));
  const typed = (element: string, chargeTyped?: number): AtomChange => ({ element, typed: true, ...(chargeTyped === undefined ? {} : { charge: chargeTyped }) });
  const plan = (mark: boolean, change: string | AtomChange) => {
    const { molecule, shape } = oxygen(mark);
    return elementPlan(molecule, shape, molecule.atoms[2]!.id, change, false);
  };

  it("takes a bare name as the marks' share: the same as the atom already has is no change, another element changes", () => {
    expect(plan(true, typed("O"))).toEqual({ status: "same" });
    expect(plan(true, typed("Zn"))).toEqual({ status: "changes" });
    expect(plan(true, typed("N"))).toEqual({ status: "changes" });
    // An own charge, which the name takes off, is a change.
    expect(plan(false, typed("O"))).toEqual({ status: "changes" });
    expect(plan(false, typed("Zn"))).toEqual({ status: "changes" });
  });

  it("refuses a typed charge with the flat drawing's own words, whatever the name", () => {
    const { molecule } = oxygen(true);
    const document = createPhase4Document();
    const page = { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
    for (const [name, chargeTyped] of [["Zn", 2], ["O", -1], ["N", 1]] as const) {
      const text = `${name}${Math.abs(chargeTyped) > 1 ? Math.abs(chargeTyped) : ""}${chargeTyped > 0 ? "+" : "-"}`;
      const flat = commitNativeAtomLabelTarget(page, { kind: "atom", atomId: molecule.atoms[2]!.id, distanceToPointer: 0, objectId: molecule.id }, text);
      expect(flat.refusal, text).toBe(chargedLabelOnChargeMarkRefusal);
      expect(plan(true, typed(name, chargeTyped)), text).toEqual({ status: "refused", reason: chargedLabelOnChargeMarkRefusal });
    }
    // Without a mark the same typed charge is the atom's own: allowed.
    expect(plan(false, typed("Zn", 2))).toEqual({ status: "changes" });
    // A key is not a typed name.
    expect(plan(true, "N")).toEqual({ status: "changes" });
  });
});

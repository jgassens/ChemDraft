// Bond orders without the real engine and RDKit: which order comes next, the declared change and the mirrored drawing,
// the start shapes, and setBondOrder on the engine-api's fake engine.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { fakeEngineTransport } from "../../atomPull/atomPullTestKit";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { declaredChange, type DeclaredChange } from "./declaredChange";
import type { DrawingStereo } from "./drawingStereo";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { coneHydrogens, coneShape, drawn, fakeTools } from "./editTestKit";
import { at, atomClasses, dihedral, dist, dot, editGraph, sub, unit } from "./geometry";
import { ledgerChange, rowsEnded, sides } from "./ledger";
import { zincDativeBonds } from "../zinc";
import { ZincDrawing } from "../zincTestKit";
import { mirroredOver } from "./mirror";
import { mirrorProblem, nextBondOrder, READING_LIMIT_MS, setBondOrder, type SetBondOrderInput } from "./setBondOrder";
import { openPlaces, shownSide, squaredRuns, staggered } from "./setBondOrderShape";
import { zincHexanediamine } from "./zincLigandKit";

type Atoms = Parameters<typeof drawn>[0];
type Bonds = Parameters<typeof drawn>[1];
const DEG = 180 / Math.PI;
const bondId = (molecule: MoleculeObject, k: number) => molecule.bonds[k]!.id;
const zigzag = (count: number) => Array.from({ length: count }, (_, i) => [1.26 * i, i % 2 ? 0.89 : 0, 0]).flat();
/** A drawing and a shape for it: the drawing's own places, 1.5 Å for a bond, or `coords`. */
async function model(atoms: Atoms, bonds: Bonds, coords?: number[], extra?: string) {
  const molecule = drawn(atoms, bonds, extra);
  const flat = atoms.flatMap(([, x, y]) => [x * 0.075, -y * 0.075, 0]);
  return { molecule, shape: await coneShape(molecule, coords ?? flat) };
}
const line = (...elements: string[]): Atoms => elements.map((element, i) => [element, 17 * i, i % 2 ? -10 : 0]);
const chain = (count: number, orders: Record<number, number> = {}): Bonds => Array.from({ length: count - 1 }, (_, i) => [i + 1, i + 2, orders[i] ?? 1]);
const ring = (size: number, orders: Record<number, number> = {}): [Atoms, Bonds] => {
  const radius = 10 / Math.sin(Math.PI / size);
  return [Array.from({ length: size }, (_, k) => ["C", radius * Math.cos(2 * Math.PI * k / size), radius * Math.sin(2 * Math.PI * k / size)]),
    Array.from({ length: size }, (_, k) => [k + 1, (k + 1) % size + 1, orders[k] ?? 1])];
};
const next = async (parts: ReturnType<typeof model>, k: number) => {
  const { molecule, shape } = await parts;
  return nextBondOrder(molecule, shape, bondId(molecule, k));
};
const isobutene: [Atoms, Bonds] = [[["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["C", 17, -30]], [[1, 2, 2], [2, 3], [2, 4]]];

describe("equal groups and wedges", () => {
  it("counts a wedge as a stated center only where its atom has no two equal groups", async () => {
    // CC=C=C(iPr)2 with a wedge to a methyl of one isopropyl: two equal methyls there, so C4's groups stay equal.
    const atoms: Atoms = [["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["C", 51, -10], ["C", 68, 0], ["C", 85, -10], ["C", 68, 20], ["C", 51, -30], ["C", 68, -40], ["C", 34, -40]];
    const bonds: Bonds = [[1, 2], [2, 3, 2], [3, 4, 2], [4, 5], [5, 6, 1, 1], [5, 7], [4, 8], [8, 9], [8, 10]];
    expect(await next(model(atoms, bonds), 1)).toMatchObject({ status: "next", order: "single" });
    // With a fluorine for the other methyl the wedge states a center: the run's far end has two different groups.
    const stated = atoms.map((atom, i) => i === 6 ? ["F", atom[1], atom[2]] : atom) as Atoms;
    expect(await next(model(stated, bonds), 1)).toEqual({ status: "refused", reason: "a chain of double bonds whose two ends give it a side can't be edited in 3D" });
  });
});

describe("nextBondOrder", () => {
  it("goes single, double, triple and around, skipping what does not fit", async () => {
    expect(await next(model(line("C", "C"), chain(2)), 0)).toEqual({ status: "next", from: "single", order: "double" });
    expect(await next(model(line("C", "C"), chain(2, { 0: 2 })), 0)).toEqual({ status: "next", from: "double", order: "triple" });
    expect(await next(model(line("C", "C"), chain(2, { 0: 3 }), [0, 0, 0, 1.2, 0, 0]), 0)).toEqual({ status: "next", from: "triple", order: "single" });
    expect(await next(model(...isobutene), 0)).toEqual(
      { status: "next", from: "double", order: "single", skipped: { order: "triple", reason: "C2 already has all its bonds" } });
    expect(await next(model(line("C", "C", "O"), chain(3)), 1)).toMatchObject({ order: "double" });
    expect(await next(model(line("C", "N"), chain(2)), 0)).toMatchObject({ order: "double" });
  });

  it("refuses with the first order's reason when no other fits", async () => {
    const neopentane = model([["C", 0, 0], ["C", 20, 0], ["C", -20, 0], ["C", 0, 20], ["C", 0, -20]], [[1, 2], [1, 3], [1, 4], [1, 5]]);
    expect(await next(neopentane, 0)).toEqual({ status: "refused", reason: "C1 already has all its bonds" });
    expect(await next(model(line("C", "C", "F"), chain(3)), 1)).toEqual({ status: "refused", reason: "F3 already has all its bonds" });
  });

  it("puts no straight atom in a ring of fewer than eight", async () => {
    const benzene = ring(6, { 0: 2, 2: 2, 4: 2 });
    expect(await next(model(...benzene), 1)).toEqual({ status: "refused", reason: "the ring is too small for two double bonds on one atom" });
    expect(await next(model(...benzene), 0)).toEqual(
      { status: "next", from: "double", order: "single", skipped: { order: "triple", reason: "the ring is too small for a triple bond" } });
    expect(await next(model(...ring(7, { 0: 2 })), 0)).toMatchObject({ order: "single", skipped: { order: "triple" } });
    expect(await next(model(...ring(8, { 0: 2 })), 0)).toMatchObject({ order: "triple" });
  });

  it("refuses the ends and bonds that only the drawing can change", async () => {
    const { molecule, shape } = await model(line("C", "C", "C"), chain(3));
    const ask = (change: (m: MoleculeObject) => MoleculeObject) => {
      const answer = nextBondOrder(change(molecule), shape, bondId(molecule, 0));
      return answer.status === "refused" ? answer.reason : answer.order;
    };
    const atom = (change: object) => (m: MoleculeObject) => ({ ...m, atoms: m.atoms.map((a, i) => i ? a : { ...a, ...change }) });
    const bond = (change: object) => (m: MoleculeObject) => ({ ...m, bonds: m.bonds.map((b, i) => i ? b : { ...b, ...change }) }) as MoleculeObject;
    expect(ask(m => m)).toBe("double");
    expect(ask(atom({ hydrogenCount: 3 }))).toBe("C1 has a stated hydrogen count");
    expect(ask(m => ({ ...m, rotation: 20 }))).toMatch(/tilted/);
    expect(ask(bond({ display: { bondStyle: "dashed" } }))).toMatch(/dative|hydrogens/);
    expect(ask(bond({ order: "aromatic" }))).toMatch(/aromatic|Kekul/);
    expect(ask(bond({ order: "hydrogen" }))).toMatch(/hydrogen bond|pieces/);
    expect(ask(bond({ display: { bondStyle: "wedge" } }))).toBe("double");
    expect(ask(bond({ display: { bondStyle: "bold" } }))).toBe("double");
    expect(ask(m => ({ ...m, id: "x", bonds: m.bonds.slice(1) }))).toMatch(/pieces|bond is not/);
  });

  it("refuses a mark on a sulfur, phosphorus, selenium or arsenic end only", async () => {
    const { molecule, shape: cone } = await model(line("C", "P", "C"), chain(3));
    // The cone hydrogens know no phosphorus: its one by hand.
    const shape: EditShape = { ...cone, hydrogens: Float64Array.from([...cone.hydrogens, 1.3, 0.75, 1.4]), hydrogenParents: [...cone.hydrogenParents, 1] };
    const marked = (from: number) => ({ ...molecule, bonds: molecule.bonds.map((b, k) => k === 1
      ? { ...b, fromAtomId: molecule.atoms[from]!.id, toAtomId: molecule.atoms[from === 1 ? 2 : 1]!.id, display: { bondStyle: "wedge" as const } } : b) });
    expect(nextBondOrder(marked(1), shape, bondId(molecule, 0))).toEqual({ status: "refused", reason: "P2 carries a wedge or hashed bond" });
    expect(nextBondOrder(marked(2), shape, bondId(molecule, 0))).toMatchObject({ order: "double" });
  });

  it("says cis, trans or either only where that is certain", async () => {
    const butane = (turn: number) => model(line("C", "C", "C", "C"), chain(4), turnedButane(turn));
    expect(await next(butane(180), 1)).toMatchObject({ side: "trans" });
    expect(await next(butane(60), 1)).toMatchObject({ side: "cis" });
    expect(await next(butane(74), 1)).toMatchObject({ side: "cis" });
    expect(await next(butane(90), 1)).toMatchObject({ side: "either" });
    expect(await next(butane(106), 1)).toMatchObject({ side: "trans" });
    // Two equal groups at one end, and an end of the chain: no side.
    const methylbutane = await next(model([...line("C", "C", "C", "C"), ["C", 17, -30]], [...chain(4), [2, 5]]), 1);
    expect(methylbutane).toEqual({ status: "next", from: "single", order: "double" });
    expect(await next(butane(180), 0)).toEqual({ status: "next", from: "single", order: "double" });
  });

  it("refuses an allene or butatriene whose ends give it a side, and no plain one", async () => {
    const pentadiene = model(line("C", "C", "C", "C", "C"), chain(5, { 1: 2 }));
    expect(await next(pentadiene, 2)).toMatchObject({ status: "refused", reason: expect.stringMatching(/chain of double bonds/) });
    // Buta-1,2-diene: one end is CH2.
    expect(await next(model(line("C", "C", "C", "C"), chain(4, { 0: 2 })), 1)).toMatchObject({ order: "double" });
    expect(await next(model(line("C", "C", "C"), chain(3, { 0: 2, 1: 2 })), 0)).toMatchObject({ from: "double", order: "single" });
    const hexatriene = model(line("C", "C", "C", "C", "C", "C"), chain(6, { 1: 2, 3: 2 }));
    expect(await next(hexatriene, 2)).toMatchObject({ status: "refused", reason: expect.stringMatching(/chain of double bonds/) });
    expect(await next(model(line("C", "C", "C", "C"), chain(4, { 0: 2, 2: 2 })), 1)).toMatchObject({ order: "double" });
  });
});

/** Four carbons with the middle torsion `turn` in degrees, 1.5 Å and 110 degrees. */
function turnedButane(turn: number): number[] {
  const [c, s, r] = [Math.cos(70 / DEG) * 1.5, Math.sin(70 / DEG) * 1.5, turn / DEG];
  return [-c, s, 0, 0, 0, 0, 1.5, 0, 0, 1.5 + c, s * Math.cos(r), s * Math.sin(r)];
}

describe("the ledger across a changed order", () => {
  const graph = (elements: string[], bonds: [number, number, string?][]) => editGraph(elements, bonds.map(([a, b, order = "single"]) => ({ a, b, order })));
  const names = (rows: ReadonlySet<string>) => [...rows].filter(row => !/^(center|nitrogen) /.test(row));

  it("ends only the changed bond's own rows", () => {
    // N-methylacetamide's heavy atoms: C0-C1(=O2)-N3-C4, a hydrogen on N3 (5).
    const bonds: [number, number, string?][] = [[0, 1], [1, 2, "double"], [1, 3], [3, 4], [3, 5]];
    const amide = graph(["C", "C", "O", "N", "C", "H"], bonds);
    const single = graph(["C", "C", "O", "N", "C", "H"], bonds.map(([a, b]) => [a, b]));
    expect(names(rowsEnded(amide, single, 1, 2, [])).sort()).toEqual(["amide C2-N4 at C5", "amide C2-N4 at H6", "double bond C2-O3"]);
    // The bond beyond the nitrogen takes its hydrogen: that row only, the other stays to be compared.
    expect(names(rowsEnded(amide, amide, 3, 4, [5]))).toEqual(["amide C2-N4 at H6"]);
    // The methyl on the carbonyl is no part of the amide.
    expect(names(rowsEnded(amide, amide, 0, 1, []))).toEqual([]);
    const row = new Map([["amide C2-N4 at C5", "cis"], ["center C1", "+"]] as const);
    expect(ledgerChange(row, new Map([["center C1", "+"]]), rowsEnded(amide, single, 1, 2, []))).toBeUndefined();
    expect(ledgerChange(row, new Map([["center C1", "-"]]), rowsEnded(amide, single, 1, 2, []))).toMatch(/center C1 would change/);
    expect(ledgerChange(row, new Map([["center C1", "+"]]), rowsEnded(amide, amide, 0, 1, []))).toMatch(/amide|can't tell/);
  });

  it("ends a double bond that becomes part of an allene, and an allene that loses a double bond", () => {
    const elements = ["C", "C", "C", "H", "H", "H", "H"];
    const ends: [number, number, string?][] = [[0, 3], [0, 4], [2, 5], [2, 6]];
    const [diene, allene] = [graph(elements, [[0, 1, "double"], [1, 2], ...ends]), graph(elements, [[0, 1, "double"], [1, 2, "double"], ...ends])];
    expect(names(rowsEnded(diene, allene, 1, 2, []))).toEqual(["double bond C1-C2"]);
    expect(names(rowsEnded(allene, diene, 1, 2, []))).toEqual(["axis C1-C3"]);
    // A conjugated double bond keeps its own row.
    const far = (order: string) => graph(["C", "C", "C", "C"], [[0, 1, "double"], [1, 2], [2, 3, order]]);
    expect(names(rowsEnded(far("double"), far("single"), 2, 3, []))).toEqual(["double bond C3-C4"]);
  });

  it("names a hydrogen by its old number whatever went before it", () => {
    const amine = graph(["C", "N", "O", "H", "H"], [[0, 1], [0, 2, "double"], [1, 3], [1, 4]]);
    const shape = [0, 0, 0, 1.4, 0, 0, -0.7, 1, 0, 2, 0.9, 0, 2, -0.9, 0];
    expect([...sides(amine, shape, i => i > 2 ? i + 2 : i).keys()]).toEqual(["amide C1-N2 at H6", "amide C1-N2 at H7"]);
  });
});

describe("atomClasses", () => {
  it("tells different groups apart, and no equal ones, whichever way a ring's double bonds are drawn", () => {
    const seeds = (count: number) => Array<string>(count).fill("C");
    const chainOf = (count: number) => editGraph(seeds(count), Array.from({ length: count - 1 }, (_, a) => ({ a, b: a + 1, order: "single" })));
    const five = atomClasses(chainOf(5), seeds(5));
    expect(five[0]).toBe(five[4]);
    expect(five[1]).toBe(five[3]);
    expect(new Set(five).size).toBe(3);
    const benzene = editGraph(seeds(7), [...Array.from({ length: 6 }, (_, a) => ({ a, b: (a + 1) % 6, order: a % 2 ? "single" : "double" })), { a: 0, b: 6, order: "single" }]);
    const classes = atomClasses(benzene, seeds(7));
    expect(classes[1]).toBe(classes[5]);
    expect(classes[1]).not.toBe(classes[2]);
  });
});

/** 2-pentene's skeleton with an ethyl branch, a wedge and a ring hung on it: 1-2(-7)-3-4(-6)-5, the ring on 5. */
const branched = () => drawn(
  [["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["C", 51, -10], ["C", 68, 0], ["O", 51, -30], ["F", 17, -30], ["C", 85, -10], ["C", 85, 10]],
  [[1, 2], [2, 3], [3, 4], [4, 5], [4, 6, 1, 1], [2, 7], [5, 8, 2], [8, 9], [9, 5]]);

describe("the mirrored drawing", () => {
  it("mirrors the smaller side, changes its wedges for hashed bonds and leaves the rest to the digit", () => {
    const before = branched();
    const over = bondId(before, 1);
    const after = mirroredOver(before, over) as MoleculeObject;
    const [p, q] = [before.atoms[1]!, before.atoms[2]!];
    before.atoms.forEach((atom, i) => {
      const now = after.atoms[i]!;
      if (![0, 6].includes(i)) return expect(now).toEqual(atom);
      // As far from both ends of the bond, on its other side.
      for (const end of [p, q]) expect(Math.hypot(now.x - end.x, now.y - end.y)).toBeCloseTo(Math.hypot(atom.x - end.x, atom.y - end.y), 8);
      expect(Math.hypot(now.x - atom.x, now.y - atom.y)).toBeGreaterThan(10);
    });
    expect(after.bonds).toEqual(before.bonds);
    expect(mirrorProblem(before, { molecule: after, over: [over] })).toBeUndefined();
    // The other side holds the wedge: something holds on to an atom of the smaller one.
    const held = mirroredOver(before, over, atoms => atoms.has(before.atoms[0]!.id)) as MoleculeObject;
    expect(held.atoms[0]).toEqual(before.atoms[0]);
    expect(held.atoms[5]).not.toEqual(before.atoms[5]);
    expect(held.bonds[4]!.display?.bondStyle).toBe("hashed");
    expect(mirrorProblem(before, { molecule: held, over: [over] })).toBeUndefined();
  });

  it("changes a wedge on the bond itself with the side of its narrow end, and a second line's side", () => {
    const base = branched();
    const before: MoleculeObject = { ...base, bonds: base.bonds.map((bond, k) => k === 1 ? { ...bond, display: { bondStyle: "wedge" } }
      : k === 6 ? { ...bond, display: { doubleBondSide: "left" } } : bond) };
    const near = mirroredOver(before, bondId(before, 1)) as MoleculeObject;
    expect(near.bonds[1]!.display?.bondStyle).toBe("hashed");
    const far = mirroredOver(before, bondId(before, 1), atoms => atoms.has(before.atoms[0]!.id)) as MoleculeObject;
    expect(far.bonds[1]!.display?.bondStyle).toBe("wedge");
    expect([near, far].map(m => m.bonds[6]!.display?.doubleBondSide)).toEqual(["left", "right"]);
  });

  it("refuses a bond in a ring, two sides held, and atoms a superatom names", () => {
    const before = branched();
    expect(mirroredOver(before, bondId(before, 7))).toMatchObject({ reason: expect.stringMatching(/ring/) });
    expect(mirroredOver(before, bondId(before, 1), () => true)).toMatchObject({ reason: expect.stringMatching(/left behind/) });
    const group = { ...before, superatoms: [{ label: "X", atomIds: [before.atoms[6]!.id], attachmentPoints: [] }] } as unknown as MoleculeObject;
    expect((mirroredOver(group, bondId(before, 1)) as MoleculeObject).atoms[6]).toEqual(before.atoms[6]);
  });

  describe("a zinc complex", () => {
    /** Heptylamine on Zn(2+) by its nitrogen alone (N1 to C8, the chain a zigzag), with three waters. */
    const heptylamine = () => {
      const d = new ZincDrawing();
      const chain = ["N", "C", "C", "C", "C", "C", "C", "C"].map((element, i) => d.atom({ element, x: 26 * i, y: i % 2 ? 85 : 100 }));
      chain.slice(1).forEach((atom, i) => d.bond(chain[i]!, atom));
      const zinc = d.atom({ element: "Zn", x: -10, y: 135, formalCharge: 2 });
      d.dative(chain[0]!, zinc);
      for (const [x, y] of [[-40, 150], [-30, 108], [12, 150]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
      return d.molecule("zinc-heptylamine");
    };
    const datives = (molecule: MoleculeObject) => zincDativeBonds(molecule).map(({ donorAtomId, zincAtomId }) => {
      const [a, b] = [donorAtomId, zincAtomId].map(id => molecule.atoms.find(atom => atom.id === id)!);
      return Math.hypot(a!.x - b!.x, a!.y - b!.y);
    });

    it("turns with its ligand where one donor holds it: every dative bond keeps its length, whichever side moves", () => {
      const before = heptylamine();
      const over = bondId(before, 2);
      const far = new Set(before.atoms.slice(4, 8).map(atom => atom.id));
      // The smaller side is the chain's far end; with that held, the donor's side moves, the zinc and its waters with it.
      for (const referred of [undefined, (atoms: ReadonlySet<string>) => [...atoms].some(id => far.has(id))]) {
        const after = mirroredOver(before, over, referred) as MoleculeObject;
        expect(after.atoms, "a drawing, not a reason").toBeDefined();
        datives(after).forEach((length, i) => expect(length).toBeCloseTo(datives(before)[i]!, 8));
        expect(after.atoms.filter((atom, i) => atom.x !== before.atoms[i]!.x || atom.y !== before.atoms[i]!.y).length).toBeGreaterThan(0);
        expect(mirrorProblem(before, { molecule: after, over: [over] })).toBeUndefined();
      }
      const turned = mirroredOver(before, over, atoms => [...atoms].some(id => far.has(id))) as MoleculeObject;
      expect(turned.atoms.slice(8).map((atom, i) => atom.x !== before.atoms[8 + i]!.x || atom.y !== before.atoms[8 + i]!.y)).toEqual([true, true, true, true]);
      expect(turned.atoms.slice(4, 8)).toEqual(before.atoms.slice(4, 8));
    });

    it("leaves the zinc on its atoms where it closes a ring with the bond, drawn across", () => {
      const before = zincHexanediamine();
      const zinc = before.atoms.findIndex(atom => atom.element === "Zn");
      const chain = before.bonds.filter(bond => bond.display?.bondStyle !== "dashed");
      expect(chain.length).toBeGreaterThan(3);
      for (const { id } of chain) {
        const after = mirroredOver(before, id) as MoleculeObject;
        expect(after.atoms, id).toBeDefined();
        expect(after.atoms[zinc]).toEqual(before.atoms[zinc]);
        expect(mirrorProblem(before, { molecule: after, over: [id] }), id).toBeUndefined();
      }
    });
  });

  it("mirrorProblem finds an atom, a charge, a mark, a bond or a hydrogen changed besides, and the wrong bond", () => {
    const before = branched();
    const over = [bondId(before, 1)];
    const good = mirroredOver(before, over[0]!) as MoleculeObject;
    const problem = (change: (m: MoleculeObject) => MoleculeObject, bonds: readonly string[] = over) => mirrorProblem(before, { molecule: change(good), over: bonds });
    const atom = (k: number, more: object) => (m: MoleculeObject) => ({ ...m, atoms: m.atoms.map((a, i) => i === k ? { ...a, ...more } : a) });
    const bond = (k: number, more: object) => (m: MoleculeObject) => ({ ...m, bonds: m.bonds.map((b, i) => i === k ? { ...b, ...more } : b) }) as MoleculeObject;
    expect(problem(m => m)).toBeUndefined();
    for (const change of [atom(4, { x: before.atoms[4]!.x + 0.01 }), atom(0, { x: before.atoms[0]!.x, y: before.atoms[0]!.y }), atom(3, { formalCharge: 1 }),
      atom(2, { hydrogenCount: 1 }), bond(4, { display: { bondStyle: "hashed" } }), bond(4, { display: undefined }), bond(0, { order: "double" }),
      (m: MoleculeObject) => ({ ...m, bonds: m.bonds.slice(1) })]) expect(problem(change)).toMatch(/more than the mirrored side/);
    expect(problem(m => m, [bondId(before, 2)])).toMatch(/more than/);
    expect(problem(m => m, [bondId(before, 7)])).toMatch(/ring/);
    expect(problem(m => m, [])).toMatch(/no bond/);
    expect(problem(m => m, [over[0]!, over[0]!])).toMatch(/twice/);
    expect(problem(m => m, ["none"])).toMatch(/can't be mirrored/);
  });
});

describe("declaredChange of a changed bond", () => {
  const declared = (molecule: MoleculeObject, more: Partial<NonNullable<DeclaredChange["changedBond"]>> = {}): DeclaredChange =>
    ({ addedCarbons: [], addedBonds: [], changedBond: { id: bondId(molecule, 1), order: "double", either: false, marksGone: [], ...more } });

  it("passes exactly the order the app's function draws, and refuses all else", async () => {
    // A wedge from the changed bond's end, another from the atom beyond.
    const before = drawn([...line("C", "C", "C", "C", "C"), ["F", 17, -30], ["O", 51, -30]], [...chain(5), [2, 6, 1, 1], [4, 7, 1, 1]]);
    const shape = await coneShape(before, [...zigzag(5), 1.26, 1.8, 1.2, 3.78, 1.8, 1.2]);
    const { tools } = fakeTools();
    // C2 is a center by its wedge: the mark has to go.
    let reads = 0;
    tools.checkStereo = async () => ({ check: () => undefined, centers: new Set(reads++ ? [before.atoms[3]!.id] : [before.atoms[1]!.id, before.atoms[3]!.id]), doubles: new Set() });
    const result = await setBondOrder({ molecule: before, shape, bondId: bondId(before, 1), tools });
    if (result.status !== "set") throw new Error(result.reason);
    const gone = [bondId(before, 4)];
    expect(result.declared).toEqual(declared(before, { marksGone: gone }));
    expect(result.molecule.bonds.map(bond => bond.display?.bondStyle)).toEqual([undefined, undefined, undefined, undefined, undefined, "wedge"]);
    const problem = (change: (m: MoleculeObject) => MoleculeObject, what = result.declared) => declaredChange(before, change(result.molecule), what);
    const atom = (k: number, more: object) => (m: MoleculeObject) => ({ ...m, atoms: m.atoms.map((a, i) => i === k ? { ...a, ...more } : a) });
    const bond = (k: number, more: object) => (m: MoleculeObject) => ({ ...m, bonds: m.bonds.map((b, i) => i === k ? { ...b, ...more } : b) }) as MoleculeObject;
    expect(problem(m => m)).toBeUndefined();
    // A second bond, a charge, a stated hydrogen, a moved atom.
    expect(problem(bond(3, { order: "double" }))).toMatch(/bond bond_004 changed/);
    expect(problem(atom(1, { formalCharge: 1 }))).toMatch(/atom_002 changed/);
    expect(problem(atom(2, { hydrogenCount: 3 }))).toMatch(/atom_003 changed/);
    expect(problem(atom(4, { x: before.atoms[4]!.x + 0.1 }))).toMatch(/atom_005 changed/);
    // Marks: one not declared, one declared that stays, one declared at another atom, one on no marked bond.
    expect(problem(bond(5, { display: undefined }))).toMatch(/bond_006 changed/);
    expect(problem(bond(4, { display: { bondStyle: "wedge" } }))).toMatch(/bond_005 changed: more than its mark/);
    expect(problem(bond(5, { display: undefined }), declared(before, { marksGone: [...gone, bondId(before, 5)] }))).toMatch(/not one of the edited bond's ends/);
    expect(problem(m => m, declared(before, { marksGone: [...gone, bondId(before, 0)] }))).toMatch(/no mark to lose/);
    expect(problem(m => m, declared(before))).toMatch(/bond_005 changed/);
    // The bond itself: another order, "either" on one side only, its ends turned round, a style it never had.
    expect(problem(bond(1, { order: "triple" }))).toMatch(/its order is triple/);
    expect(problem(m => m, declared(before, { order: "triple", marksGone: gone }))).toMatch(/its order is double/);
    expect(problem(bond(1, { stereo: "either" }))).toMatch(/stated as unknown/);
    expect(problem(m => m, declared(before, { either: true, marksGone: gone }))).toMatch(/not stated as unknown/);
    expect(problem(m => bond(1, { fromAtomId: m.bonds[1]!.toAtomId, toAtomId: m.bonds[1]!.fromAtomId })(m))).toMatch(/ends or other fields/);
    expect(problem(bond(1, { display: { bondStyle: "bold" } }))).toMatch(/its bondStyle changed/);
    expect(problem(bond(1, { display: { doubleBondSide: "center" } }))).toBeUndefined();
    expect(problem(m => m, { ...result.declared, changedBond: { ...result.declared.changedBond!, id: "none" } })).toMatch(/not in the molecule/);
    expect(problem(m => m, { addedCarbons: [], addedBonds: [] })).toMatch(/bond_002 changed/);
    // Another double bond opened: only when declared, only its side, and no single bond.
    const diene = { ...before, bonds: before.bonds.map((each, k) => k === 3 ? { ...each, order: "double" as const } : each) };
    const opens = (more: object, k = 3, opened = [bondId(before, k)]) =>
      declaredChange(diene, bond(k, more)({ ...result.molecule, bonds: result.molecule.bonds.map((each, i) => i === 3 ? diene.bonds[3]! : each) }), declared(before, { marksGone: gone, ...(opened.length ? { opened } : {}) }));
    // A terminal double bond has no side to be opened.
    expect(opens({ stereo: "either" })).toMatch(/side was there before/);
    expect(opens({ stereo: "either" }, 3, [])).toMatch(/bond_004 changed/);
    expect(opens({})).toMatch(/more than its side/);
    expect(opens({ stereo: "either", display: { bondStyle: "bold" } })).toMatch(/more than its side/);
    expect(opens({ stereo: "either" }, 0)).toMatch(/more than its side/);
    expect(opens({ stereo: "either" }, 3, [bondId(before, 1)])).toMatch(/not on another bond|bond_004 changed/);
  });

  it("keeps a bold bond bold, as the flat drawing does", async () => {
    const { molecule, shape } = await model(line("C", "C", "C"), chain(3));
    const bold = { ...molecule, bonds: molecule.bonds.map(bond => ({ ...bond, display: { bondStyle: "bold" as const, depthWeight: 0.5 } })) };
    for (const order of ["double", "triple"] as const) {
      const result = await setBondOrder({ molecule: bold, shape, bondId: bondId(bold, 0), order, tools: fakeTools().tools });
      if (result.status !== "set") throw new Error(result.reason);
      expect(result.molecule.bonds[0]!.display?.bondStyle, order).toBe("bold");
      expect(declaredChange(bold, result.molecule, result.declared)).toBeUndefined();
    }
  });
});

describe("the start shape", () => {
  const start = async (molecule: MoleculeObject, shape: EditShape, k: number, more: Partial<SetBondOrderInput> = {}) => {
    const result = await setBondOrder({ molecule, shape, bondId: bondId(molecule, k), tools: fakeTools().tools, ...more });
    if (result.status !== "set") throw new Error(result.reason);
    return result;
  };
  const angle = (full: ArrayLike<number>, i: number, j: number, k: number) =>
    Math.acos(dot(unit(sub(at(full, i), at(full, j))), unit(sub(at(full, k), at(full, j))))) * DEG;

  it("moves the smaller side along the bond, turned flat, and nothing else; the hydrogens of the ends flat", async () => {
    const atoms = line("C", "C", "C", "C", "C");
    const molecule = drawn(atoms, chain(5));
    const shape = await coneShape(molecule, [...turnedButane(50), 3.4, 2.4, 1.6]);
    const result = await start(molecule, shape, 1);
    const [was, now] = [whole(shape), whole(result.shape)];
    // C1 and C2 are the smaller side: the other three carbons and their untouched hydrogens stay to the digit.
    for (const i of [2, 3, 4]) expect(at(now, i)).toEqual(at(was, i));
    const kept = shape.hydrogenParents.flatMap((_, h) => result.gone.includes(h) ? [] : [h]);
    expect(result.gone.map(h => shape.hydrogenParents[h])).toEqual([1, 2]);
    expect(result.shape.hydrogenParents).toEqual(kept.map(h => shape.hydrogenParents[h]));
    kept.forEach((h, k) => { if (shape.hydrogenParents[h]! > 2) expect(at(now, 5 + k)).toEqual(at(was, 5 + h)); });
    expect(dist(now, 1, 2)).toBeCloseTo(1.34, 6);
    expect(Math.abs(dihedral(now, 0, 1, 2, 3)) * DEG).toBeLessThan(0.01);
    // Both ends flat: the hydrogen in the plane, half-way round.
    for (const [end, other, beyond] of [[1, 2, 0], [2, 1, 3]] as const) {
      const h = 5 + result.shape.hydrogenParents.indexOf(end);
      expect(Math.abs(dihedral(now, h, end, other, beyond === 0 ? 3 : 0)) * DEG).toBeCloseTo(180, 1);
      expect(angle(now, h, end, other)).toBeCloseTo(angle(now, h, end, beyond), 1);
      expect(dist(now, h, end)).toBeCloseTo(1.09, 6);
    }
    expect(result.declared.changedBond).toMatchObject({ order: "double", either: false });
  });

  it("puts the lone hydrogens of a triple bond's ends in line, and an ethene's four in one plane", async () => {
    const { molecule, shape } = await model(line("C", "C"), chain(2));
    const ethene = await start(molecule, shape, 0);
    const flat = whole(ethene.shape);
    expect(ethene.shape.hydrogenParents).toEqual([0, 0, 1, 1]);
    for (const [p, q] of [[2, 4], [2, 5], [3, 4], [3, 5]]) expect(Math.abs(Math.sin(dihedral(flat, p!, 0, 1, q!)))).toBeLessThan(1e-6);
    for (const [h, end] of [[2, 0], [3, 0], [4, 1], [5, 1]]) expect(angle(flat, h!, end!, 1 - end!)).toBeCloseTo(120, 4);
    const ethyne = await start(ethene.molecule, ethene.shape, 0);
    const straight = whole(ethyne.shape);
    expect(ethyne.shape.hydrogenParents).toEqual([0, 1]);
    for (const [h, end] of [[2, 0], [3, 1]]) expect(angle(straight, h!, end!, 1 - end!)).toBeCloseTo(180, 4);
    expect(dist(straight, 0, 1)).toBeCloseTo(1.2, 6);
    expect(drawnHydrogenCounts(ethyne.molecule)).toEqual([1, 1]);
    // And from ethane to ethyne at once, when asked.
    expect(whole((await start(molecule, shape, 0, { order: "triple" })).shape)).toHaveLength(12);
  });

  it("puts new hydrogens last, also on an atom in the middle, and places them itself without RDKit", async () => {
    const { molecule, shape } = await model(line("C", "C", "C"), chain(3, { 0: 2 }));
    const { tools } = fakeTools();
    for (const placeHydrogens of [tools.placeHydrogens!, async () => { throw new Error("no worker"); }, async () => ({ status: "failed" as const, message: "no" })]) {
      const result = await start(molecule, shape, 0, { order: "single", tools: { ...tools, placeHydrogens } });
      expect(shape.hydrogenParents).toEqual([0, 0, 1, 2, 2, 2]);
      expect(result.shape.hydrogenParents).toEqual([0, 0, 1, 2, 2, 2, 0, 1]);
      expect(result.gone).toEqual([]);
      const full = whole(result.shape);
      for (let h = 0; h < 8; h++) expect(dist(full, 3 + h, result.shape.hydrogenParents[h]!)).toBeCloseTo(1.09, 2);
      for (let h = 0; h < 8; h++) for (let k = 0; k < h; k++) expect(dist(full, 3 + h, 3 + k)).toBeGreaterThan(1.3);
    }
  });

  it("openPlaces gives tetrahedral and flat places, also beside two neighbors in line", () => {
    const between = (places: ReturnType<typeof openPlaces>) => angle([...places[0]!, 0, 0, 0, ...places[1]!], 0, 1, 2);
    const full = Float64Array.from([0, 0, 0, 1.5, 0, 0, -1.5, 0, 0]);
    expect(between(openPlaces(full, 0, [1], 3, false))).toBeCloseTo(109.47, 1);
    expect(between(openPlaces(full, 0, [1], 2, true))).toBeCloseTo(120, 4);
    expect(between(openPlaces(full, 0, [1, 2], 2, false))).toBeCloseTo(109.47, 1);
    const [one] = openPlaces(full, 0, [1, 2], 1, true);
    expect(Math.hypot(...one!)).toBeCloseTo(1.09, 6);
    expect(one![0]).toBeCloseTo(0, 6);
  });

  it("sets the ends of a chain of double bonds square, or flat, as they started", () => {
    const allene = editGraph(["C", "C", "C", "C", "C"], [{ a: 0, b: 1, order: "single" }, { a: 1, b: 2, order: "double" }, { a: 2, b: 3, order: "double" }, { a: 3, b: 4, order: "single" }]);
    const shape = (turn: number) => Float64Array.from([-0.7, 1.2, 0, 0, 0, 0, 1.3, 0, 0, 2.6, 0, 0, 3.3, 1.2 * Math.cos(turn / DEG), 1.2 * Math.sin(turn / DEG)]);
    const run = [[1, 2, 3]];
    for (const [had, now, kept] of [[80, 5, 90], [80, -20, 90], [-60, -10, -90], [-60, -90, -90]] as const) {
      const out = squaredRuns(allene, run, shape(had), shape(now));
      expect(dihedral(out, 0, 1, 3, 4) * DEG).toBeCloseTo(kept, 6);
      expect(dist(out, 3, 4)).toBeCloseTo(dist(shape(now), 3, 4), 6);
    }
    expect(squaredRuns(allene, [], shape(80), shape(5))).toEqual(shape(5));
  });

  it("turns the hydrogens of a bare end between the other end's neighbors, by the shorter way", () => {
    for (const [turn, end] of [[0, 60], [40, 60], [100, 60], [130, 180], [-10, -60]] as const) {
      const full = Float64Array.from(turnedButane(turn));
      const [now] = staggered(full, 2, 1, [at(full, 3)], [at(full, 0)]);
      expect(dihedral([...full.slice(0, 9), ...now!], 0, 1, 2, 3) * DEG, `${turn}`).toBeCloseTo(end, 6);
      expect(dist([...at(full, 2), ...now!], 0, 1)).toBeCloseTo(1.5, 6);
    }
  });

  it("shownSide needs every pair to agree, and a direction to read", () => {
    const at4 = (turn: number) => turnedButane(turn);
    expect([0, 74.9, 75.1, 104.9, 105.1, 180].map(turn => shownSide(at4(turn), 1, 2, [0], [3]))).toEqual([1, 1, undefined, undefined, -1, -1]);
    // Two on one end: opposite each other, or not.
    const pair = (turn: number, other: number) => [...at4(turn), ...at4(other).slice(9)];
    expect(shownSide(pair(170, 10), 1, 2, [0], [3, 4])).toBe(-1);
    expect(shownSide(pair(170, 10), 1, 2, [0], [4, 3])).toBe(1);
    expect(shownSide(pair(60, -60), 1, 2, [0], [3, 4])).toBeUndefined();
    expect(shownSide([-1.5, 0, 0, 0, 0, 0, 1.2, 0, 0, 2.7, 0, 0], 1, 2, [0], [3])).toBeUndefined();
  });
});

describe("setBondOrder on a fake engine", () => {
  const butane = () => model(line("C", "C", "C", "C"), chain(4), turnedButane(170));
  const run = async (more: Partial<SetBondOrderInput> = {}) => {
    const { molecule, shape } = await butane();
    return setBondOrder({ molecule, shape, bondId: bondId(molecule, 0), tools: fakeTools().tools, settle: true, timeLimitMs: 400, ...more });
  };
  const taken = async (more: Partial<SetBondOrderInput> = {}) => {
    const result = await run(more);
    if (result.status !== "set") throw new Error(result.reason);
    return result;
  };
  const engine = (options: Parameters<typeof fakeEngineTransport>[0]) => ({ ...fakeTools().tools, transport: () => fakeEngineTransport(options).transport });

  it("shows the accepted start once, keeps the settled shape and closes its session", async () => {
    const { tools, fakes } = fakeTools();
    const onStart = vi.fn();
    const result = await taken({ tools, onStart });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart.mock.calls[0]![0]).toEqual({ molecule: result.molecule, shape: result.shape });
    expect(result).toMatchObject({ order: "double", resting: true, settleOn: false });
    expect(result.side).toBeUndefined();
    expect(result.settled!.drawn).not.toEqual(result.shape.drawn);
    expect(fakes).toHaveLength(1);
    expect(fakes[0]!.stopped).toBe(true);
  });

  it("takes the order when the engine can't start, never answers, or answers no step, and says so", async () => {
    const silent = (request: { type: string }, messages: unknown[]) => { if (request.type === "optimizeStep") messages.length = 0; };
    for (const options of [{ startThrows: true }, { startNeverAnswers: true }, { change: silent }]) {
      const result = await taken({ tools: engine(options), timeLimitMs: 250 });
      expect(result).toMatchObject({ order: "double", note: "engine", resting: false, settleOn: false });
      expect(result.settled).toEqual(result.shape);
      expect(result.molecule.bonds[0]!.order).toBe("double");
    }
  });

  it("goes round and round on an engine that never works, with no refusal but chemistry's", async () => {
    let { molecule, shape } = await butane();
    const orders: string[] = [];
    for (let click = 0; click < 9; click++) {
      const result = await setBondOrder({ molecule, shape, bondId: bondId(molecule, click < 6 ? 0 : 1), tools: engine({ startThrows: true }), settle: true, timeLimitMs: 400 });
      if (result.status !== "set") throw new Error(`${click}: ${result.reason}`);
      orders.push(result.order);
      ({ molecule } = result);
      shape = result.settled!;
    }
    expect(orders).toEqual(["double", "triple", "single", "double", "triple", "single", "double", "triple", "single"]);
  });

  it("keeps only a right shape: never one on the wrong side, or with atoms on top of each other", async () => {
    // The strict check fails every settled shape; only the start passes.
    let checks = 0;
    const strict: DrawingStereo = { check: () => ++checks > 2 ? "the stereocenter at C2 would invert" : undefined, centers: new Set(), doubles: new Set() };
    const wrong = await taken({ tools: { ...fakeTools().tools, checkStereo: async () => strict } });
    expect(wrong).toMatchObject({ note: "engine", settleOn: false });
    expect(wrong.settled).toEqual(wrong.shape);
    const crushed = await taken({ tools: engine({ change: (request, messages) => {
      if (request.type !== "optimizeStep") return;
      for (const message of messages) if (message.coords3dByAtomId) message.coords3dByAtomId = Object.fromEntries(Object.keys(message.coords3dByAtomId).map(id => [id, { x: 0, y: 0, z: 0 }]));
    } }) });
    expect(crushed).toMatchObject({ note: "engine" });
    expect(crushed.settled).toEqual(crushed.shape);
  });

  it("keeps no shape that turned a center over, also one the drawing leaves open", async () => {
    // The engine answers with mirror images: every length and angle right, the center at C2 the other way round.
    const mirroring = engine({ change: (request, messages) => {
      if (request.type !== "optimizeStep") return;
      for (const message of messages) if (message.coords3dByAtomId) {
        message.coords3dByAtomId = Object.fromEntries(Object.entries(message.coords3dByAtomId as Record<string, { x: number; y: number; z: number }>).map(([id, { x, y, z }]) => [id, { x, y, z: -z }]));
      }
    } });
    const { molecule, shape } = await model([...line("C", "C", "C", "C"), ["F", 17, -30]], [...chain(4), [2, 5]], [...turnedButane(60), 0.4, -0.7, 1.1]);
    const center = (at: EditShape, now = molecule) => sides(engineMolecule(now, at.hydrogenParents).graph, whole(at)).get("center C2");
    expect(center(shape)).toMatch(/[+-]/);
    const result = await setBondOrder({ molecule, shape, bondId: bondId(molecule, 2), tools: mirroring, settle: true, timeLimitMs: 400 });
    if (result.status !== "set") throw new Error(result.reason);
    expect(center(result.settled!, result.molecule)).toBe(center(shape));
    expect(result).toMatchObject({ order: "double", note: "engine", settleOn: false });
  });

  it("ends at a cancel, before the gate and while it settles, and only the clock lets the page settle on", async () => {
    expect(await run({ signal: AbortSignal.abort() })).toEqual({ status: "refused", reason: "the edit was canceled" });
    const abort = new AbortController();
    expect(await run({ signal: abort.signal, onStart: () => abort.abort() })).toEqual({ status: "refused", reason: "the edit was canceled" });
    const unsettled = engine({ change: (request, messages) => {
      if (request.type !== "optimizeStep") return;
      for (const message of messages) if (message.result) message.result = { ...message.result as object, settled: false, stopReason: undefined };
    } });
    const clock = await run({ tools: unsettled, timeLimitMs: 200 });
    if (clock.status !== "set") throw new Error(clock.reason);
    expect([clock.resting, clock.settleOn]).toEqual([false, clock.note !== "engine"]);
  });

  it("lets a defect in onStart or in a check past the gate surface", async () => {
    await expect(run({ onStart: () => { throw new TypeError("a defect in onStart"); } })).rejects.toThrow("a defect in onStart");
    let checks = 0;
    const broken: DrawingStereo = { check: () => { if (++checks > 2) throw new TypeError("a defect in the check"); return undefined; }, centers: new Set(), doubles: new Set() };
    await expect(run({ tools: { ...fakeTools().tools, checkStereo: async () => broken } })).rejects.toThrow("a defect in the check");
  });

  it("is not kept by a double bond elsewhere that a failed engine left between its sides", async () => {
    // 2-Hexene's own double bond at 90 degrees; the last bond is changed.
    const { molecule } = await model(line("C", "C", "C", "C", "C", "C"), chain(6, { 1: 2 }));
    const shape = await coneShape(molecule, [...turnedButane(90), 4, 0.5, 1.9, 5, 1.2, 2.8]);
    const row = (now: MoleculeObject, at: EditShape) => sides(engineMolecule(now, at.hydrogenParents).graph, whole(at)).get("double bond C2-C3");
    expect(row(molecule, shape)).toBe("unreadable");
    const result = await setBondOrder({ molecule, shape, bondId: bondId(molecule, 4), tools: engine({ startThrows: true }), settle: true, timeLimitMs: 400 });
    expect(result).toMatchObject({ status: "set", order: "double", note: "engine" });
  });

  it("refuses an order asked for that does not fit, or that the bond has", async () => {
    expect(await run({ order: "single" })).toEqual({ status: "refused", reason: "the bond is single already" });
    const { molecule, shape } = await model(...isobutene);
    const ask = (order: "triple" | undefined) => setBondOrder({ molecule, shape, bondId: bondId(molecule, 0), order, tools: fakeTools().tools });
    expect(await ask("triple")).toEqual({ status: "refused", reason: "C2 already has all its bonds" });
    expect(await ask(undefined)).toMatchObject({ order: "single" });
  });
});

/** The tools of a fake engine whose settled frames are changed by `change`. */
const engineWith = (options: Parameters<typeof fakeEngineTransport>[0], more: Partial<EditTools> = {}): EditTools =>
  ({ ...fakeTools().tools, ...more, transport: () => fakeEngineTransport(options).transport });
const setBond = async (molecule: MoleculeObject, shape: EditShape, k: number, more: Partial<SetBondOrderInput> = {}) => {
  const result = await setBondOrder({ molecule, shape, bondId: bondId(molecule, k), tools: fakeTools().tools, settle: true, timeLimitMs: 400, ...more });
  if (result.status !== "set") throw new Error(result.reason);
  return result;
};
const nearest = (full: ArrayLike<number>) => {
  let least = Infinity;
  for (let i = 0; i < full.length / 3; i++) for (let j = i + 1; j < full.length / 3; j++) least = Math.min(least, dist(full, i, j));
  return least;
};

describe("a new double bond in a ring, on a fake engine", () => {
  /** A ring of seven carbons, 1.5 Å apart, alternately `rise` Å above and below its plane. */
  const puckered = (rise: number) => {
    const [atoms, bonds] = ring(7);
    const radius = 1.5 / (2 * Math.sin(Math.PI / 7));
    return model(atoms, bonds, Array.from({ length: 7 }, (_, k) => [radius * Math.cos(2 * Math.PI * k / 7), radius * Math.sin(2 * Math.PI * k / 7), k % 2 ? rise : -rise]).flat());
  };
  /** The torsion of C7-C1-C2-C3 across the new bond C1-C2, in degrees. */
  const twist = (full: ArrayLike<number>) => Math.abs(dihedral(full, 6, 0, 1, 2)) * DEG;

  it("starts flat from a puckered ring, moving the two ends and what hangs on them and nothing else", async () => {
    const { molecule, shape } = await puckered(0.5);
    expect(twist(whole(shape))).toBeGreaterThan(40);
    const result = await setBond(molecule, shape, 0);
    const [was, now] = [whole(shape), whole(result.shape)];
    expect(twist(now)).toBeLessThan(1);
    for (const i of [2, 3, 4, 5, 6]) expect(at(now, i)).toEqual(at(was, i));
  });

  it("keeps that start, and says so, when the engine only ever turns the bond", async () => {
    const { molecule, shape } = await puckered(0.5);
    const [c, d] = [molecule.atoms[2]!.id, molecule.atoms[6]!.id];
    // Every frame has the two neighbors 2.5 Å up and down: the ring's new bond twisted far past cis.
    const turning = engineWith({ change: (request, messages) => {
      if (request.type !== "optimizeStep") return;
      for (const message of messages) {
        const coords = message.coords3dByAtomId as Record<string, { x: number; y: number; z: number }> | undefined;
        if (coords?.[c] && coords[d]) { coords[c] = { ...coords[c], z: coords[c].z + 2.5 }; coords[d] = { ...coords[d], z: coords[d].z - 2.5 }; }
      }
    } });
    const result = await setBond(molecule, shape, 0, { tools: turning });
    expect(result).toMatchObject({ note: "engine", resting: false });
    expect(result.settled).toEqual(result.shape);
    expect(twist(whole(result.settled!))).toBeLessThan(1);
  });
});

describe("the hydrogens a lowered triple bond gives back, on a fake engine", () => {
  /** RDKit's answer with every hydrogen on one point, as it gives for a straight chain. */
  const onePoint: NonNullable<EditTools["placeHydrogens"]> = async (molfile, shape, signal) => {
    const answer = await coneHydrogens(molfile, shape, signal);
    return answer.status === "placed" ? { status: "placed", placement: { ...answer.placement, coords: new Float64Array(answer.placement.coords.length) } } : answer;
  };
  const butyne = () => model(line("C", "C", "C", "C"), chain(4, { 1: 3 }), [0, 0, 0, 1.46, 0, 0, 2.66, 0, 0, 4.12, 0, 0]);

  it("puts them at a bond's distance from their atoms and apart, where RDKit's lie on one point", async () => {
    const { molecule, shape } = await butyne();
    const result = await setBond(molecule, shape, 1, { tools: { ...fakeTools().tools, placeHydrogens: onePoint } });
    const full = whole(result.shape);
    expect(nearest(full)).toBeGreaterThan(1);
    result.shape.hydrogenParents.forEach((parent, h) => expect(dist(full, parent, 4 + h), `H${h}`).toBeCloseTo(1.09, 1));
  });

  it("keeps no two atoms on one point when the engine fails and the start stands", async () => {
    const { molecule, shape } = await butyne();
    const result = await setBond(molecule, shape, 1, { tools: engineWith({ startThrows: true }, { placeHydrogens: onePoint }) });
    expect(result).toMatchObject({ note: "engine" });
    expect(nearest(whole(result.settled!))).toBeGreaterThan(1);
  });
});

describe("a mark elsewhere or the clock never refuses a click", () => {
  it("keeps a wedge that means something only now when RDKit finds the model shows it, and takes it out when not", async () => {
    // 3-Fluoropentane's wedge at C3 has no meaning; with C1=C2 raised, C3 is a center and the wedge states one.
    const before = drawn([...line("C", "C", "C", "C", "C"), ["F", 34, 20]], [...chain(5), [3, 6, 1, 1]]);
    const shape = await coneShape(before, [...zigzag(5), 2.5, 2.2, 0.8]);
    for (const agrees of [true, false]) {
      const tools = fakeTools().tools;
      tools.checkStereo = async molecule => {
        const stated = molecule.bonds[0]!.order === "double" && molecule.bonds[4]!.display?.bondStyle !== undefined;
        return { check: () => stated && !agrees ? "the stereocenter at C3 would invert" : undefined, centers: new Set(stated ? [before.atoms[2]!.id] : []), doubles: new Set() };
      };
      const result = await setBond(before, shape, 0, { tools });
      expect(result.declared.changedBond!.marksGone).toEqual(agrees ? [] : [bondId(before, 4)]);
      expect(result.molecule.bonds[4]!.display?.bondStyle).toBe(agrees ? "wedge" : undefined);
      expect(result.markDropped).toBe(agrees ? undefined : true);
      expect(declaredChange(before, result.molecule, result.declared)).toBeUndefined();
    }
  });

  it("lets a wedge that stays a center keep its mark", async () => {
    const before = drawn([...line("C", "C", "C", "C", "C", "C"), ["F", 17, 20]], [...chain(6), [2, 7, 1, 1]]);
    const shape = await coneShape(before, [...zigzag(6), 1.26, 1.8, 1.2]);
    const tools = fakeTools().tools;
    const center = new Set([before.atoms[1]!.id]);
    tools.checkStereo = async () => ({ check: () => undefined, centers: center, doubles: new Set() });
    const result = await setBond(before, shape, 4, { tools });
    expect(result.declared.changedBond!.marksGone).toEqual([]);
    expect(result.molecule.bonds[5]!.display?.bondStyle).toBe("wedge");
  });

  const slow = (ms: number): EditTools => ({ ...fakeTools().tools, checkStereo: async () => {
    await new Promise(done => setTimeout(done, ms));
    return { check: () => undefined, centers: new Set(), doubles: new Set() };
  } });
  const butane = () => model(line("C", "C", "C", "C"), chain(4), turnedButane(170));

  it("takes the order when RDKit is slower than the settle's limit", async () => {
    const { molecule, shape } = await butane();
    for (const timeLimitMs of [10, 1, 0]) {
      expect(await setBond(molecule, shape, 0, { tools: slow(40), timeLimitMs }), `${timeLimitMs} ms`).toMatchObject({ order: "double" });
    }
  });

  it("ends a reading that never comes at a cancel, or only at its own limit", async () => {
    const { molecule, shape } = await butane();
    const never: EditTools = { ...fakeTools().tools, checkStereo: () => new Promise(() => undefined) };
    const input = { molecule, shape, bondId: bondId(molecule, 0), tools: never, timeLimitMs: 5 };
    const abort = new AbortController();
    let ended = false;
    const canceled = setBondOrder({ ...input, signal: abort.signal }).then(result => { ended = true; return result; });
    await new Promise(done => setTimeout(done, 100));
    expect(ended).toBe(false);
    abort.abort();
    expect(await canceled).toEqual({ status: "refused", reason: "the edit was canceled" });
    vi.useFakeTimers();
    try {
      const timed = setBondOrder(input);
      await vi.advanceTimersByTimeAsync(READING_LIMIT_MS + 1);
      expect(await timed).toEqual({ status: "refused", reason: "no answer in time" });
    } finally { vi.useRealTimers(); }
  });
});

describe("a mark elsewhere in declaredChange", () => {
  /** Why the mark of bond `mark` can't be declared gone beside the new order of bond `k`, or undefined. */
  function gone(before: MoleculeObject, k: number, order: "single" | "double", mark: number) {
    const after = { ...before, bonds: before.bonds.map((bond, i) => i === k ? { ...bond, order }
      : i === mark ? { ...bond, display: undefined } : bond) };
    return declaredChange(before, after, { addedCarbons: [], addedBonds: [], changedBond: { id: bondId(before, k), order, either: false, marksGone: [bondId(before, mark)] } });
  }

  it("never goes from a carbon whose four groups already differed", () => {
    // 3-Fluorohexane with its wedge at C3, C5-C6 raised far from it.
    const hexane = drawn([...line("C", "C", "C", "C", "C", "C"), ["F", 34, 20]], [...chain(6), [3, 7, 1, 1]]);
    expect(gone(hexane, 4, "double", 5)).toMatch(/may have stated nothing before/);
  });

  it("may go on an atom that has become a center, not on one that was surely one and stops", () => {
    // 3-Fluoropent-1-ene: C3 with C1=C2, F and an ethyl; raising C4-C5 gives it two vinyls.
    const pentene = (order: number) => drawn([...line("C", "C", "C", "C", "C"), ["F", 34, 20]], [...chain(5, { 0: 2, 3: order }), [3, 6, 1, 1]]);
    expect(gone(pentene(1), 3, "double", 4)).toMatch(/may have stated nothing before/);
    expect(gone(pentene(2), 3, "single", 4)).toBeUndefined();
  });

  it("may go wherever the atom was not surely a center: whether it has become one is not asked here again", () => {
    // 4,4-Diethyl-1-methylcyclohexane with a wedge to the methyl at C2: raising one ethyl makes C5, and so C2, a center.
    const atoms: Atoms = [["C", -40, 0], ["C", -20, 0], ["C", -10, -17], ["C", 10, -17], ["C", 20, 0], ["C", 10, 17], ["C", -10, 17],
      ["C", 40, -10], ["C", 55, -5], ["C", 40, 10], ["C", 55, 5]];
    const bonds: Bonds = [[2, 1, 1, 1], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 2], [5, 8], [8, 9], [5, 10], [10, 11]];
    const diethyl = drawn(atoms, bonds);
    expect(gone(diethyl, 8, "double", 0)).toBeUndefined();
    // C3=C4 raised: C2's two ring paths differ by themselves.
    expect(gone(diethyl, 2, "double", 0)).toBeUndefined();
    // Also where the graph alone sees no new center: RDKit answered that before the mark was declared.
    const vinyl = drawn(atoms, bonds.map((bond, k) => k === 8 ? [8, 9, 2] : bond) as Bonds);
    expect(gone(vinyl, 10, "double", 0)).toBeUndefined();
  });
});

describe("a mirrored double bond and an opened one", () => {
  it("mirrorProblem refuses a turn over a double bond with a stated side, and not over one without", () => {
    // E-2-hexene: turning C1 over C2=C3 states the Z compound.
    const hexene = drawn(line("C", "C", "C", "C", "C", "C"), chain(6, { 1: 2 }));
    const turnedHexene = mirroredOver(hexene, bondId(hexene, 1)) as MoleculeObject;
    expect(mirrorProblem(hexene, { molecule: turnedHexene, over: [bondId(hexene, 1)] })).toMatch(/double bond with a stated side/);
    // 3-Ethyl-2-pentene: C3 has two ethyls, so no side is stated and nothing is changed.
    const ethyl = drawn([...line("C", "C", "C", "C", "C"), ["C", 34, 20], ["C", 51, 30]], [...chain(5, { 1: 2 }), [3, 6], [6, 7]]);
    const turned = mirroredOver(ethyl, bondId(ethyl, 1)) as MoleculeObject;
    expect(mirrorProblem(ethyl, { molecule: turned, over: [bondId(ethyl, 1)] })).toBeUndefined();
  });

  it("declaredChange names as opened only a double bond that has its side because of the change", async () => {
    // Raising C5-C6 of 2-hexene says nothing of C2=C3, whose side was there before.
    const before = drawn(line("C", "C", "C", "C", "C", "C"), chain(6, { 1: 2 }));
    const shape = await coneShape(before, [...turnedButane(180), 4, 0.5, 1.9, 5, 1.2, 2.8]);
    const result = await setBond(before, shape, 4);
    const opened = (molecule: MoleculeObject, bonds: readonly number[], when: DeclaredChange) =>
      declaredChange(molecule, { ...result.molecule, bonds: result.molecule.bonds.map((bond, k) => bonds.includes(k) ? { ...bond, stereo: "either" as const } : bond) },
        { ...when, changedBond: { ...when.changedBond!, opened: bonds.map(k => bondId(molecule, k)) } });
    expect(opened(before, [1], result.declared)).toMatch(/side was there before the change/);
  });

  it("declaredChange accepts an opened bond that a broken run of double bonds leaves with a side", async () => {
    // Buta-1,2-diene with C1=C2 lowered: C2=C3 is a double bond of its own, with no side stated.
    const before = drawn([["C", 0, 0], ["C", 17, 0], ["C", 34, 0], ["C", 51, -10]], chain(4, { 0: 2, 1: 2 }));
    const shape = await coneShape(before, [0, 0, 0, 1.31, 0, 0, 2.62, 0, 0, 3.3, 1.2, 0]);
    const tools = fakeTools().tools;
    // RDKit reads C2=C3 as able to have a side only once C1=C2 is lowered.
    let reads = 0;
    tools.checkStereo = async () => ({ check: () => undefined, centers: new Set(), doubles: new Set(reads++ ? [bondId(before, 1)] : []) });
    const result = await setBond(before, shape, 0, { tools });
    expect(result.declared.changedBond!.opened).toEqual([bondId(before, 1)]);
    expect(declaredChange(before, result.molecule, result.declared)).toBeUndefined();
  });

  it("declaredChange accepts an opened bond whose groups the change made different", async () => {
    // 3-Ethyl-2-pentene's C3=C6 has two equal ethyls; C1=C2 raised, one is a vinyl and the bond has a side to be open.
    const before = drawn(line("C", "C", "C", "C", "C", "C", "C"), [[1, 2], [2, 3], [3, 4], [4, 5], [3, 6, 2], [6, 7]]);
    const shape = await coneShape(before, Array.from({ length: 7 }, (_, i) => [1.26 * i, i % 2 ? 0.89 : 0, 0]).flat());
    const result = await setBond(before, shape, 0);
    const [double] = [bondId(before, 4)];
    const open = (molecule: MoleculeObject) => ({ ...molecule, bonds: molecule.bonds.map(bond => bond.id === double ? { ...bond, stereo: "either" as const } : bond) });
    const declared = { ...result.declared, changedBond: { ...result.declared.changedBond!, opened: [double] } };
    expect(declaredChange(before, open(result.molecule), declared)).toBeUndefined();
  });
});

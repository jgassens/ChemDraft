// What the 3D edits know of zinc, without an engine or RDKit: a sound shape, a zinc that is kept, what is refused, and
// the one reading of a drawing without its dative bonds to zinc.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { twoZincCore, zincChlorideWithPyridines, zincWith, zincWithFourWaters, ZincDrawing } from "../zincTestKit";
import { withoutZincDativeBonds } from "../zinc";
import { ringPartnerRefusal } from "./closeRing";
import { engineMolecule, type EditShape } from "./editEngine";
import { transRing } from "./editInput";
import { coneShape, drawn } from "./editTestKit";
import { bondClickWords, editStatus } from "./editWords";
import { angleFloor, editGraph, soundShape, withoutDativeToZinc, type EditGraph, type Vec3 } from "./geometry";
import { sketchGrowth } from "./growCarbon";
import { ledgerChange, sides } from "./ledger";
import { nextBondOrder } from "./setBondOrder";
import { bondSided, classedGraph } from "./setBondOrderGroups";
import { ringBent, ringTwisted } from "./setBondOrderShape";
import { dativeDrop, holdsByDative, NO_LONE_PAIR, turnedFromZinc, ZINC_CHANGED, zincAtomRefusal, zincChange, zincEditProblem } from "./zincEdit";
import { zincDiamine, zincImine, zincWithWedge } from "./zincEditKit";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

/** The corners of a tetrahedron, then more directions: where partners stand in these made-up shapes. */
const CORNERS: Vec3[] = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
const OCTAHEDRON: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** Zn with a partner of each of `elements` at its length along its corner, and other atoms, unbound, where `others` says. */
function around(elements: string[], lengths: number[], corners: Vec3[] = CORNERS, others: [string, Vec3][] = []): { graph: EditGraph; shape: number[] } {
  return {
    graph: editGraph(["Zn", ...elements, ...others.map(([element]) => element)], elements.map((_, i) => ({ a: 0, b: i + 1, order: "single" }))),
    shape: [0, 0, 0, ...elements.flatMap((_, i) => { const c = corners[i]!, k = lengths[i]! / Math.hypot(...c); return c.map(v => v * k); }), ...others.flatMap(([, place]) => place)]
  };
}
const swapped = (shape: readonly number[], i: number, j: number) => {
  const out = [...shape];
  for (let axis = 0; axis < 3; axis++) [out[3 * i + axis], out[3 * j + axis]] = [shape[3 * j + axis]!, shape[3 * i + axis]!];
  return out;
};

describe("a sound shape with zinc", () => {
  it.each([
    ["O", [1.83, 1.96, 2.16], [1.6, 2.5]], ["N", [1.83, 2.0, 2.2], [1.6, 2.55]], ["Cl", [2.25], [1.9, 2.6]], ["S", [2.29], [1.95, 2.65]], ["I", [2.55], [2.2, 2.9]]
  ])("takes a bond to %s at the lengths of both engines, and no other", (element, good, bad) => {
    for (const length of good) {
      const { graph, shape } = around(["O", "O", "O", element], [2, 2, 2, length]);
      expect(soundShape(graph, shape), `${length}`).toBeUndefined();
    }
    for (const length of bad) {
      const { graph, shape } = around(["O", "O", "O", element], [2, 2, 2, length]);
      expect(soundShape(graph, shape), `${length}`).toMatch(/^the bond Zn1-.*5 would be/);
    }
  });

  it("has no length for a partner the zinc rules don't have", () => {
    const { graph, shape } = around(["O", "O", "O", "Br"], [2, 2, 2, 2.4]);
    expect(soundShape(graph, shape)).toBe("the bond Zn1-Br5 has no known length");
  });

  it("takes a chelate's angle of 65 degrees at the zinc, and not a crushed one", () => {
    const beside = (degrees: number): Vec3 => [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180), 0];
    const at = (degrees: number) => around(["O", "O", "O", "O"], [2.1, 2.1, 2.1, 2.1], [beside(0), beside(degrees), [-0.5, -0.5, 0.8], [-0.5, -0.5, -0.8]]);
    expect(soundShape(at(65).graph, at(65).shape)).toBeUndefined();
    expect(soundShape(at(40).graph, at(40).shape)).toBe("the angle at Zn1 would be crushed");
  });

  it("makes no other check looser, in a zinc complex or outside one", () => {
    // Zn-O-C-C: the angle at the carbon, which holds nothing of the zinc, is judged as ever.
    const chain = editGraph(["Zn", "O", "C", "C"], [[0, 1], [1, 2], [2, 3]].map(([a, b]) => ({ a: a!, b: b!, order: "single" })));
    expect([angleFloor(chain, 2, 1, 3), angleFloor(chain, 1, 0, 2)]).toEqual([80, 50]);
    const { graph, shape } = around(["O", "O", "O", "O"], [2, 2, 2, 2], CORNERS, [["C", [6, 0, 0]], ["C", [6.8, 0, 0]]]);
    expect(soundShape(graph, shape)).toBe("C6 and C7 would lie on top of each other");
    const near = around(["O", "O", "O", "O"], [2, 2, 2, 2], CORNERS, [["C", [-1.2, -1.2, -1.2]]]);
    expect(soundShape(near.graph, near.shape)).toBe("Zn1 and C6 would lie on top of each other");
  });
});

describe("the zinc is kept", () => {
  const four = around(["O", "N", "Cl", "O"], [2, 2.1, 2.25, 2], CORNERS, [["C", [0, 0, 4]]]);
  const moved = (shape: readonly number[], i: number, place: Vec3) => { const out = [...shape]; out.splice(3 * i, 3, ...place); return out; };
  const change = (graph: EditGraph, after: readonly number[], before: readonly number[]) => zincChange(graph, after, before, before.length / 3, graph);

  it("finds nothing changed where nothing did", () => {
    expect(change(four.graph, four.shape, four.shape)).toBeUndefined();
  });

  it("sees a partner that left, one that came too near, another atom beside the zinc, and coordinates that are none", () => {
    expect(change(four.graph, moved(four.shape, 2, [2, -2, -2]), four.shape)).toBe(ZINC_CHANGED);
    expect(change(four.graph, moved(four.shape, 2, [0.8, -0.8, -0.8]), four.shape)).toBe(ZINC_CHANGED);
    expect(change(four.graph, moved(four.shape, 5, [0, 0, 2.4]), four.shape)).toBe(ZINC_CHANGED);
    expect(change(four.graph, moved(four.shape, 5, [0, 0, 2.6]), four.shape)).toBeUndefined();
    expect(change(four.graph, moved(four.shape, 2, [NaN, 0, 0]), four.shape)).toBe(ZINC_CHANGED);
  });

  it("sees a new atom, one there was none of before, as near as a partner", () => {
    const { graph, shape } = around(["O", "N", "Cl", "O"], [2, 2.1, 2.25, 2], CORNERS, [["C", [0, 0, 2.4]]]);
    expect(zincChange(graph, shape, shape.slice(0, 15), 5, graph)).toBe(ZINC_CHANGED);
  });

  it("lets what was out of range before the edit stay as it was, and go no further", () => {
    const before = moved(moved(four.shape, 5, [0, 0, 2.3]), 1, [1.5, 1.5, 1.5]);
    expect(change(four.graph, before, before)).toBeUndefined();
    expect(change(four.graph, moved(before, 1, [1.6, 1.6, 1.6]), before)).toBe(ZINC_CHANGED);
    expect(change(four.graph, moved(before, 5, [0, 0, 2.1]), before)).toBe(ZINC_CHANGED);
  });

  it("sees four partners turned over, and four that went flat", () => {
    expect(change(four.graph, four.shape.map((value, i) => i % 3 ? value : -value), four.shape)).toBe(ZINC_CHANGED);
    const flat = around(["O", "N", "Cl", "O"], [2, 2.1, 2.25, 2], [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]], [["C", [0, 0, 4]]]);
    expect(change(four.graph, flat.shape, four.shape)).toBe(ZINC_CHANGED);
    // Flat before: there was no side to keep.
    expect(change(four.graph, four.shape, flat.shape)).toBeUndefined();
  });

  it("sees two of six partners change places, and not a small sway", () => {
    const six = around(["O", "N", "O", "N", "O", "N"], [2, 2, 2, 2, 2, 2], OCTAHEDRON);
    expect(change(six.graph, swapped(six.shape, 1, 3), six.shape)).toBe(ZINC_CHANGED);
    expect(change(six.graph, six.shape.map((value, i) => value + 0.15 * Math.sin(5 * i)), six.shape)).toBeUndefined();
  });

  it("asks nothing of a molecule without zinc", () => {
    const graph = editGraph(["C", "C"], [{ a: 0, b: 1, order: "single" }]);
    expect(Object.keys(graph)).toEqual(["elements", "bonds", "neighbors"]);
    expect(withoutDativeToZinc(graph)).toBe(graph);
    expect(zincChange(graph, [NaN], [], 0, graph)).toBeUndefined();
  });

  it("holds the groups of a four-bonded donor nitrogen in the ledger, and no side of a flat one or of the zinc", () => {
    // N with the zinc, two carbons and a hydrogen; then flat, with the zinc and two carbons in rings.
    const donor = editGraph(["N", "Zn", "C", "C", "H"], [1, 2, 3, 4].map(b => ({ a: 0, b, order: "single" })));
    const shape = [0, 0, 0, ...CORNERS.flat()];
    expect(ledgerChange(sides(donor, shape), sides(donor, shape.map((value, i) => i % 3 ? value : -value)))).toBe("the side of center N1 would change");
    const rings = (metal: string) => editGraph([metal, "N", "C", "C", "C", "C", "N"],
      [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 1], [3, 6], [6, 0]].map(([a, b]) => ({ a: a!, b: b!, order: "single" })));
    const rows = (metal: string) => [...sides(rings(metal), Array.from({ length: 21 }, (_, i) => Math.sin(7 * i))).keys()];
    expect(rows("C")).toContain("nitrogen N2");
    expect(rows("Zn")).not.toContain("nitrogen N2");
    const { graph, shape: placed } = around(["O", "O", "O", "O"], [2, 2, 2, 2]);
    expect([...sides(graph, placed).keys()]).toEqual([]);
  });
});

describe("one reading of a zinc complex", () => {
  const graphOf = (molecule: MoleculeObject) => engineMolecule(molecule, []).graph;

  it("leaves out the dative bonds to zinc, and only those", () => {
    for (const [molecule, dative] of [[twoZincCore(), 8], [zincChlorideWithPyridines(), 2], [zincWithFourWaters(), 4]] as const) {
      const graph = graphOf(molecule);
      expect(graph.bonds).toHaveLength(molecule.bonds.length);
      expect(withoutDativeToZinc(graph).bonds).toHaveLength(molecule.bonds.length - dative);
    }
    expect(withoutDativeToZinc(graphOf(zincChlorideWithPyridines())).neighbors[0]).toEqual([1, 2]);
  });

  it("gives an imine whose nitrogen holds the zinc its two sides, in a ring that only the zinc closes", () => {
    const molecule = zincImine();
    expect([molecule.atoms[7]!.element, molecule.atoms[8]!.element]).toEqual(["C", "N"]);
    expect(bondSided(molecule, classedGraph(molecule), 7, 8)).toBe(true);
    // The two ends of the chelate ring's nitrogen are the carbons, not the zinc.
    expect(classedGraph(molecule).graph.neighbors[8]).toHaveLength(2);
  });

  it("knows no trans ring, and no bent one, where only a dative bond closes it", () => {
    // Nine atoms round, one of them the zinc or a carbon in its place; the double bond C5=C6 trans.
    const ring = (metal: string, dativeToZinc: boolean) => editGraph([metal, "N", "C", "C", "C", "C", "C", "C", "N"], Array.from({ length: 9 }, (_, i) =>
      ({ a: i, b: (i + 1) % 9, order: i === 4 ? "double" : "single", ...(dativeToZinc && (i === 0 || i === 8) ? { dativeToZinc: true as const } : {}) })));
    const shape = Float64Array.from(Array.from({ length: 9 }, (_, i) => i === 3 ? [-1, 1, 0] : i === 4 ? [0, 0, 0] : i === 5 ? [1.3, 0, 0] : i === 6 ? [2.3, -1, 0] : [i, 5, i]).flat());
    expect(transRing(ring("C", false), shape)).toMatch(/trans double bond in a small ring/);
    expect(transRing(ring("Zn", false), shape)).toMatch(/trans double bond in a small ring/);
    expect(transRing(ring("Zn", true), shape)).toBeUndefined();
    expect([ringBent(ring("Zn", false), shape, 4, 5), ringTwisted(ring("Zn", false), shape, 4, 5)]).toEqual([true, true]);
    expect([ringBent(ring("Zn", true), shape, 4, 5), ringTwisted(ring("Zn", true), shape, 4, 5)]).toEqual([false, false]);
  });
});

describe("what is refused at the zinc, and said beforehand", () => {
  /** A drawing flat in the plane, with the hydrogens it states in cones (which know no coordination bond). */
  const flat = (molecule: MoleculeObject): Promise<EditShape> =>
    coneShape(withoutZincDativeBonds(molecule), molecule.atoms.flatMap(atom => [atom.x / 20, -atom.y / 20, 0]));

  it("asks the zinc rules, of the drawing with the new carbon, what the zinc and its partners may hold", () => {
    const grown = (molecule: MoleculeObject, i: number) => zincEditProblem(molecule, sketchGrowth(molecule, molecule.atoms[i]!.id, "C").molecule);
    const two = twoZincCore();
    // A carbon on a zinc with four partners: it takes the bond, the key and the Dative Bond tool come after.
    expect(grown(two, two.atoms.findIndex(atom => atom.element === "Zn"))).toBeUndefined();
    // A pyridine's nitrogen has no lone pair left for a carbon; a plain ammonia's becomes a methylamine's.
    expect(grown(two, 9)).toBe("N10 has no lone pair to give");
    expect(grown(two, 15)).toBeUndefined();
    // A zinc being built may hold a carbon too.
    const waters = zincWith("O", 2);
    expect(grown(waters, waters.atoms.findIndex(atom => atom.element === "Zn"))).toBeUndefined();
  });

  it("knows the zinc and its partners from the drawing, and no other atom", () => {
    for (const molecule of [twoZincCore(), zincChlorideWithPyridines(), zincImine(), zincWithWedge(), zincDiamine()]) {
      const { zincs, neighbors } = engineMolecule(molecule, []).graph;
      const held = molecule.atoms.flatMap((_, i) => zincs!.includes(i) || neighbors[i]!.some(near => zincs!.includes(near)) ? [i] : []);
      expect(molecule.atoms.flatMap((atom, i) => zincAtomRefusal(molecule, atom.id) ? [i] : [])).toEqual(held);
      expect(held.length).toBeLessThan(molecule.atoms.length);
    }
    const plain = drawn([["C", 0, 0], ["O", 30, 0]], [[1, 2]]);
    expect(plain.atoms.map(atom => zincAtomRefusal(plain, atom.id))).toEqual([undefined, undefined]);
  });

  it("closes a ring at the zinc as the zinc rules allow it", async () => {
    const molecule = zincDiamine();
    const shape = await flat(molecule);
    const refusal = (a: number, b: number, dative = false) => ringPartnerRefusal(molecule, shape, molecule.atoms[a]!.id, molecule.atoms[b]!.id, dative);
    expect(refusal(2, 0)).toBe("N2 and C3 are bonded to each other and both to Zn1, which isn't supported yet");
    expect(refusal(0, 2, true)).toBe(NO_LONE_PAIR);
    expect(refusal(5, 1)).toBe("O6 and N2 are bonded to each other and both to Zn1, which isn't supported yet");
    // Away from the zinc, between atoms that hold it: as anywhere.
    expect(refusal(2, 4)).toBeUndefined();
  });

  it("makes a dative bond single where its donor has a hydrogen to give, and raises a bond at an atom that holds the zinc", async () => {
    const said = async (molecule: MoleculeObject) => {
      const shape = await flat(molecule);
      const out: Record<string, string[]> = {};
      for (const bond of molecule.bonds) (out[bondClickWords(nextBondOrder(molecule, shape, bond.id))] ??= []).push(bond.id);
      return out;
    };
    expect(await said(zincDiamine())).toEqual({
      "Click for a double bond (cis, as the model shows it).": ["b2"],
      // The nitrogen's only other group is the dative bond to zinc, which gives a double bond no side.
      "Click for a double bond.": ["b1", "b3"],
      "Click for a single bond.": ["b4", "b5", "b6", "b7"]
    });
    const chloride = await said(zincChlorideWithPyridines());
    // The two Zn–Cl bonds, and the pyridines' ring bonds at their nitrogens, which have no hydrogen.
    expect(chloride["Can't raise this bond: an atom already has all its bonds."]).toEqual(["b1", "b2", "b8", "b9", "b15", "b16"]);
  });

  it("announces trans where only the zinc closes a ring of nine, which no ring of nine atoms could have", async () => {
    const zigzag = (metal: string) => {
      const d = new ZincDrawing();
      const chain = ["N", "C", "C", "C", "C", "C", "C", "N"].map((element, i) => d.atom({ element, x: 26 * i, y: i % 2 ? 85 : 100 }));
      const bonds = chain.slice(1).map((atom, i) => d.bond(chain[i]!, atom));
      const center = d.atom({ element: metal, x: 91, y: 160, formalCharge: metal === "Zn" ? 2 : 0 });
      for (const end of [chain[0]!, chain.at(-1)!]) if (metal === "Zn") d.dative(end, center); else d.bond(end, center);
      if (metal === "Zn") for (const x of [75, 107]) d.dative(d.atom({ element: "O", x, y: 190 }), center);
      return { molecule: d.molecule(), bondId: `b${bonds[3]! + 1}` };
    };
    const words = async ({ molecule, bondId }: ReturnType<typeof zigzag>) => bondClickWords(nextBondOrder(molecule, await flat(molecule), bondId));
    expect(await words(zigzag("Zn"))).toBe("Click for a double bond (trans, as the model shows it).");
    expect(await words(zigzag("C"))).toMatch(/^Can't raise this bond: the ring is bent so that the new double bond would be trans/);
  });

  it("takes no hydrogen from a nitrogen on the zinc by what its neighbors become", async () => {
    // HN with a vinyl and an ethyl group: with a double bond on both sides it would be drawn, on the zinc, without its hydrogen.
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
    for (const [x, y] of [[70, 100], [100, 130], [100, 70]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
    const nitrogen = d.atom({ element: "N", x: 130, y: 100 });
    d.dative(nitrogen, zinc);
    const [c1, c2, c3, c4, c5] = [[145, 126], [175, 126], [145, 74], [175, 74], [190, 48]].map(([x, y]) => d.atom({ element: "C", x: x!, y: y! }));
    d.bond(nitrogen, c1!);
    d.bond(c1!, c2!, "double");
    d.bond(nitrogen, c3!);
    const beside = d.bond(c3!, c4!), beyond = d.bond(c4!, c5!);
    const molecule = d.molecule();
    const shape = await flat(molecule);
    const next = (bond: number) => bondClickWords(nextBondOrder(molecule, shape, molecule.bonds[bond]!.id));
    expect(next(beside)).toBe("Click for a triple bond. A double bond doesn't fit here: an atom that holds the zinc would lose a hydrogen.");
    expect(next(beyond)).toMatch(/^Click for a double bond/);
  });

  it("says a change of the zinc without an atom's number", () => {
    expect(editStatus("grow", ZINC_CHANGED)).toBe("Can't add a carbon: the atoms around the zinc would change.");
    expect(editStatus("order", "the C7=C8 double bond's E/Z depends on the dative bonds to zinc, which 3D Workshop can't verify yet"))
      .toBe("Can't raise this bond: the zinc alone would tell apart the groups at a wedge or a double bond, which can't be checked yet.");
  });
});

describe("a drop that holds the zinc with a dative bond", () => {
  /** One atom of each kind, each on its own carbons (ids are the atoms'), and a zinc that two of them already hold. */
  const drawing = () => {
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 0, y: 0, formalCharge: 2 });
    const other = d.atom({ element: "Zn", x: 0, y: 400, formalCharge: 2 });
    const kinds: Record<string, number> = {};
    const on = (name: string, element: string, carbons: number, formalCharge = 0) => {
      const atom = d.atom({ element, x: 60 * Object.keys(kinds).length, y: 100, formalCharge });
      kinds[name] = atom;
      for (let k = 0; k < carbons; k++) d.bond(atom, d.atom({ element: "C", x: 60 * Object.keys(kinds).length, y: 140 + 30 * k }));
      return atom;
    };
    on("alkoxide", "O", 1, -1); on("ether", "O", 2); on("alcohol", "O", 1); on("amine", "N", 1); on("tertiary", "N", 3);
    d.dative(on("held", "N", 3), zinc);
    d.dative(on("phenolate", "O", 1, -1), zinc);
    kinds.quaternary = d.atom({ element: "C", x: 0, y: 300 });
    for (let k = 0; k < 4; k++) d.bond(kinds.quaternary, d.atom({ element: "C", x: 40 * k, y: 330 }));
    return { molecule: d.molecule("kinds"), kinds, zinc, other };
  };

  it("is for an atom with no hydrogen to give and a lone pair left: no carbon, no metal, and none that has a hydrogen", () => {
    const { molecule, kinds, zinc } = drawing();
    const holds = (name: string) => holdsByDative(molecule, molecule.atoms[kinds[name]!]!.id);
    expect(["alkoxide", "ether", "tertiary", "phenolate"].map(holds)).toEqual([true, true, true, true]);
    // An OH and an NH2 give their hydrogen for the ordinary bond; an amine that holds a zinc has its pair given; a carbon has none.
    expect(["alcohol", "amine", "held", "quaternary"].map(holds)).toEqual([false, false, false, false]);
    expect(holdsByDative(molecule, molecule.atoms[zinc]!.id)).toBe(false);
    expect(holdsByDative(molecule, "no such atom")).toBe(false);
  });

  it("counts the dative bonds an atom gives already: the phenolate O- has pairs for a second zinc", () => {
    const { molecule, kinds, other } = drawing();
    const [phenolate, held] = [kinds.phenolate!, kinds.held!].map(i => molecule.atoms[i]!.id);
    expect(dativeDrop(molecule, phenolate, molecule.atoms[other]!.id)).toBe(true);
    expect(dativeDrop(molecule, molecule.atoms[other]!.id, held)).toBe(false);
  });

  it("is a dative drop by the Dative Bond tool always, and by any tool only of one zinc and such an atom, whichever is held", () => {
    const { molecule, kinds, zinc, other } = drawing();
    const [alkoxide, alcohol, quaternary] = [kinds.alkoxide!, kinds.alcohol!, kinds.quaternary!].map(i => molecule.atoms[i]!.id);
    const [zincId, otherId] = [zinc, other].map(i => molecule.atoms[i]!.id);
    expect(dativeDrop(molecule, alkoxide, zincId)).toBe(true);
    expect(dativeDrop(molecule, zincId, alkoxide)).toBe(true);
    expect(dativeDrop(molecule, alcohol, zincId)).toBe(false);
    expect(dativeDrop(molecule, quaternary, zincId)).toBe(false);
    // Two zincs, or two atoms and no zinc, are no dative drop of the Bond tool's; the Dative Bond tool's own flag is asked by its callers.
    expect(dativeDrop(molecule, zincId, otherId)).toBe(false);
    expect(dativeDrop(molecule, alkoxide, alcohol)).toBe(false);
    expect(dativeDrop(molecule, alcohol, zincId, true)).toBe(true);
  });
});

describe("a shape whose new hydrogen stands at a zinc", () => {
  /** Zn with four waters at their corners, a methyl carbon on the z axis and its hydrogen (the last atom) between it and the zinc. */
  const at1 = (hydrogen: Vec3) => {
    const base = around(["O", "O", "O", "O"], [2, 2, 2, 2], CORNERS, [["C", [0, 0, 3]], ["H", hydrogen]]);
    return { graph: editGraph(["Zn", "O", "O", "O", "O", "C", "H"], [...[1, 2, 3, 4].map(b => ({ a: 0, b, order: "dative" as const })), { a: 5, b: 6, order: "single" as const }]), shape: base.shape };
  };

  it("is asked of the atoms of the pieces judged, and of the others not", () => {
    const { graph, shape } = at1([0, 0, 1.9]);
    expect(zincChange(graph, shape, shape, 6, graph)).toBe(ZINC_CHANGED);
    expect(zincChange(graph, shape, shape, 6, graph, new Set([5, 6]))).toBeUndefined();
  });

  it("is turned about its parent, at its own length, to a place beside no zinc and no atom, if the edit's checks take it", () => {
    const { graph, shape } = at1([0, 0, 1.9]);
    const start = Float64Array.from(shape);
    const turned = turnedFromZinc(graph, start, 6, () => true);
    const [parent, hydrogen] = [5, 6].map(i => Array.from(turned.slice(3 * i, 3 * i + 3)));
    expect(Math.hypot(...hydrogen.map((v, k) => v - parent[k]!))).toBeCloseTo(1.1, 6);
    expect(Math.hypot(...hydrogen)).toBeGreaterThanOrEqual(2);
    // Nothing else moved, and the shape given is not changed.
    expect(Array.from(turned.slice(0, 18))).toEqual(Array.from(start.slice(0, 18)));
    expect(Array.from(start)).toEqual(shape);
    // Asked of no other check, or of one that refuses it, it stays; and a hydrogen that is beside no zinc is not touched.
    expect(Array.from(turnedFromZinc(graph, start, 6, () => false))).toEqual(Array.from(start));
    const far = at1([0, 0, 1.9]);
    const fine = Float64Array.from(far.shape.map((value, i) => i === 20 ? 2.2 : value));
    expect(turnedFromZinc(far.graph, fine, 6, () => false)).toBe(fine);
  });
});

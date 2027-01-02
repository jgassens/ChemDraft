// What a zinc on a ligand does not give it, without an engine or RDKit: no side to a carbonyl on the zinc, the side of an
// imine from its own groups, a biaryl axis the ring through the zinc does not unprotect, the drawing turned over a bond
// that only the zinc rings, and a settle that goes on held to the zinc. No distance to the zinc is fixed in any of them.
import { isDativeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { withoutZincDativeBonds } from "../zinc";
import { neighborsOf } from "./editDrawing";
import { engineMolecule } from "./editEngine";
import { axisProblem } from "./editInput";
import { coneShape } from "./editTestKit";
import { editGraph, protectedAxis, turned } from "./geometry";
import { ledgerChange, sides } from "./ledger";
import { mirrorProblem, mirroredOver } from "./mirror";
import { nextBondOrder } from "./setBondOrder";
import { ZINC_CHANGED, zincKept } from "./zincEdit";
import { zincBiphenolate, zincButanal, zincHexanediamine, zincKetimine } from "./zincLigandKit";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

/** The drawing as it lies on the page, one point per atom, in Angstrom (a bond is 1.5 long). */
const flatOf = (molecule: MoleculeObject) => Float64Array.from(molecule.atoms.flatMap(atom => [atom.x / 20, -atom.y / 20, 0]));
const rows = (graph: ReturnType<typeof engineMolecule>["graph"], shape: Float64Array) => sides(graph, shape);

describe("a double bond with the zinc on it", () => {
  const molecule = zincButanal();
  const { graph } = engineMolecule(molecule, []);
  const flat = flatOf(molecule);
  // The zinc and its waters turned a quarter round the C6=O5 bond: across it, as the model can have them.
  const across = turned(flat, { axis: [5, 4], moving: [0, 1, 2, 3] }, Math.PI / 2);

  it("has no side where the zinc is all its oxygen holds, wherever the zinc stands", () => {
    for (const shape of [flat, across]) expect([...rows(graph, shape).keys()].filter(key => key.startsWith("double bond"))).toEqual([]);
    expect(ledgerChange(rows(graph, flat), rows(graph, across))).toBeUndefined();
  });

  it("has the side of an imine from its own groups, whatever the zinc on its nitrogen does", () => {
    const imine = zincKetimine();
    const ligand = engineMolecule(imine, []).graph;
    const lying = flatOf(imine);
    const key = "double bond N5-C7";
    expect(rows(ligand, lying).get(key)).toMatch(/^(cis|trans)$/);
    // The zinc, in line with the bond in the drawing, and turned out of it: the same side.
    expect(rows(ligand, turned(lying, { axis: [6, 4], moving: [0, 1, 2, 3] }, Math.PI / 2)).get(key)).toBe(rows(ligand, lying).get(key));
    // Where the drawing says of its two ends are their own groups: not the zinc, which is no group of the nitrogen's.
    expect(neighborsOf(ligand, imine.atoms.length, 6, 4).right).toEqual([5]);
    expect(neighborsOf(ligand, imine.atoms.length, 4, 6).left).toEqual([5]);
  });
});

describe("a biaryl axis with a ring through the zinc", () => {
  /** The second ring (C7 to C12, O15 and F16) turned about the axis C1-C7 to the twist. */
  const twisted = (molecule: MoleculeObject, twist: number) =>
    turned(flatOf(molecule), { axis: [0, 6], moving: [6, 7, 8, 9, 10, 11, 14, 15] }, twist);

  it.each([[true], [false]])("stays protected, and in the ledger, where the zinc is bound by ordinary bonds (%s) or dative ones", ordinary => {
    const molecule = zincBiphenolate(ordinary);
    expect(molecule.bonds.some(isDativeBond)).toBe(true);
    const { graph } = engineMolecule(molecule, []);
    expect(graph.bonds.some(({ dativeToZinc }) => dativeToZinc)).toBe(true);
    expect(protectedAxis(graph, 0, 6)).toBe(true);
    expect(protectedAxis(graph, 6, 0)).toBe(true);
    // The bonds of the rings, which have no axis: the zinc's ring does not make them one.
    expect(protectedAxis(graph, 0, 1)).toBe(false);
    const there = rows(graph, twisted(molecule, 1)), back = rows(graph, twisted(molecule, -1));
    expect(there.get("axis C1-C7")).toMatch(/^[+-]$/);
    // Turned over: the other twist, which is another compound.
    expect(ledgerChange(there, back)).toBe("the side of axis C1-C7 would change");
    expect(ledgerChange(there, rows(graph, twisted(molecule, 1.1)))).toBeUndefined();
  });

  it("is protected by the ligand alone: with no bond to the zinc there is no ring for it, and nowhere else", () => {
    const molecule = zincBiphenolate();
    const { graph } = engineMolecule(molecule, []);
    // The ordinary bond to the zinc, the first dative one and none: the same.
    expect(graph.zincs).toEqual([16]);
    const free = editGraph(graph.elements, graph.bonds.filter(({ a, b }) => a !== 16 && b !== 16));
    expect(protectedAxis(free, 0, 6)).toBe(true);
    // A ring that closes without the zinc is no axis, as ever.
    const closed = editGraph(graph.elements, [...graph.bonds, { a: 1, b: 7, order: "single" }]);
    expect(protectedAxis(closed, 0, 6)).toBe(false);
    expect(axisProblem(graph, closed)).toBe("the edit would end a protected axis");
  });

  it("is not ended by the bond of its ring that holds an end, on the hover or by a click", async () => {
    const molecule = zincBiphenolate();
    const shape = await coneShape(withoutZincDativeBonds(molecule), [...flatOf(molecule)]);
    const ring = molecule.bonds.find(bond => bond.order === "double" && [bond.fromAtomId, bond.toAtomId].includes("a1"))!;
    expect(nextBondOrder(molecule, shape, ring.id)).toEqual({ status: "refused", reason: "the edit would end a protected axis" });
  });
});

describe("the drawing turned over a bond that only the zinc rings", () => {
  const molecule = zincHexanediamine();
  const id = molecule.bonds.find(bond => bond.fromAtomId === "a4" && bond.toAtomId === "a5")!.id;
  const dative = (drawn: MoleculeObject) => drawn.bonds.filter(isDativeBond).map(({ id: own, fromAtomId, toAtomId, display }) => [own, fromAtomId, toAtomId, display]);

  it("is made, with every dative bond on its atoms, and it is the same compound as the drawing", () => {
    const turnedOver = mirroredOver(molecule, id);
    if ("reason" in turnedOver) throw new Error(turnedOver.reason);
    expect(dative(turnedOver)).toEqual(dative(molecule));
    expect(turnedOver.atoms.map(({ id: own }) => own)).toEqual(molecule.atoms.map(({ id: own }) => own));
    expect(turnedOver.atoms.filter((atom, i) => atom.x !== molecule.atoms[i]!.x || atom.y !== molecule.atoms[i]!.y).length).toBeGreaterThan(0);
    expect(mirrorProblem(molecule, { molecule: turnedOver, over: [id] })).toBeUndefined();
  });

  it("is not made over a bond that a ring closes without the zinc", () => {
    const ring = { ...molecule, bonds: [...molecule.bonds, { id: "close", fromAtomId: "a3", toAtomId: "a7", order: "single" as const }] };
    expect(mirroredOver(ring, id)).toEqual({ reason: "the drawing can't be turned over a bond in a ring" });
  });
});

describe("a settle that goes on after an edit", () => {
  const molecule = zincButanal();
  const { graph } = engineMolecule(molecule, []);
  const kept = flatOf(molecule);
  const n = molecule.atoms.length;
  const moved = (atom: number, by: number) => { const out = kept.slice(); out[3 * atom] += by; return out; };

  it("is asked for the drawn atoms: the zinc it was kept with, or a frame is none", () => {
    const guard = zincKept(graph, kept, n)!;
    expect(guard(kept.slice())).toBeUndefined();
    // The oxygen on the zinc a bond and a half farther off, and more.
    expect(guard(moved(4, 3))).toBe(ZINC_CHANGED);
    // The waters, which are zinc's partners too.
    expect(guard(moved(1, -3))).toBe(ZINC_CHANGED);
  });

  it("is not asked of a molecule without zinc", () => {
    expect(zincKept(editGraph(["C", "C"], [{ a: 0, b: 1, order: "single" }]), new Float64Array(6), 2)).toBeUndefined();
  });

  it("leaves the hydrogens it has no coordinates for out of what it asks", () => {
    const withHydrogen = editGraph([...graph.elements, "H"], [...graph.bonds, { a: 8, b: n, order: "single" }]);
    expect(zincKept(withHydrogen, Float64Array.from([...kept, 0, 0, 0]), n)!(kept.slice())).toBeUndefined();
  });
});

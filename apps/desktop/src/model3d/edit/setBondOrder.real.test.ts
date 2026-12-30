// Bond orders on the real engine module and RDKit, from models as the Workshop holds them. What is stated is read back
// by RDKit from the drawing and from the shape, not by the code under test.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { whole, split, engineMolecule, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { model3dDrawingView } from "../view";
import { drawingScale } from "../liveFrame";
import { buildModel3dRecordFromSession, model3dSessionSeed } from "../record";
import { declaredChange } from "./declaredChange";
import { drawingStereo } from "./drawingStereo";
import { at, dihedral, dist, dot, sideOf, sub, turned, unit } from "./geometry";
import { sides } from "./ledger";
import { mirrorProblem, nextBondOrder, setBondOrder, type SetBondOrderInput, type SetBondOrderResult } from "./setBondOrder";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
const SLOW = 30_000;
const DEG = 180 / Math.PI;
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Model = { molecule: MoleculeObject; shape: EditShape };
type Set = Extract<SetBondOrderResult, { status: "set" }>;
const bondOf = (molecule: MoleculeObject, a: number, b: number) => molecule.bonds.find(({ fromAtomId, toAtomId }) =>
  [fromAtomId, toAtomId].sort().join() === [molecule.atoms[a]!.id, molecule.atoms[b]!.id].sort().join())!;
async function change({ molecule, shape }: Model, a: number, b: number, more: Partial<SetBondOrderInput> = {}): Promise<Set & Model> {
  const result = await setBondOrder({ molecule, shape, bondId: bondOf(molecule, a, b).id, tools, settle: true, timeLimitMs: SLOW, ...more });
  if (result.status !== "set") throw new Error(result.reason);
  return { ...result, shape: result.settled! };
}
/** RDKit's canonical SMILES of the drawing: what a reader of the file gets. */
function smiles(molecule: MoleculeObject): string {
  const mol = rdkit.get_mol(serializeEngine3dMolfile(molecule, []))!;
  try { return mol.get_smiles!(); } finally { mol.delete(); }
}
const canonical = (text: string) => { const mol = rdkit.get_mol(text)!; try { return mol.get_smiles!(); } finally { mol.delete(); } };
const hydrogensOf = (shape: EditShape, count: number) => Array.from({ length: count }, (_, i) => shape.hydrogenParents.filter(parent => parent === i).length);
const angle = (shape: ArrayLike<number>, i: number, j: number, k: number) =>
  Math.acos(dot(unit(sub(at(shape, i), at(shape, j))), unit(sub(at(shape, k), at(shape, j))))) * DEG;
const torsion = (shape: ArrayLike<number>, ...atoms: [number, number, number, number]) => Math.abs(dihedral(shape, ...atoms)) * DEG;
/** The model with the torsion a-b-c-d set to `degrees`, d's side turned. */
function twisted({ molecule, shape }: Model, a: number, b: number, c: number, d: number, degrees: number): Model {
  const { graph } = engineMolecule(molecule, shape.hydrogenParents);
  const full = whole(shape);
  const out = turned(full, { axis: [b, c], moving: sideOf(graph, c, b) }, degrees / DEG - dihedral(full, a, b, c, d));
  return { molecule, shape: split(out, molecule.atoms.length, shape.hydrogenParents) };
}

const model = (text: string) => workshopModel(tools, rdkit, text);
const full = ({ shape }: Model) => whole(shape);
/** The hydrogens the drawing states are those the shape has, and the strict check passes. */
function agrees({ molecule, shape }: Model) {
  expect(hydrogensOf(shape, molecule.atoms.length)).toEqual(drawnHydrogenCounts(molecule));
  expect(drawingStereo(rdkit, molecule).check(shape.drawn)).toBeUndefined();
}

describe("the round of orders", () => {
  it("takes ethane to ethene, ethyne and back: tetrahedral, flat, straight, staggered", LIMIT, async () => {
    const ethane = await model("CC");
    const ethene = await change(ethane, 0, 1);
    const ethyne = await change(ethene, 0, 1);
    const back = await change(ethyne, 0, 1);
    for (const [now, text, order, count, bend] of [[ethene, "C=C", "double", 2, 120], [ethyne, "C#C", "triple", 1, 180], [back, "CC", "single", 3, 110]] as const) {
      expect(smiles(now.molecule)).toBe(canonical(text));
      expect(now).toMatchObject({ order, resting: true, settleOn: false });
      expect(now.note).toBeUndefined();
      expect(hydrogensOf(now.shape, 2)).toEqual([count, count]);
      now.shape.hydrogenParents.forEach((parent, h) => expect(Math.abs(angle(full(now), 2 + h, parent, 1 - parent) - bend), `${text} ${h}`).toBeLessThan(4));
      agrees(now);
    }
    const flat = full(ethene);
    for (const [p, q] of [[2, 4], [2, 5], [3, 4], [3, 5]] as const) expect(Math.abs(Math.sin(dihedral(flat, p, 0, 1, q)))).toBeLessThan(0.02);
    const first = back.shape.hydrogenParents.indexOf(0) + 2;
    const turns = back.shape.hydrogenParents.flatMap((parent, h) => parent ? [Math.round(torsion(full(back), first, 0, 1, 2 + h) / 10) * 10] : []);
    expect(turns.sort((x, y) => x - y)).toEqual([60, 60, 180]);
  });

  it.each([
    // The model, the bond, and the drawing after each click.
    ["CC(C)=C", [1, 3], ["CC(C)C", "CC(C)=C"]],
    ["CCO", [1, 2], ["CC=O", "CCO"]],
    ["C1CCCCC1", [0, 1], ["C1=CCCCC1", "C1CCCCC1"]],
    ["C[NH3+]", [0, 1], ["C=[NH2+]", "C#[NH+]", "C[NH3+]"]],
    ["CCC(=O)O", [2, 3], ["CCC(O)O", "CCC(=O)O"]],
    ["CCC(=O)O", [0, 1], ["C=CC(=O)O", "C#CC(=O)O", "CCC(=O)O"]],
    ["C=CC", [1, 2], ["C=C=C", "C=CC"]]
  ] as const)("goes round on %s", LIMIT, async (text, [a, b], path) => {
    let now: Model = await model(text);
    for (const expected of path) {
      const asked = nextBondOrder(now.molecule, now.shape, bondOf(now.molecule, a, b).id);
      const next = await change(now, a, b);
      expect(smiles(next.molecule)).toBe(canonical(expected));
      expect(asked).toMatchObject({ status: "next", order: next.order });
      expect(next.note).toBeUndefined();
      expect(next.resting).toBe(true);
      expect(declaredChange(now.molecule, next.molecule, next.declared)).toBeUndefined();
      agrees(next);
      now = next;
    }
  });

  it("refuses only what chemistry refuses, with its reason", LIMIT, async () => {
    const refusal = async (now: Model, a: number, b: number) => {
      const bondId = bondOf(now.molecule, a, b).id;
      const result = await setBondOrder({ ...now, bondId, tools, settle: true, timeLimitMs: SLOW });
      const asked = nextBondOrder(now.molecule, now.shape, bondId);
      expect(asked).toEqual(result);
      return result.status === "refused" ? result.reason : result.order;
    };
    expect(await refusal(await model("CC(C)(C)C"), 0, 1)).toBe("C2 already has all its bonds");
    expect(await refusal(await model("CCC(=O)O"), 2, 4)).toBe("C3 already has all its bonds");
    const benzene = await model("c1ccccc1");
    const single = benzene.molecule.bonds.find(bond => bond.order === "single")!, double = benzene.molecule.bonds.find(bond => bond.order === "double")!;
    const ends = (bond: typeof single) => [bond.fromAtomId, bond.toAtomId].map(id => benzene.molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
    expect(await refusal(benzene, ...ends(single))).toBe("the ring is too small for two double bonds on one atom");
    expect(smiles((await change(benzene, ...ends(double))).molecule)).toBe(canonical("C1=CCCC=C1"));
    // A double bond that keeps two crowded rings from turning past each other.
    const biaryl = await model("Cc1cccc(C)c1-c1c(C)cccc1C");
    const beside = biaryl.molecule.bonds.find(bond => bond.order === "double" && [bond.fromAtomId, bond.toAtomId].includes(biaryl.molecule.atoms[8]!.id))!;
    const [p, q] = [beside.fromAtomId, beside.toAtomId].map(id => biaryl.molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
    expect(await refusal(biaryl, p, q)).toBe("the edit would end a protected axis");
    // An allene whose two ends differ is handed; propadiene is not (above).
    expect(await refusal(await model("CC=CCC"), 2, 3)).toMatch(/chain of double bonds/);
  });

  it("makes every bond of cyclooctane a cis double bond and a strained triple one, and takes it back", LIMIT, async () => {
    const cyclooctane = await model("C1CCCCCCC1");
    for (let k = 0; k < 8; k += 1) {
      const [a, b] = [k, (k + 1) % 8];
      const double = await change(cyclooctane, a, b);
      expect(torsion(full(double), (k + 7) % 8, a, b, (k + 2) % 8), `bond ${k}`).toBeLessThan(30);
      if (k > 1) continue;
      const triple = await change(double, a, b);
      expect(smiles(triple.molecule)).toBe(canonical("C1#CCCCCCC1"));
      const back = await change(triple, a, b);
      expect(smiles(back.molecule)).toBe(canonical("C1CCCCCCC1"));
      agrees(back);
    }
  });
});

describe("the side of a new double bond", () => {
  it("keeps the two ends of a new allene a quarter apart, which the force field does not", LIMIT, async () => {
    // Left to itself this one lies flat, and no frame of the settle could be kept.
    const allene = await change(await model("CCC(=CC)CC"), 3, 4);
    expect(smiles(allene.molecule)).toBe(canonical("CCC(=C=C)CC"));
    expect(allene).toMatchObject({ resting: true });
    expect(allene.note).toBeUndefined();
    const ends = allene.shape.hydrogenParents.flatMap((parent, h) => parent === 4 ? [7 + h] : []);
    expect(ends).toHaveLength(2);
    for (const h of ends) expect(Math.abs(torsion(full(allene), h, 4, 2, 1) - 90)).toBeLessThan(10);
    expect(angle(full(allene), 2, 3, 4)).toBeGreaterThan(172);
  });

  it("goes by the ring's own atoms in a small ring, whatever hangs on it", LIMIT, async () => {
    // The chain is a bigger branch than the ring's other atoms.
    const start = await model("CCCCCCCCCCC1CCCCCCC1");
    for (const [a, b] of [[10, 11], [17, 10]] as const) {
      const asked = nextBondOrder(start.molecule, start.shape, bondOf(start.molecule, a, b).id);
      const result = await change(start, a, b);
      expect(asked).toMatchObject({ status: "next", order: "double", side: result.side });
      expect(torsion(full(result), a === 10 ? 17 : 16, a, b, a === 10 ? 12 : 11)).toBeLessThan(30);
      agrees(result);
    }
  });

  it("is the model's, whichever way the drawing's zigzag runs", LIMIT, async () => {
    const butane = await model("CCCC");
    for (const [turn, text, side, mirrored] of [[180, "C/C=C/C", "trans", false], [60, "C/C=C\\C", "cis", true], [-60, "C/C=C\\C", "cis", true]] as const) {
      const start = twisted(butane, 0, 1, 2, 3, turn);
      const result = await change(start, 1, 2);
      expect(smiles(result.molecule)).toBe(canonical(text));
      expect(result.side).toBe(side);
      expect(torsion(full(result), 0, 1, 2, 3)).toBeCloseTo(turn === 180 ? 180 : 0, -1);
      expect(result.mirrored !== undefined).toBe(mirrored);
      if (result.mirrored) expect(mirrorProblem(start.molecule, result.mirrored)).toBeUndefined();
      expect(declaredChange(result.mirrored?.molecule ?? start.molecule, result.molecule, result.declared)).toBeUndefined();
      agrees(result);
    }
  });

  it("is open from in between, from a triple bond, and where the pairs disagree", LIMIT, async () => {
    const open = (result: Set & Model) => {
      expect(result.side).toBe("either");
      expect(result.molecule.bonds.find(bond => bond.order === "double")!.stereo).toBe("either");
      expect(drawingStereo(rdkit, result.molecule).doubles.size).toBe(0);
      agrees(result);
    };
    open(await change(twisted(await model("CCCC"), 0, 1, 2, 3, 90), 1, 2));
    // 2-Butyne's next order is single; the double bond is asked for.
    const butene = await change(await model("CC#CC"), 1, 2, { order: "double" });
    open(butene);
    const side = torsion(full(butene), 0, 1, 2, 3);
    expect(Math.min(side, 180 - side)).toBeLessThan(5);
    // Methyls opposite: the chlorines are too in the meso compound, and on one side in the chiral one.
    const meso = twisted(await model("C[C@H](Cl)[C@@H](Cl)C"), 0, 1, 3, 5, 180), chiral = twisted(await model("C[C@H](Cl)[C@H](Cl)C"), 0, 1, 3, 5, 180);
    const sides = await Promise.all([meso, chiral].map(each => change(each, 1, 3)));
    expect(sides.map(({ side }) => side).sort()).toEqual(["either", "trans"]);
    open(sides.find(({ side }) => side === "either")!);
  });

  it("is open at a double bond that stays when a straight chain of them ends, and settles flat", LIMIT, async () => {
    // Buta-1,2-diene to 2-butene: the allene had its methyl in line.
    const start = await model("C=C=CC");
    const result = await change(start, 0, 1);
    const old = bondOf(result.molecule, 1, 2);
    expect(smiles(result.molecule)).toBe(canonical("CC=CC"));
    expect(old.stereo).toBe("either");
    expect(result.declared.changedBond!.opened).toEqual([old.id]);
    expect(declaredChange(start.molecule, result.molecule, result.declared)).toBeUndefined();
    agrees(result);
    // From hexane to a chain of double bonds, there and back: none is left turned.
    let now: Model = await model("CCCCCC");
    for (const [a, b] of [[3, 4], [0, 1], [4, 5], [1, 2], [3, 4], [3, 4], [2, 3], [4, 5], [2, 3], [1, 2]] as const) {
      const next = await change(now, a, b);
      expect(next.note, `${a}-${b}`).toBeUndefined();
      const rows = [...sides(engineMolecule(next.molecule, next.shape.hydrogenParents).graph, full(next))].filter(([row]) => /^(double|axis)/.test(row));
      expect(rows.filter(([, side]) => side === "unreadable"), `${a}-${b}`).toEqual([]);
      agrees(next);
      now = next;
    }
  });

  it("keeps the centers on the mirrored side, their wedges changed for hashed bonds", LIMIT, async () => {
    for (const [text, cis] of [["C[C@H](F)CCCCCC", "C[C@H](F)/C=C\\CCCC"], ["C[C@@H](F)CCCCCC", "C[C@@H](F)/C=C\\CCCC"]] as const) {
      const start = twisted(await model(text), 1, 3, 4, 5, 60);
      const result = await change(start, 3, 4);
      expect(smiles(result.molecule)).toBe(canonical(cis));
      expect(result.mirrored?.over).toEqual([bondOf(start.molecule, 3, 4).id]);
      const marks = (molecule: MoleculeObject) => molecule.bonds.flatMap(({ display }) => display?.bondStyle ?? []);
      expect([...marks(start.molecule), ...marks(result.molecule)].sort()).toEqual(["hashed", "wedge"]);
      // Something holds on to the smaller side: the other one is mirrored, and the wedge stays as it is.
      const held = await change(start, 3, 4, { referred: atoms => atoms.has(start.molecule.atoms[0]!.id) });
      expect(smiles(held.molecule)).toBe(canonical(cis));
      expect(marks(held.molecule)).toEqual(marks(start.molecule));
      expect(held.molecule.atoms.slice(0, 5)).toEqual(start.molecule.atoms.slice(0, 5));
    }
  });

  it("states an old double bond that can be E or Z only now as the model shows it, both ways round", LIMIT, async () => {
    // 3-Ethylpent-2-ene: C1-C2-C3(=C4-C5)-C6-C7.
    const start = await model("CCC(=CC)CC");
    const found = [];
    for (const [a, b, own] of [[0, 1, 1], [5, 6, 5]] as const) {
      const result = await change(start, a, b);
      const old = bondOf(result.molecule, 2, 3).id;
      expect(drawingStereo(rdkit, start.molecule).doubles.has(old)).toBe(false);
      expect(drawingStereo(rdkit, result.molecule).doubles.has(old)).toBe(true);
      const cis = torsion(full(start), own, 2, 3, 4) < 90;
      expect(torsion(full(result), own, 2, 3, 4) < 90).toBe(cis);
      // The vinyl on the methyl's side or opposite.
      expect(smiles(result.molecule)).toBe(canonical(cis ? "C=C/C(CC)=C\\C" : "C=C/C(CC)=C/C"));
      agrees(result);
      found.push([cis, result.mirrored !== undefined]);
    }
    expect(found.map(([cis]) => cis).sort()).toEqual([false, true]);
    // The same model on the drawing with its two ethyls exchanged: now the other way round, so mirrored.
    const swap = [6, 5, 2, 3, 4, 1, 0];
    const drawing = { ...start.molecule, atoms: start.molecule.atoms.map((atom, i) => ({ ...atom, x: start.molecule.atoms[swap[i]!]!.x, y: start.molecule.atoms[swap[i]!]!.y })) };
    const turned = await change({ molecule: drawing, shape: start.shape }, 0, 1);
    expect(turned.mirrored !== undefined).toBe(!found[0]![1]);
    expect(smiles(turned.molecule)).toBe(canonical(found[0]![0] ? "C=C/C(CC)=C\\C" : "C=C/C(CC)=C/C"));
  });
});

describe("the rest of the molecule", () => {
  it("takes the mark of the center that ends, and leaves the one next to it", LIMIT, async () => {
    // C2 (F) stays; C4 (Cl) becomes an end of the double bond.
    for (const text of ["C[C@H](F)[C@@H](Cl)CC", "C[C@H](F)[C@H](Cl)CC", "C[C@@H](F)[C@H](Cl)CC"]) {
      const start = await model(text);
      const marked = (molecule: MoleculeObject) => molecule.bonds.filter(({ display }) => display?.bondStyle).map(({ id, fromAtomId }) => [id, molecule.atoms.findIndex(atom => atom.id === fromAtomId)]);
      const result = await change(start, 3, 5);
      const kept = text.includes("[C@H](F)") ? "C[C@H](F)" : "C[C@@H](F)";
      expect([canonical(`${kept}/C(Cl)=C/C`), canonical(`${kept}/C(Cl)=C\\C`), canonical(`${kept}C(Cl)=CC`)]).toContain(smiles(result.molecule));
      expect(marked(result.molecule)).toEqual(marked(start.molecule).filter(([, at]) => at !== 3));
      expect(result.declared.changedBond!.marksGone).toHaveLength(1);
      const center = (now: Model) => sides(engineMolecule(now.molecule, now.shape.hydrogenParents).graph, full(now)).get("center C2");
      expect(center(result)).toBe(center(start));
      expect(center(start)).toBeDefined();
    }
  });

  it("keeps a diene's and an amide's sides beyond the bond", LIMIT, async () => {
    const diene = await model("C/C=C/C=C\\CCCC");
    const result = await change(diene, 7, 8);
    expect(smiles(result.molecule)).toBe(canonical("C/C=C/C=C\\CCC=C"));
    expect(torsion(full(result), 0, 1, 2, 3)).toBeGreaterThan(150);
    expect(torsion(full(result), 3, 4, 5, 6)).toBeCloseTo(torsion(full(diene), 3, 4, 5, 6), -1);
    const amide = await model("CNC(=O)CCCC");
    for (const from of [amide, twisted(amide, 0, 1, 2, 3, torsion(full(amide), 0, 1, 2, 3) < 90 ? 180 : 0)]) {
      const cis = torsion(full(from), 0, 1, 2, 3) < 90;
      let now = from;
      for (let click = 0; click < 3; click += 1) {
        now = await change(now, 6, 7);
        expect(torsion(full(now), 0, 1, 2, 3) < 90).toBe(cis);
      }
      // The bond next to the amide's nitrogen, and the amide's own C=O.
      expect(smiles((await change(from, 0, 1)).molecule)).toBe(canonical("C=NC(=O)CCCC"));
      expect(smiles((await change(from, 2, 3)).molecule)).toBe(canonical("CNC(O)CCCC"));
    }
  });

  it("opens again from its record with the same atoms in the same order", LIMIT, async () => {
    // Hydrogens given up in the middle and new ones at the end of the list, away from their parents' others.
    let now: Model = await model("CC(C)Cc1ccccc1");
    for (const [a, b] of [[1, 3], [1, 3], [0, 1], [0, 1]] as const) now = await change(now, a, b);
    const { molecule, shape } = now;
    expect(shape.hydrogenParents).not.toEqual([...shape.hydrogenParents].sort((p, q) => p - q));
    const record = buildModel3dRecordFromSession({
      molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape,
      view: model3dDrawingView({ rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: drawingScale(molecule, shape.drawn), offset: { x: 0, y: 0 } })
    });
    const seed = model3dSessionSeed(molecule, record);
    expect(seed.givenHydrogens.parents).toEqual(shape.hydrogenParents);
    for (const [stored, own] of [[seed.coords, shape.drawn], [seed.givenHydrogens.coords, shape.hydrogens]] as const) {
      expect(stored).toHaveLength(own.length);
      own.forEach((value, i) => expect(stored[i]).toBeCloseTo(value, 2));
    }
    agrees(await change({ molecule, shape: { drawn: seed.coords, hydrogens: seed.givenHydrogens.coords, hydrogenParents: seed.givenHydrogens.parents } }, 1, 3));
  });
});

describe("a new double bond in a ring", () => {
  /** A ring of `size` atoms with a nitrogen at its third or fourth atom, or without one. */
  const ringOf = (size: number, nitrogen: boolean) => `C1${Array.from({ length: size - 1 }, (_, i) => nitrogen && i === Math.min(size, 4) - 2 ? "N" : "C").join("")}1`;
  /** The torsion across the bond a-b (a is before b in the ring) between its two ring neighbors, in degrees; a ring of three has none. */
  const across = (shape: ArrayLike<number>, size: number, a: number, b: number) =>
    size < 4 ? 0 : torsion(shape, (a + size - 1) % size, a, b, (b + 1) % size);

  it("ends cis and nearly flat in a ring of three to twelve, from several opening shapes", LIMIT, async () => {
    let taken = 0;
    for (const size of [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) for (const nitrogen of [false, true]) {
      for (const seed of size === 7 || size === 8 ? [1, 2] : [1]) {
        const start = await workshopModel(tools, rdkit, ringOf(size, nitrogen), undefined, seed);
        // Every bond of the carbon ring, and the two bonds at the nitrogen.
        const hetero = size === 3 ? 2 : 3;
        const bonds = Array.from({ length: size }, (_, k) => k).filter(k => !nitrogen || k === hetero - 1 || k === hetero);
        for (const k of bonds) {
          const [a, b] = [k, (k + 1) % size];
          const label = `${ringOf(size, nitrogen)} seed ${seed} bond ${a + 1}-${b + 1}`;
          const bondId = bondOf(start.molecule, a, b).id;
          const result = await setBondOrder({ ...start, bondId, tools, settle: true, timeLimitMs: SLOW });
          if (result.status === "refused") {
            // Only a ring that shows the new bond trans, or the other way round from its drawing, is refused.
            expect(result.reason, label).toMatch(/bent so that the new double bond would be trans|other way round from the drawing/);
            expect(nextBondOrder(start.molecule, start.shape, bondId), label).toEqual(result);
            continue;
          }
          taken += 1;
          expect(result.order).toBe("double");
          expect(across(full({ ...result, shape: result.settled! }), size, a, b), label).toBeLessThan(30);
          expect({ note: result.note, resting: result.resting }, label).toEqual({ note: undefined, resting: true });
          expect(drawingStereo(rdkit, result.molecule).check(result.settled!.drawn), label).toBeUndefined();
        }
      }
    }
    expect(taken).toBeGreaterThan(80);
  });

  it("settles the two rings that were kept at 103 and 98 degrees", LIMIT, async () => {
    // C1CCNCCC1 at N4-C5 and cycloheptane at C4-C5, from the opening the Workshop gives them.
    for (const text of ["C1CCNCCC1", "C1CCCCCC1"]) {
      const start = await model(text);
      const result = await change(start, 3, 4);
      expect(across(full(result), 7, 3, 4), text).toBeLessThan(30);
      expect(result).toMatchObject({ resting: true, order: "double" });
      expect(result.note).toBeUndefined();
      // Opened again, the next edit reads the bond: no side is unreadable.
      agrees(result);
    }
  });

  it("settles a new double bond in a ring of thirteen or more at rest without a note, cis or trans as the model has it", LIMIT, async () => {
    let trans = 0;
    for (const size of [13, 14, 16]) {
      const start = await model(ringOf(size, false));
      for (const k of [1, 4, 11]) {
        const label = `ring of ${size}, bond ${k + 1}-${k + 2}`;
        const bondId = bondOf(start.molecule, k, k + 1).id;
        const result = await setBondOrder({ ...start, bondId, tools, settle: true, timeLimitMs: SLOW });
        if (result.status === "refused") {
          expect(result.reason, label).toMatch(/other way round from the drawing/);
          continue;
        }
        const turn = across(full({ ...result, shape: result.settled! }), size, k, k + 1);
        expect(turn < 30 || turn > 150, `${label}: ${turn}`).toBe(true);
        if (turn > 150) trans += 1;
        expect({ note: result.note, resting: result.resting }, label).toEqual({ note: undefined, resting: true });
      }
    }
    expect(trans).toBeGreaterThan(0);
  });

  it("keeps a bridgehead double bond that its rings can't make flat, and says it is tight", LIMIT, async () => {
    // Norbornane's C2-C3 is at a bridgehead: it settles near 36 degrees, past flat and well short of trans.
    const result = await change(await model("C1CC2CCC1C2"), 1, 2);
    const turn = torsion(full(result), 0, 1, 2, 6);
    expect(turn).toBeGreaterThan(30);
    expect(turn).toBeLessThan(75);
    expect(result).toMatchObject({ note: "tight", resting: true });
  });
});

describe("the hydrogens a lowered triple bond gives back", () => {
  /** The distance of the two nearest atoms of a shape. */
  const nearest = (shape: EditShape) => {
    const all = whole(shape);
    let least = Infinity;
    for (let i = 0; i < all.length / 3; i++) for (let j = i + 1; j < all.length / 3; j++) least = Math.min(least, dist(all, i, j));
    return least;
  };

  it.each([["CC#CC", 1, 2], ["CC#CCC", 1, 2], ["CCC#CCC", 2, 3]] as const)("puts none of %s's on one point, in the start or the kept shape, also when the engine fails", LIMIT, async (text, a, b) => {
    const start = await model(text);
    const noEngine: EditTools = { ...tools, transport: () => { throw new Error("no engine"); } };
    for (const using of [tools, noEngine]) {
      const result = await setBondOrder({ ...start, bondId: bondOf(start.molecule, a, b).id, tools: using, settle: true, timeLimitMs: SLOW });
      if (result.status !== "set") throw new Error(result.reason);
      expect(result.order).toBe("single");
      for (const shape of [result.shape, result.settled!]) expect(nearest(shape), text).toBeGreaterThan(1);
      expect(result.note, text).toBe(using === tools ? undefined : "engine");
      // And the next click on the kept shape reads every center of it.
      const next = await setBondOrder({ molecule: result.molecule, shape: result.settled!, bondId: bondOf(result.molecule, 0, 1).id, tools, settle: true, timeLimitMs: SLOW });
      expect(next.status, text).toBe("set");
    }
  });
});

describe("what the preview says and the click does", () => {
  /** The bond between two atoms of `start`, clicked: the preview and the result agree in order and side. */
  async function agree(start: Model, a: number, b: number): Promise<Set & Model> {
    const asked = nextBondOrder(start.molecule, start.shape, bondOf(start.molecule, a, b).id);
    const result = await change(start, a, b);
    expect(asked).toMatchObject({ status: "next", order: result.order, side: result.side });
    return result;
  }

  it("both say either where the drawing can't state the side: a straight end, or a wavy bond at one", LIMIT, async () => {
    for (const text of ["CC#CC", "CC#CCC"]) {
      // Lowered to single, the model is trans or cis and the drawing of the alkyne is a straight line.
      const result = await agree(await change(await model(text), 1, 2), 1, 2);
      expect(result.side, text).toBe("either");
      expect(result.molecule.bonds.find(bond => bond.order === "double")!.stereo).toBe("either");
    }
    const butane = twisted(await model("CCCC"), 0, 1, 2, 3, 60);
    const wavy = (from: number) => {
      const [first, second] = [butane.molecule.atoms[from]!.id, butane.molecule.atoms[1 - from]!.id];
      return { ...butane, molecule: { ...butane.molecule, bonds: butane.molecule.bonds.map((bond, k) => k ? bond
        : { ...bond, fromAtomId: first, toAtomId: second, display: { bondStyle: "wavy" as const } }) } };
    };
    // A wavy bond beginning beyond the end stays, and reads as open, though the model is cis.
    const beyond = await agree(wavy(0), 1, 2);
    expect(beyond.side).toBe("either");
    expect(beyond.molecule.bonds.find(bond => bond.order === "double")!.stereo).toBe("either");
    // One beginning at the end goes with the change, and the drawing states the side.
    const here = await agree(wavy(1), 1, 2);
    expect(here.side).toBe("cis");
    expect(here.molecule.bonds.some(bond => bond.display?.bondStyle === "wavy")).toBe(false);
  });

  it("agree on cis and trans too, and on a refusal", LIMIT, async () => {
    for (const [turn, side] of [[180, "trans"], [60, "cis"]] as const) expect((await agree(twisted(await model("CCCC"), 0, 1, 2, 3, turn), 1, 2)).side).toBe(side);
    const neopentane = await model("CC(C)(C)C");
    const bondId = bondOf(neopentane.molecule, 0, 1).id;
    expect(nextBondOrder(neopentane.molecule, neopentane.shape, bondId)).toEqual(await setBondOrder({ ...neopentane, bondId, tools }));
  });
});

describe("marks elsewhere in the molecule", () => {
  const marks = (molecule: MoleculeObject) => molecule.bonds.flatMap(({ id, display }) => display?.bondStyle ? [`${id} ${display.bondStyle}`] : []);
  /** The handedness the model holds at an atom, a center by the drawing or not. */
  const handed = (now: Model, atom: number) => sides(engineMolecule(now.molecule, now.shape.hydrogenParents).graph, full(now)).get(`center C${atom + 1}`);
  /** A click that takes no mark elsewhere. */
  async function click(now: Model, a: number, b: number, order: string) {
    const next = await change(now, a, b);
    expect(next.order).toBe(order);
    expect(next.markDropped).toBeUndefined();
    expect(declaredChange(now.molecule, next.molecule, next.declared)).toBeUndefined();
    agrees(next);
    return next;
  }

  it.each(["C=C[C@H](F)CC", "C=C[C@@H](F)CC"])("goes all the way round beside the wedge of %s and gives back the very molecule", LIMIT, async text => {
    // C3's two vinyl groups are equal after the first click: it is no center until the third bond.
    const start = await model(text);
    let now: Model = start;
    for (const order of ["double", "triple", "single"]) {
      now = await click(now, 4, 5, order);
      expect(marks(now.molecule), order).toEqual(marks(start.molecule));
      expect(handed(now, 2), order).toBe(handed(start, 2));
    }
    expect(marks(start.molecule)).toHaveLength(1);
    expect(smiles(now.molecule)).toBe(smiles(start.molecule));
  });

  it("goes round beside the two wedges of a ring's paired centers and gives back the very molecule", LIMIT, async () => {
    // Two ethyls at C5 after the third click: neither ring atom is a center then.
    const start = await model("C[C@H]1CC[C@](CC)(C=C)CC1");
    let now: Model = start;
    for (const order of ["triple", "single", "double"]) {
      now = await click(now, 7, 8, order);
      expect(marks(now.molecule), order).toEqual(marks(start.molecule));
      expect([handed(now, 1), handed(now, 4)], order).toEqual([handed(start, 1), handed(start, 4)]);
    }
    expect(marks(start.molecule)).toHaveLength(2);
    expect(smiles(now.molecule)).toBe(smiles(start.molecule));
  });

  it.each([["C[C@H]1CC[C@@H](C)CC1", 4, 5], ["C[C@H]1C[C@@H](C)C1", 3, 4], ["O[C@H]1CC[C@@H](CC)CC1", 4, 5]] as const)(
    "takes a double bond at one of %s's paired centers, the other's wedge as it was", LIMIT, async (text, a, b) => {
      const start = await model(text);
      const end = start.molecule.atoms[a]!.id;
      // The wedge at the changed bond's own end goes, as ever; the other stays.
      const other = marks(start.molecule).filter(mark => start.molecule.bonds.find(bond => mark.startsWith(`${bond.id} `))!.fromAtomId !== end);
      expect(other).toHaveLength(1);
      const raised = await click(start, a, b, "double");
      expect(marks(raised.molecule)).toEqual(other);
      expect(handed(raised, 1)).toBe(handed(start, 1));
      const back = await click(raised, a, b, "single");
      expect(marks(back.molecule)).toEqual(other);
      expect(handed(back, 1)).toBe(handed(start, 1));
    });

  it("keeps a wedge that means something only now when the model shows it, and takes out one that says otherwise", LIMIT, async () => {
    // C3 has two ethyls, so its wedge says nothing; one becomes vinyl and C3 is a center.
    const plain = await model("CCC(F)CC");
    const k = plain.molecule.bonds.findIndex(bond => [bond.fromAtomId, bond.toAtomId].includes(plain.molecule.atoms[3]!.id));
    const [center, fluorine] = [plain.molecule.atoms[2]!.id, plain.molecule.atoms[3]!.id];
    const dropped: boolean[] = [];
    for (const bondStyle of ["wedge", "hashed"] as const) {
      const start = { ...plain, molecule: { ...plain.molecule, bonds: plain.molecule.bonds.map((bond, i) => i === k
        ? { ...bond, fromAtomId: center, toAtomId: fluorine, display: { bondStyle } } : bond) } };
      const result = await change(start, 0, 1);
      expect(smiles(result.molecule).replace(/\[C@+H\]/g, "C")).toBe(canonical("C=CC(F)CC"));
      dropped.push(result.markDropped === true);
      expect(result.declared.changedBond!.marksGone).toEqual(result.markDropped ? [start.molecule.bonds[k]!.id] : []);
      expect(marks(result.molecule)).toEqual(result.markDropped ? [] : marks(start.molecule));
      expect(drawingStereo(rdkit, result.molecule).centers.has(center)).toBe(!result.markDropped);
      expect(declaredChange(start.molecule, result.molecule, result.declared)).toBeUndefined();
      agrees(result);
    }
    expect(dropped.sort()).toEqual([false, true]);
  });

  // Atoms from one, as in the SMILES: each mark as [narrow end, wide end], and the bond clicked.
  it.each([
    ["CCC(CC)([C@H](F)CC)[C@@H](F)CC", [[3, 4]], [1, 2]],
    ["CCC(CC)([C@H](C)O)[C@@H](C)O", [[3, 4]], [1, 2]],
    ["CC1CCC2(CC1)CC(C)C2", [[2, 1], [5, 4]], [8, 9]]
  ] as const)("is never refused by a wedge or hashed bond of %s that RDKit reads only now", LIMIT, async (text, at, [a, b]) => {
    const plain = await model(text);
    const dropped: boolean[] = [];
    for (const first of ["wedge", "hashed"] as const) {
      // Two marks: one of each.
      const styles = [first, first === "wedge" ? "hashed" : "wedge"] as const;
      const ids = at.map(([from, to]) => bondOf(plain.molecule, from - 1, to - 1).id);
      const molecule = { ...plain.molecule, bonds: plain.molecule.bonds.map(bond => {
        const k = ids.indexOf(bond.id);
        if (k < 0) return bond;
        const [from, to] = at[k]!.map(n => plain.molecule.atoms[n - 1]!.id) as [string, string];
        return { ...bond, fromAtomId: from, toAtomId: to, display: { bondStyle: styles[k]! } };
      }) };
      const start = { ...plain, molecule };
      const result = await change(start, a - 1, b - 1);
      expect(result.order).toBe("double");
      const gone = result.declared.changedBond!.marksGone;
      expect(ids).toEqual(expect.arrayContaining([...gone]));
      expect(result.markDropped).toBe(gone.length ? true : undefined);
      // Every other mark is as it was, and a mark that went showed the opposite of the model.
      expect(marks(result.molecule)).toEqual(marks(molecule).filter(mark => !gone.some(id => mark.startsWith(`${id} `))));
      for (const id of gone) {
        const back = { ...result.molecule, bonds: result.molecule.bonds.map(bond => bond.id === id ? molecule.bonds.find(old => old.id === id)! : bond) };
        expect(drawingStereo(rdkit, back).check(result.shape.drawn), id).toBeDefined();
      }
      expect(declaredChange(molecule, result.molecule, result.declared)).toBeUndefined();
      agrees(result);
      dropped.push(gone.length > 0);
    }
    // One way round or the other says what the model does not.
    expect(dropped).toContain(true);
    if (at.length === 1) expect(dropped).toContain(false);
  });

  it("keeps the mark of a center that stays one, and its side in the model", LIMIT, async () => {
    const start = await model("C[C@H](F)CCCCC");
    const result = await change(start, 6, 7);
    expect(smiles(result.molecule)).toBe(canonical("C[C@H](F)CCCC=C"));
    expect(result.declared.changedBond!.marksGone).toEqual([]);
    expect(marks(result.molecule)).toEqual(marks(start.molecule));
    const center = (now: Model) => sides(engineMolecule(now.molecule, now.shape.hydrogenParents).graph, full(now)).get("center C2");
    expect(center(result)).toBe(center(start));
  });
});

describe("a chain of double bonds whose ends differ in their stereo", () => {
  it("is refused when its two equal groups differ in a stated double bond or center, like any other", LIMIT, async () => {
    for (const [text, a, b] of [["C/C=C/C(/C=C\\C)=CCC", 7, 8], ["CCC=C([C@H](C)CC)[C@@H](C)CC", 1, 2]] as const) {
      const start = await model(text);
      const bondId = bondOf(start.molecule, a, b).id;
      const result = await setBondOrder({ ...start, bondId, tools, settle: true, timeLimitMs: SLOW });
      expect(result, text).toMatchObject({ status: "refused", reason: expect.stringMatching(/chain of double bonds/) });
      expect(nextBondOrder(start.molecule, start.shape, bondId), text).toEqual(result);
    }
  });

  it("is not refused where the two groups of an end are plain and equal", LIMIT, async () => {
    // 3-Ethylpent-2-ene to the allene: both ethyls at C3 are the same group.
    const result = await change(await model("CCC(=CC)CC"), 3, 4);
    expect(smiles(result.molecule)).toBe(canonical("CCC(=C=C)CC"));
  });
});

// A dropped atom always makes its bond, on the real engine module and RDKit: a trans double bond turned cis in a small new
// ring, a stated side kept in a ring of 8 or more, a ring that can't settle, ends with no hydrogen to give, an alkyne's CH,
// and a clock of 1 ms. Each time the drawing is read back by RDKit as the model shows it, and the note says what came with it.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { closeRing, givingHydrogens, type CloseRingResult } from "./closeRing";
import { growCarbon } from "./growCarbon";
import { openingEngine } from "./editInput";
import { drawingStereo } from "./drawingStereo";
import { whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { at, cross, dot, sub } from "./geometry";

/** The hand of a center in `shape`: the sign of the volume of three of its neighbors `near`, seen from the fourth, `fourth`. */
const hand = (shape: ArrayLike<number>, near: readonly number[], fourth: number) => {
  const [u, v, w] = near.map(i => sub(at(shape, i), at(shape, fourth)));
  return Math.sign(dot(cross(u!, v!), w!));
};

/** The hand of a center seen from the center itself, by three of its neighbors: where no neighbor leaves or comes. */
const handFrom = (shape: ArrayLike<number>, center: number, near: readonly number[]) => hand(shape, near, center);

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
type Model = { molecule: MoleculeObject; shape: EditShape };
type Made = Extract<CloseRingResult, { status: "closed" | "joined" }>;

let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 120_000);
afterAll(() => resetRdkitForTesting());

const canonical = (text: string) => { const mol = rdkit.get_mol(text)!; try { return mol.get_smiles!(); } finally { mol.delete(); } };
/** RDKit's canonical SMILES of the drawing, double bond sides and wedges included. */
const smilesOf = (molecule: MoleculeObject) => canonical(serializeEngine3dMolfile(molecule, []));

/** The torsion a-b-c-d of the model, in radians. */
function torsion(shape: ArrayLike<number>, a: number, b: number, c: number, d: number): number {
  const [p, q, r, s] = [a, b, c, d].map(i => at(shape, i));
  const [b1, b2, b3] = [sub(q!, p!), sub(r!, q!), sub(s!, r!)];
  const [n1, n2] = [cross(b1, b2), cross(b2, b3)];
  const m = cross(n1, b2);
  return Math.atan2(dot(m, n2) / Math.hypot(...b2), dot(n1, n2));
}

/**
 * Drawn atom `a` dropped on drawn atom `b` of `smiles`'s model: the bond made, one more than before, the drawing read by
 * RDKit as the model shows it, every charge where it was, and each drawn atom with as many added hydrogens as the drawing gives it.
 */
async function dropped(smiles: string, a: number, b: number, timeLimitMs?: number): Promise<{ model: Model; result: Made }> {
  return droppedOn(await workshopModel(tools, rdkit, smiles), smiles, a, b, timeLimitMs);
}

async function droppedOn(model: Model, smiles: string, a: number, b: number, timeLimitMs?: number): Promise<{ model: Model; result: Made }> {
  const { molecule, shape } = model;
  const result = await closeRing({ ...model, fromAtomId: molecule.atoms[a]!.id, toAtomId: molecule.atoms[b]!.id, hydrogens: givingHydrogens(molecule, shape, a, b),
    tools, ...(timeLimitMs === undefined ? {} : { timeLimitMs }) });
  if (result.status === "refused") throw new Error(`${smiles} ${a + 1}-${b + 1}: ${result.reason}`);
  expect(result.molecule.bonds).toHaveLength(molecule.bonds.length + 1);
  expect(drawingStereo(rdkit, result.molecule).check(result.shape.drawn), smiles).toBeUndefined();
  expect(result.molecule.atoms.map(atom => atom.formalCharge ?? 0)).toEqual(molecule.atoms.map(atom => atom.formalCharge ?? 0));
  const counts = drawnHydrogenCounts(result.molecule);
  result.molecule.atoms.forEach((_, i) => {
    const added = result.shape.hydrogenParents.filter(parent => parent === i).length;
    if (counts[i] !== undefined) expect(added, `${smiles} atom ${i + 1}`).toBe(counts[i]);
  });
  expect(whole(result.shape).every(Number.isFinite)).toBe(true);
  return { model, result };
}

/**
 * A second edit on a drop's result, as the page makes it: growth on atom `grow` (one that carries no wedge) and a drop of atom `from` onto
 * atom `to`, neither refused; the result opens again.
 */
async function editedAgain(made: Model, grow: number, [from, to]: readonly [number, number]) {
  const { molecule, shape } = made;
  expect(() => openingEngine(molecule, shape, true)).not.toThrow();
  const grown = await growCarbon({ molecule, shape, atomId: molecule.atoms[grow]!.id, tools, settle: true, timeLimitMs: 30_000 });
  expect(grown.status, grown.status === "refused" ? `growth on atom ${grow + 1}: ${grown.reason}` : "").toBe("grown");
  const again = await closeRing({ ...made, fromAtomId: molecule.atoms[from]!.id, toAtomId: molecule.atoms[to]!.id, hydrogens: givingHydrogens(molecule, shape, from, to), tools });
  expect(again.status, again.status === "refused" ? `drop of atom ${from + 1} on ${to + 1}: ${again.reason}` : "").not.toBe("refused");
}

describe("a trans double bond in a new ring", () => {
  it("closes the owner's ketone, CH3 on CH3, to cyclohex-2-enone: the double bond turned cis, its lost side named", LIMIT, async () => {
    const { model, result } = await dropped("CCC(=O)/C=C/C", 0, 6);
    if (result.status !== "closed") throw new Error(result.status);
    expect(result.ringSize).toBe(6);
    expect(smilesOf(result.molecule)).toBe(canonical("O=C1C=CCCC1"));
    const element = (id: string) => model.molecule.atoms.find(atom => atom.id === id)!.element;
    const double = model.molecule.bonds.find(bond => bond.order === "double" && element(bond.fromAtomId) === "C" && element(bond.toAtomId) === "C")!;
    expect(drawingStereo(rdkit, model.molecule).doubles.has(double.id)).toBe(true);
    expect(result.note?.sidesGone).toEqual([double.id]);
    expect(drawingStereo(rdkit, result.molecule).doubles.has(double.id)).toBe(false);
    // C3-C5=C6-C7 is cis in the model: the ring's own bonds on one side.
    expect(Math.abs(torsion(whole(result.shape), 2, 4, 5, 6))).toBeLessThan(Math.PI / 2);
  });

  it("closes the same ketone drawn Z with nothing to say about its side", LIMIT, async () => {
    const { result } = await dropped("CCC(=O)/C=C\\C", 0, 6);
    expect(smilesOf(result.molecule)).toBe(canonical("O=C1C=CCCC1"));
    expect(result.note?.sidesGone).toBeUndefined();
    expect(result.note?.overfull).toBeUndefined();
  });

  it("keeps (E)-dec-2-ene's trans side in a new ring of 8 and of 10, in the drawing and in the model", LIMIT, async () => {
    for (const [b, ring, product] of [[7, 8, "C1/C=C/CCCCC1CC"], [9, 10, "C1/C=C/CCCCCCC1"]] as const) {
      const { model, result } = await dropped("C/C=C/CCCCCCC", 0, b);
      if (result.status !== "closed") throw new Error(result.status);
      expect(result.ringSize).toBe(ring);
      const double = model.molecule.bonds.find(bond => bond.order === "double")!;
      expect(drawingStereo(rdkit, result.molecule).doubles.has(double.id), `ring of ${ring}`).toBe(true);
      expect(smilesOf(result.molecule)).toBe(canonical(product));
      expect(result.note?.sidesGone).toBeUndefined();
      expect(Math.abs(torsion(whole(result.shape), 0, 1, 2, 3)), `ring of ${ring}`).toBeGreaterThan(Math.PI / 2);
    }
  });
});

describe("a stated side at an end of the new bond", () => {
  it("keeps (E)-dec-2-ene's side in the model when C3 closes a five-ring, and draws it open where the flat drawing can't show it", LIMIT, async () => {
    const { model, result } = await dropped("C/C=C/CCCCCCC", 2, 6);
    if (result.status !== "closed") throw new Error(result.status);
    expect(result.ringSize).toBe(5);
    const double = model.molecule.bonds.find(bond => bond.order === "double")!;
    const reading = drawingStereo(rdkit, result.molecule);
    // Stated as the model shows it, or open and named: never another side.
    if (result.note?.opened) {
      expect(result.note.opened).toEqual([double.id]);
      expect(result.declared.dropped?.opened).toEqual([double.id]);
      expect(result.molecule.bonds.find(bond => bond.id === double.id)!.stereo).toBe("either");
      expect(reading.doubles.has(double.id)).toBe(false);
    } else {
      expect(reading.doubles.has(double.id)).toBe(true);
    }
    // C1 stays trans to C4 in the model.
    expect(Math.abs(torsion(whole(result.shape), 0, 1, 2, 3))).toBeGreaterThan(Math.PI / 2);
  });
});

describe("a stated center at an end of the new bond", () => {
  it("keeps its configuration: the new neighbor stands where the hydrogen was (F[C@@H]1CCCCC1C, C2 on C5)", LIMIT, async () => {
    // C2 has F, C3 and C7 (indices 0, 2, 6) and a hydrogen; the new bond takes the hydrogen's place. The drawn marks follow the model.
    const { model, result } = await dropped("F[C@@H]1CCCCC1C", 1, 4);
    const [leaving] = givingHydrogens(model.molecule, model.shape, 1, 4);
    const near = [0, 2, 6];
    // The neighbor that leaves (the hydrogen, in the model) and the one that comes (C5, in the result) stand on the same side of the other three.
    const before = hand(whole(model.shape), near, model.molecule.atoms.length + leaving!);
    expect(before).not.toBe(0);
    expect(hand(whole(result.shape), near, 4)).toBe(before);
    // A mark the drawing has to turn to say so is named; a center that turned over is not what the note speaks of.
    expect(result.declared.dropped?.marksGone).toBeUndefined();
    // The next edit: the CH2 between the ends (C4) is no center, and asks nothing of the growth on C8 or of the drop from it.
    await editedAgain(result, 7, [7, 2]);
  });

  it("keeps both ends' configurations where the hydrogens face the same way, and names the one that turns over where they don't: 1,4-dimethylcyclohexane, C2 on C5", LIMIT, async () => {
    // Bridged across the ring (bicyclo[2.2.0]hexane): each end's new bond stands where its hydrogen was in the cis isomer; in the trans one
    // the shape comes out unsettled with an end turned over, whose mark the note names (its neighbor that leaves and the one that comes are compared).
    for (const [smiles, cis] of [["C[C@H]1CC[C@H](C)CC1", true], ["C[C@H]1CC[C@@H](C)CC1", false]] as const) {
      const { model, result } = await dropped(smiles, 1, 4);
      const leaving = givingHydrogens(model.molecule, model.shape, 1, 4);
      const turnedOver = ([[1, [0, 2, 7], leaving[0]!, 4], [4, [3, 5, 6], leaving[1]!, 1]] as const).filter(([, near, h, coming]) =>
        hand(whole(result.shape), near, coming) !== hand(whole(model.shape), near, model.molecule.atoms.length + h));
      expect(turnedOver.length === 0, smiles).toBe(cis);
      const marked = (result.note?.marks ?? []).map(id => result.molecule.bonds.find(bond => bond.id === id)!.fromAtomId);
      for (const [center] of turnedOver) expect(marked, `${smiles}: C${center + 1} turned over`).toContain(model.molecule.atoms[center]!.id);
      // What the drawing says of its marks is named and declared as it is.
      const { marksGone = [], marksTurned = [] } = result.declared.dropped ?? {};
      expect([...marksGone, ...marksTurned].sort(), smiles).toEqual([...(result.note?.marks ?? [])].sort());
    }
  });
});

describe("a stated center on the ring a bond closes, at neither end of it (or beside one)", () => {
  // Each row: the molecule, the two atoms, and each stated center with three of its neighbors (to read its hand).
  it.each([
    ["C[C@H]1CCCC[C@@H]1C", 0, 5, [[1, [0, 2, 6]], [6, [1, 5, 7]]], false],
    ["C[C@H]1CCCC[C@H]1C", 0, 5, [[1, [0, 2, 6]], [6, [1, 5, 7]]], false],
    // Two centers on a five-ring, neither at an end of the new bond: a drop the drop before 0c1b1caae refused.
    ["C[C@@H](O)C[C@H](C)CC", 0, 6, [[1, [0, 2, 3]], [4, [3, 5, 6]]], false],
    // Here no shape keeps the center on the ring (the drawing's mark is taken away and named, not turned to follow the model).
    ["C[C@H]1CC[C@@H](C)CC1", 0, 4, [[1, [0, 2, 7]], [4, [3, 5, 6]]], true]
  ] as const)("is never refused, and a center that turned over shows it in the note: %s, atom %i on %i", LIMIT, async (smiles, a, b, centers, takenAway) => {
    const { model, result } = await dropped(smiles, a, b);
    const marks = result.note?.marks ?? [];
    for (const [center, near] of centers) {
      const id = model.molecule.atoms[center]!.id;
      const kept = handFrom(whole(result.shape), center, near) === handFrom(whole(model.shape), center, near);
      const named = marks.some(mark => model.molecule.bonds.find(bond => bond.id === mark)?.fromAtomId === id);
      expect(kept || named, `${smiles}: the center at C${center + 1} turned over and the note does not say so`).toBe(true);
    }
    // What the drop named as gone or turned is declared, and nothing else of a mark is.
    const { marksGone = [], marksTurned = [] } = result.declared.dropped ?? {};
    expect([...marksGone, ...marksTurned].sort()).toEqual([...marks].sort());
    if (takenAway) {
      expect(marksGone.length).toBeGreaterThan(0);
      for (const id of marksGone) expect(result.molecule.bonds.find(bond => bond.id === id)!.display?.bondStyle).toBeUndefined();
    }
  });
});

describe("a result is a model that can be edited", () => {
  it("opens again, and takes the next edit, after a drop made a trans ring of eight: (E)-dec-2-ene, C1 on C8", LIMIT, async () => {
    const { model, result } = await dropped("C/C=C/CCCCCCC", 0, 7);
    if (result.status !== "closed") throw new Error(result.status);
    expect(result.ringSize).toBe(8);
    // The double bond is trans in the ring, as the drawing states it: no refusal of any size of ring.
    expect(Math.abs(torsion(whole(result.shape), 0, 1, 2, 3))).toBeGreaterThan(Math.PI / 2);
    expect(() => openingEngine(result.molecule, result.shape, true)).not.toThrow();
    const next = await growCarbon({ molecule: result.molecule, shape: result.shape, atomId: model.molecule.atoms[9]!.id, tools, settle: true, timeLimitMs: 30_000 });
    expect(next.status, next.status === "refused" ? next.reason : "").toBe("grown");
  });
});

describe("an end whose hydrogens the drawing raises", () => {
  it.each([["CSCCC", 1, 4, "a ring closure: S2 takes its third bond"], ["CSC.C", 1, 3, "a join: S2 takes its third bond"],
    ["CP(C)C.C", 1, 4, "a join: P2 takes its fourth"], ["CP(C)CCC", 1, 5, "a ring closure: P2 takes its fourth"]] as const)("gives %s one hydrogen more, in the model and the note, and declares it (case %#)", LIMIT, async (smiles, a, b, _why) => {
    const { model, result } = await dropped(smiles, a, b);
    const atom = model.molecule.atoms[a]!;
    // The drawing has one hydrogen on it now (the helper asked that every atom has as many as the drawing gives it); it had none.
    expect(model.shape.hydrogenParents.filter(parent => parent === a)).toHaveLength(0);
    expect(result.shape.hydrogenParents.filter(parent => parent === a)).toHaveLength(1);
    expect(drawnHydrogenCounts(result.molecule)[a]).toBe(1);
    expect(result.note?.hydrogens).toEqual([atom.id]);
    expect(result.declared.dropped?.raised).toEqual([{ id: atom.id, hydrogens: 1 }]);
  });
});

describe("a bond the engine can't settle well", () => {
  it("bonds benzene's meta carbons, unsettled: the start with the ends nearest, and says so", LIMIT, async () => {
    const { result } = await dropped("c1ccccc1", 0, 2);
    if (result.status !== "closed") throw new Error(result.status);
    expect(result.ringSize).toBe(3);
    expect(result.note?.shape).toBe("unsettled");
    expect(result.resting).toBe(false);
    expect(result.settleOn).toBe(false);
  });

  it("takes a terminal alkyne's hydrogen like any other, into a strained five-ring", LIMIT, async () => {
    const { model, result } = await dropped("C#CCCC", 0, 4);
    if (result.status !== "closed") throw new Error(result.status);
    expect(result.ringSize).toBe(5);
    expect(result.gone).toHaveLength(2);
    expect(result.shape.hydrogenParents).toHaveLength(model.shape.hydrogenParents.length - 2);
    expect(result.note?.overfull).toBeUndefined();
    expect(result.note?.shape).toBeDefined();
  });
});

describe("an end with no hydrogen to give", () => {
  it("takes one bond more than its element can have, named overfull: a quaternary carbon, a C=O's carbon and oxygen, F, N+ and O-", LIMIT, async () => {
    for (const [smiles, full, other] of [["CC(C)(C)CCC", 1, 6], ["CC(=O)CCC", 1, 5], ["CC(=O)CCCC", 2, 6], ["FCCCC", 0, 4], ["C[N+](C)(C)CCCC", 1, 7],
      ["[O-]CCCC", 0, 4]] as const) {
      const { model, result } = await dropped(smiles, full, other);
      const id = model.molecule.atoms[full]!.id;
      expect(result.note?.overfull, smiles).toEqual([id]);
      expect(result.declared.dropped?.full, smiles).toEqual([id]);
      // The other end gives one hydrogen; the full end has none to give.
      expect(result.gone, smiles).toHaveLength(1);
      expect(result.shape.hydrogenParents.filter(parent => parent === full)).toHaveLength(0);
    }
  });
});

describe("a clock of 1 ms", () => {
  it("still makes the bond in a ring closure and in a join of two pieces", LIMIT, async () => {
    const ring = await dropped("CCCCCC", 0, 5, 1);
    expect(ring.result.status).toBe("closed");
    expect(ring.result.resting).toBe(false);
    const join = await dropped("CC.CC", 1, 2, 1);
    expect(join.result.status).toBe("joined");
    expect(smilesOf(join.result.molecule)).toBe(canonical("CCCC"));
  });
});

describe("a stated center or side that ends is named", () => {
  it("names the center that two equal groups leave without one: C[C@H](O)CC, its ends closed to cyclobutanol", LIMIT, async () => {
    const { model, result } = await dropped("C[C@H](O)CC", 0, 4);
    expect(result.note?.centersEnded).toEqual([model.molecule.atoms[1]!.id]);
    // The wedge stays on the center that ended, as the eraser and the flat drawing leave it.
    expect(result.molecule.bonds.filter(bond => bond.display?.bondStyle === "hashed" || bond.display?.bondStyle === "wedge")).toHaveLength(1);
    await editedAgain(result, 2, [2, 4]);
  });

  it("names it when a join makes two equal groups, and the side that two equal groups leave open", LIMIT, async () => {
    // Methane on the CH3 of (S)-butan-2-ol: C2 has two ethyls now. Methane on C2 of (E)-but-2-ene: C2 has two methyls, so the side is gone.
    const center = await dropped("C.C[C@H](O)CC", 0, 1);
    expect(center.result.note?.centersEnded).toEqual([center.model.molecule.atoms[2]!.id]);
    await editedAgain(center.result, 4, [4, 3]);
    const side = await dropped("C.C/C=C/C", 0, 2);
    const double = side.model.molecule.bonds.find(bond => bond.order === "double")!;
    expect(side.result.note?.sidesEnded).toEqual([double.id]);
    expect(side.result.note?.opened).toBeUndefined();
    await editedAgain(side.result, 4, [4, 1]);
  });

  it("is not told of a center whose own mark went: that is under the marks", LIMIT, async () => {
    // Both ends of C[C@@H]1C[C@H](C)C[C@@H](C)C1, C4 on C7 and back, were refused: the far center C2 named a problem no mark of the ends could mend.
    for (const [a, b] of [[3, 6], [6, 3]] as const) {
      const { result } = await dropped("C[C@@H]1C[C@H](C)C[C@@H](C)C1", a, b);
      const marks = result.note?.marks ?? [];
      expect(marks.length).toBeGreaterThan(0);
      const marked = marks.map(id => result.molecule.bonds.find(bond => bond.id === id)!.fromAtomId);
      expect(result.note?.centersEnded?.filter(id => marked.includes(id)) ?? []).toEqual([]);
      await editedAgain(result, 8, [8, 0]);
    }
  });
});

describe("the last resort, when no shape keeps the chemistry", () => {
  it("loses the mark of a center that turned over and opens a side, in one drop: two stated sides and two stated centers, C3 on C8", LIMIT, async () => {
    // Each alkene carbon at an end of the new bond states a side no shape can show with the other's; the bridge turns a ring center over.
    const { model, result } = await dropped("C/C=C/[C@H]1CC[C@H](/C=C/C)CC1", 2, 7);
    const { marksGone = [], marksTurned = [], opened = [] } = result.declared.dropped ?? {};
    expect(result.note?.shape).toBe("unsettled");
    expect(opened).toHaveLength(1);
    const near = (center: number) => model.molecule.bonds.flatMap(bond => [bond.fromAtomId, bond.toAtomId].includes(model.molecule.atoms[center]!.id)
      ? [model.molecule.atoms.findIndex(atom => atom.id === (bond.fromAtomId === model.molecule.atoms[center]!.id ? bond.toAtomId : bond.fromAtomId))] : []);
    const turnedOver = [3, 6].filter(center => handFrom(whole(result.shape), center, near(center)) !== handFrom(whole(model.shape), center, near(center)));
    expect(turnedOver.length).toBeGreaterThan(0);
    // Its wedge goes, as it does when no side is opened: it is not left standing, nor turned to say the other hand.
    for (const center of turnedOver) {
      const mark = model.molecule.bonds.find(bond => bond.fromAtomId === model.molecule.atoms[center]!.id && bond.display?.bondStyle !== undefined && bond.display.bondStyle !== "single" as never)!;
      expect(marksGone, `C${center + 1}`).toContain(mark.id);
      expect(marksTurned).not.toContain(mark.id);
    }
    await editedAgain(result, 0, [0, 11]);
  });
});

describe("a bond the drawing and the model must agree on", () => {
  it("takes one more bond on a sulfone's S (CS(=O)(=O)CCC, S on C5): seven lines, read as an atom RDKit puts no limit on", LIMIT, async () => {
    const { model, result } = await dropped("CS(=O)(=O)CCC", 1, 5);
    expect(result.note?.overfull).toEqual([model.molecule.atoms[1]!.id]);
    await editedAgain(result, 6, [6, 0]);
  });

  it("joins an end that states its hydrogens, as the flat drawing does (CCC.C, CH3 and CH2 stated): the drawing clears the count, the model gets no hydrogen more", LIMIT, async () => {
    const model = await workshopModel(tools, rdkit, "CCC.C");
    const stated = { ...model, molecule: { ...model.molecule, atoms: model.molecule.atoms.map((atom, i) => i < 2 ? { ...atom, hydrogenCount: i === 0 ? 3 : 2 } : atom) } };
    const { result } = await droppedOn(stated, "CCC.C with stated counts", 0, 3);
    expect(result.status).toBe("joined");
    expect(result.note?.hydrogens).toBeUndefined();
    await editedAgain(result, 2, [2, 0]);
  });
});

describe("a ring closed across a CH2: the hydrogen that gives way is the one that lets the shape settle", () => {
  // The drawing says nothing of which of a CH2's two hydrogens is which: the engine added them. Where the nearest pair leaves the two that stay
  // on opposite faces of the new small ring, no shape settles; the CH2's other hydrogen gone, the same drop does.
  // Each row: the molecule, the two atoms (drawn indices), then a growth and a second drop on the result, as the page makes them.
  it.each([
    ["C1CCCCC1", 0, 3, 1, [1, 5]],
    ["CC1CCCCC1", 0, 3, 4, [4, 0]],
    ["CC1CCCCC1", 1, 4, 0, [0, 3]],
    ["CCC1CCCCC1", 0, 5, 7, [7, 3]],
    ["C1CCC2CCCCC2C1", 0, 5, 1, [1, 7]],
    ["C1CCNCC1", 1, 4, 0, [0, 2]]
  ] as const)("settles %s, atom %i on %i, with one hydrogen of each end gone, and the result takes the next edit (case %#)", LIMIT, async (smiles, a, b, grow, again) => {
    const { model, result } = await dropped(smiles, a, b);
    if (result.status !== "closed") throw new Error(result.status);
    expect(result.note?.shape, smiles).toBeUndefined();
    expect(result.resting || result.settleOn !== undefined).toBe(true);
    // `gone` names one added hydrogen of the input's shape on each end, in the order of the ends.
    expect(result.gone).toHaveLength(2);
    expect(result.gone.map(h => model.shape.hydrogenParents[h])).toEqual([a, b]);
    // The hydrogens that stay are there once each: every atom has the input's count, but an end, one fewer.
    const count = (parents: readonly number[], atom: number) => parents.filter(parent => parent === atom).length;
    model.molecule.atoms.forEach((_, i) => expect(count(result.shape.hydrogenParents, i), `${smiles} atom ${i + 1}`)
      .toBe(count(model.shape.hydrogenParents, i) - (i === a || i === b ? 1 : 0)));
    expect(result.shape.hydrogens.length).toBe(model.shape.hydrogens.length - 6);
    await editedAgain(result, grow, again);
  });

  it("leaves a drop that settled at once as it was: C1 on C3 of cyclohexane, C1 on C5 of methylcyclohexane, hexane's ends, C1 on C5 of cyclooctane", LIMIT, async () => {
    for (const [smiles, a, b] of [["C1CCCCC1", 0, 2], ["CC1CCCCC1", 0, 4], ["CCCCCC", 0, 5], ["C1CCCCCCC1", 0, 4]] as const) {
      const { model, result } = await dropped(smiles, a, b);
      expect(result.note?.shape, smiles).toBeUndefined();
      // The nearest pair, as the page passed it.
      expect(result.gone, smiles).toEqual(givingHydrogens(model.molecule, model.shape, a, b));
    }
  });

  it("still lands a bond that no pair of hydrogens settles, unsettled: CCCCc1ccccc1, C1 on C7", LIMIT, async () => {
    const { result } = await dropped("CCCCc1ccccc1", 0, 6);
    expect(result.note?.shape).toBe("unsettled");
    expect(result.settleOn).toBe(false);
  });
});

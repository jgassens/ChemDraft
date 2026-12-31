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
import { drawingStereo } from "./drawingStereo";
import { whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { at, cross, dot, sub } from "./geometry";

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
  const model = await workshopModel(tools, rdkit, smiles);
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

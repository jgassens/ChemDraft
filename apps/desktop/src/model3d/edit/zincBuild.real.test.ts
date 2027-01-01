// Building a zinc complex on the model, step by step, on the real engine module and RDKit: a zinc typed over a carbon,
// grown by the Dative Bond tool, donors dropped onto it, carbons and element keys on it, until it holds four to six.
// After each step the zinc is read back here, not by the code under test: its partners, their lengths (within the ranges
// zincEdit allows), nothing else as near; the hydrogens are the app's count, and RDKit reads the drawing in the shape.
import { isDativeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { zincDativeBonds, zincShapeNote } from "../zinc";
import { ZincDrawing } from "../zincTestKit";
import { changeElement, type AtomChange } from "./changeElement";
import { closeRing, givingHydrogens, ringPartnerRefusal } from "./closeRing";
import { drawingStereo } from "./drawingStereo";
import { NO_SINGLE_ATOM_SHAPE, engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, staleFields, workshopModel } from "./editTestKit";
import { at, dist, soundShape } from "./geometry";
import { growCarbon } from "./growCarbon";
import { nextBondOrder, setBondOrder, type SetBondOrderInput } from "./setBondOrder";
import { typedAtom } from "./typedAtom";
import { zincBondRange } from "./zincEdit";
import { zincModel } from "./zincEditKit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
const SLOW = 30_000;
type Model = { molecule: MoleculeObject; shape: EditShape };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 120_000);
afterAll(() => resetRdkitForTesting());

const index = (molecule: MoleculeObject, id: string) => molecule.atoms.findIndex(atom => atom.id === id);
const partnersOf = (molecule: MoleculeObject, i: number) => molecule.bonds.flatMap(({ fromAtomId, toAtomId }) => {
  const [a, b] = [index(molecule, fromAtomId), index(molecule, toAtomId)];
  return a === i ? [b] : b === i ? [a] : [];
}).sort((p, q) => p - q);
const bondBetween = (molecule: MoleculeObject, a: number, b: number) => molecule.bonds.find(bond =>
  [bond.fromAtomId, bond.toAtomId].sort().join() === [molecule.atoms[a]!.id, molecule.atoms[b]!.id].sort().join())!;
const zincOf = (molecule: MoleculeObject) => molecule.atoms.findIndex(atom => atom.element === "Zn");
const nitrogens = (molecule: MoleculeObject) => molecule.atoms.flatMap((atom, i) => atom.element === "N" ? [i] : []);
const oxygen = (molecule: MoleculeObject, charge: number) => molecule.atoms.findIndex(atom => atom.element === "O" && atom.formalCharge === charge &&
  (charge !== 0 || molecule.bonds.filter(bond => [bond.fromAtomId, bond.toAtomId].includes(atom.id)).length === 1));
/** The size of the smallest ring through the zinc and its partner `donor`, by the bonds. */
function ringOf(molecule: MoleculeObject, zinc: number, donor: number): number {
  const away = new Map([[donor, 0]]);
  const queue = [donor];
  for (let k = 0; k < queue.length; k++) {
    for (const next of partnersOf(molecule, queue[k]!)) {
      if (away.has(next) || (queue[k] === donor && next === zinc)) continue;
      away.set(next, away.get(queue[k]!)! + 1);
      queue.push(next);
    }
  }
  return away.get(zinc)! + 1;
}

/** The model is sound, as the drawing says: read here. */
function sound({ molecule, shape }: Model, step: string) {
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  expect(soundShape(graph, whole(shape)), step).toBeUndefined();
  expect(drawingStereo(rdkit, molecule).check(shape.drawn), step).toBeUndefined();
  const counts = drawnHydrogenCounts(molecule);
  expect(molecule.atoms.map((_, i) => shape.hydrogenParents.filter(parent => parent === i).length), step).toEqual(counts.map(count => count ?? 0));
  const full = [...shape.drawn, ...shape.hydrogens];
  const n = molecule.atoms.length;
  molecule.atoms.forEach((atom, zinc) => {
    if (atom.element !== "Zn") return;
    const partners = partnersOf(molecule, zinc);
    // Measured lengths are the engine's from four partners on; a zinc being built has plain UFF's, noted as a rough guide.
    for (const partner of partners.length < 4 ? [] : partners) {
      const [least, most] = zincBondRange("Zn", molecule.atoms[partner]!.element)!;
      const length = dist(full, zinc, partner);
      expect(length, `${step}: Zn${zinc + 1}–${molecule.atoms[partner]!.element}${partner + 1}`).toBeGreaterThanOrEqual(least);
      expect(length, `${step}: Zn${zinc + 1}–${molecule.atoms[partner]!.element}${partner + 1}`).toBeLessThanOrEqual(most);
    }
    // As near as zincEdit lets an atom come that the zinc does not hold: 2 Å for a hydrogen or an atom bonded to a partner.
    const beside = (i: number) => i >= n || partners.some(p => partnersOf(molecule, p).includes(i));
    const near = Array.from({ length: full.length / 3 }, (_, i) => i)
      .filter(i => i !== zinc && !partners.includes(i) && dist(full, zinc, i) < (beside(i) ? 2 : 2.42));
    expect(near, `${step}: atoms as near the zinc as a partner`).toEqual([]);
  });
}

async function grown(now: Model, atom: number, kind: { element?: string; dative?: true; charge?: number } = {}): Promise<Model> {
  const result = await growCarbon({ ...now, atomId: now.molecule.atoms[atom]!.id, ...kind, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "grown") throw new Error(`grow on ${atom + 1}: ${result.reason}`);
  const after = { molecule: result.molecule, shape: result.settled! };
  sound(after, `grow on ${atom + 1}`);
  return after;
}
async function typed(now: Model, atom: number, change: string | AtomChange): Promise<Model> {
  const result = await changeElement({ ...now, atomId: now.molecule.atoms[atom]!.id, element: change, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "changed") throw new Error(`type on ${atom + 1}: ${result.reason}`);
  const after = { molecule: result.molecule, shape: result.settled! };
  sound(after, `type on ${atom + 1}`);
  return after;
}
async function ordered(now: Model, a: number, b: number, order?: "dative" | "single"): Promise<Model> {
  const bondId = bondBetween(now.molecule, a, b).id;
  const result = await setBondOrder({ ...now, bondId, ...(order ? { order } : {}), tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "set") throw new Error(`order of ${a + 1}–${b + 1}: ${result.reason}`);
  const after = { molecule: result.molecule, shape: result.settled! };
  sound(after, `order of ${a + 1}–${b + 1}`);
  return after;
}
async function dropped(now: Model, from: number, to: number, dative?: true): Promise<Model> {
  const hydrogens = givingHydrogens(now.molecule, now.shape, from, to, dative);
  if (!hydrogens) throw new Error(`drop ${from + 1} on ${to + 1}: no hydrogen to give`);
  const result = await closeRing({ ...now, fromAtomId: now.molecule.atoms[from]!.id, toAtomId: now.molecule.atoms[to]!.id, hydrogens, ...(dative ? { dative } : {}), tools, timeLimitMs: SLOW });
  if (result.status !== "closed") throw new Error(`drop ${from + 1} on ${to + 1}: ${result.reason}`);
  const after = { molecule: result.molecule, shape: result.shape };
  sound(after, `drop ${from + 1} on ${to + 1}`);
  return after;
}
const hydrogensOn = ({ shape }: Model, atom: number) => shape.hydrogenParents.filter(parent => parent === atom).length;

describe("a zinc built on the model", () => {
  it("a: a carbon on a secondary amine, Zn typed on it, then the Dative Bond tool on the N–Zn bond", async () => {
    let now = await workshopModel(tools, rdkit, "CNC");
    const n = nitrogens(now.molecule)[0]!;
    expect(hydrogensOn(now, n)).toBe(1);
    now = await grown(now, n);
    const carbon = now.molecule.atoms.length - 1;
    expect(hydrogensOn(now, n)).toBe(0);
    now = await typed(now, carbon, { element: "Zn", typed: true });
    expect(now.molecule.atoms[carbon]).toMatchObject({ element: "Zn", formalCharge: 0 });
    expect(hydrogensOn(now, carbon)).toBe(0);
    expect(zincDativeBonds(now.molecule)).toEqual([]);
    expect(zincShapeNote(now.molecule)).toContain("The zinc has 1 partner");
    now = await ordered(now, n, carbon, "dative");
    expect(zincDativeBonds(now.molecule)).toEqual([{ donorAtomId: now.molecule.atoms[n]!.id, zincAtomId: now.molecule.atoms[carbon]!.id }]);
    expect(hydrogensOn(now, n)).toBe(1);
    expect(zincShapeNote(now.molecule)).toContain("Type Zn2+ on it");
  }, LIMIT);

  it("b: one Dative Bond tool click on a pyridine nitrogen puts a zinc there, 2+", async () => {
    let now = await workshopModel(tools, rdkit, "c1ccncc1");
    const n = nitrogens(now.molecule)[0]!;
    now = await grown(now, n, { element: "Zn", dative: true });
    const zinc = zincOf(now.molecule);
    expect(now.molecule.atoms[zinc]).toMatchObject({ element: "Zn", formalCharge: 2 });
    expect(zincDativeBonds(now.molecule)).toEqual([{ donorAtomId: now.molecule.atoms[n]!.id, zincAtomId: now.molecule.atoms[zinc]!.id }]);
    expect(now.molecule.atoms[n]!.formalCharge).toBe(0);
  }, LIMIT);

  it("h: another metal typed over the zinc is refused in plain words, and nothing changes", async () => {
    let now = await workshopModel(tools, rdkit, "c1ccncc1");
    now = await grown(now, nitrogens(now.molecule)[0]!, { element: "Zn", dative: true });
    const zinc = zincOf(now.molecule);
    const before = structuredClone(now);
    for (const [text, name] of [["Fe", "iron"], ["Cu2+", "copper"], ["Pd", "palladium"], ["Mg", "magnesium"]] as const) {
      const reading = typedAtom(text);
      expect(reading).toEqual({ status: "refused", reason: `The 3D model can hold zinc, but not ${name} yet.` });
      const element = text.replace(/\d?\+$/, "");
      const result = await changeElement({ ...now, atomId: now.molecule.atoms[zinc]!.id, element: { element, typed: true }, tools, settle: true, timeLimitMs: SLOW });
      expect(result).toEqual({ status: "refused", reason: `The 3D model can hold zinc, but not ${name} yet.` });
    }
    expect(now).toEqual(before);
  }, LIMIT);

  it("c: a second donor of the molecule dropped on the zinc by the Dative Bond tool, or the zinc on it: chelate rings of 4 to 7", async () => {
    // [SMILES, the donor the zinc grows on, the donor dropped (by its place among N and O), the zinc dragged, ring size]
    const cases: [string, string, (m: MoleculeObject) => [number, number], boolean, number][] = [
      ["2,2'-bipyridine", "c1ccc(-c2ccccn2)nc1", m => [nitrogens(m)[0]!, nitrogens(m)[1]!], false, 5],
      ["ethylenediamine", "NCCN", m => [nitrogens(m)[0]!, nitrogens(m)[1]!], true, 5],
      ["acetate", "CC(=O)[O-]", m => [oxygen(m, -1), oxygen(m, 0)], false, 4],
      ["1,3-diaminopropane", "NCCCN", m => [nitrogens(m)[0]!, nitrogens(m)[1]!], true, 6],
      ["1,4-diaminobutane", "NCCCCN", m => [nitrogens(m)[0]!, nitrogens(m)[1]!], false, 7]
    ];
    for (const [name, smiles, donors, zincDragged, ring] of cases) {
      let now = await workshopModel(tools, rdkit, smiles);
      const [first, second] = donors(now.molecule);
      const hydrogens = hydrogensOn(now, second);
      now = await grown(now, first, { element: "Zn", dative: true });
      const zinc = zincOf(now.molecule);
      now = zincDragged ? await dropped(now, zinc, second, true) : await dropped(now, second, zinc, true);
      expect(partnersOf(now.molecule, zinc), name).toEqual([first, second].sort((p, q) => p - q));
      expect(hydrogensOn(now, second), name).toBe(hydrogens);
      expect(zincDativeBonds(now.molecule).map(bond => bond.donorAtomId).sort(), name)
        .toEqual([first, second].map(i => now.molecule.atoms[i]!.id).sort());
      expect(ringOf(now.molecule, zinc, second), name).toBe(ring);
    }
  }, LIMIT);

  it("c: bis(pyridylmethyl)amine holds the zinc by all three nitrogens", async () => {
    let now = await workshopModel(tools, rdkit, "c1ccc(CNCc2ccccn2)nc1");
    const amine = nitrogens(now.molecule).find(i => partnersOf(now.molecule, i).length === 2 && now.molecule.atoms[i]!.element === "N" &&
      partnersOf(now.molecule, i).every(j => partnersOf(now.molecule, j).length === 2))!;
    const pyridines = nitrogens(now.molecule).filter(i => i !== amine);
    now = await grown(now, amine, { element: "Zn", dative: true });
    const zinc = zincOf(now.molecule);
    now = await dropped(now, zinc, pyridines[0]!, true);
    now = await dropped(now, pyridines[1]!, zinc, true);
    expect(partnersOf(now.molecule, zinc)).toEqual([amine, ...pyridines].sort((p, q) => p - q));
    expect(hydrogensOn(now, amine)).toBe(1);
    expect(zincShapeNote(now.molecule)).toContain("The zinc has 3 partners");
  }, LIMIT);

  it("d: the Bond tool's drop makes an ordinary bond for one of the donor's hydrogens, a dative bond where there is none, and says what an atom with neither can't give", async () => {
    // Salicylaldehyde N-methylimine: the zinc on the imine nitrogen, then the phenol's oxygen dropped on it.
    let now = await workshopModel(tools, rdkit, "Oc1ccccc1C=NC");
    const imine = nitrogens(now.molecule)[0]!;
    const phenol = oxygen(now.molecule, 0);
    now = await grown(now, imine, { element: "Zn", dative: true });
    const zinc = zincOf(now.molecule);
    expect(hydrogensOn(now, phenol)).toBe(1);
    now = await dropped(now, phenol, zinc);
    expect(hydrogensOn(now, phenol)).toBe(0);
    expect(zincDativeBonds(now.molecule).map(bond => bond.donorAtomId)).toEqual([now.molecule.atoms[imine]!.id]);
    expect(ringOf(now.molecule, zinc, phenol)).toBe(6);

    let bipy = await workshopModel(tools, rdkit, "c1ccc(-c2ccccn2)nc1");
    const [n1, n2] = nitrogens(bipy.molecule);
    bipy = await grown(bipy, n1!, { element: "Zn", dative: true });
    // The second nitrogen has no hydrogen but a lone pair left: the Bond tool's drop makes the dative bond, as the Dative Bond tool's does.
    const [from, to] = [bipy.molecule.atoms[n2!]!.id, bipy.molecule.atoms[zincOf(bipy.molecule)]!.id];
    const result = await closeRing({ ...bipy, fromAtomId: from, toAtomId: to, hydrogens: [], tools });
    expect(result).toMatchObject({ status: "closed", declared: { addedDative: true } });
    if (result.status !== "closed") throw new Error(result.reason);
    expect(zincDativeBonds(result.molecule).map(bond => bond.donorAtomId).sort()).toEqual([bipy.molecule.atoms[n1!]!.id, from].sort());
    // A carbon with no hydrogen has neither to give: said so, and the Dative Bond tool refuses it as well.
    const carbon = bipy.molecule.atoms.findIndex((atom, i) => atom.element === "C" && !hydrogensOn(bipy, i));
    const refusal = ringPartnerRefusal(bipy.molecule, bipy.shape, bipy.molecule.atoms[carbon]!.id, to);
    expect(refusal).toBe(`C${carbon + 1} has no hydrogen or lone pair to give to the zinc`);
    expect(ringPartnerRefusal(bipy.molecule, bipy.shape, bipy.molecule.atoms[carbon]!.id, to, true)).toBe("carbon has no lone pair to give");
  }, LIMIT);

  it("e: a carbon on the zinc made an oxygen or a nitrogen by its key, then water or an amine by the Dative Bond tool", async () => {
    for (const [element, hydrogens] of [["O", 2], ["N", 3]] as const) {
      let now = await workshopModel(tools, rdkit, "c1ccncc1");
      now = await grown(now, nitrogens(now.molecule)[0]!, { element: "Zn", dative: true });
      const zinc = zincOf(now.molecule);
      now = await grown(now, zinc);
      const carbon = now.molecule.atoms.length - 1;
      expect(now.molecule.atoms[carbon]!.element).toBe("C");
      expect(hydrogensOn(now, zinc)).toBe(0);
      now = await typed(now, carbon, element);
      expect(hydrogensOn(now, carbon)).toBe(hydrogens - 1);
      now = await ordered(now, carbon, zinc, "dative");
      expect(hydrogensOn(now, carbon), element).toBe(hydrogens);
      expect(partnersOf(now.molecule, zinc)).toHaveLength(2);
    }
  }, LIMIT);

  it("f: one partner to four, carbons and keys between, also on a donor, then the donors dropped", async () => {
    // Diethylenetriamine on a zinc by its inner nitrogen; water from a carbon; a carbon and its key on the water;
    // then the outer nitrogens dropped, one each way.
    let now = await workshopModel(tools, rdkit, "NCCNCCN");
    const [n1, n4, n7] = nitrogens(now.molecule) as [number, number, number];
    now = await grown(now, n4, { element: "Zn", dative: true });
    const zinc = zincOf(now.molecule);
    now = await grown(now, zinc);
    const oxygen = now.molecule.atoms.length - 1;
    now = await typed(now, oxygen, "O");
    now = await ordered(now, oxygen, zinc, "dative");
    expect(hydrogensOn(now, oxygen)).toBe(2);
    // On the water: a carbon, made a nitrogen by its key (a hydroxylamine on the zinc), then back to a carbon.
    now = await grown(now, oxygen);
    const methyl = now.molecule.atoms.length - 1;
    now = await typed(now, methyl, "N");
    now = await typed(now, methyl, "C");
    expect(partnersOf(now.molecule, zinc)).toHaveLength(2);
    now = await dropped(now, n1, zinc, true);
    expect(zincShapeNote(now.molecule)).toContain("The zinc has 3 partners");
    now = await dropped(now, zinc, n7, true);
    expect(partnersOf(now.molecule, zinc)).toEqual([n1, n4, n7, oxygen].sort((p, q) => p - q));
    expect(zincShapeNote(now.molecule) ?? "").not.toContain("partners");
    // A carbon on a finished zinc takes the bond too, and is said to be rough.
    now = await grown(now, zinc);
    expect(partnersOf(now.molecule, zinc)).toHaveLength(5);
    expect(zincShapeNote(now.molecule)).toContain("The zinc is bonded to carbon, which isn't modeled yet.");
  }, LIMIT);

  it("h: a fourth partner by click, key and dative bond: zinc with N, N and a water, partners kept at each step", async () => {
    let now = await workshopModel(tools, rdkit, "NCCN");
    const [n1, n4] = nitrogens(now.molecule) as [number, number];
    now = await grown(now, n1, { element: "Zn", dative: true });
    const zinc = zincOf(now.molecule);
    now = await dropped(now, n4, zinc, true);
    now = await grown(now, zinc);
    const water = now.molecule.atoms.length - 1;
    now = await typed(now, water, "O");
    now = await ordered(now, water, zinc, "dative");
    const three = partnersOf(now.molecule, zinc);
    expect(three).toEqual([n1, n4, water].sort((p, q) => p - q));
    // The Bond tool's click on a zinc with three partners: the carbon is taken.
    now = await grown(now, zinc);
    const carbon = now.molecule.atoms.length - 1;
    expect(partnersOf(now.molecule, zinc)).toEqual([...three, carbon]);
    expect(zincShapeNote(now.molecule)).toContain("The zinc is bonded to carbon, which isn't modeled yet.");
    now = await typed(now, carbon, "O");
    expect(partnersOf(now.molecule, zinc)).toEqual([...three, carbon]);
    now = await ordered(now, carbon, zinc, "dative");
    expect(partnersOf(now.molecule, zinc)).toEqual([...three, carbon]);
    expect(zincDativeBonds(now.molecule)).toHaveLength(4);
    expect(hydrogensOn(now, carbon)).toBe(2);
    expect(zincShapeNote(now.molecule) ?? "").not.toContain("carbon");
  }, LIMIT);

  // TODO(edit3d-zinc): a fifth and sixth partner by a drop. From a settled four-partner zinc the engine holds the
  // tetrahedral start's arrangement and hydrogen contacts, and refuses every step toward five; it needs a five- or
  // six-coordinate start (RDKit's embedding of the new drawing), which the edit tools can't ask for yet.
  it.skip("f: five and six partners by drops", async () => {
    let now = await workshopModel(tools, rdkit, "NCCNCCNCCNCCNCCN");
    const ns = nitrogens(now.molecule);
    now = await grown(now, ns[2]!, { element: "Zn", dative: true });
    const zinc = zincOf(now.molecule);
    for (const donor of [ns[1]!, ns[3]!, ns[0]!, ns[4]!, ns[5]!]) now = await dropped(now, donor, zinc, true);
    expect(partnersOf(now.molecule, zinc)).toHaveLength(6);
  }, LIMIT);

  it("g: Zn2+ typed over Zn and back, N over a zinc with one partner, Zn over an oxygen", async () => {
    let now = await workshopModel(tools, rdkit, "CNC");
    const n = nitrogens(now.molecule)[0]!;
    now = await grown(now, n);
    const zinc = now.molecule.atoms.length - 1;
    now = await typed(now, zinc, { element: "Zn", typed: true });
    now = await ordered(now, n, zinc, "dative");
    expect(zincShapeNote(now.molecule)).toContain("Type Zn2+ on it");
    now = await typed(now, zinc, { element: "Zn", typed: true, charge: 2 });
    expect(now.molecule.atoms[zinc]!.formalCharge).toBe(2);
    expect(zincShapeNote(now.molecule)).not.toContain("charge");
    now = await typed(now, zinc, { element: "Zn", typed: true });
    expect(now.molecule.atoms[zinc]!.formalCharge).toBe(0);
    // Ordinary again, then a nitrogen typed over the zinc: a hydrazine.
    now = await ordered(now, n, zinc, "single");
    expect(hydrogensOn(now, n)).toBe(0);
    now = await typed(now, zinc, { element: "N", typed: true });
    expect(now.molecule.atoms[zinc]).toMatchObject({ element: "N", formalCharge: 0 });
    expect(hydrogensOn(now, zinc)).toBe(2);

    let ethanol = await workshopModel(tools, rdkit, "CCO");
    const o = oxygen(ethanol.molecule, 0);
    ethanol = await typed(ethanol, o, { element: "Zn", typed: true });
    expect(ethanol.molecule.atoms[o]!.element).toBe("Zn");
    expect(hydrogensOn(ethanol, o)).toBe(0);
    // Its one partner is a carbon: that is said, and the charge it doesn't fit with its one ordinary bond.
    expect(zincShapeNote(ethanol.molecule)).toBe("The zinc is bonded to carbon, which isn't modeled yet. Its shape is only a rough guide. " +
      "The zinc has charge 0 and 1 ordinary bond; together they must make 2. Type Zn+ on it.");
  }, LIMIT);

  it("i: a zinc that is the only atom of its drawing has no 3D shape, said before the engine is asked; a lone water or methane opens", async () => {
    let asked = 0;
    const counted: EditTools = { ...tools, transport: () => { asked += 1; return tools.transport!(); } };
    for (const charge of [2, 0]) {
      const d = new ZincDrawing();
      d.atom({ element: "Zn", x: 100, y: 100, formalCharge: charge });
      await expect(zincModel(counted, d.molecule()), `Zn charge ${charge}`).rejects.toThrow(NO_SINGLE_ATOM_SHAPE);
    }
    expect(NO_SINGLE_ATOM_SHAPE).toBe("There is no 3D shape for a single atom.");
    expect(asked).toBe(0);
    for (const element of ["O", "C"]) {
      const d = new ZincDrawing();
      d.atom({ element, x: 100, y: 100 });
      const lone = await zincModel(counted, d.molecule());
      expect(lone.shape.hydrogens.length, element).toBeGreaterThan(0);
    }
    expect(asked).toBeGreaterThan(0);
  }, LIMIT);
});

describe("a dative bond made ordinary again", () => {
  type Donor = "methylamine" | "ammonia" | "water" | "dimethylamine" | "hydroxide";
  /** The donor's hydrogens with the arrow, and with the ordinary bond to the zinc (which takes one of them where it has one to give). */
  const HYDROGENS: Record<Donor, [dative: number, ordinary: number]> = { methylamine: [2, 1], ammonia: [3, 2], water: [2, 1], dimethylamine: [1, 0], hydroxide: [1, 0] };

  /** A zinc on a pyridine nitrogen, `others` partners in all but the donor, and the donor on it by an ordinary bond: the model before the arrow. */
  async function donorOnZinc(donor: Donor, zincCharge: number, others: 1 | 3): Promise<{ now: Model; zinc: number; atom: number }> {
    let now = await workshopModel(tools, rdkit, "c1ccncc1");
    now = await grown(now, nitrogens(now.molecule)[0]!, { element: "Zn", dative: true });
    const zinc = zincOf(now.molecule);
    if (zincCharge === 0) now = await typed(now, zinc, { element: "Zn", typed: true });
    // Water and ammonia beside the pyridine, each by its key and the arrow.
    for (const element of others === 3 ? ["O", "N"] : []) {
      now = await grown(now, zinc);
      const carbon = now.molecule.atoms.length - 1;
      now = await typed(now, carbon, element);
      now = await ordered(now, carbon, zinc, "dative");
    }
    now = await grown(now, zinc);
    const atom = now.molecule.atoms.length - 1;
    now = await typed(now, atom, donor === "water" ? "O" : donor === "hydroxide" ? { element: "O", typed: true, charge: -1 } : "N");
    if (donor === "methylamine" || donor === "dimethylamine") now = await grown(now, atom);
    if (donor === "dimethylamine") now = await grown(now, atom);
    expect(partnersOf(now.molecule, zinc)).toHaveLength(others + 1);
    expect(hydrogensOn(now, atom), donor).toBe(HYDROGENS[donor][1]);
    return { now, zinc, atom };
  }
  /** The formula by atoms and the app's hydrogens, the net charge, and every atom's charge. */
  const makeUp = ({ molecule }: Model) => {
    const counts: Record<string, number> = { H: drawnHydrogenCounts(molecule).reduce<number>((sum, count) => sum + (count ?? 0), 0) };
    for (const { element } of molecule.atoms) counts[element] = (counts[element] ?? 0) + 1;
    return { counts, charges: molecule.atoms.map(atom => atom.formalCharge) };
  };

  it("gives up exactly the hydrogen nearest the zinc and keeps the others where they stand: every donor, Zn2+ and Zn, one and three other partners", async () => {
    for (const donor of Object.keys(HYDROGENS) as Donor[]) for (const zincCharge of [2, 0]) for (const others of [1, 3] as const) {
      const name = `${donor} on Zn${zincCharge ? "2+" : ""} with ${others} other`;
      const { now: ordinary, zinc, atom } = await donorOnZinc(donor, zincCharge, others);
      const arrow = await ordered(ordinary, atom, zinc, "dative");
      expect(hydrogensOn(arrow, atom), name).toBe(HYDROGENS[donor][0]);
      expect(zincDativeBonds(arrow.molecule).some(bond => bond.donorAtomId === arrow.molecule.atoms[atom]!.id), name).toBe(true);

      // The Bond tool's click and the key 1: no order asked, the next one is single, and the bond lights up for it.
      const starts: EditShape[] = [];
      const bondId = bondBetween(arrow.molecule, atom, zinc).id;
      expect(nextBondOrder(arrow.molecule, arrow.shape, bondId), name).toEqual({ status: "next", from: "dative", order: "single" });
      const input: SetBondOrderInput = { ...arrow, bondId, tools, settle: true, timeLimitMs: SLOW, onStart: ({ shape }) => starts.push(shape) };
      const result = await setBondOrder(input);
      if (result.status !== "set") throw new Error(`${name}: ${result.reason}`);
      const back = { molecule: result.molecule, shape: result.settled! };
      sound(back, name);
      expect(result.order, name).toBe("single");
      expect(isDativeBond(bondBetween(back.molecule, atom, zinc)), name).toBe(false);

      // As before the arrow: hydrogens, formula, charges, and the zinc's other bonds.
      expect(hydrogensOn(back, atom), name).toBe(HYDROGENS[donor][1]);
      expect(drawnHydrogenCounts(back.molecule), name).toEqual(drawnHydrogenCounts(ordinary.molecule));
      expect(makeUp(back), name).toEqual(makeUp(ordinary));
      const others_ = (model: Model) => model.molecule.bonds.filter(bond => bond.id !== bondId).map(bond => JSON.stringify(bond));
      expect(others_(back), name).toEqual(others_(arrow));
      expect(staleFields(back.molecule), name).toEqual([]);

      // The start: the donor's hydrogens that stay are where they were, the one given up was the nearest the zinc.
      const [start] = starts;
      const before = [...arrow.shape.drawn, ...arrow.shape.hydrogens];
      const own = arrow.shape.hydrogenParents.flatMap((parent, h) => parent === atom ? [h] : []);
      if (own.length > HYDROGENS[donor][1]) {
        const n = arrow.molecule.atoms.length;
        const nearest = own.reduce((best, h) => dist(before, n + h, zinc) < dist(before, n + best, zinc) ? h : best);
        const kept = own.filter(h => h !== nearest).map(h => at(before, n + h));
        const stays = start!.hydrogenParents.flatMap((parent, h) => parent === atom ? [at(start!.hydrogens, h)] : []);
        expect(stays, name).toEqual(kept);
      }
    }
  }, 600_000);

  it("a donor with no hydrogen to give can't take an ordinary bond, which is said in chemistry's words before anything is placed: acetate's oxygens, a pyridine nitrogen", async () => {
    for (const [name, smiles, donors] of [["acetate", "CC(=O)[O-]", (m: MoleculeObject) => [oxygen(m, 0), oxygen(m, -1)]], ["pyridine", "c1ccncc1", (m: MoleculeObject) => [nitrogens(m)[0]!]]] as const) {
      let now = await workshopModel(tools, rdkit, smiles);
      const [first, second] = donors(now.molecule);
      now = await grown(now, first!, { element: "Zn", dative: true });
      const zinc = zincOf(now.molecule);
      if (second !== undefined) now = await dropped(now, second, zinc, true);
      for (const donor of partnersOf(now.molecule, zinc)) {
        const result = await setBondOrder({ ...now, bondId: bondBetween(now.molecule, donor, zinc).id, tools, settle: true, timeLimitMs: SLOW });
        const bondId = bondBetween(now.molecule, donor, zinc).id;
        const label = `${name} ${donor + 1}`;
        expect(result, label).toEqual({ status: "refused", reason: `${now.molecule.atoms[donor]!.element}${donor + 1} already has all its bonds` });
        expect(nextBondOrder(now.molecule, now.shape, bondId), label).toEqual(result);
      }
    }
  }, LIMIT);
});

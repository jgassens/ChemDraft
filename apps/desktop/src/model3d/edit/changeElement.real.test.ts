// Element keys on the real engine module and RDKit, from models as the Workshop holds them. What is stated is read back
// by RDKit from the drawing and from the shape, not by the code under test.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { chargedLabelOnChargeMarkRefusal, commitNativeAtomLabelTarget, createPhase4Document } from "../../documentWorkflow";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { changeElement, elementPlan, type ChangeElementResult } from "./changeElement";
import { declaredChange } from "./declaredChange";
import { drawingStereo } from "./drawingStereo";
import { engineMolecule, split, whole, type EditShape, type EditTools } from "./editEngine";
import { derivedFresh, realTools, staleFields, workshopModel } from "./editTestKit";
import { bondLength, dihedral, dist, orderOf, sideOf, turned } from "./geometry";
import { growCarbon } from "./growCarbon";
import { sides } from "./ledger";
import { mirrorProblem } from "./setBondOrder";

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
type Changed = Extract<ChangeElementResult, { status: "changed" }>;
const model = (text: string) => workshopModel(tools, rdkit, text);
const canonical = (text: string) => { const mol = rdkit.get_mol(text)!; try { return mol.get_smiles!(); } finally { mol.delete(); } };
/** RDKit's canonical SMILES of the drawing: what a reader of the file gets. */
const smiles = (molecule: MoleculeObject) => canonical(serializeEngine3dMolfile(molecule, []));
const row = ({ molecule, shape }: Model, name: string) => sides(engineMolecule(molecule, shape.hydrogenParents).graph, whole(shape)).get(name);
const marks = (molecule: MoleculeObject) => molecule.bonds.flatMap(({ id, display }) => ["wedge", "hashed"].includes(display?.bondStyle ?? "") ? [`${id} ${display!.bondStyle}`] : []);
const torsion = ({ shape }: Model, ...atoms: [number, number, number, number]) => Math.abs(dihedral(shape.drawn, ...atoms)) * DEG;
/** The model with the torsion a-b-c-d set to `degrees`, d's side turned. */
function twisted({ molecule, shape }: Model, a: number, b: number, c: number, d: number, degrees: number): Model {
  const { graph } = engineMolecule(molecule, shape.hydrogenParents);
  const out = turned(whole(shape), { axis: [b, c], moving: sideOf(graph, c, b) }, degrees / DEG - dihedral(shape.drawn, a, b, c, d));
  return { molecule, shape: split(out, molecule.atoms.length, shape.hydrogenParents) };
}

/** The drawing, the shape's hydrogens and RDKit's strict check agree, and every bond at `atom` has its normal length. */
function agrees({ molecule, shape }: Model, atom: number) {
  expect(molecule.atoms.map((_, i) => shape.hydrogenParents.filter(parent => parent === i).length)).toEqual(drawnHydrogenCounts(molecule));
  expect(drawingStereo(rdkit, molecule).check(shape.drawn)).toBeUndefined();
  const { graph } = engineMolecule(molecule, shape.hydrogenParents);
  for (const i of graph.neighbors[atom]!) {
    expect(Math.abs(dist(whole(shape), atom, i) - bondLength(graph.elements[atom]!, graph.elements[i]!, orderOf(graph, atom, i)!)!), `${atom}-${i}`).toBeLessThan(0.2);
  }
}
/** A key on an atom, with what must hold after every one: the plan said so, only the element is new, all is at rest, and the drawing reads as `expected`. */
async function key(now: Model, atom: number, element: string, expected?: string): Promise<Changed & Model> {
  const { molecule, shape } = now, atomId = molecule.atoms[atom]!.id;
  expect(elementPlan(molecule, shape, atomId, element, false)).toEqual({ status: "changes" });
  const result = await changeElement({ molecule, shape, atomId, element, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "changed") throw new Error(result.reason);
  const after = { ...result, shape: result.settled! };
  expect(declaredChange(result.mirrored?.molecule ?? molecule, result.molecule, result.declared)).toBeUndefined();
  if (result.mirrored) expect(mirrorProblem(molecule, result.mirrored)).toBeUndefined();
  if (expected !== undefined) expect(smiles(result.molecule)).toBe(canonical(expected));
  expect(result).toMatchObject({ resting: true, settleOn: false });
  expect(result.note).toBeUndefined();
  agrees(after, atom);
  return after;
}
/** A new atom of `element` (a carbon by a click) in the place of a hydrogen. */
async function add(now: Model, atom: number, element: string | undefined, expected: string): Promise<Model> {
  const { molecule, shape } = now, atomId = molecule.atoms[atom]!.id;
  if (element) expect(elementPlan(molecule, shape, atomId, element, false)).toEqual({ status: "adds" });
  const result = await growCarbon({ molecule, shape, atomId, tools, settle: true, timeLimitMs: SLOW, ...(element ? { element } : {}) });
  if (result.status !== "grown") throw new Error(result.reason);
  expect(smiles(result.molecule)).toBe(canonical(expected));
  expect(result.resting).toBe(true);
  const after = { molecule: result.molecule, shape: result.settled! };
  agrees(after, molecule.atoms.length);
  return after;
}

describe("a key on a plain atom", () => {
  it("makes ethanol from ethane with one click and one key", LIMIT, async () => {
    const propane = await add(await model("CC"), 1, undefined, "CCC");
    await key(propane, 2, "O", "CCO");
  });

  it("makes an end carbon any of the elements, and a chain's or ring's carbon those that fit", LIMIT, async () => {
    const propane = await model("CCC");
    for (const [element, expected] of Object.entries({ N: "CCN", O: "CCO", S: "CCS", F: "CCF", Cl: "CCCl", Br: "CCBr", I: "CCI", P: "CCP", Si: "CC[SiH3]", B: "CCB" })) {
      const there = await key(propane, 2, element, expected);
      if (["O", "F", "P"].includes(element)) await key(there, 2, "C", "CCC");
    }
    const cyclohexane = await model("C1CCCCC1");
    for (const [element, expected] of [["N", "C1CCCCN1"], ["O", "C1CCCCO1"], ["S", "C1CCCCS1"]] as const) await key(cyclohexane, 0, element, expected);
  });

  it("goes by the bonds in a ring of double bonds", LIMIT, async () => {
    const benzene = await model("c1ccccc1");
    await key(benzene, 0, "N", "c1ccncc1");
    expect(elementPlan(benzene.molecule, benzene.shape, benzene.molecule.atoms[0]!.id, "O", false)).toEqual({ status: "refused", reason: "O can't hold three bonds (C1)" });
    const toluene = await model("Cc1ccccc1");
    expect(elementPlan(toluene.molecule, toluene.shape, toluene.molecule.atoms[1]!.id, "N", false)).toEqual({ status: "refused", reason: "N can't hold four bonds (C2)" });
    const cyclopentadiene = await model("C1C=CC=C1");
    for (const [element, expected] of [["N", "c1cc[nH]c1"], ["O", "c1ccoc1"], ["S", "c1ccsc1"]] as const) await key(cyclopentadiene, 0, element, expected);
  });

  it("puts a fluorine on a chain, and beside a double bond without turning it", LIMIT, async () => {
    await add(await model("CCC"), 1, "F", "CC(F)C");
    for (const [text, expected] of [["C/C=C/C", "C/C(F)=C/C"], ["C/C=C\\C", "C/C(F)=C\\C"]] as const) {
      const start = await model(text);
      const result = await add(start, 1, "F", expected);
      expect(torsion(result, 0, 1, 2, 3) < 90).toBe(torsion(start, 0, 1, 2, 3) < 90);
    }
  });

  it("keeps a charge on its atom", LIMIT, async () => {
    await key(await model("CC[O-]"), 2, "S", "CC[S-]");
    await key(await model("C[N+](C)(C)C"), 1, "P", "C[P+](C)(C)C");
  });

  it("goes on from a phosphorus or sulfur at a double bond, which is no flat atom and leaves it no side", LIMIT, async () => {
    // Tetrahedral, in a ring; a pyramid, in a ring and in a chain; and the double bond has its side again with the carbon.
    const phosphorus = await key(await model("Cc1ccccc1"), 1, "P", "C[PH]1=CC=CC=C1");
    await add(phosphorus, 3, "F", "C[PH]1=CC(F)=CC=C1");
    await key(phosphorus, 4, "N", "C[PH]1=CC=NC=C1");
    await key(phosphorus, 1, "C", "Cc1ccccc1");
    await key(await model("c1ccccc1"), 0, "S", "C1=CC=[SH]C=C1");
    const sulfur = await key(await model("CC/C=C/C"), 3, "S", "CC/C=[SH]/C");
    await add(sulfur, 1, "F", "CC(F)/C=[SH]/C");
  });
});

describe("what a key does to the stereo", () => {
  it("keeps the wedge of a carbon that becomes nitrogen, and gives the first drawing back from a model that still shows it", LIMIT, async () => {
    const found: string[] = [];
    for (const text of ["CC[C@H](C)CCO", "CC[C@@H](C)CCO"]) {
      const start = await model(text);
      const amine = await key(start, 2, "N", "CCN(C)CCO");
      expect(marks(amine.molecule)).toEqual(marks(start.molecule));
      expect(drawingStereo(rdkit, amine.molecule).centers.size).toBe(0);
      // The nitrogen may stand either way round by now: the drawing says what the model shows, or nothing.
      const back = await key(amine, 2, "C");
      const kept = marks(back.molecule).length > 0;
      expect(back.declared.changedElement!.marksGone).toHaveLength(kept ? 0 : 1);
      expect(smiles(back.molecule)).toBe(canonical(kept ? text : "CCC(C)CCO"));
      if (kept) expect(row(back, "center C3")).toBe(row(start, "center C3"));
      found.push(kept ? "kept" : "gone");
      // The same nitrogen the other way round: its wedge would say the wrong hand.
      const mirrored = { ...amine, shape: { ...amine.shape, drawn: amine.shape.drawn.map((v, i) => i % 3 === 2 ? -v : v), hydrogens: Float64Array.from(amine.shape.hydrogens).map((v, i) => i % 3 === 2 ? -v : v) } };
      const other = await key(mirrored, 2, "C", kept ? "CCC(C)CCO" : text);
      expect(other.declared.changedElement!.marksGone).toHaveLength(kept ? 1 : 0);
    }
    expect(found).toHaveLength(2);
  });

  it("keeps the mark of a center elsewhere that stops being one, and what it says when it is one again", LIMIT, async () => {
    // The hydroxymethyl becomes an ethyl like the other one, then either of them a hydroxymethyl again.
    const start = await model("CC[C@H](F)CO");
    const equal = await key(start, 5, "C", "CCC(F)CC");
    expect(marks(equal.molecule)).toEqual(marks(start.molecule));
    expect(row(equal, "center C3")).toBe(row(start, "center C3"));
    await key(equal, 5, "O", "CC[C@H](F)CO");
    await key(equal, 0, "O", "CC[C@@H](F)CO");
  });

  it("takes out a mark that comes to state the other hand, and leaves the center open where there is none", LIMIT, async () => {
    const plain = await model("CCC(F)CC");
    const [center, fluorine] = [plain.molecule.atoms[2]!.id, plain.molecule.atoms[3]!.id];
    const gone = [];
    for (const bondStyle of ["wedge", "hashed", undefined] as const) {
      const molecule = { ...plain.molecule, bonds: plain.molecule.bonds.map(bond => [bond.fromAtomId, bond.toAtomId].includes(fluorine) && bondStyle
        ? { ...bond, fromAtomId: center, toAtomId: fluorine, display: { bondStyle } } : bond) };
      const result = await key({ ...plain, molecule }, 0, "O");
      gone.push(result.declared.changedElement!.marksGone.length);
      expect(drawingStereo(rdkit, result.molecule).centers.has(center)).toBe(bondStyle !== undefined && !gone.at(-1));
      expect(smiles(result.molecule).replace(/\[C@+H\]/g, "C").replace("C(F)", "C(F)")).toBe(canonical("CCC(F)CO"));
      expect(row(result, "center C3")).toBe(row(plain, "center C3"));
    }
    expect(gone.slice(0, 2).sort()).toEqual([0, 1]);
    expect(gone[2]).toBe(0);
  });

  it("keeps the hand of a center next to the key, whichever side moves", LIMIT, async () => {
    for (const text of ["C[C@H](F)CCCO", "C[C@@H](F)CCCO"]) {
      let now: Model = await model(text);
      const hand = row(now, "center C2");
      for (const [atom, element] of [[3, "O"], [3, "Si"], [0, "Cl"], [3, "C"], [2, "Cl"], [0, "C"], [2, "F"]] as const) {
        now = await key(now, atom, element);
        expect(row(now, "center C2"), `${atom} ${element}`).toBe(hand);
        expect(marks(now.molecule)).toHaveLength(1);
      }
      expect(smiles(now.molecule)).toBe(canonical(text));
    }
  });

  it("keeps the side of a double bond that becomes C=N, and of C=N that becomes C=C", LIMIT, async () => {
    for (const [text, imine] of [["CC/C=C/C", "CC/C=N/C"], ["CC/C=C\\C", "CC/C=N\\C"]] as const) {
      const start = await model(text);
      const there = await key(start, 3, "N", imine);
      expect(torsion(there, 1, 2, 3, 4) < 90).toBe(torsion(start, 1, 2, 3, 4) < 90);
      await key(there, 3, "C", text);
    }
  });

  it("states a double bond that has a side only now as the model shows it, mirroring the drawing where it must, and lets it go again", LIMIT, async () => {
    // Either of 2-methylbut-2-ene's two methyls becomes a chlorine, one on each side of the ethylidene's.
    const start = await model("CC(C)=CC");
    const seen = [];
    for (const [atom, other] of [[0, 2], [2, 0]] as const) {
      const cis = torsion(start, atom, 1, 3, 4) < 90;
      const result = await key(start, atom, "Cl", cis ? "Cl/C(C)=C\\C" : "Cl/C(C)=C/C");
      expect(torsion(result, atom, 1, 3, 4) < 90).toBe(cis);
      seen.push([cis, result.mirrored !== undefined]);
      await key(result, other, "Cl", "ClC(Cl)=CC");
      await key(result, atom, "C", "CC(C)=CC");
    }
    expect(seen.map(([cis]) => cis).sort()).toEqual([false, true]);
    // The drawing with its two methyls exchanged shows the other side: what was mirrored is not, and the reverse.
    const swap = [2, 1, 0, 3, 4];
    const drawing = { ...start.molecule, atoms: start.molecule.atoms.map((atom, i) => ({ ...atom, x: start.molecule.atoms[swap[i]!]!.x, y: start.molecule.atoms[swap[i]!]!.y })) };
    const turnedOver = await key({ molecule: drawing, shape: start.shape }, 0, "Cl", seen[0]![0] ? "Cl/C(C)=C\\C" : "Cl/C(C)=C/C");
    expect(turnedOver.mirrored !== undefined).toBe(!seen[0]![1]);
  });

  it("makes and ends an amide and an ester, and turns no amide elsewhere", LIMIT, async () => {
    const acid = await model("CCC(=O)OC");
    const amide = await key(acid, 4, "N", "CCC(=O)NC");
    await key(amide, 4, "C", "CCC(=O)CC");
    await key(await model("CCC(=O)CC"), 4, "N", "CCC(=O)NC");
    const start = await model("CNC(=O)CCCC");
    for (const from of [start, twisted(start, 0, 1, 2, 3, torsion(start, 0, 1, 2, 3) < 90 ? 180 : 0)]) {
      const cis = torsion(from, 0, 1, 2, 3) < 90;
      let now: Model = from;
      for (const [atom, element, expected] of [[5, "O", "CNC(=O)COCC"], [7, "F", "CNC(=O)COCF"], [4, "N", "CNC(=O)NOCF"], [0, "O", "ONC(=O)NOCF"]] as const) {
        now = await key(now, atom, element, expected);
        expect(torsion(now, 0, 1, 2, 3) < 90, `${atom} ${element}`).toBe(cis);
      }
    }
  });
});

describe("a name typed over an atom with a charge mark", () => {
  /** The model of `text` whose atom `index` has its charge from a mark, as the flat drawing records one (`markCharge`). */
  async function marked(text: string, index: number): Promise<Model> {
    const { molecule, shape } = await model(text);
    const atoms = molecule.atoms.map((atom, i) => i === index ? { ...atom, markCharge: atom.formalCharge } : atom);
    return { molecule: derivedFresh({ ...molecule, atoms }), shape };
  }
  /** The flat drawing's label box typing `label` over the atom. */
  function flat(molecule: MoleculeObject, atomId: string, label: string) {
    const document = createPhase4Document();
    const page = { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
    const done = commitNativeAtomLabelTarget(page, { kind: "atom", atomId, distanceToPointer: 0, objectId: molecule.id }, label);
    return { molecule: done.document.pages[0]!.objects[0] as MoleculeObject, refusal: done.refusal };
  }

  it("a bare name leaves what the marks hold: the drawing has the flat drawing's element, charge, marks and hydrogens, and so has the model", LIMIT, async () => {
    // Ethanol's oxygen minus by a mark, dimethylammonium's nitrogen plus by one. The same element as it has is no change (a bare N over that nitrogen).
    for (const [text, index, name] of [["CC[O-]", 2, "Zn"], ["CC[O-]", 2, "N"], ["CC[O-]", 2, "S"], ["C[NH2+]C", 1, "O"], ["C[NH2+]C", 1, "P"]] as const) {
      const now = await marked(text, index);
      const atomId = now.molecule.atoms[index]!.id;
      const flatOne = flat(now.molecule, atomId, name);
      const result = await changeElement({ ...now, atomId, element: { element: name, typed: true }, tools, settle: true, timeLimitMs: SLOW });
      if (result.status !== "changed") throw new Error(`${name} on ${text}: ${result.reason}`);
      const label = `${name} on ${text}`;
      for (const field of ["element", "formalCharge", "markCharge", "markRadicals"] as const) expect(result.molecule.atoms[index]![field], `${label} ${field}`).toBe(flatOne.molecule.atoms[index]![field]);
      expect(result.molecule.atoms[index]!.formalCharge, label).toBe(now.molecule.atoms[index]!.markCharge);
      expect(result.molecule.atoms[index]!.element, label).toBe(name);
      expect(drawnHydrogenCounts(result.molecule), label).toEqual(drawnHydrogenCounts(flatOne.molecule));
      expect(result.molecule.bonds, label).toEqual(flatOne.molecule.bonds);
      // The model has the drawing's hydrogens.
      expect(result.molecule.atoms.map((_, i) => result.settled!.hydrogenParents.filter(parent => parent === i).length), label).toEqual(drawnHydrogenCounts(result.molecule));
      expect(staleFields(result.molecule), label).toEqual([]);
    }
  });

  it("a typed charge is refused in the flat drawing's words, and nothing changes", LIMIT, async () => {
    for (const [text, index, label, element, charge] of [["CC[O-]", 2, "Zn2+", "Zn", 2], ["CC[O-]", 2, "O-", "O", -1], ["C[NH2+]C", 1, "N+", "N", 1]] as const) {
      const now = await marked(text, index);
      const atomId = now.molecule.atoms[index]!.id;
      expect(flat(now.molecule, atomId, label).refusal, label).toBe(chargedLabelOnChargeMarkRefusal);
      const change = { element, typed: true, charge } as const;
      const expected = { status: "refused", reason: chargedLabelOnChargeMarkRefusal };
      expect(elementPlan(now.molecule, now.shape, atomId, change, false), label).toEqual(expected);
      const before = structuredClone(now.molecule);
      expect(await changeElement({ ...now, atomId, element: change, tools, timeLimitMs: SLOW }), label).toEqual(expected);
      expect(now.molecule).toEqual(before);
    }
  });
});

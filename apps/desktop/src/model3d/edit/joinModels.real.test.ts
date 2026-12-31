// Two models on one page joined, on the real engine module and RDKit: the product RDKit reads back, every side of each
// molecule kept, the molecule dropped on where the page showed it, the marks and words, and how long each step takes.
import {
  model3dDrawingCenter, nativeDrawingStyleFromObjectStyle, withModel3d,
  type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MoleculeObject
} from "@chemdraft/chem-core";
import { committedElectronMarkAssignments, normalizeNativeMoleculeGeometry } from "@chemdraft/document-workflow-core";
import { layoutStoredModel3d, transformPointForObject } from "@chemdraft/layout-engine";
import { model3DFrame } from "@chemdraft/layout-engine/model3d";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPhase4Document } from "../../documentWorkflow";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { buildModel3dRecordFromSession } from "../record";
import { model3dDrawingView } from "../view";
import { ZincDrawing } from "../zincTestKit";
import { budget, drawingCheck, engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { equalGroupsExchanged } from "./exchange";
import { soundShape } from "./geometry";
import {
  documentWithModelsJoined, joinModels, modelJoinRefusal, modelPair, modelsJoinedProblem, otherModels,
  type JoinModelsResult, type ModelPair, type ModelSide, type OtherModel
} from "./joinModels";
import { sides } from "./ledger";
import { frozenLayout } from "./liveEditView";
import { readZinc, zincModel } from "./zincEditKit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
/** The settle's clock: short, since the clock never refuses and these tests read the chemistry, not the rest. */
const SETTLE_MS = 600;
const paper = { color: "#ffffff", dark: false };
type Model = { molecule: MoleculeObject; shape: EditShape };
type Joined = Extract<JoinModelsResult, { status: "joined" }>;

const SMILES = {
  ethanol: "CCO", propane: "CCC", benzene: "c1ccccc1", ethane: "CC", water: "O", propene: "C=CC",
  ibuprofen: "CC(C)Cc1ccc(cc1)C(C)C(=O)O",
  cholesterol: "C[C@H](CCCC(C)C)[C@H]1CC[C@@H]2[C@@]1(CC[C@H]3[C@H]2CC=C4[C@@]3(CC[C@@H](C4)O)C)C",
  alanineEster: "COC(=O)[C@@H](C)N", butene: "C/C=C/C", halo: "CC[C@@](F)(Cl)Br", biaryl: "Cc1cccc(C)c1-c1c(C)cccc1",
  ammonium: "C[NH3+]", acetate: "CC(=O)[O-]", radical: "C[CH2]",
  chain: "C=CC=CC=CC=CN", ring: "NC1CCCC1",
  quaternary: "CC(C)(C)C", pyridine: "c1ccncc1", fluoro: "CF",
  methylbutene: "CC=C(C)C", cyclohexylidene: "CC=C1CCCCC1",
  acetone: "CC(C)=O", tetramethylammonium: "C[N+](C)(C)C", propyne: "CC#C"
} as const;
type Name = keyof typeof SMILES | "zinc" | "joined" | "methylbuteneSwapped" | "cyclohexylideneSwapped";

/** Zn(2+) with two waters on it. */
function zincWithWaters(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (const [x, y] of [[70, 100], [100, 70]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
  return d.molecule("zinc");
}

let tools: EditTools;
let rdkit: RdkitMinimalModule;
const models = {} as Record<Name, Model>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
  for (const [name, smiles] of Object.entries(SMILES) as [Name, string][]) {
    models[name] = await workshopModel(tools, rdkit, smiles).catch(error => { throw new Error(`${name}: ${error instanceof Error ? error.message : error}`); });
  }
  models.zinc = await zincModel(tools, zincWithWaters());
  // The same drawings with their two equal groups at the double bond drawn the other way round from the model, which holds them as it did.
  for (const [name, atom] of [["methylbutene", 3], ["cyclohexylidene", 3]] as const) {
    const { molecule, shape } = models[name];
    const exchanged = equalGroupsExchanged(molecule, molecule.bonds.find(bond => bond.order === "double")!.id, molecule.atoms[atom]!.id);
    if (!exchanged) throw new Error(`${name}: no equal groups to exchange`);
    models[`${name}Swapped`] = { molecule: exchanged, shape };
  }
}, 120_000);
afterAll(() => resetRdkitForTesting());

const canonical = (text: string) => { const mol = rdkit.get_mol(text)!; try { return mol.get_smiles!(); } finally { mol.delete(); } };
/** RDKit's canonical SMILES of the drawing: what a reader of the file gets, wedges and double bond sides included. */
const smilesOf = (molecule: MoleculeObject) => canonical(serializeEngine3dMolfile(molecule, []));
/** The product expected: the two SMILES with one more bond between the atoms marked %90. */
const product = (held: string, other: string) => canonical(`${held}.${other}`);

const turnAbout = (axis: [number, number, number], degrees: number) => {
  const n = Math.hypot(...axis), s = Math.sin(degrees * Math.PI / 360);
  return { w: Math.cos(degrees * Math.PI / 360), x: axis[0] / n * s, y: axis[1] / n * s, z: axis[2] / n * s };
};
const HELD_PLACE = { rotation: turnAbout([1, 1, 0], 50), unitsPerAngstrom: 20, offset: { x: 12, y: -7 } };
const OTHER_PLACE = { rotation: turnAbout([0, 1, 1], -70), unitsPerAngstrom: 50, offset: { x: -20, y: 9 } };

const recordOf = ({ molecule, shape, place }: Pick<ModelSide, "molecule" | "shape" | "place">) => buildModel3dRecordFromSession({
  molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape, view: model3dDrawingView(place)
});
const shifted = (molecule: MoleculeObject, dx: number): MoleculeObject =>
  normalizeNativeMoleculeGeometry({ ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, x: atom.x + dx })) });
const pageWith = (objects: DocumentObject[]) => ({ ...createPhase4Document().pages[0]!, objects });
const documentWith = (objects: DocumentObject[]): ChemDraftDocument => ({ ...createPhase4Document(), pages: [pageWith(objects)] });

/** The held model, and the other stored on the page beside it and found as a drag finds it. */
function twoModels(heldName: Name, otherName: Name, options: { frame?: number; heldFrame?: number; marks?: (held: MoleculeObject, other: MoleculeObject) => DocumentObject[] } = {}) {
  const held: ModelSide = { molecule: { ...models[heldName].molecule, id: "held", rotation: options.heldFrame ?? 0 }, shape: models[heldName].shape, place: HELD_PLACE };
  const drawing = shifted({ ...models[otherName].molecule, id: "other" }, 260);
  const stored = { ...withModel3d(drawing, recordOf({ molecule: drawing, shape: models[otherName].shape, place: OTHER_PLACE })), rotation: options.frame ?? 0 };
  const page = pageWith([held.molecule, stored, ...options.marks?.(held.molecule, stored) ?? []]);
  const other = otherModels(page, "held", paper)[0]!;
  if (other.refused) throw new Error(other.refused);
  return { held, other, before: { ...createPhase4Document(), pages: [page] } };
}

/** The join of drawn atom `from` of the held model onto drawn atom `to` of the other, checked as the page will check it. */
async function join(heldName: Name, otherName: Name, from: number, to: number, options: Parameters<typeof twoModels>[2] & { timeLimitMs?: number; dative?: true } = {}) {
  const { held, other, before } = twoModels(heldName, otherName, options);
  const result = await joinModels({ held, other, fromAtomId: held.molecule.atoms[from]!.id, toAtomId: other.molecule.atoms[to]!.id, tools,
    timeLimitMs: options.timeLimitMs ?? SETTLE_MS, ...(options.dative ? { dative: true } : {}), document: before });
  if (result.status !== "joined") throw new Error(result.reason);
  const joined = withModel3d(result.molecule, recordOf(result));
  const after = documentWithModelsJoined(before, held.molecule, other.molecule, joined, result.pair, result.from);
  expect(modelsJoinedProblem(before, after, held.molecule, other.molecule, result)).toBeUndefined();
  expect(soundShape(engineMolecule(result.molecule, result.shape.hydrogenParents).graph, whole(result.shape))).toBeUndefined();
  expectBent(result, held, other, from, to);
  return { held, other, result, before, after, joined };
}

/**
 * The join of drawn atom `from` onto drawn atom `to` whatever shape came out, as the page lands it: one bond more, the
 * guard passing, the drawing read by RDKit as the model shows it, every charge where it was.
 */
async function joinedAnyway(heldName: Name, otherName: Name, from: number, to: number, timeLimitMs = SETTLE_MS) {
  const { held, other, before } = twoModels(heldName, otherName);
  const result = await joinModels({ held, other, fromAtomId: held.molecule.atoms[from]!.id, toAtomId: other.molecule.atoms[to]!.id, tools, timeLimitMs, document: before });
  if (result.status !== "joined") throw new Error(`${heldName} atom ${from + 1} on ${otherName} atom ${to + 1}: ${result.reason}`);
  const joined = withModel3d(result.molecule, recordOf(result));
  const after = documentWithModelsJoined(before, held.molecule, other.molecule, joined, result.pair, result.from);
  expect(modelsJoinedProblem(before, after, held.molecule, other.molecule, result)).toBeUndefined();
  expect(result.molecule.bonds).toHaveLength(held.molecule.bonds.length + other.molecule.bonds.length + 1);
  await drawingCheck(tools, result.molecule, budget(60_000), result.shape);
  const charges = (molecule: MoleculeObject) => molecule.atoms.map(atom => atom.formalCharge ?? 0);
  expect(charges(result.molecule)).toEqual(charges(result.pair.molecule));
  return { held, other, result, toId: result.pair.atomIdMap.get(other.molecule.atoms[to]!.id)! };
}

/**
 * The stored drawing after a join, at both joined atoms: an atom that had one bond makes 120 degrees with it, an atom
 * with more has no two bonds in line (an end atom of a triple bond would be 180, which no join here uses).
 */
function expectBent(result: Joined, held: ModelSide, other: OtherModel, from: number, to: number) {
  const ids = [held.molecule.atoms[from]!.id, result.pair.atomIdMap.get(other.molecule.atoms[to]!.id)!];
  const byId = new Map(result.molecule.atoms.map(atom => [atom.id, atom]));
  for (const id of ids) {
    const atom = byId.get(id)!;
    const rays = result.molecule.bonds.flatMap(bond => bond.fromAtomId === id || bond.toAtomId === id ? [byId.get(bond.fromAtomId === id ? bond.toAtomId : bond.fromAtomId)!] : [])
      .map(next => Math.atan2(next.y - atom.y, next.x - atom.x));
    const angles = rays.flatMap((ray, i) => rays.slice(i + 1).map(next => {
      const turn = Math.abs(ray - next) * 180 / Math.PI % 360;
      return turn > 180 ? 360 - turn : turn;
    }));
    if (rays.length === 2) expect(angles[0], `atom ${id}`).toBeCloseTo(120, 0);
    else for (const angle of angles) expect(angle, `atom ${id}`).toBeLessThan(170);
  }
}

const rows = ({ molecule, shape }: Model) => sides(engineMolecule(molecule, shape.hydrogenParents).graph, whole(shape));
/**
 * Every row of the part's sides (centers, double bonds, axes, amides) that does not name the atom bonded, as the joined
 * model has it: the held part's atoms keep their numbers there, the other's come after it (`shift`). The rows that changed.
 */
function sidesChanged(part: Model, joined: Model, shift: number, bonded: number): string[] {
  const renamed = (key: string) => key.replace(/([A-Z][a-z]?)(\d+)/g, (_, element: string, k: string) => element + String(Number(k) + shift));
  const after = rows(joined);
  return [...rows(part)].flatMap(([key, side]) => {
    if (new RegExp(`[A-Z][a-z]?${bonded + 1}(?!\\d)`).test(key)) return [];
    const now = after.get(renamed(key));
    return now === side ? [] : [`${key}: ${side} became ${now ?? "nothing"}`];
  });
}
/** Both parts' sides as they were. */
function sidesKept(heldName: Name, otherName: Name, from: number, to: number, result: Joined) {
  const joined = { molecule: result.molecule, shape: result.shape };
  expect(sidesChanged(models[heldName], joined, 0, from)).toEqual([]);
  expect(sidesChanged(models[otherName], joined, models[heldName].molecule.atoms.length, to)).toEqual([]);
}

describe("joining two models: the product", () => {
  it("bonds the end carbon of ethanol to benzene, and the same dropped the other way round", LIMIT, async () => {
    const one = await join("ethanol", "benzene", 0, 0);
    expect(smilesOf(one.result.molecule)).toBe(product("C%90CO", "c%901ccccc1"));
    const two = await join("benzene", "ethanol", 0, 0);
    expect(smilesOf(two.result.molecule)).toBe(smilesOf(one.result.molecule));
    // The flat drawing: one molecule, every bond as long as the other's.
    for (const { result } of [one, two]) {
      const length = nativeDrawingStyleFromObjectStyle(result.molecule.style).bondLengthPx;
      const at = new Map(result.molecule.atoms.map(atom => [atom.id, atom]));
      for (const bond of result.molecule.bonds) {
        const [p, q] = [at.get(bond.fromAtomId)!, at.get(bond.toAtomId)!];
        expect(Math.hypot(p.x - q.x, p.y - q.y) / length).toBeCloseTo(1, 1);
      }
    }
  });

  it("bonds propane's end carbon to benzene both ways round, and a second propane twice onto the end of the new chain: every joined chain atom at 120 degrees", LIMIT, async () => {
    for (const [heldName, otherName] of [["propane", "benzene"], ["benzene", "propane"]] as const) {
      // The join checks the stored drawing at both joined atoms (`expectBent`); then a propane from its own model on the chain's end.
      let { result } = await join(heldName, otherName, 0, 0);
      for (let round = 0; round < 2; round++) {
        models.joined = { molecule: result.molecule, shape: result.shape };
        const ends = result.molecule.atoms.flatMap((atom, i) => atom.element === "C" && result.molecule.bonds.filter(bond => bond.fromAtomId === atom.id || bond.toAtomId === atom.id).length === 1 ? [i] : []);
        expect(ends).toHaveLength(1);
        const atomsBefore = result.molecule.atoms.length;
        ({ result } = await join("propane", "joined", 0, ends[0]!));
        expect(result.molecule.atoms).toHaveLength(atomsBefore + 3);
      }
    }
  });

  it("joins two copies of one molecule, the same atom ids in both", LIMIT, async () => {
    const { result } = await join("ethanol", "ethanol", 0, 2);
    expect(new Set(result.molecule.atoms.map(atom => atom.id)).size).toBe(6);
    expect(smilesOf(result.molecule)).toBe(product("C%90CO", "CCO%90"));
  });

  it("keeps a center, a double bond's side and a biaryl axis beside the new bond, in the drawing and in the model", LIMIT, async () => {
    const ester = await join("alanineEster", "butene", 0, 0);
    expect(smilesOf(ester.result.molecule)).toBe(product("C%90OC(=O)[C@@H](C)N", "C%90/C=C/C"));
    sidesKept("alanineEster", "butene", 0, 0, ester.result);
    const axis = await join("halo", "biaryl", 0, 0);
    expect(smilesOf(axis.result.molecule)).toBe(product("C%90C[C@@](F)(Cl)Br", "C%90c1cccc(C)c1-c1c(C)cccc1"));
    sidesKept("halo", "biaryl", 0, 0, axis.result);
    expect([...rows(models.biaryl).keys()].some(key => key.startsWith("axis "))).toBe(true);
  });

  it("joins cholesterol's OH, the wide end of C3's wedge, to ethanol's carbon: an ether, the center kept in drawing and model; and C3 itself, beside the wedge", LIMIT, async () => {
    const { molecule } = models.cholesterol;
    const oxygen = molecule.atoms.findIndex(atom => atom.element === "O");
    const marked = molecule.bonds.find(bond => bond.toAtomId === molecule.atoms[oxygen]!.id);
    expect(marked?.display?.bondStyle).toMatch(/^(wedge|hashed)$/);
    const ether = await join("cholesterol", "ethanol", oxygen, 0);
    expect(smilesOf(ether.result.molecule)).toBe(product(SMILES.cholesterol.replace("(C4)O)", "(C4)O%90)"), "C%90CO"));
    sidesKept("cholesterol", "ethanol", oxygen, 0, ether.result);
    // The mark is as it was, and every stereocenter of the drawing reads as before.
    expect(ether.result.molecule.bonds.find(bond => bond.id === marked!.id)).toEqual(marked);
    // The narrow end, C3, gives its hydrogen and takes the bond: the model's arrangement stays, and a mark that then
    // disagrees is turned over or taken away, and named.
    const center = molecule.atoms.findIndex(atom => atom.id === marked!.fromAtomId);
    const { held, other } = twoModels("cholesterol", "ethanol");
    const pair = modelPair(held, other);
    if ("status" in pair) throw new Error(pair.reason);
    expect(modelJoinRefusal(pair, held.molecule.atoms[center]!.id, other.molecule.atoms[0]!.id)).toBeUndefined();
    const { result } = await joinedAnyway("cholesterol", "ethanol", center, 0);
    expect(result.gone).toHaveLength(2);
    const dropped = result.declared.dropped;
    expect([...dropped?.marksGone ?? [], ...dropped?.marksTurned ?? []]).toEqual(result.note?.marks ?? []);
    for (const id of result.note?.marks ?? []) expect(id).toBe(marked!.id);
    const now = result.molecule.bonds.find(bond => bond.id === marked!.id)!;
    if (!result.note?.marks) expect(now).toEqual(marked);
    // Every other center of cholesterol reads as before.
    expect(sidesChanged(models.cholesterol, { molecule: result.molecule, shape: result.shape }, 0, center)).toEqual([]);
  });

  it("states the side of a double bond the join makes as the model shows it: ethane on propene's CH2 end", LIMIT, async () => {
    const { result } = await join("ethane", "propene", 0, 0);
    const read = smilesOf(result.molecule);
    expect([canonical("CC/C=C/C"), canonical("CC/C=C\\C")]).toContain(read);
    // The model's side of the new double bond (C3=C4 in the pair's numbers), and the drawing's, agree.
    const shown = rows({ molecule: result.molecule, shape: result.shape }).get("double bond C3-C4");
    expect(read).toBe(canonical(shown === "trans" ? "CC/C=C/C" : "CC/C=C\\C"));
  });

  // A join at a methyl of (CH3)2C=C makes the double bond E or Z. The two methyls are equal, so the model may hold them the other way
  // round from the drawing: the drawing then exchanges them in their flat places (the atoms keep their ids) rather than refuse.
  const PRODUCT = { methylbutene: "CC=C(C)CCC", cyclohexylidene: "CC=C1CCCCC1CC" } as const;
  describe.each([
    ["2-methylbut-2-ene", "methylbutene", [3, 4]], ["ethylidenecyclohexane", "cyclohexylidene", [3, 7]]
  ] as const)("a join at an equal group of %s", (_label, name, groups) => {
    const doubleOf = (molecule: MoleculeObject) => molecule.bonds.find(bond => bond.order === "double")!;

    /** `from` of the held model onto `to` of the other, then the drawing and the model asked again whether they show the same side. */
    async function agreeing(heldName: Name, otherName: Name, from: number, to: number) {
      const done = await join(heldName, otherName, from, to);
      const reading = await drawingCheck(tools, done.result.molecule, budget(60_000));
      expect(reading.check(done.result.shape.drawn)).toBeUndefined();
      // The drawing states the side, and RDKit reads it from the file.
      expect(reading.doubles.has(doubleOf(done.result.molecule).id)).toBe(true);
      expect(smilesOf(done.result.molecule)).toMatch(/[/\\]/);
      return done;
    }

    it.each(["the group's atom dragged onto ethane", "ethane's carbon dragged onto the group's atom"] as const)(
      "joins every way round, in either orientation of the drawing: %s", LIMIT, async described => {
        const direction = described.startsWith("the group") ? "held" : "other";
        let exchanges = 0;
        for (const variant of [name, `${name}Swapped`] as const) {
          for (const group of groups) {
            const { result } = direction === "held" ? await agreeing(variant, "ethane", group, 0) : await agreeing("ethane", variant, 0, group);
            // The same product whichever group takes the bond.
            expect(canonical(smilesOf(result.molecule).replace(/[/\\]/g, ""))).toBe(canonical(PRODUCT[name]));
            if (result.from) exchanges += 1;
          }
        }
        // Of the four (two groups, two orientations) the model shows two the other way round from the drawing.
        expect(exchanges).toBe(2);
      });

    it("accepts the exchange in the guard and nothing else of the kind", LIMIT, async () => {
      for (const variant of [name, `${name}Swapped`] as const) {
        for (const group of groups) {
          const done = await join(variant, "ethane", group, 0);
          const from = done.result.from;
          if (!from) continue;
          const { held, other, before, joined, result } = done;
          const after = documentWithModelsJoined(before, held.molecule, other.molecule, joined, result.pair, from);
          expect(modelsJoinedProblem(before, after, held.molecule, other.molecule, result)).toBeUndefined();
          // Not told of the exchange, the guard sees atoms standing where they never stood.
          const unsaid = { ...result, from: undefined };
          expect(modelsJoinedProblem(before, documentWithModelsJoined(before, held.molecule, other.molecule, joined, result.pair), held.molecule, other.molecule, unsaid))
            .toMatch(/differs from the two/);
          // Told of an exchange of two atoms that are not equal groups: refused.
          const [p, q] = from.atoms.slice(0, 2);
          const wrong = { ...result, from: { ...from, atoms: from.atoms.map((atom, i) => i === 0 ? { ...atom, x: q!.x, y: q!.y } : i === 1 ? { ...atom, x: p!.x, y: p!.y } : atom) } };
          expect(modelsJoinedProblem(before, after, held.molecule, other.molecule, wrong)).toMatch(/more than by two equal groups exchanged|differs from the two|not the one the join made/);
          return;
        }
      }
      throw new Error("no join needed an exchange");
    });
  });

  it("takes the bond on a clock too short to settle: ethane on water", LIMIT, async () => {
    const { result } = await join("ethane", "water", 0, 0, { timeLimitMs: 1 });
    expect(smilesOf(result.molecule)).toBe(canonical("CCO"));
  });

  it("puts a long conjugated chain's enamine end, and its far end, on a five-ring's amine", LIMIT, async () => {
    // The chain's drawing gives each double bond a side, which RDKit reads: the graph is compared without them, the sides by the model.
    const plain = (smiles: string) => smiles.replace(/[/\\]/g, "");
    const nitrogen = await join("chain", "ring", 8, 0);
    expect(plain(smilesOf(nitrogen.result.molecule))).toBe(plain(product("C=CC=CC=CC=CN%90", "N%90C1CCCC1")));
    sidesKept("chain", "ring", 8, 0, nitrogen.result);
    const far = await join("chain", "ring", 0, 0);
    expect(plain(smilesOf(far.result.molecule))).toBe(plain(product("C%90=CC=CC=CC=CN", "N%90C1CCCC1")));
    expect(smilesOf(far.result.molecule).match(/[/\\]/g)?.length).toBeGreaterThanOrEqual(smilesOf(models.chain.molecule).match(/[/\\]/g)?.length ?? 0);
  });

  it("puts a separate pyridine on a zinc model by a dative bond, and the zinc model on the pyridine", LIMIT, async () => {
    const nitrogen = 3;
    expect(models.pyridine.molecule.atoms[nitrogen]!.element).toBe("N");
    for (const { result, zinc, donor } of [
      { ...await join("pyridine", "zinc", nitrogen, 0, { dative: true }), zinc: models.pyridine.molecule.atoms.length, donor: nitrogen },
      { ...await join("zinc", "pyridine", 0, nitrogen, { dative: true }), zinc: 0, donor: models.zinc.molecule.atoms.length + nitrogen }
    ]) {
      const reading = readZinc(result.molecule, result.shape)[0]!;
      expect(reading.zinc).toBe(zinc);
      expect(reading.partners).toHaveLength(3);
      expect(reading.partners).toContain(donor);
      const bond = result.molecule.bonds.at(-1)!;
      expect([bond.fromAtomId, bond.toAtomId]).toEqual([result.molecule.atoms[donor]!.id, result.molecule.atoms[zinc]!.id]);
      expect(result.declared.addedDative).toBe(true);
    }
  });

  it("bonds to an atom with no hydrogen to give, named overfull: a quaternary carbon, an aromatic nitrogen, a fluorine, a C=O's carbon and oxygen, N+ and O-", LIMIT, async () => {
    for (const [name, atom] of [["quaternary", 1], ["pyridine", 3], ["fluoro", 1], ["acetone", 1], ["acetone", 3], ["tetramethylammonium", 1], ["acetate", 3]] as const) {
      const { result, toId } = await joinedAnyway("ethanol", name, 0, atom);
      // Ethanol's carbon gives one hydrogen; the full atom gives none and takes one bond more than its element can have.
      expect(result.gone, `${name} ${atom + 1}`).toHaveLength(1);
      expect(result.note?.overfull, `${name} ${atom + 1}`).toEqual([toId]);
      expect(result.declared.dropped?.full).toEqual([toId]);
    }
    // And dropped the other way round: the full atom is the held one.
    const { result, held } = await joinedAnyway("quaternary", "ethanol", 1, 0);
    expect(result.note?.overfull).toEqual([held.molecule.atoms[1]!.id]);
  });

  it("takes a terminal alkyne's hydrogen like any other: ethane on propyne's CH", LIMIT, async () => {
    const { result } = await joinedAnyway("ethane", "propyne", 0, 2);
    expect(result.gone).toHaveLength(2);
    expect(result.note?.overfull).toBeUndefined();
    expect(smilesOf(result.molecule)).toBe(product("C%90C", "CC#C%90"));
  });

  it("makes the bond on a 1 ms clock, the full atom's too", LIMIT, async () => {
    for (const [name, atom] of [["water", 0], ["quaternary", 1]] as const) {
      const { result } = await joinedAnyway("ethane", name, 0, atom, 1);
      expect(result.resting).toBe(false);
    }
  });
});

describe("joining two models: where it stands", () => {
  /** The camera the page holds for the other model: its pivot and reach as it laid the model out at rest. */
  const otherCamera = (other: OtherModel, pair: ModelPair) => {
    const { pivot, reach } = model3DFrame(other.record.atoms.map((atom, i) => ({
      id: String(i), element: atom.element, position: { x: other.record.coords3d[3 * i]!, y: other.record.coords3d[3 * i + 1]!, z: other.record.coords3d[3 * i + 2]! }
    })));
    const middle = model3dDrawingCenter(pair.molecule);
    return { placement: { center: { x: middle.x + pair.place.offset.x, y: middle.y + pair.place.offset.y }, rotation: pair.place.rotation,
      unitsPerAngstrom: pair.place.unitsPerAngstrom }, pivot, reach };
  };
  const pairOnPage = (other: OtherModel, pair: ModelPair, shape: EditShape) => {
    const record = buildModel3dRecordFromSession({ molecule: pair.molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape,
      view: model3dDrawingView(pair.place), settings: other.record.settings });
    return new Map(frozenLayout(pair.molecule, record, otherCamera(other, pair), paper).atoms.map(atom => [Number(atom.id), atom]));
  };

  it("keeps the other model where the page drew it and starts the held one where it was shown: turned frames, sizes 2.5 apart", LIMIT, async () => {
    const { held, other, result } = await join("ibuprofen", "benzene", 0, 0, { frame: 25, heldFrame: -40 });
    const pair = result.pair;
    const [nh, no, hh] = [held.molecule.atoms.length, other.molecule.atoms.length, held.shape.hydrogenParents.length];
    const index = (i: number) => i < no ? nh + i : nh + no + hh + (i - no);
    const shown = pairOnPage(other, pair, pair.shape);
    for (const atom of other.layout.atoms) {
      const there = shown.get(index(Number(atom.id)))!;
      expect(Math.hypot(there.x - atom.x, there.y - atom.y)).toBeLessThan(0.01);
    }
    const heldShown = layoutStoredModel3d(held.molecule, { ...recordOf(held), settings: other.record.settings }, paper)!.atoms;
    const from = pairOnPage(other, pair, pair.from);
    for (const atom of heldShown) {
      const k = Number(atom.id);
      const there = from.get(k < nh ? k : nh + no + (k - nh))!;
      expect(Math.hypot(there.x - atom.x, there.y - atom.y)).toBeLessThan(0.01);
    }
    // Both parts at the other's size in the drawing.
    const length = nativeDrawingStyleFromObjectStyle(result.molecule.style).bondLengthPx;
    const at = new Map(result.molecule.atoms.map(atom => [atom.id, atom]));
    for (const bond of result.molecule.bonds) {
      const [p, q] = [at.get(bond.fromAtomId)!, at.get(bond.toAtomId)!];
      expect(Math.hypot(p.x - q.x, p.y - q.y) / length).toBeCloseTo(1, 1);
    }
  });
});

describe("joining two models: marks and timings", () => {
  const mark = (markKind: ElectronMarkObject["markKind"], extra: Partial<ElectronMarkObject> = {}) =>
    (molecule: MoleculeObject, atom: number, id: string): ElectronMarkObject => {
      const spot = transformPointForObject(molecule, molecule.atoms[atom]!);
      return { id, type: "electron-mark", markKind, x: spot.x + 6, y: spot.y - 14, width: 8, height: 8, rotation: 0, style: {},
        anchor: { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[atom]!.id }, atomAssociation: "explicit", ...extra };
    };
  const center = (m: ElectronMarkObject) => ({ x: m.x + m.width / 2, y: m.y + m.height / 2 });
  const reach = (m: ElectronMarkObject, molecule: MoleculeObject, atomId: string) => {
    const spot = transformPointForObject(molecule, molecule.atoms.find(atom => atom.id === atomId)!);
    return Math.hypot(center(m).x - spot.x, center(m).y - spot.y);
  };

  it("keeps the charges of ammonium and acetate, and their marks on their atoms", LIMIT, async () => {
    const { held, other, result, before, after } = await join("ammonium", "acetate", 0, 0, {
      marks: (h, o) => [mark("charge", { charge: 1 })(h, 1, "plus"), mark("charge", { charge: -1 })(o, 3, "minus")]
    });
    expect(smilesOf(result.molecule)).toBe(product("C%90[NH3+]", "C%90C(=O)[O-]"));
    const owners = committedElectronMarkAssignments(after.pages[0]!).anchorByMarkId;
    const minusAtom = result.pair.atomIdMap.get(other.molecule.atoms[3]!.id)!;
    expect(owners.get("plus")).toEqual({ objectId: "held", atomId: held.molecule.atoms[1]!.id });
    expect(owners.get("minus")).toEqual({ objectId: "held", atomId: minusAtom });
    const joined = after.pages[0]!.objects[0] as MoleculeObject;
    const marks = (document: ChemDraftDocument) => new Map(document.pages[0]!.objects.flatMap(object => object.type === "electron-mark" ? [[object.id, object]] : []));
    const [was, now] = [marks(before), marks(after)];
    expect(reach(now.get("plus")!, joined, held.molecule.atoms[1]!.id)).toBeCloseTo(reach(was.get("plus")!, held.molecule, held.molecule.atoms[1]!.id), 6);
    expect(center(now.get("minus")!)).toEqual(center(was.get("minus")!));
  });

  it("keeps a radical and its mark, and a lone pair on the held molecule whose drawing was turned", LIMIT, async () => {
    const radical = await join("radical", "benzene", 0, 0, { marks: h => [mark("radical-dot")(h, 1, "dot")] });
    expect(smilesOf(radical.result.molecule)).toBe(product("C%90[CH2]", "c%901ccccc1"));
    const turned = await join("ethanol", "benzene", 0, 0, { heldFrame: 35, marks: h => [mark("lone-pair")(h, 2, "pair")] });
    const oxygen = turned.held.molecule.atoms[2]!.id;
    const owners = committedElectronMarkAssignments(turned.after.pages[0]!).anchorByMarkId;
    expect(owners.get("pair")).toEqual({ objectId: "held", atomId: oxygen });
    const [was, now] = [turned.before.pages[0]!.objects[2] as ElectronMarkObject, turned.after.pages[0]!.objects[1] as ElectronMarkObject];
    expect(reach(now, turned.after.pages[0]!.objects[0] as MoleculeObject, oxygen)).toBeCloseTo(reach(was, turned.held.molecule, oxygen), 6);
  });

  it("reports how long each step takes for a small and a large pair", LIMIT, async () => {
    const lines: string[] = [];
    // On cholesterol, the end of its side chain: its OH carries the wedge of C3, and an atom with a wedge is not edited in 3D yet.
    for (const [heldName, otherName, from, to, expected] of [
      ["ethanol", "benzene", 0, 0, product("C%90CO", "c%901ccccc1")],
      ["ibuprofen", "cholesterol", 0, 7, product("C%90C(C)Cc1ccc(cc1)C(C)C(=O)O", SMILES.cholesterol.replace("CCCC(C)C)", "CCCC(C)C%90)"))]
    ] as const) {
      const ms = (start: number) => (performance.now() - start).toFixed(1);
      const { held, before } = twoModels(heldName, otherName);
      let start = performance.now();
      const other = otherModels(before.pages[0]!, "held", paper)[0]!;
      const found = ms(start);
      start = performance.now();
      const pair = modelPair(held, other);
      const paired = ms(start);
      if ("status" in pair) throw new Error(pair.reason);
      start = performance.now();
      expect(modelJoinRefusal(pair, held.molecule.atoms[from]!.id, other.molecule.atoms[to]!.id)).toBeUndefined();
      const asked = ms(start);
      start = performance.now();
      const result = await joinModels({ held, other, fromAtomId: held.molecule.atoms[from]!.id, toAtomId: other.molecule.atoms[to]!.id, tools, timeLimitMs: SETTLE_MS });
      const joinedMs = ms(start);
      if (result.status !== "joined") throw new Error(result.reason);
      expect(smilesOf(result.molecule)).toBe(expected);
      if (otherName === "cholesterol") sidesKept(heldName, otherName, from, to, result);
      lines.push(`${heldName} on ${otherName} (${held.molecule.atoms.length} + ${other.molecule.atoms.length} drawn atoms): otherModels ${found} ms, ` +
        `modelPair ${paired} ms, modelJoinRefusal ${asked} ms, joinModels ${joinedMs} ms (settle clock ${SETTLE_MS} ms)`);
    }
    console.info(lines.join("\n"));
  });
});

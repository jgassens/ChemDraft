// Every kind of 3D edit on the real engine module and RDKit: what it stores (stored text, its format, the chemistry
// record) is what a fresh derivation of the stored atoms and bonds gives (`staleFields`), and the page's own copy of the
// model the edit started from was that already. An edit that kept a text or a formula of the old graph fails here.
import {
  withModel3d, type ChemDraftDocument, type DocumentObject, type MoleculeObject
} from "@chemdraft/chem-core";
import { normalizeNativeMoleculeGeometry } from "@chemdraft/document-workflow-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPhase4Document } from "../../documentWorkflow";
import { buildModel3dRecordFromSession } from "../record";
import { model3dDrawingView } from "../view";
import { changeElement, type AtomChange } from "./changeElement";
import { closeRing, nearestHydrogens } from "./closeRing";
import type { EditShape, EditTools } from "./editEngine";
import { derivedFresh, realTools, staleFields, workshopModel } from "./editTestKit";
import { erase, type EraseTarget } from "./erase";
import { growCarbon } from "./growCarbon";
import { joinModels, otherModels } from "./joinModels";
import { moveAtom } from "./moveAtom";
import { setBondOrder } from "./setBondOrder";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
const SLOW = 15_000;
type Model = { molecule: MoleculeObject; shape: EditShape };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

const model = (text: string) => workshopModel(tools, rdkit, text);
/** The stored drawing has no stale field, and says so by what it is. */
function fresh(molecule: MoleculeObject, step: string, fields?: Parameters<typeof staleFields>[1]) {
  expect(staleFields(molecule, fields), `${step}: ${molecule.structure} ${JSON.stringify(molecule.chemistry?.formula)}`).toEqual([]);
}
const oxygenOf = (molecule: MoleculeObject) => molecule.atoms.findIndex(atom => atom.element === "O");
const bondId = (molecule: MoleculeObject, a: number, b: number) => molecule.bonds.find(({ fromAtomId, toAtomId }) =>
  [fromAtomId, toAtomId].sort().join() === [molecule.atoms[a]!.id, molecule.atoms[b]!.id].sort().join())!.id;

async function typed(now: Model, atom: number, element: string | AtomChange, step: string): Promise<Model> {
  const result = await changeElement({ ...now, atomId: now.molecule.atoms[atom]!.id, element, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "changed") throw new Error(`${step}: ${result.reason}`);
  fresh(result.molecule, step);
  return { molecule: result.molecule, shape: result.settled! };
}
async function ordered(now: Model, a: number, b: number, order: "single" | "double" | "triple" | "dative" | undefined, step: string): Promise<Model> {
  const result = await setBondOrder({ ...now, bondId: bondId(now.molecule, a, b), ...(order ? { order } : {}), tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "set") throw new Error(`${step}: ${result.reason}`);
  fresh(result.molecule, step);
  return { molecule: result.molecule, shape: result.settled! };
}
async function grown(now: Model, atom: number, more: { element?: string; charge?: number; dative?: true }, step: string): Promise<Model> {
  const result = await growCarbon({ ...now, atomId: now.molecule.atoms[atom]!.id, ...more, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "grown") throw new Error(`${step}: ${result.reason}`);
  fresh(result.molecule, step);
  return { molecule: result.molecule, shape: result.settled! };
}

describe("the stored chemistry after each kind of edit is that of the stored graph", () => {
  it("starts from models whose own chemistry record is fresh (an imported drawing keeps its source text)", async () => {
    for (const smiles of ["CCO", "CC[O-]", "c1ccncc1", "C[NH3+]", "CC(=O)[O-]"]) fresh((await model(smiles)).molecule, smiles, ["chemistry"]);
  }, LIMIT);

  it("an atom added: a carbon, an element, a typed charge, a zinc by a dative bond", async () => {
    const now = await model("CCO");
    fresh((await grown(now, 0, {}, "carbon")).molecule, "carbon");
    fresh((await grown(now, 0, { element: "N" }, "nitrogen")).molecule, "nitrogen");
    const oxide = await grown(now, 0, { element: "O", charge: -1 }, "O-");
    expect(oxide.molecule.structure).toContain("[O-]");
    const pyridine = await model("c1ccncc1");
    const zinc = await grown(pyridine, pyridine.molecule.atoms.findIndex(atom => atom.element === "N"), { element: "Zn", dative: true }, "zinc");
    expect(zinc.molecule.atoms.at(-1)!.formalCharge).toBe(2);
  }, LIMIT);

  it("an element changed by key, by typed name and by typed charge, and the charge taken off again", async () => {
    let now = await model("CCO");
    const o = oxygenOf(now.molecule);
    now = await typed(now, o, "S", "key S");
    expect(now.molecule.structure).toContain("S");
    now = await typed(now, o, "O", "key O");
    now = await typed(now, o, { element: "O", typed: true, charge: -1 }, "typed O-");
    expect(now.molecule.structure).toBe("CC[O-]");
    // The case the flat editor's "nothing changed" test passed over: the stored text and formula said O- still.
    now = await typed(now, o, { element: "O", typed: true }, "typed O over O-");
    expect(now.molecule.atoms[o]!.formalCharge).toBe(0);
    expect(now.molecule.structure).toBe("CCO");
    expect(JSON.stringify(now.molecule.chemistry)).not.toContain("C2H5O\"");
    now = await typed(now, o, { element: "N", typed: true, charge: 1 }, "typed N+");
    now = await typed(now, o, { element: "N", typed: true }, "typed N over N+");
    now = await typed(now, 0, { element: "Zn", typed: true, charge: 2 }, "typed Zn2+ over a carbon end");
    now = await typed(now, 0, { element: "Zn", typed: true }, "typed Zn over Zn2+");
    expect(now.molecule.atoms[0]!.formalCharge).toBe(0);
    expect(JSON.stringify(now.molecule.chemistry)).not.toContain("2+");
  }, LIMIT);

  it("every bond order, and a dative bond to the zinc and back", async () => {
    let now = await model("CC");
    for (const order of ["double", "triple", "single"] as const) now = await ordered(now, 0, 1, order, order);
    now = await ordered(now, 0, 1, undefined, "next order");
    let amine = await model("CNC");
    const n = amine.molecule.atoms.findIndex(atom => atom.element === "N");
    amine = await grown(amine, n, {}, "carbon on N");
    const zinc = amine.molecule.atoms.length - 1;
    amine = await typed(amine, zinc, { element: "Zn", typed: true }, "Zn");
    amine = await ordered(amine, n, zinc, "dative", "dative");
    amine = await typed(amine, zinc, { element: "Zn", typed: true, charge: 2 }, "Zn2+");
    amine = await ordered(amine, n, zinc, "single", "ordinary again");
    amine = await ordered(amine, n, zinc, "dative", "dative again");
    amine = await ordered(amine, n, zinc, undefined, "Bond tool on the arrow");
  }, LIMIT);

  it("a ring closed", async () => {
    const { molecule, shape } = await model("CCCCCC");
    const hydrogens = nearestHydrogens(shape, 0, 5)!;
    const result = await closeRing({ molecule, shape, hydrogens, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[5]!.id, tools, timeLimitMs: SLOW });
    if (result.status !== "closed") throw new Error(result.reason);
    fresh(result.molecule, "cyclohexane");
  }, LIMIT);

  it("an atom or a bond erased", async () => {
    const now = await model("CCCO");
    for (const target of [{ atomId: now.molecule.atoms[0]!.id }, { bondId: bondId(now.molecule, 1, 2) }] as EraseTarget[]) {
      const result = await erase({ ...now, target, tools, settle: true, timeLimitMs: SLOW });
      if (result.status !== "erased") throw new Error(result.reason);
      fresh(result.molecule, JSON.stringify(target));
    }
  }, LIMIT);

  it("an atom moved: the drawing the page keeps is the one it had", async () => {
    const now = await model("CCCO");
    const result = await moveAtom({ ...now, atomId: now.molecule.atoms[3]!.id, release: [2, 2, 1], tools, timeLimitMs: SLOW });
    expect(result.status).toBe("moved");
    fresh(now.molecule, "move", ["chemistry"]);
  }, LIMIT);

  it("two models joined", async () => {
    const [held, other] = [await model("CCO"), await model("CC")];
    const place = { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 20, offset: { x: 0, y: 0 } };
    const record = (side: Model) => buildModel3dRecordFromSession({
      molecule: side.molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: side.shape, view: model3dDrawingView(place)
    });
    const moved = normalizeNativeMoleculeGeometry({ ...other.molecule, id: "other", atoms: other.molecule.atoms.map(atom => ({ ...atom, x: atom.x + 260 })) });
    const stored = withModel3d(moved, record({ molecule: moved, shape: other.shape }));
    const heldMolecule = { ...held.molecule, id: "held" };
    const objects: DocumentObject[] = [heldMolecule, stored];
    const page = { ...createPhase4Document().pages[0]!, objects };
    const document: ChemDraftDocument = { ...createPhase4Document(), pages: [page] };
    expect(document.pages[0]!.objects).toHaveLength(2);
    const paper = { color: "#ffffff", dark: false };
    const [found] = otherModels(page, "held", paper);
    if (!found || found.refused) throw new Error(found?.refused ?? "no other model");
    const result = await joinModels({
      held: { molecule: heldMolecule, shape: held.shape, place }, other: found, fromAtomId: heldMolecule.atoms[0]!.id, toAtomId: found.molecule.atoms[0]!.id, tools, timeLimitMs: 600
    });
    if (result.status !== "joined") throw new Error(result.reason);
    fresh(result.molecule, "joined");
    expect(derivedFresh(result.molecule).atoms).toHaveLength(5);
  }, LIMIT);
});

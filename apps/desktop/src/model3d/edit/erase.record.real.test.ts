// What an erase leaves open in the drawing (a double bond's side, a center's mark) the model holds definitely: the result
// is stored in the document's record, comes out current after rounding, opens again, and takes the next edit.
import { readModel3d, withModel3d, type MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { firstModel3dShape } from "../firstShape";
import { drawingScale } from "../liveFrame";
import { buildModel3dRecordFromSession } from "../record";
import { model3dDrawingView } from "../view";
import { changeElement } from "./changeElement";
import { drawingStereo } from "./drawingStereo";
import type { EditShape, EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { erase, type EraseTarget } from "./erase";
import { setBondOrder } from "./setBondOrder";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));
const LIMIT = { timeout: 120_000 };
const SLOW = 15_000;
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Model = { molecule: MoleculeObject; shape: EditShape };

async function erased(now: Model, target: EraseTarget) {
  const result = await erase({ ...now, target, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "erased") throw new Error(result.reason);
  return result;
}

/** The model stored in its molecule's record, read back as current, and opened again as the Workshop opens it. */
async function reopened({ molecule, shape }: Model): Promise<Model> {
  const record = buildModel3dRecordFromSession({
    molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape,
    view: model3dDrawingView({ rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: drawingScale(molecule, shape.drawn), offset: { x: 0, y: 0 } })
  });
  const stored = withModel3d(molecule, record);
  expect(readModel3d(stored).status).toBe("current");
  const opened = await firstModel3dShape({ molecule: stored, checkStereo: drawn => drawingStereo(rdkit, stored).check(drawn) });
  if (opened.status !== "ready") throw new Error(opened.reason);
  expect(opened.shape.source).toBe("stored");
  const hydrogens = opened.shape.givenHydrogens!;
  expect(hydrogens.parents).toEqual(shape.hydrogenParents);
  shape.drawn.forEach((value, i) => expect(opened.shape.coords[i]).toBeCloseTo(value, 3));
  return { molecule: stored, shape: { drawn: opened.shape.coords, hydrogens: hydrogens.coords, hydrogenParents: hydrogens.parents } };
}

/** Another erase, an element and a bond order, each from the reopened model. */
async function editedOn(now: Model, atom: string, other: string, bond: string) {
  expect((await erase({ ...now, target: { atomId: atom }, tools, settle: true, timeLimitMs: SLOW })).status).toBe("erased");
  const element = await changeElement({ ...now, atomId: other, element: "N", tools, settle: true, timeLimitMs: SLOW });
  expect(element.status === "refused" ? element.reason : element.status).toBe("changed");
  const order = await setBondOrder({ ...now, bondId: bond, tools, settle: true, timeLimitMs: SLOW });
  expect(order.status === "refused" ? order.reason : order.status).toBe("set");
}

describe("an erase's open statements, stored and edited on", () => {
  it("a double bond whose side the drawing leaves open", LIMIT, async () => {
    const now = await workshopModel(tools, rdkit, "CC(C)=CC");
    const double = now.molecule.bonds.find(bond => bond.order === "double")!;
    const branch = now.molecule.bonds.find(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].sort().join() === [now.molecule.atoms[1]!.id, now.molecule.atoms[2]!.id].sort().join())!;
    const result = await erased(now, { bondId: branch.id, litAtomId: now.molecule.atoms[2]!.id });
    expect(result.declared.erased?.opened).toEqual([double.id]);
    const again = await reopened({ molecule: result.molecule, shape: result.settled! });
    expect(again.molecule.bonds.find(bond => bond.id === double.id)!.stereo).toBe("either");
    await editedOn(again, again.molecule.atoms[0]!.id, again.molecule.atoms.at(-1)!.id, double.id);
  });

  it("a center whose mark went with the erase", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "[C@](C)(F)(Cl)CCC");
    const center = opening.molecule.atoms[0]!.id;
    const marked = opening.molecule.bonds.find(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""))!;
    // Every other bond drawn from its far end: nothing left can start a mark at the center.
    const now = { ...opening, molecule: { ...opening.molecule, bonds: opening.molecule.bonds.map(bond => bond.id === marked.id || bond.fromAtomId !== center
      ? bond : { ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId }) } };
    const result = await erased(now, { bondId: marked.id, litAtomId: marked.toAtomId });
    expect(result.declared.erased?.unstated).toEqual([center]);
    const again = await reopened({ molecule: result.molecule, shape: result.settled! });
    const chain = again.molecule.atoms.filter(atom => atom.element === "C" && atom.id !== center);
    const last = chain.at(-1)!;
    const bond = again.molecule.bonds.find(each => [each.fromAtomId, each.toAtomId].includes(last.id))!;
    await editedOn(again, last.id, last.id, bond.id);
  });
});

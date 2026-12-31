import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withoutMark } from "./declaredChange";
import { drawingStereo } from "./drawingStereo";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { erase, type EraseResult, type EraseTarget } from "./erase";
import { graphPieces, pieceTouches, piecesOf } from "./pieces";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Model = { molecule: MoleculeObject; shape: EditShape };
type Erased = Extract<EraseResult, { status: "erased" }>;

async function removed(now: Model, target: EraseTarget, editTools = tools): Promise<Erased> {
  const result = await erase({ ...now, target, tools: editTools, settle: true, timeLimitMs: 15_000 });
  if (result.status !== "erased") throw new Error(result.reason);
  return result;
}

function onlyMark(molecule: MoleculeObject, id: string): MoleculeObject {
  return { ...molecule, bonds: molecule.bonds.map(bond =>
    bond.id !== id && ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") ? withoutMark(bond) : bond) };
}

function expectRestored(result: Erased, centers: readonly string[]) {
  const marked = result.molecule.bonds.filter(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""));
  expect(marked.map(bond => bond.id).sort()).toEqual([...(result.declared.erased?.marked ?? [])].sort());
  expect(marked).toHaveLength(centers.length);
  for (const center of centers) {
    const own = marked.filter(bond => bond.fromAtomId === center);
    expect(own).toHaveLength(1);
    if (own.length !== 1) continue;
    const reading = drawingStereo(rdkit, onlyMark(result.molecule, own[0]!.id));
    expect(reading.centers.has(center)).toBe(true);
    expect(reading.check(result.settled!.drawn)).toBeUndefined();
  }
}

function expectSeparated({ molecule, shape }: Model) {
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  for (const piece of graphPieces(graph)) expect(pieceTouches(graph, whole(shape), piece)).toBe(false);
}

describe("stereo marks restored after an erase", () => {
  it("adds one mark, whose own reading gives the model's side", LIMIT, async () => {
    const now = await workshopModel(tools, rdkit, "[C@](C)(F)(Cl)Br");
    const center = now.molecule.atoms[0]!.id;
    const methyl = now.molecule.atoms.find(atom => atom.element === "C" && atom.id !== center)!;
    const result = await removed(now, { atomId: methyl.id });
    expectRestored(result, [center]);
  });

  it("gives both centers a new mark when their marked bridge goes", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "F[C@](Cl)(Br)O[C@](Cl)(Br)F");
    const oxygen = opening.molecule.atoms.find(atom => atom.element === "O")!;
    const plain = { ...opening.molecule, bonds: opening.molecule.bonds.map(bond =>
      ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") ? withoutMark(bond) : bond) };
    const bridge = plain.bonds.filter(bond => [bond.fromAtomId, bond.toAtomId].includes(oxygen.id)).map(bond =>
      bond.fromAtomId === oxygen.id ? { ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId } : bond);
    const centers = bridge.map(bond => bond.fromAtomId);
    const normalized = { ...plain, bonds: plain.bonds.map(bond => bridge.find(each => each.id === bond.id) ?? bond) };
    let now: Model | undefined;
    for (const first of ["wedge", "hashed"] as const) for (const second of ["wedge", "hashed"] as const) {
      const molecule = { ...normalized, bonds: normalized.bonds.map(bond => {
        const style = bond.id === bridge[0]!.id ? first : bond.id === bridge[1]!.id ? second : undefined;
        return style ? { ...bond, display: { ...bond.display, bondStyle: style } } : bond;
      }) };
      const reading = drawingStereo(rdkit, molecule);
      if (centers.every(center => reading.centers.has(center)) && reading.check(opening.shape.drawn) === undefined) {
        now = { molecule, shape: opening.shape };
        break;
      }
    }
    if (!now) throw new Error("no bridge marks state the opening centers");
    const result = await removed(now, { atomId: oxygen.id });
    expectRestored(result, centers);
  });

  it("keeps a silicon center stated", LIMIT, async () => {
    const now = await workshopModel(tools, rdkit, "[Si@](F)(Cl)(Br)C");
    const silicon = now.molecule.atoms.find(atom => atom.element === "Si")!;
    const methyl = now.molecule.atoms.find(atom => atom.element === "C")!;
    const result = await removed(now, { atomId: methyl.id });
    expectRestored(result, [silicon.id]);
  });
});

describe("a second cut", () => {
  it("moves and settles only its own pieces, with the engine and without it", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "CCCCCCCC");
    const first = await removed(opening, { bondId: opening.molecule.bonds[1]!.id });
    const before = { molecule: first.molecule, shape: first.settled! };
    const bond = before.molecule.bonds.find(({ fromAtomId, toAtomId }) =>
      [fromAtomId, toAtomId].sort().join() === [before.molecule.atoms[4]!.id, before.molecule.atoms[5]!.id].sort().join())!;
    const untouched = piecesOf(before.molecule).find(piece => piece.has(before.molecule.atoms[0]!.id))!;
    const failing = { ...tools, transport: () => { throw new Error("engine unavailable"); } };
    for (const [real, editTools] of [[true, tools], [false, failing]] as const) {
      const result = await removed(before, { bondId: bond.id }, editTools);
      expect(result.resting).toBe(real);
      for (const shape of [result.shape, result.settled!]) {
        for (const [i, atom] of before.molecule.atoms.entries()) if (untouched.has(atom.id)) {
          const now = result.molecule.atoms.findIndex(candidate => candidate.id === atom.id);
          expect(shape.drawn.slice(3 * now, 3 * now + 3)).toEqual(before.shape.drawn.slice(3 * i, 3 * i + 3));
        }
        for (const [h, parent] of before.shape.hydrogenParents.entries()) {
          if (untouched.has(before.molecule.atoms[parent]!.id)) {
            expect(shape.hydrogens.slice(3 * h, 3 * h + 3)).toEqual(before.shape.hydrogens.slice(3 * h, 3 * h + 3));
          }
        }
        expectSeparated({ molecule: result.molecule, shape });
      }
    }
  });
});

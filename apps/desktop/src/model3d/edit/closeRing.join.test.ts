import { describe, expect, it } from "vitest";
import { closeRing, nearestHydrogens, ringPartnerRefusal } from "./closeRing";
import { declaredChange } from "./declaredChange";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { piecesOf } from "./pieces";

describe("joining two pieces", () => {
  it("allows a cross-piece partner and adds one single bond with a rigid flat move", async () => {
    const molecule = drawn([["C", 0, 0], ["C", 30, 0], ["C", 200, 0], ["C", 230, 0]], [[1, 2], [3, 4]]);
    const shape = await coneShape(molecule, [0, 0, 0, 1.5, 0, 0, 8, 0, 0, 9.5, 0, 0]);
    const fromAtomId = molecule.atoms[1]!.id, toAtomId = molecule.atoms[2]!.id;
    expect(ringPartnerRefusal(molecule, shape, fromAtomId, toAtomId)).toBeUndefined();
    const hydrogens = nearestHydrogens(shape, 1, 2)!;
    const result = await closeRing({ molecule, shape, fromAtomId, toAtomId, hydrogens, tools: fakeTools().tools, timeLimitMs: 5000 });
    if (result.status !== "joined") throw new Error(result.status === "refused" ? result.reason : "closed a ring instead");
    expect(piecesOf(result.molecule)).toHaveLength(1);
    expect(result.molecule.bonds).toHaveLength(3);
    expect(result.molecule.bonds.at(-1)).toMatchObject({ fromAtomId, toAtomId, order: "single" });
    expect(result.shape.hydrogenParents).toHaveLength(shape.hydrogenParents.length - 2);
    expect(result.declared.movedPiece?.atoms).toEqual([molecule.atoms[0]!.id, molecule.atoms[1]!.id]);
    expect(declaredChange(molecule, result.molecule, result.declared)).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { fakeEngineTransport } from "../../atomPull/atomPullTestKit";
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

/** An ethane, drawn first so that its piece comes first, and beside it a hexane bent round to close into a ring. */
async function ethaneAndHexane() {
  const molecule = drawn([["C", 200, 0], ["C", 230, 0], ["C", 30, 0], ["C", 15, 26], ["C", -15, 26], ["C", -30, 0], ["C", -15, -26], ["C", 15, -26]],
    [[1, 2], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8]]);
  const shape = await coneShape(molecule, [9, 0, 0, 10.5, 0, 0, 1.51, 0, 0, 0.75, 1.3, 0, -0.75, 1.3, 0, -1.51, 0, 0, -0.75, -1.3, 0, 0.75, -1.3, 0]);
  const ends = { fromAtomId: molecule.atoms[2]!.id, toAtomId: molecule.atoms[7]!.id, hydrogens: nearestHydrogens(shape, 2, 7)! };
  return { molecule, shape, ends };
}
const sessionSizes = (fakes: ReturnType<typeof fakeTools>["fakes"]) =>
  fakes.flatMap(fake => fake.requests.flatMap(request => request.type === "createSession" ? [request.input.atomIdByMolfileIndex.length] : []));

describe("closing a ring in one of two pieces", () => {
  it("settles the piece it closes, and leaves the other where it was to the digit", async () => {
    const { molecule, shape, ends } = await ethaneAndHexane();
    const { tools, fakes } = fakeTools();
    const result = await closeRing({ molecule, shape, ...ends, tools, timeLimitMs: 5000 });
    if (result.status !== "closed") throw new Error(result.status === "refused" ? result.reason : "joined the pieces");
    // Cyclohexane, C6H12, in every session; never the ethane's eight atoms.
    expect(sessionSizes(fakes).length).toBeGreaterThan(1);
    expect(new Set(sessionSizes(fakes))).toEqual(new Set([18]));
    expect([...result.shape.drawn.slice(0, 6)]).toEqual([...shape.drawn.slice(0, 6)]);
    const kept = shape.hydrogenParents.flatMap((parent, h) => ends.hydrogens.includes(h) ? [] : [[parent, h]]);
    kept.forEach(([parent, h], k) => {
      if (parent! < 2) expect([...result.shape.hydrogens.slice(3 * k, 3 * k + 3)]).toEqual([...shape.hydrogens.slice(3 * h!, 3 * h! + 3)]);
    });
  });

  it("without a zinc, never goes on from a start the engine stopped short in", async () => {
    const { molecule, shape, ends } = await ethaneAndHexane();
    const sessions = async (refuses: boolean) => {
      const { tools, fakes } = fakeTools();
      const refusing = { ...tools, transport: () => {
        const fake = fakeEngineTransport({ change: (request, messages) => {
          if (!refuses || request.type !== "optimizeStep") return;
          // The last step refuses, as the engine does a step that would break what it holds: the shape before it is right.
          for (const message of messages as { result?: Record<string, unknown> }[]) {
            if (!message.result?.settled) continue;
            const { maxForce: _force, ...rest } = message.result;
            message.result = { ...rest, stopReason: "refused", warning: "Rejected UFF step." };
          }
        } });
        fakes.push(fake);
        return fake.transport;
      } };
      const result = await closeRing({ molecule, shape, ...ends, tools: refusing, timeLimitMs: 5000 });
      return { result, count: sessionSizes(fakes).length };
    };
    const [settling, refused] = [await sessions(false), await sessions(true)];
    expect(settling.result.status).toBe("closed");
    expect(refused.result).toMatchObject({ status: "refused", reason: expect.stringMatching(/refused: Rejected UFF step/) });
    // Each start had its one session, as when every start settles.
    expect(refused.count).toBe(settling.count);
  });
});

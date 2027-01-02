import { createEmptyDocument, type DocumentObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { fakeEngineTransport } from "../../atomPull/atomPullTestKit";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { closeRing, nearestHydrogens, otherHydrogens, raisedEnds, ringPartnerRefusal } from "./closeRing";
import { declaredChange } from "./declaredChange";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { bracketsHold } from "./exchange";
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

  it("without a zinc, never goes on from a start the engine stopped short in: the bond stays, unsettled, the nearest start kept", async () => {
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
    expect(refused.result).toMatchObject({ status: "closed", resting: false, settleOn: false, note: { shape: "unsettled" } });
    if (refused.result.status !== "closed") throw new Error("not closed");
    expect(refused.result.energy).toBeNaN();
    expect(declaredChange(molecule, refused.result.molecule, refused.result.declared)).toBeUndefined();
    // Each start had its one session, as when every start settles, and none was started from the last right frame of another. Where
    // nothing settles, the starts with each end's partner brought to the side of the hydrogen that gave way follow them: four here.
    expect(refused.count).toBe(settling.count + 4);
  });
});

describe("the wide end of a wedge or hashed bond in a join", () => {
  /** Carbon, carbon, oxygen with the bond from the second carbon (the center, narrow end) to the oxygen (wide end) marked `stereo`; beside it an ethyl. */
  async function marked(stereo: number) {
    const molecule = drawn([["C", 0, 0], ["C", 30, 0], ["O", 60, 0], ["C", 200, 0], ["C", 230, 0]], [[1, 2], [2, 3, 1, stereo], [4, 5]]);
    const shape = await coneShape(molecule, [0, 0, 0, 1.5, 0, 0, 3, 0, 0, 8, 0, 0, 9.5, 0, 0]);
    const ids = molecule.atoms.map(atom => atom.id);
    return { molecule, shape, ids };
  }

  // The join itself, its drawing and its model, is on the real engine: joinModels.real.test.ts (cholesterol's OH on ethanol).
  it.each([[1, "wedge"], [6, "hashed"]])("lets the wide end of a %#: %s join the other piece, whichever way round the drop goes", async (stereo, style) => {
    const { molecule, shape, ids } = await marked(stereo);
    expect(molecule.bonds[1]).toMatchObject({ fromAtomId: ids[1], toAtomId: ids[2], display: { bondStyle: style } });
    // The oxygen is the wide end, dropped on the other piece's carbon, or the carbon dropped on the oxygen.
    expect(ringPartnerRefusal(molecule, shape, ids[2]!, ids[3]!)).toBeUndefined();
    expect(ringPartnerRefusal(molecule, shape, ids[3]!, ids[2]!)).toBeUndefined();
  });

  it("takes the narrow end, a wavy bond at either end, and the wide end where the bond closes a ring in one piece", async () => {
    const { molecule, shape, ids } = await marked(1);
    expect(ringPartnerRefusal(molecule, shape, ids[1]!, ids[3]!)).toBeUndefined();
    expect(ringPartnerRefusal(molecule, shape, ids[3]!, ids[1]!)).toBeUndefined();
    const wavy = await marked(4);
    expect(wavy.molecule.bonds[1]!.display?.bondStyle).toBe("wavy");
    for (const end of [1, 2]) expect(ringPartnerRefusal(wavy.molecule, wavy.shape, wavy.ids[end]!, wavy.ids[3]!)).toBeUndefined();
    const chain = drawn([["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["O", 51, -10]], [[1, 2], [2, 3], [3, 4, 1, 1]]);
    const ring = await coneShape(chain, [0, 0, 0, 1.5, 0, 0, 1.5, 1.5, 0, 0, 1.5, 0]);
    expect(ringPartnerRefusal(chain, ring, chain.atoms[3]!.id, chain.atoms[0]!.id)).toBeUndefined();
  });
});

describe("joining two pieces where a repeat-unit bracket holds one", () => {
  /** A round bracket pair `pairId` around `atoms` (a third of a bond beyond them), as a repeat unit is drawn. */
  const bracketsAround = (atoms: readonly { x: number; y: number }[], pairId: string): DocumentObject[] => {
    const [left, right] = [Math.min(...atoms.map(atom => atom.x)) - 8, Math.max(...atoms.map(atom => atom.x)) + 8];
    const [top, bottom] = [Math.min(...atoms.map(atom => atom.y)) - 8, Math.max(...atoms.map(atom => atom.y)) + 8];
    const glyph = (side: "open" | "close", x: number) => ({
      id: `${pairId}_${side}`, type: "bracket", bracketKind: "round", side, pairId, x, y: top, width: 1, height: bottom - top, rotation: 0, style: {},
      containedObjectIds: []
    }) as unknown as DocumentObject;
    return [glyph("open", left), glyph("close", right - 1)];
  };

  /** Two pieces, C1-C2 (the held one: its second atom is dragged) and C3-C4; `around`: the atoms (0 to 3) each bracket pair surrounds. */
  async function join(around: number[][]) {
    const molecule = drawn([["C", 0, 0], ["C", 30, 0], ["C", 200, 0], ["C", 230, 0]], [[1, 2], [3, 4]]);
    const shape = await coneShape(molecule, [0, 0, 0, 1.5, 0, 0, 8, 0, 0, 9.5, 0, 0]);
    const empty = createEmptyDocument();
    const objects = around.flatMap((atoms, k) => bracketsAround(atoms.map(i => molecule.atoms[i]!), `p${k}`));
    const document = { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule, ...objects] }] };
    const fromAtomId = molecule.atoms[1]!.id, toAtomId = molecule.atoms[2]!.id;
    const result = await closeRing({
      molecule, shape, fromAtomId, toAtomId, hydrogens: nearestHydrogens(shape, 1, 2)!, tools: fakeTools().tools, timeLimitMs: 5000,
      bracketed: atoms => document.pages.some(page => bracketsHold(page, molecule.id, atoms, true))
    });
    return { result, molecule };
  }

  it("moves nothing in the flat drawing where the held piece is bracketed, whole or in part, or both are: the bond is drawn as long as it is", async () => {
    for (const around of [[[0, 1]], [[1]], [[0]], [[0, 1], [2, 3]]]) {
      const { result, molecule } = await join(around);
      if (result.status !== "joined") throw new Error(result.status === "refused" ? result.reason : "closed a ring instead");
      expect(result.declared.movedPiece).toBeUndefined();
      expect(result.molecule.atoms.map(atom => [atom.id, atom.x, atom.y])).toEqual(molecule.atoms.map(atom => [atom.id, atom.x, atom.y]));
      expect(result.molecule.bonds.at(-1)).toMatchObject({ fromAtomId: molecule.atoms[1]!.id, toAtomId: molecule.atoms[2]!.id, order: "single" });
      expect(declaredChange(molecule, result.molecule, result.declared)).toBeUndefined();
      // The 3D model is joined as always: the two hydrogens gave way.
      expect(result.shape.hydrogenParents).toHaveLength(10);
    }
  });

  it("joins as before where only the piece that stays is bracketed, or none is", async () => {
    for (const around of [[[2, 3]], []]) {
      const { result, molecule } = await join(around);
      if (result.status !== "joined") throw new Error(result.status === "refused" ? result.reason : "closed a ring instead");
      expect(result.declared.movedPiece?.atoms).toEqual([molecule.atoms[0]!.id, molecule.atoms[1]!.id]);
    }
  });
});

describe("the ends whose hydrogens the drawing raises", () => {
  /** An atom of `element` with `lines` methyls, and a separate methane: the bond from the atom to it, before and after. */
  const around = (element: string, lines: number) => {
    const atoms: [string, number, number][] = [[element, 0, 0], ...Array.from({ length: lines }, (_, k) => ["C", 30 * Math.cos(k), 30 * Math.sin(k) + 30 * k] as [string, number, number]), ["C", 400, 0]];
    const bonds: [number, number][] = Array.from({ length: lines }, (_, k) => [1, k + 2]);
    const last = atoms.length;
    return [drawn(atoms, bonds), drawn(atoms, [...bonds, [1, last]])] as const;
  };

  it("are those of sulfur (its third and fifth line) and phosphorus (its fourth), and no other element's, at any count of lines", () => {
    const raised = [] as string[];
    for (const element of ["N", "O", "F", "Cl", "Br", "I", "B", "Si", "S", "Se", "P"]) {
      for (let lines = 0; lines <= 6; lines++) {
        const [before, after] = around(element, lines);
        const gave = new Set((drawnHydrogenCounts(before)[0] ?? 0) > 0 ? [0] : []);
        const found = raisedEnds(before, after, [0], gave);
        if (found.length) {
          raised.push(`${element}${lines + 1}`);
          expect(found[0]!.extra, `${element} with ${lines + 1} lines`).toBeGreaterThan(0);
        }
      }
    }
    expect(raised).toEqual(["S3", "S5", "P4"]);
  });
});

describe("the other hydrogens a ring closure may give (otherHydrogens)", () => {
  /** Hexane in a zigzag: C1 and C6 are CH3, the four between them CH2 (two added hydrogens each). */
  async function hexane() {
    const molecule = drawn(Array.from({ length: 6 }, (_, i) => ["C", 25 * i, i % 2 ? 15 : 0] as [string, number, number]), [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6]]);
    const shape = await coneShape(molecule, Array.from({ length: 6 }, (_, i) => [1.26 * i, i % 2 ? 0.75 : 0, 0]).flat());
    return { molecule, shape };
  }
  const own = (shape: { hydrogenParents: readonly number[] }, atom: number) => shape.hydrogenParents.flatMap((parent, h) => parent === atom ? [h] : []);

  it("for two CH2 ends: the three other pairs, one hydrogen of each end, the nearest first, never the pair passed in", async () => {
    const { molecule, shape } = await hexane();
    const hydrogens = nearestHydrogens(shape, 1, 4)!;
    const others = otherHydrogens(molecule, shape, 1, 4, hydrogens, false);
    expect(others).toHaveLength(3);
    expect(others.map(pair => pair.join())).not.toContain(hydrogens.join());
    for (const [x, y] of others) {
      expect(own(shape, 1)).toContain(x);
      expect(own(shape, 4)).toContain(y);
    }
    const apart = others.map(([x, y]) => Math.hypot(...[0, 1, 2].map(k => shape.hydrogens[3 * x! + k]! - shape.hydrogens[3 * y! + k]!)));
    expect(apart).toEqual([...apart].sort((p, q) => p - q));
    expect(new Set(others.map(pair => pair.join())).size).toBe(3);
  });

  it("for one CH2 end: the other hydrogen of that end with the other end's; for a CH3 end or two: none; never for a dative bond", async () => {
    const { molecule, shape } = await hexane();
    const [near] = [nearestHydrogens(shape, 0, 3)!];
    const one = otherHydrogens(molecule, shape, 0, 3, near, false);
    expect(one).toHaveLength(1);
    expect(one[0]![0]).toBe(near[0]);
    expect(own(shape, 3)).toContain(one[0]![1]);
    expect(one[0]![1]).not.toBe(near[1]);
    expect(otherHydrogens(molecule, shape, 0, 5, nearestHydrogens(shape, 0, 5)!, false)).toEqual([]);
    expect(otherHydrogens(molecule, shape, 1, 4, nearestHydrogens(shape, 1, 4)!, true)).toEqual([]);
    // Hydrogens that are not one of each end's: nothing is guessed.
    expect(otherHydrogens(molecule, shape, 1, 4, [own(shape, 0)[0]!, own(shape, 4)[0]!], false)).toEqual([]);
  });

  it("is tried when the nearest pair gives no settled shape, in the one time limit; the hydrogens that went are named by `gone`", async () => {
    const { molecule, shape } = await hexane();
    const sessions = async (a: number, b: number) => {
      const { tools, fakes } = fakeTools();
      const refusing = { ...tools, transport: () => {
        const fake = fakeEngineTransport({ change: (request, messages) => {
          if (request.type !== "optimizeStep") return;
          for (const message of messages as { result?: Record<string, unknown> }[]) {
            if (!message.result?.settled) continue;
            const { maxForce: _force, ...rest } = message.result;
            message.result = { ...rest, stopReason: "refused", warning: "Rejected UFF step." };
          }
        } });
        fakes.push(fake);
        return fake.transport;
      } };
      const hydrogens = nearestHydrogens(shape, a, b)!;
      const started = performance.now();
      const result = await closeRing({ molecule, shape, fromAtomId: molecule.atoms[a]!.id, toAtomId: molecule.atoms[b]!.id, hydrogens, tools: refusing, timeLimitMs: 5000 });
      return { result, hydrogens, count: sessionSizes(fakes).length, took: performance.now() - started };
    };
    // Where nothing settles, every pair is tried: the CH3 ends' one, the CH2 ends' four (the first and three more); the last resort keeps the first.
    const [turning, ch2] = [await sessions(0, 5), await sessions(1, 4)];
    expect(turning.result).toMatchObject({ status: "closed", note: { shape: "unsettled" } });
    expect(ch2.result).toMatchObject({ status: "closed", note: { shape: "unsettled" } });
    if (ch2.result.status !== "closed" || turning.result.status !== "closed") throw new Error("not closed");
    expect(ch2.count).toBeGreaterThan(3 * turning.count / 2);
    expect(ch2.took).toBeLessThan(5000);
    // The pair passed in stays the one kept when none is better.
    expect(ch2.result.gone).toEqual(ch2.hydrogens);
  });
});

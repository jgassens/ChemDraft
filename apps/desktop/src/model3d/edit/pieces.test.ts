import { describe, expect, it } from "vitest";
import { drawn } from "./editTestKit";
import { at } from "./geometry";
import { movePiece, piecesOf } from "./pieces";
import type { EditShape } from "./editEngine";

const molecule = () => drawn([["C", 0, 0], ["C", 30, 0], ["C", 200, 0], ["C", 230, 0]], [[1, 2], [3, 4]]);
const shape = (): EditShape => ({
  drawn: Float64Array.from([0, 0, 0, 1.5, 0, 0, 10, 0, 0, 11.5, 0, 0]),
  hydrogens: Float64Array.from([0, 1, 0]), hydrogenParents: [0]
});

describe("piecesOf", () => {
  it("follows ordinary and dative bonds, but not hydrogen bonds, largest first", () => {
    const start = molecule();
    const [a, b, c, d] = start.atoms.map(atom => atom.id) as [string, string, string, string];
    const [ab, cd] = start.bonds;
    const withLinks = { ...start, bonds: [
      ab!, { id: "bond_dative", fromAtomId: b, toAtomId: c, order: "single" as const, display: { dativeArrow: true as const } },
      { ...cd!, order: "hydrogen" as const }
    ] };
    expect(piecesOf(withLinks).map(piece => [...piece])).toEqual([[a, b, c], [d]]);
  });
});

describe("movePiece", () => {
  it("puts the asked atom exactly at its destination and translates its hydrogens and piece rigidly", () => {
    const start = molecule();
    const before = shape();
    const result = movePiece(start, before, start.atoms[0]!.id, [-2, 1, 1]);
    expect(result.stopped).toBe(false);
    expect(at(result.shape.drawn, 0)).toEqual([-2, 1, 1]);
    expect(at(result.shape.drawn, 1)).toEqual([-0.5, 1, 1]);
    expect(at(result.shape.hydrogens, 0)).toEqual([-2, 2, 1]);
    expect(result.shape.drawn.slice(6)).toEqual(before.drawn.slice(6));
  });

  it("stops just before contact and leaves every other piece to the digit", () => {
    const start = molecule();
    const before = shape();
    const result = movePiece(start, before, start.atoms[1]!.id, [10, 0, 0]);
    expect(result.stopped).toBe(true);
    expect(at(result.shape.drawn, 1)[0]).toBeLessThan(10);
    expect(at(result.shape.drawn, 1)[0]).toBeGreaterThan(6);
    expect(result.shape.drawn.slice(6)).toEqual(before.drawn.slice(6));
  });
});

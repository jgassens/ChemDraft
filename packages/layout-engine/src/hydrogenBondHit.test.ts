// A hydrogen bond is no chemical bond: it holds no atom, so it never makes an end atom "not terminal"
// in the pointer hit test, and an eraser click near the oxygen of C-O still names the oxygen when that
// oxygen is hydrogen-bonded to water.
import { describe, expect, it } from "vitest";
import { atomDegrees, findNearestAtomHit, findNearestBondHit } from "./index";

const atoms = [
  { id: "o", x: 200, y: 200 },
  { id: "c", x: 240, y: 200 },
  { id: "w", x: 200, y: 245 }
];
const covalent = { id: "co", fromAtomId: "c", toAtomId: "o", order: "single" };
const hydrogen = { id: "h", fromAtomId: "o", toAtomId: "w", order: "hydrogen" };

describe("the pointer hit test without hydrogen bonds", () => {
  it("counts no hydrogen bond in an atom's degree", () => {
    expect([...atomDegrees(atoms, [covalent, hydrogen])]).toEqual([["o", 1], ["c", 1], ["w", 0]]);
  });

  it("names the end the pointer is nearest as the terminal atom of a bond, with or without the hydrogen bond", () => {
    const near = { x: 213, y: 200 };
    const plain = findNearestBondHit({ atoms, bonds: [covalent], point: near, hitRadius: 4 });
    const bonded = findNearestBondHit({ atoms, bonds: [covalent, hydrogen], point: near, hitRadius: 4 });
    expect(plain).toMatchObject({ bondId: "co", nearestTerminalAtomId: "o", terminalAtomIds: ["c", "o"] });
    expect(bonded).toEqual(plain);
  });

  it("gives the atom hit the same degree with or without the hydrogen bond", () => {
    const hit = (bonds: typeof covalent[]) => findNearestAtomHit({ atoms, bonds, point: { x: 200, y: 200 }, hitRadius: 8 });
    expect(hit([covalent, hydrogen])).toEqual(hit([covalent]));
  });
});

// RDKit's hydrogens on a shape the caller has: the given atoms are only read, every hydrogen comes back
// with its parent, and each sits at RDKit's bond vector from its exact parent, not from the four-decimal
// one the molfile carries.
import { ensureRdkit, resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { placeHydrogensOnShape } from "./hydrogens";

let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  rdkit = await ensureRdkit();
}, 30_000);
afterAll(() => resetRdkitForTesting());

function molfile(atoms: [string, string?][], bonds: [number, number, number][], extra: string[] = []): string {
  const n = (value: number) => String(value).padStart(3);
  return ["", "  test", "", `${n(atoms.length)}${n(bonds.length)}  0  0  0  0  0  0  0  0999 V2000`,
    ...atoms.map(([element, tail]) => `${"0.0000".padStart(10).repeat(3)} ${element.padEnd(3)}${tail ?? " 0  0  0  0  0  0  0  0  0  0  0  0"}`),
    ...bonds.map(([a, b, order]) => `${n(a)}${n(b)}${n(order)}  0`), ...extra, "M  END"].join("\n");
}

// Ethanol, C C O, bent, at more digits than a molfile holds.
const ethanol = molfile([["C"], ["C"], ["O"]], [[1, 2, 1], [2, 3, 1]]);
const ethanolShape = Float64Array.from([0.0123456789, -0.0234567891, 0.1111111111, 1.5212345678, 0.0198765432, -0.0876543219,
  2.0487654321, 1.3567890123, 0.0345678912]);

const distance = (shape: ArrayLike<number>, a: number, b: ArrayLike<number>, h: number) =>
  Math.hypot(...[0, 1, 2].map(axis => shape[3 * a + axis]! - b[3 * h + axis]!));

describe("placeHydrogensOnShape", () => {
  it("adds every hydrogen with its parent and leaves the given atoms alone", () => {
    const given = ethanolShape.slice();
    const placed = placeHydrogensOnShape(rdkit, ethanol, given);
    expect(Array.from(given)).toEqual(Array.from(ethanolShape));
    expect(placed.addedPerAtom).toEqual([3, 2, 1]);
    expect(placed.parents).toEqual([0, 0, 0, 1, 1, 2]);
    expect(placed.coords).toHaveLength(18);
    placed.parents.forEach((parent, h) => {
      const length = distance(given, parent, placed.coords, h);
      expect(length).toBeGreaterThan(0.9);
      expect(length).toBeLessThan(1.15);
    });
    // In space, not in a plane: the methyl's hydrogens are spread round the C-C axis.
    const z = [0, 1, 2].map(h => placed.coords[3 * h + 2]!);
    expect(Math.max(...z) - Math.min(...z)).toBeGreaterThan(0.5);
  });

  it("puts each hydrogen at RDKit's bond vector from its exact parent", () => {
    const rounded = ethanolShape.map(value => Number(value.toFixed(4)));
    const exact = placeHydrogensOnShape(rdkit, ethanol, ethanolShape);
    const fromRounded = placeHydrogensOnShape(rdkit, ethanol, rounded);
    exact.parents.forEach((parent, h) => {
      for (let axis = 0; axis < 3; axis++) {
        const bond = exact.coords[3 * h + axis]! - ethanolShape[3 * parent + axis]!;
        const roundedBond = fromRounded.coords[3 * h + axis]! - rounded[3 * parent + axis]!;
        expect(Math.abs(bond - roundedBond)).toBeLessThan(1e-12);
      }
    });
  });

  it("reads charges, radicals and a stated valence as the molfile says", () => {
    // [NH3+]-C, C-[O.] radical, and an O written with valence 2 (a typed "OH").
    const text = molfile([["N"], ["C"], ["O"], ["C"], ["O", " 0  0  0  0  0  2  0  0  0  0  0  0"]],
      [[1, 2, 1], [2, 3, 1], [2, 4, 1], [4, 5, 1]], ["M  CHG  1   1   1", "M  RAD  1   3   2"]);
    const shape = Float64Array.from([0, 0, 0, 1.5, 0, 0.1, 2.1, 1.3, 0, 2.1, -1.3, -0.2, 3.5, -1.4, 0.1]);
    expect(placeHydrogensOnShape(rdkit, text, shape).addedPerAtom).toEqual([3, 1, 0, 2, 1]);
  });

  it("refuses a shape that is not one point per atom, and a molfile that is not V2000", () => {
    expect(() => placeHydrogensOnShape(rdkit, ethanol, ethanolShape.slice(3))).toThrow("the shape has 2 atoms, the molfile 3");
    expect(() => placeHydrogensOnShape(rdkit, ethanol.replace("V2000", "V3000"), ethanolShape)).toThrow("V2000");
    expect(() => placeHydrogensOnShape(rdkit, ethanol, ethanolShape.map((v, i) => i === 4 ? Number.NaN : v))).toThrow("atom 2");
  });
});

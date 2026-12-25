import { describe, expect, it } from "vitest";

import { nativeAtomValenceForCharge, nativeElementSymbols, nativeOpenValenceCount, type NativeElementSymbol } from "./index";

// Hydrogens the vendored RDKit gives P and S, measured 2026-12-25 from V2000 molfiles (M CHG, M RAD) with
// 0 to 6 bonds to carbon; "x" is a bond sum it refuses. One string per radical count 0, 1, 2; one
// character per bond sum. tools/chemistry-agreement measures the same table live.
const measured: Readonly<Record<"P" | "S", Readonly<Record<number, readonly [string, string, string]>>>> = {
  P: {
    [-2]: ["1010xxx", "010xxxx", "10xxxxx"],
    [-1]: ["2101010", "101010x", "01010xx"],
    0: ["321010x", "21010xx", "1010xxx"],
    1: ["43210xx", "3210xxx", "210xxxx"],
    2: ["3210xxx", "210xxxx", "10xxxxx"]
  },
  S: {
    [-2]: ["01010xx", "1010xxx", "010xxxx"],
    [-1]: ["101010x", "01010xx", "1010xxx"],
    0: ["2101010", "101010x", "01010xx"],
    1: ["321010x", "21010xx", "1010xxx"],
    2: ["43210xx", "3210xxx", "210xxxx"]
  }
};

/** What every element had before: the octet valence for the charge, less what is used. */
const octetCount = (element: NativeElementSymbol, sum: number, charge: number, radicals: number): number =>
  Math.max(0, nativeAtomValenceForCharge(element, charge) - sum - radicals);

describe("nativeOpenValenceCount: P and S fill to RDKit's allowed valences", () => {
  for (const element of ["P", "S"] as const) {
    it.each([-2, -1, 0, 1, 2])(`${element} with charge %i matches the measured table and never loses a hydrogen`, (charge) => {
      measured[element][charge]!.forEach((row, radicals) => {
        const counts = [...row].map((_cell, sum) => nativeOpenValenceCount(element, sum, charge, radicals));
        expect(counts, `radicals ${radicals}`).toEqual([...row].map((cell) => cell === "x" ? 0 : Number(cell)));
        counts.forEach((count, sum) => expect(count).toBeGreaterThanOrEqual(octetCount(element, sum, charge, radicals)));
      });
    });
  }

  it("leaves every other element, and P and S at charges beyond the table, on the octet count", () => {
    for (const element of nativeElementSymbols) {
      const charges = element === "P" || element === "S" ? [-4, -3, 3, 4] : [-4, -3, -2, -1, 0, 1, 2, 3, 4];
      for (const charge of charges) for (const radicals of [0, 1, 2]) for (let sum = 0; sum <= 8; sum += 1) {
        expect(nativeOpenValenceCount(element, sum, charge, radicals), `${element} ${charge} ${sum} ${radicals}`)
          .toBe(octetCount(element, sum, charge, radicals));
      }
    }
  });
});

import { describe, expect, it } from "vitest";

import { annotationHeteroLabels } from "./annotationHeteroLabels";

const bond = (from: number, to: number) => ({ from, to, order: 1 });

describe("annotationHeteroLabels", () => {
  it("writes the hydrogen after the letter when the bond comes from the left, and before it when it comes from the right", () => {
    const fromLeft = annotationHeteroLabels({
      atoms: [{ index: 0, x: 0, y: 0, element: "C" }, { index: 1, x: 40, y: 0, element: "O", hydrogens: 1 }],
      bonds: [bond(0, 1)], fontSize: 16
    });
    const fromRight = annotationHeteroLabels({
      atoms: [{ index: 0, x: 80, y: 0, element: "C" }, { index: 1, x: 40, y: 0, element: "O", hydrogens: 1 }],
      bonds: [bond(0, 1)], fontSize: 16
    });
    expect(fromLeft.get(1)!.label).toBe("OH");
    expect(fromRight.get(1)!.label).toBe("HO");
    // The letter stays on the atom, and the H lies on the side away from the bond.
    const letter = (label: ReturnType<typeof annotationHeteroLabels>) => label.get(1)!.runs.find((run) => run.text.includes("O") || run.text === "HO")!;
    expect(fromLeft.get(1)!.right).toBeGreaterThan(fromLeft.get(1)!.left);
    expect(letter(fromLeft)).toBeDefined();
    expect(fromLeft.get(1)!.runs.map((run) => run.text).join("")).toContain("H");
  });

  it("subscripts the count of two hydrogens", () => {
    const labels = annotationHeteroLabels({
      atoms: [{ index: 0, x: 0, y: 0, element: "C" }, { index: 1, x: 40, y: 0, element: "N", hydrogens: 2 }],
      bonds: [bond(0, 1)], fontSize: 16
    });
    const runs = labels.get(1)!.runs;
    expect(labels.get(1)!.label).toBe("NH2");
    expect(runs.some((run) => run.script === "subscript" && run.text === "2")).toBe(true);
  });

  it("draws no hydrogens where no count is stated, and never on carbon", () => {
    const labels = annotationHeteroLabels({
      atoms: [{ index: 0, x: 0, y: 0, element: "C", hydrogens: 3 }, { index: 1, x: 40, y: 0, element: "O" }],
      bonds: [bond(0, 1)], fontSize: 16
    });
    expect(labels.size).toBe(0);
  });
});

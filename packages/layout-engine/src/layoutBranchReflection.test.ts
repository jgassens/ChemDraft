import { describe, expect, it } from "vitest";
import {
  bondPairOverlap, countLayoutDefects, evaluateLayoutGeometry, layoutReflectableBranches, LAYOUT_UNTANGLE_CONTACT_WEIGHT,
  reflectLayoutBranch, reflectPointAcrossLine, untangleLayoutBranches,
  type LayoutBond, type LayoutBranch, type LayoutLabelBox, type LayoutPoint
} from "./index";

const chainBonds = (n: number): LayoutBond[] => Array.from({ length: n - 1 }, (_, i) => ({ from: i, to: i + 1 }));
/** A chain that turns by `turn(i)` degrees at atom i, unit bonds, starting along +x. */
function turningChain(n: number, turn: (i: number) => number): LayoutPoint[] {
  const points: LayoutPoint[] = [{ x: 0, y: 0 }];
  let heading = 0;
  for (let i = 1; i < n; i++) {
    if (i > 1) heading += turn(i - 1) * Math.PI / 180;
    points.push({ x: points[i - 1]!.x + Math.cos(heading), y: points[i - 1]!.y + Math.sin(heading) });
  }
  return points;
}
const lengths = (points: readonly LayoutPoint[], bonds: readonly LayoutBond[]) =>
  bonds.map(({ from, to }) => Math.hypot(points[from]!.x - points[to]!.x, points[from]!.y - points[to]!.y));
const total = (points: readonly LayoutPoint[], bonds: readonly LayoutBond[], labelBoxes?: readonly LayoutLabelBox[]) => {
  const defects = countLayoutDefects(points, bonds, 1, labelBoxes ? { labelBoxes } : {});
  return (defects.contacts + defects.labels) * LAYOUT_UNTANGLE_CONTACT_WEIGHT + defects.crossings;
};

describe("reflectPointAcrossLine", () => {
  it("mirrors a point in the line through two points", () => {
    expect(reflectPointAcrossLine({ x: 2, y: 3 }, { x: 0, y: 0 }, { x: 5, y: 0 })).toEqual({ x: 2, y: -3 });
    const p = reflectPointAcrossLine({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 });
    expect(p.x).toBeCloseTo(0, 12);
    expect(p.y).toBeCloseTo(1, 12);
    // A point on the line stays put; a line of zero length leaves every point where it is.
    expect(reflectPointAcrossLine({ x: 4, y: 4 }, { x: 0, y: 0 }, { x: 1, y: 1 })).toEqual({ x: 4, y: 4 });
    expect(reflectPointAcrossLine({ x: 2, y: 3 }, { x: 1, y: 1 }, { x: 1, y: 1 })).toEqual({ x: 2, y: 3 });
  });
});

describe("reflectLayoutBranch", () => {
  it("moves only the branch, keeps the pivot and hinge, and keeps every bond length", () => {
    const points = turningChain(6, i => (i % 2 ? 60 : -60));
    const bonds = chainBonds(6);
    const branch: LayoutBranch = { pivot: 2, hinge: 3, atoms: [3, 4, 5] };
    const next = reflectLayoutBranch(points, branch);
    expect(next).not.toBe(points);
    for (const i of [0, 1, 2]) expect(next[i]).toBe(points[i]);
    expect(next[3]!.x).toBeCloseTo(points[3]!.x, 12);
    expect(next[3]!.y).toBeCloseTo(points[3]!.y, 12);
    expect(next[5]).not.toEqual(points[5]);
    lengths(next, bonds).forEach((length, i) => expect(length).toBeCloseTo(lengths(points, bonds)[i]!, 12));
  });
});

describe("layoutReflectableBranches", () => {
  it("offers the smaller side of every chain bond, never a side of one atom", () => {
    const branches = layoutReflectableBranches(6, chainBonds(6));
    // Bond 2-3 splits the chain evenly; the far side of it moves.
    expect(branches.map(b => [b.pivot, b.hinge, [...b.atoms].sort()])).toEqual([
      [2, 1, [0, 1]], [2, 3, [3, 4, 5]], [3, 4, [4, 5]]
    ]);
  });

  it("never moves a ring, never turns about a fixed bond, never moves a fixed atom", () => {
    // A four-ring 0-1-2-3 with a chain 3-4-5-6 on it.
    const bonds: LayoutBond[] = [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 3 }, { from: 3, to: 0 },
      { from: 3, to: 4 }, { from: 4, to: 5 }, { from: 5, to: 6 }];
    const branches = layoutReflectableBranches(7, bonds);
    expect(branches.every(b => b.atoms.every(atom => atom >= 4))).toBe(true);
    expect(branches.map(b => b.pivot)).toEqual([3, 4]);
    expect(layoutReflectableBranches(7, bonds, { fixedBond: bond => bond === 4 }).map(b => b.pivot)).toEqual([4]);
    expect(layoutReflectableBranches(7, bonds, { fixedAtom: atom => atom === 6 })).toEqual([]);
  });

  it("offers no branch across a bridge with a ring on each side", () => {
    // Triangles 0-1-2 and 3-4-5 joined by the bridge 2-3: neither side of it is a tree.
    const bonds: LayoutBond[] = [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 0 },
      { from: 3, to: 4 }, { from: 4, to: 5 }, { from: 5, to: 3 }, { from: 2, to: 3 }];
    expect(layoutReflectableBranches(6, bonds)).toEqual([]);
    // With a chain on the second triangle, only the chain is offered.
    const tailed = [...bonds, { from: 5, to: 6 }, { from: 6, to: 7 }];
    expect(layoutReflectableBranches(8, tailed).map(b => [b.pivot, b.hinge, [...b.atoms].sort()])).toEqual([[5, 6, [6, 7]]]);
  });
});

describe("bondPairOverlap and countLayoutDefects", () => {
  it("classifies crossings and collinear overlaps as the full geometry does", () => {
    const [a, b, c, d] = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: -1 }, { x: 1, y: 1 }];
    expect(bondPairOverlap(a, b, c, d, 1)).toBe("crossing");
    expect(bondPairOverlap(a, b, { x: 1, y: 0 }, { x: 3, y: 0 }, 1)).toBe("collinear");
    expect(bondPairOverlap(a, b, { x: 0, y: 1 }, { x: 2, y: 1 }, 1)).toBeUndefined();
    expect(bondPairOverlap(a, b, b, { x: 3, y: 1 }, 1)).toBeUndefined();
  });

  it("counts what evaluateLayoutGeometry finds, filtered to the atoms asked about", () => {
    // A hexagonal path of seven atoms: the last lands on the first.
    const points = turningChain(7, () => 60);
    const bonds = chainBonds(7);
    const geometry = evaluateLayoutGeometry(points, bonds, 1);
    const all = countLayoutDefects(points, bonds, 1);
    expect(all.contacts).toBe(geometry.overlappingAtoms.length + geometry.atomBondOverlaps.length + geometry.collinearBondOverlaps.length);
    expect(all.contacts).toBeGreaterThan(0);
    expect(all.crossings).toBe(geometry.crossings.length);
    expect(all.labels).toBe(0);
    expect(countLayoutDefects(points, bonds, 1, { counts: atom => atom === 3 }).contacts).toBe(0);
    expect(countLayoutDefects(points, bonds, 0).contacts).toBe(Number.POSITIVE_INFINITY);
  });

  it("counts label boxes that touch another label or a bond that is not their own", () => {
    const points = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }];
    const bonds = chainBonds(3);
    const box = (atom: number, width: number): LayoutLabelBox => ({ atom, x: points[atom]!.x - width / 2, y: -0.2, width, height: 0.4 });
    expect(countLayoutDefects(points, bonds, 1, { labelBoxes: [box(0, 0.4), box(2, 0.4)] }).labels).toBe(0);
    // Wide enough to reach each other across the middle atom, and the bond they do not belong to.
    expect(countLayoutDefects(points, bonds, 1, { labelBoxes: [box(0, 2.2), box(2, 2.2)] }).labels).toBeGreaterThan(0);
  });
});

describe("untangleLayoutBranches", () => {
  it("separates a chain that folds back onto itself, keeping every bond length", () => {
    const points = turningChain(7, () => 60);
    const bonds = chainBonds(7);
    expect(countLayoutDefects(points, bonds, 1).contacts).toBeGreaterThan(0);
    const untangled = untangleLayoutBranches(points, bonds, 1, layoutReflectableBranches(7, bonds));
    expect(countLayoutDefects(untangled, bonds, 1)).toEqual({ contacts: 0, crossings: 0, labels: 0 });
    lengths(untangled, bonds).forEach(length => expect(length).toBeCloseTo(1, 12));
  });

  it("returns the very same points when there is nothing to fix or nothing helps", () => {
    const zigzag = turningChain(8, i => (i % 2 ? 60 : -60));
    const bonds = chainBonds(8);
    expect(untangleLayoutBranches(zigzag, bonds, 1, layoutReflectableBranches(8, bonds))).toBe(zigzag);
    const folded = turningChain(7, () => 60);
    expect(untangleLayoutBranches(folded, bonds.slice(0, 6), 1, [])).toBe(folded);
  });

  it("scores rendered labels when given them, and re-plans only the labels a reflection turns", () => {
    // A cis (U-shaped) chain whose end labels reach each other; the atoms themselves are 2 apart.
    const points = [{ x: -0.5, y: Math.sqrt(3) / 2 }, { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1.5, y: Math.sqrt(3) / 2 }];
    const bonds = chainBonds(4);
    const asked: number[][] = [];
    const labelBoxes = (at: readonly LayoutPoint[], atoms: readonly number[]) => {
      asked.push([...atoms]);
      return atoms.filter(atom => atom === 0 || atom === 3).map(atom => ({ atom, x: at[atom]!.x - 1.2, y: at[atom]!.y - 0.25, width: 2.4, height: 0.5 }));
    };
    const branches = layoutReflectableBranches(4, bonds);
    expect(countLayoutDefects(points, bonds, 1, { labelBoxes: labelBoxes(points, [0, 1, 2, 3]) }).labels).toBe(1);
    asked.length = 0;
    expect(untangleLayoutBranches(points, bonds, 1, branches)).toBe(points);
    const untangled = untangleLayoutBranches(points, bonds, 1, branches, { labelBoxes });
    expect(countLayoutDefects(untangled, bonds, 1, { labelBoxes: labelBoxes(untangled, [0, 1, 2, 3]) }))
      .toEqual({ contacts: 0, crossings: 0, labels: 0 });
    expect(asked[0]).toEqual([0, 1, 2, 3]);
    expect(asked.slice(1, -1).every(atoms => atoms.length < 4)).toBe(true);
  });

  it("picks, pass for pass, the reflection a full re-score would pick", () => {
    // Incremental scoring must agree with scoring every trial from scratch.
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let sample = 0; sample < 25; sample++) {
      const n = 8 + Math.floor(random() * 10);
      const points = turningChain(n, () => (random() < 0.5 ? 60 : -60) * (random() < 0.85 ? 1 : 2));
      const bonds = chainBonds(n);
      const branches = layoutReflectableBranches(n, bonds);
      let expected: readonly LayoutPoint[] = points;
      let best = total(points, bonds);
      for (const branch of branches) {
        const candidate = reflectLayoutBranch(points, branch);
        const score = total(candidate, bonds);
        if (score < best) { best = score; expected = candidate; }
      }
      expect(untangleLayoutBranches(points, bonds, 1, branches, { maxPasses: 1 }), `sample ${sample}`).toEqual(expected);
    }
  });

  it("does no pair work at all with a budget of 0, and never starts work the budget cannot cover", () => {
    const points = turningChain(7, () => 60);
    const bonds = chainBonds(7);
    const branches = layoutReflectableBranches(7, bonds);
    let planned = 0;
    const labelBoxes = (at: readonly LayoutPoint[], atoms: readonly number[]) => {
      planned += atoms.length;
      return atoms.map(atom => ({ atom, x: at[atom]!.x - 0.1, y: at[atom]!.y - 0.1, width: 0.2, height: 0.2 }));
    };
    expect(untangleLayoutBranches(points, bonds, 1, branches, { maxPairTests: 0, labelBoxes })).toBe(points);
    expect(planned).toBe(0);
    // The first scan of every atom and bond pair costs (7·6 + 6·5) / 2 + 7·6 = 78 pair tests.
    const scan = 78;
    expect(untangleLayoutBranches(points, bonds, 1, branches, { maxPairTests: scan - 1 })).toBe(points);
    // Enough for the scan and one pair test more: the first trial stops at its second pair, so
    // no reflection is scored and the layout comes back as it was (1.2.4 round 2 let a started
    // trial run to its end past the budget, and took its reflection).
    expect(untangleLayoutBranches(points, bonds, 1, branches, { maxPairTests: scan + 1 })).toBe(points);
    expect(untangleLayoutBranches(points, bonds, 1, branches)).not.toBe(points);
    // The label plan is charged before it is made: a budget short of it plans nothing.
    planned = 0;
    expect(untangleLayoutBranches(points, bonds, 1, branches, { maxPairTests: 7 * 256 - 1, labelBoxes })).toBe(points);
    expect(planned).toBe(0);
  });

  it("hands back the label boxes of the layout it returns", () => {
    const points = turningChain(7, () => 60);
    const bonds = chainBonds(7);
    const labelBoxes = (at: readonly LayoutPoint[], atoms: readonly number[]) =>
      atoms.map(atom => ({ atom, x: at[atom]!.x - 0.1, y: at[atom]!.y - 0.1, width: 0.2, height: 0.2 }));
    let reported: readonly LayoutLabelBox[] | undefined;
    const untangled = untangleLayoutBranches(points, bonds, 1, layoutReflectableBranches(7, bonds), { labelBoxes, onLabelBoxes: boxes => { reported = boxes; } });
    expect(untangled).not.toBe(points);
    expect([...reported!].sort((a, b) => a.atom - b.atom)).toEqual(labelBoxes(untangled, [0, 1, 2, 3, 4, 5, 6]));
  });

  it("stays bounded on a 120-atom chain coiled onto itself", () => {
    const points = turningChain(120, () => 60);
    const bonds = chainBonds(120);
    const branches = layoutReflectableBranches(120, bonds);
    const started = performance.now();
    const untangled = untangleLayoutBranches(points, bonds, 1, branches);
    const elapsed = performance.now() - started;
    // Generous: the pair-test budget stops it at a few hundred milliseconds.
    expect(elapsed, `${elapsed.toFixed(0)} ms`).toBeLessThan(process.env.CI ? 3000 : 1000);
    expect(total(untangled, bonds)).toBeLessThan(total(points, bonds));
    let evaluations = 0;
    const labelled = performance.now();
    untangleLayoutBranches(points, bonds, 1, branches, {
      maxEvaluations: 50, labelBoxes: (at, atoms) => {
        evaluations++;
        return atoms.map(atom => ({ atom, x: at[atom]!.x - 0.3, y: at[atom]!.y - 0.2, width: 0.6, height: 0.4 }));
      }
    });
    // One call for the starting boxes, then at most one per scored trial.
    expect(evaluations).toBeLessThanOrEqual(51);
    // Every label on top of a pile of others: the label scans count against the budget too.
    expect(performance.now() - labelled).toBeLessThan(process.env.CI ? 3000 : 1000);
  });
});

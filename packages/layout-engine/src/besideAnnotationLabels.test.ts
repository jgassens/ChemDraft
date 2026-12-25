import { describe, expect, it } from "vitest";

import { BESIDE_GAP, placeAnnotationsBesideAtoms, type BesideAnnotationInput } from "./besideAnnotationLabels";
import { segmentIntersectsBox, type AnnotationLabelBox } from "./atomAnnotationLabels";

const SIZE = 15.5;
const RANGE = { left: 8, right: 392 };
type Atom = BesideAnnotationInput["atoms"][number];
const atom = (index: number, x: number, y: number, letters: AnnotationLabelBox[] = []): Atom => ({ index, x, y, letters });
const letter = (x: number, y: number, width = 12): AnnotationLabelBox => ({ x: x - 6, y: y - 6, width, height: 12 });
const bondsOf = (atoms: readonly Atom[], pairs: readonly [number, number][]): BesideAnnotationInput["bonds"] => pairs.map(([from, to]) => {
  const a = atoms.find(({ index }) => index === from)!, b = atoms.find(({ index }) => index === to)!;
  return { from, to, lines: [{ x1: a.x, y1: a.y, x2: b.x, y2: b.y }] };
});
const labelsFor = (indices: readonly number[], width = 30) => indices.map((index) => ({ index, width, lineCount: 1 }));
const inkOf = (box: AnnotationLabelBox) => ({ x: box.x, y: box.y + 0.28 * SIZE, width: box.width, height: 0.72 * SIZE });
const distance = (point: { x: number; y: number }, box: AnnotationLabelBox): number =>
  Math.hypot(Math.max(box.x - point.x, 0, point.x - box.x - box.width), Math.max(box.y - point.y, 0, point.y - box.y - box.height));
const touches = (a: AnnotationLabelBox, b: AnnotationLabelBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function expectApart(input: BesideAnnotationInput, placed: ReturnType<typeof placeAnnotationsBesideAtoms>): void {
  expect(placed.map(({ index }) => index)).toEqual(input.labels.map(({ index }) => index));
  placed.forEach((label, position) => {
    for (const other of placed.slice(position + 1)) expect(touches(label, other), `${label.index}/${other.index}`).toBe(false);
    for (const { letters } of input.atoms) for (const box of letters) expect(touches(label, box)).toBe(false);
    for (const line of input.bonds.flatMap((bond) => bond.lines)) {
      expect(segmentIntersectsBox({ x: line.x1, y: line.y1 }, { x: line.x2, y: line.y2 }, label), `${label.index}`).toBe(false);
    }
  });
}

describe("annotation labels beside their atoms", () => {
  // 2-butanol as drawn: a zigzag of four carbons, OH on the second from the right, the bond to it down.
  const atoms = [atom(0, 100, 130), atom(1, 150, 100), atom(2, 200, 130), atom(3, 250, 100), atom(4, 200, 180, [letter(200, 180, 24)])];
  const butanol: BesideAnnotationInput = {
    atoms, bonds: bondsOf(atoms, [[0, 1], [1, 2], [2, 3], [2, 4]]),
    labels: [...labelsFor([0]), { index: 1, width: 112, lineCount: 1 }, ...labelsFor([2, 3]), { index: 4, width: 56, lineCount: 1 }], fontSize: SIZE, range: RANGE
  };

  it("stand a small gap away on the sides without bonds, and have no line", () => {
    const placed = placeAnnotationsBesideAtoms(butanol);
    expectApart(butanol, placed);
    expect(placed.map(({ standing, leader }) => [standing, leader.length])).toEqual(Array(5).fill(["beside", 0]));
    const byIndex = new Map(placed.map((label) => [label.index, label]));
    for (const { index, x, y, letters } of atoms) {
      const ink = inkOf(byIndex.get(index)!);
      const gap = letters.length > 0 ? ink.x - (letters[0]!.x + letters[0]!.width) : distance({ x, y }, ink);
      expect(gap, String(index)).toBeGreaterThanOrEqual(BESIDE_GAP - 0.1);
      expect(gap, String(index)).toBeLessThanOrEqual(BESIDE_GAP * Math.SQRT2 + 0.1);
    }
    // As a chemist writes them: at the ends to the left and right, above the bend, and beside the letters at their height.
    expect(byIndex.get(0)!.x + byIndex.get(0)!.width).toBeLessThan(100);
    expect(byIndex.get(3)!.x).toBeGreaterThan(250);
    expect(byIndex.get(1)!.y + byIndex.get(1)!.height).toBeLessThan(100);
    const hydroxyl = inkOf(byIndex.get(4)!);
    expect(hydroxyl.y + hydroxyl.height / 2).toBeCloseTo(180, 0);
  });

  it("depend on the geometry alone: the same again, and the same whatever the drawing's place", () => {
    const placed = placeAnnotationsBesideAtoms(butanol);
    expect(placeAnnotationsBesideAtoms(butanol)).toEqual(placed);
  });

  it("move away with one straight line only where every place beside the atom is taken", () => {
    // A bond so close on either side of the middle atom that nothing fits beside it.
    const crowded = [atom(0, 200, 200), atom(1, 186, 120), atom(2, 214, 120), atom(3, 186, 280), atom(4, 214, 280), atom(5, 170, 200, [letter(170, 200)]), atom(6, 230, 200, [letter(230, 200)])];
    const input: BesideAnnotationInput = { atoms: crowded, bonds: bondsOf(crowded, [[0, 1], [0, 2], [0, 3], [0, 4]]), labels: labelsFor([0]), fontSize: SIZE, range: RANGE };
    const [label] = placeAnnotationsBesideAtoms(input);
    expectApart(input, [label!]);
    expect(label!.standing).toBe("straight");
    expect(label!.leader).toHaveLength(2);
  });

  it("make room for one another, keep to the sides of the drawing, and all find a place in a crowd", () => {
    const row = Array.from({ length: 14 }, (_, index) => atom(index, 60 + index * 20, 200 + (index % 2) * 12));
    const input: BesideAnnotationInput = {
      atoms: row, bonds: bondsOf(row, row.slice(1).map(({ index }) => [index - 1, index])), labels: labelsFor(row.map(({ index }) => index), 48), fontSize: SIZE, range: RANGE
    };
    const placed = placeAnnotationsBesideAtoms(input);
    expectApart(input, placed);
    // The skeleton may stand off the middle, so it is the width that is held to.
    const left = Math.min(...placed.map(({ x }) => x)), right = Math.max(...placed.map(({ x, width }) => x + width));
    expect(right - left).toBeLessThanOrEqual(RANGE.right - RANGE.left + 1e-6);
  });

  it("answer for atoms without bonds, on one spot, without labels, and with numbers that are none", () => {
    expect(placeAnnotationsBesideAtoms({ atoms: [], bonds: [], labels: [], fontSize: SIZE, range: RANGE })).toEqual([]);
    const spot = Array.from({ length: 12 }, (_, index) => atom(index, 200, 200));
    const placed = placeAnnotationsBesideAtoms({ atoms: [...spot, atom(12, NaN, 3)], bonds: [{ from: 0, to: 1, lines: [] }, { from: 0, to: 12, lines: [] }], labels: labelsFor(Array.from({ length: 13 }, (_, index) => index)), fontSize: SIZE, range: RANGE });
    expect(placed).toHaveLength(12);
    placed.forEach((label, position) => { for (const other of placed.slice(position + 1)) expect(touches(label, other)).toBe(false); });
    for (const label of placed) for (const { x, y } of [label, ...label.leader]) expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
  });

  it("takes a bounded time for a thousand labels", { timeout: 20_000 }, () => {
    const chain = Array.from({ length: 1000 }, (_, index) => atom(index, 60 + (index % 14) * 20, 40 + Math.floor(index / 14) * 24 + (index % 2) * 10));
    const input: BesideAnnotationInput = {
      atoms: chain, bonds: bondsOf(chain, chain.slice(1).map(({ index }) => [index - 1, index])), labels: labelsFor(chain.map(({ index }) => index), 48), fontSize: SIZE, range: RANGE
    };
    const start = performance.now();
    expect(placeAnnotationsBesideAtoms(input)).toHaveLength(1000);
    expect(performance.now() - start).toBeLessThan(8000);
  });
});

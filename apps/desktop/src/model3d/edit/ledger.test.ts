import { expect, it } from "vitest";
import { editGraph, turnableBonds } from "./geometry";
import { ledgerChange, sides } from "./ledger";

const graph = (elements: string[], bonds: [number, number, string?][]) =>
  editGraph(elements, bonds.map(([a, b, order = "single"]) => ({ a, b, order })));

it("names exchanged methyl hydrogens and refuses a lost or newly readable side", () => {
  const g = graph(["C", "C", "H", "H", "H"], [[0, 4], [0, 1], [0, 3], [0, 2]]);
  const read = (z: number) => sides(g, [0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, z, 0, 1, -z]);
  expect(ledgerChange(read(1), read(-1))).toMatch(/center C1/);
  expect(ledgerChange(read(1), read(0))).toMatch(/can't tell/);
  expect(ledgerChange(read(0), read(1))).toMatch(/can't tell/);
  expect(ledgerChange(read(0), read(0))).toMatch(/can.t tell/);
  expect(ledgerChange(read(1), new Map())).toMatch(/center C1/);
});

it("counts pyramids, including a three-ring and bridgehead nitrogen but no ordinary amine", () => {
  const read = (e: string, links: [number, number][], z: number) =>
    sides(graph([e, "C", "C", "C", "C"], [[0, 1], [0, 2], [0, 3], ...links]),
      [0, 0, z, 1, 0, 0, 0, 1, 0, -1, -1, 0, 0, 0, 3]);
  for (const e of ["S", "Se", "P", "As"]) expect(ledgerChange(read(e, [], 1), read(e, [], -1))).toMatch(/center/);
  expect(read("N", [], 1).size).toBe(0);
  expect(read("N", [[1, 2]], 1).size).toBe(1);
  expect(read("N", [[1, 4], [2, 4], [3, 4]], 1).size).toBe(1);
});

it("reads double bonds, allenes, amides and ambiguous projections", () => {
  const double = graph(["C", "C", "H", "H"], [[0, 1, "double"], [0, 2], [1, 3]]);
  const amide = graph(["C", "N", "O", "H"], [[0, 1], [0, 2, "double"], [1, 3]]);
  const points = [0, 0, 0, 2, 0, 0, 0, 1, 0];
  for (const g of [double, amide]) {
    const read = (y: number) => [...sides(g, [...points, 3, y, 0]).values()];
    expect(read(1)).toEqual(["cis"]);
    expect(read(-1)).toEqual(["trans"]);
    expect(read(0)).toEqual(["unreadable"]);
  }
  const allene = graph(["C", "C", "H", "H", "C"], [[0, 4, "double"], [4, 1, "double"], [0, 2], [1, 3]]);
  const twist = (z: number) => sides(allene, [...points, 2, 0, z, 1, 0, 0]);
  expect(ledgerChange(twist(-1), twist(1))).toMatch(/axis/);
});

it("only preserves an amide side that was readable before", () => {
  const points = [0, 0, 0, 2, 0, 0, 0, 1, 0];
  const amide = graph(["C", "N", "O", "H"], [[0, 1], [0, 2, "double"], [1, 3]]);
  const double = graph(["C", "C", "H", "H"], [[0, 1, "double"], [0, 2], [1, 3]]);
  const read = (g: ReturnType<typeof graph>, y: number) => sides(g, [...points, 3, y, 0]);
  for (const y of [-1, 0, 1]) expect(ledgerChange(read(amide, 0), read(amide, y))).toBeUndefined();
  expect(ledgerChange(read(amide, 1), read(amide, 0))).toMatch(/can't tell.*amide/);
  expect(ledgerChange(read(amide, 1), read(amide, -1))).toMatch(/side of amide.*change/);
  expect(ledgerChange(read(double, 0), read(double, 1))).toMatch(/can't tell.*double bond/);
});

it("protects a hindered axis from turns and checks its twist", () => {
  const rings = Array.from({ length: 12 }, (_, a) => ({ a, b: a % 6 === 5 ? a - 5 : a + 1, order: "aromatic" }));
  const crowded = [1, 5, 7].map((a, i) => ({ a, b: i + 12, order: "single" }));
  const g = editGraph(Array(15).fill("C"), [...rings, ...crowded, { a: 0, b: 6, order: "single" }]);
  const read = (z: number) => {
    const shape = new Float64Array(45);
    shape.set([0, 1, 0], 3);
    shape.set([0, -1, 0], 15);
    shape.set([1, 0, 0, 1, 0, z], 18);
    shape.set([1, 0, -z], 33);
    return sides(g, shape);
  };
  expect(ledgerChange(read(1), read(-1))).toMatch(/axis/);
  expect(turnableBonds(g)).toHaveLength(0);
});

it("requires all four ligand pairs to give one alkene geometry", () => {
  const g = graph(["C", "C", "F", "Cl", "Br", "I"], [[0, 1, "double"], [0, 2], [1, 3], [0, 4], [1, 5]]);
  const read = (l: number, r: number) => [...sides(g,
    [0, 0, 0, 1.34, 0, 0, -1, 1, 0, 2, 1, 0, -1, l, 0.4, 2, r, -0.4]).values()];
  expect(read(-1, -1)).toEqual(["cis"]);
  expect(read(1, -1)).toEqual(["unreadable"]);
  expect(read(-1, 1)).toEqual(["unreadable"]);
});

it("reads each explicit double bond in an alternating six-ring", () => {
  const ring = (aromatic: boolean) => editGraph(Array(6).fill("C"), Array.from({ length: 6 }, (_, a) =>
    ({ a, b: (a + 1) % 6, order: aromatic ? "aromatic" : a % 2 ? "single" : "double" })));
  const shape = Array.from({ length: 6 }, (_, a) => [Math.cos(a * Math.PI / 3), Math.sin(a * Math.PI / 3), 0]).flat();
  expect([...sides(ring(false), shape).values()]).toEqual(["cis", "cis", "cis"]);
  expect(sides(ring(true), shape).size).toBe(0);
});

it("requires a readable side at the fused four- and five-membered rings of penam", () => {
  const g = graph(["N", "C", "C", "C", "C", "S", "C"],
    [[0, 1], [0, 2], [0, 3], [1, 4], [4, 2], [2, 5], [5, 6], [6, 3]]);
  const read = (z: number) => sides(g, [0, 0, z, -1.4, 0, 0, 0, 1.5, 0, 1.4, -0.5, 0,
    -1.5, 1.5, 0, 1.7, 2, 0, 2.4, 0.4, 0]);
  expect(ledgerChange(read(-0.18), read(0.18))).toBe("the side of center N1 would change");
  expect(ledgerChange(read(-0.18), read(0))).toBe("can't tell the side of center N1");
  expect(ledgerChange(read(0), read(0.18))).toBe("can't tell the side of center N1");
});

it("allows julolidine to flatten but refuses a readable inversion", () => {
  const g = graph(["N", ...Array<string>(9).fill("C")], [
    [0, 1], [0, 2], [0, 3], [1, 4], [4, 5], [5, 6], [6, 2], [2, 7], [7, 8], [8, 9], [9, 3]
  ]);
  const read = (z: number) => sides(g, [0, 0, z, 1.3, -0.75, 0, 0, 1.5, 0, -1.3, -0.75, 0,
    2.6, 0, 0, 2.6, 1.5, 0, 1.3, 2.25, 0, -1.3, 2.25, 0, -2.6, 1.5, 0, -2.6, 0, 0]);
  expect(ledgerChange(read(-0.1), read(0.1))).toMatch(/nitrogen N1/);
  expect(ledgerChange(read(0), read(0.1))).toBeUndefined();
  expect(ledgerChange(read(0.1), read(0))).toBeUndefined();
});

it("ignores nitrogen in one four-membered ring with an outside substituent", () => {
  const g = graph(["N", "C", "C", "C", "C"], [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4]]);
  expect([...sides(g, [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, -1, 0, 0]).keys()].filter(k => k.endsWith("N1"))).toEqual([]);
});

// Real UFF with the session's zinc bond terms: a four- to six-coordinate zinc holds its bonds at the
// measured lengths, keeps its shape through pulls, and an atom without a term is left as UFF has it.
import { afterEach, describe, expect, it } from "vitest";
import {
  along, angle, disposeSessions, distance, opened, seedBuilder, turn, type Coords, type Point, type Triple
} from "./keepSeedTesting";

afterEach(disposeSessions);

type Session = Awaited<ReturnType<typeof opened>>;
const id = (index: number) => "a" + index;

// The table of the engine (engine3d_session.cpp, kZincLengths), in A, at four, five and six ligands.
const table = {
  O: [1.96, 2.03, 2.08], bridgingO: [2.00, 2.04, 2.16], piN: [2.03, 2.08, 2.15], linearN: [2.00, 2.03],
  otherN: [2.13, 2.20, 2.20], Cl: [2.25, 2.26], S: [2.29], I: [2.55]
} as const;
type Kind = keyof typeof table;

const minus = (a: Point, b: Point): Triple => [a.x - b.x, a.y - b.y, a.z - b.z];
const unit = (v: Triple): Triple => v.map(value => value / Math.hypot(...v)) as Triple;
const cross = (a: Triple, b: Triple): Triple => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const plus = (p: Point, v: Triple, length = 1): Point => along(p, v, length * Math.hypot(...v));
const scale = (v: Triple, s: number): Triple => v.map(value => value * s) as Triple;
const add = (...vs: Triple[]): Triple => vs.reduce((sum, v) => sum.map((value, i) => value + v[i]) as Triple, [0, 0, 0]);
/** Two unit vectors at right angles to `axis` and to each other. */
function sides(axis: Triple): [Triple, Triple] {
  const a = unit(axis);
  const first = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [first, cross(a, first)];
}
/** Three directions that with `axis` reversed make a tetrahedron, turned by `phase` radians. */
function fan(axis: Triple, phase = 0): Triple[] {
  const a = unit(axis);
  const [b, c] = sides(a);
  return [0, 1, 2].map(k => {
    const t = phase + 2 * Math.PI * k / 3;
    return unit(add(scale(a, 1 / 3), scale(b, Math.sqrt(8) / 3 * Math.cos(t)), scale(c, Math.sqrt(8) / 3 * Math.sin(t))));
  });
}
const tetrahedron: Triple[] = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(v => unit(v as Triple));
const bipyramid: Triple[] = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-0.5, Math.sqrt(3) / 2, 0], [-0.5, -Math.sqrt(3) / 2, 0]];
const octahedron: Triple[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const shapes: Record<4 | 5 | 6, Triple[]> = { 4: tetrahedron, 5: bipyramid, 6: octahedron };

type Builder = ReturnType<typeof seedBuilder>;
type Ligand = "NH3" | "OH2" | "Cl" | "Br" | "I" | "SH" | "HN=CH2" | "NCH" | "NCS" | "pyridine" | "Me";
const kindOf: Partial<Record<Ligand, Kind>> = {
  NH3: "otherN", OH2: "O", Cl: "Cl", I: "I", SH: "S", "HN=CH2": "piN", NCH: "linearN", NCS: "linearN", pyridine: "piN"
};
const reach: Record<Ligand, number> = {
  NH3: 2.1, OH2: 2.0, Cl: 2.25, Br: 2.4, I: 2.55, SH: 2.3, "HN=CH2": 2.05, NCH: 2.0, NCS: 2.0, pyridine: 2.05, Me: 1.95
};
const point = (b: Builder, element: string, p: Point, charge = 0) => b.atom(element, p.x, p.y, p.z, charge);

/** A ligand bound to atom `metal` at `center` along `direction`; returns its bound atom. */
function ligand(b: Builder, metal: number, center: Point, direction: Triple, kind: Ligand, phase = 0, length = reach[kind]): number {
  const u = unit(direction);
  const at = plus(center, u, length);
  const [side] = sides(u);
  const element = { NH3: "N", OH2: "O", Cl: "Cl", Br: "Br", I: "I", SH: "S", "HN=CH2": "N", NCH: "N", NCS: "N", pyridine: "N", Me: "C" }[kind];
  const charge = kind === "Cl" || kind === "Br" || kind === "I" || kind === "SH" || kind === "NCS" ? -1 : 0;
  const bound = point(b, element, at, charge);
  b.bond(metal, bound);
  const hydrogens = (from: Point, directions: Triple[], length: number, to: number) =>
    directions.forEach(d => b.bond(to, point(b, "H", plus(from, d, length))));
  if (kind === "NH3" || kind === "Me") hydrogens(at, fan(u, phase), kind === "Me" ? 1.09 : 1.02, bound);
  if (kind === "OH2") hydrogens(at, fan(u, phase).slice(0, 2), 0.97, bound);
  if (kind === "SH") hydrogens(at, fan(u, phase).slice(0, 1), 1.34, bound);
  if (kind === "NCH" || kind === "NCS") {
    const c = point(b, "C", plus(at, u, 1.16));
    b.bond(bound, c, kind === "NCH" ? 3 : 2);
    if (kind === "NCH") b.bond(c, point(b, "H", plus(at, u, 2.22)));
    else b.bond(c, point(b, "S", plus(at, u, 2.8)), 2);
  }
  if (kind === "HN=CH2") {
    const t = unit(add(u, scale(side, Math.sqrt(3))));
    const c = point(b, "C", plus(at, t, 1.27));
    b.bond(bound, c, 2);
    b.bond(bound, point(b, "H", plus(at, unit(add(u, scale(side, -Math.sqrt(3)))), 1.02)));
    const cp = plus(at, t, 1.27);
    for (const s of [1, -1]) b.bond(c, point(b, "H", plus(cp, unit(add(t, scale(side, s * Math.sqrt(3)))), 1.09)));
  }
  if (kind === "pyridine") {
    // The ring in the plane of u and side, its first atom the nitrogen.
    const center6 = plus(at, u, 1.39);
    const ring = [bound];
    const places = [at];
    for (let i = 1; i < 6; i += 1) {
      const t = i * Math.PI / 3;
      const p = plus(center6, add(scale(u, -Math.cos(t)), scale(side, Math.sin(t))), 1.39);
      places.push(p);
      ring.push(point(b, "C", p));
    }
    ring.forEach((a, i) => b.bond(a, ring[(i + 1) % 6], i % 2 ? 1 : 2));
    for (let i = 1; i < 6; i += 1) b.bond(ring[i], point(b, "H", plus(center6, minus(places[i], center6), 2.47 / 1.39)));
  }
  return bound;
}

/** A free complex of one zinc with these ligands, placed as a tetrahedron, trigonal bipyramid or octahedron. */
function complex(ligands: Ligand[]) {
  const b = seedBuilder();
  const origin = { x: 0, y: 0, z: 0 };
  // Zn(2+) with its ligands' charges, or neutral dimethylzinc.
  const zinc = b.atom("Zn", 0, 0, 0, ligands.includes("Me") ? 0 : 2);
  const directions = ligands.length === 2 ? [[1, 0, 0], [-1, 0, 0]] as Triple[] : shapes[ligands.length as 4 | 5 | 6];
  const bound = ligands.map((kind, i) => ligand(b, zinc, origin, directions[i], kind, 0.4 * i));
  return { input: b.input(), zinc: id(zinc), bound: bound.map(id), ligands };
}

/** Two zincs sharing a phenolate O, each also bound to a pyridine and two ammonias. */
function core() {
  const b = seedBuilder();
  const o = b.atom("O", 0, 0, 0, -1);
  const zincs = [-1, 1].map(sign => b.atom("Zn", sign * 1.732, -1, 0, 2));
  const ring: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const t = i * Math.PI / 3;
    ring.push(b.atom("C", 0, 2.74 - 1.39 * Math.cos(t), 1.39 * Math.sin(t)));
  }
  ring.forEach((a, i) => b.bond(a, ring[(i + 1) % 6], i % 2 ? 2 : 1));
  for (let i = 1; i < 6; i += 1) {
    const t = i * Math.PI / 3;
    b.bond(ring[i], b.atom("H", 0, 2.74 - 2.47 * Math.cos(t), 2.47 * Math.sin(t)));
  }
  b.bond(o, ring[0]);
  const ligands = zincs.map((zinc, k) => {
    b.bond(zinc, o);
    const center = { x: k ? 1.732 : -1.732, y: -1, z: 0 };
    const away = unit(minus(center, { x: 0, y: 0, z: 0 }));
    // The pyridine on the arm farthest from the other zinc.
    const arms = fan(away, 0).sort((p, q) => (k ? q[0] - p[0] : p[0] - q[0]));
    return [o, ...(["pyridine", "NH3", "NH3"] as const).map((kind, i) => ligand(b, zinc, center, arms[i], kind, 0.3 * i))];
  });
  return {
    input: b.input(), zincs: zincs.map(id), ligands: ligands.map(l => l.map(id)),
    kinds: [["bridgingO", "piN", "otherN", "otherN"], ["bridgingO", "piN", "otherN", "otherN"]] as Kind[][],
    farCarbon: id(ring[3]), pyridineCarbon: id(ligands[0][1] + 2), ammonia: id(ligands[1][2])
  };
}

function settle(s: Session) {
  const steps = s.settle();
  const last = steps.at(-1)!;
  expect.soft(Number.isFinite(last.energy)).toBe(true);
  // Only convergence or a plateau where energy stops falling counts as settled.
  expect.soft(["converged", "no-progress"]).toContain(last.stopReason);
  return last;
}

/** A zinc's bond lengths and its six ligand angles. */
function zincShape(c: Coords, zinc: string, ligands: readonly string[]) {
  const lengths = ligands.map(l => distance(c[zinc], c[l]));
  const angles: number[] = [];
  const hands: number[] = [];
  for (let i = 0; i < ligands.length; i += 1) {
    for (let j = i + 1; j < ligands.length; j += 1) angles.push(angle(c, ligands[i], zinc, ligands[j]));
  }
  for (let i = 0; i < ligands.length; i += 1) hands.push(turn(c, zinc, ligands.filter((_, j) => j !== i)));
  return { lengths, angles, hands };
}

/** The settled Zn-N lengths of a four-coordinate zinc with one of these N ligands, made up with chlorides. */
async function nitrogenComplex(kind: "pi" | "single" | "diketiminate" | "dimethylamide" | "pyrrolidinide" | "anilide") {
  const b = seedBuilder();
  const origin = { x: 0, y: 0, z: 0 };
  const zinc = b.atom("Zn", 0, 0, 0, 2);
  const u = tetrahedron[0], [side] = sides(u);
  const at = plus(origin, u, 2.08);
  const chlorides = (from: number) => tetrahedron.slice(from).forEach(d => ligand(b, zinc, origin, d, "Cl"));
  const methyl = (on: number, from: Point, to: Point) => {
    const c = point(b, "C", to);
    b.bond(on, c);
    fan(unit(minus(to, from))).forEach(d => b.bond(c, point(b, "H", plus(to, d, 1.09))));
  };
  let nitrogens: number[];
  if (kind === "diketiminate") {
    // N=C-C=C-N and the zinc in one plane: x toward the middle carbon, y from one N to the other.
    const place = (x: number, y: number): Point => ({ x, y: y * Math.SQRT1_2, z: y * Math.SQRT1_2 });
    const chain = [[1.2, 1.7], [2.45, 1.25], [3, 0], [2.45, -1.25], [1.2, -1.7]]
      .map(([x, y], i) => point(b, i % 4 ? "C" : "N", place(x, y), i === 4 ? -1 : 0));
    chain.slice(1).forEach((atom, i) => b.bond(chain[i], atom, i % 2 ? 1 : 2));
    [[3.2, 2], [4.09, 0], [3.2, -2]].forEach(([x, y], i) => b.bond(chain[i + 1], point(b, "H", place(x, y))));
    nitrogens = [chain[0], chain[4]];
    nitrogens.forEach((n, i) => {
      b.bond(zinc, n);
      methyl(n, place(1.2, i ? -1.7 : 1.7), place(0.9, i ? -3.1 : 3.1));
    });
    chlorides(2);
  } else {
    const n = point(b, "N", at, kind === "pi" ? 0 : -1);
    nitrogens = [n];
    b.bond(zinc, n);
    chlorides(1);
    if (kind === "dimethylamide" || kind === "anilide") {
      const away = (sign: number) => unit(add(u, scale(side, sign)));
      methyl(n, at, plus(at, away(-1), 1.45));
      if (kind === "dimethylamide") methyl(n, at, plus(at, away(1), 1.45));
      else {
        // A phenyl on the N, in the plane of the N's three bonds so that the ring conjugates with its lone pair.
        const t = away(1);
        const across = unit(cross(cross(u, side), t));
        const center = plus(at, t, 1.4 + 1.39);
        const ring = Array.from({ length: 6 }, (_, i) => plus(center, add(scale(t, -Math.cos(i * Math.PI / 3)), scale(across, Math.sin(i * Math.PI / 3))), 1.39));
        const atoms = ring.map(p => point(b, "C", p));
        b.bond(n, atoms[0]);
        atoms.forEach((a, i) => b.bond(a, atoms[(i + 1) % 6], i % 2 ? 1 : 2));
        atoms.slice(1).forEach((a, i) => b.bond(a, point(b, "H", plus(center, minus(ring[i + 1], center), 2.47 / 1.39))));
      }
    } else {
      const radius = kind === "pyrrolidinide" ? 1.28 : 1.19;
      const center = plus(at, u, radius);
      const ring = [n];
      const places = [at];
      for (let i = 1; i < 5; i++) {
        const t = i * 2 * Math.PI / 5;
        const p = plus(center, add(scale(u, -Math.cos(t)), scale(side, Math.sin(t))), radius);
        places.push(p);
        ring.push(point(b, (kind !== "pyrrolidinide" && i === 2) ? "N" : "C", p, kind === "pi" && i === 2 ? -1 : 0));
      }
      ring.forEach((a, i) => b.bond(a, ring[(i + 1) % 5], kind === "pi" ? (i === 0 || i === 3 ? 2 : 1) : kind === "single" ? (i === 1 || i === 3 ? 2 : 1) : 1));
      for (let i = 1; i < 5; i++) {
        if (kind !== "pyrrolidinide" && i === 2) continue;
        b.bond(ring[i], point(b, "H", plus(center, minus(places[i], center), (radius + 1.08) / radius)));
        if (kind === "pyrrolidinide") b.bond(ring[i], point(b, "H", plus(places[i], cross(u, side), 1.08)));
      }
    }
  }
  const s = await opened(b.input());
  settle(s);
  const c = s.committed();
  return nitrogens.map(n => distance(c[id(zinc)], c[id(n)]));
}

describe("free complexes", () => {
  it("uses the pi nitrogen row for both imidazolate Kekule forms", async () => {
    const lengths = (await Promise.all([nitrogenComplex("pi"), nitrogenComplex("single")])).flat();
    for (const length of lengths) expect(Math.abs(length - table.piN[0])).toBeLessThan(0.03);
    expect(Math.abs(lengths[0] - lengths[1])).toBeLessThan(0.01);
  });

  it("uses the pi nitrogen row for an N-methylanilide, whose N has a phenyl and is in no ring", async () => {
    const [length] = await nitrogenComplex("anilide");
    expect(Math.abs(length - table.piN[0])).toBeLessThan(0.03);
  });

  it("uses the pi nitrogen row for both N of a beta-diketiminate", async () => {
    const lengths = await nitrogenComplex("diketiminate");
    for (const length of lengths) expect(Math.abs(length - table.piN[0])).toBeLessThan(0.03);
    expect(Math.abs(lengths[0] - lengths[1])).toBeLessThan(0.02);
  });

  const cases: Ligand[][] = [
    Array(4).fill("OH2"), Array(5).fill("OH2"), Array(6).fill("OH2"),
    Array(4).fill("NH3"), Array(5).fill("NH3"), Array(6).fill("NH3"),
    Array(4).fill("HN=CH2"), Array(5).fill("HN=CH2"), Array(6).fill("HN=CH2"),
    Array(4).fill("NCH"), Array(5).fill("NCH"), Array(4).fill("NCS"),
    Array(4).fill("Cl"), ["Cl", "OH2", "OH2", "OH2", "OH2"], Array(5).fill("Cl"),
    Array(4).fill("SH"), Array(4).fill("I"), ["pyridine", "NH3", "NH3", "NH3"]
  ];
  it.each(cases.map(c => [c.join(" "), c] as const))("settles the zinc bonds of %s at the table's lengths", async (_, ligands) => {
    const { input, zinc, bound } = complex(ligands);
    const s = await opened(input);
    settle(s);
    const c = s.committed();
    bound.forEach((atom, i) => {
      expect(Math.abs(distance(c[zinc], c[atom]) - table[kindOf[ligands[i]]!][ligands.length - 4]!), ligands[i]).toBeLessThan(0.03);
    });
  });

  // Two zincs sharing a hydroxide, each with three to five waters: the bridging O at four to six ligands.
  it.each([[5, 5], [6, 6], [4, 5]] as const)("settles a bridging O on %i- and %i-coordinate zincs", async (...counts) => {
    const b = seedBuilder();
    const o = b.atom("O", 0, 0, 0, -1);
    b.bond(o, b.atom("H", 0, 0.97, 0));
    const zincs = [-1, 1].map((sign, index) => {
      const count = counts[index];
      const center = { x: sign * 1.8, y: -1.1, z: 0 };
      const zinc = point(b, "Zn", center, 2);
      b.bond(zinc, o);
      const toO = unit(minus({ x: 0, y: 0, z: 0 }, center));
      // The O on an arm of an octahedron, or on the equator of a trigonal bipyramid.
      const [p, q] = sides(toO);
      const own: Triple[] = count === 6 ? [scale(toO, -1), p, scale(p, -1), q, scale(q, -1)]
        : count === 4 ? fan(scale(toO, -1))
        : [p, scale(p, -1), add(scale(toO, -0.5), scale(q, Math.sqrt(3) / 2)), add(scale(toO, -0.5), scale(q, -Math.sqrt(3) / 2))];
      own.forEach((arm, i) => ligand(b, zinc, center, arm, "OH2", 0.5 * i));
      return zinc;
    });
    const s = await opened(b.input());
    settle(s);
    const c = s.committed();
    zincs.forEach((zinc, i) => expect(Math.abs(distance(c[id(zinc)], c[id(o)]) - table.bridgingO[counts[i] - 4])).toBeLessThan(0.01));
  });
  it("keeps zinc bonds after releasing a pull from a short seed", async () => {
    const b = seedBuilder();
    const origin = { x: 0, y: 0, z: 0 };
    const zinc = b.atom("Zn", 0, 0, 0, 2);
    const bound = tetrahedron.map((direction, i) => ligand(b, zinc, origin, direction, "NH3", 0.4 * i, 1.5));
    const s = await opened(b.input());
    settle(s);
    const before = s.committed();
    s.drag(id(zinc), before[id(zinc)], [1, 0, 0], 0.3);
    const after = s.committed();
    for (const atom of bound) expect(Math.abs(distance(after[id(zinc)], after[id(atom)]) - table.otherN[0])).toBeLessThan(0.05);
  });

});

describe("the two-zinc core", () => {
  async function settledCore() {
    const shape = core();
    const s = await opened(shape.input);
    settle(s);
    return { shape, s, c: s.committed() };
  }

  it("settles every zinc bond at the table's length and keeps both zincs four-coordinate", async () => {
    const { shape, c } = await settledCore();
    shape.zincs.forEach((zinc, k) => {
      const ligands = shape.ligands[k];
      const { lengths, angles } = zincShape(c, zinc, ligands);
      lengths.forEach((length, i) => expect(Math.abs(length - table[shape.kinds[k][i]][0]), ligands[i]).toBeLessThan(0.03));
      for (const value of angles) {
        expect(value).toBeGreaterThan(85);
        expect(value).toBeLessThan(135);
      }
      const near = Object.keys(c).filter(atom => atom !== zinc && !ligands.includes(atom) && distance(c[atom], c[zinc]) < 2.5);
      expect(near).toEqual([]);
    });
  });

  // A pull frame under 16 ms is measured by hand, not asserted here.
  it.each([
    ["a pyridine carbon", "pyridineCarbon", [0, 0, 1]],
    ["an ammonia nitrogen", "ammonia", [0, 0, -1]],
    ["the far carbon of the phenyl ring", "farCarbon", [1, 0, 0]],
    ["a zinc", "zinc", [0, -1, 1]]
  ] as const)("keeps both zincs' shape after a 3 A pull on %s", async (_, which, direction) => {
    const { shape, s, c } = await settledCore();
    const atom = which === "zinc" ? shape.zincs[0] : shape[which];
    const before = shape.zincs.map((zinc, k) => zincShape(c, zinc, shape.ligands[k]));
    const { pulls, status } = s.drag(atom, c[atom], direction as Triple, 3);
    // Accepted, not put back.
    expect(status).toBe("running");
    expect(Math.max(...pulls.map(p => distance(c[atom], p.coords[atom])))).toBeGreaterThan(1);
    settle(s);
    const after = s.committed();
    shape.zincs.forEach((zinc, k) => {
      const now = zincShape(after, zinc, shape.ligands[k]);
      now.lengths.forEach((length, i) => expect(Math.abs(length - before[k].lengths[i])).toBeLessThan(0.05));
      now.angles.forEach((value, i) => expect(Math.abs(value - before[k].angles[i])).toBeLessThan(10));
      expect(now.hands).toEqual(before[k].hands);
    });
  });

  it("reopens on its committed coordinates with the same shape", async () => {
    const { shape, c } = await settledCore();
    const s = await opened({ ...shape.input, coords3dByAtomId: c });
    settle(s);
    const again = s.committed();
    expect(Math.max(...Object.keys(c).map(atom => distance(c[atom], again[atom])))).toBeLessThan(0.01);
  });
});

describe("atoms without a term", () => {
  it("leaves six chlorides at UFF's length", async () => {
    const shape = complex(Array(6).fill("Cl"));
    const s = await opened(shape.input);
    settle(s);
    // From UFF alone, without the zinc terms.
    expect(Math.abs(distance(s.committed()[shape.zinc], s.committed()[shape.bound[0]]) - 2.2002)).toBeLessThan(0.001);
  });

  it("adds the expected zinc bond stiffness to the created energy", async () => {
    const baseline = [7.939600564, 13.93981546, 23.95541031]; // UFF alone, without the zinc terms
    const differences: number[] = [];
    for (const [index, length] of [2.25, 2.30, 2.35].entries()) {
      const b = seedBuilder();
      const origin = { x: 0, y: 0, z: 0 };
      const zinc = b.atom("Zn", 0, 0, 0, 2);
      tetrahedron.forEach((d, i) => ligand(b, zinc, origin, d, "Cl", 0, i ? 2.25 : length));
      differences.push((await opened(b.input())).created.at(-1)!.energy - baseline[index]);
    }
    const secondDifference = differences[2] - 2 * differences[1] + differences[0];
    expect(Math.abs(secondDifference / (2 * 1500 * 0.05 ** 2) - 1)).toBeLessThan(0.01);
  });
  // Settled Zn-C and Zn-Br lengths in A from UFF alone, without the zinc terms,
  // which leaves the Zn-N bonds of the mixed complex at 1.882 A.
  it.each([
    [["Me", "Me"], 1.9493],
    [["Br", "Br", "Br", "Br"], 2.3589],
    [["Br", "NH3", "NH3", "NH3"], 2.3578]
  ] as [Ligand[], number][])("leaves the first bond of %j as UFF has it", async (ligands, length) => {
    const { input, zinc, bound } = complex(ligands);
    const s = await opened(input);
    settle(s);
    expect(Math.abs(distance(s.committed()[zinc], s.committed()[bound[0]]) - length)).toBeLessThan(0.001);
  });

  // Settled Zn-N lengths in A from UFF alone: nothing is measured for an amide N without a pi bond nearby.
  it.each([["dimethylamide", 1.8886], ["pyrrolidinide", 1.8949]] as const)("leaves the Zn-N bond of %s as UFF has it", async (kind, length) => {
    const [measured] = await nitrogenComplex(kind);
    // Native and WebAssembly builds differ in the last digits.
    expect(Math.abs(measured - length)).toBeLessThan(0.005);
  });

  it("gives today's numbers for a salt without a metal", async () => {
    const b = seedBuilder();
    // Acetate and methylammonium.
    const c1 = b.atom("C", 0, 0, 0.1), c2 = b.atom("C", 1.5, 0, 0);
    b.bond(c1, c2);
    for (const [x, y, z] of [[-0.4, 1.0, 0.2], [-0.4, -0.5, 0.9], [-0.35, -0.5, -0.85]]) b.bond(c1, b.atom("H", x, y, z));
    b.bond(c2, b.atom("O", 2.1, 1.1, 0.1), 2);
    b.bond(c2, b.atom("O", 2.15, -1.05, -0.1, -1));
    const n = b.atom("N", 5, 0, 0.2, 1), c3 = b.atom("C", 6.45, 0.1, 0);
    b.bond(n, c3);
    for (const [x, y, z] of [[4.6, 0.95, 0], [4.65, -0.5, 0.8], [4.7, -0.45, -0.85]]) b.bond(n, b.atom("H", x, y, z));
    for (const [x, y, z] of [[6.8, 1.1, 0.3], [6.85, -0.6, 0.75], [6.8, -0.2, -1.0]]) b.bond(c3, b.atom("H", x, y, z));
    const s = await opened(b.input());
    // From UFF alone, without the zinc terms.
    const frame = (rows: Triple[]) => Object.fromEntries(rows.map(([x, y, z], i) => [id(i + 1), { x, y, z }]));
    expect(s.created.at(-1)!.energy).toBe(434.5624228);
    const first = s.optimize(1);
    expect(first.result.energy).toBe(152.4901478);
    expect(first.coords).toEqual(frame([
      [0.0161, -0.0007, 0.0663], [1.4695, 0.1013, 0.0157], [-0.4026, 1.0099, 0.1986], [-0.4075, -0.517, 0.9239], [-0.3508, -0.4958, -0.8439],
      [2.0848, 1.0691, 0.0962], [2.1887, -1.117, -0.1069], [5.0292, 0.0428, 0.0276], [6.4392, 0.0939, 0.019], [4.599, 0.948, 0.0089],
      [4.6108, -0.5606, 0.8783], [4.7149, -0.4256, -0.7791], [6.8019, 1.1033, 0.2992], [6.8565, -0.6017, 0.75], [6.8003, -0.2002, -1.0039]
    ]));
    const second = s.optimize(5);
    expect(second.result.energy).toBe(167.0207173);
    expect(second.coords).toEqual(frame([
      [0.0026, -0.0002, 0.0668], [1.4919, 0.1207, 0.0215], [-0.4055, 1.02, 0.194], [-0.4036, -0.5247, 0.9306], [-0.355, -0.4955, -0.8496],
      [2.0736, 1.0554, 0.0951], [2.191, -1.126, -0.1084], [5.0214, 0.0373, 0.0503], [6.4441, 0.0918, 0.0191], [4.594, 0.9622, 0.0154],
      [4.6236, -0.5479, 0.8666], [4.7015, -0.4442, -0.803], [6.8033, 1.1073, 0.2982], [6.8623, -0.6087, 0.7553], [6.8048, -0.1975, -1.0018]
    ]));
  });
});

// Real UFF. Even an unstable plane can stay flat by symmetry, so start on both sides of it.
import { afterEach, describe, expect, it } from "vitest";
import {
  disposeSessions, distance, opened, ringPlane, seedBuilder, turn, type Coords, type Input, type Triple
} from "./keepSeedTesting";

afterEach(disposeSessions);

type Shape = { input: Input; ring: string[]; outside: string[] };
const ids = (n: number) => Array.from({ length: n }, (_, i) => "a" + (i + 1));
const tilt = (degrees: number, opposite: boolean, i: number) => opposite && i % 2 ? -degrees : degrees;

type Drawing = "zwitterion" | "ring C+" | "two O-" | "dihydroxy";
function squaraine(drawing: Drawing, degrees: number, opposite: boolean): Shape {
  const { atom, bond, tiltBranch, input } = seedBuilder();
  const quinone = drawing === "zwitterion";
  const carbonyl = quinone || drawing === "ring C+";
  const r = 1.03;
  const right = atom("C", r, 0);
  const top = atom("C", 0, r);
  const left = atom("C", -r, 0, 0, drawing === "ring C+" ? 1 : 0);
  const bottom = atom("C", 0, -r);
  bond(right, top, 2);
  bond(top, left);
  bond(left, bottom, carbonyl ? 1 : 2);
  bond(bottom, right);
  const o1 = atom("O", 0, r + 1.23, 0, drawing === "dihydroxy" ? 0 : -1);
  bond(top, o1);
  if (drawing === "dihydroxy") bond(o1, atom("H", 0.9, r + 1.6));
  tiltBranch(o1, top, [1, 0, 0], degrees);
  const o2 = atom("O", 0, -r - 1.23, 0, drawing === "two O-" ? -1 : 0);
  bond(bottom, o2, carbonyl ? 2 : 1);
  if (drawing === "dihydroxy") bond(o2, atom("H", -0.9, -r - 1.6));
  tiltBranch(o2, bottom, [-1, 0, 0], tilt(degrees, opposite, 1));

  // The two dimethylaminophenyl arms. One carries the positive charge in the zwitterion.
  function arm(center: number, sign: number, positive: boolean) {
    const cx = sign * (r + 1.45 + 1.4);
    const place = (element: string, i: number, radius: number) => {
      const t = Math.PI - i * Math.PI / 3;
      return atom(element, cx + sign * radius * Math.cos(t), radius * Math.sin(t));
    };
    const orders = positive ? [1, 2, 1, 1, 2, 1] : [2, 1, 2, 1, 2, 1];
    const phenyl = orders.map((_, i) => place("C", i, 1.4));
    orders.forEach((order, i) => bond(phenyl[i], phenyl[(i + 1) % 6], order));
    for (const i of [1, 2, 4, 5]) bond(phenyl[i], place("H", i, 2.48));
    const n = atom("N", cx + sign * 2.8, 0, 0, positive ? 1 : 0);
    bond(phenyl[3], n, positive ? 2 : 1);
    for (const side of [1, -1]) {
      const methyl = atom("C", cx + sign * 3.53, side * 1.26);
      bond(n, methyl);
      bond(methyl, atom("H", cx + sign * 4.6, side * 1.1));
      for (const z of [0.88, -0.88]) bond(methyl, atom("H", cx + sign * 3.2, side * 1.8, z));
    }
    bond(center, phenyl[0], positive ? 2 : 1);
    tiltBranch(phenyl[0], center, [0, -sign, 0], tilt(degrees, opposite, sign === 1 ? 2 : 3));
    return "a" + phenyl[0];
  }
  const outside = ["a" + o1, "a" + o2, arm(right, 1, false), arm(left, -1, quinone)];
  return { input: input(), ring: ids(4), outside };
}

type Branch = "H" | "H2" | "O-" | "=O" | "=CH2" | "Me" | "MeH";
function ringSeed(orders: number[], branches: Branch[], degrees = 17, opposite = false, nitrogen = false): Shape {
  const { atom, bond, tiltBranch, input } = seedBuilder();
  const n = orders.length;
  const radius = 1.42 / (2 * Math.sin(Math.PI / n));
  const outside: string[] = [];
  const corners = orders.map((_, i) => {
    const t = 2 * Math.PI * i / n;
    const z = branches.includes("MeH") || branches.every(b => b === "H2")
      ? (i % 2 ? -1 : 1) * 0.75 * Math.sin(degrees * Math.PI / 180) : 0;
    const x = Math.cos(t), y = Math.sin(t);
    const center = atom(nitrogen && i === 1 ? "N" : "C", radius * x, radius * y, z, n === 7 && i === 0 ? 1 : 0);
    return { center, x, y, z };
  });
  orders.forEach((order, i) => bond(i + 1, (i + 1) % n + 1, order));
  branches.forEach((branch, i) => {
    const { center, x, y, z } = corners[i];
    const place = (element: string, d: number, h = 0, side = 0, charge = 0) =>
      atom(element, (radius + d) * x + side * y, (radius + d) * y - side * x, z + h, charge);
    if (branch === "H2") {
      for (const h of [0.9, -0.9]) bond(center, place("H", 0.6, h));
      return;
    }
    if (branch === "MeH") {
      const me = place("C", 0.85, 1.24);
      bond(center, me);
      bond(center, place("H", 0.6, -0.9));
      for (let k = 0; k < 3; k += 1) {
        const t = 2 * Math.PI * k / 3;
        bond(me, place("H", 1.06 - 0.85 * Math.sin(t), 1.55 + 0.58 * Math.sin(t), 1.02 * Math.cos(t)));
      }
      return;
    }
    const first = branch === "H" ? place("H", 1.08)
      : branch === "=O" ? place("O", 1.25)
      : branch === "O-" ? place("O", 1.45, 0, 0, -1)
      : place("C", branch === "Me" ? 1.45 : 1.33);
    bond(center, first, branch.startsWith("=") ? 2 : 1);
    if (branch === "=CH2") {
      for (const side of [-0.935, 0.935]) bond(first, place("H", 1.87, 0, side));
    }
    if (branch === "Me") {
      for (let k = 0; k < 3; k += 1) {
        const t = 2 * Math.PI * k / 3 + 0.3;
        bond(first, place("H", 1.821, -1.025 * Math.sin(t), 1.025 * Math.cos(t)));
      }
    }
    tiltBranch(first, center, [y, -x, 0], tilt(degrees, opposite, i));
    outside.push("a" + first);
  });
  return { input: input(), ring: ids(n), outside };
}

const square = [1, 1, 1, 1];
const drawings: Drawing[] = ["zwitterion", "ring C+", "two O-", "dihydroxy"];
type RingCase = [string, (degrees: number, opposite: boolean) => Shape];
const cases: RingCase[] = [
  ...drawings.map((name): RingCase => ["squaraine " + name, (d, o) => squaraine(name, d, o)]),
  ["squarate", (d, o) => ringSeed([2, 1, 1, 1], ["O-", "O-", "=O", "=O"], d, o)],
  ["tropylium", (d, o) => ringSeed([1, 2, 1, 2, 1, 2, 1], Array(7).fill("H"), d, o)]
];

function departure(coords: Coords, shape: Shape) {
  const { height, pucker } = ringPlane(coords, shape.ring);
  return Math.max(pucker, ...shape.outside.map(height));
}

function settle(s: Awaited<ReturnType<typeof opened>>) {
  const last = s.settle().at(-1)!;
  // Only convergence or a plateau where energy stops falling counts as settled.
  expect.soft(["converged", "no-progress"]).toContain(last.stopReason);
  return last;
}

for (const [name, make] of cases) {
  describe(name, () => {
    it("settles flat from small and large bends on either side", { timeout: 15000 }, async () => {
      for (const degrees of [1, 17]) {
        for (const opposite of [false, true]) {
          const shape = make(degrees, opposite);
          const s = await opened(shape.input);
          expect(departure(s.seed, shape)).toBeGreaterThan(0.01);
          settle(s);
          expect.soft(departure(s.committed(), shape), degrees + (opposite ? " opposite" : " same")).toBeLessThan(0.05);
          disposeSessions();
        }
      }
    });

    it.each(["outside", "ring"] as const)("returns to the plane on release of a hard %s pull", async which => {
      const shape = make(17, true);
      const s = await opened(shape.input);
      settle(s);
      const c = s.committed();
      const id = shape[which][0];
      const { pulls, coords, status } = s.drag(id, c[id], ringPlane(c, shape.ring).normal, 3.5);
      expect(departure(pulls.at(-1)!.coords, shape)).toBeGreaterThan(0.1);
      // endDrag says "settle" even when it puts the old shape back. That gives status "guarded".
      expect(status).toBe("running");
      expect(Math.max(...pulls.map(p => distance(c[id], p.coords[id])))).toBeGreaterThan(0.5);
      expect(departure(coords, shape)).toBeLessThan(0.05);
    });
  });
}

it("relaxes an ordinary squarate session without keepSeed", async () => {
  const shape = ringSeed([2, 1, 1, 1], ["O-", "O-", "=O", "=O"]);
  delete shape.input.keepSeed;
  const s = await opened(shape.input);
  expect(s.created.some(message => message.reason === "initial-relax")).toBe(true);
  settle(s);
  expect(departure(s.committed(), shape)).toBeLessThan(0.05);
});

it.each([
  ["methylenecyclopropane", ringSeed([1, 1, 1], ["=CH2", "H2", "H2"])],
  ["1,2-dimethylcyclobutene", ringSeed([2, 1, 1, 1], ["Me", "Me", "H2", "H2"])],
  ["tetramethylcyclobutadiene", ringSeed([2, 1, 2, 1], ["Me", "Me", "Me", "Me"])]
] as const)("keeps the outside carbons of %s in plane", async (_, shape) => {
  const s = await opened(shape.input);
  settle(s);
  expect(departure(s.committed(), shape)).toBeLessThan(0.05);
});

it("flattens a three-coordinate cation even outside a ring", async () => {
  const { atom, bond, input } = seedBuilder();
  const center = atom("C", 0, 0, 0.44, 1);
  for (let i = 0; i < 3; i += 1) {
    const angle = 2 * Math.PI * i / 3;
    const x = Math.cos(angle), y = Math.sin(angle);
    const methyl = atom("C", 1.47 * x, 1.47 * y);
    bond(center, methyl);
    for (let k = 0; k < 3; k += 1) {
      const t = 2 * Math.PI * k / 3 + 0.3;
      const side = 1.025 * Math.cos(t);
      bond(methyl, atom("H", 1.84 * x + side * y, 1.84 * y - side * x, 1.025 * Math.sin(t)));
    }
  }
  const s = await opened(input());
  settle(s);
  expect(ringPlane(s.committed(), ["a2", "a6", "a10"]).height("a1")).toBeLessThan(0.05);
});

const points = (rows: Triple[]) => rows.map(([x, y, z]) => ({ x, y, z }));

// Settled coordinates from the unmodified module (SHA-256 ab6b76ef...), 17 degrees, same side.
// Compare every distance so a rigid turn or translation cannot affect the result.
const controls: [string, Shape, Triple[]][] = [
  ["benzene", ringSeed([2, 1, 2, 1, 2, 1], Array(6).fill("H")), [
    [1.3901, 0, 0.1579], [0.695, 1.2039, 0.1579], [-0.695, 1.2039, 0.1579], [-1.3901, 0, 0.1579],
    [-0.695, -1.2039, 0.1579], [0.695, -1.2039, 0.1579], [2.472, 0, 0.1579], [1.236, 2.1408, 0.1579],
    [-1.236, 2.1408, 0.1579], [-2.472, 0, 0.1579], [-1.236, -2.1408, 0.1579], [1.236, -2.1408, 0.1579]
  ]],
  ["cyclopentadienone", ringSeed([1, 2, 1, 2, 1], ["=O", "H", "H", "H", "H"]), [
    [1.1512, 0, 0.1714], [0.3463, 1.1159, 0.1653], [-0.9092, 0.6922, 0.156], [-0.9092, -0.6922, 0.156],
    [0.3463, -1.1159, 0.1653], [2.3684, 0, 0.1805], [0.6702, 2.1482, 0.1677], [-1.7858, 1.3259, 0.1494],
    [-1.7858, -1.3259, 0.1494], [0.6702, -2.1482, 0.1677]
  ]],
  ["croconate", ringSeed([2, 1, 1, 1, 1], ["O-", "O-", "=O", "=O", "=O"]), [
    [1.1801, 0.0038, 0.2075], [0.3682, 1.1211, 0.2075], [-0.9443, 0.6931, 0.1889], [-0.9455, -0.687, 0.1774],
    [0.3674, -1.1123, 0.1889], [2.547, 0.0045, 0.2232], [0.7914, 2.4209, 0.2232], [-1.9283, 1.4102, 0.1836],
    [-1.9306, -1.4027, 0.1602], [0.7453, -2.2698, 0.1836]
  ]],
  ["cyclobutadiene", ringSeed([2, 1, 2, 1], Array(4).fill("H")), [
    [0.9558, 0.0198, 0.1579], [0.0198, 0.9558, 0.1579], [-0.9558, -0.0198, 0.1579], [-0.0198, -0.9558, 0.1579],
    [2.0374, 0.0331, 0.1579], [0.0331, 2.0374, 0.1579], [-2.0374, -0.0331, 0.1579], [-0.0331, -2.0374, 0.1579]
  ]],
  ["cyclobutene", ringSeed([2, 1, 1, 1], ["H", "H", "H2", "H2"]), [
    [0.9245, 0.0485, 0.1247], [0.0485, 0.9245, 0.1247], [-1.1223, 0.0406, 0.0199], [0.0406, -1.1223, 0.0199],
    [2.0002, 0.1456, 0.1846], [0.1456, 2.0002, 0.1846], [-1.7487, 0.0483, 0.9368], [-1.6524, 0.1445, -0.9503],
    [0.0483, -1.7487, 0.9368], [0.1445, -1.6524, -0.9503]
  ]],
  ["cyclobutanone", ringSeed(square, ["=O", "H2", "H2", "H2"]), [
    [0.9357, 0, 0.0808], [0.0149, 1.1319, 0.0382], [-1.036, 0, -0.0105], [0.0149, -1.1319, 0.0382],
    [2.1518, 0, 0.1372], [0.0095, 1.711, 0.9853], [0.0971, 1.711, -0.9054], [-1.6944, 0, 0.8847],
    [-1.6088, 0, -0.9628], [0.0095, -1.711, 0.9853], [0.0971, -1.711, -0.9054]
  ]],
  ["beta-lactam", ringSeed(square, ["=O", "H", "H2", "H2"], 17, false, true), [
    [0.9327, 0.0266, 0.1349], [0.0311, 0.9306, 0.1307], [-1.1018, 0.0597, 0.02], [0.0463, -1.1471, 0.0225],
    [2.1398, 0.1632, 0.2114], [0.109, 1.9698, 0.1898], [-1.7316, 0.0835, 0.9344], [-1.6234, 0.1825, -0.9527],
    [0.0404, -1.7697, 0.9415], [0.1489, -1.6703, -0.9511]
  ]],
  ["cyclobutane", ringSeed(square, Array(4).fill("H2")), [
    [1.0733, 0, 0], [0, 1.0733, 0], [-1.0733, 0, 0], [0, -1.0733, 0],
    [1.6772, 0, 0.9322], [1.6772, 0, -0.9322], [0, 1.6772, 0.9322], [0, 1.6772, -0.9322],
    [-1.6772, 0, 0.9322], [-1.6772, 0, -0.9322], [0, -1.6772, 0.9322], [0, -1.6772, -0.9322]
  ]]
];

it.each(controls)("preserves all pair distances in %s", async (_, { input }, reference) => {
  const s = await opened(input);
  settle(s);
  const coords = s.committed();
  const actual = input.atomIdByMolfileIndex.map(id => coords[id]);
  const expected = points(reference);
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < actual.length; i += 1) {
    for (let j = 0; j < i; j += 1) {
      expect(Math.abs(distance(actual[i], actual[j]) - distance(expected[i], expected[j]))).toBeLessThan(0.02);
    }
  }
});

it("allows cyclobutane to pucker during a pull and recover on release", async () => {
  const { input, ring } = ringSeed(square, Array(4).fill("H2"));
  const s = await opened(input);
  expect(ringPlane(s.seed, ring).pucker).toBeGreaterThan(0.2);
  settle(s);
  const c = s.committed();
  const { pulls, coords, status } = s.drag("a2", c.a2, [0, 0, 1], 3.5);
  expect(status).toBe("running");
  // The same module gives a planar minimum and a pucker of 0.350 A under load.
  expect(Math.abs(ringPlane(pulls.at(-1)!.coords, ring).pucker - 0.350)).toBeLessThan(0.02);
  expect(ringPlane(coords, ring).pucker).toBeLessThan(0.02);
});

it("keeps the carbonyl carbon of N-methyl beta-lactam in its ligands' plane", async () => {
  for (const degrees of [1, 17]) {
    for (const opposite of [false, true]) {
      const { input, outside } = ringSeed(square, ["=O", "Me", "H2", "H2"], degrees, opposite, true);
      const s = await opened(input);
      settle(s);
      const plane = ringPlane(s.committed(), ["a2", "a4", outside[0]]);
      expect.soft(plane.height("a1"), degrees + (opposite ? " opposite" : " same")).toBeLessThan(0.05);
      disposeSessions();
    }
  }
});

it("keeps N-methylazetidine pyramidal at rest and after release", async () => {
  const { input, ring, outside } = ringSeed(square, ["H2", "Me", "H2", "H2"], 17, false, true);
  const height = (coords: Coords) => ringPlane(coords, ["a1", "a3", outside[0]]).height("a2");
  const s = await opened(input);
  settle(s);
  const c = s.committed();
  // Neutral amine with no double bonds. Heights in A from the unmodified module.
  expect(Math.abs(height(c) - 0.597)).toBeLessThan(0.02);
  expect(Math.abs(ringPlane(c, ring).pucker - 0.0015)).toBeLessThan(0.02);
  const { coords, status } = s.drag("a2", c.a2, [0, 0, 1], 3.5);
  expect(status).toBe("running");
  expect(height(coords)).toBeGreaterThan(0.15);
});

it("allows all three phenyl rings of trityl cation to twist", async () => {
  const { atom, bond, input } = seedBuilder();
  const center = atom("C", 0, 0, 1.5 * Math.sin(Math.PI / 180), 1);
  const rings: string[][] = [];
  const twist = 32 * Math.PI / 180;
  for (let k = 0; k < 3; k += 1) {
    const x = Math.cos(2 * Math.PI * k / 3), y = Math.sin(2 * Math.PI * k / 3);
    const place = (element: string, i: number, radius: number) => {
      const angle = Math.PI + i * Math.PI / 3;
      const along = 2.88 + radius * Math.cos(angle);
      const side = radius * Math.sin(angle);
      return atom(element, along * x + side * y * Math.cos(twist), along * y - side * x * Math.cos(twist), side * Math.sin(twist));
    };
    const ring = Array.from({ length: 6 }, (_, i) => place("C", i, 1.4));
    ring.forEach((a, i) => bond(a, ring[(i + 1) % 6], i % 2 ? 1 : 2));
    bond(center, ring[0]);
    for (let i = 1; i < 6; i += 1) bond(ring[i], place("H", i, 2.48));
    rings.push(ring.map(a => "a" + a));
  }
  const s = await opened(input());
  settle(s);
  const c = s.committed();
  const { normal } = ringPlane(c, rings.map(r => r[0]));
  for (const ring of rings) {
    const plane = ringPlane(c, ring);
    const cosine = Math.abs(plane.normal.reduce((sum, value, i) => sum + value * normal[i], 0));
    // The phenyl planes are about 78 degrees from the plane of the three attachment atoms
    // in the unmodified module. The center itself is pyramidal there.
    expect(Math.acos(cosine) * 180 / Math.PI).toBeGreaterThan(45);
  }
});

it("keeps the hand of 2-methylcyclobutanone through a settle and pull", async () => {
  const s = await opened(ringSeed(square, ["=O", "MeH", "H2", "H2"]).input);
  const hand = (coords: Coords) => turn(coords, "a2", ["a1", "a3", "a6"]);
  const expected = hand(s.seed);
  expect(expected).not.toBe(0);
  settle(s);
  const c = s.committed();
  expect(hand(c)).toBe(expected);
  const { pulls, coords, status } = s.drag("a6", c.a6, [0, 0, -1], 3.5);
  expect(status).toBe("running");
  for (const frame of pulls) expect(hand(frame.coords)).toBe(expected);
  expect(hand(coords)).toBe(expected);
});

function bentZwitterion() {
  // Settled by ab6b76ef from 1 degree, same side. The O atoms are 0.710 and 0.251 A off plane.
  const bent = points([
    [0.9317, -0.0091, -0.6604], [-0.0472, 0.9689, -0.6349], [-1.0249, -0.0104, -0.6159], [-0.046, -0.9881, -0.6434],
    [-0.0308, 2.1343, 0.0805], [-0.0381, -2.1805, -0.397], [2.2993, -0.0081, -0.4027], [3.0004, 1.1902, -0.3049],
    [4.367, 1.1943, -0.0542], [5.0837, 0.0017, 0.1013], [4.3677, -1.1961, -0.012], [3.0011, -1.202, -0.2632],
    [2.4976, 2.14, -0.431], [4.8462, 2.1611, 0.011], [4.8473, -2.1596, 0.0888], [2.4997, -2.1566, -0.35],
    [6.4383, 0.0066, 0.3518], [7.1834, 1.2599, 0.4696], [8.2618, 1.0973, 0.6749], [6.7799, 1.8639, 1.3091],
    [7.1155, 1.8324, -0.4791], [7.1848, -1.2413, 0.5113], [8.2634, -1.0708, 0.709], [6.7831, -1.8165, 1.3717],
    [7.1159, -1.8461, -0.4171], [-2.3399, -0.0091, -0.3753], [-3.0446, 1.1893, -0.2726], [-4.3578, 1.1938, -0.0366],
    [-5.084, 0.0009, 0.1118], [-4.3612, -1.1974, -0.008], [-3.048, -1.2028, -0.2441], [-2.5421, 2.1408, -0.3903],
    [-4.8297, 2.1643, 0.0301], [-4.8361, -2.1645, 0.0834], [-2.5493, -2.159, -0.3333], [-6.3749, 0.0057, 0.3473],
    [-7.1308, 1.2544, 0.4713], [-8.2092, 1.0877, 0.6729], [-6.738, 1.8566, 1.3175], [-7.0693, 1.8338, -0.474],
    [-7.1346, -1.2374, 0.5012], [-8.2126, -1.0625, 0.6981], [-6.744, -1.82, 1.362], [-7.0745, -1.8398, -0.4296]
  ]);
  const { input } = squaraine("zwitterion", 1, false);
  const coords3dByAtomId = Object.fromEntries(input.atomIdByMolfileIndex.map((id, i) => [id, bent[i]]));
  return { ...input, coords3dByAtomId };
}

it("reports the bent zwitterion above the flat one even before the first step", async () => {
  const input = bentZwitterion();
  const high = await opened(input);
  const low = await opened(squaraine("zwitterion", 0, false).input);
  settle(low);
  const flat = await opened({ ...input, coords3dByAtomId: low.committed() });
  expect(high.created.at(-1)!.energy).toBeGreaterThan(flat.created.at(-1)!.energy);
});

it("reports the last optimizeStep energy when reopening the settled zwitterion", async () => {
  const input = bentZwitterion();
  const s = await opened(input);
  const bent = await opened(input);
  const step = bent.optimize(1).result;
  const coords = bent.committed();
  const shape = squaraine("zwitterion", 1, false);
  expect(departure(coords, shape)).toBeGreaterThan(0.1);
  const intermediate = await opened({ ...input, coords3dByAtomId: coords });
  // Scale four-decimal rounding error with force while staying well below the ~200 kJ/mol added terms.
  const limit = 3e-4 * step.maxForce!;
  expect(limit).toBeLessThan(50);
  expect(Math.abs(step.energy! - intermediate.created.at(-1)!.energy)).toBeLessThan(limit);

  const last = settle(s);
  const reopened = await opened({ ...input, coords3dByAtomId: s.committed() });
  const settledLimit = Math.max(0.01, 3e-4 * last.maxForce!);
  expect(settledLimit).toBeLessThan(50);
  expect(Math.abs(last.energy! - reopened.created.at(-1)!.energy)).toBeLessThan(settledLimit);
});

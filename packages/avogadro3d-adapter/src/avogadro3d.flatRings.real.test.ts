// Real UFF. Even an unstable plane can stay flat by symmetry, so start on both sides of it.
import { afterEach, describe, expect, it } from "vitest";
import {
  along, angle, disposeSessions, distance, frameOf, opened, ringPlane, seedBuilder, turn, turnedAbout, type Coords, type Input,
  type Message, type Point, type Triple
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

type Branch = "H" | "H2" | "O-" | "=O" | "=CH2" | "Me" | "MeH" | "Ac" | "C+H" | "MeH-trans";
function ringSeed(orders: number[], branches: Branch[], degrees = 17, opposite = false, hetero?: "N" | "B"): Shape {
  const { atom, bond, tiltBranch, input } = seedBuilder();
  const n = orders.length;
  const radius = 1.42 / (2 * Math.sin(Math.PI / n));
  const outside: string[] = [];
  const corners = orders.map((_, i) => {
    const t = 2 * Math.PI * i / n;
    const z = branches.includes("MeH") || branches.every(b => b === "H2")
      ? (i % 2 ? -1 : 1) * 0.75 * Math.sin(degrees * Math.PI / 180) : 0;
    const x = Math.cos(t), y = Math.sin(t);
    const element = hetero === "N" && i === 1 ? "N" : hetero === "B" && i === 0 ? "B" : "C";
    const center = atom(element, radius * x, radius * y, z, (n === 7 && i === 0) || branches[i] === "C+H" ? 1 : 0);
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
    if (branch === "MeH" || branch === "MeH-trans") {
      const sign = branch === "MeH" ? 1 : -1;
      const me = place("C", 0.85, sign * 1.24);
      bond(center, me);
      bond(center, place("H", 0.6, -sign * 0.9));
      for (let k = 0; k < 3; k += 1) {
        const t = 2 * Math.PI * k / 3;
        bond(me, place("H", 1.06 - 0.85 * Math.sin(t), sign * (1.55 + 0.58 * Math.sin(t)), 1.02 * Math.cos(t)));
      }
      return;
    }
    const first = branch === "H" || branch === "C+H" ? place("H", 1.08)
      : branch === "=O" ? place("O", 1.25)
      : branch === "O-" ? place("O", 1.45, 0, 0, -1)
      : place("C", branch === "Me" || branch === "Ac" ? 1.45 : 1.33);
    bond(center, first, branch.startsWith("=") ? 2 : 1);
    if (branch === "=CH2") {
      for (const side of [-0.935, 0.935]) bond(first, place("H", 1.87, 0, side));
    }
    if (branch === "Ac") {
      bond(first, place("O", 2.05, 0, 1.06), 2);
      const methyl = place("C", 2.21, 0, -1.3);
      bond(first, methyl);
      bond(methyl, place("H", 3.29, 0, -1.19));
      for (const h of [-0.89, 0.89]) bond(methyl, place("H", 1.93, h, -1.88));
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
const drawings: [Drawing, number][] = [
  ["zwitterion", 0.015], ["ring C+", 0.015], ["two O-", 0.012], ["dihydroxy", 0.03]
];
type RingCase = [string, (degrees: number, opposite: boolean) => Shape, number];
const cases: RingCase[] = [
  ...drawings.map(([name, limit]): RingCase => ["squaraine " + name, (d, o) => squaraine(name, d, o), limit]),
  ["squarate", (d, o) => ringSeed([2, 1, 1, 1], ["O-", "O-", "=O", "=O"], d, o), 0.001],
  ["tropylium", (d, o) => ringSeed([1, 2, 1, 2, 1, 2, 1], Array(7).fill("H"), d, o), 0.001]
];

function departure(coords: Coords, shape: Shape) {
  const { height, pucker } = ringPlane(coords, shape.ring);
  return Math.max(pucker, ...shape.outside.map(height));
}

function settle(s: Awaited<ReturnType<typeof opened>>, check?: (coords: Coords) => void) {
  const steps = s.settle(undefined, check);
  const last = steps.at(-1)!;
  expect.soft(Number.isFinite(last.energy)).toBe(true);
  // Only convergence or a plateau where energy stops falling counts as settled.
  expect.soft(["converged", "no-progress"]).toContain(last.stopReason);
  return { ...last, total: steps.reduce((sum, step) => sum + step.iterationsRun, 0) };
}

// The shape a release returns, which the app keeps only with status "running" and an energy.
function checkRelease(ended: Message[]) {
  const { status, energy } = ended.at(-1)!.forceField;
  expect(status).toBe("running");
  expect(Number.isFinite(energy)).toBe(true);
  const coords = frameOf(ended)!;
  for (const { x, y, z } of Object.values(coords)) expect([x, y, z].every(Number.isFinite)).toBe(true);
  return coords;
}

// s.drag, returning the release's messages.
function drag(s: Awaited<ReturnType<typeof opened>>, id: string, from: Point, direction: Triple, length: number) {
  s.send("beginDrag", { atomId: id });
  const pulls = Array.from({ length: 6 }, (_, i) => s.pull(id, along(from, direction, length * (i + 1) / 6)));
  return { pulls, ended: s.send("endDrag", { atomId: id }) };
}

function hardPull(s: Awaited<ReturnType<typeof opened>>, shape: Shape, id: string, releaseLimit: number, length = 3.5) {
  const c = s.committed();
  const { pulls, ended } = drag(s, id, c[id], ringPlane(c, shape.ring).normal, length);
  expect(departure(pulls.at(-1)!.coords, shape)).toBeGreaterThan(0.1);
  expect(Math.max(...pulls.map(p => distance(c[id], p.coords[id])))).toBeGreaterThan(0.5);
  // The app keeps the shape the settle after a release returns, after the ring area has settled on
  // for a bounded number of rounds. The limits bound the bend left in that shape, in Å. The tests
  // then optimize the whole molecule, which the app does not, to show that the ring stays flat.
  const coords = checkRelease(ended);
  expect(departure(coords, shape)).toBeLessThan(releaseLimit);
  settle(s);
  return s.committed();
}

for (const [name, make, releaseLimit] of cases) {
  describe(name, () => {
    it("settles flat from small and large bends on either side", { timeout: 15000 }, async () => {
      for (const degrees of [1, 17]) {
        for (const opposite of [false, true]) {
          const shape = make(degrees, opposite);
          const s = await opened(shape.input);
          expect(departure(s.seed, shape)).toBeGreaterThan(0.01);
          const last = settle(s);
          const c = s.committed();
          if (name.startsWith("squaraine")) {
            expect.soft(last.total).toBeLessThan(1500);
            shape.ring.forEach((id, i, ring) => {
              expect.soft(Math.abs(angle(c, ring[(i + 3) % 4], id, ring[(i + 1) % 4]) - 90)).toBeLessThan(2);
            });
          }
          expect.soft(departure(c, shape), degrees + (opposite ? " opposite" : " same")).toBeLessThan(0.05);
          disposeSessions();
        }
      }
    });

    it.each(["outside", "ring"] as const)("limits the bend at release and settles flat after a hard %s pull", async which => {
      const shape = make(17, true);
      const s = await opened(shape.input);
      settle(s);
      const c = hardPull(s, shape, shape[which][0], releaseLimit);
      expect(departure(c, shape)).toBeLessThan(0.05);
    });
  });
}

// One quiet round ends the release settle of these pulls with the ring area 0.2 to 0.5 Å from flat.
it.each([["outside", 3.5], ["ring", 1]] as const)("settles N-methyl beta-lactam flat at release after a hard %s pull", async (which, length) => {
  const shape = ringSeed(square, ["=O", "Me", "H2", "H2"], 17, true, "N");
  const s = await opened(shape.input);
  settle(s);
  expect(departure(hardPull(s, shape, shape[which][0], 0.05, length), shape)).toBeLessThan(0.05);
});

it("settles the ring of a squaraine at release without settling the pulled arm", async () => {
  const shape = squaraine("zwitterion", 17, true);
  const nitrogens = shape.input.molfile.split("\n").slice(4).flatMap((line, i) => line.slice(31, 34).trim() === "N" ? ["a" + (i + 1)] : []);
  const s = await opened(shape.input);
  settle(s);
  const c = s.committed();
  const id = shape.outside[2];
  // The nitrogen of the pulled arm, the one nearer its first carbon.
  const nitrogen = nitrogens.reduce((a, b) => distance(c[a], c[id]) < distance(c[b], c[id]) ? a : b);
  const nitrogenHeight = (coords: Coords) => ringPlane(coords, shape.ring).height(nitrogen);
  // A slow pull of an arm's first carbon 3.5 Å along the ring normal, then a rest.
  s.send("beginDrag", { atomId: id });
  let pulled: Coords = c;
  for (let i = 1; i <= 50; i += 1) pulled = s.pull(id, along(c[id], ringPlane(c, shape.ring).normal, Math.min(3.5, i * 0.1))).coords;
  const ended = s.send("endDrag", { atomId: id });
  const coords = checkRelease(ended);
  expect(departure(coords, shape)).toBeLessThan(0.05);
  // The release moves the nitrogen about 0.61 Å from where the last pull left it, on the module and
  // natively; extra rounds that may move every atom move it about 0.87 Å.
  expect(distance(pulled[nitrogen], coords[nitrogen])).toBeLessThan(0.7);
  // A complete settle brings the arm's nitrogen back to the ring plane; the release leaves it about 1.3 Å out.
  expect(nitrogenHeight(coords)).toBeGreaterThan(0.5);
  settle(s);
  expect(nitrogenHeight(s.committed())).toBeLessThan(0.05);
});

// Two 2,3,3-trifluorocyclopropen-1-yl rings on an axis drawn 60 degrees twisted, which the session holds.
// Settling the ring area on past the release's 8 rounds would turn the axis to its other hand.
it("keeps a pull that settling the ring area on would turn a held axis in", async () => {
  const { atom, bond, input } = seedBuilder();
  for (const [sign, degrees] of [[-1, 0], [1, 60]]) {
    const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
    const add = (element: string, x: number, y: number, z = 0) => atom(element, sign * (0.735 + x), y * cos - z * sin, y * sin + z * cos);
    const [first, double, saturated] = [add("C", 0, 0), add("C", 1.2, 0.69), add("C", 1.25, -0.72)];
    bond(first, double, 2);
    bond(double, saturated);
    bond(saturated, first);
    bond(double, add("F", 1.88, 1.86));
    for (const z of [1.09, -1.09]) bond(saturated, add("F", 1.68, -0.99, z));
  }
  bond(1, 7);
  const s = await opened(input());
  expect(s.created[0].result.unheldStereo).toEqual([]);
  const c = s.committed();
  const { pulls, ended } = drag(s, "a4", c.a4, [0, 0, 1], 1);
  // The 1 Å pull must really have moved a4 before the release.
  expect(distance(c.a4, pulls.at(-1)!.coords.a4)).toBeGreaterThan(0.8);
  checkRelease(ended);
});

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
  ["cyclopropane", ringSeed([1, 1, 1], Array(3).fill("H2")), [
    [0.8731, 0.0032, 0.1301], [-0.4338, 0.7513, -0.0409], [-0.4394, -0.7545, 0.1301],
    [1.3383, 0.1153, 1.1317], [1.4655, -0.1049, -0.8024], [-0.76, 1.3164, 0.857],
    [-0.6329, 1.0962, -1.077], [-0.769, -1.1014, 1.1317], [-0.6419, -1.3216, -0.8024]
  ]],
  ["N-methylaziridine", ringSeed([1, 1, 1], ["H2", "Me", "H2"], 17, false, "N"), [
    [0.785, 0.0988, 0.004], [-0.4013, 0.7719, -0.5384], [-0.5158, -0.6125, -0.064],
    [1.1057, 0.4154, 1.0198], [1.5082, -0.1786, -0.7906], [-0.9703, 1.7212, 0.4173],
    [-0.4783, 2.7068, 0.2827], [-2.0511, 1.8478, 0.1996], [-0.8653, 1.4258, 1.4843],
    [-1.0355, -0.7555, 0.9078], [-0.6067, -1.3351, -0.9013]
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

// The 120 degree wall distorts these rings. Compare angles with chemical references and
// lengths with native UFF to 0.02 A. Its long cyclobutene bond is about 0.07 A short.
it.each([
  ["cyclobutene", ringSeed([2, 1, 1, 1], ["H", "H", "H2", "H2"]), [1.339, 1.488, 1.496, 1.488], [94, 94]],
  ["cyclobutanone", ringSeed(square, ["=O", "H2", "H2", "H2"]), [1.486, 1.519, 1.519, 1.486], [93]],
  ["beta-lactam", ringSeed(square, ["=O", "H", "H2", "H2"], 17, false, "N"), [1.364, 1.451, 1.506, 1.488], [91.5, 95]]
] as const)("keeps the ring dimensions of %s", async (_, { input, ring }, lengths, angles) => {
  const s = await opened(input);
  settle(s);
  const c = s.committed();
  expect(lengthError(c, ring, lengths)).toBeLessThan(0.02);
  angles.forEach((target, i) => {
    expect(Math.abs(angle(c, ring[(i + 3) % 4], ring[i], ring[(i + 1) % 4]) - target)).toBeLessThan(5);
  });
});

function lengthError(c: Coords, ring: string[], lengths: readonly number[]) {
  return Math.max(...lengths.map((target, i) => Math.abs(distance(c[ring[i]], c[ring[(i + 1) % ring.length]]) - target)));
}

it("settles borirene with straight, planar outside bonds", async () => {
  for (const degrees of [-17, 17]) {
    const shape = ringSeed([1, 2, 1], ["H", "H", "H"], degrees, false, "B");
    const s = await opened(shape.input);
    settle(s);
    const c = s.committed();
    expect(departure(c, shape)).toBeLessThan(0.05);
    shape.outside.forEach((id, i) => {
      const angles = [1, 2].map(j => angle(c, id, shape.ring[i], shape.ring[(i + j) % 3]));
      expect(Math.abs(angles[0] - angles[1])).toBeLessThan(6);
      expect(Math.min(...angles)).toBeGreaterThan(140);
    });
  }
});

// Native UFF lengths differ from real molecules by up to about 0.12 A.
// Without the moved wall, cyclopropene's C=C settles at 0.7 A.
const triangles: [string, number[], Branch[], number[]][] = [
  ["cyclopropene", [2, 1, 1], ["H", "H", "H2"], [1.380, 1.448, 1.448]],
  ["1,2-dimethylcyclopropene", [2, 1, 1], ["Me", "Me", "H2"], [1.369, 1.455, 1.455]],
  ["methylenecyclopropane", [1, 1, 1], ["=CH2", "H2", "H2"], [1.515, 1.451, 1.515]],
  ["cyclopropanone", [1, 1, 1], ["=O", "H2", "H2"], [1.509, 1.464, 1.509]],
  ["cyclopropenone", [1, 2, 1], ["=O", "H", "H"], [1.359, 1.419, 1.359]],
  ["dimethylcyclopropenone", [1, 2, 1], ["=O", "Me", "Me"], [1.367, 1.402, 1.367]],
  ["cyclopropenyl cation", [1, 2, 1], ["C+H", "H", "H"], [1.344, 1.484, 1.344]]
];
// Every triangle is within 0.0002 Å of flat at release.
const triangleReleaseLimit = 0.001;

it.each(triangles)("settles %s with straight, planar outside bonds", async (_, orders, branches, lengths) => {
  for (const degrees of [1, 17]) {
    for (const opposite of [false, true]) {
      const shape = ringSeed(orders, branches, degrees, opposite);
      const { ring, outside } = shape;
      const s = await opened(shape.input);
      const check = (c: Coords) => {
        expect(lengthError(c, ring, lengths)).toBeLessThan(0.02);
        expect(departure(c, shape)).toBeLessThan(0.05);
        outside.forEach((id, i) => {
          for (const j of [1, 2]) expect(Math.abs(angle(c, id, ring[i], ring[(i + j) % 3]) - 150)).toBeLessThan(5);
        });
      };
      settle(s);
      check(s.committed());
      if (degrees === 17 && opposite) {
        for (const id of [outside[0], ring[0]]) {
          check(hardPull(s, shape, id, triangleReleaseLimit));
        }
      }
      disposeSessions();
    }
  }
});

it("keeps a steep wall below the three-ring angle", async () => {
  const { input } = ringSeed([1, 1, 1], ["=O", "H2", "H2"], 0);
  const { seed } = await opened(input);
  // Swing each CH2 group towards the other around the carbonyl carbon.
  const energy = async (degrees: number) => {
    const c = { ...seed };
    for (const [i, group] of [["a2", "a5", "a6"], ["a3", "a7", "a8"]].entries()) {
      const rotation = (i ? 1 : -1) * (degrees - 60) / 2;
      for (const id of group) c[id] = turnedAbout(seed[id], seed.a1, [0, 0, 1], rotation);
    }
    const s = await opened({ ...input, coords3dByAtomId: c });
    return s.created.at(-1)!.energy;
  };
  // The shifted wall alone contributes about 33000 kJ/mol at 20 degrees.
  expect(await energy(60)).toBeLessThan(2000);
  expect(await energy(20)).toBeGreaterThan(30000);
});

it("keeps the nitrogen of N-acetylaziridine pyramidal", async () => {
  const { input, outside } = ringSeed([1, 1, 1], ["H2", "Ac", "H2"], 17, false, "N");
  const s = await opened(input);
  settle(s);
  expect(ringPlane(s.committed(), ["a1", "a3", outside[0]]).height("a2")).toBeGreaterThan(0.15);
});

it("allows cyclobutane to pucker during a pull and recover on release", async () => {
  const { input, ring } = ringSeed(square, Array(4).fill("H2"));
  const s = await opened(input);
  expect(ringPlane(s.seed, ring).pucker).toBeGreaterThan(0.2);
  settle(s);
  const c = s.committed();
  const { pulls, ended } = drag(s, "a2", c.a2, [0, 0, 1], 3.5);
  const coords = checkRelease(ended);
  expect(ringPlane(coords, ring).pucker).toBeLessThan(0.018);
  // The same module gives a planar minimum and a pucker of 0.350 A under load.
  expect(Math.abs(ringPlane(pulls.at(-1)!.coords, ring).pucker - 0.350)).toBeLessThan(0.02);
  expect(Math.max(...pulls.map(p => distance(c.a2, p.coords.a2)))).toBeGreaterThan(0.5);
  settle(s);
  expect(ringPlane(s.committed(), ring).pucker).toBeLessThan(0.02);
});

it("keeps the carbonyl carbon of N-methyl beta-lactam in its ligands' plane", async () => {
  for (const degrees of [1, 17]) {
    for (const opposite of [false, true]) {
      const { input, outside } = ringSeed(square, ["=O", "Me", "H2", "H2"], degrees, opposite, "N");
      const s = await opened(input);
      settle(s);
      const plane = ringPlane(s.committed(), ["a2", "a4", outside[0]]);
      expect.soft(plane.height("a1"), degrees + (opposite ? " opposite" : " same")).toBeLessThan(0.05);
      disposeSessions();
    }
  }
});

function penamCore(): Input {
  const { atom, bond, input } = seedBuilder();
  const carbonyl = atom("C", 0, 0), n = atom("N", 1.42, 0);
  const junction = atom("C", 1.45, 1.48), ch2 = atom("C", 0, 1.52);
  const alpha = atom("C", 2.77, -0.52), beta = atom("C", 3.65, 0.67, 0.35);
  const sulfur = atom("S", 3.03, 2.08, 0.9);
  bond(carbonyl, n);
  bond(n, junction);
  bond(junction, ch2);
  bond(ch2, carbonyl);
  bond(n, alpha);
  bond(alpha, beta);
  bond(beta, sulfur);
  bond(sulfur, junction);
  bond(carbonyl, atom("O", -0.87, -0.87, 0.3), 2);
  bond(junction, atom("H", 1.37, 2.05, -0.94));
  for (const z of [-0.9, 0.9]) {
    bond(ch2, atom("H", -0.42, 1.94, z));
    bond(alpha, atom("H", 2.95, -1.09, z));
    bond(beta, atom("H", 4.25, 0.67, 0.35 + z));
  }
  return input();
}

it("flattens nitrogen in N-methyl beta-lactam but keeps it pyramidal in penam", async () => {
  const height = async (input: Input, substituent: string) => {
    const s = await opened(input);
    settle(s);
    return ringPlane(s.committed(), ["a1", "a3", substituent]).height("a2");
  };
  const simple = ringSeed(square, ["=O", "Me", "H2", "H2"], 17, false, "N");
  expect(await height(simple.input, simple.outside[1])).toBeLessThanOrEqual(0.15);
  const fused = await height(penamCore(), "a5");
  expect(fused).toBeGreaterThanOrEqual(0.33);
  expect(fused).toBeLessThanOrEqual(0.45);
});

it("keeps N-methylazetidine pyramidal at rest and after release", async () => {
  const { input, ring, outside } = ringSeed(square, ["H2", "Me", "H2", "H2"], 17, false, "N");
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

it.each([
  ["2-methylcyclobutanone", ringSeed(square, ["=O", "MeH", "H2", "H2"])],
  ["trans-2,3-dimethylmethylenecyclopropane", ringSeed([1, 1, 1], ["=CH2", "MeH", "MeH-trans"])]
] as const)("keeps the hand of %s through a settle and pull", async (_, { input, ring }) => {
  const s = await opened(input);
  const methyl = ring.length === 3 ? "a7" : "a6";
  const hand = (coords: Coords) => {
    const signs = [turn(coords, "a2", ["a1", "a3", methyl])];
    if (ring.length === 3) signs.push(turn(coords, "a3", ["a2", "a1", "a12"]));
    return signs;
  };
  const expected = hand(s.seed);
  expect(expected).not.toContain(0);
  settle(s, coords => expect(hand(coords)).toEqual(expected));
  const c = s.committed();
  expect(hand(c)).toEqual(expected);
  const { pulls, coords, status } = s.drag(methyl, c[methyl], [0, 0, -1], 3.5);
  expect(status).toBe("running");
  for (const frame of pulls) expect(hand(frame.coords)).toEqual(expected);
  expect(hand(coords)).toEqual(expected);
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

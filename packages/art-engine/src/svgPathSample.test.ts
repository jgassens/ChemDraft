import { describe, expect, it } from "vitest";
import { svgPathSamplePoints } from "./svgPathSample";
import { referenceSvgPathSamplePoints } from "./svgPathSampleReference";

/** Small seeded generator so every run draws the same paths. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectSameAsReference(pathD: string): void {
  const expected = referenceSvgPathSamplePoints(pathD);
  const actual = svgPathSamplePoints(pathD);
  expect(actual, pathD).toEqual(expected);
  // `toEqual` also tells +0 from -0; check the count too so a short list reads clearly.
  expect(actual.length).toBe(expected.length);
}

const numberStyles = [
  (value: number) => String(Math.round(value)),
  (value: number) => value.toFixed(3),
  (value: number) => String(value),
  (value: number) => value.toExponential(2),
  (value: number) => (Math.round(value) / 4).toString()
];

/** One random subpath of straight lines, written in a random mix of the supported commands. */
function randomLinePath(random: () => number, index: number): string {
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
  const scale = pick([1e-3, 1, 10, 100, 1000]);
  const style = pick(numberStyles);
  const value = () => {
    const roll = random();
    if (roll < 0.1) return 0;
    if (roll < 0.15) return -0;
    return (random() - 0.5) * scale;
  };
  const text = (n: number) => (Object.is(n, -0) ? "-0" : style(n));
  const separator = pick([" ", ",", ", "]);
  const pair = (x: number, y: number) => `${text(x)}${separator}${text(y)}`;

  const parts: string[] = [`${pick(["M", "m"])} ${pair(value(), value())}`];
  const count = 1 + Math.floor(random() * 12);
  let lastPair: [number, number] | undefined;
  for (let n = 0; n < count; n += 1) {
    const roll = random();
    if (roll < 0.15 && lastPair) {
      // A repeated point: a zero-length segment.
      parts.push(`${pick(["L", "L", "l"])} ${pair(...(lastPair))}`);
    } else if (roll < 0.35) {
      parts.push(`${pick(["H", "h"])} ${text(value())}`);
    } else if (roll < 0.55) {
      parts.push(`${pick(["V", "v"])} ${text(value())}`);
    } else if (roll < 0.62) {
      // Implicit lines: several coordinate pairs after one command.
      parts.push(`${pick(["L", "l"])} ${pair(value(), value())} ${pair(value(), value())}`);
    } else if (roll < 0.66) {
      parts.push(`${pick(["H", "h"])} ${text(value())} ${text(value())}`);
    } else {
      lastPair = [Math.round(value()), Math.round(value())];
      parts.push(`${pick(["L", "L", "l"])} ${pair(value(), value())}`);
    }
  }
  const closing = random();
  if (closing < 0.2) {
    parts.push(pick(["Z", "z"]));
  } else if (closing < 0.3 && parts.length > 2) {
    // A closing segment that adds no gap: return to the start by hand first.
    parts.push(`L ${parts[0].slice(1).trim()}`);
    parts.push(pick(["Z", "z"]));
  }
  if (index % 7 === 0) {
    return `  ${parts.join(pick([" ", "", "\n"]))}  `;
  }
  return parts.join(pick([" ", "", "\n"]));
}

describe("svgPathSamplePoints", () => {
  it("matches the library-text version exactly on seeded random straight-line paths", () => {
    const random = seeded(20261225);
    let nonEmpty = 0;
    for (let index = 0; index < 600; index += 1) {
      const pathD = randomLinePath(random, index);
      expectSameAsReference(pathD);
      if (referenceSvgPathSamplePoints(pathD).length > 1) nonEmpty += 1;
    }
    expect(nonEmpty).toBeGreaterThan(300);
  });

  it("matches on integer corner paths, where targets land exactly on corners and ends", () => {
    const random = seeded(77);
    for (let index = 0; index < 300; index += 1) {
      // Lengths that are multiples of the step make the targets hit corners to the last digit.
      const stepLength = 8 * (1 + Math.floor(random() * 5));
      const turns = 1 + Math.floor(random() * 6);
      const parts = ["M 0 0"];
      let horizontal = true;
      for (let turn = 0; turn < turns; turn += 1) {
        const run = stepLength * (1 + Math.floor(random() * 4)) * (random() < 0.5 ? -1 : 1);
        parts.push(`${horizontal ? "H" : "V"} ${run}`);
        if (random() < 0.2) parts.push(`${horizontal ? "H" : "V"} ${run}`);
        horizontal = !horizontal;
      }
      if (random() < 0.4) parts.push("Z");
      expectSameAsReference(parts.join(" "));
    }
  });

  it("matches on the corner and end cases that the library treats in its own way", () => {
    const cases = [
      // Plain, closed with and without a gap, closed twice over, closed with zero gap.
      "M 0 0 L 100 0 L 100 100",
      "M 0 0 L 100 0 L 100 100 Z",
      "M 0 0 L 100 0 L 100 100 L 0 0 Z",
      "M 0 0 L 100 0 L 100 100 z",
      "m 10 10 l 50 0 l 0 50 z",
      "M 0 0 h 50 v 50 h -50 z",
      // A repeated point and zero-length segments in the middle and at the ends.
      "M 0 0 L 0 0 L 50 0",
      "M 0 0 L 50 0 L 50 0 L 50 40",
      "M 0 0 L 50 0 L 50 0",
      "M 0 0 L 50 0 L 50 0 Z",
      "M 5 5 L 5 5 L 5 5 L 20 5",
      // Very short paths: all targets under the library's 1e-5 threshold, and just above it.
      "M 0 0 L 0.000001 0",
      "M 0 0 L 0.00001 0",
      "M 0 0 L 0.00002 0.00001",
      "M 0 0 L 0.000001 0 L 0.000002 0.000001 Z",
      "M 0 0 L 1e-9 0 L 1e-9 1e-9",
      // Very long and very large numbers.
      "M 0 0 L 1e6 0 L 1e6 1e6",
      "M 1e300 0 L 1e300 1e300",
      "M 0 0 L 1e308 0 L -1e308 0",
      // Numbers with exponents, signs, leading dots and no separators.
      "M 1e1 1E1 L 1.5e2 -2.5e1 L .5e3.5e2",
      "M-1-1L1-1L1,1L-1,1Z",
      "M 0 0 L 100 0 L 100 100 L 0 100 L 0 0",
      "M -0 -0 L -0 5 L 5 5",
      // Implicit lines after the moveto, absolute and relative.
      "M 0 0 10 0 10 10 0 10",
      "m 0 0 10 0 0 10 -10 0 z",
      "M 0 0 H 10 20 30 V 5 15",
      // Corner at exactly one eighth of the total.
      "M 0 0 L 8 0 L 8 56",
      // Total length just over a step multiple.
      "M 0 0 L 100.0000001 0",
      "M 0 0 L 99.9999999 0",
      "M 0 0 L 3 4 L 6 8 L 9 12 L 12 16 L 15 20 L 18 24",
      "M 0.1 0.2 L 0.3 0.4 L 0.7 0.1 L 0.9 0.9"
    ];
    for (const pathD of cases) {
      expectSameAsReference(pathD);
    }
  });

  it("keeps the zero-length path, the dot, and the invalid-path answers", () => {
    for (const pathD of ["M 5 5", "M 5 5 L 5 5", "M 5 5 Z", "M 5 5 L 5 5 Z", "m 3 4", "M 0 0 H 0 V 0"]) {
      const actual = svgPathSamplePoints(pathD);
      expect(actual, pathD).toEqual(referenceSvgPathSamplePoints(pathD));
      expect(actual.length, pathD).toBe(1);
    }
    for (const pathD of ["", "   ", "L 10 10", "10 10", "M", "M 0", "M 0 0 L", "M 0 0 L 10 x", "M 0 0 Z L 5 5",
      "M 0 0 Q", "M 0 0 L 1e", "M 0 0 L 00 5", "x", "M 0 0 L 1 1 Z H 5"]) {
      expect(svgPathSamplePoints(pathD), pathD).toEqual([]);
      expect(referenceSvgPathSamplePoints(pathD), pathD).toEqual([]);
    }
    expect(svgPathSamplePoints(undefined as unknown as string)).toEqual([]);
    expect(svgPathSamplePoints(42 as unknown as string)).toEqual([]);
  });

  it("takes the documented number of points", () => {
    const steps = (length: number) => Math.max(8, Math.min(96, Math.ceil(length / 8)));
    expect(svgPathSamplePoints("M 0 0 L 10 0")).toHaveLength(steps(10) + 1);
    expect(svgPathSamplePoints("M 0 0 L 400 0")).toHaveLength(steps(400) + 1);
    expect(svgPathSamplePoints("M 0 0 L 5000 0")).toHaveLength(97);
  });

  it("matches on curves, arcs, closed and several-subpath paths", () => {
    const cases = [
      "M 10 10 C 30 5, 45 55, 65 60",
      "M 10 10 c 20 -5, 35 45, 55 50 s 20 -40 40 0",
      "M 0 0 Q 50 100 100 0 T 200 0",
      "M 0 0 q 50 100 100 0 t 100 0",
      "M 0 50 A 50 50 0 0 1 100 50",
      "M 0 50 a 50 50 0 1 0 100 0 a 25 25 0 0 1 -50 0",
      "M 0 0 L 100 0 C 100 50 50 100 0 100 Z",
      "M 0 0 L 100 0 L 100 100 Z M 200 0 L 300 0 L 300 100 Z",
      "M 0 0 L 100 0 M 200 0 L 300 0",
      "m 0 0 l 100 0 m 100 0 l 100 50",
      "M 0 0 L 50 0 L 50 50 Z m 10 10 l 20 0 l 0 20 z",
      "M 0 0 C 10 20 30 40 50 60 L 80 60 H 120 V 10 Z",
      "M 10 10 H 100 V 100 C 100 150 50 150 50 100 S 20 60 10 100 Z",
      "M 0 0 M 10 10 L 20 20",
      "M 0 0 L 0 0 M 5 5 L 5 5",
      "M 0 0 C 0 0 0 0 0 0",
      "M 0 0 A 10 10 0 0 1 0 0",
      "M 0 0 Q 0 0 0 0 Z",
      "M 50 0 A 50 50 0 1 1 49.99 0 Z",
      "M 0 0 L 1e-6 0 C 1e-6 1e-6 2e-6 1e-6 3e-6 0",
      "M 0 0 L 10 0 Z Z",
      "M 0 0 L 10 0 Z M 0 0 Z"
    ];
    for (const pathD of cases) {
      expectSameAsReference(pathD);
    }
  });

  it("matches on seeded random paths that mix curves and lines", () => {
    const random = seeded(4242);
    const coordinate = () => Math.round((random() - 0.5) * 400) / 2;
    const commandsByCount: Record<string, number> = { L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };
    const letters = Object.keys(commandsByCount);
    for (let index = 0; index < 150; index += 1) {
      const parts = [`M ${coordinate()} ${coordinate()}`];
      const count = 1 + Math.floor(random() * 6);
      let hasCurve = false;
      for (let n = 0; n < count; n += 1) {
        const letter = letters[Math.floor(random() * letters.length)];
        const relative = random() < 0.3;
        const command = relative ? letter.toLowerCase() : letter;
        const values: number[] = [];
        for (let k = 0; k < commandsByCount[letter]; k += 1) {
          values.push(letter === "A" && (k === 3 || k === 4) ? Math.floor(random() * 2) : coordinate());
        }
        if (letter === "A") {
          values[0] = Math.abs(values[0]) + 1;
          values[1] = Math.abs(values[1]) + 1;
        }
        hasCurve ||= "CSQTA".includes(letter);
        parts.push(`${command} ${values.join(" ")}`);
      }
      if (random() < 0.2) parts.push("Z");
      if (random() < 0.15) parts.push(`M ${coordinate()} ${coordinate()} L ${coordinate()} ${coordinate()}`);
      expectSameAsReference(parts.join(" "));
      expect(typeof hasCurve).toBe("boolean");
    }
  });

  it("matches on long spectrum-like line paths", () => {
    const random = seeded(430);
    for (const pointCount of [430, 2000]) {
      const parts = ["M 0 200"];
      for (let n = 1; n < pointCount; n += 1) {
        parts.push(`L ${(n * 0.35).toFixed(3)} ${(200 - random() * 180).toFixed(3)}`);
      }
      expectSameAsReference(parts.join(" "));
      expectSameAsReference(parts.join(" ") + " Z");
    }
  });
});

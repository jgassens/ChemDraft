import { beforeEach, describe, expect, it, vi } from "vitest";

// Count how the sampler uses the library. A call that is handed path TEXT reads and parses it; a
// call that is handed the parsed path only copies it. The count of readings must not depend on the
// number of points taken.
const calls = vi.hoisted(() => ({ text: {} as Record<string, number>, parsed: {} as Record<string, number> }));

vi.mock("svg-path-commander/util", async (importOriginal) => {
  const actual = await importOriginal<typeof import("svg-path-commander/util")>();
  const wrap = <F extends (input: never, ...rest: never[]) => unknown>(name: string, fn: F): F =>
    ((input: unknown, ...rest: unknown[]) => {
      const bucket = typeof input === "string" ? calls.text : calls.parsed;
      bucket[name] = (bucket[name] ?? 0) + 1;
      return (fn as unknown as (...args: unknown[]) => unknown)(input, ...rest);
    }) as unknown as F;
  return {
    ...actual,
    parsePathString: wrap("parsePathString", actual.parsePathString),
    normalizePath: wrap("normalizePath", actual.normalizePath),
    getTotalLength: wrap("getTotalLength", actual.getTotalLength),
    getPointAtLength: wrap("getPointAtLength", actual.getPointAtLength),
    getPathBBox: wrap("getPathBBox", actual.getPathBBox),
    isValidPath: wrap("isValidPath", actual.isValidPath)
  };
});

import { svgPathSamplePoints } from "./svgPathSample";

const lineWalk = (count: number) =>
  ["M 0 100", ...Array.from({ length: count - 1 }, (_, index) => `L ${index + 1} ${(index * 37) % 90}`)].join(" ");
const curveWalk = (count: number) =>
  ["M 0 100", ...Array.from({ length: count - 1 }, (_, index) => `C ${index} 0 ${index + 1} 90 ${index + 2} ${index % 50}`)].join(" ");
const arcWalk = "M 0 50 A 50 50 0 0 1 100 50 L 100 60";
const manySubpaths = "M 0 0 L 100 0 L 100 100 Z M 200 0 L 300 0 L 300 100 Z";

const textReads = () => Object.values(calls.text).reduce((sum, count) => sum + count, 0);

describe("svgPathSamplePoints reads of the path text", () => {
  beforeEach(() => {
    calls.text = {};
    calls.parsed = {};
  });

  it("parses a straight-line path once and asks the library for nothing else", () => {
    for (const count of [3, 40, 430, 2000]) {
      calls.text = {};
      calls.parsed = {};
      const points = svgPathSamplePoints(lineWalk(count));
      expect(points.length).toBeGreaterThan(8);
      expect(calls.text).toEqual({ parsePathString: 1 });
      expect(calls.parsed).toEqual({});
    }
  });

  it("parses once for a closed line path", () => {
    svgPathSamplePoints(`${lineWalk(50)} Z`);
    expect(calls.text).toEqual({ parsePathString: 1 });
    expect(calls.parsed).toEqual({});
  });

  it("reads the text once for curves, arcs and several subpaths, however many points", () => {
    for (const pathD of [curveWalk(5), curveWalk(430), arcWalk, manySubpaths]) {
      calls.text = {};
      calls.parsed = {};
      const points = svgPathSamplePoints(pathD);
      expect(points.length).toBeGreaterThan(8);
      expect(calls.text).toEqual({ parsePathString: 1 });
      // The per-point calls get the parsed path; one call per point, none of them with text.
      expect(calls.parsed.getPointAtLength).toBe(points.length);
      expect(calls.parsed.getTotalLength).toBe(1);
    }
  });

  it("does not grow the reads with the number of points taken", () => {
    const readsFor = (pathD: string) => {
      calls.text = {};
      return svgPathSamplePoints(pathD).length === 0 ? -1 : textReads();
    };
    // Short and long paths take 9 and 97 points; both read the text once.
    expect(readsFor("M 0 0 L 10 0")).toBe(1);
    expect(readsFor("M 0 0 L 5000 0")).toBe(1);
    expect(readsFor("M 0 0 C 0 10 10 10 10 0")).toBe(1);
    expect(readsFor("M 0 0 C 0 1000 1000 1000 1000 0")).toBe(1);
  });

  it("reads the text once for a dot and not at all for an invalid path", () => {
    svgPathSamplePoints("M 5 5 L 5 5");
    expect(textReads()).toBe(1);
    expect(calls.parsed.getPathBBox).toBe(1);

    calls.text = {};
    calls.parsed = {};
    expect(svgPathSamplePoints("L 5 5")).toEqual([]);
    expect(svgPathSamplePoints("")).toEqual([]);
    expect(textReads()).toBe(0);
  });
});

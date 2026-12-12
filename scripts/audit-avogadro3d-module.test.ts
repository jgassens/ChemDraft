import { describe, expect, it } from "vitest";
import { matchesForbiddenPattern } from "./audit-avogadro3d-module.mjs";

describe("Avogadro 3D module forbidden-pattern matching", () => {
  it.each([
    ["CMake", 'set(CMAKE_CXX_FLAGS "-sFILESYSTEM=0")\n# Single-threaded (no -pthread, no shared-memory atomics)'],
    ["workflow YAML", 'run: emcc -sFILESYSTEM=0\n# Do not add -pthread to this single-threaded build.']
  ])("ignores a commented forbidden flag in %s", (_name, source) => {
    expect(matchesForbiddenPattern(source, /-pthread/i)).toBe(false);
  });

  it.each([
    ["CMake", 'set(CMAKE_CXX_FLAGS "-fwasm-exceptions -pthread")'],
    ["workflow YAML", "run: emcc -fwasm-exceptions -pthread main.cpp"]
  ])("rejects an active forbidden flag in %s", (_name, source) => {
    expect(matchesForbiddenPattern(source, /-pthread/i)).toBe(true);
  });

  it("keeps quoted hash characters and flags intact", () => {
    const source = 'run: echo "#build flags" && emcc -pthread main.cpp # -pthread is forbidden';
    expect(matchesForbiddenPattern(source, /-pthread/i)).toBe(true);
  });

  it("detects active flags before an inline comment", () => {
    expect(matchesForbiddenPattern("set(USE_OPENGL ON) # OpenGL -pthread", /-pthread/i)).toBe(false);
    expect(matchesForbiddenPattern("set(CMAKE_FLAGS -pthread) # single-threaded", /-pthread/i)).toBe(true);
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { activeSource, auditCmake, auditGlue, matchesForbiddenPattern } from "./audit-avogadro3d-module.mjs";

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

  it.each([
    "#[[ -pthread ]]",
    "#[=[\n-pthread\n]=]",
    "#[==[ -pthread\nstill commented ]==]"
  ])("ignores a CMake bracket comment", source => {
    expect(matchesForbiddenPattern(source, /-pthread/i)).toBe(false);
    expect(activeSource(`${source}\ntarget_link_options(module PRIVATE -pthread)`)).toContain("-pthread");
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

describe("Avogadro 3D module CMake audit", () => {
  it("requires dynamic-execution guards in active CMake, not comments", () => {
    const failures = auditCmake("#[[ -sDYNAMIC_EXECUTION=0 ]]\n# -sEMBIND_AOT=1\n").join("\n");
    expect(failures).toContain("Missing active module CMake guard: -sDYNAMIC_EXECUTION=0");
    expect(failures).toContain("Missing active module CMake guard: -sEMBIND_AOT=1");
  });

  it.each([
    'set(USE_QT "ON" CACHE BOOL "")',
    "set(USE_OPENGL ON CACHE BOOL \"Enable OpenGL\")",
    'set(USE_PYTHON "ON")',
    "-DUSE_QT:BOOL=ON",
    'set(GPL_PLUGINS "ON" CACHE BOOL "")'
  ])("rejects a quoted or typed enabled option: %s", source => {
    expect(auditCmake(source).join("\n")).toMatch(/Forbidden active module CMake pattern matched/);
  });

  it.each(["-sFILESYSTEM=1", "-sFILESYSTEM", '-sFILESYSTEM="1"'])("rejects filesystem setting %s", setting => {
    expect(auditCmake(setting).join("\n")).toMatch(/FILESYSTEM/);
  });

  it("permits the required disabled filesystem setting", () => {
    expect(auditCmake("-sFILESYSTEM=0").join("\n")).not.toMatch(/Forbidden active module CMake pattern/);
  });

  it.each([
    "-sWEBSOCKETS=1",
    "-sSOCKET=1",
    "-sSOCKETIO=1",
    "-sPROXY_POSIX_SOCKETS=1",
    "-sFETCH=0"
  ])("rejects network setting %s", setting => {
    expect(auditCmake(setting).join("\n")).toMatch(/Forbidden active module CMake pattern/);
  });

  it.each(["-sUSE_PTHREADS=0", "-sPTHREAD_POOL_SIZE=0", "-sSHARED_MEMORY=0", "-sWASM_WORKERS=0"])(
    "rejects thread or shared-memory setting %s",
    setting => {
      expect(auditCmake(setting).join("\n")).toMatch(/Forbidden active module CMake pattern/);
    }
  );
});

describe("Avogadro 3D generated glue audit", () => {
  const vendoredGlue = readFileSync(
    new URL("../packages/avogadro3d-adapter/vendor/avogadro3d.js", import.meta.url),
    "utf8"
  );

  it("accepts the real vendored glue and its same-origin wasm loader", () => {
    expect(auditGlue(vendoredGlue)).toEqual([]);
  });

  it.each(["new Function(...args)", "eval(source)"])("rejects dynamic code generation through %s", source => {
    expect(auditGlue(source).join("\n")).toMatch(/DYNAMIC_EXECUTION=0.*EMBIND_AOT=1/);
  });

  it.each([
    'fetch("https://example.invalid/module.js")',
    "fetch(url, { credentials: \"same-origin\" })",
    "new XMLHttpRequest()",
    "new WebSocket(url)",
    "importScripts(url)"
  ])("rejects network bootstrap %s", source => {
    expect(auditGlue(source).join("\n")).toMatch(/network bootstrap/);
  });

  it("rejects an extra fetch beside the allowlisted wasm loader", () => {
    expect(auditGlue(`${vendoredGlue}\nfetch("https://x")`).join("\n")).toMatch(/forbidden network bootstrap: fetch\(/);
  });

  it("rejects a loader that names a different wasm file", () => {
    const changedGlue = vendoredGlue.replace('locateFile("avogadro3d.wasm")', 'locateFile("other.wasm")');
    expect(auditGlue(changedGlue).join("\n")).toMatch(/only locateFile literal/);
  });

  it("rejects a loader that includes cross-origin credentials", () => {
    const changedGlue = vendoredGlue.replace('credentials:"same-origin"', 'credentials:"include"');
    expect(auditGlue(changedGlue).join("\n")).toMatch(/forbidden network bootstrap: fetch\(/);
  });

  it.each(["readAsync(url)", "readBinary(url)"])("rejects an extra loader call %s", call => {
    expect(auditGlue(`${vendoredGlue}\n${call}`).join("\n")).toMatch(/outside its definition/);
  });
});

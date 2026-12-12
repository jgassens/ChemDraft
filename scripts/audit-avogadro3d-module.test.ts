import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  activeSource,
  auditCmake,
  auditGeneratedOutputMarkers,
  matchesForbiddenPattern,
  probeModule
} from "./audit-avogadro3d-module.mjs";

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

describe("Avogadro 3D generated module behavior probe", () => {
  const vendoredGlue = readFileSync(
    new URL("../packages/avogadro3d-adapter/vendor/avogadro3d.js", import.meta.url),
    "utf8"
  );
  const vendoredWasm = readFileSync(new URL("../packages/avogadro3d-adapter/vendor/avogadro3d.wasm", import.meta.url));
  const handshakeLines = readFileSync(
    new URL("./fixtures/engine3d-conformance/inputs/handshake.jsonl", import.meta.url),
    "utf8"
  )
    .split(/\r?\n/)
    .filter(line => line.trim() !== "");

  function probe(glue = vendoredGlue, wasm = vendoredWasm) {
    return probeModule({ glue, wasm, handshakeLines });
  }

  it("passes all three runs on the vendored files", async () => {
    expect(await probe()).toEqual([]);
  });

  it("rejects top-level new Function as an EvalError", async () => {
    const changedGlue = `${vendoredGlue}\nnew Function("return 1");`;
    expect(changedGlue).not.toBe(vendoredGlue);
    const failures = (await probe(changedGlue)).join("\n");
    expect(failures).toMatch(/EvalError/);
    expect(failures).toContain("-sDYNAMIC_EXECUTION=0 -sEMBIND_AOT=1");
  });

  it.each(['new Function("return 1");', 'eval("1");'])("rejects %s inside the factory", async source => {
    const changedGlue = vendoredGlue.replace("var Module=moduleArg;", `var Module=moduleArg;${source}`);
    expect(changedGlue).not.toBe(vendoredGlue);
    const failures = (await probe(changedGlue)).join("\n");
    expect(failures).toMatch(/EvalError/);
    expect(failures).toContain("-sDYNAMIC_EXECUTION=0 -sEMBIND_AOT=1");
  });

  it.each([
    ["fetch", 'var aliasedFetch=fetch;aliasedFetch("https://drift.invalid/fetch");'],
    ["navigator.sendBeacon", 'var aliasedBeacon=navigator.sendBeacon;aliasedBeacon("https://drift.invalid/beacon");'],
    ["importScripts", 'var aliasedImportScripts=importScripts;aliasedImportScripts("https://drift.invalid/import.js");']
  ])("records an aliased %s call at load even with wasmBinary", async (name, source) => {
    const changedGlue = `${vendoredGlue}\n${source}`;
    expect(changedGlue).not.toBe(vendoredGlue);
    const failures = (await probe(changedGlue)).join("\n");
    expect(failures).toMatch(/Run A \(provided wasmBinary\) expected zero requests/);
    expect(failures).toContain(name);
    expect(failures).toContain("https://drift.invalid/");
  });

  it("rejects a reassigned wasm name in the default loader", async () => {
    const changedGlue = vendoredGlue.replace(
      "wasmBinaryFile??=findWasmBinary();",
      'wasmBinaryFile??=findWasmBinary();wasmBinaryFile="https://drift.invalid/other.wasm";'
    );
    expect(changedGlue).not.toBe(vendoredGlue);
    const failures = (await probe(changedGlue)).join("\n");
    expect(failures).toMatch(/Run B \(default loader\) expected every request to be fetch/);
    expect(failures).toContain("https://drift.invalid/other.wasm");
  });

  it("rejects a removed allowlisted import function name", async () => {
    const changedGlue = vendoredGlue.replace("g:_fd_write}", "g:(...args)=>_fd_write(...args)}");
    expect(changedGlue).not.toBe(vendoredGlue);
    const failures = (await probe(changedGlue)).join("\n");
    expect(failures).toMatch(/Run C import function names differ from the 23-name drift allowlist/);
    expect(failures).toContain("_fd_write");
  });

  it("rejects a non-function wasm import", async () => {
    const sharedMemoryImport = Uint8Array.from([
      0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 2, 16, 1, 3, 0x65, 0x6e, 0x76, 6, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 2, 3, 1, 1
    ]);
    const failures = (await probe(vendoredGlue, sharedMemoryImport)).join("\n");
    expect(failures).toMatch(/WebAssembly\.Module\.imports must all have kind "function"/);
    expect(failures).toContain("env.memory (memory)");
  });
});

describe("Avogadro 3D generated-output drift markers", () => {
  it("passes the vendored glue", () => {
    const glue = readFileSync(new URL("../packages/avogadro3d-adapter/vendor/avogadro3d.js", import.meta.url), "utf8");
    expect(auditGeneratedOutputMarkers(glue)).toEqual([]);
  });

  it("rejects a real filesystem build", () => {
    const glue = readFileSync(new URL("../packages/rdkit-adapter/vendor/RDKit_minimal.js", import.meta.url), "utf8");
    const failures = auditGeneratedOutputMarkers(glue).join("\n");
    expect(failures).toMatch(/Generated-output drift marker:.*MEMFS/);
    expect(failures).toMatch(/Generated-output drift marker:.*SYSCALLS/);
  });
});

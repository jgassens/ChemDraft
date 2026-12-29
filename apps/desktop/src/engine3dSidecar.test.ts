import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { parseMolfileGraph } from "@chemdraft/clipboard-adapter";
import { unresolvableAromaticRing } from "@chemdraft/layout-engine/testing";
import { Engine3DProtocolVersion } from "@chemdraft/engine3d-api";
import {
  createDefaultEngine3dTransport,
  engine3dSidecarDisabledReason,
  engine3dSwitchesFromShell,
  logEngine3dDiagnostic,
  readEngine3dSidecarStatus,
  serializeEngine3dMolfile,
  type Engine3dSidecarStatus
} from "./engine3dSidecar";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const molecule: MoleculeObject = {
  id: "mol_1",
  type: "molecule",
  x: 0,
  y: 0,
  width: 120,
  height: 40,
  rotation: 0,
  style: {},
  structureFormat: "molfile-v2000",
  structure: "",
  atoms: [
    { id: "a1", element: "C", x: 0, y: 0, formalCharge: 0 },
    { id: "a2", element: "O", x: 40, y: 0, formalCharge: 0 }
  ],
  bonds: [
    { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single" }
  ],
  superatoms: [],
  rGroups: []
};

function benzeneWithTypedAtom(): MoleculeObject {
  const ids = ["a1", "a2", "a3", "a4", "a5", "a6"];
  return {
    id: "mol_benzene",
    type: "molecule",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    style: {},
    structureFormat: "molfile-v2000",
    structure: "",
    atoms: ids.map((id, index) => ({
      id,
      element: "C",
      x: Math.cos((index / 6) * 2 * Math.PI) * 50,
      y: Math.sin((index / 6) * 2 * Math.PI) * 50,
      formalCharge: 0,
      ...(index === 0 ? { labelLiteral: true } : {})
    })),
    bonds: ids.map((id, index) => ({
      id: `b${index}`, fromAtomId: id, toAtomId: ids[(index + 1) % 6], order: "aromatic" as const
    })),
    superatoms: [],
    rGroups: []
  };
}

describe("the 3D engines' molfile", () => {
  it("hands unresolved aromatic bonds to the engine as type 4 with one ring warning", () => {
    const warnings: string[] = [];
    const molfile = serializeEngine3dMolfile({ ...molecule, ...unresolvableAromaticRing() }, warnings);
    expect(parseMolfileGraph(molfile).bonds.map((bond) => bond.order)).toEqual(Array(5).fill("aromatic"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("atoms u0, u1, u2, u3, u4");
    expect(warnings[0]).toContain("preserved as type 4");
  });

  it("gives a typed atom on an aromatic ring its Kekulé valence", () => {
    const lines = serializeEngine3dMolfile(benzeneWithTypedAtom()).split(/\r?\n/);
    const countsLineIndex = lines.findIndex((line) => /V2000$/.test(line));
    // Each benzene carbon takes one single and one double bond in the Kekulé structure it resolves
    // to (sum 3); without kekuleBondOrders the typed atom's valence field would be omitted, letting
    // a reader add a hydrogen the conformer engine should never place.
    expect(lines[countsLineIndex + 1].slice(48, 51)).toBe("  3");
  });
});

describe("engine3d sidecar disabled reason", () => {
  const status = (targetTriple: string, patch: Partial<Engine3dSidecarStatus> = {}): Engine3dSidecarStatus => ({
    available: false,
    protocolVersion: 3,
    source: "missing",
    bundledBinaryName: "avogadro3d.wasm",
    targetTriple,
    ...patch
  });

  it("names the platform for every placeholder or missing bundled sidecar", () => {
    expect(engine3dSidecarDisabledReason(status("x86_64-unknown-linux-gnu")))
      .toBe("Pulling atoms isn't available in this Linux build yet");
    expect(engine3dSidecarDisabledReason(status("riscv64gc-unknown-linux-gnu")))
      .toBe("Pulling atoms isn't available in this Linux build yet");
    expect(engine3dSidecarDisabledReason(status("aarch64-apple-darwin")))
      .toBe("Pulling atoms isn't available in this macOS build yet");
    expect(engine3dSidecarDisabledReason(status("x86_64-apple-darwin")))
      .toBe("Pulling atoms isn't available in this macOS build yet");
    expect(engine3dSidecarDisabledReason(status("x86_64-pc-windows-msvc")))
      .toBe("Pulling atoms isn't available in this Windows build yet");
    expect(engine3dSidecarDisabledReason(status("riscv64gc-unknown-none-elf")))
      .toBe("Pulling atoms isn't available in this build yet");
  });

  it("has no reason when the sidecar runs or there is no desktop shell", () => {
    expect(engine3dSidecarDisabledReason(status("x86_64-unknown-linux-gnu", { available: true, source: "bundled" }))).toBeUndefined();
    expect(engine3dSidecarDisabledReason(undefined)).toBeUndefined();
  });
});

describe("3D engine status from engine3d_status", () => {
  const shellReply = (targetTriple: string, patch: Record<string, unknown> = {}) => ({
    available: true,
    protocolVersion: 3,
    targetTriple,
    logEnabled: false,
    switches: {},
    ...patch
  });
  const statusFor = async (reply: unknown) => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async name => {
      if (name === "engine3d_status") return reply;
      throw new Error(`${name} is not a status command`);
    });
    try {
      const status = await readEngine3dSidecarStatus();
      expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toEqual(["engine3d_status"]);
      return status;
    } finally {
      vi.mocked(invoke).mockReset();
    }
  };

  it("takes availability from the shell: not offered in this Linux build", async () => {
    const status = await statusFor(shellReply("riscv64gc-unknown-linux-gnu", { available: false }));
    expect(status).toEqual({
      available: false,
      protocolVersion: 3,
      source: "missing",
      bundledBinaryName: "avogadro3d.wasm",
      targetTriple: "riscv64gc-unknown-linux-gnu",
      logEnabled: false
    });
    expect(engine3dSidecarDisabledReason(status)).toBe("Pulling atoms isn't available in this Linux build yet");
  });

  it("takes availability from the shell: the built-in module", async () => {
    expect(await statusFor(shellReply("x86_64-pc-windows-msvc", { logEnabled: true }))).toEqual({
      available: true,
      protocolVersion: 3,
      source: "bundled",
      bundledBinaryName: "avogadro3d.wasm",
      targetTriple: "x86_64-pc-windows-msvc",
      logEnabled: true
    });
  });

  it("is undefined without a shell answer", async () => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockRejectedValue(new Error("no desktop shell"));
    try {
      expect(await readEngine3dSidecarStatus()).toBeUndefined();
    } finally {
      vi.mocked(invoke).mockReset();
    }
    expect(await statusFor(undefined)).toBeUndefined();
  });

  it.each([
    [{ CHEMDRAFT_ENGINE3D_TIMING: "1" }],
    [{}]
  ])("hands the shell's switches %j to each new worker's init, verbatim", async switches => {
    await statusFor(shellReply("x86_64-apple-darwin", { switches }));
    vi.useFakeTimers();
    const posted: unknown[] = [];
    const workerFactory = vi.fn(() => Object.assign(new EventTarget(), {
      postMessage: (message: unknown) => posted.push(message),
      terminate: vi.fn()
    }) as unknown as Worker);
    try {
      const transport = createDefaultEngine3dTransport(workerFactory);
      const starting = transport.start(
        [JSON.stringify({ protocolVersion: Engine3DProtocolVersion, type: "createSession", requestId: "r1" })],
        {}
      );
      await vi.advanceTimersByTimeAsync(250);
      const { handle } = await starting;
      expect(workerFactory).toHaveBeenCalledOnce();
      const init = posted[0] as { kind: string; env: unknown };
      expect(init.kind).toBe("init");
      expect(init.env).toStrictEqual(switches);
      await transport.stop(handle);
    } finally {
      vi.useRealTimers();
      await statusFor(shellReply("x86_64-apple-darwin"));
    }
  });

  it("exports the switches the default transport sends, and takes a source of its own in their place", async () => {
    await statusFor(shellReply("x86_64-apple-darwin", { switches: { CHEMDRAFT_ENGINE3D_TIMING: "1" } }));
    vi.useFakeTimers();
    const posted: unknown[] = [];
    const workerFactory = () => Object.assign(new EventTarget(), {
      postMessage: (message: unknown) => posted.push(message),
      terminate: vi.fn()
    }) as unknown as Worker;
    try {
      expect(engine3dSwitchesFromShell()).toStrictEqual({ CHEMDRAFT_ENGINE3D_TIMING: "1" });
      // A copy: changing it changes nothing the next worker gets.
      engine3dSwitchesFromShell().CHEMDRAFT_ENGINE3D_TIMING = "0";
      expect(engine3dSwitchesFromShell()).toStrictEqual({ CHEMDRAFT_ENGINE3D_TIMING: "1" });
      const transport = createDefaultEngine3dTransport(workerFactory, () => ({ SPARE: "1" }));
      const starting = transport.start(
        [JSON.stringify({ protocolVersion: Engine3DProtocolVersion, type: "createSession", requestId: "r1" })],
        {}
      );
      await vi.advanceTimersByTimeAsync(250);
      await transport.stop((await starting).handle);
      expect(posted[0]).toStrictEqual({ kind: "init", env: { SPARE: "1" } });
    } finally {
      vi.useRealTimers();
      await statusFor(shellReply("x86_64-apple-darwin"));
    }
  });
});

describe("The module transport", () => {
  it("runs each session in a worker from the factory with the 12 s deadline", async () => {
    vi.useFakeTimers();
    const posted: unknown[] = [];
    const worker = Object.assign(new EventTarget(), {
      postMessage: (message: unknown) => posted.push(message),
      terminate: vi.fn()
    });
    const workerFactory = vi.fn(() => worker as unknown as Worker);
    try {
      const transport = createDefaultEngine3dTransport(workerFactory);
      expect(workerFactory).not.toHaveBeenCalled();
      const starting = transport.start([JSON.stringify({ protocolVersion: Engine3DProtocolVersion, type: "createSession", requestId: "r1" })], {});
      await vi.advanceTimersByTimeAsync(250);
      const { handle, output } = await starting;
      expect(workerFactory).toHaveBeenCalledOnce();
      expect(posted[0]).toEqual({ kind: "init", env: {} });
      expect(output.timedOut).toBeUndefined();
      await vi.advanceTimersByTimeAsync(11_000);
      expect((await transport.poll(handle)).timedOut).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_000);
      const late = await transport.poll(handle);
      expect(late.timedOut).toBe(true);
      expect(late.stderr).toContain("no answer within 12 seconds");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the CHEMDRAFT_ENGINE3D_LOG diagnostic from the webview", () => {
  const line = "press 1 at 10.0, 10.0: rotate";

  it("sends nothing unless the shell reported the log enabled", async () => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue({ available: true, source: "bundled", logEnabled: false });
    await readEngine3dSidecarStatus();
    logEngine3dDiagnostic(line);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("engine3d_status");

    vi.mocked(invoke).mockResolvedValue({ available: true, source: "bundled", logEnabled: true });
    await readEngine3dSidecarStatus();
    logEngine3dDiagnostic(line);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("engine3d_status", { diagnostic: line }));
  });

  it("sends the log when the shell reports it enabled, whether or not this build has the engine", async () => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue({
      available: false, source: "missing", targetTriple: "x86_64-pc-windows-msvc", logEnabled: true
    });
    await readEngine3dSidecarStatus();
    logEngine3dDiagnostic(line);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("engine3d_status", { diagnostic: line }));
  });
});

// @vitest-environment node
// The 3D engine as the app reaches it: the WebAssembly module in a worker of its own, constructed in the one
// form Vite bundles, and only status reads (and their diagnostic lines) reach the desktop shell.
import { invoke } from "@tauri-apps/api/core";
import type { MoleculeObject } from "@chemdraft/chem-core";
import {
  Engine3DProtocolVersion, createEngine3DBondSignature, createEngine3DGraphSignature, type Engine3DRequest
} from "@chemdraft/engine3d-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultEngine3dTransport, readEngine3dSidecarStatus, serializeEngine3dMolfile } from "./engine3dSidecar";
import { createEngine3dNodeWorkerFactory } from "./engine3dWasm/engine3dNodeWorker";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ethanol: MoleculeObject = {
  id: "mol_ethanol", type: "molecule", x: 0, y: 0, width: 52, height: 15, rotation: 0, style: {},
  structureFormat: "molfile-v2000", structure: "",
  atoms: [
    { id: "c1", element: "C", x: 0, y: 15, formalCharge: 0 },
    { id: "c2", element: "C", x: 26, y: 0, formalCharge: 0 },
    { id: "o3", element: "O", x: 52, y: 15, formalCharge: 0 }
  ],
  bonds: [
    { id: "b1", fromAtomId: "c1", toAtomId: "c2", order: "single" },
    { id: "b2", fromAtomId: "c2", toAtomId: "o3", order: "single" }
  ],
  superatoms: [],
  rGroups: []
};
const seed = { c1: { x: -1.27, y: -0.42, z: 0 }, c2: { x: 0, y: 0.35, z: 0.02 }, o3: { x: 1.2, y: -0.4, z: -0.01 } };

const line = (body: object) => JSON.stringify({ protocolVersion: Engine3DProtocolVersion, sessionId: "session", ...body });
const request = (type: Engine3DRequest["type"], body: object = {}) => line({ type, requestId: type, ...body });

function createSession(): string {
  const bonds = ethanol.bonds;
  return request("createSession", { input: {
    molfile: serializeEngine3dMolfile(ethanol), format: "molfile-v2000",
    atomIdByMolfileIndex: ethanol.atoms.map(atom => atom.id),
    graphSignature: createEngine3DGraphSignature({ atoms: ethanol.atoms, bonds }),
    bondSignature: createEngine3DBondSignature(bonds), coords3dByAtomId: seed
  } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(invoke).mockReset();
});

describe("the 3D engine without the native bridge", () => {
  it("runs a session in one module worker and never the native bridge", async () => {
    const names: string[] = [];
    vi.mocked(invoke).mockImplementation(async name => {
      names.push(name);
      if (name === "engine3d_status") return { available: true, source: "bundled", targetTriple: "x86_64-apple-darwin", logEnabled: true };
      throw new Error(`${name} reached the native bridge`);
    });
    const created: { url: string; options: unknown }[] = [];
    const nodeWorker = createEngine3dNodeWorkerFactory();
    vi.stubGlobal("Worker", function ModuleWorker(url: URL, options: unknown) {
      created.push({ url: String(url), options });
      return nodeWorker();
    });
    await readEngine3dSidecarStatus();

    const transport = createDefaultEngine3dTransport();
    expect(created).toHaveLength(0);
    const { handle, output } = await transport.start([createSession()], {});
    /** Each batch's lines, waiting past the send's own window for the engine's answer. */
    const answer = async (first: typeof output, requestId: string) => {
      const lines = [...first.stdoutLines];
      await vi.waitFor(async () => {
        lines.push(...(await transport.poll(handle)).stdoutLines);
        expect(lines.some(text => (JSON.parse(text) as { type: string; requestId: string }).type === "response" &&
          (JSON.parse(text) as { requestId: string }).requestId === requestId)).toBe(true);
      }, { timeout: 20_000 });
      return lines.map(text => JSON.parse(text) as { type: string; ok?: boolean; reason?: string });
    };
    const send = async (type: Engine3DRequest["type"], body: object) =>
      answer(await transport.send(handle, [request(type, body)]), type);

    expect((await answer(output, "createSession")).some(message => message.type === "response" && message.ok)).toBe(true);
    await send("beginDrag", { atomId: "o3" });
    await send("updateDrag", { atomId: "o3", target: { x: 1.6, y: 0.3, z: 0.4 } });
    const settled = await send("endDrag", { atomId: "o3" });
    expect(settled.some(message => message.reason === "settle")).toBe(true);
    await transport.stop(handle);

    // One worker, constructed as the one form Vite bundles a worker from.
    expect(created).toHaveLength(1);
    expect(created[0]!.url).toMatch(/\/engine3dWasm\/engine3dWorker\.ts$/);
    expect(created[0]!.options).toEqual({ type: "module" });
    // Status reads and the diagnostic lines that travel on the status command; nothing else.
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter(name => name !== "engine3d_status")).toEqual([]);
  }, 30_000);
});

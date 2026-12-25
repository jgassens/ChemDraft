// The conformer worker's hydrogens for an atom pull: they wait behind a Spin 3D generate, never ahead of
// one, go before speculative work, and a failure or a cancel is answered, never left hanging.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConformerWorkRequest, ConformerWorkResponse } from "./conformerWorker";

const engines = vi.hoisted(() => ({
  ensureRdkit: vi.fn(),
  rdkitGenerate: vi.fn(),
  placeHydrogens: vi.fn()
}));
vi.mock("./chemistry3d/protocol", () => ({ handleChemistry3dRequest: vi.fn() }));
vi.mock("./chemistry3d/hydrogens", () => ({ placeHydrogensOnShape: engines.placeHydrogens }));
vi.mock("@chemdraft/rdkit-adapter", () => ({
  ensureRdkit: engines.ensureRdkit,
  generate3DConformerProgressive: engines.rdkitGenerate
}));
vi.mock("@chemdraft/ocl-adapter", () => ({
  ensureOclResources: vi.fn(),
  generate3DConformerProgressive: vi.fn(),
  setOclResourcesUrl: vi.fn(),
  withOclConformerTrace: (_listener: unknown, run: () => Promise<unknown>) => run()
}));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./oclResources", () => ({ oclResourcesUrl: "test:ocl-resources" }));

let receive: (event: MessageEvent<ConformerWorkRequest>) => void;
const postMessage = vi.fn<(response: ConformerWorkResponse) => void>();
const send = (data: ConformerWorkRequest) => receive({ data } as MessageEvent<ConformerWorkRequest>);
const answers = () => postMessage.mock.calls.map(([response]) => response).filter(response => response.stage !== "trace");
const placement = { coords: new Float64Array(3), parents: [0] };

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  postMessage.mockClear();
  for (const mock of Object.values(engines)) mock.mockReset();
  engines.ensureRdkit.mockResolvedValue({});
  vi.stubGlobal("postMessage", postMessage);
  vi.stubGlobal("addEventListener", (type: string, listener: typeof receive) => {
    if (type === "message") receive = listener;
  });
  await import("./conformerWorker");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("conformer worker hydrogens", () => {
  it("places them after a queued generate and before a prefetch, with the molfile and shape given", async () => {
    const order: string[] = [];
    engines.rdkitGenerate.mockImplementation(async (input: { molfile: string }) => {
      order.push(`embed ${input.molfile}`);
      return { embedded: { originalAtomCount: 1, embed: { status: "ok" }, mapping: { coords3dByOriginalAtom: new Float64Array(3) }, warnings: [] } };
    });
    engines.placeHydrogens.mockImplementation((_rdkit: unknown, molfile: string) => {
      order.push(`hydrogens ${molfile}`);
      return placement;
    });
    const shape = Float64Array.from([1, 2, 3]);
    send({ kind: "place-hydrogens", id: 1, molfile: "pulled", shape });
    send({ kind: "generate", id: 2, molfile: "spun", originalAtomCount: 1, enginePreference: "rdkit", options: { optimize: "none" } });
    send({ kind: "prefetch", id: 3, molfile: "browsed", originalAtomCount: 1, enginePreference: "rdkit", options: { optimize: "none" } });
    send({ kind: "place-hydrogens", id: 4, molfile: "pulled again", shape });
    await vi.runAllTimersAsync();
    // The first was taken before anything else was queued; the second waited behind the generate only.
    expect(order).toEqual(["hydrogens pulled", "embed spun", "hydrogens pulled again", "embed browsed"]);
    expect(engines.placeHydrogens.mock.calls[0]!.slice(1)).toEqual(["pulled", shape]);
    expect(answers().filter(answer => answer.id === 1)).toEqual([{ id: 1, stage: "hydrogens", hydrogens: placement }]);
  });

  it("answers a failure with its message, and a cancel of a queued one with complete", async () => {
    engines.placeHydrogens.mockImplementation(() => { throw new Error("RDKit could not read the structure"); });
    engines.rdkitGenerate.mockResolvedValue({ embedded: { originalAtomCount: 1, embed: { status: "failed" }, mapping: { coords3dByOriginalAtom: new Float64Array(3) }, warnings: [] } });
    send({ kind: "generate", id: 1, molfile: "spun", originalAtomCount: 1, enginePreference: "rdkit", options: { optimize: "none" } });
    send({ kind: "place-hydrogens", id: 2, molfile: "pulled", shape: new Float64Array(3) });
    send({ kind: "place-hydrogens", id: 3, molfile: "dropped", shape: new Float64Array(3) });
    send({ kind: "cancel", id: 3 });
    await vi.runAllTimersAsync();
    expect(answers().filter(answer => answer.id !== 1)).toEqual([
      { id: 3, stage: "complete" },
      { id: 2, stage: "error", message: "RDKit could not read the structure" }
    ]);
    expect(engines.placeHydrogens).toHaveBeenCalledOnce();
  });

  it("lets a cancel free the queue while RDKit is still loading for one", async () => {
    // The load for the hydrogens never ends; the next generate's own does.
    engines.ensureRdkit.mockReturnValueOnce(new Promise(() => undefined));
    engines.rdkitGenerate.mockResolvedValue({ embedded: { originalAtomCount: 1, embed: { status: "failed" }, mapping: { coords3dByOriginalAtom: new Float64Array(3) }, warnings: [] } });
    send({ kind: "place-hydrogens", id: 1, molfile: "pulled", shape: new Float64Array(3) });
    send({ kind: "generate", id: 2, molfile: "spun", originalAtomCount: 1, enginePreference: "rdkit", options: { optimize: "none" } });
    await vi.runAllTimersAsync();
    expect(engines.rdkitGenerate).not.toHaveBeenCalled();
    send({ kind: "cancel", id: 1 });
    await vi.runAllTimersAsync();
    expect(engines.rdkitGenerate).toHaveBeenCalled();
    expect(engines.placeHydrogens).not.toHaveBeenCalled();
    expect(answers().find(answer => answer.id === 1)).toEqual({ id: 1, stage: "complete" });
  });
});

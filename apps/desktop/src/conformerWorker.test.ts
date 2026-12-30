import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConformerWorkRequest, ConformerWorkResponse } from "./conformerWorker";
import type { Spin3dEnginePreference } from "./spin3dSettings";
import type { Chemistry3dWorkRequest } from "./chemistry3d/protocol";

const engines = vi.hoisted(() => ({
  ensureRdkit: vi.fn(),
  rdkitGenerate: vi.fn(),
  ensureOclResources: vi.fn(),
  oclGenerate: vi.fn()
}));
const chemistryRequest = vi.hoisted(() => vi.fn());
vi.mock("./chemistry3d/protocol", () => ({ handleChemistry3dRequest: chemistryRequest }));

vi.mock("@chemdraft/rdkit-adapter", () => ({
  ensureRdkit: engines.ensureRdkit,
  generate3DConformerProgressive: engines.rdkitGenerate
}));
vi.mock("@chemdraft/ocl-adapter", () => ({
  ensureOclResources: engines.ensureOclResources,
  generate3DConformerProgressive: engines.oclGenerate,
  setOclResourcesUrl: vi.fn(),
  withOclConformerTrace: (_listener: unknown, run: () => Promise<unknown>) => run()
}));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./oclResources", () => ({ oclResourcesUrl: "test:ocl-resources" }));

let receive: (event: MessageEvent<ConformerWorkRequest | Chemistry3dWorkRequest>) => void;
const postMessage = vi.fn<(response: ConformerWorkResponse) => void>();

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  postMessage.mockClear();
  chemistryRequest.mockReset().mockResolvedValue(undefined);
  for (const mock of Object.values(engines)) mock.mockReset().mockResolvedValue(undefined);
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

function warmup(id: number, enginePreference: Spin3dEnginePreference): void {
  receive({ data: { kind: "warmup", id, enginePreference } } as MessageEvent<ConformerWorkRequest>);
}

describe("conformer worker warmup", () => {
  it("does no heavy work at startup, after idle timers, or after plugin jobs without a warmup request", async () => {
    const expectIdle = () => {
      for (const mock of Object.values(engines)) expect(mock).not.toHaveBeenCalled();
      expect(postMessage).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    };
    await vi.runAllTimersAsync();
    expectIdle();
    for (const method of ["embed3d", "minimize3d", "flatten3d"] as const) {
      receive({ data: { kind: "chemistry3d", id: 1, job: { method, request: {} } } } as MessageEvent<Chemistry3dWorkRequest>);
      await vi.runAllTimersAsync();
      expectIdle();
    }
    expect(chemistryRequest).toHaveBeenCalledTimes(3);
    warmup(2, "openchemlib");
    await vi.runAllTimersAsync();
    expect(engines.oclGenerate).toHaveBeenCalledOnce();
  });

  it("never turns unrelated messages into speculative warmup work", async () => {
    for (const kind of ["chemdraft-worker-profile-request", "unknown", undefined]) {
      receive({ data: { kind, id: 3 } } as MessageEvent<ConformerWorkRequest>);
    }
    await vi.runAllTimersAsync();
    for (const mock of Object.values(engines)) expect(mock).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not cache-hit identical coordinates minimized with the opposite interfragment flag", async () => {
    const { refinementKeyFor } = await import("./conformerWorkerShared");
    const off = { optimize: "mmff94s" as const, maxMinimiseIterations: 1000, ignoreInterfragInteractions: true };
    const on = { ...off, ignoreInterfragInteractions: false };
    const memo = new Map([[refinementKeyFor(off, 2, "rdkit-wasm"), [0, 0, 0, 1, 0, 0]]]);
    expect(memo.has(refinementKeyFor(on, 2, "rdkit-wasm"))).toBe(false);
    expect(refinementKeyFor({ ...off, ignoreInterfragInteractions: undefined }, 2, "rdkit-wasm"))
      .toBe(refinementKeyFor(off, 2, "rdkit-wasm"));
    const result = { originalAtomCount: 2, embed: { status: "ok" }, warnings: [], forceField: { status: "converged" } };
    engines.rdkitGenerate.mockResolvedValue({ embedded: result, refineFromEmbedded: () => result });
    for (const [i, options] of [off, off, on].entries()) {
      receive({ data: { kind: "generate", id: i + 1, molfile: "identical-input-geometry", originalAtomCount: 2,
        enginePreference: "rdkit", options } } as MessageEvent<ConformerWorkRequest>);
      await vi.runAllTimersAsync();
    }
    expect(engines.rdkitGenerate).toHaveBeenCalledTimes(2);
    expect(engines.rdkitGenerate.mock.calls.map(call => call[1].ignoreInterfragInteractions)).toEqual([true, false]);
    const cache = postMessage.mock.calls.map(([response]) => response).filter(response => response.trace?.stage === "worker.cache");
    expect(cache.map(response => response.trace?.cacheStatus)).toEqual(["miss", "hit", "miss"]);
  });
  it("warms only OpenChemLib when it is the preferred engine", async () => {
    warmup(1, "openchemlib");
    await vi.runAllTimersAsync();

    expect(engines.ensureRdkit).not.toHaveBeenCalled();
    expect(engines.rdkitGenerate).not.toHaveBeenCalled();
    expect(engines.ensureOclResources).toHaveBeenCalledOnce();
    expect(engines.oclGenerate).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledWith({ id: 1, stage: "warmed" });
  });

  it.each(["auto", "rdkit"] as const)("warms RDKit and the OCL fallback for %s", async (preference) => {
    warmup(1, preference);
    await vi.runAllTimersAsync();

    expect(engines.ensureRdkit).toHaveBeenCalledOnce();
    expect(engines.rdkitGenerate).toHaveBeenCalledWith(
      { molfile: expect.any(String) }, { optimize: "none" }
    );
    expect(engines.oclGenerate).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledWith({ id: 1, stage: "warmed" });
  });

  it.each([
    ["openchemlib", "auto"],
    ["auto", "openchemlib"]
  ] as const)("keeps queued warmups for %s then %s", async (older, newer) => {
    let finishResources!: () => void;
    engines.ensureOclResources.mockImplementationOnce(() => new Promise<void>((resolve) => {
      finishResources = resolve;
    }));
    warmup(1, "openchemlib");
    await vi.waitFor(() => expect(engines.ensureOclResources).toHaveBeenCalledOnce());

    warmup(2, older);
    warmup(3, newer);
    finishResources();
    await vi.runAllTimersAsync();

    const completed = postMessage.mock.calls.map(([response]) => response)
      .filter((response) => response.stage === "warmed");
    expect(completed).toEqual([
      { id: 1, stage: "warmed" },
      { id: 2, stage: "warmed" },
      { id: 3, stage: "warmed" }
    ]);
    expect(engines.ensureRdkit).toHaveBeenCalledOnce();
    expect(engines.rdkitGenerate).toHaveBeenCalledOnce();
    expect(engines.oclGenerate).toHaveBeenCalledTimes(3);
  });
});

describe("conformer worker started signal", () => {
  function generate(id: number, molfile: string): void {
    receive({ data: {
      kind: "generate", id, molfile, originalAtomCount: 2,
      enginePreference: "rdkit", options: { optimize: "none" }
    } } as MessageEvent<ConformerWorkRequest>);
  }

  const stagesFor = (id: number) => postMessage.mock.calls.map(([response]) => response)
    .filter((response) => response.id === id && response.stage !== "trace")
    .map((response) => response.stage);

  it("posts started before a generate's embedded stage, and never for a cancelled queued job", async () => {
    const embedded = { originalAtomCount: 2, embed: { status: "ok" }, mapping: { coords3dByOriginalAtom: new Float64Array(6) }, warnings: [] };
    let finishFirst!: () => void;
    engines.rdkitGenerate
      .mockImplementationOnce(() => new Promise((resolve) => {
        finishFirst = () => resolve({ embedded, refineFromEmbedded: () => embedded });
      }))
      .mockResolvedValue({ embedded, refineFromEmbedded: () => embedded });

    generate(1, "running");
    await vi.waitFor(() => expect(engines.rdkitGenerate).toHaveBeenCalledOnce());
    generate(2, "queued");
    receive({ data: { kind: "cancel", id: 2 } } as MessageEvent<ConformerWorkRequest>);
    finishFirst();
    await vi.runAllTimersAsync();

    expect(stagesFor(1)).toEqual(["started", "embedded", "complete"]);
    // The dropped job ends with a terminal "complete" so the client can forget it.
    expect(stagesFor(2)).toEqual(["complete"]);
    expect(engines.rdkitGenerate).toHaveBeenCalledOnce();
  });

  it("does not post started for a prefetch", async () => {
    const embedded = { originalAtomCount: 2, embed: { status: "ok" }, mapping: { coords3dByOriginalAtom: new Float64Array(6) }, warnings: [] };
    engines.rdkitGenerate.mockResolvedValue({ embedded, refineFromEmbedded: () => embedded });
    receive({ data: { kind: "prefetch", id: 5, molfile: "prefetched", originalAtomCount: 2, enginePreference: "rdkit" } } as MessageEvent<ConformerWorkRequest>);
    await vi.runAllTimersAsync();
    expect(engines.rdkitGenerate).toHaveBeenCalledOnce();
    expect(stagesFor(5)).toEqual([]);
  });

  it("posts started on the cache-hit generate path too", async () => {
    const embedded = { originalAtomCount: 2, embed: { status: "ok" }, mapping: { coords3dByOriginalAtom: new Float64Array(6) }, warnings: [] };
    engines.rdkitGenerate.mockResolvedValue({ embedded, refineFromEmbedded: () => embedded });
    generate(1, "cached");
    await vi.runAllTimersAsync();
    generate(2, "cached");
    await vi.runAllTimersAsync();

    expect(engines.rdkitGenerate).toHaveBeenCalledOnce();
    const cache = postMessage.mock.calls.map(([response]) => response)
      .filter((response) => response.id === 2 && response.trace?.stage === "worker.cache");
    expect(cache.map((response) => response.trace?.cacheStatus)).toEqual(["hit"]);
    expect(stagesFor(2)).toEqual(["started", "embedded", "complete"]);
  });
});

describe("conformer worker, a request that allows only RDKit", () => {
  const ok = { originalAtomCount: 2, embed: { status: "ok" }, mapping: { coords3dByOriginalAtom: new Float64Array(6) }, warnings: [] };
  const failedEmbed = { ...ok, embed: { status: "failed", failureReason: "RDKit ETKDG embedding found no conformer (or timed out)" } };
  const rdkitFails = () => engines.rdkitGenerate.mockResolvedValue({ embedded: failedEmbed });
  const oclSucceeds = () => engines.oclGenerate.mockResolvedValue({ embedded: ok, refineFromEmbedded: () => ok });

  function generate(id: number, molfile: string, enginePreference: Spin3dEnginePreference, fallback?: false): void {
    receive({ data: {
      kind: "generate", id, molfile, originalAtomCount: 2, enginePreference,
      options: { optimize: "none", ...(fallback === undefined ? {} : { fallback }) }
    } } as MessageEvent<ConformerWorkRequest>);
  }
  /** What the client was told of request `id` at its embedded stage. */
  const embeddedFor = (id: number) => postMessage.mock.calls.map(([response]) => response)
    .find(response => response.id === id && response.stage === "embedded")?.result;

  it("answers a failed RDKit embed as failed at once, with no OpenChemLib embed", async () => {
    rdkitFails();
    oclSucceeds();
    generate(1, "zinc", "auto", false);
    await vi.runAllTimersAsync();
    expect(engines.oclGenerate).not.toHaveBeenCalled();
    expect(embeddedFor(1)?.embed).toEqual(failedEmbed.embed);
  });

  it("asks RDKit for the random-coordinates retry, and a request without the option does not", async () => {
    rdkitFails();
    generate(1, "zinc", "auto", false);
    await vi.runAllTimersAsync();
    expect(engines.rdkitGenerate.mock.calls[0]?.[1]).toMatchObject({ retryRandomCoords: true });
    generate(2, "plain", "auto");
    await vi.runAllTimersAsync();
    expect(engines.rdkitGenerate.mock.calls[1]?.[1]).not.toHaveProperty("retryRandomCoords");
  });

  it("without the option still falls back to OpenChemLib, as always", async () => {
    rdkitFails();
    oclSucceeds();
    generate(1, "plain", "auto");
    await vi.runAllTimersAsync();
    expect(engines.oclGenerate).toHaveBeenCalledOnce();
    expect(embeddedFor(1)?.embed.status).toBe("ok");
  });

  it("answers as failed, with no engine run, when RDKit is unavailable or OpenChemLib is chosen", async () => {
    oclSucceeds();
    engines.ensureRdkit.mockRejectedValue(new Error("no wasm"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    generate(1, "unavailable", "auto", false);
    await vi.runAllTimersAsync();
    expect(embeddedFor(1)?.embed).toEqual({ status: "failed", failureReason: "RDKit is unavailable" });
    generate(2, "forced", "openchemlib", false);
    await vi.runAllTimersAsync();
    expect(embeddedFor(2)?.embed.status).toBe("failed");
    expect(engines.oclGenerate).not.toHaveBeenCalled();
    // The same molfile without the option is embedded by OpenChemLib, now that RDKit is known to be unavailable.
    generate(3, "unavailable", "auto");
    await vi.runAllTimersAsync();
    expect(engines.oclGenerate).toHaveBeenCalledOnce();
    expect(embeddedFor(3)?.embed.status).toBe("ok");
  });

  it("is not served a cached shape that OpenChemLib made after RDKit failed", async () => {
    rdkitFails();
    oclSucceeds();
    generate(1, "kept", "auto");
    await vi.runAllTimersAsync();
    expect(engines.oclGenerate).toHaveBeenCalledOnce();
    // Another request for the same molecule takes the kept shape, as before; the RDKit-only one does not.
    generate(2, "kept", "auto");
    await vi.runAllTimersAsync();
    expect(embeddedFor(2)?.embed.status).toBe("ok");
    expect(engines.rdkitGenerate).toHaveBeenCalledOnce();
    generate(3, "kept", "auto", false);
    await vi.runAllTimersAsync();
    expect(engines.rdkitGenerate).toHaveBeenCalledTimes(2);
    expect(engines.oclGenerate).toHaveBeenCalledOnce();
    expect(embeddedFor(3)?.embed.status).toBe("failed");
  });
});

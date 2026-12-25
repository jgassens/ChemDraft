// The client's hydrogens for an atom pull: placed, failed, dropped by the caller's signal or a timeout,
// and failed over by a crash. Neither a drop nor a timeout stops the shared worker.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConformerWorkerClient, HYDROGENS_TIMEOUT_MS } from "./conformerClient";
import type { ConformerWorkRequest, ConformerWorkResponse } from "./conformerWorker";

class FakeWorker {
  readonly posted: ConformerWorkRequest[] = [];
  private readonly listeners = new Map<string, ((event: { data?: ConformerWorkResponse }) => void)[]>();
  terminated = false;
  addEventListener(type: string, listener: (event: { data?: ConformerWorkResponse }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener() {}
  postMessage(message: ConformerWorkRequest) { this.posted.push(message); }
  terminate() { this.terminated = true; }
  emit(type: string, data?: ConformerWorkResponse) { (this.listeners.get(type) ?? []).forEach(listener => listener({ data })); }
}

const placement = { coords: Float64Array.from([0, 0, 1]), parents: [0], addedPerAtom: [1] };

afterEach(() => vi.useRealTimers());

function setUp() {
  const worker = new FakeWorker();
  const client = createConformerWorkerClient(() => worker as unknown as Worker)!;
  return { worker, client };
}

describe("conformer client hydrogens", () => {
  it("sends the molfile and shape, and resolves with the placement", async () => {
    const { worker, client } = setUp();
    const shape = Float64Array.from([1, 2, 3]);
    const placed = client.placeHydrogens("pulled", shape);
    const request = worker.posted.at(-1)!;
    expect(request).toMatchObject({ kind: "place-hydrogens", molfile: "pulled", shape });
    worker.emit("message", { id: request.id, stage: "hydrogens", hydrogens: placement });
    await expect(placed).resolves.toEqual({ status: "placed", placement });
  });

  it("fails with the worker's message, and on a crash", async () => {
    const { worker, client } = setUp();
    const failed = client.placeHydrogens("pulled", new Float64Array(3));
    worker.emit("message", { id: worker.posted.at(-1)!.id, stage: "error", message: "RDKit could not read the structure" });
    await expect(failed).resolves.toEqual({ status: "failed", message: "RDKit could not read the structure" });
    const crashed = client.placeHydrogens("pulled", new Float64Array(3));
    worker.emit("error");
    await expect(crashed).resolves.toEqual({ status: "failed", message: "conformer worker crashed" });
  });

  it("is dropped by the signal or a timeout, the worker kept and later answers ignored", async () => {
    vi.useFakeTimers();
    const { worker, client } = setUp();
    const view = new AbortController();
    const dropped = client.placeHydrogens("pulled", new Float64Array(3), view.signal);
    const id = worker.posted.at(-1)!.id;
    view.abort();
    await expect(dropped).resolves.toEqual({ status: "cancelled" });
    expect(worker.posted.at(-1)).toEqual({ kind: "cancel", id });
    worker.emit("message", { id, stage: "hydrogens", hydrogens: placement });

    const slow = client.placeHydrogens("pulled", new Float64Array(3));
    vi.advanceTimersByTime(HYDROGENS_TIMEOUT_MS);
    await expect(slow).resolves.toEqual({ status: "failed", message: "placing hydrogens took too long" });
    expect(worker.terminated).toBe(false);

    const closed = new AbortController();
    closed.abort();
    await expect(client.placeHydrogens("pulled", new Float64Array(3), closed.signal)).resolves.toEqual({ status: "cancelled" });
  });
});

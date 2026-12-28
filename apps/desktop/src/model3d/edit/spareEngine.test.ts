// The window's spare engine worker for the 3D editing try-out, on fake workers that run the real worker core: made
// once and only when wanted, handed out once to an edit's transport (whose own `init` the core ignores), the next
// made only after the edit, never two, and thrown away with the last editor, after a minute, on an error, a `fatal`
// or changed switches. Without a spare an edit's transport starts a worker as before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine3dTransport } from "../../engine3dSidecar";
import {
  createEngine3dWorkerCore, type Engine3dWorkerCore, type Engine3dWorkerRequest, type Engine3dWorkerSession
} from "../../engine3dWasm/engine3dWorkerCore";
import { createSpareEngines, SPARE_IDLE_MS, SPARE_RETRY_MS } from "./spareEngine";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const session = (): Engine3dWorkerSession => ({
  handle: line => [`{"echo":${line}}`],
  takeDiagnostics: () => "",
  dispose: () => {}
});

/** A worker running the real core in-process; its module loads when `load` says. */
class FakeWorker extends EventTarget {
  readonly posted: Engine3dWorkerRequest[] = [];
  terminated = false;
  private readonly core: Engine3dWorkerCore;
  constructor(load: () => Promise<Engine3dWorkerSession>) {
    super();
    this.core = createEngine3dWorkerCore({
      createSession: load,
      post: data => void Promise.resolve().then(() => {
        if (!this.terminated) this.dispatchEvent(Object.assign(new Event("message"), { data }));
      })
    });
  }
  postMessage(message: Engine3dWorkerRequest) {
    this.posted.push(message);
    if (!this.terminated) void Promise.resolve().then(() => this.core.receive(message));
  }
  terminate() { this.terminated = true; }
  crash() { this.dispatchEvent(Object.assign(new Event("error"), { message: "boom" })); }
}

function harness() {
  const workers: FakeWorker[] = [];
  let load = async () => session();
  let switches: Record<string, string> = { AVOGADRO_A: "1" };
  const frames = new Set<() => void>();
  const spares = createSpareEngines({
    createWorker: () => {
      const worker = new FakeWorker(() => load());
      workers.push(worker);
      return worker as unknown as Worker;
    },
    switches: () => switches,
    afterFrame: run => {
      frames.add(run);
      return () => frames.delete(run);
    }
  });
  return {
    spares, workers,
    frame: () => { const due = [...frames]; frames.clear(); due.forEach(run => run()); },
    pendingFrames: () => frames.size,
    setLoad: (next: () => Promise<Engine3dWorkerSession>) => { load = next; },
    setSwitches: (next: Record<string, string>) => { switches = next; }
  };
}

const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
const live = (h: ReturnType<typeof harness>) => h.workers.filter(worker => !worker.terminated);

/** One edit's session on `transport`, answered and ended as `engineShape` ends it. */
async function edit(transport: Engine3dTransport) {
  const { handle, output } = await transport.start(['{"type":"start"}'], {});
  await transport.stop(handle);
  return output;
}

describe("the 3D editing try-out's spare engine", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("makes no worker until one is wanted, then one after the frame, with the default transport's init", () => {
    const h = harness();
    const lease = h.spares.join();
    h.frame();
    expect(h.workers).toHaveLength(0);
    lease.want(() => true);
    expect(h.workers).toHaveLength(0);
    h.frame();
    expect(h.workers).toHaveLength(1);
    expect(h.workers[0]!.posted).toEqual([{ kind: "init", env: { AVOGADRO_A: "1" } }]);
    lease.want(() => true);
    h.frame();
    expect(h.workers).toHaveLength(1);
    lease.end();
  });

  it("hands the spare out once, still loading, with every answer, and makes the next only after the edit", async () => {
    const h = harness();
    let loaded!: () => void;
    h.setLoad(() => new Promise(resolve => { loaded = () => resolve(session()); }));
    const lease = h.spares.join();
    let quiet = true;
    lease.want(() => quiet);
    h.frame();
    const spare = h.workers[0]!;
    quiet = false;
    const started = lease.transport().start(['{"type":"start"}'], {});
    await flush();
    // The spare itself, not a new worker; the transport's own init is ignored by the core.
    expect(h.workers).toEqual([spare]);
    expect(spare.posted.map(message => message.kind)).toEqual(["init", "init", "lines"]);
    loaded();
    const { handle, output } = await started;
    expect(output.stdoutLines).toEqual(['{"echo":{"type":"start"}}']);
    expect(output.exited).toBe(false);
    // While the edit runs nothing new is made, even when asked.
    lease.want(() => quiet);
    h.frame();
    expect(h.workers).toHaveLength(1);
    await lease.transport().stop(handle);
    expect(spare.terminated).toBe(true);
    quiet = true;
    lease.want(() => quiet);
    vi.advanceTimersByTime(SPARE_RETRY_MS);
    h.frame();
    expect(h.workers).toHaveLength(2);
    expect(live(h)).toHaveLength(1);
    lease.end();
  });

  it("gives two edits in a row the spare, then a worker of its own, each ended", async () => {
    const h = harness();
    const lease = h.spares.join();
    lease.want(() => true);
    h.frame();
    expect((await edit(lease.transport())).stdoutLines).toHaveLength(1);
    expect((await edit(lease.transport())).stdoutLines).toHaveLength(1);
    expect(h.workers).toHaveLength(2);
    expect(live(h)).toHaveLength(0);
    lease.end();
  });

  it("keeps at most one spare for all the models of the window, until the last editor ends", () => {
    const h = harness();
    const [a, b] = [h.spares.join(), h.spares.join()];
    a.want(() => true);
    b.want(() => true);
    h.frame();
    a.want(() => true);
    h.frame();
    expect(h.workers).toHaveLength(1);
    a.end();
    expect(live(h)).toHaveLength(1);
    b.end();
    expect(live(h)).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.pendingFrames()).toBe(0);
  });

  it("waits while another model's editor or engine works", () => {
    const h = harness();
    const [a, b] = [h.spares.join(), h.spares.join()];
    let bQuiet = false;
    b.want(() => bQuiet);
    a.want(() => true);
    h.frame();
    expect(h.workers).toHaveLength(0);
    vi.advanceTimersByTime(SPARE_RETRY_MS);
    h.frame();
    expect(h.workers).toHaveLength(0);
    bQuiet = true;
    vi.advanceTimersByTime(SPARE_RETRY_MS);
    h.frame();
    expect(h.workers).toHaveLength(1);
    a.end();
    b.end();
  });

  it("leaves nothing behind when the editor ends before the frame, or while waiting to be quiet", () => {
    const h = harness();
    const lease = h.spares.join();
    lease.want(() => true);
    lease.end();
    h.frame();
    expect(h.workers).toHaveLength(0);
    const again = h.spares.join();
    again.want(() => false);
    h.frame();
    again.end();
    vi.advanceTimersByTime(SPARE_IDLE_MS * 2);
    h.frame();
    expect(h.workers).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    // An ended lease wants nothing more.
    again.want(() => true);
    h.frame();
    expect(h.workers).toHaveLength(0);
  });

  it("throws the spare away after a minute without an edit; pointing again makes one", async () => {
    const h = harness();
    const lease = h.spares.join();
    lease.want(() => true);
    h.frame();
    vi.advanceTimersByTime(SPARE_IDLE_MS - 1);
    expect(live(h)).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(live(h)).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    lease.want(() => true);
    h.frame();
    expect(live(h)).toHaveLength(1);
    // An edit starts the minute again.
    vi.advanceTimersByTime(SPARE_IDLE_MS / 2);
    await edit(lease.transport());
    lease.want(() => true);
    h.frame();
    vi.advanceTimersByTime(SPARE_IDLE_MS - 1);
    expect(live(h)).toHaveLength(1);
    lease.end();
  });

  it.each(["an error", "a fatal"] as const)("throws away a spare that reports %s, and the edit starts its engine as now", async how => {
    const h = harness();
    if (how === "a fatal") h.setLoad(async () => { throw new Error("no module"); });
    const lease = h.spares.join();
    lease.want(() => true);
    h.frame();
    const spare = h.workers[0]!;
    if (how === "an error") spare.crash();
    await flush();
    expect(spare.terminated).toBe(true);
    // No new spare before an edit has run, so that pointing does not loop on a failing module.
    lease.want(() => true);
    h.frame();
    expect(h.workers).toHaveLength(1);
    h.setLoad(async () => session());
    const output = await edit(lease.transport());
    expect(h.workers).toHaveLength(2);
    expect(h.workers[1]!.posted[0]).toEqual({ kind: "init", env: { AVOGADRO_A: "1" } });
    expect(output.stdoutLines).toEqual(['{"echo":{"type":"start"}}']);
    lease.want(() => true);
    h.frame();
    expect(h.workers).toHaveLength(3);
    lease.end();
  });

  it("throws the spare away when the engine switches changed since it was made", async () => {
    const h = harness();
    const lease = h.spares.join();
    lease.want(() => true);
    h.frame();
    h.setSwitches({ AVOGADRO_A: "2" });
    await edit(lease.transport());
    expect(h.workers[0]!.terminated).toBe(true);
    expect(h.workers[0]!.posted).toHaveLength(1);
    expect(h.workers[1]!.posted[0]).toEqual({ kind: "init", env: { AVOGADRO_A: "2" } });
    lease.end();
  });

  it("starts each edit's worker as before when no spare was ever wanted", async () => {
    const h = harness();
    const lease = h.spares.join();
    const output = await edit(lease.transport());
    expect(output.stdoutLines).toHaveLength(1);
    expect(h.workers).toHaveLength(1);
    expect(h.workers[0]!.posted.map(message => message.kind)).toEqual(["init", "lines"]);
    lease.end();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("makes no spare, and does not try again at each pointing, when no worker can be made", () => {
    let made = 0;
    const frames: (() => void)[] = [];
    const spares = createSpareEngines({
      createWorker: () => { made += 1; throw new Error("no workers here"); },
      afterFrame: run => { frames.push(run); return () => {}; }
    });
    const lease = spares.join();
    lease.want(() => true);
    frames.splice(0).forEach(run => run());
    lease.want(() => true);
    frames.splice(0).forEach(run => run());
    expect(made).toBe(1);
    expect(spares.spare).toBeUndefined();
    lease.end();
  });
});

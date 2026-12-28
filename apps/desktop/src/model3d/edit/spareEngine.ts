/**
 * One spare engine worker for the 3D editing try-out, made ahead and already sent its `init`, so that an edit's
 * first session skips loading the module (about 80 ms of a click). The worker core ignores a second `init` once
 * loading has begun, so the transport's `workerFactory` can hand the spare out as it is; each edit still has a
 * worker and a session of its own. At most one spare exists for the whole window, only while an editor holds a
 * lease, never made while an engine works, and gone after a minute without an edit.
 */
import { createDefaultEngine3dTransport, engine3dSwitchesFromShell, type Engine3dTransport } from "../../engine3dSidecar";
import { createEngine3dModuleWorker } from "../../engine3dWasm/engine3dModuleHost";
import type { EditSpare } from "./editEngine";

export const SPARE_IDLE_MS = 60_000;
/** How often a spare waiting for the engines to be quiet looks again. */
export const SPARE_RETRY_MS = 250;

export interface SpareEngineOptions {
  createWorker?: () => Worker;
  switches?: () => Record<string, string>;
  /** Runs `run` after the next frame is drawn; returns a cancel. */
  afterFrame?: (run: () => void) => () => void;
}

/** What one editor holds: its `transport` for every session, and when a spare is wanted. */
export interface SpareLease extends EditSpare {
  transport(): Engine3dTransport;
}

interface Spare { worker: Worker; switches: Record<string, string>; failed: boolean; unlisten(): void }

function afterNextFrame(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (typeof requestAnimationFrame !== "function") {
    timer = setTimeout(run, 16);
    return () => clearTimeout(timer);
  }
  // A frame, then a task: the worker is made after the paint, not before it.
  const frame = requestAnimationFrame(() => { timer = setTimeout(run, 0); });
  return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
}

const sameSwitches = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);

export function createSpareEngines({
  createWorker = createEngine3dModuleWorker, switches = engine3dSwitchesFromShell, afterFrame = afterNextFrame
}: SpareEngineOptions = {}) {
  /** Each lease's word on whether its editor and model are quiet (no edit, no engine working). */
  const leases = new Map<object, () => boolean>();
  let spare: Spare | undefined;
  let scheduled: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  // A spare failed, or the factory threw: none again until an edit has run, so that pointing does not loop on it.
  let resting = false;

  const throwAway = () => {
    const gone = spare;
    spare = undefined;
    if (!gone) return;
    gone.unlisten();
    try { gone.worker.terminate(); } catch { /* already gone */ }
  };
  const stop = () => {
    throwAway();
    scheduled?.();
    scheduled = undefined;
    clearTimeout(retry);
    clearTimeout(idle);
    retry = idle = undefined;
  };
  const armIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(stop, SPARE_IDLE_MS);
  };

  const make = () => {
    scheduled = undefined;
    if (spare || resting || !leases.size) return;
    if ([...leases.values()].some(quiet => !quiet())) {
      retry ??= setTimeout(() => { retry = undefined; schedule(); }, SPARE_RETRY_MS);
      return;
    }
    const env = { ...switches() };
    let worker: Worker;
    try {
      worker = createWorker();
    } catch {
      resting = true;
      return;
    }
    const made: Spare = { worker, switches: env, failed: false, unlisten: () => {} };
    // Before the hand-over a sound worker says nothing: any message is a `fatal`, and the spare is never handed out.
    const failed = () => {
      made.failed = true;
      if (spare === made) { throwAway(); resting = true; }
    };
    worker.addEventListener("message", failed);
    worker.addEventListener("error", failed);
    worker.addEventListener("messageerror", failed);
    made.unlisten = () => {
      worker.removeEventListener("message", failed);
      worker.removeEventListener("error", failed);
      worker.removeEventListener("messageerror", failed);
    };
    spare = made;
    try {
      worker.postMessage({ kind: "init", env });
    } catch {
      failed();
    }
  };
  const schedule = () => {
    if (spare || scheduled || retry || resting || !leases.size) return;
    if (!idle) armIdle();
    scheduled = afterFrame(make);
  };

  /** The spare, when it is sound and its `init` carried today's switches; otherwise none and it goes. */
  const take = (): Worker | undefined => {
    const given = spare;
    if (!given) return undefined;
    spare = undefined;
    given.unlisten();
    if (given.failed || !sameSwitches(given.switches, switches())) {
      try { given.worker.terminate(); } catch { /* already gone */ }
      return undefined;
    }
    return given.worker;
  };

  return {
    join(): SpareLease {
      let ended = false;
      const lease: SpareLease = {
        want(quiet) {
          if (ended) return;
          leases.set(lease, quiet);
          schedule();
        },
        transport() {
          // An edit runs: a minute without one starts again from here.
          resting = false;
          if (idle) armIdle();
          return createDefaultEngine3dTransport(() => take() ?? createWorker(), switches);
        },
        end() {
          ended = true;
          leases.delete(lease);
          if (!leases.size) { stop(); resting = false; }
        }
      };
      return lease;
    },
    /** For tests: whether a spare exists now. */
    get spare(): Worker | undefined { return spare?.worker; }
  };
}

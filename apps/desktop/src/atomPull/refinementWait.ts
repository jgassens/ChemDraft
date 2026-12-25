/**
 * Waits until the conformer refinement of the shape on screen has ended, without stopping it: its engine work
 * can't be interrupted, and stopping it would terminate the worker the pull needs for its hydrogens.
 */
import { getConformerWorkerClient } from "../conformerClient";

/** How long to wait before queuing behind the refinement again, after a try that came back without an answer. */
const RETRY_MS = 250;

/** A methane: a job whose only purpose is to be answered after what the worker is doing now. */
const BEHIND_MOLFILE = [
  "", "  ChemDraft", "", "  1  0  0  0  0  0  0  0  0  0999 V2000",
  "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0", "M  END", ""
].join("\n");

/**
 * True once the conformer worker has answered a job queued behind its current one. The worker runs one job at a
 * time and a refinement is part of its generate, so the refinement has ended then: refined, failed or skipped
 * (the last two reach no handler of the window). False when no answer came in time.
 */
export async function conformerWorkerPassed(signal: AbortSignal): Promise<boolean> {
  const client = getConformerWorkerClient();
  if (!client) return false;
  return (await client.placeHydrogens(BEHIND_MOLFILE, Float64Array.of(0, 0, 0), signal)).status === "placed";
}

export interface RefinementWait {
  /** A refinement of the shape on screen is still out, as far as the window knows. */
  refining(): boolean;
  /** Resolves at the window's next word about a refinement, and when the wait is given up. */
  told(): Promise<void>;
  /** `conformerWorkerPassed`, or a test's own. */
  passed(signal: AbortSignal): Promise<boolean>;
  signal: AbortSignal;
}

/** Resolves when the refinement has ended or `signal` aborts; leaves no job and no timer behind. */
export async function refinementEnded({ refining, told, passed, signal }: RefinementWait): Promise<void> {
  while (!signal.aborted && refining()) {
    const round = new AbortController();
    const stop = () => round.abort();
    signal.addEventListener("abort", stop);
    const behind = passed(round.signal).catch(() => false)
      .then(done => done || pause(RETRY_MS, round.signal).then(() => false));
    const ended = await Promise.race([told().then(() => false), behind]);
    round.abort();
    signal.removeEventListener("abort", stop);
    if (ended) return;
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

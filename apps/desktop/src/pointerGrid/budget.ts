/**
 * The full grid's time and memory budget, kept in one place (no imports: the dedicated vitest config reads it too).
 * Measured on the development machine (Apple silicon, 4 workers), see README.md; the numbers below leave room for a
 * slower machine and are enforced: a shard that outlives `SHARD_TIMEOUT_MS` fails, and a whole run that outlives
 * `FOLDER_BUDGET_MS` fails after it finishes (budgetReporter.ts).
 */
const onCi = Boolean(process.env.CI);

/** One shard (one drawing's half of the tools, the ring pass, the after-change run or the selection run). */
export const SHARD_TIMEOUT_MS = 300_000 * (onCi ? 2 : 1);

/** The whole folder at `--maxWorkers=4`: measured about 5 minutes; a slower shared CI host is allowed twice as long.
 * `POINTER_GRID_BUDGET_MS` replaces it for one run (to show that a run over budget fails). */
export const FOLDER_BUDGET_MS = Number(process.env.POINTER_GRID_BUDGET_MS) || 600_000 * (onCi ? 2 : 1);

/** Each worker's old-space heap limit. A shard peaked near 3.6 GB without a limit; with one the collector works harder
 * before the heap grows. It limits only the JavaScript heap, not the worker's whole memory. */
export const WORKER_HEAP_MB = 3072;

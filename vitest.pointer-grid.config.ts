import { configDefaults, defineConfig } from "vitest/config";
import root from "./vitest.config";
import { SHARD_TIMEOUT_MS, WORKER_HEAP_MB } from "./apps/desktop/src/pointerGrid/budget";

/**
 * The full pointer grid: every drawing, every tool, the ring pass, the after-change run and the selection run, with the
 * harness's own tests. The root config leaves the heavy shards out of the ordinary run; this one takes the whole folder.
 * `pnpm test:pointer-grid` (four workers). See apps/desktop/src/pointerGrid/README.md for what it records, how long it
 * takes and when it must run.
 *
 * The root config's aliases, defines and setup file are kept; its include and exclude are replaced, not merged.
 */
export default defineConfig({
  ...root,
  test: {
    ...root.test,
    include: ["apps/desktop/src/pointerGrid/**/*.test.ts", "apps/desktop/src/pointerGrid/**/*.test.tsx"],
    exclude: [...configDefaults.exclude],
    // One shard is one test; its time limit is the shard's.
    testTimeout: SHARD_TIMEOUT_MS,
    hookTimeout: SHARD_TIMEOUT_MS,
    // The whole run's time limit is enforced by the reporter (a shard that passes slowly still fails the run).
    reporters: ["default", "./apps/desktop/src/pointerGrid/budgetReporter.ts"],
    pool: "forks",
    poolOptions: { forks: { execArgv: [`--max-old-space-size=${WORKER_HEAP_MB}`] } }
  }
});

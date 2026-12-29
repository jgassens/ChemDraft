/**
 * The split between the ordinary run and the full grid: every heavy shard file is left out of the root config and taken
 * by the dedicated one, the fast case and the unit tests stay in the root one, and `pnpm test:pointer-grid` runs the
 * dedicated config with four workers.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import root from "../../../../vitest.config";
import dedicated from "../../../../vitest.pointer-grid.config";
import { FOLDER_BUDGET_MS, SHARD_TIMEOUT_MS, WORKER_HEAP_MB } from "./budget";
import { pointerGridDrawings } from "./drawings";
import { GRID_PARTS, RING_DRAWINGS } from "./tools";

const folder = dirname(fileURLToPath(import.meta.url));
const repository = join(folder, "..", "..", "..", "..");
const relative = (file: string) => `apps/desktop/src/pointerGrid/${file}`;
/** A glob as the configs here use them: `**` is any run of directories, `*` any run of characters but "/". */
const matches = (pattern: string, path: string) => {
  const source = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*\*\//g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, "(?:.*/)?");
  return new RegExp(`^${source}$`).test(path);
};
const anyMatches = (patterns: readonly string[] | undefined, path: string) => (patterns ?? []).some(pattern => matches(pattern, path));

const testFiles = readdirSync(folder).filter(file => /\.test\.tsx?$/.test(file));
const shardFiles = testFiles.filter(file => /^(grid|rings)\..*\.dom\.test\.tsx$/.test(file) || file === "afterChange.dom.test.tsx" || file === "selection.dom.test.tsx");

describe("the ordinary run and the full grid", () => {
  it("leave every heavy shard out of the root config, and keep the fast case and the unit tests in it", () => {
    expect(shardFiles.length).toBe(pointerGridDrawings.length * GRID_PARTS + RING_DRAWINGS.length * GRID_PARTS + 2);
    for (const file of shardFiles) {
      expect(anyMatches(root.test?.exclude, relative(file)), `${file} is excluded from the ordinary run`).toBe(true);
    }
    for (const file of testFiles.filter(candidate => !shardFiles.includes(candidate))) {
      expect(anyMatches(root.test?.exclude, relative(file)), `${file} stays in the ordinary run`).toBe(false);
      expect(anyMatches(root.test?.include, relative(file)), `${file} is included in the ordinary run`).toBe(true);
    }
    expect(testFiles).toContain("fast.dom.test.tsx");
  });

  it("have the dedicated config take the whole folder, with the root config's aliases and setup", () => {
    for (const file of testFiles) expect(anyMatches(dedicated.test?.include, relative(file)), file).toBe(true);
    expect(anyMatches(dedicated.test?.exclude, relative("grid.benzene-chain.1.dom.test.tsx"))).toBe(false);
    expect(dedicated.resolve).toEqual(root.resolve);
    expect(dedicated.test?.setupFiles).toEqual(root.test?.setupFiles);
    expect(dedicated.test?.testTimeout).toBe(SHARD_TIMEOUT_MS);
  });

  it("run through one script, with four workers", () => {
    const scripts = (JSON.parse(readFileSync(join(repository, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["test:pointer-grid"]).toBe("vitest run --config vitest.pointer-grid.config.ts --maxWorkers=4");
  });

  it("keep a shard's time limit, a worker's heap and the whole run's budget in order", () => {
    expect(SHARD_TIMEOUT_MS).toBeLessThan(FOLDER_BUDGET_MS);
    expect(WORKER_HEAP_MB).toBeGreaterThanOrEqual(2048);
    expect(WORKER_HEAP_MB * 4).toBeLessThanOrEqual(14 * 1024);
  });
});

#!/usr/bin/env node
// Runs the atom-pull measurement (apps/desktop/src/atomPull/atomPull.benchmark.real.test.ts) on the
// real engine module and prints its table. Opt-in because it takes minutes; the same on every platform.
// Usage: node scripts/atom-pull-benchmark.mjs [--json <file>]
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jsonAt = process.argv.indexOf("--json");
const scratch = mkdtempSync(path.join(tmpdir(), "atom-pull-"));
const out = path.join(scratch, "rows.json");
const run = spawnSync(process.execPath, [
  path.join(root, "node_modules", "vitest", "vitest.mjs"), "run",
  path.join("apps", "desktop", "src", "atomPull", "atomPull.benchmark.real.test.ts"),
  "--maxWorkers=1", "--configLoader", "runner"
], { cwd: root, stdio: "inherit", env: { ...process.env, ATOM_PULL_BENCHMARK: "1", ATOM_PULL_BENCHMARK_OUT: out } });

let rows = [];
try { rows = JSON.parse(readFileSync(out, "utf8")); } catch { /* the run failed before writing */ }
rmSync(scratch, { recursive: true, force: true });
if (jsonAt > 0 && process.argv[jsonAt + 1]) writeFileSync(process.argv[jsonAt + 1], JSON.stringify(rows, null, 2));

const ms = value => value === undefined ? "" : value < 10 ? value.toFixed(1) : Math.round(value).toString();
const held = row => Object.entries(row.held).map(([why, count]) => `${count} ${why}`).join(", ") || "0";
const contact = g => g.shapes ? `${g.overlaps} of ${g.shapes}, closest ${g.minContact.toFixed(2)} A (${g.closestPair})` : "";
const stretch = g => g.shapes ? `${g.stretched}, worst ${g.maxStretch.toFixed(2)}x` : "";
console.log("| Molecule | Atoms with H | Open ms (H / engine) | Frame ms (median / p95) | Pulls ended: at pointer / held | Back to start | Put back | Stereo breaks | Overlaps while pulling | Stretched while pulling | Settled: overlaps / worst stretch |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const row of rows) {
  if (row.available !== "yes") {
    console.log(`| ${row.name} | ${row.heavy} drawn | not available: ${row.available.replace(/^no \(/, "").replace(/\)$/, "")} | | | | | | | | |`);
    continue;
  }
  console.log(`| ${row.name} | ${row.atoms} | ${ms(row.hydrogensMs)} / ${ms(row.engineMs)} | ${ms(row.medianMs)} / ${ms(row.p95Ms)} | ` +
    `${row.atPointer} / ${held(row)} of ${row.pulls} | ${row.returned} of ${row.outAndBack} | ${row.putBack} | ${row.stereoBreaks} of ${row.shapes} | ` +
    `${contact(row.pulling)} | ${stretch(row.pulling)} | ${row.settled.overlaps} of ${row.settled.shapes} / ${row.settled.maxStretch.toFixed(2)}x |`);
}
process.exit(run.status ?? 1);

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
const contact = (g, c) => `${c.shapes}${c.shapes ? `, closest ${c.closest.toFixed(2)} A (${c.pair})` : ""}`;
console.log("| Molecule | Atoms with H | Open ms (H / engine) | Frames: count, ms median / p95 | Pulls ended: at pointer / held | Back to start | Frames refused | Releases put back (of them in pulls aimed through a plane) | Stereo elements (engine holds none of; ring nitrogens) | Stereo breaks of different shapes | Pulling: different shapes | Pulling: H pressed together on one atom | Pulling: other contacts | Pulling: stretched | Settled: shapes, overlaps, worst stretch |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const row of rows) {
  if (row.available !== "yes") {
    console.log(`| ${row.name} | ${row.atoms} drawn | not available: ${row.available.replace(/^no \(/, "").replace(/\)$/, "")} | | | | | | | | | | | | |`);
    continue;
  }
  const { pulling, settled } = row;
  console.log(`| ${row.name} | ${row.atoms} | ${ms(row.hydrogensMs)} / ${ms(row.engineMs)} | ${row.frames}, ${ms(row.medianMs)} / ${ms(row.p95Ms)} | ` +
    `${row.atPointer} / ${held(row)} of ${row.pulls} | ${row.returned} of ${row.outAndBack} | ${row.refusedFrames} | ` +
    `${row.putBack} of ${row.releases}${row.aimed ? ` (${row.aimedPutBack} of ${row.aimed})` : ""} | ` +
    `${row.elements}${row.unheld || row.nitrogens ? ` (${row.unheld}; ${row.nitrogens} N)` : ""} | ${row.stereoBreaks} of ${row.shapes} | ` +
    `${pulling.shapes} | ${contact(pulling, pulling.hydrogenPairs)} | ${contact(pulling, pulling.others)} | ${pulling.stretched}, worst ${pulling.maxStretch.toFixed(2)}x | ` +
    `${settled.shapes}, ${settled.hydrogenPairs.shapes + settled.others.shapes}, ${settled.maxStretch.toFixed(2)}x |`);
}
const sum = pick => rows.reduce((total, row) => total + (row.available === "yes" ? pick(row) : 0), 0);
console.log(`\nTotals: ${rows.length} molecules, ${sum(r => r.pulls)} pulls, ${sum(r => r.frames)} engine frames, ` +
  `${sum(r => r.shapes)} different shapes, ${sum(r => r.stereoBreaks)} stereo breaks, ${sum(r => r.refusedFrames)} frames refused, ` +
  `${sum(r => r.putBack)} of ${sum(r => r.releases)} releases put back, ${sum(r => r.atPointer)} ended at the pointer, ` +
  `${sum(r => r.returned)} of ${sum(r => r.outAndBack)} came home. While pulling, of ${sum(r => r.pulling.shapes)} shapes: ` +
  `${sum(r => r.pulling.stretched)} stretched, ${sum(r => r.pulling.hydrogenPairs.shapes)} with hydrogens pressed together on one atom ` +
  `(${rows.filter(r => r.pulling.hydrogenPairs.shapes).length} molecules), ${sum(r => r.pulling.others.shapes)} with another contact ` +
  `(${rows.filter(r => r.pulling.others.shapes).length} molecules).`);
const noEnergy = {};
for (const row of rows) for (const [key, n] of Object.entries(row.noEnergy)) noEnergy[key] = (noEnergy[key] ?? 0) + n;
console.log(`Answers with energy null: ${JSON.stringify(noEnergy)}. Releases put back outside the pulls aimed through a plane: ` +
  `${sum(r => r.putBack - r.aimedPutBack)} of ${sum(r => r.releases - r.aimed)}.`);
process.exit(run.status ?? 1);

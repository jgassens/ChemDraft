#!/usr/bin/env node
// Interactive 3D conformance: replay the committed request transcripts against a committed helper
// and compare its stdout byte for byte with that platform's golden.
//
//   node scripts/engine3d-conformance.mjs --write-inputs
//   node scripts/engine3d-conformance.mjs --record --platform <triple> [--helper <path>]
//   node scripts/engine3d-conformance.mjs --replay [--platform <triple>] [--helper <path>] [--out <dir>]
//   node scripts/engine3d-conformance.mjs --bounds
//
// --replay, --record and --bounds read requests only from the committed input files and import
// only node: modules (through the library), so they run on a runner with no `pnpm install`.
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  BOUNDS_PATH,
  FIXTURES_DIR,
  PLATFORMS,
  RELEASE_NATIVES,
  TRANSCRIPTS,
  defaultHelperPath,
  firstDifferingLine,
  helperFor,
  largestDifferences,
  measureBounds,
  readGolden,
  readGoldensByPlatform,
  readInputLines,
  runTranscript,
  sha256File,
  writeInputs,
  writeRecording
} from "./engine3d-conformance-lib.mjs";

const args = process.argv.slice(2);

function option(name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) fail(`Missing value for ${name}.`);
  return value;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function target() {
  const triple = option("--platform") ?? helperFor(process.platform, process.arch);
  if (!PLATFORMS.includes(triple)) fail(`No committed 3D helper for ${triple}; expected one of ${PLATFORMS.join(", ")}.`);
  const helper = resolve(option("--helper") ?? defaultHelperPath(triple));
  if (!existsSync(helper)) fail(`The 3D helper does not exist: ${helper}`);
  return { triple, helper, helperSha256: sha256File(helper) };
}

async function run(helper, { name, input, env }) {
  return runTranscript(helper, readInputLines(input), env);
}

async function record() {
  const { triple, helper, helperSha256 } = target();
  for (const entry of TRANSCRIPTS) {
    const result = await run(helper, entry);
    writeRecording(FIXTURES_DIR, triple, entry.name,
      { transcript: entry.name, platform: triple, helperSha256, env: entry.env, exitCode: result.exitCode }, result);
    console.log(`${triple}/${entry.name}: exit ${result.exitCode}, ${result.stdout.length} bytes of stdout.`);
  }
}

async function replay() {
  const { triple, helper, helperSha256 } = target();
  const out = resolve(option("--out") ?? mkdtempSync(join(tmpdir(), "engine3d-conformance-")));
  const otherHelpers = new Set();
  let failed = 0;
  for (const entry of TRANSCRIPTS) {
    const golden = readGolden(triple, entry.name);
    const result = await run(helper, entry);
    const header = { transcript: entry.name, platform: triple, helperSha256, env: entry.env, exitCode: result.exitCode };
    if (!golden) {
      writeRecording(out, triple, entry.name, header, result);
      console.log(`::error::No golden for ${triple}/${entry.name}: recorded it under ${out}; commit it under scripts/fixtures/engine3d-conformance/${triple}/.`);
      failed += 1;
      continue;
    }
    if (golden.header.helperSha256 !== helperSha256) otherHelpers.add(golden.header.helperSha256);
    const line = firstDifferingLine(golden.stdout, result.stdout);
    if (line !== undefined) {
      writeRecording(out, triple, entry.name, header, result);
      console.log(`::error::${triple}/${entry.name}: stdout differs from the golden at line ${line}.`);
      failed += 1;
    } else if (result.exitCode !== 0) {
      writeRecording(out, triple, entry.name, header, result);
      console.log(`::error::${triple}/${entry.name}: the helper exited with ${result.exitCode}.`);
      failed += 1;
    } else {
      console.log(`${triple}/${entry.name}: stdout matches the golden.`);
    }
  }
  if (otherHelpers.size > 0) {
    console.log(`${triple}: replayed helper ${helperSha256}, the goldens were recorded from ${[...otherHelpers].join(", ")}.`);
  }
  if (failed > 0) {
    console.log(`${failed} of ${TRANSCRIPTS.length} ${triple} transcripts are missing or differ; output is under ${out}.`);
    process.exit(1);
  }
  console.log(`All ${TRANSCRIPTS.length} ${triple} transcripts match their goldens.`);
}

function bounds() {
  const goldens = readGoldensByPlatform();
  const measured = measureBounds(goldens);
  writeFileSync(BOUNDS_PATH, `${JSON.stringify(measured, null, 2)}\n`);
  console.log(`B = ${measured.b}, Be = ${measured.be} (release natives ${RELEASE_NATIVES.join(", ")}); wrote ${BOUNDS_PATH}.`);
  const linux = "x86_64-unknown-linux-gnu";
  for (const native of RELEASE_NATIVES) {
    let largest = { distance: 0, energy: 0 };
    for (const { name } of TRANSCRIPTS) {
      if (goldens[linux]?.[name] === undefined || goldens[native]?.[name] === undefined) continue;
      const pair = largestDifferences(goldens[native][name], goldens[linux][name]);
      largest = { distance: Math.max(largest.distance, pair.distance), energy: Math.max(largest.energy, pair.energy) };
    }
    console.log(`${linux} vs ${native} (not part of B): largest distance ${largest.distance}, energy difference ${largest.energy}.`);
  }
}

if (args.includes("--write-inputs")) {
  await writeInputs();
  console.log(`Wrote the seven input files under ${join(FIXTURES_DIR, "inputs")}.`);
} else if (args.includes("--record")) {
  if (!option("--platform")) fail("--record needs --platform <triple>.");
  await record();
} else if (args.includes("--replay")) {
  await replay();
} else if (args.includes("--bounds")) {
  bounds();
} else {
  fail("Usage: engine3d-conformance.mjs --write-inputs | --record --platform <triple> [--helper <path>] | --replay [--platform <triple>] [--helper <path>] [--out <dir>] | --bounds");
}

#!/usr/bin/env node
// Checks that the app in a macOS DMG opens and stays open. Node builtins only; nightly.yml and
// macos-release.yml run it on a native runner of the DMG's architecture.
//
//   node tools/nightly/open-check.mjs --dmg <file.dmg> [--signed]
//
// Copies the app out of the read-only DMG; with --signed, Gatekeeper must accept the quarantined copy. Then
// starts its executable, which must still run after 30 seconds and must have no new crash report.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { readAppPlist, withDmgApps } from "../release/macos-dmg.mjs";
import { runMain } from "./nightly-files.mjs";

const QUARANTINE = "com.apple.quarantine";

function check(run, command, args) {
  const result = run(command, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${basename(command)} ${args.join(" ")}: ${(result.stderr || result.stdout || result.error?.message || "failed").trim()}`);
}

// Crash reports are named <process>-<date>-<time>.ips.
function crashReports(folder, executable) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((name) => name.startsWith(`${executable}-`) && /^\d{4}-.*\.(ips|crash)$/.test(name.slice(executable.length + 1)));
}

export async function openCheck({ dmg, signed = false }, {
  run = spawnSync, start = spawn, reports = join(homedir(), "Library", "Logs", "DiagnosticReports"),
  openMs = 30_000, stopMs = 10_000, reportMs = 15_000, log = console.log
} = {}) {
  const folder = mkdtempSync(join(tmpdir(), "chemdraft-open-"));
  try {
    const apps = withDmgApps(dmg, (app) => {
      const copy = join(folder, basename(app));
      check(run, "/usr/bin/ditto", [app, copy]);
      return copy;
    }, { run });
    if (apps.length !== 1) throw new Error(`${dmg}: expected exactly one app`);
    const [app] = apps;
    if (signed) {
      check(run, "/usr/bin/xattr", ["-w", QUARANTINE, `0081;${Math.floor(Date.now() / 1000).toString(16)};nightly-open-check;`, app]);
      check(run, "/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=2", app]);
      // Without the attribute, no first-open dialog waits for a click.
      check(run, "/usr/bin/xattr", ["-d", QUARANTINE, app]);
    }
    const { CFBundleExecutable: executable } = readAppPlist(app, run);
    if (typeof executable !== "string" || !/^[^/\\]+$/.test(executable)) throw new Error("Missing or invalid CFBundleExecutable");

    const before = new Set(crashReports(reports, executable));
    const newReport = () => crashReports(reports, executable).find((name) => !before.has(name));
    const child = start(join(app, "Contents", "MacOS", executable), [], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk) => { output = (output + chunk).slice(-100_000); });
    let ended;
    const exit = new Promise((done) => {
      child.once("exit", (code, signal) => { ended = signal ? `signal ${signal}` : `exit code ${code}`; done(); });
      child.once("error", (error) => { ended = error.message; done(); });
    });
    const within = async (ms) => {
      const timer = new AbortController();
      await Promise.race([exit, delay(ms, undefined, { signal: timer.signal }).catch(() => {})]);
      timer.abort();
    };
    try {
      await within(openMs);
      let report = newReport();
      if (!ended && !report) {
        log(`${executable} was still open after ${openMs / 1000} seconds.`);
        return;
      }
      const failure = ended ? `ended early with ${ended}` : "wrote a crash report";
      // macOS writes a crash report a few seconds after the process ends.
      for (let waited = 0; !report && ended?.startsWith("signal") && waited < reportMs; waited += 250) {
        await delay(250);
        report = newReport();
      }
      await delay(250); // The last output can arrive after the exit.
      log(`${executable} ${failure}. Last output:\n${output.trimEnd().split("\n").slice(-60).join("\n")}`);
      if (report) log(`Crash report ${report}:\n${readFileSync(join(reports, report), "utf8").split("\n").slice(0, 60).join("\n")}`);
      throw new Error(`${executable} ${failure}.`);
    } finally {
      if (!ended) {
        child.kill("SIGTERM");
        await within(stopMs);
        if (!ended) {
          child.kill("SIGKILL");
          await within(stopMs);
        }
      }
      // A process the app started may still hold the pipes.
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { dmg: { type: "string" }, signed: { type: "boolean", default: false } } });
  if (!values.dmg) throw new Error("Usage: open-check.mjs --dmg <file.dmg> [--signed]");
  await openCheck({ dmg: resolve(values.dmg), signed: values.signed });
}

await runMain(import.meta.url, main);

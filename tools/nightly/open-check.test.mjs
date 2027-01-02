import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { temporaryFolder } from "./nightly-test-fixtures.mjs";
import { openCheck } from "./open-check.mjs";

const STAYS = "setInterval(() => {}, 1000)";

// Fake macOS tools, and a small node process in place of the app's executable.
function fixture(t, code, { refused = false, onStart = () => {} } = {}) {
  const reports = temporaryFolder(t);
  const calls = [];
  const logs = [];
  const state = {};
  const run = (command, args) => {
    const name = basename(command);
    calls.push([name, ...args]);
    if (name === "hdiutil" && args[0] === "attach") mkdirSync(join(args[args.indexOf("-mountpoint") + 1], "ChemDraft Nightly.app"));
    if (name === "ditto") state.app = args[1];
    if (name === "plutil") return { status: 0, stdout: JSON.stringify({ CFBundleExecutable: "chemdraft-nightly" }) };
    if (name === "spctl" && refused) return { status: 3, stderr: "rejected" };
    return { status: 0 };
  };
  const start = (path, args, options) => {
    state.path = path;
    state.child = spawn(process.execPath, ["-e", code], options);
    onStart(reports);
    return state.child;
  };
  const check = (options = {}, times = {}) => openCheck({ dmg: "nightly.dmg", ...options },
    { run, start, reports, log: (line) => logs.push(line), openMs: 1500, stopMs: 2000, reportMs: 300, ...times });
  const stopped = () => state.child.exitCode !== null || state.child.signalCode !== null;
  return { check, calls, logs, state, reports, stopped };
}

test("an app that stays open passes, and only that process is stopped", async (t) => {
  const { check, calls, state, stopped } = fixture(t, STAYS);
  await check();
  assert.ok(stopped());
  assert.equal(state.path, join(state.app, "Contents", "MacOS", "chemdraft-nightly"));
  assert.deepEqual(calls.map(([name, first]) => `${name} ${first === state.app ? "app" : first}`).filter((call) => !call.startsWith("ditto")),
    ["hdiutil attach", "hdiutil detach", "plutil -convert"]);
  assert.ok(calls[0].includes("-readonly"));
  assert.equal(existsSync(dirname(state.app)), false);
});

test("a signed app is quarantined, assessed, and started without the attribute", async (t) => {
  const { check, calls, state } = fixture(t, STAYS);
  await check({ signed: true });
  const after = calls.slice(calls.findIndex(([name, first]) => name === "hdiutil" && first === "detach") + 1);
  assert.deepEqual(after.map(([name, first]) => `${name} ${first}`), ["xattr -w", "spctl --assess", "xattr -d", "plutil -convert"]);
  assert.deepEqual(after[1], ["spctl", "--assess", "--type", "execute", "--verbose=2", state.app]);
  const refused = fixture(t, STAYS, { refused: true });
  await assert.rejects(refused.check({ signed: true }), /spctl .*rejected/);
  assert.equal(refused.state.child, undefined);
});

test("an app that ends early fails with its exit code and its last output", async (t) => {
  const { check, logs } = fixture(t, "for (let i = 1; i <= 80; i += 1) console.log('line ' + i); process.exitCode = 7");
  await assert.rejects(check({}, { openMs: 20_000 }), /ended early with exit code 7/);
  const printed = logs.join("\n");
  assert.ok(printed.includes("line 80") && printed.includes("line 21\n"));
  assert.ok(!printed.includes("line 20\n"));
});

test("an app ended by a signal prints the signal and the start of its crash report", async (t) => {
  const report = Array.from({ length: 70 }, (_, index) => `report ${index + 1}`).join("\n");
  const { check, logs } = fixture(t, "process.kill(process.pid, 'SIGKILL')",
    { onStart: (reports) => writeFileSync(join(reports, "chemdraft-nightly-2027-01-02-220000.ips"), report) });
  await assert.rejects(check({}, { openMs: 20_000 }), process.platform === "win32" ? /ended early/ : /ended early with signal SIGKILL/);
  assert.ok(logs.join("\n").includes("report 60"));
  assert.ok(!logs.join("\n").includes("report 61"));
});

test("a new crash report fails an app that is still open; an old one or another program's does not", async (t) => {
  const crashed = fixture(t, STAYS, { onStart: (reports) => writeFileSync(join(reports, "chemdraft-nightly-2027-01-02-220000.ips"), "crash") });
  await assert.rejects(crashed.check(), /wrote a crash report/);
  assert.ok(crashed.stopped());
  const clean = fixture(t, STAYS, { onStart: (reports) => writeFileSync(join(reports, "other-2027-01-02-220000.ips"), "crash") });
  writeFileSync(join(clean.reports, "chemdraft-nightly-2027-01-01-220000.ips"), "old");
  await clean.check();
});

test("an app that ignores terminate is killed", { skip: process.platform === "win32" && "needs signals" }, async (t) => {
  const { check, state } = fixture(t, `process.on('SIGTERM', () => {}); ${STAYS}`);
  await check({}, { stopMs: 500 });
  assert.equal(state.child.signalCode, "SIGKILL");
});

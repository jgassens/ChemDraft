import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { engineInputPaths, ENGINE_WORKFLOW, findEngineProof, provesEngine } from "./engine-proof.mjs";
import { ACTIONS_APP_ID } from "./github.mjs";
import { CHECKSUMS_NAME, FEEDS, KEYS_FILE, MANIFEST_NAME } from "./nightly-files.mjs";
import { REPO, sha } from "./nightly-test-fixtures.mjs";
import { baseVersionFor, buildNumber, chicagoDate, compareNightlyVersions, nextSequence, nightlyVersion, parseNightlyVersion } from "./nightly-version.mjs";
import { checkState, REQUIRED_CHECKS, selectNightly } from "./select.mjs";

const ENGINE = readFileSync(new URL(`../../${ENGINE_WORKFLOW}`, import.meta.url), "utf8");
const KEYS = { sparkle: "s", tauri: "t" };
const NOW = new Date("2027-01-03T04:00:00Z"); // 22:00 on January 2 in Chicago.

let runId = 1;
const run = (name, conclusion = "success", fields = {}) => ({ id: runId++, name, status: conclusion ? "completed" : "in_progress", conclusion, app: { id: ACTIONS_APP_ID }, check_suite: { id: 1 }, ...fields });
const green = () => Object.keys(REQUIRED_CHECKS).map((name) => run(name));
const engineRuns = (suite, build = "success", pin = "success") => [run("wasm-build", build, { check_suite: { id: suite } }), run("wasm-pin", pin, { check_suite: { id: suite } })];

/**
 * A repository whose main has the commits 3, 2, 1, newest first. Commit 9 is the pull request head merged by 2,
 * and proves the engine. `engine` gives a commit's engine inputs, `checks` its check runs.
 */
function repository({ branches = { main: sha(3) }, renamed = {}, checks = {}, engine = {}, keyFile = {}, published, assets = [],
  files = [CHECKSUMS_NAME, ...Object.values(FEEDS)], tags = ["v1.2.6"], appVersion = "1.2.6" } = {}) {
  const runs = { [sha(1)]: green(), [sha(2)]: green(), [sha(3)]: green(), [sha(9)]: engineRuns(5), ...checks };
  const requests = [];
  const ok = (json, bytes) => ({ status: 200, json, bytes });
  return {
    requests,
    async request({ url, allow404 }) {
      const path = decodeURIComponent(url.split(`/repos/${REPO}`)[1].split("&")[0]);
      requests.push(path);
      let match;
      if ((match = /^\/branches\/(.+)$/.exec(path)) && branches[match[1]]) return ok({ name: renamed[match[1]] ?? match[1], commit: { sha: branches[match[1]] } });
      if ((match = /^\/commits\/(\w+)\/check-runs/.exec(path))) return ok({ total_count: (runs[match[1]] ?? []).length, check_runs: runs[match[1]] ?? [] });
      if ((match = /^\/commits\/(\w+)$/.exec(path))) return ok({ parents: match[1] === sha(1) ? [] : [{ sha: sha(Number(match[1][0]) - 1) }] });
      if ((match = /^\/compare\/(\w+)\.\.\./.exec(path))) return ok({ status: /^[123]/.test(match[1]) ? "ahead" : "diverged" });
      if (path.startsWith("/contents/")) return ok(undefined, Buffer.from(JSON.stringify({ version: appVersion })));
      if ((match = /^\/git\/ref\/tags\/(.+)$/.exec(path)) && tags.includes(match[1])) return ok({});
      if (path === "/releases/tags/nightly" && published) return ok({ tag_name: "nightly", assets: [{ id: 1, name: MANIFEST_NAME }, ...[...files, ...assets].map((name) => ({ id: 2, name }))] });
      if (path === "/releases/assets/1") return ok(undefined, Buffer.from(JSON.stringify(published)));
      if (allow404) return { status: 404 };
      throw new Error(`Unexpected ${path}`);
    },
    git(command, ...args) {
      if (command === "rev-list") return `${sha(2)} ${sha(1)} ${sha(9)}`;
      const [commit, , path] = args;
      return path === KEYS_FILE ? keyFile[commit] ?? "keys" : engine[commit] ?? "engine";
    }
  };
}

const select = (repo, options = {}) => selectNightly({ request: repo.request, git: repo.git, repo: REPO, event: "schedule", ref: "refs/heads/main", now: NOW,
  keys: KEYS, engineWorkflow: ENGINE, log: () => {}, warn: () => {}, ...options });
const dispatch = (repo, options) => select(repo, { event: "workflow_dispatch", ...options });

test("a check is green only when its latest run by GitHub Actions is complete and accepted", () => {
  const [first] = Object.keys(REQUIRED_CHECKS);
  const stamp = "Build stamp bumped";
  const earlier = green();
  const withRuns = (...extra) => checkState([...extra, ...earlier]).green;
  assert.equal(withRuns(), true);
  assert.equal(withRuns(run(stamp, "skipped")), true);
  assert.equal(withRuns(run(first, "skipped")), false);
  assert.equal(withRuns(run(first, "failure")), false);
  assert.equal(withRuns(run(first, "cancelled")), false);
  assert.equal(withRuns(run(first, null)), false);
  // A rerun that passed replaces the failure; another app's check counts for nothing.
  assert.equal(withRuns(run(first, "failure"), run(first)), true);
  assert.equal(withRuns(run(first, "failure", { app: { id: 1 } })), true);
  for (const name of Object.keys(REQUIRED_CHECKS)) {
    const state = checkState(green().filter((candidate) => candidate.name !== name));
    assert.deepEqual(state, { green: false, problems: [`"${name}" is missing`] });
  }
});

test("a scheduled run builds and publishes the newest green commit, and names each newer one it skips", async () => {
  const outputs = await select(repository());
  assert.deepEqual(outputs, { publish: "true", rehearsal: "false", hold: "", mode: "build", commit: sha(3), branch: "main", date: "20270102", sequence: "1",
    version: "1.2.7-nightly.20270102", build_number: "20270102.1", build: "macos-arm64,macos-x86_64,windows,linux", mac_matrix: outputs.mac_matrix });
  assert.deepEqual(JSON.parse(outputs.mac_matrix).map(({ arch, runner, opsin, feed }) => [arch, runner, opsin, feed.split("/nightly/")[1]]),
    [["aarch64", "macos-15", "arm64", "nightly-appcast.xml"], ["x86_64", "macos-15-intel", "x86_64", "nightly-appcast-intel.xml"]]);
  const warnings = [];
  const pending = repository({ checks: { [sha(3)]: [...green(), run("Types, tests, web build", null)] } });
  assert.equal((await select(pending, { warn: (message) => warnings.push(message) })).commit, sha(2));
  assert.match(warnings[0], /Skipping 3{40}.*"Types, tests, web build" is in_progress/);
  await assert.rejects(select(repository({ checks: { [sha(1)]: [], [sha(2)]: [], [sha(3)]: [] } })), /has every required check green/);
});

test("the source branch must exist, and its checks are read on its own commits", async () => {
  await assert.rejects(select(repository(), { branchVariable: "release/1.2.7" }), /"release\/1\.2\.7" does not exist/);
  const outputs = await select(repository({ branches: { "release/1.2.7": sha(2) } }), { branchVariable: " release/1.2.7 " });
  assert.deepEqual([outputs.branch, outputs.commit], ["release/1.2.7", sha(2)]);
  await assert.rejects(select(repository(), { branchVariable: "../x" }), /not a branch name/);
  // GitHub answers for a renamed branch with its new name.
  const moved = repository({ branches: { old: sha(3) }, renamed: { old: "new" } });
  await assert.rejects(select(moved, { branchVariable: "old" }), /"old" is now "new"/);
});

test("a commit given by hand must be full, on the branch and green", async () => {
  assert.equal((await dispatch(repository(), { commit: sha(1) })).commit, sha(1));
  await assert.rejects(dispatch(repository(), { commit: "1111111" }), /full 40-character/);
  await assert.rejects(dispatch(repository(), { commit: sha(8) }), /not on the branch main/);
  await assert.rejects(dispatch(repository({ checks: { [sha(1)]: [] } }), { commit: sha(1) }), /is not green/);
});

test("a scheduled run is done when the published nightly has the commit on all four platforms", async () => {
  const published = { commit: sha(3), version: "1.2.7-nightly.20270102", date: "20270102", held: [] };
  assert.equal((await select(repository({ published }))).mode, "skip");
  const again = await select(repository({ published: { ...published, held: ["windows"] } }));
  assert.deepEqual([again.mode, again.version], ["build", "1.2.7-nightly.20270102.2"]);
  assert.equal((await dispatch(repository({ published }))).version, "1.2.7-nightly.20270102.2");
  // A newer commit that is not green yet does not rebuild the published one.
  assert.equal((await select(repository({ published: { ...published, commit: sha(2) }, checks: { [sha(3)]: [] } }))).mode, "skip");
});

test("a scheduled run builds again unless the published release is whole", async () => {
  const published = { commit: sha(3), version: "1.2.7-nightly.20270102", date: "20270102", held: [] };
  const files = [CHECKSUMS_NAME, ...Object.values(FEEDS)];
  for (const missing of files) {
    const outputs = await select(repository({ published, files: files.filter((name) => name !== missing) }));
    assert.deepEqual([outputs.mode, outputs.publish, outputs.commit], ["build", "true", sha(3)], missing);
  }
  for (const name of [...files, MANIFEST_NAME]) {
    assert.equal((await select(repository({ published, assets: [`${name}.next`] }))).mode, "build", name);
  }
  assert.equal((await select(repository({ published }))).mode, "skip");
});

test("the required checks are job names of ci.yml", () => {
  const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const names = [...ci.matchAll(/^    name: (.+)$/gm)].map(([, name]) => name);
  for (const name of Object.keys(REQUIRED_CHECKS)) assert.ok(names.includes(name), name);
  assert.ok(Object.hasOwn(REQUIRED_CHECKS, "Linux Rust"));
  assert.equal([...ci.matchAll(/run: node --test .*"tools\/nightly\/\*\.test\.mjs"/g)].length, 2);
});

test("the version is never reused or lower than a published one", async () => {
  const published = { commit: sha(1), version: "1.2.7-nightly.20270102", date: "20270102", held: [] };
  // Files a stopped publish left behind count as used.
  const left = repository({ published, assets: ["ChemDraft-Nightly_1.2.7-nightly.20270102.2_amd64.deb", "nightly-latest.json"] });
  assert.equal((await select(left)).version, "1.2.7-nightly.20270102.3");
  await assert.rejects(select(repository({ published: { ...published, version: "1.2.8-nightly.20270101", date: "20270101" } })), /not newer than the published nightly 1\.2\.8/);
  await assert.rejects(select(repository({ published: { ...published, version: "1.2.7-nightly.20270103", date: "20270103" } })), /not newer/);
  // The base is the app's version until that version has a tag.
  assert.equal((await select(repository({ tags: [], appVersion: "1.2.7" }))).version, "1.2.7-nightly.20270102");
});

test("whether a run is a rehearsal comes only from the event and the rehearsal input", async () => {
  const push = await select(repository({ checks: { [sha(7)]: [] } }), { event: "push", ref: "refs/heads/nightly-rehearsal", pushSha: sha(7), publish: true, keys: {} });
  assert.deepEqual([push.rehearsal, push.publish, push.commit, push.mode], ["true", "false", sha(7), "build"]);
  await assert.rejects(select(repository(), { event: "push", ref: "refs/heads/main", pushSha: sha(7) }), /only on nightly-rehearsal/);
  await assert.rejects(select(repository(), { event: "pull_request" }), /does not run for pull_request/);
  const byHand = await dispatch(repository(), { rehearsal: true, keys: {}, ref: "refs/heads/topic" });
  assert.deepEqual([byHand.rehearsal, byHand.publish], ["true", "false"]);
  await assert.rejects(dispatch(repository(), { rehearsal: true, publish: true }), /never published/);
  await assert.rejects(dispatch(repository(), { rehearsal: true, publishRun: "5" }), /never published/);
  await assert.rejects(dispatch(repository(), { rehearsal: true, hold: "linux" }), /hold is for publishing/);
  // Missing keys do not turn a run into a rehearsal.
  const repo = repository();
  for (const keys of [{}, { tauri: "t" }]) await assert.rejects(select(repo, { keys }), /public keys are missing/);
  await assert.rejects(dispatch(repo, { keys: {} }), /rehearsal=true/);
  assert.deepEqual(repo.requests, []);
  await assert.rejects(dispatch(repository(), { ref: "refs/heads/topic" }), /Only the workflow on main/);
});

test("hold is for runs by hand, and publish_run takes an earlier run instead of a commit", async () => {
  const held = await dispatch(repository(), { publish: true, hold: "macos-x86_64, macos-arm64" });
  assert.deepEqual([held.hold, held.build, held.publish], ["macos-arm64,macos-x86_64", "windows,linux", "true"]);
  const scheduled = await select(repository(), { hold: "linux" });
  assert.deepEqual([scheduled.hold, scheduled.build], ["", "macos-arm64,macos-x86_64,windows,linux"]);
  await assert.rejects(dispatch(repository(), { hold: "macos-arm64,macos-x86_64,windows,linux" }), /at least one/);
  assert.deepEqual(await dispatch(repository(), { publishRun: "77", hold: "windows" }), { publish: "true", rehearsal: "false", hold: "windows", mode: "republish", publish_run: "77" });
  await assert.rejects(dispatch(repository(), { publishRun: "77", commit: sha(1) }), /takes no commit/);
  await assert.rejects(dispatch(repository(), { publishRun: "7;7" }), /not a run id/);
});

test("the built commit must carry the update keys the workflow signs for", async () => {
  await assert.rejects(select(repository({ keyFile: { [sha(3)]: "older" } })), /is not the one on main/);
});

// ---- Engine proof ----------------------------------------------------------------------------------

test("the engine inputs come from the push paths of engine3d-module.yml", () => {
  const paths = engineInputPaths(ENGINE);
  assert.equal(paths.length, 17);
  assert.equal(paths[0], "packages/avogadro3d-adapter/vendor/src");
  assert.equal(paths.at(-1), "packages/isospec-adapter/vendor/IsoSpec.wasm");
  assert.throws(() => engineInputPaths("on:\n  push:\n    branches: [main]\n"), /no on\.push\.paths/);
  assert.throws(() => engineInputPaths("on:\n  push:\n    paths:\n      - 'a/*.js'\n"), /not a plain path/);
});

test("only wasm-build and wasm-pin succeeding in the same run prove the engine", () => {
  assert.equal(provesEngine(engineRuns(1)), true);
  assert.equal(provesEngine(engineRuns(1, "skipped")), false);
  assert.equal(provesEngine(engineRuns(1, "success", "failure")), false);
  assert.equal(provesEngine([run("wasm-pin")]), false);
  assert.equal(provesEngine([...engineRuns(1, "success", "failure"), ...engineRuns(2, "skipped")]), false);
  // An earlier failed run does not matter, and neither does a failure rerun to success.
  assert.equal(provesEngine([...engineRuns(1, "cancelled", "failure"), ...engineRuns(2)]), true);
  assert.equal(provesEngine([...engineRuns(1, "success", "failure"), run("wasm-pin")]), true);
  assert.equal(provesEngine(engineRuns(1).map((candidate) => ({ ...candidate, app: { id: 1 } }))), false);
});

test("the proof is the commit itself or a merged pull request head with the same inputs", async () => {
  const find = (repo, commit = sha(3)) => findEngineProof({ request: repo.request, base: `https://api.github.com/repos/${REPO}`, git: repo.git, commit, workflowText: ENGINE, log: () => {} });
  assert.equal(await find(repository()), sha(9));
  assert.equal(await find(repository({ checks: { [sha(3)]: engineRuns(8) } })), sha(3));
  await assert.rejects(find(repository({ engine: { [sha(9)]: "other" } })), /is not proven/);
  await assert.rejects(find(repository({ checks: { [sha(9)]: engineRuns(5, "skipped") } })), /is not proven/);
  await assert.rejects(find(repository({ engine: { [sha(3)]: "" } })), /none of the engine inputs/);
  // The newest wasm-pin on the chosen commit failing stops the run, whatever the history proves.
  await assert.rejects(find(repository({ checks: { [sha(3)]: [run("wasm-pin"), run("wasm-pin", "failure")] } })), /newest wasm-pin .* concluded failure/);
  assert.equal(await find(repository({ checks: { [sha(3)]: [run("wasm-pin", "failure"), run("wasm-pin")] } })), sha(9));
});

test("a wasm-pin that has not finished stops the run instead of using an older proof", async () => {
  for (const status of ["queued", "in_progress"]) {
    const repo = repository({ checks: { [sha(3)]: [...green(), run("wasm-pin"), run("wasm-pin", null, { status })] } });
    await assert.rejects(select(repo), new RegExp(`wasm-pin on 3{40} is ${status}: run the nightly again`));
  }
});

test("an unproven engine stops a scheduled run instead of choosing an older commit", async () => {
  // Commits 2 and 1 have the inputs commit 9 proves; commit 3 changed them.
  await assert.rejects(select(repository({ engine: { [sha(3)]: "changed" } })), /engine module of 3{40} is not proven/);
});

// ---- Dates and versions ------------------------------------------------------------------------------

test("the date is the Chicago day, through both daylight-saving changes", () => {
  for (const [utc, date] of [
    ["2027-01-03T04:00:00Z", "20270102"], // 22:00 CST
    ["2027-01-03T05:59:59Z", "20270102"], ["2027-01-03T06:00:00Z", "20270103"],
    ["2027-03-14T05:59:59Z", "20270313"], ["2027-03-14T06:00:00Z", "20270314"], // Clocks go forward this day.
    ["2027-03-15T03:00:00Z", "20270314"], ["2027-03-15T04:59:59Z", "20270314"], ["2027-03-15T05:00:00Z", "20270315"],
    ["2027-11-07T04:59:59Z", "20271106"], ["2027-11-07T05:00:00Z", "20271107"], // Clocks go back this day.
    ["2027-11-08T04:00:00Z", "20271107"], ["2027-11-08T05:59:59Z", "20271107"], ["2027-11-08T06:00:00Z", "20271108"]
  ]) assert.equal(chicagoDate(new Date(utc)), date, utc);
});

test("the sequence counts the builds of one date", () => {
  assert.equal(nextSequence("20270102"), 1);
  assert.equal(nextSequence("20270102", ["1.2.7-nightly.20270101.4"]), 1);
  assert.equal(nextSequence("20270102", ["1.2.7-nightly.20270102"]), 2);
  assert.equal(nextSequence("20270102", ["1.2.7-nightly.20270102.2", "1.2.8-nightly.20270102.10", "1.2.7-nightly.20270102.9"]), 11);
});

test("versions are written, read and ordered", () => {
  assert.equal(nightlyVersion("1.2.7", "20270102", 1), "1.2.7-nightly.20270102");
  assert.equal(nightlyVersion("1.2.7", "20270102", 2), "1.2.7-nightly.20270102.2");
  assert.equal(buildNumber("20270102", 1), "20270102.1");
  assert.deepEqual(parseNightlyVersion("1.2.7-nightly.20270102.3"), { base: "1.2.7", release: [1, 2, 7], date: "20270102", sequence: 3 });
  const ordered = ["1.2.7-nightly.20270102", "1.2.7-nightly.20270102.2", "1.2.7-nightly.20270102.10", "1.2.7-nightly.20270103", "1.2.8-nightly.20270101", "1.10.0-nightly.20270101"];
  assert.deepEqual([...ordered].reverse().sort(compareNightlyVersions), ordered);
  for (const version of ["1.2.7", "1.2.7-beta.1", "1.2.7-nightly.2027010", "1.2.7-nightly.20270102.0", undefined]) assert.throws(() => parseNightlyVersion(version));
  assert.equal(baseVersionFor("1.2.6", true), "1.2.7");
  assert.equal(baseVersionFor("1.2.6", false), "1.2.6");
});

// Decides what tonight's nightly builds, or whether it builds at all. Node builtins only; GitHub is reached
// only through the injected `request` (github.mjs), and the checkout's history through the injected `git`.
//
//   node tools/nightly/select.mjs     (reads the environment set by nightly.yml, writes $GITHUB_OUTPUT)
//
// Source: the branch in the repository variable NIGHTLY_SOURCE_BRANCH (empty means main). It must exist in
// this repository; a missing branch is an error, never main. The commit is the newest first-parent commit
// of that branch whose required checks are complete and green, or the commit given, which must be on that
// branch and green. A branch other than main gets its checks through an open pull request; they are read on
// the commit itself. The chosen commit must also have a proven engine module (engine-proof.mjs); an
// unproven one stops the run and never makes it fall back to an older commit.
// A scheduled run builds nothing only when the published nightly has that commit on every platform and its
// release is whole.
// A push to nightly-rehearsal rehearses the pushed commit without either rule.
//
// Whether the run is an unsigned rehearsal is decided here, once, from the `rehearsal` input.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { ENGINE_WORKFLOW, findEngineProof } from "./engine-proof.mjs";
import { ACTIONS_APP_ID, createRequest, listCheckRuns, repoPath } from "./github.mjs";
import { CHECKSUMS_NAME, downloadUrl, FEEDS, KEYS_FILE, MANIFEST_NAME, NIGHTLY_TAG, parseHold, PLATFORMS, readNightlyKeys, runMain,
  TEMPORARY_SUFFIX } from "./nightly-files.mjs";
import { baseVersionFor, buildNumber, chicagoDate, compareNightlyVersions, nextSequence, nightlyVersion } from "./nightly-version.mjs";

export const REHEARSAL_BRANCH = "nightly-rehearsal";
/** Required check name -> conclusions that count as green. */
export const REQUIRED_CHECKS = {
  "Types, tests, web build": ["success"],
  "Rust fmt, clippy, tests": ["success"],
  "Windows types, tests, Rust": ["success"],
  "Linux Rust": ["success"],
  "Build stamp bumped": ["success", "skipped"]
};
/** The entries of nightly.yml's macOS matrix; a held platform's is left out. */
export const MAC_BUILDS = [
  { platform: "macos-arm64", target: "aarch64-apple-darwin", arch: "aarch64", runner: "macos-15", uname: "arm64", jdk: "aarch64", opsin: "arm64", heap: 5632 },
  { platform: "macos-x86_64", target: "x86_64-apple-darwin", arch: "x86_64", runner: "macos-15-intel", uname: "x86_64", jdk: "x64", opsin: "x86_64", heap: 6144 }
];
const FIRST_PARENT_LIMIT = 50;
const SHA = /^[0-9a-f]{40}$/;

export function checkBranchName(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) || name.includes("..") || name.includes("//") || name.endsWith("/") ||
      name.endsWith(".lock") || name.endsWith(".")) {
    throw new Error(`"${name}" is not a branch name.`);
  }
  return name;
}

/**
 * Green or not, from the latest check run of each required name by the GitHub Actions app.
 * A missing check is not green.
 */
export function checkState(runs) {
  const problems = [];
  for (const [name, accepted] of Object.entries(REQUIRED_CHECKS)) {
    const latest = runs
      .filter((run) => run.name === name && run.app?.id === ACTIONS_APP_ID)
      .sort((a, b) => b.id - a.id)[0];
    if (!latest) problems.push(`"${name}" is missing`);
    else if (latest.status !== "completed") problems.push(`"${name}" is ${latest.status}`);
    else if (!accepted.includes(latest.conclusion)) problems.push(`"${name}" concluded ${latest.conclusion}`);
  }
  return { green: problems.length === 0, problems };
}

/**
 * The published nightly: its manifest; every version whose files the release holds, which a stopped publish
 * can leave ahead of the manifest; and whether the release is whole: each unheld platform's feed, the
 * manifest and the checksums under their final names, and no temporary name left. Undefined when no nightly
 * is published.
 */
export async function publishedNightly(request, repo) {
  const base = repoPath(repo);
  const release = await request({ url: `${base}/releases/tags/${NIGHTLY_TAG}`, allow404: true });
  if (release.status === 404) return undefined;
  const { assets } = release.json;
  const asset = assets.find(({ name }) => name === MANIFEST_NAME) ?? assets.find(({ name }) => name === `${MANIFEST_NAME}${TEMPORARY_SUFFIX}`);
  if (!asset) throw new Error(`The published nightly release has no ${MANIFEST_NAME}.`);
  const { bytes } = await request({ url: `${base}/releases/assets/${asset.id}`, accept: "application/octet-stream" });
  const manifest = JSON.parse(bytes.toString("utf8"));
  const named = assets.map(({ name }) => /^ChemDraft-Nightly_(\d+\.\d+\.\d+-nightly\.\d{8}(?:\.[1-9]\d*)?)_/.exec(name)?.[1]).filter(Boolean);
  const versions = [...new Set([manifest.version, ...named])].sort(compareNightlyVersions);
  const names = assets.map(({ name }) => name);
  const feeds = PLATFORMS.filter((platform) => !manifest.held?.includes(platform)).map((platform) => FEEDS[platform]);
  const whole = [...feeds, MANIFEST_NAME, CHECKSUMS_NAME].every((name) => names.includes(name)) &&
    !names.some((name) => name.endsWith(TEMPORARY_SUFFIX));
  return { manifest, versions, whole };
}

async function chooseCommit({ request, base, branch, headSha, commit, done, warn }) {
  if (commit) {
    if (!SHA.test(commit)) throw new Error(`The commit "${commit}" is not a full 40-character SHA.`);
    const { json } = await request({ url: `${base}/compare/${commit}...${headSha}` });
    if (json.status !== "ahead" && json.status !== "identical") throw new Error(`The commit ${commit} is not on the branch ${branch}.`);
    const state = checkState(await listCheckRuns(request, base, commit));
    if (!state.green) throw new Error(`The commit ${commit} is not green: ${state.problems.join("; ")}.`);
    return commit;
  }
  let sha = headSha;
  for (let count = 0; sha && count < FIRST_PARENT_LIMIT; count += 1) {
    if (sha === done) return sha;
    const state = checkState(await listCheckRuns(request, base, sha));
    if (state.green) return sha;
    warn(`Skipping ${sha}, newer than the commit this nightly uses: ${state.problems.join("; ")}.`);
    const { json } = await request({ url: `${base}/commits/${sha}` });
    sha = json.parents?.[0]?.sha;
  }
  throw new Error(`No commit among the newest ${FIRST_PARENT_LIMIT} first-parent commits of ${branch} has every required check green.`);
}

/**
 * Returns the outputs for nightly.yml: mode "build", "skip" (a scheduled run whose commit is already
 * published) or "republish" (publish_run), whether to publish, whether this is a rehearsal, the held
 * platforms, and for a build the commit, branch, date, sequence, version, build number, the platforms
 * to build and the macOS matrix.
 */
export async function selectNightly({ request, git, repo, event, ref, branchVariable = "", commit = "", publish = false, publishRun = "",
  hold = "", rehearsal = false, pushSha = "", now = new Date(), keys = {}, engineWorkflow = "",
  log = console.log, warn = (message) => console.log(`::warning::${message}`) }) {
  if (event === "push") {
    if (ref !== `refs/heads/${REHEARSAL_BRANCH}`) throw new Error(`A push starts the nightly only on ${REHEARSAL_BRANCH}, not ${ref}.`);
    [rehearsal, publish, publishRun, commit, hold] = [true, false, "", "", ""];
  } else if (event === "schedule") {
    [rehearsal, publish, publishRun, commit, hold] = [false, true, "", "", ""];
  } else if (event !== "workflow_dispatch") {
    throw new Error(`The nightly does not run for ${event} events.`);
  }
  const held = parseHold(hold);
  if (rehearsal && (publish || publishRun)) throw new Error("A rehearsal is never published: rehearsal cannot be combined with publish or publish_run.");
  if (rehearsal && held.length) throw new Error("hold is for publishing; a rehearsal builds every platform.");
  if (!rehearsal && ref !== "refs/heads/main") throw new Error(`Only the workflow on main signs or publishes, not ${ref}. Dispatch it from main, or with rehearsal=true.`);
  if (!rehearsal && (!keys.sparkle || !keys.tauri)) {
    throw new Error(`The nightly public keys are missing from ${KEYS_FILE} (it needs "sparkle" and "tauri"). ` +
      "Only an unsigned rehearsal can run without them: dispatch the workflow with rehearsal=true and publish=false.");
  }
  const common = { publish: String(publish), rehearsal: String(rehearsal), hold: held.join(",") };
  if (publishRun) {
    if (!/^[1-9]\d*$/.test(publishRun)) throw new Error(`publish_run "${publishRun}" is not a run id.`);
    if (commit) throw new Error("publish_run publishes an earlier run's files; it takes no commit.");
    return { ...common, mode: "republish", publish: "true", publish_run: publishRun };
  }

  const base = repoPath(repo);
  const published = await publishedNightly(request, repo);
  // A nightly with a held platform or an unfinished publish is not complete, so a scheduled run builds again.
  const done = event === "schedule" && published?.whole && !published.manifest.held?.length ? published.manifest.commit : undefined;
  let branch = REHEARSAL_BRANCH;
  let sha = pushSha;
  if (event === "push") {
    if (!SHA.test(pushSha)) throw new Error(`The pushed commit "${pushSha}" is not a full SHA.`);
    log(`Rehearsal of the pushed commit ${sha}; its checks are not read.`);
  } else {
    branch = checkBranchName(branchVariable.trim() || "main");
    const head = await request({ url: `${base}/branches/${encodeURIComponent(branch)}`, allow404: true });
    if (head.status === 404) throw new Error(`The nightly source branch "${branch}" does not exist in ${repo}. Set NIGHTLY_SOURCE_BRANCH to a branch of this repository.`);
    // GitHub redirects a renamed branch to its new name.
    if (head.json.name !== branch) {
      throw new Error(`The nightly source branch "${branch}" is now "${head.json.name}" in ${repo}. Set NIGHTLY_SOURCE_BRANCH to the branch's current name.`);
    }
    sha = await chooseCommit({ request, base, branch, headSha: head.json.commit.sha, commit, done, warn });
    if (sha === done) {
      log(`The published nightly ${published.manifest.version} already has ${sha}. Nothing to build.`);
      return { ...common, mode: "skip", publish: "false", commit: sha, branch };
    }
    await findEngineProof({ request, base, git, commit: sha, workflowText: engineWorkflow, log });
    if (!rehearsal && git("ls-tree", sha, "--", KEYS_FILE) !== git("ls-tree", "HEAD", "--", KEYS_FILE)) {
      throw new Error(`${KEYS_FILE} at ${sha} is not the one on main, so that build would not accept the updates signed here.`);
    }
  }

  const date = chicagoDate(now);
  const sequence = nextSequence(date, published?.versions);
  const { bytes } = await request({ url: `${base}/contents/apps/desktop/src-tauri/tauri.conf.json?ref=${sha}`, accept: "application/vnd.github.raw+json" });
  const appVersion = JSON.parse(bytes.toString("utf8")).version;
  const tag = await request({ url: `${base}/git/ref/tags/v${appVersion}`, allow404: true });
  const version = nightlyVersion(baseVersionFor(appVersion, tag.status !== 404), date, sequence);
  const newest = published?.versions.at(-1);
  // Sparkle compares the date and sequence, the other updaters the whole version: both must go up.
  if (newest && !(compareNightlyVersions(version, newest) > 0 && date >= published.manifest.date)) {
    const message = `${version} is not newer than the published nightly ${newest}.`;
    if (!rehearsal) throw new Error(`Refusing to build: ${message}`);
    log(`Rehearsal only: ${message}`);
  }
  log(`Nightly ${version} from ${branch} at ${sha}${rehearsal ? ", UNSIGNED REHEARSAL" : ""}.`);
  return {
    ...common, mode: "build", commit: sha, branch, date, sequence: String(sequence), version, build_number: buildNumber(date, sequence),
    build: PLATFORMS.filter((platform) => !held.includes(platform)).join(","),
    mac_matrix: JSON.stringify(MAC_BUILDS.filter(({ platform }) => !held.includes(platform))
      .map((entry) => ({ ...entry, feed: downloadUrl(FEEDS[entry.platform]) })))
  };
}

export async function main(env = process.env) {
  const git = (...args) => {
    const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error?.message || "").trim()}`);
    return result.stdout.trim();
  };
  const outputs = await selectNightly({
    request: createRequest({ token: env.GITHUB_TOKEN }),
    git,
    repo: env.GITHUB_REPOSITORY,
    event: env.EVENT_NAME,
    ref: env.WORKFLOW_REF,
    branchVariable: env.SOURCE_BRANCH,
    commit: env.INPUT_COMMIT.trim(),
    publish: env.INPUT_PUBLISH === "true",
    publishRun: env.INPUT_PUBLISH_RUN.trim(),
    hold: env.INPUT_HOLD,
    rehearsal: env.INPUT_REHEARSAL === "true",
    pushSha: env.PUSH_SHA,
    keys: readNightlyKeys(),
    engineWorkflow: readFileSync(ENGINE_WORKFLOW, "utf8")
  });
  const text = Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join("");
  process.stdout.write(text);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, text);
}

await runMain(import.meta.url, main);

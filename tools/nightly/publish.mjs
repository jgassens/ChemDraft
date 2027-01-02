// Publishes a verified nightly release folder to the ONE GitHub release with tag `nightly`. Node builtins only;
// GitHub is reached only through the injected `request` (github.mjs).
//
//   node tools/nightly/publish.mjs check-run --run-id <id>   (publish_run: the earlier run must qualify)
//   node tools/nightly/publish.mjs publish --dir <dir> --run-id <id> --workflow-commit <sha> [--hold <platforms>]
//                                                            (verifies the folder again, then publishes)
//
// A held platform keeps the files and feed of the published nightly, or has none; the manifest, checksums
// and release text are composed here to say so.
//
// Every write goes through nightlyClient, which accepts only: creating the release with tag `nightly`,
// editing that release, uploading to it, renaming or deleting its own assets, and moving the `nightly`
// tag. Nothing else can be written, so no other release and no branch can change.
//
// The `nightly` tag is the workflow's commit on main, not the built one, which the manifest and release text
// name: GITHUB_TOKEN cannot point it at a commit whose workflow files differ from the default branch's. The
// release is created with target_commitish "main", and no update sends it.
//
// Order, so that the nightly people already have keeps working until the new one is complete:
//   First time (no release, or a draft left by an earlier attempt): a draft gets every file under its
//   final name; each is read back and compared; then the draft is published as a prerelease, never latest.
//   Afterwards: a manifest or feed that a stopped run left only under its temporary name is renamed back
//   first; then the new versioned files are uploaded beside the old ones and read back; then each feed is
//   switched on its own (upload under a temporary name, delete the old feed, rename the new one); then the
//   manifest, the checksums and the release text; then the tag moves (a failure there is only a warning);
//   and only last are the files the new manifest does not name deleted. A rerun picks up where a failed
//   run stopped: files already in place with the right bytes are kept.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createRequest, GitHubError, repoPath, UPLOADS } from "./github.mjs";
import { checksumsText, loadStableKeys, manifestText, verifyRelease } from "./feeds.mjs";
import { CHECKSUMS_NAME, FEEDS, MANIFEST_NAME, NIGHTLY_TAG, parseHold, PLATFORMS, readNightlyKeys, runMain, TEMPORARY_SUFFIX } from "./nightly-files.mjs";
import { compareNightlyVersions } from "./nightly-version.mjs";
import { releaseBody } from "./release-body.mjs";

export const WORKFLOW_PATH = ".github/workflows/nightly.yml";
export const NOTES_PATH = "release-notes/nightly.md";
const NOTES_LIMIT = 20000;
const RENAME_TRIES = 3;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function contentType(name) {
  const plain = name.endsWith(TEMPORARY_SUFFIX) ? name.slice(0, -TEMPORARY_SUFFIX.length) : name;
  if (plain.endsWith(".json")) return "application/json";
  if (plain.endsWith(".xml")) return "application/xml";
  if (plain.endsWith(".txt") || plain.endsWith(".sig")) return "text/plain";
  return "application/octet-stream";
}

/** The only writer: each method refuses anything but the nightly release, its assets and its tag. */
export function nightlyClient(request, repo) {
  const base = repoPath(repo);
  const uploads = `${UPLOADS}/repos/${repo}`;
  let release;
  let assets = [];

  const own = (asset) => {
    if (!release || !assets.some((candidate) => candidate.id === asset?.id)) {
      throw new Error(`Refusing to change asset ${asset?.id}: it is not an asset of the ${NIGHTLY_TAG} release.`);
    }
  };
  const checkRelease = (json) => {
    if (json?.tag_name !== NIGHTLY_TAG) throw new Error(`Refusing to work on release ${json?.id} with tag ${json?.tag_name}; only ${NIGHTLY_TAG}.`);
    return json;
  };

  return {
    get release() { return release; },
    get assets() { return assets; },
    asset(name) { return assets.find((candidate) => candidate.name === name); },

    /** Finds the release with tag `nightly`, draft or published; undefined when there is none. */
    async find() {
      const found = [];
      for (let page = 1; page <= 20; page += 1) {
        const { json } = await request({ url: `${base}/releases?per_page=100&page=${page}` });
        found.push(...json.filter((candidate) => candidate.tag_name === NIGHTLY_TAG));
        if (json.length < 100) break;
      }
      if (found.length > 1) throw new Error(`There are ${found.length} releases with tag ${NIGHTLY_TAG}; there must be one.`);
      if (!found.length) return undefined;
      release = checkRelease(found[0]);
      await this.refresh();
      return release;
    },

    async refresh() {
      release = checkRelease((await request({ url: `${base}/releases/${release.id}` })).json);
      const list = [];
      for (let page = 1; page <= 10; page += 1) {
        const { json } = await request({ url: `${base}/releases/${release.id}/assets?per_page=100&page=${page}` });
        list.push(...json);
        if (json.length < 100) break;
      }
      assets = list;
      return assets;
    },

    async create({ body }) {
      if (release) throw new Error(`The ${NIGHTLY_TAG} release exists already.`);
      release = checkRelease((await request({ method: "POST", url: `${base}/releases`, body: {
        tag_name: NIGHTLY_TAG, target_commitish: "main", name: "Nightly", body, draft: true, prerelease: true, make_latest: "false"
      } })).json);
      assets = [];
      return release;
    },

    async update(fields) {
      if (!release) throw new Error(`No ${NIGHTLY_TAG} release to update.`);
      release = checkRelease((await request({ method: "PATCH", url: `${base}/releases/${release.id}`, body: {
        ...fields, tag_name: NIGHTLY_TAG, prerelease: true, make_latest: "false"
      } })).json);
      return release;
    },

    async upload(name, bytes) {
      if (!release) throw new Error(`No ${NIGHTLY_TAG} release to upload to.`);
      if (this.asset(name)) throw new Error(`${name} is already an asset of the ${NIGHTLY_TAG} release.`);
      const { json } = await request({ method: "POST", url: `${uploads}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
        body: bytes, contentType: contentType(name) });
      assets = [...assets, json];
      return json;
    },

    async remove(asset) {
      own(asset);
      await request({ method: "DELETE", url: `${base}/releases/assets/${asset.id}` });
      assets = assets.filter((candidate) => candidate.id !== asset.id);
    },

    async rename(asset, name) {
      own(asset);
      const { json } = await request({ method: "PATCH", url: `${base}/releases/assets/${asset.id}`, body: { name } });
      if (json.name !== name) throw new Error(`Renaming asset ${asset.id} to ${name} gave ${json.name}.`);
      assets = assets.map((candidate) => (candidate.id === asset.id ? json : candidate));
      return json;
    },

    async moveTag(sha) {
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`"${sha}" is not a commit SHA.`);
      try {
        await request({ method: "PATCH", url: `${base}/git/refs/tags/${NIGHTLY_TAG}`, body: { sha, force: true } });
      } catch (error) {
        // GitHub answers 422 (or 404) when the tag does not exist yet.
        if (!(error instanceof GitHubError) || (error.status !== 422 && error.status !== 404)) throw error;
        await request({ method: "POST", url: `${base}/git/refs`, body: { ref: `refs/tags/${NIGHTLY_TAG}`, sha } });
      }
    },

    async download(asset) {
      own(asset);
      return (await request({ url: `${base}/releases/assets/${asset.id}`, accept: "application/octet-stream" })).bytes;
    }
  };
}

/** Trims the notes text; a blank one is no notes, and one over the limit is refused. */
function checkNotes(text, source) {
  const notes = text.trim();
  if (notes.length > NOTES_LIMIT) throw new Error(`${NOTES_PATH} (${source}) is ${notes.length} characters; the limit is ${NOTES_LIMIT}.`);
  return notes;
}

/**
 * The notes for the release page: the file of the commit that was built, so that a fix and its notes travel
 * together; only when that commit has none, `fallback` (the workflow checkout's copy). An empty file in the
 * built commit means no notes. An error other than 404 is thrown.
 */
export async function readNotes({ request, repo, commit, fallback }) {
  const { status, bytes } = await request({ url: `${repoPath(repo)}/contents/${NOTES_PATH}?ref=${commit}`,
    accept: "application/vnd.github.raw", allow404: true });
  if (status !== 404) return checkNotes(bytes.toString("utf8"), `commit ${commit.slice(0, 12)}`);
  return checkNotes(fallback ?? "", "workflow checkout");
}

const expected = (bytes) => ({ size: bytes.length, sha256: sha256(bytes) });

/** Whether a release asset holds exactly the file described: fully uploaded, same size, same SHA-256. */
async function holds(client, asset, file) {
  if (!asset || asset.state !== "uploaded" || asset.size !== file.size) return false;
  if (typeof asset.digest === "string" && asset.digest) return asset.digest === `sha256:${file.sha256}`;
  return sha256(await client.download(asset)) === file.sha256;
}

/** The published nightly's manifest. */
async function liveManifest(client) {
  const asset = client.asset(MANIFEST_NAME);
  return asset ? JSON.parse((await client.download(asset)).toString("utf8")) : undefined;
}

/** The file names the published feeds and manifest point at. */
async function liveNames(client, live) {
  const names = new Set((live?.files ?? []).map((file) => file.name));
  for (const feed of Object.values(FEEDS)) {
    const asset = client.asset(feed);
    if (!asset) continue;
    for (const [, url] of (await client.download(asset)).toString("utf8").matchAll(/"(https:[^"]+)"/g)) {
      names.add(decodeURIComponent(url.split("/").at(-1)));
    }
  }
  return names;
}

/** The manifest to publish: this nightly's platforms, and for a held one what is published now, if anything. */
export function composeManifest(manifest, hold, live) {
  const held = PLATFORMS.filter((platform) => manifest.held.includes(platform) || hold.includes(platform));
  if (held.length === PLATFORMS.length) throw new Error("Every platform is held; at least one must be published.");
  return {
    ...manifest,
    held,
    platforms: Object.fromEntries(PLATFORMS.map((platform) =>
      [platform, held.includes(platform) ? live?.platforms[platform] ?? null : manifest.platforms[platform]])),
    files: PLATFORMS.flatMap((platform) => ((held.includes(platform) ? live : manifest)?.files ?? []).filter((file) => file.platform === platform))
  };
}

/** Puts NAME in place with these bytes under its final name, replacing a wrong or unfinished copy. */
async function place(client, name, bytes, live = new Set()) {
  const existing = client.asset(name);
  if (await holds(client, existing, expected(bytes))) return;
  if (existing) {
    if (live.has(name)) throw new Error(`The published nightly names ${name}, and the release holds other bytes under that name. Refusing to replace it.`);
    await client.remove(existing);
  }
  await client.upload(name, bytes);
}

/** Reads the release's assets back and requires each named file to be intact. */
async function readBack(client, files) {
  await client.refresh();
  for (const [name, file] of files) {
    if (!(await holds(client, client.asset(name), file))) throw new Error(`${name} did not read back intact.`);
  }
}

async function rename(client, asset, name, log) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await client.rename(asset, name);
    } catch (error) {
      if (attempt >= RENAME_TRIES) throw error;
      log(`Renaming ${asset.name} to ${name} failed (${error instanceof Error ? error.message : String(error)}); trying again.`);
    }
  }
}

/** Gives the manifest and each feed its name back when a stopped swap left only the temporary one. */
async function restoreNames(client, log) {
  for (const name of [MANIFEST_NAME, ...Object.values(FEEDS)]) {
    const temporary = client.asset(`${name}${TEMPORARY_SUFFIX}`);
    if (client.asset(name) || temporary?.state !== "uploaded") continue;
    await rename(client, temporary, name, log);
    log(`Restored ${name}.`);
  }
}

/** Switches the asset NAME to these bytes: upload under a temporary name, delete the old one, rename. */
async function swap(client, name, bytes, log) {
  const temporary = `${name}${TEMPORARY_SUFFIX}`;
  if (await holds(client, client.asset(name), expected(bytes))) return;
  await place(client, temporary, bytes);
  await readBack(client, [[temporary, expected(bytes)]]);
  const next = client.asset(temporary);
  if (client.asset(name)) await client.remove(client.asset(name));
  await rename(client, next, name, log);
  log(`Switched ${name}.`);
}

/**
 * Publishes the nightly described by `manifest`; `files` maps each file it lists to its bytes. The folder
 * they come from must already have passed verifyRelease. `workflowCommit` is the commit on main that the
 * publishing workflow runs at.
 */
export async function publishNightly({ request, repo, manifest, files, workflowCommit, hold = [], workflowNotes, log = console.log,
  warn = (message) => console.log(`::warning::${message}`) }) {
  if (!/^[0-9a-f]{40}$/.test(workflowCommit ?? "")) throw new Error(`The workflow commit "${workflowCommit}" is not a commit SHA.`);
  // Before the first write, so a notes error leaves the release as it was.
  const notes = await readNotes({ request, repo, commit: manifest.commit, fallback: workflowNotes });
  const client = nightlyClient(request, repo);
  const release = await client.find();
  const first = !release || release.draft;
  if (!first) await restoreNames(client, log);
  const live = first ? undefined : await liveManifest(client);
  const final = composeManifest(manifest, hold, live);
  const ours = final.files.filter((file) => !final.held.includes(file.platform));
  const kept = final.files.filter((file) => final.held.includes(file.platform));
  const feeds = ours.filter((file) => file.name === FEEDS[file.platform]);
  const packages = ours.filter((file) => !feeds.includes(file));
  const text = manifestText(final);
  const last = [[MANIFEST_NAME, Buffer.from(text)], [CHECKSUMS_NAME, Buffer.from(checksumsText(final, text))]];
  const names = [...final.files.map((file) => file.name), ...last.map(([name]) => name)];
  const body = releaseBody({ manifest: final, repo, notes });
  const described = (list) => list.map((file) => [file.name, file]);

  if (first) {
    if (!release) await client.create({ body });
    for (const file of ours) await place(client, file.name, files.get(file.name));
    for (const [name, bytes] of last) await place(client, name, bytes);
    await readBack(client, [...described(ours), ...last.map(([name, bytes]) => [name, expected(bytes)])]);
    for (const asset of client.assets.filter((candidate) => !names.includes(candidate.name))) await client.remove(asset);
    await client.update({ name: "Nightly", body, draft: false });
  } else {
    if (!live) throw new Error(`The published nightly has no ${MANIFEST_NAME}, so what it holds is unknown. Delete the release to start again.`);
    // Date and sequence are the macOS build number, compared on their own so that it never goes down.
    // Only the run that published a build number may publish it again.
    const order = compareNightlyVersions(final.version, live.version);
    const sameBuild = final.date === live.date && final.sequence === live.sequence;
    if (order < 0 || final.date < live.date || (final.date === live.date && final.sequence < live.sequence)) {
      throw new Error(`Refusing to publish ${final.version} (build ${final.buildNumber}): the published nightly is the newer ${live.version} (build ${live.buildNumber}).`);
    }
    if (sameBuild && (order !== 0 || final.runId !== live.runId)) {
      throw new Error(`Refusing to publish ${final.version} (build ${final.buildNumber}): run ${live.runId} already published that build number, as ${live.version}.`);
    }
    for (const file of kept) {
      if (!(await holds(client, client.asset(file.name), file))) {
        throw new Error(`Cannot hold ${file.platform}: ${file.name} is not the file the published manifest names. An earlier publish stopped partway; rerun it, or publish ${file.platform} too.`);
      }
    }
    const inUse = await liveNames(client, live);
    for (const file of packages) await place(client, file.name, files.get(file.name), inUse);
    await readBack(client, described(packages));
    for (const file of feeds) await swap(client, file.name, files.get(file.name), log);
    for (const [name, bytes] of last) await swap(client, name, bytes, log);
    await client.update({ name: "Nightly", body });
  }
  log(`Published nightly ${final.version}${final.held.length ? `, holding ${final.held.join(", ")}` : ""}.`);

  try {
    await client.moveTag(workflowCommit);
  } catch (error) {
    warn(`The ${NIGHTLY_TAG} tag could not be moved to ${workflowCommit}: ${error instanceof Error ? error.message : String(error)}`);
  }

  await client.refresh();
  for (const asset of client.assets.filter((candidate) => !names.includes(candidate.name))) {
    await client.remove(asset);
    log(`Deleted ${asset.name}.`);
  }
}

/** publish_run: the earlier run must be this workflow, on main, finished and successful. */
export async function checkEarlierRun({ request, repo, runId }) {
  if (!/^[1-9]\d*$/.test(String(runId ?? ""))) throw new Error(`"${runId}" is not a run id.`);
  const { json: run } = await request({ url: `${repoPath(repo)}/actions/runs/${runId}` });
  const problems = [];
  if (run.repository?.full_name !== repo) problems.push(`it belongs to ${run.repository?.full_name}`);
  if (run.path?.split("@")[0] !== WORKFLOW_PATH) problems.push(`it is ${run.path}, not ${WORKFLOW_PATH}`);
  if (run.head_branch !== "main") problems.push(`it ran on ${run.head_branch}, not main`);
  if (run.event !== "schedule" && run.event !== "workflow_dispatch") problems.push(`it was started by ${run.event}`);
  if (run.status !== "completed" || run.conclusion !== "success") problems.push(`it is ${run.status}/${run.conclusion}, not completed/success`);
  if (problems.length) throw new Error(`Run ${runId} cannot be published: ${problems.join("; ")}.`);
  return run;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: Object.fromEntries(
    ["dir", "run-id", "hold", "workflow-commit"].map((name) => [name, { type: "string" }])
  ) });
  const request = createRequest({ token: env.GITHUB_TOKEN });
  const repo = env.GITHUB_REPOSITORY;
  if (command === "check-run") {
    await checkEarlierRun({ request, repo, runId: values["run-id"] });
    console.log(`Run ${values["run-id"]} is a successful nightly run on main.`);
  } else if (command === "publish") {
    const manifest = verifyRelease({ dir: values.dir, keys: readNightlyKeys(), stableKeys: loadStableKeys() });
    if (manifest.runId !== values["run-id"]) throw new Error(`The release files were made by run ${manifest.runId}, not ${values["run-id"]}.`);
    const files = new Map(manifest.files.map(({ name }) => [name, readFileSync(join(values.dir, name))]));
    await publishNightly({ request, repo, manifest, files, workflowCommit: values["workflow-commit"], hold: parseHold(values.hold),
      workflowNotes: existsSync(NOTES_PATH) ? readFileSync(NOTES_PATH, "utf8") : undefined });
  } else {
    throw new Error("Usage: publish.mjs check-run --run-id <id> | publish --dir <dir> --run-id <id> --workflow-commit <sha> [--hold <platforms>]");
  }
}

await runMain(import.meta.url, main);

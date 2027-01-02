import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { buildRelease, checksumsText, manifestText, parseNightlyAppcast } from "./feeds.mjs";
import { CHECKSUMS_NAME, FEEDS, MANIFEST_NAME, PLATFORMS } from "./nightly-files.mjs";
import { FakeGitHub, nightlyKeys, REPO, sha, sha256, stableTestKeys, stageArtifacts, temporaryFolder } from "./nightly-test-fixtures.mjs";
import { releaseBody } from "./release-body.mjs";
import { createRequest } from "./github.mjs";
import { checkEarlierRun, nightlyClient, NOTES_PATH, publishNightly, readNotes } from "./publish.mjs";

const OLD = "1.2.7-nightly.20270101";
const NEW = "1.2.7-nightly.20270102";
const WORKFLOW = sha("a");

function nightly(t, version, { hold = [], commit = sha(version.at(-1)), salt, runId = "7" } = {}) {
  const dir = temporaryFolder(t);
  stageArtifacts(join(dir, "in"), version, { platforms: PLATFORMS.filter((platform) => !hold.includes(platform)), salt });
  const manifest = buildRelease({ input: join(dir, "in"), out: join(dir, "out"), commit, branch: "main", version, runId, hold,
    keys: nightlyKeys.public, stableKeys: stableTestKeys });
  const files = new Map(manifest.files.map(({ name }) => [name, readFileSync(join(dir, "out", name))]));
  return { manifest, files, dir: join(dir, "out") };
}

const publish = (github, { manifest, files }, options = {}) =>
  publishNightly({ request: github.request, repo: REPO, manifest, files, workflowCommit: WORKFLOW, log: () => {}, warn: () => {}, ...options });

/** What an installed nightly finds: the version its feed offers, or undefined when the feed is not there. */
function offered(github, platform) {
  const feed = github.download(FEEDS[platform])?.toString("utf8");
  if (feed === undefined) return undefined;
  if (platform.startsWith("macos")) {
    const item = parseNightlyAppcast(feed);
    assert.equal(github.download(item.url)?.length, item.length, `${platform}: the feed names a file that is not there`);
    return item.shortVersion;
  }
  const { version, platforms } = JSON.parse(feed);
  for (const { url, signature } of Object.values(platforms)) {
    assert.ok(github.download(url), `${platform}: the feed names ${url}, which is not there`);
    assert.equal(github.download(`${url}.sig`).toString("utf8").trim(), signature);
  }
  return version;
}
const offers = (github) => PLATFORMS.map((platform) => offered(github, platform));

/** The release is exactly this manifest: every file intact, nothing else, and the page says so. */
function assertComplete(github, versions) {
  const release = github.nightly();
  const manifest = JSON.parse(github.download(MANIFEST_NAME).toString("utf8"));
  assert.deepEqual(release.assets.map((asset) => asset.name).sort(), [...manifest.files.map((file) => file.name), MANIFEST_NAME, CHECKSUMS_NAME].sort());
  for (const file of manifest.files) assert.equal(sha256(github.download(file.name)), file.sha256);
  assert.equal(github.download(CHECKSUMS_NAME).toString("utf8"), checksumsText(manifest));
  assert.deepEqual(offers(github), versions);
  // The tag points at the workflow's commit; the manifest and page name the built one.
  assert.deepEqual([github.tags.nightly, release.target_commitish], [WORKFLOW, "main"]);
  assert.match(manifest.commitNote, /tag does not mark it/);
  assert.ok(release.body.includes(manifest.commit) && release.body.includes("tag does not mark this commit"));
  assert.deepEqual([release.draft, release.prerelease, release.make_latest, release.name], [false, true, "false", "Nightly"]);
  assert.ok(release.body.includes(manifest.version));
  return manifest;
}

const four = (version) => PLATFORMS.map(() => version);

test("the first nightly is uploaded to a draft, then published as a prerelease that is never latest", async (t) => {
  const github = new FakeGitHub();
  const built = nightly(t, NEW);
  await publish(github, built);
  assertComplete(github, four(NEW));
  assert.equal(github.writes[0], `POST /repos/${REPO}/releases`);
  // Without a hold, the manifest and checksums published are the ones the feeds job wrote.
  for (const name of [MANIFEST_NAME, CHECKSUMS_NAME]) assert.deepEqual(github.download(name), readFileSync(join(built.dir, name)));
});

test("an update switches the feeds after every new file is up, and deletes old files last", async (t) => {
  const github = new FakeGitHub();
  await publish(github, nightly(t, OLD));
  github.writes = [];
  await publish(github, nightly(t, NEW));
  assertComplete(github, four(NEW));
  const at = (pattern) => github.writes.map((write, index) => (pattern.test(write) ? index : -1)).filter((index) => index >= 0);
  const packages = at(/POST .*ChemDraft-Nightly_/);
  const feeds = at(/POST .*(?:appcast|latest).*\.next$/);
  const manifest = at(/POST .*manifest\.json\.next$/);
  assert.equal(packages.length, 8);
  assert.equal(feeds.length, 4);
  assert.ok(packages.at(-1) < feeds[0] && feeds.at(-1) < manifest[0] && manifest[0] < at(/git\/refs/)[0]);
  assert.match(github.writes.at(-1), /^DELETE /);
  assert.equal(github.writes.slice(at(/git\/refs/)[0] + 1).every((write) => write.startsWith("DELETE ")), true);
});

for (const failWhen of ["before", "after"]) {
  test(`a failure ${failWhen} any write leaves working updates, and a rerun finishes`, async (t) => {
    const old = nightly(t, OLD);
    const next = nightly(t, NEW);
    const later = nightly(t, "1.2.7-nightly.20270103");
    for (const { start, first } of [{ start: [], first: true }, { start: [old], first: false }]) {
      const counter = new FakeGitHub();
      for (const built of start) await publish(counter, built);
      const offset = counter.writes.length;
      await publish(counter, next);
      const total = counter.writes.length - offset;
      const firstSwitch = counter.writes.slice(offset).findIndex((write) => /^DELETE /.test(write));
      for (let step = 0; step < total; step += 1) {
        for (const rerun of [next, later]) {
          const github = new FakeGitHub();
          const stable = github.addRelease("v1.2.6", { "latest.json": "stable" });
          const before = structuredClone(stable);
          for (const built of start) await publish(github, built);
          Object.assign(github, { failAt: offset + step, failWhen });
          let failed = false;
          await publish(github, next).catch((error) => {
            assert.match(error.message, /injected/);
            failed = true;
          });
          const label = `${first ? "first" : "update"}, write ${step}: ${github.writes[offset + step]}`;
          const versions = offers(github);
          if (first) {
            // Nobody sees an incomplete first nightly: all four platforms or none.
            assert.ok(versions.every((version) => version === undefined) || versions.every((version) => version === NEW), label);
          } else {
            if (failed && step < firstSwitch) assert.deepEqual(versions, four(OLD), label);
            // A single feed can be missing while it is being renamed; every other names files that are there.
            assert.ok(versions.filter((version) => version === undefined).length <= 1, label);
            for (const version of versions) assert.ok([OLD, NEW, undefined].includes(version), label);
          }
          github.failAt = undefined;
          await publish(github, rerun);
          assertComplete(github, four(rerun.manifest.version));
          assert.deepEqual(structuredClone(stable), before, "the stable release changed");
          assert.equal(github.releases.length, 2);
        }
      }
    }
  });
}

test("a manifest or feed left under its temporary name gets its name back before anything else", async (t) => {
  const old = nightly(t, OLD);
  const next = nightly(t, NEW);
  for (const name of [MANIFEST_NAME, FEEDS.windows]) {
    const stopped = async () => {
      const github = new FakeGitHub();
      await publish(github, old);
      // The old file is deleted and every try to rename the new one fails.
      const fetch = github.fetch.bind(github);
      github.fetch = (url, options) => (options.method === "PATCH" && options.body === JSON.stringify({ name })
        ? new Response("{}", { status: 502 }) : fetch(url, options));
      await assert.rejects(publish(github, next));
      github.fetch = fetch;
      assert.equal(github.download(name), undefined);
      assert.ok(github.download(`${name}.next`));
      github.writes = [];
      return github;
    };
    const counter = await stopped();
    const restored = counter.nightly().assets.find((asset) => asset.name === `${name}.next`).id;
    await publish(counter, next);
    assert.equal(counter.writes[0], `PATCH /repos/${REPO}/releases/assets/${restored}`, name);
    assertComplete(counter, four(NEW));
    // A second interruption, at any write, never leaves the release without it.
    for (let step = 0; step < counter.writes.length; step += 1) {
      for (const failWhen of ["before", "after"]) {
        const github = await stopped();
        Object.assign(github, { failAt: step, failWhen });
        await publish(github, nightly(t, "1.2.7-nightly.20270103")).catch((error) => assert.match(error.message, /injected/));
        assert.ok(github.download(name) ?? github.download(`${name}.next`), `${name} is gone after write ${step}`);
        if (step > 0) assert.ok(github.download(MANIFEST_NAME) ?? github.download(`${MANIFEST_NAME}.next`));
      }
    }
  }
});

test("no update of an existing release names a commit", async (t) => {
  const github = new FakeGitHub();
  const sent = [];
  const fetch = github.fetch.bind(github);
  github.fetch = (url, options) => {
    if (options.method !== "GET" && /\/releases(\/\d+)?$/.test(new URL(url).pathname)) sent.push([options.method, JSON.parse(options.body).target_commitish]);
    return fetch(url, options);
  };
  await publish(github, nightly(t, OLD));
  await publish(github, nightly(t, NEW));
  assert.deepEqual(sent, [["POST", "main"], ["PATCH", undefined], ["PATCH", undefined]]);
});

test("the published version again needs the same run, and the build number never goes down", async (t) => {
  const github = new FakeGitHub();
  await publish(github, nightly(t, NEW));
  const writes = github.writes.length;
  await assert.rejects(publish(github, nightly(t, NEW, { runId: "8" })), /run 7 already published that build number/);
  // A higher base version does not excuse an earlier date.
  await assert.rejects(publish(github, nightly(t, "1.2.8-nightly.20270101")), /the newer 1\.2\.7-nightly\.20270102 \(build 20270102\.1\)/);
  // Nor the same date and sequence.
  await assert.rejects(publish(github, nightly(t, "1.2.8-nightly.20270102", { runId: "8" })), /run 7 already published that build number/);
  assert.equal(github.writes.length, writes);
  await publish(github, nightly(t, `${NEW}.2`, { runId: "8" }));
  await assert.rejects(publish(github, nightly(t, "1.2.8-nightly.20270102", { runId: "9" })), /\(build 20270102\.2\)/);
  // The same run again is allowed.
  await publish(github, nightly(t, `${NEW}.2`, { runId: "8" }));
  assertComplete(github, four(`${NEW}.2`));
});

test("a rename that fails once is tried again in the same run", async (t) => {
  const github = new FakeGitHub();
  await publish(github, nightly(t, OLD));
  const next = nightly(t, NEW);
  const isRename = (write) => /^PATCH .*\/releases\/assets\//.test(write);
  const fetch = github.fetch.bind(github);
  let failures = 2;
  github.fetch = (url, options) => (options.method === "PATCH" && isRename(`PATCH ${new URL(url).pathname}`) && failures-- > 0
    ? new Response("{}", { status: 502 }) : fetch(url, options));
  await publish(github, next);
  assertComplete(github, four(NEW));
});

test("a tag that cannot be moved is a warning", async (t) => {
  const github = new FakeGitHub();
  await publish(github, nightly(t, OLD));
  const fetch = github.fetch.bind(github);
  github.fetch = (url, options) => (url.includes("/git/refs") ? new Response("{}", { status: 403 }) : fetch(url, options));
  const warnings = [];
  await publish(github, nightly(t, NEW), { warn: (message) => warnings.push(message) });
  assert.equal(warnings.length, 1);
  assert.deepEqual(offers(github), four(NEW));
  assert.equal(github.nightly().assets.some((asset) => asset.name.includes(OLD)), false);
});

test("a held platform keeps its files and feed, or has none, and the manifest and page say so", async (t) => {
  const github = new FakeGitHub();
  const macs = ["macos-arm64", "macos-x86_64"];
  // No earlier nightly: nothing for the Macs.
  await publish(github, nightly(t, OLD, { hold: macs }));
  let manifest = assertComplete(github, [undefined, undefined, OLD, OLD]);
  assert.deepEqual(manifest.held, macs);
  assert.equal(manifest.platforms["macos-arm64"], null);
  assert.match(github.nightly().body, /macOS \(Intel\):\*\* no nightly build yet/);
  // All four, then Windows held when publishing a run that built it.
  await publish(github, nightly(t, NEW));
  const feed = github.download(FEEDS.windows);
  const third = nightly(t, "1.2.7-nightly.20270103");
  await publish(github, third, { hold: ["windows"] });
  const expected = [third.manifest.version, third.manifest.version, NEW, third.manifest.version];
  manifest = assertComplete(github, expected);
  assert.deepEqual(github.download(FEEDS.windows), feed);
  assert.deepEqual(manifest.platforms.windows, { version: NEW, commit: sha(2) });
  assert.match(github.nightly().body, /This is the earlier build 1\.2\.7-nightly\.20270102; this nightly did not update it\./);
  // The same publish again changes nothing but the release text and tag.
  github.writes = [];
  await publish(github, third, { hold: ["windows"] });
  assertComplete(github, expected);
  assert.equal(github.writes.length, 2);
  // Every platform held leaves nothing to publish.
  await assert.rejects(publish(github, nightly(t, "1.2.7-nightly.20270104", { hold: macs }), { hold: ["windows", "linux"] }), /at least one/);
});

test("a platform whose feed a stopped publish already switched cannot be held", async (t) => {
  const github = new FakeGitHub();
  await publish(github, nightly(t, OLD));
  const next = nightly(t, NEW);
  const fetch = github.fetch.bind(github);
  github.fetch = (url, options) => (url.includes("manifest.json.next") ? new Response("{}", { status: 502 }) : fetch(url, options));
  await assert.rejects(publish(github, next));
  github.fetch = fetch;
  const writes = github.writes.length;
  await assert.rejects(publish(github, nightly(t, "1.2.7-nightly.20270103"), { hold: ["windows"] }), /Cannot hold windows/);
  assert.equal(github.writes.length, writes);
  assert.deepEqual(offers(github), four(NEW));
});

test("an older nightly, and other bytes under a published name, are refused before any write", async (t) => {
  const github = new FakeGitHub();
  await publish(github, nightly(t, NEW));
  const writes = github.writes.length;
  await assert.rejects(publish(github, nightly(t, OLD)), /the newer 1\.2\.7-nightly\.20270102/);
  await assert.rejects(publish(github, nightly(t, NEW, { salt: "other" })), /Refusing to replace it/);
  assert.equal(github.writes.length, writes);
  assertComplete(github, four(NEW));
});

test("the writer refuses every release, asset and tag but the nightly's", async () => {
  const github = new FakeGitHub();
  const stable = github.addRelease("v1.2.6", { "latest.json": "stable" });
  const client = nightlyClient(github.request, REPO);
  assert.equal(await client.find(), undefined);
  await assert.rejects(client.update({ body: "x" }), /No nightly release/);
  await assert.rejects(client.upload("x", Buffer.from("x")), /No nightly release/);
  await assert.rejects(client.remove(stable.assets[0]), /not an asset of the nightly release/);
  await client.create({ body: "" });
  await assert.rejects(client.remove(stable.assets[0]), /not an asset of the nightly release/);
  await assert.rejects(client.rename(stable.assets[0], "y"), /not an asset of the nightly release/);
  // A release answering under another tag is refused, whatever its id.
  github.nightly().tag_name = "v9.9.9";
  await assert.rejects(client.refresh(), /only nightly/);
  assert.deepEqual(github.writes, [`POST /repos/${REPO}/releases`]);
  github.addRelease("nightly");
  github.addRelease("nightly");
  await assert.rejects(nightlyClient(github.request, REPO).find(), /there must be one/);
});

test("publish_run takes only a successful run of this workflow on main", async () => {
  const good = { repository: { full_name: REPO }, path: ".github/workflows/nightly.yml", head_branch: "main", event: "workflow_dispatch", status: "completed", conclusion: "success" };
  const check = (run) => checkEarlierRun({ request: async () => ({ json: run }), repo: REPO, runId: "12" });
  await check(good);
  await check({ ...good, path: ".github/workflows/nightly.yml@main", event: "schedule" });
  for (const change of [{ path: ".github/workflows/ci.yml" }, { head_branch: "nightly-rehearsal" }, { event: "push" }, { conclusion: "failure" },
    { status: "in_progress", conclusion: null }, { repository: { full_name: "someone/ChemDraft" } }]) {
    await assert.rejects(check({ ...good, ...change }), /Run 12 cannot be published/);
  }
  await assert.rejects(checkEarlierRun({ request: async () => ({ json: good }), repo: REPO, runId: "12; x" }), /not a run id/);
});

test("the manifest text is the same whoever composes it", (t) => {
  const { manifest, dir } = nightly(t, NEW);
  assert.equal(manifestText(manifest), readFileSync(join(dir, MANIFEST_NAME), "utf8"));
});

test("the release page opens with the test request, then the notes of the built commit, then the install steps", async (t) => {
  const built = nightly(t, NEW, { commit: sha("b") });
  const github = new FakeGitHub();
  github.contents[`${sha("b")}:${NOTES_PATH}`] = "\n  Known problem: one.\n\n";
  await publish(github, built, { workflowNotes: "Main notes." });
  const { body } = github.nightly();
  assert.ok(body.startsWith("**Help test this build.** Nobody has tried this exact build by hand yet."));
  const order = ["**Help test this build.**", "These builds are made automatically", "**Version:**", "**Source:**", "Known problem: one.", "## Installing"].map((text) => body.indexOf(text));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order.every((index) => index >= 0));
  assert.ok(!body.includes("Main notes."));
});

test("without a file in the built commit the workflow checkout's copy is used, and without either there are no notes", async (t) => {
  const built = nightly(t, NEW);
  const withMain = new FakeGitHub();
  await publish(withMain, built, { workflowNotes: "Main notes.\n" });
  assert.ok(withMain.nightly().body.includes("\nMain notes.\n\n## Installing"));
  const none = new FakeGitHub();
  await publish(none, built, { workflowNotes: "  \n" });
  assert.equal(none.nightly().body, releaseBody({ manifest: JSON.parse(none.download(MANIFEST_NAME).toString("utf8")), repo: REPO }));
});

test("an empty notes file in the built commit means no notes and does not fall back", async (t) => {
  const built = nightly(t, NEW);
  const github = new FakeGitHub();
  github.contents[`${built.manifest.commit}:${NOTES_PATH}`] = "";
  await publish(github, built, { workflowNotes: "Main notes." });
  assert.ok(!github.nightly().body.includes("Main notes."));
});

test("a notes error other than 404, or notes over 20,000 characters, fail before the release changes", async (t) => {
  const built = nightly(t, NEW);
  const failing = new FakeGitHub();
  failing.contentsStatus = 502;
  await assert.rejects(publish(failing, built), /502/);
  assert.deepEqual([failing.writes, failing.releases], [[], []]);
  const big = new FakeGitHub();
  big.contents[`${built.manifest.commit}:${NOTES_PATH}`] = "x".repeat(20001);
  await assert.rejects(publish(big, built), /limit is 20000/);
  assert.deepEqual(big.writes, []);
  const oldBuilt = nightly(t, OLD);
  const published = new FakeGitHub();
  await publish(published, oldBuilt);
  const before = published.nightly().body;
  published.writes.length = 0;
  published.contentsStatus = 500;
  await assert.rejects(publish(published, built), /500/);
  assert.deepEqual(published.writes, []);
  assert.equal(published.nightly().body, before);
});

test("readNotes reads Markdown through the real request function when GitHub echoes the accept value", async () => {
  const markdown = "# Notes\n\nA fix.\n";
  const fetch = async (_url, { headers }) => new Response(markdown, {
    status: 200, headers: { "content-type": `${headers.accept}; charset=utf-8` } });
  const request = createRequest({ token: "t", fetch });
  const notes = await readNotes({ request, repo: REPO, commit: sha("a"), fallback: "" });
  assert.equal(notes.trim(), markdown.trim());
});

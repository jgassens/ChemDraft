import assert from "node:assert/strict";
import { appendFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { sparkleSidecar } from "../release/sign-macos-app.mjs";
import { buildRelease, loadStableKeys, parseNightlyAppcast, verifyRelease } from "./feeds.mjs";
import { FEEDS, MANIFEST_NAME, nightlyFiles, parseHold, PLATFORMS } from "./nightly-files.mjs";
import { nightlyKeys, sha, stableTestKeys, stageArtifacts, temporaryFolder } from "./nightly-test-fixtures.mjs";

const VERSION = "1.2.7-nightly.20270102.2";
const files = nightlyFiles(VERSION);
const keys = nightlyKeys.public;

function build(t, { change = () => {}, hold = [], platforms = PLATFORMS, ...options } = {}) {
  const dir = temporaryFolder(t);
  const input = join(dir, "in");
  stageArtifacts(input, VERSION, { platforms });
  change(input);
  const out = join(dir, "out");
  const manifest = buildRelease({ input, out, commit: sha(1), branch: "main", version: VERSION, runId: "42", hold, keys, stableKeys: stableTestKeys, ...options });
  return { manifest, out };
}

test("a complete nightly has the four feeds, each naming its own signed files under the nightly tag", (t) => {
  const { manifest, out } = build(t);
  const base = "https://github.com/jgassens/ChemDraft/releases/download/nightly/";
  assert.deepEqual(readdirSync(out).sort(), [...Object.values(files), `${files.exe}.sig`, `${files.deb}.sig`, `${files.appimage}.sig`,
    "nightly-appcast.xml", "nightly-appcast-intel.xml", "nightly-latest.json", "nightly-latest-linux.json", "nightly-manifest.json", "SHA256SUMS-nightly.txt"].sort());
  const arm = parseNightlyAppcast(readFileSync(join(out, "nightly-appcast.xml"), "utf8"));
  assert.deepEqual([arm.version, arm.shortVersion, arm.hardware, arm.url], ["20270102.2", VERSION, "arm64", base + files.dmgArm64]);
  const windows = JSON.parse(readFileSync(join(out, "nightly-latest.json"), "utf8"));
  assert.deepEqual(Object.keys(windows), ["version", "notes", "pub_date", "platforms"]);
  assert.equal(windows.platforms["windows-x86_64-nsis"].url, base + files.exe);
  const linux = JSON.parse(readFileSync(join(out, "nightly-latest-linux.json"), "utf8"));
  assert.deepEqual(Object.keys(linux.platforms), ["linux-x86_64-deb", "linux-x86_64-appimage"]);
  assert.deepEqual([manifest.commit, manifest.branch, manifest.version, manifest.date, manifest.sequence, manifest.runId, manifest.files.length],
    [sha(1), "main", VERSION, "20270102", 2, "42", 12]);
});

test("the sidecar sign-macos-app writes is the one the feeds job reads", (t) => {
  const plist = { CFBundleVersion: "20270102.2", CFBundleShortVersionString: VERSION, LSMinimumSystemVersion: "11.0" };
  const { out } = build(t, { change: (input) => {
    const dmg = join(input, "nightly-macos-arm64", files.dmgArm64);
    rmSync(`${dmg}.sparkle.json`);
    sparkleSidecar({ dmg, signUpdate: "sign_update" }, {
      env: { SPARKLE_PRIVATE_KEY: "fake" }, publicKey: () => keys.sparkle, mount: (_dmg, check) => [check("ChemDraft Nightly.app")],
      run: (command) => ({ status: 0, stdout: command === "sign_update" ? nightlyKeys.signSparkle(readFileSync(dmg)) : JSON.stringify(plist) })
    });
  } });
  const item = parseNightlyAppcast(readFileSync(join(out, "nightly-appcast.xml"), "utf8"));
  assert.deepEqual([item.version, item.shortVersion, item.minimumSystemVersion], ["20270102.2", VERSION, "11.0"]);
});

test("a missing platform, package, signature or sidecar stops the nightly", (t) => {
  for (const platform of PLATFORMS) {
    assert.throws(() => build(t, { platforms: PLATFORMS.filter((name) => name !== platform) }), new RegExp(`The ${platform} files are missing`));
  }
  for (const path of [["nightly-linux", files.appimage], ["nightly-signatures", `${files.exe}.sig`], ["nightly-macos-arm64", `${files.dmgArm64}.sparkle.json`], ["nightly-macos-x86_64", files.dmgX86_64]]) {
    assert.throws(() => build(t, { change: (input) => rmSync(join(input, ...path)) }), /missing|exactly one sidecar/);
  }
});

test("a held platform is left out, and only a held one", (t) => {
  const { manifest, out } = build(t, { hold: ["macos-arm64", "macos-x86_64"], platforms: ["windows", "linux"] });
  assert.deepEqual(manifest.held, ["macos-arm64", "macos-x86_64"]);
  assert.equal(readdirSync(out).some((name) => /appcast|dmg/.test(name)), false);
  assert.deepEqual(parseHold(" linux, macos-arm64 "), ["macos-arm64", "linux"]);
  assert.deepEqual(parseHold(), []);
  assert.throws(() => parseHold("macos"), /hold names macos/);
  assert.throws(() => parseHold(PLATFORMS.join(",")), /at least one/);
});

test("changed bytes, another version's signature and a wrong sidecar are refused", (t) => {
  for (const [folder, name] of [["windows", files.exe], ["linux", files.deb], ["macos-arm64", files.dmgArm64]]) {
    assert.throws(() => build(t, { change: (input) => appendFileSync(join(input, `nightly-${folder}`, name), "x") }), /verification failed|gives size/);
  }
  assert.throws(() => build(t, { change: (input) => writeFileSync(join(input, "nightly-signatures", `${files.deb}.sig`),
    nightlyKeys.signTauri(Buffer.from(files.deb), "1.2.7-nightly.20270101")) }), /is for version 1\.2\.7-nightly\.20270101/);
  for (const change of [{ CFBundleVersion: "20270102.1" }, { CFBundleShortVersionString: "1.2.7" }, { LSMinimumSystemVersion: undefined }, { edSignature: Buffer.alloc(64).toString("base64") }, { file: files.dmgX86_64 }]) {
    assert.throws(() => build(t, { change: (input) => {
      const path = join(input, "nightly-macos-arm64", `${files.dmgArm64}.sparkle.json`);
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), ...change }));
    } }), /sidecar/);
  }
});

test("missing nightly keys and a nightly key equal to the stable one are refused", (t) => {
  assert.throws(() => build(t, { keys: { tauri: keys.tauri } }), /public keys are missing/);
  assert.throws(() => build(t, { stableKeys: { ...stableTestKeys, tauri: [keys.tauri] } }), /Tauri public key is the stable key/);
  assert.throws(() => build(t, { stableKeys: { ...stableTestKeys, sparkle: [keys.sparkle] } }), /Sparkle public key is the stable key/);
  const stable = loadStableKeys();
  assert.ok(stable.tauri.length >= 2 && stable.sparkle.length >= 1);
});

test("a finished folder is refused after any change", (t) => {
  for (const change of [
    (out) => appendFileSync(join(out, files.exe), "x"),
    (out) => writeFileSync(join(out, "extra.txt"), "x"),
    (out) => rmSync(join(out, FEEDS.linux)),
    (out) => writeFileSync(join(out, FEEDS.windows), readFileSync(join(out, FEEDS.windows), "utf8").replace("/nightly/", "/v1.2.6/")),
    (out) => writeFileSync(join(out, MANIFEST_NAME), readFileSync(join(out, MANIFEST_NAME), "utf8").replace(sha(1), sha(2)))
  ]) {
    const { out } = build(t);
    verifyRelease({ dir: out, keys, stableKeys: stableTestKeys });
    change(out);
    assert.throws(() => verifyRelease({ dir: out, keys, stableKeys: stableTestKeys }));
  }
});

import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";
import {
  NIGHTLY_FEED_BASE,
  createNightlyBuild,
  nightlyBaseVersion,
  nightlyFeed,
  nightlyInfoPlist,
  nightlyVersions,
  validateNightlyKeys
} from "./nightly-build-config.mjs";

// Made-up public keys in the real formats.
const sparkleKey = (fill) => Buffer.alloc(32, fill).toString("base64");
const tauriKey = (fill, id = fill, comment = "test key") => Buffer.from(
  `untrusted comment: ${comment}\n${Buffer.concat([Buffer.from("Ed"), Buffer.alloc(8, id), Buffer.alloc(32, fill)]).toString("base64")}\n`
).toString("base64");
const keys = { sparkle: sparkleKey(1), tauri: tauriKey(1) };
const stableKeys = { sparkle: sparkleKey(2), tauri: tauriKey(2) };
const input = {
  versionInConfig: "1.2.6",
  tagExists: true,
  date: "20270102",
  sequence: 1,
  arch: "arm64",
  keys,
  stableKeys
};

test("the base advances only when the config version already has a tag", () => {
  assert.equal(nightlyBaseVersion("1.2.6", true), "1.2.7");
  assert.equal(nightlyBaseVersion("1.2.6", false), "1.2.6");
  assert.deepEqual(nightlyVersions("1.2.7", "20270102", 1), {
    version: "1.2.7-nightly.20270102",
    bundleVersion: "20270102.1"
  });
  assert.deepEqual(nightlyVersions("1.2.7", "20270102", 2), {
    version: "1.2.7-nightly.20270102.2",
    bundleVersion: "20270102.2"
  });
  assert.throws(() => nightlyVersions("1.2.7", "2027-01-02", 1), /YYYYMMDD/);
  assert.throws(() => nightlyVersions("1.2.7", "20270102", 0), /positive integer/);
});

test("each platform and architecture gets only its nightly feed", () => {
  assert.equal(nightlyFeed("macos", "arm64"), `${NIGHTLY_FEED_BASE}nightly-appcast.xml`);
  assert.equal(nightlyFeed("macos", "x86_64"), `${NIGHTLY_FEED_BASE}nightly-appcast-intel.xml`);
  assert.equal(nightlyFeed("windows", "x64"), `${NIGHTLY_FEED_BASE}nightly-latest.json`);
  assert.equal(nightlyFeed("linux", "x64"), `${NIGHTLY_FEED_BASE}nightly-latest-linux.json`);
});

test("missing keys need explicit permission and remove the update channel", () => {
  assert.throws(() => validateNightlyKeys({}, stableKeys), /allow-missing-keys/);
  assert.throws(() => validateNightlyKeys({ sparkle: keys.sparkle }, stableKeys, true), /allow-missing-keys/);
  const disabled = createNightlyBuild({
    ...input,
    platform: "windows",
    keys: {},
    allowMissingKeys: true
  });
  assert.equal(disabled.updates, false);
  assert.equal(disabled.feed, undefined);
  assert.deepEqual(disabled.overlay.plugins.updater, {
    pubkey: "",
    endpoints: [],
    requireSignedVersion: true
  });
  assert.equal(disabled.overlay.bundle.windows.nsis.installMode, "currentUser");

  const mac = createNightlyBuild({
    ...input,
    platform: "macos",
    infoPlistPath: "/tmp/nightly.Info.plist",
    keys: {},
    allowMissingKeys: true
  });
  assert.match(mac.infoPlist, /<key>SUFeedURL<\/key>\s*<string><\/string>/);
  assert.match(mac.infoPlist, /<key>SUPublicEDKey<\/key>\s*<string><\/string>/);
  assert.match(mac.infoPlist, /<key>SUEnableAutomaticChecks<\/key>\s*<true\/>/);
  assert.match(mac.infoPlist, /<key>SUAutomaticallyUpdate<\/key>\s*<false\/>/);
});

test("a nightly key can never be the stable key", () => {
  assert.throws(
    () => validateNightlyKeys({ ...keys, sparkle: stableKeys.sparkle }, stableKeys),
    /must differ/
  );
  assert.throws(
    () => validateNightlyKeys({ ...keys, tauri: stableKeys.tauri }, stableKeys),
    /must differ/
  );
});

test("keys are compared by their key bytes and a malformed one is refused", () => {
  assert.throws(
    () => validateNightlyKeys({ ...keys, tauri: tauriKey(2, 9, "another comment") }, stableKeys),
    /must differ/
  );
  for (const sparkle of ["not base64!", Buffer.alloc(31).toString("base64"), `${keys.sparkle}AAAA`]) {
    assert.throws(() => validateNightlyKeys({ ...keys, sparkle }, stableKeys), /Sparkle key is malformed/);
  }
  for (const tauri of ["not base64!", sparkleKey(3), Buffer.from("untrusted comment: x\nAAAA\n").toString("base64")]) {
    assert.throws(() => validateNightlyKeys({ ...keys, tauri }, stableKeys), /Tauri updater key is malformed/);
  }
});

test("only Windows is limited to NSIS without downgrades", () => {
  const windows = createNightlyBuild({ ...input, platform: "windows", arch: "x64" }).overlay.bundle;
  assert.deepEqual(windows.targets, ["nsis"]);
  assert.equal(windows.windows.allowDowngrades, false);
  const linux = createNightlyBuild({ ...input, platform: "linux", arch: "x64" }).overlay.bundle;
  assert.equal(linux.targets, undefined);
  assert.equal(linux.windows.allowDowngrades, undefined);
});

test("the installer refuses stable's folder, without a dialog when silent or passive", () => {
  const hooks = readFileSync(new URL("../apps/desktop/src-tauri/windows/nightly-installer-hooks.nsh", import.meta.url), "utf8");
  assert.match(hooks, /!macro NSIS_HOOK_PREINSTALL\s+\$\{If\} \$\{FileExists\} "\$INSTDIR\\chemdraft\.exe"/);
  assert.match(hooks, /\$\{IfNot\} \$\{Silent\}\s+\$\{AndIf\} \$PassiveMode <> 1\s+MessageBox [^\n]+\s+\$\{EndIf\}\s+SetErrorLevel 1\s+Quit/);
});

test("Windows and Linux overlays carry their own signed feed and no associations", () => {
  for (const platform of ["windows", "linux"]) {
    const { overlay, feed } = createNightlyBuild({ ...input, platform, arch: "x64" });
    assert.equal(overlay.identifier, "org.chemdraft.desktop.nightly");
    assert.equal(overlay.productName, "ChemDraft Nightly");
    assert.equal(overlay.mainBinaryName, "chemdraft-nightly");
    assert.equal(overlay.version, "1.2.7-nightly.20270102");
    assert.deepEqual(overlay.bundle.fileAssociations, []);
    assert.equal(overlay.bundle.macOS.bundleVersion, "20270102.1");
    assert.equal(overlay.plugins.updater.pubkey, keys.tauri);
    assert.deepEqual(overlay.plugins.updater.endpoints, [feed]);
    assert.equal(overlay.plugins.updater.requireSignedVersion, true);
  }
});

test("Linux deletes stable support files and adds the nightly policy", () => {
  const { overlay } = createNightlyBuild({ ...input, platform: "linux", arch: "x64" });
  assert.deepEqual(overlay.bundle.linux.deb.files, {
    "/usr/share/mime/packages/chemdraft.xml": null,
    "/usr/share/polkit-1/actions/org.chemdraft.update.policy": null,
    "/usr/share/polkit-1/actions/org.chemdraft.nightly.update.policy": "linux/org.chemdraft.nightly.update.policy"
  });
});

test("macOS writes Sparkle's separate numeric bundle version and asks before installing", () => {
  const { overlay, infoPlist, feed } = createNightlyBuild({
    ...input,
    sequence: 2,
    platform: "macos",
    arch: "x86_64",
    infoPlistPath: "/tmp/nightly.Info.plist"
  });
  assert.equal(overlay.version, "1.2.7-nightly.20270102.2");
  assert.equal(overlay.bundle.macOS.bundleVersion, "20270102.2");
  assert.equal(overlay.bundle.macOS.infoPlist, "/tmp/nightly.Info.plist");
  assert.match(infoPlist, new RegExp(`<string>${feed}</string>`));
  assert.ok(infoPlist.includes(`<string>${keys.sparkle}</string>`));
  assert.match(infoPlist, /<key>SUAllowsAutomaticUpdates<\/key>\s*<false\/>/);
  assert.match(infoPlist, /<key>SUAutomaticallyUpdate<\/key>\s*<false\/>/);
  assert.equal(nightlyInfoPlist({ feed, sparkleKey: keys.sparkle }).includes("SUScheduledCheckInterval"), true);
});

const hasDpkg = process.platform === "linux" && spawnSync("dpkg", ["--version"]).status === 0;

test("nightly versions order under dpkg", { skip: !hasDpkg }, () => {
  const versions = [
    "1.2.7-nightly.20270102",
    "1.2.7-nightly.20270102.2",
    "1.2.7-nightly.20270103",
    "1.2.8-nightly.20270101"
  ];
  for (let index = 1; index < versions.length; index += 1) {
    execFileSync("dpkg", ["--compare-versions", versions[index - 1], "lt", versions[index]]);
  }
});

// The script and what it reads, copied beside made-up keys, so the checked-in keys do not matter.
test("the CLI writes the overlay and macOS plist without contacting git", () => {
  const directory = mkdtempSync(join(tmpdir(), "chemdraft-nightly-config-test-"));
  try {
    const tauriDir = join(directory, "apps", "desktop", "src-tauri");
    mkdirSync(tauriDir, { recursive: true });
    mkdirSync(join(directory, "scripts"));
    const script = join(directory, "scripts", "nightly-build-config.mjs");
    copyFileSync(fileURLToPath(new URL("./nightly-build-config.mjs", import.meta.url)), script);
    writeFileSync(join(tauriDir, "Info.plist"), `<key>SUPublicEDKey</key><string>${stableKeys.sparkle}</string>`);
    writeFileSync(join(tauriDir, "tauri.windows.conf.json"), JSON.stringify({ plugins: { updater: { pubkey: stableKeys.tauri } } }));
    const out = join(directory, "overlay.json");
    const run = (fixture) => {
      writeFileSync(join(tauriDir, "nightly-update-keys.json"), JSON.stringify(fixture));
      execFileSync(process.execPath, [
        script,
        "--date", "20270102",
        "--sequence", "1",
        "--platform", "macos",
        "--arch", "arm64",
        "--base-version", "1.2.6",
        "--tag-exists",
        "--allow-missing-keys",
        "--out", out
      ], { stdio: "pipe" });
      return readFileSync(`${out}.Info.plist`, "utf8");
    };
    assert.match(run({ sparkle: "", tauri: "" }), /<key>SUFeedURL<\/key>\s*<string><\/string>/);
    assert.match(run(keys), /nightly-appcast\.xml/);
    const overlay = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(overlay.identifier, "org.chemdraft.desktop.nightly");
    assert.equal(overlay.bundle.macOS.infoPlist, `${out}.Info.plist`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

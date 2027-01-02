import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { macosReleasePlist } from "./macos-build-plist.mjs";

const plistText = (feed) => `<plist><dict>\n  <key>SUFeedURL</key>\n  <string>${feed}</string>\n</dict></plist>\n`;

function fixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), "chemdraft-release-plist-test-"));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const tauriDir = join(rootDir, "apps", "desktop", "src-tauri");
  mkdirSync(tauriDir, { recursive: true });
  writeFileSync(join(tauriDir, "tauri.conf.json"), JSON.stringify({ version: "1.2.3" }));
  writeFileSync(join(tauriDir, "Info.plist"), plistText("stable-arm"));
  writeFileSync(join(tauriDir, "Info.intel.plist"), plistText("stable-intel"));
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: rootDir }).status, 0);
  git("init", "--quiet");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  return rootDir;
}

for (const target of ["aarch64-apple-darwin", "x86_64-apple-darwin"]) {
  test(`a nightly overlay keeps its feed and gains only the source commit (${target})`, (t) => {
    const rootDir = fixture(t);
    const outside = mkdtempSync(join(tmpdir(), "chemdraft-nightly-overlay-test-"));
    t.after(() => rmSync(outside, { recursive: true, force: true }));
    const infoPlist = join(outside, "nightly.Info.plist");
    const overlay = join(outside, "overlay.json");
    writeFileSync(infoPlist, plistText("nightly-feed"));
    writeFileSync(overlay, JSON.stringify({ identifier: "org.chemdraft.desktop.nightly", bundle: { macOS: { infoPlist } } }));
    const release = macosReleasePlist(["build", "--config", overlay], { rootDir, target, stable: true });
    t.after(() => release.cleanup());
    const written = readFileSync(JSON.parse(release.args.at(-1)).bundle.macOS.infoPlist, "utf8");
    assert.equal(written.replace(/  <key>ChemDraftSourceCommit<\/key>\n  <string>[0-9a-f]{40}<\/string>\n/, ""), plistText("nightly-feed"));
    assert.notEqual(written, plistText("nightly-feed"));
  });

  test(`a stable build still takes the stable plist (${target})`, (t) => {
    const rootDir = fixture(t);
    const release = macosReleasePlist(["build"], { rootDir, target, stable: true });
    t.after(() => release.cleanup());
    const written = readFileSync(JSON.parse(release.args.at(-1)).bundle.macOS.infoPlist, "utf8");
    assert.match(written, target.startsWith("x86_64") ? /stable-intel/ : /stable-arm/);
  });
}

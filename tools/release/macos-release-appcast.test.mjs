import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appcastItem, rfc822Date, writeReleaseAppcasts } from "./macos-release-appcast.mjs";
import { parseAppcast, verifyAppcast } from "./macos-appcast.mjs";
import { dmgBytes, sparklePublicKey, sparkleSignature } from "./macos-test-fixtures.mjs";

const repoFeed = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
const VERSION = "9.9.9";
const DATE = new Date(Date.UTC(2027, 0, 2, 17, 4, 5));

test("dates are RFC 822 in UTC", () => {
  assert.equal(rfc822Date(DATE), "Sat, 02 Jan 2027 17:04:05 +0000");
  assert.equal(rfc822Date(new Date(Date.UTC(2026, 11, 28, 5, 6, 7))), "Mon, 28 Dec 2026 05:06:07 +0000");
});

test("a new item has the shape of the items in the checked-in appcast.xml", () => {
  // Rebuild the published 1.2.6 item from its own values; only the date's zone may differ.
  const published = parseAppcast(repoFeed("appcast.xml")).find((entry) => entry.version === "1.2.6");
  const item = appcastItem({
    target: "aarch64-apple-darwin", version: "1.2.6", date: DATE,
    sidecar: { CFBundleVersion: "1.2.6", CFBundleShortVersionString: "1.2.6", LSMinimumSystemVersion: "11.0", size: Number(published.length), edSignature: published.edSignature }
  });
  const withoutDate = (raw) => raw.replace(/<pubDate>[^<]*<\/pubDate>/, "<pubDate/>");
  assert.equal(withoutDate(item), withoutDate(published.raw));
  assert.match(item, /<pubDate>Sat, 02 Jan 2027 17:04:05 \+0000<\/pubDate>/);
});

function fixture(t, { signature = sparkleSignature, sidecar = {}, notes = true, bytes = dmgBytes, version = VERSION } = {}) {
  const root = mkdtempSync(join(tmpdir(), "chemdraft-release-appcast-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [assets, feeds, out, rootDir] = ["assets", "feeds", "out", "repo"].map((name) => join(root, name));
  for (const dir of [assets, feeds, out, join(rootDir, "release-notes", "macos"), join(rootDir, "release-notes", "macos-intel")]) mkdirSync(dir, { recursive: true });
  for (const name of ["appcast.xml", "appcast-intel.xml"]) writeFileSync(join(feeds, name), repoFeed(name));
  for (const [arch, notesDir] of [["aarch64", "macos"], ["x86_64", "macos-intel"]]) {
    const dmg = `ChemDraft_${version}_${arch}.dmg`;
    writeFileSync(join(assets, dmg), bytes);
    writeFileSync(`${join(assets, dmg)}.sparkle.json`, JSON.stringify({
      file: dmg, sha256: createHash("sha256").update(dmgBytes).digest("hex"), size: dmgBytes.length, edSignature: signature,
      CFBundleVersion: version, CFBundleShortVersionString: version, LSMinimumSystemVersion: "11.0", ...sidecar
    }));
    if (notes) writeFileSync(join(rootDir, "release-notes", notesDir, dmg.replace(".dmg", ".md")), "Notes.\n");
  }
  return { assets, feeds, out, rootDir };
}

test("both feeds gain one verified item first and keep every older item byte-identical", (t) => {
  const { assets, feeds, out, rootDir } = fixture(t);
  const written = writeReleaseAppcasts({ assets, version: VERSION, feeds, out, rootDir, date: DATE }, { sparklePublicKey });
  assert.deepEqual(written, [join(out, "appcast.xml"), join(out, "appcast-intel.xml")]);
  for (const [name, target, arch, hardware, notesDir] of [
    ["appcast.xml", "aarch64-apple-darwin", "aarch64", "arm64", "macos"],
    ["appcast-intel.xml", "x86_64-apple-darwin", "x86_64", "x86_64", "macos-intel"]
  ]) {
    const previous = repoFeed(name);
    const merged = readFileSync(join(out, name), "utf8");
    const [first, ...older] = verifyAppcast(merged, target);
    assert.deepEqual(older.map((item) => item.raw), parseAppcast(previous).map((item) => item.raw));
    // Everything before the first old item, and everything from it on, is unchanged.
    const oldStart = previous.indexOf(parseAppcast(previous)[0].raw);
    assert.ok(merged.startsWith(previous.slice(0, oldStart)));
    assert.ok(merged.endsWith(previous.slice(oldStart)));
    assert.equal(first.version, VERSION);
    assert.equal(first.url, `https://github.com/jgassens/ChemDraft/releases/download/v${VERSION}/ChemDraft_${VERSION}_${arch}.dmg`);
    assert.equal(first.length, String(dmgBytes.length));
    assert.equal(first.edSignature, sparkleSignature);
    assert.equal(first.hardware, hardware);
    assert.equal(first.notes, `https://raw.githubusercontent.com/jgassens/ChemDraft/main/release-notes/${notesDir}/ChemDraft_${VERSION}_${arch}.md`);
    assert.match(first.raw, /<sparkle:minimumSystemVersion>11\.0<\/sparkle:minimumSystemVersion>/);
    assert.match(first.raw, /type="application\/octet-stream"/);
  }
});

test("a bad signature, changed bytes, wrong sidecar, missing notes or a published version writes no feed", (t) => {
  for (const [label, options, message] of [
    ["signature by another key", { signature: Buffer.alloc(64, 1).toString("base64") }, /edSignature: expected a valid Ed25519 signature/],
    ["changed DMG bytes", { bytes: Buffer.from("other bytes") }, /SHA-256 or size does not match/],
    ["another version", { sidecar: { CFBundleVersion: "9.9.8" } }, /CFBundleVersion: expected 9\.9\.9/],
    ["another file", { sidecar: { file: "ChemDraft_9.9.9_arm64.dmg" } }, /file: expected ChemDraft_9\.9\.9_aarch64\.dmg/],
    ["bad minimum OS", { sidecar: { LSMinimumSystemVersion: "eleven" } }, /invalid LSMinimumSystemVersion/],
    ["no release notes", { notes: false }, /Missing release notes/]
  ]) {
    const { assets, feeds, out, rootDir } = fixture(t, options);
    assert.throws(() => writeReleaseAppcasts({ assets, version: VERSION, feeds, out, rootDir, date: DATE }, { sparklePublicKey }), message, label);
    assert.equal(existsSync(join(out, "appcast.xml")) || existsSync(join(out, "appcast-intel.xml")), false, label);
  }
  // A missing sidecar, or a version already in the feed, writes nothing either.
  let paths = fixture(t);
  rmSync(join(paths.assets, `ChemDraft_${VERSION}_x86_64.dmg.sparkle.json`));
  assert.throws(() => writeReleaseAppcasts({ ...paths, version: VERSION, date: DATE }, { sparklePublicKey }), /missing Sparkle sidecar/);
  assert.equal(existsSync(join(paths.out, "appcast.xml")), false);
  paths = fixture(t, { version: "1.2.6" });
  assert.throws(() => writeReleaseAppcasts({ ...paths, version: "1.2.6", date: DATE }, { sparklePublicKey }), /Version 1\.2\.6 is already published; never replace a signed feed item/);
});

test("the checked-in public key refuses the throwaway test signature", (t) => {
  const { assets, feeds, out, rootDir } = fixture(t);
  assert.throws(() => writeReleaseAppcasts({ assets, version: VERSION, feeds, out, rootDir, date: DATE }), /edSignature: expected a valid Ed25519 signature/);
});

// Writes and checks the nightly release files. Node builtins only: the feeds and publish jobs install nothing.
//
//   node tools/nightly/feeds.mjs build --input <staging> --out <dir> --commit <sha> --branch <name> \
//     --version <v> --run-id <id> [--hold <platforms>]
//   node tools/nightly/feeds.mjs verify --dir <dir>
//
// `build` reads the artifacts of this run, one folder each (nightly-windows, nightly-linux,
// nightly-signatures, nightly-macos-arm64, nightly-macos-x86_64), verifies every updater signature and each
// Mac sidecar over the exact bytes with the nightly public keys, and writes the release folder: each
// platform's packages, .sig files and feed, nightly-manifest.json and SHA256SUMS-nightly.txt. Every platform
// not held must be present and complete, and a nightly public key that equals the stable one is refused.
// `verify` runs the same checks again on a finished release folder. No stable feed is read or written.
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { verifyUpdaterSignatureVersion } from "../release/updater-signature.mjs";
import { CHECKSUMS_NAME, downloadUrl, FEEDS, KEYS_FILE, MANIFEST_NAME, NIGHTLY_TAG, nightlyFiles, parseHold, platformFiles, PLATFORMS,
  readNightlyKeys, runMain, tauriPackages } from "./nightly-files.mjs";
import { buildNumber, parseNightlyVersion } from "./nightly-version.mjs";

const SPARKLE = "http://www.andymatuschak.org/xml-namespaces/sparkle";
const ROOT = new URL("../../", import.meta.url);
const MAC = {
  "macos-arm64": { architecture: "arm64", dmg: "dmgArm64" },
  "macos-x86_64": { architecture: "x86_64", dmg: "dmgX86_64" }
};
/** tauri-plugin-updater's platform key for each package, as in the stable feeds. */
const TAURI_KEYS = {
  windows: (files) => ({ "windows-x86_64-nsis": files.exe }),
  linux: (files) => ({ "linux-x86_64-deb": files.deb, "linux-x86_64-appimage": files.appimage })
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const xml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function readRegular(dir, name) {
  const path = join(dir, name);
  if (!existsSync(path)) throw new Error(`${name} is missing from ${dir}.`);
  if (!lstatSync(path).isFile()) throw new Error(`${path} is not a regular file.`);
  return readFileSync(path);
}

// ---- Keys -------------------------------------------------------------------------------------------

function minisignKeyLine(encoded) {
  const lines = Buffer.from(encoded.trim(), "base64").toString("utf8").trim().split(/\r?\n/);
  return (lines[1] ?? "").trim();
}

/** The stable updater keys, read from the checked-in configuration. */
export function loadStableKeys(root = ROOT) {
  const tauri = [];
  for (const file of ["tauri.windows.conf.json", "tauri.linux.conf.json", "tauri.conf.json"]) {
    const url = new URL(`apps/desktop/src-tauri/${file}`, root);
    if (!existsSync(url)) continue;
    const key = JSON.parse(readFileSync(url, "utf8"))?.plugins?.updater?.pubkey;
    if (typeof key === "string" && key.trim()) tauri.push(key.trim());
  }
  const sparkle = [];
  for (const file of ["Info.plist", "Info.intel.plist"]) {
    const url = new URL(`apps/desktop/src-tauri/${file}`, root);
    if (!existsSync(url)) continue;
    const match = /<key>SUPublicEDKey<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(url, "utf8"));
    if (match) sparkle.push(match[1].trim());
  }
  if (!tauri.length || !sparkle.length) throw new Error("The stable updater public keys could not be read, so the nightly keys cannot be compared with them.");
  return { tauri, sparkle };
}

/** Whether a Tauri updater public key is one of the stable keys. */
export const isStableTauriKey = (key, stable) =>
  stable.tauri.some((other) => other === key || minisignKeyLine(other) === minisignKeyLine(key));

/** Refuses missing nightly keys and a nightly key that is a stable key. */
export function checkNightlyKeys(keys, stable) {
  if (!keys.tauri || !keys.sparkle) throw new Error(`The nightly public keys are missing from ${KEYS_FILE}.`);
  if (isStableTauriKey(keys.tauri, stable)) {
    throw new Error("The nightly Tauri public key is the stable key. Nightlies must be signed with their own key.");
  }
  const raw = (key) => Buffer.from(key, "base64").toString("hex");
  if (stable.sparkle.some((key) => raw(key) === raw(keys.sparkle))) {
    throw new Error("The nightly Sparkle public key is the stable key. Nightlies must be signed with their own key.");
  }
}

function verifySparkleSignature(bytes, encodedSignature, encodedKey, label) {
  const key = Buffer.from(encodedKey, "base64");
  if (key.length !== 32 || key.toString("base64") !== encodedKey) throw new Error("The nightly Sparkle public key is not a base64 32-byte Ed25519 key.");
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key]), format: "der", type: "spki" });
  const signature = Buffer.from(encodedSignature ?? "", "base64");
  if (signature.length !== 64 || signature.toString("base64") !== encodedSignature || !verifySignature(null, bytes, publicKey, signature)) {
    throw new Error(`${label}: the Sparkle signature does not verify over the DMG bytes with the nightly key.`);
  }
}

function verifyTauriSignature(bytes, signature, key, version, label) {
  try {
    verifyUpdaterSignatureVersion(bytes, signature, key, version);
  } catch (error) {
    throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---- Feeds ------------------------------------------------------------------------------------------

function tauriFeed({ version, notes, publishedAt, platforms }) {
  return `${JSON.stringify({ version, notes, pub_date: publishedAt.toISOString(), platforms }, null, 2)}\n`;
}

function appcast({ architecture, version, build, dmg, length, edSignature, minimumSystemVersion, publishedAt }) {
  const intel = architecture === "x86_64";
  return `<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<rss xmlns:sparkle="${SPARKLE}" version="2.0">
    <channel>
        <title>ChemDraft Nightly${intel ? " (Intel)" : ""}</title>
        <link>https://github.com/jgassens/ChemDraft/releases/tag/${NIGHTLY_TAG}</link>
        <description>Signed ChemDraft Nightly builds for macOS${intel ? " Intel" : ""}.</description>
        <language>en</language>
        <item>
            <title>${xml(version)}</title>
            <pubDate>${publishedAt.toUTCString()}</pubDate>
            <link>https://github.com/jgassens/ChemDraft/releases/tag/${NIGHTLY_TAG}</link>
            <sparkle:version>${xml(build)}</sparkle:version>
            <sparkle:shortVersionString>${xml(version)}</sparkle:shortVersionString>
            <sparkle:minimumSystemVersion>${xml(minimumSystemVersion)}</sparkle:minimumSystemVersion>
            <sparkle:hardwareRequirements>${architecture}</sparkle:hardwareRequirements>
            <enclosure url="${xml(downloadUrl(dmg))}" length="${length}" type="application/octet-stream" sparkle:edSignature="${xml(edSignature)}"/>
        </item>
    </channel>
</rss>
`;
}

/** The one item of a nightly appcast, read strictly: the format feeds.mjs writes and nothing else. */
export function parseNightlyAppcast(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error("An appcast must not contain a DOCTYPE or entities.");
  const items = [...text.matchAll(/<item>([\s\S]*?)<\/item>/g)];
  if (items.length !== 1) throw new Error(`An appcast must have exactly one item, found ${items.length}.`);
  const item = items[0][1];
  const one = (pattern, what) => {
    const found = [...item.matchAll(pattern)];
    if (found.length !== 1) throw new Error(`The appcast item must have exactly one ${what}.`);
    return found[0];
  };
  const enclosure = one(/<enclosure url="([^"]+)" length="(\d+)" type="application\/octet-stream" sparkle:edSignature="([^"]+)"\/>/g, "DMG enclosure");
  if ((item.match(/<enclosure\b/g) ?? []).length !== 1 || /<sparkle:deltas\b/.test(item)) throw new Error("The appcast item must have exactly one enclosure and no deltas.");
  return {
    version: one(/<sparkle:version>([^<]+)<\/sparkle:version>/g, "sparkle:version")[1],
    shortVersion: one(/<sparkle:shortVersionString>([^<]+)<\/sparkle:shortVersionString>/g, "sparkle:shortVersionString")[1],
    minimumSystemVersion: one(/<sparkle:minimumSystemVersion>([^<]+)<\/sparkle:minimumSystemVersion>/g, "sparkle:minimumSystemVersion")[1],
    hardware: one(/<sparkle:hardwareRequirements>([^<]+)<\/sparkle:hardwareRequirements>/g, "sparkle:hardwareRequirements")[1],
    url: enclosure[1].replace(/&amp;/g, "&"),
    length: Number(enclosure[2]),
    edSignature: enclosure[3]
  };
}

// ---- Build ------------------------------------------------------------------------------------------

/** Checks one Mac sidecar against its DMG and the nightly being built. */
export function checkMacSidecar(sidecar, { dmgName, bytes, version, build, sparkleKey }) {
  const label = `The macOS sidecar for ${dmgName}`;
  // The fields tools/release/sign-macos-app.mjs writes.
  for (const field of ["file", "sha256", "edSignature", "CFBundleVersion", "CFBundleShortVersionString", "LSMinimumSystemVersion"]) {
    if (typeof sidecar?.[field] !== "string" || !sidecar[field]) throw new Error(`${label} has no ${field}.`);
  }
  if (sidecar.file !== dmgName) throw new Error(`${label} names ${sidecar.file}.`);
  if (sidecar.size !== bytes.length) throw new Error(`${label} gives size ${sidecar.size}, but the DMG has ${bytes.length} bytes.`);
  if (sidecar.sha256 !== sha256(bytes)) throw new Error(`${label} gives a SHA-256 that is not the DMG's.`);
  if (sidecar.CFBundleShortVersionString !== version) throw new Error(`${label} has version ${sidecar.CFBundleShortVersionString}, not ${version}.`);
  if (sidecar.CFBundleVersion !== build) throw new Error(`${label} has build ${sidecar.CFBundleVersion}, not ${build}.`);
  if (!/^\d+(?:\.\d+){0,2}$/.test(sidecar.LSMinimumSystemVersion)) throw new Error(`${label} has minimum system version "${sidecar.LSMinimumSystemVersion}".`);
  verifySparkleSignature(bytes, sidecar.edSignature, sparkleKey, label);
}

function readSidecar(dir, dmgName) {
  const names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  if (names.length !== 1) throw new Error(`${dir} must hold exactly one sidecar JSON for ${dmgName}, found ${names.length}.`);
  return JSON.parse(readRegular(dir, names[0]).toString("utf8"));
}

export function buildRelease({ input, out, commit, branch, version, runId, hold = [], keys, stableKeys, now = new Date() }) {
  checkNightlyKeys(keys, stableKeys);
  const { date, sequence } = parseNightlyVersion(version);
  const build = buildNumber(date, sequence);
  const files = nightlyFiles(version);
  const published = PLATFORMS.filter((platform) => !hold.includes(platform));
  const folder = (platform) => {
    const dir = join(input, `nightly-${platform}`);
    if (!existsSync(dir)) throw new Error(`The ${platform} files are missing (${dir}); a nightly needs every platform that is not held.`);
    return dir;
  };
  mkdirSync(out, { recursive: true });
  if (readdirSync(out).length) throw new Error(`${out} is not empty.`);

  const notes = `ChemDraft Nightly ${version}, built from ${branch} at ${commit.slice(0, 12)}. Nightly builds can be broken.`;
  for (const platform of published) {
    const dir = folder(platform);
    const feed = join(out, FEEDS[platform]);
    if (MAC[platform]) {
      const { architecture, dmg } = MAC[platform];
      const dmgName = files[dmg];
      const bytes = readRegular(dir, dmgName);
      const sidecar = readSidecar(dir, dmgName);
      checkMacSidecar(sidecar, { dmgName, bytes, version, build, sparkleKey: keys.sparkle });
      copyFileSync(join(dir, dmgName), join(out, dmgName));
      writeFileSync(feed, appcast({ architecture, version, build, dmg: dmgName, length: bytes.length, edSignature: sidecar.edSignature,
        minimumSystemVersion: sidecar.LSMinimumSystemVersion, publishedAt: now }));
    } else {
      for (const name of tauriPackages(platform, version)) {
        const signature = readRegular(join(input, "nightly-signatures"), `${name}.sig`).toString("utf8").trim();
        verifyTauriSignature(readRegular(dir, name), signature, keys.tauri, version, name);
        copyFileSync(join(dir, name), join(out, name));
        writeFileSync(join(out, `${name}.sig`), `${signature}\n`);
      }
      writeFileSync(feed, tauriFeed({ version, notes, publishedAt: now, platforms: Object.fromEntries(
        Object.entries(TAURI_KEYS[platform](files)).map(([key, name]) => [key, {
          signature: readFileSync(join(out, `${name}.sig`), "utf8").trim(), url: downloadUrl(name)
        }])
      ) }));
    }
  }

  const manifest = {
    commit, commitNote: "The build was made from `commit`. The nightly tag does not mark it.",
    branch, version, buildNumber: build, date, sequence, runId: String(runId), held: hold,
    platforms: Object.fromEntries(PLATFORMS.map((platform) => [platform, hold.includes(platform) ? null : { version, commit }])),
    files: published.flatMap((platform) => platformFiles(platform, version).map((name) => {
      const data = readFileSync(join(out, name));
      return { name, platform, size: data.length, sha256: sha256(data) };
    }))
  };
  const text = manifestText(manifest);
  writeFileSync(join(out, MANIFEST_NAME), text);
  writeFileSync(join(out, CHECKSUMS_NAME), checksumsText(manifest, text));
  return verifyRelease({ dir: out, keys, stableKeys });
}

export const manifestText = (manifest) => `${JSON.stringify(manifest, null, 2)}\n`;

/** SHA256SUMS-nightly.txt: every file the manifest names, and the manifest itself. */
export function checksumsText(manifest, text = manifestText(manifest)) {
  return [...manifest.files, { name: MANIFEST_NAME, sha256: sha256(Buffer.from(text)) }]
    .sort((a, b) => (a.name < b.name ? -1 : 1)).map((file) => `${file.sha256}  ${file.name}\n`).join("");
}

// ---- Verify -----------------------------------------------------------------------------------------

/**
 * Checks a finished release folder: exactly the expected files, each matching the manifest and the
 * checksums, every Tauri signature valid over its file with the nightly key and the nightly's version,
 * and both appcasts matching their DMGs. Returns the manifest.
 */
export function verifyRelease({ dir, keys, stableKeys }) {
  checkNightlyKeys(keys, stableKeys);
  const text = readRegular(dir, MANIFEST_NAME).toString("utf8");
  const manifest = JSON.parse(text);
  const { version, buildNumber: build } = manifest;
  const parsed = parseNightlyVersion(version);
  if (parsed.date !== manifest.date || parsed.sequence !== manifest.sequence || build !== buildNumber(parsed.date, parsed.sequence)) {
    throw new Error(`The manifest's version ${version}, date ${manifest.date}, sequence ${manifest.sequence} and build ${build} disagree.`);
  }
  if (!/^[0-9a-f]{40}$/.test(manifest.commit ?? "") || !manifest.branch || !/^\d+$/.test(manifest.runId ?? "") || !Array.isArray(manifest.held)) {
    throw new Error("The manifest lacks its commit, branch, run id or held platforms.");
  }
  const held = parseHold(manifest.held.join(","));
  const published = PLATFORMS.filter((platform) => !held.includes(platform));
  const listed = published.flatMap((platform) => platformFiles(platform, version));
  const expected = [...listed, MANIFEST_NAME, CHECKSUMS_NAME];
  const present = readdirSync(dir).sort();
  const missing = expected.filter((name) => !present.includes(name));
  const extra = present.filter((name) => !expected.includes(name));
  if (missing.length) throw new Error(`The nightly release lacks ${missing.join(", ")}.`);
  if (extra.length) throw new Error(`The nightly release holds unexpected files: ${extra.join(", ")}.`);
  if (JSON.stringify((manifest.files ?? []).map((file) => file.name)) !== JSON.stringify(listed)) {
    throw new Error(`The manifest must list exactly ${listed.join(", ")}.`);
  }
  const data = Object.fromEntries(expected.map((name) => [name, readRegular(dir, name)]));
  for (const file of manifest.files) {
    if (file.size !== data[file.name].length || file.sha256 !== sha256(data[file.name])) throw new Error(`${file.name} does not match the manifest.`);
    if (!platformFiles(file.platform, version).includes(file.name)) throw new Error(`The manifest gives ${file.name} to ${file.platform}.`);
  }
  if (data[CHECKSUMS_NAME].toString("utf8") !== checksumsText(manifest, text)) throw new Error(`${CHECKSUMS_NAME} does not match the files.`);

  const files = nightlyFiles(version);
  for (const platform of published) {
    const feedName = FEEDS[platform];
    const feedText = data[feedName].toString("utf8");
    if (MAC[platform]) {
      const { architecture, dmg } = MAC[platform];
      const dmgName = files[dmg];
      const item = parseNightlyAppcast(feedText);
      if (item.version !== build) throw new Error(`${feedName}: sparkle:version is ${item.version}, not ${build}.`);
      if (item.shortVersion !== version) throw new Error(`${feedName}: shortVersionString is ${item.shortVersion}, not ${version}.`);
      if (item.hardware !== architecture) throw new Error(`${feedName}: hardware requirement ${item.hardware}, not ${architecture}.`);
      if (item.url !== downloadUrl(dmgName)) throw new Error(`${feedName}: the enclosure points at ${item.url}, not ${downloadUrl(dmgName)}.`);
      if (item.length !== data[dmgName].length) throw new Error(`${feedName}: the enclosure length is ${item.length}, but ${dmgName} has ${data[dmgName].length} bytes.`);
      verifySparkleSignature(data[dmgName], item.edSignature, keys.sparkle, feedName);
      continue;
    }
    const entries = TAURI_KEYS[platform](files);
    const feed = JSON.parse(feedText);
    if (feed.version !== version) throw new Error(`${feedName} announces ${feed.version}, not ${version}.`);
    if (JSON.stringify(Object.keys(feed.platforms ?? {}).sort()) !== JSON.stringify(Object.keys(entries).sort())) {
      throw new Error(`${feedName} must list exactly ${Object.keys(entries).join(" and ")}.`);
    }
    for (const [key, name] of Object.entries(entries)) {
      const entry = feed.platforms[key];
      if (entry.url !== downloadUrl(name)) throw new Error(`${feedName}: ${key} points at ${entry.url}, not ${downloadUrl(name)}.`);
      if (entry.signature !== data[`${name}.sig`].toString("utf8").trim()) throw new Error(`${feedName}: ${key} does not carry ${name}.sig.`);
      verifyTauriSignature(data[name], entry.signature, keys.tauri, version, name);
    }
  }
  return manifest;
}

export function main(argv = process.argv.slice(2), { keys = readNightlyKeys(), stableKeys = loadStableKeys(), log = console.log } = {}) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: Object.fromEntries(
    ["input", "out", "dir", "commit", "branch", "version", "run-id", "hold"].map((name) => [name, { type: "string" }])
  ) });
  if (command === "build") {
    const manifest = buildRelease({ input: values.input, out: values.out, commit: values.commit, branch: values.branch, version: values.version,
      runId: values["run-id"], hold: parseHold(values.hold), keys, stableKeys });
    log(`Wrote and verified the nightly ${manifest.version} release files in ${values.out}.`);
  } else if (command === "verify") {
    const manifest = verifyRelease({ dir: values.dir, keys, stableKeys });
    log(`Verified the nightly ${manifest.version} release files in ${values.dir}.`);
  } else {
    throw new Error("Usage: feeds.mjs build|verify …");
  }
}

await runMain(import.meta.url, main);

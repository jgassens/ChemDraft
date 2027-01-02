#!/usr/bin/env node
// Writes appcast.xml and appcast-intel.xml in CI from the signed DMGs and the sidecars the signing
// job wrote (<dmg>.sparkle.json), without the Sparkle private key: the one new <item> per feed is
// written here and merged into the current feed by mergeAppcast, so older signed items stay
// byte-identical. Every signature is verified over the DMG bytes with the checked-in public key.
//
//   node tools/release/macos-release-appcast.mjs --assets <dir> --version X.Y.Z --feeds <dir> --out <dir>
//
// --feeds holds the current appcast.xml and appcast-intel.xml; --assets holds both DMGs and sidecars.
// The local flow (generate-macos-appcast.mjs with Sparkle's generate_appcast) is unchanged.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { appcastConfiguration, emptyAppcast, loadSparklePublicKey, NOTES_PREFIX, verifyAppcast, verifyDmgEnclosures } from "./macos-appcast.mjs";
import { mergeAppcast } from "./generate-macos-appcast.mjs";
import { artifactDigest } from "./record-build.mjs";
import { RELEASE_DOWNLOAD_BASE } from "./updater-signature.mjs";
import { dmgName } from "./sign-macos-app.mjs";

const ROOT_DIR = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const MACOS_TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin"];
const xmlText = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

// RFC 822 date, as Sparkle's generate_appcast writes it (in UTC here).
export function rfc822Date(date) {
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (value) => String(value).padStart(2, "0");
  return `${days[date.getUTCDay()]}, ${pad(date.getUTCDate())} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
}

// One <item> in the shape of the items in the checked-in appcast.xml.
export function appcastItem({ target, version, sidecar, date }) {
  const { architecture, notesDirectory } = appcastConfiguration(target);
  const name = dmgName(version, target);
  return `<item>
            <title>${xmlText(sidecar.CFBundleShortVersionString)}</title>
            <pubDate>${rfc822Date(date)}</pubDate>
            <link>https://github.com/jgassens/ChemDraft</link>
            <sparkle:version>${xmlText(sidecar.CFBundleVersion)}</sparkle:version>
            <sparkle:shortVersionString>${xmlText(sidecar.CFBundleShortVersionString)}</sparkle:shortVersionString>
            <sparkle:minimumSystemVersion>${xmlText(sidecar.LSMinimumSystemVersion)}</sparkle:minimumSystemVersion>
            <sparkle:hardwareRequirements>${architecture}</sparkle:hardwareRequirements>
            <sparkle:releaseNotesLink>${NOTES_PREFIX}${notesDirectory}/${name.replace(/\.dmg$/, ".md")}</sparkle:releaseNotesLink>
            <enclosure url="${RELEASE_DOWNLOAD_BASE}/v${version}/${name}" length="${sidecar.size}" type="application/octet-stream" sparkle:edSignature="${xmlText(sidecar.edSignature)}"/>
        </item>`;
}

export function readSidecar(assets, target, version) {
  const name = dmgName(version, target);
  const dmg = join(assets, name);
  const path = `${dmg}.sparkle.json`;
  if (!existsSync(path)) throw new Error(`${name}.sparkle.json: missing Sparkle sidecar`);
  const sidecar = JSON.parse(readFileSync(path, "utf8"));
  if (sidecar.file !== name) throw new Error(`${name}.sparkle.json: file: expected ${name}, found ${sidecar.file}`);
  for (const key of ["CFBundleVersion", "CFBundleShortVersionString"]) {
    if (sidecar[key] !== version) throw new Error(`${name}.sparkle.json: ${key}: expected ${version}, found ${sidecar[key]}`);
  }
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(sidecar.LSMinimumSystemVersion ?? "")) throw new Error(`${name}.sparkle.json: invalid LSMinimumSystemVersion`);
  const digest = artifactDigest(dmg);
  if (sidecar.sha256 !== digest.sha256 || sidecar.size !== digest.size) throw new Error(`${name}.sparkle.json: SHA-256 or size does not match ${name}`);
  return { dmg, sidecar };
}

export function writeReleaseAppcasts({ assets, version, feeds, out, rootDir = ROOT_DIR, date = new Date() }, { sparklePublicKey = loadSparklePublicKey() } = {}) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("Expected --version X.Y.Z");
  // Check both feeds before writing either.
  const results = MACOS_TARGETS.map((target) => {
    const config = appcastConfiguration(target);
    const { dmg, sidecar } = readSidecar(assets, target, version);
    const notes = join(rootDir, ...config.notesDirectory.split("/"), dmgName(version, target).replace(/\.dmg$/, ".md"));
    if (!existsSync(notes)) throw new Error(`Missing release notes: ${notes}`);
    const previousPath = join(feeds, config.filename);
    if (!existsSync(previousPath)) throw new Error(`Missing current feed: ${previousPath}`);
    const previous = readFileSync(previousPath, "utf8");
    const generated = emptyAppcast(target).replace("    </channel>", `        ${appcastItem({ target, version, sidecar, date })}\n    </channel>`);
    const merged = mergeAppcast(previous, generated, target, { version, dmgs: [dmgName(version, target)] });
    verifyDmgEnclosures(verifyAppcast(merged, target), dmg, () => readFileSync(dmg), sparklePublicKey);
    return { path: join(out, config.filename), merged };
  });
  for (const { path, merged } of results) writeFileSync(path, merged);
  return results.map(({ path }) => path);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { assets: { type: "string" }, version: { type: "string" }, feeds: { type: "string" }, out: { type: "string" } } });
    if (!values.assets || !values.version || !values.feeds || !values.out) throw new Error("Usage: node tools/release/macos-release-appcast.mjs --assets <dir> --version X.Y.Z --feeds <dir> --out <dir>");
    for (const path of writeReleaseAppcasts({ assets: resolve(values.assets), version: values.version, feeds: resolve(values.feeds), out: resolve(values.out) })) console.log(`Wrote and verified ${path}`);
  } catch (error) { console.error(`macOS appcast failed: ${error.message}`); process.exitCode = 1; }
}

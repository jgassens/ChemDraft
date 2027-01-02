// What a nightly release is made of: platforms, file names, feeds, the manifest's name and the public keys.
// Node builtins only.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RELEASE_DOWNLOAD_BASE } from "../release/updater-signature.mjs";

export const NIGHTLY_TAG = "nightly";
export const NIGHTLY_DOWNLOAD_BASE = `${RELEASE_DOWNLOAD_BASE}/${NIGHTLY_TAG}/`;
export const MANIFEST_NAME = "nightly-manifest.json";
export const CHECKSUMS_NAME = "SHA256SUMS-nightly.txt";
/** An asset waiting to replace the one of the same name without this suffix (publish.mjs). */
export const TEMPORARY_SUFFIX = ".next";
export const KEYS_FILE = "apps/desktop/src-tauri/nightly-update-keys.json";

export const PLATFORMS = ["macos-arm64", "macos-x86_64", "windows", "linux"];
/** Platform -> the one feed its installed nightlies read. */
export const FEEDS = {
  "macos-arm64": "nightly-appcast.xml",
  "macos-x86_64": "nightly-appcast-intel.xml",
  windows: "nightly-latest.json",
  linux: "nightly-latest-linux.json"
};

/** The packages of a version, by kind. */
export function nightlyFiles(version) {
  const prefix = `ChemDraft-Nightly_${version}`;
  return {
    dmgArm64: `${prefix}_aarch64.dmg`,
    dmgX86_64: `${prefix}_x86_64.dmg`,
    exe: `${prefix}_x64-setup.exe`,
    deb: `${prefix}_amd64.deb`,
    appimage: `${prefix}_amd64.AppImage`
  };
}

/** The packages of one platform that carry a Tauri updater signature. */
export function tauriPackages(platform, version) {
  const files = nightlyFiles(version);
  return { windows: [files.exe], linux: [files.deb, files.appimage] }[platform] ?? [];
}

/** Every file one platform adds to the release, its feed last. */
export function platformFiles(platform, version) {
  const files = nightlyFiles(version);
  const packages = { "macos-arm64": [files.dmgArm64], "macos-x86_64": [files.dmgX86_64] }[platform] ??
    tauriPackages(platform, version).flatMap((name) => [name, `${name}.sig`]);
  return [...packages, FEEDS[platform]];
}

/** The platforms of a comma list, in PLATFORMS order. At least one platform must remain. */
export function parseHold(text = "") {
  const names = text.split(",").map((name) => name.trim()).filter(Boolean);
  const unknown = names.filter((name) => !PLATFORMS.includes(name));
  if (unknown.length) throw new Error(`hold names ${unknown.join(", ")}; use ${PLATFORMS.join(", ")}.`);
  const held = PLATFORMS.filter((platform) => names.includes(platform));
  if (held.length === PLATFORMS.length) throw new Error("hold names every platform; at least one must be published.");
  return held;
}

export const downloadUrl = (name) => `${NIGHTLY_DOWNLOAD_BASE}${encodeURIComponent(name)}`;

/** The nightly public keys; `undefined` for each one that is missing or empty. */
export function readNightlyKeys(path = KEYS_FILE) {
  if (!existsSync(path)) return {};
  const keys = JSON.parse(readFileSync(path, "utf8"));
  const value = (key) => (typeof keys?.[key] === "string" && keys[key].trim() ? keys[key].trim() : undefined);
  return { sparkle: value("sparkle"), tauri: value("tauri") };
}

/**
 * Runs `main` when the module at `url` is the script Node was started with, also through a symlinked path,
 * and prints a failure as a GitHub error annotation.
 */
export async function runMain(url, main) {
  if (!process.argv[1] || realpathSync(process.argv[1]) !== realpathSync(fileURLToPath(url))) return;
  try {
    await main();
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

// Writes the Tauri --config overlay of a nightly build and checks it. Node builtins only.
//
//   node tools/nightly/overlay.mjs --platform windows|linux|macos [--arch arm64|x86_64] --version <v> \
//     --out <file> [--rehearsal true|false]
//
// scripts/nightly-build-config.mjs owns the nightly identity. This passes it the parts of the version
// select.mjs chose, and refuses an overlay with another version, a stable identity, a file association, a
// stable Linux system file, or, outside a rehearsal, an updater without the committed nightly key and the
// nightly feed. A rehearsal's updater has no key and no feed; on macOS, where both are in the Info.plist the
// overlay names, that file has them empty, which also replaces the stable values Tauri merges in.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isStableTauriKey, loadStableKeys } from "./feeds.mjs";
import { downloadUrl, FEEDS, KEYS_FILE, readNightlyKeys, runMain } from "./nightly-files.mjs";
import { parseNightlyVersion } from "./nightly-version.mjs";

/** The system files the stable .deb installs, which a nightly .deb must not. */
function stableDebFiles() {
  const url = new URL("../../apps/desktop/src-tauri/tauri.linux.conf.json", import.meta.url);
  return Object.keys(JSON.parse(readFileSync(url, "utf8")).bundle.linux.deb.files);
}

const SPARKLE_NAMES = ["SUFeedURL", "SUPublicEDKey"];
const committedKeys = () => readNightlyKeys(new URL(`../../${KEYS_FILE}`, import.meta.url));

/** The Info.plist with an empty Sparkle feed and key, whatever it had. */
function withoutUpdates(plist) {
  const empty = SPARKLE_NAMES.map((name) => `  <key>${name}</key>\n  <string></string>\n`).join("");
  return plist.replace(/[ \t]*<key>(?:SUFeedURL|SUPublicEDKey)<\/key>\s*<string>[^<]*<\/string>\n?/g, "").replace("<dict>\n", `<dict>\n${empty}`);
}

function checkInfoPlist(plist, { arch, rehearsal, keys }) {
  const expected = rehearsal ? ["", ""] : [downloadUrl(FEEDS[`macos-${arch}`]), keys.sparkle];
  SPARKLE_NAMES.forEach((name, index) => {
    const found = [...plist.matchAll(new RegExp(`<key>${name}</key>\\s*<string>([^<]*)</string>`, "g"))].map(([, value]) => value);
    if (expected[index] === undefined || found.length !== 1 || found[0] !== expected[index]) {
      throw new Error(`The nightly Info.plist must have ${name} "${expected[index] ?? ""}", found ${JSON.stringify(found)}.`);
    }
  });
}

export function checkOverlay(overlay, { platform, arch, version, rehearsal, keys = committedKeys() }) {
  const expected = { identifier: "org.chemdraft.desktop.nightly", productName: "ChemDraft Nightly", mainBinaryName: "chemdraft-nightly", version };
  for (const [key, value] of Object.entries(expected)) {
    if (overlay[key] !== value) throw new Error(`The nightly overlay has ${key} "${overlay[key]}", not "${value}".`);
  }
  if (overlay.bundle?.fileAssociations?.length !== 0) throw new Error("The nightly overlay must have an empty bundle.fileAssociations.");
  if (platform === "windows" && !/nightly/.test(overlay.bundle.windows?.nsis?.installerHooks ?? "")) {
    throw new Error("The nightly overlay must select the nightly installer hooks.");
  }
  if (platform === "linux") {
    for (const path of stableDebFiles()) {
      if (overlay.bundle.linux?.deb?.files?.[path] !== null) throw new Error(`The nightly overlay must set the stable file ${path} to null.`);
    }
  }
  if (platform === "macos") {
    checkInfoPlist(readFileSync(overlay.bundle.macOS.infoPlist, "utf8"), { arch, rehearsal, keys });
    return;
  }
  const key = overlay.plugins?.updater?.pubkey;
  if (rehearsal) {
    if (key !== "") throw new Error("A rehearsal's nightly overlay must have an empty updater public key.");
  } else {
    if (typeof key !== "string" || !key.trim()) throw new Error("The nightly overlay has no updater public key.");
    if (isStableTauriKey(key.trim(), loadStableKeys())) throw new Error("The nightly overlay has the stable updater public key.");
    if (key !== keys.tauri) throw new Error(`The nightly overlay's updater public key is not the one in ${KEYS_FILE}.`);
    const endpoints = overlay.plugins?.updater?.endpoints;
    if (JSON.stringify(endpoints) !== JSON.stringify([downloadUrl(FEEDS[platform])]) || overlay.plugins.updater.requireSignedVersion !== true) {
      throw new Error(`The nightly overlay must read only ${downloadUrl(FEEDS[platform])} and require signed versions.`);
    }
  }
}

export function main(argv = process.argv.slice(2), { run = spawnSync, keys = committedKeys() } = {}) {
  const { values } = parseArgs({ args: argv, options: Object.fromEntries(
    ["platform", "arch", "version", "out", "rehearsal"].map((name) => [name, { type: "string" }])
  ) });
  const { platform, arch = "x86_64", version, out } = values;
  const rehearsal = values.rehearsal === "true";
  if (platform === "macos" && arch !== "arm64" && arch !== "x86_64") throw new Error(`--arch must be arm64 or x86_64, not ${arch}.`);
  const { base, date, sequence } = parseNightlyVersion(version);
  // The base is already the next patch when the app version has a tag, hence --tag-exists=false.
  const result = run(process.execPath, [fileURLToPath(new URL("../../scripts/nightly-build-config.mjs", import.meta.url)),
    "--date", date, "--sequence", String(sequence), "--platform", platform, "--arch", arch, "--base-version", base, "--tag-exists=false",
    "--out", out, ...(rehearsal ? ["--allow-missing-keys"] : [])], { stdio: "inherit" });
  if (result.status !== 0) throw new Error("scripts/nightly-build-config.mjs failed.");
  const written = JSON.parse(readFileSync(out, "utf8"));
  // The generator writes the update channel whenever the keys are committed; a rehearsal gets none.
  if (rehearsal && platform !== "macos") {
    written.plugins = { ...written.plugins, updater: { pubkey: "", endpoints: [], requireSignedVersion: true } };
    writeFileSync(out, `${JSON.stringify(written, null, 2)}\n`);
  }
  if (rehearsal && platform === "macos") {
    const plist = written.bundle.macOS.infoPlist;
    writeFileSync(plist, withoutUpdates(readFileSync(plist, "utf8")));
  }
  checkOverlay(written, { platform, arch, version, rehearsal, keys });
  console.log(`Nightly overlay for ${platform} ${version}: ${out}`);
}

await runMain(import.meta.url, main);

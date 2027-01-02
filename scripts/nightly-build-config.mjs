#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const NIGHTLY_IDENTIFIER = "org.chemdraft.desktop.nightly";
export const NIGHTLY_PRODUCT_NAME = "ChemDraft Nightly";
export const NIGHTLY_BINARY_NAME = "chemdraft-nightly";
export const NIGHTLY_FEED_BASE = "https://github.com/jgassens/ChemDraft/releases/download/nightly/";
export const NIGHTLY_ICONS = [
  "icons/nightly/32x32.png",
  "icons/nightly/128x128.png",
  "icons/nightly/128x128@2x.png",
  "icons/nightly/icon.icns",
  "icons/nightly/icon.ico"
];

const STABLE_MIME_FILE = "/usr/share/mime/packages/chemdraft.xml";
const STABLE_POLKIT_FILE = "/usr/share/polkit-1/actions/org.chemdraft.update.policy";
const NIGHTLY_POLKIT_FILE = "/usr/share/polkit-1/actions/org.chemdraft.nightly.update.policy";

function positiveInteger(value, name) {
  const text = String(value);
  if (!/^[1-9][0-9]*$/.test(text)) throw new Error(`${name} must be a positive integer`);
  return Number(text);
}

function configVersion(value) {
  const text = String(value);
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (!match) throw new Error("base version must have the form X.Y.Z");
  return match.slice(1).map(Number);
}

export function nightlyBaseVersion(version, tagExists) {
  const [major, minor, patch] = configVersion(version);
  return `${major}.${minor}.${tagExists ? patch + 1 : patch}`;
}

export function nightlyVersions(baseVersion, date, sequence = 1) {
  configVersion(baseVersion);
  if (!/^\d{8}$/.test(String(date))) throw new Error("date must have the form YYYYMMDD");
  const build = positiveInteger(sequence, "sequence");
  const suffix = build === 1 ? "" : `.${build}`;
  return {
    version: `${baseVersion}-nightly.${date}${suffix}`,
    bundleVersion: `${date}.${build}`
  };
}

export function nightlyFeed(platform, arch) {
  const name = platform === "macos"
    ? ["x64", "x86_64", "intel"].includes(arch) ? "nightly-appcast-intel.xml" : "nightly-appcast.xml"
    : platform === "windows" ? "nightly-latest.json"
      : platform === "linux" ? "nightly-latest-linux.json"
        : undefined;
  if (!name) throw new Error("platform must be macos, windows, or linux");
  return `${NIGHTLY_FEED_BASE}${name}`;
}

function base64Bytes(text) {
  return text.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, "base64") : undefined;
}

// A Sparkle key is the base64 of 32 bytes.
function sparkleKeyBytes(key) {
  const bytes = base64Bytes(key);
  return bytes?.length === 32 ? bytes : undefined;
}

// A Tauri updater key is the base64 of a minisign public key file: a comment line, then the base64 of
// "Ed", an 8-byte key id and the 32-byte key.
function tauriKeyBytes(key) {
  const [comment, line, ...rest] = (base64Bytes(key)?.toString("utf8") ?? "").trimEnd().split(/\r?\n/);
  if (!comment.startsWith("untrusted comment:") || line === undefined || rest.length) return undefined;
  const bytes = base64Bytes(line);
  return bytes?.length === 42 && bytes.subarray(0, 2).toString() === "Ed" ? bytes.subarray(10) : undefined;
}

function requireOwnKey(key, stableKey, decode, name) {
  if (!key) return;
  const bytes = decode(key);
  if (!bytes) throw new Error(`the nightly ${name} key is malformed`);
  const stable = decode(stableKey?.trim() ?? "");
  if (!stable) throw new Error(`the stable ${name} key is malformed`);
  if (bytes.equals(stable)) throw new Error(`the nightly ${name} key must differ from the stable key`);
}

export function validateNightlyKeys(keys, stableKeys, allowMissingKeys = false) {
  const sparkle = keys?.sparkle?.trim() ?? "";
  const tauri = keys?.tauri?.trim() ?? "";
  requireOwnKey(sparkle, stableKeys?.sparkle, sparkleKeyBytes, "Sparkle");
  requireOwnKey(tauri, stableKeys?.tauri, tauriKeyBytes, "Tauri updater");
  if (!sparkle && !tauri && allowMissingKeys) return { sparkle: "", tauri: "", updates: false };
  if (!sparkle || !tauri) {
    throw new Error("nightly update keys are missing; use --allow-missing-keys for a build without updates");
  }
  return { sparkle, tauri, updates: true };
}

function xmlText(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function nightlyInfoPlist({ feed, sparkleKey }) {
  // Tauri merges src-tauri/Info.plist first, so a keyless nightly overwrites both with empty strings.
  const keyed = Boolean(feed && sparkleKey);
  const updateKeys = `  <key>SUFeedURL</key>\n  <string>${keyed ? xmlText(feed) : ""}</string>\n  <key>SUPublicEDKey</key>\n  <string>${keyed ? xmlText(sparkleKey) : ""}</string>\n`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${updateKeys}  <key>SUEnableAutomaticChecks</key>
  <true/>
  <key>SUAutomaticallyUpdate</key>
  <false/>
  <key>SUAllowsAutomaticUpdates</key>
  <false/>
  <key>SUScheduledCheckInterval</key>
  <integer>86400</integer>
</dict>
</plist>
`;
}

export function createNightlyBuild({
  versionInConfig,
  tagExists,
  date,
  sequence = 1,
  platform,
  arch,
  infoPlistPath,
  keys = {},
  stableKeys = {},
  allowMissingKeys = false
}) {
  const baseVersion = nightlyBaseVersion(versionInConfig, tagExists);
  const versions = nightlyVersions(baseVersion, date, sequence);
  const updateKeys = validateNightlyKeys(keys, stableKeys, allowMissingKeys);
  const feed = updateKeys.updates ? nightlyFeed(platform, arch) : undefined;
  if (!["macos", "windows", "linux"].includes(platform)) {
    throw new Error("platform must be macos, windows, or linux");
  }
  const overlay = {
    identifier: NIGHTLY_IDENTIFIER,
    productName: NIGHTLY_PRODUCT_NAME,
    mainBinaryName: NIGHTLY_BINARY_NAME,
    version: versions.version,
    bundle: {
      fileAssociations: [],
      icon: NIGHTLY_ICONS,
      macOS: { bundleVersion: versions.bundleVersion },
      windows: {
        nsis: {
          installMode: "currentUser",
          installerHooks: "./windows/nightly-installer-hooks.nsh"
        }
      }
    }
  };
  if (platform === "macos") {
    if (!infoPlistPath) throw new Error("a nightly Info.plist path is required on macOS");
    overlay.bundle.macOS.infoPlist = infoPlistPath;
  }
  if (platform === "windows") {
    overlay.bundle.targets = ["nsis"];
    overlay.bundle.windows.allowDowngrades = false;
  }
  if (platform === "linux") {
    overlay.bundle.linux = {
      deb: {
        files: {
          [STABLE_MIME_FILE]: null,
          [STABLE_POLKIT_FILE]: null,
          [NIGHTLY_POLKIT_FILE]: "linux/org.chemdraft.nightly.update.policy"
        }
      }
    };
  }
  if (platform === "windows" || platform === "linux") {
    overlay.plugins = {
      updater: updateKeys.updates
        ? { pubkey: updateKeys.tauri, endpoints: [feed], requireSignedVersion: true }
        : { pubkey: "", endpoints: [], requireSignedVersion: true }
    };
    if (platform === "windows" && updateKeys.updates) {
      overlay.plugins.updater.windows = { installMode: "passive" };
    }
  }
  return {
    overlay,
    infoPlist: platform === "macos" ? nightlyInfoPlist({ feed, sparkleKey: updateKeys.sparkle }) : undefined,
    updates: updateKeys.updates,
    feed
  };
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) throw new Error(`unexpected argument: ${argument}`);
    const equals = argument.indexOf("=");
    const name = argument.slice(2, equals < 0 ? undefined : equals);
    if (["allow-missing-keys", "tag-exists"].includes(name) && equals < 0) {
      options[name] = true;
    } else {
      const value = equals < 0 ? argv[++index] : argument.slice(equals + 1);
      if (value === undefined) throw new Error(`--${name} needs a value`);
      options[name] = value;
    }
  }
  return options;
}

function stableKeys(tauriDir) {
  const windows = JSON.parse(readFileSync(resolve(tauriDir, "tauri.windows.conf.json"), "utf8"));
  const plist = readFileSync(resolve(tauriDir, "Info.plist"), "utf8");
  return {
    sparkle: /<key>SUPublicEDKey<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1] ?? "",
    tauri: windows.plugins?.updater?.pubkey ?? ""
  };
}

function main(argv) {
  const options = parseArguments(argv);
  for (const name of ["date", "sequence", "platform", "arch", "out", "base-version"]) {
    if (options[name] === undefined) throw new Error(`--${name} is required`);
  }
  if (options["tag-exists"] === undefined) throw new Error("--tag-exists is required");
  const tagExists = options["tag-exists"] === true || options["tag-exists"] === "true";
  if (!tagExists && options["tag-exists"] !== "false") throw new Error("--tag-exists must be true or false");
  const tauriDir = fileURLToPath(new URL("../apps/desktop/src-tauri/", import.meta.url));
  const keys = JSON.parse(readFileSync(resolve(tauriDir, "nightly-update-keys.json"), "utf8"));
  const output = resolve(options.out);
  const infoPlistPath = `${output}.Info.plist`;
  const result = createNightlyBuild({
    versionInConfig: options["base-version"],
    tagExists,
    date: options.date,
    sequence: options.sequence,
    platform: options.platform,
    arch: options.arch,
    infoPlistPath,
    keys,
    stableKeys: stableKeys(tauriDir),
    allowMissingKeys: options["allow-missing-keys"] === true
  });
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(result.overlay, null, 2)}\n`);
  if (result.infoPlist !== undefined) writeFileSync(infoPlistPath, result.infoPlist);
  console.log(`Wrote ${output}${result.updates ? ` with ${result.feed}` : " without an update channel"}`);
}

if (process.argv[1] && basename(process.argv[1]) === basename(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

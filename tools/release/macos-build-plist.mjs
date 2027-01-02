// Use Tauri's existing infoPlist merge before signing, without modifying tracked plists.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSource } from "./record-build.mjs";
import { nightlyOverlay } from "../../scripts/nightly-overlay.mjs";

// The bundle list a `build` command asks for, or undefined when it names none (Tauri's default set).
function requestedBundles(options) {
  const bundleIndex = options.findIndex((arg) => arg === "--bundles" || arg === "-b");
  return options.find((arg) => arg.startsWith("--bundles="))?.slice(10)
    ?? (bundleIndex >= 0 ? options[bundleIndex + 1] : undefined);
}

function stableBundleBuild(args, stable) {
  const end = args.indexOf("--");
  const options = end < 0 ? args : args.slice(0, end);
  const isBundleBuild = stable && options[0] === "build" && !options.includes("--debug") && !options.includes("--no-bundle");
  return isBundleBuild ? { options, bundles: requestedBundles(options) } : undefined;
}

export function isStableDmgBuild(args, stable) {
  const build = stableBundleBuild(args, stable);
  return Boolean(build) && (build.bundles === undefined || build.bundles.split(",").some((bundle) => bundle === "dmg" || bundle === "all"));
}

// A stable package build that asks for the .app bundle only (CI signs it in a later job). Every bundle
// value is read, since Tauri takes lists and repeated options; a short-option form that is not read
// here (such as -bdmg) counts as not app-only.
export function isStableAppOnlyBuild(args, stable) {
  const options = stableBundleBuild(args, stable)?.options ?? [];
  const values = [];
  for (let index = 0; index < options.length; index++) {
    const arg = options[index];
    if (arg === "--bundles" || arg === "-b" || arg.startsWith("--bundles=")) {
      if (arg.includes("=")) values.push(arg.slice(arg.indexOf("=") + 1));
      while (index + 1 < options.length && !options[index + 1].startsWith("-")) values.push(options[++index]);
    } else if (/^-[A-Za-z]*b/.test(arg)) {
      return false;
    }
  }
  return values.length > 0 && values.flatMap((value) => value.split(",")).every((bundle) => bundle === "app");
}

export function macosReleasePlist(args, { rootDir, target, stable, unsigned = false, deferSigning = false }) {
  if (!isStableDmgBuild(args, stable) && !(deferSigning && isStableAppOnlyBuild(args, stable))) return undefined;
  const { commit } = buildSource(rootDir);
  // A nightly keeps its overlay's feed and key; only the stamp is added.
  const nightly = nightlyOverlay(args, join(rootDir, "apps", "desktop"));
  if (nightly && !nightly.infoPlist) throw new Error("a nightly macOS build needs the overlay's Info.plist");
  const source = readFileSync(nightly?.infoPlist ?? join(rootDir, "apps", "desktop", "src-tauri", target === "x86_64-apple-darwin" ? "Info.intel.plist" : "Info.plist"), "utf8");
  const temp = mkdtempSync(join(tmpdir(), "chemdraft-release-plist-"));
  const plist = join(temp, "Info.plist");
  const unsignedStamp = unsigned ? "  <key>ChemDraftUnsignedBuild</key>\n  <true/>\n" : "";
  writeFileSync(plist, source.replace("</dict>", `  <key>ChemDraftSourceCommit</key>\n  <string>${commit}</string>\n${unsignedStamp}</dict>`));
  const config = JSON.stringify({ bundle: { macOS: { infoPlist: plist } } });
  const output = [...args];
  const end = args.indexOf("--");
  output.splice(end < 0 ? output.length : end, 0, "--config", config);
  return { args: output, cleanup: () => rmSync(temp, { recursive: true, force: true }) };
}

#!/usr/bin/env node
/**
 * Builds the browser demo and the folder that goes to Cloudflare, then checks it.
 *
 *   node scripts/build-web-demo.mjs [--release] [--allow-dirty] [--plugin-zip <file>]
 *
 * From a clean checkout with modules installed it first removes the folder and the record of the last build,
 * so that nothing below can fail and leave an old build looking like this one. Then it:
 *   1. refuses a checkout with uncommitted changes (--allow-dirty lets it go on);
 *   2. gets the zip of the built-in plugin that scripts/web-demo/nmr-predictor.pin.json names, checks its size and
 *      SHA-256, and unpacks it into dist/web-demo-plugin/ (scripts/web-demo/plugin.mjs);
 *   3. runs Vite with apps/desktop/vite.demo.config.ts, which also checks the plugin's manifest and API version.
 *      The label after the version is "preview", or empty with --release (use it once that version is released);
 *   4. assembles dist/web-demo-site/: the build in demo/ (demo.html becomes demo/index.html),
 *      demo/chemdraft-icon.png, the plugin in demo/plugins/<id>/<version>/, and _headers
 *      (cloudflare/demo-headers.txt) at the top;
 *   5. checks the folder (scripts/web-demo/checks.mjs) and fails, naming each file;
 *   6. writes dist/web-demo-site.build.json beside the folder, not in it.
 *
 * It deploys and uploads nothing. It makes one kind of connection: when the plugin's zip is neither named with
 * --plugin-zip nor in .web-demo-cache/, it downloads that one file from the pinned GitHub release.
 * docs/releasing/web-demo.md has the rest.
 * Node only, no shell, no new package: it runs the same on macOS, Windows and Linux.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkSite, parseBuildStamp, toPosix } from "./web-demo/checks.mjs";

export * from "./web-demo/checks.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "..");
export const OUTPUT_FOLDER = path.join(REPO_ROOT, "dist", "web-demo-site");
export const RECORD_FILE = path.join(REPO_ROOT, "dist", "web-demo-site.build.json");
/** The unpacked plugin. Vite reads its manifest here, and the site gets a copy. */
export const PLUGIN_OUTPUT = path.join(REPO_ROOT, "dist", "web-demo-plugin");

const USAGE = "usage: node scripts/build-web-demo.mjs [--release] [--allow-dirty] [--plugin-zip <file>]";

/** { release, allowDirty, pluginZip? } from the arguments, or { error } for one that is not known. */
export function parseArguments(argv) {
  const options = { release: false, allowDirty: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--release") options.release = true;
    else if (argument === "--allow-dirty") options.allowDirty = true;
    else if (argument === "--plugin-zip") {
      const file = argv[++index];
      if (!file || file.startsWith("--")) return { error: "--plugin-zip needs a file" };
      options.pluginZip = path.resolve(file);
    }
    else if (argument === "--help" || argument === "-h") options.help = true;
    else return { error: `unknown argument "${argument}"` };
  }
  return options;
}

/** The label after the version: "preview" until that version is released, then nothing. */
export const labelFor = release => (release ? "" : "preview");

function git(...args) {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** What a leak would look like, read from this checkout. See leakMatchers. */
export function readIdentity() {
  const stamp = parseBuildStamp(readFileSync(path.join(REPO_ROOT, "apps", "desktop", "src", "buildStamp.ts"), "utf8"));
  let branch = "";
  try { branch = git("branch", "--show-current"); } catch { /* a detached HEAD or no git: no branch name to look for */ }
  return {
    home: os.homedir(),
    root: REPO_ROOT,
    realRoot: realpathSync(REPO_ROOT),
    folderName: path.basename(REPO_ROOT),
    branch,
    stamp: stamp?.stamp,
    stampSuffix: stamp?.suffix
  };
}

/**
 * Removes the record of the last build and its folder, the record first: when the folder cannot be removed (a file
 * in use on Windows), the old record must not stay and vouch for it. main() does this before anything that can fail (the
 * refusal of a dirty checkout included), so that a build which stops early leaves nothing that looks built.
 */
export function removeOldBuild(folder = OUTPUT_FOLDER, record = RECORD_FILE) {
  rmSync(record, { force: true });
  rmSync(folder, { recursive: true, force: true });
}

/**
 * Whether this file is the script that was started. Real paths on both sides: Node gives import.meta.url the
 * real path, and process.argv[1] stays as it was typed, so through a linked folder or file the two differ and a
 * plain comparison never holds (the script then did nothing and exited 0).
 */
export function startedAsScript(moduleUrl, scriptPath) {
  if (!scriptPath) return false;
  try {
    return realpathSync.native(fileURLToPath(moduleUrl)) === realpathSync.native(path.resolve(scriptPath));
  } catch {
    return false;
  }
}

function step(message) {
  process.stderr.write(`web-demo: ${message}\n`);
}

function viteEntry() {
  const desktop = path.join(REPO_ROOT, "apps", "desktop");
  const requireFromDesktop = createRequire(path.join(desktop, "package.json"));
  const packagePath = requireFromDesktop.resolve("vite/package.json");
  const bin = JSON.parse(readFileSync(packagePath, "utf8")).bin;
  return path.join(path.dirname(packagePath), typeof bin === "string" ? bin : bin.vite);
}

function runVite(label) {
  const desktop = path.join(REPO_ROOT, "apps", "desktop");
  // Vite's own words go to stderr, so that stdout holds only this script's result line.
  const result = spawnSync(process.execPath, [viteEntry(), "build", "--config", "vite.demo.config.ts"], {
    cwd: desktop,
    env: { ...process.env, CHEMDRAFT_WEB_DEMO_LABEL: label, CHEMDRAFT_WEB_DEMO_PLUGIN: PLUGIN_OUTPUT },
    stdio: ["ignore", process.stderr.fd, process.stderr.fd]
  });
  if (result.error) throw new Error(`could not start Vite: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`Vite failed (exit ${result.status})`);
  return path.join(desktop, "dist", "web-demo");
}

/** Builds dist/web-demo-site/ from Vite's folder and the unpacked plugin. Throws, naming the missing file, if a piece is not there. */
export function assemble(viteOutput, plugin) {
  const need = (file, what) => {
    if (!existsSync(file)) throw new Error(`${what} is missing: ${file}`);
  };
  need(path.join(viteOutput, "demo.html"), "Vite's page (demo.html)");
  need(path.join(REPO_ROOT, "site", "assets", "chemdraft-icon.png"), "the icon");
  need(path.join(REPO_ROOT, "cloudflare", "demo-headers.txt"), "the headers file");
  need(path.join(PLUGIN_OUTPUT, "manifest.json"), "the unpacked plugin");

  // Only ever this folder, and only inside <repo>/dist.
  rmSync(OUTPUT_FOLDER, { recursive: true, force: true });
  const demo = path.join(OUTPUT_FOLDER, "demo");
  mkdirSync(demo, { recursive: true });
  cpSync(viteOutput, demo, { recursive: true });
  if (existsSync(path.join(demo, "index.html"))) throw new Error("Vite wrote its own index.html; the demo page would be shadowed");
  renameSync(path.join(demo, "demo.html"), path.join(demo, "index.html"));
  cpSync(path.join(REPO_ROOT, "site", "assets", "chemdraft-icon.png"), path.join(demo, "chemdraft-icon.png"));
  cpSync(PLUGIN_OUTPUT, path.join(demo, ...plugin.folder.split("/")), { recursive: true });
  cpSync(path.join(REPO_ROOT, "cloudflare", "demo-headers.txt"), path.join(OUTPUT_FOLDER, "_headers"));
}

/** The record written beside the folder. Fixed keys, so a person can diff two of them. */
export function buildRecord({ version, label, commit, result, plugin }) {
  return {
    version,
    label,
    commit,
    ...(plugin ? { plugins: [{ id: plugin.pin.id, name: plugin.pin.name, version: plugin.pin.version, zipSha256: plugin.pin.sha256 }] } : {}),
    fileCount: result.fileCount,
    totalBytes: result.totalBytes,
    filesSha256: result.filesSha256,
    filesSha256Of: 'the text "<sha256 of the file>  <path>\\n" for every file, sorted by path',
    warnings: result.warnings.map(warning => `${warning.file} ${warning.message}`)
  };
}

export function reportProblems(problems) {
  for (const problem of problems) {
    process.stderr.write(`web-demo: FAIL [${problem.check}] ${problem.file}: ${problem.message}\n`);
  }
}

export async function main(argv) {
  const options = parseArguments(argv);
  if (options.error) {
    process.stderr.write(`${options.error}\n${USAGE}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  try {
    removeOldBuild();
    const dirty = git("status", "--porcelain");
    if (dirty && !options.allowDirty) {
      const lines = dirty.split("\n");
      step(`FAIL the checkout has uncommitted changes (${lines.length}), so the build would not match a commit:`);
      for (const line of lines.slice(0, 10)) process.stderr.write(`  ${line}\n`);
      process.stderr.write("Commit or stash them, or pass --allow-dirty for a local trial that nobody uploads.\n");
      return 1;
    }
    const commit = git("rev-parse", "HEAD");
    const version = JSON.parse(readFileSync(path.join(REPO_ROOT, "apps", "desktop", "package.json"), "utf8")).version;
    const label = labelFor(options.release);

    step(`building ChemDraft ${version} ${label || "(release, no label)"} at ${commit.slice(0, 12)}${dirty ? " (dirty)" : ""}`);
    // Loaded here, not at the top: a run that only prints its usage or refuses the checkout needs none of it.
    const { CACHE_FOLDER_NAME, preparePlugin } = await import("./web-demo/plugin.mjs");
    const plugin = await preparePlugin({
      zip: options.pluginZip, cacheFolder: path.join(REPO_ROOT, CACHE_FOLDER_NAME), folder: PLUGIN_OUTPUT, say: step
    });
    step(`plugin ${plugin.pin.name} ${plugin.pin.version}: size and SHA-256 match the pin, ${plugin.files.length} files`);
    const viteOutput = runVite(label);
    step("assembling dist/web-demo-site");
    assemble(viteOutput, plugin);

    step("checking dist/web-demo-site");
    const result = checkSite(OUTPUT_FOLDER, readIdentity(), plugin);
    for (const warning of result.warnings) step(`note ${warning.file} ${warning.message}`);
    if (result.problems.length > 0) {
      reportProblems(result.problems);
      step(`FAIL ${result.problems.length} problem${result.problems.length === 1 ? "" : "s"}; nothing is ready to upload`);
      return 1;
    }

    const record = buildRecord({ version, label, commit, result, plugin });
    writeFileSync(RECORD_FILE, `${JSON.stringify(record, null, 2)}\n`);
    step(`ok ${result.fileCount} files, ${(result.totalBytes / 1024 / 1024).toFixed(1)} MiB, record ${toPosix(path.relative(REPO_ROOT, RECORD_FILE))}`);
    process.stdout.write(`${JSON.stringify({ folder: toPosix(path.relative(REPO_ROOT, OUTPUT_FOLDER)), ...record })}\n`);
    return 0;
  } catch (error) {
    step(`FAIL ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (startedAsScript(import.meta.url, process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}

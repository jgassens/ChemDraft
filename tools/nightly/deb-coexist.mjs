// Installs the newest stable .deb, then the Nightly .deb beside it, then removes Nightly, and requires that
// stable's files, package status and file type defaults are the same at each step.
// Usage: node deb-coexist.mjs <nightly .deb> <download folder>   (GITHUB_TOKEN, GITHUB_REPOSITORY in the environment)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const STABLE = "chem-draft";
const NIGHTLY = "chem-draft-nightly";

// The MIME types in a .desktop file's MimeType= line and in a shared-mime-info package's <mime-type> elements.
export function mimeTypes(desktopText, xmlText) {
  const fromDesktop = (/^MimeType=(.*)$/m.exec(desktopText)?.[1] ?? "").split(";");
  const fromXml = [...xmlText.matchAll(/<mime-type\s+type="([^"]+)"/g)].map((match) => match[1]);
  return [...new Set([...fromDesktop, ...fromXml].filter(Boolean))].sort();
}

// Every difference between two snapshots, as plain sentences. Empty when they are equal.
export function snapshotDifferences(before, after) {
  const out = [];
  if (after.verify !== before.verify) out.push(`dpkg -V ${STABLE} changed from ${JSON.stringify(before.verify)} to ${JSON.stringify(after.verify)}`);
  if (after.status !== before.status) out.push(`package status changed from "${before.status}" to "${after.status}"`);
  for (const path of Object.keys(before.files)) {
    if (!(path in after.files)) out.push(`stable file missing: ${path}`);
    else if (after.files[path] !== before.files[path]) out.push(`stable file changed: ${path}`);
  }
  for (const path of Object.keys(after.files)) if (!(path in before.files)) out.push(`stable file added: ${path}`);
  for (const type of new Set([...Object.keys(before.defaults), ...Object.keys(after.defaults)])) {
    if (after.defaults[type] !== before.defaults[type]) {
      out.push(`default application for ${type} changed from "${before.defaults[type]}" to "${after.defaults[type]}"`);
    }
  }
  return out;
}

// Types whose default is not one of stable's own .desktop files (base names). Empty when every type has one.
export function defaultProblems(defaults, desktopNames) {
  return Object.entries(defaults)
    .filter(([, got]) => !desktopNames.includes(got))
    .map(([type, got]) => `default application for ${type} is "${got}", not one of stable's ${desktopNames.join(", ")}`);
}

// Types that the nightly's files name and stable also names.
export const claimedTypes = (stableTypes, nightlyTypes) =>
  nightlyTypes.filter((type) => stableTypes.includes(type)).map((type) => `the nightly names stable's type ${type}`);

export const sharedFiles = (stableFiles, nightlyFiles) => nightlyFiles.filter((path) => path in stableFiles);

// The sha256 digest the API gives for a release asset, as hex.
export function assetDigest(asset) {
  const match = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "");
  if (!match) throw new Error(`The API gave no sha256 digest for ${asset.name}.`);
  return match[1];
}

const sh = (command, args) => {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 << 20 });
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: `${result.error ? `${result.error.message}\n` : ""}${result.stderr ?? ""}` };
};
const must = (command, args) => {
  const result = sh(command, args);
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  return result.stdout;
};

function regularFiles(pkg) {
  const files = {};
  for (const path of must("dpkg", ["-L", pkg]).split("\n").filter(Boolean)) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info?.isFile()) files[path] = createHash("sha256").update(readFileSync(path)).digest("hex");
  }
  return files;
}

const DESKTOP = /^\/usr\/share\/applications\/[^/]+\.desktop$/;
const MIME_XML = /^\/usr\/share\/mime\/packages\/[^/]+\.xml$/;

function typesOf(paths) {
  const text = (pattern) => paths.filter((path) => pattern.test(path)).map((path) => readFileSync(path, "utf8")).join("\n");
  return mimeTypes(text(DESKTOP), text(MIME_XML));
}

function snapshot() {
  const files = regularFiles(STABLE);
  const paths = Object.keys(files);
  const types = typesOf(paths);
  if (types.length === 0) throw new Error("Stable's desktop file and MIME package name no file types.");
  const defaults = {};
  for (const type of types) {
    const asked = sh("xdg-mime", ["query", "default", type]);
    if (asked.status !== 0) throw new Error(`xdg-mime query default ${type} failed: ${asked.stderr.trim()}`);
    defaults[type] = asked.stdout.trim();
  }
  const verify = sh("dpkg", ["-V", STABLE]);
  return {
    verify: verify.status === 0 ? verify.stdout.trim() : `dpkg -V exit ${verify.status}: ${verify.stdout}${verify.stderr}`.trim(),
    files,
    status: must("dpkg-query", ["-W", "-f=${db:Status-Abbrev} ${Version}", STABLE]).trim(),
    defaults,
    types,
    desktopNames: paths.filter((path) => DESKTOP.test(path)).map((path) => basename(path)),
  };
}

const installed = (pkg) => sh("dpkg-query", ["-W", "-f=${db:Status-Abbrev}", pkg]).stdout.trim() === "ii";
const apt = (...args) => must("sudo", ["-E", "apt-get", "-y", ...args]);

async function downloadStable(folder) {
  const headers = { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" };
  const api = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/releases/latest`, { headers });
  if (!api.ok) throw new Error(`releases/latest answered ${api.status}.`);
  const release = await api.json();
  const asset = release.assets.find((item) => /amd64\.deb$/.test(item.name));
  if (!asset) throw new Error(`Release ${release.tag_name} has no amd64 .deb.`);
  const file = await fetch(asset.browser_download_url, { headers: { Authorization: headers.Authorization } });
  if (!file.ok) throw new Error(`Downloading ${asset.name} answered ${file.status}.`);
  const bytes = Buffer.from(await file.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== assetDigest(asset)) throw new Error(`${asset.name} has sha256 ${actual}; the API gives ${assetDigest(asset)}.`);
  const path = join(folder, asset.name);
  writeFileSync(path, bytes);
  console.log(`Downloaded ${asset.name} of ${release.tag_name}, sha256 ${actual}.`);
  return path;
}

export async function main([nightlyDeb, folder]) {
  const failures = [];
  const require = (label, differences) => {
    for (const difference of differences) failures.push(`${label}: ${difference}`);
    console.log(`${label}: ${differences.length === 0 ? "ok" : "FAILED"}`);
  };
  const stableDeb = await downloadStable(folder);
  if (installed(NIGHTLY)) apt("purge", NIGHTLY);
  if (installed(STABLE)) apt("purge", STABLE);
  apt("install", "--no-install-recommends", "xdg-utils", "desktop-file-utils", "shared-mime-info");
  apt("install", "--no-install-recommends", stableDeb);
  const before = snapshot();
  console.log(`Stable snapshot: ${Object.keys(before.files).length} files, ${Object.keys(before.defaults).length} file types, status ${before.status}.`);
  console.log(JSON.stringify(before.defaults, null, 2));
  require("stable before nightly", before.verify === "" ? [] : [`dpkg -V ${STABLE} is not clean: ${before.verify}`]);
  require("stable owns its defaults", defaultProblems(before.defaults, before.desktopNames));

  apt("install", "--no-install-recommends", nightlyDeb);
  require("both installed", [STABLE, NIGHTLY].filter((pkg) => !installed(pkg)).map((pkg) => `${pkg} is not installed`));
  require("stable with nightly installed", snapshotDifferences(before, snapshot()));
  const nightlyFiles = Object.keys(regularFiles(NIGHTLY));
  require("nightly names no stable type", claimedTypes(before.types, typesOf(nightlyFiles)));
  require("no shared files", sharedFiles(before.files, nightlyFiles).map((path) => `owned by both packages: ${path}`));

  for (const verb of ["remove", "purge"]) {
    apt(verb, NIGHTLY);
    const differences = snapshotDifferences(before, snapshot());
    if (lstatSync("/usr/bin/chemdraft-nightly", { throwIfNoEntry: false })) differences.push("/usr/bin/chemdraft-nightly is still present");
    require(`stable after ${verb}`, differences);
  }
  if (failures.length > 0) {
    for (const failure of failures) console.error(`::error::${failure}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}

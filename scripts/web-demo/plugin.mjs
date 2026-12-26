/**
 * The plugin that is built into the browser demo: which release it is (nmr-predictor.pin.json), getting its zip,
 * and unpacking it. scripts/build-web-demo.mjs uses it, and docs/releasing/web-demo.md says how to move to a
 * newer version.
 *
 * The zip is checked against the pin every time, wherever it came from, before anything in it is read. A
 * difference stops the build: the file is never downloaded again or replaced to get past it.
 *
 * Node only, no shell. The one package is `fflate`, which the repository already uses; it is loaded when a zip is
 * unpacked and not before.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PIN_FILE = path.join(here, "nmr-predictor.pin.json");

/** Where a downloaded zip is kept, inside the repository and ignored by Git. */
export const CACHE_FOLDER_NAME = ".web-demo-cache";

/** The pin, or an error that names the field that is wrong. The id and the version become folder names, so both are strict. */
export function parsePin(text) {
  const pin = JSON.parse(text);
  const need = (ok, what) => { if (!ok) throw new Error(`the plugin pin file is wrong: ${what}`); };
  need(typeof pin.id === "string" && /^[a-z0-9]+(?:\.[a-z0-9]+)+$/i.test(pin.id), "id must be dotted words");
  need(typeof pin.name === "string" && pin.name.trim() !== "", "name is missing");
  need(typeof pin.version === "string" && /^\d+\.\d+\.\d+$/.test(pin.version), "version must look like 1.2.3");
  need(typeof pin.url === "string" && /^https:\/\/github\.com\/jgassens\/[\w.-]+\/releases\/download\/[\w.-]+\/[\w.-]+\.zip$/.test(pin.url),
    "url must be a zip of a GitHub release of an official plugin");
  need(Number.isSafeInteger(pin.bytes) && pin.bytes > 0, "bytes must be the size of the zip");
  need(typeof pin.sha256 === "string" && /^[0-9a-f]{64}$/.test(pin.sha256), "sha256 must be 64 lower-case hexadecimal digits");
  need(Array.isArray(pin.notices) && pin.notices.length > 0
    && pin.notices.every(notice => [notice?.file, notice?.title, notice?.covers].every(value => typeof value === "string" && value.trim() !== "")),
  "notices must list each license file with its title and what it covers");
  return pin;
}

export const readPin = (file = PIN_FILE) => parsePin(readFileSync(file, "utf8"));

/** The plugin's folder inside demo/, with a slash at the end. The version is in it, so a new version never mixes with an old one. */
export const pluginFolder = pin => `plugins/${pin.id}/${pin.version}/`;

/** Stops unless `bytes` are exactly the pinned release. `where` names the file in the message. */
export function verifyZip(bytes, pin, where) {
  const pinned = `the pinned ${pin.name} ${pin.version}`;
  if (bytes.length !== pin.bytes) {
    throw new Error(`${where} is not ${pinned}: it has ${bytes.length} bytes, not ${pin.bytes}`);
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== pin.sha256) throw new Error(`${where} is not ${pinned}: its SHA-256 is ${actual}, not ${pin.sha256}`);
}

/**
 * The verified bytes of the pinned zip: from `zip` when a file is named, else from the cache folder, else from the
 * pinned address (and then kept in the cache folder). A download is checked before it is written.
 */
export async function obtainZip({ pin, zip, cacheFolder, fetch: get = fetch, say = () => {} }) {
  if (zip !== undefined) {
    if (!existsSync(zip)) throw new Error(`the plugin zip is not there: ${zip}`);
    const bytes = readFileSync(zip);
    verifyZip(bytes, pin, zip);
    return bytes;
  }
  const cached = path.join(cacheFolder, path.posix.basename(new URL(pin.url).pathname));
  if (existsSync(cached)) {
    const bytes = readFileSync(cached);
    verifyZip(bytes, pin, `${cached} (delete it to download it again)`);
    return bytes;
  }
  say(`downloading ${pin.url}`);
  let response;
  try {
    response = await get(pin.url);
  } catch (error) {
    const reason = error?.cause?.message ?? error?.message ?? String(error);
    throw new Error(`could not download ${pin.url}: ${reason}. With the zip on this computer, pass --plugin-zip <file>`);
  }
  if (!response.ok) throw new Error(`could not download ${pin.url}: it answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  verifyZip(bytes, pin, pin.url);
  mkdirSync(cacheFolder, { recursive: true });
  // Written under another name first, so a build that is stopped here leaves no half file in the cache.
  const partial = `${cached}.${process.pid}.partial`;
  writeFileSync(partial, bytes);
  renameSync(partial, cached);
  return bytes;
}

/**
 * Why a name from the zip may not become a file, or undefined. The rules hold on every platform, whatever the
 * build runs on: a name that Windows would read differently is refused on macOS and Linux too.
 */
export function unsafePathReason(name) {
  if (typeof name !== "string" || name === "") return "is empty";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return "has a control character";
  if (name.includes("\\")) return "has a backslash";
  if (name.startsWith("/")) return "is an absolute path";
  if (/[:*?"<>|]/.test(name)) return "has a character that Windows does not allow in a name";
  for (const part of name.split("/")) {
    if (part === "") return "has an empty part";
    if (part === "." || part === "..") return `has the part "${part}"`;
    if (/[. ]$/.test(part)) return `has the part "${part}", which ends in a period or a space`;
    if (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)) return `has the part "${part}", a device name on Windows`;
    if (/^_(?:headers|redirects)$/i.test(part)) return `has the part "${part}", which Cloudflare would read as settings`;
  }
  return undefined;
}

/** The files of the zip as Map(path -> bytes), sorted by path. Stops at the first unsafe or repeated name, before any file is unpacked. */
export async function unpackZip(bytes) {
  const { unzipSync } = await import("fflate");
  const seen = new Map();
  const check = name => {
    const file = name.replace(/\/$/, "");
    const reason = unsafePathReason(file);
    if (reason) throw new Error(`the plugin zip has an unsafe path: ${JSON.stringify(name)} ${reason}`);
    // One file on macOS and Windows, two on Linux.
    const key = file.toLowerCase();
    if (seen.has(key)) throw new Error(`the plugin zip names ${JSON.stringify(name)} twice (also ${JSON.stringify(seen.get(key))})`);
    seen.set(key, name);
  };
  // The first pass unpacks nothing: it only reads the names.
  unzipSync(bytes, { filter: entry => { check(entry.name); return false; } });
  const unpacked = unzipSync(bytes, { filter: entry => !entry.name.endsWith("/") });
  const names = Object.keys(unpacked).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of names) {
    const parent = names.find(other => name.toLowerCase().startsWith(`${other.toLowerCase()}/`));
    if (parent) throw new Error(`the plugin zip has ${JSON.stringify(parent)} both as a file and as a folder`);
  }
  return new Map(names.map(name => [name, unpacked[name]]));
}

/** Whether a file of the package is a license or a notice, by its name. */
const isNoticeFile = name => /licen[cs]e|notice|copying/i.test(path.posix.basename(name));

/**
 * Stops unless the unpacked package is the one the pin names and the pin lists all of its licenses. The app checks the
 * manifest against its own schema and API version when Vite starts (apps/desktop/src/webDemo/demoPluginBuild.ts).
 */
export function checkPackage(files, pin) {
  const text = name => {
    const bytes = files.get(name);
    if (!bytes) throw new Error(`the plugin zip has no ${name}`);
    return Buffer.from(bytes).toString("utf8");
  };
  const manifest = JSON.parse(text("manifest.json"));
  for (const key of ["id", "name", "version"]) {
    if (manifest[key] !== pin[key]) throw new Error(`the plugin's manifest has the ${key} ${JSON.stringify(manifest[key])}, and the pin has ${JSON.stringify(pin[key])}`);
  }
  if (typeof manifest.entry !== "string" || !files.has(manifest.entry)) throw new Error(`the plugin zip has no entry file ${JSON.stringify(manifest.entry)}`);

  const listed = new Set(pin.notices.map(notice => notice.file));
  for (const file of listed) text(file);
  // Data has its own licenses, and package.json names the file of each one.
  const { dataLicenses = [] } = files.has("package.json") ? JSON.parse(text("package.json")) : {};
  const present = [...[...files.keys()].filter(isNoticeFile), ...dataLicenses.map(entry => entry.noticeFile)];
  const missing = [...new Set(present)].filter(file => !listed.has(file));
  if (missing.length) throw new Error(`the pin's notices do not list ${missing.join(", ")}, so a visitor could not reach it`);
}

/** Writes the files under `folder`, which is emptied first. */
export function writeFiles(files, folder) {
  rmSync(folder, { recursive: true, force: true });
  for (const [name, bytes] of files) {
    const target = path.join(folder, ...name.split("/"));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

/**
 * All of it: the pinned zip, checked and unpacked into `folder`. Returns what the build needs to check the site:
 * { pin, folder: "plugins/<id>/<version>/", files: [{ path, sha256 }] }.
 */
export async function preparePlugin({ pin = readPin(), zip, cacheFolder, folder, fetch, say }) {
  const files = await unpackZip(await obtainZip({ pin, zip, cacheFolder, fetch, say }));
  checkPackage(files, pin);
  writeFiles(files, folder);
  return {
    pin,
    folder: pluginFolder(pin),
    files: [...files].map(([name, bytes]) => ({ path: name, sha256: createHash("sha256").update(bytes).digest("hex") }))
  };
}

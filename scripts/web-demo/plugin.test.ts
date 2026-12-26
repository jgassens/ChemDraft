// The plugin that is built into the browser demo: its pin, getting the zip, and unpacking it. No test uses the network.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFICIAL_PLUGIN_CATALOG } from "../../apps/desktop/src/plugins/pluginUpdates";
import { checkPlugin } from "./checks.mjs";
import {
  checkPackage, obtainZip, parsePin, pluginFolder, preparePlugin, readPin, unpackZip, unsafePathReason, verifyZip, writeFiles
} from "./plugin.mjs";

const folders: string[] = [];
const temporary = () => { const folder = mkdtempSync(path.join(os.tmpdir(), "web-demo-plugin-")); folders.push(folder); return folder; };
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const pin = readPin();
const contents = (change: Record<string, string | null> = {}) => {
  const files: Record<string, string | null> = {
    "manifest.json": JSON.stringify({ id: pin.id, name: pin.name, version: pin.version, entry: "entry.js" }),
    "entry.js": "postMessage(1)",
    "model.onnx": "weights",
    "package.json": JSON.stringify({ dataLicenses: [{ noticeFile: "data/DATA_LICENSE.md" }] }),
    LICENSE: "MIT License",
    "data/DATA_LICENSE.md": "ODbL",
    ...change
  };
  return Object.fromEntries(Object.entries(files).filter((entry): entry is [string, string] => entry[1] !== null).map(([name, text]) => [name, strToU8(text)]));
};
const notice = (file: string) => ({ file, title: file, covers: "x" });
/** A small zip, and a pin that fits it. */
const release = (change: Record<string, string | null> = {}) => {
  const zip = Buffer.from(zipSync(contents(change)));
  return { zip, small: { ...pin, bytes: zip.length, sha256: sha256(zip), notices: [notice("LICENSE"), notice("data/DATA_LICENSE.md")] } };
};

describe("the pin", () => {
  it("names a release of the official NMR predictor, from its own repository", () => {
    const official = OFFICIAL_PLUGIN_CATALOG.find(entry => entry.pluginId === pin.id)!;
    expect(official.displayName).toBe(pin.name);
    expect(pin.url).toBe(`https://github.com/${official.repository}/releases/download/v${pin.version}/${official.assetStem}-${pin.version}.zip`);
    expect(pluginFolder(pin)).toBe(`plugins/${pin.id}/${pin.version}/`);
  });
  it("lists the code license and the data licenses apart, and never calls the data MIT", () => {
    const code = pin.notices.filter((entry: { title: string }) => /\bMIT\b/.test(entry.title));
    expect(code.map((entry: { file: string }) => entry.file)).toEqual(["LICENSE"]);
    expect(code[0].covers).toMatch(/code only/);
    const titles = pin.notices.map((entry: { title: string }) => entry.title).join("\n");
    expect(titles).toMatch(/NMRShiftDB2 data: .*ODbL/);
    expect(titles).toMatch(/NMRexp data: CC BY 4\.0/);
    expect(titles).toMatch(/Ilm-NMR-P31 data: CC BY 4\.0/);
  });
  it.each([
    ["id", "../../x"], ["id", "one"], ["version", "0.5.0/.."], ["version", ""], ["sha256", "abc"], ["bytes", 0], ["bytes", "18064654"],
    ["url", "http://github.com/jgassens/a/releases/download/v1/a.zip"], ["url", "https://example.com/a.zip"], ["notices", []], ["notices", [{ file: "LICENSE" }]]
  ])("is refused with the %s %j", (key, value) => {
    expect(() => parsePin(JSON.stringify({ ...pin, [key]: value }))).toThrow(new RegExp(`pin file is wrong: ${key}`));
  });
});

describe("getting the zip", () => {
  const answering = (bytes: Uint8Array, status = 200) => vi.fn(async () => new Response(new Uint8Array(bytes), { status }));

  it("downloads it from the pinned address once, and then uses the copy in the cache folder", async () => {
    const { zip, small } = release();
    const cacheFolder = path.join(temporary(), "cache");
    const get = answering(zip);
    expect(Buffer.compare(await obtainZip({ pin: small, cacheFolder, fetch: get }), zip)).toBe(0);
    expect(get.mock.calls).toEqual([[pin.url]]);
    expect(readdirSync(cacheFolder)).toEqual([`nmr-predictor-${pin.version}.zip`]);
    expect(Buffer.compare(await obtainZip({ pin: small, cacheFolder, fetch: get }), zip)).toBe(0);
    expect(get).toHaveBeenCalledTimes(1);
  });
  it("stops at a download that differs, and keeps nothing of it", async () => {
    const { zip, small } = release();
    const cacheFolder = path.join(temporary(), "cache");
    await expect(obtainZip({ pin: small, cacheFolder, fetch: answering(Buffer.concat([zip, Buffer.from("x")])) })).rejects.toThrow(/bytes, not/);
    const changed = Buffer.from(zip);
    changed[40]! ^= 1;
    await expect(obtainZip({ pin: small, cacheFolder, fetch: answering(changed) })).rejects.toThrow(/its SHA-256 is/);
    await expect(obtainZip({ pin: small, cacheFolder, fetch: answering(zip, 404) })).rejects.toThrow(/answered 404/);
    await expect(obtainZip({ pin: small, cacheFolder, fetch: async () => { throw new TypeError("fetch failed"); } })).rejects.toThrow(/--plugin-zip/);
    expect(existsSync(cacheFolder)).toBe(false);
  });
  it("checks the cached copy every time, and never downloads over a wrong one", async () => {
    const { zip, small } = release();
    const cacheFolder = temporary();
    const cached = path.join(cacheFolder, `nmr-predictor-${pin.version}.zip`);
    const changed = Buffer.from(zip);
    changed[zip.length - 1]! ^= 1;
    writeFileSync(cached, changed);
    const get = answering(zip);
    await expect(obtainZip({ pin: small, cacheFolder, fetch: get })).rejects.toThrow(/delete it to download it again/);
    expect(get).not.toHaveBeenCalled();
    expect(Buffer.compare(readFileSync(cached), changed)).toBe(0);
  });
  it("takes a named zip, checked the same way, and uses neither the cache nor the network", async () => {
    const { zip, small } = release();
    const file = path.join(temporary(), "given.zip");
    const cacheFolder = path.join(temporary(), "cache");
    const get = answering(zip);
    writeFileSync(file, zip);
    expect(Buffer.compare(await obtainZip({ pin: small, zip: file, cacheFolder, fetch: get }), zip)).toBe(0);
    writeFileSync(file, "something else");
    await expect(obtainZip({ pin: small, zip: file, cacheFolder, fetch: get })).rejects.toThrow(/given\.zip is not the pinned/);
    await expect(obtainZip({ pin: small, zip: `${file}.absent`, cacheFolder, fetch: get })).rejects.toThrow(/is not there/);
    expect(get).not.toHaveBeenCalled();
    expect(existsSync(cacheFolder)).toBe(false);
  });
  it("accepts exactly the pinned size and hash", () => {
    const { zip, small } = release();
    expect(() => verifyZip(zip, small, "x")).not.toThrow();
    expect(() => verifyZip(zip, pin, "x")).toThrow(/x is not the pinned NMR Shift Predictor/);
  });
});

describe("unpacking", () => {
  it.each([
    "../evil.js", "a/../../evil.js", "/etc/x", "a//b.js", "./a.js", "a\\b.js", "C:/x.js", "a/b:c", "a/nul", "COM1.txt", "a/trailing.", "a/space ",
    "a\u0000b", "a\nb", "", "a?.js", "_headers", "sub/_redirects"
  ])("refuses the path %j on every platform", name => {
    expect(unsafePathReason(name)).toBeTruthy();
  });
  it("accepts the names the release has", () => {
    for (const name of ["entry.js", "LICENSE", "13C.fp16-BhkwpXK5.onnx", "nmrWorker-G4Ai3--W.js", "src/providers/gnn/model-19F/NMREXP_LICENSE.md", "ort-wasm-simd-threaded-_SXXjhZY.wasm"]) {
      expect(unsafePathReason(name), name).toBeUndefined();
    }
  });
  it("stops at an unsafe path in a real zip, and writes nothing", async () => {
    const root = temporary();
    const { zip, small } = release({ "../outside.js": "x" });
    const file = path.join(root, "bad.zip");
    writeFileSync(file, zip);
    await expect(preparePlugin({ pin: small, zip: file, cacheFolder: root, folder: path.join(root, "out") })).rejects.toThrow(/unsafe path: "\.\.\/outside\.js"/);
    expect(readdirSync(root)).toEqual(["bad.zip"]);
  });
  it("stops at two names that are one file on macOS and Windows, and at a file that is also a folder", async () => {
    await expect(unpackZip(zipSync({ "a.js": strToU8("1"), "A.js": strToU8("2") }))).rejects.toThrow(/twice/);
    await expect(unpackZip(zipSync({ a: strToU8("1"), "a/b.js": strToU8("2") }))).rejects.toThrow(/both as a file and as a folder/);
  });
  it("gives the files without the folder entries, and writes them over what was there", async () => {
    const files = await unpackZip(zipSync({ "data/": new Uint8Array(), "data/x.md": strToU8("x"), "entry.js": strToU8("1") }));
    expect([...files.keys()]).toEqual(["data/x.md", "entry.js"]);
    const folder = path.join(temporary(), "out");
    mkdirSync(folder);
    writeFileSync(path.join(folder, "old.js"), "old");
    writeFiles(files, folder);
    expect(readdirSync(folder).sort()).toEqual(["data", "entry.js"]);
    expect(readFileSync(path.join(folder, "data", "x.md"), "utf8")).toBe("x");
  });
});

describe("the package", () => {
  const check = async (change: Record<string, string | null>, notices?: string[]) => {
    const { zip, small } = release(change);
    checkPackage(await unpackZip(zip), notices ? { ...small, notices: notices.map(notice) } : small);
  };
  it("passes when it is the pinned plugin and version and every license is listed", async () => {
    await expect(check({})).resolves.toBeUndefined();
  });
  it("fails for another plugin or version, or without its entry file", async () => {
    await expect(check({ "manifest.json": JSON.stringify({ id: pin.id, name: pin.name, version: "9.9.9", entry: "entry.js" }) })).rejects.toThrow(/version "9\.9\.9"/);
    await expect(check({ "manifest.json": JSON.stringify({ id: "org.other", name: pin.name, version: pin.version, entry: "entry.js" }) })).rejects.toThrow(/id "org\.other"/);
    await expect(check({ "entry.js": null })).rejects.toThrow(/no entry file/);
    await expect(check({ "manifest.json": null })).rejects.toThrow(/no manifest\.json/);
  });
  it("fails when a license is missing, or is there and not listed for visitors", async () => {
    await expect(check({ LICENSE: null })).rejects.toThrow(/no LICENSE/);
    await expect(check({ "new/OTHER_LICENSE.md": "x" })).rejects.toThrow(/do not list new\/OTHER_LICENSE\.md/);
    await expect(check({ "package.json": JSON.stringify({ dataLicenses: [{ noticeFile: "terms.md" }] }) })).rejects.toThrow(/do not list terms\.md/);
  });
});

describe("the site's check of the plugin's files", () => {
  const prepared = async () => {
    const { zip, small } = release();
    const root = temporary();
    const file = path.join(root, "good.zip");
    writeFileSync(file, zip);
    const plugin = await preparePlugin({ pin: small, zip: file, cacheFolder: root, folder: path.join(root, "out") });
    const entries = plugin.files.map((entry: { path: string; sha256: string }) => ({ path: `demo/${plugin.folder}${entry.path}`, sha256: entry.sha256, size: 1 }));
    return { plugin, entries, scripts: [{ path: "demo/assets/app.js", text: `const p={folder:"${plugin.folder}"}` }] };
  };
  const messages = (problems: { file: string; message: string }[]) => problems.map(problem => `${problem.file} ${problem.message}`).join("\n");

  it("passes the released files, where the app looks for them", async () => {
    const { plugin, entries, scripts } = await prepared();
    expect(entries.map((entry: { path: string }) => entry.path)).toContain(`demo/plugins/${pin.id}/${pin.version}/data/DATA_LICENSE.md`);
    expect(checkPlugin(entries, scripts, plugin)).toEqual([]);
  });
  it("fails a changed, a missing and an extra file, naming each", async () => {
    const { plugin, entries, scripts } = await prepared();
    expect(messages(checkPlugin(entries.map((entry: { path: string }) => entry.path.endsWith("entry.js") ? { ...entry, sha256: "0" } : entry), scripts, plugin))).toMatch(/entry\.js is not the file in the released/);
    expect(messages(checkPlugin(entries.filter((entry: { path: string }) => !entry.path.endsWith("/LICENSE")), scripts, plugin))).toMatch(/LICENSE is missing/);
    expect(messages(checkPlugin([...entries, { path: "demo/plugins/other/x.js", sha256: "0", size: 1 }], scripts, plugin))).toMatch(/demo\/plugins\/other\/x\.js is not in the released/);
  });
  it("fails when the app does not name the folder, and when a file is of a kind with no known type", async () => {
    const { plugin, entries, scripts } = await prepared();
    expect(messages(checkPlugin(entries, [], plugin))).toMatch(/do not name "plugins\//);
    // The plugin's own scripts do not count as the app's.
    expect(messages(checkPlugin(entries, [{ ...scripts[0]!, path: `demo/${plugin.folder}entry.js` }], plugin))).toMatch(/do not name/);
    const odd = { path: "table.parquet", sha256: "1" };
    expect(messages(checkPlugin([...entries, { path: `demo/${plugin.folder}table.parquet`, sha256: "1", size: 1 }], scripts, { ...plugin, files: [...plugin.files, odd] }))).toMatch(/no known content type/);
  });
  it("lets no file into demo/plugins/ in a build without a plugin", () => {
    expect(checkPlugin([{ path: "demo/plugins/a/x.js", sha256: "0", size: 1 }], [])).toHaveLength(1);
    expect(checkPlugin([{ path: "demo/assets/x.js", sha256: "0", size: 1 }], [])).toEqual([]);
  });
});

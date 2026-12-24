// What the demo's Vite config checks about the built-in plugin, and what the page gets of it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PluginApiVersion } from "@chemdraft/plugin-api";
import { afterEach, describe, expect, it } from "vitest";
import { readWebDemoPlugin } from "./demoPluginBuild";

const pinFile = fileURLToPath(new URL("../../../../scripts/web-demo/nmr-predictor.pin.json", import.meta.url));
const pin = JSON.parse(readFileSync(pinFile, "utf8")) as { id: string; name: string; version: string; notices: unknown[] };
const manifest = {
  id: pin.id, name: pin.name, version: pin.version, apiVersion: "^0.1.25", entry: "entry.js", permissions: [] as string[], contributes: {},
  chemdraftPackage: { sdk: "@chemdraft/plugin-api", sdkVersion: "0.1.0", sourceCommit: "abc", sourceTree: "clean", licenseFile: "LICENSE", packagedAt: "2026-12-24T00:00:00.000Z" }
};
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function read(change: object, api?: string) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "web-demo-manifest-"));
  folders.push(folder);
  writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ ...manifest, ...change }));
  return readWebDemoPlugin(folder, pinFile, api);
}

describe("the built-in plugin in the demo's Vite config", () => {
  it("gives the page the manifest as released, its folder on the site, and its licenses", () => {
    expect(read({})).toEqual({ name: pin.name, version: pin.version, folder: `plugins/${pin.id}/${pin.version}/`, manifest, notices: pin.notices });
  });
  it("stops the build when the plugin's API version does not fit the app's", () => {
    expect(() => read({ apiVersion: "^0.2.0" })).toThrow(`needs plugin API ^0.2.0, and this app has ${PluginApiVersion}`);
    expect(() => read({}, "0.1.24")).toThrow(/needs plugin API \^0\.1\.25, and this app has 0\.1\.24/);
  });
  it("stops the build for a manifest the app would refuse, or one of another version than the pin", () => {
    expect(() => read({ permissions: ["no.such"] })).toThrow();
    expect(() => read({ chemdraftPackage: undefined })).toThrow(/Invalid packaged plugin manifest/);
    expect(() => read({ version: "9.9.9" })).toThrow(/its pin names/);
  });
});

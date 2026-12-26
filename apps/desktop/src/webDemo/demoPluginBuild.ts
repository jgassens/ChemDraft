/**
 * Reads the built-in plugin for `vite.demo.config.ts`, while the demo is built. It never runs in the page.
 * A plugin that does not fit this app stops the build here, not in a visitor's browser.
 *
 * The import is relative because Vite loads its config with Node, which cannot load a workspace package that is
 * TypeScript source; a relative import is bundled into the config.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  isPluginApiVersionCompatible, parsePackagedPluginManifest, PluginApiVersion
} from "../../../../packages/plugin-api/src/index";
import type { WebDemoPlugin, WebDemoPluginNotice } from "./demoPluginInfo";

interface Pin {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly notices: readonly WebDemoPluginNotice[];
}

/** `packageFolder` is the unpacked package (scripts/web-demo/plugin.mjs), `pinFile` the pin it was checked against. */
export function readWebDemoPlugin(packageFolder: string, pinFile: string, appApiVersion: string = PluginApiVersion): WebDemoPlugin {
  const pin = JSON.parse(readFileSync(pinFile, "utf8")) as Pin;
  const source: unknown = JSON.parse(readFileSync(path.join(packageFolder, "manifest.json"), "utf8"));
  const { manifest } = parsePackagedPluginManifest(source);
  if (manifest.id !== pin.id || manifest.version !== pin.version) {
    throw new Error(`The demo's plugin is ${manifest.id} ${manifest.version}, and its pin names ${pin.id} ${pin.version}.`);
  }
  if (!isPluginApiVersionCompatible(manifest.apiVersion, appApiVersion)) {
    throw new Error(`The demo's plugin ${pin.name} ${pin.version} needs plugin API ${manifest.apiVersion}, and this app has ${appApiVersion}.`);
  }
  return {
    name: pin.name,
    version: pin.version,
    folder: `plugins/${pin.id}/${pin.version}/`,
    manifest: source,
    notices: pin.notices.map(({ file, title, covers }) => ({ file, title, covers }))
  };
}

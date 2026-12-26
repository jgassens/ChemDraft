/**
 * The public browser demo at https://chemdraft.ai/demo/: the normal web build with its own page
 * (demo.html), its own folder (dist/web-demo) and `WEB_DEMO` set. `vite.config.ts` stays as it is, so
 * the bundle the desktop apps ship does not know the demo exists.
 *
 *   vite build --config vite.demo.config.ts
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig, normalizePath, type Plugin, type UserConfig } from "vite";
import normalConfig from "./vite.config";
import { readWebDemoPlugin } from "./src/webDemo/demoPluginBuild";

const fromHere = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const NORMAL_FLAG = normalizePath(fromHere("./src/webDemo/flag.ts"));
const DEMO_FLAG = normalizePath(fromHere("./src/webDemo/flag.demo.ts"));

/** Puts `flag.demo.ts` in place of `flag.ts`, and stops the build if the normal flag gets in anyway. */
function webDemoFlag(): Plugin {
  return {
    name: "chemdraft-web-demo-flag",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !/(?:^|\/)flag(?:\.ts)?$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved && normalizePath(resolved.id) === NORMAL_FLAG ? DEMO_FLAG : null;
    },
    load(id) {
      if (normalizePath(id.split("?")[0]!) === NORMAL_FLAG) this.error("The demo build loaded the normal webDemo/flag.ts.");
      return null;
    }
  };
}

const { version } = JSON.parse(readFileSync(fromHere("./package.json"), "utf8")) as { version: string };

/** What git says about this checkout, or "" without git. */
function git(args: string): string {
  try {
    return execSync(`git ${args}`, {
      cwd: fromHere("."), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 750
    }).trim();
  } catch {
    return "";
  }
}

/** The package version and the short commit. No session, branch or worktree name reaches the public page. */
function demoBuildStamp(): string {
  return [version, git("rev-parse --short HEAD")].filter(Boolean).join(" ");
}

const DEMO_STAMP = demoBuildStamp();
const NORMAL_STAMP_FILE = normalizePath(fromHere("./src/buildStamp.ts"));
const DEMO_STAMP_MODULE = "\0chemdraft-web-demo-build-stamp";

/**
 * Puts a module with the demo's own stamp in place of `src/buildStamp.ts`, which exports the same name. The real
 * one holds the name of the session that wrote it, and that must not be in the public files. Stops the build if
 * the real file loads anyway.
 */
function webDemoBuildStamp(): Plugin {
  return {
    name: "chemdraft-web-demo-build-stamp",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !/(?:^|\/)buildStamp(?:\.ts)?$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved && normalizePath(resolved.id) === NORMAL_STAMP_FILE ? DEMO_STAMP_MODULE : null;
    },
    load(id) {
      if (id === DEMO_STAMP_MODULE) return `export const CURRENT_BUILD_STAMP = ${JSON.stringify(DEMO_STAMP)};\n`;
      if (normalizePath(id.split("?")[0]!) === NORMAL_STAMP_FILE) this.error("The demo build loaded the normal buildStamp.ts.");
      return null;
    }
  };
}

/**
 * The built-in plugin's manifest and folder (demoPluginInfo.ts). scripts/build-web-demo.mjs unpacks the plugin and names
 * the folder; Vite run by hand builds a demo without one. A manifest the app would refuse stops the build here.
 */
const DEMO_PLUGIN = process.env.CHEMDRAFT_WEB_DEMO_PLUGIN
  ? readWebDemoPlugin(process.env.CHEMDRAFT_WEB_DEMO_PLUGIN, fromHere("../../scripts/web-demo/nmr-predictor.pin.json"))
  : null;

const config = mergeConfig(normalConfig as UserConfig, {
  base: "/demo/",
  plugins: [webDemoFlag(), webDemoBuildStamp()],
  worker: { plugins: () => [webDemoFlag(), webDemoBuildStamp()] },
  build: { outDir: "dist/web-demo" },
  define: {
    __BUILD_STAMP__: JSON.stringify(DEMO_STAMP),
    __WORKTREE_LABEL__: JSON.stringify(""),
    __WEB_DEMO_PLUGIN__: JSON.stringify(DEMO_PLUGIN),
    // Shown after the version. Pass an empty CHEMDRAFT_WEB_DEMO_LABEL once that version is released.
    __WEB_DEMO_LABEL__: JSON.stringify(process.env.CHEMDRAFT_WEB_DEMO_LABEL ?? "preview"),
    // Shown in About only. Cut from the full hash: git's short one grows past 8 characters when it has to.
    __WEB_DEMO_BUILD__: JSON.stringify(git("rev-parse HEAD").slice(0, 8))
  }
} satisfies UserConfig) as UserConfig;

// Set, not merged: this build has exactly one page, whatever inputs the normal config names.
config.build = { ...config.build, rollupOptions: { ...config.build?.rollupOptions, input: fromHere("./demo.html") } };

export default defineConfig(config);

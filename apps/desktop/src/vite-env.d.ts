/// <reference types="vite/client" />

// Injected at build time by vite/vitest `define` (see vite.config.ts buildStamp()).
declare const __BUILD_STAMP__: string;
// The app's plain version ("1.2.6"), from src-tauri/tauri.conf.json (vite.config.ts appVersion()). Absent
// in tests and the web demo: read it only through appVersion.ts, which has the fallback.
declare const __APP_VERSION__: string;
// Worktree/branch label (e.g. "chemdraw-toolbars [refactor/toolbars]") — set as the window/tab title
// so builds from different worktrees are distinguishable. Empty outside a git checkout.
declare const __WORKTREE_LABEL__: string;
// The word after the version in the public browser demo ("preview", or empty). Only vite.demo.config.ts
// defines it, so read it as webDemo/text.ts does, with a `typeof` check.
declare const __WEB_DEMO_LABEL__: string;
// The first 8 characters of the demo build's commit, empty without git. Defined and read like the label above.
declare const __WEB_DEMO_BUILD__: string;

declare module "node:fs" {
  export function readFileSync(path: URL | string, encoding: string): string;
}

declare module "node:child_process" {
  export function execSync(command: string, options?: { encoding?: string }): string;
}

declare module "raphael" {
  const Raphael: unknown;
  export default Raphael;
}

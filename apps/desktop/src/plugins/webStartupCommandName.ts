/**
 * Build-time startup command for the browser build, selected by `CHEMDRAFT_WEB_STARTUP_COMMAND`
 * (vite.config.ts `define`). The game build (`dev:web:game` / `build:web:game`) sets it so the page opens
 * with a preloaded plugin's board already showing. Kept free of app imports so vite.config.ts can read
 * and refuse it before anything builds; `webStartupCommand.ts` decides at runtime whether it may run.
 */

export const WEB_STARTUP_COMMAND_ENV = "CHEMDRAFT_WEB_STARTUP_COMMAND";

/** `undefined` for an unset or blank value (no startup command: today's behaviour); otherwise trimmed. */
export function parseWebStartupCommand(value: string | undefined): string | undefined {
  const id = value?.trim();
  return id ? id : undefined;
}

/**
 * The startup command for this Vite run. Browser build only: inside a Tauri build (`tauri dev` /
 * `tauri build` set `TAURI_ENV_*` for their before-commands) any non-empty value is refused, so an
 * inherited variable can never make the desktop app run a command on launch. `scripts/desktop-tauri.mjs`
 * refuses it earlier, before anything builds; this catches `tauri` invoked any other way.
 */
export function webStartupCommandForBuild(value: string | undefined, tauriBuild: boolean): string | undefined {
  if (tauriBuild && value !== undefined && value.trim() !== "") {
    throw new Error(
      `${WEB_STARTUP_COMMAND_ENV}="${value}" is set inside a Tauri build. A startup command is for the browser build only ` +
        "(pnpm --filter @chemdraft/desktop build:web:game). Unset it to build or run the desktop app."
    );
  }
  return parseWebStartupCommand(value);
}

export const WEB_STARTUP_ALLOW_PERMISSIONS_ENV = "CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS";

/**
 * The dangerous permissions a build may let its startup command run with
 * (`CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS`). Only `model.load`: the game build's plugin declares it but
 * loads a model only when the student clicks its download button, so opening its board at startup does
 * nothing dangerous. Every other dangerous permission keeps a startup plugin refused (AGENTS.md §3.2).
 */
export const WEB_STARTUP_ALLOWABLE_PERMISSIONS = ["model.load"] as const;
export type WebStartupAllowablePermission = (typeof WEB_STARTUP_ALLOWABLE_PERMISSIONS)[number];

/**
 * Parses the comma-separated `CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS`. Unset or blank is none (today's
 * behaviour: any dangerous permission refuses the startup command). Any name outside
 * `WEB_STARTUP_ALLOWABLE_PERMISSIONS`, an empty entry included, throws, so a typo or a broader opt-in fails
 * the build instead of shipping.
 */
export function parseWebStartupAllowPermissions(value: string | undefined): WebStartupAllowablePermission[] {
  if (value === undefined || value.trim() === "") return [];
  const allowable = new Set<string>(WEB_STARTUP_ALLOWABLE_PERMISSIONS);
  const names = value.split(",").map(name => name.trim());
  const rejected = names.filter(name => !allowable.has(name));
  if (rejected.length > 0) {
    throw new Error(
      `${WEB_STARTUP_ALLOW_PERMISSIONS_ENV}="${value}" lists ${rejected.map(name => (name ? `"${name}"` : "an empty entry")).join(", ")}; ` +
        `a startup command may only be allowed to run with ${WEB_STARTUP_ALLOWABLE_PERMISSIONS.join(", ")}.`
    );
  }
  return [...new Set(names)] as WebStartupAllowablePermission[];
}

/**
 * The startup command's allowed dangerous permissions for this Vite run. Browser build only, like the
 * startup command itself: inside a Tauri build any non-empty value is refused.
 */
export function webStartupAllowPermissionsForBuild(value: string | undefined, tauriBuild: boolean): WebStartupAllowablePermission[] {
  if (tauriBuild && value !== undefined && value.trim() !== "") {
    throw new Error(
      `${WEB_STARTUP_ALLOW_PERMISSIONS_ENV}="${value}" is set inside a Tauri build. It is for the browser build only ` +
        "(pnpm --filter @chemdraft/desktop build:web:game). Unset it to build or run the desktop app."
    );
  }
  return parseWebStartupAllowPermissions(value);
}

/**
 * The version of the running app, as a plain string ("1.2.6": not the build stamp), for what must name the
 * ChemDraft that wrote it: the session file (`documentSession.ts`, `savedByVersion`).
 *
 * It is a build-time constant, never an asynchronous lookup that could fail or come late: Vite defines
 * `__APP_VERSION__` from `src-tauri/tauri.conf.json` "version" (vite.config.ts), the file the installers
 * take their version from. Where the define is missing (unit tests, the web demo) the fallback applies, so
 * the answer is never empty. Tests set the running version with `vi.stubGlobal("__APP_VERSION__", "1.2.6")`;
 * it is read at each call.
 */
export const APP_VERSION_FALLBACK = "0.0.0-unversioned";

export function runningAppVersion(): string {
  const defined = typeof __APP_VERSION__ === "string" ? __APP_VERSION__.trim() : "";
  return defined || APP_VERSION_FALLBACK;
}

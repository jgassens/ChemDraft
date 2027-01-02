/**
 * True only in a nightly build: the nightly workflow sets `CHEMDRAFT_NIGHTLY=1` in every one of its builds, next to
 * the nightly identity, and `vite.config.ts` hands that on as `import.meta.env.CHEMDRAFT_NIGHTLY`. No address, stored
 * setting or version text can make a build a nightly; this is the only place that reads it, and every other build
 * folds it to `false`.
 *
 * This does not ask `useNightlyBuild` in `nightlyBuild.ts`: that one learns from the running app, and only after the
 * window is open, while the switch for editing in 3D is read once, when the window opens.
 */
export function isNightlyBuild(): boolean {
  return import.meta.env.CHEMDRAFT_NIGHTLY === "1";
}

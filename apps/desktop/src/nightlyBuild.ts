/**
 * True only in a nightly build: the nightly workflow sets `CHEMDRAFT_NIGHTLY=1` when it builds, and `vite.config.ts`
 * hands that on as `import.meta.env.CHEMDRAFT_NIGHTLY`. No address, stored setting or version text can make a build
 * a nightly; this is the only place that reads it, and every other build folds it to `false`.
 */
export function isNightlyBuild(): boolean {
  return import.meta.env.CHEMDRAFT_NIGHTLY === "1";
}

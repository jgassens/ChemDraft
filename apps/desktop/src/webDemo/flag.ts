/**
 * True only in the public browser demo at https://chemdraft.ai/demo/.
 *
 * `vite.demo.config.ts` swaps this file for `flag.demo.ts`. Nothing else sets it: no environment
 * variable, address or stored setting is read, so a desktop build can never become the demo.
 *
 * In the normal build the bundler folds this `false` and drops every demo branch, so that bundle is
 * byte for byte what it would be without the demo. Two rules keep it so in shared files:
 * write `WEB_DEMO ? demo : <the original expression>` or `if (WEB_DEMO) ...` around the smallest
 * expression, and import from this folder only modules that import nothing from the app (an import
 * of an app module here could change the order in which the bundler emits the others).
 */
export const WEB_DEMO: boolean = false;

/**
 * The plugin that is built into the browser demo, as `vite.demo.config.ts` puts it in the bundle: its manifest and
 * where its files are. Only this small part comes with the page; the plugin's own files stay on the site until the
 * first command needs them. Imports nothing from the app (see `flag.ts`).
 */
export interface WebDemoPluginNotice {
  /** The file, inside the plugin's folder. */
  readonly file: string;
  readonly title: string;
  readonly covers: string;
}

export interface WebDemoPlugin {
  readonly name: string;
  readonly version: string;
  /** Its folder under the demo's own address: "plugins/<id>/<version>/". */
  readonly folder: string;
  /** The package's manifest.json, which the build has checked against the app's schema and API version. */
  readonly manifest: unknown;
  /** Its license files, in the order a visitor sees them. */
  readonly notices: readonly WebDemoPluginNotice[];
}

declare const __WEB_DEMO_PLUGIN__: WebDemoPlugin | null | undefined;

/** The built-in plugin, or undefined in a build without one (the normal build, or Vite run by hand). */
export function webDemoPlugin(): WebDemoPlugin | undefined {
  return typeof __WEB_DEMO_PLUGIN__ === "undefined" ? undefined : __WEB_DEMO_PLUGIN__ ?? undefined;
}

/** The full address of the plugin's folder, on this site. */
export function webDemoPluginUrl(plugin: WebDemoPlugin): URL {
  return new URL(`${import.meta.env.BASE_URL}${plugin.folder}`, window.location.href);
}

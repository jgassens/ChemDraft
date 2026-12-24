/**
 * Runs the built-in plugin in the browser demo. It goes through the app's own path for a packaged plugin: the loader
 * and the runtime are handed in by `usePluginRuntime`, so this module imports nothing from the app but types
 * (see `flag.ts`).
 */
import type { PluginCommandHandler } from "@chemdraft/plugin-api";
import type { RegisterPluginOptions } from "@chemdraft/plugin-host";
import { useEffect, useRef } from "react";
import type { DesktopPluginRuntime } from "../plugins/createPluginRuntime";
import type { PackagedPluginDescriptor, PackagedPluginLocation } from "../plugins/loadPackagedPlugin";
import { webDemoPlugin, webDemoPluginUrl, type WebDemoPlugin } from "./demoPluginInfo";

/** Sent on `window` when the plugin starts or stops loading its files. `detail` is true while it loads. */
export const WEB_DEMO_PLUGIN_LOADING_EVENT = "chemdraft-web-demo-plugin-loading";

type Runtime = Pick<DesktopPluginRuntime, "registerPlugin" | "unregisterPlugin"> & {
  readonly host: Pick<DesktopPluginRuntime["host"], "getPlugin">;
  readonly panels: Pick<DesktopPluginRuntime["panels"], "reportDiagnostic">;
};
type Descriptor = Pick<PackagedPluginDescriptor, "manifest" | "options" | "deactivate" | "entryUrl">;

export interface WebDemoPluginHost {
  readonly runtime: Runtime;
  /** `loadPackagedPlugin`. It creates no worker until a command runs. */
  load(location: PackagedPluginLocation): Descriptor;
  /** Writes the status line. */
  say(message: string): void;
}

/** What the plugin and the worker bridge call these failures (NmrErrorCodes in the plugin, PluginWorkerErrorCodes in the app). */
const WORKER_CRASHED = "PLUGIN_WORKER_CRASHED";
const PREDICTION_FAILED = "NMR_PROVIDER_FAILURE";

const COULD_NOT_LOAD = "The NMR predictor could not load. Check your connection, then try again.";
const STOPPED = "The NMR predictor stopped working. Try again.";
const IF_STILL_LOADING = "If the NMR predictor was still loading, check your connection, then try again.";

const failureOf = (result: unknown): { code?: string; message?: string } | undefined =>
  typeof result === "object" && result !== null && (result as { ok?: unknown }).ok === false
    ? (result as { error?: { code?: string; message?: string } }).error ?? {} : undefined;

/**
 * Wraps the plugin's commands. Until a command has worked once, the page says that the plugin is loading while it
 * runs, whatever the outcome: each command may bring its own model file.
 */
function withLoading(options: RegisterPluginOptions, entry: URL): void {
  const worked = new Set<string>();
  let loading = 0;
  const tell = (change: 1 | -1) => {
    loading += change;
    window.dispatchEvent(new CustomEvent(WEB_DEMO_PLUGIN_LOADING_EVENT, { detail: loading > 0 }));
  };

  // The entry file is fetched before the worker that runs it is made. The worker then finds it in the browser's
  // cache, so a slow connection does not use up the 10 seconds the app gives a worker to answer.
  let entryFetched: Promise<void> | undefined;
  const fetchEntry = () => entryFetched ??= (async () => {
    const response = await fetch(entry);
    if (!response.ok) throw new Error(`${entry.pathname} answered ${response.status}`);
    await response.arrayBuffer();
  })().catch((error: unknown) => {
    entryFetched = undefined;
    console.error("The NMR predictor's first file did not load.", error);
    throw new Error(COULD_NOT_LOAD);
  });

  const wrap = (id: string, run: PluginCommandHandler): PluginCommandHandler => async (...args) => {
    const first = !worked.has(id);
    if (first) tell(1);
    try {
      await fetchEntry();
      const result = await run(...args);
      const failure = failureOf(result);
      if (!failure) worked.add(id);
      // The plugin starts a second worker of its own. When that file does not arrive, the plugin can say only that it crashed.
      else if (first && failure.code === PREDICTION_FAILED) {
        return { ok: false, error: { ...failure, message: `${failure.message ?? "The prediction failed."} ${IF_STILL_LOADING}` } };
      }
      return result;
    } catch (error) {
      if ((error as { code?: unknown } | undefined)?.code !== WORKER_CRASHED) throw error;
      console.error("The NMR predictor's worker failed.", error);
      throw new Error(first ? COULD_NOT_LOAD : STOPPED);
    } finally {
      if (first) tell(-1);
    }
  };
  options.commandHandlers = Object.fromEntries(
    Object.entries(options.commandHandlers ?? {}).map(([id, run]) => [id, wrap(id, run)]));
}

/**
 * Registers the plugin and returns what takes it out again. Both happen at once, so the two mounts of React's
 * StrictMode are register, take out, register: never two registrations, and no worker is left behind.
 * A plugin that cannot be registered leaves the app as it is without one, and the status line says so.
 */
export function startWebDemoPlugin(plugin: WebDemoPlugin | undefined, { runtime, load, say }: WebDemoPluginHost): () => void {
  if (!plugin) return () => undefined;
  let descriptor: Descriptor | undefined;
  try {
    descriptor = load({ baseUrl: webDemoPluginUrl(plugin), manifest: plugin.manifest });
    withLoading(descriptor.options, descriptor.entryUrl);
    runtime.registerPlugin(descriptor.manifest, descriptor.options);
  } catch (error) {
    descriptor?.deactivate?.();
    const reason = error instanceof Error ? error.message : String(error);
    runtime.panels.reportDiagnostic("web-demo-plugin-failed", `${plugin.name} ${plugin.version} could not start: ${reason}`);
    console.error("The NMR predictor did not start.", error);
    say("The NMR predictor could not start, so NMR prediction is not in the Analyze menu. Everything else works.");
    return () => undefined;
  }
  const { manifest, deactivate } = descriptor;
  return () => {
    if (runtime.host.getPlugin(manifest.id)) runtime.unregisterPlugin(manifest.id);
    // Ends the worker, if a command started one.
    deactivate?.();
  };
}

/** The demo's only hook in the plugin runtime. */
export function useWebDemoPlugin(host: WebDemoPluginHost): void {
  const hostRef = useRef(host);
  hostRef.current = host;
  const { runtime } = host;
  useEffect(() => startWebDemoPlugin(webDemoPlugin(), {
    runtime, load: location => hostRef.current.load(location), say: message => hostRef.current.say(message)
  }), [runtime]);
}

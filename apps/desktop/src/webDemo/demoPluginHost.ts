/**
 * Runs the built-in plugin in the browser demo. It goes through the app's own path for a packaged plugin: the loader
 * and the runtime are handed in by `usePluginRuntime`, so this module imports nothing from the app but types
 * (see `flag.ts`).
 */
import type { PluginCommandContext, PluginCommandHandler } from "@chemdraft/plugin-api";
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
type Descriptor = Pick<PackagedPluginDescriptor, "manifest" | "options" | "activate" | "deactivate" | "entryUrl">;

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
/** A warning in a result that worked otherwise: the model file did not arrive, and the shifts are labeled fallback values. */
const MODEL_UNAVAILABLE = "NMR_GNN_MODEL_UNAVAILABLE";

const COULD_NOT_LOAD = "The NMR predictor could not load. Check your connection, then try again.";
const STOPPED = "The NMR predictor stopped working. Try again.";
const IF_STILL_LOADING = "If the NMR predictor was still loading, check your connection, then try again.";
/** The plugin's own answer to a prediction that is canceled, given here because the plugin's worker has ended or never got it. */
const CANCELED = { ok: false, error: { code: "NMR_PREDICTION_CANCELLED", message: "Prediction was cancelled." } } as const;

/** The longest wait for the plugin's first file, from the request to the last byte. */
export const WEB_DEMO_PLUGIN_ENTRY_TIMEOUT_MS = 60_000;

const failureOf = (result: unknown): { code?: string; message?: string } | undefined =>
  typeof result === "object" && result !== null && (result as { ok?: unknown }).ok === false
    ? (result as { error?: { code?: string; message?: string } }).error ?? {} : undefined;

const lacksItsModel = (result: unknown): boolean => {
  const warnings = (result as { data?: { warnings?: unknown } } | undefined)?.data?.warnings;
  return Array.isArray(warnings) && warnings.some(warning => (warning as { code?: unknown } | undefined)?.code === MODEL_UNAVAILABLE);
};

/** Fetches a file to its last byte, or fails when it is canceled or after WEB_DEMO_PLUGIN_ENTRY_TIMEOUT_MS. */
async function fetchWhole(file: URL, canceled: AbortSignal): Promise<void> {
  const stop = new AbortController();
  let giveUp!: () => void;
  const gaveUp = new Promise<never>((_resolve, reject) => {
    giveUp = () => {
      reject(new Error(`${file.pathname} did not arrive in ${WEB_DEMO_PLUGIN_ENTRY_TIMEOUT_MS / 1000} seconds`));
      stop.abort();
    };
  });
  const timer = setTimeout(giveUp, WEB_DEMO_PLUGIN_ENTRY_TIMEOUT_MS);
  canceled.addEventListener("abort", giveUp);
  const arrives = async () => {
    const response = await fetch(file, { signal: stop.signal });
    if (!response.ok) throw new Error(`${file.pathname} answered ${response.status}`);
    await response.arrayBuffer();
  };
  try {
    await Promise.race([arrives(), gaveUp]);
  } finally {
    clearTimeout(timer);
    canceled.removeEventListener("abort", giveUp);
  }
}

/**
 * Wraps the plugin's commands and its panel's close. Returns what cancels the commands that still wait.
 *
 * Until a command has worked once in the plugin's present worker, the page says that the plugin is loading while it
 * runs, whatever the outcome: each command may bring its own model file.
 *
 * The commands share one panel, and the plugin cancels a running one when the next begins, even one it then refuses.
 * So they run one after another. Closing the panel cancels the running one and all that wait, and ends the worker of the
 * running one: the worker would keep waiting for a download that hangs, and so would every later try in it.
 */
function wrapCommands(descriptor: Descriptor): () => void {
  const { options, entryUrl } = descriptor;
  // The plugin's own handlers. They belong to one worker bridge, so a new worker brings new ones.
  let plugin: Pick<RegisterPluginOptions, "commandHandlers" | "onPanelClosed"> = {
    commandHandlers: options.commandHandlers, onPanelClosed: options.onPanelClosed
  };
  const worked = new Set<string>();
  let running = false;
  let loading = 0;
  const tell = (change: 1 | -1) => {
    loading += change;
    window.dispatchEvent(new CustomEvent(WEB_DEMO_PLUGIN_LOADING_EVENT, { detail: loading > 0 }));
  };

  // The entry file is fetched before the worker that runs it is made. The browser keeps it but asks about it again, so
  // the worker needs one short round trip, not the whole download, within the 10 seconds the app gives it to answer.
  let entryFetched: Promise<void> | undefined;
  const fetchEntry = (canceled: AbortSignal) => entryFetched ??= fetchWhole(entryUrl, canceled).catch((error: unknown) => {
    entryFetched = undefined;
    if (!canceled.aborted) console.error("The NMR predictor's first file did not load.", error);
    throw new Error(COULD_NOT_LOAD);
  });

  /** The next command starts a new worker, which loads everything again. */
  const workerLost = () => {
    worked.clear();
    entryFetched = undefined;
  };
  /** Whatever runs in the worker fails at once, and nothing the worker still sends reaches the app. */
  const endWorker = () => {
    workerLost();
    descriptor.deactivate?.();
    descriptor.activate?.();
    plugin = descriptor.options;
  };

  const run = async (id: string, context: PluginCommandContext, canceled: AbortSignal): Promise<unknown> => {
    if (canceled.aborted) return CANCELED;
    const first = !worked.has(id);
    running = true;
    if (first) tell(1);
    try {
      await fetchEntry(canceled);
      if (canceled.aborted) return CANCELED;
      const result = await plugin.commandHandlers?.[id]?.(context);
      if (canceled.aborted) return CANCELED;
      const failure = failureOf(result);
      if (failure?.code === PREDICTION_FAILED) {
        // The plugin runs predictions in a worker of its own. When that worker's file does not arrive, the plugin can say
        // only that the worker crashed. It ends that worker then, and the next prediction starts a new one, which loads
        // its files again. So only what this module remembers has to be forgotten.
        worked.clear();
        if (first) return { ok: false, error: { ...failure, message: `${failure.message ?? "The prediction failed."} ${IF_STILL_LOADING}` } };
      } else if (lacksItsModel(result)) {
        // The worker never asks again for a model file that failed, so the next command gets a new worker. The panel
        // keeps the fallback values, which say what they are.
        endWorker();
      } else if (!failure) worked.add(id);
      return result;
    } catch (error) {
      if (canceled.aborted) return CANCELED;
      if ((error as { code?: unknown } | undefined)?.code !== WORKER_CRASHED) throw error;
      workerLost();
      console.error("The NMR predictor's worker failed.", error);
      throw new Error(first ? COULD_NOT_LOAD : STOPPED);
    } finally {
      running = false;
      if (first) tell(-1);
    }
  };

  let last: Promise<unknown> = Promise.resolve();
  let cancel = new AbortController();
  const cancelAll = () => {
    cancel.abort();
    cancel = new AbortController();
  };
  const inTurn = (id: string): PluginCommandHandler => context => {
    // Read now: by the time the command's turn comes, the visitor may have selected something else.
    const selection = context.selection;
    if (selection) {
      const asked = selection.getSelection();
      // The plugin gets a failure when it reads the selection. A command that never runs reads nothing.
      asked.catch(() => undefined);
      selection.getSelection = () => asked;
    }
    const { signal } = cancel;
    const result = last.then(() => run(id, context, signal));
    last = result.catch(() => undefined);
    return result;
  };
  options.commandHandlers = Object.fromEntries(Object.keys(options.commandHandlers ?? {}).map(id => [id, inTurn(id)]));
  options.onPanelClosed = panelId => {
    cancelAll();
    if (running) endWorker();
    else plugin.onPanelClosed?.(panelId);
  };
  return cancelAll;
}

/**
 * Registers the plugin and returns what takes it out again. Both happen at once, so the two mounts of React's
 * StrictMode are register, take out, register: never two registrations, and no worker is left behind.
 * A plugin that cannot be registered leaves the app as it is without one, and the status line says so.
 */
export function startWebDemoPlugin(plugin: WebDemoPlugin | undefined, { runtime, load, say }: WebDemoPluginHost): () => void {
  if (!plugin) return () => undefined;
  let descriptor: Descriptor | undefined;
  let cancelAll: () => void;
  try {
    descriptor = load({ baseUrl: webDemoPluginUrl(plugin), manifest: plugin.manifest });
    cancelAll = wrapCommands(descriptor);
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
    cancelAll();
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

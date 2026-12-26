import {
  PluginAppHandoffPermissions, PluginAppHandoffSchemas,
  type PluginAppsAPI, type PluginManifest, type PluginSetupContext, type PluginStorage
} from "@chemdraft/plugin-api";
import { untilAborted } from "./abort";

export type PluginSetupReceipt = "complete" | "declined";

export interface PluginSetupStore {
  get(id: string, version: string): PluginSetupReceipt | undefined;
  complete(id: string, version: string, signal: AbortSignal, storage?: PluginStorage): void | Promise<void>;
  decline(id: string, version: string): void;
  forget(id: string): void;
}

export type PluginSetupResult = "complete" | "cancelled" | "unchanged" | "unsupported";
type SetupPlugin = Pick<PluginManifest, "id" | "version">;
type ChooseRequest = Parameters<PluginAppsAPI["chooseApp"]>[0];
const SETUP_TIMEOUT_MS = 5 * 60_000;
/** How long a rerun waits for the previous invocation's chooser release and storage writes. */
export const PLUGIN_SETUP_TEARDOWN_TIMEOUT_MS = 10_000;

/**
 * A rerun refused because an earlier invocation has not yet released its native chooser or drained its
 * storage writes. Starting anyway could let an old write land over the rerun's settings, so the caller
 * should retry once the earlier invocation has finished.
 */
export class PluginSetupTeardownPendingError extends Error {
  readonly retryable = true;
  constructor() {
    super("The previous plugin setup is still closing the app chooser or saving settings. Run setup again in a moment.");
    this.name = "PluginSetupTeardownPendingError";
  }
}

/** Waits for earlier invocations to finish, up to the bound; past it, refuses rather than overlapping them. */
function awaitTeardown(teardown: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(bound);
      signal.removeEventListener("abort", stopWaiting);
      if (error) reject(error);
      else resolve();
    };
    // On cancellation the caller's next abort check reports it; there is no rerun left to refuse.
    const stopWaiting = () => finish();
    const bound = setTimeout(() => finish(new PluginSetupTeardownPendingError()), PLUGIN_SETUP_TEARDOWN_TIMEOUT_MS);
    signal.addEventListener("abort", stopWaiting, { once: true });
    void teardown.then(() => finish());
  });
}
export type PluginSetupHandler = (context: PluginSetupContext, signal?: AbortSignal) => void | Promise<void>;
export type PluginSetupAppChooser = (
  plugin: SetupPlugin,
  request: ChooseRequest,
  signal: AbortSignal
) => Promise<unknown>;
export type PluginSetupAppChooserFactory = (plugin: SetupPlugin, signal: AbortSignal) => Promise<{
  chooseApp(request: ChooseRequest): Promise<unknown>;
  close?(): Promise<void>;
}>;

function memoryStore(): PluginSetupStore {
  const receipts = new Map<string, Map<string, PluginSetupReceipt>>();
  const get = (id: string, version: string) => receipts.get(id)?.get(version);
  const write = (id: string, version: string, receipt: PluginSetupReceipt) => {
    const versions = receipts.get(id) ?? new Map<string, PluginSetupReceipt>();
    versions.set(version, receipt);
    receipts.set(id, versions);
  };
  return {
    get,
    complete: (id, version) => write(id, version, "complete"),
    decline(id, version) {
      if (get(id, version) !== "complete") write(id, version, "declined");
    },
    forget: id => { receipts.delete(id); }
  };
}

/** Keeps the setup invocation exclusive even while a plugin command is still starting or unwinding. */
export class PluginSetupLifecycle {
  private readonly running = new Map<string, {
    stop: AbortController;
    signal: AbortSignal;
    result: Promise<PluginSetupResult>;
  }>();
  private readonly uses = new Map<string, Set<Promise<void>>>();
  // Settles once every invocation so far has released its native chooser and drained its storage
  // writes, which can be after its result has already reported cancellation. Each invocation chains
  // onto the previous entry, so one that never started its hook still waits for the older ones.
  // Not bounded: a rerun waits only up to PLUGIN_SETUP_TEARDOWN_TIMEOUT_MS and is then refused.
  private readonly teardowns = new Map<string, Promise<void>>();
  // The invocation whose hook started last. An older invocation's late effects are dropped.
  private readonly generations = new Map<string, number>();
  private generation = 0;

  constructor(private readonly store = memoryStore(), private readonly onChange?: () => void) {}

  beginUse(id: string): () => void {
    if (this.running.has(id)) throw new Error("Wait for plugin setup to finish before using this plugin.");
    const inUse = this.uses.get(id) ?? new Set();
    this.uses.set(id, inUse);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    inUse.add(pending);
    return () => {
      inUse.delete(pending);
      if (inUse.size === 0) this.uses.delete(id);
      finish();
    };
  }

  cancel(id: string): void {
    this.running.get(id)?.stop.abort();
  }

  isRunning(id: string): boolean {
    return this.running.has(id);
  }

  toolRefusal({ id, version, name, setup }: PluginManifest): string | undefined {
    if (this.isRunning(id)) return `${name} is still being set up. Finish setup in Plugins and try again.`;
    if (setup && this.store.get(id, version) !== "complete") {
      return `${name} needs setup. Finish setup in Plugins and try again.`;
    }
    return undefined;
  }

  forget(id: string): void {
    this.store.forget(id);
  }

  async run(
    manifest: PluginManifest,
    hook: PluginSetupHandler,
    getStorage: () => PluginStorage,
    openChooser: PluginSetupAppChooserFactory,
    { force = false, signal }: { force?: boolean; signal?: AbortSignal } = {}
  ): Promise<PluginSetupResult> {
    const { id, version, permissions } = manifest;
    const previous = this.running.get(id);
    if (previous) {
      if (!previous.signal.aborted) return previous.result;
      await previous.result.catch(() => {});
      return this.run(manifest, hook, getStorage, openChooser, { force, signal });
    }
    if (signal?.aborted) return "cancelled";
    if (!force && this.store.get(id, version)) return "unchanged";
    if (force && this.uses.has(id)) throw new Error("Finish using this plugin before running setup.");

    const stop = new AbortController();
    const lifetime = stop.signal;
    const abortSetup = () => stop.abort(signal?.reason);
    const timeoutError = new Error("Plugin setup timed out. In Plugins, run setup again.");
    const deadline = setTimeout(() => stop.abort(timeoutError), SETUP_TIMEOUT_MS);
    const previousTeardown = this.teardowns.get(id);
    let settled: Promise<unknown> = Promise.resolve();
    const result = Promise.resolve().then(() => untilAborted(lifetime, () => (settled = (async (): Promise<PluginSetupResult> => {
      // Cancellation stays prompt, but the next hook starts only after the previous ones are torn down.
      if (previousTeardown) await awaitTeardown(previousTeardown, lifetime);
      lifetime.throwIfAborted();
      const inUse = this.uses.get(id);
      if (inUse) {
        await Promise.all(inUse);
      }
      lifetime.throwIfAborted();
      const generation = ++this.generation;
      this.generations.set(id, generation);
      const current = () => this.generations.get(id) === generation;
      let active = true;
      let cancelled = false;
      let choosing = false;
      const chooserStop = new AbortController();
      const chooserSignal = chooserStop.signal;
      let chooser: ReturnType<PluginSetupAppChooserFactory> | undefined;
      let closing: Promise<void> | undefined;
      const stopChoosing = () => {
        chooserStop.abort();
        if (chooser) {
          // Chooser cleanup must not change the result of the hook.
          closing ??= chooser.then(session => session.close?.()).catch(() => {});
        }
      };
      const pending = new Set<Promise<unknown>>();
      const use = <T>(action: () => Promise<T>): Promise<T> => {
        if (!active || lifetime.aborted || !current()) return Promise.reject(new Error("Plugin setup has ended."));
        const call = Promise.resolve().then(() => {
          lifetime.throwIfAborted();
          if (!current()) throw new Error("Plugin setup has ended.");
          return action();
        });
        pending.add(call);
        const remove = () => { pending.delete(call); };
        void call.then(remove, remove);
        return call;
      };
      const context: PluginSetupContext = {};
      const storage = permissions.includes("plugin.storage") ? getStorage() : undefined;
      if (storage) {
        context.storage = {
          get: key => use(() => storage.get(key)),
          set: (key, value) => use(() => storage.set(key, value)),
          delete: key => use(() => storage.delete(key)),
          listKeys: () => use(() => storage.listKeys()),
          loadState: () => use(async () => storage.loadState ? storage.loadState() : "ok")
        };
      }
      if (PluginAppHandoffPermissions.every(permission => permissions.includes(permission))) {
        context.apps = { chooseApp: async request => {
          chooserSignal.throwIfAborted();
          if (cancelled) return { status: "cancelled" };
          if (choosing) throw new Error("Plugin setup already has an open app chooser.");
          const parsed = PluginAppHandoffSchemas.chooseApp.request.safeParse(request);
          if (!parsed.success) throw new Error("Invalid apps.chooseApp request.");
          choosing = true;
          try {
            const session = await (chooser ??= openChooser({ id, version }, chooserSignal));
            chooserSignal.throwIfAborted();
            const reply = await session.chooseApp(parsed.data);
            chooserSignal.throwIfAborted();
            if (!current()) throw new Error("Plugin setup has ended.");
            const result = PluginAppHandoffSchemas.chooseApp.result.safeParse(reply);
            if (!result.success) throw new Error("The desktop returned an invalid apps.chooseApp result.");
            cancelled = result.data.status === "cancelled";
            return result.data;
          } finally {
            choosing = false;
          }
        } };
      }
      lifetime.addEventListener("abort", stopChoosing, { once: true });
      try {
        lifetime.throwIfAborted();
        await untilAborted(lifetime, () => hook(context, lifetime));
      } catch (error) {
        if (!lifetime.aborted) throw error;
      } finally {
        active = false;
        // A hook may return with the picker still open. Revoke the chooser and drain storage writes.
        const abandoned = choosing;
        lifetime.removeEventListener("abort", stopChoosing);
        stopChoosing();
        await closing;
        await Promise.allSettled(pending);
        if (!lifetime.aborted && cancelled && current()) this.store.decline(id, version);
        if (abandoned) cancelled = true;
      }
      if (cancelled || lifetime.aborted || !current()) return "cancelled";
      await this.store.complete(id, version, lifetime, storage);
      return "complete";
    })()))).catch((error: unknown) => {
      if (lifetime.reason === timeoutError) throw timeoutError;
      if (lifetime.aborted) return "cancelled" as const;
      throw error;
    });
    const invocation = { stop, signal: lifetime, result };
    this.running.set(id, invocation);
    // `settled` is assigned once the invocation starts, so read it only after the result is known.
    const own = result.then(() => {}, () => {}).then(() => settled).then(() => {}, () => {});
    const teardown = previousTeardown ? Promise.all([previousTeardown, own]).then(() => {}) : own;
    this.teardowns.set(id, teardown);
    void teardown.then(() => {
      if (this.teardowns.get(id) === teardown) this.teardowns.delete(id);
    });
    signal?.addEventListener("abort", abortSetup, { once: true });
    if (signal?.aborted) abortSetup();
    try {
      this.onChange?.();
      return await result;
    } finally {
      clearTimeout(deadline);
      signal?.removeEventListener("abort", abortSetup);
      if (this.running.get(id) === invocation) {
        this.running.delete(id);
        this.onChange?.();
      }
    }
  }
}

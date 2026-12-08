import { invoke } from "@tauri-apps/api/core";
import type { PluginSetupAppChooserFactory, PluginSetupReceipt, PluginSetupStore } from "@chemdraft/plugin-host";
import { safeLocalStorage } from "../appUpdates";
import { flushPersistentPluginStorage } from "./pluginStorage";
import type { DesktopPluginRuntime } from "./createPluginRuntime";
import type { BundledPluginDescriptor } from "./registerBundledPlugins";

const setupKey = (id: string) => `chemdraft.plugins.setup.${id}`;

export const pluginSetupCommandId = (id: string): string => `plugins.setup.${id}`;

export function createTauriSetupAppChooser(): PluginSetupAppChooserFactory {
  const send = async (setup: Record<string, unknown>): Promise<unknown> => {
    try {
      return await invoke("app_handoff_call", { setup });
    } catch (error) {
      throw new Error(typeof error === "string" && error ? error : "ChemDraft could not reach the native app chooser for plugin setup.");
    }
  };
  const tokenFrom = (value: unknown): string => {
    if (typeof value !== "string" || !/^[0-9a-f]{32}$/.test(value)) {
      throw new Error("ChemDraft received an invalid plugin setup app chooser token.");
    }
    return value;
  };
  type Invocation = { pluginId: string; version: string; runId: string };
  const unclosed = new Map<string, Invocation>();
  const finish = async (invocation: Invocation) => {
    await send({ phase: "finish", invocation });
    if (unclosed.get(invocation.pluginId) === invocation) unclosed.delete(invocation.pluginId);
  };
  return async ({ id: pluginId, version }, signal) => {
    signal.throwIfAborted();
    const previous = unclosed.get(pluginId);
    if (previous) await finish(previous);
    signal.throwIfAborted();
    const runId = tokenFrom(await send({ phase: "begin", pluginId, version }));
    const invocation = { pluginId, version, runId };
    return {
      async chooseApp(request) {
        signal.throwIfAborted();
        const token = tokenFrom(await send({ phase: "issue", invocation }));
        signal.throwIfAborted();
        return send({ phase: "choose", invocation, token, request });
      },
      async close() {
        unclosed.set(pluginId, invocation);
        try {
          await finish(invocation);
        } catch {
          // Finish is idempotent. If the bridge is still unavailable after retrying, the next
          // chooser clears this invocation before asking Rust to start a new one.
          await finish(invocation);
        }
      }
    };
  };
}

export function createPluginSetupStore(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined = safeLocalStorage()
): PluginSetupStore {
  const session = new Map<string, Map<string, PluginSetupReceipt>>();
  const read = (id: string): Map<string, PluginSetupReceipt> => {
    if (!storage) return session.get(id) ?? new Map();
    const raw = storage.getItem(setupKey(id));
    if (raw === null) return new Map();
    try {
      const value: unknown = JSON.parse(raw);
      if (Array.isArray(value)) {
        // Older receipts stored only the completed versions.
        return new Map(value.filter(version => typeof version === "string").map(version => [version, "complete"]));
      }
      if (value && typeof value === "object") {
        return new Map(Object.entries(value).filter((entry): entry is [string, PluginSetupReceipt] =>
          entry[1] === "complete" || entry[1] === "declined"));
      }
    } catch { /* Ignore a corrupt receipt. */ }
    return new Map();
  };
  const write = (id: string, versions: Map<string, PluginSetupReceipt>) => {
    if (storage) storage.setItem(setupKey(id), JSON.stringify(Object.fromEntries(versions)));
    else session.set(id, versions);
  };
  return {
    get: (id, version) => read(id).get(version),
    async complete(id, version, signal, settings) {
      await flushPersistentPluginStorage(settings);
      signal.throwIfAborted();
      write(id, read(id).set(version, "complete"));
    },
    decline(id, version) {
      const versions = read(id);
      if (versions.get(version) !== "complete") write(id, versions.set(version, "declined"));
    },
    forget(id) {
      if (storage) storage.removeItem(setupKey(id));
      else session.delete(id);
    }
  };
}

export async function runInstalledPluginSetup(
  runtime: DesktopPluginRuntime, descriptor: BundledPluginDescriptor, signal?: AbortSignal
): Promise<void> {
  if (!descriptor.installedRecord || !descriptor.manifest.setup) return;
  try {
    await runtime.host.runPluginSetup(descriptor.manifest, descriptor.options, { signal });
  } catch (error) {
    if (signal?.aborted) return;
    const message = `Setup for "${descriptor.manifest.name}" did not complete: ${error instanceof Error ? error.message : String(error)}`;
    try {
      runtime.panels.reportDiagnostic("installed-plugin-setup-failed", message);
    } catch {
      console.error(message);
    }
  }
}

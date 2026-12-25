import type { PluginStorage } from "@chemdraft/plugin-api";
import { isDesktopRuntime } from "../window-manager";

const WRITE_DEBOUNCE_MS = 250;

interface StorageCache {
  flush: () => Promise<void>;
  prepareDelete: () => Promise<void>;
  finishDelete: () => void;
}

// The host retains storage objects across unregister/register. Reset those objects in place so
// reinstalling in this session cannot reuse their loaded values (including the web-only backend).
const cachesByPluginId = new Map<string, Set<StorageCache>>();
const cacheByStorage = new WeakMap<PluginStorage, StorageCache>();
const generationsByPluginId = new Map<string, number>();
const storageGeneration = (pluginId: string): number => generationsByPluginId.get(pluginId) ?? 0;

/** A setup receipt is persisted only after the settings it describes have reached disk. */
export async function flushPersistentPluginStorage(storage: PluginStorage | undefined): Promise<void> {
  if (storage) await cacheByStorage.get(storage)?.flush();
}

/** Host-only cleanup, called after teardown on explicit uninstall, never on update or id handover. */
export async function deletePersistentPluginStorage(pluginId: string): Promise<void> {
  const caches = [...(cachesByPluginId.get(pluginId) ?? [])];
  try {
    await Promise.all(caches.map((cache) => cache.prepareDelete()));
    if (isDesktopRuntime()) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("plugin_storage_delete", { pluginId });
    }
  } finally {
    // Also invalidate after a disk failure: a subsequent install must read what is actually on disk.
    generationsByPluginId.set(pluginId, storageGeneration(pluginId) + 1);
    caches.forEach((cache) => cache.finishDelete());
  }
}

/** Where a storage failure is reported. Defaults to the console; tests pass their own sink. */
export type PluginStorageDiagnostic = (message: string) => void;

/**
 * Disk-backed PluginStorage: one JSON file per plugin under
 * app_data_dir/plugins/<pluginId>/storage.json, loaded once into memory and written
 * through with a short debounce. In the browser build it degrades to in-memory behind the
 * same interface, so plugin code never branches on platform.
 *
 * Read and write failures are distinguished from ordinary absence and reported. A read that
 * *fails* is not an empty file: flattening the two let the first `set()` persist an empty map over
 * a storage.json that was perfectly fine. After a failed read this degrades to in-memory for the
 * rest of the session rather than overwriting a file it could not see.
 */
export function createPersistentPluginStorage(
  pluginId: string,
  onDiagnostic: PluginStorageDiagnostic = (message) => console.error(message)
): PluginStorage {
  const values = new Map<string, unknown>();
  let loaded: Promise<void> | undefined;
  let loadedGeneration = storageGeneration(pluginId);
  let writeTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingWrite = Promise.resolve();
  let lastWriteError: unknown;
  let deleting = false;
  // Set when the existing contents could not be read, so persisting would clobber them.
  let persistDisabled = false;
  // Set when a saved file exists but its contents never reached `values`.
  let loadFailed = false;

  const report = (message: string, error: unknown): void => {
    const detail = error instanceof Error ? error.message : String(error);
    onDiagnostic(`Plugin storage for "${pluginId}": ${message} (${detail})`);
  };

  /**
   * Load once, and NEVER reject.
   *
   * The result is memoised, so a rejected promise would be permanent: `if (!loaded)` is false
   * forever, there is no retry, and every later get/set/delete/listKeys would throw for the rest of
   * the session — with no diagnostic, because the failure never reached the handler below. Any
   * failure to see the existing contents therefore degrades this session to in-memory instead,
   * which is the documented contract.
   */
  const ensureLoaded = (): Promise<void> => {
    const generation = storageGeneration(pluginId);
    if (loadedGeneration !== generation) {
      // Also covers storage instances created after delete collected its cache snapshot.
      values.clear();
      loaded = undefined;
      persistDisabled = false;
      loadFailed = false;
      loadedGeneration = generation;
    }
    if (!loaded) {
      loaded = (async () => {
        if (!isDesktopRuntime()) {
          return;
        }
        try {
          // Inside the try on purpose: the dynamic import can fail too (a chunk that will not
          // load), and that is just as much "we cannot see the file" as a read error is.
          const { invoke } = await import("@tauri-apps/api/core");
          const contents = await invoke<string | null>("plugin_storage_read", { pluginId });
          if (generation !== storageGeneration(pluginId)) return;
          if (!contents) {
            // `null` is no file yet. An empty file exists, and holds nothing that parses.
            loadFailed = contents === "";
            return;
          }
          try {
            const parsed = JSON.parse(contents) as Record<string, unknown>;
            Object.entries(parsed).forEach(([key, value]) => values.set(key, value));
            // Valid JSON that is not an object is not a settings file either.
            loadFailed = typeof parsed !== "object" || Array.isArray(parsed);
          } catch (error) {
            loadFailed = true;
            // Corrupt file: start fresh rather than failing every plugin call, and keep writing
            // enabled because overwriting is the repair. Say so, though — the next save destroys
            // whatever was in there, and that should not happen quietly.
            report("could not be parsed and will be overwritten by the next save", error);
          }
        } catch (error) {
          if (generation !== storageGeneration(pluginId)) return;
          // Absent is `null` from the Rust side; anything else means the file may exist and hold
          // data we never saw, so a later write could destroy it. Keep this session in memory.
          persistDisabled = true;
          loadFailed = true;
          report("could not be read, so changes will not be saved this session", error);
        }
      })();
    }
    return loaded;
  };

  const write = (): void => {
    writeTimer = undefined;
    pendingWrite = pendingWrite.then(async () => {
      try {
        // Guard serialization and the dynamic import too. Ordinary storage writes run detached
        // from the caller, and setup waits for the result before recording completion.
        const { invoke } = await import("@tauri-apps/api/core");
        const contents = JSON.stringify(Object.fromEntries(values.entries()));
        await invoke("plugin_storage_write", { pluginId, contents });
        lastWriteError = undefined;
        // The file on disk is ours again. An unreadable file never gets here: nothing is written then.
        loadFailed = false;
      } catch (error) {
        lastWriteError = error;
        report("could not be saved", error);
      }
    });
  };

  const scheduleWrite = (): void => {
    if (!isDesktopRuntime() || persistDisabled || deleting) return;
    clearTimeout(writeTimer);
    writeTimer = setTimeout(write, WRITE_DEBOUNCE_MS);
  };

  const cache: StorageCache = {
    async flush() {
      if (writeTimer !== undefined) {
        clearTimeout(writeTimer);
        write();
      }
      await pendingWrite;
      if (persistDisabled || lastWriteError !== undefined) throw new Error("Plugin settings could not be saved.");
    },
    async prepareDelete() {
      deleting = true;
      if (writeTimer !== undefined) {
        clearTimeout(writeTimer);
        writeTimer = undefined;
      }
      // A write already invoking Rust must finish before deletion, or it could recreate the file.
      await loaded;
      await pendingWrite;
    },
    finishDelete() {
      values.clear();
      loaded = undefined;
      persistDisabled = false;
      loadFailed = false;
      lastWriteError = undefined;
      deleting = false;
    }
  };
  let caches = cachesByPluginId.get(pluginId);
  if (!caches) {
    caches = new Set();
    cachesByPluginId.set(pluginId, caches);
  }
  caches.add(cache);

  const storage: PluginStorage = {
    async get(key) {
      await ensureLoaded();
      return values.get(key) as never;
    },
    async set(key, value) {
      await ensureLoaded();
      values.set(key, value);
      scheduleWrite();
    },
    async delete(key) {
      await ensureLoaded();
      values.delete(key);
      scheduleWrite();
    },
    async listKeys() {
      await ensureLoaded();
      return [...values.keys()].sort();
    },
    async loadState() {
      await ensureLoaded();
      return loadFailed ? "failed" : "ok";
    }
  };
  cacheByStorage.set(storage, cache);
  return storage;
}

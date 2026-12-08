import { createMassRegistration, massFragmentManifest, massFragmentPluginId } from "@chemdraft/plugin-mass-fragment";
import {
  PluginApiVersion,
  readSharedAssistantTools,
  type PluginActiveDocumentChangedHandler,
  type PluginAssistantToolHandler,
  type PluginCommandHandler,
  type PluginManifest,
  type PluginToolHandler,
  type PluginWorkerHandle
} from "@chemdraft/plugin-api";
import { pluginCommandSignal, type RegisterPluginOptions } from "@chemdraft/plugin-host";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";

import { detectDesktopShortcutPlatform } from "../keyboardShortcuts";
import type { DesktopPluginRuntime } from "./createPluginRuntime";
import { PluginWorkerBridge, PluginWorkerBridgeError } from "./PluginWorkerBridge";
import { loadDisabledPluginIds } from "./pluginPreferences";
import type { InstalledPluginRecord } from "./installedPluginStore";
import { runInstalledPluginSetup } from "./pluginSetup";

export interface BundledPluginDescriptor {
  manifest: PluginManifest;
  options: RegisterPluginOptions;
  installedRecord?: InstalledPluginRecord;
  /** Present when the plugin's *execution* runs in a per-plugin Web Worker (ADR-0029, M34). The
   *  command handlers in `options` delegate to this bridge; `bridge.terminate()` is the full teardown
   *  M36's uninstall will call. Absent when the plugin runs in-process (no Worker, e.g. tests). */
  bridge?: PluginWorkerBridge;
  /** Rebuild a fresh lazy bridge after a disable/re-enable cycle. In-process plugins omit this. */
  activate?: () => void;
  /** Total worker teardown for disable, replacement, uninstall, and failed registration. */
  deactivate?: () => void;
}

/** Lazily creates a plugin's isolation worker, or `undefined` to force the in-process path. Injectable
 *  so tests can drive the worker route with a linked fake, or omit it entirely for the in-process path. */
export type PluginWorkerFactory = () => PluginWorkerHandle;

export interface BundledPluginRuntimeOptions {
  /** Per-plugin worker factories keyed by plugin id. Defaults to real module workers in the webview and
   *  an empty map in environments without `Worker` (node/jsdom tests), which then run in-process. */
  pluginWorkerFactories?: ReadonlyMap<string, PluginWorkerFactory>;
}

/** The desktop's real module-worker factories for the worker-isolated bundled plugins. Empty where
 *  `Worker` is unavailable, so tests and unrelated environments transparently take the in-process path. */
export function defaultPluginWorkerFactories(
  platform: ShortcutPlatform = detectDesktopShortcutPlatform()
): ReadonlyMap<string, PluginWorkerFactory> {
  const factories = new Map<string, PluginWorkerFactory>();
  if (typeof Worker === "undefined") {
    return factories;
  }
  if (platform === "windows" && globalThis.location?.origin === "http://tauri.localhost") {
    factories.set(massFragmentPluginId, () =>
      new Worker(new URL("./workers/windowsMassFragmentPluginWorker.ts", import.meta.url), {
        type: "module"
      }) as unknown as PluginWorkerHandle
    );
    return factories;
  }
  factories.set(
    massFragmentPluginId,
    () =>
      new Worker(new URL("./workers/massFragmentPluginWorker.ts", import.meta.url), {
        type: "module"
      }) as unknown as PluginWorkerHandle
  );
  return factories;
}

/**
 * Build the ordered catalog of plugins statically bundled with the desktop. A factory, not a module
 * singleton, because the worker bridges (and any in-process registration state) must belong to one
 * desktop runtime.
 *
 * The mass analyzer runs in a per-plugin Web Worker when a factory is available (ADR-0029, M34); its
 * manifest command handlers delegate to a {@link PluginWorkerBridge} that services its capability
 * calls against the real host context. Where no factory is available (node/jsdom), it runs in-process
 * exactly as before, so existing behavior and tests are unaffected.
 *
 * Image-to-structure recognition is not bundled: like name-to-structure, it is an official plugin the
 * user installs from Add or Remove Plugins, so a fresh app carries no recognition command. The engine it
 * drives stays host-owned behind `recognition.recognizeStructure`.
 */
export function createBundledPluginDescriptors(
  options: BundledPluginRuntimeOptions = {}
): readonly BundledPluginDescriptor[] {
  const factories = options.pluginWorkerFactories ?? defaultPluginWorkerFactories();
  return [buildMassDescriptor(factories.get(massFragmentPluginId))];
}

/** Delegating command handlers + panel-close forwarding for a worker-routed plugin: each contributed
 *  command runs in the worker via the bridge, and the host's real per-invocation context services its
 *  capability calls (which is also where declared-only enforcement happens).
 *
 *  Exported because a plugin loaded from a built package (M35, `loadPackagedPlugin`) must reach the host
 *  through exactly this path — that identity is what makes a packaged plugin behave the same as a
 *  bundled one, rather than merely similarly. */
export function createWorkerRoutedOptions(manifest: PluginManifest, bridge: PluginWorkerBridge): RegisterPluginOptions {
  const sharesAssistantTools = readSharedAssistantTools(manifest).length > 0;
  const commandHandlers: Record<string, PluginCommandHandler> = {};
  for (const command of manifest.contributes.commands) {
    commandHandlers[command.id] = (context) => bridge.invokeCommand(command.id, context, pluginCommandSignal(context));
  }
  return {
    execution: "worker",
    commandHandlers,
    ...(manifest.setup ? { onSetup: (context, signal) => bridge.invokeSetup(context, signal) } : {}),
    onPanelClosed: (panelId) => bridge.notifyPanelClosed(panelId),
    get onAssistantToolCall(): PluginAssistantToolHandler | undefined {
      return sharesAssistantTools || bridge.hasAssistantToolHandler()
        ? (context, call, signal) => bridge.invokeAssistantTool(context, call, signal)
        : undefined;
    },
    get onToolCall(): PluginToolHandler | undefined {
      return bridge.hasToolHandler() ? (context, call, signal) => bridge.invokeTool(context, call, signal) : undefined;
    },
    onDocumentChangeReady: listener => manifest.permissions.includes("document.read")
      ? bridge.onDocumentChangeReady(listener) : () => {},
    get onActiveDocumentChanged(): PluginActiveDocumentChangedHandler | undefined {
      return manifest.permissions.includes("document.read") && bridge.hasActiveDocumentChangedHandler()
        ? async event => {
            const result = await bridge.notifyActiveDocumentChanged(event);
            if (!result.ok) throw new PluginWorkerBridgeError(result.error);
          }
        : undefined;
    }
  };
}

/**
 * The mass analyzer: worker-routed when a factory exists, else in-process. Pure computation with no
 * nested worker of its own — proof that an analyzer crosses the isolation boundary on nothing but the
 * generic bridge machinery.
 */
function buildMassDescriptor(factory: PluginWorkerFactory | undefined): BundledPluginDescriptor {
  if (factory) {
    let active = false;
    const descriptor: BundledPluginDescriptor = {
      manifest: massFragmentManifest,
      options: { commandHandlers: {} }
    };
    descriptor.activate = () => {
      if (active) return;
      const bridge = new PluginWorkerBridge({
        pluginId: massFragmentManifest.id,
        createWorker: factory,
        hostApiVersion: PluginApiVersion
      });
      descriptor.bridge = bridge;
      descriptor.options = createWorkerRoutedOptions(massFragmentManifest, bridge);
      active = true;
    };
    descriptor.deactivate = () => {
      if (!active) return;
      descriptor.bridge?.terminate();
      active = false;
    };
    descriptor.activate();
    return descriptor;
  }
  return { manifest: massFragmentManifest, options: { commandHandlers: createMassRegistration().commandHandlers } };
}

/** Apply the user's enabled set live. Disabled bundled plugins are unregistered; enabled bundled
 * plugins are registered with their original handlers. Reapplying the same set is a no-op. */
export function applyEnabledPlugins(
  runtime: DesktopPluginRuntime,
  disabledIds: ReadonlySet<string>,
  descriptors: readonly BundledPluginDescriptor[] = createBundledPluginDescriptors()
): void {
  for (const descriptor of descriptors) {
    const pluginId = descriptor.manifest.id;
    const registered = runtime.host.getPlugin(pluginId) !== undefined;

    if (disabledIds.has(pluginId)) {
      if (registered) {
        // Closing first invokes the plugin's panel-close hook while it is still registered, so an
        // analyzer can abort in-flight work and a late result cannot revive a disabled panel.
        // Detached (windowed) panels are real closes too (ADR-0012).
        if (runtime.panels.getOpenPanel()?.pluginId === pluginId) {
          runtime.panels.closePanel();
        }
        for (const detached of runtime.panels.getDetachedPanels()) {
          if (detached.pluginId === pluginId) {
            runtime.panels.closeDetachedPanel(detached.pluginId, detached.panelId);
          }
        }
        runtime.unregisterPlugin(pluginId);
      }
      descriptor.deactivate?.();
      continue;
    }

    if (!registered) {
      // Through the runtime (not the bare host), so toolset contributions are staged with their
      // ui.toolbar gate and whole-plugin rollback no matter how a plugin arrives.
      descriptor.activate?.();
      try {
        runtime.registerPlugin(descriptor.manifest, descriptor.options, descriptor.installedRecord);
        void runInstalledPluginSetup(runtime, descriptor);
      } catch (error) {
        descriptor.deactivate?.();
        throw error;
      }
    }
  }
}

/** Register the enabled subset at startup and return the runtime-owned descriptor catalog so later
 * manager toggles reuse the same per-runtime handler state. */
export function registerBundledPlugins(
  runtime: DesktopPluginRuntime,
  disabledIds: ReadonlySet<string> = loadDisabledPluginIds()
): readonly BundledPluginDescriptor[] {
  const descriptors = createBundledPluginDescriptors();
  applyEnabledPlugins(runtime, disabledIds, descriptors);
  return descriptors;
}

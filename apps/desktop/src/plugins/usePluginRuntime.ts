import type { PluginHostOptions } from "@chemdraft/plugin-host";
import { nameToStructureForPlugin } from "./pluginChemistry";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import type {
  AppliedPatchReceipt,
  PluginCommandInput,
  PluginImageSource,
  PluginManifest,
  PluginSelectionSnapshot,
  PluginStorage
} from "@chemdraft/plugin-api";
import type { CommandRegistry, PluginPatchApplicationRequest } from "@chemdraft/plugin-host";
import type { RegisteredCanvasOverlay } from "./types";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import type { PluginAppMenuItem } from "../appMenu";
import { safeLocalStorage } from "../appUpdates";
import { loadAutomaticPluginUpdates, listenForPluginUpdateSettings } from "../pluginUpdateSettings";
import {
  createPluginUpdateChecker, hasOfficialInstalledPlugin, installedPluginCatalogKey,
  schedulePluginUpdateAutoCheck, type CachedPluginUpdateResults, type TimedPluginUpdateCheckResult
} from "./pluginUpdateAutoCheck";
import { createPluginRuntime, type DesktopPluginRuntime, type DesktopPluginRuntimeOptions, type ProposalDocumentTab } from "./createPluginRuntime";
import {
  PluginInstallError,
  PluginInstallErrorCodes,
  installPluginPackage,
  loadInstalledPlugins,
  uninstallPlugin,
  updateInstalledPluginPackage,
  type InstalledPluginCatalogEntry,
  type PluginPackageInspection
} from "./installPluginPackage";
import { pickPluginPackage, type PickedPluginPackage } from "./pickPluginPackage";
import { buildPluginMenuItems } from "./pluginMenuModel";
import { buildOfficialPluginMenuItems } from "./officialPluginMenus";
import { loadDisabledPluginIds, saveDisabledPluginIds } from "./pluginPreferences";
import { createTauriPluginStagingFs, isTauriHost, type PluginStagingFs } from "./pluginStagingFs";
import {
  checkForPluginUpdates,
  prepareOfficialPluginInstall,
  preparePluginUpdate,
  type PreparedOfficialPluginInstall,
  type PluginUpdateCheckResult,
  type PluginUpdateOffer,
  type PreparedPluginUpdate
} from "./pluginUpdates";
import { registerBundledPlugins, type BundledPluginDescriptor } from "./registerBundledPlugins";
import { loadWebPreloadedPlugins, type WebPreloadedPluginEntry, type WebPreloadedPluginFailure } from "./webPreloadedPlugins";
import type { OpenPluginPanel, PluginDiagnostic } from "./types";
import type { OpenPluginTextPrompt } from "./PluginPromptTextController";
import type { OpenPluginQuestion } from "./PluginAskController";
import type { OpenPluginImageRequest } from "./PluginImageRequestController";
import type {
  OpenStructureRecognitionInstall,
  StructureRecognitionController,
  StructureRecognitionInstallRun
} from "./StructureRecognitionController";
import type { StructureRecognitionEngineStatus } from "./structureRecognitionEngine";
import { recognitionInstallProgressStore } from "./structureRecognitionInstallProgress";
import { mountStructureNamingHost } from "./StructureNamingInstallDialog";
import { presentExternalToolInstall } from "../externalTools/presentExternalToolInstall";
import type { DialogCoordinator } from "../dialogs/DialogCoordinator";

/**
 * Extract a user-facing message from a resolved plugin-command value that is a `{ ok: false }`
 * PluginCommandResult (ADR-0010). Returns undefined for success/void results.
 */
export function pluginCommandFailure(result: unknown): string | undefined {
  if (result !== null && typeof result === "object" && "ok" in result && (result as { ok: unknown }).ok === false) {
    const error = (result as { error?: { message?: string; code?: string } }).error;
    return error?.message ?? error?.code ?? "unknown error";
  }
  return undefined;
}

export interface PluginRuntimeProviders {
  assistantMcpEngine?: import("../assistant/assistantMcpEngine").AssistantMcpEngine;
  getActiveDocument: () => ChemDraftDocument | undefined;
  /** Identifies the working document for a plugin's `documents.applyPatch` (see
   *  `DesktopPluginRuntimeOptions.getActiveDocumentKey`). Without one, two documents created by
   *  File > New in one session are indistinguishable to the write-binding check. */
  getActiveDocumentKey?: () => string | undefined;
  captureRequestDocument?: PluginHostOptions["captureRequestDocument"];
  openRequestHistory?: PluginHostOptions["openRequestHistory"];
  requestPageSpace?: PluginHostOptions["requestPageSpace"];
  getActiveDocumentTab?: () => Pick<ProposalDocumentTab, "id">;
  getDocumentForTab?: DesktopPluginRuntimeOptions["getDocumentForTab"];
  /** MainWindow's native dialog authority, when this is a desktop document window. */
  getDialogCoordinator?: () => DialogCoordinator | undefined;
  getDocumentTabTitle?: (tabId: string) => string | undefined;
  /** `warnings`: the asking invocation's collector, or undefined for a read that should stay silent. */
  getSelection: (warnings?: string[]) => PluginSelectionSnapshot;
  /** The app's stable CommandRegistry: plugin commands register into the SAME registry core commands
   *  use (commands/coreCommandRegistrar), so one dispatch serves both. Must be referentially stable
   *  for the component's lifetime — the runtime is created exactly once from the first render. */
  commandRegistry?: CommandRegistry;
  /** Storage backend factory (the desktop passes the disk-backed one); defaults to in-memory. */
  createStorage?: (pluginId: string) => PluginStorage;
  /** Names the source of a successful name conversion in the document status line. */
  onNameResolutionStatus?: (text: string | undefined) => void;
  /** Quiet update notices use the document window status line. In the browser build it also carries
   *  the reason a preloaded web plugin could not be loaded. */
  onPluginUpdateStatus?: (text: string) => void;
  /** Fired whenever the proposed-patch queue changes (new, accepted, rejected). */
  onProposedPatchesChanged?: () => void;
  /** Commits a command-scoped `document.write` patch through the desktop document/history path. */
  applyDocumentPatch?: (
    request: PluginPatchApplicationRequest
  ) => AppliedPatchReceipt | Promise<AppliedPatchReceipt>;
}

export interface PreloadedPluginsLoad {
  loaded: readonly WebPreloadedPluginEntry[];
  failures: readonly WebPreloadedPluginFailure[];
}

export interface PluginRuntimeView {
  runtime: DesktopPluginRuntime;
  bundledPlugins: readonly BundledPluginDescriptor[];
  /** Plugins installed from a package (M36). Empty until the startup reload resolves, and always empty
   *  where installing is unsupported (no Tauri host). */
  installedPlugins: readonly InstalledPluginCatalogEntry[];
  /** True once the desktop's on-disk install catalog has finished its startup reload. Non-Tauri builds
   *  have no on-disk catalog and are ready immediately. */
  installedPluginCatalogReady: boolean;
  /** Browser build only: packages preloaded at `/web-plugins/` by whoever builds or serves it. Never
   *  removable or updatable from the app, and always empty on a Tauri host. */
  preloadedPlugins: readonly WebPreloadedPluginEntry[];
  /** Browser build only: `undefined` until the preloaded-plugin load has finished (and always on a Tauri
   *  host); then what loaded and what failed. The startup command waits for it (webStartupCommand.ts). */
  preloadedPluginsLoad: PreloadedPluginsLoad | undefined;
  /** Show the native picker and describe the chosen package; `undefined` when this build cannot install. */
  pickPackage: (() => Promise<PickedPluginPackage | undefined>) | undefined;
  installPackage: ((inspection: PluginPackageInspection) => Promise<void>) | undefined;
  prepareOfficialPluginInstall: ((pluginId: string) => Promise<PreparedOfficialPluginInstall>) | undefined;
  uninstallInstalledPlugin: ((pluginId: string) => Promise<void>) | undefined;
  cachedPluginUpdateResults: readonly TimedPluginUpdateCheckResult[];
  checkInstalledPluginUpdates: (() => Promise<readonly PluginUpdateCheckResult[]>) | undefined;
  prepareInstalledPluginUpdate: ((offer: PluginUpdateOffer) => Promise<PreparedPluginUpdate>) | undefined;
  updateInstalledPlugin: ((prepared: PreparedPluginUpdate) => Promise<void>) | undefined;
  plugins: readonly PluginManifest[];
  pluginMenuItems: readonly PluginAppMenuItem[];
  canvasOverlays: readonly RegisteredCanvasOverlay[];
  openPanel: OpenPluginPanel | undefined;
  /** Desktop-native report windows: per plugin+panel id, several may float at once. */
  detachedPanels: readonly OpenPluginPanel[];
  openTextPrompt: OpenPluginTextPrompt | undefined;
  /** The dialogs.ask question on screen (API 0.1.29). */
  openQuestion: OpenPluginQuestion | undefined;
  openImageRequest: OpenPluginImageRequest | undefined;
  openRecognitionInstall: OpenStructureRecognitionInstall | undefined;
  recognitionEngineStatus: StructureRecognitionEngineStatus | undefined;
  /** The running engine install, or the last one that stopped without installing. */
  recognitionEngineInstall: StructureRecognitionInstallRun | undefined;
  diagnostics: readonly PluginDiagnostic[];
  isPluginCommand: (commandId: string) => boolean;
  /** `selectionWarnings` collects the selection warnings of this invocation alone. */
  invokePluginCommand: (commandId: string, options?: { selectionWarnings?: string[]; input?: PluginCommandInput }) => Promise<unknown>;
  closePanel: () => void;
  submitTextPrompt: (id: number, value: string) => void;
  cancelTextPrompt: (id: number) => void;
  chooseQuestionButton: (id: number, buttonId: string) => void;
  dismissQuestion: (id: number) => void;
  acquireImage: (id: number, source: PluginImageSource) => void;
  openImagePermissionSettings: (id: number) => void;
  refreshImagePermission: (id: number) => void;
  relaunchForImagePermission: (id: number) => void;
  cancelImageRequest: (id: number) => void;
  installRecognitionEngine: (id: number) => void;
  cancelRecognitionEngineInstall: (id: number) => void;
  declineRecognitionEngineInstall: (id: number) => void;
  refreshRecognitionEngineStatus: () => Promise<void>;
  /** Installs the engine in place, with progress in the plugin manager (no separate dialog). */
  startRecognitionEngineInstall: () => Promise<boolean>;
  cancelRunningRecognitionEngineInstall: () => Promise<void>;
  uninstallRecognitionEngine: () => Promise<void>;
  /** Cancel on the recognition progress indicator, which reads `runtime.recognition` itself. */
  cancelRecognition: (id: number) => void;
}

/**
 * Owns the one persistent {@link DesktopPluginRuntime} for the desktop. The host is created (and its
 * bundled plugins registered) exactly once via a lazy ref; document/selection reach it through the
 * provider callbacks, so it is never rebuilt when the document, selection, page, viewport, or undo
 * history changes. React re-renders on host/panel changes via a subscription.
 */
export function usePluginRuntime(providers: PluginRuntimeProviders): PluginRuntimeView {
  const providersRef = useRef(providers);
  providersRef.current = providers;

  const ownerRef = useRef<{
    runtime: DesktopPluginRuntime;
    bundledPlugins: readonly BundledPluginDescriptor[];
  } | null>(null);
  if (ownerRef.current === null) {
    const runtime = createPluginRuntime({
      convertNameToStructure: async request => {
        const result = await nameToStructureForPlugin(request);
        if (result.available && result.parsed) {
          const match = result.matchedName ?? result.matchedCas;
          providersRef.current.onNameResolutionStatus?.(`Name to Structure: ${result.source === "dictionary" ? `Wikidata dictionary (${match})` : result.engine.id === "chemdraft-templates" ? "built-in template" : "OPSIN"}.`);
        } else providersRef.current.onNameResolutionStatus?.(`Name to Structure failed: ${result.reason}`);
        return result;
      },
      getActiveDocument: () => providersRef.current.getActiveDocument(),
      getActiveDocumentKey: providers.getActiveDocumentKey
        ? () => providersRef.current.getActiveDocumentKey?.()
        : undefined,
      getActiveDocumentTab: providers.getActiveDocumentTab
        ? () => providersRef.current.getActiveDocumentTab!()
        : undefined,
      captureRequestDocument: providers.captureRequestDocument && (() => providersRef.current.captureRequestDocument?.()),
      openRequestHistory: providers.openRequestHistory && ((document, label, pluginId) => providersRef.current.openRequestHistory!(document, label, pluginId)),
      requestPageSpace: providers.requestPageSpace && {
        plan: (...args) => providersRef.current.requestPageSpace!.plan(...args),
        confirm: (signal, documentKey) => providersRef.current.requestPageSpace!.confirm(signal, documentKey)
      },
      getDocumentTabTitle: (tabId) => providersRef.current.getDocumentTabTitle?.(tabId),
      getDocumentForTab: (tabId) => providersRef.current.getDocumentForTab?.(tabId),
      getSelection: (warnings) => providersRef.current.getSelection(warnings),
      // Read once at creation: the registry (and the other integration options) must be stable —
      // MainWindow creates the registry in a one-time memo, matching the runtime's lifetime.
      commandRegistry: providers.commandRegistry,
      createStorage: providers.createStorage,
      onProposedPatchesChanged: () => providersRef.current.onProposedPatchesChanged?.(),
      applyDocumentPatch: (request) => {
        const apply = providersRef.current.applyDocumentPatch;
        if (!apply) {
          throw new Error("This desktop provides no direct plugin document-write path.");
        }
        return apply(request);
      },
      defaultPanelSurface: isTauriHost() ? "window" : "inApp",
      assistantMcpEngine: providers.assistantMcpEngine
    });
    const bundledPlugins = registerBundledPlugins(runtime);
    ownerRef.current = { runtime, bundledPlugins };
  }
  const { runtime, bundledPlugins } = ownerRef.current;

  const [version, bumpVersion] = useReducer((value: number) => value + 1, 0);
  useEffect(() => mountStructureNamingHost(runtime.naming, {
    coordinator: () => providersRef.current.getDialogCoordinator?.(),
    documentTabId: () => providersRef.current.getActiveDocumentTab?.().id
  }), [runtime]);
  useEffect(() => presentExternalToolInstall(runtime.externalTools, {
    coordinator: () => providersRef.current.getDialogCoordinator?.(),
    documentTabId: () => providersRef.current.getActiveDocumentTab?.().id
  }), [runtime]);
  useEffect(() => {
    const unsubscribeHost = runtime.host.subscribe(bumpVersion);
    const unsubscribeRuntime = runtime.onDidChange(bumpVersion);
    const unsubscribePanels = runtime.panels.subscribe(bumpVersion);
    const unsubscribePrompts = runtime.prompts.subscribe(bumpVersion);
    const unsubscribeQuestions = runtime.questions.subscribe(bumpVersion);
    const unsubscribeImages = runtime.images.subscribe(bumpVersion);
    // No engine status call at startup (§15): the plugin manager and the recognition command each
    // ask when they need it.
    //
    // Install progress arrives several times a second for the whole install. It reaches the progress
    // display through its own store; here only a change the rest of the UI shows (a dialog opening,
    // an install starting or stopping, a new engine state) bumps the shared version — otherwise every
    // event re-rendered MainWindow and rebuilt the native menu bar.
    let recognitionKey = recognitionViewKey(runtime.recognition);
    const unsubscribeRecognition = runtime.recognition.subscribe(() => {
      const next = recognitionViewKey(runtime.recognition);
      if (next === recognitionKey) return;
      recognitionKey = next;
      bumpVersion();
    });
    const disconnectProgress = recognitionInstallProgressStore.connect(runtime.recognition);
    // MainWindow renders the install dialog from this hook's `openRecognitionInstall`. Recognition
    // progress never passes through here: the indicator subscribes to the controller's activity
    // itself, so a reading does not re-render MainWindow.
    const detachInstallPresenter = runtime.recognition.attachInstallPresenter();
    return () => {
      detachInstallPresenter();
      unsubscribeHost();
      unsubscribeRuntime();
      unsubscribePanels();
      unsubscribePrompts();
      unsubscribeQuestions();
      unsubscribeImages();
      unsubscribeRecognition();
      disconnectProgress();
    };
  }, [runtime]);

  // Installed plugins (M36). Staging is only reachable inside the Tauri webview, so a non-Tauri host
  // (the browser build, tests) simply has no staging filesystem and no install actions — which is what
  // leaves the manager's package control honestly disabled rather than failing when pressed.
  const stagingFs = useMemo<PluginStagingFs | undefined>(
    () => (isTauriHost() ? createTauriPluginStagingFs() : undefined),
    []
  );
  const [installedPlugins, setInstalledPlugins] = useState<readonly InstalledPluginCatalogEntry[]>([]);
  const [installedPluginCatalogReady, setInstalledPluginCatalogReady] = useState(stagingFs === undefined);
  /** Which effect invocation currently owns the installed-plugin registrations in the shared host.
   *  The host and runtime are created once and outlive every invocation, so under StrictMode two
   *  invocations register the *same ids* into the *same* host. Ownership is tracked explicitly
   *  because the registered plugin cannot be compared by identity (the host re-parses the manifest). */
  const installOwnerGenerationRef = useRef(0);

  useEffect(() => {
    if (!stagingFs) {
      return;
    }
    const generation = ++installOwnerGenerationRef.current;
    let cancelled = false;
    const abortController = new AbortController();
    let loaded: readonly InstalledPluginCatalogEntry[] = [];
    void (async () => {
      try {
        // Installs are reloaded asynchronously *after* the bundled plugins are already registered, so a
        // slow or broken install can never delay or block app startup.
        const { installed, failures } = await loadInstalledPlugins({
          runtime,
          fs: stagingFs,
          disabledIds: loadDisabledPluginIds(),
          replacements: bundledPlugins,
          signal: abortController.signal
        });
        loaded = installed;
        if (cancelled) {
          // Unregister by id ONLY while this invocation is still the owner. A later invocation
          // (StrictMode's second mount) registers the same ids into the same host, so an id match
          // alone would tear down *its* live registration and leave the plugin silently missing.
          // The worker this invocation started is always ours, so it is always deactivated.
          const superseded = installOwnerGenerationRef.current !== generation;
          for (const entry of installed) {
            if (!superseded && runtime.host.getPlugin(entry.record.id)) {
              runtime.unregisterPlugin(entry.record.id);
            }
            entry.descriptor?.deactivate?.();
          }
          return;
        }
        for (const failure of failures) {
          runtime.panels.reportDiagnostic(
            "installed-plugin-load-failed",
            `Installed plugin "${failure.record.id}" could not be loaded: ${failure.message}`
          );
        }
        setInstalledPlugins(installed);
      } catch (cause: unknown) {
        if (cancelled) return;
        runtime.panels.reportDiagnostic(
          "installed-plugin-catalog-load-failed",
          `The installed-plugin catalog could not be loaded: ${
            cause instanceof Error ? cause.message : String(cause)
          }`
        );
        setInstalledPlugins([]);
      } finally {
        if (!cancelled) {
          setInstalledPluginCatalogReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
      abortController.abort();
      // Workers that completed startup before the cancellation are owned by this effect. Tear them
      // down so StrictMode cleanup or a real unmount cannot leave an orphan plugin running.
      for (const entry of loaded) {
        entry.descriptor?.deactivate?.();
      }
    };
  }, [bundledPlugins, runtime, stagingFs]);

  // Preloaded web plugins: the browser build's substitute for installing (see webPreloadedPlugins.ts).
  // Same ownership rules as the installed reload above, for the same StrictMode reason.
  const [preloadedPlugins, setPreloadedPlugins] = useState<readonly WebPreloadedPluginEntry[]>([]);
  const [preloadedPluginsLoad, setPreloadedPluginsLoad] = useState<PreloadedPluginsLoad>();
  const preloadOwnerGenerationRef = useRef(0);
  useEffect(() => {
    if (isTauriHost()) {
      return;
    }
    const generation = ++preloadOwnerGenerationRef.current;
    let cancelled = false;
    const abortController = new AbortController();
    let loaded: readonly WebPreloadedPluginEntry[] = [];
    void loadWebPreloadedPlugins({
      runtime,
      disabledIds: loadDisabledPluginIds(),
      replacements: bundledPlugins,
      signal: abortController.signal
    }).then(({ loaded: result, failures }) => {
      loaded = result;
      if (cancelled) {
        const superseded = preloadOwnerGenerationRef.current !== generation;
        for (const entry of result) {
          if (!superseded && entry.descriptor && runtime.host.getPlugin(entry.record.id)) {
            runtime.unregisterPlugin(entry.record.id);
          }
          entry.descriptor?.deactivate?.();
        }
        return;
      }
      for (const failure of failures) {
        runtime.panels.reportDiagnostic("web-preloaded-plugin-load-failed", failure.message);
      }
      const status = preloadedFailureStatus(failures);
      if (status) providersRef.current.onPluginUpdateStatus?.(status);
      setPreloadedPlugins(result);
      setPreloadedPluginsLoad({ loaded: result, failures });
    });
    return () => {
      cancelled = true;
      abortController.abort();
      for (const entry of loaded) {
        entry.descriptor?.deactivate?.();
      }
    };
  }, [bundledPlugins, runtime]);

  const pickPackage = useCallback(() => pickPluginPackage(), []);

  const installPackage = useCallback(
    async (inspection: PluginPackageInspection): Promise<void> => {
      if (!stagingFs) return;
      const { record, descriptor } = await installPluginPackage({
        runtime,
        fs: stagingFs,
        inspection,
        replaces: bundledPlugins.find((candidate) => candidate.manifest.id === inspection.manifest.id)
      });
      // A fresh install (from the catalog or a package) is the user asking for this plugin, so it must
      // not inherit a disabled preference left by something that once had its id — the removed bundled
      // MolScribe canary shared org.chemdraft.ocsr.molscribe with the catalog plugin, and a user who had
      // disabled the canary got the new plugin back disabled after restart. Uninstall already clears it.
      // An update is different: that plugin is installed and its toggle is on screen, so its disabled
      // state is the user's current choice and `updateInstalledPlugin` preserves it.
      const disabled = loadDisabledPluginIds();
      if (disabled.delete(record.id)) {
        saveDisabledPluginIds(disabled);
      }
      setInstalledPlugins((current) => [
        ...current.filter((entry) => entry.record.id !== record.id),
        { record, manifest: descriptor.manifest, descriptor }
      ]);
    },
    [bundledPlugins, runtime, stagingFs]
  );

  const uninstallInstalledPlugin = useCallback(
    async (pluginId: string): Promise<void> => {
      if (!stagingFs) return;
      const entry = installedPlugins.find((candidate) => candidate.record.id === pluginId);
      let cleanupError: PluginInstallError | undefined;
      try {
        await uninstallPlugin({
          runtime,
          fs: stagingFs,
          pluginId,
          record: entry?.record,
          descriptor: entry?.descriptor,
          // If this install had taken its id from a bundled plugin, give it back.
          restores: bundledPlugins.find((candidate) => candidate.manifest.id === pluginId),
          bundledPlugins,
          disabledIds: loadDisabledPluginIds()
        });
      } catch (error) {
        if (!(error instanceof PluginInstallError) || error.code !== PluginInstallErrorCodes.UninstallStorageDeleteFailed) {
          throw error;
        }
        // The runtime and disk catalog are already uninstalled; finish the UI cleanup as well.
        cleanupError = error;
      }
      // A plugin can be uninstalled while disabled; clear its preference too, so a later reinstall does
      // not silently arrive already-disabled from a stale id.
      const disabled = loadDisabledPluginIds();
      if (disabled.delete(pluginId)) {
        saveDisabledPluginIds(disabled);
      }
      setInstalledPlugins((current) => current.filter((candidate) => candidate.record.id !== pluginId));
      if (cleanupError) throw cleanupError;
    },
    [bundledPlugins, installedPlugins, runtime, stagingFs]
  );

  const [updateCache, setUpdateCache] = useState<CachedPluginUpdateResults>();
  const [automaticUpdates, setAutomaticUpdates] = useState(loadAutomaticPluginUpdates);
  const updateCheckerRef = useRef<ReturnType<typeof createPluginUpdateChecker> | null>(null);
  if (!updateCheckerRef.current) {
    updateCheckerRef.current = createPluginUpdateChecker({
      check: checkForPluginUpdates,
      storage: safeLocalStorage(),
      onResults: setUpdateCache,
      setStatus: text => providersRef.current.onPluginUpdateStatus?.(text)
    });
  }
  const updateChecker = updateCheckerRef.current;
  useEffect(() => {
    if (installedPluginCatalogReady) updateChecker.restore(installedPlugins);
  }, [installedPluginCatalogReady, installedPlugins, updateChecker]);
  const automaticUpdateContextRef = useRef({ automaticUpdates, installedPluginCatalogReady, installedPlugins, stagingFs });
  automaticUpdateContextRef.current = { automaticUpdates, installedPluginCatalogReady, installedPlugins, stagingFs };
  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    void listenForPluginUpdateSettings(enabled => {
      if (!stopped) setAutomaticUpdates(enabled);
    }).then(stop => {
      if (stopped) stop();
      else unlisten = stop;
    }).catch(error => console.warn("Could not listen for plugin update preferences:", error));
    return () => { stopped = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    if (!isTauriHost() || !stagingFs || !installedPluginCatalogReady || !automaticUpdates ||
        !hasOfficialInstalledPlugin(installedPlugins)) return;
    return schedulePluginUpdateAutoCheck(() => updateChecker.automatic({
      isDesktop: isTauriHost(),
      // Read again at the request boundary, including when the preference event is still in transit.
      enabled: automaticUpdates && loadAutomaticPluginUpdates(),
      catalogReady: installedPluginCatalogReady,
      installed: installedPlugins
    }, () => {
      const current = automaticUpdateContextRef.current;
      return isTauriHost() && !!current.stagingFs && current.automaticUpdates && loadAutomaticPluginUpdates() &&
        current.installedPluginCatalogReady &&
        installedPluginCatalogKey(current.installedPlugins) === installedPluginCatalogKey(installedPlugins);
    }), () => updateChecker.nextAutomaticCheckDelay(installedPlugins));
  }, [automaticUpdates, installedPluginCatalogReady, installedPlugins, stagingFs, updateChecker]);

  const cachedPluginUpdateResults = useMemo(() =>
    updateCache?.catalogKey === installedPluginCatalogKey(installedPlugins)
      ? updateCache.results.map(result => ({ ...result, checkedAt: updateCache.checkedAt })) : [],
    [installedPlugins, updateCache]);
  const checkInstalledPluginUpdates = useCallback(
    (): Promise<readonly PluginUpdateCheckResult[]> => updateChecker.check(installedPlugins),
    [installedPlugins, updateChecker]
  );

  const prepareInstalledPluginUpdate = useCallback(
    (offer: PluginUpdateOffer): Promise<PreparedPluginUpdate> => preparePluginUpdate(offer),
    []
  );

  const prepareCatalogPluginInstall = useCallback(
    (pluginId: string): Promise<PreparedOfficialPluginInstall> => prepareOfficialPluginInstall(pluginId),
    []
  );

  const updateInstalledPlugin = useCallback(
    async (prepared: PreparedPluginUpdate): Promise<void> => {
      if (!stagingFs) return;
      const current = installedPlugins.find((entry) => entry.record.id === prepared.offer.pluginId);
      if (!current) {
        throw new Error(`Plugin "${prepared.offer.pluginId}" is no longer installed. Check for updates again.`);
      }
      if (current.record.version !== prepared.offer.installedVersion) {
        throw new Error(
          `Plugin "${prepared.offer.pluginId}" changed from version ${prepared.offer.installedVersion} to ` +
            `${current.record.version}. Check for updates again.`
        );
      }
      const { record, descriptor } = await updateInstalledPluginPackage({
        runtime,
        fs: stagingFs,
        current,
        inspection: prepared.inspection,
        disabled: loadDisabledPluginIds().has(current.record.id),
        replaces: bundledPlugins.find((candidate) => candidate.manifest.id === current.record.id)
      });
      setInstalledPlugins((catalog) => [
        ...catalog.filter((entry) => entry.record.id !== record.id),
        { record, manifest: descriptor.manifest, descriptor }
      ]);
    },
    [bundledPlugins, installedPlugins, runtime, stagingFs]
  );

  // These three keep their identity until their content changes: MainWindow re-syncs the native menu
  // bar whenever `pluginMenuItems` is a new array, and an unrelated host or panel notification must
  // not rebuild it.
  const plugins = useStableValue(
    useMemo(() => runtime.host.listPlugins(), [runtime, version]),
    sameElements
  );
  const pluginMenuItems = useStableValue(
    useMemo(
      () => [
        ...buildPluginMenuItems(
          runtime.host.listMenuContributions(),
          (commandId) => runtime.host.commands.get(commandId)?.enabled === true
        ),
        ...buildOfficialPluginMenuItems((commandId) => runtime.host.commands.get(commandId))
      ],
      [runtime, version]
    ),
    sameJson
  );
  const openPanel = useMemo(() => runtime.panels.getOpenPanel(), [runtime, version]);
  const detachedPanels = useStableValue(
    useMemo(() => runtime.panels.getDetachedPanels(), [runtime, version]),
    sameElements
  );
  const diagnostics = useMemo(() => runtime.panels.getDiagnostics(), [runtime, version]);
  const openTextPrompt = useMemo(() => runtime.prompts.getOpenPrompt(), [runtime, version]);
  const openQuestion = useMemo(() => runtime.questions.getOpenQuestion(), [runtime, version]);
  const openImageRequest = useMemo(() => runtime.images.getOpenRequest(), [runtime, version]);
  const openRecognitionInstall = useMemo(() => runtime.recognition.getOpenInstall(), [runtime, version]);
  const recognitionEngineStatus = useMemo(() => runtime.recognition.getStatus(), [runtime, version]);
  const recognitionEngineInstall = useMemo(() => runtime.recognition.getInstallRun(), [runtime, version]);

  // Ownership, not mere presence: the registry is SHARED with core commands now, so `has(id)` would
  // claim every core command too. A command is a plugin command iff a plugin registered it (the host
  // stamps `pluginId` onto definitions it registers from manifests).
  const isPluginCommand = useCallback(
    (commandId: string) => runtime.host.commands.get(commandId)?.pluginId !== undefined,
    [runtime]
  );
  const invokePluginCommand = useCallback(
    (commandId: string, options?: { selectionWarnings?: string[]; input?: PluginCommandInput }): Promise<unknown> =>
      runtime.invokeCommand(commandId, options),
    [runtime]
  );
  const closePanel = useCallback(() => runtime.panels.closePanel(), [runtime]);
  const submitTextPrompt = useCallback((id: number, value: string) => runtime.prompts.submit(id, value), [runtime]);
  const cancelTextPrompt = useCallback((id: number) => runtime.prompts.cancel(id), [runtime]);
  const chooseQuestionButton = useCallback((id: number, buttonId: string) => runtime.questions.choose(id, buttonId), [runtime]);
  const dismissQuestion = useCallback((id: number) => runtime.questions.dismiss(id), [runtime]);
  const acquireImage = useCallback(
    (id: number, source: PluginImageSource) => void runtime.images.acquire(id, source),
    [runtime]
  );
  const openImagePermissionSettings = useCallback(
    (id: number) => void runtime.images.openPermissionSettings(id),
    [runtime]
  );
  const refreshImagePermission = useCallback(
    (id: number) => void runtime.images.refreshPermission(id),
    [runtime]
  );
  const relaunchForImagePermission = useCallback(
    (id: number) => void runtime.images.relaunch(id),
    [runtime]
  );
  const cancelImageRequest = useCallback((id: number) => runtime.images.cancel(id), [runtime]);
  const installRecognitionEngine = useCallback(
    (id: number) => void runtime.recognition.install(id),
    [runtime]
  );
  const cancelRecognitionEngineInstall = useCallback(
    (id: number) => void runtime.recognition.cancel(id),
    [runtime]
  );
  const declineRecognitionEngineInstall = useCallback(
    (id: number) => runtime.recognition.decline(id),
    [runtime]
  );
  const refreshRecognitionEngineStatus = useCallback(async () => {
    await runtime.recognition.refreshStatus();
  }, [runtime]);
  const startRecognitionEngineInstall = useCallback(() => runtime.recognition.installEngine(), [runtime]);
  const cancelRunningRecognitionEngineInstall = useCallback(
    () => runtime.recognition.cancelEngineInstall(),
    [runtime]
  );
  const uninstallRecognitionEngine = useCallback(async () => {
    await runtime.recognition.uninstall();
  }, [runtime]);
  const cancelRecognition = useCallback((id: number) => runtime.recognition.cancelRecognition(id), [runtime]);

  return {
    runtime,
    bundledPlugins,
    installedPlugins,
    installedPluginCatalogReady,
    preloadedPlugins,
    preloadedPluginsLoad,
    // Absent (not merely inert) where staging is unsupported, so the manager can disable its control
    // rather than offer an install that would fail on click.
    pickPackage: stagingFs ? pickPackage : undefined,
    installPackage: stagingFs ? installPackage : undefined,
    prepareOfficialPluginInstall:
      stagingFs && installedPluginCatalogReady ? prepareCatalogPluginInstall : undefined,
    uninstallInstalledPlugin: stagingFs ? uninstallInstalledPlugin : undefined,
    cachedPluginUpdateResults,
    checkInstalledPluginUpdates:
      stagingFs && installedPluginCatalogReady ? checkInstalledPluginUpdates : undefined,
    prepareInstalledPluginUpdate:
      stagingFs && installedPluginCatalogReady ? prepareInstalledPluginUpdate : undefined,
    updateInstalledPlugin:
      stagingFs && installedPluginCatalogReady ? updateInstalledPlugin : undefined,
    plugins,
    pluginMenuItems,
    canvasOverlays: runtime.listCanvasOverlays(),
    openPanel,
    detachedPanels,
    openTextPrompt,
    openQuestion,
    openImageRequest,
    openRecognitionInstall,
    recognitionEngineStatus,
    recognitionEngineInstall,
    diagnostics,
    isPluginCommand,
    invokePluginCommand,
    closePanel,
    submitTextPrompt,
    cancelTextPrompt,
    chooseQuestionButton,
    dismissQuestion,
    acquireImage,
    openImagePermissionSettings,
    refreshImagePermission,
    relaunchForImagePermission,
    cancelImageRequest,
    installRecognitionEngine,
    cancelRecognitionEngineInstall,
    declineRecognitionEngineInstall,
    refreshRecognitionEngineStatus,
    startRecognitionEngineInstall,
    cancelRunningRecognitionEngineInstall,
    uninstallRecognitionEngine,
    cancelRecognition
  };
}

/** One status-line message for the preloaded plugins that failed; details stay in plugin diagnostics. */
export function preloadedFailureStatus(failures: readonly WebPreloadedPluginFailure[]): string | undefined {
  if (failures.length === 0) return undefined;
  if (failures.length === 1) return failures[0].message;
  return `${failures.length} preloaded web plugins could not be loaded. ${failures[0].message} See plugin diagnostics for the others.`;
}

/** The last value, kept while `same` says the new one carries the same content. */
function useStableValue<T>(next: T, same: (previous: T, next: T) => boolean): T {
  const ref = useRef(next);
  if (ref.current !== next && !same(ref.current, next)) ref.current = next;
  return ref.current;
}

function sameElements<T>(previous: readonly T[], next: readonly T[]): boolean {
  return previous.length === next.length && previous.every((value, index) => value === next[index]);
}

/** Plain-data comparison for menu items (strings, booleans, and nested plain objects only). */
function sameJson<T>(previous: T, next: T): boolean {
  return JSON.stringify(previous) === JSON.stringify(next);
}

/**
 * Everything about recognition the UI renders from the shared version, minus what changes with every
 * progress event: the progress itself, phase timings, and the host's elapsed time and free-space
 * reading while it installs (the install is what consumes that space).
 */
function recognitionViewKey(recognition: StructureRecognitionController): string {
  const open = recognition.getOpenInstall();
  const status = recognition.getStatus();
  const run = recognition.getInstallRun();
  return JSON.stringify([
    open && {
      ...open,
      progress: undefined,
      startedAt: undefined,
      phaseStartedAt: undefined,
      status: statusKey(open.status)
    },
    status && statusKey(status),
    run && { running: run.running, startedAt: run.startedAt, error: run.error }
  ]);
}

function statusKey(status: StructureRecognitionEngineStatus): Partial<StructureRecognitionEngineStatus> {
  const { progress: _progress, installElapsedMs: _elapsed, ...rest } = status;
  return rest.state === "installing" ? { ...rest, freeDiskBytes: undefined } : rest;
}

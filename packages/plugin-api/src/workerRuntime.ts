/**
 * Worker-side runtime for the per-plugin isolation boundary (ADR-0029, M34).
 *
 * Inside a Web Worker, {@link runPluginWorker} wires a bundled plugin's command handlers to a
 * {@link PluginCommandContext} whose capability objects are *async stubs*: each call posts a protocol
 * request to the main thread and resolves when the response returns. The plugin's own source is
 * unchanged — it still imports only `@chemdraft/plugin-api` and still calls
 * `context.selection.getSelection()`, `context.analysis.write(...)`, `context.panels.showReport(...)`
 * exactly as in-process. Only the *execution location* moves.
 *
 * The runtime mirrors the host's `createCommandContext` optionality (a capability object is present
 * only when the manifest declares its permission). App handoff capabilities require a Worker.
 * The main-thread bridge additionally enforces declared-only access on every request.
 *
 * This file is framework-neutral and touches worker globals only through the injected endpoint, so it
 * unit-tests without a real Worker (a linked in-memory endpoint pair stands in).
 */

import { AssistantCapabilityPermissions, PluginAppHandoffSchemas, type PluginAppsAPI, type PluginAssistantAPI, type PluginAssistantToolHandler, type PluginAssistantToolCall } from "./index";
import type {
  PluginAnalysisAPI,
  PluginChemistryAPI,
  PluginCommandContext,
  PluginCommandInput,
  PluginCommandHandler,
  PluginDialogsAPI,
  PluginDocumentAPI,
  PluginImagesAPI,
  PluginRecognitionAPI,
  PluginToolsAPI,
  PluginWebAPI,
  PluginManifest,
  PluginPanelAPI,
  PluginOverlaysAPI,
  PluginPermission,
  PluginSelectionAPI,
  PluginSetupContext,
  PluginStorage,
  PluginStorageLoadState
} from "./index";
import { boundedHandoffText, PluginAppHandoffPermissions } from "./appHandoff";
import {
  bindPluginRequestCapabilities, getPluginRequestCapability, pluginRequestPermissions,
  type PluginActiveDocumentChangedHandler, type PluginToolCallResult, type PluginToolHandler
} from "./requestCapabilities";
import {
  PluginActiveDocumentChangedSchema, PluginToolCallSchema, PluginToolCallResultSchema, pluginRequestFailure,
  type PluginRequestResult
} from "./requestSchemas";
import { PluginRequestLimits, requestValidationCode } from "./requestPayload";
import type { PluginRefusalDetails } from "./refusal";
import {
  PLUGIN_WORKER_PROTOCOL_VERSION,
  supportsPluginStorageLoadState, supportsPluginTableInsertion,
  supportsPluginRequestTools, supportsPluginSecondSelect, supportsPluginExtendedEfforts,
  supportsPluginModelCatalog, supportsPluginAssistantLayoutTools, supportsPluginWeb,
  PluginWorkerErrorCodes,
  asHostToWorkerMessage,
  isPinnedRequestToolCapability,
  toPluginWorkerErrorPayload,
  type HostToWorkerMessage,
  type CapabilityMethodOf,
  type PluginWorkerCapabilityNamespace,
  type PluginWorkerEndpoint,
  type PluginWorkerErrorPayload,
  type WorkerToHostMessage
} from "./workerProtocol";

/** The worker entry's manifest, command handlers, and optional lifecycle and tool handlers. */
export interface PluginWorkerRegistration {
  manifest: PluginManifest;
  commandHandlers: Record<string, PluginCommandHandler>;
  onSetup?: (context: PluginSetupContext) => void | Promise<void>;
  onPanelClosed?: (panelId: string) => void;
  onAssistantToolCall?: PluginAssistantToolHandler;
  onToolCall?: PluginToolHandler;
  onActiveDocumentChanged?: PluginActiveDocumentChangedHandler;
}

/** An error that carries a stable code across the boundary, so a rejected capability call surfaces to
 *  the plugin handler with the same `code`/`message` the host method would have thrown in-process. */
export class PluginWorkerCapabilityError extends Error {
  readonly code: string;
  /** API 0.1.27: the host's stable reason for a refusal, when it has one (`hydrogen_count_unrepresentable`). */
  declare readonly reason?: string;
  /** API 0.1.27: what the refusal is about, e.g. `{ moleculeId, atomId, element, hydrogenCount }`. */
  declare readonly details?: PluginRefusalDetails;

  constructor(payload: PluginWorkerErrorPayload | unknown) {
    // Normalized rather than destructured: a malformed failure frame must not throw here, because
    // the construction happens on the settle path and a throw would strand the pending capability.
    const normalized = toPluginWorkerErrorPayload(payload);
    super(normalized.message);
    this.name = "PluginWorkerCapabilityError";
    this.code = normalized.code;
    if (normalized.reason !== undefined) this.reason = normalized.reason;
    if (normalized.details !== undefined) this.details = normalized.details;
  }
}

/** Upper bound on remembered aborted command ids (see `abortedCommands`). Large enough that a real
 *  abort/settle race always finds its id, small enough that a leak stays bounded. */
const MAX_REMEMBERED_ABORTED_COMMANDS = 1024;

/** What `overlays.readAttachment` needs besides `ui.canvas`. */
const readAttachmentPermissions = ["network.fetch", "assistant.run", "native.execute"] as const satisfies readonly PluginPermission[];

/** The calls that end as `cancelled` with their command: everything on `context.web`, and `readAttachment`. */
function webMethodOf(namespace: PluginWorkerCapabilityNamespace, method: string): string | undefined {
  return namespace === "web" || (namespace === "overlays" && method === "readAttachment") ? method : undefined;
}

// postMessage copies the snapshot's data but drops its frozen property descriptors.
function freezeSelection<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeSelection(child);
  }
  return value;
}

function toErrorPayload(error: unknown): PluginWorkerErrorPayload {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return { code: typeof code === "string" ? code : error.name, message: error.message };
  }
  return { code: "PLUGIN_WORKER_ERROR", message: String(error) };
}

function boundHandoffCommandResult(value: unknown): unknown {
  if (!value || typeof value !== "object" || !("ok" in value)) return value;
  if (value.ok === true && "data" in value && value.data && typeof value.data === "object" &&
      "status" in value.data && typeof value.data.status === "string") {
    const status = boundedHandoffText(value.data.status);
    if (status !== value.data.status) return { ...value, data: { ...value.data, status } };
  }
  if (value.ok === false && "error" in value && value.error && typeof value.error === "object" &&
      "message" in value.error && typeof value.error.message === "string") {
    const message = boundedHandoffText(value.error.message);
    if (message !== value.error.message) return { ...value, error: { ...value.error, message } };
  }
  return value;
}

/** The worker's global scope, viewed as an endpoint. Cast mirrors the existing conformer/NMR worker
 *  entries, which reach `postMessage` / `addEventListener("message")` off `globalThis`. */
function globalEndpoint(): PluginWorkerEndpoint {
  return globalThis as unknown as PluginWorkerEndpoint;
}

/**
 * Start the worker runtime for one plugin. Attaches the message listener, then announces readiness
 * with the protocol version and the plugin's declared API version (the host validates the handshake
 * and rejects a mismatch loudly). Returns nothing — the runtime lives for the worker's lifetime.
 */
export function runPluginWorker(
  registration: PluginWorkerRegistration,
  endpoint: PluginWorkerEndpoint = globalEndpoint()
): void {
  const permissions = new Set<PluginPermission>(registration.manifest.permissions);
  const has = (permission: PluginPermission): boolean => permissions.has(permission);
  const requestTools = supportsPluginRequestTools(registration.manifest.apiVersion);
  let nextCapabilityId = 1;
  const pendingCapabilities = new Map<
    number,
    { commandRequestId: number; webCall?: string; resolve: (value: unknown) => void; reject: (error: unknown) => void }
  >();
  const pendingRequestCapabilities = new Set<number>();
  const requestToolAborts = new Map<number, AbortController>();
  /** Commands the host aborted/terminated: their pending capability calls are rejected so a handler
   *  can unwind. Normal command settlements are suppressed; assistant tools acknowledge settlement
   *  so the host can keep their concurrency slots until the handler actually finishes.
   *
   *  Entries are normally removed when the aborted handler finally settles, but a handler that
   *  swallows its rejection and never settles would leak its id forever. The set is therefore bounded
   *  and evicts oldest-first (`Set` preserves insertion order): over a long session of misbehaving
   *  handlers it stays flat instead of growing without limit. Eviction is safe because the host mints
   *  `commandRequestId` monotonically, so an evicted id is never reissued. */
  const abortedCommands = new Set<number>();
  const rememberAbortedCommand = (commandRequestId: number): void => {
    abortedCommands.add(commandRequestId);
    while (abortedCommands.size > MAX_REMEMBERED_ABORTED_COMMANDS) {
      const oldest = abortedCommands.values().next();
      if (oldest.done) {
        break;
      }
      abortedCommands.delete(oldest.value);
    }
  };

  const post = (message: WorkerToHostMessage): void => {
    endpoint.postMessage(message);
  };

  const webCancelled = () => new PluginWorkerCapabilityError({ code: "cancelled", message: "The request was stopped." });
  const callCapability = (
    commandRequestId: number,
    namespace: PluginWorkerCapabilityNamespace,
    method: string,
    args: readonly unknown[],
    requestBound = false
  ): Promise<unknown> =>
    new Promise<unknown>((resolve, reject) => {
      if (abortedCommands.has(commandRequestId) || requestToolAborts.get(commandRequestId)?.signal.aborted) {
        reject(new PluginWorkerCapabilityError({ code: PluginWorkerErrorCodes.Terminated, message: "Command was aborted." }));
        return;
      }
      const requestId = nextCapabilityId++;
      pendingCapabilities.set(requestId, { commandRequestId, webCall: webMethodOf(namespace, method), resolve, reject });
      if (requestBound) pendingRequestCapabilities.add(requestId);
      try {
        post({ kind: "capabilityRequest", requestId, commandRequestId, namespace, method, args });
      } catch (error) {
        pendingCapabilities.delete(requestId);
        pendingRequestCapabilities.delete(requestId);
        reject(webMethodOf(namespace, method)
          ? new PluginWorkerCapabilityError({ code: "invalidArgs", message: "ChemDraft could not read this request." }) : error);
      }
    });

  const finishRequestCapabilities = (commandRequestId: number) => {
    for (const [requestId, pending] of pendingCapabilities) {
      if (pending.commandRequestId !== commandRequestId || (!pending.webCall && !pendingRequestCapabilities.has(requestId))) continue;
      pendingCapabilities.delete(requestId);
      pendingRequestCapabilities.delete(requestId);
      pending.reject(pending.webCall ? webCancelled()
        : new PluginWorkerCapabilityError({ code: PluginWorkerErrorCodes.Terminated, message: "Invocation ended." }));
    }
  };

  const storageStubs = (call: (method: CapabilityMethodOf<"storage">, args: readonly unknown[]) => Promise<unknown>): PluginStorage => ({
    get: <T>(key: string) => call("get", [key]) as Promise<T | undefined>,
    set: (key, value) => call("set", [key, value]) as Promise<void>,
    delete: key => call("delete", [key]) as Promise<void>,
    listKeys: () => call("listKeys", []) as Promise<string[]>
  });
  // For commands, assistant tool calls and setup. Not for onToolCall: the host refuses storage there.
  const loadStateStub = (call: (method: CapabilityMethodOf<"storage">, args: readonly unknown[]) => Promise<unknown>) =>
    supportsPluginStorageLoadState(registration.manifest.apiVersion)
      ? { loadState: () => call("loadState", []) as Promise<PluginStorageLoadState> }
      : {};

  const onSetup = registration.manifest.setup === true ? registration.onSetup : undefined;
  const invokeSetup = async (commandRequestId: number): Promise<void> => {
    if (!onSetup) {
      post({ kind: "commandSettled", commandRequestId, ok: false,
        error: { code: PluginWorkerErrorCodes.UnknownCommand, message: "This plugin worker registered no setup hook." } });
      return;
    }
    let active = true;
    const call = <N extends "storage" | "apps">(namespace: N, method: CapabilityMethodOf<N>, args: readonly unknown[]) =>
      active ? callCapability(commandRequestId, namespace, method, args, true) :
        Promise.reject(new PluginWorkerCapabilityError({ code: PluginWorkerErrorCodes.Terminated, message: "Setup ended." }));
    const context: PluginSetupContext = {};
    if (has("plugin.storage")) {
      const setupStorageCall = (method: CapabilityMethodOf<"storage">, args: readonly unknown[]) => call("storage", method, args);
      context.storage = { ...storageStubs(setupStorageCall), ...loadStateStub(setupStorageCall) };
    }
    if (PluginAppHandoffPermissions.every(has)) {
      context.apps = { chooseApp: request => call("apps", "chooseApp", [request]) as ReturnType<PluginAppsAPI["chooseApp"]> };
    }
    try {
      await onSetup(context);
      post({ kind: "commandSettled", commandRequestId, ok: true, value: undefined });
    } catch (error) {
      post({ kind: "commandSettled", commandRequestId, ok: false, error: toErrorPayload(error) });
    } finally {
      active = false;
      finishRequestCapabilities(commandRequestId);
      abortedCommands.delete(commandRequestId);
    }
  };

  const buildContext = (commandRequestId: number, isActive: () => boolean, input?: PluginCommandInput, readOnly = false,
    host?: PluginCommandContext["host"], addConnectionPoints?: true, handoff = false, offersWeb = false): PluginCommandContext => {
    const has = (permission: PluginPermission) => permissions.has(permission) &&
      !(readOnly && (permission === "document.write" || permission === "document.proposePatch"));
    const requirePermission = (permission: PluginPermission): void => {
      if (!has(permission)) {
        throw new PluginWorkerCapabilityError({
          code: "PLUGIN_PERMISSION_DENIED",
          message: `Plugin "${registration.manifest.id}" requires permission "${permission}".`
        });
      }
    };
    // `method` is typed against PLUGIN_WORKER_CAPABILITY_METHODS rather than being a bare `string`, so
    // the stub and the host bridge's allow-list are one list instead of two. This is the fix for the
    // real defect: `nameToStructure` and `structureFromSmiles` were added here, and to the in-process
    // host, and never to the map — so the bridge rejected both for every worker-routed plugin while
    // the compiler said nothing. Offering a method the host will not accept is now a type error.
    const call = <N extends PluginWorkerCapabilityNamespace>(
      namespace: N,
      method: CapabilityMethodOf<N>,
      args: readonly unknown[]
    ): Promise<unknown> => {
      const pinned = requestToolAborts.has(commandRequestId) && isPinnedRequestToolCapability(namespace, method);
      if (pinned && pendingRequestCapabilities.size >= PluginRequestLimits.pendingCapabilities) {
        return Promise.reject(new PluginWorkerCapabilityError({
          code: "limit", message: "Too many pending request capabilities."
        }));
      }
      return callCapability(commandRequestId, namespace, method, args, pinned);
    };

    const requestCall = async (namespace: PluginWorkerCapabilityNamespace, method: string, raw: unknown) => {
      if (!isActive() || abortedCommands.has(commandRequestId)) return pluginRequestFailure("cancelled", "The invocation ended.");
      const capability = getPluginRequestCapability(namespace, method)!;
      if (pendingRequestCapabilities.size >= PluginRequestLimits.pendingCapabilities) {
        return pluginRequestFailure("limit", "Too many pending request capabilities.");
      }
      const label = `${namespace}.${method}`;
      const parsed = capability.request.safeParse(raw);
      if (!parsed.success) return pluginRequestFailure(requestValidationCode(parsed.error), `Invalid ${label} arguments.`);
      if (!pluginRequestPermissions(namespace, method, parsed.data).every(has)) {
        return pluginRequestFailure("permission", `Permission denied for ${label}.`);
      }
      try {
        const value = await callCapability(commandRequestId, namespace, method, [parsed.data], true);
        const response = capability.result.safeParse(value);
        return response.success ? response.data :
          pluginRequestFailure(requestValidationCode(response.error), `Invalid ${label} result.`);
      } catch (error) {
        return error instanceof PluginWorkerCapabilityError && error.code === PluginWorkerErrorCodes.Terminated
          ? pluginRequestFailure("cancelled", "The invocation was cancelled.")
          : pluginRequestFailure("failed", `${label} could not be completed.`);
      }
    };

    const documents: PluginDocumentAPI = {
      ...(requestTools ? bindPluginRequestCapabilities("documents", has, (method, value) => requestCall("documents", method, value)) : {}),
      getActiveDocument: () => call("documents", "getActiveDocument", []) as ReturnType<PluginDocumentAPI["getActiveDocument"]>,
      proposePatch: (proposal) => call("documents", "proposePatch", [proposal]) as ReturnType<PluginDocumentAPI["proposePatch"]>,
      ...(has("document.write")
        ? {
            applyPatch: (patch: Parameters<NonNullable<PluginDocumentAPI["applyPatch"]>>[0]) =>
              call("documents", "applyPatch", [patch]) as ReturnType<NonNullable<PluginDocumentAPI["applyPatch"]>>,
            ...(supportsPluginTableInsertion(registration.manifest.apiVersion) ? {
              insertTable: (spec: Parameters<NonNullable<PluginDocumentAPI["insertTable"]>>[0]) =>
                call("documents", "insertTable", [spec]) as ReturnType<NonNullable<PluginDocumentAPI["insertTable"]>>
            } : {}),
            ...(addConnectionPoints === true ? {
              addConnectionPoints: (request: Parameters<NonNullable<PluginDocumentAPI["addConnectionPoints"]>>[0]) =>
                call("documents", "addConnectionPoints", [request]) as ReturnType<NonNullable<PluginDocumentAPI["addConnectionPoints"]>>
            } : {})
          }
        : {})
    };

    const storageCall = (method: CapabilityMethodOf<"storage">, args: readonly unknown[]) => call("storage", method, args);
    const storage: PluginStorage | undefined = has("plugin.storage")
      ? { ...storageStubs(storageCall), ...(requestToolAborts.has(commandRequestId) ? {} : loadStateStub(storageCall)) }
      : undefined;

    const selection: PluginSelectionAPI | undefined = has("selection.read")
      ? { getSelection: async () => freezeSelection(await call("selection", "getSelection", []) as
        Awaited<ReturnType<PluginSelectionAPI["getSelection"]>>) }
      : undefined;

    const overlays: PluginOverlaysAPI | undefined = has("ui.canvas")
      ? { setStatus: request => {
          requirePermission("ui.canvas");
          return call("overlays", "setStatus", [request]) as Promise<void>;
        }, setTranscript: request => {
          requirePermission("ui.canvas");
          return call("overlays", "setTranscript", [request]) as Promise<void>;
        }, setContent: request => {
          requirePermission("ui.canvas");
          if (request.prompt && Object.prototype.hasOwnProperty.call(request.prompt, "secondSelect") &&
              !supportsPluginSecondSelect(registration.manifest.apiVersion)) {
            throw new PluginWorkerCapabilityError({ code: PluginWorkerErrorCodes.MalformedMessage,
              message: "The second overlay select requires plugin API 0.1.33." });
          }
          return call("overlays", "setContent", [request]) as Promise<void>;
        }, open: request => {
          requirePermission("ui.canvas");
          return call("overlays", "open", [request]) as Promise<void>;
        },
        ...(offersWeb && readAttachmentPermissions.every(has) && supportsPluginWeb(registration.manifest.apiVersion)
          ? { readAttachment: request => callWeb("overlays", "readAttachment", [request], readAttachmentPermissions) as
            ReturnType<Required<PluginOverlaysAPI>["readAttachment"]> }
          : {}) }
      : undefined;
    const panels: PluginPanelAPI | undefined = has("ui.panel")
      ? { showReport: (panelId, report) => call("panels", "showReport", [panelId, report]) as ReturnType<PluginPanelAPI["showReport"]> }
      : undefined;

    const dialogs: PluginDialogsAPI | undefined = has("ui.panel")
      ? {
          // Keep this stub on the same typed capability map as the host bridge. Text prompting is
          // primarily for installed plugins, whose handlers always run here without DOM access; a
          // missing map entry would therefore make the API dead on arrival despite working in-process.
          promptText: (request) =>
            call("dialogs", "promptText", [request]) as ReturnType<PluginDialogsAPI["promptText"]>
        }
      : undefined;

    const images: PluginImagesAPI | undefined = has("image.read")
      ? {
          requestImage: (request) =>
            call("images", "requestImage", [request]) as ReturnType<PluginImagesAPI["requestImage"]>
        }
      : undefined;

    const recognition: PluginRecognitionAPI | undefined =
      has("image.read") && has("ml.inference") && has("model.load") && has("native.execute")
        ? {
            recognizeStructure: (image) =>
              call("recognition", "recognizeStructure", [image]) as ReturnType<
                PluginRecognitionAPI["recognizeStructure"]
              >
          }
        : undefined;

    const callAssistant = (method: CapabilityMethodOf<"assistant">, args: unknown[]): Promise<unknown> => {
      for (const permission of AssistantCapabilityPermissions) requirePermission(permission);
      return call("assistant", method, args);
    };
    const assistant: PluginAssistantAPI | undefined = AssistantCapabilityPermissions.every(has) ? {
      listTools: () => callAssistant("listTools", []) as ReturnType<PluginAssistantAPI["listTools"]>,
      callTool: r => callAssistant("callTool", [r]) as ReturnType<PluginAssistantAPI["callTool"]>,
      beginRequest: r => callAssistant("beginRequest", [r]) as ReturnType<PluginAssistantAPI["beginRequest"]>,
      endRequest: r => callAssistant("endRequest", [r]) as ReturnType<PluginAssistantAPI["endRequest"]>,
      createToolSession: r => {
        // Refused as 1.2.6 refuses: a rejected promise, never a throw. A missing or malformed request goes to the
        // host as before, which refuses it there.
        if (r !== null && typeof r === "object" && Object.prototype.hasOwnProperty.call(r, "tools") &&
            !supportsPluginAssistantLayoutTools(registration.manifest.apiVersion)) {
          return Promise.reject(new PluginWorkerCapabilityError({ code: PluginWorkerErrorCodes.MalformedMessage,
            message: "Limited assistant tool sessions require plugin API 0.1.33." }));
        }
        return callAssistant("createToolSession", [r]) as ReturnType<PluginAssistantAPI["createToolSession"]>;
      },
      closeToolSession: r => callAssistant("closeToolSession", [r]) as ReturnType<PluginAssistantAPI["closeToolSession"]>
    } : undefined;

    const callTools = (method: CapabilityMethodOf<"tools">, request: unknown): Promise<unknown> => {
      requirePermission("assistant.run");
      requirePermission("native.execute");
      if (method === "run" && !supportsPluginExtendedEfforts(registration.manifest.apiVersion) &&
          typeof request === "object" && request !== null && "effort" in request &&
          (request.effort === "xhigh" || request.effort === "max")) {
        throw new PluginWorkerCapabilityError({ code: PluginWorkerErrorCodes.MalformedMessage,
          message: `Effort "${request.effort}" requires plugin API 0.1.33.` });
      }
      const answer = call("tools", method, [request]);
      if ((method === "status" || method === "install") &&
          !supportsPluginModelCatalog(registration.manifest.apiVersion)) {
        return answer.then(value => {
          if (typeof value !== "object" || value === null || !("models" in value)) return value;
          const { models: _models, ...legacy } = value;
          return legacy;
        });
      }
      return answer;
    };
    // Declared and versioned: a plugin built for an older API never sees it, and the host re-checks both.
    const callWeb = (namespace: "web" | "overlays", method: string, args: readonly unknown[],
      required: readonly PluginPermission[] = ["network.fetch"]): Promise<unknown> => {
      if (!isActive() || abortedCommands.has(commandRequestId)) return Promise.reject(webCancelled());
      for (const permission of required) requirePermission(permission);
      return call(namespace, method as CapabilityMethodOf<"web" | "overlays">, args);
    };
    const web: PluginWebAPI | undefined = offersWeb && has("network.fetch") && supportsPluginWeb(registration.manifest.apiVersion)
      ? {
          status: request => callWeb("web", "status", [request]) as ReturnType<PluginWebAPI["status"]>,
          request: request => callWeb("web", "request", [request]) as ReturnType<PluginWebAPI["request"]>,
          poll: request => callWeb("web", "poll", [request]) as ReturnType<PluginWebAPI["poll"]>,
          cancel: request => callWeb("web", "cancel", [request]) as ReturnType<PluginWebAPI["cancel"]>,
          signOut: request => callWeb("web", "signOut", [request]) as ReturnType<PluginWebAPI["signOut"]>,
          openPage: request => callWeb("web", "openPage", [request]) as ReturnType<PluginWebAPI["openPage"]>
        }
      : undefined;
    const tools: PluginToolsAPI | undefined = has("assistant.run") && has("native.execute")
      ? {
          status: (request) => callTools("status", request) as ReturnType<PluginToolsAPI["status"]>,
          install: (request) => callTools("install", request) as ReturnType<PluginToolsAPI["install"]>,
          signIn: (request) => callTools("signIn", request) as ReturnType<PluginToolsAPI["signIn"]>,
          signInPoll: (request) => callTools("signInPoll", request) as ReturnType<PluginToolsAPI["signInPoll"]>,
          signInCancel: (request) => callTools("signInCancel", request) as ReturnType<PluginToolsAPI["signInCancel"]>,
          run: (request) => callTools("run", request) as ReturnType<PluginToolsAPI["run"]>,
          poll: (request) => callTools("poll", request) as ReturnType<PluginToolsAPI["poll"]>,
          cancel: (request) => callTools("cancel", request) as ReturnType<PluginToolsAPI["cancel"]>,
          clearConversation: (request) =>
            callTools("clearConversation", request) as ReturnType<PluginToolsAPI["clearConversation"]>
        }
      : undefined;

    const callApp = async <Method extends CapabilityMethodOf<"apps">>(
      method: Method,
      request: Parameters<Required<PluginAppsAPI>[Method]>[0]
    ): Promise<Awaited<ReturnType<Required<PluginAppsAPI>[Method]>>> => {
      for (const permission of PluginAppHandoffPermissions) requirePermission(permission);
      if (!isActive()) {
        throw new PluginWorkerCapabilityError({
          code: PluginWorkerErrorCodes.NoActiveCommand, message: "App handoff requires an active plugin command."
        });
      }
      const schema = PluginAppHandoffSchemas[method];
      let parsed;
      try {
        parsed = schema.request.safeParse(request);
      } catch {
        // Accessors on a plugin-owned object may throw before Zod can return an issue.
      }
      if (!parsed?.success) {
        // The host must see the refusal even if the command catches it. Null is invalid for
        // every handoff method and avoids copying a potentially oversized or uncloneable input.
        await call("apps", method, [null]).catch(() => {});
        throw new PluginWorkerCapabilityError({
          code: PluginWorkerErrorCodes.MalformedMessage,
          message: `Invalid apps.${method} request: ${parsed?.error.issues[0]?.message ?? "Could not read the request fields."}`
        });
      }
      const result = schema.result.safeParse(await call("apps", method, [parsed.data]));
      if (!result.success) {
        throw new PluginWorkerCapabilityError({
          code: PluginWorkerErrorCodes.MalformedMessage, message: `Invalid apps.${method} result.`
        });
      }
      return result.data as Awaited<ReturnType<Required<PluginAppsAPI>[Method]>>;
    };
    const apps: PluginAppsAPI | undefined = handoff && PluginAppHandoffPermissions.every(has)
      ? {
          chooseApp: request => callApp("chooseApp", request),
          status: request => callApp("status", request),
          sendFile: request => callApp("sendFile", request),
          runCompanion: ((request: Parameters<PluginAppsAPI["runCompanion"]>[0]) =>
            callApp("runCompanion", request)) as PluginAppsAPI["runCompanion"],
          openCompanionOutput: request => callApp("openCompanionOutput", request)
        }
      : undefined;

    // Gated on the permission alone, exactly like the others. The host still decides whether it can
    // actually serve the call: a host with no chemistry engine resolves the stub's request with
    // `available: false` rather than the plugin having to guess from the capability's presence.
    const chemistry: PluginChemistryAPI | undefined = has("chemistry.compute")
      ? {
          ...(requestTools ? bindPluginRequestCapabilities("chemistry", has, (method, value) => requestCall("chemistry", method, value)) : {}),
          properties: request => call("chemistry", "properties", [request]) as ReturnType<NonNullable<PluginChemistryAPI["properties"]>>,
          embed3d: request => call("chemistry", "embed3d", [request]) as ReturnType<NonNullable<PluginChemistryAPI["embed3d"]>>,
          minimize3d: request => call("chemistry", "minimize3d", [request]) as ReturnType<NonNullable<PluginChemistryAPI["minimize3d"]>>,
          flatten3d: request => call("chemistry", "flatten3d", [request]) as ReturnType<NonNullable<PluginChemistryAPI["flatten3d"]>>,
          ...(has("selection.read") ? {
            handoffGraph: (request: Parameters<NonNullable<PluginChemistryAPI["handoffGraph"]>>[0]) =>
              call("chemistry", "handoffGraph", [request]) as ReturnType<NonNullable<PluginChemistryAPI["handoffGraph"]>>,
            suggestConnectionPoints: (request: Parameters<NonNullable<PluginChemistryAPI["suggestConnectionPoints"]>>[0]) =>
              call("chemistry", "suggestConnectionPoints", [request]) as ReturnType<NonNullable<PluginChemistryAPI["suggestConnectionPoints"]>>
          } : {}),
          isotopeEnvelope: (request) =>
            call("chemistry", "isotopeEnvelope", [request]) as ReturnType<PluginChemistryAPI["isotopeEnvelope"]>,
          // Present in the stub for the same reason: a worker-routed plugin must see the same shape
          // an in-process one does, or the two paths disagree about what this host can do — which is
          // why `nameToStructure` carries the SAME extra condition the host applies. It spawns a JVM
          // on the desktop, so it needs `native.execute` as well as `chemistry.compute`; offering the
          // stub without it would put a method on the context that the host would then refuse.
          ...(has("native.execute")
            ? {
                nameToStructure: (request: Parameters<NonNullable<PluginChemistryAPI["nameToStructure"]>>[0]) =>
                  call("chemistry", "nameToStructure", [request]) as ReturnType<
                    NonNullable<PluginChemistryAPI["nameToStructure"]>
                  >
              }
            : {}),
          // Structure → name also invokes a local engine, but the host reads a molecule from the
          // current selection instead of accepting plugin-supplied SMILES. Match the host's three
          // permission gates exactly so installed-worker and in-process contexts have the same shape.
          ...(has("native.execute") && has("selection.read")
            ? {
                structureToName: (request: Parameters<NonNullable<PluginChemistryAPI["structureToName"]>>[0]) =>
                  call("chemistry", "structureToName", [request]) as ReturnType<
                    NonNullable<PluginChemistryAPI["structureToName"]>
                  >
              }
            : {}),
          // Same rule as the host: this one lays out against the active document, so it needs
          // `document.read` too. Keeping the two conditions identical is what keeps the in-process and
          // worker paths agreeing about what the host offers.
          ...(has("document.read")
            ? {
                structureFromSmiles: (
                  request: Parameters<NonNullable<PluginChemistryAPI["structureFromSmiles"]>>[0]
                ) =>
                  call("chemistry", "structureFromSmiles", [request]) as ReturnType<
                    NonNullable<PluginChemistryAPI["structureFromSmiles"]>
                  >
              }
            : {})
        }
      : undefined;

    const analysis: PluginAnalysisAPI | undefined = has("analysis.write")
      ? ({
          write: (input: unknown) => call("analysis", "write", [input]),
          list: (query: unknown) => call("analysis", "list", [query]),
          getLatest: (query: unknown) => call("analysis", "getLatest", [query])
        } as unknown as PluginAnalysisAPI)
      : undefined;

    return {
      ...(input === undefined ? {} : { input }),
      plugin: {
        id: registration.manifest.id,
        name: registration.manifest.name,
        version: registration.manifest.version,
        permissions: registration.manifest.permissions
      },
      documents,
      tools,
      ...(web ? { web } : {}),
      ...(apps ? { apps } : {}),
      assistant,
      storage,
      selection,
      panels,
      overlays,
      dialogs,
      images,
      recognition,
      analysis,
      chemistry,
      ...(requestTools && has("document.read") ? {
        depiction: bindPluginRequestCapabilities("depiction", has, (method, value) => requestCall("depiction", method, value)) as PluginCommandContext["depiction"],
        ...(has("selection.read") ? {
          requests: bindPluginRequestCapabilities("requests", has, (method, value) => requestCall("requests", method, value)) as PluginCommandContext["requests"],
          toolSessions: bindPluginRequestCapabilities("toolSessions", has, (method, value) => requestCall("toolSessions", method, value)) as PluginCommandContext["toolSessions"]
        } : {})
      } : {}),
      ...(host && { host: Object.freeze(host) }),
      hasPermission: has,
      requirePermission
    };
  };

  const toolAborts = new Map<number, AbortController>();
  const invoke = ({ commandRequestId, host, ...message }: Extract<HostToWorkerMessage, { kind: "invokeCommand" | "invokeAssistantTool" }>): void => {
    const tool: PluginAssistantToolCall | undefined = message.kind === "invokeAssistantTool"
      ? { sessionId: message.sessionId, name: message.name, input: message.input }
      : undefined;
    const commandId = message.kind === "invokeCommand" ? message.commandId : message.name;
    const handoff = message.kind === "invokeCommand" || message.assistantHandoff === true;
    const controller = new AbortController();
    let active = true;
    if (tool) toolAborts.set(commandRequestId, controller);
    const handler = tool ? registration.onAssistantToolCall &&
      ((context: PluginCommandContext) => {
        controller.signal.throwIfAborted();
        return registration.onAssistantToolCall!(context, tool, controller.signal);
      })
      : registration.commandHandlers[commandId];
    if (!handler) {
      toolAborts.delete(commandRequestId);
      post({
        kind: "commandSettled",
        commandRequestId,
        ok: false,
        error: { code: PluginWorkerErrorCodes.UnknownCommand, message: tool
          ? "This plugin worker registered no assistant tool handler."
          : `Command "${commandId}" has no handler in this plugin worker.` }
      });
      return;
    }
    // Defer to a microtask so a synchronous throw is captured as a rejection, mirroring the host.
    Promise.resolve()
      .then(() => handler(buildContext(commandRequestId, () => active && !controller.signal.aborted,
        message.kind === "invokeCommand" ? message.input : undefined, false, host,
        message.kind === "invokeCommand" ? message.addConnectionPoints : undefined, handoff, message.web === true)))
      .then(
        (value) => {
          active = false;
          finishRequestCapabilities(commandRequestId);
          toolAborts.delete(commandRequestId);
          if (abortedCommands.has(commandRequestId)) {
            abortedCommands.delete(commandRequestId);
            if (!tool) return; // normal commands already settled locally on abort
          }
          if (tool && controller.signal.aborted) {
            post({ kind: "commandSettled", commandRequestId, ok: false,
              error: { code: PluginWorkerErrorCodes.Terminated, message: "Assistant tool was aborted." } });
            return;
          }
          try {
            post({ kind: "commandSettled", commandRequestId, ok: true, value: handoff ? boundHandoffCommandResult(value) : value });
          } catch (error) {
            // `postMessage` synchronously throws DataCloneError for functions, symbols, and other
            // non-cloneable results. Report a clone-safe failure so the host invocation rejects
            // instead of waiting forever for a settlement that could never cross the boundary.
            post({
              kind: "commandSettled",
              commandRequestId,
              ok: false,
              error: {
                code: PluginWorkerErrorCodes.UncloneableResult,
                message:
                  error instanceof Error && error.message
                    ? `Plugin command result could not be serialized: ${error.message}`
                    : "Plugin command result could not be serialized."
              }
            });
          }
        },
        (error: unknown) => {
          active = false;
          finishRequestCapabilities(commandRequestId);
          toolAborts.delete(commandRequestId);
          if (abortedCommands.has(commandRequestId)) {
            abortedCommands.delete(commandRequestId);
            if (!tool) return;
          }
          const payload = toErrorPayload(error);
          if (handoff) payload.message = boundedHandoffText(payload.message) || "Command failed.";
          post({ kind: "commandSettled", commandRequestId, ok: false, error: payload });
        }
      );
  };

  const invokeTool = async ({ commandRequestId, call, readOnly, host }: Extract<HostToWorkerMessage, { kind: "invokeTool" }>) => {
    const settle = (result: PluginToolCallResult) =>
      post({ kind: "toolCallSettled", commandRequestId, result });
    const handler = registration.onToolCall;
    if (!requestTools || !handler) {
      settle(pluginRequestFailure("missingHandler", "This worker registered no request tool handler."));
      return;
    }
    if (requestToolAborts.has(commandRequestId)) return;
    if (requestToolAborts.size >= PluginRequestLimits.pendingToolCalls) {
      settle(pluginRequestFailure("limit", "Too many pending tool calls."));
      return;
    }
    const parsed = PluginToolCallSchema.safeParse(call);
    if (!parsed.success) {
      settle(pluginRequestFailure(requestValidationCode(parsed.error), "Invalid tool call."));
      return;
    }
    const controller = new AbortController();
    let active = true;
    requestToolAborts.set(commandRequestId, controller);
    try {
      const value = await handler(buildContext(commandRequestId, () => active && !controller.signal.aborted, undefined, readOnly, host), parsed.data, controller.signal);
      if (controller.signal.aborted) {
        settle(pluginRequestFailure("cancelled", "The tool call was cancelled."));
      } else {
        const response = PluginToolCallResultSchema.safeParse(value);
        settle(response.success ? response.data :
          pluginRequestFailure(requestValidationCode(response.error), "Invalid tool call result."));
      }
    } catch {
      settle(controller.signal.aborted ? pluginRequestFailure("cancelled", "The tool call was cancelled.") :
        pluginRequestFailure("failed", "The tool handler failed."));
    } finally {
      active = false;
      finishRequestCapabilities(commandRequestId);
      requestToolAborts.delete(commandRequestId);
      abortedCommands.delete(commandRequestId);
    }
  };

  const notifyDocumentChanged = async ({ notificationId, event }: Extract<HostToWorkerMessage, { kind: "activeDocumentChanged" }>) => {
    const settle = (result: PluginRequestResult<null>) => post({ kind: "activeDocumentChangedSettled", notificationId, result });
    const handler = registration.onActiveDocumentChanged;
    if (!requestTools || !handler) {
      settle(pluginRequestFailure("missingHandler", "This worker registered no document-change handler."));
      return;
    }
    if (!has("document.read")) {
      settle(pluginRequestFailure("permission", "Document changes require document.read."));
      return;
    }
    const parsed = PluginActiveDocumentChangedSchema.safeParse(event);
    if (!parsed.success) {
      settle(pluginRequestFailure(requestValidationCode(parsed.error), "Invalid document change."));
      return;
    }
    try {
      await handler(parsed.data);
      settle({ ok: true, value: null });
    } catch {
      settle(pluginRequestFailure("failed", "The document-change handler failed."));
    }
  };

  const handle = (message: HostToWorkerMessage): void => {
    switch (message.kind) {
      case "invokeSetup":
        void invokeSetup(message.commandRequestId);
        return;
      case "invokeTool":
        void invokeTool(message);
        return;
      case "activeDocumentChanged":
        void notifyDocumentChanged(message);
        return;
      case "invokeAssistantTool":
      case "invokeCommand":
        invoke(message);
        return;
      case "capabilityResult": {
        const pending = pendingCapabilities.get(message.requestId);
        if (!pending) {
          return; // unknown / superseded / already-settled id
        }
        pendingCapabilities.delete(message.requestId);
        pendingRequestCapabilities.delete(message.requestId);
        if (message.ok) {
          if (pending.webCall === "request") {
            post({ kind: "webHandleReceived", commandRequestId: pending.commandRequestId, requestId: message.requestId });
          }
          pending.resolve(message.value);
        } else {
          pending.reject(new PluginWorkerCapabilityError(message.error));
        }
        return;
      }
      case "panelClosed":
        registration.onPanelClosed?.(message.panelId);
        return;
      case "abort":
        requestToolAborts.get(message.commandRequestId)?.abort();
        toolAborts.get(message.commandRequestId)?.abort();
        toolAborts.delete(message.commandRequestId);
        rememberAbortedCommand(message.commandRequestId);
        // Reject any capability calls still in flight for this command so the handler unwinds.
        for (const [requestId, pending] of pendingCapabilities) {
          if (pending.commandRequestId !== message.commandRequestId) {
            continue;
          }
          pending.reject(pending.webCall ? webCancelled()
            : new PluginWorkerCapabilityError({ code: PluginWorkerErrorCodes.Terminated, message: "Command was aborted." }));
          pendingCapabilities.delete(requestId);
          pendingRequestCapabilities.delete(requestId);
        }
        return;
    }
  };

  endpoint.addEventListener("message", (event: { data: unknown }) => {
    const message = asHostToWorkerMessage(event.data);
    if (!message) {
      return; // not a protocol frame: drop it rather than throwing inside the message listener
    }
    handle(message);
  });

  // Announce readiness last, so the listener is attached before the host can send an invocation.
  post({ kind: "ready", protocolVersion: PLUGIN_WORKER_PROTOCOL_VERSION, apiVersion: registration.manifest.apiVersion,
    hasAssistantToolHandler: typeof registration.onAssistantToolCall === "function",
    ...(onSetup ? { hasSetupHandler: true } : {}),
    ...(requestTools ? { features: {
      requestCapabilities: true,
      ...(typeof registration.onToolCall === "function" ? { toolCalls: true } : {}),
      ...(has("document.read") && typeof registration.onActiveDocumentChanged === "function" ? { activeDocumentChanged: true } : {})
    } } : {}) });
}

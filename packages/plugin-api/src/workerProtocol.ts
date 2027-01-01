/**
 * Versioned message protocol for running a bundled plugin's *execution* inside a per-plugin Web
 * Worker while its whole capability contract (selection / analysis / storage / panels /
 * active-document) crosses the worker boundary as async request/response messages (ADR-0029, M34).
 *
 * Design: one discriminated-union envelope per direction, keyed by `kind`. Correlation ids are
 * monotonic integers minted by the sender of a request; a matching response echoes the id. Every
 * payload is plain, structured-clone-safe data — never a framework object or a live reference — which
 * is exactly what makes the boundary possible (the capability API is already fully async + data-only).
 *
 * This module is framework-neutral (no React, no DOM assumptions beyond a message port) so it can live
 * behind the single `@chemdraft/plugin-api` SDK import that a plugin already uses; the worker-side
 * runtime ({@link runPluginWorker}) and the desktop-side bridge both speak this protocol.
 */

import { PluginApiVersion, PluginCommandInputSchema, PluginHostIdentitySchema, type PluginCommandInput, type PluginHostIdentity } from "./index";
import type { PluginAppsAPI } from "./index";
import type { PluginWebAPI } from "./webAccess";
import { pluginRequestMethods, type PluginActiveDocumentChanged, type PluginToolCall, type PluginToolCallResult } from "./requestCapabilities";
import type { PluginRequestResult } from "./requestSchemas";
import { pluginRefusalFields, type PluginRefusalDetails } from "./refusal";

/**
 * Protocol wire version. Bumped only on a breaking change to the message shapes below. The worker
 * announces it on startup and the host rejects a mismatch loudly rather than half-loading (M34
 * acceptance #5). It is intentionally separate from a plugin's semantic {@link PluginApiVersion}.
 */
/*
 * Deliberately NOT bumped when a capability method is added. Adding a method to a namespace is
 * additive: a worker built against an older SDK simply never calls it, and every message shape below
 * is unchanged. Bumping would make the host reject those workers outright, turning a compatible
 * difference into a hard failure. What the growth of the map DOES require is that an unknown method
 * be reported as "this host does not offer it" rather than "not granted" — see
 * `PLUGIN_WORKER_UNKNOWN_CAPABILITY_METHOD` below.
 */
export const PLUGIN_WORKER_PROTOCOL_VERSION = 1 as const;

/** The capability namespaces a plugin can reach across the boundary — one per capability object on
 *  {@link PluginCommandContext}. `documents` is always present on the context but its methods gate
 *  internally on `document.read` / `document.proposePatch`; `applyPatch` is present only with
 *  `document.write`. */
export type PluginWorkerCapabilityNamespace =
  | "selection"
  | "analysis"
  | "storage"
  | "panels"
  | "overlays"
  | "documents"
  | "chemistry"
  | "dialogs"
  | "images"
  | "recognition"
  | "tools"
  | "web"
  | "apps"
  | "requests"
  | "toolSessions"
  | "depiction"
  | "assistant";

/**
 * The methods each namespace exposes. The host bridge validates an incoming request against this map
 * and rejects anything else, so a worker can never invoke an arbitrary property on a capability.
 *
 * THIS MAP IS THE SOURCE OF TRUTH FOR THE WORKER-SIDE STUB TOO — see the typed `call` helper in
 * `workerRuntime.ts`. It used to be a second, hand-maintained list, and the two drifted apart exactly
 * as you would expect: `nameToStructure` (API 0.1.1) and `structureFromSmiles` (API 0.1.2) were each
 * added to the stub and to the in-process host and never here, so both shipped methods were rejected
 * with `UnknownCapabilityMethod` for every worker-routed plugin — which is every installed plugin.
 * `git show` on both feature commits against this file returns empty. No test caught it because
 * `typeof Worker === "undefined"` under vitest, so the bundled plugin falls to the in-process branch
 * and the bridge is never exercised; the round-trip tests added alongside this fix use the
 * linked-endpoint harness instead.
 */
// `satisfies`, NOT a type annotation. Writing `: Readonly<Record<Namespace, readonly string[]>>` here
// widens every entry to `string[]`, which silently defeats `CapabilityMethodOf` below — it resolves to
// `string` and accepts anything. `satisfies` keeps the literal types while still checking that every
// namespace is covered. Verified by reverting the chemistry row to its old value and confirming the
// worker stub then fails to compile.
export const PLUGIN_WORKER_CAPABILITY_METHODS = {
  selection: ["getSelection"],
  analysis: ["write", "list", "getLatest"],
  storage: ["get", "set", "delete", "listKeys", "loadState"],
  documents: ["getActiveDocument", "proposePatch", "applyPatch", "insertTable", "addConnectionPoints", ...pluginRequestMethods("documents")],
  panels: ["showReport"],
  overlays: ["setStatus", "setTranscript", "setContent", "open", "readAttachment"],
  chemistry: ["properties", "isotopeEnvelope", "nameToStructure", "structureFromSmiles", "structureToName", "embed3d", "minimize3d", "flatten3d",
    "handoffGraph", "suggestConnectionPoints",
    ...pluginRequestMethods("chemistry")],
  dialogs: ["promptText"],
  images: ["requestImage"],
  recognition: ["recognizeStructure"],
  tools: ["status", "install", "signIn", "signInPoll", "signInCancel", "run", "poll", "cancel", "clearConversation"],
  web: ["status", "request", "poll", "cancel", "signOut", "openPage"] satisfies readonly (keyof PluginWebAPI)[],
  apps: ["chooseApp", "status", "sendFile", "runCompanion", "openCompanionOutput"] satisfies readonly (keyof PluginAppsAPI)[],
  requests: pluginRequestMethods("requests"),
  toolSessions: pluginRequestMethods("toolSessions"),
  depiction: pluginRequestMethods("depiction"),
  assistant: ["listTools", "callTool", "beginRequest", "endRequest", "createToolSession", "closeToolSession"]
} as const satisfies Readonly<Record<PluginWorkerCapabilityNamespace, readonly string[]>>;

/**
 * The method names one namespace accepts, as a union.
 *
 * `workerRuntime`'s `call` is typed with this, so the worker-side stub cannot offer a plugin a method
 * the host bridge will reject — the condition that made two shipped SDK capabilities dead on arrival.
 */
export type CapabilityMethodOf<N extends PluginWorkerCapabilityNamespace> =
  (typeof PLUGIN_WORKER_CAPABILITY_METHODS)[N][number];

/** A serializable error crossing the boundary in either direction. Errors never travel as `Error`
 *  instances (not reliably cloneable); they are normalized to `{ code, message }`, plus the optional
 *  refusal fields below when the host refused for a specific reason. */
export interface PluginWorkerErrorPayload {
  code: string;
  message: string;
  /** API 0.1.27: stable snake_case reason, e.g. `hydrogen_count_unrepresentable` (see `PluginRefusalFields`). */
  reason?: string;
  /** API 0.1.27: what the refusal is about, e.g. `{ moleculeId, atomId, element, hydrogenCount }`. */
  details?: PluginRefusalDetails;
}

export interface PluginWorkerFeatures {
  requestCapabilities?: true;
  toolCalls?: true;
  activeDocumentChanged?: true;
}

/** worker → host messages. */
export type WorkerToHostMessage =
  | { kind: "ready"; protocolVersion: number; apiVersion: string; hasAssistantToolHandler?: boolean; hasSetupHandler?: true; features?: PluginWorkerFeatures }
  | {
      kind: "capabilityRequest";
      requestId: number;
      /** The command invocation this capability call belongs to; the host routes it to that
       *  invocation's real, permission-gated context. */
      commandRequestId: number;
      namespace: PluginWorkerCapabilityNamespace;
      method: string;
      args: readonly unknown[];
    }
  /** The worker received the id `web.request` answered with, so a command that ends now no longer owns a request
   * the plugin never saw. */
  | { kind: "webHandleReceived"; commandRequestId: number; requestId: number }
  | { kind: "commandSettled"; commandRequestId: number; ok: true; value: unknown }
  | { kind: "commandSettled"; commandRequestId: number; ok: false; error: PluginWorkerErrorPayload }
  | { kind: "toolCallSettled"; commandRequestId: number; result: PluginToolCallResult }
  | { kind: "activeDocumentChangedSettled"; notificationId: number; result: PluginRequestResult<null> };

/** host → worker messages. */
export type HostToWorkerMessage =
  | { kind: "invokeSetup"; commandRequestId: number }
  | { kind: "invokeAssistantTool"; commandRequestId: number; sessionId: string; name: string; input: unknown; host?: PluginHostIdentity; assistantHandoff?: true; web?: true }
  | { kind: "invokeTool"; commandRequestId: number; call: PluginToolCall; readOnly?: true; host?: PluginHostIdentity }
  | { kind: "activeDocumentChanged"; notificationId: number; event: PluginActiveDocumentChanged }
  | { kind: "invokeCommand"; commandRequestId: number; commandId: string; input?: PluginCommandInput; host?: PluginHostIdentity; addConnectionPoints?: true; web?: true }
  | { kind: "capabilityResult"; requestId: number; ok: true; value: unknown }
  | { kind: "capabilityResult"; requestId: number; ok: false; error: PluginWorkerErrorPayload }
  /** Reverse signal: a contributed panel closed (ADR-0012) so the plugin can cancel in-flight work. */
  | { kind: "panelClosed"; panelId: string }
  /** Reverse signal: cancel an invocation's capabilities and signal its handler. Normal commands
   * suppress late settlement; tool calls acknowledge when the handler finishes. */
  | { kind: "abort"; commandRequestId: number };

/** Stable error codes emitted by the boundary itself (as opposed to a plugin's own error payloads). */
export const PluginWorkerErrorCodes = {
  /** A capability the plugin's manifest does not grant was requested; the bridge refuses it. */
  CapabilityNotGranted: "PLUGIN_WORKER_CAPABILITY_NOT_GRANTED",
  /** A request named a method not in {@link PLUGIN_WORKER_CAPABILITY_METHODS}. */
  UnknownCapabilityMethod: "PLUGIN_WORKER_UNKNOWN_CAPABILITY_METHOD",
  /** A capability request arrived for a command that is not (or no longer) active. */
  NoActiveCommand: "PLUGIN_WORKER_NO_ACTIVE_COMMAND",
  /** The invoked command id has no handler registered in the worker. */
  UnknownCommand: "PLUGIN_WORKER_UNKNOWN_COMMAND",
  /** The worker was terminated (or aborted) before the command settled. */
  Terminated: "PLUGIN_WORKER_TERMINATED",
  /** A command returned a value that cannot cross the structured-clone boundary. */
  UncloneableResult: "PLUGIN_WORKER_UNCLONEABLE_RESULT",
  /** The startup handshake failed a version check. */
  VersionMismatch: "PLUGIN_WORKER_VERSION_MISMATCH",
  /** The worker thread crashed. */
  WorkerCrashed: "PLUGIN_WORKER_CRASHED",
  /** A message crossing the boundary did not match the protocol shape and was refused. */
  MalformedMessage: "PLUGIN_WORKER_MALFORMED_MESSAGE"
} as const;

/** Ordinary worker capabilities that the host can bind to a request's document instance. */
export function isPinnedRequestToolCapability(namespace: string, method: string): boolean {
  return (namespace === "documents" && ["getActiveDocument", "applyPatch", "insertTable"].includes(method)) ||
    (namespace === "selection" && method === "getSelection");
}

/**
 * Normalize an arbitrary value into a usable error payload.
 *
 * A malformed failure message must still settle the waiting promise: constructing an error from a
 * missing/!string `message` used to throw *before* the rejection ran, stranding the caller forever.
 * Anything unrecognizable degrades to a {@link PluginWorkerErrorCodes.MalformedMessage} payload.
 */
export function toPluginWorkerErrorPayload(value: unknown): PluginWorkerErrorPayload {
  const candidate = typeof value === "object" && value !== null ? (value as Partial<PluginWorkerErrorPayload>) : undefined;
  const code = typeof candidate?.code === "string" && candidate.code.length > 0 ? candidate.code : PluginWorkerErrorCodes.MalformedMessage;
  const message =
    typeof candidate?.message === "string" && candidate.message.length > 0
      ? candidate.message
      : "The plugin worker boundary reported a failure with no usable message.";
  return { code, message, ...pluginRefusalFields(candidate) };
}

/**
 * Structurally validate a host → worker message before the runtime acts on it.
 *
 * `event.data` is attacker-shaped in principle and host-bug-shaped in practice; dereferencing
 * `message.kind` on a `null`/primitive payload throws inside the worker's message listener, which
 * surfaces as an opaque worker error rather than an ignored bad frame. Returns `undefined` for
 * anything that is not a well-formed message so the caller can drop it deliberately.
 */
export function asHostToWorkerMessage(data: unknown): HostToWorkerMessage | undefined {
  if (typeof data !== "object" || data === null) {
    return undefined;
  }
  const message = data as { kind?: unknown; [key: string]: unknown };
  const isIndex = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);
  const isCorrelationId = (value: unknown): value is number => isIndex(value) && Number.isSafeInteger(value) && value > 0;
  const withHost = () => {
    const { host, ...rest } = message;
    const candidate = host && typeof host === "object" && !Array.isArray(host)
      ? host as Record<string, unknown> : undefined;
    const parsed = PluginHostIdentitySchema.safeParse({ name: candidate?.name, version: candidate?.version });
    return { ...rest, ...(parsed.success ? { host: parsed.data } : {}) } as unknown as HostToWorkerMessage;
  };
  switch (message.kind) {
    case "invokeSetup":
      return isCorrelationId(message.commandRequestId) ? { kind: "invokeSetup", commandRequestId: message.commandRequestId } : undefined;
    case "invokeTool":
      return isCorrelationId(message.commandRequestId) ? withHost() : undefined;
    case "activeDocumentChanged":
      return isCorrelationId(message.notificationId) ? message as unknown as HostToWorkerMessage : undefined;
    case "invokeAssistantTool":
      return isCorrelationId(message.commandRequestId) && typeof message.sessionId === "string" && typeof message.name === "string"
        && (message.web === undefined || message.web === true)
        && (message.assistantHandoff === undefined || message.assistantHandoff === true)
        ? withHost() : undefined;
    case "invokeCommand":
      return isIndex(message.commandRequestId) && typeof message.commandId === "string"
        && (message.input === undefined || PluginCommandInputSchema.safeParse(message.input).success)
        && (message.web === undefined || message.web === true)
        && (message.addConnectionPoints === undefined || message.addConnectionPoints === true)
        ? withHost()
        : undefined;
    case "capabilityResult": {
      if (!isIndex(message.requestId) || typeof message.ok !== "boolean") {
        return undefined;
      }
      // A failure frame is accepted even when `error` is malformed; the payload is normalized by
      // `toPluginWorkerErrorPayload` so the pending capability always settles.
      return message as unknown as HostToWorkerMessage;
    }
    case "panelClosed":
      return typeof message.panelId === "string" ? (message as unknown as HostToWorkerMessage) : undefined;
    case "abort":
      return isIndex(message.commandRequestId) ? (message as unknown as HostToWorkerMessage) : undefined;
    default:
      return undefined;
  }
}

/** A minimal message-port shape both a real worker global scope and a real main-thread `Worker`
 *  satisfy structurally (both have `postMessage` + `addEventListener("message")`). Kept here so the
 *  worker runtime and the desktop bridge — and their tests — share one transport contract. */
export interface PluginWorkerEndpoint {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener?(type: "message", listener: (event: { data: unknown }) => void): void;
}

/** The main-thread handle the bridge drives: a message port that can also surface errors and be torn
 *  down. A real `Worker` satisfies this; tests supply a linked fake. */
export interface PluginWorkerHandle extends PluginWorkerEndpoint {
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(type: "messageerror", listener: (event: unknown) => void): void;
  terminate(): void;
}

interface Semver {
  major: number;
  minor: number;
  patch: number;
}

function parseSemver(value: string): Semver | undefined {
  const core = value.trim().split(/[-+]/, 1)[0];
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(core);
  if (!match) {
    return undefined;
  }
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function compareSemver(a: Semver, b: Semver): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/** Whether the declared range starts at 0.1.`patch` or later. Exact, caret and tilde ranges have the same lower
 * bound as in the compatibility check below. */
function declaresAtLeast(declaredRange: string, patch: number): boolean {
  const minimum = parseSemver(declaredRange.trim().replace(/^[~^]/, ""));
  return minimum !== undefined && compareSemver(minimum, { major: 0, minor: 1, patch }) >= 0;
}

/** Whether the declared API range starts at or after the introduction of documents.insertTable. */
export function supportsPluginTableInsertion(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 18);
}

/** The first SDK release whose workers can opt into request-bound tools. */
export function supportsPluginRequestTools(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 26);
}

/** The first SDK release whose request error schema accepts the optional `reason` and `details`
 * refusal fields. An older worker validates request results strictly, so a host sends them only to
 * a plugin whose declared range starts here. */
export function supportsPluginRefusalFields(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 27);
}

/** Web access (`context.web`, `overlays.readAttachment`, the manifest's `webAccess`) belongs to 0.1.34. */
export function supportsPluginWeb(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 34);
}

/** Whether the declared API knows the browser sign-in result (`method: "browser"`, `signInId`). An older
 * plugin validates tools.signIn strictly, so it gets the older result shape. */
export function supportsPluginBrowserSignIn(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 32);
}

/** Whether the declared API has `storage.loadState`. A plugin declaring this much loads only on a host that
 * answers it. The worker leaves it out of `onToolCall`, where the host allows request capabilities only. */
export function supportsPluginStorageLoadState(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 32);
}

/** The second overlay select belongs to 0.1.33, after the 1.2.6 contract. */
export function supportsPluginSecondSelect(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 33);
}

/** The xhigh and max external-tool efforts belong to 0.1.33. */
export function supportsPluginExtendedEfforts(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 33);
}

/** Only a 0.1.33 plugin's strict status schema may receive the model catalog. */
export function supportsPluginModelCatalog(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 33);
}

/** Limited assistant sessions and exact layout tools belong to 0.1.33. */
export function supportsPluginAssistantLayoutTools(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 33);
}

/** Whether the plugin opted into the command's drawn atom selection. */
export function supportsPluginHandoffSelection(declaredRange: string): boolean {
  return declaresAtLeast(declaredRange, 29);
}

/**
 * Pragmatic compatibility check for the worker startup handshake: does the host's concrete
 * {@link PluginApiVersion} satisfy the range a plugin declares in its manifest `apiVersion`? Supports
 * an exact version, a caret range (`^`), or a tilde range (`~`) — the forms the repository's manifests
 * actually use (`^0.1.0`). It is deliberately a small, dependency-free subset of semver, and it is a
 * *new* check specific to the worker boundary: manifest registration in the host still does not verify
 * semantic API compatibility (AGENTS.md), so this does not change that path.
 */
export function isPluginApiVersionCompatible(declaredRange: string, hostVersion: string = PluginApiVersion): boolean {
  const host = parseSemver(hostVersion);
  if (!host) {
    return false;
  }
  const trimmed = declaredRange.trim();
  const operator = trimmed.startsWith("^") ? "^" : trimmed.startsWith("~") ? "~" : "=";
  const target = parseSemver(operator === "=" ? trimmed : trimmed.slice(1));
  if (!target) {
    return false;
  }
  if (compareSemver(host, target) < 0) {
    return false; // host predates the minimum the plugin requires
  }
  if (operator === "=") {
    return compareSemver(host, target) === 0;
  }
  if (operator === "~") {
    return host.major === target.major && host.minor === target.minor;
  }
  // Caret: for 0.x releases the minor is the compatibility boundary; otherwise the major is.
  return target.major === 0 ? host.major === 0 && host.minor === target.minor : host.major === target.major;
}

/** Validate a worker's `ready` announcement. Returns an error message on mismatch, or `undefined` when
 *  both the protocol version and the plugin's API version are compatible with this host. */
export function checkWorkerHandshake(
  message: { protocolVersion: number; apiVersion: string },
  hostApiVersion: string = PluginApiVersion
): string | undefined {
  if (message.protocolVersion !== PLUGIN_WORKER_PROTOCOL_VERSION) {
    return `Plugin worker protocol version ${message.protocolVersion} is incompatible with host protocol version ${PLUGIN_WORKER_PROTOCOL_VERSION}.`;
  }
  if (!isPluginApiVersionCompatible(message.apiVersion, hostApiVersion)) {
    return `Plugin declares apiVersion "${message.apiVersion}", which is incompatible with host API version ${hostApiVersion}.`;
  }
  return undefined;
}

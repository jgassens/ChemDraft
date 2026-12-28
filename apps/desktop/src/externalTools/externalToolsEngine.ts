import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  PluginExternalToolClearConversationRequest,
  PluginExternalToolId,
  PluginExternalToolPollRequest,
  PluginExternalToolRunHandle,
  PluginExternalToolRunPoll,
  PluginExternalToolRunRequest,
  PluginExternalToolSignInResult,
  PluginExternalToolSignInState,
  PluginExternalToolStatus
} from "@chemdraft/plugin-api";
import type { ExternalToolAttachment } from "../assistantFiles/overlayAttachmentRegistry";

export type ExternalToolInstallProgress = NonNullable<PluginExternalToolStatus["progress"]>;
/**
 * `installId` is the plugin install `consented` was read for, present when the status names a plugin.
 * The host passes it back with a decision made from this status and never shows it to a plugin.
 * `modelsPending` (Rust's `models_pending`) is true while Codex's model catalog is still being read, so that a
 * later status may carry `models`; `ExternalToolsController` removes it before a status reaches a plugin.
 */
export interface ExternalToolStatus extends PluginExternalToolStatus {
  publisher: string; progress?: ExternalToolInstallProgress; installId?: string; modelsPending?: boolean;
}
/** Rust's `INSTALL_CHANGED` (`external_tools/mod.rs`), verbatim: the install a decision named is no longer the plugin's. */
export const INSTALL_CHANGED_MESSAGE = "The plugin installation changed during the request.";
/** The `code` of a decision refused because the plugin's install changed after it was asked; ask again. */
export const INSTALL_CHANGED = "installChanged";
/** Rust's `UNKNOWN` (`external_tools/sign_in.rs`), verbatim: no sign-in has this id any more. */
export const UNKNOWN_SIGN_IN_MESSAGE = "Unknown sign-in.";
/** What Rust starts: the plugin's request with its attachment ids replaced by the files they name. */
export type ExternalToolRunStart = Omit<PluginExternalToolRunRequest, "attachmentIds"> & { pluginId: string; attachments?: ExternalToolAttachment[] };
export interface ExternalToolConsent { tool: PluginExternalToolId; pluginId: string; granted: boolean; at: string }
/**
 * A sign-in for `pluginId`: in the background through the browser, or with `terminal` in a Terminal or console.
 * `requestToken`, chosen by the caller, is what a cancel without an id names to stop this start.
 */
export interface ExternalToolSignInStart { pluginId: string; terminal?: boolean; account?: "subscription" | "api"; requestToken?: string }
export interface ExternalToolsEngine {
  status(tool: PluginExternalToolId, refresh?: boolean, pluginId?: string): Promise<ExternalToolStatus>;
  install(tool: PluginExternalToolId, onProgress: (progress: ExternalToolInstallProgress) => void): Promise<unknown>;
  cancelInstall(tool: PluginExternalToolId): Promise<void>;
  uninstall(tool: PluginExternalToolId): Promise<void>;
  signIn(tool: PluginExternalToolId, start: ExternalToolSignInStart): Promise<PluginExternalToolSignInResult>;
  /** Answers at once; refuses an id that is unknown or that `pluginId` did not start. */
  signInPoll(tool: PluginExternalToolId, pluginId: string, signInId: string): Promise<PluginExternalToolSignInState>;
  /**
   * Stops the sign-in and waits briefly for its program to be gone. Without an id, for a plugin that is going away:
   * stops every sign-in it has for the program, and the start sent with `requestToken` never starts, even when this
   * reaches Rust first.
   */
  signInCancel(tool: PluginExternalToolId, pluginId: string, signInId?: string, requestToken?: string): Promise<PluginExternalToolSignInState>;
  /** Saves a decision for `installId`, the install the status behind the prompt named; rejects with code {@link INSTALL_CHANGED} when that is no longer the plugin's install. */
  consentSet(tool: PluginExternalToolId, pluginId: string, installId: string, granted: boolean): Promise<void>;
  consentRevoke(tool: PluginExternalToolId, pluginId: string): Promise<void>;
  consentClearPlugin(pluginId: string): Promise<void>;
  consentList(): Promise<ExternalToolConsent[]>;
  runStart(request: ExternalToolRunStart): Promise<PluginExternalToolRunHandle>;
  runPoll(request: PluginExternalToolPollRequest): Promise<PluginExternalToolRunPoll>;
  runCancel(runId: string): Promise<void>;
  conversationClear(request: PluginExternalToolClearConversationRequest & { pluginId: string }): Promise<void>;
}

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export interface ProgressChannel<T> { onmessage: (message: T) => void }
type CreateChannel = <T>() => ProgressChannel<T>;

/** The exact TypeScript adapter for Rust's host-owned external-tools commands. */
export class TauriExternalToolsEngine implements ExternalToolsEngine {
  constructor(private readonly call: Invoke = invoke, private readonly createChannel: CreateChannel = <T>() => new Channel<T>()) {}
  status(tool: PluginExternalToolId, refresh = false, pluginId?: string): Promise<ExternalToolStatus> {
    return this.call("external_tool_status", { tool, refresh, ...(pluginId ? { pluginId } : {}) });
  }
  install(tool: PluginExternalToolId, onProgress: (progress: ExternalToolInstallProgress) => void): Promise<unknown> {
    const onProgressChannel = this.createChannel<ExternalToolInstallProgress>();
    onProgressChannel.onmessage = onProgress;
    return this.call("external_tool_install", { tool, onProgress: onProgressChannel });
  }
  async cancelInstall(tool: PluginExternalToolId): Promise<void> { await this.call<void>("external_tool_cancel_install", { tool }); }
  async uninstall(tool: PluginExternalToolId): Promise<void> { await this.call<void>("external_tool_uninstall", { tool }); }
  // One native command carries the three sign-in actions.
  signIn(tool: PluginExternalToolId, { pluginId, terminal = false, account = "subscription", requestToken }: ExternalToolSignInStart): Promise<PluginExternalToolSignInResult> {
    return this.call("external_tool_sign_in", { tool, request: { action: "start", pluginId, terminal, account, ...(requestToken ? { requestToken } : {}) } });
  }
  signInPoll(tool: PluginExternalToolId, pluginId: string, signInId: string): Promise<PluginExternalToolSignInState> {
    return this.call("external_tool_sign_in", { tool, request: { action: "poll", pluginId, signInId } });
  }
  signInCancel(tool: PluginExternalToolId, pluginId: string, signInId?: string, requestToken?: string): Promise<PluginExternalToolSignInState> {
    return this.call("external_tool_sign_in", { tool, request: { action: "cancel", pluginId, ...(signInId ? { signInId } : {}), ...(requestToken ? { requestToken } : {}) } });
  }
  async consentSet(tool: PluginExternalToolId, pluginId: string, installId: string, granted: boolean): Promise<void> {
    await this.call<void>("external_tool_consent_set", { tool, pluginId, installId, granted }).catch((error: unknown) => {
      throw error === INSTALL_CHANGED_MESSAGE ? Object.assign(new Error(INSTALL_CHANGED_MESSAGE), { code: INSTALL_CHANGED }) : error;
    });
  }
  async consentRevoke(tool: PluginExternalToolId, pluginId: string): Promise<void> { await this.call<void>("external_tool_consent_revoke", { tool, pluginId }); }
  async consentClearPlugin(pluginId: string): Promise<void> { await this.call<void>("external_tool_consent_clear_plugin", { pluginId }); }
  consentList(): Promise<ExternalToolConsent[]> { return this.call("external_tool_consent_list"); }
  runStart(request: ExternalToolRunStart): Promise<PluginExternalToolRunHandle> { return this.call("external_tool_run_start", { request }); }
  runPoll(request: PluginExternalToolPollRequest): Promise<PluginExternalToolRunPoll> { return this.call("external_tool_run_poll", { runId: request.runId, cursor: request.cursor, maxLines: request.maxLines, waitMs: request.waitMs }); }
  async runCancel(runId: string): Promise<void> { await this.call<void>("external_tool_run_cancel", { runId }); }
  async conversationClear(request: PluginExternalToolClearConversationRequest & { pluginId: string }): Promise<void> { await this.call<void>("external_tool_conversation_clear", { tool: request.tool, pluginId: request.pluginId, conversationId: request.conversationId }); }
}

const unsupported = (tool: PluginExternalToolId): ExternalToolStatus => ({ tool, publisher: tool === "claude" ? "Anthropic" : "OpenAI", state: "unsupported", pinnedVersion: "", pinnedDownloadBytes: 0, freeDiskBytes: null, canInstall: false, consented: false, probedAt: new Date(0).toISOString(), detail: "External tools are available only in a supported ChemDraft desktop build." });
/** Browser builds never pretend an OS process can be launched. */
export class UnsupportedExternalToolsEngine implements ExternalToolsEngine {
  async status(tool: PluginExternalToolId): Promise<ExternalToolStatus> { return unsupported(tool); }
  async install(): Promise<unknown> { throw new Error("unsupported"); }
  async cancelInstall(): Promise<void> { throw new Error("unsupported"); }
  async uninstall(): Promise<void> { throw new Error("unsupported"); }
  async signIn(): Promise<PluginExternalToolSignInResult> { throw new Error("unsupported"); }
  async signInPoll(): Promise<PluginExternalToolSignInState> { throw new Error("unsupported"); }
  async signInCancel(): Promise<PluginExternalToolSignInState> { throw new Error("unsupported"); }
  async consentSet(): Promise<void> { throw new Error("unsupported"); }
  async consentRevoke(): Promise<void> { throw new Error("unsupported"); }
  async consentClearPlugin(): Promise<void> {}
  async consentList(): Promise<ExternalToolConsent[]> { return []; }
  async runStart(): Promise<PluginExternalToolRunHandle> { throw new Error("unsupported"); }
  async runPoll(): Promise<PluginExternalToolRunPoll> { throw new Error("unsupported"); }
  async runCancel(): Promise<void> { throw new Error("unsupported"); }
  async conversationClear(): Promise<void> { throw new Error("unsupported"); }
}

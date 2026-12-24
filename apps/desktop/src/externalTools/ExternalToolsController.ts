import { PluginExternalToolConsentListSchema, PluginExternalToolStatusSchema } from "@chemdraft/plugin-api";
import type {
  PluginExternalToolCancelRequest, PluginExternalToolClearConversationRequest, PluginExternalToolId, PluginExternalToolInstallRequest,
  PluginExternalToolLegacySignInResult, PluginExternalToolPollRequest, PluginExternalToolRunHandle, PluginExternalToolRunPoll,
  PluginExternalToolRunRequest, PluginExternalToolSignInCancelRequest, PluginExternalToolSignInPollRequest, PluginExternalToolSignInRequest,
  PluginExternalToolSignInResult, PluginExternalToolSignInState, PluginExternalToolStatus, PluginExternalToolStatusRequest
} from "@chemdraft/plugin-api";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { detectDesktopShortcutPlatform } from "../keyboardShortcuts";
import type { PluginHostExternalTools } from "@chemdraft/plugin-host";
import { INSTALL_CHANGED, type ExternalToolConsent, type ExternalToolsEngine, type ExternalToolStatus } from "./externalToolsEngine";
import type { ExternalToolPlugin } from "./toolInstallSnapshot";
import { attachmentRefusal, type ExternalToolAttachment } from "../assistantFiles/overlayAttachmentRegistry";

export interface ExternalToolsPresenter {
  consent(plugin: ExternalToolPlugin, status: ExternalToolStatus, signal: AbortSignal): Promise<"granted" | "declined">;
  install(plugin: ExternalToolPlugin, status: ExternalToolStatus, signal: AbortSignal): Promise<ExternalToolStatus>;
}
const fail = (message: string): Error => Object.assign(new Error(message), { code: message });
/** Native sign-in refusals arrive as plain sentences; a plugin receives them as Errors. */
const signInError = (error: unknown): never => { throw typeof error === "string" ? new Error(error) : error; };
/** What a plugin declaring an API before 0.1.32 is told about a browser sign-in. */
export const BROWSER_SIGN_IN_DETAIL = "Continue in your web browser to finish signing in.";
/** The older result shape for the same sign-in: that plugin knows only the Terminal and console methods. */
export function legacySignInResult(result: PluginExternalToolSignInResult, platform: ShortcutPlatform): PluginExternalToolLegacySignInResult {
  if (result.method !== "browser") return { launched: result.launched, method: result.method, ...(result.detail ? { detail: result.detail } : {}) };
  return { launched: result.launched, method: platform === "macos" ? "terminal.command" : "newConsole", detail: BROWSER_SIGN_IN_DETAIL };
}
/** A native status as plugins see it, and apart from it the install it was read for, which stays with the host. */
interface ReadStatus { status: ExternalToolStatus; installId?: string }
function readStatus(raw: ExternalToolStatus): ReadStatus {
  const { installId, ...status } = raw;
  return { status: PluginExternalToolStatusSchema.parse(status), installId };
}

/** Host-side policy layer: native commands never receive a plugin request without ownership and consent. */
export class ExternalToolsController implements PluginHostExternalTools {
  private readonly runs = new Map<string, string>();
  private readonly statuses = new Map<string, ExternalToolStatus>();
  private readonly generations = new Map<string, number>();
  private readonly pending = new Map<string, Set<AbortController>>();
  private readonly consents = new Map<string, Promise<ExternalToolStatus>>();
  /** Browser sign-ins by id, kept until they end so an unload can stop them and `status` can notice the end. */
  private readonly signIns = new Map<string, { pluginId: string; tool: PluginExternalToolId }>();
  private presenter: ExternalToolsPresenter | undefined;
  constructor(private readonly engine: ExternalToolsEngine, presenter?: ExternalToolsPresenter,
    /** The files behind ids the plugin's running request was given; throws a refusal for any other. */
    private readonly readAttachments?: (pluginId: string, ids: readonly string[]) => ExternalToolAttachment[],
    /** Picks the older sign-in method name (`legacySignInResult`). */
    private readonly platform: ShortcutPlatform = detectDesktopShortcutPlatform()) { this.presenter = presenter; }
  attachPresenter(presenter: ExternalToolsPresenter): () => void { this.presenter = presenter; return () => { if (this.presenter === presenter) this.presenter = undefined; }; }
  installNative(tool: "claude" | "codex", onProgress: (progress: import("./externalToolsEngine").ExternalToolInstallProgress) => void): Promise<unknown> { return this.engine.install(tool, onProgress); }
  cancelNativeInstall(tool: "claude" | "codex"): Promise<void> { return this.engine.cancelInstall(tool); }
  statusNative(tool: "claude" | "codex", pluginId: string): Promise<ExternalToolStatus> { return this.engine.status(tool, true, pluginId); }
  async status(plugin: ExternalToolPlugin, request: PluginExternalToolStatusRequest): Promise<PluginExternalToolStatus> {
    await this.settleSignIns(plugin.id, request.tool);
    const cached = this.statuses.get(this.key(plugin.id, request.tool));
    if (!request.refresh && cached) return cached;
    const { status: value } = readStatus(await this.engine.status(request.tool, request.refresh, plugin.id)); this.statuses.set(this.key(plugin.id, request.tool), value); return value;
  }
  async install(plugin: ExternalToolPlugin, request: PluginExternalToolInstallRequest, signal: AbortSignal): Promise<PluginExternalToolStatus> {
    return this.withPlugin(plugin.id, async (check, lifecycle) => {
      const read = await this.current(plugin, request.tool, true, check);
      check();
      const status = await this.ensureConsent(plugin, read, check, lifecycle);
      check();
      if (!this.presenter) throw fail("External-tool installation UI is unavailable.");
      const combined = new AbortController();
      const abort = () => combined.abort(signal.aborted ? signal.reason : lifecycle.reason);
      for (const source of [signal, lifecycle]) source.addEventListener("abort", abort, { once: true });
      if (signal.aborted || lifecycle.aborted) abort();
      try {
        const { installId: _, ...installed } = await this.presenter.install(plugin, status, combined.signal);
        check();
        this.statuses.set(this.key(plugin.id, request.tool), installed);
        return installed;
      } finally {
        for (const source of [signal, lifecycle]) source.removeEventListener("abort", abort);
      }
    });
  }
  /** With `legacy` the plugin declares an API before 0.1.32: the same browser sign-in, told in the older shape. */
  signIn(plugin: ExternalToolPlugin, request: PluginExternalToolSignInRequest, { legacy = false }: { legacy?: boolean } = {}): Promise<PluginExternalToolSignInResult> {
    return this.withPlugin(plugin.id, async check => {
      const { tool, terminal, account } = request;
      const result = await this.engine.signIn(tool, { pluginId: plugin.id, terminal, account }).catch(signInError);
      const signInId = result.signInId;
      if (signInId) this.signIns.set(signInId, { pluginId: plugin.id, tool });
      this.forgetStatuses(tool);
      try { check(); }
      catch (error) { if (signInId) this.stopSignIn(signInId); throw error; }
      return legacy ? legacySignInResult(result, this.platform) : result;
    });
  }
  async signInPoll(plugin: ExternalToolPlugin, { tool, signInId }: PluginExternalToolSignInPollRequest): Promise<PluginExternalToolSignInState> {
    const state = await this.engine.signInPoll(tool, plugin.id, signInId).catch(signInError);
    if (state.state !== "waiting") this.ended(signInId, tool);
    return state;
  }
  async signInCancel(plugin: ExternalToolPlugin, { tool, signInId }: PluginExternalToolSignInCancelRequest): Promise<void> {
    const state = await this.engine.signInCancel(tool, plugin.id, signInId).catch(signInError);
    if (state.state !== "waiting") this.ended(signInId, tool);
  }
  async run(plugin: ExternalToolPlugin, { attachmentIds, ...request }: PluginExternalToolRunRequest): Promise<PluginExternalToolRunHandle> {
    const files = (): { attachments?: ExternalToolAttachment[] } => {
      if (!attachmentIds?.length) return {};
      if (!this.readAttachments) throw attachmentRefusal("Files can't be sent from here.");
      return { attachments: this.readAttachments(plugin.id, attachmentIds) };
    };
    return this.withPlugin(plugin.id, async (check, signal) => {
      files();
      const read = await this.current(plugin, request.tool, true, check);
      check();
      await this.ensureConsent(plugin, read, check, signal);
      check();
      // Rust checks session ownership and reserves it atomically with the run binding. The files are
      // read again: the request may have ended while the user was asked for permission.
      const run = await this.engine.runStart({ ...request, pluginId: plugin.id, ...files() }).catch((error: unknown) => {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "notOwner") {
          throw fail("notOwner");
        }
        // Only an Error's message crosses to a plugin, and a refused file's sentence is for the user.
        if (attachmentIds?.length && !(error instanceof Error) && typeof error === "object" && error !== null
          && "code" in error && "message" in error) throw Object.assign(new Error(String(error.message)), { code: error.code });
        throw error;
      });
      try { check(); }
      catch (error) { await this.engine.runCancel(run.runId).catch(() => undefined); throw error; }
      this.runs.set(run.runId, plugin.id);
      return run;
    });
  }
  async poll(plugin: ExternalToolPlugin, request: PluginExternalToolPollRequest): Promise<PluginExternalToolRunPoll> { this.assertOwner(plugin.id, request.runId); return this.engine.runPoll(request); }
  async cancel(plugin: ExternalToolPlugin, request: PluginExternalToolCancelRequest): Promise<void> { this.assertOwner(plugin.id, request.runId); await this.engine.runCancel(request.runId); }
  async clearConversation(plugin: ExternalToolPlugin, request: PluginExternalToolClearConversationRequest): Promise<void> { await this.engine.conversationClear({ ...request, pluginId: plugin.id }); }
  async consentList(): Promise<ExternalToolConsent[]> { return PluginExternalToolConsentListSchema.parse(await this.engine.consentList()); }
  async consentRevoke(tool: "claude" | "codex", pluginId: string): Promise<void> {
    await this.engine.consentRevoke(tool, pluginId);
    this.statuses.delete(this.key(pluginId, tool));
  }
  async consentClearPlugin(pluginId: string): Promise<void> {
    await this.engine.consentClearPlugin(pluginId);
    for (const tool of ["claude", "codex"] as const) this.statuses.delete(this.key(pluginId, tool));
  }
  cancelAllForPlugin(pluginId: string): void {
    this.generations.set(pluginId, (this.generations.get(pluginId) ?? 0) + 1);
    for (const pending of this.pending.get(pluginId) ?? []) pending.abort(fail("External-tool plugin was unloaded."));
    for (const tool of ["claude", "codex"]) {
      this.statuses.delete(this.key(pluginId, tool));
      this.consents.delete(this.key(pluginId, tool));
    }
    for (const [runId, owner] of this.runs) if (owner === pluginId) {
      this.runs.delete(runId); void this.engine.runCancel(runId).catch(() => undefined);
    }
    for (const [signInId, owner] of this.signIns) if (owner.pluginId === pluginId) this.stopSignIn(signInId);
  }
  /**
   * A plugin that only reads `status` (API before 0.1.32) still sees its sign-in end: once the native sign-in has
   * ended, every cached status for the program is dropped, and the native status is fresh after a sign-in is done.
   */
  private async settleSignIns(pluginId: string, tool: PluginExternalToolId): Promise<void> {
    for (const [signInId, owner] of [...this.signIns]) {
      if (owner.pluginId !== pluginId || owner.tool !== tool) continue;
      const state = await this.engine.signInPoll(tool, pluginId, signInId).catch(() => undefined);
      if (state?.state !== "waiting") this.ended(signInId, tool);
    }
  }
  private ended(signInId: string, tool: PluginExternalToolId): void { this.signIns.delete(signInId); this.forgetStatuses(tool); }
  private stopSignIn(signInId: string): void {
    const owner = this.signIns.get(signInId);
    if (!owner) return;
    this.signIns.delete(signInId);
    this.forgetStatuses(owner.tool);
    void this.engine.signInCancel(owner.tool, owner.pluginId, signInId).catch(() => undefined);
  }
  private forgetStatuses(tool: PluginExternalToolId): void {
    for (const key of [...this.statuses.keys()]) if (key.endsWith(`\0${tool}`)) this.statuses.delete(key);
  }
  private async withPlugin<T>(pluginId: string, action: (check: () => void, signal: AbortSignal) => Promise<T>): Promise<T> {
    const generation = this.generations.get(pluginId) ?? 0;
    const abort = new AbortController();
    const pending = this.pending.get(pluginId) ?? new Set<AbortController>();
    this.pending.set(pluginId, pending); pending.add(abort);
    const check = () => { if ((this.generations.get(pluginId) ?? 0) !== generation) throw fail("External-tool plugin was unloaded."); };
    try { const result = await action(check, abort.signal); check(); return result; }
    catch (error) { check(); throw error; }
    finally { pending.delete(abort); if (!pending.size) this.pending.delete(pluginId); }
  }
  private async current(plugin: ExternalToolPlugin, tool: "claude" | "codex", refresh: boolean, check: () => void): Promise<ReadStatus> {
    const read = readStatus(await this.engine.status(tool, refresh, plugin.id));
    check(); this.statuses.set(this.key(plugin.id, tool), read.status); return read;
  }
  /**
   * Resolves once the plugin holds a grant for its current install, with the status that grant was
   * given from. A grant is saved for the install its prompt was built from; when that install has
   * changed by the time it is saved, nothing is saved and the user is asked again about the new one.
   */
  private async ensureConsent(plugin: ExternalToolPlugin, read: ReadStatus, check: () => void, signal: AbortSignal): Promise<ExternalToolStatus> {
    const key = this.key(plugin.id, read.status.tool);
    if (read.status.consented || this.statuses.get(key)?.consented) return read.status;
    if (read.status.state === "unsupported") throw fail("unsupported");
    if (!this.presenter) throw fail("declined");
    const existing = this.consents.get(key);
    if (existing) { const status = await existing; check(); return status; }
    const presenter = this.presenter;
    const consent = (async () => {
      let { status, installId } = read;
      for (;;) {
        const result = await presenter.consent(plugin, status, signal);
        check();
        if (result !== "granted") throw fail("declined");
        if (!installId) throw fail("External-tool consent has no install to apply to.");
        try {
          await this.engine.consentSet(status.tool, plugin.id, installId, true);
        } catch (error) {
          if (!(typeof error === "object" && error !== null && "code" in error && error.code === INSTALL_CHANGED)) throw error;
          check();
          ({ status, installId } = await this.current(plugin, status.tool, true, check));
          if (status.consented) return status;
          if (status.state === "unsupported") throw fail("unsupported");
          continue;
        }
        check();
        const granted = { ...status, consented: true };
        this.statuses.set(key, granted);
        return granted;
      }
    })();
    this.consents.set(key, consent);
    try { const status = await consent; check(); return status; }
    finally { if (this.consents.get(key) === consent) this.consents.delete(key); }
  }
  private assertOwner(pluginId: string, runId: string): void { if (this.runs.get(runId) !== pluginId) throw fail("notOwner"); }
  private key(pluginId: string, tool: string): string { return `${pluginId}\0${tool}`; }
}

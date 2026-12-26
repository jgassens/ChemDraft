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
import { INSTALL_CHANGED, UNKNOWN_SIGN_IN_MESSAGE, type ExternalToolConsent, type ExternalToolsEngine, type ExternalToolStatus } from "./externalToolsEngine";
import type { ExternalToolPlugin } from "./toolInstallSnapshot";
import { attachmentRefusal, type ExternalToolAttachment } from "../assistantFiles/overlayAttachmentRegistry";

export interface ExternalToolsPresenter {
  consent(plugin: ExternalToolPlugin, status: ExternalToolStatus, signal: AbortSignal): Promise<"granted" | "declined">;
  install(plugin: ExternalToolPlugin, status: ExternalToolStatus, signal: AbortSignal): Promise<ExternalToolStatus>;
}
const fail = (message: string, code = message): Error => Object.assign(new Error(message), { code });
/**
 * Native refusals arrive as plain sentences, or for runs as plain `{ code, message }` objects, but only an Error's
 * message and code cross to a plugin. Any other failure passes as it is.
 */
const nativeError = (error: unknown): never => {
  if (typeof error === "string") throw new Error(error);
  if (!(error instanceof Error) && typeof error === "object" && error !== null && "code" in error && "message" in error) {
    throw fail(String(error.message), String(error.code));
  }
  throw error;
};
/** The one refusal that means a sign-in is over; any other failure may pass. */
const isUnknownSignIn = (error: unknown): boolean => (error instanceof Error ? error.message : error) === UNKNOWN_SIGN_IN_MESSAGE;
/** How long a sign-in in a terminal window, whose end nobody reports, keeps `status` from answering from the cache. */
export const TERMINAL_SIGN_IN_WAIT_MS = 10 * 60_000;
/** A status asked again because something made its answer old is asked at most this often. */
const STATUS_ATTEMPTS = 3;
/** The refusal, with the retryable code `busy`, when every one of those answers was made old. */
export const STATUS_CHANGED = "The sign-in changed while ChemDraft was checking it. Check again.";
/** What a plugin declaring an API before 0.1.32 is told about a browser sign-in. */
export const BROWSER_SIGN_IN_DETAIL = "Continue in your web browser to finish signing in.";
/** The older result shape for the same sign-in: that plugin knows only the Terminal and console methods. */
export function legacySignInResult(result: PluginExternalToolSignInResult, platform: ShortcutPlatform): PluginExternalToolLegacySignInResult {
  if (result.method !== "browser") return { launched: result.launched, method: result.method, ...(result.detail ? { detail: result.detail } : {}) };
  return { launched: result.launched, method: platform === "macos" ? "terminal.command" : "newConsole", detail: BROWSER_SIGN_IN_DETAIL };
}
/**
 * A native status as plugins see it, and apart from it the install it was read for and whether Codex's model catalog
 * is still being read, which stay with the host. `began` orders it among the other checks and the events that make
 * them old.
 */
interface ReadStatus { status: ExternalToolStatus; installId?: string; modelsPending?: boolean; began: number }
/** One question to the user that several commands of a plugin may wait on; `dialog` is set while it is asked. */
interface PendingConsent { result: Promise<ExternalToolStatus>; waiting: number; dialog?: AbortController }
const stopped = (): Error => fail("The request was stopped.", "cancelled");
/** Refuses the call of a command that has ended or was stopped. */
const assertWanted = (signal: AbortSignal | undefined): void => { if (signal?.aborted) throw stopped(); };
/** `result`, unless `signal` aborts first; the work behind it goes on. */
function unlessAborted<T>(result: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return result;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(stopped());
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

const TOOLS = ["claude", "codex"] as const;

/** Host-side policy layer: native commands never receive a plugin request without ownership and consent. */
export class ExternalToolsController implements PluginHostExternalTools {
  private readonly runs = new Map<string, string>();
  /**
   * The newest status by plugin and program, with the moment its check began and whether its model catalog was still
   * being read. Written only by `keep`.
   */
  private readonly statuses = new Map<string, { status: ExternalToolStatus; began: number; modelsPending: boolean }>();
  /** Counts the starts of checks and the events that make earlier checks old. */
  private clock = 0;
  /** By program, and by plugin and program: a check that began before this is old. */
  private readonly oldBefore = new Map<string, number>();
  private readonly generations = new Map<string, number>();
  private readonly pending = new Map<string, Set<AbortController>>();
  private readonly consents = new Map<string, PendingConsent>();
  /** Browser sign-ins by id, kept until they end so an unload can stop them and `status` can notice the end. */
  private readonly signIns = new Map<string, { pluginId: string; tool: PluginExternalToolId }>();
  /**
   * Sign-ins whose native start has not answered yet, each with the token it was sent with; `withdrawn` once the
   * plugin was unloaded or lost its consent.
   */
  private readonly startingSignIns = new Set<{ pluginId: string; tool: PluginExternalToolId; requestToken: string; withdrawn: boolean }>();
  /** By program: until when a sign-in in a terminal window may still be under way. */
  private readonly terminalSignIns = new Map<PluginExternalToolId, number>();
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
    const { tool } = request;
    await this.settleSignIns(plugin.id, tool);
    const key = this.key(plugin.id, tool);
    // Nobody reports the end of a sign-in in a terminal window: neither this cache nor the native one may answer.
    const refresh = this.awaitsTerminal(tool) || request.refresh;
    const cached = this.statuses.get(key);
    // A status without models stays so until a refresh or a changed program, unless its catalog was still being read.
    if (!refresh && cached && !cached.modelsPending) return cached.status;
    for (let attempt = 1; ; attempt += 1) {
      const read = await this.read(plugin.id, tool, refresh);
      if (this.keep(key, read)) return read.status;
      // A sign-in started or ended, or a later check answered, while this one ran: never answer with the old one.
      const newer = this.statuses.get(key);
      if (newer) return newer.status;
      if (attempt === STATUS_ATTEMPTS) throw fail(STATUS_CHANGED, "busy");
    }
  }
  async install(plugin: ExternalToolPlugin, request: PluginExternalToolInstallRequest, signal: AbortSignal): Promise<PluginExternalToolStatus> {
    return this.withPlugin(plugin.id, async (check, lifecycle) => {
      const read = await this.current(plugin, request.tool, true, check);
      check();
      const status = await this.ensureConsent(plugin, read, check, signal);
      check();
      if (!this.presenter) throw fail("External-tool installation UI is unavailable.");
      const combined = new AbortController();
      const abort = () => combined.abort(signal.aborted ? signal.reason : lifecycle.reason);
      for (const source of [signal, lifecycle]) source.addEventListener("abort", abort, { once: true });
      if (signal.aborted || lifecycle.aborted) abort();
      try {
        const { installId: _, modelsPending, ...installed } = await this.presenter.install(plugin, status, combined.signal);
        check();
        this.keep(this.key(plugin.id, request.tool), { status: installed, modelsPending, began: ++this.clock });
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
      // Chosen before the native start: a withdrawal names it, and Rust stops the start whichever of the two arrives first.
      const starting = { pluginId: plugin.id, tool, requestToken: crypto.randomUUID(), withdrawn: false };
      this.startingSignIns.add(starting);
      let result: PluginExternalToolSignInResult;
      try { result = await this.engine.signIn(tool, { pluginId: plugin.id, terminal, account, requestToken: starting.requestToken }).catch(nativeError); }
      finally { this.startingSignIns.delete(starting); }
      const signInId = result.signInId;
      if (!signInId) this.terminalSignIns.set(tool, Date.now() + TERMINAL_SIGN_IN_WAIT_MS);
      this.forgetStatuses(tool);
      check();
      if (starting.withdrawn) throw fail("The permission for this sign-in was withdrawn.");
      // Kept only now: a withdrawn sign-in was ended by the withdrawal's own cancel.
      if (signInId) this.signIns.set(signInId, { pluginId: plugin.id, tool });
      return legacy ? legacySignInResult(result, this.platform) : result;
    });
  }
  async signInPoll(plugin: ExternalToolPlugin, { tool, signInId }: PluginExternalToolSignInPollRequest): Promise<PluginExternalToolSignInState> {
    const state = await this.engine.signInPoll(tool, plugin.id, signInId).catch((error: unknown) => {
      this.dropIfUnknown(error, plugin.id, tool, signInId);
      return nativeError(error);
    });
    if (state.state !== "waiting") this.ended(signInId, tool);
    return state;
  }
  async signInCancel(plugin: ExternalToolPlugin, { tool, signInId }: PluginExternalToolSignInCancelRequest): Promise<void> {
    const state = await this.engine.signInCancel(tool, plugin.id, signInId).catch((error: unknown) => {
      this.dropIfUnknown(error, plugin.id, tool, signInId);
      return nativeError(error);
    });
    if (state.state !== "waiting") this.ended(signInId, tool);
  }
  /**
   * `signal` belongs to the calling command. It refuses the request until the native start is under way; after
   * that the program has the request, so the handle is returned and the run ends as cancelled.
   */
  async run(plugin: ExternalToolPlugin, { attachmentIds, ...request }: PluginExternalToolRunRequest, signal?: AbortSignal): Promise<PluginExternalToolRunHandle> {
    const files = (): { attachments?: ExternalToolAttachment[] } => {
      if (!attachmentIds?.length) return {};
      if (!this.readAttachments) throw attachmentRefusal("Files can't be sent from here.");
      return { attachments: this.readAttachments(plugin.id, attachmentIds) };
    };
    return this.withPlugin(plugin.id, async check => {
      files();
      const read = await this.current(plugin, request.tool, true, check);
      check();
      await this.ensureConsent(plugin, read, check, signal);
      check();
      assertWanted(signal);
      // Rust checks session ownership and reserves it atomically with the run binding. The files are
      // read again: the request may have ended while the user was asked for permission.
      const run = await this.engine.runStart({ ...request, pluginId: plugin.id, ...files() }).catch((error: unknown) => {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "notOwner") {
          throw fail("notOwner");
        }
        return nativeError(error);
      });
      try { check(); }
      catch (error) { await this.engine.runCancel(run.runId).catch(() => undefined); throw error; }
      this.runs.set(run.runId, plugin.id);
      // Not refused as `cancelled`: that says nothing was sent. Recorded first, so an unload still finds the run.
      if (signal?.aborted) await this.engine.runCancel(run.runId).catch(() => undefined);
      return run;
    });
  }
  async poll(plugin: ExternalToolPlugin, request: PluginExternalToolPollRequest): Promise<PluginExternalToolRunPoll> { this.assertOwner(plugin.id, request.runId); return this.engine.runPoll(request).catch(nativeError); }
  async cancel(plugin: ExternalToolPlugin, request: PluginExternalToolCancelRequest): Promise<void> { this.assertOwner(plugin.id, request.runId); await this.engine.runCancel(request.runId).catch(nativeError); }
  async clearConversation(plugin: ExternalToolPlugin, request: PluginExternalToolClearConversationRequest): Promise<void> { await this.engine.conversationClear({ ...request, pluginId: plugin.id }).catch(nativeError); }
  async consentList(): Promise<ExternalToolConsent[]> { return PluginExternalToolConsentListSchema.parse(await this.engine.consentList()); }
  async consentRevoke(tool: "claude" | "codex", pluginId: string): Promise<void> {
    this.withdrawSignIns(pluginId, tool);
    await this.engine.consentRevoke(tool, pluginId);
    this.forget(this.key(pluginId, tool));
  }
  async consentClearPlugin(pluginId: string): Promise<void> {
    for (const tool of TOOLS) this.withdrawSignIns(pluginId, tool);
    await this.engine.consentClearPlugin(pluginId);
    for (const tool of TOOLS) this.forget(this.key(pluginId, tool));
  }
  cancelAllForPlugin(pluginId: string): void {
    this.generations.set(pluginId, (this.generations.get(pluginId) ?? 0) + 1);
    for (const pending of this.pending.get(pluginId) ?? []) pending.abort(fail("External-tool plugin was unloaded."));
    for (const tool of TOOLS) {
      this.forget(this.key(pluginId, tool));
      this.consents.delete(this.key(pluginId, tool));
    }
    for (const [runId, owner] of this.runs) if (owner === pluginId) {
      this.runs.delete(runId); void this.engine.runCancel(runId).catch(() => undefined);
    }
    for (const tool of TOOLS) this.withdrawSignIns(pluginId, tool);
  }
  /**
   * A plugin that only reads `status` (API before 0.1.32) still sees its sign-in end: once the native sign-in has
   * ended, every cached status for the program is dropped, and the native status is fresh after a sign-in is done.
   */
  private async settleSignIns(pluginId: string, tool: PluginExternalToolId): Promise<void> {
    for (const [signInId, owner] of [...this.signIns]) {
      if (owner.pluginId !== pluginId || owner.tool !== tool) continue;
      try {
        const state = await this.engine.signInPoll(tool, pluginId, signInId);
        if (state.state !== "waiting") this.ended(signInId, tool);
      } catch (error) {
        // A failure that may pass keeps the id: an unload must still stop the sign-in, and its end still be noticed.
        this.dropIfUnknown(error, pluginId, tool, signInId);
      }
    }
  }
  private dropIfUnknown(error: unknown, pluginId: string, tool: PluginExternalToolId, signInId: string): void {
    const owner = this.signIns.get(signInId);
    // Rust also answers "unknown" for another program's id, which says nothing about the one kept here.
    if (owner?.pluginId === pluginId && owner.tool === tool && isUnknownSignIn(error)) this.ended(signInId, tool);
  }
  /** The plugin was unloaded or lost its consent: ends its sign-ins for `tool`, and one still starting never starts. */
  private withdrawSignIns(pluginId: string, tool: PluginExternalToolId): void {
    for (const [signInId, owner] of [...this.signIns]) if (owner.pluginId === pluginId && owner.tool === tool) this.stopSignIn(signInId);
    for (const start of this.startingSignIns) if (start.pluginId === pluginId && start.tool === tool) {
      start.withdrawn = true;
      // It has no id yet: this cancel names its token, and ends it whether it reaches Rust before the start or after.
      void this.engine.signInCancel(tool, pluginId, undefined, start.requestToken).catch(() => undefined);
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
  /** Makes every status of the program old, for every plugin, including checks still running. */
  private forgetStatuses(tool: PluginExternalToolId): void {
    this.oldBefore.set(tool, ++this.clock);
    for (const key of [...this.statuses.keys()]) if (key.endsWith(`\0${tool}`)) this.statuses.delete(key);
  }
  /** The same for one plugin and program. */
  private forget(key: string): void { this.oldBefore.set(key, ++this.clock); this.statuses.delete(key); }
  private async read(pluginId: string, tool: PluginExternalToolId, refresh: boolean | undefined): Promise<ReadStatus> {
    const began = ++this.clock;
    // `installId` and `modelsPending` are the host's own: removed here, they never reach a plugin.
    const { installId, modelsPending, ...status } = await this.engine.status(tool, refresh, pluginId);
    return { status: PluginExternalToolStatusSchema.parse(status), installId, modelsPending, began };
  }
  /** Caches a status unless a newer one is cached or something made it old since its check began; says whether it did. */
  private keep(key: string, { status, began, modelsPending }: Pick<ReadStatus, "status" | "began" | "modelsPending">): boolean {
    const cached = this.statuses.get(key);
    if ((cached && cached.began > began) || Math.max(this.oldBefore.get(status.tool) ?? 0, this.oldBefore.get(key) ?? 0) > began) return false;
    this.statuses.set(key, { status, began, modelsPending: modelsPending === true });
    if (status.signedIn) this.terminalSignIns.delete(status.tool);
    return true;
  }
  private awaitsTerminal(tool: PluginExternalToolId): boolean {
    const until = this.terminalSignIns.get(tool);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    this.terminalSignIns.delete(tool);
    return false;
  }
  private async withPlugin<T>(pluginId: string, action: (check: () => void, signal: AbortSignal) => Promise<T>): Promise<T> {
    const generation = this.generations.get(pluginId) ?? 0;
    const abort = new AbortController();
    const untrack = this.track(pluginId, abort);
    const check = () => { if ((this.generations.get(pluginId) ?? 0) !== generation) throw fail("External-tool plugin was unloaded."); };
    try { const result = await action(check, abort.signal); check(); return result; }
    catch (error) { check(); throw error; }
    finally { untrack(); }
  }
  /** Lets an unload of the plugin abort `abort` until the returned function is called. */
  private track(pluginId: string, abort: AbortController): () => void {
    const pending = this.pending.get(pluginId) ?? new Set<AbortController>();
    this.pending.set(pluginId, pending); pending.add(abort);
    return () => { pending.delete(abort); if (!pending.size && this.pending.get(pluginId) === pending) this.pending.delete(pluginId); };
  }
  private async current(plugin: ExternalToolPlugin, tool: "claude" | "codex", refresh: boolean, check: () => void): Promise<ReadStatus> {
    const read = await this.read(plugin.id, tool, refresh);
    check(); this.keep(this.key(plugin.id, tool), read); return read;
  }
  /**
   * Resolves once the plugin holds a grant for its current install, with the status that grant was
   * given from. Commands asking at the same time share one question. A command whose `signal` aborts
   * is refused alone; the question is withdrawn, unanswered, when no command waits for it any more.
   */
  private async ensureConsent(plugin: ExternalToolPlugin, read: ReadStatus, check: () => void, signal: AbortSignal | undefined): Promise<ExternalToolStatus> {
    const key = this.key(plugin.id, read.status.tool);
    if (read.status.consented || this.statuses.get(key)?.status.consented) return read.status;
    if (read.status.state === "unsupported") throw fail("unsupported");
    if (!this.presenter) throw fail("declined");
    assertWanted(signal);
    let consent = this.consents.get(key);
    if (consent) consent.waiting += 1;
    else {
      const asked = { waiting: 1 } as PendingConsent;
      asked.result = this.askConsent(this.presenter, plugin, read, check, asked)
        .finally(() => { if (this.consents.get(key) === asked) this.consents.delete(key); });
      this.consents.set(key, consent = asked);
    }
    const joined = consent;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true; joined.waiting -= 1;
      // Nobody is left to use an answer: the question is withdrawn. An answer already given is still saved.
      if (!joined.waiting && joined.dialog) {
        joined.dialog.abort(stopped());
        if (this.consents.get(key) === joined) this.consents.delete(key);
      }
    };
    // At the abort itself, so that no answer is taken between it and the refusal.
    signal?.addEventListener("abort", leave, { once: true });
    try { const status = await unlessAborted(joined.result, signal); check(); return status; }
    finally { signal?.removeEventListener("abort", leave); leave(); }
  }
  /**
   * A grant is saved for the install its prompt was built from; when that install has changed by the
   * time it is saved, nothing is saved and the user is asked again about the new one.
   */
  private async askConsent(presenter: ExternalToolsPresenter, plugin: ExternalToolPlugin, read: ReadStatus, check: () => void,
    consent: PendingConsent): Promise<ExternalToolStatus> {
    const key = this.key(plugin.id, read.status.tool);
    let { status, installId } = read;
    for (;;) {
      if (!consent.waiting) throw stopped();
      const dialog = consent.dialog = new AbortController();
      const untrack = this.track(plugin.id, dialog);
      let result: "granted" | "declined";
      try { result = await presenter.consent(plugin, status, dialog.signal); }
      finally { consent.dialog = undefined; untrack(); }
      check();
      // An answer to a withdrawn question counts for nothing.
      assertWanted(dialog.signal);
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
      const newest = this.statuses.get(key);
      const granted = { ...(newest?.status ?? status), consented: true };
      // Every check that began before the grant says "not granted". Without a cached status a sign-in made this one old.
      this.forget(key);
      if (newest) this.keep(key, { status: granted, modelsPending: newest.modelsPending, began: ++this.clock });
      return granted;
    }
  }
  private assertOwner(pluginId: string, runId: string): void { if (this.runs.get(runId) !== pluginId) throw fail("notOwner"); }
  private key(pluginId: string, tool: string): string { return `${pluginId}\0${tool}`; }
}

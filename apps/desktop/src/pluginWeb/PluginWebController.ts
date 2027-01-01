import { PluginWebLimits, PluginWebPollSchema, PluginWebRequestHandleSchema } from "@chemdraft/plugin-api";
import type {
  PluginWebCancelRequest, PluginWebOpenPageRequest, PluginWebPoll, PluginWebPollRequest, PluginWebRequest, PluginWebRequestHandle,
  PluginWebSignOutRequest, PluginWebSignOutResult, PluginWebStatusRequest, PluginWebStatusResult
} from "@chemdraft/plugin-api";
import { failedWebPoll, type PluginHostWeb, type PluginWebOwner } from "@chemdraft/plugin-host";
import type { ExternalToolsPresenter } from "../externalTools/ExternalToolsController";
import { INSTALL_CHANGED } from "../externalTools/externalToolsEngine";
import { assertWanted, fail, nativeError, SharedQuestions, stopped, unlessAborted } from "../externalTools/hostRunSupport";
import { UNREADABLE_ANSWER, type PluginWebAllowance, type PluginWebEngine, type PluginWebOwnerIds } from "./pluginWebEngine";

export interface PluginWebControllerOptions {
  presenter?: () => Pick<ExternalToolsPresenter, "consentWeb"> | undefined;
  reportFailure?: (message: string) => void;
}

interface Registration {
  pluginId: string;
  end: AbortController;
  /** Requests and pages waiting for the user's answer; a call to a service that is already allowed takes no place. */
  waiting: number;
  /** Called with the service whose allowance is taken back, or with nothing when all of the plugin's are. */
  withdrawals: Set<(serviceId?: string) => void>;
}

const owner = ({ id, ownerId }: PluginWebOwner): PluginWebOwnerIds => ({ pluginId: id, ownerId });
const hasCode = (error: unknown, code: string): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === code;

function refusal(error: unknown): never {
  if (error instanceof Error && error.name === "AbortError") throw stopped();
  return nativeError(error);
}

/** A command, its registration and a withdrawal can each end the wait. */
function linked(...signals: (AbortSignal | undefined)[]) {
  const controller = new AbortController();
  const abort = () => controller.abort(stopped());
  signals.forEach(assertWanted);
  signals.forEach(source => source?.addEventListener("abort", abort, { once: true }));
  return { abort, signal: controller.signal, dispose: () => signals.forEach(source => source?.removeEventListener("abort", abort)) };
}

/** `plugin_web_describe`'s install id: the install identity, `#`, and the count of withdrawals. */
function splitInstallId(installId: string): { identity: string; count: string } {
  const at = installId.lastIndexOf("#");
  return { identity: installId.slice(0, at), count: installId.slice(at + 1) };
}

/**
 * Web access for the plugin host (API 0.1.34). The user is asked here, once per plugin, install and service, and only
 * from a running command; native reads the services from the installed manifest and decides again on every call.
 */
export class PluginWebController implements PluginHostWeb {
  private readonly registrations = new Map<string, Registration>();
  private readonly questions = new SharedQuestions<void>();
  private readonly withdrawing = new Set<{ pluginId: string; serviceId?: string }>();
  private readonly failedReleases = new Set<PluginWebOwnerIds>();

  constructor(private readonly engine: PluginWebEngine, private readonly options: PluginWebControllerOptions = {}) {}

  status(plugin: PluginWebOwner, request: PluginWebStatusRequest, signal?: AbortSignal): Promise<PluginWebStatusResult> {
    return this.call(plugin, signal, () => this.engine.status(owner(plugin), request.serviceId));
  }

  request(plugin: PluginWebOwner, request: PluginWebRequest, command: AbortSignal): Promise<PluginWebRequestHandle> {
    return this.afterPermission(plugin, request.serviceId, command, async signal => {
      const requestId = crypto.randomUUID();
      // A lost answer must not leave a start open past the request's own timeout.
      const timeout = deferredTimeout(request.timeoutMs ?? PluginWebLimits.timeoutMs.default);
      try {
        const reply = await unlessAborted(Promise.race([this.engine.request({ ...request, ...owner(plugin), requestId }), timeout.promise]), signal);
        assertWanted(signal);
        const handle = PluginWebRequestHandleSchema.safeParse(reply);
        if (!handle.success || handle.data.requestId !== requestId) throw fail(UNREADABLE_ANSWER, "notReady");
        return handle.data;
      } catch (error) {
        void this.stop(plugin, requestId);
        throw error;
      } finally { timeout.clear(); }
    });
  }

  poll(plugin: PluginWebOwner, request: PluginWebPollRequest, signal?: AbortSignal): Promise<PluginWebPoll> {
    return this.call(plugin, signal, async active => {
      const answer = await this.engine.poll(owner(plugin), request);
      assertWanted(active);
      const poll = PluginWebPollSchema.safeParse(answer);
      if (poll.success) return poll.data;
      await this.stop(plugin, request.requestId);
      return failedWebPoll(request.cursor);
    });
  }

  cancel(plugin: PluginWebOwner, request: PluginWebCancelRequest, signal?: AbortSignal): Promise<void> {
    // The command can stop waiting even before the request is stopped.
    return unlessAborted(this.call(plugin, undefined, () => this.stop(plugin, request.requestId)), signal);
  }

  signOut(plugin: PluginWebOwner, request: PluginWebSignOutRequest, signal?: AbortSignal): Promise<PluginWebSignOutResult> {
    return this.call(plugin, signal, () => this.engine.signOut(owner(plugin), request.serviceId, request.usedBy));
  }

  /** Pages count as the first service's: its allowance is the one asked for. */
  openPage(plugin: PluginWebOwner, request: PluginWebOpenPageRequest, signal?: AbortSignal): Promise<void> {
    return this.afterPermission(plugin, undefined, signal, () => this.engine.openPage(owner(plugin), request.url));
  }

  cancelAllForPlugin(plugin: PluginWebOwner): Promise<void> {
    this.registrations.get(plugin.ownerId)?.end.abort(stopped());
    this.registrations.delete(plugin.ownerId);
    this.retryReleases();
    return this.release(owner(plugin));
  }

  /** The window goes: every registration that used web access is released. */
  releaseAll(): void {
    this.releaseWhere(() => true);
  }

  private releaseWhere(matches: (registration: Registration) => boolean): void {
    for (const [ownerId, registration] of [...this.registrations]) {
      if (!matches(registration)) continue;
      registration.end.abort(stopped());
      this.registrations.delete(ownerId);
      this.releaseInBackground({ pluginId: registration.pluginId, ownerId });
    }
    this.retryReleases();
  }

  async allowances(): Promise<PluginWebAllowance[]> {
    this.retryReleases();
    return this.engine.allowances();
  }

  /** Takes back one service's allowance, or all of the plugin's (uninstall): its requests stop and its sign-ins go. */
  async disallow(pluginId: string, serviceId?: string): Promise<void> {
    const pending = { pluginId, serviceId };
    this.withdrawing.add(pending);
    try {
      for (const registration of this.registrations.values()) {
        if (registration.pluginId === pluginId) registration.withdrawals.forEach(withdrawn => withdrawn(serviceId));
      }
      this.retryReleases();
      await this.engine.disallow(pluginId, serviceId);
    } finally { this.withdrawing.delete(pending); }
  }

  private registration(plugin: PluginWebOwner): Registration {
    let registration = this.registrations.get(plugin.ownerId);
    if (!registration) {
      registration = { pluginId: plugin.id, waiting: 0, end: new AbortController(), withdrawals: new Set() };
      this.registrations.set(plugin.ownerId, registration);
    }
    return registration;
  }

  private async call<T>(plugin: PluginWebOwner, command: AbortSignal | undefined, send: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const { signal, dispose } = linked(command, this.registration(plugin).end.signal);
    try {
      this.retryReleases();
      const value = await unlessAborted(send(signal), signal);
      assertWanted(signal);
      return value;
    } catch (error) {
      assertWanted(signal);
      return refusal(error);
    } finally { dispose(); }
  }

  /**
   * Runs `send` once the plugin may use the service (`undefined`: the first one), asking the user first when it may not.
   * Asking needs a running command, so a question only ever follows something the user did in the plugin.
   */
  private async afterPermission<T>(plugin: PluginWebOwner, serviceId: string | undefined, command: AbortSignal | undefined,
    send: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const registration = this.registration(plugin);
    assertWanted(command);
    for (const pending of this.withdrawing) {
      if (pending.pluginId === plugin.id && (!pending.serviceId || !serviceId || pending.serviceId === serviceId)) throw stopped();
    }
    const { signal, abort, dispose } = linked(command, registration.end.signal);
    // A page waits on the first service, which is known only once described: any withdrawal of the plugin ends it.
    const withdrawn = (service?: string) => { if (!serviceId || !service || service === serviceId) abort(); };
    registration.withdrawals.add(withdrawn);
    try {
      await this.permission(plugin, registration, serviceId, command !== undefined, signal);
      assertWanted(signal);
      this.retryReleases();
      return await send(signal);
    } catch (error) {
      assertWanted(signal);
      return refusal(error);
    } finally {
      registration.withdrawals.delete(withdrawn);
      dispose();
    }
  }

  private async permission(plugin: PluginWebOwner, registration: Registration, serviceId: string | undefined, mayAsk: boolean,
    signal: AbortSignal): Promise<void> {
    let count: string | undefined;
    let place = false;
    const read = async (active: AbortSignal) => {
      assertWanted(active);
      this.retryReleases();
      const described = await unlessAborted(this.engine.describe(plugin.id), active);
      const install = splitInstallId(described.installId);
      count ??= install.count;
      // An allowance was taken back, or a window of this plugin released, since the first read.
      if (count !== install.count) throw stopped();
      const service = serviceId === undefined ? described.services[0] : described.services.find(candidate => candidate.id === serviceId);
      if (!service) throw fail(serviceId === undefined ? "This plugin names no service." : "The plugin does not name that service.",
        serviceId === undefined ? "notAllowed" : "invalidArgs");
      // Pages are the first service's: its question names them too.
      const pages = service === described.services[0] && described.pages.length > 0 ? described.pages : undefined;
      return { service, pages, installId: described.installId, identity: install.identity };
    };
    try {
      for (;;) {
        const { service, installId, identity } = await read(signal);
        assertWanted(signal);
        if (service.granted) return;
        if (!mayAsk) throw fail("This plugin is not allowed to contact this service.", "notAllowed");
        // Only a call that waits for the user's answer takes one of the waiting places.
        if (!place) {
          if (registration.waiting >= PluginWebLimits.waitingRequests) throw fail("Two requests are already waiting for an answer.", "busy");
          registration.waiting++;
          place = true;
        }
        const key = JSON.stringify([plugin.ownerId, service.id, installId]);
        try {
          await this.questions.ask(key, signal, async question => {
            const dialog = question.dialog = new AbortController();
            const current = await read(dialog.signal);
            assertWanted(dialog.signal);
            if (current.identity !== identity) throw fail(INSTALL_CHANGED);
            if (current.service.granted) return;
            const presenter = this.options.presenter?.();
            if (!presenter?.consentWeb) throw fail("ChemDraft cannot ask for permission here.", "notAllowed");
            const { label, host } = current.service;
            const target = current.pages ? { label, host, pages: current.pages } : { label, host };
            const answer = await unlessAborted(presenter.consentWeb(plugin, target, dialog.signal), dialog.signal);
            assertWanted(dialog.signal);
            if (answer !== "granted") throw fail("Permission to contact this service was declined.", "notAllowed");
            this.retryReleases();
            await unlessAborted(this.engine.allow(plugin.id, service.id, installId, host, true), dialog.signal);
          });
          return;
        } catch (error) {
          // The install changed while the user was asked: ask again about the new one.
          if (!hasCode(error, INSTALL_CHANGED)) throw error;
        }
      }
    } finally {
      if (place) registration.waiting--;
    }
  }

  private async stop(plugin: PluginWebOwner, requestId: string): Promise<void> {
    const ids = owner(plugin);
    for (let attempt = 0; attempt < 2; attempt++) {
      this.retryReleases();
      try { await this.engine.cancel(ids, requestId); return; }
      catch { /* Retry once before releasing the owner. */ }
    }
    const registration = this.registrations.get(plugin.ownerId);
    if (!registration || registration.end.signal.aborted) return;
    registration.end.abort(stopped());
    this.releaseInBackground(ids);
    this.report("ChemDraft could not stop a web request and is stopping this plugin's web access until it is loaded again.");
  }

  private report(message: string): void {
    if (this.options.reportFailure) this.options.reportFailure(message);
    else console.error(message);
  }

  private retryReleases(): void {
    for (const request of [...this.failedReleases]) this.releaseInBackground(request);
  }

  private releaseInBackground(request: PluginWebOwnerIds): void {
    void this.release(request).catch(() => this.report("ChemDraft could not confirm that the plugin's web requests stopped."));
  }

  private async release(request: PluginWebOwnerIds): Promise<void> {
    this.failedReleases.delete(request);
    try { await this.engine.ownerRelease(request); }
    catch (error) { this.failedReleases.add(request); return refusal(error); }
  }
}

function deferredTimeout(ms: number) {
  let timer: ReturnType<typeof setTimeout>;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(fail(UNREADABLE_ANSWER, "notReady")), ms);
  });
  return { promise, clear: () => clearTimeout(timer) };
}

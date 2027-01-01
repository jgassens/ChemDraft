import { describe, expect, it, vi } from "vitest";
import { PluginHost } from "@chemdraft/plugin-host";
import { PluginWebRequestIdSchema, type PluginWebAPI, type PluginWebPoll } from "@chemdraft/plugin-api";
import { INSTALL_CHANGED, INSTALL_CHANGED_MESSAGE } from "../externalTools/externalToolsEngine";
import type { ExternalToolsPresenter } from "../externalTools/ExternalToolsController";
import type { PluginWebDescription, PluginWebEngine, PluginWebStart } from "./pluginWebEngine";
import { PluginWebController } from "./PluginWebController";

const main = { id: "main", label: "Example service", host: "api.example.org", origin: "https://api.example.org", practice: false };
const files = { id: "files", label: "Example files", host: "files.example.org", origin: "https://files.example.org", practice: false };
const described = (granted = false, installId = "installed:one#0"): PluginWebDescription => ({
  installId, services: [{ ...main, granted }, { ...files, granted }], pages: ["pay.example.org"]
});
const running: PluginWebPoll = { text: "", nextCursor: 0, status: { state: "running" } };

function engine() {
  return {
    describe: vi.fn(async (_pluginId: string) => described(true)),
    allow: vi.fn(async (_pluginId: string, _serviceId: string, _installId: string, _host: string, _granted: boolean) => undefined),
    allowances: vi.fn(async () => []),
    disallow: vi.fn(async () => undefined),
    status: vi.fn(async () => ({ allowed: true, signedIn: false })),
    request: vi.fn(async ({ requestId }: PluginWebStart): Promise<unknown> => ({ requestId })),
    poll: vi.fn(async (): Promise<unknown> => running),
    cancel: vi.fn(async () => undefined),
    signOut: vi.fn(async () => ({ deleted: true })),
    openPage: vi.fn(async () => undefined),
    ownerRelease: vi.fn(async () => undefined)
  } satisfies PluginWebEngine;
}
const plugin = { id: "org.example.lab", name: "Lab", ownerId: "owner-1" };
const other = { id: "org.example.other", name: "Other", ownerId: "owner-2" };
const ids = { pluginId: plugin.id, ownerId: plugin.ownerId };
const request = { serviceId: "main", method: "GET" as const, path: "/v1/things" };
function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}
type Ask = NonNullable<ExternalToolsPresenter["consentWeb"]>;
const ask = () => vi.fn<Ask>(async () => "granted");
const presenter = (consentWeb: Ask) => () => ({ consentWeb });
const command = () => new AbortController();
/** A question that stays open until its signal aborts. */
const openQuestion = (asked: { resolve(): void }) => vi.fn<Ask>((_plugin, _service, signal) => {
  asked.resolve();
  return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
});

describe("PluginWebController", () => {
  describe("request", () => {
    it("sends an allowed request with the host's own id and the plugin's owner, and returns only the handle", async () => {
      const e = engine();
      const handle = await new PluginWebController(e).request(plugin, { ...request, useSignIn: true, timeoutMs: 5_000 }, command().signal);
      expect(PluginWebRequestIdSchema.safeParse(handle.requestId).success).toBe(true);
      expect(handle).toStrictEqual({ requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect(e.request).toHaveBeenCalledExactlyOnceWith({ ...request, useSignIn: true, timeoutMs: 5_000, ...ids, requestId: handle.requestId });
      expect(e.describe).toHaveBeenCalledWith(plugin.id);
      expect(e.allow).not.toHaveBeenCalled();
    });

    it("makes a new id for every request", async () => {
      const controller = new PluginWebController(engine());
      const seen = new Set<string>();
      for (let index = 0; index < 5; index++) seen.add((await controller.request(plugin, request, command().signal)).requestId);
      expect(seen.size).toBe(5);
    });

    it("hands native refusals on with their code and sentence", async () => {
      const e = engine();
      e.request.mockRejectedValueOnce(Object.assign(new Error("There is no saved sign-in for this service."), { code: "signedOut" }));
      await expect(new PluginWebController(e).request(plugin, { ...request, useSignIn: true }, command().signal))
        .rejects.toMatchObject({ code: "signedOut", message: "There is no saved sign-in for this service." });
    });

    it("refuses a service the plugin does not name, without asking", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      const consent = ask();
      await expect(new PluginWebController(e, { presenter: presenter(consent) }).request(plugin, { ...request, serviceId: "other" }, command().signal))
        .rejects.toMatchObject({ code: "invalidArgs" });
      expect(consent).not.toHaveBeenCalled();
      expect(e.request).not.toHaveBeenCalled();
    });

    it("cancels, with its own id, a start whose answer it cannot read", async () => {
      const e = engine();
      const controller = new PluginWebController(e);
      for (const answer of [null, {}, { requestId: "someone-else" }, { requestId: 7 }]) {
        e.request.mockResolvedValueOnce(answer);
        await expect(controller.request(plugin, request, command().signal)).rejects.toMatchObject({ code: "notReady" });
        const { requestId } = e.request.mock.calls.at(-1)![0];
        expect(e.cancel).toHaveBeenLastCalledWith(ids, requestId);
      }
    });

    it("cancels a lost start at the request's timeout", async () => {
      vi.useFakeTimers();
      try {
        const e = engine();
        const sent = deferred<void>();
        e.request.mockImplementationOnce(() => { sent.resolve(); return new Promise(() => {}); });
        const result = new PluginWebController(e).request(plugin, { ...request, timeoutMs: 1_000 }, command().signal).catch(error => error);
        await sent.promise;
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(result).resolves.toMatchObject({ code: "notReady" });
        expect(e.cancel).toHaveBeenCalledExactlyOnceWith(ids, e.request.mock.calls[0]![0].requestId);
      } finally { vi.useRealTimers(); }
    });

    it("cancels a request whose command stopped while native was taking it", async () => {
      const e = engine();
      const sent = deferred<void>();
      const answer = deferred<unknown>();
      e.request.mockImplementationOnce(() => { sent.resolve(); return answer.promise; });
      const stop = command();
      const result = new PluginWebController(e).request(plugin, request, stop.signal).catch(error => error);
      await sent.promise;
      stop.abort();
      await expect(result).resolves.toMatchObject({ code: "cancelled" });
      const { requestId } = e.request.mock.calls[0]![0];
      expect(e.cancel).toHaveBeenCalledExactlyOnceWith(ids, requestId);
      answer.resolve({ requestId });
    });

    it("sends nothing for a command that had already ended", async () => {
      const e = engine();
      const stop = command(); stop.abort();
      await expect(new PluginWebController(e).request(plugin, request, stop.signal)).rejects.toMatchObject({ code: "cancelled" });
      expect(e.describe).not.toHaveBeenCalled();
      expect(e.request).not.toHaveBeenCalled();
    });

    it("lets two calls of a plugin wait for an answer at a time, and no more", async () => {
      const e = engine();
      e.describe.mockImplementation(async (pluginId: string) => described(pluginId === other.id));
      const asked = deferred<void>();
      const consent = openQuestion(asked);
      const controller = new PluginWebController(e, { presenter: presenter(consent) });
      const stop = command();
      const waiting = [1, 2].map(() => controller.request(plugin, request, stop.signal).catch(error => error));
      await asked.promise;
      await expect(controller.request(plugin, request, command().signal)).rejects.toMatchObject({ code: "busy" });
      await expect(controller.openPage(plugin, { url: "https://pay.example.org/" }, command().signal)).rejects.toMatchObject({ code: "busy" });
      await controller.request(other, request, command().signal);
      stop.abort();
      await expect(Promise.all(waiting)).resolves.toMatchObject([{ code: "cancelled" }, { code: "cancelled" }]);
      // The places are free again.
      const stopAgain = command();
      const again = [1, 2].map(() => controller.request(plugin, request, stopAgain.signal).catch(error => error));
      await vi.waitFor(() => expect(consent).toHaveBeenCalledTimes(2));
      await expect(controller.request(plugin, request, command().signal)).rejects.toMatchObject({ code: "busy" });
      stopAgain.abort();
      await expect(Promise.all(again)).resolves.toMatchObject([{ code: "cancelled" }, { code: "cancelled" }]);
    });

    it("starts four requests sent together to an allowed service, and leaves the running limit to native", async () => {
      const e = engine();
      const gate = deferred<PluginWebDescription>();
      e.describe.mockReturnValue(gate.promise);
      const controller = new PluginWebController(e);
      const four = [1, 2, 3, 4].map(() => controller.request(plugin, request, command().signal));
      gate.resolve(described(true));
      await expect(Promise.all(four)).resolves.toHaveLength(4);
      expect(e.request).toHaveBeenCalledTimes(4);
      e.request.mockRejectedValueOnce(Object.assign(new Error("The plugin already has four web requests running."), { code: "busy" }));
      await expect(controller.request(plugin, request, command().signal)).rejects.toMatchObject({ code: "busy" });
    });
  });

  describe("the permission question", () => {
    it("asks once for calls at the same time, in native's words, and sends nothing before Allow", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      const asked = deferred<void>();
      const answer = deferred<"granted">();
      const consent = vi.fn<Ask>(() => { asked.resolve(); return answer.promise; });
      const controller = new PluginWebController(e, { presenter: presenter(consent) });
      const first = controller.request(plugin, request, command().signal);
      const second = controller.request(plugin, { ...request, path: "/v1/other" }, command().signal);
      await asked.promise;
      expect(consent).toHaveBeenCalledExactlyOnceWith(plugin, { label: "Example service", host: "api.example.org", pages: ["pay.example.org"] }, expect.any(AbortSignal));
      expect(e.request).not.toHaveBeenCalled();
      expect(e.allow).not.toHaveBeenCalled();
      e.describe.mockResolvedValue(described(true));
      answer.resolve("granted");
      await Promise.all([first, second]);
      expect(consent).toHaveBeenCalledOnce();
      expect(e.allow).toHaveBeenCalledExactlyOnceWith(plugin.id, "main", "installed:one#0", "api.example.org", true);
      expect(e.request).toHaveBeenCalledTimes(2);
      expect(e.allow.mock.invocationCallOrder[0]).toBeLessThan(e.request.mock.invocationCallOrder[0]!);
      await controller.request(plugin, request, command().signal);
      expect(consent).toHaveBeenCalledOnce();
    });

    it("asks about the first service for a page, then opens it", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      const consent = ask();
      await new PluginWebController(e, { presenter: presenter(consent) }).openPage(plugin, { url: "https://pay.example.org/checkout" }, command().signal);
      expect(consent).toHaveBeenCalledExactlyOnceWith(plugin, { label: "Example service", host: "api.example.org", pages: ["pay.example.org"] }, expect.any(AbortSignal));
      expect(e.allow).toHaveBeenCalledExactlyOnceWith(plugin.id, "main", "installed:one#0", "api.example.org", true);
      expect(e.openPage).toHaveBeenCalledExactlyOnceWith(ids, "https://pay.example.org/checkout");
    });

    it("names the pages only in the question for the first service, and only when the manifest names some", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      const consent = ask();
      const controller = new PluginWebController(e, { presenter: presenter(consent) });
      await controller.request(plugin, { ...request, serviceId: "files" }, command().signal);
      expect(consent).toHaveBeenLastCalledWith(plugin, { label: "Example files", host: "files.example.org" }, expect.any(AbortSignal));
      e.describe.mockResolvedValue({ ...described(false), pages: [] });
      await controller.request(other, request, command().signal);
      expect(consent).toHaveBeenLastCalledWith(other, { label: "Example service", host: "api.example.org" }, expect.any(AbortSignal));
      e.describe.mockResolvedValue(described(false));
      await controller.request({ ...plugin, ownerId: "owner-3" }, request, command().signal);
      expect(consent).toHaveBeenLastCalledWith(expect.anything(), { label: "Example service", host: "api.example.org", pages: ["pay.example.org"] },
        expect.any(AbortSignal));
    });

    it("never asks outside a command, nor for status, poll, cancel or sign-out", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      const consent = ask();
      const controller = new PluginWebController(e, { presenter: presenter(consent) });
      await expect(controller.openPage(plugin, { url: "https://pay.example.org/" })).rejects.toMatchObject({ code: "notAllowed" });
      await controller.status(plugin, { serviceId: "main" });
      await controller.poll(plugin, { requestId: "r", cursor: 0 });
      await controller.cancel(plugin, { requestId: "r" });
      await controller.signOut(plugin, { serviceId: "main", usedBy: "r" });
      expect(consent).not.toHaveBeenCalled();
      expect(e.openPage).not.toHaveBeenCalled();
      expect(e.status).toHaveBeenCalledExactlyOnceWith(ids, "main");
      expect(e.signOut).toHaveBeenCalledExactlyOnceWith(ids, "main", "r");
      expect(e.describe).toHaveBeenCalledOnce();
    });

    it("refuses with notAllowed, and sends nothing, when closed or when nobody can ask", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      const declined = vi.fn<Ask>(async () => "declined");
      await expect(new PluginWebController(e, { presenter: presenter(declined) }).request(plugin, request, command().signal))
        .rejects.toMatchObject({ code: "notAllowed", message: "Permission to contact this service was declined." });
      const closed = vi.fn<Ask>(async () => { throw Object.assign(new Error("Permission to contact this service was declined."), { code: "notAllowed" }); });
      await expect(new PluginWebController(e, { presenter: presenter(closed) }).request(plugin, request, command().signal))
        .rejects.toMatchObject({ code: "notAllowed" });
      for (const options of [{}, { presenter: () => undefined }, { presenter: () => ({}) }]) {
        await expect(new PluginWebController(e, options).request(plugin, request, command().signal)).rejects.toMatchObject({ code: "notAllowed" });
      }
      expect(e.allow).not.toHaveBeenCalled();
      expect(e.request).not.toHaveBeenCalled();
    });

    it("refuses only the stopped command when two wait, and withdraws the question when the last one stops", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      const asked = deferred<void>();
      const consent = openQuestion(asked);
      const controller = new PluginWebController(e, { presenter: presenter(consent) });
      const one = command(); const two = command();
      const first = controller.request(plugin, request, one.signal).catch(error => error);
      const second = controller.request(plugin, request, two.signal).catch(error => error);
      await asked.promise;
      one.abort();
      await expect(first).resolves.toMatchObject({ code: "cancelled" });
      expect(consent.mock.calls[0]![2].aborted).toBe(false);
      two.abort();
      await expect(second).resolves.toMatchObject({ code: "cancelled" });
      expect(consent.mock.calls[0]![2].aborted).toBe(true);
      expect(e.allow).not.toHaveBeenCalled();
      expect(e.request).not.toHaveBeenCalled();
      // The places they held are free again.
      e.describe.mockResolvedValue(described(true));
      await Promise.all([controller.request(plugin, request, command().signal), controller.request(plugin, request, command().signal)]);
    });

    it("refuses with cancelled when the allowance is taken back while the question is open, and saves nothing", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      const asked = deferred<void>();
      const consent = openQuestion(asked);
      const controller = new PluginWebController(e, { presenter: presenter(consent) });
      const pending = controller.request(plugin, request, command().signal).catch(error => error);
      await asked.promise;
      await controller.disallow(plugin.id, "main");
      await expect(pending).resolves.toMatchObject({ code: "cancelled" });
      expect(consent.mock.calls[0]![2].aborted).toBe(true);
      expect(e.disallow).toHaveBeenCalledExactlyOnceWith(plugin.id, "main");
      expect(e.allow).not.toHaveBeenCalled();
      expect(e.request).not.toHaveBeenCalled();
    });

    it("refuses with cancelled when native refuses the answer because the question was withdrawn", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      e.allow.mockRejectedValueOnce(Object.assign(new Error("Permission was taken back while the question was open."), { code: "cancelled" }));
      await expect(new PluginWebController(e, { presenter: presenter(ask()) }).request(plugin, request, command().signal))
        .rejects.toMatchObject({ code: "cancelled" });
      expect(e.request).not.toHaveBeenCalled();
    });

    it("refuses with cancelled when the withdrawal count changed before the question", async () => {
      const e = engine();
      e.describe.mockResolvedValueOnce(described(false)).mockResolvedValue(described(false, "installed:one#1"));
      const consent = ask();
      await expect(new PluginWebController(e, { presenter: presenter(consent) }).request(plugin, request, command().signal))
        .rejects.toMatchObject({ code: "cancelled" });
      expect(consent).not.toHaveBeenCalled();
      expect(e.request).not.toHaveBeenCalled();
    });

    it("asks again about the new install when the install changed while the user was asked", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      e.allow.mockImplementationOnce(async () => {
        e.describe.mockResolvedValue(described(false, "installed:two#0"));
        throw Object.assign(new Error(INSTALL_CHANGED_MESSAGE), { code: INSTALL_CHANGED });
      });
      const consent = ask();
      await new PluginWebController(e, { presenter: presenter(consent) }).request(plugin, request, command().signal);
      expect(consent).toHaveBeenCalledTimes(2);
      expect(e.allow.mock.calls.map(call => call[2])).toEqual(["installed:one#0", "installed:two#0"]);
      expect(e.request).toHaveBeenCalledOnce();
    });

    it("asks again about the new address when the service's host changed while the user was asked", async () => {
      const e = engine();
      e.describe.mockResolvedValue(described(false));
      e.allow.mockImplementationOnce(async () => {
        e.describe.mockResolvedValue({ ...described(false), services: [{ ...main, host: "api2.example.org", origin: "https://api2.example.org", granted: false }] });
        throw Object.assign(new Error(INSTALL_CHANGED_MESSAGE), { code: INSTALL_CHANGED });
      });
      const consent = ask();
      await new PluginWebController(e, { presenter: presenter(consent) }).request(plugin, request, command().signal);
      expect(consent.mock.calls.map(call => call[1].host)).toEqual(["api.example.org", "api2.example.org"]);
      expect(e.allow.mock.calls.map(call => call[3])).toEqual(["api.example.org", "api2.example.org"]);
      expect(e.request).toHaveBeenCalledOnce();
    });

    it("takes an allowance that was saved meanwhile without asking", async () => {
      const e = engine();
      e.describe.mockResolvedValueOnce(described(false)).mockResolvedValue(described(true));
      const consent = ask();
      await new PluginWebController(e, { presenter: presenter(consent) }).request(plugin, request, command().signal);
      expect(consent).not.toHaveBeenCalled();
      expect(e.allow).not.toHaveBeenCalled();
      expect(e.request).toHaveBeenCalledOnce();
    });

    it("asks again for another plugin, whose allowance the first does not cover", async () => {
      const e = engine();
      e.describe.mockImplementation(async (pluginId: string) => described(pluginId === plugin.id));
      const consent = ask();
      const controller = new PluginWebController(e, { presenter: presenter(consent) });
      await controller.request(plugin, request, command().signal);
      expect(consent).not.toHaveBeenCalled();
      await controller.request(other, request, command().signal);
      expect(consent).toHaveBeenCalledExactlyOnceWith(other, expect.objectContaining({ host: "api.example.org" }), expect.any(AbortSignal));
      expect(e.allow).toHaveBeenCalledExactlyOnceWith(other.id, "main", "installed:one#0", "api.example.org", true);
    });
  });

  describe("poll, cancel and release", () => {
    it("passes a readable poll on, and stops a request whose poll it cannot read", async () => {
      const e = engine();
      const controller = new PluginWebController(e);
      const finished: PluginWebPoll = { text: "{}", nextCursor: 2, status: { state: "finished", httpStatus: 200 } };
      e.poll.mockResolvedValueOnce(finished);
      await expect(controller.poll(plugin, { requestId: "r", cursor: 0, waitMs: 500 })).resolves.toEqual(finished);
      expect(e.poll).toHaveBeenLastCalledWith(ids, { requestId: "r", cursor: 0, waitMs: 500 });
      for (const answer of [null, {}, { ...running, nextCursor: -1 }, { ...running, status: { state: "paused" } }]) {
        e.poll.mockResolvedValueOnce(answer);
        await expect(controller.poll(plugin, { requestId: "r", cursor: 4 })).resolves.toMatchObject({
          text: "", nextCursor: 4, status: { state: "failed", code: "badReply" }
        });
        expect(e.cancel).toHaveBeenLastCalledWith(ids, "r");
      }
      e.poll.mockRejectedValueOnce(Object.assign(new Error("This web request is no longer available."), { code: "unknownRequest" }));
      await expect(controller.poll(plugin, { requestId: "r", cursor: 0 })).rejects.toMatchObject({ code: "unknownRequest" });
    });

    it("sends and retries a cancel even when the caller has already stopped waiting", async () => {
      const e = engine();
      const first = deferred<undefined>();
      const retry = deferred<void>();
      e.cancel.mockReturnValueOnce(first.promise).mockImplementationOnce(async () => { retry.resolve(); return undefined; });
      const stop = command(); stop.abort();
      await expect(new PluginWebController(e).cancel(plugin, { requestId: "r" }, stop.signal)).rejects.toMatchObject({ code: "cancelled" });
      expect(e.cancel).toHaveBeenCalledExactlyOnceWith(ids, "r");
      first.reject(Object.assign(new Error("Not ready."), { code: "notReady" }));
      await retry.promise;
      expect(e.cancel).toHaveBeenCalledTimes(2);
      expect(e.ownerRelease).not.toHaveBeenCalled();
    });

    it("releases the owner, and reports it plainly, when a request cannot be stopped", async () => {
      const e = engine();
      const reportFailure = vi.fn();
      e.cancel.mockRejectedValue(Object.assign(new Error("test-key-1"), { code: "notReady" }));
      const controller = new PluginWebController(e, { reportFailure });
      await controller.cancel(plugin, { requestId: "r" }).catch(() => undefined);
      expect(e.cancel).toHaveBeenCalledTimes(2);
      await vi.waitFor(() => expect(e.ownerRelease).toHaveBeenCalledExactlyOnceWith(ids));
      expect(reportFailure).toHaveBeenCalledOnce();
      expect(JSON.stringify(reportFailure.mock.calls)).not.toContain("test-key-1");
      await expect(controller.status(plugin, { serviceId: "main" })).rejects.toMatchObject({ code: "cancelled" });
      await expect(controller.request(other, request, command().signal)).resolves.toHaveProperty("requestId");
    });

    it("releases a plugin's owner when it is unregistered, and every owner when the window goes", async () => {
      const e = engine();
      const controller = new PluginWebController(e);
      await controller.request(plugin, request, command().signal);
      await controller.status(other, { serviceId: "main" });
      await controller.cancelAllForPlugin(plugin);
      expect(e.ownerRelease).toHaveBeenCalledExactlyOnceWith(ids);
      await controller.request({ ...plugin, ownerId: "owner-3" }, request, command().signal);
      controller.releaseAll();
      await vi.waitFor(() => expect(e.ownerRelease.mock.calls).toEqual([
        [ids], [{ pluginId: other.id, ownerId: other.ownerId }], [{ pluginId: plugin.id, ownerId: "owner-3" }]
      ]));
    });

    it("retries a failed release before the next call, without delaying it", async () => {
      const e = engine();
      const gate = deferred<undefined>();
      e.ownerRelease.mockRejectedValueOnce(Object.assign(new Error("Not ready."), { code: "notReady" })).mockReturnValueOnce(gate.promise);
      const controller = new PluginWebController(e);
      await expect(controller.cancelAllForPlugin(plugin)).rejects.toMatchObject({ code: "notReady" });
      await controller.request(other, request, command().signal);
      expect(e.ownerRelease.mock.calls).toEqual([[ids], [ids]]);
      gate.resolve(undefined);
    });

    it("lists allowances and takes all of a plugin's back, refusing its new calls meanwhile", async () => {
      const e = engine();
      const gate = deferred<undefined>();
      e.disallow.mockReturnValueOnce(gate.promise);
      const controller = new PluginWebController(e);
      const withdrawal = controller.disallow(plugin.id);
      await expect(controller.request(plugin, request, command().signal)).rejects.toMatchObject({ code: "cancelled" });
      await controller.request(other, request, command().signal);
      gate.resolve(undefined);
      await withdrawal;
      expect(e.disallow).toHaveBeenCalledExactlyOnceWith(plugin.id, undefined);
      await controller.allowances();
      expect(e.allowances).toHaveBeenCalledOnce();
    });
  });

  describe("command and owner lifetimes through the plugin host", () => {
    const commandId = "plugin.lab.send";
    const manifest = {
      id: "org.example.lab", name: "Lab", version: "1", apiVersion: "^0.1.34", entry: "index.js", permissions: ["network.fetch"],
      webAccess: { services: [{ id: "main", label: "Example service", origin: "https://api.example.org" }] },
      contributes: { commands: [{ id: commandId, title: "Send" }] }
    };
    for (const action of ["Stop", "command end", "unregister", "withdraw"] as const) {
      it(`${action} during the question refuses with cancelled, withdraws the question and sends nothing`, async () => {
        const e = engine();
        e.describe.mockResolvedValue(described(false));
        const asked = deferred<void>();
        const consent = openQuestion(asked);
        const controller = new PluginWebController(e, { presenter: presenter(consent) });
        const host = new PluginHost({ web: controller });
        const end = deferred<void>();
        let web!: PluginWebAPI;
        let result!: Promise<unknown>;
        host.registerPlugin(manifest, { commandHandlers: { [commandId]: async context => {
          web = context.web!;
          result = web.request(request).catch(error => error);
          await end.promise;
        } } });
        const invoked = host.invokeCommand(commandId);
        await asked.promise;
        if (action === "Stop") host.stopExternalToolRequests(commandId);
        if (action === "command end") { end.resolve(); await invoked; }
        if (action === "unregister") host.unregisterPlugin(manifest.id);
        if (action === "withdraw") await controller.disallow(manifest.id, "main");
        await expect(result).resolves.toMatchObject({ code: "cancelled" });
        expect(consent.mock.calls[0]![2].aborted).toBe(true);
        expect(e.allow).not.toHaveBeenCalled();
        expect(e.request).not.toHaveBeenCalled();
        if (action === "unregister") {
          expect(e.ownerRelease).toHaveBeenCalledExactlyOnceWith({ pluginId: manifest.id, ownerId: expect.any(String) });
          await expect(web.poll({ requestId: "r", cursor: 0 })).rejects.toMatchObject({ code: "cancelled" });
        }
        end.resolve();
        await invoked.catch(() => undefined);
      });
    }

    it("lets a later command poll and cancel a request an earlier one started, which goes on after it returned", async () => {
      const e = engine();
      const controller = new PluginWebController(e);
      const host = new PluginHost({ web: controller });
      host.registerPlugin({ ...manifest, contributes: { commands: [{ id: commandId, title: "Send" }, { id: "plugin.lab.stop", title: "Stop" }] } }, {
        commandHandlers: {
          [commandId]: context => context.web!.request(request),
          "plugin.lab.stop": async context => {
            const { requestId } = e.request.mock.calls[0]![0];
            await context.web!.poll({ requestId, cursor: 0 });
            await context.web!.cancel({ requestId });
            return requestId;
          }
        }
      });
      const handle = await host.invokeCommand(commandId) as { requestId: string };
      expect(e.cancel).not.toHaveBeenCalled();
      await expect(host.invokeCommand("plugin.lab.stop")).resolves.toBe(handle.requestId);
      const owner = e.request.mock.calls[0]![0].ownerId;
      expect(e.poll).toHaveBeenCalledWith({ pluginId: manifest.id, ownerId: owner }, { requestId: handle.requestId, cursor: 0 });
      expect(e.cancel).toHaveBeenCalledExactlyOnceWith({ pluginId: manifest.id, ownerId: owner }, handle.requestId);
    });
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { INSTALL_CHANGED, UNKNOWN_SIGN_IN_MESSAGE, type ExternalToolsEngine } from "./externalToolsEngine";
import { BROWSER_SIGN_IN_DETAIL, ExternalToolsController, legacySignInResult, STATUS_CHANGED, TERMINAL_SIGN_IN_WAIT_MS, type ExternalToolsPresenter } from "./ExternalToolsController";

const status = (consented = false, installId = "installed:a") => ({ tool: "claude" as const, publisher: "Anthropic", state: "installed" as const, pinnedVersion: "2", pinnedDownloadBytes: 274_675_680, freeDiskBytes: 4_000_000_000, canInstall: true, consented, probedAt: "now", installId });
function engine(): ExternalToolsEngine {
  return { status: vi.fn(async () => status()), install: vi.fn(async () => ({})), cancelInstall: vi.fn(async () => undefined), uninstall: vi.fn(async () => undefined), signIn: vi.fn(async () => ({ launched: true, method: "terminal.command" as const })), signInPoll: vi.fn(async () => ({ state: "waiting" as const })), signInCancel: vi.fn(async () => ({ state: "cancelled" as const })), consentSet: vi.fn(async () => undefined), consentRevoke: vi.fn(async () => undefined), consentClearPlugin: vi.fn(async () => undefined), consentList: vi.fn(async () => []), runStart: vi.fn(async () => ({ runId: "run", pid: 1, cwd: "/tmp", startedAt: "now" })), runPoll: vi.fn(async () => ({ lines: [], nextCursor: 0, droppedLines: 0, status: { state: "running" as const } })), runCancel: vi.fn(async () => undefined), conversationClear: vi.fn(async () => undefined) };
}
const plugin = { id: "plugin", name: "Plugin" };
const request = { tool: "claude" as const, conversationId: "conversation", prompt: "p", systemPrompt: "s", mcpSessionId: "" };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
describe("ExternalToolsController", () => {
  it("passes the MCP session and trusted plugin identity to Rust", async () => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true));
    const controller = new ExternalToolsController(e);
    await controller.run(plugin, { ...request, mcpSessionId: "session-owned-by-plugin" });
    expect(e.runStart).toHaveBeenCalledWith({ ...request, mcpSessionId: "session-owned-by-plugin", pluginId: plugin.id });
  });
  it("maps Rust's MCP ownership refusal to a typed host error without tracking a run", async () => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true));
    vi.mocked(e.runStart).mockRejectedValue({ code: "notOwner", message: "MCP session belongs to another plugin." });
    const controller = new ExternalToolsController(e);
    await expect(controller.run(plugin, { ...request, mcpSessionId: "another-plugins-session" })).rejects.toMatchObject({ code: "notOwner", message: "notOwner" });
    await expect(controller.poll(plugin, { runId: "run", cursor: 0 })).rejects.toThrow("notOwner");
    controller.cancelAllForPlugin(plugin.id);
    expect(e.runCancel).not.toHaveBeenCalled();
  });
  it("hands on every native run refusal as an Error with its own code and message, and other failures as they are", async () => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true));
    const controller = new ExternalToolsController(e);
    vi.mocked(e.runStart).mockRejectedValueOnce({ code: "busy", message: "MCP session is already bound to a run." });
    const refused = await controller.run(plugin, request).catch((reason: unknown) => reason);
    expect(refused).toBeInstanceOf(Error);
    expect(refused).toMatchObject({ code: "busy", message: "MCP session is already bound to a run." });
    expect(String(refused)).not.toContain("[object Object]");
    const failure = Object.assign(new Error("IPC closed."), { code: "ipc" });
    vi.mocked(e.runStart).mockRejectedValueOnce(failure);
    await expect(controller.run(plugin, request)).rejects.toBe(failure);
  });
  it("hands on refusals from polling, cancelling and clearing as Errors too", async () => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true));
    const controller = new ExternalToolsController(e);
    await controller.run(plugin, request);
    vi.mocked(e.runPoll).mockRejectedValueOnce({ code: "unknownRun", message: "Unknown external tool run." });
    vi.mocked(e.runCancel).mockRejectedValueOnce({ code: "unknownRun", message: "Unknown external tool run." });
    vi.mocked(e.conversationClear).mockRejectedValueOnce("A run is using this conversation.");
    const refusals = await Promise.all([
      controller.poll(plugin, { runId: "run", cursor: 0 }),
      controller.cancel(plugin, { runId: "run" }),
      controller.clearConversation(plugin, { tool: "claude", conversationId: "conversation" })
    ].map(call => call.then(() => undefined, (reason: unknown) => reason)));
    for (const refused of refusals) expect(refused).toBeInstanceOf(Error);
    expect(refusals[0]).toMatchObject({ code: "unknownRun", message: "Unknown external tool run." });
    expect(refusals[1]).toMatchObject({ code: "unknownRun", message: "Unknown external tool run." });
    expect(refusals[2]).toMatchObject({ message: "A run is using this conversation." });
  });
  it("refuses, to be asked again, when every attempt at a status is made old while it runs", async () => {
    const e = engine(); vi.mocked(e.signIn).mockResolvedValue({ launched: true, method: "browser", signInId: "s1" });
    const controller = new ExternalToolsController(e);
    // Each check is overtaken by a sign-in starting before it answers, and nothing newer is cached.
    vi.mocked(e.status).mockImplementation(async () => { await controller.signIn(plugin, { tool: "claude" }); return status(true); });
    const refused = await controller.status(plugin, { tool: "claude", refresh: true }).catch((reason: unknown) => reason);
    expect(e.status).toHaveBeenCalledTimes(3);
    expect(refused).toBeInstanceOf(Error);
    expect(refused).toMatchObject({ code: "busy", message: STATUS_CHANGED });
  });
  it("keeps the answer of the later of two status checks, whichever finishes last", async () => {
    const e = engine(); const older = deferred<ReturnType<typeof status>>();
    vi.mocked(e.status).mockReturnValueOnce(older.promise).mockResolvedValueOnce({ ...status(true), signedIn: true } as never);
    const controller = new ExternalToolsController(e);
    const first = controller.status(plugin, { tool: "claude", refresh: true });
    await vi.waitFor(() => expect(e.status).toHaveBeenCalledOnce());
    await expect(controller.status(plugin, { tool: "claude", refresh: true })).resolves.toMatchObject({ signedIn: true });
    older.resolve({ ...status(true), signedIn: false } as never);
    await expect(first).resolves.toMatchObject({ signedIn: true });
    await expect(controller.status(plugin, { tool: "claude" })).resolves.toMatchObject({ signedIn: true });
    expect(e.status).toHaveBeenCalledTimes(2);
  });
  it("checks a Codex status again only while its catalog is still being read, and never shows that sign", async () => {
    const e = engine();
    const codex = { ...status(true), tool: "codex" as const, publisher: "OpenAI" };
    const ready = { ...codex, models: [{ id: "gpt-6.1-sol", label: "GPT-6.1-Sol" }] };
    vi.mocked(e.status).mockResolvedValueOnce({ ...codex, modelsPending: true } as never).mockResolvedValueOnce(ready as never);
    const controller = new ExternalToolsController(e);
    const first = await controller.status(plugin, { tool: "codex" });
    expect(first).not.toHaveProperty("models");
    expect(first).not.toHaveProperty("modelsPending");
    await expect(controller.status(plugin, { tool: "codex" })).resolves.toMatchObject({ models: ready.models });
    await expect(controller.status(plugin, { tool: "codex" })).resolves.toMatchObject({ models: ready.models });
    expect(e.status).toHaveBeenCalledTimes(2);
  });
  it("answers a Codex status without models from its cache until a refresh", async () => {
    const e = engine();
    const codex = { ...status(true), tool: "codex" as const, publisher: "OpenAI" };
    vi.mocked(e.status).mockResolvedValue(codex as never);
    const controller = new ExternalToolsController(e);
    for (let index = 0; index < 3; index += 1) await expect(controller.status(plugin, { tool: "codex" })).resolves.not.toHaveProperty("models");
    expect(e.status).toHaveBeenCalledTimes(1);
    await controller.status(plugin, { tool: "codex", refresh: true });
    expect(e.status).toHaveBeenCalledTimes(2);
    expect(e.status).toHaveBeenLastCalledWith("codex", true, plugin.id);
  });
  it("keeps the still-reading sign of an install's answer to itself", async () => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true));
    const install = vi.fn<ExternalToolsPresenter["install"]>(async () => ({ ...status(true), installId: "installed:a", modelsPending: true }));
    const controller = new ExternalToolsController(e, { consent: vi.fn(), install });
    const installed = await controller.install(plugin, { tool: "claude" }, new AbortController().signal);
    expect(installed).not.toHaveProperty("modelsPending");
    expect(installed).not.toHaveProperty("installId");
    vi.mocked(e.status).mockClear();
    await expect(controller.status(plugin, { tool: "claude" })).resolves.not.toHaveProperty("modelsPending");
    expect(e.status).toHaveBeenCalledOnce();
  });
  it("shows a grant in the cached status although a check answered while the user was asked", async () => {
    const e = engine(); const asked = deferred<"granted">();
    const consent = vi.fn<ExternalToolsPresenter["consent"]>(() => asked.promise);
    const controller = new ExternalToolsController(e, { consent, install: vi.fn() });
    const run = controller.run(plugin, request);
    await vi.waitFor(() => expect(consent).toHaveBeenCalled());
    await expect(controller.status(plugin, { tool: "claude", refresh: true })).resolves.toMatchObject({ consented: false });
    asked.resolve("granted");
    await run;
    await expect(controller.status(plugin, { tool: "claude" })).resolves.toMatchObject({ consented: true });
  });
  it("replaces attachment ids with the prepared files, and sends no such field without them", async () => {
    const native = engine();
    vi.mocked(native.status).mockResolvedValue(status(true));
    const files = [{ kind: "text" as const, name: "a.txt", text: "x" }];
    const read = vi.fn(() => files);
    const controller = new ExternalToolsController(native, undefined, read);
    await controller.run(plugin, { ...request, attachmentIds: ["id-0123456789abcdef"] });
    expect(native.runStart).toHaveBeenLastCalledWith({ ...request, pluginId: "plugin", attachments: files });
    expect(read).toHaveBeenLastCalledWith("plugin", ["id-0123456789abcdef"]);
    read.mockClear();
    for (const plain of [request, { ...request, attachmentIds: [] }]) {
      await controller.run(plugin, plain);
      expect(native.runStart).toHaveBeenLastCalledWith({ ...request, pluginId: "plugin" });
    }
    expect(read).not.toHaveBeenCalled();
  });
  it("starts nothing when the files are refused, before or after the user was asked for permission", async () => {
    const native = engine();
    vi.mocked(native.status).mockResolvedValue(status(false));
    const refusal = Object.assign(new Error("Gone."), { code: "invalidArgs" });
    const refuse = () => { throw refusal; };
    const present = vi.fn();
    const presenter: ExternalToolsPresenter = { consent: present, install: present };
    await expect(new ExternalToolsController(native, presenter, refuse).run(plugin, { ...request, attachmentIds: ["id-0123456789abcdef"] })).rejects.toBe(refusal);
    expect(present).not.toHaveBeenCalled();
    vi.mocked(native.status).mockResolvedValue(status(true));
    const later = vi.fn(refuse).mockImplementationOnce((() => []) as never);
    await expect(new ExternalToolsController(native, presenter, later).run(plugin, { ...request, attachmentIds: ["id-0123456789abcdef"] })).rejects.toBe(refusal);
    await expect(new ExternalToolsController(native).run(plugin, { ...request, attachmentIds: ["id-0123456789abcdef"] })).rejects.toMatchObject({ code: "invalidArgs" });
    expect(native.runStart).not.toHaveBeenCalled();
  });
  it("hands on the sentence of a file Rust refused as an error with its code", async () => {
    const native = engine();
    vi.mocked(native.status).mockResolvedValue(status(true));
    vi.mocked(native.runStart).mockRejectedValue({ code: "invalidArgs", message: "This AI can't read PDFs." });
    const error = await new ExternalToolsController(native, undefined, () => []).run(plugin, { ...request, attachmentIds: ["id-0123456789abcdef"] }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ code: "invalidArgs", message: "This AI can't read PDFs." });
  });
  it("does not start after unloading during status discovery", async () => {
    const e = engine(); const pending = deferred<ReturnType<typeof status>>();
    vi.mocked(e.status).mockReturnValue(pending.promise);
    const presenter = { consent: vi.fn(), install: vi.fn() };
    const controller = new ExternalToolsController(e, presenter);
    const run = controller.run(plugin, request);
    controller.cancelAllForPlugin(plugin.id);
    pending.resolve(status());
    await expect(run).rejects.toThrow("plugin was unloaded");
    expect(presenter.consent).not.toHaveBeenCalled();
    expect(e.runStart).not.toHaveBeenCalled();
  });
  it("aborts consent and does not start after unloading during consent", async () => {
    const e = engine(); const pending = deferred<"granted">();
    const consent = vi.fn<ExternalToolsPresenter["consent"]>(() => pending.promise);
    const controller = new ExternalToolsController(e, { consent, install: vi.fn() });
    const run = controller.run(plugin, request);
    await vi.waitFor(() => expect(consent).toHaveBeenCalled());
    controller.cancelAllForPlugin(plugin.id);
    expect(consent.mock.calls[0][2].aborted).toBe(true);
    pending.resolve("granted");
    await expect(run).rejects.toThrow("plugin was unloaded");
    expect(e.consentSet).not.toHaveBeenCalled();
    expect(e.runStart).not.toHaveBeenCalled();
  });
  it("cancels a process returned after unloading while runStart is pending", async () => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true));
    const pending = deferred<Awaited<ReturnType<ExternalToolsEngine["runStart"]>>>();
    vi.mocked(e.runStart).mockReturnValue(pending.promise);
    const controller = new ExternalToolsController(e);
    const run = controller.run(plugin, request);
    await vi.waitFor(() => expect(e.runStart).toHaveBeenCalled());
    controller.cancelAllForPlugin(plugin.id);
    pending.resolve({ runId: "late", pid: 1, cwd: "/tmp", startedAt: "now" });
    await expect(run).rejects.toThrow("plugin was unloaded");
    expect(e.runCancel).toHaveBeenCalledWith("late");
    await expect(controller.poll(plugin, { runId: "late", cursor: 0 })).rejects.toThrow("notOwner");
  });
  /** Two commands, each with its own signal, waiting on one question. */
  function twoWaiting() {
    const e = engine(); const answer = deferred<"granted">();
    const consent = vi.fn<ExternalToolsPresenter["consent"]>(() => answer.promise);
    const controller = new ExternalToolsController(e, { consent, install: vi.fn() });
    const commands = [new AbortController(), new AbortController()] as const;
    const runs = commands.map(command => controller.run(plugin, request, command.signal));
    const asked = () => vi.waitFor(() => { expect(consent).toHaveBeenCalledOnce(); expect(e.status).toHaveBeenCalledTimes(2); });
    return { e, answer, consent, controller, commands, runs, asked, dialog: () => consent.mock.calls[0]![2] };
  }
  it("withdraws the question of a stopped command, saving and starting nothing even if Allow still arrives", async () => {
    const e = engine(); const answer = deferred<"granted">();
    const consent = vi.fn<ExternalToolsPresenter["consent"]>(() => answer.promise);
    const controller = new ExternalToolsController(e, { consent, install: vi.fn() });
    const command = new AbortController();
    const refused = expect(controller.run(plugin, request, command.signal)).rejects
      .toMatchObject({ code: "cancelled", message: "The request was stopped." });
    await vi.waitFor(() => expect(consent).toHaveBeenCalled());
    command.abort();
    expect(consent.mock.calls[0]![2].aborted).toBe(true);
    await refused;
    answer.resolve("granted");
    await new Promise(resolve => setTimeout(resolve));
    expect(e.consentSet).not.toHaveBeenCalled();
    expect(e.runStart).not.toHaveBeenCalled();
    // The next request asks again.
    await expect(controller.run(plugin, request)).resolves.toMatchObject({ runId: "run" });
    expect(consent).toHaveBeenCalledTimes(2);
  });
  it("asks nothing for a command that stopped before the question", async () => {
    const e = engine(); const consent = vi.fn(async () => "granted" as const);
    const controller = new ExternalToolsController(e, { consent, install: vi.fn() });
    const command = new AbortController(); command.abort();
    await expect(controller.run(plugin, request, command.signal)).rejects.toMatchObject({ code: "cancelled" });
    expect(consent).not.toHaveBeenCalled();
    expect(e.runStart).not.toHaveBeenCalled();
  });
  it.each([0, 1])("keeps a shared question open when only command %i of two stops", async stopped => {
    const h = twoWaiting(); const other = 1 - stopped;
    const refused = expect(h.runs[stopped]).rejects.toMatchObject({ code: "cancelled" });
    await h.asked();
    h.commands[stopped]!.abort();
    await refused;
    expect(h.dialog().aborted).toBe(false);
    h.answer.resolve("granted");
    await expect(h.runs[other]).resolves.toMatchObject({ runId: "run" });
    expect(h.consent).toHaveBeenCalledOnce();
    expect(h.e.consentSet).toHaveBeenCalledOnce();
    expect(h.e.runStart).toHaveBeenCalledOnce();
  });
  it.each([[0, 1], [1, 0]])("withdraws a shared question once command %i and then %i have stopped", async (first, last) => {
    const h = twoWaiting();
    const refused = h.runs.map(run => expect(run).rejects.toMatchObject({ code: "cancelled" }));
    await h.asked();
    h.commands[first]!.abort();
    expect(h.dialog().aborted).toBe(false);
    h.commands[last]!.abort();
    await Promise.all(refused);
    expect(h.dialog().aborted).toBe(true);
    expect(h.e.consentSet).not.toHaveBeenCalled();
    expect(h.e.runStart).not.toHaveBeenCalled();
  });
  it("closes a shared question on unload after the command that opened it has stopped", async () => {
    const h = twoWaiting();
    const refused = [expect(h.runs[0]).rejects.toMatchObject({ code: "cancelled" }), expect(h.runs[1]).rejects.toThrow("plugin was unloaded")];
    await h.asked();
    h.commands[0].abort();
    await refused[0];
    h.controller.cancelAllForPlugin(plugin.id);
    expect(h.dialog().aborted).toBe(true);
    h.answer.resolve("granted");
    await refused[1];
    expect(h.e.consentSet).not.toHaveBeenCalled();
  });
  it("keeps an answer already given when the command stops before the start, and starts nothing", async () => {
    const e = engine(); const saving = deferred<void>();
    vi.mocked(e.consentSet).mockReturnValue(saving.promise);
    const consent = vi.fn(async () => "granted" as const);
    const controller = new ExternalToolsController(e, { consent, install: vi.fn() });
    const command = new AbortController();
    const refused = expect(controller.run(plugin, request, command.signal)).rejects.toMatchObject({ code: "cancelled" });
    await vi.waitFor(() => expect(e.consentSet).toHaveBeenCalled());
    command.abort();
    await refused;
    saving.resolve();
    await new Promise(resolve => setTimeout(resolve));
    await expect(controller.status(plugin, { tool: "claude" })).resolves.toMatchObject({ consented: true });
    expect(e.runStart).not.toHaveBeenCalled();
  });
  it("starts no process for a permitted command that stopped before the start", async () => {
    const e = engine(); const checking = deferred<ReturnType<typeof status>>();
    vi.mocked(e.status).mockReturnValue(checking.promise);
    const controller = new ExternalToolsController(e);
    const command = new AbortController();
    const refused = expect(controller.run(plugin, request, command.signal)).rejects.toMatchObject({ code: "cancelled" });
    await vi.waitFor(() => expect(e.status).toHaveBeenCalled());
    command.abort();
    checking.resolve(status(true));
    await refused;
    expect(e.runStart).not.toHaveBeenCalled();
  });
  it.each(["succeeds", "fails"])("answers with the handle of a run whose command stopped while it was starting, when the cancel %s", async cancel => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true));
    if (cancel === "fails") vi.mocked(e.runCancel).mockRejectedValue(new Error("No such process."));
    const starting = deferred<Awaited<ReturnType<ExternalToolsEngine["runStart"]>>>();
    vi.mocked(e.runStart).mockReturnValue(starting.promise);
    const controller = new ExternalToolsController(e);
    const command = new AbortController();
    const run = controller.run(plugin, request, command.signal);
    await vi.waitFor(() => expect(e.runStart).toHaveBeenCalled());
    command.abort();
    const handle = { runId: "late", pid: 1, cwd: "/tmp", startedAt: "now" };
    starting.resolve(handle);
    await expect(run).resolves.toEqual(handle);
    expect(e.runCancel).toHaveBeenCalledExactlyOnceWith("late");
    // The run is the plugin's, so it can read how the run ended.
    await controller.poll(plugin, { runId: "late", cursor: 0 });
    expect(e.runPoll).toHaveBeenCalledWith({ runId: "late", cursor: 0 });
  });
  it("withdraws the question an install asks when its command ends", async () => {
    const e = engine(); const answer = deferred<"granted">();
    const consent = vi.fn<ExternalToolsPresenter["consent"]>(() => answer.promise);
    const install = vi.fn();
    const controller = new ExternalToolsController(e, { consent, install });
    const command = new AbortController();
    const refused = expect(controller.install(plugin, { tool: "claude" }, command.signal)).rejects.toMatchObject({ code: "cancelled" });
    await vi.waitFor(() => expect(consent).toHaveBeenCalled());
    command.abort();
    expect(consent.mock.calls[0]![2].aborted).toBe(true);
    await refused;
    expect(e.consentSet).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });
  it("does not continue after unloading during consent persistence", async () => {
    const e = engine(); const pending = deferred<void>();
    vi.mocked(e.consentSet).mockReturnValue(pending.promise);
    const controller = new ExternalToolsController(e, { consent: async () => "granted", install: vi.fn() });
    const run = controller.run(plugin, request);
    await vi.waitFor(() => expect(e.consentSet).toHaveBeenCalled());
    controller.cancelAllForPlugin(plugin.id); pending.resolve();
    await expect(run).rejects.toThrow("plugin was unloaded");
    expect(e.runStart).not.toHaveBeenCalled();
  });
  it("rejects an install or sign-in completion after unload and allows a new generation", async () => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true));
    const installing = deferred<ReturnType<typeof status>>();
    const signingIn = deferred<Awaited<ReturnType<ExternalToolsEngine["signIn"]>>>();
    vi.mocked(e.signIn).mockReturnValue(signingIn.promise);
    const install = vi.fn<ExternalToolsPresenter["install"]>(() => installing.promise);
    const controller = new ExternalToolsController(e, { consent: vi.fn(), install });
    const result = controller.install(plugin, { tool: "claude" }, new AbortController().signal);
    const signIn = controller.signIn(plugin, { tool: "claude" });
    await vi.waitFor(() => expect(install).toHaveBeenCalled());
    controller.cancelAllForPlugin(plugin.id);
    expect(install.mock.calls[0][2].aborted).toBe(true);
    installing.resolve(status(true)); signingIn.resolve({ launched: true, method: "terminal.command" });
    await expect(result).rejects.toThrow("plugin was unloaded");
    await expect(signIn).rejects.toThrow("plugin was unloaded");
    await expect(controller.run(plugin, request)).resolves.toMatchObject({ runId: "run" });
  });
  it("grants consent before running and rejects a declined tool", async () => {
    const e = engine(); const controller = new ExternalToolsController(e, { consent: vi.fn(async () => "granted" as const), install: vi.fn() });
    await controller.run(plugin, request);
    expect(e.consentSet).toHaveBeenCalledWith("claude", "plugin", "installed:a", true);
    expect(e.runStart).toHaveBeenCalled();
    await expect(new ExternalToolsController(e, { consent: async () => "declined", install: vi.fn() }).run(plugin, request)).rejects.toThrow("declined");
  });
  it("saves a grant for the install its prompt was shown for, and asks again when that install changed", async () => {
    const e = engine();
    vi.mocked(e.status).mockResolvedValueOnce(status(false, "installed:a")).mockResolvedValueOnce(status(false, "installed:b"));
    vi.mocked(e.consentSet).mockRejectedValueOnce(Object.assign(new Error("changed"), { code: INSTALL_CHANGED }));
    const consent = vi.fn<ExternalToolsPresenter["consent"]>(async () => "granted");
    await new ExternalToolsController(e, { consent, install: vi.fn() }).run(plugin, request);
    expect(vi.mocked(e.consentSet).mock.calls).toEqual([["claude", "plugin", "installed:a", true], ["claude", "plugin", "installed:b", true]]);
    expect(consent).toHaveBeenCalledTimes(2);
    // The install identity stays with the host: no prompt is shown it.
    for (const call of consent.mock.calls) expect(call[1]).not.toHaveProperty("installId");
    expect(e.runStart).toHaveBeenCalledOnce();
  });
  it("does not prompt again when the changed install already holds a grant", async () => {
    const e = engine();
    vi.mocked(e.status).mockResolvedValueOnce(status(false, "installed:a")).mockResolvedValueOnce(status(true, "installed:b"));
    vi.mocked(e.consentSet).mockRejectedValueOnce(Object.assign(new Error("changed"), { code: INSTALL_CHANGED }));
    const consent = vi.fn<ExternalToolsPresenter["consent"]>(async () => "granted");
    await new ExternalToolsController(e, { consent, install: vi.fn() }).run(plugin, request);
    expect(consent).toHaveBeenCalledOnce();
    expect(e.consentSet).toHaveBeenCalledOnce();
    expect(e.runStart).toHaveBeenCalledOnce();
  });
  it("passes on other consent save failures without asking again", async () => {
    const e = engine(); const failure = new Error("consents.json could not be written");
    vi.mocked(e.consentSet).mockRejectedValueOnce(failure);
    const consent = vi.fn<ExternalToolsPresenter["consent"]>(async () => "granted");
    await expect(new ExternalToolsController(e, { consent, install: vi.fn() }).run(plugin, request)).rejects.toBe(failure);
    expect(consent).toHaveBeenCalledOnce();
    expect(e.runStart).not.toHaveBeenCalled();
  });
  it("never returns the install identity to a plugin", async () => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true));
    const install = vi.fn<ExternalToolsPresenter["install"]>(async () => ({ ...status(true), installId: "installed:a" }));
    const controller = new ExternalToolsController(e, { consent: vi.fn(), install });
    expect(await controller.status(plugin, { tool: "claude", refresh: true })).not.toHaveProperty("installId");
    expect(await controller.install(plugin, { tool: "claude" }, new AbortController().signal)).not.toHaveProperty("installId");
  });
  it("enforces run ownership and cancels all owned runs on unregister", async () => {
    const e = engine(); vi.mocked(e.status).mockResolvedValue(status(true)); const controller = new ExternalToolsController(e);
    await controller.run(plugin, request);
    await expect(controller.poll({ id: "other", name: "Other" }, { runId: "run", cursor: 0 })).rejects.toThrow("notOwner");
    controller.cancelAllForPlugin("plugin");
    expect(e.runCancel).toHaveBeenCalledWith("run");
  });
  it("parses every checked-in status wire fixture", async () => {
    const fixtures = Object.values(import.meta.glob("./__fixtures__/wire/status-*.json", { eager: true, import: "default" }));
    const e = engine(); const controller = new ExternalToolsController(e);
    for (const fixture of fixtures) {
      vi.mocked(e.status).mockResolvedValueOnce(fixture as Awaited<ReturnType<ExternalToolsEngine["status"]>>);
      await expect(controller.status(plugin, { tool: (fixture as { tool: "claude" | "codex" }).tool, refresh: true })).resolves.toMatchObject(fixture as object);
    }
  });
});

describe("ExternalToolsController sign-in", () => {
  const browser = { launched: true, method: "browser" as const, signInId: "s1" };
  const signedIn = { ...status(true), signedIn: true };
  it("starts the plugin's own browser sign-in and polls and cancels it by id", async () => {
    const e = engine(); vi.mocked(e.signIn).mockResolvedValue(browser);
    const controller = new ExternalToolsController(e, undefined, undefined, "windows");
    await expect(controller.signIn(plugin, { tool: "claude", account: "api" })).resolves.toEqual(browser);
    expect(e.signIn).toHaveBeenCalledWith("claude", { pluginId: plugin.id, terminal: undefined, account: "api", requestToken: expect.any(String) });
    await expect(controller.signInPoll(plugin, { tool: "claude", signInId: "s1" })).resolves.toEqual({ state: "waiting" });
    expect(e.signInPoll).toHaveBeenCalledWith("claude", plugin.id, "s1");
    await controller.signInCancel(plugin, { tool: "claude", signInId: "s1" });
    expect(e.signInCancel).toHaveBeenCalledWith("claude", plugin.id, "s1");
  });
  it("passes the native refusal of another plugin's or an unknown id on as an Error", async () => {
    const e = engine();
    vi.mocked(e.signInPoll).mockRejectedValueOnce("This sign-in belongs to another plugin.").mockRejectedValueOnce("Unknown sign-in.");
    vi.mocked(e.signIn).mockRejectedValueOnce("ChemDraft cannot give Codex an API key.");
    const controller = new ExternalToolsController(e);
    await expect(controller.signInPoll({ id: "other", name: "Other" }, { tool: "claude", signInId: "s1" })).rejects.toThrow("another plugin");
    expect(e.signInPoll).toHaveBeenCalledWith("claude", "other", "s1");
    await expect(controller.signInPoll(plugin, { tool: "claude", signInId: "nope" })).rejects.toThrow("Unknown sign-in.");
    await expect(controller.signIn(plugin, { tool: "codex", account: "api" })).rejects.toThrow("API key");
  });
  it("answers a plugin built for an older API in its shape, and its status polling sees the sign-in end", async () => {
    const e = engine(); vi.mocked(e.signIn).mockResolvedValue(browser);
    vi.mocked(e.status).mockResolvedValueOnce(status(true)).mockResolvedValueOnce(status(true)).mockResolvedValueOnce(signedIn);
    const controller = new ExternalToolsController(e, undefined, undefined, "macos");
    expect(await controller.status(plugin, { tool: "claude" })).not.toHaveProperty("signedIn");
    await expect(controller.signIn(plugin, { tool: "claude" }, { legacy: true })).resolves.toEqual({ launched: true, method: "terminal.command", detail: BROWSER_SIGN_IN_DETAIL });
    // Starting drops the cached status once; while waiting, the next read is cached again.
    await controller.status(plugin, { tool: "claude" });
    await controller.status(plugin, { tool: "claude" });
    expect(e.status).toHaveBeenCalledTimes(2);
    // Done: the cache is dropped and the next read is the native, fresh one, without the plugin asking to refresh.
    vi.mocked(e.signInPoll).mockResolvedValueOnce({ state: "done" });
    await expect(controller.status(plugin, { tool: "claude" })).resolves.toMatchObject({ signedIn: true });
    expect(e.status).toHaveBeenLastCalledWith("claude", undefined, plugin.id);
    // Once ended, it is no longer polled or cancelled.
    const polls = vi.mocked(e.signInPoll).mock.calls.length;
    await controller.status(plugin, { tool: "claude" });
    controller.cancelAllForPlugin(plugin.id);
    expect(e.signInPoll).toHaveBeenCalledTimes(polls);
    expect(e.signInCancel).not.toHaveBeenCalled();
  });
  it("names the older method by platform and keeps a Terminal launch as it was", () => {
    expect(legacySignInResult(browser, "windows")).toEqual({ launched: true, method: "newConsole", detail: BROWSER_SIGN_IN_DETAIL });
    expect(legacySignInResult(browser, "macos")).toEqual({ launched: true, method: "terminal.command", detail: BROWSER_SIGN_IN_DETAIL });
    expect(legacySignInResult({ launched: true, method: "newConsole" }, "windows")).toEqual({ launched: true, method: "newConsole" });
  });
  it("stops a plugin's sign-ins when it is unloaded, including one that starts as it unloads", async () => {
    const e = engine(); vi.mocked(e.signIn).mockResolvedValueOnce(browser);
    const controller = new ExternalToolsController(e);
    await controller.signIn(plugin, { tool: "claude" });
    controller.cancelAllForPlugin(plugin.id);
    expect(e.signInCancel).toHaveBeenCalledWith("claude", plugin.id, "s1");
    const late = deferred<typeof browser>();
    vi.mocked(e.signIn).mockReturnValueOnce(late.promise);
    const signIn = controller.signIn(plugin, { tool: "codex" });
    controller.cancelAllForPlugin(plugin.id);
    late.resolve({ ...browser, signInId: "s2" });
    await expect(signIn).rejects.toThrow("plugin was unloaded");
    // Rust ends it on the cancel that names its start; its id is never kept.
    expect(e.signInCancel).toHaveBeenLastCalledWith("codex", plugin.id, undefined, expect.any(String));
    vi.mocked(e.signInCancel).mockClear();
    controller.cancelAllForPlugin(plugin.id);
    expect(e.signInCancel).not.toHaveBeenCalled();
  });
  it("tells Rust at once to stop a sign-in that is still starting when the plugin is unloaded", async () => {
    const e = engine(); const late = deferred<typeof browser>();
    vi.mocked(e.signIn).mockReturnValueOnce(late.promise);
    const controller = new ExternalToolsController(e);
    const signIn = controller.signIn(plugin, { tool: "codex" });
    await vi.waitFor(() => expect(e.signIn).toHaveBeenCalled());
    controller.cancelAllForPlugin(plugin.id);
    // No id yet, and only for the program that is starting: the token the start was sent with, so Rust stops the start
    // even when this cancel reaches it first.
    const token = vi.mocked(e.signIn).mock.calls[0][1].requestToken;
    expect(token).toEqual(expect.any(String));
    expect(vi.mocked(e.signInCancel).mock.calls).toEqual([["codex", plugin.id, undefined, token]]);
    late.resolve(browser);
    await expect(signIn).rejects.toThrow("plugin was unloaded");
    // Every start has a token of its own.
    vi.mocked(e.signIn).mockResolvedValueOnce(browser);
    await controller.signIn(plugin, { tool: "codex" });
    expect(vi.mocked(e.signIn).mock.calls[1][1].requestToken).not.toBe(token);
  });
  it.each(["revoke", "clear"] as const)("refuses and stops a sign-in that starts while consent is withdrawn (%s)", async how => {
    const e = engine(); const late = deferred<typeof browser>();
    vi.mocked(e.signIn).mockReturnValueOnce(late.promise);
    const controller = new ExternalToolsController(e);
    const signIn = controller.signIn(plugin, { tool: "claude" });
    await vi.waitFor(() => expect(e.signIn).toHaveBeenCalled());
    if (how === "revoke") await controller.consentRevoke("claude", plugin.id);
    else await controller.consentClearPlugin(plugin.id);
    late.resolve(browser);
    await expect(signIn).rejects.toThrow("withdrawn");
    expect(e.signInCancel).toHaveBeenLastCalledWith("claude", plugin.id, undefined, vi.mocked(e.signIn).mock.calls[0][1].requestToken);
    // Another program's consent, or another plugin's, stops nothing.
    vi.mocked(e.signInCancel).mockClear();
    const other = deferred<typeof browser>();
    vi.mocked(e.signIn).mockReturnValueOnce(other.promise);
    const allowed = controller.signIn(plugin, { tool: "claude" });
    await controller.consentRevoke("codex", plugin.id);
    await controller.consentClearPlugin("other");
    other.resolve(browser);
    await expect(allowed).resolves.toEqual(browser);
    expect(e.signInCancel).not.toHaveBeenCalled();
    // One that already runs is stopped too.
    await controller.consentRevoke("claude", plugin.id);
    expect(vi.mocked(e.signInCancel).mock.calls).toEqual([["claude", plugin.id, "s1"]]);
  });
  it.each(["start", "end", "stop"] as const)("never answers with or keeps a status check that began before a sign-in's %s", async event => {
    const e = engine(); const old = deferred<typeof signedIn>();
    const controller = new ExternalToolsController(e);
    vi.mocked(e.signIn).mockResolvedValue(browser);
    if (event !== "start") await controller.signIn(plugin, { tool: "claude" });
    vi.mocked(e.status).mockReturnValueOnce(old.promise).mockResolvedValue(signedIn as never);
    const check = controller.status(plugin, { tool: "claude" });
    await vi.waitFor(() => expect(e.status).toHaveBeenCalledOnce());
    if (event === "start") await controller.signIn(plugin, { tool: "claude" });
    else if (event === "end") {
      vi.mocked(e.signInPoll).mockResolvedValueOnce({ state: "done" });
      await controller.signInPoll(plugin, { tool: "claude", signInId: "s1" });
    } else await controller.signInCancel(plugin, { tool: "claude", signInId: "s1" });
    old.resolve({ ...signedIn, signedIn: false });
    await expect(check).resolves.toMatchObject({ signedIn: true });
    await expect(controller.status(plugin, { tool: "claude" })).resolves.toMatchObject({ signedIn: true });
  });
  it("keeps a sign-in through a poll that fails for a passing reason, and drops it when it is unknown", async () => {
    const e = engine(); vi.mocked(e.signIn).mockResolvedValue(browser);
    vi.mocked(e.status).mockResolvedValue(status(true));
    const controller = new ExternalToolsController(e);
    await controller.signIn(plugin, { tool: "claude" });
    vi.mocked(e.signInPoll).mockRejectedValueOnce("IPC failed.").mockRejectedValueOnce(new Error("IPC failed."));
    await controller.status(plugin, { tool: "claude" });
    await expect(controller.signInPoll(plugin, { tool: "claude", signInId: "s1" })).rejects.toThrow("IPC failed.");
    // Its end is still noticed, and until then an unload still stops it.
    vi.mocked(e.signInPoll).mockResolvedValueOnce({ state: "done" });
    vi.mocked(e.status).mockResolvedValue(signedIn as never);
    await expect(controller.status(plugin, { tool: "claude" })).resolves.toMatchObject({ signedIn: true });
    await controller.signIn(plugin, { tool: "claude" });
    vi.mocked(e.signInPoll).mockRejectedValueOnce("IPC failed.");
    await controller.status(plugin, { tool: "claude" });
    controller.cancelAllForPlugin(plugin.id);
    expect(vi.mocked(e.signInCancel).mock.calls).toEqual([["claude", plugin.id, "s1"]]);
    // Unknown means over, unless it was asked for another program.
    await controller.signIn(plugin, { tool: "claude" });
    vi.mocked(e.signInCancel).mockClear();
    vi.mocked(e.signInPoll).mockRejectedValue(UNKNOWN_SIGN_IN_MESSAGE);
    await expect(controller.signInPoll(plugin, { tool: "codex", signInId: "s1" })).rejects.toThrow(UNKNOWN_SIGN_IN_MESSAGE);
    controller.cancelAllForPlugin(plugin.id);
    expect(e.signInCancel).toHaveBeenCalledOnce();
    await controller.signIn(plugin, { tool: "claude" });
    await controller.status(plugin, { tool: "claude" });
    controller.cancelAllForPlugin(plugin.id);
    expect(e.signInCancel).toHaveBeenCalledOnce();
  });
  describe("in a terminal window", () => {
    afterEach(() => { vi.useRealTimers(); });
    const other = { id: "other", name: "Other" };
    const start = async () => {
      vi.useFakeTimers();
      const e = engine(); vi.mocked(e.status).mockResolvedValue({ ...signedIn, signedIn: false } as never);
      const controller = new ExternalToolsController(e);
      await controller.signIn(plugin, { tool: "claude", terminal: true });
      return { e, controller };
    };
    it("asks natively at every status, for every plugin, until one shows it signed in", async () => {
      const { e, controller } = await start();
      for (const asking of [plugin, other, plugin]) {
        await expect(controller.status(asking, { tool: "claude" })).resolves.toMatchObject({ signedIn: false });
        // The native cache is as old: ask past it too.
        expect(e.status).toHaveBeenLastCalledWith("claude", true, asking.id);
      }
      vi.mocked(e.status).mockResolvedValue(signedIn as never);
      await expect(controller.status(plugin, { tool: "claude" })).resolves.toMatchObject({ signedIn: true });
      expect(e.status).toHaveBeenCalledTimes(4);
      await controller.status(plugin, { tool: "claude" });
      expect(e.status).toHaveBeenCalledTimes(4);
    });
    it("uses the cache again after ten minutes, and for the other program throughout", async () => {
      const { e, controller } = await start();
      const codex = { ...signedIn, signedIn: false, tool: "codex" as const, models: [] };
      vi.mocked(e.status).mockResolvedValue(codex as never);
      await controller.status(plugin, { tool: "codex" });
      await controller.status(plugin, { tool: "codex" });
      expect(e.status).toHaveBeenCalledOnce();
      vi.mocked(e.status).mockClear().mockResolvedValue({ ...codex, tool: "claude" } as never);
      vi.advanceTimersByTime(TERMINAL_SIGN_IN_WAIT_MS);
      await controller.status(plugin, { tool: "claude" });
      await controller.status(plugin, { tool: "claude" });
      expect(e.status).toHaveBeenCalledOnce();
    });
  });
});

import { describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@chemdraft/chem-core";
import { AssistantCapabilityPermissions } from "@chemdraft/plugin-api";
import type {
  PluginCommandContext, PluginCommandInput, PluginOverlayAttachmentContent, PluginPermission, PluginWebAPI, PluginWebPoll
} from "@chemdraft/plugin-api";
import { PluginHost, type PluginHostAttachmentReader, type PluginHostWeb, type RegisterPluginOptions, type SharedAssistantRequestBinding } from "./index";

const request = { serviceId: "main", method: "GET", path: "/v1/things?x=1" } as const;
const handle = { requestId: "req-1" };
const running: PluginWebPoll = { text: "", nextCursor: 0, status: { state: "running" } };
const id = (name: string) => `${name}-0123456789abcdef`;
const refusal = { code: "cancelled", message: "The request was stopped." };
const image: PluginOverlayAttachmentContent = { kind: "image", name: "one.png", mediaType: "image/png", base64: "iVBORw0K" };
const webAccess = { services: [{ id: "main", label: "Example service", origin: "https://api.example.org" }], pages: ["pay.example.org"] };

function implementation(overrides: Partial<PluginHostWeb> = {}) {
  return {
    status: vi.fn(async () => ({ allowed: true, signedIn: false })),
    request: vi.fn(async (_plugin: unknown, _request: unknown, _signal: AbortSignal) => handle),
    poll: vi.fn(async () => running),
    cancel: vi.fn(async () => undefined),
    signOut: vi.fn(async () => ({ deleted: true })),
    openPage: vi.fn(async () => undefined),
    cancelAllForPlugin: vi.fn(),
    ...overrides
  };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { open, promise };
}

const permissions: PluginPermission[] = ["network.fetch", "assistant.run", "native.execute"];
function manifest(name: string, apiVersion = "^0.1.34", declared: PluginPermission[] = permissions, overlay = true) {
  const commandId = `plugin.${name}.send`;
  const current = !/^\^?0\.1\.(?:[0-9]|[12][0-9]|3[0-3])$/.test(apiVersion);
  return { id: `org.test.${name}`, name, version: "0", apiVersion, entry: "x", permissions: overlay ? [...declared, "ui.canvas" as const] : declared,
    ...(current && declared.includes("network.fetch") ? { webAccess } : {}),
    contributes: { commands: [{ id: commandId, title: "Send" }, { id: `plugin.${name}.other`, title: "Other" }],
      ...(overlay ? { canvasOverlays: [{ id: `overlay.${name}.main`, title: name, icon: "data:image/png;base64,YQ==", commandId,
        attachments: { kinds: ["image", "pdf"] }, prompt: { kind: "prompt", id: "composer", commandId } }] } : {}) } };
}
const input = (name: string, ...files: string[]): PluginCommandInput => ({ source: "overlay", overlayId: `overlay.${name}.main`,
  sectionId: "composer", control: "prompt", text: "Draw",
  ...(files.length ? { attachments: files.map(file => ({ id: id(file), name: `${file}.png`, kind: "image" as const, byteSize: 1 })) } : {}) });

/** Registers a plugin whose `send` command runs `handler`, and returns what a test needs to drive it. */
function setUp(options: { web?: PluginHostWeb | undefined; reader?: PluginHostAttachmentReader | undefined; apiVersion?: string; name?: string } = {}) {
  const name = options.name ?? "web";
  const engine = "web" in options ? options.web : implementation();
  const reader = "reader" in options ? options.reader : vi.fn<PluginHostAttachmentReader>(async () => image);
  const host = new PluginHost({ ...(engine ? { web: engine } : {}), ...(reader ? { readAttachment: reader } : {}),
    overlays: { setStatus: vi.fn(), setContent: vi.fn() } });
  const register = (handler: (context: PluginCommandContext) => unknown, apiVersion = options.apiVersion,
    other: (context: PluginCommandContext) => unknown = () => undefined) =>
    host.registerPlugin(manifest(name, apiVersion), { commandHandlers: { [`plugin.${name}.send`]: handler as never, [`plugin.${name}.other`]: other as never } });
  return { host, engine, reader, name, register, send: (...files: string[]) => host.invokeCommand(`plugin.${name}.send`, { input: input(name, ...files) }) };
}

const allCalls = (web: PluginWebAPI) => [
  () => web.status({ serviceId: "main" }), () => web.request(request), () => web.poll({ requestId: "req-1", cursor: 0 }),
  () => web.cancel({ requestId: "req-1" }), () => web.signOut({ serviceId: "main" }), () => web.openPage({ url: "https://pay.example.org/x" })
];

describe("context.web", () => {
  it("is present only for a plugin declaring 0.1.34 with network.fetch, on a host that supplies it", async () => {
    const seen: Record<string, unknown> = {};
    const cases: [string, string | undefined, boolean, PluginPermission[]][] = [
      ["current", "^0.1.34", true, permissions], ["older", "^0.1.33", true, permissions], ["oldest", "^0.1.8", true, permissions],
      ["exact", "0.1.33", true, permissions], ["bare", "^0.1.34", false, permissions], ["undeclared", "^0.1.34", true, []]
    ];
    for (const [name, apiVersion, supplied, declared] of cases) {
      const host = new PluginHost({ ...(supplied ? { web: implementation() } : {}) });
      host.registerPlugin(manifest(name, apiVersion, declared, false), { commandHandlers: {
        [`plugin.${name}.send`]: ((context: PluginCommandContext) => { seen[name] = context.web === undefined ? "absent" : Object.keys(context.web).sort(); }) as never,
        [`plugin.${name}.other`]: () => undefined } });
      await host.invokeCommand(`plugin.${name}.send`);
    }
    expect(seen).toEqual({ current: ["cancel", "openPage", "poll", "request", "signOut", "status"],
      older: "absent", oldest: "absent", exact: "absent", bare: "absent", undeclared: "absent" });
  });

  it("sends each call to the service with the plugin's owner, and checks the permission again on every call", async () => {
    const engine = implementation();
    const { host, name, register, send } = setUp({ web: engine });
    register(async context => {
      const web = context.web!;
      await expect(web.status({ serviceId: "main" })).resolves.toEqual({ allowed: true, signedIn: false });
      await expect(web.request({ ...request, method: "POST", body: { a: 1 }, useSignIn: true })).resolves.toEqual(handle);
      await expect(web.poll({ requestId: "req-1", cursor: 0, waitMs: 10 })).resolves.toEqual(running);
      await expect(web.cancel({ requestId: "req-1" })).resolves.toBeUndefined();
      await expect(web.signOut({ serviceId: "main", usedBy: "req-1" })).resolves.toEqual({ deleted: true });
      await expect(web.openPage({ url: "https://pay.example.org/x" })).resolves.toBeUndefined();
      const plugin = host.getPlugin(`org.test.${name}`)!;
      const granted = plugin.permissions;
      plugin.permissions = new Set([...granted].filter(permission => permission !== "network.fetch"));
      for (const call of allCalls(web)) await expect(call()).rejects.toMatchObject({ code: "notAllowed" });
      plugin.permissions = granted;
      await expect(web.status({ serviceId: "main" })).resolves.toBeDefined();
    });
    await send();
    const owner = vi.mocked(engine.request).mock.calls[0]![0];
    expect(owner).toEqual({ id: `org.test.${name}`, name, ownerId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
    expect(engine.status).toHaveBeenNthCalledWith(1, owner, { serviceId: "main" }, expect.any(AbortSignal));
    expect(engine.request).toHaveBeenCalledExactlyOnceWith(owner, { ...request, method: "POST", body: { a: 1 }, useSignIn: true }, expect.any(AbortSignal));
    expect(engine.poll).toHaveBeenCalledExactlyOnceWith(owner, { requestId: "req-1", cursor: 0, waitMs: 10 }, expect.any(AbortSignal));
    expect(engine.cancel).toHaveBeenCalledExactlyOnceWith(owner, { requestId: "req-1" }, expect.any(AbortSignal));
    expect(engine.signOut).toHaveBeenCalledExactlyOnceWith(owner, { serviceId: "main", usedBy: "req-1" }, expect.any(AbortSignal));
    expect(engine.openPage).toHaveBeenCalledExactlyOnceWith(owner, { url: "https://pay.example.org/x" }, expect.any(AbortSignal));
    // Every refused call stopped at the host.
    expect(engine.status).toHaveBeenCalledTimes(2);
  });

  it("checks the declared API again on every call", async () => {
    const engine = implementation();
    const { host, name, register, send } = setUp({ web: engine });
    register(async context => {
      const plugin = host.getPlugin(`org.test.${name}`)!;
      plugin.manifest = { ...plugin.manifest, apiVersion: "^0.1.33" };
      for (const call of allCalls(context.web!)) await expect(call()).rejects.toMatchObject({ code: "notAllowed" });
    });
    await send();
    for (const method of [engine.status, engine.request, engine.poll, engine.cancel, engine.signOut, engine.openPage]) expect(method).not.toHaveBeenCalled();
  });

  it("keeps the original owner when a plugin is replaced during the document read", async () => {
    const engine = implementation();
    const reading = gate();
    const resume = gate();
    const host = new PluginHost({ web: engine, getActiveDocument: async () => {
      reading.open();
      await resume.promise;
      return undefined;
    } });
    const plugin = manifest("web");
    const register = () => host.registerPlugin(plugin, { commandHandlers: {
      "plugin.web.send": context => context.web!.request(request),
      "plugin.web.other": () => undefined
    } });
    register();
    const pending = host.invokeCommand("plugin.web.send");
    await reading.promise;
    host.unregisterPlugin(plugin.id);
    register();
    resume.open();
    await expect(pending).rejects.toMatchObject(refusal);
    expect(engine.request).not.toHaveBeenCalled();
    await expect(host.invokeCommand("plugin.web.send")).resolves.toEqual(handle);
    expect(engine.request).toHaveBeenCalledOnce();
  });

  it("ends a plugin's requests when it is unregistered, and refuses what is left of its context", async () => {
    const engine = implementation();
    const { host, name, register, send } = setUp({ web: engine });
    let kept!: PluginWebAPI;
    register(context => { kept = context.web!; });
    await send();
    host.unregisterPlugin(`org.test.${name}`);
    expect(engine.cancelAllForPlugin).toHaveBeenCalledWith({ id: `org.test.${name}`, name, ownerId: expect.any(String) });
    for (const call of allCalls(kept)) await expect(call()).rejects.toMatchObject(refusal);
    // The next registration of the same id owns nothing of the old one.
    register(async context => {
      await context.web!.request(request);
      for (const call of allCalls(kept)) await expect(call()).rejects.toMatchObject(refusal);
    });
    await send();
    expect(engine.status).not.toHaveBeenCalled();
    expect(engine.poll).not.toHaveBeenCalled();
    expect(vi.mocked(engine.request).mock.calls[0]![0]).not.toEqual(vi.mocked(engine.cancelAllForPlugin).mock.calls[0]![0]);
  });

  it("gives the plugin a new owner when the worker of its registration ends, and ignores any other registration", async () => {
    const engine = implementation();
    const host = new PluginHost({ web: engine });
    const plugin = manifest("web", "^0.1.34", ["network.fetch"], false);
    const running = gate();
    const options = { commandHandlers: {
      "plugin.web.send": (async (context: PluginCommandContext) => { await running.promise; return context.web!.request(request); }) as never,
      "plugin.web.other": ((context: PluginCommandContext) => context.web!.request(request)) as never
    } };
    host.registerPlugin(plugin, options);
    const during = host.invokeCommand("plugin.web.send");
    await host.invokeCommand("plugin.web.other");
    const first = vi.mocked(engine.request).mock.calls[0]![0] as { id: string; ownerId: string };

    // A worker that never became this registration changes nothing.
    host.renewWebOwner(plugin.id, { commandHandlers: {} });
    host.renewWebOwner("org.test.unknown", options);
    expect(engine.cancelAllForPlugin).not.toHaveBeenCalled();
    await host.invokeCommand("plugin.web.other");
    expect(vi.mocked(engine.request).mock.calls[1]![0]).toBe(first);

    host.renewWebOwner(plugin.id, options);
    expect(engine.cancelAllForPlugin).toHaveBeenCalledExactlyOnceWith(first);
    // The command that was running keeps its old owner, which has ended.
    running.open();
    await expect(during).rejects.toMatchObject(refusal);
    expect(engine.request).toHaveBeenCalledTimes(2);
    // The next command works under a new owner of the same plugin.
    await host.invokeCommand("plugin.web.other");
    const next = vi.mocked(engine.request).mock.calls[2]![0] as { id: string; ownerId: string };
    expect(next.id).toBe(first.id);
    expect(next.ownerId).not.toBe(first.ownerId);
    host.renewWebOwner(plugin.id, options);
    expect(engine.cancelAllForPlugin).toHaveBeenLastCalledWith(next);
  });

  it("does not fail an unregister when the service cannot confirm the stop", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [index, failing] of [() => { throw new Error("boom"); }, () => Promise.reject(new Error("boom"))].entries()) {
      const { host, name, register } = setUp({ web: implementation({ cancelAllForPlugin: failing }), name: `stop${index}` });
      register(() => undefined);
      expect(() => host.unregisterPlugin(`org.test.${name}`)).not.toThrow();
    }
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(quiet).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(quiet.mock.calls)).not.toContain("boom");
    quiet.mockRestore();
  });
});

describe("what the host checks on the way in and out", () => {
  it("refuses a malformed request with code invalidArgs and a sentence, never reaching the service", async () => {
    const engine = implementation();
    const { register, send } = setUp({ web: engine });
    const errors: unknown[] = [];
    register(async context => {
      const web = context.web!;
      const post = { ...request, method: "POST" } as const;
      for (const call of [
        () => web.request({ ...request, path: "/v1/../x" }), () => web.request({ ...request, path: "https://api.example.org/x" }),
        () => web.request({ ...request, path: "//api.example.org/x" }), () => web.request({ ...request, path: "/x#test-key-1" }),
        () => web.request({ ...request, body: {} }), () => web.request({ ...post, useSignIn: true, saveSignIn: { field: "token" } }),
        () => web.request({ ...post, saveSignIn: { field: "1 bad" } }), () => web.request({ ...request, method: "PATCH" as never }),
        () => web.request({ ...request, timeoutMs: 10 }), () => web.request({ ...request, maxReplyBytes: 0 }),
        () => web.request({ ...request, origin: "https://api.example.org" } as never), () => web.request({ ...request, headers: { a: "test-key-1" } } as never),
        () => web.request({ ...post, saveSignIn: { field: "token" }, maxReplyBytes: 65_537 }), () => web.request({ ...post, body: { f: () => 1 } } as never),
        () => web.request({ ...request, ["test-key-1\n".repeat(100)]: true } as never),
        () => web.status({ serviceId: "Main" }), () => web.status({ serviceId: "main", refresh: true } as never),
        () => web.poll({ requestId: "r", cursor: 1e100 }), () => web.poll({ requestId: "r", cursor: 0, waitMs: 5_000 }),
        () => web.poll({ requestId: "has space", cursor: 0 }), () => web.cancel({ requestId: "" }),
        () => web.signOut({ serviceId: "main", usedBy: "" }), () => web.openPage({ url: "https://pay.example.org/a b" }),
        () => web.poll(undefined as never), () => web.status(null as never)
      ]) errors.push(await call().catch((error: unknown) => error));
    });
    await send();
    expect(errors).toHaveLength(25);
    for (const error of errors) {
      expect(error).toMatchObject({ code: "invalidArgs", message: expect.stringMatching(/^[^\p{Cc}]{1,199}\.$/u) });
      expect((error as Error).message).not.toContain("test-key-1");
    }
    for (const method of [engine.status, engine.request, engine.poll, engine.cancel, engine.signOut, engine.openPage]) expect(method).not.toHaveBeenCalled();
  });

  it("refuses an answer that carries more than a plugin may see, without repeating any of it", async () => {
    const secret = "test-key-1";
    const engine = implementation({
      status: vi.fn(async () => ({ allowed: true, signedIn: true, origin: `https://api.example.org/?key=${secret}` })) as never,
      request: vi.fn(async () => ({ ...handle, authorization: `Bearer ${secret}` })) as never,
      signOut: vi.fn(async () => ({ deleted: true, token: secret })) as never
    });
    const { register, send } = setUp({ web: engine });
    const errors: Error[] = [];
    register(async context => {
      const web = context.web!;
      for (const call of [() => web.status({ serviceId: "main" }), () => web.request(request), () => web.signOut({ serviceId: "main" })]) {
        errors.push(await call().then(() => new Error("accepted"), (error: Error) => error));
      }
    });
    await send();
    expect(errors).toHaveLength(3);
    for (const error of errors) {
      expect(error).toMatchObject({ code: "notReady", message: "Web access is not ready to use." });
      expect(JSON.stringify([error.message, error.stack])).not.toContain(secret);
    }
  });

  it("never cancels by an id read from an invalid handle", async () => {
    const answers = [{ ...handle, extra: 1 }, { requestId: "r".repeat(129) }, { requestId: 7 }, { requestId: "has space" }, null];
    const engine = implementation({ request: vi.fn(async () => answers.shift()) as never });
    const { register, send } = setUp({ web: engine });
    const errors: unknown[] = [];
    register(async context => {
      for (let turn = 0; turn < 5; turn += 1) errors.push(await context.web!.request(request).catch((error: unknown) => error));
    });
    await send();
    expect(errors).toMatchObject(Array(5).fill({ code: "notReady" }));
    expect(engine.cancel).not.toHaveBeenCalled();
  });

  describe("poll", () => {
    const poll = async (answer: unknown, engineOverrides: Partial<PluginHostWeb> = {}) => {
      const engine = implementation({ poll: vi.fn(async () => answer) as never, ...engineOverrides });
      const { register, send } = setUp({ web: engine });
      let result: PluginWebPoll | undefined;
      register(async context => { result = await context.web!.poll({ requestId: "req-1", cursor: 3 }); });
      await send();
      return { engine, result: result! };
    };

    it("passes on an answer that fits", async () => {
      for (const status of [{ state: "running", httpStatus: 200 }, { state: "finished", httpStatus: 302, signInSaved: "untilQuit" },
        { state: "stopped", reason: "notAllowed" }, { state: "failed", code: "replyTooLarge", message: "The reply was too large." }] as const) {
        const answer = { text: "héllo", nextCursor: 9, status };
        const { result, engine } = await poll(answer);
        expect(result).toEqual(answer);
        expect(engine.cancel).not.toHaveBeenCalled();
      }
    });

    it("cancels the request and answers failed with code badReply when the answer does not fit, so polling ends", async () => {
      const secret = "test-key-1";
      for (const answer of [
        { text: "", nextCursor: 3, status: { state: "finished", httpStatus: 200, headers: { authorization: secret } } },
        { text: "", nextCursor: 3, status: { state: "failed", code: "boom", message: "x" } }, { text: "", nextCursor: -1, status: { state: "running" } },
        { text: 1, nextCursor: 3, status: { state: "running" } }, { text: "", nextCursor: 3, status: { state: "paused" } },
        { text: "", nextCursor: 3, status: { state: "running" }, raw: secret }, null, "text"
      ]) {
        const { result, engine } = await poll(answer);
        expect(result).toEqual({ text: "", nextCursor: 3, status: { state: "failed", code: "badReply", message: "ChemDraft could not use the answer to this request." } });
        expect(JSON.stringify(result)).not.toContain(secret);
        expect(engine.cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "web" }), { requestId: "req-1" }, expect.any(AbortSignal));
      }
    });

    it("propagates a failed cancellation of a malformed poll", async () => {
      const { register, send } = setUp({ web: implementation({ poll: () => null as never, cancel: () => { throw { code: "notReady" }; } }) });
      register(async context => {
        await expect(context.web!.poll({ requestId: handle.requestId, cursor: 0 })).rejects.toMatchObject({ code: "notReady" });
      });
      await send();
    });
  });

  it("gives a plugin only documented codes and the host's own sentences", async () => {
    const failing = (code: unknown, message: unknown) => vi.fn(async () => { throw Object.assign(new Error(message as string), code === undefined ? {} : { code }); });
    const engine = implementation({
      status: failing("ECONNRESET", "socket hang up at /Users/someone/key"), openPage: failing(undefined, "boom"),
      poll: failing("unknownRequest", "Not\u0007 yours\n"), cancel: failing("notReady", ""),
      signOut: vi.fn(async () => { throw "a string"; }) as never, request: failing("passwordStore", "Keychain said test-key-1")
    });
    const { register, send } = setUp({ web: engine });
    const errors: Error[] = [];
    register(async context => {
      for (const call of allCalls(context.web!)) errors.push(await call().then(() => new Error("accepted"), (error: Error) => error));
    });
    await send();
    expect(errors.map(error => (error as { code?: string }).code)).toEqual(["notReady", "passwordStore", "unknownRequest", "notReady", "notReady", "notReady"]);
    for (const error of errors) {
      expect(error.message).toMatch(/^[^\p{Cc}]{1,199}\.$/u);
      expect(error.message).not.toMatch(/\/Users|Not yours|boom|socket|a string|test-key-1/);
    }
  });

  it("lets every documented code through", async () => {
    const codes = ["notAllowed", "signedOut", "busy", "invalidArgs", "unknownRequest", "cancelled", "notReady", "passwordStore"];
    const failing = (code: string) => vi.fn(async () => { throw Object.assign(new Error("embedder text"), { code }); });
    for (const code of codes) {
      const { register, send } = setUp({ web: implementation({ request: failing(code) }), name: `code${code.toLowerCase()}` });
      register(async context => {
        await expect(context.web!.request(request)).rejects.toMatchObject({ code, message: expect.not.stringContaining("embedder text") });
      });
      await send();
    }
  });
});

describe("a request belongs to the plugin, not to the command that sent it", () => {
  it("aborts the signal of a request not yet started when its command ends, and refuses a later one", async () => {
    const signals: AbortSignal[] = [];
    let finish!: () => void;
    const starting = new Promise<void>(resolve => { finish = resolve; });
    const engine = implementation({ request: vi.fn(async (_plugin: unknown, _request: unknown, signal: AbortSignal) => {
      signals.push(signal);
      await starting;
      throw signal.reason;
    }) });
    const { register, send } = setUp({ web: engine });
    let kept!: PluginWebAPI;
    const pending: Promise<unknown>[] = [];
    register(context => { kept = context.web!; pending.push(kept.request(request).catch((error: unknown) => error)); });
    await send();
    expect(signals.map(signal => signal.aborted)).toEqual([true]);
    expect(signals[0]!.reason).toMatchObject(refusal);
    expect(await pending[0]).toMatchObject(refusal);
    finish();
    expect(engine.request).toHaveBeenCalledTimes(1);
  });

  it("answers cancelled to every call of a command that has ended, without reaching the service", async () => {
    const engine = implementation();
    const { register, send } = setUp({ web: engine });
    let kept!: PluginWebAPI;
    register(context => { kept = context.web!; });
    await send();
    for (const call of allCalls(kept)) await expect(call()).rejects.toMatchObject(refusal);
    for (const method of [engine.status, engine.request, engine.poll, engine.cancel, engine.signOut, engine.openPage]) expect(method).not.toHaveBeenCalled();
  });

  it("aborts the signal of a call still open when its command ends", async () => {
    const signals: AbortSignal[] = [];
    const engine = implementation({ poll: vi.fn(async (_plugin: unknown, _request: unknown, signal?: AbortSignal) => {
      signals.push(signal!);
      return new Promise<PluginWebPoll>(() => undefined);
    }) as never });
    const { register, send } = setUp({ web: engine });
    const pending: Promise<unknown>[] = [];
    register(context => { pending.push(context.web!.poll({ requestId: "req-1", cursor: 0, waitMs: 1_000 }).catch((error: unknown) => error)); });
    await send();
    expect(signals.map(signal => signal.aborted)).toEqual([true]);
    expect(await pending[0]).toMatchObject(refusal);
  });

  it("cancels a request that the service started although its command had ended meanwhile", async () => {
    let finish!: () => void;
    const starting = new Promise<void>(resolve => { finish = resolve; });
    const engine = implementation({ request: vi.fn(async () => { await starting; return handle; }) });
    const { register, send } = setUp({ web: engine });
    const pending: Promise<unknown>[] = [];
    register(context => { pending.push(context.web!.request(request).catch((error: unknown) => error)); });
    await send();
    expect(await pending[0]).toMatchObject(refusal);
    const sent = gate();
    vi.mocked(engine.cancel).mockImplementationOnce(async () => sent.open());
    finish();
    await sent.promise;
    expect(engine.cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "web" }), { requestId: handle.requestId });
  });

  it("keeps a started request after its command ends, for a later command of the plugin to poll and cancel", async () => {
    const engine = implementation();
    const { host, name, register, send } = setUp({ web: engine });
    let later: PluginWebAPI | undefined;
    register(async context => { await context.web!.request(request); }, undefined, async context => {
      later = context.web!;
      await expect(later.poll({ requestId: handle.requestId, cursor: 0 })).resolves.toEqual(running);
      await expect(later.cancel({ requestId: handle.requestId })).resolves.toBeUndefined();
    });
    await send();
    expect(engine.cancel).not.toHaveBeenCalled();
    await host.invokeCommand(`plugin.${name}.other`);
    expect(later).toBeDefined();
    expect(engine.cancel).toHaveBeenCalledOnce();
  });

  it("stops the open calls of the named command alone, and refuses its later ones", async () => {
    const both = gate();
    const signals = new Map<string, AbortSignal>();
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    const engine = implementation({ request: vi.fn(async (_plugin: unknown, request: { path: string }, signal: AbortSignal) => {
      signals.set(request.path, signal);
      if (signals.size === 2) both.open();
      await waiting;
      return handle;
    }) });
    const host = new PluginHost({ web: engine });
    let sendWeb!: PluginWebAPI;
    let end!: () => void;
    const open = new Promise<void>(resolve => { end = resolve; });
    const results: Promise<unknown>[] = [];
    host.registerPlugin({ ...manifest("stop", "^0.1.34", ["network.fetch"], false) }, { commandHandlers: {
      "plugin.stop.send": async context => {
        sendWeb = context.web!;
        results.push(context.web!.request({ ...request, path: "/send" }).catch((error: unknown) => error));
        await open;
      },
      "plugin.stop.other": async context => {
        results.push(context.web!.request({ ...request, path: "/other" }).catch((error: unknown) => error));
        await open;
      }
    } });
    const commands = [host.invokeCommand("plugin.stop.send"), host.invokeCommand("plugin.stop.other")];
    await both.promise;

    host.stopExternalToolRequests("plugin.stop.send");
    expect(signals.get("/send")!.aborted).toBe(true);
    expect(signals.get("/send")!.reason).toMatchObject(refusal);
    expect(signals.get("/other")!.aborted).toBe(false);

    // The same invocation is still running: it can do nothing more.
    for (const call of allCalls(sendWeb)) await expect(call()).rejects.toMatchObject(refusal);
    expect(engine.request).toHaveBeenCalledTimes(2);
    expect(engine.poll).not.toHaveBeenCalled();

    finish();
    const [stopped, other] = await Promise.all(results);
    end();
    await Promise.all(commands);
    expect(stopped).toMatchObject(refusal);
    expect(other).toEqual(handle);
    // The next run of the stopped command is taken.
    await host.invokeCommand("plugin.stop.send");
    expect(engine.request).toHaveBeenCalledTimes(3);
  });

  it("aborts the signal of a request not yet started when the command is stopped from outside, and cancels one that had started", async () => {
    const signals: AbortSignal[] = [];
    const began = gate();
    let finish!: () => void;
    const starting = new Promise<void>(resolve => { finish = resolve; });
    const engine = implementation({ request: vi.fn(async (_plugin: unknown, _request: unknown, signal: AbortSignal) => {
      signals.push(signal);
      began.open();
      await starting;
      return handle;
    }) });
    const { host, name, register } = setUp({ web: engine });
    const results: Promise<unknown>[] = [];
    register(async context => { results.push(context.web!.request(request).catch((error: unknown) => error)); await new Promise(() => undefined); });
    const stop = new AbortController();
    const stopped = expect(host.invokeCommand(`plugin.${name}.send`, { signal: stop.signal })).rejects.toThrow("Stopped");
    await began.promise;
    expect(signals[0]!.aborted).toBe(false);
    stop.abort(new Error("Stopped"));
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[0]!.reason).toMatchObject({ code: "cancelled" });
    await stopped;
    expect(await results[0]).toMatchObject(refusal);
    const sent = gate();
    vi.mocked(engine.cancel).mockImplementationOnce(async () => sent.open());
    finish();
    await sent.promise;
    expect(engine.cancel).toHaveBeenCalledOnce();
  });

  it("cancels a request the command's own cancel signal stops after it started, as for tools", async () => {
    const engine = implementation();
    const { host, name, register } = setUp({ web: engine });
    const delivered = gate();
    register(async context => { await context.web!.request(request); delivered.open(); await new Promise(() => undefined); });
    const stop = new AbortController();
    const stopped = expect(host.invokeCommand(`plugin.${name}.send`, { signal: stop.signal })).rejects.toThrow("Stopped");
    await delivered.promise;
    expect(engine.cancel).not.toHaveBeenCalled();
    stop.abort(new Error("Stopped"));
    await stopped;
    expect(engine.cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name }), { requestId: handle.requestId });
  });
});

describe("overlays.readAttachment", () => {
  const read = (ids = id("one")) => ({ attachmentId: ids });

  it("is present only for a plugin declaring 0.1.34 with network.fetch, assistant.run, native.execute and ui.canvas, on a host with a reader", async () => {
    const seen: Record<string, unknown> = {};
    const cases: [string, string | undefined, boolean, PluginPermission[]][] = [
      ["current", "^0.1.34", true, permissions], ["older", "^0.1.33", true, permissions], ["exact", "0.1.33", true, permissions],
      ["bare", "^0.1.34", false, permissions], ["nofetch", "^0.1.34", true, ["assistant.run", "native.execute"]],
      ["noassistant", "^0.1.34", true, ["network.fetch", "native.execute"]]
    ];
    for (const [name, apiVersion, supplied, declared] of cases) {
      const host = new PluginHost({ ...(supplied ? { readAttachment: async () => image } : {}), overlays: { setStatus: vi.fn() } });
      const plugin = manifest(name, apiVersion, declared);
      // Without native.execute or assistant.run the overlay's own attachments would not be valid; keep the overlay plain.
      const { attachments: _attachments, ...overlay } = plugin.contributes.canvasOverlays![0]!;
      host.registerPlugin({ ...plugin, contributes: { ...plugin.contributes, canvasOverlays: [overlay] } } as never, { commandHandlers: {
        [`plugin.${name}.send`]: ((context: PluginCommandContext) => { seen[name] = context.overlays && "readAttachment" in context.overlays ? "present" : "absent"; }) as never,
        [`plugin.${name}.other`]: () => undefined } });
      await host.invokeCommand(`plugin.${name}.send`);
    }
    expect(seen).toEqual({ current: "present", older: "absent", exact: "absent", bare: "absent", nofetch: "absent", noassistant: "absent" });
  });

  it("reads an id the command was given, as the reader returns it, with the plugin's owner", async () => {
    const reader = vi.fn<PluginHostAttachmentReader>(async () => image);
    const { name, register, send } = setUp({ reader });
    const files: unknown[] = [];
    register(async context => { files.push(await context.overlays!.readAttachment!(read())); });
    await send("one", "two");
    expect(files).toEqual([image]);
    expect(reader).toHaveBeenCalledExactlyOnceWith({ id: `org.test.${name}`, name, ownerId: expect.any(String) }, read(), expect.any(AbortSignal));
  });

  it("returns a PDF and text as well, and nothing the schema does not name", async () => {
    const answers = [{ kind: "pdf", name: "a.pdf", base64: "JVBERi0=" }, { kind: "text", name: "a.txt", text: "hello" }] as const;
    let turn = 0;
    const reader = vi.fn<PluginHostAttachmentReader>(async () => answers[turn++]!);
    const { register, send } = setUp({ reader });
    const files: unknown[] = [];
    register(async context => { for (let turn = 0; turn < 2; turn += 1) files.push(await context.overlays!.readAttachment!(read())); });
    await send("one");
    expect(files).toEqual(answers);
  });

  it("refuses ids the command was not given, and ids of another plugin's command", async () => {
    const reader = vi.fn<PluginHostAttachmentReader>(async () => image);
    const { host, register } = setUp({ reader });
    host.registerPlugin(manifest("theirs"), { commandHandlers: { "plugin.theirs.send": async () => { await new Promise(() => undefined); }, "plugin.theirs.other": () => undefined } });
    void host.invokeCommand("plugin.theirs.send", { input: input("theirs", "theirs") });
    const errors: unknown[] = [];
    register(async context => {
      for (const attachmentId of [id("theirs"), id("invented")]) errors.push(await context.overlays!.readAttachment!({ attachmentId }).catch((error: unknown) => error));
    });
    await host.invokeCommand("plugin.web.send", { input: input("web", "mine") });
    expect(errors).toMatchObject(Array(2).fill({ code: "invalidArgs", message: expect.stringContaining("not part of the request that is running") }));
    expect(reader).not.toHaveBeenCalled();
  });

  it("refuses a malformed request with invalidArgs", async () => {
    const reader = vi.fn<PluginHostAttachmentReader>(async () => image);
    const { register, send } = setUp({ reader });
    const errors: unknown[] = [];
    register(async context => {
      for (const bad of [{}, { attachmentId: "x" }, { attachmentId: id("one"), path: "/tmp/test-key-1" }, null, undefined]) {
        errors.push(await context.overlays!.readAttachment!(bad as never).catch((error: unknown) => error));
      }
    });
    await send("one");
    expect(errors).toMatchObject(Array(5).fill({ code: "invalidArgs" }));
    expect(reader).not.toHaveBeenCalled();
  });

  it("passes on the reader's own refusal with its sentence, and never a file it could not check", async () => {
    const refusalText = "\"one.png\" is not a PNG image, as its type says.";
    const answers: unknown[] = [Promise.reject(Object.assign(new Error(refusalText), { code: "invalidArgs" })),
      { kind: "image", name: "one.png", mediaType: "image/png", base64: "iVBORw0K", path: "/Users/someone/one.png" }, { kind: "text", name: "a" }, null];
    const reader = vi.fn<PluginHostAttachmentReader>(() => answers.shift() as never);
    const { register, send } = setUp({ reader });
    const errors: unknown[] = [];
    register(async context => { for (let turn = 0; turn < 4; turn += 1) errors.push(await context.overlays!.readAttachment!(read()).catch((error: unknown) => error)); });
    await send("one");
    expect(errors[0]).toMatchObject({ code: "invalidArgs", message: refusalText });
    expect(errors.slice(1)).toMatchObject(Array(3).fill({ code: "notReady", message: "Web access is not ready to use." }));
    expect(JSON.stringify(errors.slice(1))).not.toContain("/Users");
  });

  it("is refused after the command ended or was stopped, and checks the permission and API again", async () => {
    const reader = vi.fn<PluginHostAttachmentReader>(async () => image);
    const { host, name, register, send } = setUp({ reader });
    let kept!: PluginCommandContext;
    register(context => { kept = context; });
    await send("one");
    await expect(kept.overlays!.readAttachment!(read())).rejects.toMatchObject(refusal);
    expect(reader).not.toHaveBeenCalled();

    host.unregisterPlugin(`org.test.${name}`);
    const errors: unknown[] = [];
    register(async context => {
      const plugin = host.getPlugin(`org.test.${name}`)!;
      const granted = plugin.permissions;
      plugin.permissions = new Set([...granted].filter(permission => permission !== "network.fetch"));
      errors.push(await context.overlays!.readAttachment!(read()).catch((error: unknown) => error));
      plugin.permissions = granted;
      plugin.manifest = { ...plugin.manifest, apiVersion: "^0.1.33" };
      errors.push(await context.overlays!.readAttachment!(read()).catch((error: unknown) => error));
      plugin.manifest = { ...plugin.manifest, apiVersion: "^0.1.34" };
      host.stopExternalToolRequests(`plugin.${name}.send`);
      errors.push(await context.overlays!.readAttachment!(read()).catch((error: unknown) => error));
    });
    await send("one");
    expect(errors).toMatchObject([{ code: "notAllowed" }, { code: "notAllowed" }, refusal]);
    expect(reader).not.toHaveBeenCalled();
  });

  it("aborts the reader's signal when the command ends, and returns nothing a late answer carries", async () => {
    const signals: AbortSignal[] = [];
    const reader = vi.fn<PluginHostAttachmentReader>(async (_plugin, _request, signal) => {
      signals.push(signal);
      return new Promise<PluginOverlayAttachmentContent>(() => undefined);
    });
    const { register, send } = setUp({ reader });
    const pending: Promise<unknown>[] = [];
    register(context => { pending.push(context.overlays!.readAttachment!(read()).catch((error: unknown) => error)); });
    await send("one");
    expect(signals.map(signal => signal.aborted)).toEqual([true]);
    expect(await pending[0]).toMatchObject(refusal);
  });
});

describe("a plugin declaring 0.1.33", () => {
  it("sees neither web nor readAttachment, whatever it declares and whatever the host supplies", async () => {
    const reader = vi.fn<PluginHostAttachmentReader>(async () => image);
    const engine = implementation();
    const { register, send } = setUp({ web: engine, reader, apiVersion: "^0.1.33" });
    const seen: unknown[] = [];
    register(context => { seen.push(context.web, context.overlays && "readAttachment" in context.overlays); });
    await send("one");
    expect(seen).toEqual([undefined, false]);
    expect(engine.status).not.toHaveBeenCalled();
    expect(reader).not.toHaveBeenCalled();
  });

  it("keeps the context of a plugin without web access as it was, on a host that has none", async () => {
    const host = new PluginHost({ overlays: { setStatus: vi.fn() } });
    host.registerPlugin(manifest("plain", "^0.1.33", ["assistant.run", "native.execute"]), { commandHandlers: {
      "plugin.plain.send": ((context: PluginCommandContext) => { expect(Object.keys(context.overlays!).sort()).toEqual(["open", "setContent", "setStatus", "setTranscript"]); expect(context.web).toBeUndefined(); }) as never,
      "plugin.plain.other": () => undefined } });
    await host.invokeCommand("plugin.plain.send");
  });
});

describe("an assistant tool's web requests", () => {
  const toolPermissions: PluginPermission[] = [...AssistantCapabilityPermissions, "network.fetch"];
  const sharedTool = { name: "lookup", description: "Looks something up.", inputSchema: { type: "object" } };
  const call = { sessionId: "session", name: "lookup", input: {} };
  const binding = { document: { key: "document", read: () => undefined }, selection: { pins: new Map() }, check: () => undefined } as unknown as SharedAssistantRequestBinding;
  /** Builds the command context after `wait`, as an embedder that prepares it asynchronously does. */
  class SlowContext extends PluginHost {
    wait: Promise<void> | undefined;
    protected override captureCommandContext() {
      const make = super.captureCommandContext();
      return async (pluginId: string, token: symbol, input?: PluginCommandInput) => { await this.wait; return make(pluginId, token, input); };
    }
  }
  const kinds = ["assistant", "shared"] as const;
  function setUpTool(kind: (typeof kinds)[number], handler: (context: PluginCommandContext) => unknown) {
    const engine = implementation();
    const host = new SlowContext({ web: engine });
    const base = manifest("tool", "^0.1.34", kind === "shared" ? [...toolPermissions, "assistant.tools.share"] : toolPermissions, false);
    const plugin = kind === "shared" ? { ...base, contributes: { ...base.contributes, assistantTools: [sharedTool] } } : base;
    const options: RegisterPluginOptions = { ...(kind === "shared" ? { execution: "worker" as const } : {}),
      commandHandlers: { "plugin.tool.send": () => undefined, "plugin.tool.other": ((context: PluginCommandContext) => context.web!.request(request)) as never },
      onAssistantToolCall: (async (context: PluginCommandContext) => { await handler(context); return { content: [] }; }) as never };
    const registered = host.registerPlugin(plugin, options);
    const invoke = (signal: AbortSignal) => kind === "shared" ? host.invokeSharedAssistantTool(registered, call, signal, binding)
      : host.invokeAssistantTool(plugin.id, call, signal, []);
    return { host, engine, plugin, options, invoke };
  }

  it.each(kinds)("are cancelled when the tool's signal aborts after the id reached the handler (%s)", async kind => {
    const requested = gate();
    const hold = gate();
    const { engine, invoke } = setUpTool(kind, async context => { await context.web!.request(request); requested.open(); await hold.promise; });
    const abort = new AbortController();
    const running = invoke(abort.signal);
    await requested.promise;
    expect(engine.cancel).not.toHaveBeenCalled();
    abort.abort();
    await vi.waitFor(() => expect(engine.cancel).toHaveBeenCalledExactlyOnceWith(vi.mocked(engine.request).mock.calls[0]![0], { requestId: "req-1" }));
    hold.open();
    await running;
  });

  it("run and are cancelled on abort where AbortSignal.any does not exist", async () => {
    const original = AbortSignal.any;
    (AbortSignal as { any?: unknown }).any = undefined;
    try {
      const requested = gate();
      const hold = gate();
      const { engine, invoke } = setUpTool("assistant", async context => { await context.web!.request(request); requested.open(); await hold.promise; });
      const abort = new AbortController();
      const running = invoke(abort.signal);
      await requested.promise;
      abort.abort();
      await vi.waitFor(() => expect(engine.cancel).toHaveBeenCalledOnce());
      hold.open();
      await running;
    } finally {
      AbortSignal.any = original;
    }
  });

  it.each(kinds)("go on when the tool ends normally (%s)", async kind => {
    const { engine, invoke } = setUpTool(kind, async context => { await context.web!.request(request); });
    const abort = new AbortController();
    await invoke(abort.signal);
    abort.abort();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(engine.request).toHaveBeenCalledOnce();
    expect(engine.cancel).not.toHaveBeenCalled();
  });

  it.each(kinds)("are refused, and the new owner gets none, when the owner was renewed while the tool's context was built (%s)", async kind => {
    const errors: unknown[] = [];
    const { host, engine, plugin, options, invoke } = setUpTool(kind, async context => {
      errors.push(await context.web!.request(request).catch((error: unknown) => error));
    });
    const building = gate();
    host.wait = building.promise;
    const running = invoke(new AbortController().signal);
    host.renewWebOwner(plugin.id, options);
    building.open();
    await running;
    expect(errors).toMatchObject([refusal]);
    expect(engine.request).not.toHaveBeenCalled();
    // A command started afterwards works under the new owner.
    host.wait = undefined;
    await host.invokeCommand("plugin.tool.other");
    expect(engine.request).toHaveBeenCalledOnce();
    expect(vi.mocked(engine.request).mock.calls[0]![0]).not.toEqual(vi.mocked(engine.cancelAllForPlugin).mock.calls[0]![0]);
  });

  it("of a request-bound tool go to the owner the tool started under, not one renewed while its context was built", async () => {
    const document = createEmptyDocument();
    const engine = implementation();
    const errors: unknown[] = [];
    const building = gate();
    const opened = gate();
    let slow!: SlowContext;
    const options: RegisterPluginOptions = {
      onToolCall: (async (context: PluginCommandContext) => {
        errors.push(await context.web!.request(request).catch((error: unknown) => error));
        return { ok: true, value: {} };
      }) as never,
      commandHandlers: { "plugin.tool.send": (async (context: PluginCommandContext) => {
        const begun = await context.requests!.begin({ label: "Read" });
        if (!begun.ok) throw new Error(begun.error.message);
        return context.toolSessions!.open({ requestId: begun.value.requestId, definitions: [] });
      }) as never, "plugin.tool.other": ((context: PluginCommandContext) => context.web!.request(request)) as never }
    };
    slow = new SlowContext({
      web: engine, getActiveDocument: () => document, getActiveDocumentKey: () => "document",
      captureRequestDocument: () => ({ key: "document", read: () => document }),
      toolSessions: {
        open: async (binding, { requestId }) => {
          slow.wait = building.promise;
          const called = binding.invoke({ name: "read", requestId, sessionId: "session", input: {} }, new AbortController().signal, true, {});
          slow.renewWebOwner("org.test.tool", options);
          building.open();
          await called;
          opened.open();
          return { sessionId: "session", tools: [] };
        },
        close: async () => {}
      }
    });
    slow.registerPlugin(manifest("tool", "^0.1.34", ["network.fetch", "document.read", "selection.read"], false), options);
    await slow.invokeCommand("plugin.tool.send");
    await opened.promise;
    expect(errors).toMatchObject([refusal]);
    expect(engine.request).not.toHaveBeenCalled();
  });

  /** A request-bound tool: `send` keeps its request open while the test calls the tool through the session. */
  function setUpRequestTool(handler: (context: PluginCommandContext) => unknown) {
    const document = createEmptyDocument();
    const engine = implementation();
    const ready = gate();
    const done = gate();
    let callTool!: (signal: AbortSignal) => Promise<unknown>;
    const host = new PluginHost({
      web: engine, getActiveDocument: () => document, getActiveDocumentKey: () => "document",
      captureRequestDocument: () => ({ key: "document", read: () => document }),
      toolSessions: {
        open: async (binding, { requestId }) => {
          callTool = signal => binding.invoke({ name: "read", requestId, sessionId: "session", input: {} }, signal, true, {});
          return { sessionId: "session", tools: [] };
        },
        close: async () => {}
      }
    });
    host.registerPlugin(manifest("tool", "^0.1.34", ["network.fetch", "document.read", "selection.read"], false), {
      onToolCall: (async (context: PluginCommandContext) => { await handler(context); return { ok: true, value: {} }; }) as never,
      commandHandlers: { "plugin.tool.send": (async (context: PluginCommandContext) => {
        const begun = await context.requests!.begin({ label: "Read" });
        if (!begun.ok) throw new Error(begun.error.message);
        await context.toolSessions!.open({ requestId: begun.value.requestId, definitions: [] });
        ready.open();
        await done.promise;
      }) as never, "plugin.tool.other": () => undefined }
    });
    const sending = host.invokeCommand("plugin.tool.send");
    return { host, engine, callTool: async (signal: AbortSignal) => { await ready.promise; return callTool(signal); },
      finish: async () => { done.open(); await sending; } };
  }

  it("of a request-bound tool are cancelled when the tool's signal aborts after the id reached the handler", async () => {
    const requested = gate();
    const hold = gate();
    const { engine, callTool, finish } = setUpRequestTool(async context => { await context.web!.request(request); requested.open(); await hold.promise; });
    const abort = new AbortController();
    const running = callTool(abort.signal).catch(() => undefined);
    await requested.promise;
    expect(engine.cancel).not.toHaveBeenCalled();
    abort.abort();
    await vi.waitFor(() => expect(engine.cancel).toHaveBeenCalledExactlyOnceWith(vi.mocked(engine.request).mock.calls[0]![0], { requestId: "req-1" }));
    hold.open();
    await running;
    await finish();
  });

  it("of a request-bound tool are cancelled when its request ends after the id reached the handler", async () => {
    const requested = gate();
    const hold = gate();
    const { host, engine, callTool, finish } = setUpRequestTool(async context => { await context.web!.request(request); requested.open(); await hold.promise; });
    const running = callTool(new AbortController().signal).catch(() => undefined);
    await requested.promise;
    expect(engine.cancel).not.toHaveBeenCalled();
    host.closeRequestsForDocument("document");
    await vi.waitFor(() => expect(engine.cancel).toHaveBeenCalledExactlyOnceWith(vi.mocked(engine.request).mock.calls[0]![0], { requestId: "req-1" }));
    hold.open();
    await running;
    await finish();
  });

  it("of a request-bound tool are cancelled when the service starts one after the tool was cancelled", async () => {
    const asked = gate();
    const started = gate();
    const errors: unknown[] = [];
    const { engine, callTool, finish } = setUpRequestTool(async context => {
      errors.push(await context.web!.request(request).catch((error: unknown) => error));
    });
    vi.mocked(engine.request).mockImplementationOnce(async () => { asked.open(); await started.promise; return handle; });
    const abort = new AbortController();
    const running = callTool(abort.signal).catch(() => undefined);
    await asked.promise;
    abort.abort();
    started.open();
    await vi.waitFor(() => expect(engine.cancel).toHaveBeenCalledExactlyOnceWith(vi.mocked(engine.request).mock.calls[0]![0], handle));
    await running;
    expect(errors).toMatchObject([refusal]);
    await finish();
  });

  it("of a request-bound tool go on when the tool ends normally", async () => {
    const { host, engine, callTool, finish } = setUpRequestTool(async context => { await context.web!.request(request); });
    const abort = new AbortController();
    await callTool(abort.signal);
    abort.abort();
    host.closeRequestsForDocument("document");
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(engine.request).toHaveBeenCalledOnce();
    expect(engine.cancel).not.toHaveBeenCalled();
    await finish();
  });
});

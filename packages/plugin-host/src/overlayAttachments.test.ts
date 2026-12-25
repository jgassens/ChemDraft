import { describe, expect, it, vi } from "vitest";
import type { PluginCommandContext, PluginCommandInput, PluginExternalToolRunRequest, PluginPermission } from "@chemdraft/plugin-api";
import { PluginHost } from "./index";

const run = { tool: "claude" as const, conversationId: "conversation", prompt: "p", systemPrompt: "s" };
const id = (name: string) => `${name}-0123456789abcdef`;

function manifest(name: string, attachments: object | null = { kinds: ["image", "pdf"] }) {
  const commandId = `plugin.${name}.submit`;
  return { id: `org.test.${name}`, name, version: "0", apiVersion: "^0.1.10", entry: "worker.js",
    permissions: ["ui.canvas", "assistant.run", "native.execute"] as PluginPermission[],
    contributes: { commands: [{ id: commandId, title: "Send" }], canvasOverlays: [{ id: `overlay.${name}.main`, title: name,
      icon: "data:image/png;base64,YQ==", commandId, ...(attachments ? { attachments } : {}),
      prompt: { kind: "prompt", id: "composer", commandId } }] } };
}
const input = (name: string, ...files: string[]): PluginCommandInput => ({ source: "overlay", overlayId: `overlay.${name}.main`,
  sectionId: "composer", control: "prompt", text: "Draw",
  ...(files.length ? { attachments: files.map(file => ({ id: id(file), name: `${file}.png`, kind: "image" as const, byteSize: 1 })) } : {}) });

function setUp() {
  const start = vi.fn(async (_plugin: { id: string }, _request: PluginExternalToolRunRequest, _signal?: AbortSignal) => ({ runId: "run", pid: 1, cwd: "/tmp", startedAt: "now" }));
  const setContent = vi.fn();
  const host = new PluginHost({ overlays: { setStatus: vi.fn(), setContent },
    externalTools: { run: start, cancel: vi.fn() } as never });
  const register = (name: string, handler: (context: PluginCommandContext) => Promise<unknown>, attachments?: object | null) =>
    host.registerPlugin(manifest(name, attachments), { commandHandlers: { [`plugin.${name}.submit`]: handler } });
  const send = (name: string, ...files: string[]) => host.invokeCommand(`plugin.${name}.submit`, { input: input(name, ...files) });
  return { host, start, setContent, register, send };
}
const start = (context: PluginCommandContext, ...files: string[]) =>
  context.tools!.run({ ...run, ...(files.length ? { attachmentIds: files.map(id) } : {}) });
const refused = { code: "invalidArgs", message: expect.stringContaining("not part of the request that is running") };

describe("attachments of an overlay request", () => {
  it("shows the plugin names, kinds and sizes, and passes on the ids it was given", async () => {
    const { start: engine, register, send } = setUp();
    const seen: unknown[] = [];
    register("chat", async context => { seen.push(context.input?.attachments); return start(context, "one", "two"); });
    await send("chat", "one", "two");
    expect(seen).toEqual([[{ id: id("one"), name: "one.png", kind: "image", byteSize: 1 }, { id: id("two"), name: "two.png", kind: "image", byteSize: 1 }]]);
    expect(engine).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "org.test.chat" }), { ...run, attachmentIds: [id("one"), id("two")] }, expect.any(AbortSignal));
  });

  it("refuses ids of another plugin, of another submission, and invented ones", async () => {
    const { start: engine, register, send } = setUp();
    let other!: PluginCommandContext;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    register("other", async context => { other = context; await held; });
    const otherRun = send("other", "theirs");
    await vi.waitFor(() => expect(other).toBeDefined());
    const attempts: unknown[] = [];
    let turn = 0;
    register("chat", async context => {
      turn += 1;
      for (const files of turn === 1 ? [["theirs"], ["invented"], ["first", "theirs"]] : [["first"]]) {
        attempts.push(await start(context, ...files).catch((error: unknown) => error));
      }
    });
    await send("chat", "first");
    await send("chat", "second");
    expect(attempts).toHaveLength(4);
    for (const attempt of attempts) expect(attempt).toMatchObject(refused);
    expect(engine).not.toHaveBeenCalled();
    await start(other, "theirs");
    expect(engine).toHaveBeenCalledOnce();
    release();
    await otherRun;
  });

  it("refuses an id once its command has ended or was stopped", async () => {
    const { host, start: engine, register, send } = setUp();
    let kept!: PluginCommandContext;
    let hold: Promise<void> | undefined;
    register("chat", async context => { kept = context; await hold; });
    await send("chat", "one");
    await expect(start(kept, "one")).rejects.toMatchObject(refused);
    hold = new Promise(() => undefined);
    const stop = new AbortController();
    const running = host.invokeCommand("plugin.chat.submit", { input: input("chat", "two"), signal: stop.signal });
    const stopped = expect(running).rejects.toThrow("Stopped");
    await vi.waitFor(() => expect(kept.input?.attachments?.[0]?.id).toBe(id("two")));
    stop.abort(new Error("Stopped"));
    await stopped;
    await expect(start(kept, "two")).rejects.toThrow();
    expect(engine).not.toHaveBeenCalled();
  });

  it("refuses too many, repeated and malformed ids with one plain sentence", async () => {
    const { start: engine, register, send } = setUp();
    const errors: unknown[] = [];
    register("chat", async context => {
      for (const attachmentIds of [[id("one"), id("one")], Array.from({ length: 11 }, (_, index) => id(`n${index}`)), ["x"]]) {
        errors.push(await context.tools!.run({ ...run, attachmentIds }).catch((error: unknown) => error));
      }
    });
    await send("chat", "one");
    for (const error of errors) expect(error).toMatchObject({ code: "invalidArgs", message: "Pass at most 10 different attachment ids, as the command's input gave them." });
    expect(errors).toHaveLength(3);
    expect(engine).not.toHaveBeenCalled();
  });

  it("takes only declared kinds, and none for a plugin that declares no attachments", async () => {
    const { host, start: engine, setContent, register, send } = setUp();
    const handler = vi.fn(async (context: PluginCommandContext) => start(context));
    register("plain", handler, null);
    register("words", handler, { kinds: ["text"] });
    await expect(send("plain", "one")).rejects.toThrow("does not accept one of the attached files");
    await expect(send("words", "one")).rejects.toThrow("does not accept one of the attached files");
    expect(handler).not.toHaveBeenCalled();
    await send("plain");
    expect(engine).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "org.test.plain" }), run, expect.any(AbortSignal));
    const refuse = { attachments: { refuse: [{ kind: "text" as const, message: "No text." }] } };
    await expect(host.createCommandContext("org.test.plain").overlays!.setContent({ overlayId: "overlay.plain.main", sections: [], prompt: refuse }))
      .rejects.toThrow("does not declare attachments");
    await host.createCommandContext("org.test.words").overlays!.setContent({ overlayId: "overlay.words.main", sections: [], prompt: refuse });
    expect(setContent).toHaveBeenCalledExactlyOnceWith("org.test.words", "overlay.words.main", [], refuse);
  });
});

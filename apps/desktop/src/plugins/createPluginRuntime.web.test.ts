import { describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKER_PROTOCOL_VERSION, PluginApiVersion, parsePluginManifest, runPluginWorker,
  type HostToWorkerMessage, type PluginCommandContext, type PluginWorkerEndpoint, type PluginWorkerHandle
} from "@chemdraft/plugin-api";
import { createPhase4Document } from "../documentWorkflow";
import type { ExternalToolsPresenter } from "../externalTools/ExternalToolsController";
import type { PluginWebDescription, PluginWebEngine, PluginWebStart } from "../pluginWeb/pluginWebEngine";
import { createPluginRuntime } from "./createPluginRuntime";
import { PluginWorkerBridge } from "./PluginWorkerBridge";
import { createWorkerRoutedOptions } from "./registerBundledPlugins";

type Listener = (event: { data: unknown }) => void;

/** One side of an in-memory worker boundary: copies every message and delivers it on a microtask. */
class Endpoint {
  peer!: Endpoint;
  terminated = false;
  private readonly listeners = new Set<Listener>();
  private readonly errorListeners = new Set<(error: Error) => void>();
  private buffer: unknown[] = [];
  postMessage(message: unknown): void {
    if (this.terminated) return;
    const data = structuredClone(message);
    queueMicrotask(() => this.peer.receive(data));
  }
  private receive(data: unknown): void {
    if (this.terminated) return;
    if (this.listeners.size === 0) { this.buffer.push(data); return; }
    for (const listener of this.listeners) listener({ data });
  }
  addEventListener(type: string, listener: unknown): void {
    if (type === "error") this.errorListeners.add(listener as (error: Error) => void);
    if (type !== "message") return;
    this.listeners.add(listener as Listener);
    const pending = this.buffer;
    this.buffer = [];
    for (const data of pending) (listener as Listener)({ data });
  }
  removeEventListener(type: string, listener: unknown): void {
    if (type === "message") this.listeners.delete(listener as Listener);
  }
  terminate(): void { this.terminated = true; }
  crash(): void { for (const listener of this.errorListeners) listener(new Error("worker stopped")); }
}

function linked() {
  const main = new Endpoint();
  const worker = new Endpoint();
  main.peer = worker;
  worker.peer = main;
  return { main, worker };
}

const commandId = "plugin.lab.go";
const overlayId = "overlay.lab.main";
const manifest = parsePluginManifest({
  id: "org.example.lab", name: "Lab", version: "1.0.0", apiVersion: "^0.1.34", entry: "index.js",
  permissions: ["network.fetch", "assistant.run", "native.execute", "ui.canvas"],
  webAccess: { services: [{ id: "main", label: "Example service", origin: "https://api.example.org" }], pages: ["pay.example.org"] },
  contributes: {
    commands: [{ id: commandId, title: "Go" }],
    canvasOverlays: [{ id: overlayId, title: "Lab", icon: "data:image/png;base64,AA==", commandId,
      attachments: { kinds: ["text"] }, prompt: { kind: "prompt", id: "message", commandId } }]
  }
});
const owner = { pluginId: manifest.id, ownerId: expect.any(String) };
const described = (granted: boolean): PluginWebDescription => ({
  installId: "installed:one#0",
  services: [{ id: "main", label: "Example service", host: "api.example.org", origin: "https://api.example.org", granted, practice: false }],
  pages: ["pay.example.org"]
});

function engine() {
  let granted = false;
  return {
    describe: vi.fn(async () => described(granted)),
    allow: vi.fn(async () => { granted = true; }),
    allowances: vi.fn(async () => []),
    disallow: vi.fn(async () => undefined),
    status: vi.fn(async () => ({ allowed: granted, signedIn: true })),
    request: vi.fn(async ({ requestId }: PluginWebStart): Promise<unknown> => ({ requestId })),
    poll: vi.fn(async (): Promise<unknown> => ({ text: "{\"ok\":true}", nextCursor: 11, status: { state: "finished", httpStatus: 200 } })),
    cancel: vi.fn(async () => undefined),
    signOut: vi.fn(async () => ({ deleted: true })),
    openPage: vi.fn(async () => undefined),
    ownerRelease: vi.fn(async () => undefined)
  } satisfies PluginWebEngine;
}

type Ask = NonNullable<ExternalToolsPresenter["consentWeb"]>;

function desktop(native: PluginWebEngine) {
  const runtime = createPluginRuntime({
    getActiveDocument: () => createPhase4Document("Web"),
    pluginWebEngine: native,
    prepareAttachment: async ({ name }) => ({ ok: true, file: { name, kind: "text", byteSize: 5, payload: { kind: "text", text: "notes" } } })
  });
  const asked: unknown[] = [];
  const consentWeb = vi.fn<Ask>(async (plugin, service) => {
    asked.push({ plugin, service, sentBefore: vi.mocked(native.request).mock.calls.length });
    return "granted";
  });
  runtime.externalTools.attachPresenter({ consent: vi.fn(), install: vi.fn(), consentWeb });
  return { runtime, consentWeb, asked };
}

/** A prompt's Send with one file, as the overlay hands it to its command. */
async function sendWithFile(runtime: ReturnType<typeof createPluginRuntime>) {
  const store = runtime.attachments.get(overlayId)!;
  store.add([{ name: "notes.txt", size: async () => 5, read: async () => new Uint8Array(5) }]);
  await vi.waitFor(() => expect(store.getSnapshot().blocked).toBeUndefined());
  const submission = store.begin("Read this");
  if (!submission.ok) throw new Error(submission.message);
  submission.accept();
  const input = { source: "overlay" as const, overlayId, sectionId: "message", control: "prompt" as const, text: "Read this",
    attachments: submission.attachments };
  return { input, fileId: submission.attachments[0]!.id };
}

describe("createPluginRuntime web access", () => {
  it("offers neither web nor readAttachment in the web build", async () => {
    const runtime = createPluginRuntime({ getActiveDocument: () => createPhase4Document("Web") });
    expect(runtime.web).toBeUndefined();
    runtime.registerPlugin(manifest, { commandHandlers: { [commandId]: (ctx: PluginCommandContext) =>
      ({ web: ctx.web === undefined, read: ctx.overlays !== undefined && !("readAttachment" in ctx.overlays) }) } });
    try { await expect(runtime.invokeCommand(commandId)).resolves.toEqual({ web: true, read: true }); }
    finally { runtime.unregisterPlugin(manifest.id); }
  });

  it("requests, polls, cancels, signs out, opens a page and reads its own file through a real worker, asking once before anything is sent", async () => {
    const native = engine();
    const { runtime, consentWeb, asked } = desktop(native);
    const { main, worker } = linked();
    runPluginWorker({ manifest, commandHandlers: { [commandId]: async ctx => {
      const { requestId } = await ctx.web!.request({ serviceId: "main", method: "POST", path: "/v1/things", body: "{}", useSignIn: true });
      const poll = await ctx.web!.poll({ requestId, cursor: 0 });
      await ctx.web!.cancel({ requestId });
      const status = await ctx.web!.status({ serviceId: "main" });
      const signedOut = await ctx.web!.signOut({ serviceId: "main" });
      await ctx.web!.openPage({ url: "https://pay.example.org/top-up" });
      const file = await ctx.overlays!.readAttachment!({ attachmentId: ctx.input!.attachments![0]!.id });
      return { requestId, poll, status, signedOut, file };
    } } }, worker as unknown as PluginWorkerEndpoint);
    const bridge = new PluginWorkerBridge({ pluginId: manifest.id, createWorker: () => main as unknown as PluginWorkerHandle, hostApiVersion: PluginApiVersion });
    try {
      await bridge.whenReady();
      runtime.registerPlugin(manifest, createWorkerRoutedOptions(manifest, bridge));
      const { input } = await sendWithFile(runtime);
      const result = await runtime.invokeCommand(commandId, { input }) as { requestId: string };
      expect(result).toEqual({
        requestId: expect.any(String),
        poll: { text: "{\"ok\":true}", nextCursor: 11, status: { state: "finished", httpStatus: 200 } },
        status: { allowed: true, signedIn: true },
        signedOut: { deleted: true },
        file: { kind: "text", name: "notes.txt", text: "notes" }
      });
      expect(consentWeb).toHaveBeenCalledOnce();
      expect(asked).toEqual([{ plugin: expect.objectContaining({ id: manifest.id, name: "Lab" }),
        service: expect.objectContaining({ label: "Example service", host: "api.example.org", pages: ["pay.example.org"] }), sentBefore: 0 }]);
      expect(native.allow).toHaveBeenCalledExactlyOnceWith(manifest.id, "main", "installed:one#0", "api.example.org", true);
      expect(native.request).toHaveBeenCalledExactlyOnceWith({ ...owner, requestId: result.requestId,
        serviceId: "main", method: "POST", path: "/v1/things", body: "{}", useSignIn: true });
      expect(native.poll).toHaveBeenCalledWith(owner, { requestId: result.requestId, cursor: 0 });
      expect(native.cancel).toHaveBeenCalledExactlyOnceWith(owner, result.requestId);
      expect(native.signOut).toHaveBeenCalledWith(owner, "main", undefined);
      expect(native.openPage).toHaveBeenCalledWith(owner, "https://pay.example.org/top-up");

      const ownerId = vi.mocked(native.request).mock.calls[0]![0].ownerId;
      runtime.unregisterPlugin(manifest.id);
      expect(native.ownerRelease).toHaveBeenCalledWith({ pluginId: manifest.id, ownerId });
    } finally {
      bridge.terminate();
    }
  });

  it("refuses to read a file its request no longer holds, with the sentence tools.run uses", async () => {
    const native = engine();
    const { runtime } = desktop(native);
    runtime.registerPlugin(manifest, { commandHandlers: { [commandId]: async ctx => {
      await ctx.overlays!.readAttachment!({ attachmentId: ctx.input!.attachments![0]!.id });
    } } });
    try {
      const { input } = await sendWithFile(runtime);
      runtime.attachments.get(overlayId)!.settle([input.attachments[0]!.id], true);
      await expect(runtime.invokeCommand(commandId, { input })).rejects.toMatchObject({ code: "invalidArgs",
        message: "An attached file is no longer part of a running request. Add it again and send a new request." });
    } finally { runtime.unregisterPlugin(manifest.id); }
  });

  it("cancels a request whose id never reached the plugin when its command ends", async () => {
    const native = engine();
    const { runtime } = desktop(native);
    const { main, worker } = linked();
    const sent: HostToWorkerMessage[] = [];
    worker.addEventListener("message", ({ data }: { data: unknown }) => {
      const message = data as HostToWorkerMessage;
      sent.push(message);
      if (message.kind === "invokeCommand") {
        worker.postMessage({ kind: "capabilityRequest", commandRequestId: message.commandRequestId, requestId: 1, namespace: "web",
          method: "request", args: [{ serviceId: "main", method: "GET", path: "/v1/things" }] });
      } else if (message.kind === "capabilityResult") {
        const invoked = sent.find(item => item.kind === "invokeCommand") as Extract<HostToWorkerMessage, { kind: "invokeCommand" }>;
        worker.postMessage({ kind: "commandSettled", commandRequestId: invoked.commandRequestId, ok: true, value: null });
      }
    });
    worker.postMessage({ kind: "ready", protocolVersion: PLUGIN_WORKER_PROTOCOL_VERSION, apiVersion: manifest.apiVersion });
    const bridge = new PluginWorkerBridge({ pluginId: manifest.id, createWorker: () => main as unknown as PluginWorkerHandle, hostApiVersion: PluginApiVersion });
    try {
      await bridge.whenReady();
      runtime.registerPlugin(manifest, createWorkerRoutedOptions(manifest, bridge));
      await expect(runtime.invokeCommand(commandId)).resolves.toBeNull();
      expect(sent.find(item => item.kind === "invokeCommand")).toMatchObject({ web: true });
      const { requestId } = vi.mocked(native.request).mock.calls[0]![0];
      await vi.waitFor(() => expect(native.cancel).toHaveBeenCalledExactlyOnceWith(owner, requestId));
    } finally {
      runtime.unregisterPlugin(manifest.id);
      bridge.terminate();
    }
  });

  it("tells its owner when the worker stops by itself, not when it is terminated", async () => {
    const onWorkerEnded = vi.fn();
    const { main, worker } = linked();
    runPluginWorker({ manifest, commandHandlers: { [commandId]: () => null } }, worker as unknown as PluginWorkerEndpoint);
    const bridge = new PluginWorkerBridge({ pluginId: manifest.id, createWorker: () => main as unknown as PluginWorkerHandle,
      hostApiVersion: PluginApiVersion, onWorkerEnded });
    await bridge.whenReady();
    main.crash();
    expect(onWorkerEnded).toHaveBeenCalledOnce();
    bridge.terminate();
    expect(onWorkerEnded).toHaveBeenCalledOnce();
  });
});

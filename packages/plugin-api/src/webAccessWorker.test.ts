import { describe, expect, it } from "vitest";
import { parsePluginManifest, type PluginCommandContext, type PluginManifest } from "./index";
import { type HostToWorkerMessage, type PluginWorkerEndpoint, type WorkerToHostMessage } from "./workerProtocol";
import { runPluginWorker } from "./workerRuntime";

const commandId = "plugin.lab.run";
function manifest(permissions: PluginManifest["permissions"], apiVersion: string): PluginManifest {
  return { ...parsePluginManifest({ id: "org.example.lab", name: "Lab", version: "0", apiVersion, entry: "x", permissions: [],
    contributes: { commands: [{ id: commandId, title: "Run" }] } }), permissions };
}

class Endpoint implements PluginWorkerEndpoint {
  readonly sent: WorkerToHostMessage[] = [];
  private listener?: (event: { data: unknown }) => void;
  postMessage(message: unknown): void { this.sent.push(message as WorkerToHostMessage); }
  addEventListener(_type: "message", listener: (event: { data: unknown }) => void): void { this.listener = listener; }
  deliver(message: HostToWorkerMessage): void { this.listener?.({ data: message }); }
  requests() {
    return this.sent.filter((message): message is Extract<WorkerToHostMessage, { kind: "capabilityRequest" }> => message.kind === "capabilityRequest");
  }
}
const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
const attachmentId = "attachment-id-0001";
const all = ["network.fetch", "assistant.run", "native.execute", "ui.canvas"] as const;

describe("the worker-side web facade", () => {
  const present = async (permissions: PluginManifest["permissions"], apiVersion: string, flag = true) => {
    const endpoint = new Endpoint();
    let seen: PluginCommandContext | undefined;
    runPluginWorker({ manifest: manifest(permissions, apiVersion), commandHandlers: { [commandId]: context => { seen = context; } } }, endpoint);
    endpoint.deliver({ kind: "invokeCommand", commandRequestId: 1, commandId, ...(flag ? { web: true as const } : {}) });
    await flush();
    return seen!;
  };

  it.each([
    { permissions: [], apiVersion: "^0.1.34", exposed: false },
    { permissions: ["native.execute"], apiVersion: "^0.1.34", exposed: false },
    { permissions: ["network.fetch"], apiVersion: "^0.1.33", exposed: false },
    { permissions: ["network.fetch"], apiVersion: "0.1.33", exposed: false },
    { permissions: ["network.fetch"], apiVersion: "^0.1.8", exposed: false },
    { permissions: ["network.fetch"], apiVersion: "^0.1.34", exposed: true },
    { permissions: ["network.fetch", "native.execute"], apiVersion: "~0.1.34", exposed: true }
  ] as const)("offers web for $permissions declaring $apiVersion: $exposed", async ({ permissions, apiVersion, exposed }) => {
    const { web } = await present([...permissions], apiVersion);
    if (!exposed) {
      expect(web).toBeUndefined();
      return;
    }
    expect(Object.keys(web!).sort()).toEqual(["cancel", "openPage", "poll", "request", "signOut", "status"]);
  });

  it("offers nothing when the host does not say it serves it", async () => {
    const context = await present([...all], "^0.1.34", false);
    expect(context.web).toBeUndefined();
    expect(context.overlays).toBeDefined();
    expect(context.overlays).not.toHaveProperty("readAttachment");
  });

  it.each([
    { permissions: [...all], apiVersion: "^0.1.34", exposed: true },
    { permissions: ["network.fetch", "assistant.run", "native.execute"], apiVersion: "^0.1.34", exposed: false },
    { permissions: ["network.fetch", "ui.canvas"], apiVersion: "^0.1.34", exposed: false },
    { permissions: ["assistant.run", "native.execute", "ui.canvas"], apiVersion: "^0.1.34", exposed: false },
    { permissions: [...all], apiVersion: "^0.1.33", exposed: false },
    { permissions: [...all], apiVersion: "0.1.33", exposed: false }
  ] as const)("offers readAttachment for $permissions declaring $apiVersion: $exposed", async ({ permissions, apiVersion, exposed }) => {
    const { overlays } = await present([...permissions], apiVersion);
    expect(Boolean(overlays && "readAttachment" in overlays)).toBe(exposed);
  });

  it("gives a plugin declaring 0.1.33 neither web nor readAttachment, even with every permission and a host that serves both", async () => {
    const context = await present([...all], "^0.1.33");
    expect(context.web).toBeUndefined();
    expect(context.overlays).not.toHaveProperty("readAttachment");
    expect(Object.keys(context.overlays!).sort()).toEqual(["open", "setContent", "setStatus", "setTranscript"]);
  });

  it("sends each call to the host on its own namespace and carries the host's error code back", async () => {
    const endpoint = new Endpoint();
    const outcomes: unknown[] = [];
    runPluginWorker({ manifest: manifest([...all], "^0.1.34"), commandHandlers: { [commandId]: async context => {
      const { web, overlays } = context;
      void web!.status({ serviceId: "main" });
      void web!.poll({ requestId: "req-1", cursor: 3, waitMs: 500 });
      void web!.cancel({ requestId: "req-1" });
      void web!.signOut({ serviceId: "main", usedBy: "req-1" });
      void web!.openPage({ url: "https://pay.example.org/x" });
      void overlays!.readAttachment!({ attachmentId });
      await web!.request({ serviceId: "main", method: "GET", path: "/v1/things" })
        .catch((error: Error & { code?: string }) => { outcomes.push({ code: error.code, message: error.message }); });
    } } }, endpoint);
    endpoint.deliver({ kind: "invokeCommand", commandRequestId: 1, commandId, web: true });
    await flush();
    const requests = endpoint.requests();
    expect(requests.map(({ namespace, method, args }) => ({ namespace, method, args }))).toEqual([
      { namespace: "web", method: "status", args: [{ serviceId: "main" }] },
      { namespace: "web", method: "poll", args: [{ requestId: "req-1", cursor: 3, waitMs: 500 }] },
      { namespace: "web", method: "cancel", args: [{ requestId: "req-1" }] },
      { namespace: "web", method: "signOut", args: [{ serviceId: "main", usedBy: "req-1" }] },
      { namespace: "web", method: "openPage", args: [{ url: "https://pay.example.org/x" }] },
      { namespace: "overlays", method: "readAttachment", args: [{ attachmentId }] },
      { namespace: "web", method: "request", args: [{ serviceId: "main", method: "GET", path: "/v1/things" }] }
    ]);
    for (const { requestId } of requests.slice(0, -1)) endpoint.deliver({ kind: "capabilityResult", requestId, ok: true, value: undefined });
    endpoint.deliver({ kind: "capabilityResult", requestId: requests.at(-1)!.requestId, ok: false,
      error: { code: "notAllowed", message: "The user has not allowed this service." } });
    await flush();
    expect(outcomes).toEqual([{ code: "notAllowed", message: "The user has not allowed this service." }]);
  });

  it("tells the host when the id of a request has reached the plugin, and only then", async () => {
    const endpoint = new Endpoint();
    runPluginWorker({ manifest: manifest(["network.fetch"], "^0.1.34"), commandHandlers: { [commandId]: async ({ web }) => {
      await web!.request({ serviceId: "main", method: "GET", path: "/" });
      await web!.poll({ requestId: "req-1", cursor: 0 });
    } } }, endpoint);
    endpoint.deliver({ kind: "invokeCommand", commandRequestId: 7, commandId, web: true });
    await flush();
    const [request] = endpoint.requests();
    expect(endpoint.sent.some(message => message.kind === "webHandleReceived")).toBe(false);
    endpoint.deliver({ kind: "capabilityResult", requestId: request!.requestId, ok: true, value: { requestId: "req-1" } });
    await flush();
    expect(endpoint.sent.filter(message => message.kind === "webHandleReceived")).toEqual([
      { kind: "webHandleReceived", commandRequestId: 7, requestId: request!.requestId }]);
    // A poll answers without a second message.
    endpoint.deliver({ kind: "capabilityResult", requestId: endpoint.requests()[1]!.requestId, ok: true, value: { text: "", nextCursor: 0, status: { state: "running" } } });
    await flush();
    expect(endpoint.sent.filter(message => message.kind === "webHandleReceived")).toHaveLength(1);
  });

  it("does not tell the host about a request the host refused", async () => {
    const endpoint = new Endpoint();
    runPluginWorker({ manifest: manifest(["network.fetch"], "^0.1.34"), commandHandlers: { [commandId]: async ({ web }) => {
      await web!.request({ serviceId: "main", method: "GET", path: "/" }).catch(() => undefined);
    } } }, endpoint);
    endpoint.deliver({ kind: "invokeCommand", commandRequestId: 1, commandId, web: true });
    await flush();
    endpoint.deliver({ kind: "capabilityResult", requestId: endpoint.requests()[0]!.requestId, ok: false, error: { code: "busy", message: "Busy." } });
    await flush();
    expect(endpoint.sent.some(message => message.kind === "webHandleReceived")).toBe(false);
  });

  it("rejects a call that is still waiting when the command ends, and every later call, with cancelled", async () => {
    const endpoint = new Endpoint();
    let kept: PluginCommandContext | undefined;
    const waiting: unknown[] = [];
    let finish!: () => void;
    runPluginWorker({ manifest: manifest([...all], "^0.1.34"), commandHandlers: { [commandId]: async context => {
      kept = context;
      for (const call of [
        () => context.web!.request({ serviceId: "main", method: "GET", path: "/" }),
        () => context.web!.poll({ requestId: "req-1", cursor: 0, waitMs: 1_000 }),
        () => context.overlays!.readAttachment!({ attachmentId })
      ]) void call().catch((error: Error & { code?: string }) => { waiting.push(error.code); });
      await new Promise<void>(resolve => { finish = resolve; });
    } } }, endpoint);
    endpoint.deliver({ kind: "invokeCommand", commandRequestId: 1, commandId, web: true });
    await flush();
    expect(endpoint.requests()).toHaveLength(3);
    expect(waiting).toEqual([]);
    finish();
    await flush();
    expect(waiting.sort()).toEqual(["cancelled", "cancelled", "cancelled"]);
    const later = await Promise.allSettled([
      kept!.web!.status({ serviceId: "main" }), kept!.web!.cancel({ requestId: "req-1" }), kept!.overlays!.readAttachment!({ attachmentId })]);
    expect(later.map(result => result.status === "rejected" && (result.reason as { code?: string }).code)).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(endpoint.requests()).toHaveLength(3);
  });

  it("rejects pending web calls with cancelled when the host aborts the command", async () => {
    const endpoint = new Endpoint();
    const codes: unknown[] = [];
    runPluginWorker({ manifest: manifest(["network.fetch"], "^0.1.34"), commandHandlers: { [commandId]: async ({ web }) => {
      await web!.poll({ requestId: "req-1", cursor: 0, waitMs: 1_000 }).catch((error: { code?: string }) => { codes.push(error.code); });
      await web!.status({ serviceId: "main" }).catch((error: { code?: string }) => { codes.push(error.code); });
    } } }, endpoint);
    endpoint.deliver({ kind: "invokeCommand", commandRequestId: 1, commandId, web: true });
    await flush();
    endpoint.deliver({ kind: "abort", commandRequestId: 1 });
    await flush();
    expect(codes).toEqual(["cancelled", "cancelled"]);
    expect(endpoint.requests()).toHaveLength(1);
  });

  it("answers invalidArgs for a request that cannot cross the boundary", async () => {
    const endpoint = new Endpoint();
    const failures: unknown[] = [];
    const original = endpoint.postMessage.bind(endpoint);
    endpoint.postMessage = (message: unknown) => {
      if ((message as { kind?: string }).kind === "capabilityRequest" && (message as { namespace?: string }).namespace === "web") throw new Error("DataCloneError");
      original(message);
    };
    runPluginWorker({ manifest: manifest(["network.fetch"], "^0.1.34"), commandHandlers: { [commandId]: async ({ web }) => {
      await web!.request({ serviceId: "main", method: "POST", path: "/", body: { f: () => 1 } } as never)
        .catch((error: Error & { code?: string }) => { failures.push({ code: error.code, message: error.message }); });
    } } }, endpoint);
    endpoint.deliver({ kind: "invokeCommand", commandRequestId: 1, commandId, web: true });
    await flush();
    expect(failures).toEqual([{ code: "invalidArgs", message: "ChemDraft could not read this request." }]);
  });

  it("accepts the web flag on an assistant tool call and refuses a value that is not true", async () => {
    const endpoint = new Endpoint();
    let seen: PluginCommandContext | undefined;
    runPluginWorker({ manifest: manifest(["network.fetch"], "^0.1.34"), commandHandlers: {},
      onAssistantToolCall: context => { seen = context; return { content: [] }; } }, endpoint);
    endpoint.deliver({ kind: "invokeAssistantTool", commandRequestId: 1, sessionId: "s", name: "t", input: {}, web: true });
    await flush();
    expect(seen?.web).toBeDefined();
    seen = undefined;
    endpoint.deliver({ kind: "invokeAssistantTool", commandRequestId: 2, sessionId: "s", name: "t", input: {}, web: false as never });
    await flush();
    expect(seen).toBeUndefined();
  });
});

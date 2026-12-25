import { createEmptyDocument } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { AssistantCapabilityPermissions, type PluginAssistantAPI } from "@chemdraft/plugin-api";
import { PluginHost, type PluginHostAssistant } from "./index";

const manifest = { id: "org.test.assistant", name: "Assistant", version: "0", apiVersion: "^0.1.9", entry: "worker.js", permissions: [...AssistantCapabilityPermissions] };
function capability(): PluginHostAssistant {
  return { listTools: vi.fn(async () => []), callTool: vi.fn(async () => ({ content: [] })),
    beginRequest: vi.fn(async () => ({ requestId: "request" })),
    endRequest: vi.fn(async () => ({ touchedIds: [], summary: "done", split: false })),
    createToolSession: vi.fn(async () => ({ sessionId: "session", serverName: "chemdraft" as const, tools: [] })),
    closeToolSession: vi.fn(async () => {}), closeAllForPlugin: vi.fn() };
}
describe("assistant host gate", () => {
  it.each(AssistantCapabilityPermissions)("omits the capability without %s", permission => {
    // assistant.run alone requires native.execute at manifest validation too.
    const permissions = manifest.permissions.filter(p => p !== permission && !(permission === "native.execute" && p === "assistant.run"));
    const host = new PluginHost({ assistant: capability() });
    host.registerPlugin({ ...manifest, permissions });
    expect(host.createCommandContext(manifest.id).assistant).toBeUndefined();
  });
  it("forwards every method with plugin identity, rechecks every permission, and cleans up on unregister", async () => {
    const assistant = capability();
    const host = new PluginHost({ assistant });
    host.registerPlugin(manifest);
    const api = host.createCommandContext(manifest.id).assistant!;
    const args: { [K in keyof PluginAssistantAPI]: Parameters<PluginAssistantAPI[K]> } = {
      listTools: [], callTool: [{ name: "get_document", input: {} }], beginRequest: [{ prompt: "draw" }],
      endRequest: [{ requestId: "request" }], createToolSession: [{ requestId: "request" }], closeToolSession: [{ sessionId: "session" }]
    };
    for (const method of Object.keys(args) as (keyof PluginAssistantAPI)[]) {
      const call = api[method] as (...a: unknown[]) => Promise<unknown>;
      await call(...args[method]);
      expect(assistant[method]).toHaveBeenCalledWith(expect.objectContaining({ id: manifest.id, name: manifest.name }), ...args[method]);
      for (const permission of AssistantCapabilityPermissions) {
        const original = host.requirePermission.bind(host);
        const check = vi.spyOn(host, "requirePermission").mockImplementation((id, p) => {
          if (p === permission) throw new Error(`revoked ${permission}`);
          original(id, p);
        });
        await expect(call(...args[method])).rejects.toThrow(`revoked ${permission}`);
        check.mockRestore();
      }
    }
    host.unregisterPlugin(manifest.id);
    expect(assistant.closeAllForPlugin).toHaveBeenCalledWith(manifest.id);
    await expect(api.listTools()).rejects.toThrow();
  });
  it("passes endRequest's changed fact through, and its absence", async () => {
    const assistant = capability();
    const host = new PluginHost({ assistant }); host.registerPlugin(manifest);
    const api = host.createCommandContext(manifest.id).assistant!;
    expect((await api.endRequest({ requestId: "request" })).changed).toBeUndefined();
    assistant.endRequest = vi.fn(async () => ({ touchedIds: [], summary: "done", split: false, changed: true }));
    await expect(api.endRequest({ requestId: "request" })).resolves.toMatchObject({ changed: true });
  });
  it("reports unavailable implementation despite permission-based presence", async () => {
    const host = new PluginHost(); host.registerPlugin(manifest);
    await expect(host.createCommandContext(manifest.id).assistant!.listTools()).rejects.toThrow("no assistant tools");
  });
});
describe("assistant Send binding", () => {
  it("carries the Send-time RequestDocument tabId to beginRequest, so a request the Worker begins after a tab switch is refused or kept on that tab", async () => {
    const tabChanged = "Assistant request canceled: the document tab changed before the request began.";
    let activeTab = "tab-a";
    const document = createEmptyDocument();
    const assistant = capability();
    // Models the desktop's rule (AssistantToolsController.beginRequest): a Send binding with no tab
    // is refused unless its document is still the active one.
    assistant.beginRequest = vi.fn(async plugin => {
      const bound = plugin.send?.document;
      const tab = bound?.tabId ?? (bound?.key === `key:${activeTab}` ? activeTab : undefined);
      if (!tab) throw new Error(tabChanged);
      return { requestId: `request:${tab}` };
    });
    const capture = vi.fn((withTab: boolean) => {
      const tabId = activeTab;
      return { key: `key:${tabId}`, read: () => document, ...(withTab && { tabId }) };
    });
    let withTab = true;
    const host = new PluginHost({ assistant, getActiveDocument: () => document, captureRequestDocument: () => capture(withTab) });
    const commandId = "plugin.assistant.send";
    let begin: (() => Promise<unknown>) | undefined;
    host.registerPlugin({ ...manifest, apiVersion: "^0.1.29", contributes: { commands: [{ id: commandId, title: "Send" }] } },
      { commandHandlers: { [commandId]: ctx => { begin = () => ctx.assistant!.beginRequest({ prompt: "draw" }); } } });

    await host.invokeCommand(commandId);
    activeTab = "tab-b";
    await expect(begin!()).resolves.toEqual({ requestId: "request:tab-a" });
    expect(vi.mocked(assistant.beginRequest).mock.calls[0]![0].send?.document.tabId).toBe("tab-a");

    withTab = false;
    activeTab = "tab-a";
    await host.invokeCommand(commandId);
    activeTab = "tab-b";
    await expect(begin!()).rejects.toThrow(tabChanged);
    expect(vi.mocked(assistant.beginRequest).mock.calls[1]![0].send?.document.tabId).toBeUndefined();
  });
});

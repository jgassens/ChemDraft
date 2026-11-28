import { describe, expect, it } from "vitest";

import { PluginApiVersion, PluginAskLimits, PluginAskRequestSchema, PluginAskResultSchema, parsePluginManifest } from "./index";
import { PLUGIN_WORKER_CAPABILITY_METHODS, type HostToWorkerMessage, type PluginWorkerEndpoint, type WorkerToHostMessage } from "./workerProtocol";
import { runPluginWorker } from "./workerRuntime";

const button = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: id.toUpperCase(), ...extra });
const valid = { title: "Replace?", message: "Replace the drawing?", buttons: [button("yes", { primary: true }), button("no")] };
const ok = (request: unknown) => PluginAskRequestSchema.safeParse(request).success;

describe("PluginAskRequestSchema (API 0.1.29)", () => {
  it("is part of API 0.1.29", () => {
    expect(PluginApiVersion).toBe("0.1.29");
  });

  it("accepts the limits and defaults dismissible to true", () => {
    const parsed = PluginAskRequestSchema.parse({
      title: "t".repeat(PluginAskLimits.title),
      message: "m".repeat(PluginAskLimits.message),
      buttons: [button("a".repeat(PluginAskLimits.buttonId)), button("b.c_d-0"), { id: "z", label: "l".repeat(60) }]
    });
    expect(parsed.dismissible).toBe(true);
    expect(PluginAskRequestSchema.parse({ ...valid, dismissible: false }).dismissible).toBe(false);
  });

  it("rejects values beyond the limits", () => {
    expect(ok({ ...valid, title: "" })).toBe(false);
    expect(ok({ ...valid, title: "t".repeat(121) })).toBe(false);
    expect(ok({ ...valid, title: "two\nlines" })).toBe(false);
    expect(ok({ ...valid, message: "" })).toBe(false);
    expect(ok({ ...valid, message: "   \n  " })).toBe(false);
    expect(ok({ ...valid, message: "m".repeat(4001) })).toBe(false);
    expect(ok({ ...valid, message: "bell\u0007" })).toBe(false);
    expect(ok({ ...valid, message: "c1\u0085" })).toBe(false);
    expect(ok({ ...valid, message: "lone \ud800" })).toBe(false);
    expect(ok({ ...valid, buttons: [] })).toBe(false);
    expect(ok({ ...valid, buttons: [button("a"), button("b"), button("c"), button("d")] })).toBe(false);
    expect(ok({ ...valid, buttons: [button("a".repeat(41))] })).toBe(false);
    expect(ok({ ...valid, buttons: [button("Upper")] })).toBe(false);
    expect(ok({ ...valid, buttons: [button("sp ace")] })).toBe(false);
    expect(ok({ ...valid, buttons: [{ id: "a", label: "" }] })).toBe(false);
    expect(ok({ ...valid, buttons: [{ id: "a", label: "l".repeat(61) }] })).toBe(false);
    expect(ok({ ...valid, buttons: [{ id: "a", label: "x", extra: 1 }] })).toBe(false);
    expect(ok({ ...valid, extra: true })).toBe(false);
    expect(ok({ ...valid, dismissible: "yes" })).toBe(false);
  });

  it("requires unique button ids and at most one primary button", () => {
    const duplicate = PluginAskRequestSchema.safeParse({ ...valid, buttons: [button("a"), button("a")] });
    expect(duplicate.success).toBe(false);
    expect(duplicate.error?.issues[0].message).toMatch(/more than once/);
    const twoPrimary = PluginAskRequestSchema.safeParse({ ...valid, buttons: [button("a", { primary: true }), button("b", { primary: true })] });
    expect(twoPrimary.success).toBe(false);
    expect(twoPrimary.error?.issues[0].message).toMatch(/At most one button may be primary/);
    expect(ok({ ...valid, buttons: [button("a", { primary: false }), button("b", { primary: false })] })).toBe(true);
  });

  it("keeps the message as plain text, normalising only line endings", () => {
    const message = "<b>bold</b> & *not markdown*\r\n\r\n- item\r1. step";
    expect(PluginAskRequestSchema.parse({ ...valid, message }).message).toBe("<b>bold</b> & *not markdown*\n\n- item\n1. step");
  });

  it("has a strict discriminated result", () => {
    expect(PluginAskResultSchema.safeParse({ status: "chosen", buttonId: "yes" }).success).toBe(true);
    expect(PluginAskResultSchema.safeParse({ status: "dismissed" }).success).toBe(true);
    expect(PluginAskResultSchema.safeParse({ status: "chosen" }).success).toBe(false);
    expect(PluginAskResultSchema.safeParse({ status: "dismissed", buttonId: "yes" }).success).toBe(false);
    expect(PluginAskResultSchema.safeParse({ status: "cancelled" }).success).toBe(false);
  });
});

class ControlledEndpoint implements PluginWorkerEndpoint {
  readonly sent: WorkerToHostMessage[] = [];
  private listener: ((event: { data: unknown }) => void) | undefined;
  postMessage(message: unknown): void { this.sent.push(message as WorkerToHostMessage); }
  addEventListener(_type: "message", listener: (event: { data: unknown }) => void): void { this.listener = listener; }
  deliver(message: HostToWorkerMessage): void { this.listener?.({ data: message }); }
}
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("dialogs.ask worker stub", () => {
  it("is on the capability allowlist", () => {
    expect(PLUGIN_WORKER_CAPABILITY_METHODS.dialogs).toEqual(["promptText", "ask"]);
  });

  it("sends the request across the boundary and resolves with the host's answer", async () => {
    const endpoint = new ControlledEndpoint();
    const manifest = parsePluginManifest({ id: "org.test.ask", name: "Ask", version: "0", apiVersion: "^0.1.29", entry: "x",
      permissions: ["ui.panel"], contributes: { commands: [{ id: "plugin.ask.run", title: "Run" }] } });
    runPluginWorker({ manifest, commandHandlers: { "plugin.ask.run": async (context) => context.dialogs!.ask!(valid) } }, endpoint);
    endpoint.sent.length = 0;
    endpoint.deliver({ kind: "invokeCommand", commandRequestId: 3, commandId: "plugin.ask.run" });
    await flush();
    const request = endpoint.sent.find((m): m is Extract<WorkerToHostMessage, { kind: "capabilityRequest" }> => m.kind === "capabilityRequest");
    expect(request).toMatchObject({ commandRequestId: 3, namespace: "dialogs", method: "ask", args: [valid] });
    endpoint.deliver({ kind: "capabilityResult", requestId: request!.requestId, ok: true, value: { status: "chosen", buttonId: "yes" } });
    await flush();
    const settled = endpoint.sent.find((m): m is Extract<WorkerToHostMessage, { kind: "commandSettled" }> => m.kind === "commandSettled");
    expect(settled).toMatchObject({ commandRequestId: 3, ok: true, value: { status: "chosen", buttonId: "yes" } });
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { INSTALL_CHANGED, INSTALL_CHANGED_MESSAGE, TauriExternalToolsEngine, UNKNOWN_SIGN_IN_MESSAGE } from "./externalToolsEngine";

describe("TauriExternalToolsEngine", () => {
  it("uses Rust command and camelCase argument names, including an install Channel", async () => {
    const invoke = vi.fn(async <T>(command: string, args?: Record<string, unknown>) => {
      if (command === "external_tool_install") (args!.onProgress as { onmessage(value: unknown): void }).onmessage({ phase: "downloading", message: "Downloading", bytesDone: 1 });
      return {} as T;
    });
    let channel: { onmessage(value: unknown): void } | undefined;
    const engine = new TauriExternalToolsEngine(invoke as ConstructorParameters<typeof TauriExternalToolsEngine>[0], () => (channel = { onmessage: () => undefined }));
    const progress = vi.fn();
    await engine.install("claude", progress);
    expect(invoke).toHaveBeenCalledWith("external_tool_install", { tool: "claude", onProgress: channel });
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ phase: "downloading" }));
    await engine.runPoll({ runId: "run", cursor: 2, maxLines: 3, waitMs: 4 });
    expect(invoke).toHaveBeenLastCalledWith("external_tool_run_poll", { runId: "run", cursor: 2, maxLines: 3, waitMs: 4 });
    await engine.runStart({ tool: "codex", pluginId: "plugin", conversationId: "conversation", prompt: "p", systemPrompt: "s", mcpSessionId: "" });
    expect(invoke).toHaveBeenLastCalledWith("external_tool_run_start", { request: expect.objectContaining({ pluginId: "plugin" }) });
    await engine.consentRevoke("claude", "plugin");
    expect(invoke).toHaveBeenLastCalledWith("external_tool_consent_revoke", { tool: "claude", pluginId: "plugin" });
    await engine.consentClearPlugin("plugin");
    expect(invoke).toHaveBeenLastCalledWith("external_tool_consent_clear_plugin", { pluginId: "plugin" });
    await engine.consentSet("claude", "plugin", "installed:a", true);
    expect(invoke).toHaveBeenLastCalledWith("external_tool_consent_set", { tool: "claude", pluginId: "plugin", installId: "installed:a", granted: true });
  });
  it("carries the three sign-in actions through the one native command Rust deserializes", async () => {
    const invoke = vi.fn(async () => ({}));
    const engine = new TauriExternalToolsEngine(invoke as ConstructorParameters<typeof TauriExternalToolsEngine>[0]);
    await engine.signIn("codex", { pluginId: "plugin" });
    expect(invoke).toHaveBeenLastCalledWith("external_tool_sign_in", { tool: "codex", request: { action: "start", pluginId: "plugin", terminal: false, account: "subscription" } });
    await engine.signIn("claude", { pluginId: "plugin", terminal: true, account: "api" });
    expect(invoke).toHaveBeenLastCalledWith("external_tool_sign_in", { tool: "claude", request: { action: "start", pluginId: "plugin", terminal: true, account: "api" } });
    await engine.signInPoll("claude", "plugin", "s1");
    expect(invoke).toHaveBeenLastCalledWith("external_tool_sign_in", { tool: "claude", request: { action: "poll", pluginId: "plugin", signInId: "s1" } });
    await engine.signInCancel("claude", "plugin", "s1");
    expect(invoke).toHaveBeenLastCalledWith("external_tool_sign_in", { tool: "claude", request: { action: "cancel", pluginId: "plugin", signInId: "s1" } });
    await engine.signInCancel("claude", "plugin");
    expect(invoke).toHaveBeenLastCalledWith("external_tool_sign_in", { tool: "claude", request: { action: "cancel", pluginId: "plugin" } });
    await engine.signIn("claude", { pluginId: "plugin", requestToken: "t1" });
    expect(invoke).toHaveBeenLastCalledWith("external_tool_sign_in", { tool: "claude", request: { action: "start", pluginId: "plugin", terminal: false, account: "subscription", requestToken: "t1" } });
    await engine.signInCancel("claude", "plugin", undefined, "t1");
    expect(invoke).toHaveBeenLastCalledWith("external_tool_sign_in", { tool: "claude", request: { action: "cancel", pluginId: "plugin", requestToken: "t1" } });
  });
  it("reports a decision refused for a changed install with its own code, and passes other failures on", async () => {
    const invoke = vi.fn().mockRejectedValueOnce(INSTALL_CHANGED_MESSAGE).mockRejectedValueOnce("Consent file exceeds 1 MiB.");
    const engine = new TauriExternalToolsEngine(invoke as ConstructorParameters<typeof TauriExternalToolsEngine>[0]);
    await expect(engine.consentSet("claude", "plugin", "installed:a", true)).rejects.toMatchObject({ code: INSTALL_CHANGED, message: INSTALL_CHANGED_MESSAGE });
    await expect(engine.consentSet("claude", "plugin", "installed:a", true)).rejects.toBe("Consent file exceeds 1 MiB.");
  });
  it("matches the native install-changed and unknown sign-in messages verbatim", () => {
    const rust = (file: string) => readFileSync(new URL(`../../src-tauri/src/external_tools/${file}`, import.meta.url), "utf8");
    expect(rust("mod.rs")).toContain(`const INSTALL_CHANGED: &str = ${JSON.stringify(INSTALL_CHANGED_MESSAGE)};`);
    expect(rust("sign_in.rs")).toContain(`const UNKNOWN: &str = ${JSON.stringify(UNKNOWN_SIGN_IN_MESSAGE)};`);
  });
});

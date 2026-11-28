import type { PluginAskResult, PluginCommandContext, PluginManifest, PluginPermission } from "@chemdraft/plugin-api";
import { describe, expect, it, vi } from "vitest";
import { PluginHost, PluginHostError } from "./index";

const question = { title: "Replace?", message: "Replace the drawing?", buttons: [{ id: "yes", label: "Replace", primary: true }, { id: "no", label: "Keep" }] };

function manifest(id: string, permissions: PluginPermission[]): PluginManifest {
  return {
    id, name: id, version: "0.0.1", apiVersion: "^0.1.29", entry: "dist/plugin.js", permissions,
    contributes: { commands: [{ id: `plugin.${id.split(".").at(-1)}.run`, title: "Run" }] }
  } as PluginManifest;
}

describe("dialogs.ask (API 0.1.29)", () => {
  it("is unavailable without ui.panel, like promptText", async () => {
    const ask = vi.fn(async () => ({ status: "dismissed" as const }));
    const host = new PluginHost({ ask });
    let dialogs: PluginCommandContext["dialogs"] | "unset" = "unset";
    host.registerPlugin(manifest("org.test.noask", []), { commandHandlers: { "plugin.noask.run": context => { dialogs = context.dialogs; } } });
    await host.invokeCommand("plugin.noask.run");
    expect(dialogs).toBeUndefined();
    expect(ask).not.toHaveBeenCalled();
  });

  it("rejects when the host provides no question UI", async () => {
    const host = new PluginHost();
    host.registerPlugin(manifest("org.test.noui", ["ui.panel"]), {
      commandHandlers: { "plugin.noui.run": context => context.dialogs!.ask!(question) }
    });
    await expect(host.invokeCommand("plugin.noui.run")).rejects.toThrow(/provides no question UI/);
  });

  it("validates the request, passes the normalised request and document, and returns the chosen button", async () => {
    const ask = vi.fn(async (): Promise<PluginAskResult> => ({ status: "chosen", buttonId: "yes" }));
    const host = new PluginHost({ ask, getActiveDocumentKey: () => "doc-1" });
    host.registerPlugin(manifest("org.test.ask", ["ui.panel"]), {
      commandHandlers: { "plugin.ask.run": context => context.dialogs!.ask!({ ...question, message: "a\r\nb" }) }
    });
    await expect(host.invokeCommand("plugin.ask.run")).resolves.toEqual({ status: "chosen", buttonId: "yes" });
    expect(ask).toHaveBeenCalledWith(
      { id: "org.test.ask", name: "org.test.ask" },
      expect.objectContaining({ message: "a\nb", dismissible: true }),
      expect.any(AbortSignal),
      { documentKey: "doc-1" }
    );

    host.registerPlugin(manifest("org.test.bad", ["ui.panel"]), {
      commandHandlers: { "plugin.bad.run": context => context.dialogs!.ask!({ ...question, buttons: [] }) }
    });
    await expect(host.invokeCommand("plugin.bad.run")).rejects.toThrow();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("refuses an answer naming a button the question did not offer", async () => {
    const host = new PluginHost({ ask: async () => ({ status: "chosen", buttonId: "other" }) });
    host.registerPlugin(manifest("org.test.forged", ["ui.panel"]), {
      commandHandlers: { "plugin.forged.run": context => context.dialogs!.ask!(question) }
    });
    await expect(host.invokeCommand("plugin.forged.run")).rejects.toThrow(/did not offer/);
  });

  it("rejects a second question while one is open, then allows asking again after the answer", async () => {
    let answer!: (result: PluginAskResult) => void;
    const ask = vi.fn(() => new Promise<PluginAskResult>(resolve => { answer = resolve; }));
    const host = new PluginHost({ ask });
    const results: unknown[] = [];
    host.registerPlugin(manifest("org.test.twice", ["ui.panel"]), {
      commandHandlers: {
        "plugin.twice.run": async context => {
          const first = context.dialogs!.ask!(question);
          const second = context.dialogs!.ask!(question);
          await expect(second).rejects.toBeInstanceOf(PluginHostError);
          await expect(second).rejects.toThrow(/already has an open dialogs\.ask question/);
          answer({ status: "chosen", buttonId: "no" });
          results.push(await first);
          const third = context.dialogs!.ask!(question);
          answer({ status: "dismissed" });
          results.push(await third);
        }
      }
    });
    await host.invokeCommand("plugin.twice.run");
    expect(results).toEqual([{ status: "chosen", buttonId: "no" }, { status: "dismissed" }]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("rejects outside the command invocation and resolves dismissed when the command ends or the plugin unregisters", async () => {
    let signal: AbortSignal | undefined;
    const ask = vi.fn((_plugin: unknown, _request: unknown, s: AbortSignal) => { signal = s; return new Promise<PluginAskResult>(() => undefined); });
    const host = new PluginHost({ ask });
    let retained: PluginCommandContext["dialogs"];
    let pending: Promise<PluginAskResult> | undefined;
    host.registerPlugin(manifest("org.test.ends", ["ui.panel"]), {
      commandHandlers: { "plugin.ends.run": context => { retained = context.dialogs; pending = context.dialogs!.ask!(question); } }
    });
    await host.invokeCommand("plugin.ends.run");
    // The command returned without awaiting: its question is aborted and resolves as dismissed.
    expect(signal?.aborted).toBe(true);
    await expect(pending).resolves.toEqual({ status: "dismissed" });
    await expect(retained!.ask!(question)).rejects.toThrow(/only while one of its own commands is executing/);

    let unregisterResult: Promise<PluginAskResult> | undefined;
    let started!: () => void;
    const startedPromise = new Promise<void>(resolve => { started = resolve; });
    host.registerPlugin(manifest("org.test.unreg", ["ui.panel"]), {
      commandHandlers: { "plugin.unreg.run": async context => { unregisterResult = context.dialogs!.ask!(question); started(); return unregisterResult; } }
    });
    const run = host.invokeCommand("plugin.unreg.run");
    await startedPromise;
    host.unregisterPlugin("org.test.unreg");
    await expect(unregisterResult).resolves.toEqual({ status: "dismissed" });
    await run.catch(() => undefined);
  });
});

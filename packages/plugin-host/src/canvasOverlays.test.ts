import { describe, expect, it, vi } from "vitest";
import type { PluginCommandContext, PluginCommandInput, PluginPermission } from "@chemdraft/plugin-api";
import { PluginHost } from "./index";

const commandId = "plugin.chat.submit";
const overlayId = "overlay.chat.main";
const manifest = {
  id: "org.test.chat", name: "Chat", version: "0", apiVersion: "^0.1.10", entry: "worker.js",
  permissions: ["ui.canvas"], contributes: {
    commands: [{ id: commandId, title: "Send" }],
    canvasOverlays: [{ id: overlayId, title: "Chat", icon: "data:image/png;base64,YQ==",
      commandId, prompt: { kind: "prompt", id: "composer", commandId } }]
  }
};
const input: PluginCommandInput = { source: "overlay", overlayId, sectionId: "composer", control: "prompt", text: "Draw water" };

describe("PluginHost canvas overlays", () => {
  it("rejects overlay status and transcript writes from a stopped command", async () => {
    const setStatus = vi.fn();
    const setTranscript = vi.fn();
    const host = new PluginHost({ overlays: { setStatus, setTranscript } });
    let context!: PluginCommandContext;
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    let finish!: () => void;
    const running = new Promise<void>(resolve => { finish = resolve; });
    host.registerPlugin(manifest, { commandHandlers: { [commandId]: async ctx => {
      context = ctx;
      enter();
      await running;
    } } });
    const stop = new AbortController();
    const command = expect(host.invokeCommand(commandId, { signal: stop.signal })).rejects.toThrow("Stopped");
    await entered;
    const api = context.overlays!;
    await api.setStatus({ overlayId, text: "Working" });
    await api.setTranscript({ overlayId, entries: [{ role: "assistant", text: "Working" }] });
    stop.abort(new Error("Stopped"));
    await command;
    try {
      await expect(api.setStatus({ overlayId, text: "Late status" })).rejects.toThrow("Stopped");
      await expect(api.setTranscript({ overlayId, entries: [] })).rejects.toThrow("Stopped");
      expect(setStatus).toHaveBeenCalledOnce();
      expect(setTranscript).toHaveBeenCalledOnce();
    } finally {
      finish();
    }
  });

  it("validates and snapshots prompt overrides before forwarding them to the embedding host", async () => {
    const setContent = vi.fn();
    const host = new PluginHost({ overlays: { setStatus: vi.fn(), setContent } });
    host.registerPlugin(manifest);
    const api = host.createCommandContext(manifest.id).overlays!;
    const prompt = { disabled: true, restoreDraft: "draw aspirin" };
    await api.setContent({ overlayId, sections: [], prompt });
    prompt.disabled = false;
    prompt.restoreDraft = "mutated";
    expect(setContent).toHaveBeenLastCalledWith(manifest.id, overlayId, [], { disabled: true, restoreDraft: "draw aspirin" });
    await expect(api.setContent({ overlayId, sections: [], prompt: { disabled: true, label: "Busy" } } as never)).rejects.toThrow();
    expect(setContent).toHaveBeenCalledOnce();
    await api.setContent({ overlayId, sections: [] });
    expect(setContent).toHaveBeenLastCalledWith(manifest.id, overlayId, [], undefined);
  });

  it("enforces the contributed prompt's maxLength for draft restoration", async () => {
    const setContent = vi.fn();
    const host = new PluginHost({ overlays: { setStatus: vi.fn(), setContent } });
    host.registerPlugin({ ...manifest, contributes: { ...manifest.contributes, canvasOverlays: [{
      ...manifest.contributes.canvasOverlays[0], prompt: { kind: "prompt", id: "composer", commandId, maxLength: 12 }
    }] } });
    const api = host.createCommandContext(manifest.id).overlays!;
    await api.setContent({ overlayId, sections: [], prompt: { restoreDraft: "draw aspirin" } });
    await expect(api.setContent({ overlayId, sections: [], prompt: { restoreDraft: "draw aspirin!" } })).rejects.toThrow(/12 character limit/);
    expect(setContent).toHaveBeenCalledOnce();
  });

  it("bounds content, snapshots it, and checks permissions, ownership and report control rules", async () => {
    const setContent = vi.fn();
    const host = new PluginHost({ overlays: { setStatus: vi.fn(), setContent } });
    host.registerPlugin(manifest);
    const api = host.createCommandContext(manifest.id).overlays!;
    const sections = [{ kind: "actions" as const, id: "setup", buttons: [{ id: "go", label: "Go", commandId }] }];
    await api.setContent({ overlayId, sections });
    sections[0]!.buttons[0]!.label = "mutated";
    expect(setContent.mock.calls[0]![2][0].buttons[0].label).toBe("Go");
    await expect(api.setContent({ overlayId: "overlay.other.main", sections: [] })).rejects.toThrow(/does not own/);
    await expect(api.setContent({ overlayId, sections: Array(21).fill({ kind: "text", body: "" }) })).rejects.toThrow();
    await expect(api.setContent({ overlayId, sections: [{ kind: "text", body: "界".repeat(22000) }] })).rejects.toThrow(/64 KiB/);
    await expect(api.setContent({ overlayId, sections: [...sections, ...sections] })).rejects.toThrow(/Duplicate/);
    await expect(api.setContent({ overlayId, sections: [{ ...sections[0]!, id: "composer" }] })).rejects.toThrow(/Duplicate/);
    await expect(api.setContent({ overlayId, sections: [{ kind: "actions", id: "actions", buttons: [
      { id: "foreign", label: "Foreign", commandId: "plugin.other.run" }
    ] }] })).rejects.toThrow(/own commands/);
    // Non-overlay report kinds must not slip through the shared renderer's larger vocabulary.
    await expect(api.setContent({ overlayId, sections: [{ kind: "svg", svg: "<svg/>" }] } as never)).rejects.toThrow();
    expect(setContent).toHaveBeenCalledTimes(1);
    await api.setContent({ overlayId, sections: [] });
    const permissions = host.getPlugin(manifest.id)!.permissions as Set<PluginPermission>;
    permissions.delete("ui.canvas");
    await expect(api.setContent({ overlayId, sections: [] })).rejects.toThrow(/ui.canvas/);
    permissions.add("ui.canvas");
    host.unregisterPlugin(manifest.id);
    await expect(api.setContent({ overlayId, sections: [] })).rejects.toThrow(/not registered/);
    const noSink = new PluginHost(); noSink.registerPlugin(manifest);
    await expect(noSink.createCommandContext(manifest.id).overlays!.setContent({ overlayId, sections: [] }))
      .rejects.toThrow(/no canvas content/);
  });

  it("opens only an owned overlay during its plugin's live command, with explicit focus", async () => {
    const open = vi.fn();
    const host = new PluginHost({ overlays: { setStatus: vi.fn(), open } });
    let retained: PluginCommandContext;
    host.registerPlugin(manifest, { commandHandlers: { [commandId]: async ctx => {
      retained = ctx;
      await ctx.overlays!.open({ overlayId });
      await ctx.overlays!.open({ overlayId, focus: true });
      await expect(ctx.overlays!.open({ overlayId: "overlay.other.main" })).rejects.toThrow(/does not own/);
      await expect(ctx.overlays!.open({ overlayId, focus: "true" } as never)).rejects.toThrow();
      const permissions = host.getPlugin(manifest.id)!.permissions as Set<PluginPermission>;
      permissions.delete("ui.canvas");
      await expect(ctx.overlays!.open({ overlayId })).rejects.toThrow(/ui.canvas/);
      permissions.add("ui.canvas");
    } } });
    await expect(host.createCommandContext(manifest.id).overlays!.open({ overlayId })).rejects.toThrow(/own command/);
    await host.invokeCommand(commandId);
    expect(open.mock.calls).toEqual([[manifest.id, overlayId, false], [manifest.id, overlayId, true]]);
    await expect(retained!.overlays!.open({ overlayId })).rejects.toThrow(/own command/);
    const noSink = new PluginHost();
    noSink.registerPlugin(manifest, { commandHandlers: { [commandId]: ctx => ctx.overlays!.open({ overlayId }) } });
    await expect(noSink.invokeCommand(commandId)).rejects.toThrow(/cannot open canvas/);
  });
  it("validates, snapshots and gates transcripts on every call", async () => {
    const setTranscript = vi.fn();
    const host = new PluginHost({ overlays: { setStatus: vi.fn(), setTranscript } });
    host.registerPlugin(manifest);
    const api = host.createCommandContext(manifest.id).overlays!;
    const entries = [{ role: "assistant" as const, text: "Hello" }];
    await api.setTranscript({ overlayId, entries });
    entries[0]!.text = "Mutated";
    expect(setTranscript).toHaveBeenLastCalledWith(manifest.id, overlayId, [{ role: "assistant", text: "Hello" }]);
    await expect(api.setTranscript({ overlayId: "overlay.other.main", entries })).rejects.toThrow(/does not own/);
    await expect(api.setTranscript({ overlayId, entries: [{ role: "error", text: "x".repeat(4001) }] })).rejects.toThrow();
    await expect(api.setTranscript({ overlayId, entries: Array(51).fill({ role: "notice", text: "" }) })).rejects.toThrow();
    await expect(api.setTranscript({ overlayId, entries: Array(17).fill({ role: "tool", text: "x".repeat(4000) }) })).rejects.toThrow();
    expect(setTranscript).toHaveBeenCalledTimes(1);
    await api.setTranscript({ overlayId, entries: [] });
    const permissions = host.getPlugin(manifest.id)!.permissions as Set<PluginPermission>;
    permissions.delete("ui.canvas");
    expect(host.createCommandContext(manifest.id).overlays).toBeUndefined();
    await expect(api.setTranscript({ overlayId, entries })).rejects.toThrow(/ui.canvas/);
    permissions.add("ui.canvas");
    host.unregisterPlugin(manifest.id);
    await expect(api.setTranscript({ overlayId, entries })).rejects.toThrow(/not registered/);
    expect(setTranscript).toHaveBeenCalledTimes(2);
    const noSink = new PluginHost({ overlays: { setStatus: vi.fn() } });
    noSink.registerPlugin(manifest);
    await expect(noSink.createCommandContext(manifest.id).overlays!.setTranscript({ overlayId, entries: [] }))
      .rejects.toThrow(/provides no canvas transcripts/);
  });
  it("lists owned overlays and refuses a duplicate id without registering commands", () => {
    const host = new PluginHost();
    host.registerPlugin(manifest);
    expect(host.listCanvasOverlays()).toMatchObject([{ pluginId: manifest.id, overlay: { id: overlayId } }]);
    expect(() => host.registerPlugin({ ...manifest, id: "org.test.other", contributes: {
      commands: [{ id: "plugin.other.submit", title: "Other" }],
      canvasOverlays: [{ ...manifest.contributes.canvasOverlays[0], commandId: "plugin.other.submit",
        prompt: { kind: "prompt", id: "composer", commandId: "plugin.other.submit" } }]
    } })).toThrow(/already contributed/);
    expect(host.commands.has("plugin.other.submit")).toBe(false);
    host.unregisterPlugin(manifest.id);
    expect(host.listCanvasOverlays()).toEqual([]);
  });

  it("delivers only owned overlay input through host and shared registry", async () => {
    const host = new PluginHost();
    const handler = vi.fn((ctx: PluginCommandContext) => ctx.input);
    host.registerPlugin(manifest, { commandHandlers: { [commandId]: handler } });
    expect(await host.invokeCommand(commandId, { input })).toEqual(input);
    expect(await host.commands.invoke(commandId, { input })).toEqual(input);
    const before = handler.mock.calls.length;
    for (const invoke of [
      () => host.invokeCommand(commandId, { input: { ...input, overlayId: "overlay.other.main" } }),
      () => host.commands.invoke(commandId, { input: { ...input, overlayId: "overlay.other.main" } })
    ]) await expect(invoke()).rejects.toThrow(/does not declare overlay/);
    expect(handler).toHaveBeenCalledTimes(before);
    host.registerPlugin({ ...manifest, id: "other", permissions: [], contributes: {
      commands: [{ id: "plugin.other.submit", title: "Other" }]
    } }, { commandHandlers: { "plugin.other.submit": handler } });
    await expect(host.invokeCommand("plugin.other.submit", { input })).rejects.toThrow(/ui.canvas/);
  });

  it("gates status capability presence and re-checks permissions and ownership on every call", async () => {
    const setStatus = vi.fn();
    const host = new PluginHost({ overlays: { setStatus } });
    host.registerPlugin(manifest);
    const api = host.createCommandContext(manifest.id).overlays!;
    await api.setStatus({ overlayId, text: "Working" });
    await api.setStatus({ overlayId, text: "" });
    expect(setStatus.mock.calls).toEqual([[manifest.id, overlayId, "Working"], [manifest.id, overlayId, ""]]);
    await expect(api.setStatus({ overlayId: "overlay.other.main", text: "Foreign" })).rejects.toThrow(/does not own/);
    await expect(api.setStatus({ overlayId, text: "x".repeat(121) })).rejects.toThrow();
    expect(setStatus).toHaveBeenCalledTimes(2);
    // Simulate permission revocation while a plugin retains its capability reference.
    const permissions = host.getPlugin(manifest.id)!.permissions as Set<PluginPermission>;
    permissions.delete("ui.canvas");
    expect(host.createCommandContext(manifest.id).overlays).toBeUndefined();
    await expect(api.setStatus({ overlayId, text: "Late" })).rejects.toThrow(/ui.canvas/);
    expect(setStatus).toHaveBeenCalledTimes(2);
    permissions.add("ui.canvas");
    host.unregisterPlugin(manifest.id);
    await expect(api.setStatus({ overlayId, text: "After uninstall" })).rejects.toThrow(/not registered/);
  });

  it("rejects a call when the embedding host provides no overlay sink", async () => {
    const host = new PluginHost();
    host.registerPlugin(manifest);
    await expect(host.createCommandContext(manifest.id).overlays!.setStatus({ overlayId, text: "" }))
      .rejects.toThrow(/provides no canvas overlays/);
  });

  it("refuses overlay commands not declared by their plugin at registration", () => {
    const host = new PluginHost();
    expect(() => host.registerPlugin({ ...manifest, contributes: {
      ...manifest.contributes, commands: []
    } })).toThrow(/does not contribute/);
    expect(host.listPlugins()).toEqual([]);
  });
});

describe("PluginHost canvas overlays (API 0.1.32)", () => {
  const settingsId = "plugin.chat.settings";
  const select = { id: "ai", label: "AI", value: "claude", options: [{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }] };
  const declared = (headerActions?: unknown[], apiVersion = "^0.1.32") => ({ ...manifest, apiVersion, contributes: {
    commands: [{ id: commandId, title: "Send" }, { id: settingsId, title: "Settings" }],
    canvasOverlays: [{ ...manifest.contributes.canvasOverlays[0], ...(headerActions ? { headerActions } : {}),
      prompt: { kind: "prompt", id: "composer", commandId, select } }]
  } });
  const headerActions = [{ id: "new-chat", label: "New chat", icon: "new", commandId: settingsId },
    { id: "setup", label: "Setup", icon: "settings", commandId: settingsId }];
  const setUp = (headers = headerActions, apiVersion = "^0.1.33") => {
    const setContent = vi.fn();
    const host = new PluginHost({ overlays: { setStatus: vi.fn(), setContent } });
    host.registerPlugin(declared(headers, apiVersion));
    return { host, setContent, api: host.createCommandContext(manifest.id).overlays! };
  };

  it("lists declared header actions and keeps a plugin without them unchanged", () => {
    const { host } = setUp();
    expect(host.listCanvasOverlays()[0]!.overlay.headerActions).toEqual(headerActions);
    const plain = new PluginHost();
    plain.registerPlugin(manifest);
    expect(plain.listCanvasOverlays()[0]!.overlay.headerActions).toBeUndefined();
  });

  it("forwards cards, list actions and prompt overrides with owned commands", async () => {
    const { api, setContent } = setUp();
    const sections = [
      { kind: "card" as const, id: "claude", title: "Claude Code", status: { text: "Ready", tone: "ok" as const },
        toggle: { id: "use-claude", commandId: settingsId, payload: { provider: "claude" }, checked: true },
        buttons: [{ id: "sign-in", label: "Sign in", commandId: settingsId }] },
      { kind: "actions" as const, id: "ideas", layout: "list" as const, buttons: [{ id: "caffeine", label: "Draw caffeine", commandId }] }
    ];
    const prompt = { select: { ...select, value: "codex" }, hint: "Your page goes to OpenAI.", placeholder: "Ask for a drawing" };
    await api.setContent({ overlayId, sections, prompt });
    expect(setContent).toHaveBeenLastCalledWith(manifest.id, overlayId, [
      { ...sections[0], buttons: [{ id: "sign-in", label: "Sign in", commandId: settingsId, disabled: false, tone: "default" }] },
      { ...sections[1], buttons: [{ id: "caffeine", label: "Draw caffeine", commandId, disabled: false, tone: "default" }] }
    ], prompt);
    await api.setContent({ overlayId, sections: [], prompt: { select: null } });
    expect(setContent).toHaveBeenLastCalledWith(manifest.id, overlayId, [], { select: null });
  });

  it.each([
    ["a card toggle", { kind: "card", id: "c", title: "Card", toggle: { id: "t", commandId: "plugin.other.run", checked: false } }],
    ["a card button", { kind: "card", id: "c", title: "Card", buttons: [{ id: "b", label: "B", commandId: "plugin.other.run" }] }],
    ["a list action", { kind: "actions", id: "a", layout: "list", buttons: [{ id: "b", label: "B", commandId: "plugin.other.run" }] }]
  ])("refuses %s with a foreign command", async (_name, section) => {
    const { api, setContent } = setUp();
    await expect(api.setContent({ overlayId, sections: [section] } as never)).rejects.toThrow(/own commands/);
    expect(setContent).not.toHaveBeenCalled();
  });

  it("refuses a live select whose command is foreign", async () => {
    const { api, setContent } = setUp();
    await expect(api.setContent({ overlayId, sections: [], prompt: { select: { ...select, commandId: "plugin.other.run" } } }))
      .rejects.toThrow(/own commands/);
    expect(setContent).not.toHaveBeenCalled();
  });

  it.each([
    ["the header section id", [{ kind: "card", id: "header", title: "Card" }], undefined],
    ["a header action id", [{ kind: "actions", id: "row", buttons: [{ id: "setup", label: "Setup", commandId }] }], undefined],
    ["a card toggle reusing a header action id", [{ kind: "card", id: "c", title: "Card", toggle: { id: "new-chat", commandId, checked: false } }], undefined],
    ["the declared select id", [{ kind: "card", id: "ai", title: "Card" }], undefined],
    ["the live select id", [{ kind: "card", id: "choice", title: "Card" }], { select: { ...select, id: "choice" } }],
    ["the prompt id", [{ kind: "card", id: "composer", title: "Card" }], undefined],
    ["a live select reusing a header action id", [], { select: { ...select, id: "setup" } }]
  ])("refuses content that reuses %s", async (_name, sections, prompt) => {
    const { api, setContent } = setUp();
    await expect(api.setContent({ overlayId, sections, ...(prompt ? { prompt } : {}) } as never)).rejects.toThrow(/Duplicate/);
    expect(setContent).not.toHaveBeenCalled();
  });

  it("allows the ids header and the removed select's id when no header action or select claims them", async () => {
    const { api, setContent } = setUp([]);
    await api.setContent({ overlayId, sections: [{ kind: "card", id: "header", title: "Card" }] } as never);
    await api.setContent({ overlayId, sections: [{ kind: "card", id: "ai", title: "Card" }], prompt: { select: null } });
    expect(setContent).toHaveBeenCalledTimes(2);
  });

  it.each(["header", "new-chat", "setup"])("refuses a live select with the id %s and names it", async id => {
    const { api, setContent } = setUp();
    await expect(api.setContent({ overlayId, sections: [], prompt: { select: { ...select, id } } }))
      .rejects.toThrow(`Duplicate overlay control id "${id}".`);
    expect(setContent).not.toHaveBeenCalled();
  });

  it("allows a live select with the id header without header actions", async () => {
    const { api, setContent } = setUp([]);
    const prompt = { select: { ...select, id: "header" } };
    await api.setContent({ overlayId, sections: [], prompt });
    expect(setContent).toHaveBeenCalledWith(manifest.id, overlayId, [], prompt);
  });

  describe("the second list (0.1.33)", () => {
    const secondSelect = { id: "effort", label: "Effort", value: "high", commandId: settingsId,
      options: [{ value: "high", label: "High" }, { value: "max", label: "Max" }] };

    it("refuses it, including null, for a plugin declaring the 1.2.6 API", async () => {
      const { api, setContent } = setUp(headerActions, "^0.1.32");
      for (const value of [secondSelect, null]) {
        await expect(api.setContent({ overlayId, sections: [], prompt: { secondSelect: value } }))
          .rejects.toThrow("The second overlay select requires plugin API 0.1.33.");
      }
      expect(setContent).not.toHaveBeenCalled();
    });

    it("forwards it to the host's overlay sink, with or without a first list", async () => {
      const { api, setContent } = setUp();
      await api.setContent({ overlayId, sections: [], prompt: { secondSelect } });
      expect(setContent).toHaveBeenLastCalledWith(manifest.id, overlayId, [], { secondSelect });
      await api.setContent({ overlayId, sections: [], prompt: { select: null, secondSelect } });
      expect(setContent).toHaveBeenLastCalledWith(manifest.id, overlayId, [], { select: null, secondSelect });
    });

    it.each([
      ["a foreign command", { commandId: "plugin.other.run" }, /own commands/],
      ["no command", { commandId: undefined }, /commandId/],
      ["the declared select id", { id: "ai" }, /Duplicate overlay control id "ai"/],
      ["the prompt id", { id: "composer" }, /Duplicate overlay control id "composer"/],
      ["a header action id", { id: "setup" }, /Duplicate overlay control id "setup"/],
      ["the header id", { id: "header" }, /cannot use the id/],
      ["the command Send runs", { commandId },
        `The second select "effort" needs a command of its own: "${commandId}" is the command Send runs`]
    ])("refuses one with %s", async (_name, change, message) => {
      const { api, setContent } = setUp();
      await expect(api.setContent({ overlayId, sections: [], prompt: { secondSelect: { ...secondSelect, ...change } } } as never))
        .rejects.toThrow(message);
      expect(setContent).not.toHaveBeenCalled();
    });

    it("refuses the prompt id and the header id without header actions, and content reusing its id", async () => {
      const { api, setContent } = setUp([]);
      for (const [id, message] of [["composer", /Duplicate overlay control id "composer"/], ["header", /cannot use the id \\?"header/]] as const) {
        await expect(api.setContent({ overlayId, sections: [], prompt: { secondSelect: { ...secondSelect, id } } }))
          .rejects.toThrow(message);
      }
      await expect(api.setContent({ overlayId, sections: [{ kind: "card", id: "effort", title: "Card" }],
        prompt: { secondSelect } } as never)).rejects.toThrow(/Duplicate [a-z ]*control id \\?"effort/);
      expect(setContent).not.toHaveBeenCalled();
      // The same update is accepted once nothing else claims the id.
      await api.setContent({ overlayId, sections: [], prompt: { secondSelect } });
      expect(setContent).toHaveBeenCalledOnce();
    });
  });

  it("refuses a header action that shares the overlay's Send command at registration", () => {
    const host = new PluginHost();
    expect(() => host.registerPlugin(declared([{ id: "x", label: "X", icon: "new", commandId }]))).toThrow(/needs a command of its own/);
    expect(host.listPlugins()).toEqual([]);
  });

  it("refuses header actions whose commands the plugin does not contribute at registration", () => {
    const host = new PluginHost();
    const candidate = declared([{ id: "x", label: "X", icon: "new", commandId: "plugin.chat.missing" }]);
    expect(() => host.registerPlugin(candidate)).toThrow(/does not contribute/);
    expect(host.listPlugins()).toEqual([]);
  });

  it("delivers header action input as overlay button input", async () => {
    const handler = vi.fn();
    const host = new PluginHost({ overlays: { setStatus: vi.fn() } });
    host.registerPlugin(declared(headerActions), { commandHandlers: { [settingsId]: handler } });
    const input: PluginCommandInput = { source: "overlay", overlayId, sectionId: "header", control: "button", controlId: "setup" };
    await host.invokeCommand(settingsId, { input });
    expect(handler.mock.calls[0]![0].input).toEqual(input);
  });
});

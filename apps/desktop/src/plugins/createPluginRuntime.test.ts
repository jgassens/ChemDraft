import type { PluginCommandInput, PluginSelectionSnapshot } from "@chemdraft/plugin-api";
import { toEngineDocument, type MoleculeObject } from "@chemdraft/chem-core";
import * as chemCore from "@chemdraft/chem-core";
import { AssistantCapabilityPermissions } from "@chemdraft/plugin-api";
import { AssistantTransactions } from "../assistant/assistantTransaction";
import { testContext } from "../assistant/tools/testContext";
import type { AssistantHistoryPort } from "../assistant/historyPort";
import * as assistantTools from "../assistant/assistantTools";
import * as depiction2d from "../depiction2d/client";
import * as identityClient from "../depiction2d/identityClient";
import { IdentityVerificationTimeoutError } from "../depiction2d/identityWorkerClient";
import { buildInsertStructures } from "../assistant/writeBuilder";
import { describe, expect, it, vi } from "vitest";

import { createPhase4Document } from "../documentWorkflow";
import { RECOGNITION_FIXTURE_COMMAND_ID, recognitionFixtureDescriptor } from "../testSupport/recognitionFixturePlugin";
import { createPluginRuntime } from "./createPluginRuntime";
import { planRequestPageFit } from "../pageEnlargement";
import { deferred } from "../testSupport/deferred";
import { buildPluginSelectionSnapshot } from "./selectionSnapshot";
import { ToolSessionController } from "./toolSessions/ToolSessionController";
import * as pluginChemistry from "./pluginChemistry";
import { canvasOverlayPrompt } from "./pluginCanvasOverlayControls";
import { ImageSourceRegistry } from "./ImageSourceProvider";
import { proposalReviewItem } from "./PatchReviewTray";
import { recognitionDisagreementWarning } from "./recognitionAgreement";
import type {
  StructureRecognitionAgreement,
  StructureRecognitionEngine,
  StructureRecognitionEngineStatus,
  StructureRecognitionOutcome
} from "./structureRecognitionEngine";

const emptySelection: PluginSelectionSnapshot = { objectIds: [], molecules: [] };

it("cancels external runs from the stopped overlay invocation, including a late native start", async () => {
  const runtime = createPluginRuntime({ getActiveDocument: () => createPhase4Document("External runs") });
  const pluginId = "org.test.overlayRuns";
  const send = "plugin.overlayRuns.send";
  const other = "plugin.overlayRuns.other";
  const handle = (runId: string) => ({ runId, pid: 1, cwd: "test", startedAt: "2026-12-03" });
  const started = deferred<void>();
  const late = deferred<ReturnType<typeof handle>>();
  const run = vi.spyOn(runtime.externalTools, "run")
    .mockResolvedValueOnce(handle("other"))
    .mockResolvedValueOnce(handle("request"))
    .mockImplementationOnce(() => { started.resolve(); return late.promise; });
  const cancel = vi.spyOn(runtime.externalTools, "cancel").mockResolvedValue(undefined);
  const request = { tool: "codex" as const, conversationId: "test-conversation", prompt: "Test", systemPrompt: "" };
  runtime.registerPlugin({
    id: pluginId, name: "Overlay runs", entry: "index.js", apiVersion: "^0.1.29", version: "1",
    permissions: ["ui.canvas", "assistant.run", "native.execute"], contributes: {
      commands: [{ id: send, title: "Send" }, { id: other, title: "Other task" }],
      canvasOverlays: [{ id: "overlay.overlayRuns.chat", commandId: send, title: "Overlay", icon: "data:image/png;base64,YQ==",
        prompt: { kind: "prompt", id: "prompt", label: "Ask", commandId: send } }]
    }
  }, { commandHandlers: {
    [other]: ctx => ctx.tools!.run(request),
    [send]: async ctx => {
      await ctx.tools!.run(request);
      return ctx.tools!.run(request);
    }
  } });
  const stop = new AbortController();
  try {
    await expect(runtime.invokeCommand(other)).resolves.toMatchObject({ runId: "other" });
    const result = runtime.invokeCommand(send, { signal: stop.signal });
    await started.promise;
    const rejected = expect(result).rejects.toThrow("Request stopped.");
    stop.abort(new Error("Request stopped."));
    await rejected;
    expect(cancel.mock.calls.map(([, args]) => args.runId)).toEqual(["request"]);
    late.resolve(handle("late"));
    await vi.waitFor(() => expect(cancel.mock.calls.map(([, args]) => args.runId)).toEqual(["request", "late"]));
    expect(run).toHaveBeenCalledTimes(3);
  } finally {
    runtime.unregisterPlugin(pluginId);
  }
});

it("hands a plugin the storage factory's load state", async () => {
  const runtime = createPluginRuntime({
    getActiveDocument: () => createPhase4Document("Storage"),
    createStorage: () => ({ get: async () => undefined, set: async () => {}, delete: async () => {},
      listKeys: async () => [], loadState: async () => "failed" })
  });
  const pluginId = "org.test.loadState";
  const command = "plugin.loadState.read";
  runtime.registerPlugin({
    id: pluginId, name: "Load state", entry: "index.js", apiVersion: "^0.1.32", version: "1",
    permissions: ["plugin.storage"], contributes: { commands: [{ id: command, title: "Read" }] }
  }, { commandHandlers: { [command]: ctx => ctx.storage!.loadState!() } });
  try {
    await expect(runtime.invokeCommand(command)).resolves.toBe("failed");
  } finally {
    runtime.unregisterPlugin(pluginId);
  }
});

it("links a legacy assistant request to the host cancel signal without ending it when its command returns", async () => {
  const { context } = testContext();
  const transactions = new AssistantTransactions({
    read: context.getDocument, push: () => {}, amend: () => {}, select: () => {},
    onUserEdit: () => () => {}, undo: () => false
  });
  const runtime = createPluginRuntime({
    getActiveDocument: context.getDocument, getAssistantDocument: context.getDocument,
    getActiveDocumentTab: () => ({ id: context.tabId }), assistantTransactions: () => transactions
  });
  const pluginId = "org.test.legacyCancel";
  const command = "plugin.legacyCancel.begin";
  runtime.registerPlugin({
    id: pluginId, name: "Legacy", entry: "index.js", apiVersion: "^0.1.21", version: "1",
    permissions: [...AssistantCapabilityPermissions], contributes: { commands: [{ id: command, title: "Begin" }] }
  }, { commandHandlers: { [command]: ctx => ctx.assistant!.beginRequest({ prompt: "Draw" }) } });
  const assistant = runtime.host.createCommandContext(pluginId).assistant!;
  const owner = new AbortController();
  try {
    const first = await runtime.invokeCommand(command, { signal: owner.signal }) as { requestId: string };
    await expect(assistant.beginRequest({ prompt: "Again" })).rejects.toThrow("already has an assistant request");
    owner.abort();
    await expect(assistant.endRequest(first)).rejects.toThrow("The assistant request has ended");

    const independent = await runtime.invokeCommand(command) as { requestId: string };
    await expect(assistant.beginRequest({ prompt: "Again" })).rejects.toThrow("already has an assistant request");
    await expect(assistant.endRequest(independent)).resolves.toMatchObject({ touchedIds: [] });
  } finally {
    runtime.unregisterPlugin(pluginId);
    transactions.dispose();
  }
});

it("expires page consent once per request and ignores a late affirmative answer", async () => {
  vi.useFakeTimers();
  const document = createPhase4Document("Page consent");
  const late = deferred<"enlarge">();
  const confirm = vi.fn(() => late.promise);
  const runtime = createPluginRuntime({
    getActiveDocument: () => document,
    captureRequestDocument: () => ({ key: "document", read: () => document }),
    requestPageSpace: { confirm, plan: planRequestPageFit }
  });
  const ready = deferred<void>();
  const pluginId = "org.test.pageTimeout", commandId = "plugin.pageTimeout.run";
  runtime.registerPlugin({ id: pluginId, name: "Page Timeout", version: "1.0.0", apiVersion: "^0.1.26",
    entry: "test.js", permissions: ["document.read", "selection.read", "document.write"],
    contributes: { commands: [{ id: commandId, title: "Ask about space" }] }
  }, { commandHandlers: { [commandId]: async ctx => {
    const requests = ctx.requests!;
    const begin = await requests.begin({ label: "Page fit" });
    if (!begin.ok) throw new Error(begin.error.message);
    const { requestId } = begin.value;
    const context = await requests.getContext({ requestId });
    if (!context.ok) throw new Error(context.error.message);
    const { pageId, revision } = context.value.pages[0]!;
    const input = { requestId, pageId, revision, requiredBounds: { x: -10, y: 0, width: 30, height: 20 } };
    const answer = requests.requestPageSpace!(input);
    ready.resolve();
    expect(await answer).toEqual({ ok: true, value: { outcome: "unanswered" } });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), "document");
    late.resolve("enlarge");
    expect(await requests.requestPageSpace!(input)).toEqual({ ok: true, value: { outcome: "unanswered" } });
  } } });
  try {
    const run = runtime.invokeCommand(commandId);
    await Promise.race([ready.promise, run]);
    await vi.advanceTimersByTimeAsync(300_000);
    await run;
    expect(confirm).toHaveBeenCalledOnce();
  } finally {
    runtime.unregisterPlugin(pluginId);
    vi.useRealTimers();
  }
});

describe("structureFromSmiles command lifetime", () => {
  it.each([false, true])("aborts outstanding structureFromSmiles when the plugin command ends (throws=%s)", async (throws) => {
    let signal: AbortSignal | undefined;
    let pending: Promise<unknown> | undefined;
    const build = vi.spyOn(pluginChemistry, "structureFromSmilesForPlugin").mockImplementationOnce(async (_request, _document, received) => {
      signal = received;
      await new Promise<void>(resolve => received?.addEventListener("abort", () => resolve(), { once: true }));
      return { available: true, built: false, reason: "cancelled" };
    });
    const runtime = createPluginRuntime({ getActiveDocument: () => createPhase4Document("Layout lifetime") });
    const id = "plugin.layout.build";
    runtime.registerPlugin({ id: "org.test.layout", name: "Layout", version: "0", apiVersion: "^0.1.14", entry: "worker.js",
      permissions: ["chemistry.compute", "document.read"], contributes: { commands: [{ id, title: "Build" }] }
    }, { commandHandlers: { [id]: async ctx => {
      pending = ctx.chemistry!.structureFromSmiles!({ smiles: "CCO" });
      expect(signal?.aborted).toBe(false);
      if (throws) throw new Error("command failure");
    } } });
    try {
      if (throws) await expect(runtime.invokeCommand(id)).rejects.toThrow("command failure");
      else await runtime.invokeCommand(id);
      expect(build).toHaveBeenCalledOnce();
      expect(signal?.aborted).toBe(true);
      await pending;
    } finally { build.mockRestore(); runtime.unregisterPlugin("org.test.layout"); }
  });
});

describe("createPluginRuntime 3D chemistry", () => {
  it("wires all three providers without document.read or native.execute", async () => {
    const embed3d = vi.fn(async () => { throw new Error("test embed provider"); });
    const minimize3d = vi.fn(async () => { throw new Error("test minimize provider"); });
    const flatten3d = vi.fn(async () => { throw new Error("test flatten provider"); });
    const runtime = createPluginRuntime({ getActiveDocument: () => undefined, chemistry3d: { embed3d, minimize3d, flatten3d } });
    const id = "org.test.threeD";
    const command = "plugin.threeD.run";
    runtime.registerPlugin({ id, name: "3D", version: "0", apiVersion: "^0.1.16", entry: "test", permissions: ["chemistry.compute"],
      contributes: { commands: [{ id: command, title: "3D" }] } }, { commandHandlers: { [command]: async ctx => {
        expect(ctx.chemistry?.minimize3d).toBeTypeOf("function");
        expect(ctx.chemistry?.flatten3d).toBeTypeOf("function");
        await ctx.chemistry!.embed3d!({ components: [{ smiles: "CC" }] });
      } } });
    await expect(runtime.invokeCommand(command)).rejects.toThrow("test embed provider");
    expect(embed3d).toHaveBeenCalledWith({ components: [{ smiles: "CC" }] }, expect.any(AbortSignal));
    runtime.unregisterPlugin(id);
  });
});

describe("createPluginRuntime canvas overlays", () => {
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

  it.each([false, true])("replaces prompt disabled state on every content call (declared %s)", async disabled => {
    const runtime = createPluginRuntime({ getActiveDocument: () => undefined });
    runtime.registerPlugin({ ...manifest, contributes: { ...manifest.contributes,
      canvasOverlays: [{ ...manifest.contributes.canvasOverlays[0], prompt: { kind: "prompt", id: "composer", commandId, disabled } }]
    } });
    const overlay = runtime.listCanvasOverlays()[0]!.overlay;
    const live = () => canvasOverlayPrompt(overlay, runtime.getCanvasOverlayContents().get(overlayId) ?? []);
    const api = runtime.host.createCommandContext(manifest.id).overlays!;
    expect(live().disabled).toBe(disabled);
    for (const prompt of [{ disabled: true }, undefined, { disabled: true }, {}, { disabled: true }, { disabled: false }]) {
      await api.setContent({ overlayId, sections: [], ...(prompt ? { prompt } : {}) });
      expect(live().disabled ?? false).toBe(prompt?.disabled ?? false);
    }
    expect(overlay.prompt.disabled).toBe(disabled);
    runtime.unregisterPlugin(manifest.id);
    expect(runtime.getCanvasOverlayContents().size).toBe(0);
  });

  it("keeps pending restores separate per overlay, ignores stale consumption, and clears them on plugin replacement", async () => {
    const runtime = createPluginRuntime({ getActiveDocument: () => undefined });
    const otherId = "overlay.other.main";
    const other = { ...manifest, id: "org.test.other", contributes: {
      commands: [{ id: "plugin.other.submit", title: "Send" }],
      canvasOverlays: [{ ...manifest.contributes.canvasOverlays[0], id: otherId,
        commandId: "plugin.other.submit", prompt: { kind: "prompt", id: "composer", commandId: "plugin.other.submit" } }]
    } };
    runtime.registerPlugin(manifest);
    runtime.registerPlugin(other);
    const api = runtime.host.createCommandContext(manifest.id).overlays!;
    await api.setContent({ overlayId, sections: [], prompt: { restoreDraft: "First" } });
    const stale = runtime.getCanvasOverlayDraftRestore(overlayId)!;
    await api.setContent({ overlayId, sections: [], prompt: { restoreDraft: "Latest" } });
    await runtime.host.createCommandContext(other.id).overlays!.setContent({
      overlayId: otherId, sections: [], prompt: { restoreDraft: "Other" }
    });
    expect(runtime.clearCanvasOverlayDraftRestore(overlayId, stale)).toBe(false);
    expect(runtime.getCanvasOverlayDraftRestore(overlayId)?.text).toBe("Latest");
    runtime.replacePlugin(manifest.id, manifest);
    expect(runtime.getCanvasOverlayDraftRestore(overlayId)).toBeUndefined();
    expect(runtime.getCanvasOverlayDraftRestore(otherId)?.text).toBe("Other");
    runtime.clearCanvasOverlayDraftRestore(otherId);
    expect(runtime.getCanvasOverlayDraftRestore(otherId)).toBeUndefined();
    runtime.unregisterPlugin(manifest.id);
    runtime.unregisterPlugin(other.id);
  });

  it("keeps content/open notifications separate from toolset sync and clears them on replacement", async () => {
    const runtime = createPluginRuntime({ getActiveDocument: () => undefined });
    runtime.registerPlugin(manifest, { commandHandlers: { [commandId]: ctx => ctx.overlays!.open({ overlayId, focus: true }) } });
    const sync = vi.fn(); const changed = vi.fn(); const opened = vi.fn();
    runtime.onDidChange(sync);
    const offContent = runtime.subscribeCanvasOverlayContent(changed);
    const offOpen = runtime.subscribeCanvasOverlayOpen(opened);
    const api = runtime.host.createCommandContext(manifest.id).overlays!;
    await api.setContent({ overlayId, sections: [{ kind: "actions", id: "setup", buttons: [
      { id: "go", label: "Go", commandId, payload: { nested: ["original"] } }
    ] }] });
    const snapshot = runtime.getCanvasOverlayContents();
    const action = snapshot.get(overlayId)![0]!;
    expect(Object.isFrozen(action)).toBe(true);
    if (action.kind !== "actions") throw new Error("Expected actions");
    expect(Object.isFrozen(action.buttons[0]!.payload)).toBe(true);
    (snapshot as Map<string, unknown>).clear();
    expect(runtime.getCanvasOverlayContents().size).toBe(1);
    await runtime.invokeCommand(commandId);
    const first = runtime.getCanvasOverlayOpenRequests().get(overlayId);
    await runtime.invokeCommand(commandId);
    expect(runtime.getCanvasOverlayOpenRequests().get(overlayId)).not.toBe(first);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(sync).not.toHaveBeenCalled();
    await api.setContent({ overlayId, sections: [] });
    expect(runtime.getCanvasOverlayContents().size).toBe(0);
    await api.setContent({ overlayId, sections: [{ kind: "text", body: "Setup" }] });
    runtime.replacePlugin(manifest.id, manifest);
    expect(runtime.getCanvasOverlayContents().size).toBe(0);
    expect(runtime.getCanvasOverlayOpenRequests().size).toBe(0);
    offContent(); offOpen();
    changed.mockClear(); opened.mockClear();
    await runtime.host.createCommandContext(manifest.id).overlays!.setContent({ overlayId, sections: [] });
    expect(changed).not.toHaveBeenCalled();
    runtime.unregisterPlugin(manifest.id);
  });

  it("publishes status changes only to overlay status subscribers without leaking snapshots", async () => {
    const runtime = createPluginRuntime({ getActiveDocument: () => undefined, getSelection: () => emptySelection });
    const contributionChanges: { ids: string[]; statuses: [string, string][] }[] = [];
    const statusChanges: [string, string][][] = [];
    const unsubscribe = runtime.onDidChange(() => contributionChanges.push({
      ids: runtime.listCanvasOverlays().map(entry => entry.overlay.id),
      statuses: [...runtime.getCanvasOverlayStatuses()]
    }));
    const unsubscribeStatus = runtime.subscribeCanvasOverlayStatus(() => statusChanges.push([...runtime.getCanvasOverlayStatuses()]));
    expect(runtime.listCanvasOverlays()).toEqual([]);
    expect(runtime.getCanvasOverlayStatuses().size).toBe(0);
    runtime.registerPlugin(manifest, { commandHandlers: {
      [commandId]: async ctx => {
        await ctx.overlays!.setStatus({ overlayId, text: ctx.input?.text ?? "" });
        return ctx.input;
      }
    } });
    const input: PluginCommandInput = { source: "overlay", overlayId, sectionId: "composer", control: "prompt", text: "Working" };
    expect(await runtime.invokeCommand(commandId, { input })).toEqual(input);
    const snapshot = runtime.getCanvasOverlayStatuses();
    expect(snapshot.get(overlayId)).toBe("Working");
    await runtime.invokeCommand(commandId, { input }); // unchanged status does not notify
    expect(contributionChanges).toHaveLength(1);
    expect(statusChanges).toEqual([[[overlayId, "Working"]]]);
    await runtime.invokeCommand(commandId);
    expect(runtime.getCanvasOverlayStatuses().size).toBe(0);
    expect(snapshot.get(overlayId)).toBe("Working");
    await runtime.invokeCommand(commandId, { input });
    runtime.unregisterPlugin(manifest.id);
    expect(runtime.listCanvasOverlays()).toEqual([]);
    expect(runtime.getCanvasOverlayStatuses().size).toBe(0);
    expect(contributionChanges).toEqual([
      { ids: [overlayId], statuses: [] },
      { ids: [], statuses: [] }
    ]);
    expect(statusChanges).toEqual([
      [[overlayId, "Working"]],
      [],
      [[overlayId, "Working"]],
      []
    ]);
    unsubscribe();
    unsubscribeStatus();
    runtime.registerPlugin(manifest);
    expect(contributionChanges).toHaveLength(2);
    runtime.unregisterPlugin(manifest.id);
  });

  it("publishes immutable transcripts without triggering contribution/toolset or status synchronization", async () => {
    const runtime = createPluginRuntime({ getActiveDocument: () => undefined, getSelection: () => emptySelection });
    runtime.registerPlugin(manifest);
    const contributions = vi.fn(); const statuses = vi.fn(); const transcripts = vi.fn();
    runtime.onDidChange(contributions);
    runtime.subscribeCanvasOverlayStatus(statuses);
    const unsubscribe = runtime.subscribeCanvasOverlayTranscript(transcripts);
    const api = runtime.host.createCommandContext(manifest.id).overlays!;
    await api.setTranscript({ overlayId, entries: [{ role: "assistant", text: "First" }] });
    const snapshot = runtime.getCanvasOverlayTranscripts().get(overlayId)!;
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot[0])).toBe(true);
    expect(runtime.getCanvasOverlayTranscripts().get(overlayId)).toBe(snapshot);
    await api.setTranscript({ overlayId, entries: [{ role: "error", text: "Second" }] });
    expect(snapshot[0]!.text).toBe("First");
    await api.setTranscript({ overlayId, entries: [] });
    expect(runtime.getCanvasOverlayTranscripts().size).toBe(0);
    expect(contributions).not.toHaveBeenCalled();
    expect(statuses).not.toHaveBeenCalled();
    expect(transcripts).toHaveBeenCalledTimes(3);
    await api.setTranscript({ overlayId, entries: [{ role: "notice", text: "Last" }] });
    runtime.unregisterPlugin(manifest.id);
    expect(runtime.getCanvasOverlayTranscripts().size).toBe(0);
    expect(transcripts).toHaveBeenCalledTimes(5);
    unsubscribe(); runtime.registerPlugin(manifest);
    await runtime.host.createCommandContext(manifest.id).overlays!.setTranscript({ overlayId, entries: [{ role: "user", text: "New" }] });
    expect(transcripts).toHaveBeenCalledTimes(5);
    runtime.unregisterPlugin(manifest.id);
  });

  it("rolls back a duplicate overlay registration and clears status on replacement", async () => {
    const runtime = createPluginRuntime({ getActiveDocument: () => undefined, getSelection: () => emptySelection });
    runtime.registerPlugin(manifest);
    await runtime.host.createCommandContext(manifest.id).overlays!.setStatus({ overlayId, text: "Old" });
    expect(() => runtime.registerPlugin({ ...manifest, id: "other", contributes: {
      commands: [{ id: "plugin.other.submit", title: "Other" }],
      canvasOverlays: [{ ...manifest.contributes.canvasOverlays[0], commandId: "plugin.other.submit",
        prompt: { kind: "prompt", id: "composer", commandId: "plugin.other.submit" } }]
    } })).toThrow(/already contributed/);
    expect(runtime.host.commands.has("plugin.other.submit")).toBe(false);
    expect(runtime.listCanvasOverlays()).toHaveLength(1);
    runtime.replacePlugin(manifest.id, { ...manifest, contributes: { ...manifest.contributes, canvasOverlays: [] } });
    expect(runtime.listCanvasOverlays()).toEqual([]);
    expect(runtime.getCanvasOverlayStatuses().size).toBe(0);
    runtime.unregisterPlugin(manifest.id);
  });
});


describe("createPluginRuntime panel input", () => {
  it("omits the host options argument when input is undefined", async () => {
    const runtime = createPluginRuntime({ getActiveDocument: () => undefined, getSelection: () => emptySelection });
    const commandId = "plugin.chat.submit";
    runtime.registerPlugin({
      id: "org.test.chat", name: "Chat", version: "0", apiVersion: "^0.1.10", entry: "worker.js", permissions: ["ui.panel", "selection.read"],
      contributes: { commands: [{ id: commandId, title: "Send" }], panels: [{ id: "panel.chat.main", title: "Chat" }] }
    }, { commandHandlers: { [commandId]: async ctx => ctx.input } });
    const invoke = vi.spyOn(runtime.host, "invokeCommand");
    const input: PluginCommandInput = { source: "panel", panelId: "panel.chat.main", sectionId: "composer", control: "prompt", text: "Draw water" };

    await runtime.invokeCommand(commandId);
    expect(invoke).toHaveBeenLastCalledWith(commandId);
    await runtime.invokeCommand(commandId, { input });
    expect(invoke).toHaveBeenLastCalledWith(commandId, { input });
    runtime.unregisterPlugin("org.test.chat");
  });

  it("forwards input alongside selection warnings through the desktop host override", async () => {
    const runtime = createPluginRuntime({ getActiveDocument: () => undefined, getSelection: () => emptySelection });
    const commandId = "plugin.chat.submit";
    const input: PluginCommandInput = { source: "panel", panelId: "panel.chat.main", sectionId: "composer", control: "prompt", text: "Draw water" };
    runtime.registerPlugin({
      id: "org.test.chat", name: "Chat", version: "0", apiVersion: "^0.1.10", entry: "worker.js", permissions: ["ui.panel", "selection.read"],
      contributes: { commands: [{ id: commandId, title: "Send" }], panels: [{ id: "panel.chat.main", title: "Chat" }] }
    }, { commandHandlers: { [commandId]: async ctx => {
      await ctx.selection!.getSelection();
      return ctx.input;
    } } });
    const warnings: string[] = [];
    expect(await runtime.invokeCommand(commandId, { input, selectionWarnings: warnings })).toEqual(input);
    expect(warnings).toEqual([]);
    expect(await runtime.invokeCommand(commandId)).toBeUndefined();
    await expect(runtime.invokeCommand(commandId, { input: { ...input, panelId: "panel.other.main" } }))
      .rejects.toThrow(/does not declare panel/);
    runtime.unregisterPlugin("org.test.chat");
  });
});

describe("createPluginRuntime assistant integration", () => {
  it.each([
    { count: 2, overLimit: false },
    { count: 128, overLimit: true }
  ])("budgets request-tool selection serialization for $count graph-backed molecules", async ({ count, overLimit }) => {
    const document = chemCore.createEmptyDocument();
    const objects = Array.from({ length: count }, (_, index): MoleculeObject => ({
      id: `mol_${index}`, type: "molecule", structureFormat: "smiles", structure: "",
      x: 0, y: 0, width: 800, height: 10, rotation: 0, style: {},
      superatoms: [], rGroups: [],
      atoms: Array.from({ length: 400 }, (_, i) => ({
        id: `a${i}`, element: "C", x: i * 2, y: (i % 2) * 10 + index, formalCharge: 0
      })),
      bonds: Array.from({ length: 399 }, (_, i) => ({
        id: `b${i}`, fromAtomId: `a${i}`, toAtomId: `a${i + 1}`, order: "single"
      }))
    }));
    document.pages[0]!.objects = objects;
    document.selection.objectIds = objects.map(object => object.id).reverse();
    const runtime = createPluginRuntime({
      getActiveDocument: () => document,
      getSelection: warnings => buildPluginSelectionSnapshot(document, warnings),
      captureRequestDocument: () => ({ key: document.id, read: () => document }),
      assistantMcpEngine: { open: vi.fn(), close: vi.fn(), respond: vi.fn(), status: vi.fn() }
    });
    const id = "org.test.selection-budget";
    const command = "plugin.selection-budget.read";
    const serialize = vi.spyOn(chemCore, "moleculeToMolfileV2000");
    const open = vi.spyOn(ToolSessionController.prototype, "open").mockImplementationOnce(async (binding, { requestId }) => {
      const result = await binding.invoke({ requestId, sessionId: "session", name: "read", input: {} },
        new AbortController().signal, false, {});
      expect(result).toEqual({ ok: true, value: null });
      return { sessionId: "session", tools: [] };
    });
    try {
      let ordinary: PluginSelectionSnapshot;
      runtime.registerPlugin({
        id, name: "Selection budget", version: "1", apiVersion: "^0.1.26", entry: "worker.js",
        permissions: ["document.read", "selection.read"], contributes: { commands: [{ id: command, title: "Read selection" }] }
      }, {
        commandHandlers: { [command]: async ctx => {
          ordinary = await ctx.selection!.getSelection();
          expect(ordinary.molecules.map(molecule => molecule.objectId)).toEqual(document.selection.objectIds);
          expect(ordinary.molecules.every(molecule => molecule.structureFormat === "molfile-v2000")).toBe(true);
          expect(serialize).toHaveBeenCalledTimes(count);
          serialize.mockClear();
          const request = await ctx.requests!.begin({ label: "Read selection" });
          if (!request.ok) throw new Error(request.error.message);
          return ctx.toolSessions!.open({ requestId: request.value.requestId, definitions: [] });
        } },
        onToolCall: async ctx => {
          const selection = ctx.selection!.getSelection();
          if (!overLimit) {
            await expect(selection).resolves.toEqual(ordinary);
            expect(serialize).toHaveBeenCalledTimes(count);
          } else {
            const cap = 4 * 1024 * 1024;
            await expect(selection).rejects.toMatchObject({ code: "limit", message: expect.stringContaining("documents.readRequest") });
            const serialized = serialize.mock.calls.length;
            expect(serialized).toBeGreaterThan(1);
            expect(serialized).toBeLessThan(count);
            const bytesThrough = (length: number) => Buffer.byteLength(JSON.stringify({
              ...ordinary, molecules: ordinary.molecules.slice(0, length)
            }));
            expect(bytesThrough(serialized - 1)).toBeLessThanOrEqual(cap);
            expect(bytesThrough(serialized)).toBeGreaterThan(cap);
          }
          return { ok: true, value: null };
        }
      });
      await expect(runtime.invokeCommand(command)).resolves.toMatchObject({ ok: true });
    } finally {
      runtime.unregisterPlugin(id);
      open.mockRestore();
      serialize.mockRestore();
    }
  });

  it("excludes public and legacy requests in the same tab before either has written", async () => {
    const { context } = testContext();
    const transactions = new AssistantTransactions({
      read: context.getDocument, push: () => {}, amend: () => {}, select: () => {},
      onUserEdit: () => () => {}, undo: () => false
    });
    const runtime = createPluginRuntime({
      getActiveDocument: context.getDocument, getActiveDocumentTab: () => ({ id: context.tabId }),
      getActiveDocumentKey: () => context.tabId,
      captureRequestDocument: () => ({ key: "instance", read: context.getDocument }),
      getAssistantDocument: context.getDocument, assistantTransactions: () => transactions
    });
    const legacyId = "org.test.compat";
    runtime.registerPlugin({ id: legacyId, name: "Compatibility", entry: "worker.js", version: "1", apiVersion: "^0.1.21",
      permissions: [...AssistantCapabilityPermissions], contributes: {} });
    const legacy = runtime.host.createCommandContext(legacyId).assistant!;
    const command = "plugin.requests.begin";
    const publicId = "org.test.requests";
    runtime.registerPlugin({ id: publicId, name: "Request", entry: "worker.js", version: "1", apiVersion: "^0.1.26",
      permissions: ["document.read", "selection.read"], contributes: { commands: [{ id: command, title: "Begin" }] }
    }, { commandHandlers: { [command]: async ctx => {
      const request = await ctx.requests!.begin({ label: "Read" });
      if (!request.ok) return request.error.code;
      await expect(legacy.beginRequest({ prompt: "Draw" })).rejects.toThrow("already running");
      return (await ctx.requests!.end(request.value)).ok;
    } } });
    try {
      await expect(runtime.invokeCommand(command)).resolves.toBe(true);
      const legacyRequest = await legacy.beginRequest({ prompt: "Draw" });
      await expect(runtime.invokeCommand(command)).resolves.toBe("busy");
      await legacy.endRequest(legacyRequest);
      await expect(runtime.invokeCommand(command)).resolves.toBe(true);
    } finally { runtime.unregisterPlugin(publicId); runtime.unregisterPlugin(legacyId); transactions.dispose(); }
  });

  it("builds structures through the retained chemistry context after the creating command ends", async () => {
    const inspector = vi.spyOn(identityClient, "inspectStructureOffThread");
    const { context } = testContext();
    const transactions = new AssistantTransactions({
      read: context.getDocument, push: () => {}, amend: () => {}, select: () => {},
      onUserEdit: () => () => {}, undo: () => false
    });
    const runtime = createPluginRuntime({
      getActiveDocument: context.getDocument, getActiveDocumentTab: () => ({ id: context.tabId }),
      getAssistantDocument: context.getDocument, assistantTransactions: () => transactions
    });
    const id = "plugin.layout.begin";
    runtime.registerPlugin({ id: context.plugin.id, name: "Assistant", version: "0", apiVersion: "^0.1.14", entry: "worker.js",
      permissions: [...AssistantCapabilityPermissions], contributes: { commands: [{ id, title: "Begin" }] }
    }, { commandHandlers: { [id]: ctx => ctx.assistant!.beginRequest({ prompt: "Build ethanol" }) } });
    // Exercise the default chemistry service retained by the controller, without unrelated tool
    // validation or insertion. The depiction boundary still observes the actual runtime signal.
    const call = vi.spyOn(assistantTools, "callAssistantTool").mockImplementationOnce(async retained => {
      expect(retained.chemistry.inspectStructure).toBe(identityClient.inspectStructureOffThread);
      expect(await retained.chemistry.inspectStructure("smiles", "[13CH3]O"))
        .toMatchObject({ valid: true, identitySmiles: "[13CH3]O" });
      const before = structuredClone(retained.getDocument());
      inspector.mockRejectedValueOnce(new IdentityVerificationTimeoutError(4_000));
      await expect(buildInsertStructures(retained, { items: [{ kind: "molecule", smiles: "CCO" }] }))
        .rejects.toThrow("within 4 s; nothing was inserted");
      expect(retained.getDocument()).toEqual(before);
      const result = await retained.chemistry.structureFromSmiles({ smiles: "CCO" });
      return { content: [], structuredContent: { ...result } };
    });
    const depict = vi.spyOn(depiction2d, "depictSmilesOffThread").mockImplementationOnce(async (_smiles, options) => {
      if (options?.signal?.aborted) throw new Error("2D depiction cancelled.");
      return { stereoCount: 0, depiction: {
        atoms: [{ element: "C", x: 0, y: 0, charge: 0 }, { element: "C", x: 1, y: 0, charge: 0 },
          { element: "O", x: 2, y: 0, charge: 0 }],
        bonds: [{ from: 0, to: 1, order: "single", wedge: null }, { from: 1, to: 2, order: "single", wedge: null }]
      } };
    });
    try {
      const { requestId } = await runtime.invokeCommand(id) as { requestId: string };
      const api = runtime.host.createCommandContext(context.plugin.id).assistant!;
      const result = await api.callTool({ name: "insert_structures", input: {} });
      expect(result.structuredContent).toMatchObject({ available: true, built: true, object: { type: "molecule" } });
      expect(call).toHaveBeenCalledOnce();
      expect(depict).toHaveBeenCalledOnce();
      expect(inspector).toHaveBeenCalledWith("smiles", "[13CH3]O");
      expect(inspector.mock.calls.some(([format, , reference]) =>
        format === "molfile" && reference === "CCO")).toBe(true);
      await api.endRequest({ requestId });
    } finally {
      call.mockRestore(); depict.mockRestore(); inspector.mockRestore();
      runtime.unregisterPlugin(context.plugin.id); transactions.dispose();
    }
  });

  it("lazily wires an injectable MCP engine and request transaction through the host", async () => {
    const fixture = testContext();
    const { context, replace } = fixture;
    replace(toEngineDocument(context.getDocument()!));
    const push = vi.fn((_tab: string, _before: NonNullable<ReturnType<typeof context.getDocument>>, after: NonNullable<ReturnType<typeof context.getDocument>>) => { replace(after); });
    const port: AssistantHistoryPort = {
      read: () => context.getDocument(), push,
      amend: (_tab, after) => replace(after), select: () => {}, onUserEdit: () => () => {}, undo: () => false
    };
    const transactions = new AssistantTransactions(port);
    const engine = {
      open: vi.fn(async () => ({ sessionId: "mcp", serverName: "chemdraft" as const })),
      close: vi.fn(async () => {}), respond: vi.fn(async () => {}),
      status: vi.fn(async () => ({ listening: false, sessionCount: 0 }))
    };
    const ordinaryWrite = vi.fn();
    const getSelection = vi.fn(() => { throw new Error("Send must not build molfiles"); });
    const viewport = vi.fn((_tabId: string) => ({ x: 50, y: 600, width: 400, height: 200 }));
    let activeTabId = context.tabId;
    const runtime = createPluginRuntime({ getActiveDocument: context.getDocument,
      getActiveDocumentTab: () => ({ id: activeTabId }), getSelection,
      assistantMcpEngine: engine, getAssistantDocument: port.read,
      getAssistantViewportRect: viewport, runAssistantWrite: async apply => apply(),
      assistantTransactions: () => transactions, applyDocumentPatch: ordinaryWrite });
    expect(engine.open).not.toHaveBeenCalled();
    expect(engine.status).not.toHaveBeenCalled();
    runtime.registerPlugin({ id: context.plugin.id, name: "Assistant", version: "0", apiVersion: "^0.1.9", entry: "worker.js",
      permissions: [...AssistantCapabilityPermissions], contributes: { commands: [{ id: "plugin.assistant.submit", title: "Submit" }] }
    }, { commandHandlers: { "plugin.assistant.submit": async ctx => {
      const api = ctx.assistant!;
      const { requestId } = await api.beginRequest({ prompt: "caption" });
      activeTabId = "other-tab";
      await api.createToolSession({ requestId });
      const result = await api.callTool({ name: "insert_text", input: { text: "Assistant caption" } });
      expect(result.isError).not.toBe(true);
      return api.endRequest({ requestId });
    } } });
    await expect(runtime.invokeCommand("plugin.assistant.submit")).resolves.toMatchObject({ touchedIds: [expect.any(String)], split: false });
    expect(engine.open).toHaveBeenCalledOnce();
    expect(engine.close).toHaveBeenCalledWith("mcp");
    expect(push).toHaveBeenCalledOnce();
    expect(ordinaryWrite).not.toHaveBeenCalled();
    expect(getSelection).not.toHaveBeenCalled();
    expect(viewport).toHaveBeenCalledWith(context.tabId);
    expect(context.getDocument()!.pages[0]!.objects).toHaveLength(3);
    const caption = context.getDocument()!.pages[0]!.objects[2]!;
    expect(caption.x + caption.width / 2).toBeCloseTo(250);
    expect(caption.y + caption.height / 2).toBeCloseTo(700);
    runtime.unregisterPlugin(context.plugin.id);
    transactions.dispose();
  });
});

const molfile = [
  "Recognized carbon monoxide",
  "  MolScribe",
  "",
  "  2  1  0  0  0  0            999 V2000",
  "   -0.7500    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    0.7500    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "  1  2  2  0  0  0  0",
  "M  END"
].join("\n");

const SPLIT: StructureRecognitionAgreement = {
  runs: 15,
  agreeing: 3,
  invalidRuns: 12,
  scalesPx: [760, 800, 840, 880, 900, 920, 960, 1000, 1040, 1080, 1100, 1120, 1160, 1200, 1240]
};

function installedEngine(outcome: StructureRecognitionOutcome): StructureRecognitionEngine {
  const status: StructureRecognitionEngineStatus = { state: "installed", requiredDiskBytes: 0, freeDiskBytes: 0 };
  return {
    status: vi.fn(async () => status),
    install: vi.fn(async () => status),
    cancelInstall: vi.fn(async () => undefined),
    uninstall: vi.fn(async () => status),
    recognizeImage: vi.fn(async () => outcome)
  };
}

describe("createPluginRuntime recognition review", () => {
  it("carries the host's agreement-capped tier from the engine to the review, whatever the plugin claims", async () => {
    const document = createPhase4Document();
    const runtime = createPluginRuntime({
      getActiveDocument: () => document,
      getSelection: () => emptySelection,
      now: () => "2026-09-27T00:00:00.000Z",
      structureRecognitionEngine: installedEngine({
        status: "recognized",
        smiles: "C=O",
        molfile,
        confidence: 0.97,
        atoms: [
          { index: 0, symbol: "C", x: -0.75, y: 0, confidence: 0.9 },
          { index: 1, symbol: "O", x: 0.75, y: 0, confidence: 0.92 }
        ],
        bonds: [{ begin: 0, end: 1, bondType: "double", confidence: 0.89 }],
        agreement: SPLIT,
        elapsedMs: 80,
        engine: { name: "MolScribe", molscribeCommit: "abc123", modelSha256: "a".repeat(64) }
      }),
      recognitionStructureValidator: async () => ({ valid: true, errors: [], warnings: [] }),
      imageSourceRegistry: new ImageSourceRegistry([
        {
          id: "file",
          label: "File",
          isAvailable: async () => true,
          acquire: async () => ({
            mediaType: "image/png",
            bytes: new Uint8Array([1, 2, 3]),
            width: 320,
            height: 200,
            source: "file",
            fileName: "split.png"
          })
        }
      ])
    });
    // The fixture recognizer claims "high" and passes on only the warnings it was handed.
    const fixture = recognitionFixtureDescriptor();
    runtime.registerPlugin(fixture.manifest, fixture.options);

    const invocation = runtime.host.invokeCommand(RECOGNITION_FIXTURE_COMMAND_ID);
    await vi.waitFor(() => expect(runtime.images.getOpenRequest()).toBeDefined());
    await runtime.images.acquire(runtime.images.getOpenRequest()!.id, "file");
    const outcome = await invocation;
    // The plugin never sees the host's review facts.
    expect(JSON.stringify(outcome)).not.toContain("hostReview");

    const [queued] = runtime.host.listProposedPatches("pending");
    const item = (await proposalReviewItem(runtime.host, queued!));
    expect(item.recognition).toMatchObject({
      confidenceTier: "low",
      sourceImageRef: "data:image/png;base64,AQID",
      proposedSmiles: "C=O",
      proposedMolfile: molfile
    });
    expect(item.warnings[0]).toEqual(recognitionDisagreementWarning(SPLIT));
  });
});

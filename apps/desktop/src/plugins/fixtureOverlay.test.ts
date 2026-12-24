import { describe, expect, it } from "vitest";
import type { PluginCommandInput } from "@chemdraft/plugin-api";

import { createPluginRuntime } from "./createPluginRuntime";
import { createFixtureOverlayHandlers, FIXTURE_OVERLAY_COMMAND_IDS as ids, FIXTURE_OVERLAY_ID as overlayId } from "./fixtureOverlay";
import { createFixturePluginOptions, fixturePluginManifest, fixturePluginManifestWithOverlay } from "./fixturePlugin";
import { pluginCanvasOverlayOpenCommand } from "./pluginCanvasOverlayControls";

function setUp() {
  const runtime = createPluginRuntime({ getActiveDocument: () => undefined });
  const options = createFixturePluginOptions(undefined, true);
  runtime.registerPlugin(fixturePluginManifestWithOverlay,
    { ...options, commandHandlers: { ...options.commandHandlers, ...createFixtureOverlayHandlers(0) } });
  const input = (value: Partial<PluginCommandInput>) => ({ input: { source: "overlay", overlayId, ...value } as PluginCommandInput });
  return {
    runtime,
    run: (commandId: string, value?: Partial<PluginCommandInput>) => runtime.host.invokeCommand(commandId, value ? input(value) : undefined),
    content: () => runtime.getCanvasOverlayContents().get(overlayId) ?? [],
    roles: () => (runtime.getCanvasOverlayTranscripts().get(overlayId) ?? []).map(entry => entry.role)
  };
}

describe("DEV overlay demo", () => {
  it("is left out of automated document windows and has an unambiguous menu opener", () => {
    expect(fixturePluginManifest.contributes).not.toHaveProperty("canvasOverlays");
    const { runtime } = setUp();
    const manifest = runtime.host.getPlugin(fixturePluginManifestWithOverlay.id)!.manifest;
    expect(pluginCanvasOverlayOpenCommand(manifest, overlayId)).toBe(ids.open);
    expect(manifest.contributes.canvasOverlays![0]!.headerActions!.map(action => action.icon)).toEqual(["new", "settings"]);
  });

  it("shows suggestions, setup cards with toggles, and the live select", async () => {
    const { run, content } = setUp();
    await run(ids.open);
    expect(content()[0]).toMatchObject({ kind: "actions", layout: "list", title: "What should I draw?" });
    expect(content().at(-1)).toMatchObject({ kind: "prompt", hint: "Demo: nothing is sent and nothing is drawn.",
      select: { value: "one", options: [{ value: "one" }] } });
    await run(ids.setup, { sectionId: "header", control: "button", controlId: "setup" });
    expect(content().filter(section => section.kind === "card").map(card => card.toggle!.checked)).toEqual([true, false]);
    await run(ids.choose, { sectionId: "card-two", control: "button", controlId: "use-two", payload: "two" });
    expect(content().filter(section => section.kind === "card").map(card => card.toggle!.checked)).toEqual([true, true]);
    await run(ids.choose, { sectionId: "card-one", control: "button", controlId: "use-one", payload: "one" });
    expect(content().at(-1)).toMatchObject({ kind: "prompt", disabled: false, select: { value: "two", options: [{ value: "two" }] } });
    await run(ids.choose, { sectionId: "card-two", control: "button", controlId: "use-two", payload: "two" });
    expect(content().at(-1)).toMatchObject({ kind: "prompt", disabled: true });
    expect(content().at(-1)).not.toHaveProperty("select");
  });

  it("lists the names and kinds of the files it received, and one demo AI refuses PDFs", async () => {
    const { runtime, run, content } = setUp();
    const attachments = [{ id: "0123456789abcdef-1", name: "photo.jpg", kind: "image" as const, byteSize: 1 },
      { id: "0123456789abcdef-2", name: "paper.pdf", kind: "pdf" as const, byteSize: 1 }];
    await run(ids.send, { sectionId: "request", control: "prompt", text: "Read these", attachments });
    const entries = runtime.getCanvasOverlayTranscripts().get(overlayId)!;
    expect(entries[0]).toEqual({ role: "user", text: "Read these", files: ["photo.jpg", "paper.pdf"] });
    expect(entries.some(entry => entry.text === "Files received: photo.jpg (picture), paper.pdf (PDF).")).toBe(true);
    const store = runtime.attachments.get(overlayId)!;
    store.add([{ name: "paper.pdf", size: async () => 1, read: async () => new Uint8Array(1) }]);
    expect(store.getSnapshot().refusals).toEqual([]);
    await run(ids.choose, { sectionId: "card-two", control: "button", controlId: "use-two", payload: "two" });
    await run(ids.choose, { sectionId: "request", control: "select", controlId: "ai", selected: "two" });
    expect(content().at(-1)).toMatchObject({ select: { value: "two" } });
    expect(store.getSnapshot().refusals).toEqual(["Demo AI two can't read PDFs. Remove the PDF or choose Demo AI one."]);
    await run(ids.choose, { sectionId: "request", control: "select", controlId: "ai", selected: "one" });
    expect(store.getSnapshot().refusals).toEqual([]);
  });

  it("plays a request, every conversation role, and a problem that gives the request back", async () => {
    const { runtime, run, content, roles } = setUp();
    const send = (text: string) => run(ids.send, { sectionId: "request", control: "prompt", text });
    await send("Show long text");
    expect(roles()).toEqual(["user", "tool", "tool", "assistant", "notice", "error"]);
    expect(runtime.getCanvasOverlayStatuses().get(overlayId) ?? "").toBe("");
    await send("Show a problem");
    expect(content()[0]).toMatchObject({ kind: "card", tone: "error", buttons: [{ id: "switch" }] });
    expect(runtime.getCanvasOverlayDraftRestore(overlayId)).toEqual({ text: "Show a problem" });
    await run(ids.newChat, { sectionId: "header", control: "button", controlId: "new-chat" });
    expect(roles()).toEqual([]);
    expect(content()[0]).toMatchObject({ kind: "actions", layout: "list" });
  });
});

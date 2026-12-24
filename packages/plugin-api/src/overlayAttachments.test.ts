import { describe, expect, it } from "vitest";
import {
  PluginApiVersion, PluginCanvasOverlayContributionSchema, PluginCommandInputSchema, PluginExternalToolRunRequestSchema, PluginManifestSchema,
  PluginOverlayContentRequestSchema, PluginOverlayTranscriptRequestSchema
} from "./index";

const commandId = "plugin.chat.submit";
const overlayId = "overlay.chat.main";
const overlay = { id: overlayId, title: "Chat", icon: "data:image/png;base64,YQ==", commandId,
  prompt: { kind: "prompt", id: "composer", commandId } };
const id = (index: number) => `attachment-id-000${index}`;
const file = (index = 0, extra = {}) => ({ id: id(index), name: "a.png", kind: "image", byteSize: 3, ...extra });
const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe("overlay attachments in API 0.1.32", () => {
  it("adds them without a new version, and leaves an overlay without them as it was", () => {
    expect(PluginApiVersion).toBe("0.1.32");
    expect(PluginCanvasOverlayContributionSchema.parse(overlay)).not.toHaveProperty("attachments");
  });

  it("takes one to five different kinds", () => {
    const kinds = (value: unknown) => ok(PluginCanvasOverlayContributionSchema, { ...overlay, attachments: { kinds: value } });
    expect(kinds(["image"])).toBe(true);
    expect(kinds(["image", "pdf", "document", "text", "structure"])).toBe(true);
    for (const value of [[], ["image", "image"], ["video"], "image", undefined]) expect(kinds(value)).toBe(false);
    expect(ok(PluginCanvasOverlayContributionSchema, { ...overlay, attachments: { kinds: ["pdf"], maxFiles: 3 } })).toBe(false);
  });

  it("names the permissions tools.run needs when the manifest lacks one", () => {
    const manifest = (permissions: string[]) => PluginManifestSchema.safeParse({ id: "org.test.chat", name: "Chat", version: "0",
      apiVersion: "^0.1.32", entry: "worker.js", permissions, contributes: { commands: [{ id: commandId, title: "Send" }],
        canvasOverlays: [{ ...overlay, attachments: { kinds: ["pdf"] } }] } });
    expect(manifest(["ui.canvas", "assistant.run", "native.execute"]).success).toBe(true);
    for (const permissions of [["ui.canvas"], ["ui.canvas", "assistant.run"], ["ui.canvas", "native.execute"]]) {
      const result = manifest(permissions);
      expect(result.success).toBe(false);
      expect(result.error!.issues.map(issue => issue.message).join()).toContain("declare assistant.run and native.execute");
    }
  });

  it("carries at most ten files, with different ids, on an overlay prompt only", () => {
    const input = { source: "overlay", overlayId, sectionId: "composer", control: "prompt", text: "Draw" };
    const accepts = (extra: object) => ok(PluginCommandInputSchema, { ...input, ...extra });
    expect(accepts({ attachments: Array.from({ length: 10 }, (_, index) => file(index)) })).toBe(true);
    expect(accepts({ attachments: Array.from({ length: 11 }, (_, index) => file(index)) })).toBe(false);
    expect(accepts({ attachments: [file(), file()] })).toBe(false);
    expect(accepts({ control: "button", controlId: "go", attachments: [file()] })).toBe(false);
    expect(accepts({ source: "panel", overlayId: undefined, panelId: "panel.chat.main", attachments: [file()] })).toBe(false);
    for (const extra of [{ name: "" }, { name: "x".repeat(256) }, { kind: "video" }, { byteSize: -1 }, { id: "short" }, { data: "AA==" }, { path: "/a.png" }]) {
      expect(accepts({ attachments: [file(0, extra)] })).toBe(false);
    }
  });

  it("refuses each kind at most once, with a sentence of 1 to 200 characters", () => {
    const refuse = (value: unknown) => ok(PluginOverlayContentRequestSchema, { overlayId, sections: [], prompt: { attachments: { refuse: value } } });
    expect(refuse([{ kind: "pdf", message: "x".repeat(200) }, { kind: "image", message: "No." }])).toBe(true);
    expect(refuse([])).toBe(true);
    expect(refuse(undefined)).toBe(true);
    for (const value of [[{ kind: "pdf", message: "" }], [{ kind: "pdf", message: "  " }], [{ kind: "pdf", message: "x".repeat(201) }],
      [{ kind: "pdf", message: "a" }, { kind: "pdf", message: "b" }], [{ kind: "video", message: "a" }]]) expect(refuse(value)).toBe(false);
  });

  it("passes ids to tools.run and never contents", () => {
    const run = { tool: "claude", conversationId: "conversation", prompt: "p", systemPrompt: "s" };
    const accepts = (extra: object) => ok(PluginExternalToolRunRequestSchema, { ...run, ...extra });
    expect(accepts({ attachmentIds: Array.from({ length: 10 }, (_, index) => id(index)) })).toBe(true);
    expect(accepts({ attachmentIds: Array.from({ length: 11 }, (_, index) => id(index)) })).toBe(false);
    expect(accepts({ attachmentIds: [id(0), id(0)] })).toBe(false);
    expect(accepts({ attachmentIds: ["../../etc/passwd.txt"] })).toBe(false);
    expect(accepts({ attachments: [{ kind: "text", name: "a.txt", text: "x" }] })).toBe(false);
  });

  it("lists files on user transcript entries only", () => {
    const entry = (value: object) => ok(PluginOverlayTranscriptRequestSchema, { overlayId, entries: [{ role: "user", text: "Hi", ...value }] });
    expect(entry({ files: Array(10).fill("x".repeat(255)) })).toBe(true);
    for (const value of [{ files: Array(11).fill("a") }, { files: [""] }, { files: ["x".repeat(256)] }, { role: "assistant", files: ["a.png"] }]) {
      expect(entry(value)).toBe(false);
    }
  });
});

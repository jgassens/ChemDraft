import { describe, expect, it, vi } from "vitest";
import { PluginCanvasOverlayContributionSchema } from "@chemdraft/plugin-api";
import type { AssistantFile } from "./index";
import { OverlayAttachmentRegistry } from "./overlayAttachmentRegistry";

const overlay = (name: string, attachments = true) => ({ pluginId: `org.test.${name}`, overlay: PluginCanvasOverlayContributionSchema.parse({
  id: `overlay.${name}.main`, title: name, icon: "data:image/png;base64,AA==", commandId: `plugin.${name}.send`,
  ...(attachments ? { attachments: { kinds: ["image", "pdf", "text"] } } : {}),
  prompt: { kind: "prompt", id: "message", commandId: `plugin.${name}.send` } }) });
const files: Record<string, AssistantFile> = {
  "a.png": { name: "a.png", kind: "image", byteSize: 3, thumbnail: "data:image/png;base64,BB==", payload: { kind: "image", mediaType: "image/png", data: "AAAA" } },
  "b.pdf": { name: "b.pdf", kind: "pdf", byteSize: 3, payload: { kind: "pdf", data: "BBBB" } },
  "c.txt": { name: "c.txt", kind: "text", byteSize: 3, payload: { kind: "text", text: "ccc" } }
};

async function submitted() {
  const registered = [overlay("chat"), overlay("other"), overlay("plain", false)];
  const registry = new OverlayAttachmentRegistry(() => registered, async ({ name }) => ({ ok: true, file: files[name]! }));
  const store = registry.get("overlay.chat.main")!;
  store.add(Object.keys(files).map(name => ({ name, size: async () => 3, read: async () => new Uint8Array(3) })));
  await vi.waitFor(() => expect(store.getSnapshot().blocked).toBeUndefined());
  const submission = store.begin("Draw");
  if (!submission.ok) throw new Error(submission.message);
  submission.accept();
  return { registered, registry, store, ids: submission.attachments.map(file => file.id) };
}

describe("OverlayAttachmentRegistry", () => {
  it("resolves ids to exactly the shape Rust reads, in the order asked", async () => {
    const { registry, ids } = await submitted();
    expect(registry.resolve("org.test.chat", [ids[2]!, ids[0]!, ids[1]!])).toEqual([
      { kind: "text", name: "c.txt", text: "ccc" },
      { kind: "image", name: "a.png", mediaType: "image/png", data: "AAAA" },
      { kind: "pdf", name: "b.pdf", data: "BBBB" }
    ]);
  });

  it("refuses another plugin, and ids whose request has ended", async () => {
    const { registry, store, ids } = await submitted();
    const refused = expect.objectContaining({ code: "invalidArgs", message: expect.stringContaining("no longer part of a running request") });
    registry.get("overlay.other.main");
    expect(() => registry.resolve("org.test.other", ids)).toThrow(refused);
    store.settle(ids, true);
    expect(() => registry.resolve("org.test.chat", ids)).toThrow(refused);
  });

  it("checks the limits again before the start", async () => {
    const { registry, ids } = await submitted();
    const text = files["c.txt"]!;
    const size = text.byteSize;
    try {
      text.byteSize = 401 * 1024;
      expect(() => registry.resolve("org.test.chat", ids)).toThrow(/c\.txt can't be added: the text in this request/);
    } finally { text.byteSize = size; }
  });

  it("reads one file as overlays.readAttachment returns it", async () => {
    const { registry, ids } = await submitted();
    expect(ids.map(id => registry.read("org.test.chat", id))).toEqual([
      { kind: "image", name: "a.png", mediaType: "image/png", base64: "AAAA" },
      { kind: "pdf", name: "b.pdf", base64: "BBBB" },
      { kind: "text", name: "c.txt", text: "ccc" }
    ]);
  });

  it("refuses a read with the sentences tools.run uses", async () => {
    const { registry, store, ids } = await submitted();
    const ended = { code: "invalidArgs", message: "An attached file is no longer part of a running request. Add it again and send a new request." };
    expect(() => registry.read("org.test.other", ids[0]!)).toThrow(expect.objectContaining(ended));
    expect(() => registry.read("org.test.chat", "not-an-id")).toThrow(expect.objectContaining(ended));
    const text = files["c.txt"]!;
    const size = text.byteSize;
    try {
      text.byteSize = 401 * 1024;
      expect(() => registry.read("org.test.chat", ids[2]!)).toThrow(/c\.txt can't be added: the text in this request/);
    } finally { text.byteSize = size; }
    store.settle(ids, true);
    expect(() => registry.read("org.test.chat", ids[0]!)).toThrow(expect.objectContaining(ended));
  });

  it("has nothing for an overlay without attachments, and drops the files of a plugin that is gone", async () => {
    const { registered, registry, store } = await submitted();
    expect(registry.get("overlay.plain.main")).toBeUndefined();
    expect(registry.get("overlay.missing.main")).toBeUndefined();
    registered.splice(0, 1);
    registry.sync();
    expect(store.heldFiles).toBe(0);
    expect(registry.get("overlay.chat.main")).toBeUndefined();
  });
});

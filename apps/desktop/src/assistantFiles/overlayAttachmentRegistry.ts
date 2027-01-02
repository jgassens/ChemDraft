/** The attachment state of every overlay whose plugin declares `attachments`, for one document window. */

import type { PluginCanvasOverlayContribution, PluginOverlayAttachmentContent } from "@chemdraft/plugin-api";
import { checkAssistantFileTotals, type AssistantFile } from "./assistantFileTypes";
import { OverlayAttachments, type PrepareAttachment } from "./overlayAttachments";

/** One file in the shape of Rust's `Attachment` (`external_tools/attachments.rs`). */
export type ExternalToolAttachment =
  | { kind: "image"; name: string; mediaType: "image/png" | "image/jpeg"; data: string }
  | { kind: "pdf"; name: string; data: string }
  | { kind: "text"; name: string; text: string };

export function externalToolAttachment({ name, payload }: AssistantFile): ExternalToolAttachment {
  switch (payload.kind) {
    case "image": return { kind: "image", name, mediaType: payload.mediaType, data: payload.data };
    case "pdf": return { kind: "pdf", name, data: payload.data };
    case "text": return { kind: "text", name, text: payload.text };
  }
}

/** A refusal with the native runner's own code for bad arguments. */
export function attachmentRefusal(message: string): Error {
  return Object.assign(new Error(message), { code: "invalidArgs" });
}

type RegisteredOverlay = { pluginId: string; overlay: PluginCanvasOverlayContribution };

export class OverlayAttachmentRegistry {
  readonly #stores = new Map<string, { pluginId: string; store: OverlayAttachments }>();

  constructor(private readonly overlays: () => readonly RegisteredOverlay[], private readonly prepare?: PrepareAttachment) {}

  /** Undefined for an overlay that is gone or whose plugin declares no attachments. */
  get(overlayId: string): OverlayAttachments | undefined {
    const known = this.#stores.get(overlayId);
    if (known) return known.store;
    const entry = this.overlays().find(item => item.overlay.id === overlayId);
    if (!entry?.overlay.attachments) return undefined;
    const store = new OverlayAttachments({ kinds: entry.overlay.attachments.kinds, prepare: this.prepare });
    this.#stores.set(overlayId, { pluginId: entry.pluginId, store });
    return store;
  }

  /** Drops the files of overlays that are no longer registered. */
  sync(): void {
    const registered = this.overlays();
    for (const [overlayId, { pluginId, store }] of this.#stores) {
      if (registered.some(item => item.overlay.id === overlayId && item.pluginId === pluginId)) continue;
      this.#stores.delete(overlayId);
      store.dispose();
    }
  }

  setDropTarget(overlayId: string | undefined): void {
    for (const [id, { store }] of this.#stores) store.setDropping(id === overlayId);
  }

  /** The files behind `ids`, only for the plugin whose running request was given them, within the limits. */
  resolve(pluginId: string, ids: readonly string[]): ExternalToolAttachment[] {
    for (const entry of this.#stores.values()) {
      const files = entry.pluginId === pluginId ? entry.store.resolve(ids) : undefined;
      if (!files) continue;
      const refusal = checkAssistantFileTotals(files);
      if (refusal) throw attachmentRefusal(refusal);
      return files.map(externalToolAttachment);
    }
    throw attachmentRefusal("An attached file is no longer part of a running request. Add it again and send a new request.");
  }

  /** One file as `overlays.readAttachment` returns it: what `resolve` hands a program, refused with the same sentences. */
  read(pluginId: string, id: string): PluginOverlayAttachmentContent {
    const file = this.resolve(pluginId, [id])[0]!;
    switch (file.kind) {
      case "image": return { kind: "image", name: file.name, mediaType: file.mediaType, base64: file.data };
      case "pdf": return { kind: "pdf", name: file.name, base64: file.data };
      case "text": return file;
    }
  }
}

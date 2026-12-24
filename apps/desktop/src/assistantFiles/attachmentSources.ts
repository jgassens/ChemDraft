/** The files a user picks or drops for a request, as either build sees them. */

import { detectShortcutPlatform, type ShortcutPlatform } from "@chemdraft/shortcut-engine";
import type { DroppedImageSource } from "../imageDrop/dropHandler";
import { untilAborted, type DecodeOptions } from "../imageDrop/rasterDecode";
import { browserDroppedImageSource, nativeDroppedImageSource } from "../imageDrop/readDroppedFile";
import { ASSISTANT_FILE_EXTENSIONS, type AssistantFileKind } from "./assistantFileTypes";

export interface AttachmentSource extends DroppedImageSource {
  isFolder?(options?: DecodeOptions): Promise<boolean>;
}

export function nativeAttachmentSource(path: string): AttachmentSource {
  return {
    ...nativeDroppedImageSource(path),
    isFolder: async ({ signal } = {}) => {
      const { stat } = await import("@tauri-apps/plugin-fs");
      return (await untilAborted(stat(path), signal)).isDirectory;
    }
  };
}

export function browserAttachmentSource(file: File, folder = false): AttachmentSource {
  return { ...browserDroppedImageSource(file), isFolder: async () => folder };
}

/** A browser drop's files. Which are folders can only be asked while the event is handled. */
export function browserDropSources(transfer: Pick<DataTransfer, "files"> & Partial<Pick<DataTransfer, "items">>): AttachmentSource[] {
  const files = Array.from(transfer.files);
  const items = Array.from(transfer.items ?? []).filter(item => item.kind === "file");
  return files.map((file, index) => browserAttachmentSource(file,
    items.length === files.length && items[index]!.webkitGetAsEntry?.()?.isDirectory === true));
}

export function attachmentExtensions(kinds: readonly AssistantFileKind[]): string[] {
  return kinds.flatMap(kind => [...ASSISTANT_FILE_EXTENSIONS[kind]]);
}

/** The system's own file window. Empty when it is cancelled, or another file window is open. */
export async function pickAttachmentSources(
  kinds: readonly AssistantFileKind[], platform: ShortcutPlatform = detectShortcutPlatform()
): Promise<AttachmentSource[]> {
  const { open } = await import("../nativeFileDialog");
  const extensions = attachmentExtensions(kinds);
  const selected = await open({
    title: "Add images or documents",
    multiple: true,
    directory: false,
    filters: [{
      name: "Images and documents",
      // Linux file windows match the extension's case; cameras write .JPG.
      extensions: platform === "linux" ? [...extensions, ...extensions.map(extension => extension.toUpperCase())] : extensions
    }]
  });
  return (typeof selected === "string" ? [selected] : selected ?? []).map(nativeAttachmentSource);
}

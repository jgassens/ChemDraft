/** The files a user picks or drops for a request, as either build sees them. */

import { detectShortcutPlatform, type ShortcutPlatform } from "@chemdraft/shortcut-engine";
import type { DroppedImageSource } from "../imageDrop/dropHandler";
import { untilAborted, type DecodeOptions } from "../imageDrop/rasterDecode";
import { browserDroppedImageSource, nativeDroppedImageSource } from "../imageDrop/readDroppedFile";
import { ASSISTANT_FILE_EXTENSIONS, type AssistantFileKind } from "./assistantFileTypes";
import { attachmentName } from "./attachmentNames";

export interface AttachmentSource extends DroppedImageSource {
  mediaType?: string;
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

/**
 * One path of a file copy's list. Rust said whether it is a folder when it read the list, so a folder is refused with
 * a dropped folder's sentence without being examined (it is never allowed for reading); a file is read as a dropped
 * one, and a file that is gone fails with the reader's sentence.
 */
export function clipboardFileSource({ path, kind }: { path: string; kind: "file" | "folder" | "missing" }): AttachmentSource {
  return { ...nativeDroppedImageSource(path), isFolder: async () => kind === "folder" };
}

export function browserAttachmentSource(file: File, folder = false): AttachmentSource {
  return { ...browserDroppedImageSource(file), ...(file.type ? { mediaType: file.type } : {}), isFolder: async () => folder };
}

/** A browser drop's files. Which are folders can only be asked while the event is handled. */
export function browserDropSources(transfer: Pick<DataTransfer, "files"> & Partial<Pick<DataTransfer, "items">>): AttachmentSource[] {
  const files = Array.from(transfer.files);
  const items = Array.from(transfer.items ?? []).filter(item => item.kind === "file");
  return files.map((file, index) => browserAttachmentSource(file,
    items.length === files.length && items[index]!.webkitGetAsEntry?.()?.isDirectory === true));
}

const PASTED_IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "image/bmp": "bmp", "image/tiff": "tiff", "image/svg+xml": "svg"
};

/** Clipboard pictures often have no useful name; copied files keep theirs. */
export function pastedAttachmentSources(
  sources: readonly AttachmentSource[], existingNames: ReadonlySet<string>
): AttachmentSource[] {
  const used = new Set(existingNames);
  return sources.map(source => {
    const clean = attachmentName(source.name);
    const generic = /^image\.(png|jpe?g|gif|tiff?|bmp|webp)$/i.exec(clean);
    const extension = PASTED_IMAGE_EXTENSIONS[source.mediaType ?? ""] ?? generic?.[1]?.toLowerCase();
    if (extension === undefined || (!generic && source.name.trim().length > 0)) return source;
    let number = 1;
    let name = `Pasted picture.${extension}`;
    while (used.has(name)) name = `Pasted picture ${++number}.${extension}`;
    used.add(name);
    return { ...source, name };
  });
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

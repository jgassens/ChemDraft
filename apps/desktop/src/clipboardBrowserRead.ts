/**
 * Reading the clipboard in a browser, for Edit > Paste, and the handling of pasted picture files that it
 * shares with the paste event (`clipboardPayloadFromDataTransfer` in `clipboard.ts`). The desktop app
 * reads natively and uses only the picture handling, for its own paste events.
 */

import type { ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { MAX_IMAGE_OBJECT_BYTES, validatePngImage } from "@chemdraft/chem-core";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";

export type ClipboardImageDecoder = (dataUrl: string) => Promise<void>;
export type ClipboardImageType = "image/png" | "image/svg+xml";

interface BrowserClipboardItem {
  types: readonly string[];
  getType(type: string): Promise<Blob>;
}

interface BrowserClipboardReader {
  read?: (options?: { unsanitized?: string[] }) => Promise<readonly BrowserClipboardItem[]>;
  readText?: () => Promise<string>;
}

export function isClipboardImageType(type: string): type is ClipboardImageType {
  return type === "image/png" || type === "image/svg+xml";
}

async function decodeClipboardImage(dataUrl: string): Promise<void> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
}

/**
 * Adds one pasted picture to `payload`: to `imageItems`, or to `skippedImageItems` with the reason when
 * it is over the size limit or the webview cannot decode it. Throws when the file cannot be read.
 */
export async function addClipboardImage(
  payload: ClipboardReadPayload, type: ClipboardImageType, file: Blob,
  decoder: ClipboardImageDecoder = decodeClipboardImage
): Promise<void> {
  if (file.size > MAX_IMAGE_OBJECT_BYTES) {
    (payload.skippedImageItems ??= []).push({
      type, byteLength: file.size,
      reason: `${type === "image/png" ? "PNG" : "SVG"} is ${(file.size / (1024 * 1024)).toFixed(1)} MB; the limit is 25 MB.`
    });
    return;
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read clipboard ${type} file.`));
    reader.onabort = () => reject(new Error(`Reading clipboard ${type} file was canceled.`));
    reader.readAsDataURL(file);
  });
  const bytesBase64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  if (type === "image/png") {
    const bytes = Uint8Array.from(atob(bytesBase64), char => char.charCodeAt(0));
    // Preserve the more specific structural and size errors from the shared validator.
    if (!validatePngImage(bytes).error) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([decoder(dataUrl), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Image decode timed out")), 5000);
        })]);
      } catch {
        (payload.skippedImageItems ??= []).push({ type, byteLength: file.size,
          reason: "the image data could not be decoded." });
        return;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
  }
  (payload.imageItems ??= []).push({ type, bytesBase64 });
}

/**
 * The browser's clipboard as a paste event would give it. `read()` carries pictures; `readText()` stands
 * in where `read()` is missing or fails. Throws, naming the paste keys, when the browser refuses to let
 * the page read, and never asks again after a refusal.
 */
export async function readBrowserClipboard(
  platform: ShortcutPlatform, decoder?: ClipboardImageDecoder
): Promise<ClipboardReadPayload> {
  const clipboard = globalThis.navigator?.clipboard as BrowserClipboardReader | undefined;
  if (clipboard?.read) {
    let items: readonly BrowserClipboardItem[] | undefined;
    try {
      // Without this option Chrome rewrites copied HTML; a paste event gives it as it was written.
      items = await clipboard.read({ unsanitized: ["text/html"] });
    } catch (error) {
      throwIfRefused(error, platform);
    }
    if (items) {
      const { payload, failure } = await payloadFromClipboardItems(items, decoder);
      if (!failure || payload.textItems.length > 0 || payload.imageItems || payload.skippedImageItems) return payload;
      // Formats were offered and none could be read: try for the text, else say why.
      const text = await readBrowserText(clipboard, platform);
      if (text) return textPayload(text);
      throw failure.error;
    }
  }
  return textPayload(await readBrowserText(clipboard, platform));
}

/** A format that cannot be read is left out, so that it does not lose the others. */
async function payloadFromClipboardItems(
  items: readonly BrowserClipboardItem[], decoder: ClipboardImageDecoder | undefined
): Promise<{ payload: ClipboardReadPayload; failure?: { error: unknown } }> {
  const payload: ClipboardReadPayload = { types: [], textItems: [] };
  let failure: { error: unknown } | undefined;
  for (const item of items) {
    for (const type of item.types) {
      if (!payload.types.includes(type)) payload.types.push(type);
      try {
        if (isClipboardImageType(type)) {
          await addClipboardImage(payload, type, await item.getType(type), decoder);
        } else if (type.startsWith("text/") && !payload.textItems.some(existing => existing.type === type)) {
          const text = await (await item.getType(type)).text();
          if (text) payload.textItems.push({ type, text });
        }
      } catch (error) {
        failure ??= { error };
      }
    }
  }
  return { payload, failure };
}

async function readBrowserText(clipboard: BrowserClipboardReader | undefined, platform: ShortcutPlatform): Promise<string> {
  if (!clipboard?.readText) {
    return "";
  }

  try {
    return await clipboard.readText();
  } catch (error) {
    throwIfRefused(error, platform);
    return "";
  }
}

function textPayload(text: string): ClipboardReadPayload {
  return {
    types: text ? ["text/plain"] : [],
    textItems: text ? [{ type: "text/plain", text }] : []
  };
}

function throwIfRefused(error: unknown, platform: ShortcutPlatform): void {
  if ((error as { name?: unknown } | null | undefined)?.name !== "NotAllowedError") return;
  const keys = platform === "macos" ? "Command+V" : "Ctrl+V";
  throw new Error(`The browser did not allow it. Press ${keys} to paste.`);
}

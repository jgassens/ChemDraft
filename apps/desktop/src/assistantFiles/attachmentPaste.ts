import { clipboardSizeRefusalMessage, isMarkupType, isTextLikeType,
  type ClipboardImageItem, type ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { readClipboardPayload } from "../clipboard";
import { isDesktopRuntime } from "../window-manager";
import { browserAttachmentSource, browserDropSources } from "./attachmentSources";
import type { OverlayAttachments } from "./overlayAttachments";

export type AttachmentPasteDecision = "text" | "files" | "native" | "picture" | "none";

export interface AttachmentClipboardMeaning {
  plainText: string;
  richText: boolean;
  fileCount: number;
  fileNames?: readonly string[];
  pictureCount?: number;
  nativeRead?: boolean;
}

function onlyFileNames(text: string, names: readonly string[]): boolean {
  const lines = text.trim().split(/\r\n?|\n/).map(line => line.trim());
  return lines.every(line => {
    if (!line) return true;
    let path = line;
    try { path = decodeURIComponent(path); } catch { /* Keep the name as written. */ }
    const baseName = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
    return names.some(name => line === name || baseName === name);
  });
}

/** What one clipboard means to an overlay text box, before any asynchronous work starts. */
export function attachmentPasteDecision({
  plainText, richText, fileCount, fileNames, pictureCount = 0, nativeRead = false
}: AttachmentClipboardMeaning): AttachmentPasteDecision {
  const fileList = plainText.trim().length === 0 || (fileNames !== undefined && onlyFileNames(plainText, fileNames));
  if (plainText.length > 0 && (richText || fileCount === 0 || !fileList)) return "text";
  if (fileCount > 0) return "files";
  if (pictureCount > 0) return "picture";
  return nativeRead ? "native" : "none";
}

export interface AttachmentPasteEvent {
  readonly clipboardData: DataTransfer | null;
  preventDefault(): void;
  stopPropagation(): void;
}

const attachmentPastes = new WeakMap<OverlayAttachments, Promise<void>>();
export const PASTE_NOTHING = "Nothing here can be pasted from the clipboard. Drag the file onto this window instead.";
export const PASTE_READ_FAILURE = "The clipboard couldn't be read. Drag the file onto this window instead.";

function eventMeaning(transfer: DataTransfer | null, nativeRead: boolean): AttachmentClipboardMeaning {
  const types = Array.from(transfer?.types ?? []);
  return {
    plainText: transfer?.getData("text/plain") ?? "",
    richText: types.some(isMarkupType),
    fileCount: transfer?.files.length ?? 0,
    fileNames: Array.from(transfer?.files ?? [], file => file.name),
    nativeRead
  };
}

/** Handles only files and the native fallback; ordinary text remains the system's own paste. */
export function handleAttachmentPaste(
  event: AttachmentPasteEvent, store: OverlayAttachments, field: HTMLTextAreaElement,
  nativeRead = isDesktopRuntime()
): AttachmentPasteDecision {
  const decision = attachmentPasteDecision(eventMeaning(event.clipboardData, nativeRead));
  if (decision === "text" || decision === "none" || decision === "picture") return decision;
  event.preventDefault();
  event.stopPropagation();
  if (decision === "files") {
    const sources = browserDropSources(event.clipboardData!);
    const previous = attachmentPastes.get(store);
    if (!previous) store.addPasted(sources);
    else attachmentPastes.set(store, previous.then(() => { if (!store.disposed) store.addPasted(sources); }));
  } else void pasteNativeAttachment(store, field);
  return decision;
}

function nativeMeaning(payload: ClipboardReadPayload): AttachmentClipboardMeaning {
  return {
    plainText: payload.textItems.find(item => isTextLikeType(item.type))?.text ?? "",
    richText: payload.types.some(isMarkupType),
    fileCount: 0,
    pictureCount: payload.imageItems?.length ?? 0
  };
}

function nativePasteRefusal(payload: ClipboardReadPayload): string {
  const picture = payload.skippedImageItems?.[0];
  if (picture) return `Couldn't paste the picture: ${picture.reason}`;
  const skipped = payload.skippedItems?.[0];
  return skipped ? clipboardSizeRefusalMessage(skipped) : PASTE_NOTHING;
}

function imageSource(image: ClipboardImageItem) {
  const binary = atob(image.bytesBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return browserAttachmentSource(new File([bytes], "", { type: image.type }));
}

/** Reads start together, but their effects land in call order on the store that received each paste. */
export function pasteNativeAttachment(store: OverlayAttachments, field: HTMLTextAreaElement): Promise<void> {
  if (store.disposed) return Promise.resolve();
  const endPaste = store.beginPaste();
  const reading = Promise.resolve().then(() => readClipboardPayload()).then(
    payload => ({ payload }), () => ({ payload: undefined })
  );
  const previous = attachmentPastes.get(store) ?? Promise.resolve();
  const applied = previous.then(async () => {
    try {
      const { payload } = await reading;
      if (store.disposed) return;
      if (!payload) {
        store.fail(PASTE_READ_FAILURE);
        return;
      }
      const meaning = nativeMeaning(payload);
      const decision = attachmentPasteDecision(meaning);
      if (decision === "text") {
        if (field === field.ownerDocument.activeElement) field.ownerDocument.execCommand("insertText", false, meaning.plainText);
      } else if (decision === "picture") {
        const images = payload.imageItems!;
        const image = images.find(item => item.type === "image/png") ?? images[0]!;
        store.addPasted([imageSource(image)]);
      } else if (payload.types.length > 0 || payload.textItems.length > 0
        || payload.skippedImageItems?.length || payload.skippedItems?.length) {
        store.fail(nativePasteRefusal(payload));
      }
    } catch {
      if (!store.disposed) store.fail(PASTE_READ_FAILURE);
    }
  }).finally(endPaste);
  attachmentPastes.set(store, applied);
  return applied;
}

/** The store of the focused overlay textarea, if this editable field belongs to one. */
export function attachmentStoreForField(
  field: EventTarget | null, get: (overlayId: string) => OverlayAttachments | undefined
): OverlayAttachments | undefined {
  if (!(field instanceof HTMLTextAreaElement)) return undefined;
  const overlayId = field.closest<HTMLElement>("[data-attachments]")?.dataset.attachments;
  return overlayId ? get(overlayId) : undefined;
}

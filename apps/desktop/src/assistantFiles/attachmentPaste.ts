import type { ClipboardImageItem, ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { readClipboardPayload } from "../clipboard";
import { isDesktopRuntime } from "../window-manager";
import { browserAttachmentSource, browserDropSources } from "./attachmentSources";
import type { OverlayAttachments } from "./overlayAttachments";

export type AttachmentPasteDecision = "text" | "files" | "native" | "picture" | "none";

export interface AttachmentClipboardMeaning {
  plainText: string;
  richText: boolean;
  fileCount: number;
  pictureCount?: number;
  nativeRead?: boolean;
}

/** What one clipboard means to an overlay text box, before any asynchronous work starts. */
export function attachmentPasteDecision({
  plainText, richText, fileCount, pictureCount = 0, nativeRead = false
}: AttachmentClipboardMeaning): AttachmentPasteDecision {
  if (plainText.length > 0 && (richText || fileCount === 0)) return "text";
  if (fileCount > 0) return "files";
  if (pictureCount > 0) return "picture";
  return nativeRead ? "native" : "none";
}

export interface AttachmentPasteEvent {
  readonly clipboardData: DataTransfer | null;
  preventDefault(): void;
  stopPropagation(): void;
}

const nativePastes = new WeakMap<OverlayAttachments, Promise<void>>();
export const PASTE_READ_FAILURE = "The picture couldn't be pasted. Drag it onto this window instead.";

function eventMeaning(transfer: DataTransfer | null, nativeRead: boolean): AttachmentClipboardMeaning {
  const types = Array.from(transfer?.types ?? []);
  return {
    plainText: transfer?.getData("text/plain") ?? "",
    richText: types.includes("text/html") || types.includes("text/rtf"),
    fileCount: transfer?.files.length ?? 0,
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
  if (decision === "files") store.addPasted(browserDropSources(event.clipboardData!));
  else void pasteNativeAttachment(store, field);
  return decision;
}

function nativeMeaning(payload: ClipboardReadPayload): AttachmentClipboardMeaning {
  return {
    plainText: payload.textItems.find(item => item.type === "text/plain")?.text ?? "",
    richText: payload.types.includes("text/html") || payload.types.includes("text/rtf"),
    fileCount: 0,
    pictureCount: payload.imageItems?.length ?? 0
  };
}

function imageSource(image: ClipboardImageItem) {
  const binary = atob(image.bytesBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return browserAttachmentSource(new File([bytes], "", { type: image.type }));
}

/** Reads start together, but their effects land in call order on the store that received each paste. */
export function pasteNativeAttachment(store: OverlayAttachments, field: HTMLTextAreaElement): Promise<void> {
  const reading = Promise.resolve().then(() => readClipboardPayload()).then(
    payload => ({ payload }), () => ({ payload: undefined })
  );
  const previous = nativePastes.get(store) ?? Promise.resolve();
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
      }
    } catch {
      if (!store.disposed) store.fail(PASTE_READ_FAILURE);
    }
  });
  nativePastes.set(store, applied);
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

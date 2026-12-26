import { clipboardPictureRefusalMessage, clipboardTooLargeSentence, isMarkupType, isTextLikeType,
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
    let decoded = line;
    try { decoded = decodeURIComponent(line); } catch { /* Keep the name as written. */ }
    // A real name may hold a percent code (`a%20b.png`), so the line counts written and decoded.
    const baseNames = [line, decoded].map(path => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop());
    return names.some(name => line === name || decoded === name || baseNames.includes(name));
  });
}

/** What one clipboard means to an overlay text box, before any asynchronous work starts. */
export function attachmentPasteDecision({
  plainText, richText, fileCount, fileNames, pictureCount = 0, nativeRead = false
}: AttachmentClipboardMeaning): AttachmentPasteDecision {
  const blank = plainText.trim().length === 0;
  const fileList = blank || (fileNames !== undefined && onlyFileNames(plainText, fileNames));
  if (!blank && (richText || fileCount === 0 || !fileList)) return "text";
  if (fileCount > 0) return "files";
  if (pictureCount > 0) return "picture";
  // White space alone never wins over a file or a picture, but is still the system's paste by itself.
  if (plainText.length > 0) return "text";
  return nativeRead ? "native" : "none";
}

export interface AttachmentPasteEvent {
  readonly clipboardData: DataTransfer | null;
  preventDefault(): void;
  stopPropagation(): void;
}

const attachmentPastes = new WeakMap<OverlayAttachments, Promise<void>>();
export const PASTE_NOTHING = "Nothing on the clipboard can be pasted here. To add a file, drag it onto this window.";
export const PASTE_READ_FAILURE = "The clipboard couldn't be read. Drag the file onto this window instead.";
/** A native clipboard read that has not answered by then is given up, and its late answer dropped. */
export const PASTE_READ_TIMEOUT_MS = 10_000;

/** Queues one paste's effects behind the earlier ones; every link settles well whatever happens. */
function queuePaste(store: OverlayAttachments, apply: () => void | Promise<void>): Promise<void> {
  const previous = attachmentPastes.get(store) ?? Promise.resolve();
  const applied = previous.then(apply).catch((error: unknown) => {
    console.error("A paste into the request's files failed.", error);
  });
  attachmentPastes.set(store, applied);
  return applied;
}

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
    if (!attachmentPastes.has(store)) store.addPasted(sources);
    else void queuePaste(store, () => { if (!store.disposed) store.addPasted(sources); });
  } else void pasteNativeAttachment(store, field);
  return decision;
}

/** Single-line text such as SMILES; never XML, JSON or a molfile. */
function singleLineText({ type, text }: { type: string; text: string }): boolean {
  if (isMarkupType(type) || /xml|json|mol|rxn|cdx|svg/i.test(type)) return false;
  const trimmed = text.trim();
  if (trimmed.length === 0 || /[\r\n]/.test(trimmed) || trimmed.startsWith("<")) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed === null || typeof parsed !== "object";
  } catch {
    return true;
  }
}

/**
 * The native readers drop a plain text item whose bytes equal a chemistry item they read first. When the
 * clipboard names a plain text type that no item carries, that text is the single-line chemistry item's.
 */
function nativePlainText(payload: ClipboardReadPayload): string {
  const plain = payload.textItems.find(item => isTextLikeType(item.type));
  if (plain) return plain.text;
  if (!payload.types.some(isTextLikeType)) return "";
  return payload.textItems.find(singleLineText)?.text ?? "";
}

function nativeMeaning(payload: ClipboardReadPayload): AttachmentClipboardMeaning {
  return {
    plainText: nativePlainText(payload),
    richText: payload.types.some(isMarkupType),
    fileCount: 0,
    pictureCount: payload.imageItems?.length ?? 0
  };
}

function nativePasteRefusal(payload: ClipboardReadPayload): string {
  const picture = clipboardPictureRefusalMessage(payload);
  if (picture) return picture;
  const skipped = payload.skippedItems?.[0];
  return skipped ? clipboardTooLargeSentence("What's on the clipboard is", skipped) : PASTE_NOTHING;
}

type NativeRead = { payload: ClipboardReadPayload } | { payload: undefined };

/** The clipboard's answer, or none when reading fails or takes longer than the time limit. */
function boundedClipboardRead(onTimeout: () => void): Promise<NativeRead> {
  return new Promise<NativeRead>(resolve => {
    const timer = setTimeout(() => {
      onTimeout();
      resolve({ payload: undefined });
    }, PASTE_READ_TIMEOUT_MS);
    Promise.resolve().then(() => readClipboardPayload()).then(
      payload => ({ payload }), () => ({ payload: undefined })
    ).then(result => {
      clearTimeout(timer);
      resolve(result);
    });
  });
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
  // Send is free again when the time limit passes, even while an earlier paste is still applied.
  const reading = boundedClipboardRead(endPaste);
  return queuePaste(store, async () => {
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
    } finally {
      endPaste();
    }
  });
}

/** The store of the focused overlay textarea, if this editable field belongs to one. */
export function attachmentStoreForField(
  field: EventTarget | null, get: (overlayId: string) => OverlayAttachments | undefined
): OverlayAttachments | undefined {
  if (!(field instanceof HTMLTextAreaElement)) return undefined;
  const overlayId = field.closest<HTMLElement>("[data-attachments]")?.dataset.attachments;
  return overlayId ? get(overlayId) : undefined;
}

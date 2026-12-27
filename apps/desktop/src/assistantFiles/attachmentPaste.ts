import { clipboardPictureRefusalMessage, clipboardTooLargeSentence, isMarkupType, isPictureFlavor, isTextLikeType,
  type ClipboardImageItem, type ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { readClipboardFilePaths, readClipboardPayload } from "../clipboard";
import { isDesktopRuntime } from "../window-manager";
import { browserAttachmentSource, browserDropSources, nativeAttachmentSource } from "./attachmentSources";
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
  // The web view may not show a picture beside white space, so the desktop asks the system clipboard.
  if (nativeRead) return "native";
  return plainText.length > 0 ? "text" : "none";
}

export interface AttachmentPasteEvent {
  readonly clipboardData: DataTransfer | null;
  preventDefault(): void;
  stopPropagation(): void;
}

const attachmentPastes = new WeakMap<OverlayAttachments, Promise<unknown>>();
export const PASTE_NOTHING = "Nothing on the clipboard can be pasted here. To add a file, drag it onto this window.";
export const PASTE_READ_FAILURE = "The clipboard couldn't be read. Drag the file onto this window instead.";
export const PASTE_READ_TOO_SLOW = "The clipboard couldn't be read in time. Drag the file onto this window instead.";
export const PASTE_PICTURE_FAILURE = "The pasted picture couldn't be added.";
/** A native clipboard read that has not answered by then is given up, and its late answer dropped. */
export const PASTE_READ_TIMEOUT_MS = 10_000;

/** Queues one paste's effects behind the earlier ones; every link settles well whatever happens. */
function queuePaste<T>(store: OverlayAttachments, apply: () => T | Promise<T>): Promise<T | undefined> {
  const previous = attachmentPastes.get(store) ?? Promise.resolve();
  const applied = previous.then(apply).catch((error: unknown) => {
    console.error("A paste into the request's files failed.", error);
    return undefined;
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

/** What a paste event into an overlay text box means. For "files" and "native" the event is taken (its default
 * prevented): those are handled by the caller; "text" stays the system's own paste. */
export function takeAttachmentPaste(event: AttachmentPasteEvent, nativeRead: boolean): AttachmentPasteDecision {
  const decision = attachmentPasteDecision(eventMeaning(event.clipboardData, nativeRead));
  if (decision === "text" || decision === "none" || decision === "picture") return decision;
  event.preventDefault();
  event.stopPropagation();
  return decision;
}

/** Handles only files and the native fallback; ordinary text remains the system's own paste. */
export function handleAttachmentPaste(
  event: AttachmentPasteEvent, store: OverlayAttachments, field: HTMLTextAreaElement,
  nativeRead = isDesktopRuntime()
): AttachmentPasteDecision {
  const decision = takeAttachmentPaste(event, nativeRead);
  if (decision === "text" || decision === "none" || decision === "picture") return decision;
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

const isUrlType = (type: string) => /ur[il]/i.test(type);

/**
 * The native readers drop a plain text item whose bytes equal a chemistry item they read first. When the
 * clipboard names a plain text type that no item carries and no text was refused, the only single-line
 * item left is that text.
 */
function nativePlainText(payload: ClipboardReadPayload): string {
  const plain = payload.textItems.find(item => isTextLikeType(item.type));
  if (plain) return plain.text;
  if (!payload.types.some(isTextLikeType)) return "";
  if (payload.skippedItems?.some(item => !isPictureFlavor(item.type))) return "";
  const left = payload.textItems.filter(item => !isUrlType(item.type) && singleLineText(item));
  return left.length === 1 ? left[0]!.text : "";
}

/** The names of the `file:` URLs the clipboard's URL items carry. */
function fileUrlNames(payload: ClipboardReadPayload): string[] {
  return payload.textItems.filter(item => isUrlType(item.type))
    .flatMap(item => item.text.split(/[\r\n]+/))
    .filter(line => line.startsWith("file:"))
    .map(url => {
      const name = url.replace(/\/+$/, "").split("/").pop()!;
      try { return decodeURIComponent(name); } catch { return name; }
    });
}

/** A file copied in the file manager: a file URL, with no plain text but that file's name or path. A copied
 * file's plain text is its name; plain text that is itself a `file:` address is text the user copied. */
function isFileCopy(payload: ClipboardReadPayload, plainText: string): boolean {
  if (plainText.trim().startsWith("file:")) return false;
  const names = fileUrlNames(payload);
  return names.length > 0 && plainText.trim().length > 0 && onlyFileNames(plainText, names);
}

/** The clipboard types that carry a file manager's file list (macOS, Linux; Windows' CF_HDROP is not reported). */
const FILE_LIST_TYPES: ReadonlySet<string> = new Set([
  "public.file-url", "text/uri-list", "x-special/gnome-copied-files", "application/x-kde4-urilist"
]);

const hasContent = (payload: ClipboardReadPayload) => payload.types.length > 0 || payload.textItems.length > 0
  || (payload.skippedImageItems?.length ?? 0) > 0 || (payload.skippedItems?.length ?? 0) > 0;

/** Whether the system clipboard's file list is worth reading, before it is read: text beside a file list (a copied
 * file's text is its name or path, checked against the list once it is read), or a clipboard that would otherwise be
 * refused, as an Explorer copy is (only CF_HDROP and shell formats, which the payload leaves out). Text that is a
 * `file:` address, text without a file list, and a picture keep today's decisions without asking. */
function fileListWanted(payload: ClipboardReadPayload, meaning: AttachmentClipboardMeaning, decision: AttachmentPasteDecision): boolean {
  const text = meaning.plainText.trim();
  if (text.startsWith("file:")) return false;
  if (text.length > 0) return payload.types.some(type => FILE_LIST_TYPES.has(type)) || fileUrlNames(payload).length > 0;
  return decision === "none" && hasContent(payload);
}

const pathName = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;

/** The system clipboard's file list is what was copied: its text, if any, is only those files' names or paths. */
function isFileList(
  paths: readonly string[] | undefined, payload: ClipboardReadPayload, meaning: AttachmentClipboardMeaning,
  decision: AttachmentPasteDecision
): paths is readonly string[] {
  if (!paths?.length || !fileListWanted(payload, meaning, decision)) return false;
  if (meaning.plainText.trim().length === 0) return true;
  return onlyFileNames(meaning.plainText, [...paths.map(pathName), ...fileUrlNames(payload)]);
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

/** `paths`: the system clipboard's file list, when the payload made it worth reading and it could be read. */
type NativeRead = { payload: ClipboardReadPayload; paths?: readonly string[] } | { failure: string };

/** The payload, then the file list when it may be a file copy (`fileListWanted`). A file list that cannot be read
 * leaves the payload's own decision. */
async function readClipboard(): Promise<NativeRead> {
  let payload: ClipboardReadPayload;
  try { payload = await readClipboardPayload(); } catch { return { failure: PASTE_READ_FAILURE }; }
  const meaning = nativeMeaning(payload);
  if (!fileListWanted(payload, meaning, attachmentPasteDecision(meaning))) return { payload };
  try {
    return { payload, paths: await readClipboardFilePaths() };
  } catch (error) {
    console.error("The clipboard's file list couldn't be read.", error);
    return { payload };
  }
}

/** The clipboard's answer, or why there is none: reading failed or passed the time limit, which covers both reads. */
function boundedClipboardRead(onTimeout: () => void): Promise<NativeRead> {
  return new Promise<NativeRead>(resolve => {
    const timer = setTimeout(() => {
      onTimeout();
      resolve({ failure: PASTE_READ_TOO_SLOW });
    }, PASTE_READ_TIMEOUT_MS);
    Promise.resolve().then(readClipboard).catch((): NativeRead => ({ failure: PASTE_READ_FAILURE })).then(result => {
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

/** What a native paste found: files the store took, text for the text box, a refusal the store shows, or nothing.
 *  Undefined when applying it failed (the failure is logged). */
export type NativeAttachmentPaste =
  | { readonly kind: "files" }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "none" };

/** Reads start together, but their effects land in call order on the store that received each paste. Files and
 *  refusals go to the store here; text is returned, for `insertPastedText` in the window of the text box. */
export function readNativeAttachmentPaste(store: OverlayAttachments): Promise<NativeAttachmentPaste | undefined> {
  if (store.disposed) return Promise.resolve({ kind: "none" });
  const endPaste = store.beginPaste();
  // Send is free again when the time limit passes, even while an earlier paste is still applied.
  const reading = boundedClipboardRead(endPaste);
  return queuePaste(store, async (): Promise<NativeAttachmentPaste> => {
    try {
      const read = await reading;
      if (store.disposed) return { kind: "none" };
      if ("failure" in read) {
        store.fail(read.failure);
        return { kind: "refused", message: read.failure };
      }
      const { payload, paths } = read;
      const meaning = nativeMeaning(payload);
      const decision = attachmentPasteDecision(meaning);
      if (isFileList(paths, payload, meaning, decision)) {
        // A file copy: added as dropped files are, in order, with every limit and refusal of the store.
        store.add(paths.map(nativeAttachmentSource));
        return { kind: "files" };
      } else if (isFileCopy(payload, meaning.plainText)) {
        store.fail(PASTE_NOTHING);
        return { kind: "refused", message: PASTE_NOTHING };
      } else if (decision === "text") {
        return { kind: "text", text: meaning.plainText };
      } else if (decision === "picture") {
        const images = payload.imageItems!;
        const image = images.find(item => item.type === "image/png") ?? images[0]!;
        try {
          store.addPasted([imageSource(image)]);
        } catch (error) {
          store.fail(PASTE_PICTURE_FAILURE);
          throw error;
        }
        return { kind: "files" };
      } else if (hasContent(payload)) {
        const message = nativePasteRefusal(payload);
        store.fail(message);
        return { kind: "refused", message };
      }
      return { kind: "none" };
    } finally {
      endPaste();
    }
  });
}

/** Types the text a paste found into the text box, while it still has focus: the box is its page's active element
 * and that page has the focus. `activeElement` alone stays the text box when the user clicks into the drawing or
 * another program, so a late answer would be typed into a window the user has left. */
export function insertPastedText(field: HTMLTextAreaElement, found: NativeAttachmentPaste | undefined): void {
  if (found?.kind !== "text") return;
  const doc = field.ownerDocument;
  if (field === doc.activeElement && doc.hasFocus()) doc.execCommand("insertText", false, found.text);
}

/** Reads start together, but their effects land in call order on the store that received each paste. */
export function pasteNativeAttachment(store: OverlayAttachments, field: HTMLTextAreaElement): Promise<void> {
  // The text lands before a later paste's effects: those wait behind this paste's link of the queue.
  return readNativeAttachmentPaste(store).then(found => {
    try { insertPastedText(field, found); }
    catch (error) { console.error("A paste into the request's files failed.", error); }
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

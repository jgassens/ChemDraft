import { clipboardPictureRefusalMessage, clipboardTooLargeSentence, isMarkupType, isPictureFlavor, isTextLikeType,
  type ClipboardImageItem, type ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { grantClipboardFiles, readClipboardFileList, readClipboardPayload, type ClipboardFileEntry, type ClipboardFileList } from "../clipboard";
import { droppedFileBaseName } from "../imageDrop/dropFiles";
import { isDesktopRuntime } from "../window-manager";
import { assistantFileKind } from "./assistantFileTypes";
import { attachmentName } from "./attachmentNames";
import { browserAttachmentSource, browserDropSources, clipboardFileSource } from "./attachmentSources";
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

const pathName = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;

/** The text's lines, trimmed, without blank ones. */
const textLines = (text: string) => text.trim().split(/\r\n?|\n/).map(line => line.trim()).filter(line => line.length > 0);

/** The names one line of text gives a file: the line itself and the last part of it as a path, each as written and
 * decoded (a real name may hold a percent code, `a%20b.png`). */
function lineNames(line: string): string[] {
  let decoded = line;
  try { decoded = decodeURIComponent(line); } catch { /* Keep the name as written. */ }
  return [line, decoded, pathName(line), pathName(decoded)];
}

function onlyFileNames(text: string, names: readonly string[]): boolean {
  return textLines(text).every(line => {
    const named = lineNames(line);
    return names.some(name => named.includes(name));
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
export const PASTE_NOTHING = "Nothing on the clipboard can be pasted here. To add a file, use + or drag it onto this window.";
export const PASTE_READ_FAILURE = "The clipboard couldn't be read. Use + or drag the file onto this window instead.";
export const PASTE_READ_TOO_SLOW = "The clipboard couldn't be read in time. Use + or drag the file onto this window instead.";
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
  return fileUrls(payload).filter(url => !isFileReferenceUrl(url)).map(url => {
    const name = url.replace(/\/+$/, "").split("/").pop()!;
    try { return decodeURIComponent(name); } catch { return name; }
  });
}

/** The `file:` URLs the clipboard's URL items carry. */
const fileUrls = (payload: ClipboardReadPayload) => payload.textItems.filter(item => isUrlType(item.type))
  .flatMap(item => item.text.split(/[\r\n]+/)).map(line => line.trim()).filter(line => line.startsWith("file:"));

/** A macOS file reference URL (`file:///.file/id=…`), as Finder writes one per copied file: it names a file id, not a
 * name, and only the system resolves it (Rust leaves one whose file is gone out of the list). */
const isFileReferenceUrl = (url: string) => /^file:\/\/(localhost)?\/\.file\/id=/i.test(url);

/** The file managers' own marks of a copy: GNOME's, and KDE's, which Dolphin under X11 writes without GNOME's. A bare
 * `text/uri-list`, `public.file-url` or `CF_HDROP` is not one. */
const FILE_MANAGER_MARKS: readonly string[] = ["x-special/gnome-copied-files", "application/x-kde4-urilist"];

const hasManagerMark = (payload: ClipboardReadPayload) => payload.types.some(type => FILE_MANAGER_MARKS.includes(type));

/** Plain text that is a file manager's own addresses: a file manager's mark, and every line a `file:` address
 * (X11 file managers offer a copied file's address also as text). Beside any other line it is text. */
function isManagerAddresses(payload: ClipboardReadPayload, plainText: string): boolean {
  if (!hasManagerMark(payload)) return false;
  const lines = textLines(plainText);
  return lines.length > 0 && lines.every(line => line.startsWith("file:"));
}

/** A file copied in the file manager: a file URL, with no plain text but that file's name or path. A copied
 * file's plain text is its name; plain text that is itself a `file:` address is text the user copied, unless a file
 * manager's mark shows the address is the copy's own (`isManagerAddresses`): that is a file copy, never typed. */
function isFileCopy(payload: ClipboardReadPayload, plainText: string): boolean {
  if (isManagerAddresses(payload, plainText)) return true;
  if (plainText.trim().startsWith("file:")) return false;
  const names = fileUrlNames(payload);
  return names.length > 0 && plainText.trim().length > 0 && onlyFileNames(plainText, names);
}

/** The clipboard types that carry a file manager's file list: macOS, Linux, and Windows' CF_HDROP, which the Windows
 * reader reports by that name. */
const FILE_LIST_TYPES: ReadonlySet<string> = new Set([
  "public.file-url", "text/uri-list", "x-special/gnome-copied-files", "application/x-kde4-urilist", "CF_HDROP"
]);

const hasFileListType = (payload: ClipboardReadPayload) => payload.types.some(type => FILE_LIST_TYPES.has(type));

const hasContent = (payload: ClipboardReadPayload) => payload.types.length > 0 || payload.textItems.length > 0
  || (payload.skippedImageItems?.length ?? 0) > 0 || (payload.skippedItems?.length ?? 0) > 0;

/** Whether the system clipboard's file list is worth reading, before it is read: text beside a file list (a copied
 * file's text is its name or path, checked against the list once it is read), or a clipboard that would otherwise be
 * refused. A file manager's own addresses are wanted too. Other text that is a `file:` address, text without a file
 * list, and a picture keep today's decisions without asking. */
function fileListWanted(payload: ClipboardReadPayload, meaning: AttachmentClipboardMeaning, decision: AttachmentPasteDecision): boolean {
  if (isManagerAddresses(payload, meaning.plainText)) return true;
  const text = meaning.plainText.trim();
  if (text.startsWith("file:")) return false;
  if (text.length > 0) return hasFileListType(payload) || fileUrls(payload).length > 0;
  return decision === "none" && hasContent(payload);
}

/** The system clipboard's file list is what was copied. With text beside it, every listed path's name (or path) is a
 * whole line of that text: "see a.png" beside a.png stays text. Other lines are tolerated beside a file-list type,
 * since macOS leaves a copied file that is gone or renamed out of the list while its name stays in the text; without
 * one, every line must name a listed file or a file URL. A file manager's addresses must match the complete list
 * by path, except file reference URLs which have no path. */
function isFileList(
  files: ClipboardFileList | undefined, payload: ClipboardReadPayload, meaning: AttachmentClipboardMeaning,
  decision: AttachmentPasteDecision
): files is ClipboardFileList {
  if (!files?.entries.length || !fileListWanted(payload, meaning, decision)) return false;
  const lines = textLines(meaning.plainText);
  if (lines.length === 0) return true;
  const addresses = isManagerAddresses(payload, meaning.plainText);
  if (addresses && lines.some(line => /[?#]/.test(line))) return false;
  if (addresses && !lines.some(isFileReferenceUrl)) {
    const remaining = files.entries.map(entry => entry.path);
    if (lines.length !== remaining.length) return false;
    return lines.every(line => {
      try {
        const url = new URL(line);
        if (url.protocol !== "file:" || (url.hostname && url.hostname !== "localhost")) return false;
        let path = decodeURIComponent(url.pathname);
        if (!/^\/[a-z]:\/$/i.test(path)) path = path.replace(/\/+$/, "") || "/";
        if (/^\/[a-z]:\//i.test(path)) path = path.slice(1).replace(/\//g, "\\");
        const index = remaining.indexOf(path);
        if (index < 0) return false;
        remaining.splice(index, 1);
        return true;
      } catch { return false; }
    });
  }
  const named = lines.map(lineNames);
  const names = files.entries.map(entry => pathName(entry.path));
  if (!names.every(name => named.some(given => given.includes(name)))) return false;
  if (addresses) return onlyFileNames(meaning.plainText, names);
  return hasFileListType(payload) || onlyFileNames(meaning.plainText, [...names, ...fileUrlNames(payload)]);
}

/** Nothing is left of a Finder copy: the system's list holds none of its files (gone or renamed since, or the list
 * could not be read), and its text is at most one line for each file reference URL besides the lines that name its
 * other file URLs. That text is the copied files' names, which are never typed in. (A copy of ordinary file URLs whose
 * text is only their names is `isFileCopy`.) */
function nothingLeftOfFileCopy(
  files: ClipboardFileList | undefined, payload: ClipboardReadPayload, meaning: AttachmentClipboardMeaning,
  decision: AttachmentPasteDecision
): boolean {
  if (files?.entries.length || !fileListWanted(payload, meaning, decision)) return false;
  const references = fileUrls(payload).filter(isFileReferenceUrl).length;
  const names = fileUrlNames(payload);
  const unnamed = textLines(meaning.plainText).filter(line => !names.some(name => lineNames(line).includes(name)));
  return references > 0 && unnamed.length > 0 && unnamed.length <= references;
}

/**
 * The positions of a file copy's entries that the store is about to add, the only ones allowed for reading: files
 * (never a folder or a gone path) of a kind the store accepts, in order, as many as the count limit leaves room for.
 * The other entries are still given to the store, which refuses them with its own sentences (a folder, a kind it does
 * not take, the count: every entry after the room is used up, at once) or fails to read them (a file that is gone).
 */
export function filesToAllow(
  entries: readonly ClipboardFileEntry[], store: Pick<OverlayAttachments, "kinds" | "room">
): number[] {
  const room = store.room;
  const positions: number[] = [];
  entries.forEach((entry, position) => {
    if (positions.length >= room || entry.kind !== "file") return;
    const kind = assistantFileKind(attachmentName(droppedFileBaseName(entry.path)));
    if (kind && store.kinds.includes(kind)) positions.push(position);
  });
  return positions;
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

type PayloadRead = { payload: ClipboardReadPayload } | { failure: string };

const TIMED_OUT = Symbol("timed out");

/** One paste's time limit, over every step of its read: the payload, the file list and the files' access. */
interface PasteDeadline {
  within<T>(work: Promise<T>): Promise<T | typeof TIMED_OUT>;
  end(): void;
}

function pasteDeadline(onTimeout: () => void): PasteDeadline {
  let expire = () => undefined as void;
  const expired = new Promise<typeof TIMED_OUT>(resolve => { expire = () => resolve(TIMED_OUT); });
  const timer = setTimeout(() => {
    onTimeout();
    expire();
  }, PASTE_READ_TIMEOUT_MS);
  return { within: work => Promise.race([work, expired]), end: () => clearTimeout(timer) };
}

function readPayload(): Promise<PayloadRead> {
  return Promise.resolve().then(() => readClipboardPayload())
    .then((payload): PayloadRead => ({ payload }), (): PayloadRead => ({ failure: PASTE_READ_FAILURE }));
}

/** A file list that cannot be read leaves the payload's own decision. */
async function readFileList(): Promise<ClipboardFileList | undefined> {
  try { return await readClipboardFileList(); } catch (error) {
    console.error("The clipboard's file list couldn't be read.", error);
    return undefined;
  }
}

/** Files Rust did not allow are still added: the store's read of each gives its own sentence. */
async function grantFiles(list: number, positions: readonly number[]): Promise<void> {
  try { await grantClipboardFiles(list, positions); } catch (error) {
    console.error("The pasted files couldn't be allowed for reading.", error);
  }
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
  const deadline = pasteDeadline(endPaste);
  const reading = readPayload();
  return queuePaste(store, async (): Promise<NativeAttachmentPaste> => {
    const refuse = (message: string): NativeAttachmentPaste => {
      store.fail(message);
      return { kind: "refused", message };
    };
    try {
      const read = await deadline.within(reading);
      if (store.disposed) return { kind: "none" };
      if (read === TIMED_OUT) return refuse(PASTE_READ_TOO_SLOW);
      if ("failure" in read) return refuse(read.failure);
      const { payload } = read;
      const meaning = nativeMeaning(payload);
      const decision = attachmentPasteDecision(meaning);
      let files: ClipboardFileList | undefined;
      if (fileListWanted(payload, meaning, decision)) {
        // Read in call order, after the earlier pastes are applied, so each paste allows files from the list it read:
        // Rust keeps only the list read last.
        const listed = await deadline.within(readFileList());
        if (store.disposed) return { kind: "none" };
        if (listed === TIMED_OUT) return refuse(PASTE_READ_TOO_SLOW);
        files = listed;
      }
      if (isFileList(files, payload, meaning, decision)) {
        // A file copy: added as dropped files are, in order, with every limit and refusal of the store. Only the
        // files it is about to add are allowed for reading, once text, picture or files has been decided.
        const room = store.room;
        const positions = filesToAllow(files.entries, store);
        // The entries after the room is used up are refused by the count at once: none may get a place later without
        // having been allowed.
        const fits = positions.length < room ? files.entries.length : (positions.at(-1) ?? -1) + 1;
        if (positions.length > 0) {
          const granted = await deadline.within(grantFiles(files.list, positions));
          if (store.disposed) return { kind: "none" };
          if (granted === TIMED_OUT) return refuse(PASTE_READ_TOO_SLOW);
        }
        store.add(files.entries.map(clipboardFileSource), fits);
        return { kind: "files" };
      } else if (isFileCopy(payload, meaning.plainText) || nothingLeftOfFileCopy(files, payload, meaning, decision)) {
        return refuse(PASTE_NOTHING);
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
        return refuse(nativePasteRefusal(payload));
      }
      return { kind: "none" };
    } finally {
      deadline.end();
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

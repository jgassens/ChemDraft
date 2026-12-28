/**
 * What the overlay chat needs of a request's files. The chat uses this port only, never `OverlayAttachments`
 * itself, and cannot tell which kind it has. Its data holds no file bytes: names, kinds, states and the small
 * picture previews of the snapshot.
 *
 * Two kinds: `overlayAttachmentsPort`, over the store in this window (the box in the page), and
 * `remoteOverlayAttachmentsPort`, for a plugin's chat window, whose files are kept by the document window
 * (overlayWindowBridge.ts). The remote one sends requests only: no file, path or clipboard content leaves the
 * document window, except the text a paste found, which comes back to be typed into the text box.
 */

import type { PluginOverlayAttachmentKind } from "@chemdraft/plugin-api";
import {
  handleAttachmentPaste, insertPastedText, PASTE_READ_FAILURE, PASTE_READ_TOO_SLOW, takeAttachmentPaste,
  type AttachmentPasteDecision, type AttachmentPasteEvent
} from "./attachmentPaste";
import { browserAttachmentSource, type AttachmentSource } from "./attachmentSources";
import { PASTE_WAIT, PICK_FAILURE, type OverlayAttachments, type OverlayAttachmentsSnapshot } from "./overlayAttachments";

export type PickAttachments = (kinds: readonly PluginOverlayAttachmentKind[]) => Promise<readonly AttachmentSource[]>;

export interface OverlayAttachmentsPort {
  /** The kinds the plugin takes, for the browser's file input. */
  readonly kinds: readonly PluginOverlayAttachmentKind[];
  /** The draft's files, notes and drop state. */
  getSnapshot(): OverlayAttachmentsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Opens the native file window and adds what was chosen. Undefined where the browser's file input is used. */
  readonly pick?: () => Promise<void>;
  /** Adds the files chosen in the browser's file input. Only where `pick` is undefined (the web build). */
  readonly addFiles?: (files: readonly File[]) => void;
  remove(key: string): void;
  dismissNotice(): void;
  /** The composer took the restored text, or kept the user's newer one. */
  finishRestore(applied: boolean): void;
  /** A paste into the text box: files and the native clipboard are handled here; ordinary text is the system's own paste. */
  paste(event: AttachmentPasteEvent, field: HTMLTextAreaElement): AttachmentPasteDecision;
}

/** The port over the files of this window's overlay. */
export function overlayAttachmentsPort(store: OverlayAttachments, onPick?: PickAttachments): OverlayAttachmentsPort {
  return {
    kinds: store.kinds,
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    ...(onPick ? {
      pick: async () => {
        try { store.add(await onPick(store.kinds)); }
        catch { store.fail(PICK_FAILURE); }
      }
    } : { addFiles: (files: readonly File[]) => store.add(files.map(file => browserAttachmentSource(file))) }),
    remove: key => store.remove(key),
    dismissNotice: () => store.dismissNotice(),
    finishRestore: applied => store.finishRestore(applied),
    paste: (event, field) => handleAttachmentPaste(event, store, field)
  };
}

// ---------------------------------------------------------------------------------------------------
// A chat window's port: the document keeps the files.

/** What a chat window asks of the document window's `OverlayAttachments`. */
export type OverlayAttachmentsRequest =
  | { op: "pick" }
  | { op: "remove"; key: string }
  | { op: "dismissNotice" }
  /** Read the clipboard natively: files go to the store, text comes back. */
  | { op: "paste" }
  /** The chat saw pointer input while it showed the drop look: the drag's end was lost. */
  | { op: "dropEnd" };

/** `timedOut`: the chat stopped waiting for the document's answer. */
export type OverlayAttachmentsAnswer = { ok: true; text?: string } | { ok: false; message: string; timedOut?: boolean };

/** The document's files as the chat window sees them. */
export interface OverlayAttachmentsRemote {
  readonly kinds: readonly PluginOverlayAttachmentKind[];
  /** The document's last snapshot: the same object while it has not changed. */
  getSnapshot(): OverlayAttachmentsSnapshot;
  subscribe(listener: () => void): () => void;
  /** One request to the document and its answer. A paste's answer comes within 10 s or fails (the bridge's limit);
   * a pick's when the file window closes. */
  request(request: OverlayAttachmentsRequest): Promise<OverlayAttachmentsAnswer>;
}

export type RemoteOverlayAttachmentsPort = OverlayAttachmentsPort & {
  readonly pick: () => Promise<void>;
  /** A paste that reads the clipboard natively whatever the event held: a user's own Paste shortcut. */
  pasteFromClipboard(field: HTMLTextAreaElement): void;
  /** Pointer input reached the chat: a drag over it has ended, whether or not its end came. */
  endDrag(): void;
};

/** A chat window's port: every change is a request to the document window, which keeps the files. Send is held
 * from the start of a paste that asks the document until its text is in the text box, or the paste failed. */
export function remoteOverlayAttachmentsPort(remote: OverlayAttachmentsRemote): RemoteOverlayAttachmentsPort {
  const listeners = new Set<() => void>();
  let pastes = 0;
  /** A failure of the way to the document itself; the document's own refusals come in its snapshot. */
  let notice: string | undefined;
  let version = 0;
  let queue: Promise<void> = Promise.resolve();
  let cached: { remote: OverlayAttachmentsSnapshot; version: number; snapshot: OverlayAttachmentsSnapshot } | undefined;
  /** The snapshots a dismiss or a drop end was sent for, so typing does not send one per key. */
  let dismissedFor: OverlayAttachmentsSnapshot | undefined;
  let endedFor: OverlayAttachmentsSnapshot | undefined;
  const changed = () => { version += 1; listeners.forEach(listener => listener()); };
  const setNotice = (next: string | undefined) => {
    if (notice === next) return;
    notice = next;
    changed();
  };
  const getSnapshot = (): OverlayAttachmentsSnapshot => {
    const current = remote.getSnapshot();
    if (cached?.remote === current && cached.version === version) return cached.snapshot;
    const blocked = current.blocked ?? (pastes > 0 ? PASTE_WAIT : undefined);
    const snapshot: OverlayAttachmentsSnapshot = notice === undefined && blocked === current.blocked ? current
      : Object.freeze({ ...current, ...(notice !== undefined ? { notice } : {}), ...(blocked ? { blocked } : {}) });
    cached = { remote: current, version, snapshot };
    return snapshot;
  };
  const send = (request: OverlayAttachmentsRequest) => remote.request(request).then(answer => {
    if (!answer.ok) setNotice(answer.message);
    return answer;
  }, () => undefined);
  const pasteThroughDocument = (field: HTMLTextAreaElement) => {
    setNotice(undefined);
    pastes += 1;
    changed();
    const answer = remote.request({ op: "paste" });
    // Two pastes land in order: each waits for the one before it to be typed in, or to fail.
    queue = queue.then(() => answer).then(found => {
      if (found.ok) insertPastedText(field, found.text === undefined ? undefined : { kind: "text", text: found.text });
      // A late answer is dropped: the chat has stopped waiting, and Send is free again.
      else setNotice(found.timedOut ? PASTE_READ_TOO_SLOW : found.message || PASTE_READ_FAILURE);
    }).catch((error: unknown) => {
      console.error("A paste into the request's files failed.", error);
      setNotice(PASTE_READ_FAILURE);
    }).finally(() => {
      pastes -= 1;
      changed();
    });
  };
  return {
    get kinds() { return remote.kinds; },
    getSnapshot,
    subscribe: listener => {
      listeners.add(listener);
      const stop = remote.subscribe(listener);
      return () => { listeners.delete(listener); stop(); };
    },
    pick: async () => {
      setNotice(undefined);
      const answer = await send({ op: "pick" });
      if (!answer) setNotice(PICK_FAILURE);
    },
    remove: key => {
      setNotice(undefined);
      void send({ op: "remove", key });
    },
    dismissNotice: () => {
      setNotice(undefined);
      const current = remote.getSnapshot();
      if ((current.notAddedCount === 0 && current.notice === undefined) || dismissedFor === current) return;
      dismissedFor = current;
      void send({ op: "dismissNotice" });
    },
    // The document finishes the files' half of a restore when the chat reports the restore's token.
    finishRestore: () => undefined,
    paste: (event, field) => {
      const decision = takeAttachmentPaste(event, true);
      // The web view's own files and the native fallback alike: the document reads the clipboard natively.
      if (decision === "files" || decision === "native") pasteThroughDocument(field);
      return decision;
    },
    pasteFromClipboard: field => pasteThroughDocument(field),
    endDrag: () => {
      const current = remote.getSnapshot();
      if (!current.dropping || endedFor === current) return;
      endedFor = current;
      void send({ op: "dropEnd" });
    }
  };
}

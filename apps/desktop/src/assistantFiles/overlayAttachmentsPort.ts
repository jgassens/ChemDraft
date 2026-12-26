/**
 * What the overlay chat needs of a request's files. The chat uses this port only, never `OverlayAttachments`
 * itself. Its data holds no file bytes: names, kinds, states and the small picture previews of the snapshot.
 */

import type { PluginOverlayAttachmentKind } from "@chemdraft/plugin-api";
import { handleAttachmentPaste, type AttachmentPasteDecision, type AttachmentPasteEvent } from "./attachmentPaste";
import { browserAttachmentSource, type AttachmentSource } from "./attachmentSources";
import type { OverlayAttachments, OverlayAttachmentsSnapshot } from "./overlayAttachments";

export type PickAttachments = (kinds: readonly PluginOverlayAttachmentKind[]) => Promise<readonly AttachmentSource[]>;

export interface OverlayAttachmentsPort {
  /** The kinds the plugin takes, for the browser's file input. */
  readonly kinds: readonly PluginOverlayAttachmentKind[];
  /** The draft's files, notes and drop state. */
  getSnapshot(): OverlayAttachmentsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Opens the native file window and adds what was chosen. Undefined where the browser's file input is used. */
  readonly pick?: () => Promise<void>;
  /** Adds the files chosen in the browser's file input. */
  addFiles(files: readonly File[]): void;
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
        catch { store.fail("The file window couldn't be opened. Drag the files onto this window instead."); }
      }
    } : {}),
    addFiles: files => store.add(files.map(file => browserAttachmentSource(file))),
    remove: key => store.remove(key),
    dismissNotice: () => store.dismissNotice(),
    finishRestore: applied => store.finishRestore(applied),
    paste: (event, field) => handleAttachmentPaste(event, store, field)
  };
}

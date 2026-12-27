/**
 * The files of one overlay's requests: those of the draft, and those of the last request sent, which
 * its plugin may still give back. Each file is read and prepared once, when it is added, and held in
 * memory only. The plugin is told names, kinds, sizes and ids; `resolve` turns ids back into files for
 * the host alone.
 */

import type { PluginOverlayAttachment } from "@chemdraft/plugin-api";
import { abortReason, untilAborted } from "../imageDrop/rasterDecode";
import {
  MAX_ASSISTANT_FILES, assistantFileKind, checkAssistantFileTotals,
  type AssistantFile, type AssistantFileKind, type PrepareAssistantFileResult
} from "./assistantFileTypes";
import { attachmentName } from "./attachmentNames";
import { pastedAttachmentSources, type AttachmentSource } from "./attachmentSources";

export type PrepareAttachment = (source: AttachmentSource, signal: AbortSignal) => Promise<PrepareAssistantFileResult>;

/** The readers load with the first file added. */
const prepareInApp: PrepareAttachment = async (source, signal) => {
  const { browserAssistantImageDecoders, prepareAssistantFile } = await import("./index");
  return prepareAssistantFile(source, { decoders: browserAssistantImageDecoders, signal });
};

export interface OverlayAttachmentItem {
  readonly key: string;
  readonly name: string;
  readonly kind?: AssistantFileKind;
  readonly state: "reading" | "ready";
  /** A small `data:` URI, for pictures. */
  readonly thumbnail?: string;
  /** The chosen AI cannot read this kind now. */
  readonly refused: boolean;
}

export interface OverlayAttachmentsSnapshot {
  readonly items: readonly OverlayAttachmentItem[];
  /** Why each file was not added, in order, until the user next adds, removes, types or sends. Holds the first
   *  `MAX_LISTED_REFUSALS`; the same array while nothing was refused or cleared. */
  readonly notAdded: readonly string[];
  /** How many files were not added, those past the end of `notAdded` included. */
  readonly notAddedCount: number;
  /** A problem that is not about one file. It goes when `notAdded` does. */
  readonly notice?: string;
  /** The plugin's sentence for each kind in the draft that the chosen AI cannot read. */
  readonly refusals: readonly string[];
  /** Why Send must wait. */
  readonly blocked?: string;
  /** Files are being dragged over the window. */
  readonly dropping: boolean;
}

export type OverlaySubmission =
  | { ok: true; attachments: PluginOverlayAttachment[]; accept(): void; cancel(): void }
  | { ok: false; message: string };

interface Entry {
  key: string;
  name: string;
  source?: AttachmentSource;
  abort: AbortController;
  file?: AssistantFile;
}

interface Submitted {
  text: string;
  entries: Entry[];
  ids: Map<string, AssistantFile>;
  /** Its command has not ended: the ids are good. */
  running: boolean;
  /** The user stopped it, or its command failed, so its plugin may still give the draft back. */
  stopped: boolean;
  restoring: boolean;
  /** The draft came back, or the user typed instead: its files are not needed for that again. */
  answered: boolean;
}

/** Why Send waits while the clipboard is read for a paste. */
export const PASTE_WAIT = "Wait until the clipboard has been read.";
/** Said when the system's file window could not be opened. */
export const PICK_FAILURE = "The file window couldn't be opened. Drag the files onto this window instead.";

/** Refusals kept word for word; a user can drop thousands of files. */
export const MAX_LISTED_REFUSALS = 100;
const NO_REFUSALS: readonly string[] = Object.freeze([]);
const KIND_PLURAL: Readonly<Record<AssistantFileKind, string>> = {
  image: "pictures", pdf: "PDFs", document: "Word documents", text: "text files", structure: "structure files"
};

/** The sentence for a file past the count limit, whatever its content. */
function countRefusal(name: string): string {
  const empty = { byteSize: 0, payload: { kind: "text", text: "" } } as const;
  return checkAssistantFileTotals([...Array.from({ length: MAX_ASSISTANT_FILES }, () => ({ name: "", ...empty })), { name, ...empty }])!;
}

export interface OverlayAttachmentsOptions {
  kinds: readonly AssistantFileKind[];
  prepare?: PrepareAttachment;
  createId?: () => string;
}

export class OverlayAttachments {
  readonly kinds: readonly AssistantFileKind[];
  readonly #prepare: PrepareAttachment;
  readonly #createId: () => string;
  readonly #listeners = new Set<() => void>();
  #entries: Entry[] = [];
  /** Chosen files that have no chip yet, because the draft is full while others are read. */
  #waiting: { source: AttachmentSource; name: string }[] = [];
  #reading: Entry | undefined;
  #submitted: Submitted | undefined;
  #notAdded = NO_REFUSALS;
  #notAddedCount = 0;
  #notice: string | undefined;
  #refusals: readonly { kind: AssistantFileKind; message: string }[] = [];
  #dropping = false;
  #pasteReads = new Set<object>();
  #disposed = false;
  #nextKey = 1;
  #snapshot: OverlayAttachmentsSnapshot = Object.freeze({ items: [], notAdded: NO_REFUSALS, notAddedCount: 0, refusals: [], dropping: false });

  constructor({ kinds, prepare = prepareInApp, createId = () => globalThis.crypto.randomUUID() }: OverlayAttachmentsOptions) {
    this.kinds = kinds;
    this.#prepare = prepare;
    this.#createId = createId;
  }

  getSnapshot = (): OverlayAttachmentsSnapshot => this.#snapshot;
  get disposed(): boolean { return this.#disposed; }
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  /** Files held in memory now: the draft's and the last request's, each counted once. */
  get heldFiles(): number {
    return new Set([...this.#entries, ...this.#submitted?.entries ?? []].flatMap(entry => entry.file ?? [])).size;
  }

  /** How many more files the draft takes now, by the count limit: those added past it are refused. */
  get room(): number {
    return this.#disposed ? 0 : Math.max(0, MAX_ASSISTANT_FILES - this.#entries.length - this.#waiting.length);
  }

  /** Adds or refuses each file by itself, in order. The sources from `fits` on are refused at once by the count limit
   *  and never wait for a place (a pasted file copy past the room its files were allowed for). */
  add(sources: readonly AttachmentSource[], fits = sources.length): void {
    if (this.#disposed || sources.length === 0) return;
    this.#clearNotices();
    this.#waiting.push(...sources.slice(0, fits).map(source => ({ source, name: attachmentName(source.name) })));
    for (const source of sources.slice(fits)) this.#refuse(countRefusal(attachmentName(source.name)));
    this.#pump();
  }

  addPasted(sources: readonly AttachmentSource[]): void {
    const names = new Set([...this.#entries, ...this.#waiting].map(entry => entry.name));
    this.add(pastedAttachmentSources(sources, names));
  }

  /** Holds Send from the start of a native paste until its clipboard read has been applied. */
  beginPaste(): () => void {
    if (this.#disposed) return () => undefined;
    const reading = {};
    this.#pasteReads.add(reading);
    this.#publish();
    return () => {
      if (this.#pasteReads.delete(reading)) this.#publish();
    };
  }

  remove(key: string): void {
    const entry = this.#entries.find(item => item.key === key);
    if (!entry) return;
    this.#entries = this.#entries.filter(item => item !== entry);
    this.#clearNotices();
    entry.abort.abort(new Error("The file was removed."));
    this.#pump();
  }

  dismissNotice(): void {
    if (this.#notAddedCount === 0 && this.#notice === undefined) return;
    this.#clearNotices();
    this.#publish();
  }

  /** Shown when files could not even be chosen. */
  fail(message: string): void {
    if (this.#disposed) return;
    this.#clearNotices();
    this.#notice = message;
    this.#publish();
  }

  setRefusals(refusals: readonly { kind: AssistantFileKind; message: string }[]): void {
    if (refusals.length === 0 && this.#refusals.length === 0) return;
    this.#refusals = refusals.map(entry => ({ ...entry }));
    this.#publish();
  }

  setDropping(dropping: boolean): void {
    if (this.#dropping === dropping) return;
    this.#dropping = dropping;
    this.#publish();
  }

  /** The draft's files under new ids, good until `settle`. `accept` empties the draft; `cancel` keeps it. */
  begin(text: string): OverlaySubmission {
    if (this.#snapshot.blocked) return { ok: false, message: this.#snapshot.blocked };
    const entries = this.#entries.filter(entry => entry.file);
    const ids = new Map(entries.map(entry => [this.#createId(), entry.file!]));
    const previous = this.#submitted;
    const submitted: Submitted = { text, entries, ids, running: true, stopped: false, restoring: false, answered: false };
    this.#submitted = submitted;
    return {
      ok: true,
      attachments: [...ids].map(([id, file]) => ({ id, name: file.name, kind: file.kind, byteSize: file.byteSize })),
      accept: () => {
        this.#entries = this.#entries.filter(entry => !entries.includes(entry));
        this.#clearNotices();
        this.#pump();
      },
      cancel: () => { if (this.#submitted === submitted) this.#submitted = previous; }
    };
  }

  /** The user pressed Stop. The plugin may give the draft back even after its command ends without an error. */
  noteStop(): void {
    if (this.#submitted?.running && !this.#submitted.answered) this.#submitted.stopped = true;
  }

  /** The request's command ended: its ids are spent, and its files go unless the draft may come back.
   *  Only the first call for a request counts. */
  settle(ids: readonly string[], stopped: boolean): void {
    const submitted = this.#submitted;
    if (!submitted?.running || !ids.some(id => submitted.ids.has(id))) return;
    submitted.running = false;
    submitted.stopped = (stopped || submitted.stopped) && !submitted.answered;
    this.#release();
  }

  /** The files of ids given to the command that is running, or undefined when any id is not one of them. */
  resolve(ids: readonly string[]): AssistantFile[] | undefined {
    const submitted = this.#submitted?.running ? this.#submitted : undefined;
    const files = ids.flatMap(id => submitted?.ids.get(id) ?? []);
    return files.length === ids.length ? files : undefined;
  }

  /** The plugin asked for a draft back. Only the last request's own text brings its files with it. */
  noteRestore(text: string): void {
    const submitted = this.#submitted;
    if (!submitted) return;
    submitted.restoring = !submitted.answered && text.trim() === submitted.text.trim();
    this.#release();
  }

  /** The composer took the restored text, or kept the user's newer one: the files follow the text. */
  finishRestore(applied: boolean): void {
    const submitted = this.#submitted;
    if (!submitted?.restoring) return;
    submitted.restoring = false;
    submitted.stopped = false;
    submitted.answered = true;
    if (applied) {
      const current = this.#entries;
      this.#entries = [];
      this.#clearNotices();
      for (const entry of [...submitted.entries, ...current]) {
        const refusal = this.#entries.length >= MAX_ASSISTANT_FILES ? countRefusal(entry.name)
          : entry.file && this.#overTotals(entry.file);
        if (refusal) {
          entry.abort.abort(new Error("The file no longer fits."));
          this.#refuse(refusal);
        } else this.#entries.push(entry);
      }
    }
    this.#release();
    this.#pump();
  }

  dispose(): void {
    this.#disposed = true;
    for (const entry of this.#entries) entry.abort.abort(new Error("The window was closed."));
    this.#entries = [];
    this.#waiting = [];
    this.#submitted = undefined;
    this.#clearNotices();
    this.#dropping = false;
    this.#pasteReads.clear();
    this.#publish();
  }

  #clearNotices(): void {
    this.#notAdded = NO_REFUSALS;
    this.#notAddedCount = 0;
    this.#notice = undefined;
  }

  #refuse(message: string): void {
    this.#notAddedCount++;
    if (this.#notAdded.length < MAX_LISTED_REFUSALS) this.#notAdded = Object.freeze([...this.#notAdded, message]);
  }

  #release(): void {
    const submitted = this.#submitted;
    if (submitted && !submitted.running && !submitted.stopped && !submitted.restoring) this.#submitted = undefined;
  }

  #overTotals(file: AssistantFile): string | undefined {
    return checkAssistantFileTotals([...this.#entries.flatMap(entry => entry.file ?? []), file]);
  }

  /** Gives waiting files a chip while there is room, then reads the next one; one file is read at a time. */
  #pump(): void {
    while (this.#waiting.length > 0 && this.#entries.length < MAX_ASSISTANT_FILES) {
      const { source, name } = this.#waiting.shift()!;
      this.#entries.push({ key: `file-${this.#nextKey++}`, name, source, abort: new AbortController() });
    }
    if (!this.#reading) {
      const next = this.#entries.find(entry => !entry.file);
      if (next) void this.#read(next);
      else {
        for (const { name } of this.#waiting) this.#refuse(countRefusal(name));
        this.#waiting = [];
      }
    }
    this.#publish();
  }

  async #read(entry: Entry): Promise<void> {
    this.#reading = entry;
    const { signal } = entry.abort;
    let result: PrepareAssistantFileResult | undefined;
    try {
      result = await untilAborted(this.#outcome(entry, signal), signal);
    } catch {
      result = { ok: false, message: `${entry.name} couldn't be read. Check that it is still there and add it again.` };
    }
    this.#reading = undefined;
    // A removed file is already gone from the draft; what was read of it is let go here.
    if (!signal.aborted) {
      const refusal = result.ok ? this.#overTotals(result.file) : result.message;
      if (refusal === undefined && result.ok) {
        entry.file = result.file;
        entry.source = undefined;
      } else {
        this.#entries = this.#entries.filter(item => item !== entry);
        this.#refuse(refusal!);
      }
    }
    if (!this.#disposed) this.#pump();
  }

  async #outcome(entry: Entry, signal: AbortSignal): Promise<PrepareAssistantFileResult> {
    const { name } = entry;
    const source = entry.source!;
    // A file that cannot be examined gets its sentence from the reader.
    if (await (source.isFolder?.({ signal }) ?? Promise.resolve(false)).catch(() => false)) {
      return { ok: false, message: `${name} is a folder. Add the files inside it instead.` };
    }
    if (signal.aborted) throw abortReason(signal);
    const kind = assistantFileKind(name);
    if (kind && !this.kinds.includes(kind)) {
      return { ok: false, message: `${name} can't be added: ${KIND_PLURAL[kind]} aren't accepted here.` };
    }
    return this.#prepare({ ...source, name }, signal);
  }

  #publish(): void {
    const items = this.#entries.map((entry): OverlayAttachmentItem => {
      const kind = entry.file?.kind ?? assistantFileKind(entry.name);
      return Object.freeze({
        key: entry.key, name: entry.name, kind, state: entry.file ? "ready" : "reading",
        ...(entry.file?.thumbnail ? { thumbnail: entry.file.thumbnail } : {}),
        refused: this.#refusals.some(refusal => refusal.kind === kind)
      });
    });
    const refusals = this.#refusals.filter(refusal => items.some(item => item.kind === refusal.kind)).map(refusal => refusal.message);
    const files = items.filter(item => item.state === "reading").length;
    const reading = files + this.#pasteReads.size;
    const blocked = refusals[0] ?? (reading === 0 ? undefined
      : files === 0 ? PASTE_WAIT
        : reading === 1 ? "Wait until the file has been read." : "Wait until the files have been read.");
    this.#snapshot = Object.freeze({
      items: Object.freeze(items), notAdded: this.#notAdded, notAddedCount: this.#notAddedCount,
      refusals: Object.freeze(refusals), dropping: this.#dropping,
      ...(this.#notice ? { notice: this.#notice } : {}), ...(blocked ? { blocked } : {})
    });
    this.#listeners.forEach(listener => listener());
  }
}

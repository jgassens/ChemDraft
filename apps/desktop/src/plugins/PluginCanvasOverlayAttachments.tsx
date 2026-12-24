/** The attachment controls of an overlay whose plugin declares `attachments`: chips, the + button,
 * refusals and the drop layer. File names are untrusted and drawn as text only. */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import type { PluginOverlayAttachmentKind } from "@chemdraft/plugin-api";
import { attachmentName, splitAttachmentName } from "../assistantFiles/attachmentNames";
import { attachmentExtensions, browserAttachmentSource, type AttachmentSource } from "../assistantFiles/attachmentSources";
import type { OverlayAttachmentItem, OverlayAttachments, OverlayAttachmentsSnapshot } from "../assistantFiles/overlayAttachments";

export type PickAttachments = (kinds: readonly PluginOverlayAttachmentKind[]) => Promise<readonly AttachmentSource[]>;

const NONE: OverlayAttachmentsSnapshot = Object.freeze({ items: [], notAdded: [], notAddedCount: 0, refusals: [], dropping: false });
const subscribeNever = () => () => undefined;

function FileIcon() {
  return <svg className="plugin-canvas-overlay-file-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6" /></svg>;
}

/** One line, cut in the middle so the extension always shows. */
function FileName({ name }: { name: string }) {
  const { head, tail } = splitAttachmentName(name);
  return <bdi className="plugin-canvas-overlay-file-name" title={name}>
    <span className="visually-hidden">{name}</span>
    <span data-part="head" aria-hidden="true">{head}</span><span data-part="tail" aria-hidden="true">{tail}</span>
  </bdi>;
}

function AttachmentChip({ item, typing, onRemove }: {
  item: OverlayAttachmentItem; typing: () => boolean; onRemove: (button: HTMLButtonElement) => void;
}) {
  const reading = item.state === "reading";
  return <li className="plugin-canvas-overlay-file" data-key={item.key} data-state={item.state} data-refused={item.refused || undefined}>
    {reading ? <span className="plugin-canvas-overlay-spinner" role="progressbar" aria-label={`Reading ${item.name}`} />
      : item.thumbnail ? <img src={item.thumbnail} alt="" draggable={false} /> : <FileIcon />}
    <FileName name={item.name} />
    {item.refused ? <span className="visually-hidden">, can't be sent to the chosen AI</span> : null}
    <button type="button" aria-label={`Remove ${item.name}`} title="Remove"
      onMouseDown={event => {
        // Some web views focus a clicked button, others take focus from the text box and give it to nothing.
        if (typing()) event.preventDefault();
      }} onClick={event => onRemove(event.currentTarget)}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg>
    </button>
  </li>;
}

/** Space below the last chip. A list that only lacks this much still shows every file. */
const CHIPS_GAP = 10;

function AttachmentChips({ store, items, typing, clipped, onClipped }: {
  store: OverlayAttachments; items: readonly OverlayAttachmentItem[];
  /** The text box has focus, and keeps it when a file is removed. */
  typing: () => boolean;
  /** Not every chip is in view. Kept by the caller, because the text box is fitted again when it changes. */
  clipped: boolean; onClipped: (clipped: boolean) => void;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const scroller = listRef.current?.parentElement;
    if (!scroller) return;
    // The count takes height itself, so it can only keep the list clipped: this never flips back and forth.
    const measure = () => onClipped(scroller.scrollHeight - scroller.clientHeight > CHIPS_GAP);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(listRef.current!);
    return () => observer.disconnect();
  }, [items, clipped, onClipped]);
  return <>
    {/* A screen reader already says how many items the list has. */}
    {clipped ? <p className="plugin-canvas-overlay-file-count" aria-hidden="true">
      {items.length === 1 ? "1 file, scroll to see it" : `${items.length} files, scroll to see all`}</p> : null}
    <ul ref={listRef} role="list" aria-label="Attached files">{items.map(item => <AttachmentChip key={item.key} item={item} typing={typing} onRemove={button => {
      // A click does not focus a button in every web view; focus then follows the chip-removal rule.
      if (!typing()) button.focus({ preventScroll: true });
      store.remove(item.key);
    }} />)}</ul>
  </>;
}

/** The key of the chip whose Remove button has focus. */
function focusedChipKey(root: HTMLElement | null): string | undefined {
  const active = root?.ownerDocument.activeElement;
  if (!root || !active || !root.contains(active)) return undefined;
  return active.closest<HTMLElement>(".plugin-canvas-overlay-file[data-key]")?.dataset.key;
}

/** When the chip holding focus goes away, however it was removed, focus moves to the next chip's Remove button,
 * else the previous one's, else the text box. Focus anywhere else stays. */
function useChipFocusRescue(items: readonly OverlayAttachmentItem[], rootRef: RefObject<HTMLElement | null>, focusText: () => void) {
  // Read while rendering, before the removed chip leaves the page and takes focus with it.
  const focused = focusedChipKey(rootRef.current);
  const shown = useRef(items);
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = items;
    if (focused === undefined || items.some(item => item.key === focused)) return;
    const active = rootRef.current?.ownerDocument.activeElement;
    // Focus that went somewhere else meanwhile stays there.
    if (active && active.isConnected && active !== active.ownerDocument.body) return;
    const at = before.findIndex(item => item.key === focused);
    const kept = (item: OverlayAttachmentItem) => items.some(other => other.key === item.key);
    const target = before.slice(at + 1).find(kept) ?? before.slice(0, Math.max(at, 0)).reverse().find(kept);
    const button = target && [...rootRef.current?.querySelectorAll<HTMLElement>(".plugin-canvas-overlay-file[data-key]") ?? []]
      .find(chip => chip.dataset.key === target.key)?.querySelector("button");
    if (button) button.focus({ preventScroll: false });
    else focusText();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per change of the chips.
  }, [items]);
}

/** The tooltip of the count gives the notices up to this one in full, then counts the rest. */
const TOOLTIP_NOTICES = 3;
const moreFiles = (count: number) => `${count} more ${count === 1 ? "file was" : "files were"} not added.`;

export interface AttachmentNotes {
  /** Every message in full: the first is shown, the others are there for a screen reader. */
  readonly messages: readonly string[];
  /** What the window says in place of the others. */
  readonly more?: string;
  /** The tooltip of `more`. */
  readonly tooltip?: string;
}

/** What the composer says about the draft's files. */
export function attachmentNotes({ refusals, notice, notAdded, notAddedCount }:
  Pick<OverlayAttachmentsSnapshot, "refusals" | "notice" | "notAdded" | "notAddedCount">): AttachmentNotes {
  const notices = [...(notice ? [notice] : []), ...notAdded];
  const noticeCount = notices.length - notAdded.length + notAddedCount;
  const upTo = (limit: number) => {
    const listed = notices.slice(0, limit);
    const rest = noticeCount - listed.length;
    return [...refusals, ...listed, ...(rest > 0 ? [moreFiles(rest)] : [])];
  };
  const messages = upTo(notices.length);
  const more = refusals.length + noticeCount - 1;
  if (more <= 0) return { messages };
  return { messages, more: refusals.length ? `${more} more ${more === 1 ? "problem" : "problems"}.` : moreFiles(more),
    tooltip: upTo(TOOLTIP_NOTICES).slice(1).join("\n") };
}

export function AttachmentNotesView({ notes: { messages: [first, ...others], more, tooltip } }: { notes: AttachmentNotes }) {
  return <div className="plugin-canvas-overlay-composer-notes" role="status">
    {first === undefined ? null : <p>{first}{more ? <>{" "}
      <span className="plugin-canvas-overlay-notes-more" aria-hidden="true" title={tooltip}>{more}</span></> : null}</p>}
    {others.map((message, index) => <p key={index} className="visually-hidden">{message}</p>)}
  </div>;
}

function AddFilesButton({ store, onPick, focusText }: { store: OverlayAttachments; onPick?: PickAttachments; focusText: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const picking = useRef(false);
  useEffect(() => {
    // React has no cancel prop for an input.
    const input = inputRef.current;
    input?.addEventListener("cancel", focusText);
    return () => input?.removeEventListener("cancel", focusText);
  }, [focusText, onPick === undefined]);
  const pick = async () => {
    // Before the file window opens: the system gives focus back to what had it.
    focusText();
    if (!onPick) { inputRef.current?.click(); return; }
    if (picking.current) return;
    picking.current = true;
    try { store.add(await onPick(store.kinds)); }
    catch { store.fail("The file window couldn't be opened. Drag the files onto this window instead."); }
    finally {
      picking.current = false;
      focusText();
    }
  };
  return <>
    <button type="button" className="plugin-canvas-overlay-add-files" aria-label="Add images or documents" title="Add images or documents"
      onClick={() => void pick()}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M9 3.5v11M3.5 9h11" /></svg>
    </button>
    {onPick ? null : <input ref={inputRef} type="file" multiple hidden tabIndex={-1} aria-hidden="true"
      accept={attachmentExtensions(store.kinds).map(extension => `.${extension}`).join(",")}
      onChange={event => {
        const files = Array.from(event.target.files ?? []);
        // The same file can be chosen again after it was removed.
        event.target.value = "";
        store.add(files.map(file => browserAttachmentSource(file)));
        focusText();
      }} />}
  </>;
}

/** The composer's slots and state for a store; undefined slots without one. */
export function useOverlayAttachments(store: OverlayAttachments | undefined, onPick: PickAttachments | undefined,
  rootRef: RefObject<HTMLElement | null>): { snapshot: OverlayAttachmentsSnapshot; slots?: { above?: ReactNode; start: ReactNode } } {
  const snapshot = useSyncExternalStore(store?.subscribe ?? subscribeNever, store?.getSnapshot ?? (() => NONE), () => NONE);
  const { items } = snapshot;
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const native = onPick !== undefined;
  const [clipped, setClipped] = useState(false);
  const focusText = useCallback(() => {
    const root = rootRef.current;
    if (root?.dataset.expanded === "true") root.querySelector("textarea")?.focus({ preventScroll: true });
  }, [rootRef]);
  const typing = useCallback(() => {
    const text = rootRef.current?.querySelector("textarea");
    return !!text && text === text.ownerDocument.activeElement;
  }, [rootRef]);
  useChipFocusRescue(items, rootRef, focusText);
  const slots = useMemo(() => {
    if (!store) return undefined;
    return {
      ...(items.length ? { above: <AttachmentChips store={store} items={items} typing={typing} clipped={clipped} onClipped={setClipped} /> } : {}),
      start: <AddFilesButton store={store} focusText={focusText} onPick={native ? kinds => pickRef.current!(kinds) : undefined} />
    };
  }, [store, items, native, focusText, typing, clipped]);
  return { snapshot, slots };
}

/** Shown while files are dragged over the window. It never takes the pointer, so the drop still finds the window. */
export function AttachmentDropLayer() {
  return <div className="plugin-canvas-overlay-drop"><div>
    <p>Drop to add to your request</p>
    <p>Images and documents</p>
  </div></div>;
}

/** The files a request carried, under its message. */
export function TranscriptFiles({ files }: { files: readonly string[] }) {
  return <ul className="plugin-canvas-overlay-entry-files" role="list" aria-label="Attached files">
    {files.map((file, index) => <li key={index}><FileIcon /><FileName name={attachmentName(file)} /></li>)}
  </ul>;
}

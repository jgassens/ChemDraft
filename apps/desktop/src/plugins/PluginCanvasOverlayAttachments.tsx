/** The attachment controls of an overlay whose plugin declares `attachments`: chips, the + button,
 * refusals and the drop layer. File names are untrusted and drawn as text only. */

import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import type { PluginOverlayAttachmentKind } from "@chemdraft/plugin-api";
import { attachmentName, splitAttachmentName } from "../assistantFiles/attachmentNames";
import { attachmentExtensions, browserAttachmentSource, type AttachmentSource } from "../assistantFiles/attachmentSources";
import type { OverlayAttachmentItem, OverlayAttachments, OverlayAttachmentsSnapshot } from "../assistantFiles/overlayAttachments";

export type PickAttachments = (kinds: readonly PluginOverlayAttachmentKind[]) => Promise<readonly AttachmentSource[]>;

const NONE: OverlayAttachmentsSnapshot = Object.freeze({ items: [], refusals: [], dropping: false });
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

function AttachmentChip({ item, onRemove }: { item: OverlayAttachmentItem; onRemove: (button: HTMLButtonElement) => void }) {
  const reading = item.state === "reading";
  return <li className="plugin-canvas-overlay-file" data-state={item.state} data-refused={item.refused || undefined}>
    {reading ? <span className="plugin-canvas-overlay-spinner" role="progressbar" aria-label={`Reading ${item.name}`} />
      : item.thumbnail ? <img src={item.thumbnail} alt="" draggable={false} /> : <FileIcon />}
    <FileName name={item.name} />
    {item.refused ? <span className="visually-hidden">, can't be sent to the chosen AI</span> : null}
    <button type="button" aria-label={`Remove ${item.name}`} title="Remove" onClick={event => onRemove(event.currentTarget)}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg>
    </button>
  </li>;
}

function AttachmentChips({ store, items, focusText }: {
  store: OverlayAttachments; items: readonly OverlayAttachmentItem[]; focusText: () => void;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const focusIndex = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (focusIndex.current === undefined) return;
    const buttons = listRef.current?.querySelectorAll("button") ?? [];
    buttons[Math.min(focusIndex.current, buttons.length - 1)]?.focus({ preventScroll: false });
    focusIndex.current = undefined;
  }, [items]);
  return <ul ref={listRef} role="list" aria-label="Attached files">
    {items.map((item, index) => <AttachmentChip key={item.key} item={item} onRemove={() => {
      // Focus moves to the next file's button, or to the text box after the last one.
      if (items.length > 1) focusIndex.current = index;
      else focusText();
      store.remove(item.key);
    }} />)}
  </ul>;
}

function AddFilesButton({ store, onPick, focusText }: { store: OverlayAttachments; onPick?: PickAttachments; focusText: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const picking = useRef(false);
  useEffect(() => {
    // React has no cancel prop for an input.
    const input = inputRef.current;
    input?.addEventListener("cancel", focusText);
    return () => input?.removeEventListener("cancel", focusText);
  }, [focusText]);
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
  const slots = useMemo(() => {
    if (!store) return undefined;
    const focusText = () => {
      const root = rootRef.current;
      if (root?.dataset.expanded === "true") root.querySelector("textarea")?.focus({ preventScroll: true });
    };
    return {
      ...(items.length ? { above: <AttachmentChips store={store} items={items} focusText={focusText} /> } : {}),
      start: <AddFilesButton store={store} focusText={focusText} onPick={native ? kinds => pickRef.current!(kinds) : undefined} />
    };
  }, [store, items, native, rootRef]);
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

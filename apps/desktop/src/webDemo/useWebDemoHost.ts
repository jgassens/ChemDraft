import { useEffect, useRef } from "react";

/** Sent on `window` once, when the drawing gets its first object. The demo bar drops its hint. */
export const WEB_DEMO_FIRST_OBJECT_EVENT = "chemdraft-web-demo-first-object";

interface Ref<T> { readonly current: T }
interface FileState { readonly dirty: boolean }

export interface WebDemoHost<D> {
  /** The open drawing, as rendered. */
  readonly document: D & { readonly pages: readonly { readonly objects: readonly unknown[] }[] };
  readonly documentRef: Ref<D>;
  readonly documentTabsRef: Ref<readonly { readonly id: string }[]>;
  readonly activeDocumentTabIdRef: Ref<string>;
  readonly fileStateRef: Ref<FileState>;
  readonly savedDocumentsRef: Ref<ReadonlyMap<string, D>>;
  /** A reader, not the snapshot map itself: only the document window may hold that map. */
  parkedTabDirty(tabId: string): boolean | undefined;
  readonly interactionSessions: { quitUnsavedBaselineDocument(): D | undefined };
  /** What Save would write now, open text included. Reads only; reports a draft it had to leave out. */
  documentForFlush(onDroppedDraft: () => void): D;
  contentUnchanged(before: D, after: D): boolean;
}

/** Text in an open label, table cell or text box that no unsaved flag counts yet (as the quit check reads it). */
function hasOpenDraft<D>(host: WebDemoHost<D>): boolean {
  let dropped = false;
  const flushed = host.documentForFlush(() => { dropped = true; });
  if (dropped) return true;
  const baseline = host.savedDocumentsRef.current.get(host.activeDocumentTabIdRef.current)
    ?? host.interactionSessions.quitUnsavedBaselineDocument() ?? host.documentRef.current;
  return baseline !== flushed && !host.contentUnchanged(baseline, flushed);
}

/** Whether closing the page now would lose work, in any tab. Reads the refs as they are at the call. */
export function webDemoHasUnsavedWork<D>(host: WebDemoHost<D>): boolean {
  const activeId = host.activeDocumentTabIdRef.current;
  const dirtyTab = host.documentTabsRef.current.some(tab => tab.id === activeId
    ? host.fileStateRef.current.dirty : host.parkedTabDirty(tab.id));
  if (dirtyTab) return true;
  try {
    return hasOpenDraft(host);
  } catch {
    // The open text could not be read. Asking once too often is better than losing it.
    return true;
  }
}

/** The demo's only hook in the document window: the unsaved-work warning and the first-object event. */
export function useWebDemoHost<D>(host: WebDemoHost<D>): void {
  const hostRef = useRef(host);
  hostRef.current = host;
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!webDemoHasUnsavedWork(hostRef.current)) return;
      event.preventDefault();
      event.returnValue = "unsaved";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  const announced = useRef(false);
  const drawn = host.document.pages.some(page => page.objects.length > 0);
  useEffect(() => {
    if (!drawn || announced.current) return;
    announced.current = true;
    window.dispatchEvent(new CustomEvent(WEB_DEMO_FIRST_OBJECT_EVENT));
  }, [drawn]);
}

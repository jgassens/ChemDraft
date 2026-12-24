import { useEffect, useLayoutEffect, useRef } from "react";
import { toolbarPositionsInWindow, type ToolbarPositions } from "./mainToolbarFit";

/** Sent on `window` once, when the drawing gets its first object. The demo bar drops its hint. */
export const WEB_DEMO_FIRST_OBJECT_EVENT = "chemdraft-web-demo-first-object";

interface Ref<T> { readonly current: T }
interface FileState { readonly dirty: boolean }
interface Drawing { readonly pages: readonly { readonly objects: readonly unknown[] }[] }

export interface WebDemoHost<D extends Drawing> {
  /** The open tab, its drawing and its file state, all three as rendered. They always change together. */
  readonly activeDocumentTabId: string;
  readonly document: D;
  readonly fileState: FileState;
  /** An atom label or text box is open: its letters are in `document` before any unsaved flag counts them. */
  readonly textOpen: boolean;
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
  setToolbarPositions(update: (current: ToolbarPositions) => ToolbarPositions): void;
}

const hasObjects = (drawing: Drawing) => drawing.pages.some(page => page.objects.length > 0);

/**
 * The open tab, by the rule of the app's own quit check (`lockCommittedQuit` in MainWindow.tsx): what Save would
 * write now is compared with what was saved. The unsaved flag is asked only in a tab that was never saved, because
 * it can lag: a commit or an Undo changes the drawing at once, but sets the flag when React next renders.
 */
function openTabHasUnsavedWork<D extends Drawing>(host: WebDemoHost<D>, cleanDocuments: ReadonlyMap<string, D>): boolean {
  let dropped = false;
  const flushed = host.documentForFlush(() => { dropped = true; });
  if (dropped) return true;
  const differsFrom = (baseline: D) => baseline !== flushed && !host.contentUnchanged(baseline, flushed);
  const tabId = host.activeDocumentTabIdRef.current;
  const saved = host.savedDocumentsRef.current.get(tabId);
  if (saved) return differsFrom(saved);
  if (host.fileStateRef.current.dirty) return true;
  const clean = cleanDocuments.get(tabId);
  // A tab that has not been on the screen yet: only an empty page is surely no work.
  return clean ? differsFrom(clean) : hasObjects(flushed);
}

/** Whether closing the page now would lose work, in any tab. Reads the refs as they are at the call, and only reads. */
function hasUnsavedWork<D extends Drawing>(host: WebDemoHost<D>, cleanDocuments: ReadonlyMap<string, D>): boolean {
  try {
    const activeId = host.activeDocumentTabIdRef.current;
    return host.documentTabsRef.current.some(tab => tab.id !== activeId && host.parkedTabDirty(tab.id))
      || openTabHasUnsavedWork(host, cleanDocuments);
  } catch {
    // Something could not be read. Asking once too often is better than losing it.
    return true;
  }
}

/** The demo's only hook in the document window: the unsaved-work warning, the first-object event, and the toolbars' place. */
export function useWebDemoHost<D extends Drawing>(host: WebDemoHost<D>): void {
  const hostRef = useRef(host);
  hostRef.current = host;

  // Per tab, the drawing as it was when the tab was last on the screen without unsaved changes. A never-saved tab
  // has nothing else to compare with. A held drag or an open preview is not in it: it is not work until it ends,
  // and then it is. Nor are letters typed into an open label or text box.
  const cleanDocuments = useRef(new Map<string, D>());
  const beforePreview = host.interactionSessions.quitUnsavedBaselineDocument();
  useLayoutEffect(() => {
    const known = cleanDocuments.current;
    const openTabs = new Set(host.documentTabsRef.current.map(tab => tab.id));
    for (const tabId of known.keys()) if (!openTabs.has(tabId)) known.delete(tabId);
    if (host.fileState.dirty || (host.textOpen && known.has(host.activeDocumentTabId))) return;
    known.set(host.activeDocumentTabId, beforePreview ?? host.document);
  });

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedWork(hostRef.current, cleanDocuments.current)) return;
      event.preventDefault();
      event.returnValue = "unsaved";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  useEffect(() => {
    const pullIn = () => hostRef.current.setToolbarPositions(current =>
      toolbarPositionsInWindow(current, window.innerWidth, window.innerHeight));
    window.addEventListener("resize", pullIn);
    return () => window.removeEventListener("resize", pullIn);
  }, []);

  const announced = useRef(false);
  const drawn = hasObjects(host.document);
  useEffect(() => {
    if (!drawn || announced.current) return;
    announced.current = true;
    window.dispatchEvent(new CustomEvent(WEB_DEMO_FIRST_OBJECT_EVENT));
  }, [drawn]);
}

import { useEffect, useLayoutEffect, useRef } from "react";
import { drawingHasObjects, webDemoAsksAfterDownload } from "./closeAfterDownload";
import { webDemoKeptDialogWords } from "./text";
import { measuredPanelWidths, openedPanelPositionsInWindow, toolbarPositionsInWindow, type ToolbarPositions } from "./mainToolbarFit";
import { keepUndoKeysInPage } from "./undoKeys";

/** Sent on `window` once, when the drawing gets its first object. The demo bar drops its hint. */
export const WEB_DEMO_FIRST_OBJECT_EVENT = "chemdraft-web-demo-first-object";

/**
 * Sent on `window` whenever Undo or Redo becomes available or unavailable. The demo bar is a separate React root, so
 * it reads the state from `webDemoHistoryState()` when it mounts and from this event after that.
 */
export const WEB_DEMO_HISTORY_EVENT = "chemdraft-web-demo-history";

/** The app's own command event (`DOM_COMMAND_EVENT` in window-manager); this folder imports nothing from the app. */
export const WEB_DEMO_COMMAND_EVENT = "chemdraft:native-command";

export interface WebDemoHistoryState { readonly canUndo: boolean; readonly canRedo: boolean }

let historyState: WebDemoHistoryState = { canUndo: false, canRedo: false };

/** The last state the document window sent. Nothing to undo or redo until it has sent one. */
export function webDemoHistoryState(): WebDemoHistoryState {
  return historyState;
}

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
  /** The drawing has something to undo or redo. An open text field also counts for both: text has its own undo. */
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly documentTabsRef: Ref<readonly { readonly id: string }[]>;
  readonly activeDocumentTabIdRef: Ref<string>;
  readonly fileStateRef: Ref<FileState>;
  readonly savedDocumentsRef: Ref<ReadonlyMap<string, D>>;
  /** The tabs whose Save has run in this visit, and so were downloaded (the app's `savedOnceTabsRef`). */
  readonly savedOnceTabsRef: Ref<ReadonlySet<string>>;
  /** A reader of one parked tab's stored drawing and flag, not the snapshot map itself: only the document window may hold that map. */
  parkedTab(tabId: string): { readonly document: D; readonly dirty: boolean } | undefined;
  readonly interactionSessions: { quitUnsavedBaselineDocument(): D | undefined };
  /** What Save would write now, open text included. Reads only; reports a draft it had to leave out. */
  documentForFlush(onDroppedDraft: () => void): D;
  contentUnchanged(before: D, after: D): boolean;
  /** The toolsets whose floating toolbar or panel is open, by id. A panel that opens is brought inside the window. */
  readonly openPanelIds: readonly string[];
  setToolbarPositions(update: (current: ToolbarPositions) => ToolbarPositions): void;
}

const hasObjects = drawingHasObjects;

/**
 * One rule for every tab, the rule of the app's own quit check (`lockCommittedQuit` in MainWindow.tsx): the tab's
 * drawing is compared with its saved drawing, else with the drawing it had when last shown without unsaved changes.
 * The unsaved flag is asked only when there is nothing to compare with, because it can lag (a commit or an Undo
 * changes the drawing at once, but sets the flag when React next renders) and it can stay set with nothing to lose.
 */
function tabHasUnsavedWork<D extends Drawing>(
  host: WebDemoHost<D>, cleanDocuments: ReadonlyMap<string, D>, tabId: string, drawing: D, flagSaysUnsaved: () => boolean
): boolean {
  const baseline = host.savedDocumentsRef.current.get(tabId) ?? cleanDocuments.get(tabId);
  if (baseline) return baseline !== drawing && !host.contentUnchanged(baseline, drawing);
  // Nothing to compare with, as in a tab that was never shown without unsaved changes: its flag, or any object on its page.
  return flagSaysUnsaved() || hasObjects(drawing);
}

/**
 * Whether closing the page now would lose work, in any tab, or could: a tab saved with a download and holding an
 * object also asks, because the page cannot tell whether the visitor kept the file. Reads the refs as they are at
 * the call, and only reads.
 */
function hasUnsavedWork<D extends Drawing>(host: WebDemoHost<D>, cleanDocuments: ReadonlyMap<string, D>): boolean {
  try {
    const activeId = host.activeDocumentTabIdRef.current;
    let dropped = false;
    const flushed = host.documentForFlush(() => { dropped = true; });
    // A draft that had to be left out is not in the drawing, so it is work that nothing else shows.
    const savedOnce = host.savedOnceTabsRef.current;
    if (dropped || tabHasUnsavedWork(host, cleanDocuments, activeId, flushed, () => host.fileStateRef.current.dirty)
      || webDemoAsksAfterDownload(savedOnce, activeId, flushed)) return true;
    return host.documentTabsRef.current.some(tab => {
      if (tab.id === activeId) return false;
      const parked = host.parkedTab(tab.id);
      return parked !== undefined && (tabHasUnsavedWork(host, cleanDocuments, tab.id, parked.document, () => parked.dirty)
        || webDemoAsksAfterDownload(savedOnce, tab.id, parked.document));
    });
  } catch {
    // Something could not be read. Asking once too often is better than losing it.
    return true;
  }
}

/** The demo's only hook in the document window: the unsaved-work warning, the first-object event, the toolbars' place, and the Undo keys. */
export function useWebDemoHost<D extends Drawing>(host: WebDemoHost<D>): void {
  const hostRef = useRef(host);
  hostRef.current = host;

  useEffect(() => keepUndoKeysInPage(), []);

  const undoAvailable = host.canUndo || host.textOpen;
  const redoAvailable = host.canRedo || host.textOpen;
  useEffect(() => {
    if (historyState.canUndo === undoAvailable && historyState.canRedo === redoAvailable) return;
    historyState = { canUndo: undoAvailable, canRedo: redoAvailable };
    window.dispatchEvent(new CustomEvent(WEB_DEMO_HISTORY_EVENT));
  }, [undoAvailable, redoAvailable]);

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
    // The panels' widths are read from the page as it is at the resize: a panel wider than the drag's margin
    // (the Inspector is about 830 px) has to come back until all of it is inside.
    const pullIn = () => hostRef.current.setToolbarPositions(current =>
      toolbarPositionsInWindow(current, window.innerWidth, window.innerHeight, measuredPanelWidths(document)));
    window.addEventListener("resize", pullIn);
    return () => window.removeEventListener("resize", pullIn);
  }, []);

  // A panel that opens is measured and brought inside before the first paint (a layout effect: the position it is
  // moved to is in the same frame as the panel), and only that panel: the others stay where a drag left them.
  const openPanels = host.openPanelIds.join("\n");
  const shownPanels = useRef(new Set<string>());
  useLayoutEffect(() => {
    const now = new Set(hostRef.current.openPanelIds);
    const opened = new Set([...now].filter(toolsetId => !shownPanels.current.has(toolsetId)));
    shownPanels.current = now;
    const widths = measuredPanelWidths(document, opened);
    if (Object.keys(widths).length === 0) return;
    hostRef.current.setToolbarPositions(current =>
      openedPanelPositionsInWindow(current, window.innerWidth, window.innerHeight, widths));
  }, [openPanels]);

  const announced = useRef(false);
  const drawn = hasObjects(host.document);
  useEffect(() => {
    if (!drawn || announced.current) return;
    announced.current = true;
    window.dispatchEvent(new CustomEvent(WEB_DEMO_FIRST_OBJECT_EVENT));
  }, [drawn]);
}

/** The name each tab's last download had (tab id to file name), for the close question. Lives as long as the window. */
export function useWebDemoDownloads(): Map<string, string> {
  return useRef(new Map<string, string>()).current;
}

/**
 * Keeps Cancel focused in the question for a saved drawing. The dialog stays mounted when "Save changes before
 * closing?" turns into it and when Save again runs, so its `autoFocus` does not apply, and a button that was
 * disabled during the save has lost the focus.
 */
export function useWebDemoKeptFocus(kept: boolean, saving: boolean): void {
  useEffect(() => {
    if (!kept || saving) return;
    // Cancel is the first button.
    document.querySelector<HTMLButtonElement>(`[role="dialog"][aria-label="${webDemoKeptDialogWords("").title}"] button`)?.focus();
  }, [kept, saving]);
}

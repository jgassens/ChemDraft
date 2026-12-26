/**
 * In a browser, Save starts a download and the page is never told whether the visitor kept the file. So a
 * drawing that was saved with a download still asks before the page or its tab closes. These are the pure
 * decisions for that. It imports nothing from the app (see `flag.ts`).
 */

interface Drawing { readonly pages: readonly { readonly objects: readonly unknown[] }[] }

/** Whether any page of the drawing holds an object. */
export const drawingHasObjects = (drawing: Drawing): boolean => drawing.pages.some(page => page.objects.length > 0);

/**
 * Whether closing this tab, or the page with it, asks even though the tab has no unsaved changes: its Save has run
 * in this visit (`savedOnceTabsRef` in MainWindow.tsx), so a canceled download would lose the drawing, and there is
 * something on a page to lose. A tab never saved keeps the ordinary rules, as does an empty page.
 * `drawing` is the tab's drawing as it is now, and without one (a tab that cannot be read) the answer is no.
 */
export function webDemoAsksAfterDownload(savedOnce: ReadonlySet<string>, tabId: string, drawing: Drawing | undefined): boolean {
  return drawing !== undefined && savedOnce.has(tabId) && drawingHasObjects(drawing);
}

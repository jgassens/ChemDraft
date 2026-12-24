/** Width of the Main toolbar at full size, a little rounded up, and the space kept free beside it. */
const MAIN_TOOLBAR_WIDTH_PX = 1320;
const SIDE_SPACE_PX = 24;

/** How far the Main toolbar is scaled down so that all of it fits in a window this wide. */
export function mainToolbarZoom(windowWidth: number): number {
  return Math.max(0.1, Math.min(1, (windowWidth - SIDE_SPACE_PX) / MAIN_TOOLBAR_WIDTH_PX));
}

/**
 * Keeps `--web-demo-toolbar-zoom` at that scale. A plain number rather than a CSS length division,
 * because webDemo.css also divides the toolbar's position by it: `zoom` scales an element's own
 * `left` and `top` too, so without that the toolbar would lag behind the pointer that drags it.
 */
export function keepMainToolbarInWindow(target: Window = window): () => void {
  const apply = () => target.document.documentElement.style
    .setProperty("--web-demo-toolbar-zoom", String(mainToolbarZoom(target.innerWidth)));
  apply();
  target.addEventListener("resize", apply);
  return () => target.removeEventListener("resize", apply);
}

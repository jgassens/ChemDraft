/** Width of the Main toolbar at full size, a little rounded up, and the space kept free beside it. */
const MAIN_TOOLBAR_WIDTH_PX = 1320;
const SIDE_SPACE_PX = 24;
const MAIN_TOOLSET_ID = "core.main";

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

export type ToolbarPositions = Record<string, { x: number; y: number }>;

/**
 * Every floating toolbar's position, pulled back inside a window of this size. Every toolbar but Main has the limits
 * a drag has (`moveWebPalette` in MainWindow.tsx: change both together), except a panel whose width is in
 * `measuredWidths` (by toolset id) and is wider than the drag's margin: it comes back until all of it is inside, but
 * no further left than 8. Main is scaled to the window, so on a resize it comes back until all of it is inside, but
 * no further left than 8 too; a width given for it is not used. A drag of either keeps the drag's limits.
 * The same object when all are inside already.
 */
export function toolbarPositionsInWindow(
  positions: ToolbarPositions, width: number, height: number, measuredWidths: Readonly<Record<string, number>> = {}
): ToolbarPositions {
  const maxY = Math.max(8, height - 120);
  // Whole pixels; the 0.001 absorbs the division's rounding error (23.999999999999886 would give 23).
  const maxXOf = (toolsetId: string) => {
    if (toolsetId === MAIN_TOOLSET_ID) return Math.max(8, Math.floor(width - mainToolbarZoom(width) * MAIN_TOOLBAR_WIDTH_PX + 0.001));
    const measured = measuredWidths[toolsetId];
    // Rounded down, so that the right edge never ends up outside by a fraction.
    return Math.max(8, measured !== undefined && measured > 112 ? Math.floor(width - measured) : width - 112);
  };
  let moved = false;
  const inside = Object.entries(positions).map(([toolsetId, position]) => {
    const x = Math.min(maxXOf(toolsetId), Math.max(8, position.x));
    const y = Math.min(maxY, Math.max(44, position.y));
    if (x === position.x && y === position.y) return [toolsetId, position] as const;
    moved = true;
    return [toolsetId, { x, y }] as const;
  });
  return moved ? Object.fromEntries(inside) : positions;
}

/**
 * The panels in `measuredWidths`, and only those, pulled back as `toolbarPositionsInWindow` does: for a panel that
 * has just opened. The others stay where they are, even where a drag left them. The same object when none moves.
 */
export function openedPanelPositionsInWindow(
  positions: ToolbarPositions, width: number, height: number, measuredWidths: Readonly<Record<string, number>>
): ToolbarPositions {
  const opened = Object.fromEntries(Object.entries(positions).filter(([toolsetId]) => toolsetId in measuredWidths));
  const pulled = toolbarPositionsInWindow(opened, width, height, measuredWidths);
  return pulled === opened ? positions : { ...positions, ...pulled };
}

/**
 * How wide the page shows each floating panel, by toolset id, for the panels on it (all, or those in `only`). Main
 * is left out: it is scaled to the window, not measured. A panel with no width yet is left out too.
 */
export function measuredPanelWidths(root: ParentNode, only?: ReadonlySet<string>): Record<string, number> {
  const widths: Record<string, number> = {};
  for (const panel of root.querySelectorAll<HTMLElement>('[data-floating-palette="web-preview"][data-toolset-id]')) {
    const toolsetId = panel.dataset.toolsetId!;
    const width = panel.getBoundingClientRect().width;
    if (toolsetId !== MAIN_TOOLSET_ID && width > 0 && (!only || only.has(toolsetId))) widths[toolsetId] = width;
  }
  return widths;
}

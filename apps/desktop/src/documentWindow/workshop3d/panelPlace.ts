export interface Workshop3dPanelPoint { x: number; y: number }

export const WORKSHOP3D_PANEL_WIDTH = 232;
/** About the browser panel's height with every control shown. */
export const WORKSHOP3D_PANEL_HEIGHT = 610;
const MARGIN = 8;

/**
 * First opens beside the work, then stays where the user left it. Wholly in the window where it fits, going no higher
 * than the canvas's top: a window too low for it keeps it below the menu and toolbar, and its body scrolls (App.css
 * holds it to the window's height).
 */
export function firstWorkshop3dPanelPlace(): Workshop3dPanelPoint {
  const view = document.querySelector(".canvas-region")?.getBoundingClientRect();
  const right = Math.min((view?.right ?? window.innerWidth) - WORKSHOP3D_PANEL_WIDTH - 24,
    window.innerWidth - WORKSHOP3D_PANEL_WIDTH - MARGIN);
  const canvasTop = view?.top ?? 0;
  const top = Math.max(canvasTop, Math.min(canvasTop + 40, window.innerHeight - WORKSHOP3D_PANEL_HEIGHT - MARGIN));
  return draggedWorkshop3dPanelPlace({ x: right, y: top }, 0, 0);
}

/** Keeps the title and Close control reachable, including after a window resize. */
export function draggedWorkshop3dPanelPlace(
  from: Workshop3dPanelPoint, dx: number, dy: number
): Workshop3dPanelPoint {
  return {
    x: Math.min(Math.max(from.x + dx, MARGIN), Math.max(MARGIN, window.innerWidth - WORKSHOP3D_PANEL_WIDTH - MARGIN)),
    y: Math.min(Math.max(from.y + dy, MARGIN), Math.max(MARGIN, window.innerHeight - Math.min(WORKSHOP3D_PANEL_HEIGHT, 120)))
  };
}

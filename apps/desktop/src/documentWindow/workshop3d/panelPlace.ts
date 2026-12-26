export interface Workshop3dPanelPoint { x: number; y: number }

export const WORKSHOP3D_PANEL_WIDTH = 232;
const PANEL_HEIGHT = 610;

/** First opens beside the work, then stays where the user left it. */
export function firstWorkshop3dPanelPlace(): Workshop3dPanelPoint {
  const view = document.querySelector(".canvas-region")?.getBoundingClientRect();
  const right = (view?.right ?? window.innerWidth) - WORKSHOP3D_PANEL_WIDTH - 24;
  return draggedWorkshop3dPanelPlace({ x: right, y: (view?.top ?? 0) + 40 }, 0, 0);
}

/** Keeps the title and Close control reachable, including after a window resize. */
export function draggedWorkshop3dPanelPlace(
  from: Workshop3dPanelPoint, dx: number, dy: number
): Workshop3dPanelPoint {
  return {
    x: Math.min(Math.max(from.x + dx, 8), Math.max(8, window.innerWidth - WORKSHOP3D_PANEL_WIDTH - 8)),
    y: Math.min(Math.max(from.y + dy, 8), Math.max(8, window.innerHeight - Math.min(PANEL_HEIGHT, 120)))
  };
}

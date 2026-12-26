import type { DesktopToolsetRegistry } from "../toolsets";
import type { PalettePosition } from "./types/canvasTypes";
import { WEB_DEMO } from "../webDemo/flag";

export function updateVisibleToolsets(current: ReadonlySet<string>, toolsetId: string, visible: boolean): Set<string> {
  const next = new Set(current);
  if (visible) {
    next.add(toolsetId);
  } else {
    next.delete(toolsetId);
  }

  return next;
}

export const TOOLSET_STAGGER_STEP_PX = 18;

// Registry-order index used to stagger a palette's first-ever placement. Shared by the native window
// geometry (toolsetWindowGeometry) and the in-window web-palette default so the two can't silently
// diverge on how they stagger (only their base anchor differs).
export function toolsetStaggerIndex(toolsetId: string, registry: DesktopToolsetRegistry): number {
  return Math.max(0, registry.listToolsets().findIndex((toolset) => toolset.id === toolsetId));
}

export function createDefaultToolsetPositions(registry: DesktopToolsetRegistry): Record<string, PalettePosition> {
  return Object.fromEntries(
    registry.listToolsets().map((toolset, index) => [
      toolset.id,
      // The demo's Main toolbar is wide: it starts at the left edge, below the ruler.
      WEB_DEMO && toolset.id === "core.main" ? { x: 8, y: 104 } : { x: 34 + index * TOOLSET_STAGGER_STEP_PX, y: 116 + index * TOOLSET_STAGGER_STEP_PX }
    ])
  );
}

export function defaultToolsetPosition(toolsetId: string, registry: DesktopToolsetRegistry): PalettePosition {
  if (WEB_DEMO && toolsetId === "core.main") return { x: 8, y: 104 };
  const offset = toolsetStaggerIndex(toolsetId, registry) * TOOLSET_STAGGER_STEP_PX;
  return { x: 34 + offset, y: 116 + offset };
}

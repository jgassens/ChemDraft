import type { CSSProperties } from "react";
import {
  desktopToolsetRegistry,
  initialToolsetWindowSize,
  type DesktopToolsetDefinition,
  type ToolbarPaletteItemModel
} from "./toolsets";

const DRAWN_STRUCTURE_SETTINGS_ID = "core.drawnStructureSettings";

export function webFloatingPaletteStyle(
  toolset: DesktopToolsetDefinition,
  itemGroups: readonly (readonly ToolbarPaletteItemModel[])[],
  position: Readonly<{ x: number; y: number }>
): CSSProperties {
  const fixedWidthToolset = toolset.id === DRAWN_STRUCTURE_SETTINGS_ID
    ? toolset
    : toolset.clonedFromToolsetId === DRAWN_STRUCTURE_SETTINGS_ID
      ? desktopToolsetRegistry.require(DRAWN_STRUCTURE_SETTINGS_ID)
      : undefined;
  return {
    "--palette-x": `${position.x}px`,
    "--palette-y": `${position.y}px`,
    ...(fixedWidthToolset ? {
      "--palette-width": `${initialToolsetWindowSize(fixedWidthToolset, itemGroups).width}px`
    } : {})
  } as CSSProperties;
}

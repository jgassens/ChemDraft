import type {
  PluginCanvasOverlayContribution,
  PluginLinkedFigureBond,
  PluginLinkedFigureStructure,
  PluginPanelReport
} from "@chemdraft/plugin-api";

/**
 * A `linkedFigure` bond as the host draws it. `dative` is host-only: the app sets it when it puts a
 * report's structure back on the drawn positions (reportStructureGeometry.ts) and the bond was drawn
 * as a dative (coordination) bond, which a V2000 molfile hands to a plugin as plain single.
 */
export interface HostLinkedFigureBond extends PluginLinkedFigureBond {
  dative?: boolean;
  bondStyle?: "bold" | "wedge" | "hashed" | "wavy";
  stereo?: "either";
  doubleBondSide?: "left" | "right" | "center";
}

/** Display stereo proven against the drawing the report was predicted from. */
export interface DocumentBondStyle {
  from: number;
  to: number;
  bondStyle?: HostLinkedFigureBond["bondStyle"];
  stereo?: "either";
  doubleBondSide?: HostLinkedFigureBond["doubleBondSide"];
}

export interface NmrFigureHover {
  figureKey: string | null;
  peakId: string | null;
  atomIndex: number | null;
}

export function withDocumentBondStyles(
  structure: HostLinkedFigureStructure,
  styles: readonly DocumentBondStyle[]
): HostLinkedFigureStructure {
  const byPair = new Map(styles.map((style) => [[style.from, style.to].sort((a, b) => a - b).join(":"), style] as const));
  let changed = false;
  const bonds = structure.bonds.map((bond) => {
    const style = byPair.get([bond.from, bond.to].sort((a, b) => a - b).join(":"));
    if (!style) return bond;
    changed = true;
    return {
      ...bond,
      from: style.from,
      to: style.to,
      ...(style.bondStyle ? { bondStyle: style.bondStyle } : {}),
      ...(style.stereo ? { stereo: style.stereo } : {}),
      ...(style.doubleBondSide ? { doubleBondSide: style.doubleBondSide } : {})
    };
  });
  return changed ? { ...structure, bonds } : structure;
}

/** A `linkedFigure` structure whose bonds may carry the host-only dative flag. */
export interface HostLinkedFigureStructure extends PluginLinkedFigureStructure {
  bonds: HostLinkedFigureBond[];
}

/**
 * Desktop-owned view state for a contributed panel. Plugins never provide UI components; they push a
 * declarative {@link PluginPanelReport}, and the desktop renders it. `title` and `commandId` are
 * resolved from the plugin's manifest panel contribution so the desktop can draw chrome (heading,
 * "Run again") without the plugin describing chrome.
 */
export interface OpenPluginPanel {
  pluginId: string;
  panelId: string;
  title: string;
  preferredWindowSize?: { width: number; height: number };
  report: PluginPanelReport;
  /** From the panel contribution; enables a host-rendered "Run again" action when present. */
  commandId?: string;
  openedAt: string;
}

/** A controlled runtime diagnostic (e.g. a report for an unknown panel) surfaced instead of crashing. */
export interface PluginDiagnostic {
  code: string;
  message: string;
  at: string;
}

/** A declarative overlay paired with its owning plugin. Statuses are keyed by overlay id. */
export interface RegisteredCanvasOverlay {
  pluginId: string;
  overlay: PluginCanvasOverlayContribution;
}

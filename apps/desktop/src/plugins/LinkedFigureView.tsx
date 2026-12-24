import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  annotationBondLines,
  annotationFrame,
  estimateAnnotationTextWidth,
  fixedTextAnnotationWidth,
  layoutAtomAnnotationLabels,
  routeAtomAnnotationLeaders
} from "@chemdraft/layout-engine";

import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";

import type { HostLinkedFigureStructure } from "./types";
import {
  clamp,
  drawSpectrumForExport,
  formatNucleus,
  formatObserveFrequency,
  plotWidthOf,
  REPORT_TEXT_SIZE_PX,
  screenSpectrumGeometry,
  SpectrumDrawing,
  type SpectrumDrawingProps
} from "./LinkedFigureSpectrum";
import { FALLBACK_FIGURE_WIDTH, useFigureWidths, useRestedValue, WIDTH_PROBE_CLASS } from "./linkedFigureWidth";

import {
  copySpectrumToClipboard,
  exportSpectrumFigure,
  observeFrequencyMHz,
  saveTextFile,
  spectrumComparisonLabels,
  spectrumPeaksForMode,
  spectrumToJcampDx,
  standaloneSpectrumSvg,
  type SaveTextFileResult,
  type SpectrumFigureFormat,
  type SpectrumComparisonMode
} from "./spectrumExport";
import { isDesktopRuntime } from "../window-manager";
import { listenCurrentWindowEvent } from "../window-manager/tauriEvents";
import { listenPanelDeactivation } from "./pluginPanelInputFocus";

export { createSpectrumEnvelope, sampleStyledEnvelope } from "./LinkedFigureSpectrum";

const fullSizeRestorers = new Set<() => Promise<void>>();

/** The panel must restore its remembered frame before notifying the owner or hiding. */
export async function restoreLinkedFigureWindowFrame(): Promise<void> {
  await Promise.all([...fullSizeRestorers].map((restore) => restore()));
}

/**
 * Core-owned interactive figure for the `linkedFigure` panel section (ADR-0015). The plugin ships
 * only data (peaks + chemistry-agnostic geometry); this component owns all rendering and interaction:
 * a zoom/pan spectrum and a 2D structure annotated with per-atom shifts, cross-highlighting on hover
 * (hover a peak → its atoms light up; hover an atom → its peak lights up). No plugin script runs.
 */
export interface LinkedFigureViewProps {
  spectrum: PluginLinkedFigureSpectrum;
  /** Plugin geometry; a bond the host flagged `dative` draws dashed. */
  structure?: HostLinkedFigureStructure;
  /** Initial rendering field (MHz). */
  defaultSpectrometerMHz?: number;
  /** Initial comparison display mode. */
  defaultComparisonMode?: SpectrumComparisonMode;
}

/** Figure sizes from which Full size computes the window it asks for. */
const FULL_SIZE_SPECTRUM = { width: 680, height: 240 };
const FULL_SIZE_STRUCTURE = { width: 340, height: 260 };

/** A structure layout slower than this waits for the end of a resize. */
const SLOW_LAYOUT_MS = 12;

interface AtomShiftLabelPart {
  label: string;
  variant: "primary" | "alternative";
}

export function LinkedFigureView({
  spectrum,
  structure,
  defaultSpectrometerMHz = DEFAULT_SPECTROMETER_MHZ,
  defaultComparisonMode = "primary"
}: LinkedFigureViewProps) {
  const reversed = spectrum.reversed ?? true;
  const [protonFrequencyMHz, setProtonFrequencyMHz] = useState(
    Number.isFinite(defaultSpectrometerMHz) && defaultSpectrometerMHz > 0 ? defaultSpectrometerMHz : DEFAULT_SPECTROMETER_MHZ
  );
  const [comparisonMode, setComparisonMode] = useState<SpectrumComparisonMode>(defaultComparisonMode);
  const hasAlternative = spectrum.peaks.some((peak) => Number.isFinite(peak.alternativePpm));
  const supportsComparison = spectrum.comparison !== undefined || hasAlternative;
  const effectiveComparisonMode: SpectrumComparisonMode = hasAlternative ? comparisonMode : "primary";
  const comparison = spectrumComparisonLabels(spectrum);
  const alternativeSuffix = comparison.alternativeMarker ?? ` (${comparison.alternativeLabel})`;
  const effectiveDomain = useMemo(() => effectiveSpectrumDomain(spectrum), [spectrum]);
  const domainSpan = Math.max(1e-6, effectiveDomain.max - effectiveDomain.min);
  const observeMHz = observeFrequencyMHz(spectrum.nucleus, protonFrequencyMHz);
  const renderPeaks = useMemo(
    () => spectrumPeaksForMode(spectrum.peaks, effectiveComparisonMode)
      .filter((peak) => Number.isFinite(peak.ppm) && Number.isFinite(peak.intensity)),
    [spectrum.peaks, effectiveComparisonMode]
  );
  const spectrumIdentity = useMemo(() => spectrumViewportIdentity(spectrum), [spectrum]);

  const [view, setView] = useState(effectiveDomain);
  const [viewSpectrumIdentity, setViewSpectrumIdentity] = useState(spectrumIdentity);
  const [hoverPeakId, setHoverPeakId] = useState<string | null>(null);
  const [hoverAtomIndex, setHoverAtomIndex] = useState<number | null>(null);
  const spectrumRef = useRef<SVGSVGElement | null>(null);
  const [showFull, setShowFull] = useState(false);
  const [fullSizeBusy, setFullSizeBusy] = useState(false);
  const [fullSizeNotice, setFullSizeNotice] = useState<string | null>(null);
  const fullSizeTaskRef = useRef<Promise<void>>(Promise.resolve());
  const fullSizeListenerRef = useRef<Promise<void>>(Promise.resolve());
  const fullSizeEventRevisionRef = useRef(0);
  const fullSizeButtonRef = useRef<HTMLButtonElement | null>(null);
  const fullSizeWasOpenRef = useRef(false);
  const dragRef = useRef<number | null>(null);
  const pendingPanRef = useRef(0);
  const panFrameRef = useRef<number | null>(null);
  const spectrumBoxRef = useRef<HTMLDivElement | null>(null);
  const structureBoxRef = useRef<HTMLDivElement | null>(null);
  // Full size draws the figure again in its portal, in other boxes.
  const widths = useFigureWidths(spectrumBoxRef, structureBoxRef, `${showFull} ${structure !== undefined}`);
  const spectrumWidth = widths?.spectrum;
  const geometry = useMemo(() => screenSpectrumGeometry(spectrumWidth ?? FALLBACK_FIGURE_WIDTH), [spectrumWidth]);
  const plotWidth = plotWidthOf(geometry);

  // Reset for a genuinely different spectrum even when it happens to use the same domain. An
  // identical re-run has the same value fingerprint and intentionally preserves the user's zoom.
  // This render-time state adjustment prevents a one-frame flash through the previous viewport.
  if (viewSpectrumIdentity !== spectrumIdentity) {
    setViewSpectrumIdentity(spectrumIdentity);
    setView(effectiveDomain);
    const nextComparisonMode = hasAlternative ? defaultComparisonMode : "primary";
    if (comparisonMode !== nextComparisonMode) setComparisonMode(nextComparisonMode);
  }

  // Cross-highlight maps: which peaks reference each atom, and which shift labels an atom carries.
  const atomToPeakIds = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const peak of spectrum.peaks) {
      for (const atom of peak.atomIndices) {
        const list = map.get(atom) ?? [];
        list.push(peak.id);
        map.set(atom, list);
      }
    }
    return map;
  }, [spectrum.peaks]);

  const atomShift = useMemo(() => {
    const map = new Map<number, AtomShiftLabelPart[]>();
    for (const peak of renderPeaks) {
      const label = peak.variant === "alternative" ? `${peak.label}${alternativeSuffix}` : peak.label;
      for (const atom of peak.atomIndices) {
        const labels = map.get(atom) ?? [];
        labels.push({ label, variant: peak.variant });
        map.set(atom, labels);
      }
    }
    return map;
  }, [alternativeSuffix, renderPeaks]);

  const activePeakIds = useMemo(() => {
    const set = new Set<string>();
    if (hoverPeakId) set.add(hoverPeakId);
    if (hoverAtomIndex !== null) {
      for (const id of atomToPeakIds.get(hoverAtomIndex) ?? []) set.add(id);
    }
    return set;
  }, [hoverPeakId, hoverAtomIndex, atomToPeakIds]);

  const activeAtoms = useMemo(() => {
    const set = new Set<number>();
    if (hoverAtomIndex !== null) set.add(hoverAtomIndex);
    if (hoverPeakId) {
      const peak = spectrum.peaks.find((candidate) => candidate.id === hoverPeakId);
      for (const atom of peak?.atomIndices ?? []) set.add(atom);
    }
    return set;
  }, [hoverPeakId, hoverAtomIndex, spectrum.peaks]);

  // ---- zoom / pan (viewport is a ppm window; a resize leaves it alone) ------------------------
  const zoomAround = (svgX: number, deltaY: number): void => {
    setView((prev) => {
      const span = prev.max - prev.min;
      const minSpan = Math.max(0.05, domainSpan / 800);
      const nextSpan = clamp(span * Math.exp(deltaY * 0.0015), minSpan, domainSpan);
      const t = clamp((svgX - geometry.margin.left) / plotWidth, 0, 1);
      const cursorPpm = prev.min + (reversed ? 1 - t : t) * span;
      const rel = (cursorPpm - prev.min) / (span || 1);
      const min = cursorPpm - rel * nextSpan;
      return clampWindow(min, min + nextSpan, effectiveDomain);
    });
  };

  const zoomByButton = (direction: "in" | "out"): void =>
    zoomAround(geometry.margin.left + plotWidth / 2, direction === "in" ? -120 : 120);

  // Pan the viewport by a fraction of the plot's width; shared by drag and horizontal scroll.
  const panByFraction = (fraction: number): void => {
    setView((prev) => {
      const span = prev.max - prev.min;
      const shift = span * fraction * (reversed ? 1 : -1);
      return clampWindow(prev.min + shift, prev.max + shift, effectiveDomain);
    });
  };

  // Pointer events can arrive substantially faster than a display refresh. Coalesce their
  // movements so the expensive envelope resampling happens no more than once per animation frame.
  const schedulePan = (fraction: number): void => {
    pendingPanRef.current += fraction;
    if (panFrameRef.current !== null) return;
    const applyPendingPan = (): void => {
      panFrameRef.current = null;
      const pending = pendingPanRef.current;
      pendingPanRef.current = 0;
      if (pending !== 0) panByFraction(pending);
    };
    if (typeof window.requestAnimationFrame === "function") {
      panFrameRef.current = window.requestAnimationFrame(applyPendingPan);
    } else {
      applyPendingPan();
    }
  };

  useEffect(
    () => () => {
      if (panFrameRef.current !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(panFrameRef.current);
      }
    },
    []
  );

  useEffect(() => {
    const svg = spectrumRef.current;
    if (!svg) return undefined;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      // A two-finger horizontal swipe (deltaX dominant) pans left/right; vertical scroll/pinch zooms.
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        panByFraction((-event.deltaX / rect.width) * (geometry.width / plotWidth));
      } else {
        zoomAround(((event.clientX - rect.left) / rect.width) * geometry.width, event.deltaY);
      }
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reversed, domainSpan, effectiveDomain.min, effectiveDomain.max, showFull, widths !== undefined, geometry]);

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>): void => {
    dragRef.current = event.clientX;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>): void => {
    if (dragRef.current === null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const moved = ((event.clientX - dragRef.current) / rect.width) * (geometry.width / plotWidth);
    dragRef.current = event.clientX;
    schedulePan(moved);
  };
  const endDrag = (): void => {
    dragRef.current = null;
  };

  const drawing: SpectrumDrawingProps = {
    nucleus: spectrum.nucleus, peaks: renderPeaks, view, reversed, observeMHz, alternativeSuffix, activePeakIds,
    note: `Height = predicted equivalent nuclei (not experimental integration)${
      renderPeaks.some((peak) => peak.estimated) ? " · gray dashed = rule-estimated" : ""
    }${effectiveComparisonMode === "both" && hasAlternative ? ` · dashed orange = ${comparison.alternativeLabel}` : ""}`
  };
  // The copied or saved figure has its own size, whatever the width of the figure on the screen.
  const exportedSvg = (): string => standaloneSpectrumSvg(
    drawSpectrumForExport(drawing), comparison.alternativeLabel,
    supportsComparison ? comparison.primaryLabel : undefined, spectrum.peaks
  );

  const [copied, setCopied] = useState(false);
  const [exportStatus, setExportStatus] = useState<SaveTextFileResult | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportMenuIndex, setExportMenuIndex] = useState(0);
  const exportMenuId = useId();
  const exportButtonRef = useRef<HTMLButtonElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const exportWasBusyRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);
  const exportStatusTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
      if (exportStatusTimerRef.current !== null) {
        window.clearTimeout(exportStatusTimerRef.current);
        exportStatusTimerRef.current = null;
      }
    };
  }, []);
  useEffect(() => {
    if (!exportBusy && exportWasBusyRef.current) exportButtonRef.current?.focus();
    exportWasBusyRef.current = exportBusy;
  }, [exportBusy]);
  const onCopy = (): void => {
    // Copy PNG and SVG image flavors for document and vector editors.
    void copySpectrumToClipboard(exportedSvg()).then((result) => {
      if (!mountedRef.current) return;
      if (result !== "none") {
        setCopied(true);
        if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopied(false);
        }, 1400);
      }
    });
  };
  const onExport = async (format: SpectrumFigureFormat | "jdx"): Promise<void> => {
    if (exportBusy) return;
    setExportMenuOpen(false);
    setExportBusy(true);
    setExportStatus(null);
    try {
      const result = format === "jdx"
        ? await saveTextFile(`predicted-${spectrum.nucleus}-nmr.jdx`, spectrumToJcampDx(spectrum, {
            title: `Predicted ${formatNucleus(spectrum.nucleus)} NMR`,
            protonFrequencyMHz,
            comparisonMode: effectiveComparisonMode
          }), {
            title: "Export spectrum (JCAMP-DX)",
            formatLabel: "JCAMP-DX",
            extensions: ["jdx", "dx"],
            mimeType: "chemical/x-jcamp-dx"
          })
        : await exportSpectrumFigure(format, exportedSvg(), spectrum.nucleus);
      if (mountedRef.current) setExportStatus(result);
    } catch {
      if (mountedRef.current) setExportStatus("failed");
    } finally {
      if (mountedRef.current) {
        setExportBusy(false);
        if (exportStatusTimerRef.current !== null) window.clearTimeout(exportStatusTimerRef.current);
        exportStatusTimerRef.current = window.setTimeout(() => {
          exportStatusTimerRef.current = null;
          setExportStatus(null);
        }, 1800);
      }
    }
  };

  const restoreFrame = useCallback(async (): Promise<void> => {
    await fullSizeTaskRef.current;
    if (isDesktopRuntime()) {
      const { invoke } = await import("@tauri-apps/api/core");
      const status = await invoke<{ enabled: boolean }>("set_plugin_panel_full_size", {
        enabled: false, width: 0, height: 0
      });
      setShowFull(status.enabled);
    }
  }, []);
  const leaveFullSize = useCallback(async (): Promise<void> => {
    setFullSizeBusy(true);
    try {
      await restoreFrame();
      setShowFull(false);
      setFullSizeNotice(null);
    } catch {
      setFullSizeNotice("Could not restore the panel's previous size and position. Try leaving full size again.");
    } finally {
      setFullSizeBusy(false);
    }
  }, [restoreFrame]);

  const enterFullSize = (): void => {
    if (fullSizeBusy) return;
    setExportMenuOpen(false);
    setFullSizeNotice(null);
    setShowFull(true);
    if (!isDesktopRuntime()) return;
    setFullSizeBusy(true);
    fullSizeTaskRef.current = (async () => {
      try {
        await fullSizeListenerRef.current;
        const { invoke } = await import("@tauri-apps/api/core");
        const revision = fullSizeEventRevisionRef.current;
        const status = await invoke<{ enabled: boolean }>("set_plugin_panel_full_size", {
          enabled: true,
          width: (FULL_SIZE_SPECTRUM.width + (structure ? FULL_SIZE_STRUCTURE.width : 0)) * 2 + 32,
          height: Math.max(FULL_SIZE_SPECTRUM.height, structure ? FULL_SIZE_STRUCTURE.height : 0) * 2 + 180
        });
        if (revision === fullSizeEventRevisionRef.current) setShowFull(status.enabled);
      } catch {
        // Restricted/web hosts still get the whole panel rather than an inset modal box.
        setFullSizeNotice("Window enlargement is unavailable. The figure fills this panel.");
      } finally {
        setFullSizeBusy(false);
      }
    })();
  };

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    fullSizeListenerRef.current = listenCurrentWindowEvent<{ enabled: boolean }>("chemdraft://plugin-panel-full-size", ({ payload }) => {
      if (disposed) return;
      fullSizeEventRevisionRef.current++;
      if (!payload.enabled) {
        setShowFull(false);
        setExportMenuOpen(false);
        setFullSizeNotice(null);
      }
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch((error: unknown) => console.error("Could not observe panel full size:", error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const restoreBeforeClose = async (): Promise<void> => {
      try {
        await restoreFrame();
      } catch (error) {
        setFullSizeNotice("Could not restore the panel's previous size and position. Try closing it again.");
        throw error;
      }
      setShowFull(false);
      setExportMenuOpen(false);
    };
    fullSizeRestorers.add(restoreBeforeClose);
    return () => {
      fullSizeRestorers.delete(restoreBeforeClose);
      void restoreFrame().catch(() => undefined);
    };
  }, [restoreFrame]);

  useEffect(() => {
    if (showFull || fullSizeWasOpenRef.current) fullSizeButtonRef.current?.focus();
    fullSizeWasOpenRef.current = showFull;
  }, [showFull, fullSizeBusy]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    exportMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && !exportMenuRef.current?.contains(event.target)
        && !exportButtonRef.current?.contains(event.target)) setExportMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    const unlisten = listenPanelDeactivation(() => setExportMenuOpen(false));
    return () => {
      unlisten();
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [exportMenuOpen]);

  useEffect(() => {
    if (!showFull && !exportMenuOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      if (exportMenuOpen) {
        const items = [...exportMenuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []];
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : event.key === "ArrowDown" || event.key === "ArrowRight" ? (index + 1) % items.length
          : event.key === "ArrowUp" || event.key === "ArrowLeft" ? (index < 0 ? items.length - 1
            : (index + items.length - 1) % items.length) : null;
        if (next !== null) {
          event.preventDefault();
          event.stopPropagation();
          setExportMenuIndex(next);
          items[next]?.focus();
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          (items[index] ?? items[exportMenuIndex])?.click();
          return;
        }
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (exportMenuOpen) {
        event.stopPropagation();
        setExportMenuOpen(false);
        exportButtonRef.current?.focus();
      } else {
        void leaveFullSize();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [showFull, exportMenuOpen, exportMenuIndex, leaveFullSize]);

  const zoomed = view.max - view.min < domainSpan - 1e-6;

  const layoutCostRef = useRef(0);
  const structureWidth = widths?.structure;
  const wantedLayoutWidth = useMemo(
    () => (structure && structureWidth !== undefined
      ? fixedTextAnnotationWidth({ ...annotatedStructure(structure, atomShift), width: structureWidth, fixedFontSize: REPORT_TEXT_SIZE_PX })
      : undefined),
    [structure, atomShift, structureWidth]
  );
  // Few structures are slow to lay out. Those keep their drawing while the window's edge moves.
  const layoutWidth = useRestedValue(wantedLayoutWidth, widths?.resizing === true && layoutCostRef.current > SLOW_LAYOUT_MS);
  const layout = useMemo(() => {
    if (!structure || layoutWidth === undefined) return undefined;
    const start = performance.now();
    const result = layoutStructure(structure, atomShift, spectrum.nucleus === "13C", layoutWidth);
    layoutCostRef.current = performance.now() - start;
    return result;
  }, [structure, atomShift, spectrum.nucleus, layoutWidth]);
  const frame = useMemo(
    () => (layout ? annotationFrame({ ...layout.extents, width: structureWidth ?? layoutWidth ?? 0, minHeight: LEAST_STRUCTURE_HEIGHT }) : undefined),
    [layout, structureWidth, layoutWidth]
  );

  // Per-atom estimation quality uses the same tiers as the table (high→good, low/est→rough).
  const atomQuality = useMemo(() => {
    const map = new Map<number, "good" | "medium" | "rough">();
    for (const peak of spectrum.peaks) {
      const quality = peak.estimated
        ? "rough"
        : peak.confidence === "high"
          ? "good"
          : peak.confidence === "medium"
            ? "medium"
            : peak.confidence === "low"
              ? "rough"
              : undefined;
      if (!quality) continue;
      for (const atom of peak.atomIndices) map.set(atom, quality);
    }
    return map;
  }, [spectrum.peaks]);
  const hasQuality = atomQuality.size > 0;

  const figure = (
    <div className={`lf-root${showFull ? " is-fullscreen" : ""}`}>
      <div className="lf-toolbar">
        <span className="lf-axis-name">{formatNucleus(spectrum.nucleus)}</span>
        <div className="lf-toolbar-actions">
          <button type="button" className="lf-btn" aria-label="Zoom out" onClick={() => zoomByButton("out")}>
            −
          </button>
          <button type="button" className="lf-btn" aria-label="Zoom in" onClick={() => zoomByButton("in")}>
            +
          </button>
          <button
            type="button"
            className="lf-btn"
            disabled={!zoomed}
            title={zoomed ? "Show the whole spectrum" : "The whole spectrum is already visible"}
            onClick={() => setView(effectiveDomain)}
          >
            Reset
          </button>
          <span className="lf-toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="lf-btn"
            onClick={onCopy}
            title="Copy the spectrum (image for Word/docs, SVG for vector editors)"
          >
            {copied ? "Copied" : "Copy"}
          </button>
          <button
            type="button"
            className="lf-btn"
            ref={exportButtonRef}
            aria-haspopup="menu"
            aria-expanded={exportMenuOpen}
            aria-controls={exportMenuOpen ? exportMenuId : undefined}
            disabled={exportBusy}
            onClick={() => {
              setExportMenuIndex(0);
              setExportMenuOpen((open) => !open);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                event.stopPropagation();
                setExportMenuIndex(0);
                setExportMenuOpen(true);
              }
            }}
            title={exportBusy ? "Saving the spectrum" : "Export spectrum as JCAMP-DX, PNG, SVG or PDF"}
          >
            {exportBusy ? "Exporting…" : exportStatus === "saved" ? "Exported"
              : exportStatus === "failed" ? "Export failed" : "Export"}
          </button>
          <button
            type="button"
            ref={fullSizeButtonRef}
            className={`lf-btn${showFull ? " lf-modal-close" : ""}`}
            onClick={() => showFull ? void leaveFullSize() : enterFullSize()}
            disabled={fullSizeBusy}
            title={fullSizeBusy ? "Updating the panel's size and position"
              : showFull ? "Restore the previous panel size and position" : "Open an enlarged spectrum"}
            aria-label={showFull ? "Close full-size spectrum" : undefined}
          >
            {showFull ? "Exit full size" : "Full size"}
          </button>
        </div>
      </div>

      {exportMenuOpen ? (
        <div
          id={exportMenuId}
          ref={exportMenuRef}
          className="lf-export-menu"
          role="menu"
          data-plugin-panel-input-menu="true"
          aria-label="Export spectrum"
          aria-orientation="horizontal"
        >
          {([["jdx", "JCAMP-DX (.jdx)"], ["png", "PNG"], ["svg", "SVG"], ["pdf", "PDF"]] as const).map(([format, label], index) => (
            <button
              key={format}
              type="button"
              className="lf-btn"
              role="menuitem"
              tabIndex={exportMenuIndex === index ? 0 : -1}
              onFocus={() => setExportMenuIndex(index)}
              style={exportMenuIndex === index ? {
                // Mouse-opened menus cannot rely on the webview's :focus-visible heuristic.
                outline: "2px solid var(--cd-accent)",
                outlineOffset: 2,
                background: "var(--cd-accent-soft)",
                color: "var(--cd-accent-text)"
              } : undefined}
              onClick={() => void onExport(format)}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {exportStatus ? <span className="lf-status" role="status">{exportStatus === "saved" ? "Spectrum saved."
        : exportStatus === "cancelled" ? "Export canceled." : "Spectrum export failed."}</span> : null}
      {fullSizeNotice ? <span className="lf-status" role="status">{fullSizeNotice}</span> : null}

      <div className="lf-meta">
        {spectrum.solvent ? <span>Solvent: {spectrum.solvent}</span> : null}
        <label className="lf-meta-field">
          Proton-rated field
          <select
            className="lf-select"
            value={protonFrequencyMHz}
            onChange={(event) => setProtonFrequencyMHz(Number(event.target.value))}
            title="Instrument field stated at the proton frequency; linewidth and J spacing use the actual observed-nucleus frequency"
          >
            {SPECTROMETER_FIELDS_MHZ.map((mhz) => (
              <option key={mhz} value={mhz}>
                {mhz} MHz ¹H
              </option>
            ))}
          </select>
        </label>
        {observeMHz === undefined ? null : (
          <span className="lf-observe-frequency">
            Observe {formatNucleus(spectrum.nucleus)}: {formatObserveFrequency(observeMHz)} MHz
          </span>
        )}
        {supportsComparison ? (
          <label className="lf-meta-field">
            Shift comparison
            <select
              className="lf-select"
              value={effectiveComparisonMode}
              disabled={!hasAlternative}
              onChange={(event) => setComparisonMode(event.target.value as SpectrumComparisonMode)}
              title={
                hasAlternative
                  ? `Selected peaks have an applicable ${comparison.alternativeLabel} comparison. Prefer the ${comparison.primaryLabel} prediction, or show both.`
                  : `No chemically applicable ${comparison.alternativeLabel} values are available for this spectrum.`
              }
            >
              {hasAlternative ? (
                <>
                  <option value="primary">Prefer {comparison.primaryLabel}</option>
                  <option value="both">
                    Show both
                    {comparison.alternativeMarker
                      ? ` (${comparison.alternativeMarker} = ${comparison.alternativeLabel})`
                      : ` (${comparison.alternativeLabel})`}
                  </option>
                </>
              ) : (
                <option value="primary">
                  {comparison.primaryLabel} only — {comparison.alternativeLabel} not applicable
                </option>
              )}
            </select>
          </label>
        ) : null}
      </div>

      <div className="lf-figures">
        <div ref={spectrumBoxRef} className="lf-spectrum-box">
          <div className={WIDTH_PROBE_CLASS} aria-hidden="true" />
          <p className="lf-spectrum-note">{drawing.note}</p>
          {widths ? <SpectrumDrawing {...drawing} geometry={geometry} interaction={{
            svgRef: spectrumRef, onHoverPeak: setHoverPeakId, onPointerDown, onPointerMove, onPointerEnd: endDrag
          }} /> : null}
        </div>

        {structure ? <div ref={structureBoxRef} className="lf-structure-box">
          <div className={WIDTH_PROBE_CLASS} aria-hidden="true" />
          {layout && frame ? (
          <svg className="lf-structure" width={frame.width} height={frame.height}
            viewBox={`${frame.x} ${frame.y} ${frame.width} ${frame.height}`} role="img" aria-label="Predicted structure with shifts">
            {layout.leaders.map((leader) => (
              <polyline key={leader.index} className="lf-label-leader"
                points={leader.points.map(point => `${point.x},${point.y}`).join(" ")}
                fill="none" stroke="#8a8f98" strokeWidth={0.6} pointerEvents="none" />
            ))}
            {layout.bonds.map((bond, index) => (
              <g className={bond.dash ? "lf-bond is-dative" : "lf-bond"} key={`b${index}`}>
                {bond.lines.map((line, lineIndex) => (
                  <line key={lineIndex} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} strokeDasharray={bond.dash}
                    strokeDashoffset={bond.dashOffset} />
                ))}
              </g>
            ))}
            {layout.atoms.map((atom) => {
              const active = activeAtoms.has(atom.index);
              const shift = atomShift.get(atom.index);
              const annotation = layout.labelByIndex.get(atom.index);
              const isHetero = atom.element !== "C";
              const scale = vertexScale(atom, layout);
              return (
                <g
                  key={`a${atom.index}`}
                  className={active ? "lf-atom is-active" : "lf-atom"}
                  data-atom-index={atom.index}
                  onMouseEnter={() => setHoverAtomIndex(atom.index)}
                  onMouseLeave={() => setHoverAtomIndex(null)}
                >
                  {active ? <circle className="lf-atom-halo" cx={atom.sx} cy={atom.sy} r={12 * scale} /> : null}
                  {isHetero ? (
                    <>
                      <circle className="lf-atom-bg" cx={atom.sx} cy={atom.sy} r={ATOM_BACKGROUND_RADIUS * scale} />
                      <text className="lf-atom-label" x={atom.sx} y={atom.sy} style={{ fontSize: layout.atomFontSize }} textAnchor="middle" dominantBaseline="central">
                        {atom.element}
                      </text>
                    </>
                  ) : null}
                  {shift && annotation ? (
                    <>
                      <rect className="lf-label-background" x={annotation.x} y={annotation.y}
                        width={annotation.width} height={annotation.height} fill="#fff" pointerEvents="none" />
                      {annotation.lines.map((line, lineIndex) => (
                        <text
                          key={lineIndex}
                          className={`lf-shift-label${atomQuality.has(atom.index) ? ` is-${atomQuality.get(atom.index)}` : ""}`}
                          x={annotation.x}
                          y={annotation.y + layout.labelFontSize * (1 + lineIndex * 1.25)}
                          style={{ fontSize: layout.labelFontSize, fontFamily: "Arial, Helvetica, sans-serif" }}
                          textLength={line.width}
                          lengthAdjust="spacingAndGlyphs"
                          textAnchor="start"
                        >
                          {shift.slice(line.start, line.end).map((part, index) => (
                            <tspan
                              key={`${part.variant}-${part.label}-${index}`}
                              className={part.variant === "alternative" ? "lf-shift-alternative" : undefined}
                            >
                              {index > 0 ? " / " : ""}
                              {part.label}
                            </tspan>
                          ))}
                        </text>
                      ))}
                    </>
                  ) : null}
                  {/* Transparent hover target covering the vertex. */}
                  <circle className="lf-hit" cx={atom.sx} cy={atom.sy} r={HOVER_RADIUS * scale} />
                </g>
              );
            })}
          </svg>
        ) : null}</div> : null}
      </div>

      {hasQuality ? (
        <div className="lf-legend" aria-hidden="true">
          <span>
            Shift label color = {spectrum.comparison ? comparison.primaryLabel : "prediction"} confidence:
          </span>
          <span className="lf-legend-item is-good">good</span>
          <span className="lf-legend-item is-medium">medium</span>
          <span className="lf-legend-item is-rough">rough</span>
        </div>
      ) : null}
    </div>
  );

  if (!showFull) {
    return figure;
  }

  return createPortal(
    <div className="lf-modal" role="region" aria-label="Full-size spectrum"
      style={{ top: document.querySelector(".plugin-panel-window-title")?.getBoundingClientRect().bottom ?? 0 }}>
      {figure}
    </div>,
    document.body
  );
}

interface LaidOutAtom {
  index: number;
  element: string;
  sx: number;
  sy: number;
}
interface LaidOutBond {
  lines: { x1: number; y1: number; x2: number; y2: number }[];
  /** SVG dash pattern of a dative bond, drawn as one dashed line; undefined for any other bond. */
  dash?: string;
  /** Moves the dash pattern to start where the first atom's label background ends. */
  dashOffset?: number;
}

/** Radius at full scale of the opaque disc behind a heteroatom label; it covers the bond's end. */
const ATOM_BACKGROUND_RADIUS = 8;

/** Radius at full scale of the area around an atom that answers to the pointer. */
const HOVER_RADIUS = 13;
const LEAST_STRUCTURE_HEIGHT = 120;

/** Scale of the halo, background and hover area of an atom: an atom letter keeps its size, and what
 * lies around it too, while those of a bare vertex shrink with short bonds. */
function vertexScale(atom: { element: string }, layout: { atomFontSize: number; fitScale: number }): number {
  return atom.element === "C" ? layout.fitScale : layout.atomFontSize / 15;
}

function annotatedStructure(structure: HostLinkedFigureStructure, shifts: ReadonlyMap<number, AtomShiftLabelPart[]>) {
  return {
    atoms: structure.atoms.map((atom) => {
      const annotationParts = shifts.get(atom.index)?.map((part) => part.label);
      return { ...atom, annotationParts, annotation: annotationParts?.join(" / ") };
    }),
    bonds: structure.bonds
  };
}

/** Lay out declarative structure geometry with the shared annotation layout, its text at the one
 * size of the report. */
function layoutStructure(
  structure: HostLinkedFigureStructure,
  shifts: ReadonlyMap<number, AtomShiftLabelPart[]>,
  routeLeaders: boolean,
  width: number
) {
  const placement = layoutAtomAnnotationLabels({
    ...annotatedStructure(structure, shifts), width, fixedFontSize: REPORT_TEXT_SIZE_PX
  });
  const atoms: LaidOutAtom[] = placement.atoms.map((atom) => ({
    index: atom.index, element: atom.element, sx: atom.x, sy: atom.y
  }));
  const byIndex = new Map(atoms.map((atom) => [atom.index, atom]));
  const bonds: LaidOutBond[] = structure.bonds.flatMap((bond) => {
    const a = byIndex.get(bond.from);
    const b = byIndex.get(bond.to);
    if (!a || !b) return [];
    const lines = annotationBondLines({ x: a.sx, y: a.sy }, { x: b.sx, y: b.sy }, bond.dative ? 1 : bond.order, placement.fitScale);
    if (!bond.dative) return [{ lines }];
    const covered = (atom: LaidOutAtom) => atom.element === "C" ? 0 : ATOM_BACKGROUND_RADIUS * vertexScale(atom, placement);
    return [{ lines, ...dativeDash(lines[0], placement.fitScale, covered(a), covered(b)) }];
  });
  const labelByIndex = new Map(placement.labels.map((label) => {
    const parts = shifts.get(label.index) ?? [];
    // The first and last part of each line, in one pass however many parts there are.
    const runs = new Map<number, { start: number; end: number }>();
    label.partLines.forEach((line, index) => {
      const run = runs.get(line);
      if (run) run.end = index + 1;
      else runs.set(line, { start: index, end: index + 1 });
    });
    const lines = [...runs.values()].map(({ start, end }) => {
      const text = parts.slice(start, end).map((part) => part.label).join(" / ");
      return { start, end, width: estimateAnnotationTextWidth(text, placement.labelFontSize) };
    });
    return [label.index, { ...label, lines }] as const;
  }));
  const routedLeaders = routeLeaders ? routeAtomAnnotationLeaders({
    ...placement, bonds: structure.bonds, bondLines: bonds.flatMap(bond => bond.lines)
  }) : undefined;
  for (const leader of routedLeaders ?? []) Object.assign(labelByIndex.get(leader.index)!, leader.label);
  const leaders = routedLeaders ?? placement.labels.map(label => ({
    index: label.index,
    points: [
      { x: byIndex.get(label.index)!.sx, y: byIndex.get(label.index)!.sy },
      { x: label.leaderX, y: label.leaderY }
    ]
  }));
  // Relocated labels and all detours belong to the frame, so a valid route is never clipped.
  const extents = {
    points: leaders.flatMap((leader) => leader.points),
    boxes: [...labelByIndex.values(), ...placement.atoms.map((atom) => {
      const half = Math.max(HOVER_RADIUS * vertexScale(atom, placement),
        atom.element === "C" ? 0 : estimateAnnotationTextWidth(atom.element, placement.atomFontSize) / 2);
      return { x: atom.x - half, y: atom.y - half, width: half * 2, height: half * 2 };
    })]
  };
  return { ...placement, atoms, bonds, labelByIndex, leaders, extents };
}

/**
 * A dative bond's dash pattern: scaled with the figure like the bond gaps (3 units at full scale),
 * and fitted to the part of the line left visible between the label backgrounds at its ends
 * (`start` and `end` long), starting at the first one's edge. At most a sixth of that part, and
 * never so long that two dashes do not fit, so even a short bond shows at least two.
 */
function dativeDash(line: { x1: number; y1: number; x2: number; y2: number } | undefined, fitScale: number,
  start: number, end: number): { dash: string; dashOffset?: number } {
  const length = line ? Math.hypot(line.x2 - line.x1, line.y2 - line.y1) : 0;
  const round = (value: number) => Math.round(value * 100) / 100;
  const visible = length - start - end;
  if (!(visible >= 0.1)) {
    // Nothing useful is visible: the whole line's pattern, as drawn without backgrounds.
    const dash = Math.max(0.3, Math.min(3 * fitScale, length / 6));
    return { dash: `${round(dash)} ${round(dash * 0.8)}` };
  }
  // Two dashes and the gap between them take 2.8 dashes.
  const dash = round(Math.max(Math.min(0.3, visible / 2.8), Math.min(3 * fitScale, visible / 6)));
  const gap = round(dash * 0.8);
  const period = dash + gap;
  return { dash: `${dash} ${gap}`, ...(start > 0 && { dashOffset: round((period - start % period) % period) }) };
}

/** Selectable rendering fields. J is field-independent in Hz; the field sets the ppm spacing (J/MHz). */
const SPECTROMETER_FIELDS_MHZ = [300, 400, 500, 600, 700, 800, 900, 1000] as const;
const DEFAULT_SPECTROMETER_MHZ = 300;

function clampWindow(min: number, max: number, domain: { min: number; max: number }): { min: number; max: number } {
  const span = max - min;
  if (min < domain.min) return { min: domain.min, max: domain.min + span };
  if (max > domain.max) return { min: domain.max - span, max: domain.max };
  return { min, max };
}

/** A schema-valid alternative can fall outside the plugin's suggested domain. Expand only the side
 * that needs it, with a small label-safe pad, so no selected peak is permanently culled. */
function effectiveSpectrumDomain(spectrum: PluginLinkedFigureSpectrum): { min: number; max: number } {
  const domainMin = Number.isFinite(spectrum.domain.min) ? spectrum.domain.min : 0;
  const domainMax = Number.isFinite(spectrum.domain.max) ? spectrum.domain.max : Math.max(1, domainMin + 1);
  let rawMin = domainMin;
  let rawMax = domainMax;
  for (const peak of spectrum.peaks) {
    for (const ppm of [peak.ppm, peak.alternativePpm]) {
      if (ppm === undefined || !Number.isFinite(ppm)) continue;
      rawMin = Math.min(rawMin, ppm);
      rawMax = Math.max(rawMax, ppm);
    }
  }
  const span = Math.max(1e-6, rawMax - rawMin);
  const pad = Math.max(0.01, span * 0.025);
  const min = rawMin < domainMin ? rawMin - pad : domainMin;
  const max = rawMax > domainMax ? rawMax + pad : domainMax;
  return Number.isFinite(min) && Number.isFinite(max) && Number.isFinite(max - min) && max > min
    ? { min, max } : { min: 0, max: 1 };
}

/** Value fingerprint used only for viewport continuity: identical reruns preserve zoom, while a new
 * prediction resets even if its nominal ppm bounds happen to match the previous one. */
function spectrumViewportIdentity(spectrum: PluginLinkedFigureSpectrum): string {
  return JSON.stringify([
    spectrum.nucleus,
    spectrum.domain.min,
    spectrum.domain.max,
    spectrum.reversed ?? true,
    spectrum.comparison,
    spectrum.peaks.map((peak) => [
      peak.id,
      peak.ppm,
      peak.alternativePpm,
      peak.intensity,
      peak.label,
      peak.atomIndices,
      peak.couplings,
      peak.confidence,
      peak.estimated
    ])
  ]);
}

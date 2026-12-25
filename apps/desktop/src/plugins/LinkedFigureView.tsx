import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";

import { withDocumentBondStyles, type DocumentBondStyle, type HostLinkedFigureStructure, type NmrFigureHover } from "./types";
import {
  clamp,
  drawNmrSpectrumAtExportSize,
  drawSpectrumForExport,
  formatNucleus,
  formatObserveFrequency,
  peakText,
  plotWidthOf,
  screenSpectrumGeometry,
  SpectrumDrawing,
  type SpectrumDrawingProps
} from "./LinkedFigureSpectrum";
import { FALLBACK_FIGURE_WIDTH, useFigureWidths, useRestedValue, WIDTH_PROBE_CLASS } from "./linkedFigureWidth";
import {
  layoutStructure,
  structureFrame,
  structureLayoutWidth,
  StructureDrawing,
  type AtomShiftLabelPart,
  type StructureLayoutOptions
} from "./linkedFigureStructure";
import { NmrFigureLayout } from "./NmrFigureLayout";
import { NmrSelect } from "./NmrSelect";
import { spectrumRoom, useFigureParts } from "./nmr/useFigureParts";
import { useNucleusChoice, type NucleusSwitchProps } from "./nmr/useNucleusChoice";
import { NucleusMenu, NucleusProblem } from "./NucleusMenu";
import { useNmrFigureShape } from "./nmrFigureWidth";
import { certainHydrogenCounts } from "./nmrHydrogens";
import {
  confidenceTier,
  isUnlabeledPeak,
  NMR_ROOMY_STRIP_TOP_PAD_PX,
  NMR_STRIP_TOP_PAD_PX,
  NMR_STRUCTURE_ATOM_SIZE_PX,
  NMR_STRUCTURE_SHIFT_SIZE_PX,
  predictedLineParts,
  SHOW_BAR_WORDS_WHEN_WIDE,
  stripLabelParts,
  stripLabelText,
  switchingLine
} from "./nmrLook";
import { nmrSpectrumGeometry } from "./nmrSpectrumGeometry";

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
import { copyNmrSpectrum } from "./nmrSpectrumCopy";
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
  /** Called with the comparison mode the reader chooses. */
  onComparisonChange?: (mode: SpectrumComparisonMode) => void;
  /** Draws the figure in the NMR Prediction window's look (`NmrFigureLayout`). */
  look?: NmrFigureLook;
  /** The hydrogens each atom carries, by atom index, where the caller is certain of them (the NMR look only); every
   * atom whose letters are drawn shows its count. Without it the figure uses what its own peaks state, on O, N, S and
   * P only (`certainHydrogenCounts`). */
  hydrogenCounts?: ReadonlyMap<number, number>;
  /** The text of the atoms the user typed as a label, by atom index, written as typed (`StructureLayoutOptions.typedLabels`). */
  typedLabels?: ReadonlyMap<number, string>;
  /** Display stereo proven against the drawing this report was predicted from (the NMR look only). */
  bondStyles?: readonly DocumentBondStyle[];
  /** The splitting each peak's label says, by peak id, as the report's Shifts table names it (the NMR look only). */
  splitNames?: ReadonlyMap<string, string>;
  /** The figure's key in the NMR report's one hover value, shared with its Shifts rows. */
  figureKey?: string;
  figureHover?: NmrFigureHover;
  onFigureHover?: (hover: NmrFigureHover) => void;
  /** The note of the copied and exported picture stays on one line, however long it is. */
  oneLineNote?: boolean;
}

/** What the NMR Prediction window's look says about one figure beside its data. */
export interface NmrFigureLook {
  /** The nucleus menu of the top row; without one the nucleus name stands there as text. */
  nucleusSwitch?: NucleusSwitchProps;
  title?: string;
  /** The title says more than the nucleus, so it is a visible line. */
  titleSaysMore?: boolean;
  /** A short title note shown in the Predicted line. */
  titleNote?: string;
  /** A line with the ranges of estimates that the report states nowhere else. */
  ranges?: string;
  /** The Shifts section names the method of each shift. */
  shiftsNameMethods?: boolean;
}

/** Figure sizes from which Full size computes the window it asks for. */
const FULL_SIZE_SPECTRUM = { width: 680, height: 240 };
const FULL_SIZE_STRUCTURE = { width: 340, height: 260 };

/** A structure layout slower than this waits for the end of a resize. */
const SLOW_LAYOUT_MS = 12;

export function LinkedFigureView({
  spectrum,
  structure: reportedStructure,
  defaultSpectrometerMHz,
  defaultComparisonMode = "primary",
  onComparisonChange,
  look,
  hydrogenCounts,
  typedLabels,
  bondStyles,
  splitNames,
  figureKey,
  figureHover,
  onFigureHover,
  oneLineNote = false
}: LinkedFigureViewProps) {
  const nmr = look !== undefined;
  const bondStyleKey = nmr && bondStyles ? JSON.stringify(bondStyles) : undefined;
  const structure = useMemo(() => {
    if (!reportedStructure || bondStyleKey === undefined) return reportedStructure;
    return withDocumentBondStyles(reportedStructure, JSON.parse(bondStyleKey) as DocumentBondStyle[]);
  }, [reportedStructure, bondStyleKey]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [showFull, setShowFull] = useState(false);
  const nucleusChoice = useNucleusChoice(look?.nucleusSwitch);
  const nucleusSelectRef = useRef<HTMLSelectElement | null>(null);
  const shape = useNmrFigureShape(rootRef, nmr, showFull ? "full" : "panel");
  const reversed = spectrum.reversed ?? true;
  const [protonFrequencyMHz, setProtonFrequencyMHz] = useState(
    defaultSpectrometerMHz !== undefined && Number.isFinite(defaultSpectrometerMHz) && defaultSpectrometerMHz > 0
      ? defaultSpectrometerMHz : nmr ? NMR_DEFAULT_SPECTROMETER_MHZ : DEFAULT_SPECTROMETER_MHZ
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
  const [internalPeakId, setInternalPeakId] = useState<string | null>(null);
  const [internalAtomIndex, setInternalAtomIndex] = useState<number | null>(null);
  const ownHover = figureHover?.figureKey === figureKey ? figureHover : undefined;
  const hoverPeakId = figureHover ? ownHover?.peakId ?? null : internalPeakId;
  const hoverAtomIndex = figureHover ? ownHover?.atomIndex ?? null : internalAtomIndex;
  const setHoverPeakId = (peakId: string | null): void => {
    if (figureHover) onFigureHover?.({ figureKey: figureKey ?? null, peakId, atomIndex: null });
    else setInternalPeakId(peakId);
  };
  const setHoverAtomIndex = (atomIndex: number | null): void => {
    if (figureHover) onFigureHover?.({ figureKey: figureKey ?? null, peakId: null, atomIndex });
    else setInternalAtomIndex(atomIndex);
  };
  const spectrumRef = useRef<SVGSVGElement | null>(null);
  const [fullSizeBusy, setFullSizeBusy] = useState(false);
  const [fullSizeNotice, setFullSizeNotice] = useState<string | null>(null);
  const fullSizeTaskRef = useRef<Promise<void>>(Promise.resolve());
  const fullSizeListenerRef = useRef<Promise<void>>(Promise.resolve());
  const fullSizeEventRevisionRef = useRef(0);
  const fullSizeButtonRef = useRef<HTMLButtonElement | null>(null);
  const coveredReportRef = useRef<HTMLElement | null>(null);
  const fullSizeWasOpenRef = useRef(false);
  const dragRef = useRef<number | null>(null);
  const pendingPanRef = useRef(0);
  const panFrameRef = useRef<number | null>(null);
  const spectrumBoxRef = useRef<HTMLDivElement | null>(null);
  const structureBoxRef = useRef<HTMLDivElement | null>(null);
  // Full size draws the figure again in its portal, in other boxes, and the wide layout divides its box in two.
  const figurePlace = `${showFull} ${structure !== undefined} ${nmr} ${shape.wide}`;
  const widths = useFigureWidths(spectrumBoxRef, structureBoxRef, figurePlace);
  const spectrumWidth = widths?.spectrum;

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
      const text = peakText(peak, alternativeSuffix, nmr);
      // In the NMR look, a line of a multiplet that carries no label of its own says nothing beside the atom either.
      if (nmr && isUnlabeledPeak(text)) continue;
      // The NMR look writes "4.2 est." for "est. 4.2 (1.8 to 10.4)"; the range stands in the Shifts table.
      const label = nmr ? stripLabelText(text, peak.estimated === true) : text;
      for (const atom of peak.atomIndices) {
        const labels = map.get(atom) ?? [];
        labels.push({ label, variant: peak.variant });
        map.set(atom, labels);
      }
    }
    if (nmr) {
      // The parts of one label that are all estimates say "est." once, at the end: "1.52 / 1.32 est.".
      for (const parts of map.values()) {
        if (parts.length > 1 && parts.every((part) => stripLabelParts(part.label, false).estimated && /^\S+ est\.$/.test(part.label))) {
          parts.forEach((part, index) => { if (index < parts.length - 1) part.label = part.label.replace(/ est\.$/, ""); });
        }
      }
    }
    return map;
  }, [alternativeSuffix, renderPeaks, nmr]);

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

  const layoutCostRef = useRef(0);
  const structureWidth = widths?.structure;
  const hydrogens = useMemo(
    () => (nmr ? (hydrogenCounts ?? certainHydrogenCounts(spectrum, structure)) : undefined),
    [nmr, hydrogenCounts, spectrum, structure]
  );
  const layoutOptions = useMemo((): StructureLayoutOptions => (nmr
    ? { fontSize: NMR_STRUCTURE_ATOM_SIZE_PX, shiftFontSize: NMR_STRUCTURE_SHIFT_SIZE_PX, allowUpright: true, besideAtoms: true, ...(hydrogens ? { hydrogens } : {}), ...(typedLabels ? { typedLabels } : {}) }
    : {}), [nmr, hydrogens, typedLabels]);
  const wantedLayoutWidth = useMemo(
    () => (structure && structureWidth !== undefined ? structureLayoutWidth(structure, atomShift, structureWidth, layoutOptions) : undefined),
    [structure, atomShift, structureWidth, layoutOptions]
  );
  // Few structures are slow to lay out. Those keep their drawing while the window's edge moves.
  const layoutWidth = useRestedValue(wantedLayoutWidth, widths?.resizing === true && layoutCostRef.current > SLOW_LAYOUT_MS);
  const layout = useMemo(() => {
    if (!structure || layoutWidth === undefined) return undefined;
    const start = performance.now();
    const result = layoutStructure(structure, atomShift, spectrum.nucleus === "13C", layoutWidth, layoutOptions);
    layoutCostRef.current = performance.now() - start;
    return result;
  }, [structure, atomShift, spectrum.nucleus, layoutWidth, layoutOptions]);
  const frame = useMemo(
    () => (layout ? structureFrame(layout, structureWidth ?? layoutWidth ?? 0) : undefined),
    [layout, structureWidth, layoutWidth]
  );

  // Per-atom estimation quality uses the same tiers as the table (high→good, low/est→rough).
  const atomQuality = useMemo(() => {
    const map = new Map<number, "good" | "medium" | "rough">();
    for (const peak of spectrum.peaks) {
      const quality = confidenceTier(peak);
      if (!quality) continue;
      for (const atom of peak.atomIndices) map.set(atom, quality);
    }
    return map;
  }, [spectrum.peaks]);
  const hasQuality = atomQuality.size > 0;

  // In the NMR look the spectrum may grow beside a taller structure and to fill the screen in Full size. The room comes
  // from the structure's drawing and the parts around it, whose heights no spectrum changes.
  const parts = useFigureParts(rootRef, nmr, `${figurePlace} ${hasQuality}`);
  const room = useMemo(() => spectrumRoom(parts, shape.wide, structure ? (frame?.height ?? 0) : undefined, !showFull),
    [parts, shape.wide, structure, frame?.height, showFull]);
  const geometry = useMemo(
    () => (nmr ? nmrSpectrumGeometry(spectrumWidth ?? FALLBACK_FIGURE_WIDTH, true, room, shape.roomy ? NMR_ROOMY_STRIP_TOP_PAD_PX : NMR_STRIP_TOP_PAD_PX)
      : screenSpectrumGeometry(spectrumWidth ?? FALLBACK_FIGURE_WIDTH)),
    [nmr, spectrumWidth, room, shape.roomy]
  );
  const plotWidth = plotWidthOf(geometry);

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
    ...(nmr && splitNames ? { splitNames } : {}),
    note: `Height = predicted equivalent nuclei (not experimental integration)${
      effectiveComparisonMode === "both" && hasAlternative ? ` · dashed orange = ${comparison.alternativeLabel}` : ""}`
  };
  // The copied or saved figure has its own size, whatever the width of the figure on the screen. A figure in the NMR
  // look is drawn in that look; every other figure keeps its usual picture.
  const exportedSvg = (): string => standaloneSpectrumSvg(
    nmr ? drawNmrSpectrumAtExportSize(drawing) : drawSpectrumForExport(drawing), comparison.alternativeLabel,
    supportsComparison ? comparison.primaryLabel : undefined, spectrum.peaks, !oneLineNote
  );

  // The status and the number of the attempt that produced it travel together, so the live region's key changes with
  // every result even when two failures land in one render.
  const [copyResult, setCopyResult] = useState<{ status: "copied" | "failed"; attempt: number } | null>(null);
  const copyStatus = copyResult?.status ?? null;
  const [exportStatus, setExportStatus] = useState<SaveTextFileResult | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportMenuIndex, setExportMenuIndex] = useState(0);
  const exportMenuId = useId();
  const exportButtonRef = useRef<HTMLButtonElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const exportWasBusyRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);
  const copyRevisionRef = useRef(0);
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
    const revision = ++copyRevisionRef.current;
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    setCopyResult(null);
    const finish = (result: string): void => {
      if (!mountedRef.current || revision !== copyRevisionRef.current) return;
      setCopyResult({ status: result === "none" ? "failed" : "copied", attempt: revision });
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopyResult(null);
      }, 1400);
    };
    try {
      // A figure in the NMR look is also copied as ChemDraft objects, for a paste into ChemDraft; others as the picture alone.
      const copy = nmr
        ? copyNmrSpectrum(drawing, { alternativeLabel: comparison.alternativeLabel, primaryLabel: supportsComparison ? comparison.primaryLabel : undefined,
          peaks: spectrum.peaks, wrapNote: !oneLineNote })
        : { svg: exportedSvg(), selectionText: undefined };
      void copySpectrumToClipboard(copy.svg, undefined, copy.selectionText).then(finish, () => finish("none"));
    } catch {
      finish("none");
    }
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
    coveredReportRef.current = rootRef.current?.closest<HTMLElement>(".plugin-panel-content") ?? null;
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

  useLayoutEffect(() => {
    const coveredReport = coveredReportRef.current;
    if (!showFull || !coveredReport) return;
    const wasInert = coveredReport.hasAttribute("inert");
    coveredReport.setAttribute("inert", "");
    return () => {
      if (!wasInert) coveredReport.removeAttribute("inert");
    };
  }, [showFull, spectrum]);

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

  const copyButton = (className: string) => (
    <>
    <button
      type="button"
      className={className}
      onClick={onCopy}
      title="Copy the spectrum (image for Word/docs, SVG for vector editors)"
    >
      {copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Copy failed" : "Copy"}
    </button>
    <span className="visually-hidden" aria-live="polite">{copyResult && <span key={copyResult.attempt}>{copyStatus === "copied" ? "Copied" : "Copy failed"}</span>}</span>
    </>
  );
  const exportButton = (className: string) => (
    <button
      type="button"
      className={className}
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
  );
  const fullSizeButton = (className: string) => (
    <button
      type="button"
      ref={fullSizeButtonRef}
      className={`${className}${showFull ? " lf-modal-close" : ""}`}
      onClick={() => showFull ? void leaveFullSize() : enterFullSize()}
      disabled={fullSizeBusy}
      title={fullSizeBusy ? "Updating the panel's size and position"
        : showFull ? "Restore the previous panel size and position" : "Open an enlarged spectrum"}
      aria-label={showFull ? "Close full-size spectrum" : undefined}
    >
      {showFull ? "Exit full size" : "Full size"}
    </button>
  );
  const exportMenu = exportMenuOpen ? (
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
          className={nmr ? "nmr-btn" : "lf-btn"}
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
  ) : null;
  const exportStatusLine = exportStatus ? <span className="lf-status" role="status">{exportStatus === "saved" ? "Spectrum saved."
    : exportStatus === "cancelled" ? "Export canceled." : "Spectrum export failed."}</span> : null;
  const fullSizeLine = fullSizeNotice ? <span className="lf-status" role="status">{fullSizeNotice}</span> : null;
  const fieldOptions = nmr ? NMR_SPECTROMETER_FIELDS_MHZ : SPECTROMETER_FIELDS_MHZ;
  const comparisonOptions = hasAlternative ? (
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
  );
  // The bar of the NMR look has one line, so its menu says it short; `comparisonTitle` and the line under the
  // spectrum say what the other value is and how it is marked.
  const shortComparisonOptions = hasAlternative ? (
    <>
      <option value="primary">Prefer {comparison.primaryLabel}</option>
      <option value="both">Show both</option>
    </>
  ) : <option value="primary">{comparison.primaryLabel} only</option>;
  const fieldTitle = "Instrument field stated at the proton frequency; linewidth and J spacing use the actual observed-nucleus frequency";
  const comparisonTitle = hasAlternative
    ? `Selected peaks have an applicable ${comparison.alternativeLabel} comparison. Prefer the ${comparison.primaryLabel} prediction, or show both.`
    : `No chemically applicable ${comparison.alternativeLabel} values are available for this spectrum.`;
  const chooseComparison = (mode: SpectrumComparisonMode): void => {
    setComparisonMode(mode);
    onComparisonChange?.(mode);
  };
  const spectrumSvg = widths ? <SpectrumDrawing {...drawing} geometry={geometry} interaction={{
    svgRef: spectrumRef, onHoverPeak: setHoverPeakId, onPointerDown, onPointerMove, onPointerEnd: endDrag
  }} /> : null;
  const structureSvg = layout && frame ? (
    <StructureDrawing layout={layout} frame={frame} atomShift={atomShift} atomQuality={atomQuality} activeAtoms={activeAtoms}
      onHoverAtom={setHoverAtomIndex} {...(nmr ? { shiftFontSize: NMR_STRUCTURE_SHIFT_SIZE_PX } : {})} />
  ) : null;

  const figure = look ? (
    <NmrFigureLayout
      rootRef={rootRef}
      shape={shape}
      fullscreen={showFull}
      label={look.title}
      showLabel={look.titleSaysMore === true}
      menu={nucleusChoice ? <NucleusMenu choice={nucleusChoice} selectRef={nucleusSelectRef} /> : <span className="nmr-nucleus-name">{formatNucleus(spectrum.nucleus)} NMR</span>}
      actions={<>{copyButton("nmr-btn")}{exportButton("nmr-btn")}{fullSizeButton("nmr-btn")}</>}
      floating={<>{exportMenu}{exportStatus === "failed" ? null : exportStatusLine}</>}
      problems={(
        <>
          {nucleusChoice?.problem ? (
            <NucleusProblem text={nucleusChoice.problem} onClose={() => {
              nucleusChoice.dismissProblem();
              nucleusSelectRef.current?.focus();
            }} />
          ) : null}
          {exportStatus === "failed" ? exportStatusLine : null}
          {fullSizeLine}
        </>
      )}
      switching={nucleusChoice && nucleusChoice.shown !== spectrum.nucleus
        ? `${switchingLine(formatNucleus(spectrum.nucleus), formatNucleus(nucleusChoice.shown))}${look.titleNote ? ` (${look.titleNote})` : ""}` : undefined}
      predicted={predictedLineParts(spectrum.solvent, spectrum.nucleus, observeMHz === undefined ? undefined : formatObserveFrequency(observeMHz), look.titleNote)}
      reset={zoomed ? (
        <button type="button" className="nmr-btn nmr-reset" title="Show the whole spectrum" onClick={() => setView(effectiveDomain)}>Reset</button>
      ) : null}
      spectrumBoxRef={spectrumBoxRef}
      spectrum={spectrumSvg}
      notes={(
        <>
          {effectiveComparisonMode === "both" && hasAlternative ? (
            <p className="nmr-compare-note">
              Solid: the values shown{look.shiftsNameMethods ? " (method of each in Shifts)" : ""} · dashed orange
              {comparison.alternativeMarker ? `, marked ${comparison.alternativeMarker}` : ""}: {comparison.alternativeLabel}
            </p>
          ) : null}
          {look.ranges ? <p className="nmr-compare-note nmr-ranges">{look.ranges}</p> : null}
        </>
      )}
      bar={(
        <div className="nmr-bar" role="group" aria-label="Spectrum settings">
          <span className="nmr-bar-field">
            {shape.wide && SHOW_BAR_WORDS_WHEN_WIDE ? <span className="nmr-bar-word" aria-hidden="true">Field</span> : null}
            <NmrSelect aria-label="Field strength" title={fieldTitle} value={protonFrequencyMHz}
              onChange={(event) => setProtonFrequencyMHz(Number(event.target.value))}>
              {fieldOptions.map((mhz) => <option key={mhz} value={mhz}>{mhz} MHz</option>)}
            </NmrSelect>
          </span>
          {supportsComparison ? (
            <span className="nmr-bar-field nmr-bar-values">
              {shape.wide && SHOW_BAR_WORDS_WHEN_WIDE ? <span className="nmr-bar-word" aria-hidden="true">Values</span> : null}
              <NmrSelect aria-label="Values" title={comparisonTitle} value={effectiveComparisonMode} disabled={!hasAlternative}
                onChange={(event) => chooseComparison(event.target.value as SpectrumComparisonMode)}>
                <optgroup label="Values">{shortComparisonOptions}</optgroup>
              </NmrSelect>
            </span>
          ) : null}
          <span className="nmr-bar-zoom">
            <button type="button" className="nmr-btn" aria-label="Zoom out" onClick={() => zoomByButton("out")}>−</button>
            <button type="button" className="nmr-btn" aria-label="Zoom in" onClick={() => zoomByButton("in")}>+</button>
          </span>
        </div>
      )}
      structureBoxRef={structureBoxRef}
      structure={structureSvg}
      hasStructure={structure !== undefined}
      confidenceKey={hasQuality ? (
        <div className="nmr-key" aria-hidden="true">
          <span className="nmr-key-title">Confidence</span>
          <span className="nmr-key-item is-good"><i className="nmr-key-dot" />good</span>
          <span className="nmr-key-item is-medium"><i className="nmr-key-dot" />medium</span>
          <span className="nmr-key-item is-rough"><i className="nmr-key-dot" />rough</span>
        </div>
      ) : null}
    />
  ) : (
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
          {copyButton("lf-btn")}
          {exportButton("lf-btn")}
          {fullSizeButton("lf-btn")}
        </div>
      </div>

      {exportMenu}
      {exportStatusLine}
      {fullSizeLine}

      <div className="lf-meta">
        {spectrum.solvent ? <span>Solvent: {spectrum.solvent}</span> : null}
        <label className="lf-meta-field">
          Proton-rated field
          <select
            className="lf-select"
            value={protonFrequencyMHz}
            onChange={(event) => setProtonFrequencyMHz(Number(event.target.value))}
            title={fieldTitle}
          >
            {fieldOptions.map((mhz) => (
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
              onChange={(event) => chooseComparison(event.target.value as SpectrumComparisonMode)}
              title={comparisonTitle}
            >
              {comparisonOptions}
            </select>
          </label>
        ) : null}
      </div>

      <div className="lf-figures">
        <div ref={spectrumBoxRef} className="lf-spectrum-box">
          <div className={WIDTH_PROBE_CLASS} aria-hidden="true" />
          <p className="lf-spectrum-note">{drawing.note}</p>
          {spectrumSvg}
        </div>

        {structure ? <div ref={structureBoxRef} className="lf-structure-box">
          <div className={WIDTH_PROBE_CLASS} aria-hidden="true" />
          {structureSvg}</div> : null}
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

/** Selectable rendering fields. J is field-independent in Hz; the field sets the ppm spacing (J/MHz). */
const SPECTROMETER_FIELDS_MHZ = [300, 400, 500, 600, 700, 800, 900, 1000] as const;
const DEFAULT_SPECTROMETER_MHZ = 300;
/** The NMR Prediction window starts at a low field, where a splitting shows without zooming in. */
const NMR_SPECTROMETER_FIELDS_MHZ = [100, ...SPECTROMETER_FIELDS_MHZ] as const;
const NMR_DEFAULT_SPECTROMETER_MHZ = 100;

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

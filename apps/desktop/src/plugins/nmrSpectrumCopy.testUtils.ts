import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";

import type { SpectrumDrawingProps } from "./LinkedFigureSpectrum";
import { butanolFigure, carbonFigure } from "./nmrLookFixtures";
import { copyNmrSpectrum } from "./nmrSpectrumCopy";
import { spectrumPeaksForMode } from "./spectrumExport";

/** The spectrum figures the copy tests draw: 2-butanol (proton), and a carbon figure of any number of signals. */
export function butanolSpectrum(alternatives = false): PluginLinkedFigureSpectrum {
  return (butanolFigure({ alternatives }) as unknown as { spectrum: PluginLinkedFigureSpectrum }).spectrum;
}

export function manySignalsSpectrum(count: number): PluginLinkedFigureSpectrum {
  const ppms = Array.from({ length: count }, (_, index) => 5 + index * (190 / count));
  return (carbonFigure(ppms) as unknown as { spectrum: PluginLinkedFigureSpectrum }).spectrum;
}

export function drawingProps(
  spectrum: PluginLinkedFigureSpectrum,
  options: { mode?: "primary" | "both"; view?: { min: number; max: number }; observeMHz?: number; active?: string[] } = {}
): SpectrumDrawingProps {
  const nucleus = spectrum.nucleus;
  return {
    nucleus, peaks: spectrumPeaksForMode(spectrum.peaks, options.mode ?? "primary"),
    view: options.view ?? (nucleus === "13C" ? { min: 0, max: 200 } : { min: 0, max: 5 }), reversed: true,
    observeMHz: options.observeMHz ?? (nucleus === "13C" ? 75 : 300), alternativeSuffix: "ₕ", note: "",
    activePeakIds: new Set(options.active ?? [])
  };
}

/** What the Copy button makes of a spectrum: the picture's SVG and the objects. */
export function copyOf(spectrum: PluginLinkedFigureSpectrum, options: Parameters<typeof drawingProps>[1] = {}) {
  return copyNmrSpectrum(drawingProps(spectrum, options), {
    alternativeLabel: "HOSE lookup", primaryLabel: "GNN", peaks: spectrum.peaks, wrapNote: true
  });
}

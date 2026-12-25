import { objectToFileForm } from "@chemdraft/chem-core";
import type { PluginLinkedFigurePeak } from "@chemdraft/plugin-api";

import { drawNmrSpectrumForCopy, type SpectrumDrawingProps } from "./LinkedFigureSpectrum";
import type { NmrSpectrumBodyProps } from "./NmrSpectrumBody";
import { buildNmrSpectrumSelection, type NmrSpectrumSelection } from "./nmrSpectrumObjects";
import { spectrumNoteLayout, standaloneSpectrumSvg, type SpectrumNoteLayout } from "./spectrumExport";
import { MAX_SPECTRUM_SELECTION_CHARACTERS } from "./spectrumSelectionCheck";

/** What the Copy button of a spectrum in the NMR look puts on the clipboard. */
export interface NmrSpectrumCopy {
  /** The picture, as Copy and Export write it. */
  svg: string;
  /** The same figure as objects in one group, for a paste into ChemDraft; absent when they could not be made. */
  selection?: NmrSpectrumSelection;
  /** The objects as the text of ChemDraft's selection format. */
  selectionText?: string;
}

export interface NmrSpectrumCopyOptions {
  alternativeLabel: string;
  primaryLabel?: string;
  /** The source peaks, which keep the note's disclosure of estimates whatever the view shows. */
  peaks?: readonly PluginLinkedFigurePeak[];
  wrapNote: boolean;
}

/** The note's inputs, worked out from the plan as `standaloneSpectrumSvg` works them out from the drawing. */
function noteOf(plan: NmrSpectrumBodyProps, options: NmrSpectrumCopyOptions): SpectrumNoteLayout {
  const classes = plan.curvePaths.map((piece) => piece.className.split(/\s+/));
  const hasVisibleAlternative = classes.some((names) => names.includes("is-alternative"));
  const hasEstimated = options.peaks
    ? options.peaks.some((peak) => peak.estimated)
    : classes.some((names) => names.includes("is-estimated")) || plan.peaks.some((peak) => peak.inPlot && peak.estimated);
  const hasOtherPrimary = options.peaks
    ? options.peaks.some((peak) => !peak.estimated)
    : classes.some((names) => !names.includes("is-estimated") && !names.includes("is-alternative") && !names.includes("is-active"));
  return spectrumNoteLayout({
    viewBox: [0, 0, plan.geometry.width, plan.plan.height], alternativeLabel: options.alternativeLabel, primaryLabel: options.primaryLabel,
    hasVisibleAlternative, hasEstimated, hasOtherPrimary, wrapNote: options.wrapNote, inNmrLook: true
  });
}

/**
 * Draws the spectrum once, at the size of the copied picture, and makes both the picture and its objects from that
 * drawing. If the objects cannot be made the picture is still there to copy.
 */
export function copyNmrSpectrum(
  props: SpectrumDrawingProps, options: NmrSpectrumCopyOptions, build: typeof buildNmrSpectrumSelection = buildNmrSpectrumSelection
): NmrSpectrumCopy {
  const { svg: drawn, plan } = drawNmrSpectrumForCopy(props);
  const svg = standaloneSpectrumSvg(drawn, options.alternativeLabel, options.primaryLabel, options.peaks, options.wrapNote);
  if (!plan) return { svg };
  try {
    const selection = build(plan, noteOf(plan, options));
    const selectionText = JSON.stringify({ ...selection, objects: selection.objects.map((object) => objectToFileForm(object)) });
    return selectionText.length > MAX_SPECTRUM_SELECTION_CHARACTERS ? { svg } : { svg, selection, selectionText };
  } catch {
    return { svg };
  }
}

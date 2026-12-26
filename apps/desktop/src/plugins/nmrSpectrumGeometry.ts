import type { SpectrumGeometry } from "./LinkedFigureSpectrum";
import { NMR_MOST_STRIP_HEIGHT_PX, NMR_PPM_TEXT_SIZE_PX, NMR_STRIP_LABEL_SIZE_PX, NMR_STRIP_TOP_PAD_PX } from "./nmrLook";

/** What the spectrum of the NMR look needs beyond the usual geometry; its presence selects the look. */
export interface NmrGeometryExtras {
  /** Height of the curves' area, from the bottom of the strip to the baseline. */
  plotHeight: number;
  labelSize: number;
  ppmSize: number;
  /** Room above the highest shift label. */
  topPad: number;
  /** Tallest strip of shift labels, with the zone where its lines bend, for more labels than are always shown. */
  maxStripHeight: number;
  /** Room the whole drawing may grow into. It is never lower than its usual height. */
  room?: SpectrumRoom;
  /** The drawing is a picture to copy or save, not the screen. A picture also names the estimated peaks it leaves
   * without a label, which on the screen a hover shows, and grows at the bottom for those lines. */
  forPicture?: boolean;
}

/** Heights the spectrum's drawing takes up where they are more than its usual one; only the plot grows. */
export interface SpectrumRoom {
  /** The height beside the structure, less the bar and notes below the spectrum. */
  beside?: number;
  /** The height the screen leaves in Full size: taken whole. */
  screen?: number;
}

/** Empty room kept above the tallest peak, so that no curve reaches the lines coming down to it. */
export const NMR_PLOT_HEADROOM = 8;
/** Width of the ppm axis' edge room on both sides. */
const SIDE_MARGIN = 12;
/** Under the axis: the ticks, then the numbers. */
const AXIS_BAND = 40;

/** The spectrum of the NMR look at `width`. The plot is one height, whatever the strip needs above it; the
 * drawing is as tall as strip, plot and numbers together. With `actualSize` one unit is one CSS pixel. */
export function nmrSpectrumGeometry(width: number, actualSize = true, room?: SpectrumRoom, topPad = NMR_STRIP_TOP_PAD_PX): SpectrumGeometry {
  const plotHeight = Math.min(250, Math.max(150, Math.round(122 + width * 0.154)));
  return {
    width,
    // Replaced by the height the strip and the plot come to.
    height: plotHeight + AXIS_BAND,
    margin: { top: 0, right: SIDE_MARGIN, bottom: AXIS_BAND, left: SIDE_MARGIN },
    tickText: { size: NMR_PPM_TEXT_SIZE_PX, y: 27 },
    captionText: { size: NMR_PPM_TEXT_SIZE_PX, y: 0 },
    peakText: { size: NMR_STRIP_LABEL_SIZE_PX },
    labelRows: { first: 0, count: 0 },
    labelGap: 0,
    tickGap: 12,
    actualSize,
    nmr: { plotHeight, labelSize: NMR_STRIP_LABEL_SIZE_PX, ppmSize: NMR_PPM_TEXT_SIZE_PX, topPad, maxStripHeight: NMR_MOST_STRIP_HEIGHT_PX, ...(room ? { room } : {}) }
  };
}

/** The NMR look at the size of the copied and exported picture: what Copy, SVG, PNG and PDF draw for a figure in that look. */
export const NMR_EXPORT_SPECTRUM_GEOMETRY: SpectrumGeometry = (() => {
  const usual = nmrSpectrumGeometry(680, false);
  return { ...usual, nmr: { ...usual.nmr!, forPicture: true } };
})();

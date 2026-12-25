/**
 * The colors, widths and dashes of the spectrum in the NMR window's look, as Copy and Export draw it. The picture's
 * style sheet (`STANDALONE_NMR_SPECTRUM_STYLE`) and the objects a copy makes (`nmrSpectrumObjects`) both read them
 * from here, so the two cannot disagree. The confidence and tick colors are in `nmrLook`.
 */
export const NMR_EXPORT_LOOK = {
  fontFamily: "system-ui,sans-serif",
  axis: { color: "#7f8c86", width: 1 },
  tickLabelColor: "#4d5860",
  tickWidth: 1,
  fill: { color: "#1d7f68", opacity: 0.07 },
  curve: { color: "#1d7f68", width: 1.25, activeColor: "#0f6e5a", join: "round" },
  alternativeCurve: { color: "#b5651d", opacity: 0.72, dash: "5 3" },
  leader: { color: "#9aa2a8", width: 1 },
  label: { color: "#0b5c49", alternativeColor: "#b5651d", estimatedColor: "#687179" },
  omittedNoteColor: "#687179",
  note: { color: "#5b6068", size: 9.5 },
  /** The weight of the number of a shift label, of its splitting, and of the rest. The PDF writer has no weight between. */
  weights: { number: 700, split: 500, rest: 400 }
} as const;

/** A number as the style sheet writes it: no zero before the point. */
export const cssNumber = (value: number): string => String(value).replace(/^0\./, ".");

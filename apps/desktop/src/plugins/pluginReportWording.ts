/**
 * Wording the released NMR prediction plugin (0.5.0) still writes in its reports, and which is no
 * longer true of how the figure is drawn: an estimated peak is now drawn like every other peak (the
 * structure's atom colors carry the GNN tier, and the label's "est." text marks a rule estimate), so
 * the plugin's sentences about muted, italic, dashed or shaded peaks would mislead.
 *
 * The plugin cannot be changed from here, so the renderer swaps exactly these phrases when it draws
 * a figure report. This module can go as soon as a plugin release words these sentences itself.
 *
 * The plugin words this in five places: the legend's sentence about linked peaks, the GNN caption's
 * "Peak shading", the two captions' "muted italic peaks", and the mixed-result sentence of the
 * untitled closing text ("drawn muted/italic in the spectrum").
 *
 * The swap is deliberately narrow. It applies only to reports of the NMR plugin's own id, and only to
 * a whole phrase that matches character for character and is not a part of a longer word ("dashedness"
 * is not "dashed"). Any other text, and any other plugin's text with the same words, is shown unchanged.
 */

/** The id of the NMR prediction plugin; only its reports are reworded. */
export const NMR_PREDICTOR_PLUGIN_ID = "org.chemdraft.nmr.predictor";

/** The one advice of the NMR window's red messages, where its spectrum and the document no longer agree. */
export const RUN_AGAIN_ADVICE = "Select the molecule and click Run again.";

/** Said by the line over the report, by Run again and by the nucleus menu while the spectrum's own document tab is
 * open and another is in front: nothing there can be predicted into this spectrum. */
export const OTHER_TAB_REASON = "Open the document tab this spectrum came from, then try again.";

/** The line over a report whose structure is not the one in front. `runAgain`: whether the window has that button.
 * `otherTab`: the spectrum's own document tab is open and another is in front. */
export function staleReportText(pluginId: string, runAgain: boolean, otherTab = false): string {
  if (pluginId !== NMR_PREDICTOR_PLUGIN_ID) {
    return "This result may be out of date — the structure changed since it was computed. Run again to refresh.";
  }
  if (otherTab) return OTHER_TAB_REASON;
  const text = "This result may be out of date: the structure changed since it was computed.";
  return runAgain ? `${text} ${RUN_AGAIN_ADVICE}` : text;
}

/** Each whole phrase the plugin writes, and what is true now. Order does not matter: none overlaps. */
export const NMR_PREDICTOR_WORDING_REPLACEMENTS: readonly (readonly [from: string, to: string])[] = [
  ["Peak shading follows the GNN tier;", "Atom colors in the structure follow the GNN tier;"],
  ["; muted italic peaks labelled est. mark rule estimates", "; peaks labeled est. mark rule estimates"],
  ["; muted italic peaks labelled est. mark coarse table estimates", "; peaks labeled est. mark coarse table estimates"],
  ["linked peaks are muted/italic and exported SVG sticks are dashed", "estimated peaks are drawn like the others"],
  [
    "rule-estimated shifts are marked ≈ in the table and drawn muted/italic in the spectrum",
    "rule-estimated shifts are marked ≈ in the table and labeled est. in the spectrum"
  ]
];

const WORD_CHARACTER = /[\p{L}\p{N}_]/u;

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One matcher per phrase: the phrase, not preceded or followed by a letter or digit that continues a word. */
const MATCHERS: readonly (readonly [matcher: RegExp, to: string])[] = NMR_PREDICTOR_WORDING_REPLACEMENTS.map(([from, to]) => {
  const before = WORD_CHARACTER.test(from[0]) ? "(?<![\\p{L}\\p{N}_])" : "";
  const after = WORD_CHARACTER.test(from[from.length - 1]) ? "(?![\\p{L}\\p{N}_])" : "";
  return [new RegExp(`${before}${escapeForRegExp(from)}${after}`, "gu"), to] as const;
});

/** `text` with the plugin's outdated phrases replaced, or `text` itself for any other plugin. */
export function reviseReportWording(pluginId: string | undefined, text: string): string {
  if (pluginId !== NMR_PREDICTOR_PLUGIN_ID) return text;
  let revised = text;
  for (const [matcher, to] of MATCHERS) revised = revised.replace(matcher, () => to);
  return revised;
}

/**
 * Wording the released NMR prediction plugin (0.5.0) still writes in its reports, and which is no
 * longer true of how the figure is drawn: an estimated peak is now drawn like every other peak (the
 * structure's atom colors carry the GNN tier, and the label's "est." text marks a rule estimate), so
 * the plugin's sentences about muted, italic, dashed or shaded peaks would mislead.
 *
 * The plugin cannot be changed from here, so the renderer swaps exactly these phrases when it draws
 * a figure report. This module can go as soon as a plugin release words these sentences itself.
 *
 * The swap is deliberately narrow. It applies only to reports of the NMR plugin's own id, and only to
 * a whole phrase that matches character for character. Any other text, and any other plugin's text
 * with the same words, is shown unchanged.
 */

/** The id of the NMR prediction plugin; only its reports are reworded. */
export const NMR_PREDICTOR_PLUGIN_ID = "org.chemdraft.nmr.predictor";

/** Each whole phrase the plugin writes, and what is true now. Order does not matter: none overlaps. */
export const NMR_PREDICTOR_WORDING_REPLACEMENTS: readonly (readonly [from: string, to: string])[] = [
  ["Peak shading follows the GNN tier;", "Atom colors in the structure follow the GNN tier;"],
  ["; muted italic peaks labelled est. mark rule estimates", "; peaks labeled est. mark rule estimates"],
  ["; muted italic peaks labelled est. mark coarse table estimates", "; peaks labeled est. mark coarse table estimates"],
  ["linked peaks are muted/italic and exported SVG sticks are dashed", "estimated peaks are drawn like the others"]
];

/** `text` with the plugin's outdated phrases replaced, or `text` itself for any other plugin. */
export function reviseReportWording(pluginId: string | undefined, text: string): string {
  if (pluginId !== NMR_PREDICTOR_PLUGIN_ID) return text;
  let revised = text;
  for (const [from, to] of NMR_PREDICTOR_WORDING_REPLACEMENTS) revised = revised.split(from).join(to);
  return revised;
}

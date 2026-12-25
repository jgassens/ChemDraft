import type { PluginPanelReport } from "@chemdraft/plugin-api";

import { NMR_PREDICTOR_PLUGIN_ID } from "./pluginReportWording";

/**
 * The look of the NMR Prediction window: its text sizes, its few numbers, and the small pure helpers
 * that word its lines. The look applies only to the figure reports of the NMR prediction plugin
 * (`usesNmrLook`); every other report is drawn as it always was.
 *
 * Each text size is one constant here and one CSS variable in App.css (`--nmr-*`), set on this
 * window's own elements only, so the other plugins' reports keep `--plugin-report-text-size`. A test
 * ties each pair together.
 */

/** Everything not named below. */
export const NMR_TEXT_SIZE_PX = 13;
/** The ppm numbers under the spectrum, and the word "ppm". */
export const NMR_PPM_TEXT_SIZE_PX = 15;
/** The shift labels in the strip above the spectrum; "est." after one is the same size in normal weight. */
export const NMR_STRIP_LABEL_SIZE_PX = 15.5;
/** The shifts written on the structure. */
export const NMR_STRUCTURE_SHIFT_SIZE_PX = 15.5;
/** The atom letters of the structure. */
export const NMR_STRUCTURE_ATOM_SIZE_PX = 16;
/** The nucleus menu ("¹H NMR"), large and bold. */
export const NMR_MENU_TEXT_SIZE_PX = 18;

/** The CSS variable of each size, as App.css declares it on `.nmr-window` and `.nmr-figure`. */
export const NMR_TEXT_SIZE_VARIABLES = {
  "--nmr-text-size": NMR_TEXT_SIZE_PX,
  "--nmr-ppm-size": NMR_PPM_TEXT_SIZE_PX,
  "--nmr-strip-size": NMR_STRIP_LABEL_SIZE_PX,
  "--nmr-structure-shift-size": NMR_STRUCTURE_SHIFT_SIZE_PX,
  "--nmr-structure-atom-size": NMR_STRUCTURE_ATOM_SIZE_PX,
  "--nmr-menu-size": NMR_MENU_TEXT_SIZE_PX
} as const;

/**
 * Whether the words "Field" and "Values" stand before their menus when the window is wide. The menus
 * keep their accessible names either way. The owner may drop the words by setting this to false.
 */
export const SHOW_BAR_WORDS_WHEN_WIDE = true;

/** From this width of the figure (the white box) the layout is the wide one. */
export const WIDE_FIGURE_MIN_WIDTH_PX = 600;
/** From this width of the white box the shift labels have more room above them: the box of a window 900 px wide, which
 * is the window less the frame around the box, the box's border and, where there is one, a scroll bar. */
export const ROOMY_FIGURE_MIN_WIDTH_PX = 860;
/** Room above the highest shift label, and in such a wide box. */
export const NMR_STRIP_TOP_PAD_PX = 6;
export const NMR_ROOMY_STRIP_TOP_PAD_PX = 12;
/** Under this width of the white box the bar under the spectrum may wrap onto a second line; at a window of
 * 400 px (less the frame, and a scroll bar) and more it stays on one. */
export const BAR_ONE_LINE_MIN_WIDTH_PX = 340;
/** Gap around and between the two boxes, and the corner radius of both. */
export const NMR_FRAME_GAP_PX = 6;
export const NMR_FRAME_RADIUS_PX = 8;

/** The tallest strip of shift labels, including the zone where its lines bend, before labels are left out. It counts
 * only for more labels than are always shown (`MOST_ALWAYS_LABELED`). */
export const NMR_MOST_STRIP_HEIGHT_PX = 600;

/** Beside a taller structure the spectrum's drawing grows with it, up to this many times its usual height. */
export const MOST_GROWTH_BESIDE_STRUCTURE = 1.5;

/** The report is drawn in this window's look: the NMR plugin's own report, with a figure in it. */
export function usesNmrLook(pluginId: string | undefined, report: PluginPanelReport): boolean {
  return pluginId === NMR_PREDICTOR_PLUGIN_ID && report.sections.some((section) => section.kind === "linkedFigure");
}

/** "CDCl₃ (predominant reference solvent; mixed corpus)" is "CDCl₃": the name before the first note. */
export function shortSolventName(solvent: string | undefined): string | undefined {
  if (!solvent) return undefined;
  const short = solvent.split(/\s*[(;]/)[0]!.trim();
  return short === "" ? undefined : short;
}

/**
 * The line under the nucleus menu. It always says that the spectrum is predicted. For a nucleus other
 * than ¹H the observe frequency follows, when the nucleus has one.
 */
export function predictedLine(solvent: string | undefined, nucleus: string, observeMHz: string | undefined): string {
  return predictedLineParts(solvent, nucleus, observeMHz).join(" ");
}

/** What stands in that line's place while another nucleus is being predicted: which one is on the screen, and which is coming. */
export function switchingLine(shownNucleusName: string, comingNucleusName: string): string {
  return `Showing ${shownNucleusName} · predicting ${comingNucleusName}…`;
}

/** The parts of that line. Where it does not fit on one line it breaks between them, after the "·", and nowhere else. */
export function predictedLineParts(solvent: string | undefined, nucleus: string, observeMHz: string | undefined): string[] {
  const name = shortSolventName(solvent);
  const base = name ? `Predicted, in ${name}` : "Predicted";
  return nucleus !== "1H" && observeMHz !== undefined ? [`${base} ·`, `observe ${observeMHz} MHz`] : [base];
}

export interface StripLabelParts {
  /** The shift, as the plugin wrote it. */
  number: string;
  /** "est." follows the number. */
  estimated: boolean;
  /** What follows ("×2", " (m; H–D est.)", a comparison marker), as the plugin wrote it. */
  rest: string;
}

const ESTIMATE_WITH_RANGE = /^est\.\s+(\S+)\s*\(([^()]*?) to ([^()]*?)\)(.*)$/;
const ESTIMATE_BEFORE = /^est\.\s+(\S+)(.*)$/;
const ESTIMATE_AFTER = /^(\S+)\s+est\.(.*)$/;

/**
 * The text of a shift label in the strip: the number, then "est." where the shift is an estimate. A
 * label that the plugin wrote as "est. 4.2 (1.8 to 10.4)" reads "4.2 est."; the range stands in the
 * Shifts table. A peak the plugin marks as an estimate, whose text has no "est.", gets it.
 */
export function stripLabelParts(text: string, estimated: boolean): StripLabelParts {
  const trimmed = text.trim();
  const withRange = ESTIMATE_WITH_RANGE.exec(trimmed);
  if (withRange) return { number: withRange[1]!, estimated: true, rest: withRange[4]! };
  const before = ESTIMATE_BEFORE.exec(trimmed);
  if (before) return { number: before[1]!, estimated: true, rest: before[2]! };
  const after = ESTIMATE_AFTER.exec(trimmed);
  if (after) return { number: after[1]!, estimated: true, rest: after[2]! };
  return { number: trimmed, estimated, rest: "" };
}

/** The range an estimate's label states, which the short text of the strip leaves out ("est. 4.2 (1.8 to 10.4)"). */
export function estimateRange(text: string | undefined): { number: string; low: string; high: string } | undefined {
  const match = ESTIMATE_WITH_RANGE.exec((text ?? "").trim());
  return match ? { number: match[1]!, low: match[2]!, high: match[3]! } : undefined;
}

/** The plugin gave this peak no label text of its own: one line of an H–D multiplet, whose label stands on another
 * of its lines. An "est." alone, which marks the peak as an estimate, is no text either. */
export function isUnlabeledPeak(label: string): boolean {
  return label.replace(/^\s*est\.?\s*$/i, "").trim() === "";
}

/** The label as one string, as it is read. */
export function stripLabelText(text: string, estimated: boolean): string {
  const { number, estimated: marked, rest } = stripLabelParts(text, estimated);
  return `${number}${marked ? " est." : ""}${rest}`;
}

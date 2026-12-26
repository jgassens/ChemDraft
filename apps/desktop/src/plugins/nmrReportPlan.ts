import type { PluginPanelSection } from "@chemdraft/plugin-api";

import { formatNucleus } from "./LinkedFigureSpectrum";
import { estimateRange } from "./nmrLook";
import { reviseReportWording } from "./pluginReportWording";

/**
 * How a figure report of the NMR prediction plugin is arranged in its window: the figures, each with
 * its own top, spectrum and structure, then four sections — Shifts, Notices, How it was predicted and
 * Data and credits — all closed at first. Pure: no React here, so the placement of every section is
 * tested on data.
 *
 * Every section of the plugin's report goes somewhere and none is reworded. A section whose title this
 * code does not know becomes a section of its own, with its own heading, after the four. Prompts,
 * actions and chemical names stay where the reader can reach them, never folded.
 */

export type FigureSection = Extract<PluginPanelSection, { kind: "linkedFigure" }>;

type TableSection = Extract<PluginPanelSection, { kind: "table" }>;

export interface NmrFigureEntry {
  /** Its place among the figures, not among the sections: a report of another nucleus has other sections before
   * its figure, and the figure must stay the same element, with the focus, the field and the zoom it holds. */
  key: string;
  section: FigureSection;
  /** The sentence "Structure drawing omitted: ...", which must not hide in a closed section. */
  omitted: string | undefined;
  /** The title says more than which nucleus is predicted and its note does not fit the Predicted line. */
  titleSaysMore: boolean;
  /** A short parenthetical title note shown in the Predicted line ("CF₃ only"). */
  titleNote?: string;
  /** Ranges of estimates that no Shifts table states, as a line ("Estimated ranges: 4.2 est. (1.8 to 10.4)"). */
  ranges: string | undefined;
}

/** One block inside a section: a small heading of its own over the plugin's section, word for word. */
export type NmrBlock =
  | { kind: "section"; heading: string | undefined; section: PluginPanelSection }
  | { kind: "text"; heading: string; text: string }
  | { kind: "shifts"; section: Extract<PluginPanelSection, { kind: "table" }> };

export interface NmrFold {
  /** Names the section's open state. */
  key: string;
  title: string;
  /** What stands at the right of the heading: "6 signals", the number of notices. */
  aside: string | undefined;
  blocks: NmrBlock[];
}

export interface NmrReportPlan {
  figures: NmrFigureEntry[];
  /** Prompt, actions and chemical-name sections, in the plugin's order. */
  controls: PluginPanelSection[];
  folds: NmrFold[];
  /** A Shifts table names the method of each shift. */
  shiftsNameMethods: boolean;
}

const SHIFTS_TITLE = "Predicted shifts";
const NOTICES_TITLE = "Notices";
const HOW_TITLES: ReadonlySet<string> = new Set([
  "Prediction", "Source", "Estimate provenance", "Estimate legend", "Typical-estimate legend", "Rule-estimate legend",
  "H–D coupling legend", "GNN model", "GNN tiers", "¹⁹F GNN model (CF3 only)", "¹⁹F GNN tiers"
]);
const DATA_TITLES: ReadonlySet<string> = new Set(["Typical-value data", "Reference database"]);
const UNTITLED_HEADING = "More information";
const OMITTED_MARKER = "Structure drawing omitted:";
/** Height is the number of equivalent nuclei, not integration; the line under the nucleus menu says "Predicted". */
export const HEIGHT_NOTE = "Height = predicted equivalent nuclei (not experimental integration)";

/** The sentence "Structure drawing omitted: ... ." of a caption, up to the first period that ends a word, or undefined. */
export function findOmittedStructureNote(caption: string | undefined): string | undefined {
  if (!caption) return undefined;
  const start = caption.indexOf(OMITTED_MARKER);
  if (start < 0) return undefined;
  let dot = caption.indexOf(".", start + OMITTED_MARKER.length);
  while (dot >= 0) {
    if (dot + 1 === caption.length || /\s/.test(caption[dot + 1]!)) return caption.slice(start, dot + 1);
    dot = caption.indexOf(".", dot + 1);
  }
  return undefined;
}

/** The number of bullet lines ("• ") of a text, or undefined when it has none. */
export function bulletCount(body: string): number | undefined {
  const count = body.split("\n").filter((line) => line.trim().startsWith("• ")).length;
  return count > 0 ? count : undefined;
}

/** Whether a figure's title holds a word beside "Predicted", the nucleus, "NMR" and "spectrum". */
export function titleSaysMore(title: string | undefined, nucleus: string): boolean {
  if (!title) return false;
  const known = new Set(["predicted", "nmr", "spectrum", nucleus.toLowerCase(), formatNucleus(nucleus).toLowerCase()]);
  return title.toLowerCase().split(/\s+/).some((word) => word !== "" && !known.has(word));
}

/** A title's short parenthetical addition to "Predicted <nucleus> NMR", for the Predicted line itself. */
export function figureTitleNote(title: string | undefined, nucleus: string): string | undefined {
  if (!title) return undefined;
  const names = [...new Set([nucleus, formatNucleus(nucleus)])].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const match = new RegExp(`^Predicted (?:${names.join("|")}) NMR(?: spectrum)? (\\([^()]+\\))$`).exec(title.trim());
  const note = match?.[1];
  if (!note || note.length > 20) return undefined;
  return nucleus === "19F" && note === "(CF3 only)" ? "CF₃ only" : note.slice(1, -1);
}

type FigurePeak = FigureSection["spectrum"]["peaks"][number];

/** Whether a row of a Shifts table states the range of a peak's estimate: its shift and its range, and its atoms where
 * the table names them. */
function rowStatesRange(columns: readonly string[], row: readonly string[], peak: FigurePeak): boolean {
  const range = estimateRange(peak.label);
  if (!range) return false;
  const shift = columns.indexOf("δ (ppm)");
  const atoms = columns.indexOf("Atoms");
  if (atoms >= 0) {
    const named = (row[atoms] ?? "").split(",").map((part) => part.trim());
    if (named.length !== peak.atomIndices.length || !peak.atomIndices.every((index) => named.includes(String(index)))) return false;
  }
  return (shift >= 0 ? [row[shift] ?? ""] : row).some((cell) => cell.replace(/^≈/, "").trim() === range.number) &&
    row.some((cell) => ` ${cell} `.replace(/[(),;·]/g, " ").includes(` ${range.low} to ${range.high} `));
}

/** The ranges in the labels of a figure's estimates that no row of a Shifts table states for that figure. The short
 * labels leave a range out because the table has it; where it does not, the range needs a line of its own. A row
 * counts only for its own nucleus, and not where it would fit another figure of that nucleus just as well. */
export function unstatedRanges(
  figure: FigureSection, tables: readonly TableSection[], figures: readonly FigureSection[] = [figure]
): string | undefined {
  const nucleus = formatNucleus(figure.spectrum.nucleus);
  const others = figures.filter((other) => other !== figure && formatNucleus(other.spectrum.nucleus) === nucleus);
  const oneNucleus = figures.every((other) => formatNucleus(other.spectrum.nucleus) === nucleus);
  const lines = figure.spectrum.peaks.flatMap((peak) => {
    const range = estimateRange(peak.label);
    if (!range) return [];
    const stated = tables.some(({ columns, rows }) => {
      const at = columns.indexOf("Nucleus");
      return rows.some((row) => (at >= 0 ? formatNucleus(row[at] ?? "") === nucleus : oneNucleus) && rowStatesRange(columns, row, peak) &&
        !others.some((other) => other.spectrum.peaks.some((theirs) => rowStatesRange(columns, row, theirs))));
    });
    return stated ? [] : [`${range.number} est. (${range.low} to ${range.high})`];
  });
  return lines.length === 0 ? undefined : `Estimated ${lines.length === 1 ? "range" : "ranges"} in ppm: ${[...new Set(lines)].join(", ")}`;
}

/** A sentence that calls itself a warning, or starts with the warning sign. */
const SAYS_WARNING = /(?:^|[.!?;]\s+)(?:⚠|(?:warning|caution)\s*:)/i;
const WARNING_LABEL = /warning|caution/i;

/** How many warnings a section holds: its bullet lines and the plain ones that call themselves a warning; in a section
 * of notices or warnings without bullets, every line is one. */
function warningCount(section: PluginPanelSection, allLines = false): number {
  if (section.kind === "keyValue") return section.rows.filter((row) => WARNING_LABEL.test(row.label)).length;
  if (section.kind !== "text") return 0;
  const lines = section.body.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const bullets = bulletCount(section.body) ?? 0;
  if (allLines && bullets === 0) return lines.length;
  return bullets + lines.filter((line) => !line.startsWith("• ") && SAYS_WARNING.test(line)).length;
}

function headingOf(title: string | undefined): string | undefined {
  const trimmed = title?.trim();
  return trimmed ? trimmed : undefined;
}

function noticeWord(count: number): string {
  return `${count} ${count === 1 ? "notice" : "notices"}`;
}

export function planNmrReport(sections: readonly PluginPanelSection[], pluginId: string | undefined): NmrReportPlan {
  const figures: NmrFigureEntry[] = [];
  const controls: PluginPanelSection[] = [];
  const shifts: NmrBlock[] = [];
  let signals = 0;
  const notices: NmrBlock[] = [];
  let noticeLines = 0;
  const how: NmrBlock[] = [];
  let closing: NmrBlock | undefined;
  const data: NmrBlock[] = [];
  const others: NmrFold[] = [];
  const figureCount = sections.filter((section) => section.kind === "linkedFigure").length;
  const solvents: NmrBlock[] = [];
  const seenTitles = new Map<string, number>();
  const warningsOutside = { how: 0, data: 0 };
  const figureSections = sections.filter((section): section is FigureSection => section.kind === "linkedFigure");
  const shiftTables = sections.filter((section): section is TableSection => section.kind === "table" && headingOf(section.title) === SHIFTS_TITLE);

  sections.forEach((section, index) => {
    if (section.kind === "prompt" || section.kind === "actions" || section.kind === "chemicalName") {
      controls.push(section);
      return;
    }
    if (section.kind === "linkedFigure") {
      const caption = section.caption ? reviseReportWording(pluginId, section.caption) : undefined;
      const titleNote = figureTitleNote(section.title, section.spectrum.nucleus);
      figures.push({ key: `fig:${figures.length}`, section, omitted: findOmittedStructureNote(caption),
        titleSaysMore: titleNote === undefined && titleSaysMore(section.title, section.spectrum.nucleus),
        ...(titleNote ? { titleNote } : {}), ranges: unstatedRanges(section, shiftTables, figureSections) });
      const nucleus = formatNucleus(section.spectrum.nucleus);
      if (caption) {
        warningsOutside.how += warningCount({ kind: "text", body: caption });
        how.push({ kind: "text", heading: figureCount > 1 ? `About this spectrum (${nucleus})` : "About this spectrum", text: caption });
      }
      if (section.spectrum.solvent) {
        solvents.push({ kind: "text", heading: figureCount > 1 ? `Solvent (${nucleus})` : "Solvent", text: section.spectrum.solvent });
      }
      return;
    }
    // A section kind this build does not know can still carry a title.
    const rawTitle: unknown = (section as { title?: unknown }).title;
    const title = typeof rawTitle === "string" ? headingOf(rawTitle) : undefined;
    const shown = section.kind === "text" ? { ...section, body: reviseReportWording(pluginId, section.body) } : section;
    if (title === SHIFTS_TITLE && section.kind === "table") {
      shifts.push({ kind: "shifts", section });
      signals += section.rows.length;
      return;
    }
    if (title === NOTICES_TITLE && section.kind === "text") {
      notices.push({ kind: "section", heading: undefined, section: shown });
      noticeLines += warningCount(section, true);
      return;
    }
    if (title !== undefined && HOW_TITLES.has(title)) {
      how.push({ kind: "section", heading: title, section: shown });
      warningsOutside.how += warningCount(section);
      return;
    }
    if (title !== undefined && DATA_TITLES.has(title)) {
      data.push({ kind: "section", heading: title, section: shown });
      warningsOutside.data += warningCount(section);
      return;
    }
    if (title === undefined) {
      const previous = sections[index - 1];
      if (section.kind === "text" && previous?.kind === "keyValue" && headingOf(previous.title) === "Reference database") {
        data.push({ kind: "section", heading: "Data credits", section: shown });
        warningsOutside.data += warningCount(section);
        return;
      }
      if (section.kind === "text" && index === sections.length - 1) {
        closing = { kind: "section", heading: "About these predictions", section: shown };
        warningsOutside.how += warningCount(section);
        return;
      }
    }
    // Its own section, with its own heading: never put into one of the four, never dropped.
    const heading = title ?? UNTITLED_HEADING;
    const occurrence = (seenTitles.get(heading) ?? 0) + 1;
    seenTitles.set(heading, occurrence);
    const warnings = warningCount(section, WARNING_LABEL.test(heading));
    others.push({
      key: `nmr:other:${occurrence}:${heading}`, title: heading, aside: warnings > 0 ? noticeWord(warnings) : undefined,
      blocks: [{ kind: "section", heading: undefined, section: shown }]
    });
  });

  const folds: NmrFold[] = [];
  if (shifts.length > 0) {
    folds.push({ key: "nmr:shifts", title: "Shifts", aside: `${signals} ${signals === 1 ? "signal" : "signals"}`, blocks: shifts });
  }
  if (notices.length > 0) {
    folds.push({ key: "nmr:notices", title: "Notices", aside: noticeLines > 0 ? String(noticeLines) : undefined, blocks: notices });
  }
  const howBlocks = [...how, ...solvents];
  if (figures.length > 0) howBlocks.push({ kind: "text", heading: "Peak height", text: HEIGHT_NOTE });
  if (closing) howBlocks.push(closing);
  if (howBlocks.length > 0) {
    folds.push({
      key: "nmr:how", title: "How it was predicted", aside: warningsOutside.how > 0 ? noticeWord(warningsOutside.how) : undefined, blocks: howBlocks
    });
  }
  if (data.length > 0) {
    folds.push({
      key: "nmr:data", title: "Data and credits", aside: warningsOutside.data > 0 ? noticeWord(warningsOutside.data) : undefined, blocks: data
    });
  }
  folds.push(...others);
  return { figures, controls, folds, shiftsNameMethods: shiftTables.some(({ columns }) => columns.includes("Method")) };
}

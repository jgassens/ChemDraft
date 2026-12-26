import type { PluginPanelReport } from "@chemdraft/plugin-api";

import type { NucleusSwitchProps } from "./nmr/useNucleusChoice";
import type { DocumentBondStyle } from "./types";

/**
 * What the windows and the document window exchange about the nucleus menu. Light on purpose: the
 * native panel window imports it, and it pulls in no chemistry.
 */

/** The nuclei the predictor has a command for, in the order the menu lists them. */
export const SWITCH_NUCLEI = ["1H", "13C", "19F", "31P"] as const;
export type SwitchNucleus = (typeof SWITCH_NUCLEI)[number];

/** Names a panel's window message uses for the choice; the document window never reads a command id from it. */
export const NUCLEUS_SWITCH_SECTION_ID = "nucleus-switch";
export const NUCLEUS_SWITCH_CONTROL_ID = "nucleus";

export function isSwitchNucleus(value: unknown): value is SwitchNucleus {
  return typeof value === "string" && (SWITCH_NUCLEI as readonly string[]).includes(value);
}

/** What the menu needs, with the report: the list, the choice shown, whether it runs, and why a run failed. */
export interface NucleusSwitchView {
  readonly options: readonly SwitchNucleus[];
  /** The nucleus the menu shows: the figure's, or the one being predicted. */
  readonly selected: SwitchNucleus;
  readonly busy: boolean;
  /** The spectrum's own document tab is open and another is in front. */
  readonly otherTab?: boolean;
  readonly error?: string;
  /** Tells one Run again failure from the next with the same words, so a closed line opens again. */
  readonly errorNumber?: number;
  /** The hydrogens on the atoms of the report's figure whose letters are drawn ([atom index, count]), as ChemDraft
   * counts them on the document's own molecule; only while that molecule is the one the report was predicted for. */
  readonly hydrogens?: readonly (readonly [number, number] | readonly [number, number, string])[];
  /** Bond display stereo proven against the molecule the report was predicted from. */
  readonly bondStyles?: readonly DocumentBondStyle[];
}

const MOST_HYDROGEN_ENTRIES = 1000;

/** Far above any real failure text; it only keeps a runaway report out of the window. */
export const MOST_ERROR_CHARACTERS = 50_000;

/** The failure text, whole; one beyond the limit is cut and ends in a visible "…". */
export function limitSwitchError(text: string): string {
  return text.length <= MOST_ERROR_CHARACTERS ? text : `${text.slice(0, MOST_ERROR_CHARACTERS - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

/**
 * The nucleus menu as a panel draws it under the line over its report (`line`, undefined where that line is not
 * shown): a problem the line already says is not said again in the menu's box. That holds for the problem in the
 * view and for the refusal of a choice made in the menu; every other problem passes as it is.
 */
export function nucleusMenuUnderLine(
  line: string | undefined,
  view: NucleusSwitchView,
  onSelect: NucleusSwitchProps["onSelect"]
): Pick<NucleusSwitchProps, "view" | "onSelect"> {
  if (line === undefined) return { view, onSelect };
  const { error, errorNumber: _errorNumber, ...withoutProblem } = view;
  return {
    view: error === line ? withoutProblem : view,
    onSelect: async (nucleus) => {
      const result = await onSelect(nucleus);
      // With an empty message the choice still ends as refused, and no box is drawn.
      return result && !result.ok && result.message === line ? { ok: false, message: "" } : result;
    }
  };
}

/** The hydrogen counts out of a message; undefined for anything that is not exactly a list of counts. */
function parseHydrogens(value: unknown): NucleusSwitchView["hydrogens"] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MOST_HYDROGEN_ENTRIES) return undefined;
  const pairs: ([number, number] | [number, number, string])[] = [];
  for (const entry of value as unknown[]) {
    if (!Array.isArray(entry) || entry.length < 2 || entry.length > 3) return undefined;
    const [index, count, text] = entry as [unknown, unknown, unknown];
    if (!Number.isSafeInteger(index) || (index as number) < 0 || !Number.isSafeInteger(count) || (count as number) < 1 || (count as number) > 9) return undefined;
    // The text of a typed label: letters and digits only, as short as any label.
    if (entry.length === 3 && !(typeof text === "string" && /^[A-Za-z][A-Za-z0-9]{0,11}$/.test(text))) return undefined;
    pairs.push(entry.length === 3 ? [index as number, count as number, text as string] : [index as number, count as number]);
  }
  return new Set(pairs.map(([index]) => index)).size === pairs.length ? pairs : undefined;
}

function parseBondStyles(value: unknown): NucleusSwitchView["bondStyles"] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 5000) return undefined;
  const styles: DocumentBondStyle[] = [];
  const seen = new Set<string>();
  for (const entry of value as unknown[]) {
    if (entry === null || typeof entry !== "object") return undefined;
    const candidate = entry as DocumentBondStyle;
    if (!Number.isSafeInteger(candidate.from) || candidate.from < 0 || !Number.isSafeInteger(candidate.to) || candidate.to < 0 ||
      candidate.from === candidate.to) return undefined;
    if (candidate.bondStyle !== undefined && !["bold", "wedge", "hashed", "wavy"].includes(candidate.bondStyle)) return undefined;
    if (candidate.stereo !== undefined && candidate.stereo !== "either") return undefined;
    if (candidate.doubleBondSide !== undefined && !["left", "right", "center"].includes(candidate.doubleBondSide)) return undefined;
    if (candidate.bondStyle === undefined && candidate.stereo === undefined) return undefined;
    const pair = [candidate.from, candidate.to].sort((a, b) => a - b).join(":");
    if (seen.has(pair)) return undefined;
    seen.add(pair);
    styles.push({
      from: candidate.from,
      to: candidate.to,
      ...(candidate.bondStyle ? { bondStyle: candidate.bondStyle } : {}),
      ...(candidate.stereo ? { stereo: candidate.stereo } : {}),
      ...(candidate.doubleBondSide ? { doubleBondSide: candidate.doubleBondSide } : {})
    });
  }
  return styles;
}

/** The view out of a message from another window; anything that is not exactly a view is dropped. */
export function parseNucleusSwitchView(value: unknown): NucleusSwitchView | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const candidate = value as { options?: unknown; selected?: unknown; busy?: unknown; otherTab?: unknown; error?: unknown; errorNumber?: unknown; hydrogens?: unknown; bondStyles?: unknown };
  if (!Array.isArray(candidate.options) || candidate.options.length === 0 || candidate.options.length > SWITCH_NUCLEI.length) return undefined;
  if (!candidate.options.every(isSwitchNucleus) || new Set(candidate.options).size !== candidate.options.length) return undefined;
  if (!isSwitchNucleus(candidate.selected) || !candidate.options.includes(candidate.selected)) return undefined;
  if (typeof candidate.busy !== "boolean") return undefined;
  if (candidate.error !== undefined && typeof candidate.error !== "string") return undefined;
  const hydrogens = parseHydrogens(candidate.hydrogens);
  const bondStyles = parseBondStyles(candidate.bondStyles);
  return {
    options: candidate.options,
    selected: candidate.selected,
    busy: candidate.busy,
    ...(candidate.otherTab === true ? { otherTab: true } : {}),
    ...(candidate.error !== undefined && candidate.error !== "" ? {
      error: limitSwitchError(candidate.error),
      ...(Number.isSafeInteger(candidate.errorNumber) ? { errorNumber: candidate.errorNumber as number } : {})
    } : {}),
    ...(hydrogens ? { hydrogens } : {}),
    ...(bondStyles ? { bondStyles } : {})
  };
}

export function sameNucleusSwitchView(left: NucleusSwitchView | undefined, right: NucleusSwitchView | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.selected === right.selected && left.busy === right.busy && left.otherTab === right.otherTab &&
    left.error === right.error &&
    left.errorNumber === right.errorNumber &&
    left.options.length === right.options.length && left.options.every((option, index) => option === right.options[index]) &&
    JSON.stringify(left.hydrogens) === JSON.stringify(right.hydrogens) &&
    JSON.stringify(left.bondStyles) === JSON.stringify(right.bondStyles);
}

/**
 * The nucleus a window message asks for, or undefined for anything else: another section or control, a
 * missing or unknown nucleus, or fields of the wrong type. The message carries no command id. Its report
 * number, where it has one, is a whole number; the document window compares it (answerNucleusSwitchRequest).
 */
export function nucleusFromPanelAction(request: unknown): SwitchNucleus | undefined {
  if (request === null || typeof request !== "object") return undefined;
  const candidate = request as {
    sectionId?: unknown; control?: unknown; controlId?: unknown; selected?: unknown; text?: unknown; reportRevision?: unknown;
  };
  if (candidate.sectionId !== NUCLEUS_SWITCH_SECTION_ID || candidate.control !== "select" ||
      candidate.controlId !== NUCLEUS_SWITCH_CONTROL_ID || candidate.text !== undefined) return undefined;
  if (candidate.reportRevision !== undefined &&
      !(Number.isSafeInteger(candidate.reportRevision) && (candidate.reportRevision as number) >= 0)) return undefined;
  return isSwitchNucleus(candidate.selected) ? candidate.selected : undefined;
}

/** Whether the report draws a spectrum. */
export function reportHasFigure(report: PluginPanelReport): boolean {
  return report.sections.some((section) => section.kind === "linkedFigure");
}

/** The nucleus of a report that draws exactly one spectrum; undefined for none, several, or one the predictor has no command for. */
export function shownNucleus(report: PluginPanelReport): SwitchNucleus | undefined {
  const figures = report.sections.filter((section) => section.kind === "linkedFigure");
  if (figures.length !== 1) return undefined;
  const nucleus = (figures[0] as Extract<typeof figures[number], { kind: "linkedFigure" }>).spectrum.nucleus;
  return isSwitchNucleus(nucleus) ? nucleus : undefined;
}

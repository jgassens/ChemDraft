import { annotationHeteroLabelElement } from "@chemdraft/layout-engine";
import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";

import { formatNucleus } from "./LinkedFigureSpectrum";
import { certainHydrogenCounts } from "./nmrHydrogens";
import type { HostLinkedFigureStructure } from "./types";

/**
 * The compact Shifts table of the NMR Prediction window, derived from the plugin's own table: δ, the
 * atoms, the count, the split and the confidence of each signal. It only reads the plugin's table and
 * rewords nothing in it; the plugin's table stays whole beside it (the "More columns" switch), so no
 * column and no value is lost. A table without the columns this expects is shown as it is.
 */

export interface CompactShiftRow {
  /** The shift, without the plugin's ≈ mark. */
  shift: string;
  estimated: boolean;
  atoms: string;
  count: string;
  split: string;
  /** The word shown, in the tier's color: good, medium or rough; the plugin's own word for another one. */
  confidence: string;
  tier: "good" | "medium" | "rough" | "none";
  /** The nucleus of the row, as the plugin wrote it ("¹H"), when the table has such a column. */
  nucleus: string | undefined;
  /** The report's own atom indices, used for hover identity. */
  atomIndices: readonly number[];
}

export interface CompactShifts {
  rows: CompactShiftRow[];
  /** The table spans more than one nucleus, so the nucleus is shown. */
  showNucleus: boolean;
}

const HEADERS = { nucleus: "Nucleus", shift: "δ (ppm)", count: "Equiv.", split: "Mult. (est.)", confidence: "Confidence", atoms: "Atoms" } as const;

/** What the atoms of one row of the table are called. */
export interface RowAtomNames {
  elementOf: (index: number) => string | undefined;
  /** Hydrogens a ¹H report is certain of on an atom (O, N, S, P). */
  hydrogensOf: (index: number) => number | undefined;
}

/** The names of a row's atoms, for the Atoms column: each figure numbers its own atoms. `nucleus` is written as the
 * figure or as the table writes it ("13C" or "¹³C"); `shift` is the row's δ without its mark. */
export type AtomNames = (nucleus: string | undefined, shift: string, atoms: readonly number[]) => RowAtomNames;

export interface NamedFigure {
  key: string;
  spectrum: Pick<PluginLinkedFigureSpectrum, "nucleus" | "peaks">;
  structure?: HostLinkedFigureStructure;
}

export interface ShiftRowPeak {
  figureKey: string;
  peakId: string;
}

/**
 * The one peak a table row is about. Nucleus and atoms come first. With one peak left on those atoms, that is the
 * row's peak, whatever its shift. With several left (a CH2 with two shifts), the row's own shift decides, as in
 * `isRowsPeak`; `shift` is the row's δ written without its mark. Still several, or none: no link.
 */
export function peakIdForShiftRow(figures: readonly NamedFigure[], nucleus: string | undefined, atoms: readonly number[], shift: string): ShiftRowPeak | undefined {
  if (!nucleus || atoms.length === 0) return undefined;
  const matches = figures.filter((figure) => formatNucleus(figure.spectrum.nucleus) === formatNucleus(nucleus))
    .flatMap((figure) => figure.spectrum.peaks.filter((peak) =>
      peak.atomIndices.length === atoms.length && peak.atomIndices.every((index) => atoms.includes(index)))
      .map((peak) => ({ figureKey: figure.key, peakId: peak.id, peak })));
  const single = (candidates: typeof matches): ShiftRowPeak | undefined => {
    const first = candidates[0];
    return first && candidates.length === 1 ? { figureKey: first.figureKey, peakId: first.peakId } : undefined;
  };
  return matches.length <= 1 ? single(matches) : single(matches.filter((match) => isRowsPeak(match.peak, shift, atoms)));
}

/**
 * The splitting each peak's label says, by figure key and peak id: the "Mult. (est.)" cell of the one row of a Shifts
 * table that is about the peak (`peakIdForShiftRow`, as the table's own rows are linked). A peak without such a row,
 * with two, or with an empty or dashed cell has none. The name is never worked out from the couplings.
 */
export function splitNamesOfPeaks(
  figures: readonly NamedFigure[], tables: readonly { columns: readonly string[]; rows: readonly (readonly string[])[] }[],
  names: AtomNames, fallbackNucleus: string | undefined
): Map<string, Map<string, string>> {
  const found = new Map<string, Map<string, string[]>>();
  for (const table of tables) {
    for (const row of compactShifts(table.columns, table.rows, names, fallbackNucleus)?.rows ?? []) {
      const peak = peakIdForShiftRow(figures, row.nucleus, row.atomIndices, row.shift);
      if (!peak) continue;
      const ofFigure = found.get(peak.figureKey) ?? new Map<string, string[]>();
      ofFigure.set(peak.peakId, [...(ofFigure.get(peak.peakId) ?? []), row.split.trim()]);
      found.set(peak.figureKey, ofFigure);
    }
  }
  return new Map([...found].map(([figureKey, peaks]) => [figureKey,
    new Map([...peaks].flatMap(([peakId, cells]) => (cells.length === 1 && !/^[-\u2012-\u2015\u2212]*$/.test(cells[0]!) ? [[peakId, cells[0]!] as const] : [])))]));
}

/** Whether a peak is the one a row is about: the same shift, to the row's decimals, on the same atoms. */
function isRowsPeak(peak: PluginLinkedFigureSpectrum["peaks"][number], shift: string, atoms: readonly number[]): boolean {
  const decimals = shift.split(".")[1]?.length ?? 0;
  return shift.trim() !== "" && Math.abs(peak.ppm - Number(shift)) <= 0.5 * 10 ** -decimals + 1e-9 &&
    peak.atomIndices.length === atoms.length && peak.atomIndices.every((index) => atoms.includes(index));
}

/**
 * The names the figures of a report give their atoms. With one figure of the row's nucleus, that figure names them.
 * With several, a row takes a name only from the figure whose peak it is about. Where it fits more than one, all of
 * them must give the atom the same name, a figure without a drawing giving none; where it fits none, it has no name,
 * and the table shows its number alone.
 */
export function atomNamesOf(figures: readonly NamedFigure[]): AtomNames {
  const named = figures.map(({ spectrum, structure }) => ({
    nucleus: formatNucleus(spectrum.nucleus),
    peaks: spectrum.peaks,
    elements: new Map(structure?.atoms.map(({ index, element }) => [index, element]) ?? []),
    hydrogens: structure ? certainHydrogenCounts(spectrum, structure) : new Map<number, number>()
  }));
  return (nucleus, shift, atoms) => {
    const ofNucleus = nucleus === undefined ? [] : named.filter((figure) => figure.nucleus === formatNucleus(nucleus));
    const own = ofNucleus.length === 1 ? ofNucleus : ofNucleus.filter((figure) => figure.peaks.some((peak) => isRowsPeak(peak, shift, atoms)));
    const agreed = <T,>(value: (figure: (typeof named)[number]) => T | undefined): T | undefined => {
      const values = new Set(own.map(value));
      return values.size === 1 ? [...values][0] : undefined;
    };
    return {
      elementOf: (index) => agreed((figure) => figure.elements.get(index)),
      hydrogensOf: (index) => agreed((figure) => figure.hydrogens.get(index))
    };
  };
}

const SUBSCRIPT = "₀₁₂₃₄₅₆₇₈₉";

function formula(element: string, hydrogens: number): string {
  const count = hydrogens > 1 ? [...String(hydrogens)].map((digit) => SUBSCRIPT[Number(digit)]).join("") : "";
  return `${element}H${count}`;
}

function tierOf(cell: string): Pick<CompactShiftRow, "confidence" | "tier"> {
  const word = cell.trim().split(/[\s·]/)[0] ?? "";
  if (word === "high") return { confidence: "good", tier: "good" };
  if (word === "medium") return { confidence: "medium", tier: "medium" };
  if (word === "low" || word === "est." || word === "estimated") return { confidence: "rough", tier: "rough" };
  return { confidence: word === "" ? "—" : word, tier: "none" };
}

/** The compact rows of the plugin's table, or undefined when its columns are not the expected ones. */
export function compactShifts(columns: readonly string[], rows: readonly (readonly string[])[], names: AtomNames, fallbackNucleus: string | undefined): CompactShifts | undefined {
  const at = (header: string): number => columns.indexOf(header);
  const shift = at(HEADERS.shift), count = at(HEADERS.count), split = at(HEADERS.split), confidence = at(HEADERS.confidence), atoms = at(HEADERS.atoms);
  const nucleus = at(HEADERS.nucleus);
  if ([shift, count, split, confidence, atoms].some((column) => column < 0)) return undefined;
  const compact = rows.map((row): CompactShiftRow => {
    const raw = row[shift] ?? "";
    const cell = row[confidence] ?? "";
    const marked = raw.startsWith("≈");
    const estimated = marked || cell.trim().startsWith("est.") || cell.trim().startsWith("estimated");
    const range = /range (\S+) to (\S+) ppm/.exec(cell);
    const own = nucleus >= 0 ? row[nucleus] : fallbackNucleus;
    const indices = (row[atoms] ?? "").split(",").map((part) => part.trim()).filter((part) => /^\d+$/.test(part)).map(Number);
    const written = (row[atoms] ?? "").trim();
    const proton = own === "¹H" || own === "1H";
    const ofRow = names(own, marked ? raw.slice(1) : raw, indices);
    const names_ = indices.length > 0 && indices.length === written.split(",").length
      ? indices.map((index) => {
        const element = ofRow.elementOf(index);
        if (element === undefined) return String(index);
        const hydrogens = proton && annotationHeteroLabelElement(element) ? ofRow.hydrogensOf(index) : undefined;
        return hydrogens !== undefined ? formula(element, hydrogens) : `${element}${index}`;
      }).join(", ")
      : written === "" ? "—" : written;
    const counted = row[count] ?? "";
    return {
      shift: marked ? raw.slice(1) : raw,
      estimated,
      atoms: `${names_}${range ? ` (${range[1]} to ${range[2]})` : ""}`,
      count: proton && /^\d+$/.test(counted) ? `${counted} H` : counted,
      split: row[split] ?? "",
      ...tierOf(cell),
      nucleus: own,
      atomIndices: written !== "" && indices.length === written.split(",").length ? indices : []
    };
  });
  const distinct = new Set(compact.map((row) => row.nucleus));
  return { rows: compact, showNucleus: nucleus >= 0 && distinct.size > 1 };
}

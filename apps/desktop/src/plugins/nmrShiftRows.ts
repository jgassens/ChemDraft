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
}

export interface CompactShifts {
  rows: CompactShiftRow[];
  /** The table spans more than one nucleus, so the nucleus is shown. */
  showNucleus: boolean;
}

const HEADERS = { nucleus: "Nucleus", shift: "δ (ppm)", count: "Equiv.", split: "Mult. (est.)", confidence: "Confidence", atoms: "Atoms" } as const;

/** What an atom is, for the Atoms column, in the figure of the row's nucleus: each figure numbers its own atoms. */
export interface AtomNames {
  /** `nucleus` is written as the figure or as the table writes it: "13C" or "¹³C". */
  elementOf: (nucleus: string | undefined, index: number) => string | undefined;
  /** Hydrogens a ¹H report is certain of on an atom (O, N, S, P). */
  hydrogensOf: (nucleus: string | undefined, index: number) => number | undefined;
}

interface NamedFigure {
  spectrum: Pick<PluginLinkedFigureSpectrum, "nucleus" | "peaks">;
  structure?: HostLinkedFigureStructure;
}

/** The names the figures of a report give their atoms. An atom that two figures of one nucleus name differently, or
 * that the row's own figure does not have, has no name: the table then shows its number alone. */
export function atomNamesOf(figures: readonly NamedFigure[]): AtomNames {
  const byNucleus = new Map<string, { elements: Map<number, string | undefined>; hydrogens: Map<number, number | undefined> }>();
  const merge = <T,>(into: Map<number, T | undefined>, index: number, value: T | undefined): void => {
    into.set(index, into.has(index) && into.get(index) !== value ? undefined : value);
  };
  for (const { spectrum, structure } of figures) {
    if (!structure) continue;
    const nucleus = formatNucleus(spectrum.nucleus);
    const names = byNucleus.get(nucleus) ?? { elements: new Map(), hydrogens: new Map() };
    byNucleus.set(nucleus, names);
    const counts = certainHydrogenCounts(spectrum, structure);
    for (const { index, element } of structure.atoms) {
      merge(names.elements, index, element);
      merge(names.hydrogens, index, counts.get(index));
    }
  }
  const namesOf = (nucleus: string | undefined) => (nucleus === undefined ? undefined : byNucleus.get(formatNucleus(nucleus)));
  return {
    elementOf: (nucleus, index) => namesOf(nucleus)?.elements.get(index),
    hydrogensOf: (nucleus, index) => namesOf(nucleus)?.hydrogens.get(index)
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
    const estimated = raw.startsWith("≈");
    const cell = row[confidence] ?? "";
    const range = /range (\S+) to (\S+) ppm/.exec(cell);
    const own = nucleus >= 0 ? row[nucleus] : fallbackNucleus;
    const indices = (row[atoms] ?? "").split(",").map((part) => part.trim()).filter((part) => /^\d+$/.test(part)).map(Number);
    const written = (row[atoms] ?? "").trim();
    const proton = own === "¹H" || own === "1H";
    const names_ = indices.length > 0 && indices.length === written.split(",").length
      ? indices.map((index) => {
        const element = names.elementOf(own, index);
        if (element === undefined) return String(index);
        const hydrogens = proton && annotationHeteroLabelElement(element) ? names.hydrogensOf(own, index) : undefined;
        return hydrogens !== undefined ? formula(element, hydrogens) : `${element}${index}`;
      }).join(", ")
      : written === "" ? "—" : written;
    const counted = row[count] ?? "";
    return {
      shift: estimated ? raw.slice(1) : raw,
      estimated,
      atoms: `${names_}${range ? ` (${range[1]} to ${range[2]})` : ""}`,
      count: proton && /^\d+$/.test(counted) ? `${counted} H` : counted,
      split: row[split] ?? "",
      ...tierOf(cell),
      nucleus: own
    };
  });
  const distinct = new Set(compact.map((row) => row.nucleus));
  return { rows: compact, showNucleus: nucleus >= 0 && distinct.size > 1 };
}

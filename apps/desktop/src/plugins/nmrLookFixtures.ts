import type { PluginLinkedFigureSpectrum, PluginLinkedFigureStructure, PluginPanelReport, PluginPanelSection } from "@chemdraft/plugin-api";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";

/**
 * Reports shaped like those of the released NMR prediction plugin (0.5.0), for tests of its window. The
 * numbers are layout fixtures, not predictions; the texts are the plugin's own sentences where a test
 * reads them, and otherwise stand-ins of the same shape.
 */

export function structureOf(smiles: string): PluginLinkedFigureStructure {
  const { atoms, bonds } = depictSmiles2D(smiles);
  return {
    atoms: atoms.map((atom, index) => ({ ...atom, index })),
    bonds: bonds.map((bond) => ({ ...bond, order: bond.order === "double" ? 2 : bond.order === "triple" ? 3 : 1 }))
  };
}

export const SOLVENT = "CDCl₃ (predominant reference solvent; mixed corpus)";
export const HEIGHT_SENTENCE = "Height = predicted equivalent nuclei (not experimental integration)";

/** 2-butanol, CC(O)CC: atom 0 and 4 are the methyl carbons, 1 the CH, 2 the O, 3 the CH2. */
export function butanolFigure(extra: { alternatives?: boolean } = {}): PluginPanelSection {
  const peak = (id: string, ppm: number, intensity: number, label: string, atomIndices: number[], more: Record<string, unknown> = {}) =>
    ({ id, ppm, intensity, label, atomIndices, ...more });
  const peaks = [
    peak("p0", 0.95, 3, "0.95", [4], { confidence: "medium", couplings: [{ jHz: 7.4, partnerCount: 2 }] }),
    peak("p1", 1.15, 3, "1.15", [0], { confidence: "medium", couplings: [{ jHz: 6.2, partnerCount: 1 }] }),
    peak("p3", 1.52, 1, "1.52 est.", [3], { estimated: true, couplings: [{ jHz: 7, partnerCount: 3 }] }),
    peak("p2", 1.32, 1, "1.32 est.", [3], { estimated: true, couplings: [{ jHz: 7, partnerCount: 3 }] }),
    peak("p4", 3.64, 1, "3.64", [1], { confidence: "medium" }),
    peak("p5", 4.2, 1, "est. 4.2 (1.8 to 10.4)", [2], { estimated: true })
  ].map((entry) => (extra.alternatives ? { ...entry, alternativePpm: entry.ppm + 0.11 } : entry));
  return {
    kind: "linkedFigure", title: "Predicted ¹H NMR spectrum",
    caption: "GNN-predicted spectrum; rule estimates where the GNN declined. Atom colors in the structure follow the GNN tier. Atom indices are zero-based.",
    spectrum: {
      nucleus: "1H", domain: { min: 0, max: 5 }, reversed: true, solvent: SOLVENT,
      comparison: { primaryLabel: "GNN", alternativeLabel: "HOSE lookup", alternativeMarker: "ₕ" },
      peaks
    } as PluginLinkedFigureSpectrum,
    structure: structureOf("CC(O)CC")
  } as PluginPanelSection;
}

const SHIFT_COLUMNS = ["Nucleus", "δ (ppm)", "Method", "Equiv.", "Mult. (est.)", "J est. (Hz)", "± σ (ppm)", "Confidence", "Atoms", "Environment"];
export const SHIFT_ROWS: string[][] = [
  ["¹H", "≈4.2", "Rule estimate", "1", "s", "—", "—", "est. · low · range 1.8 to 10.4 ppm", "2", "Typical-value estimate. Source: nmrexp."],
  ["¹H", "3.64", "GNN prediction", "1", "m", "—", "0.31", "medium · HOSE 3.7 (s4, n=12)", "1", "C-O"],
  ["¹H", "≈1.52", "GNN prediction", "1", "m", "7.0, 7.0", "—", "est. · mean medium", "3", "rule-estimated (rule)"],
  ["¹H", "≈1.32", "GNN prediction", "1", "m", "7.0, 7.0", "—", "est. · mean medium", "3", "rule-estimated (rule)"],
  ["¹H", "1.15", "GNN prediction", "3", "d", "6.2", "0.12", "medium · HOSE 1.2 (s4, n=40)", "0", "C-C"],
  ["¹H", "0.95", "GNN prediction", "3", "t", "7.4", "0.10", "medium · HOSE 1.0 (s4, n=51)", "4", "C-C"]
];

/** What a finished ¹H prediction of the plugin sends, in its order, with a sentence for each section. */
export function butanolReport(extra: { notices?: boolean; alternatives?: boolean; extraSections?: PluginPanelSection[] } = {}): PluginPanelReport {
  const notices = extra.notices === false ? [] : [{ kind: "text", title: "Notices", body: "• Labile OH proton is not predicted. (NMR_LABILE_PROTON_OMITTED)\n• Two HOSE resonances have a broad reference distribution.\n• Rule estimates have no database match." }];
  return {
    title: "NMR Prediction",
    sections: [
      { kind: "keyValue", title: "Prediction", rows: [{ label: "Method", value: "GNN prediction + HOSE lookup + rule-estimated" }, { label: "Engine", value: "chemdraft.gnn-hose v0.5.0" }, { label: "Model", value: "gnn 1.0" }, { label: "Nuclei", value: "¹H" }, { label: "Resonances", value: "6" }] },
      { kind: "keyValue", title: "Source", rows: [{ label: "Object", value: "mol-1" }, { label: "Format", value: "smiles" }] },
      { kind: "keyValue", title: "Estimate provenance", rows: [{ label: "Estimator", value: "rules v1 · bounded rule" }] },
      { kind: "text", title: "Typical-value data", body: "Typical shift values (counts, medians and percentiles only) from NMRexp, licensed under CC BY 4.0." },
      butanolFigure({ alternatives: extra.alternatives === true }),
      { kind: "table", title: "Predicted shifts", columns: SHIFT_COLUMNS, rows: SHIFT_ROWS },
      { kind: "text", title: "Rule-estimate legend", body: "≈ / est. = rule-estimated shift with no database match. Spectrum labels include est. Atom indices are zero-based; ¹H indices identify host atoms." },
      ...notices,
      { kind: "text", title: "H–D coupling legend", body: "¹H–²H couplings are typical first-order estimates." },
      { kind: "keyValue", title: "GNN model", rows: [{ label: "Model", value: "gnn 1.0 (graph neural network, ONNX)" }, { label: "Training data", value: "nmrshiftdb2" }] },
      { kind: "text", title: "GNN tiers", body: "high: a HOSE match at sphere 3 or deeper agrees with the GNN. medium: a sphere 1–2 HOSE match agrees. low: they disagree." },
      { kind: "keyValue", title: "Reference database", rows: [{ label: "Database", value: "nmrshiftdb2" }, { label: "License", value: "nmrshiftdb2 Database License" }] },
      { kind: "text", body: "Data from nmrshiftdb2 (ODbL-derived terms)." },
      ...(extra.extraSections ?? []),
      { kind: "text", body: "Method-derived predicted shifts. They are predictions, not experimental measurements." }
    ]
  } as PluginPanelReport;
}

/** Every string a plugin report carries that a reader must be able to find on the page. */
export function wordsOfReport(report: PluginPanelReport): string[] {
  const out: string[] = [];
  for (const section of report.sections) {
    if (section.kind === "text") out.push(...[section.title, section.body].filter((value): value is string => !!value));
    else if (section.kind === "keyValue") out.push(...(section.title ? [section.title] : []), ...section.rows.flatMap((row) => [row.label, row.value]));
    else if (section.kind === "table") out.push(...(section.title ? [section.title] : []), ...section.columns, ...section.rows.flat());
    else if (section.kind === "linkedFigure") {
      if (section.title) out.push(section.title);
      if (section.caption) out.push(section.caption);
      if (section.spectrum.solvent) out.push(section.spectrum.solvent);
    }
  }
  return out;
}

/** One ¹³C spectrum of an aspirin-like molecule, with the peaks at `ppms`. */
export function carbonFigure(ppms: readonly number[], smiles = "CC(=O)Oc1ccccc1C(=O)O", extra: Partial<PluginLinkedFigureSpectrum["peaks"][number]> = {}): PluginPanelSection {
  const structure = structureOf(smiles);
  return {
    kind: "linkedFigure", title: "Predicted ¹³C NMR spectrum", caption: "GNN-predicted spectrum.",
    spectrum: {
      nucleus: "13C", domain: { min: Math.max(0, Math.floor(Math.min(...ppms) / 10) * 10 - 10), max: Math.ceil(Math.max(...ppms) / 10) * 10 + 10 }, reversed: true, solvent: SOLVENT,
      comparison: { primaryLabel: "GNN", alternativeLabel: "HOSE lookup" },
      peaks: ppms.map((ppm, index) => ({
        id: `c${index}`, ppm, intensity: 1, label: ppm.toFixed(2), atomIndices: [index % structure.atoms.length], confidence: "medium" as const, ...extra
      }))
    } as PluginLinkedFigureSpectrum,
    structure
  } as PluginPanelSection;
}

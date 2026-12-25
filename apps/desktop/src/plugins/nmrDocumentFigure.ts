import type { MoleculeObject } from "@chemdraft/chem-core";
import type { PluginPanelReport } from "@chemdraft/plugin-api";

import { moleculeHydrogenCounts, type HydrogenCounts } from "./nmrDocumentHydrogens";
import { documentBondStyles } from "./nmrDocumentStereo";
import type { DocumentBondStyle } from "./types";

export interface DocumentFigureDetails {
  hydrogens?: HydrogenCounts;
  bondStyles?: readonly DocumentBondStyle[];
}

const detailsByReport = new WeakMap<PluginPanelReport, DocumentFigureDetails>();

/** Capture display details when a proven prediction arrives, before any later edit can hide them. */
export function captureDocumentFigureDetails(molecule: MoleculeObject, report: PluginPanelReport): DocumentFigureDetails {
  const known = detailsByReport.get(report);
  if (known) return known;
  const hydrogens = moleculeHydrogenCounts(molecule, report);
  const bondStyles = documentBondStyles(molecule, report);
  const details: DocumentFigureDetails = {
    ...(hydrogens ? { hydrogens } : {}),
    ...(bondStyles ? { bondStyles } : {})
  };
  detailsByReport.set(report, details);
  return details;
}

export function knownDocumentFigureDetails(report: PluginPanelReport): DocumentFigureDetails | undefined {
  return detailsByReport.get(report);
}

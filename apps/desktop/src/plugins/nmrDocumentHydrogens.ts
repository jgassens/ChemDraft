import type { MoleculeObject } from "@chemdraft/chem-core";
import { expandNativeMoleculeLabelGroups } from "@chemdraft/document-workflow-core";
import {
  annotationHeteroLabelElement, atomDrawnHydrogenCount, nativeBondOrderResolution, nativeSingleHeavyElementLabelValence
} from "@chemdraft/layout-engine";
import type { PluginPanelReport } from "@chemdraft/plugin-api";

import { mapReportedStructure } from "./reportStructureGeometry";
import { pluginFacingStructure, pluginHandedDrawing } from "./selectionSnapshot";

/**
 * The hydrogens on the O, N, S and P atoms of a report's figure, read from the molecule the predictor
 * read. `mapReportedStructure` proves which drawn atom each figure atom is. The count is the one
 * ChemDraft's own atom labels draw, or the one a typed label such as "OH" spells; hydrogens drawn as
 * atoms of their own are not counted again. Anything unproven leaves the plugin's letter alone.
 */
export type HydrogenCounts = readonly (readonly [number, number])[];

export function moleculeHydrogenCounts(molecule: MoleculeObject, report: PluginPanelReport): HydrogenCounts | undefined {
  try {
    const figures = report.sections.flatMap((section) => section.kind === "linkedFigure" ? [section] : []);
    const structure = figures.length === 1 ? figures[0]!.structure : undefined;
    if (!structure) return undefined;
    const facing = pluginFacingStructure(molecule);
    const drawing = pluginHandedDrawing(molecule, facing.structure);
    const mapping = drawing && mapReportedStructure(drawing, structure);
    // A drawn hydrogen the figure leaves out would be missing from both the picture and the count.
    if (!mapping || mapping.restoredHydrogens.length > 0) return undefined;
    const { molecule: { atoms, bonds } } = expandNativeMoleculeLabelGroups(molecule);
    const resolution = nativeBondOrderResolution(atoms, bonds);
    const counts: [number, number][] = [];
    for (const { index, element } of structure.atoms) {
      const atom = atoms[mapping.handedIndexByReported.get(index)!];
      if (!atom || !annotationHeteroLabelElement(element)) continue;
      // A typed label is what it spells ("OH" one, a typed "O" none); any other atom has what its bonds leave room for.
      const count = atom.element === element && atom.labelLiteral !== true
        ? atomDrawnHydrogenCount(atom, bonds, atoms, resolution)
        : nativeSingleHeavyElementLabelValence(atom.element)?.hydrogens;
      if (count !== undefined && Number.isInteger(count) && count >= 1 && count <= 9) counts.push([index, count]);
    }
    return counts.length > 0 ? counts : undefined;
  } catch {
    return undefined;
  }
}

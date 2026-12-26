import type { MoleculeObject } from "@chemdraft/chem-core";
import { expandNativeMoleculeLabelGroups } from "@chemdraft/document-workflow-core";
import {
  atomDrawnHydrogenCount, hydrogenCountElement, nativeBondOrderResolution, nativeSingleHeavyElementLabelValence
} from "@chemdraft/layout-engine";
import type { PluginPanelReport } from "@chemdraft/plugin-api";

import { mapReportedStructure, parseReportedAtomLabel } from "./reportStructureGeometry";
import { pluginFacingStructure, pluginHandedDrawing } from "./selectionSnapshot";

/**
 * The hydrogens on the atoms of a report's figure whose letters are drawn (every atom but a bare carbon
 * vertex, whatever its element, charge or mass number), read from the molecule the predictor read.
 * `mapReportedStructure` proves which drawn atom each figure atom is. The count is the one ChemDraft's own
 * atom labels draw, or the one a typed label such as "OH" or "NH3" spells; hydrogens drawn as atoms of
 * their own are not counted again. A typed label also hands on its text as a third entry, so the window writes the
 * letters in the page's order. Anything unproven leaves the plugin's letter alone.
 */
export type HydrogenCounts = readonly (readonly [number, number] | readonly [number, number, string])[];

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
    const counts: ([number, number] | [number, number, string])[] = [];
    for (const { index, element: label } of structure.atoms) {
      // A bare carbon vertex draws no letters, so it shows no hydrogens.
      const identity = label === "C" ? undefined : parseReportedAtomLabel(label);
      const atom = atoms[mapping.handedIndexByReported.get(index)!];
      if (!identity || !atom) continue;
      // A typed label is what it spells ("OH" one, a typed "O" none); any other atom has what its bonds leave room for.
      const typed = atom.labelLiteral === true || hydrogenCountElement(atom) !== identity.element;
      const spelled = typed ? nativeSingleHeavyElementLabelValence(atom.element) : undefined;
      const count = typed
        ? spelled?.element === identity.element ? spelled.hydrogens : undefined
        : atomDrawnHydrogenCount(atom, bonds, atoms, resolution);
      if (count !== undefined && Number.isInteger(count) && count >= 1 && count <= 9) counts.push(typed ? [index, count, atom.element] : [index, count]);
    }
    return counts.length > 0 ? counts : undefined;
  } catch {
    return undefined;
  }
}

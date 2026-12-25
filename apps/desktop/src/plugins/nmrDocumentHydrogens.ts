import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { expandNativeMoleculeLabelGroups } from "@chemdraft/document-workflow-core";
import {
  annotationHeteroLabelElement, atomDrawnHydrogenCount, nativeBondOrderResolution, nativeSingleHeavyElementLabelValence
} from "@chemdraft/layout-engine";
import type { PluginPanelReport } from "@chemdraft/plugin-api";

import { mapReportedStructure } from "./reportStructureGeometry";
import { computeObjectFingerprint, pluginFacingStructure, pluginHandedDrawing } from "./selectionSnapshot";

/**
 * The hydrogens on the O, N, S and P atoms of a report's figure, read off the document's own molecule, so that a
 * ¹³C, ¹⁹F or ³¹P figure writes OH and NH₂ as the drawing does. It decides no chemistry:
 *
 * - the molecule must be the one the prediction was made for: its fingerprint is the report's own;
 * - which drawn atom each atom of the figure is comes from `mapReportedStructure`, which proves it by every
 *   element, charge, isotope and bond or gives nothing;
 * - the count is the one ChemDraft's own atom labels draw (`atomDrawnHydrogenCount`), or the one a typed label
 *   such as "OH" spells; hydrogens that are drawn as atoms of their own are not counted again.
 *
 * Anything else gives undefined, and the figure leaves the letter alone.
 */
export type HydrogenCounts = readonly (readonly [number, number])[];

/** A report never changes, and the molecule is fixed by the report's fingerprint, so the answer is worked out once. */
const counted = new WeakMap<PluginPanelReport, HydrogenCounts | null>();

export function documentHydrogenCounts(document: ChemDraftDocument | undefined, report: PluginPanelReport): HydrogenCounts | undefined {
  const source = report.source;
  if (!document || !source?.sourceFingerprint) return undefined;
  try {
    if (computeObjectFingerprint(document, source.objectId) !== source.sourceFingerprint) return undefined;
    const known = counted.get(report);
    if (known !== undefined) return known ?? undefined;
    const molecule = document.pages.flatMap((page) => page.objects)
      .find((object): object is MoleculeObject => object.type === "molecule" && object.id === source.objectId);
    const counts = molecule ? countHydrogens(molecule, report) : undefined;
    counted.set(report, counts ?? null);
    return counts;
  } catch {
    // The letters stay as the plugin wrote them; the menu that asks for this must not fail over it.
    return undefined;
  }
}

function countHydrogens(molecule: MoleculeObject, report: PluginPanelReport): HydrogenCounts | undefined {
  const figures = report.sections.flatMap((section) => (section.kind === "linkedFigure" ? [section] : []));
  const structure = figures.length === 1 ? figures[0]!.structure : undefined;
  if (!structure) return undefined;
  const drawing = pluginHandedDrawing(molecule, pluginFacingStructure(molecule).structure);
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
}

import {
  moleculeToMolfileV2000, moleculeToMolfileV3000,
  type MoleculeObject, type MolfileWriteOptions, type MolfileWriteResult
} from "@chemdraft/chem-core";
import { molfileCoordinateScale, nativeBondOrderResolution, nativeSingleHeavyElementLabelValence } from "@chemdraft/layout-engine";
import { expandNativeMoleculeLabelGroups } from "./atoms";
import { moleculeBeforeTilt } from "./flatDrawing";

/**
 * A drawing as Copy As MOL hands it to the writer: each valid group label written out as its atoms
 * (`expandNativeMoleculeLabelGroups`), and the labels the writer must leave as placeholders. A label
 * that spells one element and its hydrogens ("NH3") stays a placeholder where the atom carries
 * radical electrons, since its hydrogen count would then be wrong.
 */
export function molfileWriterInput(molecule: MoleculeObject): ReturnType<typeof expandNativeMoleculeLabelGroups> {
  const input = expandNativeMoleculeLabelGroups(molecule);
  for (const atom of input.molecule.atoms) {
    if ((atom.markRadicals ?? 0) <= 0 || input.placeholderAtoms.has(atom.id)) continue;
    const spelled = nativeSingleHeavyElementLabelValence(atom.element);
    if (spelled && spelled.element !== atom.element) {
      input.placeholderAtoms.set(atom.id, "it carries radical electrons, so its stated hydrogen count cannot be preserved");
    }
  }
  return input;
}

/** External 2D MOL/SDF units. Call after label expansion, once per complete CTAB.
 * Supply the source nominal bond length for bondless/degenerate records.
 * Internal and stored molfiles continue to use the raw native writers directly.
 * A file the user exports keeps its hydrogen bonds where the format can say them (V3000 type 10).
 */
export function moleculeToInteropMolfile(
  molecule: MoleculeObject,
  flavor: "v2000" | "v3000",
  nominalBondLength: number,
  options: Omit<MolfileWriteOptions, "coordinateScale">,
  /** Whose bond lengths set the scale: for a check that must write other positions of these atoms at the same size. */
  scaleFrom: MoleculeObject = molecule
): MolfileWriteResult {
  const { scale } = molfileCoordinateScale(scaleFrom.atoms, scaleFrom.bonds, 1.5, nominalBondLength);
  const write = flavor === "v2000" ? moleculeToMolfileV2000 : moleculeToMolfileV3000;
  return write(molecule, { ...options, coordinateScale: scale, hydrogenBonds: "export" });
}

/**
 * A drawn graph as the analysis engines are sent it: a V3000 molfile with each valid group label written out as its atoms
 * (appended after the drawn atoms, so every drawn atom keeps its index) and each label it cannot read as an R-group
 * placeholder. The one writing step: `analysisFacingStructure` sends `contents`, and the atoms that came out as a
 * placeholder (`placeholders`) are what `nativeUncountedGroupLabels` decides from. A tilted molecule is written as it was
 * drawn before the tilt. Throws what the writer throws for an unknown-order bond.
 */
export function nativeAnalysisMolfile(molecule: MoleculeObject): MolfileWriteResult & { expanded: MoleculeObject } {
  const { molecule: expanded, placeholderAtoms } = expandNativeMoleculeLabelGroups(moleculeBeforeTilt(molecule));
  return {
    ...moleculeToMolfileV3000(expanded, {
      unknownBondOrders: "refuse",
      fromDocFrame: true,
      abbreviations: "rgroup",
      kekuleBondOrders: nativeBondOrderResolution(expanded.atoms, expanded.bonds).kekuleOrders,
      spellLabel: nativeSingleHeavyElementLabelValence,
      placeholderAtoms
    }),
    expanded
  };
}

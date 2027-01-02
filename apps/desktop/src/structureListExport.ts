import {
  moleculeToMolfileV2000,
  type ChemDraftDocument,
  type MoleculeObject,
  type MolfileWriteOptions
} from "@chemdraft/chem-core";
import {
  assertMolfileExportIdentity, assertTiltedMolfileExportIdentity, documentDrawingDefaults, isTilted, moleculeBeforeTilt, moleculeToInteropMolfile, expandNativeMoleculeLabelGroups,
  nativeSingleHeavyElementLabelValence, nativeDocumentSignExportWarnings, pushAtomMapsDroppedWarning
} from "@chemdraft/document-workflow-core";
import { getExportFormatDescriptor, repeatUnitExportWarnings, repeatUnitMolfileGroups, type ExportWarning, type TextExportResult } from "@chemdraft/export-engine";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { copyAsScopeMolecules } from "./documentWorkflow";
import { identifiersWithMolfileStereo, sourceCoordinateWarnings } from "./documentWorkflow.molfileStereo";
import { loadStructureIdentifiers, moleculeSmiles } from "./moleculeSmiles";
import { tiltedPictureWarnings } from "./tiltedPictureReaders";

export { copyAsMolfileForExport } from "./documentWorkflow";

/**
 * Read rows top to bottom, then their members left to right. Anchor each band at its
 * topmost centre so a chain of small offsets cannot merge distinct rows. Equal centres
 * still share a row when the median height is zero (e.g. horizontal bonds).
 */
export function readingOrderMolecules(molecules: readonly MoleculeObject[]): MoleculeObject[] {
  if (molecules.length === 0) return [];
  const heights = molecules.map((molecule) => molecule.height).sort((a, b) => a - b);
  const middle = Math.floor(heights.length / 2);
  const medianHeight = heights.length % 2 === 0
    ? (heights[middle - 1] + heights[middle]) / 2
    : heights[middle];
  const centreX = (molecule: MoleculeObject) => molecule.x + molecule.width / 2;
  const centreY = (molecule: MoleculeObject) => molecule.y + molecule.height / 2;
  const bands: { centreY: number; molecules: MoleculeObject[] }[] = [];
  for (const molecule of [...molecules].sort((a, b) => centreY(a) - centreY(b))) {
    const y = centreY(molecule);
    const band = bands[bands.length - 1];
    if (band && (y === band.centreY || y - band.centreY < medianHeight / 2)) {
      band.molecules.push(molecule);
    } else {
      bands.push({ centreY: y, molecules: [molecule] });
    }
  }
  return bands.flatMap((band) => band.molecules.sort((a, b) => centreX(a) - centreX(b)));
}

function structureListMolecules(document: ChemDraftDocument): MoleculeObject[] {
  const selectedIds = new Set(document.selection.objectIds);
  // Copy As intentionally falls back to the page for annotation-only selections and can
  // pull in arrow endpoints. A structure list exports only explicitly selected molecules.
  const molecules = copyAsScopeMolecules(document).filter((molecule) =>
    selectedIds.size === 0 || selectedIds.has(molecule.id)
  );
  return readingOrderMolecules(molecules);
}

function moleculeName(molecule: MoleculeObject): string | undefined {
  // The native schema has no molecule name/title property. A stored molfile's title
  // is a real source name; document titles, formulas and generated ids are not names.
  if (molecule.structureFormat !== "molfile-v2000" && molecule.structureFormat !== "molfile-v3000") {
    return undefined;
  }
  return molecule.structure.split(/\r\n|\r|\n/, 1)[0].replace(/\t/g, " ").trim() || undefined;
}

function smilesWriteFailure(molecule: MoleculeObject, error: unknown): ExportWarning {
  return {
    code: "export.smiles_write_failed",
    message: error instanceof Error ? error.message : String(error),
    severity: "error",
    objectId: molecule.id
  };
}

export async function exportStructureListSdf(
  document: ChemDraftDocument,
  options: Pick<MolfileWriteOptions, "abbreviations"> = {}
): Promise<TextExportResult> {
  const descriptor = getExportFormatDescriptor("sdf");
  const molecules = structureListMolecules(document);
  const warnings: ExportWarning[] = [];
  const computeStructureIdentifiers = molecules.length > 0 ? await loadStructureIdentifiers() : undefined;
  const records: string[] = [];
  for (const [index, molecule] of molecules.entries()) {
    const name = moleculeName(molecule);
    const writerWarnings: string[] = [];
    // Valid group labels ("OMe") go into the record as their atoms, each in a superatom S-group
    // carrying the label; the same molfile feeds the record's SMILES below.
    const { molecule: expanded, expansions, placeholderAtoms } = expandNativeMoleculeLabelGroups(molecule);
    const radicalPlaceholders = new Map(placeholderAtoms);
    for (const atom of expanded.atoms) {
      const spelled = nativeSingleHeavyElementLabelValence(atom.element);
      if ((atom.markRadicals ?? 0) > 0 && spelled && spelled.element !== atom.element) {
        radicalPlaceholders.set(atom.id, "it carries radical electrons, so its stated hydrogen count cannot be preserved");
      }
    }
    const writerOptions: MolfileWriteOptions = {
      ...options,
      fromDocFrame: true,
      warnings: writerWarnings,
      kekuleBondOrders: nativeBondOrderResolution(expanded.atoms, expanded.bonds).kekuleOrders,
      superatomGroups: expansions,
      repeatUnitGroups: repeatUnitMolfileGroups(document, [molecule], warnings, { expansions }),
      spellLabel: nativeSingleHeavyElementLabelValence,
      placeholderAtoms: radicalPlaceholders
    };
    const nominalBondLength = typeof molecule.style.bondLengthPx === "number" ? molecule.style.bondLengthPx
      : documentDrawingDefaults(document).bondLengthPx;
    const scaled = moleculeToInteropMolfile(expanded, "v2000", nominalBondLength, writerOptions).contents;
    const title = name ?? `ChemDraft molecule ${index + 1}`;
    const withTitle = (ctab: string) => `${title}${ctab.slice(ctab.indexOf("\n"))}`;
    let ctab = scaled;
    const quiet = { ...writerOptions, warnings: undefined };
    const inPixels = (graph: MoleculeObject) => moleculeToMolfileV2000(graph, quiet).contents;
    const source = inPixels(expanded);
    const identifiers = identifiersWithMolfileStereo(computeStructureIdentifiers, (sourceMolfile, reason) => {
      ctab = sourceMolfile;
      warnings.push({ ...sourceCoordinateWarnings[reason], severity: "warning", objectId: molecule.id });
    });
    const label = `SDF record ${index + 1} (${title})`;
    if (isTilted(molecule)) {
      // The picture of a tilted molecule can read differently at each size, so the stereochemistry is checked on what it means.
      const { molecule: flat } = expandNativeMoleculeLabelGroups(moleculeBeforeTilt(molecule));
      await assertTiltedMolfileExportIdentity({ source, exported: withTitle(scaled) },
        { source: inPixels(flat), exported: moleculeToInteropMolfile(flat, "v2000", nominalBondLength, quiet).contents },
        identifiersWithMolfileStereo(computeStructureIdentifiers, () => {}), label);
    } else await assertMolfileExportIdentity(source, withTitle(scaled), identifiers, label);
    warnings.push(...writerWarnings.filter(message => !warnings.some(warning => warning.message.includes(message))).map((message): ExportWarning => ({
      code: "export.sdf_v2000_loss",
      message,
      severity: "warning",
      objectId: molecule.id
    })));
    // The connection table (and the SMILES field below) come from native atoms, which have no maps.
    pushAtomMapsDroppedWarning(warnings, molecule, "SDF");
    let smiles: string | undefined;
    try {
      smiles = await moleculeSmiles(molecule, index, warnings, computeStructureIdentifiers, ctab);
      warnings.push(...repeatUnitExportWarnings(document, "SMILES", { molecules: [molecule] }));
    } catch (error) {
      warnings.push(smilesWriteFailure(molecule, error));
    }
    records.push(withTitle(ctab)
      + (smiles === undefined ? "" : `> <SMILES>\n${smiles}\n\n`)
      + `> <Index>\n${index + 1}\n\n`
      + (name ? `> <Name>\n${name}\n\n` : "")
      + "$$$$\n");
  }
  warnings.push(...await tiltedPictureWarnings(molecules));
  // As every export route says when the drawing's signs do not match a saved charge: the records hold the saved charges.
  if (molecules.length > 0) warnings.push(...nativeDocumentSignExportWarnings(document));
  return {
    format: descriptor.id,
    kind: "text",
    contents: records.join(""),
    mimeType: descriptor.mimeType,
    extension: descriptor.extensions[0],
    warnings
  };
}

export async function exportStructureListSmi(document: ChemDraftDocument): Promise<TextExportResult> {
  const descriptor = getExportFormatDescriptor("smiles");
  const molecules = structureListMolecules(document);
  const warnings: ExportWarning[] = repeatUnitExportWarnings(document, "SMILES", { molecules });
  const computeStructureIdentifiers = molecules.length > 0 ? await loadStructureIdentifiers() : undefined;
  const lines: string[] = [];
  for (const [index, molecule] of molecules.entries()) {
    try {
      const smiles = await moleculeSmiles(molecule, index, warnings, computeStructureIdentifiers);
      // The stored-SMILES fallback writes a mapped source as it is; every other route drops the maps.
      if (smiles !== molecule.structure) pushAtomMapsDroppedWarning(warnings, molecule, "SMILES");
      lines.push(`${smiles}\t${moleculeName(molecule) ?? index + 1}\n`);
    } catch (error) {
      warnings.push(smilesWriteFailure(molecule, error));
    }
  }
  // As every export route says when the drawing's signs do not match a saved charge: the lines hold the saved charges.
  if (molecules.length > 0) warnings.push(...nativeDocumentSignExportWarnings(document));
  return {
    format: descriptor.id,
    kind: "text",
    contents: lines.join(""),
    mimeType: descriptor.mimeType,
    extension: descriptor.extensions[0],
    warnings
  };
}

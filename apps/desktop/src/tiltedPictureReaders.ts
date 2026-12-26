import { withoutDrawnDepth } from "@chemdraft/cdx-compat";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { tiltedPictureExportWarnings, type TiltedPictureReaders } from "@chemdraft/document-workflow-core";
import type { ExportWarning } from "@chemdraft/export-engine";
import { inspectStructureOffThread } from "./depiction2d/identityClient";
import { loadRdkitWithAppLoader } from "./plugins/rdkitAppLoader";
import { loadStereoEngine } from "./stereoReadout";

/**
 * RDKit's reading of one drawing from the identity worker, which loads its engine when it is first asked. For the canvas:
 * no engine then starts on this thread while the user draws.
 */
export const readDrawnStereoOffThread: NonNullable<TiltedPictureReaders["rdkit"]> = async (molblock, options) =>
  (await inspectStructureOffThread("molfile", molblock, undefined, undefined, options?.letters ? "drawnStereoLetters" : "drawnStereo")).drawnStereo;

/** Both readers of a tilted picture on this thread, for one export. */
export async function loadTiltedPictureReaders(): Promise<TiltedPictureReaders> {
  const [identifiers, openChemLib] = await Promise.all([
    loadRdkitWithAppLoader(() => import("@chemdraft/rdkit-adapter/identifiers")).catch(() => undefined), loadStereoEngine().catch(() => undefined)
  ]);
  return { ...(identifiers ? { rdkit: identifiers.computeDrawnStereoReading } : {}), ...(openChemLib ? { openChemLib } : {}) };
}

/** The warnings of a copy or export that holds `molecules` as pictures. No engine is loaded when none of them is tilted. */
export const tiltedPictureWarnings = (molecules: readonly MoleculeObject[]): Promise<ExportWarning[]> =>
  tiltedPictureExportWarnings(molecules, loadTiltedPictureReaders);

/** Depth that no tilt drew is written to CDXML and CDX as xyz, which other programs read instead of the picture. */
export const writtenWithDepth = (molecule: MoleculeObject): boolean =>
  withoutDrawnDepth(molecule) === molecule && molecule.atoms.some((atom) => atom.z !== undefined);

/** The warnings of a CDXML or CDX copy or export. */
export const tiltedCdxmlWarnings = (molecules: readonly MoleculeObject[]): Promise<ExportWarning[]> =>
  tiltedPictureExportWarnings(molecules, loadTiltedPictureReaders, writtenWithDepth);

export const documentMolecules = (document: ChemDraftDocument): MoleculeObject[] => document.pages.flatMap((page) =>
  page.objects.filter((object): object is MoleculeObject => object.type === "molecule"));

import {
  flatDrawingKey, flatDrawingMatchesOpenedPicture, isTilted, mapMoleculesWithFlatDrawings, withoutFlatDrawing,
  type ChemDraftDocument, type MoleculeObject
} from "@chemdraft/chem-core";
import type { ExportWarning } from "@chemdraft/export-engine";
import { drawsStereo } from "./drawnStereo";

export {
  carriesFlatDrawing, flatDrawingKey, isTilted, keepsFlatDrawing, moleculeBeforeTilt, moleculeGraphText, withCommittedFlatDrawings, withFlatDrawingMoved,
  withFlatDrawingOfTilt, withJoinedFlatDrawings, withoutFlatDrawing, withSettledFlatDrawing,
  type FlatDrawing, type WholeMoleculeMotion
} from "@chemdraft/chem-core";

export const FLAT_DRAWING_DROPPED_CODE = "document.flat_drawing_dropped";

/**
 * A document as read from a file, without the records that do not describe it: broken ones, and those of a molecule that
 * a release without the record edited, moved or flipped. Only then can the picture have changed unseen, so the stored
 * picture key is asked here and nowhere else. One warning tells the user that these molecules now mean what their picture
 * shows; `source` names the document it is about when an open offers two.
 */
export function openedFlatDrawings(document: ChemDraftDocument, source?: string):
  { document: ChemDraftDocument; warnings: { code: string; message: string; sourceObjectId?: string }[] } {
  const dropped: MoleculeObject[] = [];
  const opened = mapMoleculesWithFlatDrawings(document, (molecule) => {
    if (molecule.compatibility?.unknown?.[flatDrawingKey] === undefined || flatDrawingMatchesOpenedPicture(molecule)) return molecule;
    dropped.push(molecule);
    return withoutFlatDrawing(molecule);
  });
  const named = dropped.filter(drawsStereo);
  if (named.length === 0) return { document: opened, warnings: [] };
  return { document: opened, warnings: [{ code: FLAT_DRAWING_DROPPED_CODE,
    message: `${source ? `${source}: ` : ""}${named.length === 1
      ? "A tilted structure no longer matches its stored flat drawing. It is now read as it is drawn."
      : `${named.length} tilted structures no longer match their stored flat drawings. They are now read as they are drawn.`}`,
    ...(named.length === 1 ? { sourceObjectId: named[0]!.id } : {}) }] };
}

export const WRITTEN_BEFORE_TILT_CODE = "export.written_from_flat_drawing";

/**
 * The line that goes with a text (SMILES, InChI, a name) written from the flat drawing, or none: a molecule that is not
 * tilted, or that has no stereochemistry, reads the same from its picture. `number`: its place in the export, from 1.
 */
export function writtenBeforeTiltWarnings(molecule: MoleculeObject, number: number): ExportWarning[] {
  return isTilted(molecule) && drawsStereo(molecule) ? [{ code: WRITTEN_BEFORE_TILT_CODE, severity: "info", objectId: molecule.id,
    message: `Molecule ${number} is tilted; written from the drawing before the tilt.` }] : [];
}

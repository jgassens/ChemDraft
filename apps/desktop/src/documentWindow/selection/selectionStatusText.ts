import { electronMarkName } from "../../electronMarkDrop";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import { findDocumentObject } from "../documentLookup";
import type { NativeMoleculeSelectionPart } from "../types/selectionTypes";

export function selectionSubtractStatusLabel(selection: { objectIds: readonly string[]; nativeSelection?: NativeMoleculeSelectionPart }): string {
  const removedCount = selection.objectIds.length + (selection.nativeSelection ? 1 : 0);
  if (removedCount === 0) {
    return "Selection unchanged";
  }
  return removedCount === 1 ? "Subtracted from selection" : `Subtracted ${removedCount} items from selection`;
}

export function objectSelectionStatusLabel(document: ChemDraftDocument): string {
  const { objectIds } = document.selection;
  if (objectIds.length === 1) {
    const object = findDocumentObject(document, objectIds[0]);
    if (object?.type === "bracket") return "Selected bracket";
    if (object?.type === "group") return "Selected group";
    if (object?.type === "electron-mark") return `Selected ${electronMarkName(object).toLowerCase()}`;
  }
  return selectionStatusLabel({ objectIds });
}

export function selectionStatusLabel(selection: {
  objectIds: readonly string[];
  nativeSelection?: NativeMoleculeSelectionPart;
  /** Phase 7: when a selection spans several molecules, the aggregate drives the label. */
  nativeSelections?: readonly NativeMoleculeSelectionPart[];
}): string {
  const nativeSelections = selection.nativeSelections ?? (selection.nativeSelection ? [selection.nativeSelection] : []);
  const partHostIds = new Set(nativeSelections.map(part => part.objectId));
  const wholeObjectCount = selection.objectIds.filter(objectId => !partHostIds.has(objectId)).length;
  if (nativeSelections.length > 1 || (nativeSelections.length > 0 && wholeObjectCount > 0)) {
    let atoms = 0;
    let bonds = 0;
    let rings = 0;
    for (const part of nativeSelections) {
      if (part.kind === "atom") {
        atoms += 1;
      } else if (part.kind === "bond") {
        bonds += 1;
      } else if (part.kind === "ring") {
        rings += 1;
      } else if (part.kind === "rings") {
        rings += part.rings.length;
      } else {
        atoms += part.atomIds.length;
        bonds += part.bondIds.length;
      }
    }
    if (wholeObjectCount > 0) {
      const count = atoms + bonds + rings;
      return `Selected ${count} molecule ${count === 1 ? "part" : "parts"} and ${wholeObjectCount} ${wholeObjectCount === 1 ? "object" : "objects"}`;
    }
    if (rings > 0 && atoms === 0 && bonds === 0) {
      return `Selected ${rings} rings`;
    }
    if (rings === 0) {
      return `Selected ${atoms + bonds} molecule parts`;
    }
    return `Selected ${atoms + bonds + rings} molecule parts`;
  }

  if (selection.nativeSelection?.kind === "atom") {
    return "Selected atom";
  }

  if (selection.nativeSelection?.kind === "bond") {
    return "Selected bond";
  }

  if (selection.nativeSelection?.kind === "ring") {
    return "Selected ring";
  }

  if (selection.nativeSelection?.kind === "rings") {
    return `Selected ${selection.nativeSelection.rings.length} rings`;
  }

  if (selection.nativeSelection?.kind === "parts") {
    const count = selection.nativeSelection.atomIds.length + selection.nativeSelection.bondIds.length;
    return count === 1 ? "Selected molecule part" : `Selected ${count} molecule parts`;
  }

  if (selection.objectIds.length === 1) {
    return "Selected object";
  }

  if (selection.objectIds.length > 1) {
    return `Selected ${selection.objectIds.length} objects`;
  }

  return "No selection";
}

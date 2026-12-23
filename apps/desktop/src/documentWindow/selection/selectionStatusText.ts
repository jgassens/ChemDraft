import { electronMarkName } from "../../electronMarkDrop";
import { isDashedSingleBond, isDativeBond, isHydrogenBond, type ChemDraftDocument, type MoleculeBond } from "@chemdraft/chem-core";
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

/**
 * The kind a bond is, when the status line names it: a hydrogen bond, a dashed single bond, or a
 * dative bond (an arrow, or dashes as every dative bond was drawn before). They can look alike on
 * the page, so the status line is where they are told apart. Undefined for any other bond.
 */
export function nativeBondKindName(bond: MoleculeBond): string | undefined {
  if (isHydrogenBond(bond)) return "hydrogen bond";
  if (isDashedSingleBond(bond)) return "dashed single bond";
  if (isDativeBond(bond)) return "dative bond";
  return undefined;
}

/** "Selected bond", naming the bond's kind where {@link nativeBondKindName} has one. */
export function selectedBondStatusLabel(document: ChemDraftDocument | undefined, objectId: string, bondId: string): string {
  const object = document ? findDocumentObject(document, objectId) : undefined;
  const bond = object?.type === "molecule" ? object.bonds.find(candidate => candidate.id === bondId) : undefined;
  const kind = bond && nativeBondKindName(bond);
  return kind ? `Selected ${kind}` : "Selected bond";
}

export function selectionStatusLabel(selection: {
  objectIds: readonly string[];
  nativeSelection?: NativeMoleculeSelectionPart;
  /** Phase 7: when a selection spans several molecules, the aggregate drives the label. */
  nativeSelections?: readonly NativeMoleculeSelectionPart[];
}, document?: ChemDraftDocument): string {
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
    return selectedBondStatusLabel(document, selection.nativeSelection.objectId, selection.nativeSelection.bondId);
  }

  if (selection.nativeSelection?.kind === "ring") {
    return "Selected ring";
  }

  if (selection.nativeSelection?.kind === "rings") {
    return `Selected ${selection.nativeSelection.rings.length} rings`;
  }

  if (selection.nativeSelection?.kind === "parts") {
    const { atomIds, bondIds, objectId } = selection.nativeSelection;
    const count = atomIds.length + bondIds.length;
    const named = count === 1 && bondIds.length === 1 ? selectedBondStatusLabel(document, objectId, bondIds[0]!) : undefined;
    if (named && named !== "Selected bond") return named;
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

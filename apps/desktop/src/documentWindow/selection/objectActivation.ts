import { moleculeDrawingHidden } from "@chemdraft/document-workflow-core";
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import type { NativeMoleculeDeleteTarget } from "../../documentWorkflow";
import { type HoverShortcutTables, defaultHoverShortcuts } from "../../keybindingScheme";
import { findDocumentObject } from "../documentLookup";
import type { NativeMoleculeSelectionPart } from "../types/selectionTypes";

export function shouldActivateDocumentObject(object: DocumentObject | undefined, activeToolKind: string): boolean {
  return object !== undefined && activeToolKind === "selection";
}

export function shouldDragDocumentObject(object: DocumentObject | undefined, activeToolKind: string, directElectronMarkEditing = false): boolean {
  if (activeToolKind === "selection") {
    return true;
  }

  return activeToolKind === "charge" && object?.type === "electron-mark" &&
    (directElectronMarkEditing || object.markKind === "charge");
}

export function shouldOpenMoleculeEditorFromObjectClick(
  object: DocumentObject | undefined,
  activeToolKind: string,
  clickCount: number
): object is MoleculeObject {
  void object;
  void activeToolKind;
  void clickCount;
  return false;
}

export function hoveredNativeTargetShortcutCommand(
  target: NativeMoleculeDeleteTarget | undefined,
  key: string,
  tables?: HoverShortcutTables
): string | undefined {
  if (target?.kind !== "atom" && target?.kind !== "bond") return undefined;
  if (tables) return tables[target.kind].get(key);
  const defaults = defaultHoverShortcuts(target.kind);
  return Object.hasOwn(defaults, key) ? defaults[key] : undefined;
}

export function activeNativeTargetShortcutCommand(
  document: ChemDraftDocument,
  selectedPart: NativeMoleculeSelectionPart | undefined,
  hoveredTarget: NativeMoleculeDeleteTarget | undefined,
  key: string,
  tables?: HoverShortcutTables
): string | undefined {
  if (key === "." && hoveredTarget?.kind !== "atom") return undefined;
  return hoveredNativeTargetShortcutCommand(
    hoveredTarget ?? nativeDeleteTargetFromSelectionPart(document, selectedPart),
    key,
    tables
  );
}

export function nativeDeleteTargetFromSelectionPart(
  document: ChemDraftDocument,
  part: NativeMoleculeSelectionPart | undefined
): NativeMoleculeDeleteTarget | undefined {
  if (!part) {
    return undefined;
  }

  const object = findDocumentObject(document, part.objectId);
  // A hidden drawing has no part to act on, though a key may still hold one from before it was hidden.
  if (object?.type !== "molecule" || moleculeDrawingHidden(object)) {
    return undefined;
  }

  if (part.kind === "atom") {
    return object.atoms.some((atom) => atom.id === part.atomId)
      ? {
          objectId: part.objectId,
          kind: "atom",
          atomId: part.atomId,
          distanceToPointer: 0
        }
      : undefined;
  }

  if (part.kind !== "bond") {
    return undefined;
  }

  const bond = object.bonds.find((candidate) => candidate.id === part.bondId);
  return bond
    ? {
        objectId: part.objectId,
        kind: "bond",
        bondId: bond.id,
        fromAtomId: bond.fromAtomId,
        toAtomId: bond.toAtomId,
        distanceToPointer: 0
      }
    : undefined;
}

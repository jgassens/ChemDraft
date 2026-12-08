import {
  type BondRef, type ChemDraftDocument, type DocumentObject, type DocumentPatch, type MoleculeObject, type ObjectReorderPlacement,
  applyPatches
} from "@chemdraft/chem-core";
import { type ResolvedBondCrossing, bondRefKey, planPageSvgRender, sameBondRef } from "@chemdraft/layout-engine";
import { reorderSelectedDocumentObject, reorderedLayerObjectIds, selectedLayerObjectIds } from "../../documentWorkflow";
import type {
  BondDepthCommandId, BondDepthContext, BondDepthMenuCrossing, LayerCommandSelectionResult, NativeMoleculeSelectionPart
} from "../types/selectionTypes";
import { nativeSelectionAtomIds, nativeSelectionBondIds } from "./nativeSelectionParts";

export function bondDepthRefsFromNativeSelection(
  part: NativeMoleculeSelectionPart | undefined,
  document?: ChemDraftDocument
): BondRef[] {
  const molecule = part && document
    ? nativeMoleculeForSelectionPart(document, part)
    : undefined;
  const atomIds = new Set(nativeSelectionAtomIds(part));
  const explicitBondIds = nativeSelectionBondIds(part);
  const incidentBondIds = molecule
    ? molecule.bonds
        .filter((bond) => atomIds.has(bond.fromAtomId) || atomIds.has(bond.toAtomId))
        .map((bond) => bond.id)
    : [];

  return uniqueBondRefs([...explicitBondIds, ...incidentBondIds].map((bondId) => ({
    objectId: part?.objectId ?? "",
    bondId
  })).filter((ref) => ref.objectId.length > 0));
}

export function bondDepthContextFromNativeSelection(
  part: NativeMoleculeSelectionPart | undefined,
  crossings: readonly ResolvedBondCrossing[],
  document?: ChemDraftDocument
): BondDepthContext | undefined {
  const targetBondRefs = uniqueBondRefs(bondDepthRefsFromNativeSelection(part, document));
  if (targetBondRefs.length === 0) {
    return undefined;
  }

  const relevantCrossings = crossings
    .filter((crossing) => crossing.bonds.some((ref) => bondRefInSet(ref, targetBondRefs)))
    .map(menuCrossingFromResolved);
  if (relevantCrossings.length === 0) {
    return undefined;
  }

  return {
    targetBondRefs,
    relevantCrossings,
    hasOverrides: relevantCrossings.some((crossing) => crossing.hasOverride)
  };
}

export function applyLayerCommandToDocumentSelection(
  document: ChemDraftDocument,
  commandId: string,
  options: {
    selectedNativeMoleculePart?: NativeMoleculeSelectionPart;
    crossings?: readonly ResolvedBondCrossing[];
  } = {}
): LayerCommandSelectionResult {
  const placement = objectLayerPlacementForCommandId(commandId);
  if (!placement) {
    return { document };
  }

  const bondDepthCommandId = bondDepthCommandIdForObjectLayerCommand(commandId);
  if (options.selectedNativeMoleculePart && bondDepthCommandId) {
    const page = document.pages[0];
    const crossings = options.crossings ?? planPageSvgRender(page).crossings;
    const bondDepthContext = bondDepthContextFromNativeSelection(
      options.selectedNativeMoleculePart,
      crossings,
      document
    );
    const patches = planBondDepthPatches(page.id, bondDepthContext, bondDepthCommandId);
    return {
      document: patches.length > 0 ? applyPatches(document, patches) : document,
      placement,
      bondDepthCommandId,
      bondDepthContext
    };
  }

  return {
    document: reorderSelectedDocumentObjectWithCrossingDefaults(document, placement),
    placement
  };
}

export function bondDepthCommandIdForObjectLayerCommand(commandId: string): BondDepthCommandId | undefined {
  if (commandId === "layout.bringToFront" || commandId === "layout.bringForward") {
    return "bondDepth.bringInFront";
  }

  if (commandId === "layout.sendToBack" || commandId === "layout.sendBackward") {
    return "bondDepth.sendBehind";
  }

  return undefined;
}

function objectLayerPlacementForCommandId(commandId: string): ObjectReorderPlacement | undefined {
  if (commandId === "layout.bringToFront") {
    return "front";
  }

  if (commandId === "layout.bringForward") {
    return "forward";
  }

  if (commandId === "layout.sendToBack") {
    return "back";
  }

  if (commandId === "layout.sendBackward") {
    return "backward";
  }

  return undefined;
}

function nativeMoleculeForSelectionPart(
  document: ChemDraftDocument,
  part: NativeMoleculeSelectionPart
): MoleculeObject | undefined {
  return document.pages
    .flatMap((page) => page.objects)
    .find((object): object is MoleculeObject =>
      object.type === "molecule" && object.id === part.objectId
    );
}

export function planBondDepthPatches(
  pageId: string,
  context: BondDepthContext | undefined,
  commandId: BondDepthCommandId
): DocumentPatch[] {
  if (!context) {
    return [];
  }

  if (commandId === "bondDepth.useDefault") {
    return context.relevantCrossings
      .filter((crossing) => crossing.hasOverride)
      .map((crossing) => ({
        op: "clearCrossingOverride",
        pageId,
        bonds: crossing.bonds
      }));
  }

  return context.relevantCrossings.flatMap((crossing) => {
    const crossingTargets = crossing.bonds.filter((ref) => bondRefInSet(ref, context.targetBondRefs));
    if (crossingTargets.length !== 1) {
      return [];
    }

    const target = crossingTargets[0];
    if (commandId === "bondDepth.bringInFront") {
      return sameBondRef(crossing.front, target)
        ? []
        : [{
            op: "setCrossingOverride",
            pageId,
            crossing: { bonds: crossing.bonds, front: target }
          }];
    }

    const other = crossing.bonds.find((ref) => !sameBondRef(ref, target));
    return other && sameBondRef(crossing.front, target)
      ? [{
          op: "setCrossingOverride",
          pageId,
          crossing: { bonds: crossing.bonds, front: other }
        }]
      : [];
  });
}

export function isBondDepthCommandId(commandId: string): commandId is BondDepthCommandId {
  return commandId === "bondDepth.bringInFront" ||
    commandId === "bondDepth.sendBehind" ||
    commandId === "bondDepth.useDefault";
}

export function crossingClearPatchesForObjectLayerPlacement(
  page: ChemDraftDocument["pages"][number],
  objectIds: string | readonly string[],
  placement: ObjectReorderPlacement
): DocumentPatch[] {
  const selectedObjectIds = Array.isArray(objectIds) ? objectIds : [objectIds];
  const affectedObjectIds = objectLayerPlacementAffectedObjectIds(page.objects, selectedObjectIds, placement);
  if (affectedObjectIds.length === 0) {
    return [];
  }

  const selected = new Set(selectedObjectIds);
  const affected = new Set(affectedObjectIds);
  return page.crossings
    .filter((crossing) => crossingTouchesSelectedAndAffectedObject(crossing.bonds, selected, affected))
    .map((crossing) => ({
      op: "clearCrossingOverride",
      pageId: page.id,
      bonds: crossing.bonds
    }));
}

export function reorderSelectedDocumentObjectWithCrossingDefaults(
  document: ChemDraftDocument,
  placement: ObjectReorderPlacement
): ChemDraftDocument {
  const objectIds = selectedLayerObjectIds(document);
  if (objectIds.length === 0) {
    return document;
  }

  const page = document.pages.find((candidate) => objectIds.some((objectId) =>
    candidate.objects.some((object) => object.id === objectId)
  ));
  if (!page) {
    return document;
  }

  const crossingPatches = crossingClearPatchesForObjectLayerPlacement(page, objectIds, placement);
  const reordered = reorderSelectedDocumentObject(document, placement);
  return crossingPatches.length > 0 ? applyPatches(reordered, crossingPatches) : reordered;
}

function objectLayerPlacementAffectedObjectIds(
  objects: readonly DocumentObject[],
  objectIds: string | readonly string[],
  placement: ObjectReorderPlacement
): string[] {
  const currentOrder = objects.map((object) => object.id);
  const candidateObjectIds = Array.isArray(objectIds) ? objectIds : [objectIds];
  const selected = new Set(candidateObjectIds.filter((objectId) => currentOrder.includes(objectId)));
  if (selected.size === 0) {
    return [];
  }

  if (placement === "front" || placement === "back") {
    return currentOrder.filter((objectId) => !selected.has(objectId));
  }

  const nextOrder = reorderedLayerObjectIds(currentOrder, candidateObjectIds, placement);
  return currentOrder.filter((objectId, index) =>
    !selected.has(objectId) && nextOrder[index] !== objectId
  );
}

function crossingTouchesSelectedAndAffectedObject(
  bonds: readonly [BondRef, BondRef],
  selectedObjectIds: ReadonlySet<string>,
  affectedObjectIds: ReadonlySet<string>
): boolean {
  const [first, second] = bonds;
  return (selectedObjectIds.has(first.objectId) && affectedObjectIds.has(second.objectId)) ||
    (selectedObjectIds.has(second.objectId) && affectedObjectIds.has(first.objectId));
}

export function bondDepthStatusForCommand(commandId: BondDepthCommandId): string {
  if (commandId === "bondDepth.bringInFront") {
    return "Brought bond depth forward";
  }
  if (commandId === "bondDepth.sendBehind") {
    return "Sent bond depth behind";
  }
  return "Restored default bond depth";
}

function menuCrossingFromResolved(crossing: ResolvedBondCrossing): BondDepthMenuCrossing {
  return {
    key: crossing.key,
    bonds: crossing.bonds,
    front: crossing.front,
    back: crossing.back,
    hasOverride: crossing.hasOverride
  };
}

function uniqueBondRefs(refs: readonly BondRef[]): BondRef[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = bondRefKey(ref);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function bondRefInSet(ref: BondRef, refs: readonly BondRef[]): boolean {
  return refs.some((candidate) => sameBondRef(candidate, ref));
}

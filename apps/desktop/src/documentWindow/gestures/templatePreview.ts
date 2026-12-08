import type { MoleculeObject } from "@chemdraft/chem-core";
import {
  type NativeMoleculeDeleteHit, type NativeMoleculeDeleteTarget, type NativeMoleculeHitTolerance, type NativeMoleculeTemplateId,
  type NativeTemplatePlacementPlan, doubleBondSideForPoint
} from "../../documentWorkflow";
import type { ClientPoint } from "../types/canvasTypes";
import type { NativeDoubleBondSidePreview } from "../types/gestureStateTypes";

/** Plain canvas keys wait for a newly opened inline editor to receive focus; command chords route. */
export function shouldBlockPendingInlineEditorCanvasKey(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey">
): boolean {
  return !event.metaKey && !event.ctrlKey;
}

/** The stable portion of a template-hover cache key, known before the placement is planned. */
export function nativeTemplatePreviewTargetKey(
  templateId: NativeMoleculeTemplateId,
  target: NativeMoleculeDeleteTarget | undefined,
  point: ClientPoint
): string {
  if (!target) {
    return ["standalone", templateId, Math.round(point.x / 4), Math.round(point.y / 4)].join("|");
  }
  return [templateId, target.objectId, target.kind, target.kind === "bond" ? target.bondId : target.atomId].join("|");
}

/** Rejected attachment plans follow the pointer; successful fuse/spiro plans stay target-stable. */
export function shouldReplanNativeTemplatePreview(
  cachedTargetKey: string | undefined,
  targetKey: string,
  cachedPlan: NativeTemplatePlacementPlan | undefined
): boolean {
  return cachedTargetKey !== targetKey || Boolean(cachedPlan?.fallbackReason);
}

/**
 * A fallback ring's clear placement is selected from the pointer position, unlike a fuse/spiro
 * plan. Keep that point in its cache key so the ring painted at the last hover is the ring clicked.
 */
export function nativeTemplatePreviewKey(
  templateId: NativeMoleculeTemplateId,
  target: NativeMoleculeDeleteTarget | undefined,
  point: ClientPoint,
  plan: NativeTemplatePlacementPlan | undefined
): string {
  const targetKey = nativeTemplatePreviewTargetKey(templateId, target, point);
  if (!target) return targetKey;
  return plan?.fallbackReason
    ? [targetKey, point.x, point.y].join("|")
    : targetKey;
}

export function nativeDoubleBondSidePreviewFromHit(
  objectId: string,
  molecule: MoleculeObject,
  hit: NativeMoleculeDeleteHit,
  point: ClientPoint,
  hitTolerance: NativeMoleculeHitTolerance
): NativeDoubleBondSidePreview | undefined {
  if (hit.kind !== "bond") {
    return undefined;
  }

  const bond = molecule.bonds.find((candidate) => candidate.id === hit.bondId);
  if (!bond || bond.order !== "double") {
    return undefined;
  }

  const side = doubleBondSideForPoint(molecule, bond, point, hitTolerance);
  return side ? { objectId, bondId: bond.id, side } : undefined;
}

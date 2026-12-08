import type { ChemDraftDocument } from "@chemdraft/chem-core";
import {
  objectColorForCommand, objectEffectColorForCommand, objectEffectDisableForCommand, objectEffectForCommand,
  objectEffectOpacityForCommand, objectEffectSizeForCommand, objectOpacityForCommand, objectPaintTypeForCommand, objectStyleNoneCommands
} from "../../commands";
import {
  type GraphicStylePaintTarget, type NativeMoleculeRingTarget, applyMoleculeRingEffect, applyMoleculeRingEffectColor,
  applyMoleculeRingEffectOpacity, applyMoleculeRingEffectSize, applyMoleculeRingFillColor, applyMoleculeRingFillNone,
  applyMoleculeRingFillOpacity, clearMoleculeRingStyles, deactivateMoleculeRingEffect
} from "../../documentWorkflow";
import { findDocumentObject } from "../documentLookup";

export type ObjectStyleRingOverrideMode = "prompt" | "keep" | "clear";
export type ObjectStyleCommandApplyResult = {
  document: ChemDraftDocument;
  handled: boolean;
  targeted: boolean;
  message: string;
  needsRingOverrideChoice?: boolean;
  ringOverrideObjectIds?: string[];
};

export function applyObjectStyleCommandToMoleculeRings(
  currentDocument: ChemDraftDocument,
  commandId: string,
  target: GraphicStylePaintTarget,
  ringTargets: readonly NativeMoleculeRingTarget[]
): ObjectStyleCommandApplyResult {
  const unsupportedRingResult = (message: string): ObjectStyleCommandApplyResult => ({
    document: currentDocument,
    handled: true,
    targeted: false,
    message
  });

  const applyToRings = (
    update: (document: ChemDraftDocument, target: NativeMoleculeRingTarget) => ChemDraftDocument,
    singularMessage: string,
    pluralMessage: string
  ): ObjectStyleCommandApplyResult => ({
    document: ringTargets.reduce(update, currentDocument),
    handled: true,
    targeted: ringTargets.length > 0,
    message: ringTargets.length === 1 ? singularMessage : pluralMessage
  });

  const noneCommand = objectStyleNoneCommands.find((command) => command.id === commandId);
  if (noneCommand) {
    return noneCommand.target === "fill"
      ? applyToRings(
          (nextDocument, ringTarget) => applyMoleculeRingFillNone(nextDocument, ringTarget),
          "Removed selected ring fill",
          `Removed ${ringTargets.length} selected ring fills`
        )
      : unsupportedRingResult("Selected rings do not have an Art stroke");
  }

  const paintType = objectPaintTypeForCommand(commandId);
  if (paintType) {
    if (target !== "fill") {
      return unsupportedRingResult("Selected rings do not have an Art stroke");
    }
    if (paintType === "none") {
      return applyToRings(
        (nextDocument, ringTarget) => applyMoleculeRingFillNone(nextDocument, ringTarget),
        "Removed selected ring fill",
        `Removed ${ringTargets.length} selected ring fills`
      );
    }
    if (paintType === "solid") {
      return applyToRings(
        (nextDocument, ringTarget) => applyMoleculeRingFillColor(
          nextDocument,
          ringTarget,
          moleculeRingSolidFallbackColor(currentDocument, ringTarget)
        ),
        "Updated selected ring fill paint",
        `Updated ${ringTargets.length} selected ring fill paints`
      );
    }
    return unsupportedRingResult("Selected rings support solid fill only");
  }

  const opacity = objectOpacityForCommand(commandId);
  if (opacity) {
    return opacity.key === "fillOpacity"
      ? applyToRings(
          (nextDocument, ringTarget) => applyMoleculeRingFillOpacity(nextDocument, ringTarget, opacity.value),
          "Updated selected ring fill opacity",
          `Updated ${ringTargets.length} selected ring fill opacities`
        )
      : unsupportedRingResult("Selected rings do not have object opacity");
  }

  const disabledEffectKind = objectEffectDisableForCommand(commandId);
  if (disabledEffectKind) {
    return applyToRings(
      (nextDocument, ringTarget) => deactivateMoleculeRingEffect(nextDocument, ringTarget, disabledEffectKind),
      `Disabled selected ring ${disabledEffectKind} effect`,
      `Disabled ${ringTargets.length} selected ring ${disabledEffectKind} effects`
    );
  }

  const effectKind = objectEffectForCommand(commandId);
  if (effectKind) {
    return applyToRings(
      (nextDocument, ringTarget) => applyMoleculeRingEffect(nextDocument, ringTarget, effectKind),
      effectKind === "none" ? "Cleared selected ring effects" : `Applied selected ring ${effectKind} effect`,
      effectKind === "none"
        ? `Cleared ${ringTargets.length} selected ring effects`
        : `Applied ${ringTargets.length} selected ring ${effectKind} effects`
    );
  }

  const effectColor = objectEffectColorForCommand(commandId);
  if (effectColor) {
    return applyToRings(
      (nextDocument, ringTarget) =>
        applyMoleculeRingEffectColor(nextDocument, ringTarget, effectColor.effectKind, effectColor.color),
      `Updated selected ring ${effectColor.effectKind} color`,
      `Updated ${ringTargets.length} selected ring ${effectColor.effectKind} colors`
    );
  }

  const effectOpacity = objectEffectOpacityForCommand(commandId);
  if (effectOpacity) {
    return applyToRings(
      (nextDocument, ringTarget) =>
        applyMoleculeRingEffectOpacity(nextDocument, ringTarget, effectOpacity.effectKind, effectOpacity.opacity),
      `Updated selected ring ${effectOpacity.effectKind} opacity`,
      `Updated ${ringTargets.length} selected ring ${effectOpacity.effectKind} opacities`
    );
  }

  const effectSize = objectEffectSizeForCommand(commandId);
  if (effectSize) {
    return applyToRings(
      (nextDocument, ringTarget) =>
        applyMoleculeRingEffectSize(nextDocument, ringTarget, effectSize.effectKind, effectSize.size),
      `Updated selected ring ${effectSize.effectKind} size`,
      `Updated ${ringTargets.length} selected ring ${effectSize.effectKind} sizes`
    );
  }

  const selectedColor = objectColorForCommand(commandId);
  if (selectedColor) {
    return target === "fill"
      ? applyToRings(
          (nextDocument, ringTarget) => applyMoleculeRingFillColor(nextDocument, ringTarget, selectedColor),
          "Updated selected ring fill",
          `Updated ${ringTargets.length} selected ring fills`
        )
      : unsupportedRingResult("Selected rings do not have an Art stroke");
  }

  return { document: currentDocument, handled: false, targeted: false, message: "" };
}

export function objectStyleResultWithRingOverrideChoice(
  currentDocument: ChemDraftDocument,
  result: ObjectStyleCommandApplyResult,
  moleculeObjectIds: readonly string[],
  mode: ObjectStyleRingOverrideMode
): ObjectStyleCommandApplyResult {
  if (!result.handled || !result.targeted) {
    return result;
  }

  const objectIdsWithRingOverrides = moleculeObjectIdsWithRingOverrides(currentDocument, moleculeObjectIds);
  if (objectIdsWithRingOverrides.length === 0) {
    return result;
  }

  if (mode === "clear") {
    return {
      ...result,
      document: clearMoleculeRingStyles(result.document, objectIdsWithRingOverrides),
      message: `${result.message}; cleared ring overrides`
    };
  }

  if (mode === "keep") {
    return result;
  }

  return {
    ...result,
    document: currentDocument,
    needsRingOverrideChoice: true,
    ringOverrideObjectIds: objectIdsWithRingOverrides
  };
}

function moleculeObjectIdsWithRingOverrides(
  document: ChemDraftDocument,
  objectIds: readonly string[]
): string[] {
  return objectIds.filter((objectId) => {
    const object = findDocumentObject(document, objectId);
    if (object?.type !== "molecule") {
      return false;
    }

    const ringStyles = object.style.ringStyles;
    return Boolean(
      ringStyles &&
      typeof ringStyles === "object" &&
      !Array.isArray(ringStyles) &&
      Object.keys(ringStyles).length > 0
    );
  });
}

function moleculeRingSolidFallbackColor(
  document: ChemDraftDocument,
  target: NativeMoleculeRingTarget
): string {
  const object = findDocumentObject(document, target.objectId);
  if (object?.type !== "molecule") {
    return "#111111";
  }

  const ringStyle = moleculeRingStyleRecord(object.style.ringStyles, target.ringKey);
  const ringPaint = graphicPaintRecordColor(ringStyle.fillPaint);
  if (ringPaint) {
    return ringPaint;
  }

  const ringFillColor = metadataStyleString(ringStyle.fillColor);
  if (ringFillColor && ringFillColor.toLowerCase() !== "none") {
    return ringFillColor;
  }

  const objectPaint = graphicPaintRecordColor(object.style.fillPaint);
  if (objectPaint) {
    return objectPaint;
  }

  const objectFillColor = metadataStyleString(object.style.fillColor);
  return objectFillColor && objectFillColor.toLowerCase() !== "none"
    ? objectFillColor
    : "#111111";
}

function moleculeRingStyleRecord(value: unknown, ringKey: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const style = (value as Record<string, unknown>)[ringKey];
  return style && typeof style === "object" && !Array.isArray(style)
    ? style as Record<string, unknown>
    : {};
}

function graphicPaintRecordColor(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const paint = value as Record<string, unknown>;
  return paint.kind === "solid" ? metadataStyleString(paint.color) : undefined;
}

function metadataStyleString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

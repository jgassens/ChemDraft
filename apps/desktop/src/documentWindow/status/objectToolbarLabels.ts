import type { DocumentObject, MoleculeObject, NativeDrawingStyle } from "@chemdraft/chem-core";
import { styleColorMapValue } from "@chemdraft/layout-engine";
import { documentObjectSupportsArtTransform } from "../canvas/objectProjection";
import type { NativeMoleculeSelectionPart } from "../types/selectionTypes";

export function documentObjectToolbarColor(object: DocumentObject): string {
  if (object.type === "graphic") {
    const fillColor = metadataStringValue(object.style.fillColor);
    if (fillColor && fillColor.toLowerCase() !== "none") {
      return metadataColor(fillColor, object.style.strokeColor, object.style.color, "#111111");
    }
    return metadataColor(object.style.strokeColor, object.style.color, "#111111");
  }

  return metadataColor(object.style.color, object.style.strokeColor, object.style.fillColor, "#111111");
}

export function documentObjectTransformLabel(object: DocumentObject | undefined, directElectronMarkEditing = false): string {
  if (object?.type === "text") {
    return "text box";
  }
  if (object?.type === "molecule") {
    return "selected molecule";
  }
  if (object?.type === "electron-mark") {
    return "electron mark";
  }
  if (object && documentObjectSupportsArtTransform(object, directElectronMarkEditing)) {
    return "selected art object";
  }
  return "selected object";
}

function metadataColor(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0 && value.trim().toLowerCase() !== "none") {
      return value.trim();
    }
  }
  return "#111111";
}

function metadataStringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

// BASE colors (the user's chosen per-part color, NO perspective depth tint) — used by
// the toolbar color reflection. The depth-cued renderer colors live in layout-engine
// (`nativeMoleculeBondColor` there) and intentionally do NOT share these names.
function nativeMoleculeBaseBondColor(
  object: MoleculeObject,
  bondId: string,
  drawingStyle: NativeDrawingStyle
): string {
  return styleColorMapValue(object.style.bondColors, bondId) ?? drawingStyle.bondColor;
}

function nativeMoleculeBaseAtomLabelColor(
  object: MoleculeObject,
  atomId: string,
  drawingStyle: NativeDrawingStyle
): string {
  return styleColorMapValue(object.style.atomLabelColors, atomId) ?? drawingStyle.atomLabelColor;
}

export function nativeMoleculeSelectionColor(
  object: MoleculeObject,
  part: NativeMoleculeSelectionPart,
  drawingStyle: NativeDrawingStyle
): string {
  if (part.kind === "atom") {
    return nativeMoleculeBaseAtomLabelColor(object, part.atomId, drawingStyle);
  }

  if (part.kind === "bond") {
    return nativeMoleculeBaseBondColor(object, part.bondId, drawingStyle);
  }

  if (part.kind === "ring" || part.kind === "rings") {
    return drawingStyle.bondColor;
  }

  const firstBondId = part.bondIds[0];
  if (firstBondId) {
    return nativeMoleculeBaseBondColor(object, firstBondId, drawingStyle);
  }

  const firstAtomId = part.atomIds[0];
  return firstAtomId
    ? nativeMoleculeBaseAtomLabelColor(object, firstAtomId, drawingStyle)
    : drawingStyle.bondColor;
}

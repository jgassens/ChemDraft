import type { DocumentObject } from "@chemdraft/chem-core";
import { holdsStoredModel3d } from "@chemdraft/document-workflow-core";
import { shownStoredModel3d } from "@chemdraft/layout-engine";
import { graphicObjectIsFreehandPath } from "../documentLookup";
import { documentObjectSupportsArtTransform } from "./objectProjection";

export type ObjectShiftRotationHandles = "none" | "rotate" | "rotate-and-tilt";

export function objectShiftRotationHandles(
  object: DocumentObject,
  { directElectronMarkEditing = false, modelOnly, frameHidden = false, handlesAlreadyVisible = false }: {
    directElectronMarkEditing?: boolean;
    modelOnly?: boolean;
    frameHidden?: boolean;
    handlesAlreadyVisible?: boolean;
  } = {}
): ObjectShiftRotationHandles {
  if (frameHidden || handlesAlreadyVisible) return "none";
  if (object.type === "text") return "rotate";
  if (object.type === "molecule") {
    const storedModelOnly = modelOnly ?? (holdsStoredModel3d(object) && shownStoredModel3d(object)?.show === "3d");
    return storedModelOnly ? "rotate" : "rotate-and-tilt";
  }
  if (!documentObjectSupportsArtTransform(object, directElectronMarkEditing)) return "none";
  return object.type === "electron-mark" || (object.type === "graphic" && graphicObjectIsFreehandPath(object))
    ? "rotate"
    : "rotate-and-tilt";
}

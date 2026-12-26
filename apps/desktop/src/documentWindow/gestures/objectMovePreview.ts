import type { DocumentPage } from "@chemdraft/chem-core";
import type { PageSvgElementFragment } from "@chemdraft/layout-engine";
import { resolveGroupedDocumentObjectIds } from "../../documentWorkflow";
import { formatSvgNumber, pageScaledCssPx } from "../canvasPrimitives";
import { findDocumentObject } from "../documentLookup";
import type { ObjectDragState } from "../types/gestureStateTypes";

export function graphicObjectIdsForCssDragPreview(drag: ObjectDragState): string[] | undefined {
  const objectIds = drag.groupObjectIds && drag.groupObjectIds.length > 1
    ? [...drag.groupObjectIds]
    : [drag.objectId];
  return objectIds.every((objectId) => findDocumentObject(drag.startDocument, objectId)?.type === "graphic")
    ? objectIds
    : undefined;
}

/** Include group descendants and the atom-anchored marks carried by the move commit. */
export function objectIdsForRetainedMovePreview(drag: ObjectDragState): string[] {
  const objects = drag.startDocument.pages[0].objects;
  const ids = new Set(resolveGroupedDocumentObjectIds(objects, drag.groupObjectIds ?? [drag.objectId]));
  const atomsByMolecule = new Map(objects.flatMap(object => object.type === "molecule" && ids.has(object.id)
    ? [[object.id, new Set(object.atoms.map(atom => atom.id))] as const] : []));
  for (const object of objects) {
    if (object.type === "electron-mark" && object.anchor.kind === "atom" &&
      object.anchor.objectId && object.anchor.atomId &&
      atomsByMolecule.get(object.anchor.objectId)?.has(object.anchor.atomId)) ids.add(object.id);
  }
  return [...ids];
}

export function mechanismArrowIdsForMovePreview(page: DocumentPage, movedObjectIds: readonly string[]): string[] {
  const moved = new Set(movedObjectIds);
  return page.objects.flatMap(object => object.type === "mechanism-arrow" &&
    (moved.has(object.id) || [object.source, object.target].some(anchor =>
      anchor.kind !== "point" && anchor.objectId !== undefined && moved.has(anchor.objectId))) ? [object.id] : []);
}

export type RetainedObjectMoveTarget = {
  element: HTMLElement | SVGElement;
  svg: boolean;
  transform: string | null;
  translate: string;
};

export function retainedObjectMoveTargets(
  page: HTMLElement | null,
  objectIds: readonly string[],
  arrowFragments?: ReadonlyMap<string, readonly PageSvgElementFragment[]>
): RetainedObjectMoveTarget[] {
  if (!page) return [];
  const ids = new Set(objectIds);
  // Collect once per gesture, scoped to this page. Descendant bond/atom catchers ride
  // with their paint wrapper; translating them individually would apply the delta twice.
  // An object's chrome (in the page) and its handle copy (beside it) both ride along, and so does a live 3D
  // model, which is the picture seen.
  const owner = (element: Element) => element.getAttribute("data-object-controls") ?? element.getAttribute("data-object-chrome");
  return [...page.querySelectorAll<HTMLElement | SVGElement>(
    ".document-object[data-object-id], [data-object-controls], [data-object-chrome], [data-page-svg-object-visual], [data-workshop3d-live], [data-group-selection]"
  )].filter(element => !arrowFragments?.has(element.getAttribute("data-page-svg-object-visual") ??
    owner(element) ?? element.getAttribute("data-object-id") ?? "") &&
    (ids.has(element.getAttribute("data-object-id") ??
    owner(element) ?? element.getAttribute("data-page-svg-object-visual") ??
    element.getAttribute("data-workshop3d-live") ?? "") ||
    (objectIds.length > 1 && element.hasAttribute("data-group-selection"))))
    .map(element => ({ element, svg: element.hasAttribute("data-page-svg-object-visual"),
      transform: element.getAttribute("transform"), translate: element.style.translate }));
}

export function translateRetainedObjectMoveTargets(targets: readonly RetainedObjectMoveTarget[], dx: number, dy: number): void {
  for (const { element, svg, transform } of targets) {
    element.setAttribute("data-object-move-preview", "true");
    if (svg) {
      element.setAttribute("transform", `translate(${formatSvgNumber(dx)} ${formatSvgNumber(dy)})${transform ? ` ${transform}` : ""}`);
    } else {
      // The individual translate property precedes the committed rotation/projection.
      // It moves both paint and hit targets in page space, even for a tilted molecule.
      element.style.translate = `${pageScaledCssPx(dx)} ${pageScaledCssPx(dy)}`;
    }
  }
}

export function restoreRetainedObjectMoveTargets(targets: readonly RetainedObjectMoveTarget[]): void {
  for (const { element, svg, transform, translate } of targets) {
    element.removeAttribute("data-object-move-preview");
    if (svg) {
      if (transform === null) element.removeAttribute("transform");
      else element.setAttribute("transform", transform);
    } else {
      element.style.translate = translate;
    }
  }
}
